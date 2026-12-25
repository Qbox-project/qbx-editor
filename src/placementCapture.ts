import * as path from 'node:path';
import * as vscode from 'vscode';
import { copyDevelopmentCompanion, readDevelopmentJournal } from './developmentCompanion';
import { MAX_JOURNAL_BYTES, parsePlacementJournal, placementLua, plotPlacement, type PlacementCapture } from './placementCaptureFormat';
import { placementCaptureHtml } from './placementCaptureHtml';
import type { LuaInsertionTarget } from './referenceBrowser';
import type { ResourceIndex } from './resources';

const RESOURCE = 'qbx_editor_capture';
const JOURNAL = 'captures.json';
const SHIPPED_FILES = ['.gitignore', 'client.lua', 'server.lua', 'fxmanifest.lua'];

function bundledFolder(extension: vscode.Uri): vscode.Uri { return vscode.Uri.joinPath(extension, 'resources', RESOURCE); }
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export async function copyPlacementCompanion(extension: vscode.Uri, parent: vscode.Uri): Promise<vscode.Uri> {
    return copyDevelopmentCompanion(extension, parent, RESOURCE, SHIPPED_FILES);
}

export async function installPlacementCompanion(extension: vscode.Uri): Promise<vscode.Uri | undefined> {
    const destination = await vscode.window.showOpenDialog({ canSelectFiles: false, canSelectFolders: true,
        canSelectMany: false, title: 'Choose your development server resources folder', openLabel: 'Install placement companion' });
    if (!destination?.[0]) { return undefined; }
    try {
        const installed = await copyPlacementCompanion(extension, destination[0]);
        void vscode.window.showInformationMessage(`Installed ${installed.fsPath}. Grant your development principal command.qbx_capture and run ensure ${RESOURCE} on the server.`);
        return installed;
    } catch (error) {
        const open = 'Open bundled companion folder';
        if (await vscode.window.showErrorMessage(errorText(error), open) === open) {
            await vscode.commands.executeCommand('revealFileInOS', bundledFolder(extension));
        }
        return undefined;
    }
}

export async function readPlacementJournal(uri: vscode.Uri): Promise<PlacementCapture[]> {
    return parsePlacementJournal(await readDevelopmentJournal(uri, 'placement', MAX_JOURNAL_BYTES));
}

function sameCapture(a: PlacementCapture, b: PlacementCapture): boolean {
    return a.id === b.id && JSON.stringify(a) === JSON.stringify(b);
}

class PlacementReview {
    private journal?: vscode.Uri;
    private watcher?: vscode.FileSystemWatcher;
    private refreshTimer?: ReturnType<typeof setTimeout>;
    private captures: PlacementCapture[] = [];
    private selected?: PlacementCapture;
    private status = '';
    private revision = 0;
    private load = 0;
    private busy = false;
    private disposed = false;
    private readonly subscriptions: vscode.Disposable[] = [];

    constructor(private readonly extension: vscode.Uri, private readonly index: ResourceIndex,
        private readonly panel: vscode.WebviewPanel, private readonly target: LuaInsertionTarget) {
        panel.webview.options = { enableScripts: true, localResourceRoots: [] };
        this.subscriptions.push(panel.webview.onDidReceiveMessage(message => {
            void this.handle(message).catch(error => this.report(errorText(error)));
        }), vscode.workspace.onDidChangeTextDocument(event => {
            if (event.document === target.document && event.contentChanges.length) { this.render(); }
        }), vscode.workspace.onDidCloseTextDocument(document => {
            if (document === target.document) { this.render(); }
        }), panel.onDidDispose(() => {
            this.disposed = true;
            clearTimeout(this.refreshTimer);
            this.watcher?.dispose();
            this.subscriptions.forEach(subscription => subscription.dispose());
        }));
        panel.webview.html = placementCaptureHtml();
    }

    async discover(): Promise<void> {
        try { await this.index.refresh(); }
        catch (error) { this.report(errorText(error)); return; }
        if (this.disposed || this.journal) { return; }
        const bundled = bundledFolder(this.extension);
        const installed = this.index.entries.filter(resource => resource.name === RESOURCE
            && path.relative(resource.folder.fsPath, bundled.fsPath) !== '');
        let folder: vscode.Uri | undefined;
        if (installed.length === 1) { folder = installed[0].folder; }
        if (installed.length > 1) {
            const choice = await vscode.window.showQuickPick(installed.map(resource => ({ label: resource.folder.fsPath, folder: resource.folder })),
                { title: 'Choose the development server placement companion' });
            folder = choice?.folder;
        }
        if (this.disposed || this.journal) { return; }
        if (folder) { await this.watch(vscode.Uri.joinPath(folder, JOURNAL)); }
        else { this.report('Choose your mapped captures.json, or install the companion on your development server.'); }
    }

    private currentTarget(): boolean {
        return !this.target.document.isClosed && this.target.document.languageId === 'lua' && this.target.document.version === this.target.version;
    }

    private report(status: string): void { this.status = status; this.render(); }

    private render(): void {
        if (this.disposed) { return; }
        const target = this.target;
        const selected = this.selected;
        const timestamp = (capture: PlacementCapture) => new Date(capture.capturedAt * 1000).toISOString();
        void this.panel.webview.postMessage({
            type: 'placementView', revision: this.revision,
            journal: this.journal?.fsPath ?? '', status: this.status,
            target: this.currentTarget()
                ? `Lua selection · ${vscode.workspace.asRelativePath(target.document.uri)} · line ${target.selection.start.line + 1}, column ${target.selection.start.character + 1}`
                : 'The Lua document changed or closed. Reopen Placement Capture from the desired Lua selection.',
            options: [...this.captures].reverse().map(c => ({ id: c.id, label: `${c.kind} · ${c.id} · player ${c.playerSource} · ${timestamp(c)}` })),
            selected: selected?.id, canInsert: !!selected && !this.busy && this.currentTarget(),
            identity: selected ? `Player ${selected.playerSource} · session ${selected.sessionId} · ID ${selected.id} · ${timestamp(selected)}` : '',
            lua: selected ? placementLua(selected) : '', plot: selected ? plotPlacement(selected) : [],
        });
    }

    private async watch(journal: vscode.Uri): Promise<void> {
        if (this.disposed) { return; }
        if (journal.scheme !== 'file') { throw new Error('Choose a locally mapped placement journal.'); }
        this.watcher?.dispose();
        clearTimeout(this.refreshTimer);
        this.revision++;
        this.journal = journal;
        this.captures = [];
        this.selected = undefined;
        this.report('Reading placement journal…');
        this.watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.joinPath(journal, '..'),
            // Mapped files may have another name. A literal comparison avoids interpreting their names as glob syntax.
            '*'));
        const changed = (uri: vscode.Uri) => {
            if (path.relative(uri.fsPath, journal.fsPath) !== '') { return; }
            clearTimeout(this.refreshTimer);
            this.refreshTimer = setTimeout(() => { void this.refresh(); }, 80);
        };
        this.watcher.onDidCreate(changed); this.watcher.onDidChange(changed); this.watcher.onDidDelete(changed);
        await this.refresh();
    }

    private async refresh(): Promise<void> {
        const generation = ++this.load;
        const journal = this.journal;
        if (!journal) { return this.discover(); }
        try {
            const captures = await readPlacementJournal(journal);
            if (this.disposed || generation !== this.load) { return; }
            this.captures = captures;
            if (this.selected && !captures.some(capture => sameCapture(capture, this.selected!))) {
                this.revision++;
                this.selected = undefined;
                this.report('The reviewed capture changed or expired. Choose a capture to review.');
            } else {
                this.report(captures.length ? '' : 'Waiting for your first capture. Use /qbx_capture point in game.');
            }
        } catch (error) {
            if (this.disposed || generation !== this.load) { return; }
            this.revision++;
            this.selected = undefined;
            this.captures = [];
            this.report((error as NodeJS.ErrnoException).code === 'ENOENT'
                ? 'Waiting for captures.json. Use /qbx_capture point in game after starting the companion.' : errorText(error));
        }
    }

    private async insert(): Promise<void> {
        const selected = this.selected, journal = this.journal;
        if (!selected || !journal || !this.currentTarget()) { return; }
        const stillCurrent = () => !this.disposed && this.selected === selected && this.journal === journal && this.currentTarget();
        let captures: PlacementCapture[];
        try { captures = await readPlacementJournal(journal); }
        catch (error) {
            if (this.journal === journal) { this.revision++; this.captures = []; this.selected = undefined; }
            throw error;
        }
        if (!captures.some(c => sameCapture(c, selected))) {
            await this.refresh();
            throw new Error('The reviewed capture changed or expired. Choose a capture to review.');
        }
        if (!stillCurrent()) { return; }
        const target = this.target;
        const editor = await vscode.window.showTextDocument(target.document, { viewColumn: target.viewColumn, preserveFocus: false });
        if (!stillCurrent() || editor.document !== target.document) { return; }
        // TextEditor.edit carries the editor's document version across the extension-host boundary.
        const indentation = target.document.lineAt(target.selection.start.line).text.slice(0, target.selection.start.character).match(/^\s*/)?.[0] ?? '';
        const lua = placementLua(selected).replace(/\n/g, '\n' + indentation);
        if (!await editor.edit(edit => edit.replace(target.selection, lua))) { throw new Error('The Lua selection changed. Reopen Placement Capture.'); }
        this.panel.dispose();
    }

    private async handle(message: { type?: string; revision?: number; id?: unknown } | null): Promise<void> {
        if (!message || this.disposed) { return; }
        if (message.type === 'ready') { this.render(); return; }
        if (this.busy) { return; }
        if (message.type === 'select') {
            if (message.revision !== this.revision) { this.render(); return; }
            this.revision++;
            this.selected = this.captures.find(capture => capture.id === message.id);
            this.report('');
            return;
        }
        if (!message.type || !['install', 'map', 'insert', 'refresh'].includes(message.type)) { return; }
        this.busy = true;
        try {
            switch (message.type) {
                case 'refresh': await this.refresh(); break;
                case 'install': {
                    const folder = await installPlacementCompanion(this.extension);
                    if (folder) { await this.watch(vscode.Uri.joinPath(folder, JOURNAL)); }
                    break;
                }
                case 'map': {
                    const files = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
                        title: 'Choose the mapped qbx_editor_capture journal', filters: { 'Placement journal': ['json'] }, openLabel: 'Watch journal' });
                    if (files?.[0]) { await this.watch(files[0]); }
                    break;
                }
                case 'insert':
                    if (message.revision === this.revision && message.id === this.selected?.id) { await this.insert(); }
                    break;
            }
        } finally { this.busy = false; this.render(); }
    }
}

export async function openPlacementCapture(extension: vscode.Uri, index: ResourceIndex, existingPanel?: vscode.WebviewPanel): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'lua' || editor.document.isClosed) {
        void vscode.window.showInformationMessage('Open a Lua file and place the cursor where the capture belongs.');
        return;
    }
    const target: LuaInsertionTarget = { document: editor.document, selection: editor.selection, version: editor.document.version, viewColumn: editor.viewColumn };
    const panel = existingPanel ?? vscode.window.createWebviewPanel('qbxLua.placementCapture', 'Placement Capture', vscode.ViewColumn.Beside);
    const review = new PlacementReview(extension, index, panel, target);
    await review.discover();
}
