import * as path from 'node:path';
import * as vscode from 'vscode';
import { copyDevelopmentCompanion, readDevelopmentJournal } from './developmentCompanion';
import { MAX_INSPECTOR_BYTES, parseEntityJournal, type EntitySnapshot } from './entityInspectorFormat';
import { entityInspectorHtml, snapshotComparison, snapshotLabel } from './entityInspectorHtml';
import type { ResourceIndex } from './resources';

const RESOURCE = 'qbx_editor_inspect';
const JOURNAL = 'snapshots.json';
const FILES = ['.gitignore', 'sample.lua', 'journal.lua', 'server.lua', 'client.lua', 'fxmanifest.lua'];
const bundle = (extension: vscode.Uri) => vscode.Uri.joinPath(extension, 'resources', RESOURCE);
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export function copyEntityInspectorCompanion(extension: vscode.Uri, parent: vscode.Uri): Promise<vscode.Uri> {
    return copyDevelopmentCompanion(extension, parent, RESOURCE, FILES);
}

export async function installEntityInspectorCompanion(extension: vscode.Uri): Promise<vscode.Uri | undefined> {
    const folders = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
        title: 'Choose your development server resources folder', openLabel: 'Install inspector companion' });
    if (!folders?.[0]) { return undefined; }
    try {
        const installed = await copyEntityInspectorCompanion(extension, folders[0]);
        void vscode.window.showInformationMessage(`Installed ${installed.fsPath}. Grant your development principal command.qbx_inspect and run ensure ${RESOURCE} on the server.`);
        return installed;
    } catch (error) {
        const open = 'Open bundled companion folder';
        if (await vscode.window.showErrorMessage(errorText(error), open) === open) {
            await vscode.commands.executeCommand('revealFileInOS', bundle(extension));
        }
        return undefined;
    }
}

export async function readEntityJournal(uri: vscode.Uri): Promise<EntitySnapshot[]> {
    return parseEntityJournal(await readDevelopmentJournal(uri, 'entity inspector', MAX_INSPECTOR_BYTES));
}

class InspectorPanel {
    private journal?: vscode.Uri;
    private watcher?: vscode.FileSystemWatcher;
    private timer?: ReturnType<typeof setTimeout>;
    private snapshots: EntitySnapshot[] = [];
    private selected?: string;
    private status = '';
    private revision = 0;
    private readGeneration = 0;
    private disposed = false;
    private busy = false;

    constructor(private readonly extension: vscode.Uri, private readonly index: ResourceIndex, private readonly panel: vscode.WebviewPanel) {
        panel.webview.options = { enableScripts: true, localResourceRoots: [] };
        const messages = panel.webview.onDidReceiveMessage(message => {
            void this.handle(message).catch(error => this.report(errorText(error)));
        });
        panel.onDidDispose(() => {
            this.disposed = true;
            clearTimeout(this.timer);
            this.watcher?.dispose();
            messages.dispose();
        });
        panel.webview.html = entityInspectorHtml();
    }

    private report(status: string): void {
        this.status = status;
        this.render();
    }

    private render(): void {
        if (this.disposed) { return; }
        const snapshot = this.snapshots.find(item => item.id === this.selected);
        void this.panel.webview.postMessage({ type: 'entityView', journal: this.journal?.fsPath ?? '', status: this.status,
            revision: this.revision, options: [...this.snapshots].reverse().map(item => ({ id: item.id, label: snapshotLabel(item) })),
            selected: snapshot?.id, detail: snapshot && snapshotComparison(snapshot) });
    }

    async open(uri?: vscode.Uri): Promise<void> {
        try {
            if (uri) { await this.watch(uri); return; }
            await this.index.refresh();
            if (this.disposed || this.journal) { return; }
            const installed = this.index.entries.filter(item => item.name === RESOURCE && item.folder.scheme === 'file'
                && path.relative(bundle(this.extension).fsPath, item.folder.fsPath) !== '');
            let folder = installed[0]?.folder;
            if (installed.length > 1) {
                const choice = await vscode.window.showQuickPick(installed.map(item => ({ label: item.folder.fsPath, folder: item.folder })),
                    { title: 'Choose the development server inspector companion' });
                if (!choice) { return this.report('Choose your mapped snapshots.json to inspect a capture.'); }
                folder = choice.folder;
            }
            if (this.disposed || this.journal) { return; }
            if (folder) { await this.watch(vscode.Uri.joinPath(folder, JOURNAL)); }
            else { this.report('Choose your mapped snapshots.json or install the companion on your development server.'); }
        } catch (error) { this.report(errorText(error)); }
    }

    private async watch(journal: vscode.Uri): Promise<void> {
        if (this.disposed) { return; }
        if (journal.scheme !== 'file') { throw new Error('Choose a locally mapped entity inspector journal.'); }
        this.watcher?.dispose();
        clearTimeout(this.timer);
        this.journal = journal;
        this.selected = undefined;
        this.snapshots = [];
        this.revision++;
        this.report('Reading snapshots…');
        // Watch the containing folder so replacing the journal also triggers a refresh.
        this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(journal, '..'), '*'));
        const changed = (uri: vscode.Uri) => {
            if (this.disposed || journal !== this.journal || path.relative(journal.fsPath, uri.fsPath) !== '') { return; }
            clearTimeout(this.timer);
            this.timer = setTimeout(() => { void this.refresh(); }, 80);
        };
        this.watcher.onDidCreate(changed);
        this.watcher.onDidChange(changed);
        this.watcher.onDidDelete(changed);
        await this.refresh();
    }

    private async refresh(): Promise<void> {
        const journal = this.journal;
        if (!journal) { return this.open(); }
        const generation = ++this.readGeneration;
        try {
            const snapshots = await readEntityJournal(journal);
            if (this.disposed || generation !== this.readGeneration) { return; }
            this.revision++;
            this.snapshots = snapshots;
            const expired = this.selected && !snapshots.some(item => item.id === this.selected);
            if (!this.selected || expired) { this.selected = snapshots.at(-1)?.id; }
            this.report(!snapshots.length ? 'Waiting for the first snapshot. Use /qbx_inspect in game.'
                : expired ? 'The selected snapshot expired. Showing the latest snapshot.' : '');
        } catch (error) {
            if (this.disposed || generation !== this.readGeneration) { return; }
            this.revision++;
            this.selected = undefined;
            this.snapshots = [];
            this.report((error as NodeJS.ErrnoException).code === 'ENOENT'
                ? 'Waiting for snapshots.json. Capture an entity with /qbx_inspect in game.' : errorText(error));
        }
    }

    private async handle(message: { type?: string; revision?: number; id?: unknown } | null): Promise<void> {
        if (!message || this.disposed) { return; }
        if (message.type === 'ready') { return this.render(); }
        if (message.type === 'select') {
            if (message.revision !== this.revision || !this.snapshots.some(item => item.id === message.id)) { return this.render(); }
            this.selected = message.id as string;
            return this.report('');
        }
        if (this.busy) { return; }
        this.busy = true;
        try {
            switch (message.type) {
                case 'refresh': await this.refresh(); break;
                case 'install': {
                    const folder = await installEntityInspectorCompanion(this.extension);
                    if (folder) { await this.watch(vscode.Uri.joinPath(folder, JOURNAL)); }
                    break;
                }
                case 'map': {
                    const files = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
                        title: 'Choose the mapped entity inspector journal', filters: { 'Entity inspector journal': ['json'] }, openLabel: 'Watch journal' });
                    if (files?.[0]) { await this.watch(files[0]); }
                    break;
                }
            }
        } finally { this.busy = false; }
    }
}

export async function openEntityInspector(extensionUri: vscode.Uri, index: ResourceIndex, journalUri?: vscode.Uri,
    existingPanel?: vscode.WebviewPanel): Promise<void> {
    const panel = existingPanel ?? vscode.window.createWebviewPanel('qbxLua.entityInspector', 'OneSync Entity Inspector', vscode.ViewColumn.Active);
    await new InspectorPanel(extensionUri, index, panel).open(journalUri);
}
