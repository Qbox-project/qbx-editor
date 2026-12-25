import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { assetContained, assetHash, readAssetBytes } from './assetInventory';
import { MAX_ASSET_BYTES } from './assetFormats';
import { luaAssetReference, MAX_LUA_SOURCE_LENGTH, type LuaAssetReference } from './assetDefinitionLua';
import { readAudioRel } from './audioRel';
import { readGxt2 } from './gxt2Format';
import { inspectYpt } from './yptFormat';

export interface AssetDefinition {
    kind: LuaAssetReference['kind'];
    uri: vscode.Uri;
    resource: string;
    name: string;
    hash: number;
    setHash?: number;
}

const patterns = {
    particle: '**/*.[yY][pP][tT]',
    label: '**/*.[gG][xX][tT]2',
    sound: '**/{*.[dD][aA][tT]54.[rR][eE][lL],*.[dD][aA][tT]}',
};
const exclude = '**/{.git,.vscode-test,node_modules,vendor}/**';
const MAX_FILES = 1024;
const MAX_READ_BYTES = 256 * 1024 * 1024;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;

/** Hashes only. Sound dictionaries store consecutive (set hash, event hash) pairs. */
async function fileHashes(kind: AssetDefinition['kind'], bytes: Buffer): Promise<Uint32Array> {
    if (kind === 'label') { return Uint32Array.from(readGxt2(bytes).entries.keys()); }
    if (kind === 'particle') {
        const hashes: number[] = [];
        for (const effect of (await inspectYpt(bytes)).effects) {
            if (effect.hash !== undefined) { hashes.push(effect.hash); }
            else if (effect.name && /^[\x20-\x7e]+$/.test(effect.name)) { hashes.push(assetHash(effect.name)); }
        }
        return Uint32Array.from(hashes);
    }
    if (bytes.length < 4 || bytes.readUInt32LE(0) !== 54) { return new Uint32Array(); }
    const rel = readAudioRel(bytes);
    const count = rel.entries.reduce((total, entry) => total + (entry.soundSet?.events.length ?? 0), 0);
    const hashes = new Uint32Array(2 * count);
    let index = 0;
    for (const entry of rel.entries) {
        if (!entry.soundSet) { continue; }
        for (const event of entry.soundSet.events) { hashes[index++] = entry.hash; hashes[index++] = event.eventHash; }
    }
    return hashes;
}

interface Cached { stamp: string; hashes: Uint32Array }
const cache = new Map<string, Cached>();
let cacheBytes = 0;
function cacheFile(key: string, value: Cached): void {
    cacheBytes -= cache.get(key)?.hashes.byteLength ?? 0;
    cache.delete(key);
    cache.set(key, value);
    cacheBytes += value.hashes.byteLength;
    while (cache.size > MAX_FILES || cacheBytes > MAX_CACHE_BYTES) {
        const oldest = cache.keys().next().value!;
        cacheBytes -= cache.get(oldest)!.hashes.byteLength;
        cache.delete(oldest);
    }
}

async function fileStamp(file: string) {
    const stat = await fs.lstat(file, { bigint: true });
    if (!stat.isFile() || stat.size > BigInt(MAX_ASSET_BYTES)) { return undefined; }
    return { stamp: [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/'), size: Number(stat.size) };
}

async function inspectFile(uri: vscode.Uri, owner: string, kind: AssetDefinition['kind'],
    budget: { bytes: number }, token: vscode.CancellationToken): Promise<Uint32Array | undefined> {
    const file = uri.fsPath, key = uri.toString();
    const info = await fileStamp(file);
    if (!info || token.isCancellationRequested) { return undefined; }
    const cached = cache.get(key);
    if (cached?.stamp === info.stamp) { return cached.hashes; }
    if (info.size > budget.bytes) { return undefined; }
    budget.bytes -= info.size;
    const bytes = await readAssetBytes(owner, path.relative(owner, file).split(path.sep).join('/'), info.size);
    if (token.isCancellationRequested) { return undefined; }
    // An unsupported or malformed file contributes no definitions and can be retried after an edit.
    const hashes = await fileHashes(kind, bytes).catch(() => new Uint32Array());
    if (token.isCancellationRequested || (await fileStamp(file))?.stamp !== info.stamp) { return undefined; }
    cacheFile(key, { stamp: info.stamp, hashes });
    return hashes;
}

/** Cache ancestry for this lookup only, so moving a manifest takes effect on the next F12. */
async function resourceOwner(folder: string, root: string, owners: Map<string, string | undefined>,
    token: vscode.CancellationToken): Promise<string | undefined> {
    const visited: string[] = [];
    let owner: string | undefined;
    while (assetContained(root, folder) && !token.isCancellationRequested) {
        if (owners.has(folder)) { owner = owners.get(folder); break; }
        visited.push(folder);
        const manifests = await Promise.all(['fxmanifest.lua', '__resource.lua'].map(name =>
            fs.lstat(path.join(folder, name)).then(stat => stat.isFile(), () => false)));
        if (manifests.includes(true)) { owner = folder; break; }
        const parent = path.dirname(folder);
        if (folder === parent) { break; }
        folder = parent;
    }
    for (const location of visited) { owners.set(location, owner); }
    return owner;
}

function defines(hashes: Uint32Array, hash: number, setHash: number | undefined): boolean {
    if (setHash === undefined) { return hashes.includes(hash); }
    for (let i = 0; i < hashes.length; i += 2) {
        if (hashes[i] === setHash && hashes[i + 1] === hash) { return true; }
    }
    return false;
}

export async function resolveAssetDefinitions(document: vscode.TextDocument, position: vscode.Position,
    token: vscode.CancellationToken): Promise<AssetDefinition[]> {
    if (token.isCancellationRequested || document.languageId !== 'lua' || document.uri.scheme !== 'file') { return []; }
    const end = document.lineAt(document.lineCount - 1).range.end;
    if (document.offsetAt(end) > MAX_LUA_SOURCE_LENGTH) { return []; }
    const version = document.version;
    const query = luaAssetReference(document.getText(), document.offsetAt(position));
    if (!query) { return []; }
    const hash = assetHash(query.name), setHash = query.soundSet ? assetHash(query.soundSet) : undefined;
    // Narrow discovery before the file limit for a known streamed dictionary. Other characters
    // (including glob punctuation) are matched literally after enumeration.
    let pattern = patterns[query.kind];
    if (query.dictionary && /^[\w-]+$/.test(query.dictionary)) {
        const stem = query.dictionary.replace(/[a-z]/gi, ch => '[' + ch.toUpperCase() + ch.toLowerCase() + ']');
        pattern = '**/' + stem + '.[yY][pP][tT]';
    }
    let candidates: vscode.Uri[];
    try { candidates = await vscode.workspace.findFiles(pattern, exclude, MAX_FILES, token); }
    catch (error) {
        if (token.isCancellationRequested) { return []; }
        throw error;
    }
    const owners = new Map<string, string | undefined>(), budget = { bytes: MAX_READ_BYTES };
    const roots = new Map<string, string>();
    const matches: AssetDefinition[] = [];
    for (const uri of candidates) {
        if (token.isCancellationRequested || document.version !== version) { return []; }
        if (uri.scheme !== 'file') { continue; }
        if (query.dictionary && path.parse(uri.fsPath).name.toLowerCase() !== query.dictionary.toLowerCase()) { continue; }
        const workspace = vscode.workspace.getWorkspaceFolder(uri);
        if (!workspace || workspace.uri.scheme !== 'file') { continue; }
        try {
            // Search providers can follow symbolic links. Determine membership on real paths inside the workspace.
            const workspacePath = workspace.uri.fsPath;
            const root = roots.get(workspacePath) ?? await fs.realpath(workspacePath);
            roots.set(workspacePath, root);
            const file = await fs.realpath(uri.fsPath);
            if (!assetContained(root, file)) { continue; }
            const owner = await resourceOwner(path.dirname(file), root, owners, token);
            if (!owner || token.isCancellationRequested) { continue; }
            const hashes = await inspectFile(vscode.Uri.file(file), owner, query.kind, budget, token);
            if (hashes && defines(hashes, hash, setHash)) {
                matches.push({ kind: query.kind, uri, resource: path.basename(owner), name: query.name, hash, setHash });
            }
        } catch { /* An unreadable or concurrently moved asset cannot supply a definition. */ }
    }
    if (token.isCancellationRequested || document.version !== version) { return []; }
    return matches.sort((a, b) => a.resource.localeCompare(b.resource) || a.uri.toString().localeCompare(b.uri.toString()));
}
