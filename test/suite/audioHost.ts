import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AudioDocument } from '../../src/audioEditor';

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

export async function runAudioHostTests(): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-audio-host-'));
    const folder = vscode.Uri.file(root);
    const uri = vscode.Uri.joinPath(folder, 'test_sounds.dat54.rel');
    const plain = vscode.Uri.joinPath(folder, 'unrelated.dat');
    const rawAudio = vscode.Uri.joinPath(folder, 'audio.dat');
    try {
        await fs.writeFile(uri.fsPath, emptyDat54());
        await documentLifecycle(uri, folder);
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
