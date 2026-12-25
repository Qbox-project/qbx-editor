import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { assetContained, assetGlobMatches, readAssetBytes } from './assetInventory';
import { MAX_LUA_TOKENS, resourceLuaTokens, type ResourceLuaToken } from './manifestLite';

export type { ResourceLuaToken } from './manifestLite';

export type ResourceLuaSide = 'client' | 'server' | 'shared' | 'unknown';
export interface ResourceLuaScript { path: string; source: string; side: ResourceLuaSide }
export interface ResourceManifestExport {
    name: string; side: 'client' | 'server'; path: string;
    start: number; end: number; line: number; column: number;
}
export interface ResourceLuaSnapshot { scripts: ResourceLuaScript[]; manifestExports: ResourceManifestExport[]; notes: string[] }

export const RESOURCE_LUA_LIMITS = {
    fileBytes: 1024 * 1024, totalBytes: 8 * 1024 * 1024, files: 512, entries: 20_000, depth: 16, tokens: MAX_LUA_TOKENS,
} as const;
const manifestNames = ['fxmanifest.lua', '__resource.lua'];
const scriptSides = new Map<string, ResourceLuaSide>([
    ['client_script', 'client'], ['client_scripts', 'client'], ['server_script', 'server'], ['server_scripts', 'server'],
    ['shared_script', 'shared'], ['shared_scripts', 'shared'],
]);
const exportSides = new Map<string, 'client' | 'server'>([
    ['export', 'client'], ['exports', 'client'], ['server_export', 'server'], ['server_exports', 'server'],
]);

export function lexResourceLua(source: string): ResourceLuaToken[] {
    if (Buffer.byteLength(source) > RESOURCE_LUA_LIMITS.fileBytes) { throw new RangeError('Lua source exceeds the 1 MiB inspection limit.'); }
    const tokens: ResourceLuaToken[] = [];
    for (const token of resourceLuaTokens(source)) {
        if (tokens.length === RESOURCE_LUA_LIMITS.tokens) { throw new RangeError('Lua source exceeds the 200,000-token inspection limit.'); }
        tokens.push(token);
    }
    return tokens;
}

function excludedDirectory(name: string): boolean {
    return name.startsWith('.') || ['node_modules', 'vendor'].includes(name.toLowerCase());
}
function safeRelative(value: string): string | undefined {
    const name = value.replaceAll('\\', '/');
    if (!name || name.startsWith('/') || /[:\x00-\x1f]/.test(name) || name.split('/').includes('..')) { return undefined; }
    const normalized = path.posix.normalize(name);
    return normalized !== '.' && !normalized.endsWith('/') ? normalized : undefined;
}

class CoverageNotes {
    private readonly messages = new Set<string>();
    add(message: string) {
        const bounded = message.length > 500 ? message.slice(0, 499) + '…' : message;
        if (this.messages.size < 64) { this.messages.add(bounded); }
        else if (!this.messages.has(bounded)) { this.messages.add('Additional inspection notes were omitted.'); }
    }
    list(): string[] { return [...this.messages]; }
}

const isSymbol = (token: ResourceLuaToken | undefined, symbol: string) => token?.kind === 'symbol' && token.text === symbol;

/** A single literal, or a table/argument list. Only complete literal elements are accepted.
 * Pass the token index immediately after the directive name. The exclusive end is the next
 * unconsumed token. A mixed table returns its static literals and sets computed for the rest. */
export function manifestArguments(tokens: readonly ResourceLuaToken[], start: number): {
    values: ResourceLuaToken[]; computed: boolean; end: number;
} {
    let at = start;
    const wrapped = isSymbol(tokens[at], '(');
    if (wrapped) { at++; }
    const table = isSymbol(tokens[at], '{');
    if (table) { at++; }
    const values: ResourceLuaToken[] = [];
    let computed = false;
    if (wrapped || table) {
        const close = table ? '}' : ')';
        let element = at, depth = 0, blocks = 0;
        for (; at < tokens.length; at++) {
            const token = tokens[at];
            if (depth === 0 && blocks === 0 && (isSymbol(token, ',') || isSymbol(token, ';') || isSymbol(token, close))) {
                if (at === element + 1 && tokens[element].kind === 'string') { values.push(tokens[element]); }
                else if (at !== element) { computed = true; }
                element = at + 1;
                if (isSymbol(token, close)) { break; }
            } else if (token.kind === 'symbol') {
                if (['(', '{', '['].includes(token.text)) { depth++; }
                else if ([')', '}', ']'].includes(token.text) && --depth < 0) { break; }
            } else if (token.kind === 'name') {
                if (['function', 'if', 'do', 'repeat'].includes(token.text)) { blocks++; }
                else if (['end', 'until'].includes(token.text) && blocks) { blocks--; }
            }
        }
        if (!isSymbol(tokens[at], close)) { return { values: [], computed: true, end: at }; }
        at++;
        if (wrapped && table) {
            if (!isSymbol(tokens[at], ')')) { return { values: [], computed: true, end: at }; }
            at++;
        }
    } else if (tokens[at]?.kind === 'string') {
        values.push(tokens[at++]);
    } else { computed = true; }
    if (isSymbol(tokens[at], '..')) { return { values: [], computed: true, end: at }; }
    return { values, computed, end: at };
}

function applyManifest(result: ResourceLuaSnapshot, manifest: string, source: string, notes: CoverageNotes) {
    const tokens = lexResourceLua(source);
    const byPath = new Map(result.scripts.map(script => [script.path, script]));
    let budget = 32_000_000, blockDepth = 0;
    for (let at = 0; at < tokens.length; at++) {
        const token = tokens[at];
        if (token.kind !== 'name') { continue; }
        if (['if', 'do', 'repeat', 'function'].includes(token.text)) { blockDepth++; continue; }
        if (['end', 'until'].includes(token.text)) { blockDepth = Math.max(0, blockDepth - 1); continue; }
        const side = scriptSides.get(token.text), exported = exportSides.get(token.text);
        if (!side && !exported) { continue; }
        if (isSymbol(tokens[at - 1], '.') || isSymbol(tokens[at - 1], ':') || tokens[at - 1]?.kind === 'name'
            && ['function', 'local'].includes(tokens[at - 1].text) || isSymbol(tokens[at + 1], '=')) { continue; }
        const args = manifestArguments(tokens, at + 1);
        at = args.end - 1;
        if (args.computed || blockDepth) {
            notes.add(`${manifest}:${token.line + 1} has a computed or conditional ${token.text} declaration.`);
        }
        if (blockDepth) { continue; }
        for (const literal of args.values) {
            if (exported) {
                if (literal.text) {
                    const { text: name, line, column, start, end } = literal;
                    result.manifestExports.push({ name, side: exported, path: manifest, start, end, line, column });
                }
                continue;
            }
            if (literal.text.startsWith('@')) { notes.add(`Imported script is outside this resource: ${literal.text}`); continue; }
            const pattern = safeRelative(literal.text);
            if (!pattern) { notes.add(`Skipped an unsafe script path in ${manifest}: ${literal.text}`); continue; }
            const glob = /[*?]/.exec(pattern);
            const matches: ResourceLuaScript[] = [];
            if (glob) {
                const prefix = pattern.slice(0, glob.index);
                for (const script of result.scripts) {
                    // Include the prefix check in the CPU budget even for patterns with no matches.
                    budget -= Math.min(prefix.length + 1, script.path.length + 1);
                    if (budget < 0) { break; }
                    if (!script.path.startsWith(prefix)) { continue; }
                    const cost = pattern.length * script.path.length;
                    budget -= cost;
                    if (cost > 1_000_000 || budget < 0) { budget = -1; break; }
                    if (assetGlobMatches(pattern, script.path)) { matches.push(script); }
                }
                if (budget < 0) { notes.add('The resource script glob inspection limit was reached. Some script sides are unknown.'); }
            } else {
                const script = byPath.get(pattern);
                if (script) { matches.push(script); }
            }
            if (!matches.length && (!glob || budget >= 0)) { notes.add(`No local Lua source was inspected for ${token.text} '${pattern}'.`); }
            if (side) {
                for (const script of matches) { script.side = script.side === 'unknown' || script.side === side ? side : 'shared'; }
            }
        }
    }
}

/** Build the same static view from a saved working tree or a Git tree. Nested manifest paths
 * identify resource boundaries even if the caller only supplies their names and an empty body. */
export function buildResourceLuaSources(files: ReadonlyMap<string, string>, notes: readonly string[] = []): ResourceLuaSnapshot {
    const coverage = new CoverageNotes();
    for (const note of notes) { coverage.add(note); }
    const result: ResourceLuaSnapshot = { scripts: [], manifestExports: [], notes: [] };
    const candidates = new Map<string, string>(), nested = new Set<string>();
    const limitedListing = files.size > RESOURCE_LUA_LIMITS.entries;
    if (limitedListing) {
        coverage.add('The source listing exceeds 20,000 entries. Only inspected top-level files are included because nested resource boundaries are unverified.');
        for (const name of manifestNames) {
            const source = files.get(name);
            if (source !== undefined) { candidates.set(name, source); }
        }
    }
    let visited = 0;
    for (const [file, source] of files) {
        if (++visited > RESOURCE_LUA_LIMITS.entries) { break; }
        const name = safeRelative(file);
        if (!name) { coverage.add(`Skipped an unsafe resource source path: ${file}`); continue; }
        if (!name.toLowerCase().endsWith('.lua')) { continue; }
        const parts = name.split('/');
        const basename = parts.pop()!;
        if (parts.some(excludedDirectory) || limitedListing && parts.length) { continue; }
        if (parts.length > RESOURCE_LUA_LIMITS.depth) { coverage.add('The 16-level resource directory limit was reached.'); continue; }
        if (manifestNames.includes(basename) && parts.length) { nested.add(parts.join('/')); }
        candidates.set(name, source);
    }
    const manifest = manifestNames.find(name => candidates.has(name));
    const paths = [...candidates.keys()].filter(name => {
        if (manifestNames.includes(name)) { return false; }
        let parent = path.posix.dirname(name);
        while (parent !== '.') {
            if (nested.has(parent)) { return false; }
            parent = path.posix.dirname(parent);
        }
        return true;
    }).sort();
    if (manifest) { paths.unshift(manifest); }
    else { coverage.add('The resource manifest is unavailable. Lua script sides and manifest exports could not be determined.'); }

    let total = 0, count = 0, manifestSource: string | undefined;
    for (const name of paths) {
        if (count >= RESOURCE_LUA_LIMITS.files) { coverage.add('The 512-file resource Lua inspection limit was reached.'); break; }
        const raw = candidates.get(name)!, size = Buffer.byteLength(raw);
        if (size > RESOURCE_LUA_LIMITS.fileBytes) { coverage.add(`Skipped ${name}: exceeds the 1 MiB Lua file limit.`); continue; }
        if (total + size > RESOURCE_LUA_LIMITS.totalBytes) { coverage.add('The 8 MiB resource Lua source limit was reached.'); continue; }
        total += size; count++;
        if (raw.includes('\0')) { coverage.add(`Skipped ${name}: binary Lua source.`); continue; }
        const source = raw.replace(/^\uFEFF/, ''); // TextDocument offsets start after the UTF-8 BOM.
        if (source.length > RESOURCE_LUA_LIMITS.tokens) {
            let countTokens = 0;
            for (const _token of resourceLuaTokens(source)) {
                if (++countTokens > RESOURCE_LUA_LIMITS.tokens) { break; }
            }
            if (countTokens > RESOURCE_LUA_LIMITS.tokens) { coverage.add(`Skipped ${name}: exceeds the 200,000-token Lua file limit.`); continue; }
        }
        if (name === manifest) { manifestSource = source; }
        else { result.scripts.push({ path: name, side: 'unknown', source }); }
    }
    if (manifest && manifestSource !== undefined) { applyManifest(result, manifest, manifestSource, coverage); }
    const unknown = result.scripts.filter(script => script.side === 'unknown').length;
    if (unknown) { coverage.add(`${unknown} local Lua file(s) have no confirmed manifest script side.`); }
    result.notes = coverage.list();
    return result;
}

interface Cancellation { readonly isCancellationRequested: boolean }
function checkCancellation(token?: Cancellation) {
    if (token?.isCancellationRequested) { throw new Error('Resource Lua inspection was cancelled.'); }
}

async function findManifest(directory: string): Promise<{ name: string; regular: boolean } | undefined> {
    for (const name of manifestNames) {
        try {
            const stat = await fs.lstat(path.join(directory, name));
            if (stat.isFile() || stat.isSymbolicLink()) { return { name, regular: stat.isFile() }; }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
        }
    }
    return undefined;
}

/** Enumerate regular local Lua files without following links. Bound enumeration as well as file
 * reads so a large resource can still offer an explicitly partial snapshot. */
export async function readResourceLuaSources(resourceRoot: string, cancellation?: Cancellation): Promise<ResourceLuaSnapshot> {
    checkCancellation(cancellation);
    const root = await fs.realpath(resourceRoot);
    const rootStat = await fs.lstat(root);
    if (!rootStat.isDirectory()) { throw new Error('Choose a resource directory.'); }
    const coverage = new CoverageNotes(), names: string[] = [];
    const manifest = await findManifest(root);
    if (manifest && !manifest.regular) { coverage.add('The active resource manifest is a symbolic link.'); }
    const queue = [{ relative: '', depth: 0 }];
    let entries = 0, links = 0;
    for (let index = 0; index < queue.length; index++) {
        checkCancellation(cancellation);
        const { relative, depth } = queue[index];
        const directory = path.join(root, relative);
        try {
            const resolved = await fs.realpath(directory);
            if (!assetContained(root, resolved) || resolved !== directory) { links++; continue; }
            if (relative && await findManifest(directory)) { continue; }
            const children: import('node:fs').Dirent[] = [];
            for await (const child of await fs.opendir(directory)) {
                checkCancellation(cancellation);
                if (++entries > RESOURCE_LUA_LIMITS.entries) { break; }
                children.push(child);
            }
            if (entries > RESOURCE_LUA_LIMITS.entries) {
                coverage.add('Directory enumeration reached the 20,000-entry resource limit.');
            }
            if (await fs.realpath(directory) !== resolved) { coverage.add(`Skipped a directory that changed: ${relative || '.'}`); continue; }
            children.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1);
            for (const child of children) {
                const name = relative ? relative + '/' + child.name : child.name;
                if (child.isDirectory() && !excludedDirectory(child.name)) {
                    if (depth >= RESOURCE_LUA_LIMITS.depth) { coverage.add('The 16-level resource directory limit was reached.'); continue; }
                    queue.push({ relative: name, depth: depth + 1 });
                } else if (child.isSymbolicLink()) { links++; }
                else if (child.isFile() && name.toLowerCase().endsWith('.lua')) { names.push(name); }
            }
        } catch (error) {
            checkCancellation(cancellation);
            coverage.add(`Could not enumerate ${relative || '.'}: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (entries > RESOURCE_LUA_LIMITS.entries) { break; }
    }
    if (links) { coverage.add(`Skipped ${links} symbolic link(s) during resource inspection.`); }
    const sources = new Map<string, string>();
    const paths = names.filter(name => !manifestNames.includes(name.toLowerCase())).sort();
    if (manifest?.regular) { paths.unshift(manifest.name); }
    let bytes = 0, count = 0;
    for (const name of paths) {
        checkCancellation(cancellation);
        if (count >= RESOURCE_LUA_LIMITS.files) { coverage.add('The 512-file resource Lua inspection limit was reached.'); break; }
        try {
            const available = RESOURCE_LUA_LIMITS.totalBytes - bytes;
            const file = path.join(root, name);
            const stat = await fs.lstat(file);
            if (!stat.isFile()) { coverage.add(`Skipped ${name}: not a regular Lua file.`); continue; }
            if (path.relative(await fs.realpath(file), file)) { coverage.add(`Skipped a linked Lua path: ${name}`); continue; }
            if (stat.size > RESOURCE_LUA_LIMITS.fileBytes) { coverage.add(`Skipped ${name}: exceeds the 1 MiB Lua file limit.`); continue; }
            if (stat.size > available) { coverage.add('The 8 MiB resource Lua source limit was reached.'); continue; }
            count++;
            const data = await readAssetBytes(root, name, Math.min(available, RESOURCE_LUA_LIMITS.fileBytes));
            bytes += data.length;
            const after = await fs.lstat(file);
            if (after.dev !== stat.dev || after.ino !== stat.ino || after.size !== data.length || after.mtimeMs !== stat.mtimeMs) {
                coverage.add(`Skipped ${name}: the Lua file changed while being read.`); continue;
            }
            sources.set(name, new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data));
        } catch (error) {
            coverage.add(`Could not inspect ${name}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    checkCancellation(cancellation);
    const currentRoot = await fs.lstat(root);
    if (!currentRoot.isDirectory() || currentRoot.dev !== rootStat.dev || currentRoot.ino !== rootStat.ino) {
        throw new Error('The resource directory changed during Lua inspection.');
    }
    return buildResourceLuaSources(sources, coverage.list());
}
