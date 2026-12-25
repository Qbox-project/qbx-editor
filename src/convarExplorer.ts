import { createHash } from 'node:crypto';
import { lstat, opendir } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { assetContained, readAssetBytes } from './assetInventory';
import { clientConfigWarning, configVisibility, convarReads, groupConvars, inspectConvarConfig,
    type ConvarConfig, type ConvarGroup, type ConvarRead, type ConvarSite } from './convar';
import { readResourceLuaSources, RESOURCE_LUA_LIMITS } from './resourceLuaSources';
import type { ResourceIndex } from './resources';

type Choice = vscode.QuickPickItem & { action?: 'refresh' | 'back' | 'config' | 'browse' | 'notes'; uri?: vscode.Uri; key?: string; site?: ConvarSite };
type Pick = (items: Choice[], options: vscode.QuickPickOptions) => Thenable<Choice | undefined>;
interface Scan {
    groups: Map<string, ConvarGroup>; digests: Map<string, string>; complete: boolean; notes: string[]; data?: string;
}
const normalized = (source: string) => source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
const digest = (source: string) => createHash('sha256').update(source).digest('hex');
const relative = (file: string) => vscode.workspace.asRelativePath(vscode.Uri.file(file), true);
const local = (uri: vscode.Uri) => uri.scheme === 'file' && !uri.authority && !/^[/\\]{2}/.test(uri.fsPath);
const configAction: Choice = { label: 'Choose configuration…', action: 'config' };
const refresh: Choice = { label: 'Refresh from saved files', action: 'refresh' };
const back: Choice = { label: 'Browse all convars', action: 'back' };

// Reject links before inspecting any source. In particular a workspace junction may point at
// another server deployment or a network share.
async function localWorkspacePath(uri: vscode.Uri): Promise<{ root: string; relative: string }> {
    const workspace = vscode.workspace.getWorkspaceFolder(uri)?.uri;
    if (!local(uri) || !workspace || !local(workspace) || !assetContained(workspace.fsPath, uri.fsPath)) {
        throw new Error('Choose a local file inside an open workspace folder.');
    }
    const parts = path.relative(workspace.fsPath, uri.fsPath).split(path.sep).filter(Boolean);
    let prefix = workspace.fsPath;
    for (const part of ['', ...parts]) {
        prefix = path.join(prefix, part);
        if ((await lstat(prefix)).isSymbolicLink()) { throw new Error('The source path passes through a symbolic link.'); }
    }
    return { root: workspace.fsPath, relative: parts.join('/') };
}
async function readFile(file: string): Promise<string> {
    const location = await localWorkspacePath(vscode.Uri.file(file));
    const data = await readAssetBytes(location.root, location.relative, RESOURCE_LUA_LIMITS.fileBytes);
    const source = normalized(new TextDecoder('utf-8', { fatal: true }).decode(data));
    if (source.includes('\0')) { throw new Error('Cannot inspect binary text.'); }
    return source;
}

interface ConfigCandidates { files: vscode.Uri[]; partial: boolean }
const excludedDirectories = new Set(['node_modules', 'vendor', '.git', '.vscode-test']);

// Use a fresh directory listing for each picker. Configs created or renamed by a deployment
// tool should be selectable even while other extension features are searching the workspace.
async function configCandidates(): Promise<ConfigCandidates> {
    return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Finding workspace server.cfg files', cancellable: true }, async (_, token) => {
        const matches = new Map<string, vscode.Uri>();
        let partial = false;
        for (const folder of vscode.workspace.workspaceFolders ?? []) {
            if (!local(folder.uri)) { continue; }
            const queue = [folder.uri];
            let entries = 0, found = 0;
            for (let next = 0; next < queue.length; next++) {
                checkCancelled(token);
                const directory = queue[next];
                try {
                    await localWorkspacePath(directory);
                    for await (const child of await opendir(directory.fsPath)) {
                        if (++entries > 50_000 || found >= 256) { partial = true; break; }
                        if (child.isFile() && child.name.toLowerCase() === 'server.cfg') {
                            const uri = vscode.Uri.joinPath(directory, child.name);
                            matches.set(uri.toString(), uri); found++;
                        } else if (child.isDirectory() && !excludedDirectories.has(child.name.toLowerCase())) {
                            if (queue.length < 4096) { queue.push(vscode.Uri.joinPath(directory, child.name)); }
                            else { partial = true; }
                        }
                    }
                } catch { partial = true; } // A file watcher may have just removed the directory.
                if (entries > 50_000 || found >= 256) { partial = true; break; }
            }
        }
        checkCancelled(token);
        return { files: [...matches.values()].sort((a, b) => a.fsPath.localeCompare(b.fsPath)), partial };
    });
}
async function chooseConfig(candidates: ConfigCandidates, pick: Pick): Promise<vscode.Uri | undefined> {
    const choice = await pick([...candidates.files.map(uri => ({ label: relative(uri.fsPath), uri })),
        { label: 'Browse for a workspace .cfg file…', action: 'browse' }], { title: 'Convar Explorer · Choose the entry config',
        placeHolder: candidates.partial ? 'Config search was partial. Select a result or browse for another file.' : undefined, ignoreFocusOut: true });
    if (choice?.action !== 'browse') { return choice?.uri; }
    return (await vscode.window.showOpenDialog({ canSelectMany: false, filters: { 'FXServer configuration': ['cfg'] },
        openLabel: 'Inspect configuration' }))?.[0];
}
function checkCancelled(token: vscode.CancellationToken): void {
    if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
}
async function scan(index: ResourceIndex, entry: vscode.Uri | undefined, token: vscode.CancellationToken): Promise<Scan> {
    const notes: string[] = [], digests = new Map<string, string>(), reads: ConvarRead[] = [];
    const data = entry && path.dirname(entry.fsPath);
    let config: ConvarConfig = { declarations: [], notes: [], complete: false };
    if (entry && data) {
        const mounts = new Map<string, string>(), ambiguous = new Set<string>();
        for (const resource of index.entries) {
            if (!local(resource.folder) || !assetContained(path.join(data, 'resources'), resource.folder.fsPath)) { continue; }
            if (mounts.has(resource.name)) { ambiguous.add(resource.name); }
            mounts.set(resource.name, path.relative(data, resource.folder.fsPath).split(path.sep).join('/'));
        }
        for (const name of ambiguous) { mounts.delete(name); }
        const cache = new Map<string, string>();
        config = await inspectConvarConfig(path.basename(entry.fsPath), async name => {
            checkCancelled(token);
            const file = path.join(data, name);
            if (!cache.has(file)) {
                const source = await readFile(file);
                cache.set(file, source); digests.set(file, digest(source));
            }
            return cache.get(file)!;
        }, mounts);
        for (const decl of config.declarations) { decl.path = path.join(data, decl.path); }
        notes.push(...config.notes);
    } else { notes.push('No entry config selected. Choose a configuration to see assignments and replication.'); }
    function note(value: string) {
        if (notes.length < 100) { notes.push(value); }
        else if (notes.length === 100) { notes.push('Additional resource scan notes were omitted.'); }
    }
    const owners = index.entries.slice(0, 256);
    if (owners.length < index.entries.length) { note('Inspected the first 256 workspace resources.'); }
    let files = 0, bytes = 0;
    resourceLoop: for (const resource of owners) {
        checkCancelled(token);
        try {
            await localWorkspacePath(resource.folder);
            const snapshot = await readResourceLuaSources(resource.folder.fsPath, token);
            for (const message of snapshot.notes) { note(resource.name + ' · ' + message); }
            for (const script of snapshot.scripts) {
                bytes += Buffer.byteLength(script.source);
                if (++files > 4096 || bytes > 64 * 1024 * 1024 || reads.length >= 40_000) {
                    note('Lua inspection reached the workspace limit of 4,096 files, 64 MiB or 40,000 reads.');
                    break resourceLoop;
                }
                if (files % 16 === 0) { await new Promise<void>(resolve => setImmediate(resolve)); checkCancelled(token); }
                const file = path.join(resource.folder.fsPath, script.path), source = normalized(script.source);
                const found = convarReads({ ...script, source, path: file }, resource.name);
                if (found.length) {
                    digests.set(file, digest(source));
                    const available = 40_000 - reads.length;
                    reads.push(...found.slice(0, available));
                    if (found.length > available) { note('Lua inspection stopped at 40,000 reads.'); break resourceLoop; }
                }
            }
        } catch { checkCancelled(token); note('Could not inspect local resource ' + resource.name + '.'); }
    }
    checkCancelled(token);
    return { groups: groupConvars(reads, config.declarations), complete: config.complete, digests, notes, data };
}
function cursorKey(scan: Scan, editor: vscode.TextEditor, uri?: vscode.Uri): string | undefined {
    const doc = editor.document, file = doc.uri.fsPath;
    if (doc.isDirty || (uri && path.relative(uri.fsPath, file)) || !scan.digests.has(file)
        || digest(normalized(doc.getText())) !== scan.digests.get(file)) { return; }
    const pos = editor.selection.active, offset = doc.offsetAt(pos) - (doc.eol === vscode.EndOfLine.CRLF ? pos.line : 0);
    let key: string | undefined, width = Infinity;
    for (const [id, group] of scan.groups) {
        for (const site of [...group.reads, ...group.declarations]) {
            const size = site.cursorEnd - site.cursorStart;
            if (!path.relative(site.path, file) && site.cursorStart <= offset && offset < site.cursorEnd && size < width) { key = id; width = size; }
        }
    }
    return key;
}
async function navigate(site: ConvarSite, scan: Scan): Promise<void> {
    const source = await readFile(site.path);
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(site.path));
    if (document.isDirty || digest(source) !== scan.digests.get(site.path) || normalized(document.getText()) !== source) {
        throw new Error('Save the source and refresh the explorer before opening this location.');
    }
    const crlf = document.eol === vscode.EndOfLine.CRLF;
    const start = document.positionAt(site.start + (crlf ? site.line : 0));
    const extraLines = source.slice(site.start, site.end).split('\n').length - 1;
    const end = document.positionAt(site.end + (crlf ? site.line + extraLines : 0));
    await vscode.window.showTextDocument(document, { selection: new vscode.Range(start, end), preview: true });
}
function warning(group: ConvarGroup, scan: Scan): boolean {
    return clientConfigWarning(group, scan.complete) && group.reads.some(read => read.side === 'client' && scan.data
        && assetContained(path.join(scan.data, 'resources'), read.path));
}
function details(group: ConvarGroup, scan: Scan): Choice[] {
    const rows: Choice[] = [];
    if (group.declarations.length) {
        rows.push({ label: 'Declarations in exec order', kind: vscode.QuickPickItemKind.Separator });
        for (const [i, site] of group.declarations.entries()) {
            rows.push({ label: site.command + ' ' + site.name + ' ' + site.value, detail: relative(site.path) + ':' + (site.line + 1),
                description: i < group.declarations.length - 1 ? 'overridden' : scan.complete ? 'last declaration' : 'last observed declaration', site });
        }
    }
    if (group.reads.length) {
        rows.push({ label: 'Lua reads', kind: vscode.QuickPickItemKind.Separator });
        for (const site of group.reads) {
            rows.push({ label: site.getter + ' · fallback ' + site.fallback, description: site.resource + ' · ' + site.side,
                detail: relative(site.path) + ':' + (site.line + 1), site });
        }
    }
    rows.push({ label: 'Explorer', kind: vscode.QuickPickItemKind.Separator });
    return rows;
}

export async function runConvarExplorer(index: ResourceIndex, uri: vscode.Uri | undefined, pick: Pick): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    await index.ready;
    let entry = uri && /\.cfg$/i.test(uri.path) ? uri : undefined;
    let key: string | undefined, snapshot: Scan | undefined, useCursor = true;
    while (true) {
        if (!snapshot) {
            let partialSearch = false;
            if (!entry) {
                const candidates = await configCandidates();
                partialSearch = candidates.partial;
                if (candidates.files.length > 1 || candidates.partial && candidates.files.length > 0) {
                    entry = await chooseConfig(candidates, pick); if (!entry) { return; }
                } else { entry = candidates.files[0]; }
            }
            if (entry && (!local(entry) || !vscode.workspace.getWorkspaceFolder(entry) || !/\.cfg$/i.test(entry.path))) {
                throw new Error('Choose a .cfg file inside a local workspace.');
            }
            snapshot = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Inspecting workspace convars', cancellable: true },
                (_, token) => scan(index, entry, token));
            if (!entry && partialSearch) { snapshot.notes.push('Config search was partial. Use Choose configuration to browse for a local file.'); }
            if (useCursor && editor) { key = cursorKey(snapshot, editor, uri); }
            useCursor = false;
        }
        const group = key && snapshot.groups.get(key);
        const cfg = entry ? relative(entry.fsPath) : 'No config selected';
        const title = group ? group.name + ' · ' + (warning(group, snapshot) ? 'Client read · ' : '') + configVisibility(group, snapshot.complete) : 'Convar Explorer';
        let rows: Choice[];
        if (group) { rows = [...details(group, snapshot), back]; }
        else {
            rows = [...snapshot.groups].sort((a, b) => a[0].localeCompare(b[0])).map(([id, item]) => ({
                label: item.name, key: id, description: warning(item, snapshot!) ? 'Client read · no setr in config' : configVisibility(item, snapshot!.complete),
                detail: item.reads.length + ' Lua reads · ' + item.declarations.length + ' declarations',
            }));
        }
        if (snapshot.notes.length) { rows.push({ label: 'Inspection notes (' + snapshot.notes.length + ')', action: 'notes' }); }
        rows.push(refresh, configAction);
        const choice = await pick(rows, { title: title + ' · ' + cfg, placeHolder: group ? 'Select a declaration or Lua read to open its source'
            : snapshot.groups.size ? 'Find a convar' : 'No literal convars found', matchOnDescription: true, matchOnDetail: true, ignoreFocusOut: true });
        if (!choice) { return; }
        if (choice.site) {
            try { await navigate(choice.site, snapshot); return; }
            catch (error) { void vscode.window.showWarningMessage(error instanceof Error ? error.message : 'Refresh the explorer to reopen this source.'); }
        } else if (choice.action === 'notes') {
            await pick(snapshot.notes.map(label => ({ label })), { title: 'Convar Explorer · Inspection notes', ignoreFocusOut: true });
        } else if (choice.action === 'config') {
            const selected = await chooseConfig(await configCandidates(), pick);
            if (selected) { entry = selected; snapshot = undefined; }
        } else if (choice.action === 'refresh') { await index.refresh(); snapshot = undefined; }
        else { key = choice.key; }
    }
}

export async function openConvarExplorer(index: ResourceIndex, uri?: vscode.Uri): Promise<void> {
    try { await runConvarExplorer(index, uri, (items, options) => vscode.window.showQuickPick(items, options)); }
    catch (error) {
        if (!(error instanceof vscode.CancellationError)) {
            void vscode.window.showWarningMessage('Convar Explorer · ' + (error instanceof Error ? error.message : String(error)));
        }
    }
}
