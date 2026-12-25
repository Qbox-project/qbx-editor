import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { EditorDefinitionRequests } from './editorDefinitionRequests';
import { message, readBounded, record, watchFile } from './assetFiles';
import { isSameAssetFile, writeBinaryAsset } from './binaryFileWrite';
import { getGxt2Html } from './gxt2Html';
import { checkGxt2Size, formatGxt2Hash, GXT2_PAGE_SIZE, gxt2Difference, gxt2Key, gxt2TextLength,
    MAX_GXT2_BYTES, MAX_GXT2_QUERY, readGxt2, searchGxt2, writeGxt2, type Gxt2Filter, type Gxt2Table } from './gxt2Format';

type EditEvents = vscode.EventEmitter<vscode.CustomDocumentEditEvent<vscode.CustomDocument>>;
type Comparison = { name: string; entries: Map<number, string> };
const BACKUP_MAGIC = Buffer.from('QGXB1');
const BACKUP_HEADER = BACKUP_MAGIC.length + 32;
const digest = (data: Buffer): Buffer => createHash('sha256').update(data).digest();
const definitions = new EditorDefinitionRequests<number>('qbxLua.gxt2Editor');

export function openLabelDefinition(uri: vscode.Uri, hash: number): Promise<void> {
    return definitions.open(uri, hash);
}

async function readFile(uri: vscode.Uri, limit = MAX_GXT2_BYTES): Promise<Buffer> {
    if (uri.scheme !== 'file') {
        const bytes = await readBounded(uri, limit);
        if (bytes.length > limit) { throw new Error('GXT2 file exceeds the 64 MiB limit.'); }
        return bytes;
    }
    const handle = await open(uri.fsPath, 'r');
    try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > limit) { throw new Error('Choose a GXT2 file of at most 64 MiB.'); }
        const data = Buffer.allocUnsafe(info.size);
        let offset = 0;
        while (offset < data.length) {
            const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
            if (!bytesRead) { throw new Error('GXT2 file changed while reading.'); }
            offset += bytesRead;
        }
        const after = await handle.stat();
        if (after.size !== info.size || after.mtimeMs !== info.mtimeMs) { throw new Error('GXT2 file changed while reading.'); }
        return data;
    } finally { await handle.close(); }
}

function checkCancelled(token?: vscode.CancellationToken): void {
    if (token?.isCancellationRequested) { throw new vscode.CancellationError(); }
}

function preview(value: string | undefined): string | undefined {
    if (value === undefined || value.length <= 256) { return value; }
    const end = /[\uD800-\uDBFF]/.test(value[255]) ? 255 : 256;
    return value.slice(0, end) + '…';
}

function displayPath(uri: vscode.Uri): string {
    return uri.path.split('/').filter(Boolean).slice(-2).join('/') || path.posix.basename(uri.path);
}

export class Gxt2Document implements vscode.CustomDocument {
    private tip = Symbol();
    private savedTip?: symbol;
    private rawTip = this.tip;
    private readonly labels = new Map<number, string>();
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChange = this.changed.event;
    private readonly watcher: vscode.Disposable;
    private io: Promise<void> = Promise.resolve();
    private generation = 0;
    private comparing = 0;
    private comparison?: Comparison;
    private cache?: { query: string; filter: Gxt2Filter; result: ReturnType<typeof searchGxt2> };
    private disposed = false;
    revision = 0;

    private constructor(readonly uri: vscode.Uri, private readonly edits: EditEvents, private raw: Buffer,
        private diskHash: Buffer, private table: Gxt2Table) {
        if (diskHash.equals(digest(raw))) { this.savedTip = this.tip; }
        this.watcher = watchFile(uri, () => {
            void this.serial(async () => {
                if (!this.disposed && this.tip === this.savedTip) { await this.reload(false); }
            }).catch(error => {
                if (!this.disposed) { void vscode.window.showWarningMessage(`Could not reload ${displayPath(uri)}. ${message(error)}`); }
            });
        });
    }

    static async open(uri: vscode.Uri, context: vscode.CustomDocumentOpenContext, edits: EditEvents,
        token?: vscode.CancellationToken): Promise<Gxt2Document> {
        checkCancelled(token);
        let raw: Buffer, diskHash: Buffer;
        if (context.backupId) {
            const backup = await readFile(vscode.Uri.parse(context.backupId), MAX_GXT2_BYTES + BACKUP_HEADER);
            if (backup.length < BACKUP_HEADER || !backup.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) {
                throw new Error('Invalid GXT2 editor backup.');
            }
            diskHash = backup.subarray(BACKUP_MAGIC.length, BACKUP_HEADER);
            raw = backup.subarray(BACKUP_HEADER);
        } else {
            raw = await readFile(uri);
            diskHash = digest(raw);
        }
        checkCancelled(token);
        return new Gxt2Document(uri, edits, raw, diskHash, readGxt2(raw));
    }

    private serial(work: () => Promise<void>): Promise<void> {
        const pending = this.io.then(work);
        this.io = pending.catch(() => undefined);
        return pending;
    }
    private notify(): void { this.cache = undefined; this.revision++; this.changed.fire(); }
    private contents(): Buffer { return this.rawTip === this.tip ? this.raw : writeGxt2(this.table.entries); }

    private search(query: string, filter: Gxt2Filter) {
        query = query.slice(0, MAX_GXT2_QUERY);
        if (!this.cache || this.cache.query !== query || this.cache.filter !== filter) {
            const result = searchGxt2(this.table.entries, this.comparison?.entries, this.labels, query, filter);
            this.cache = { query, filter, result };
        }
        return this.cache.result;
    }

    pageContaining(hash: number): number {
        const index = this.search('', 'all').matches.indexOf(hash);
        if (index < 0 || !this.table.entries.has(hash)) { throw new Error('This label no longer exists in the text dictionary.'); }
        return Math.floor(index / GXT2_PAGE_SIZE);
    }

    view(query = '', filter: Gxt2Filter = 'all', page = 0) {
        const { matches, counts } = this.search(query, filter);
        const pages = Math.ceil(matches.length / GXT2_PAGE_SIZE);
        page = Math.max(0, Math.min(Number.isSafeInteger(page) ? page : 0, pages - 1));
        const rows = matches.slice(page * GXT2_PAGE_SIZE, (page + 1) * GXT2_PAGE_SIZE).map(hash => {
            const current = this.table.entries.get(hash), compared = this.comparison?.entries.get(hash);
            return { key: formatGxt2Hash(hash), label: this.labels.get(hash), current: preview(current), compared: preview(compared),
                difference: this.comparison && gxt2Difference(current, compared) };
        });
        return { type: 'state', revision: this.revision, title: displayPath(this.uri), comparison: this.comparison?.name,
            counts, total: matches.length, pages, page, rows };
    }

    entry(key: string) {
        const { hash } = gxt2Key(key);
        const current = this.table.entries.get(hash), compared = this.comparison?.entries.get(hash);
        if (current === undefined && compared === undefined) { throw new Error('This GXT2 entry no longer exists.'); }
        return { key: formatGxt2Hash(hash), label: this.labels.get(hash), current, compared };
    }

    async compare(uri: vscode.Uri): Promise<void> {
        const request = ++this.comparing;
        const table = readGxt2(await readFile(uri));
        if (this.disposed || request !== this.comparing) { return; }
        this.comparison = { entries: table.entries, name: displayPath(uri) };
        this.notify();
    }
    clearComparison(): void { this.comparing++; this.comparison = undefined; this.notify(); }

    change(key: string, text: string, add: boolean): void {
        const { hash, label } = gxt2Key(key), previous = this.table.entries.get(hash);
        if (add && previous !== undefined) { throw new Error(`An entry with hash ${formatGxt2Hash(hash)} already exists.`); }
        if (!add && previous === undefined) { throw new Error('There is no entry with that label or hash to edit.'); }
        if (previous === text) { return; }
        const beforeSize = this.table.encodedSize;
        const afterSize = beforeSize + gxt2TextLength(text) + (add ? 9 : -Buffer.byteLength(previous!));
        checkGxt2Size(this.table.entries.size + (add ? 1 : 0), afterSize);
        const oldLabel = this.labels.get(hash), before = this.tip, after = Symbol();
        const apply = (expected: symbol, tip: symbol, size: number, value: string | undefined, name: string | undefined) => {
            if (this.disposed || this.tip !== expected) { throw new Error('The GXT2 document changed since this edit.'); }
            if (value === undefined) { this.table.entries.delete(hash); } else { this.table.entries.set(hash, value); }
            if (name === undefined) { this.labels.delete(hash); } else { this.labels.set(hash, name); }
            this.table.encodedSize = size;
            this.tip = tip;
            this.notify();
        };
        const redo = () => apply(before, after, afterSize, text, label ?? oldLabel);
        redo();
        this.edits.fire({ document: this, label: `${add ? 'Add' : 'Edit'} ${label ?? formatGxt2Hash(hash)}`,
            undo: () => apply(after, before, beforeSize, previous, oldLabel), redo });
    }

    private async reload(explicit: boolean, token?: vscode.CancellationToken): Promise<void> {
        const tip = this.tip;
        const bytes = await readFile(this.uri);
        checkCancelled(token);
        if (this.disposed || this.tip !== tip) {
            if (explicit) { throw new Error('The GXT2 document was edited while reverting.'); }
            return;
        }
        const diskHash = digest(bytes);
        if (!explicit && diskHash.equals(this.diskHash)) { return; }
        this.table = readGxt2(bytes);
        this.diskHash = diskHash;
        this.raw = bytes;
        this.rawTip = this.savedTip = this.tip = Symbol();
        this.labels.clear();
        this.generation++;
        this.notify();
    }
    revert(token?: vscode.CancellationToken): Promise<void> { return this.serial(() => this.reload(true, token)); }

    save(target = this.uri, token?: vscode.CancellationToken): Promise<void> {
        checkCancelled(token);
        const bytes = this.contents(), tip = this.tip, generation = this.generation;
        return this.serial(async () => {
            const original = await isSameAssetFile(this.uri, target);
            const check = async () => {
                if (original) {
                    const fresh = await readFile(this.uri).catch(() => undefined);
                    if (!fresh || !this.diskHash.equals(digest(fresh))) {
                        throw new Error('The GXT2 file changed on disk. Use Save As to keep your edits or Revert File to load the disk version.');
                    }
                }
                checkCancelled(token);
                if (generation !== this.generation || this.disposed) { throw new Error('The GXT2 document was closed or reloaded before saving.'); }
            };
            if (original && this.savedTip === tip) { await check(); return; }
            await writeBinaryAsset(target, bytes, check);
            if (original) { this.raw = bytes; this.diskHash = digest(bytes); this.rawTip = this.savedTip = tip; }
        });
    }

    async backup(destination: vscode.Uri, token?: vscode.CancellationToken): Promise<vscode.CustomDocumentBackup> {
        const bytes = this.contents(), generation = this.generation;
        await this.serial(async () => {
            const backup = Buffer.concat([BACKUP_MAGIC, this.diskHash, bytes]);
            await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(destination, '..'));
            await writeBinaryAsset(destination, backup, async () => {
                checkCancelled(token);
                if (generation !== this.generation || this.disposed) { throw new Error('The GXT2 document was closed or reloaded before backup.'); }
            });
        });
        return { id: destination.toString(), delete: () => { void vscode.workspace.fs.delete(destination).then(undefined, () => undefined); } };
    }
    dispose(): void { this.disposed = true; this.watcher.dispose(); this.changed.dispose(); }
}

function showGxt2Editor(doc: Gxt2Document, panel: vscode.WebviewPanel): void {
    panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [] };
    let query = '', filter: Gxt2Filter = 'all', page = 0, choosingFile = false, disposed = false;
    const send = (payload: unknown) => { if (!disposed) { void panel.webview.postMessage(payload); } };
    const show = () => send(doc.view(query, filter, page));
    const selection = definitions.attach(doc.uri, panel, (hash, id) => {
        const targetPage = doc.pageContaining(hash);
        query = ''; filter = 'all'; page = targetPage;
        send({ type: 'reveal', key: formatGxt2Hash(hash), id, state: doc.view(query, filter, page) });
    });
    const changes = doc.onDidChange(show);
    const messages = panel.webview.onDidReceiveMessage(async (value: unknown) => {
        if (!record(value)) { return; }
        try {
            if (value.type === 'ready') { selection.ready(); }
            else if (value.type === 'definitionShown') { selection.shown(value.id); }
            else if (value.type === 'definitionBlocked') {
                selection.shown(value.id, new Error('Apply or cancel the open GXT2 entry edit before displaying another definition.'));
            }
            else if (value.type === 'list' && typeof value.query === 'string' && typeof value.page === 'number'
                && ['all', 'missing', 'extra', 'changed', 'equal'].includes(String(value.filter))) {
                query = value.query.slice(0, MAX_GXT2_QUERY); filter = value.filter as Gxt2Filter; page = value.page; show();
            } else if (value.type === 'compare' && !choosingFile) {
                choosingFile = true;
                try {
                    const selected = await vscode.window.showOpenDialog({ title: 'Compare language file', filters: { GXT2: ['gxt2'] },
                        defaultUri: vscode.Uri.joinPath(doc.uri, '..'), canSelectMany: false });
                    if (selected?.length && !disposed) { page = 0; await doc.compare(selected[0]); }
                } finally { choosingFile = false; }
            } else if (value.type === 'clearComparison') {
                page = 0; filter = 'all'; doc.clearComparison();
            } else if ((value.type === 'openEntry' || value.type === 'apply') && typeof value.key === 'string') {
                if (value.revision !== doc.revision) { throw new Error('The GXT2 document changed. Reopen the entry to edit the current version.'); }
                if (value.type === 'openEntry') { send({ type: 'entry', revision: doc.revision, ...doc.entry(value.key) }); }
                else if (typeof value.text === 'string' && typeof value.add === 'boolean') {
                    doc.change(value.key, value.text, value.add);
                    send({ type: 'applied' });
                }
            }
        } catch (error) { send({ type: 'error', message: message(error) }); }
    });
    panel.onDidDispose(() => { disposed = true; changes.dispose(); messages.dispose(); });
    panel.webview.html = getGxt2Html();
}

export function makeGxt2Provider(edits: EditEvents): vscode.CustomEditorProvider {
    return {
        onDidChangeCustomDocument: edits.event,
        openCustomDocument: (uri, context, token) => Gxt2Document.open(uri, context, edits, token),
        resolveCustomEditor: (document, panel) => showGxt2Editor(document as Gxt2Document, panel),
        saveCustomDocument: (document, token) => (document as Gxt2Document).save(document.uri, token),
        saveCustomDocumentAs: (document, target, token) => (document as Gxt2Document).save(target, token),
        revertCustomDocument: (document, token) => (document as Gxt2Document).revert(token),
        backupCustomDocument: (document, context, token) => (document as Gxt2Document).backup(context.destination, token),
    };
}
