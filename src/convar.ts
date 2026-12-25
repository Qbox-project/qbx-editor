import * as path from 'node:path';
import { lexResourceLua, type ResourceLuaScript, type ResourceLuaSide, type ResourceLuaToken } from './resourceLuaSources';
import { CFG_ENTRIES, parseCfg, SET_COMMANDS } from './serverCfg';

export interface ConvarSite {
    name: string; path: string; line: number; start: number; end: number;
    // The full call or command is usable from the cursor. Navigation selects the name.
    cursorStart: number; cursorEnd: number;
}
export interface ConvarRead extends ConvarSite { getter: string; resource: string; side: ResourceLuaSide; fallback: string }
export interface ConvarDeclaration extends ConvarSite { command: string; value: string }
export interface ConvarConfig { declarations: ConvarDeclaration[]; notes: string[]; complete: boolean }
export interface ConvarGroup { name: string; reads: ConvarRead[]; declarations: ConvarDeclaration[] }

const getters = new Set(['GetConvar', 'GetConvarInt', 'GetConvarFloat', 'GetConvarBool']);
const builtins = new Set(Object.entries(CFG_ENTRIES).filter(([, entry]) => entry.kind === 'variable').map(([name]) => name.toLowerCase()));
const hidden = '[redacted]';

function isSensitive(name: string): boolean {
    return /password|passwd|secret|token|webhook|connection[_:.-]?string|database[_:.-]?(url|uri)|(?:license|api|private|auth|bot|encryption)[_:.-]?key|credential/i.test(name);
}
function display(value: string): string {
    if (/\w+:\/\/[^/\s]+@|\/api\/webhooks\/|(?:^|;)\s*(?:password|pwd)\s*=/i.test(value)) { return hidden; }
    const quoted = JSON.stringify(value);
    return quoted.length <= 256 ? quoted : quoted.slice(0, 255) + '…';
}
function literalName(value: string): boolean {
    return value.length > 0 && value.length <= 256 && !/[\s\x00-\x1f]/.test(value);
}
function symbol(token: ResourceLuaToken | undefined, text: string): boolean {
    return token?.kind === 'symbol' && token.text === text;
}
function fallback(tokens: ResourceLuaToken[], start: number, close: number): string {
    const first = tokens[start];
    if (start + 1 === close) {
        if (first.kind === 'string') { return display(first.text); }
        if (first.kind === 'number' || first.kind === 'name' && ['true', 'false', 'nil'].includes(first.text)) { return first.text; }
    }
    if (start + 2 === close && symbol(first, '-') && tokens[start + 1].kind === 'number') { return '-' + tokens[start + 1].text; }
    return start === close ? 'unspecified' : 'computed in Lua';
}

export function convarReads(script: ResourceLuaScript, resource: string): ConvarRead[] {
    const tokens = lexResourceLua(script.source), reads: ConvarRead[] = [];
    const opens: number[] = [], closes = new Map<number, number>();
    for (let i = 0; i < tokens.length; i++) {
        if (symbol(tokens[i], '(')) { opens.push(i); }
        if (symbol(tokens[i], ')') && opens.length) { closes.set(opens.pop()!, i); }
    }
    for (let i = 0; i < tokens.length; i++) {
        const getter = tokens[i], key = tokens[i + 2], after = tokens[i + 3], close = closes.get(i + 1);
        if (getter.kind !== 'name' || !getters.has(getter.text) || close === undefined || key?.kind !== 'string'
            || !literalName(key.text) || !(symbol(after, ',') || symbol(after, ')'))
            || symbol(tokens[i - 1], '.') || symbol(tokens[i - 1], ':')) { continue; }
        reads.push({ name: key.text, getter: getter.text, resource, path: script.path, side: script.side, line: key.line,
            start: key.start, end: key.end, cursorStart: getter.start, cursorEnd: tokens[close].end,
            fallback: isSensitive(key.text) ? hidden : fallback(tokens, Math.min(i + 4, close), close) });
    }
    return reads;
}

/** Bare exec paths resolve from server-data, including exec commands in nested files. */
export function convarInclude(target: string, mounts: ReadonlyMap<string, string>): string | undefined {
    let relative = target.replaceAll('\\', '/');
    if (!relative || /[\x00-\x1f:$%*?"<>|]/.test(relative) || relative.startsWith('/') || relative.split('/').includes('..')
        || !/\.cfg$/i.test(relative)) { return; }
    if (relative.startsWith('@')) {
        const slash = relative.indexOf('/');
        const mount = slash > 1 ? mounts.get(relative.slice(1, slash)) : undefined;
        if (!mount) { return; }
        relative = mount + '/' + relative.slice(slash + 1);
    }
    return path.posix.normalize(relative);
}

// Reads only the selected cfg and local literal exec includes. An incomplete graph can show
// observed assignments but cannot establish that a replicated assignment is absent.
export async function inspectConvarConfig(entry: string, read: (relative: string) => Promise<string>,
    mounts: ReadonlyMap<string, string> = new Map()): Promise<ConvarConfig> {
    const result: ConvarConfig = { declarations: [], notes: [], complete: true };
    const known = new Set(builtins), active = new Set<string>();
    let visits = 0, bytes = 0, commands = 0, exhausted = false;
    function note(message: string) {
        result.complete = false;
        if (result.notes.length < 60 && !result.notes.includes(message)) { result.notes.push(message); }
    }
    async function visit(file: string, origin: string): Promise<void> {
        const identity = process.platform === 'win32' ? file.toLowerCase() : file;
        if (active.has(identity)) { note(origin + ' skips a recursive exec include.'); return; }
        if (active.size >= 24) { note(origin + ' reaches the 24-level exec limit.'); return; }
        if (++visits > 256) { exhausted = true; note('Stopped after 256 config file visits.'); return; }
        let source: string;
        try { source = (await read(file)).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'); }
        catch { note(origin + ' could not read local config ' + file + '.'); return; }
        bytes += Buffer.byteLength(source);
        if (bytes > 8 * 1024 * 1024) { exhausted = true; note('Stopped after 8 MiB of configuration text.'); return; }
        active.add(identity);
        let offset = 0, line = 0;
        for (const raw of source.split('\n')) {
            if (line >= 20_000) { note(file + ' exceeds the 20,000-line config limit.'); break; }
            // parseCfg accepts ASCII spacing. Normalize other whitespace outside quoted values.
            const text = /[^\S \t]/.test(raw) ? raw.replace(/"(?:\\[\s\S]|[^"\\])*(?:"|\\?$)|[^\S \t]/g,
                match => match.startsWith('"') ? match : ' ') : raw;
            for (const command of parseCfg(text)) {
                if (++commands > 40_000) { exhausted = true; note('Stopped after 40,000 config commands.'); break; }
                const [first, arg, value] = command.tokens, kind = first.text.toLowerCase();
                const origin = file + ':' + (line + 1);
                if (command.tokens.some(token => text[token.start] === '"' && !/^"(?:\\[\s\S]|[^"\\])*"$/.test(text.slice(token.start, token.end)))) {
                    note(origin + ' has an unterminated quoted argument.'); continue;
                }
                if (kind === 'exec') {
                    const target = command.tokens.length === 2 && convarInclude(arg.text, mounts);
                    if (target) { await visit(target, origin); }
                    else { note(origin + ' has an unresolved exec target.'); }
                } else if (['vstr', '+vstr', '-vstr'].includes(kind)) {
                    note(origin + ' can run commands from a convar. Its effects are unknown.');
                } else {
                    const setter = SET_COMMANDS.includes(kind), key = setter ? arg : first;
                    if (setter || known.has(kind)) {
                        if (!key || !literalName(key.text) || /[$%]/.test(key.text)) { note(origin + ' has an unresolved convar name.'); }
                        else if (command.tokens.length === (setter ? 3 : 2)) {
                            known.add(key.text.toLowerCase());
                            result.declarations.push({ name: key.text, path: file, command: setter ? kind : 'direct',
                                value: isSensitive(key.text) ? hidden : display((setter ? value : arg).text),
                                start: offset + key.start, end: offset + key.end, line, cursorStart: offset + first.start,
                                cursorEnd: offset + command.tokens.at(-1)!.end });
                        } else if (setter) { note(origin + ' has an incomplete or unsupported convar assignment.'); }
                    }
                }
                if (exhausted) { break; }
            }
            if (exhausted) { break; }
            offset += raw.length + 1; line++;
        }
        active.delete(identity);
    }
    await visit(entry, 'Selected configuration');
    return result;
}

export function groupConvars(reads: readonly ConvarRead[], declarations: readonly ConvarDeclaration[]): Map<string, ConvarGroup> {
    const groups = new Map<string, ConvarGroup>();
    function group(name: string): ConvarGroup {
        const key = name.toLowerCase();
        let entry = groups.get(key);
        if (!entry) { entry = { name, reads: [], declarations: [] }; groups.set(key, entry); }
        return entry;
    }
    for (const read of reads) { group(read.name).reads.push(read); }
    for (const decl of declarations) { group(decl.name).declarations.push(decl); }
    return groups;
}

function engineFlagsUnknown(name: string): boolean {
    return builtins.has(name.toLowerCase()) || /^(sv_|onesync|net_|game_)/i.test(name);
}
export function configVisibility(group: ConvarGroup, complete: boolean): string {
    if (group.declarations.some(decl => decl.command === 'setr')) {
        return group.declarations.some(decl => decl.command === 'sets') ? 'Replication and server info requested' : 'Replication requested by setr';
    }
    if (!complete) { return 'Replication unknown · incomplete config'; }
    if (!group.declarations.length) { return 'No declaration in config'; }
    if (engineFlagsUnknown(group.name)) { return 'No explicit setr · engine flags unknown'; }
    if (group.declarations.some(decl => decl.command === 'sets')) { return 'Server info · no setr in config'; }
    return 'Server-side · no setr in config';
}

export function clientConfigWarning(group: ConvarGroup, complete: boolean): boolean {
    return complete && group.declarations.length > 0 && !engineFlagsUnknown(group.name)
        && !group.declarations.some(decl => decl.command === 'setr') && group.reads.some(read => read.side === 'client');
}
