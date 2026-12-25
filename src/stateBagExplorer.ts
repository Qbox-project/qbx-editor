import { createHash, randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { assetContained, readAssetBytes } from './assetInventory';
import { readResourceLuaSources, RESOURCE_LUA_LIMITS } from './resourceLuaSources';
import type { Resource, ResourceIndex } from './resources';
import { stateBagHtml } from './stateBagHtml';
import { buildStateBagIndex, type StateBagReference } from './stateBagIndex';
import type { StateBagChoice, StateBagLocation, StateBagView } from './stateBagView';

const limits = { resources: 128, files: 2048, bytes: 32 * 1024 * 1024, references: 20_000, notes: 60 };
const pageSize = 30;
interface Cursor { uri: vscode.Uri; offset: number; digest: string }
interface Source { resource: Resource; label: string; path: string; digest: string }
interface Entry { ref: StateBagReference; file: Source }
interface Group { identity: string; choice: StateBagChoice; ids: number[] }
interface Scan {
    groups: Group[]; byIdentity: Map<string, Group>; entries: Entry[]; notes: string[];
    resources: number; files: number; cursorKey?: string;
}

function digest(source: string): string { return createHash('sha256').update(source).digest('hex'); }
// VS Code chooses one line ending for the entire document, even in a mixed-ending Lua file.
function editorText(source: string): string { return source.replace(/\r\n?/g, '\n'); }
function captureCursor(editor: vscode.TextEditor): Cursor | undefined {
    if (editor.document.isDirty || editor.document.uri.scheme !== 'file' || !/\.lua$/i.test(editor.document.uri.path)) { return; }
    const doc = editor.document, position = editor.selection.active;
    if (doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) > RESOURCE_LUA_LIMITS.fileBytes) { return; }
    return { uri: doc.uri, offset: doc.offsetAt(position) - (doc.eol === vscode.EndOfLine.CRLF ? position.line : 0),
        digest: digest(editorText(doc.getText())) };
}
function bounded(value: string): string { return value.length > 512 ? value.slice(0, 511) + '…' : value; }
function identity(ref: StateBagReference): string { return ref.keyKind === 'literal' ? 'key:' + ref.key : ref.keyKind; }

async function workspaceRoot(resource: Resource): Promise<string> {
    const folder = vscode.workspace.getWorkspaceFolder(resource.folder)?.uri;
    if (!folder || folder.scheme !== 'file' || resource.folder.scheme !== 'file' || !assetContained(folder.fsPath, resource.folder.fsPath)) {
        throw new Error('The resource is outside the local workspace.');
    }
    const [workspace, root] = await Promise.all([realpath(folder.fsPath), realpath(resource.folder.fsPath)]);
    if (!assetContained(workspace, root) || path.relative(root, path.resolve(workspace, path.relative(folder.fsPath, resource.folder.fsPath)))) {
        throw new Error('The resource folder resolves through a symbolic link.');
    }
    return root;
}

async function scanWorkspace(index: ResourceIndex, token: vscode.CancellationToken, cursor?: Cursor): Promise<Scan> {
    await index.ready;
    const scan: Scan = { groups: [], byIdentity: new Map(), entries: [], notes: [], resources: 0, files: 0 };
    const resources = index.entries, owners = resources.slice(0, limits.resources);
    const names = new Set<string>(), duplicates = new Set<string>();
    for (const resource of owners) {
        if (names.has(resource.name)) { duplicates.add(resource.name); }
        names.add(resource.name);
    }
    const note = (message: string) => {
        if (scan.notes.length < limits.notes) { scan.notes.push(bounded(message)); }
        else if (scan.notes.length === limits.notes) { scan.notes.push('Additional scan notes were omitted.'); }
    };
    let bytes = 0, limit: string | undefined;
    resourcesLoop: for (const resource of owners) {
        if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
        const label = duplicates.has(resource.name) ? vscode.workspace.asRelativePath(resource.folder, true) : resource.name;
        try {
            const snapshot = await readResourceLuaSources(await workspaceRoot(resource), token);
            scan.resources++;
            for (const message of snapshot.notes) { note(label + ' — ' + message); }
            for (const script of snapshot.scripts) {
                if (scan.files % 12 === 0) { await new Promise<void>(resolve => setImmediate(resolve)); }
                if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
                bytes += Buffer.byteLength(script.source);
                if (scan.files >= limits.files || bytes > limits.bytes) {
                    limit = 'Workspace scanning stopped at the 2,048-file or 32 MiB Lua source limit.';
                    break resourcesLoop;
                }
                scan.files++;
                const source = editorText(script.source), notes: string[] = [];
                const refs = buildStateBagIndex({ scripts: [{ ...script, source }], manifestExports: [], notes: [] }, notes);
                for (const message of notes) { note(label + ' — ' + message); }
                if (!refs.length) { continue; }
                const file: Source = { resource, label, path: script.path, digest: digest(source) };
                const atCursor = cursor && file.digest === cursor.digest && !path.relative(
                    path.join(resource.folder.fsPath, script.path), cursor.uri.fsPath);
                for (const ref of refs) {
                    if (scan.entries.length === limits.references) {
                        limit = 'Workspace scanning stopped at the 20,000-reference limit.';
                        break resourcesLoop;
                    }
                    const key = identity(ref);
                    let group = scan.byIdentity.get(key);
                    if (!group) {
                        const name = ref.keyKind === 'wildcard' ? 'All-key handlers'
                            : ref.keyKind === 'dynamic' ? 'Dynamic keys' : bounded(ref.key || '""');
                        group = { identity: key, ids: [], choice: { id: scan.groups.length, label: name, kind: ref.keyKind, count: 0 } };
                        scan.byIdentity.set(key, group); scan.groups.push(group);
                    }
                    group.ids.push(scan.entries.length); group.choice.count++;
                    scan.entries.push({ ref, file });
                    if (atCursor && ref.keyKind === 'literal' && ref.start <= cursor.offset && cursor.offset < ref.end) { scan.cursorKey = key; }
                }
            }
        } catch (reason) {
            if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
            note(label + ' — ' + (reason instanceof Error ? reason.message : String(reason)));
        }
    }
    if (limit) { scan.notes.unshift(limit); }
    if (resources.length > owners.length) { scan.notes.unshift(`Scanned the first ${owners.length} of ${resources.length} workspace resources.`); }
    scan.groups.sort((a, b) => Number(a.choice.kind !== 'literal') - Number(b.choice.kind !== 'literal') || a.identity.localeCompare(b.identity));
    return scan;
}

function display(entry: Entry, id: number): StateBagLocation {
    const { ref, file } = entry;
    const scope = ref.bag !== 'handler' ? ref.bag : ref.bagFilterKind === 'literal' ? 'Filter: ' + bounded(JSON.stringify(ref.bagFilter))
        : ref.bagFilterKind === 'wildcard' ? 'Any bag' : 'Dynamic bag filter';
    const coverage = ref.keyKind === 'wildcard' ? 'All keys' : ref.keyKind === 'dynamic' ? 'Dynamic key' : '';
    return { id, resource: file.label, path: ref.path, line: ref.line, column: ref.column, side: ref.side,
        operation: ref.operation, replication: ref.replication, scope, coverage };
}

/** Revalidate resource ownership, file identity, saved contents and the open editor buffer. */
async function navigate(index: ResourceIndex, entry: Entry, current: () => boolean): Promise<void> {
    const { file, ref } = entry;
    const uri = vscode.Uri.joinPath(file.resource.folder, ...file.path.split('/'));
    const owner = await index.owner(uri);
    if (!owner || owner.folder.toString() !== file.resource.folder.toString()) { throw new Error('The Lua file has left its workspace resource. Refresh the explorer.'); }
    const root = await workspaceRoot(owner);
    if (path.relative(await realpath(uri.fsPath), path.join(root, file.path))) { throw new Error('The Lua source path has changed. Refresh the explorer.'); }
    const bytes = await readAssetBytes(root, file.path, RESOURCE_LUA_LIMITS.fileBytes);
    const saved = editorText(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (digest(saved) !== file.digest) { throw new Error('The saved Lua source has changed. Refresh the explorer.'); }
    if (!current()) { return; }
    const document = await vscode.workspace.openTextDocument(uri);
    if (!current() || document.isClosed) { return; }
    if (document.isDirty || editorText(document.getText()) !== saved) { throw new Error('Save the current Lua editor and refresh to navigate to this reference.'); }
    const start = new vscode.Position(ref.line, ref.column);
    const lines = saved.slice(ref.start, ref.end).split('\n');
    const end = new vscode.Position(start.line + lines.length - 1, (lines.length === 1 ? start.character : 0) + lines[lines.length - 1].length);
    await vscode.window.showTextDocument(document, { selection: new vscode.Range(start, end), viewColumn: vscode.ViewColumn.One, preview: true });
}

export class StateBagExplorer {
    private readonly subscriptions: vscode.Disposable[] = [];
    private generation = 0;
    private phase: StateBagView['phase'] = 'loading';
    private scan?: Scan;
    private selected?: string;
    private query = '';
    private keyStart = 0;
    private locationStart = 0;
    private error?: string;
    private cursor?: Cursor;
    private running?: Promise<void>;
    private token?: vscode.CancellationTokenSource;
    private navigation = 0;
    private timer?: ReturnType<typeof setTimeout>;
    private disposed = false;
    private view?: StateBagView;

    constructor(private readonly index: ResourceIndex, private readonly panel: vscode.WebviewPanel) {
        const dist = vscode.Uri.joinPath(vscode.extensions.getExtension('qbox.qbx-lua')!.extensionUri, 'dist');
        panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [dist] };
        const changed = (uri: vscode.Uri) => { if (index.containing(uri)) { this.schedule(); } };
        const watcher = vscode.workspace.createFileSystemWatcher('**/*.lua');
        this.subscriptions.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
            vscode.workspace.onDidSaveTextDocument(doc => { if (/\.lua$/i.test(doc.uri.path)) { changed(doc.uri); } }),
            index.onDidChange(() => this.schedule()), panel.onDidDispose(() => this.dispose()),
            panel.webview.onDidReceiveMessage(message => {
                void this.handle(message).catch(reason => {
                    if (!this.disposed && message?.generation === this.generation) {
                        this.error = reason instanceof Error ? reason.message : String(reason); this.publish();
                    }
                });
            }));
        panel.webview.html = stateBagHtml(panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, 'stateBagWebview.js')).toString(), randomBytes(16).toString('hex'));
    }

    private schedule(): void {
        if (this.timer) { clearTimeout(this.timer); }
        this.timer = setTimeout(() => { void this.refresh(); }, 180);
    }

    refresh(editor?: vscode.TextEditor): Promise<void> {
        if (this.disposed) { return Promise.resolve(); }
        if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
        if (editor) { this.cursor = captureCursor(editor); }
        this.generation++; this.token?.cancel();
        this.scan = undefined; this.phase = 'loading'; this.error = undefined; this.publish();
        if (!this.running) { this.running = this.scanPending(); }
        return this.running;
    }

    private async scanPending(): Promise<void> {
        try {
            while (!this.disposed) {
                const generation = this.generation, token = new vscode.CancellationTokenSource();
                this.token = token;
                try {
                    const result = await scanWorkspace(this.index, token.token, this.cursor);
                    if (generation !== this.generation || this.disposed) { continue; }
                    this.scan = result; this.phase = 'ready';
                    if (result.cursorKey) { this.selected = result.cursorKey; this.query = ''; this.locationStart = 0; }
                    else if (this.selected && !result.byIdentity.has(this.selected)) {
                        this.selected = undefined; this.error = 'The selected key is no longer present in the saved Lua sources.';
                    } else if (!this.selected) { this.selected = result.groups[0]?.identity; }
                    this.cursor = undefined;
                    if (result.cursorKey) { this.keyStart = Math.floor(result.groups.findIndex(g => g.identity === this.selected) / pageSize) * pageSize; }
                } catch (reason) {
                    if (generation !== this.generation || this.disposed) { continue; }
                    this.phase = 'error'; this.error = reason instanceof Error ? reason.message : String(reason);
                } finally { token.dispose(); this.token = undefined; }
                this.publish();
                break;
            }
        } finally { this.running = undefined; }
    }

    private publish(): void {
        if (this.disposed) { return; }
        const scan = this.scan, query = this.query.toLowerCase();
        const groups = scan?.groups.filter(g => (g.choice.kind === 'literal' ? g.identity.slice(4) : g.choice.label).toLowerCase().includes(query)) ?? [];
        const selected = this.selected ? scan?.byIdentity.get(this.selected) : undefined;
        const ids = selected?.choice.kind === 'literal' ? selected.ids.concat(scan?.byIdentity.get('wildcard')?.ids ?? []) : selected?.ids ?? [];
        const lastPage = (total: number) => Math.max(0, Math.floor((total - 1) / pageSize) * pageSize);
        const keyStart = Math.min(this.keyStart, lastPage(groups.length)), locationStart = Math.min(this.locationStart, lastPage(ids.length));
        if (scan) { this.keyStart = keyStart; this.locationStart = locationStart; }
        const status = !scan ? this.phase === 'loading' ? 'Reading saved workspace Lua…' : 'Could not scan workspace Lua.'
            : !this.index.entries.length ? 'No FiveM resources found. Open a workspace containing fxmanifest.lua or __resource.lua.'
            : `${scan.entries.length} references · ${scan.files} saved Lua files inspected · ${scan.resources} resources inspected`;
        this.view = { generation: this.generation, phase: this.phase, query: this.query, status, error: this.error,
            selected: selected?.choice, notes: scan?.notes ?? [], dynamicCount: scan?.byIdentity.get('dynamic')?.ids.length ?? 0,
            keys: { start: keyStart, total: groups.length, rows: groups.slice(keyStart, keyStart + pageSize).map(g => g.choice) },
            locations: { start: locationStart, total: ids.length, rows: ids.slice(locationStart, locationStart + pageSize).map(id => display(scan!.entries[id], id)) } };
        void this.panel.webview.postMessage({ type: 'state', data: this.view });
    }

    private async handle(message: unknown): Promise<void> {
        if (this.disposed || !message || typeof message !== 'object') { return; }
        const request = message as Record<string, unknown>, view = this.view;
        if (request.type === 'ready') { this.publish(); return; }
        if (request.type === 'refresh') { await this.index.refresh(); await this.refresh(); return; }
        if (!view || request.generation !== this.generation || !this.scan) { return; }
        if (request.type === 'search' && typeof request.query === 'string') {
            this.query = request.query.slice(0, 512); this.keyStart = 0;
        } else if (request.type === 'select' && view.keys.rows.some(g => g.id === request.id)) {
            this.selected = this.scan.groups.find(g => g.choice.id === request.id)?.identity;
            this.locationStart = 0; this.error = undefined;
        } else if (request.type === 'page' && (request.section === 'keys' || request.section === 'locations')
            && (request.direction === 1 || request.direction === -1)) {
            const page = view[request.section], next = page.start + pageSize * request.direction;
            if (next < 0 || next >= page.total) { return; }
            if (request.section === 'keys') { this.keyStart = next; } else { this.locationStart = next; }
        } else if (request.type === 'openSource' && typeof request.id === 'number' && view.locations.rows.some(row => row.id === request.id)) {
            const navigation = ++this.navigation;
            const current = () => !this.disposed && this.view === view && this.navigation === navigation;
            try { await navigate(this.index, this.scan.entries[request.id], current); }
            catch (reason) {
                if (current()) { this.error = reason instanceof Error ? reason.message : String(reason); this.publish(); }
            }
            return;
        } else { return; }
        this.publish();
    }

    private dispose(): void {
        this.disposed = true; this.token?.cancel();
        if (this.timer) { clearTimeout(this.timer); }
        this.subscriptions.forEach(subscription => subscription.dispose());
    }
}

let active: { panel: vscode.WebviewPanel; explorer: StateBagExplorer } | undefined;
export async function openStateBagExplorer(index: ResourceIndex): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!active) {
        const panel = vscode.window.createWebviewPanel('qbxLua.stateBagExplorer', 'State bag explorer', vscode.ViewColumn.Beside);
        active = { panel, explorer: new StateBagExplorer(index, panel) };
        panel.onDidDispose(() => { if (active?.panel === panel) { active = undefined; } });
    } else { active.panel.reveal(); }
    await active.explorer.refresh(editor);
}
