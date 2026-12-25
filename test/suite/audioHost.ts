import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AudioDocument, showAudioEditor } from '../../src/audioEditor';
import { audioHash, readAudioRel } from '../../src/audioRel';
import { findWaveBanks, hex } from '../../src/awcReferences';
import { checkSoundMounts, nativeNameProblem, playableLua } from '../../src/soundAuthoring';

// An empty data block holds just the version. The path table, index and both reference tables have zero entries.
function emptyDat54(version = 1): Buffer {
    const bytes = Buffer.alloc(32);
    bytes.writeUInt32LE(54, 0);
    bytes.writeUInt32LE(4, 4);
    bytes.writeUInt32LE(version, 8);
    bytes.writeUInt32LE(4, 12);
    return bytes;
}

function hashes(document: AudioDocument): number[] {
    const state = document.view();
    if (state.type === 'error') { assert.fail(state.message); }
    assert.equal(state.family, 54);
    return state.entries.map(entry => entry.hash).sort((a, b) => a - b);
}

async function documentLifecycle(uri: vscode.Uri, folder: vscode.Uri): Promise<void> {
    const edits = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<AudioDocument>>();
    const history: vscode.CustomDocumentEditEvent<AudioDocument>[] = [];
    const subscription = edits.event(edit => history.push(edit));
    const documents: AudioDocument[] = [];
    async function open(source: vscode.Uri, backupId?: string): Promise<AudioDocument> {
        const document = await AudioDocument.open(source, { backupId, untitledDocumentData: undefined }, edits);
        documents.push(document);
        return document;
    }

    try {
        const document = await open(uri);
        assert.deepEqual(hashes(document), []);
        document.addSimpleSound('0x1234', 'test_pack/test_bank', 'wave_one', 3);
        assert.equal(history.length, 1);
        assert.equal(history[0].document, document);
        assert.deepEqual(hashes(document), [0x1234]);
        assert.deepEqual(await fs.readFile(uri.fsPath), emptyDat54());
        await history[0].undo();
        assert.deepEqual(hashes(document), []);
        await history[0].redo();
        assert.deepEqual(hashes(document), [0x1234]);
        assert.equal(history.length, 1, 'undo and redo must not add another edit');
        await document.save();
        assert.deepEqual(hashes(await open(uri)), [0x1234]);

        document.clone(0x1234, '0x5678');
        assert.equal(history.length, 2);
        assert.deepEqual(hashes(document), [0x1234, 0x5678]);
        const backup = await document.backup(vscode.Uri.joinPath(folder, 'backup'));
        assert.deepEqual(hashes(await open(uri, backup.id)), [0x1234, 0x5678]);
        assert.deepEqual(hashes(await open(uri)), [0x1234], 'backup leaves the original at its last save');

        const external = emptyDat54(2);
        await fs.writeFile(uri.fsPath, external);
        await assert.rejects(() => document.save(), /changed on disk/i);
        assert.deepEqual(await fs.readFile(uri.fsPath), external, 'conflicting save preserves external changes');
        assert.deepEqual(hashes(document), [0x1234, 0x5678], 'unsaved edits survive a conflict');
        const copy = vscode.Uri.joinPath(folder, 'recovered.dat54.rel');
        await document.save(copy);
        assert.deepEqual(hashes(await open(copy)), [0x1234, 0x5678]);
        assert.deepEqual(await fs.readFile(uri.fsPath), external);
        await document.revert();
        assert.deepEqual(hashes(document), []);
    } finally {
        for (const document of documents) { document.dispose(); }
        subscription.dispose();
        edits.dispose();
    }
}

async function waitForTab(uri: vscode.Uri, custom: boolean): Promise<vscode.Tab> {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
        const tab = vscode.window.tabGroups.all.flatMap(group => group.tabs).find(({ input }) => {
            if (input instanceof vscode.TabInputCustom) {
                return custom && input.viewType === 'qbxLua.audioEditor' && input.uri.toString() === uri.toString();
            }
            return !custom && input instanceof vscode.TabInputText && input.uri.toString() === uri.toString();
        });
        if (tab) { return tab; }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(`Timed out waiting for ${custom ? 'the FiveM audio editor' : 'a text editor'} to open ${uri.fsPath}.`);
}

async function exerciseSoundSetReveal(document: AudioDocument, set: string, event: string, bank: string): Promise<void> {
    const panel = vscode.window.createWebviewPanel('qbxLua.test.soundSet', 'SoundSet test', vscode.ViewColumn.One);
    try {
        await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Timed out waiting for the SoundSet reveal.')), 15_000);
            panel.webview.onDidReceiveMessage(value => {
                if (value?.type === 'testFiltered') {
                    void panel.webview.postMessage({ ...document.view(), request: { type: 'reveal', setHash: audioHash(set), eventHash: audioHash(event) } });
                } else if (value?.type === 'testReveal') {
                    clearTimeout(timeout);
                    try {
                        assert.ok(value.visible, 'revealing an event shows its SoundSet, mapping and Lua example');
                        assert.match(value.range, /Event 2 of 2/);
                        assert.equal(value.query, '');
                        assert.equal(value.checked, String(audioHash(set)));
                        assert.ok(value.event.startsWith(event));
                        assert.ok(value.event.endsWith('(' + hex(audioHash(event)) + ')'));
                        assert.equal(value.code, playableLua(set, event, bank));
                        resolve();
                    } catch (error) { reject(error); }
                }
            });
            showAudioEditor(document, panel);
            const html = panel.webview.html;
            const nonce = /<script nonce="([a-f0-9]+)">/.exec(html)?.[1];
            assert.ok(nonce);
            panel.webview.html = html.replace('</body>', `<script nonce="${nonce}">
                window.addEventListener('message', ({ data }) => {
                    if (data.type !== 'state') return;
                    if (data.request?.type === 'reveal') {
                        vscode.postMessage({ type: 'testReveal', visible: !el('set-details').hidden && !el('playable-example').hidden,
                            range: el('event-range').textContent, query: search.value, checked: rows.querySelector('input:checked')?.value,
                            event: el('event-name').textContent, code: el('lua-example').textContent });
                    } else {
                        search.value = 'no such entry'; search.dispatchEvent(new Event('input'));
                        vscode.postMessage({ type: 'testFiltered' });
                    }
                });
            </script></body>`);
        });
    } finally { panel.dispose(); }
}

async function playableLifecycle(root: vscode.Uri): Promise<void> {
    const uri = vscode.Uri.joinPath(root, 'audio', 'playable.dat54.rel');
    const bankUri = vscode.Uri.joinPath(root, 'sfx', 'dlc_playable', 'effects.awc');
    const manifestUri = vscode.Uri.joinPath(root, 'fxmanifest.lua');
    await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
    await fs.mkdir(path.dirname(bankUri.fsPath), { recursive: true });
    await fs.writeFile(uri.fsPath, emptyDat54());
    await fs.writeFile(bankUri.fsPath, '');
    const declared = [
        "data_file('AUDIO_SOUNDDATA', './audio/*.dat')",
        "data_file ('AUDIO_WAVEPACK') ('sfx/dlc_*/')",
    ].join('\n');
    const name = 'dlc_playable/effects', container = audioHash(name);
    const check = () => checkSoundMounts(uri, container, name, () => true);
    await fs.writeFile(manifestUri.fsPath, declared);
    assert.match((await check()).notes.join('\n'), /matching AUDIO_WAVEPACK and AUDIO_SOUNDDATA/);
    await fs.writeFile(manifestUri.fsPath, [
        "-- data_file 'AUDIO_WAVEPACK' 'sfx/dlc_playable'",
        "data_file 'AUDIO_WAVEPACK' 'sfx/dlc_other'",
        "data_file('AUDIO_SOUNDDATA', prefix .. 'audio/playable.dat')",
    ].join('\n'));
    assert.deepEqual((await findWaveBanks(uri)).map(bank => bank.relative), []);
    assert.equal((await findWaveBanks(uri, () => true, true))[0]?.packDirectory, 'sfx/dlc_playable');
    const missing = (await check()).notes.join('\n');
    assert.ok(missing.includes("data_file 'AUDIO_SOUNDDATA' 'audio/playable.dat'"));
    assert.ok(missing.includes("data_file 'AUDIO_WAVEPACK' 'sfx/dlc_playable'"));
    assert.match(nativeNameProblem('0x1234') ?? '', /actual name/);
    assert.ok(playableLua("O'Brien", 'click', name).includes("'O\\'Brien'"));

    const edits = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<AudioDocument>>();
    const history: vscode.CustomDocumentEditEvent<AudioDocument>[] = [];
    edits.event(edit => history.push(edit));
    const open = { backupId: undefined, untitledDocumentData: undefined };
    const document = await AudioDocument.open(uri, open, edits);
    const set = 'door_set', child = 'door_sample';
    try {
        document.createPlayable(set, 'open', { name: child, container: name, wave: 'door', slot: 0 }, [missing], name);
        assert.equal(history.length, 1, 'creating a child plus its event emits one edit');
        assert.equal(hashes(document).length, 2);
        assert.deepEqual(await fs.readFile(uri.fsPath), emptyDat54());
        await history[0].undo();
        assert.deepEqual(hashes(document), []);
        await history[0].redo();
        assert.throws(() => document.createPlayable(set, 'open', child, [], name), /already exists/);
        assert.throws(() => document.createPlayable('collision', 'play', { name: 'collision', container: name, wave: 'door', slot: 0 }, [], name), /already exists/);
        assert.equal(history.length, 1);
        assert.equal(hashes(document).length, 2);
        document.createPlayable(set, 'shut', child, [missing], name);
        assert.equal(history.length, 2, 'mapping an existing SimpleSound emits one edit');
        const view = document.view();
        assert.ok(view.type === 'state');
        const lastEvent = view.entries.find(entry => entry.soundSet)?.soundSet?.events[1].eventName;
        assert.ok(lastEvent);
        await exerciseSoundSetReveal(document, set, lastEvent, name);
        assert.equal(history.length, 2, 'revealing a mapping must leave the undo stack untouched');
        await history[1].undo();
        await document.save();
        const eventsOnDisk = async () => readAudioRel(await fs.readFile(uri.fsPath)).entries.find(entry => entry.soundSet)?.soundSet?.events ?? [];
        assert.equal((await eventsOnDisk()).length, 1);
        await history[1].redo();
        await document.save();
        assert.deepEqual(new Set((await eventsOnDisk()).map(item => item.eventHash)), new Set([audioHash('open'), audioHash('shut')]));
        await vscode.commands.executeCommand('vscode.openWith', uri, 'qbxLua.audioEditor');
        const tab = await waitForTab(uri, true);
        await vscode.commands.executeCommand('qbxLua.createPlayableSound');
        await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
        assert.equal(tab.isDirty, false, 'opening the playable-sound workflow and cancelling preserves the saved dictionary');
        await vscode.window.tabGroups.close(tab);
    } finally { document.dispose(); edits.dispose(); }
}

export async function runAudioHostTests(): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-audio-host-'));
    const folder = vscode.Uri.file(root);
    const uri = vscode.Uri.joinPath(folder, 'test_sounds.dat54.rel');
    const plain = vscode.Uri.joinPath(folder, 'unrelated.dat');
    const rawAudio = vscode.Uri.joinPath(folder, 'audio.dat');
    try {
        await fs.writeFile(uri.fsPath, emptyDat54());
        await documentLifecycle(uri, folder);
        await playableLifecycle(vscode.Uri.joinPath(folder, 'playable_resource'));
        await fs.writeFile(plain.fsPath, 'ordinary text data\n');
        await vscode.commands.executeCommand('vscode.open', plain);
        await waitForTab(plain, false);
        await vscode.commands.executeCommand('vscode.open', uri);
        const tab = await waitForTab(uri, true);
        assert.equal(tab.isDirty, false);
        await fs.writeFile(rawAudio.fsPath, emptyDat54());
        await vscode.commands.executeCommand('qbxLua.openAudioEditor', rawAudio);
        await waitForTab(rawAudio, true);
    } finally {
        const testUris = new Set([uri.toString(), plain.toString(), rawAudio.toString()]);
        const ownedTabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input }) =>
            (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom)
            && testUris.has(input.uri.toString()));
        if (ownedTabs.length) { await vscode.window.tabGroups.close(ownedTabs); }
        await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
}
