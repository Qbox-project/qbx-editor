import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { assetContained, readAssetBytes } from './assetInventory';
import { findScopeRoot } from './assetScope';
import { message } from './assetFiles';
import { MAX_AUDIO_REL_BYTES, readAudioRel, type AudioRel, type AudioRelEntry } from './audioRel';

const dictionaries = '**/{*.[dD][aA][tT]54.[rR][eE][lL],*.[dD][aA][tT]}';
const exclude = '**/{.git,.vscode-test,node_modules,vendor}/**';
const maxFiles = 512;
const maxMatches = 32;

export interface Owner { root: string; resource: boolean; relative: string; uri: vscode.Uri }
export interface Snapshot { data: AudioRel; offset: number }
export interface Match {
    owner: Owner; offset: number; type: number; name?: string; simpleSound?: AudioRelEntry['simpleSound'];
    eventCount?: number; child?: number;
}
export async function dictionaryOwner(uri: vscode.Uri): Promise<Owner> {
    if (uri.scheme !== 'file') { throw new Error('Trace Sound requires a local file.'); }
    const file = await fs.realpath(uri.fsPath);
    const logical = await findScopeRoot(uri.fsPath);
    if (!assetContained(await fs.realpath(logical.root), file)) { throw new Error('The dictionary resolves outside the selected resource.'); }
    const scope = path.relative(uri.fsPath, file) ? await findScopeRoot(file) : logical;
    const root = await fs.realpath(scope.root);
    return { root, relative: path.relative(root, file).split(path.sep).join('/'), uri: vscode.Uri.file(file), resource: scope.resource };
}

/** Search saved workspace dictionaries for a set, then dictionaries in its resource for a child.
 * Keep only matching records. The Audio Editor overlays its own parsed revision in both passes. */
export async function lookupRecords(hash: number, event: number | undefined, token: vscode.CancellationToken,
    within?: Owner, snapshot?: Snapshot) {
    const matches: Match[] = [], problems: string[] = [];
    let total = 0, budget = 128 * 1024 * 1024;
    const seen = new Set<string>();
    function inspect(owner: Owner, rel: AudioRel, offset?: number) {
        for (const entry of rel.entries) {
            if (entry.hash !== hash || (offset !== undefined && entry.offset !== offset)) { continue; }
            if (++total > maxMatches) { continue; }
            const result: Match = { owner, offset: entry.offset, type: entry.type, simpleSound: entry.simpleSound, name: entry.name };
            if (event !== undefined && entry.soundSet) {
                result.eventCount = 0;
                for (const item of entry.soundSet.events) {
                    if (item.eventHash === event) { result.eventCount++; result.child = item.soundHash; }
                }
            }
            matches.push(result);
        }
    }
    if (snapshot && within) {
        inspect(within, snapshot.data, event === undefined ? undefined : snapshot.offset);
        seen.add(within.uri.fsPath);
        if (event !== undefined) { return { matches, total, problems }; }
    }
    const pattern = within ? new vscode.RelativePattern(vscode.Uri.file(within.root), dictionaries) : dictionaries;
    const candidates = await vscode.workspace.findFiles(pattern, exclude, maxFiles + 1, token);
    if (candidates.length > maxFiles) { problems.push(`More than ${maxFiles} dictionary candidates.`); }
    for (const uri of candidates.slice(0, maxFiles)) {
        if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
        if (uri.scheme !== 'file') { continue; }
        try {
            const folder = vscode.workspace.getWorkspaceFolder(uri);
            if (!within && folder?.uri.scheme !== 'file') { continue; }
            const owner = await dictionaryOwner(uri);
            if (within && owner.root !== within.root) { continue; }
            if (!within && (!owner.resource || !assetContained(await fs.realpath(folder!.uri.fsPath), owner.root))) { continue; }
            if (seen.has(owner.uri.fsPath)) { continue; }
            seen.add(owner.uri.fsPath);
            const header = await readAssetBytes(owner.root, owner.relative, 4, true);
            if (header.length !== 4 || header.readUInt32LE() !== 54) {
                if (/\.dat54\.rel$/i.test(owner.relative)) { throw new Error('Expected a DAT54 header.'); }
                continue;
            }
            const size = (await fs.stat(owner.uri.fsPath)).size;
            if (size > budget || size > MAX_AUDIO_REL_BYTES) { throw new Error('Dictionary exceeds the remaining trace read limit.'); }
            budget -= size;
            const data = readAudioRel(await readAssetBytes(owner.root, owner.relative, size));
            if (data.family !== 54) { throw new Error('Dictionary family changed during the trace.'); }
            inspect(owner, data);
        } catch (error) {
            if (problems.length < 8) { problems.push(`${vscode.workspace.asRelativePath(uri, true)} — ${message(error)}`); }
        }
    }
    return { matches, total, problems };
}
