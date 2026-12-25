import { createHash } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { message, readBounded, record, watchFile } from './assetFiles';
import { readAssetBytes } from './assetInventory';
import { loadNameLists } from './assetNames';
import { isSameAssetFile, writeBinaryAsset } from './binaryFileWrite';
import { waveMessage } from './audioPlayerHtml';
import { audioHash } from './audioRel';
import { awcWave, MAX_AWC_BYTES, readAwc, type AwcBank } from './awcFormat';
import { getAwcHtml } from './awcHtml';
import { AWC_ID_MASK, hex, namesInBank } from './awcReferences';
import { addAwcWave, awcWriteProblem, replaceAwcWave } from './awcWrite';

type Edits = vscode.EventEmitter<vscode.CustomDocumentEditEvent<vscode.CustomDocument>>;
type Change = { wave: Buffer; index: number } | { wave: Buffer; id: number; identity: string };
interface Revision { previous?: Revision; change: Change }
const BACKUP_MAGIC = Buffer.from('QAWB1');
const BACKUP_HEADER = BACKUP_MAGIC.length + 32;
const digest = (data: Buffer): Buffer => createHash('sha256').update(data).digest();

function apply(bytes: Buffer, change: Change): Buffer {
    return 'id' in change ? addAwcWave(bytes, change.id, change.wave) : replaceAwcWave(bytes, change.index, change.wave);
}
function readLocal(uri: vscode.Uri, limit = MAX_AWC_BYTES): Promise<Buffer> {
    if (uri.scheme !== 'file') { throw new Error('Choose a local audio file.'); }
    return readAssetBytes(path.dirname(uri.fsPath), path.basename(uri.fsPath), limit);
}
function readBackup(uri: vscode.Uri): Promise<Buffer> {
    const limit = MAX_AWC_BYTES + BACKUP_HEADER;
    return uri.scheme === 'file' ? readLocal(uri, limit) : readBounded(uri, limit);
}

export class AwcDocument implements vscode.CustomDocument {
    private disk?: Buffer;
    private diskHash?: Buffer;
    private base?: Buffer;
    private bytes?: Buffer;
    private bank?: AwcBank;
    private error?: string;
    private readOnly?: string;
    private tip?: Revision;
    private names = new Map<number, string>();
    private aliases = new Map<number, Set<string>>();
    private generation = 0;
    revision = 0;
    private disposed = false;
    private io: Promise<void> = Promise.resolve();
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChange = this.changed.event;
    private readonly watcher: vscode.Disposable;

    private constructor(readonly uri: vscode.Uri, private readonly edits: Edits) {
        this.watcher = watchFile(uri, () => {
            void this.serial(async () => {
                if (!this.disposed && (!this.bank || this.bytes === this.disk)) { await this.reload(false); }
            }).catch(() => undefined);
        });
    }
    static async open(uri: vscode.Uri, context: vscode.CustomDocumentOpenContext, edits: Edits): Promise<AwcDocument> {
        const document = new AwcDocument(uri, edits);
        try {
            document.disk = await readLocal(uri);
            document.diskHash = digest(document.disk);
        } catch (error) { document.error = message(error); }
        try {
            const bytes = context.backupId ? await readBackup(vscode.Uri.parse(context.backupId)) : document.disk;
            if (context.backupId && bytes?.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)) {
                if (bytes.length < BACKUP_HEADER) { throw new Error('Invalid wave bank backup.'); }
                const baseline = bytes.subarray(BACKUP_MAGIC.length, BACKUP_HEADER);
                const payload = bytes.subarray(BACKUP_HEADER);
                document.reset(payload);
                if (!document.diskHash?.equals(baseline)) { document.disk = undefined; }
                document.diskHash = Buffer.from(baseline);
            } else if (bytes) { document.reset(bytes); }
        } catch (error) {
            document.error = message(error);
            if (context.backupId && document.disk) {
                void vscode.window.showWarningMessage('Could not restore the AWC backup. Opening the saved bank.');
                try { document.reset(document.disk); } catch (diskError) { document.error = message(diskError); }
            }
        }
        const paths = vscode.workspace.getConfiguration('qbxLua', uri).get<string[]>('assets.nameLists', []);
        if (document.bank && vscode.workspace.isTrusted && Array.isArray(paths)) {
            document.names = (await loadNameLists(paths.filter(file => typeof file === 'string'))).names;
            document.aliases = namesInBank(document.bank.streams, document.names);
        }
        return document;
    }
    private serial(work: () => Promise<void>): Promise<void> {
        const result = this.io.then(work);
        this.io = result.catch(() => undefined);
        return result;
    }
    private set(bytes: Buffer, tip?: Revision, reset = false): void {
        this.bank = readAwc(bytes);
        this.readOnly = awcWriteProblem(bytes) ?? undefined;
        this.bytes = this.disk?.equals(bytes) ? this.disk : bytes;
        this.tip = tip;
        this.error = undefined;
        if (reset) {
            this.aliases = namesInBank(this.bank.streams, this.names);
            this.base = bytes;
            this.generation++;
        }
        this.revision++;
        this.changed.fire();
    }
    private reset(bytes: Buffer): void { this.set(bytes, undefined, true); }
    private contents(): Buffer {
        if (!this.bytes || !this.bank) { throw new Error(this.error ?? 'No wave bank is open.'); }
        return this.bytes;
    }
    view() {
        if (!this.bank) { return { type: 'error' as const, message: this.error ?? 'Wave bank unavailable.' }; }
        const added = new Map<number, string>();
        for (let item = this.tip; item; item = item.previous) {
            if ('id' in item.change) { added.set(item.change.id, item.change.identity); }
        }
        const streams = this.bank.streams.map(({ id, index, name, sampleRate, samples, codec, playable, reason }) => ({
            id, index, name: added.get(id) ?? name ?? [...(this.aliases.get(id) ?? [])].join(', '), sampleRate, samples, codec, playable, reason,
        }));
        return { type: 'state' as const, revision: this.revision, title: path.basename(this.uri.fsPath), streams, readOnly: this.readOnly };
    }
    wave(index: number): Buffer { return awcWave(this.contents(), index); }
    identityProblem(identity: string): string | undefined {
        try {
            const id = audioHash(identity) & AWC_ID_MASK;
            if (this.bank?.streams.some(stream => stream.id === id)) { return `A stream already uses AWC ID ${hex(id)}.`; }
        } catch (error) { return message(error); }
        return undefined;
    }
    private edit(change: Change, label: string): void {
        const before = this.tip, after = { previous: before, change }, generation = this.generation;
        const redo = () => {
            if (generation !== this.generation || this.tip !== before) { throw new Error('The wave bank has changed since this edit.'); }
            this.set(apply(this.contents(), change), after);
        };
        redo();
        this.edits.fire({ document: this, label, redo, undo: () => {
            if (generation !== this.generation || this.tip !== after || !this.base) { throw new Error('The wave bank has changed since this edit.'); }
            // Keep each imported WAV once in undo history, instead of retaining a full bank per edit.
            const changes: Change[] = [];
            for (let item = before; item; item = item.previous) { changes.push(item.change); }
            this.set(changes.reverse().reduce(apply, this.base), before);
        } });
    }
    add(identity: string, wave: Buffer): void {
        this.edit({ id: audioHash(identity) & AWC_ID_MASK, identity: identity.trim(), wave }, `Add ${identity}`);
    }
    replace(index: number, wave: Buffer): void { this.edit({ index, wave }, 'Replace stream audio'); }
    private async reload(explicit: boolean): Promise<void> {
        const revision = this.revision;
        try {
            const fresh = await readLocal(this.uri);
            if (this.disposed || revision !== this.revision) { return; }
            if (!explicit && this.disk?.equals(fresh) && this.bank) { return; }
            this.reset(fresh);
            this.disk = this.bytes;
            this.diskHash = digest(fresh);
        } catch (error) {
            if (this.disposed || revision !== this.revision) { return; }
            if (explicit && this.bank) { throw error; }
            this.bank = this.disk = this.base = this.bytes = this.tip = undefined;
            this.diskHash = undefined;
            this.error = message(error);
            this.generation++;
            this.revision++;
            this.changed.fire();
        }
    }
    revert(): Promise<void> { return this.serial(() => this.reload(true)); }
    save(target: vscode.Uri = this.uri): Promise<void> {
        const bytes = this.contents(), generation = this.generation;
        return this.serial(async () => {
            if (target.scheme !== 'file') { throw new Error('Choose a local destination for the wave bank.'); }
            if (generation !== this.generation) { throw new Error('The wave bank was reloaded before it could be saved.'); }
            const original = await isSameAssetFile(this.uri, target);
            if (original && bytes === this.disk) { return; }
            await writeBinaryAsset(target, bytes, async () => {
                if (!original) { return; }
                const fresh = await readLocal(this.uri).catch(() => undefined);
                if (!fresh || !(this.disk ? this.disk.equals(fresh) : this.diskHash?.equals(digest(fresh)))) {
                    throw new Error('The wave bank changed on disk. Use Save As to keep your edits or Revert File to load the disk version.');
                }
            });
            if (original) {
                this.disk = bytes;
                this.diskHash = digest(bytes);
                if (this.bytes?.equals(bytes)) { this.bytes = bytes; }
            }
        });
    }
    async backup(destination: vscode.Uri): Promise<vscode.CustomDocumentBackup> {
        const bytes = this.contents(), generation = this.generation;
        await this.serial(async () => {
            const backup = Buffer.concat([BACKUP_MAGIC, this.diskHash ?? Buffer.alloc(32), bytes]);
            await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(destination, '..'));
            await writeBinaryAsset(destination, backup, async () => {
                if (generation !== this.generation || this.disposed) { throw new Error('The wave bank was closed or reloaded before backup.'); }
            });
        });
        return { id: destination.toString(), delete: () => { void vscode.workspace.fs.delete(destination).then(undefined, () => undefined); } };
    }
    dispose(): void { this.disposed = true; requested.delete(this.uri.toString()); this.watcher.dispose(); this.changed.dispose(); }
}

const reveal = new vscode.EventEmitter<vscode.Uri>();
const requested = new Map<string, { id: number }>();
export async function openAwcStream(uri: vscode.Uri, id: number): Promise<void> {
    if (!Number.isInteger(id) || id < 0 || id > AWC_ID_MASK) { throw new Error('Invalid 29-bit AWC stream ID.'); }
    await vscode.commands.executeCommand('vscode.openWith', uri, 'qbxLua.awcEditor');
    requested.set(uri.toString(), { id });
    reveal.fire(uri);
}

export function showAwcEditor(document: AwcDocument, panel: vscode.WebviewPanel): void {
    panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [] };
    let disposed = false, prompting = false, ready = false;
    const key = document.uri.toString();
    const show = async () => {
        if (!ready || disposed) { return; }
        const selection = panel.active ? requested.get(key) : undefined;
        const sent = await panel.webview.postMessage({ ...document.view(), revealId: selection?.id });
        if (sent && selection && selection === requested.get(key)) { requested.delete(key); }
    };
    const handle = async (value: unknown) => {
        if (!record(value) || disposed) { return; }
        if (value.type === 'ready') { ready = true; await show(); return; }
        if (value.revision !== document.revision) { return; }
        if (value.type === 'preview' && typeof value.index === 'number' && Number.isSafeInteger(value.request)) {
            try {
                const wave = document.wave(value.index);
                await panel.webview.postMessage(waveMessage(wave, document.revision, value.request));
            } catch (error) { void vscode.window.showErrorMessage(message(error)); }
            return;
        }
        if (prompting || (value.type !== 'add' && value.type !== 'replace')) { return; }
        const state = document.view();
        if (state.type !== 'state' || state.readOnly) { return; }
        if (value.type === 'replace' && (typeof value.index !== 'number' || !state.streams[value.index])) { return; }
        prompting = true;
        try {
            const [file] = await vscode.window.showOpenDialog({ title: value.type === 'add' ? 'Add WAV Stream' : 'Replace Stream Audio',
                canSelectMany: false, canSelectFolders: false, filters: { 'Wave audio': ['wav'] } }) ?? [];
            if (!file || disposed) { return; }
            let identity: string | undefined;
            if (value.type === 'add') {
                identity = await vscode.window.showInputBox({ title: 'Add WAV Stream', prompt: 'Stream name or hexadecimal hash. AWC stores the low 29 bits.',
                    value: path.basename(file.fsPath, path.extname(file.fsPath)), validateInput: input => document.identityProblem(input) });
                if (!identity || disposed) { return; }
            }
            const wave = await readLocal(file);
            if (disposed) { return; }
            if (value.revision !== document.revision) { throw new Error('The wave bank changed while importing. Select the stream again.'); }
            if (identity) { document.add(identity, wave); }
            else if (typeof value.index === 'number') { document.replace(value.index, wave); }
        } catch (error) { void vscode.window.showErrorMessage(message(error)); }
        finally { prompting = false; }
    };
    const listeners = [document.onDidChange(show), panel.webview.onDidReceiveMessage(handle),
        panel.onDidChangeViewState(() => { if (panel.active && requested.has(key)) { void show(); } }),
        reveal.event(uri => { if (uri.toString() === key) { void show(); } })];
    panel.onDidDispose(() => { disposed = true; listeners.forEach(item => item.dispose()); });
    panel.webview.html = getAwcHtml();
}

export function makeAwcProvider(edits: Edits): vscode.CustomEditorProvider {
    const bank = (document: vscode.CustomDocument) => {
        if (!(document instanceof AwcDocument)) { throw new Error('Expected an AWC document.'); }
        return document;
    };
    return {
        onDidChangeCustomDocument: edits.event,
        openCustomDocument: (uri, context) => AwcDocument.open(uri, context, edits),
        resolveCustomEditor: (document, panel) => showAwcEditor(bank(document), panel),
        saveCustomDocument: document => bank(document).save(),
        saveCustomDocumentAs: (document, destination) => bank(document).save(destination),
        revertCustomDocument: document => bank(document).revert(),
        backupCustomDocument: (document, context) => bank(document).backup(context.destination),
    };
}
