import * as path from 'node:path';
import * as vscode from 'vscode';
import { EditorDefinitionRequests } from './editorDefinitionRequests';
import { message, readBounded, record, watchFile } from './assetFiles';
import { loadNameLists } from './assetNames';
import { isSameAssetFile, writeBinaryAsset } from './binaryFileWrite';
import { getAudioHtml } from './audioHtml';
import { waveMessage } from './audioPlayerHtml';
import { appendAudioRelEntry, appendSimpleSound, appendSoundSetMapping, audioHash, createPlayableSoundRel, MAX_AUDIO_REL_BYTES, readAudioRel, type AudioRel, type SoundSetTarget } from './audioRel';
import { audioTypeName } from './audioTypeNames';
import { awcWave } from './awcFormat';
import { containerMatches, pickWaveReference, resolveWaveReference, type WaveBankLocation } from './awcReferences';
import { nativeNameProblem, playableLua, promptPlayableSound, type NewSimpleSound, type PlayableExample } from './soundAuthoring';
import type { TraceQuery } from './soundTraceReport';

type Mapping = { name: string; set: SoundSetTarget; event: string; sound: string | NewSimpleSound; example: PlayableExample };
type Addition = { name: string; source: number; offset?: number } | NewSimpleSound | Mapping;
interface Revision { previous?: Revision; addition: Addition }

function append(bytes: Buffer, addition: Addition): Buffer {
    if ('set' in addition) {
        return typeof addition.sound === 'string' ? appendSoundSetMapping(bytes, addition.set, addition.event, addition.sound)
            : createPlayableSoundRel(bytes, addition.set, addition.event, addition.sound);
    }
    return 'source' in addition ? appendAudioRelEntry(bytes, addition.source, addition.name, addition.offset)
        : appendSimpleSound(bytes, addition.name, addition.container, addition.wave, addition.slot);
}
const read = (uri: vscode.Uri) => readBounded(uri, MAX_AUDIO_REL_BYTES);

export class AudioDocument implements vscode.CustomDocument {
    private disk?: Buffer;
    private base?: Buffer;
    private bytes?: Buffer;
    private data?: AudioRel;
    private error?: string;
    private tip?: Revision;
    private names = new Map<number, string>();
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChange = this.changed.event;
    private readonly watcher: vscode.Disposable;
    private io: Promise<void> = Promise.resolve();
    private disposed = false;
    private generation = 0;
    revision = 0;

    private constructor(readonly uri: vscode.Uri, private readonly edits: vscode.EventEmitter<vscode.CustomDocumentEditEvent<AudioDocument>>) {
        this.watcher = watchFile(uri, () => {
            void this.serial(async () => {
                if (!this.disposed && (!this.data || this.bytes === this.disk)) { await this.reload(false); }
            }).catch(() => undefined);
        });
    }

    static async open(uri: vscode.Uri, context: vscode.CustomDocumentOpenContext, edits: vscode.EventEmitter<vscode.CustomDocumentEditEvent<AudioDocument>>): Promise<AudioDocument> {
        const document = new AudioDocument(uri, edits);
        try {
            document.disk = await read(uri);
        } catch (error) {
            document.error = message(error);
        }
        try {
            const bytes = context.backupId ? await read(vscode.Uri.parse(context.backupId)) : document.disk;
            if (bytes) { document.reset(bytes); }
        } catch (error) {
            document.error = message(error);
            if (context.backupId && document.disk) {
                void vscode.window.showWarningMessage('Could not restore the audio editor backup. Opening the saved dictionary.');
                try { document.reset(document.disk); } catch (diskError) { document.error = message(diskError); }
            }
        }
        const paths = vscode.workspace.getConfiguration('qbxLua', uri).get<string[]>('assets.nameLists', []);
        if (vscode.workspace.isTrusted && Array.isArray(paths)) {
            document.names = (await loadNameLists(paths.filter(item => typeof item === 'string'))).names;
        }
        return document;
    }

    private serial(work: () => Promise<void>): Promise<void> {
        const result = this.io.then(work);
        this.io = result.catch(() => undefined);
        return result;
    }
    private reset(bytes: Buffer): void {
        this.data = readAudioRel(bytes);
        this.error = undefined;
        this.base = this.bytes = bytes;
        this.tip = undefined;
        this.generation++;
        this.notify();
    }
    private notify(): void { this.revision++; this.changed.fire(); }
    private contents(): Buffer {
        if (!this.data || !this.bytes) { throw new Error(this.error ?? 'No audio dictionary is open.'); }
        return this.bytes;
    }
    view() {
        if (!this.data) { return { type: 'error' as const, message: this.error ?? 'Audio dictionary unavailable.' }; }
        const { family, readOnly } = this.data;
        const addedNames = new Map<number, string>();
        const mappings = new Map<number, Map<number, Mapping>>();
        for (let item = this.tip; item; item = item.previous) {
            const addition = item.addition, hash = audioHash(addition.name);
            if (!addedNames.has(hash)) { addedNames.set(hash, addition.name); }
            if ('set' in addition) {
                if (typeof addition.sound !== 'string') { addedNames.set(audioHash(addition.sound.name), addition.sound.name); }
                const events = mappings.get(hash) ?? new Map<number, Mapping>();
                events.set(audioHash(addition.event), addition);
                mappings.set(hash, events);
            }
        }
        const entries = this.data.entries.map(entry => ({
            hash: entry.hash, offset: entry.offset, name: addedNames.get(entry.hash) ?? entry.name ?? this.names.get(entry.hash),
            type: entry.type, typeName: audioTypeName(family, entry.type), size: entry.length, simpleSound: entry.simpleSound,
            soundSet: entry.soundSet && { events: entry.soundSet.events.map(event => {
                const mapping = mappings.get(entry.hash)?.get(event.eventHash);
                return { ...event, eventName: mapping?.event ?? this.names.get(event.eventHash),
                    soundName: addedNames.get(event.soundHash) ?? this.names.get(event.soundHash), example: mapping?.example };
            }) },
        }));
        return { type: 'state' as const, revision: this.revision, title: path.posix.basename(this.uri.path), family, entries, readOnly, canAddSound: family === 54 && !readOnly };
    }
    nameProblem(name: string): string | undefined {
        try {
            const hash = audioHash(name);
            if (this.data?.entries.some(entry => entry.hash === hash)) { return 'An entry with that name or hash already exists.'; }
        } catch (error) { return message(error); }
        return undefined;
    }
    async pickWave(current: () => boolean, includeUnmounted = false) {
        return pickWaveReference(this.uri, this.names, this.data?.entries ?? [], current, includeUnmounted);
    }
    soundsForWave(bank: WaveBankLocation, wave: string) {
        const hash = audioHash(wave);
        return this.data?.entries.filter(({ simpleSound }) => simpleSound?.wave === hash && containerMatches(bank, simpleSound.container)) ?? [];
    }
    private setTarget(name: string, event?: string): SoundSetTarget {
        const problem = nativeNameProblem(name) ?? (event !== undefined ? nativeNameProblem(event) : undefined);
        if (problem) { throw new Error(problem); }
        const hash = audioHash(name);
        const matches = this.data?.entries.filter(entry => entry.hash === hash) ?? [];
        if (!matches.length) { return { create: name }; }
        if (matches.length > 1) { throw new Error('Multiple dictionary entries have this sound-set hash. Choose a unique set name.'); }
        const entry = matches[0];
        if (!entry.soundSet) { throw new Error('This name belongs to an entry that cannot be edited as a SoundSet.'); }
        const eventHash = event !== undefined ? audioHash(event) : undefined;
        if (eventHash !== undefined && entry.soundSet.events.some(item => item.eventHash === eventHash)) {
            throw new Error('An event with that name or hash already exists in this sound set.');
        }
        return { hash, offset: entry.offset, length: entry.length };
    }
    setNameProblem(name: string, event?: string): string | undefined {
        try { this.setTarget(name, event); } catch (error) { return message(error); }
        return undefined;
    }
    createPlayable(name: string, event: string, sound: string | NewSimpleSound, notes: string[], containerName: string | undefined): void {
        name = name.trim();
        event = event.trim();
        const set = this.setTarget(name, event);
        this.apply({ name, set, event, sound, example: { code: playableLua(name, event, containerName), notes } });
    }
    soundReference(hash: unknown, offset: unknown) {
        return this.data?.entries.find(entry => entry.hash === hash && entry.offset === offset)?.simpleSound;
    }
    traceEvent(hash: unknown, offset: unknown, eventHash: unknown): TraceQuery {
        const data = this.data;
        const entry = data?.entries.find(item => item.offset === offset && item.hash === hash);
        const event = entry?.soundSet?.events.find(item => item.eventHash === eventHash);
        if (data?.family !== 54 || !entry || !event) { throw new Error('Select a DAT54 sound-set event in the Audio Editor.'); }
        let setName = entry.name ?? this.names.get(entry.hash);
        let eventName = this.names.get(event.eventHash), childName = this.names.get(event.soundHash);
        for (let item = this.tip; item; item = item.previous) {
            const addition = item.addition;
            if ('set' in addition && audioHash(addition.name) === entry.hash && audioHash(addition.event) === event.eventHash) {
                setName = addition.name; eventName = addition.event;
                if (typeof addition.sound !== 'string') { childName = addition.sound.name; }
                break;
            }
        }
        const dirty = this.bytes !== this.disk;
        return { uri: this.uri, source: `${vscode.workspace.asRelativePath(this.uri, true)} · Audio Editor · ${dirty ? 'unsaved' : 'saved'} revision ${this.revision}`,
            setHash: entry.hash, eventHash: event.eventHash, setName, eventName, childName,
            snapshot: { data, offset: entry.offset } };
    }

    // Keep edit operations in VS Code's undo stack. A full-size dictionary buffer per
    // operation would keep hundreds of MiB alive after just a few edits to a large file.
    private apply(addition: Addition): void {
        const before = this.tip, after = { previous: before, addition }, generation = this.generation;
        const set = (bytes: Buffer, tip: Revision | undefined) => {
            this.data = readAudioRel(bytes);
            this.bytes = this.disk?.equals(bytes) ? this.disk : bytes;
            this.tip = tip;
            this.notify();
        };
        const redo = () => {
            if (this.generation !== generation || this.tip !== before) { throw new Error('The audio dictionary has changed since this edit.'); }
            set(append(this.contents(), addition), after);
        };
        redo();
        this.edits.fire({ document: this, label: 'set' in addition ? `Create playable sound ${addition.event}` : `Add ${addition.name}`, redo, undo: () => {
            if (!this.base || this.tip !== after) { throw new Error('The audio dictionary has changed since this edit.'); }
            const additions: Addition[] = [];
            for (let item = before; item; item = item.previous) { additions.push(item.addition); }
            set(additions.reverse().reduce(append, this.base), before);
        } });
    }
    clone(hash: number, name: string, offset?: number): void { this.apply({ source: hash, name: name.trim(), offset }); }
    addSimpleSound(name: string, container: string, wave: string, slot: number): void {
        this.apply({ name: name.trim(), container, wave, slot });
    }
    private async reload(explicit: boolean): Promise<void> {
        const revision = this.revision;
        try {
            const fresh = await read(this.uri);
            if (this.disposed || revision !== this.revision) { return; }
            if (!explicit && this.disk?.equals(fresh) && this.data) { return; }
            this.reset(fresh);
            this.disk = fresh;
        } catch (error) {
            if (this.disposed || revision !== this.revision) { return; }
            if (explicit && this.data) { throw error; }
            this.data = this.disk = this.base = this.bytes = this.tip = undefined;
            this.error = message(error);
            this.notify();
        }
    }
    revert(): Promise<void> { return this.serial(() => this.reload(true)); }
    save(target: vscode.Uri = this.uri): Promise<void> {
        const bytes = this.contents(), generation = this.generation;
        return this.serial(async () => {
            if (generation !== this.generation) { throw new Error('The audio dictionary was reloaded before it could be saved.'); }
            const original = await isSameAssetFile(this.uri, target);
            if (original && bytes === this.disk) { return; }
            await writeBinaryAsset(target, bytes, async () => {
                if (!original) { return; }
                const fresh = await read(this.uri).catch(() => undefined);
                if (!fresh || !this.disk?.equals(fresh)) { throw new Error('The audio file changed on disk. Use Save As to keep your edits or Revert File to load the disk version.'); }
            });
            if (original) { this.disk = bytes; }
        });
    }
    async backup(destination: vscode.Uri): Promise<vscode.CustomDocumentBackup> {
        await vscode.workspace.fs.writeFile(destination, this.contents());
        return { id: destination.toString(), delete: () => { void vscode.workspace.fs.delete(destination).then(undefined, () => undefined); } };
    }
    dispose(): void { this.disposed = true; this.watcher.dispose(); this.changed.dispose(); }
}

function identifierProblem(value: string): string | undefined {
    try { audioHash(value); } catch (error) { return message(error); }
    return undefined;
}

type EditorRequest = { type: 'createPlayable' | 'traceSelected' } | { type: 'reveal'; setHash: number; eventHash: number };
const requests = new EditorDefinitionRequests<EditorRequest>('qbxLua.audioEditor');

export async function traceSelectedSound(uri: vscode.Uri): Promise<void> {
    await requests.open(uri, { type: 'traceSelected' });
}

export async function openAudioDefinition(uri: vscode.Uri, setHash: number, eventHash: number): Promise<void> {
    if (![setHash, eventHash].every(hash => Number.isInteger(hash) && hash >= 0 && hash <= 0xffffffff)) { throw new Error('Expected 32-bit sound-set and event hashes.'); }
    await requests.open(uri, { type: 'reveal', setHash, eventHash });
}

export async function createPlayableSound(uri?: vscode.Uri): Promise<void> {
    const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const target = uri ?? (active instanceof vscode.TabInputCustom && active.viewType === 'qbxLua.audioEditor' ? active.uri
        : (await vscode.window.showOpenDialog({ title: 'Choose a DAT54 sound dictionary', filters: { 'Audio dictionary': ['rel', 'dat'] },
            canSelectFiles: true, canSelectFolders: false, canSelectMany: false }))?.[0]);
    if (target) { await requests.open(target, { type: 'createPlayable' }); }
}

export function showAudioEditor(document: AudioDocument, panel: vscode.WebviewPanel): void {
    panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [] };
    let prompting = false, disposed = false, ready = false, lookup = 0;
    const show = async (request?: EditorRequest, id?: number) => {
        if (!ready || disposed) { return; }
        await panel.webview.postMessage({ ...document.view(), request, id });
    };
    const selection = requests.attach(document.uri, panel, (request, id) => { void show(request, id); });
    let lookingUp = false;
    const handle = async (value: unknown) => {
        if (!record(value)) { return; }
        if (value.type === 'ready') { ready = true; await show(); selection.ready(); return; }
        if (value.type === 'requestShown') {
            selection.shown(value.id, value.failed ? new Error('The active audio editor could not display the requested sound.') : undefined);
            return;
        }
        if (value.type === 'cancelReference') { lookup++; return; }
        if (disposed) { return; }
        const current = () => !disposed && value.revision === document.revision;
        if (value.type === 'traceSelected') {
            try {
                if (!current()) { throw new Error('The audio dictionary changed. Select the event again.'); }
                const query = document.traceEvent(value.hash, value.offset, value.eventHash);
                await (await import('./soundTrace.js')).showSoundTrace(query, current);
                selection.shown(value.id);
            } catch (error) {
                if (typeof value.id === 'number') { selection.shown(value.id, new Error(message(error))); }
                else if (!(error instanceof vscode.CancellationError)) { void vscode.window.showErrorMessage(message(error)); }
            }
            return;
        }
        if (value.type === 'copyLua' && current()) {
            const state = document.view();
            if (state.type !== 'state') { return; }
            const event = state.entries.find(entry => entry.hash === value.hash && entry.offset === value.offset)
                ?.soundSet?.events.find(item => item.eventHash === value.eventHash);
            if (event?.example) {
                try { await vscode.env.clipboard.writeText(event.example.code); void vscode.window.showInformationMessage('Copied the Lua playback example.'); }
                catch (error) { void vscode.window.showErrorMessage(message(error)); }
            }
            return;
        }
        if (value.type === 'createPlayable' && current() && !prompting) {
            prompting = true;
            try {
                const state = document.view();
                if (state.type !== 'state' || !state.canAddSound) { throw new Error('Choose a writable DAT54 sound dictionary to create a playable sound.'); }
                const definition = await promptPlayableSound(document, value.hash, value.offset, current);
                if (definition && !disposed) { await panel.webview.postMessage({ ...document.view(), request: { type: 'reveal', ...definition } }); }
            } catch (error) { void vscode.window.showErrorMessage(message(error)); }
            finally { prompting = false; }
            return;
        }
        if (value.type === 'playReference' || value.type === 'openReference') {
            const sound = document.soundReference(value.hash, value.offset);
            const finish = () => { if (!disposed) { void panel.webview.postMessage({ type: 'referenceDone', request: value.request }); } };
            if (!current() || !sound || lookingUp || !Number.isSafeInteger(value.request)) { finish(); return; }
            const ticket = ++lookup;
            const stillSelected = () => current() && ticket === lookup;
            lookingUp = true;
            try {
                const match = await resolveWaveReference(document.uri, sound, stillSelected);
                if (!match || !stillSelected()) { return; }
                if (value.type === 'openReference') {
                    await vscode.commands.executeCommand('qbxLua.openAwcEditor', match.uri, match.stream.id);
                } else {
                    const wav = awcWave(match.bytes, match.stream.index);
                    await panel.webview.postMessage(waveMessage(wav, document.revision, value.request));
                }
            } catch (error) { if (stillSelected()) { void vscode.window.showErrorMessage(message(error)); } }
            finally {
                lookingUp = false;
                finish();
            }
            return;
        }
        if (!current() || prompting || (value.type !== 'clone' && value.type !== 'addSound' && value.type !== 'pickSound')) { return; }
        if (value.type === 'clone' && (typeof value.hash !== 'number' || typeof value.offset !== 'number')) { return; }
        prompting = true;
        try {
            const name = await vscode.window.showInputBox({ title: 'Add Audio Entry', prompt: 'New entry name or hexadecimal hash', validateInput: input => document.nameProblem(input) });
            if (!name || disposed) { return; }
            let container: string | undefined, wave: string | undefined, slot: string | undefined;
            if (value.type !== 'clone') {
                if (value.type === 'pickSound') {
                    const picked = await document.pickWave(current);
                    if (!picked) { return; }
                    ({ container, wave } = picked);
                } else {
                    container = await vscode.window.showInputBox({ title: 'Add Simple Sound', prompt: 'Wave container path, e.g. dlc_example/example_bank', validateInput: identifierProblem });
                    if (!container || disposed) { return; }
                    wave = await vscode.window.showInputBox({ title: 'Add Simple Sound', prompt: 'Wave stream name or hash in that container', validateInput: identifierProblem });
                }
                if (!wave || disposed) { return; }
                slot = await vscode.window.showInputBox({ title: 'Add Simple Sound', prompt: 'Wave slot (0–255)', value: '0',
                    validateInput: input => /^\d{1,3}$/.test(input) && Number(input) <= 255 ? undefined : 'Enter a whole number from 0 to 255.' });
                if (slot === undefined || disposed) { return; }
            }
            if (value.revision !== document.revision) { throw new Error('The dictionary changed while adding this entry. Select the entry again.'); }
            if (value.type === 'clone' && typeof value.hash === 'number' && typeof value.offset === 'number') { document.clone(value.hash, name, value.offset); }
            else if (container && wave && slot !== undefined) { document.addSimpleSound(name, container, wave, Number(slot)); }
        } catch (error) { void vscode.window.showErrorMessage(message(error)); }
        finally { prompting = false; }
    };
    const listeners = [document.onDidChange(() => show()), panel.webview.onDidReceiveMessage(handle)];
    panel.onDidDispose(() => { disposed = true; listeners.forEach(item => item.dispose()); });
    panel.webview.html = getAudioHtml();
}
