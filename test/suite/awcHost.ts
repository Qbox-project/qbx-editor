import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { assetContained } from '../../src/assetInventory';
import { AudioDocument, showAudioEditor } from '../../src/audioEditor';
import { audioHash } from '../../src/audioRel';
import { AwcDocument, makeAwcProvider, showAwcEditor } from '../../src/awcEditor';
import { readAwc } from '../../src/awcFormat';
import { AWC_ID_MASK, findWaveBanks, namesInBank, referencedStream, resolveWaveReference, waveIdentityProblem } from '../../src/awcReferences';

function emptyBank(flags = 0xff01): Buffer {
    const bytes = Buffer.alloc(16);
    bytes.write('ADAT');
    bytes.writeUInt16LE(1, 4);
    bytes.writeUInt16LE(flags, 6);
    bytes.writeUInt32LE(16, 12);
    return bytes;
}
function wave(frames: number): Buffer {
    const bytes = Buffer.alloc(44 + frames * 2);
    bytes.write('RIFF');
    bytes.writeUInt32LE(bytes.length - 8, 4);
    bytes.write('WAVEfmt ', 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(16000, 24);
    bytes.writeUInt32LE(32000, 28);
    bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write('data', 36);
    bytes.writeUInt32LE(frames * 2, 40);
    return bytes;
}

/** Drive the real webview script. Loading, searching and selecting must leave the player empty. */
async function exercisePreview(show: (panel: vscode.WebviewPanel) => void, button: string, search: string): Promise<void> {
    const panel = vscode.window.createWebviewPanel('qbxLua.test.wavePreview', 'Wave preview test', vscode.ViewColumn.One);
    try {
        await new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Timed out waiting for the preview webview.')), 15_000);
            panel.webview.onDidReceiveMessage(value => {
                if (value?.type !== 'previewTestResult') { return; }
                clearTimeout(timeout);
                try {
                    assert.equal(value.emptyBeforeClick, true, 'selection must leave the player empty');
                    assert.equal(value.received, true, `${button} should load a WAV into the local player (${value.detail})`);
                    resolve();
                } catch (error) { reject(error); }
            });
            show(panel);
            const html = panel.webview.html;
            const nonce = /<script nonce="([a-f0-9]+)">/.exec(html)?.[1];
            assert.ok(nonce);
            panel.webview.html = html.replace('</body>', `<script nonce="${nonce}">
                let emptyBeforeClick, clicked = false;
                window.addEventListener('message', ({ data }) => {
                    if (data.type === 'state' && !clicked) {
                        clicked = true;
                        const search = document.getElementById('search');
                        search.value = ${JSON.stringify(search)};
                        search.dispatchEvent(new Event('input'));
                        document.querySelector('#rows input').click();
                        const player = document.getElementById('player');
                        emptyBeforeClick = player.hidden && !player.hasAttribute('src');
                        document.getElementById(${JSON.stringify(button)}).click();
                    } else if (data.type === 'wave') {
                        const player = document.getElementById('player');
                        const detail = Object.prototype.toString.call(data.wav) + ', request ' + data.request + '/' + playRequest
                            + ', revision ' + data.revision + '/' + state?.revision;
                        vscode.postMessage({type:'previewTestResult', emptyBeforeClick, received:!player.hidden && player.src.startsWith('blob:'), detail});
                    }
                });
            </script></body>`);
        });
    } finally { panel.dispose(); }
}

export async function runAwcHostTests(): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-awc-host-'));
    const folder = vscode.Uri.file(root);
    const uri = vscode.Uri.joinPath(folder, 'sfx', 'dlc_sample', 'effects.awc');
    const relUri = vscode.Uri.joinPath(folder, 'data', 'sound.dat54.rel');
    const copy = vscode.Uri.joinPath(folder, 'effects-copy.awc');
    const waveHash = 0xe0000021, streamId = waveHash & AWC_ID_MASK;
    const edits = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<vscode.CustomDocument>>();
    const relEdits = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<AudioDocument>>();
    const history: vscode.CustomDocumentEditEvent<vscode.CustomDocument>[] = [];
    edits.event(edit => history.push(edit));
    const provider = makeAwcProvider(edits);
    const cancel = new vscode.CancellationTokenSource();
    const documents: vscode.CustomDocument[] = [];
    const open = async (target: vscode.Uri, backupId?: string) => {
        const document = await provider.openCustomDocument(target, { backupId, untitledDocumentData: undefined }, cancel.token);
        documents.push(document);
        assert.ok(document instanceof AwcDocument);
        return document;
    };
    try {
        await fs.mkdir(path.dirname(uri.fsPath), { recursive: true });
        await fs.mkdir(path.dirname(relUri.fsPath), { recursive: true });
        await fs.writeFile(path.join(root, 'fxmanifest.lua'), "data_file 'AUDIO_WAVEPACK' 'sfx/dlc_*'\ndata_file 'AUDIO_WAVEPACK' '../outside'\n");
        await fs.writeFile(uri.fsPath, emptyBank());
        const document = await open(uri);
        document.add('0xE0000021', wave(12));
        assert.match(document.identityProblem('0x20000021') ?? '', /already uses/);
        assert.deepEqual(await fs.readFile(uri.fsPath), emptyBank());
        assert.deepEqual(document.wave(0), wave(12));
        assert.equal(history[0].document, document);
        await history[0].undo();
        assert.throws(() => document.wave(0), /index/i);
        await history[0].redo();
        await provider.saveCustomDocument(document, cancel.token);
        const saved = await fs.readFile(uri.fsPath);
        assert.deepEqual(readAwc(saved).streams.map(stream => stream.id), [streamId]);
        document.replace(0, wave(20));
        assert.deepEqual(document.wave(0), wave(20));
        await history[1].undo();
        assert.deepEqual(document.wave(0), wave(12));
        await history[1].redo();
        assert.equal(history.length, 2);
        assert.throws(() => document.replace(0, Buffer.from('not WAV')), /WAV/i);
        assert.equal(history.length, 2);
        const backup = await provider.backupCustomDocument(document, { destination: vscode.Uri.joinPath(folder, 'backup') }, cancel.token);
        assert.deepEqual((await open(uri, backup.id)).wave(0), wave(20));
        const external = emptyBank(0xff00);
        await fs.writeFile(uri.fsPath, external);
        const restoredAfterChange = await open(uri, backup.id);
        assert.deepEqual(restoredAfterChange.wave(0), wave(20));
        await assert.rejects(async () => provider.saveCustomDocument(restoredAfterChange, cancel.token), /changed on disk/);
        await assert.rejects(async () => provider.saveCustomDocument(document, cancel.token), /changed on disk/);
        await assert.rejects(async () => provider.saveCustomDocumentAs(document, uri.with({ fragment: 'alias' }), cancel.token), /changed on disk/);
        assert.deepEqual(await fs.readFile(uri.fsPath), external);
        await provider.saveCustomDocumentAs(document, copy, cancel.token);
        assert.deepEqual((await open(copy)).wave(0), wave(20));
        await provider.revertCustomDocument(document, cancel.token);
        assert.throws(() => document.wave(0), /index/i);
        assert.throws(() => history[1].undo(), /changed since/);
        await fs.writeFile(uri.fsPath, saved);
        await provider.revertCustomDocument(document, cancel.token);
        const nested = path.join(root, 'sfx', 'dlc_nested');
        await fs.mkdir(nested);
        await fs.writeFile(path.join(nested, 'fxmanifest.lua'), "data_file 'AUDIO_WAVEPACK' '.'");
        await fs.writeFile(path.join(nested, 'effects.awc'), saved);
        assert.equal((await findWaveBanks(relUri)).length, 1, 'wave pack lookup excludes the undeclared copy and a nested resource');
        const reference = { container: audioHash('dlc_sample/effects'), wave: waveHash, slot: 2 };
        const resolved = await resolveWaveReference(relUri, reference, () => true);
        assert.equal(resolved?.stream.id, streamId);
        assert.equal(resolved?.uri.fsPath, uri.fsPath);
        assert.match(waveIdentityProblem('0x21', streamId) ?? '', /eight/);
        assert.match(waveIdentityProblem('0xE0000022', streamId) ?? '', /low 29 bits/);
        assert.equal(waveIdentityProblem('0xE0000021', streamId), undefined);
        assert.equal(waveIdentityProblem('0x00000021', streamId), undefined);
        assert.throws(() => referencedStream([resolved!.stream, resolved!.stream], waveHash), /multiple directory entries/i);
        const listedName = 'local_effect', listedHash = audioHash(listedName);
        const aliases = namesInBank([{ ...resolved!.stream, id: listedHash & AWC_ID_MASK }], new Map([[listedHash, listedName], [audioHash('other'), 'other']]));
        assert.deepEqual([...aliases.get(listedHash & AWC_ID_MASK)!], [listedName]);
        await assert.rejects(() => resolveWaveReference(relUri, { ...reference, container: audioHash('../outside/effects') }, () => true), /no local wave bank/i);

        const dat = Buffer.alloc(32);
        dat.writeUInt32LE(54, 0); dat.writeUInt32LE(4, 4); dat.writeUInt32LE(1, 8); dat.writeUInt32LE(4, 12);
        await fs.writeFile(relUri.fsPath, dat);
        const rel = await AudioDocument.open(relUri, { backupId: undefined, untitledDocumentData: undefined }, relEdits);
        documents.push(rel);
        rel.addSimpleSound('preview_target', 'dlc_sample/effects', '0xE0000021', 2);
        await exercisePreview(panel => showAwcEditor(document, panel), 'play', '0x00000021');
        await exercisePreview(panel => showAudioEditor(rel, panel), 'wave', 'preview_target');
        await vscode.commands.executeCommand('vscode.open', uri);
        const deadline = Date.now() + 15_000;
        const opened = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).some(({ input }) =>
            input instanceof vscode.TabInputCustom && input.viewType === 'qbxLua.awcEditor' && input.uri.toString() === uri.toString());
        while (!opened() && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 100)); }
        assert.ok(opened(), 'the AWC file opens in its default editor');
        await vscode.commands.executeCommand('qbxLua.openAwcEditor', uri, streamId);
    } finally {
        for (const document of documents) { document.dispose(); }
        cancel.dispose(); edits.dispose(); relEdits.dispose();
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input }) =>
            input instanceof vscode.TabInputCustom && input.uri.toString() === uri.toString());
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        assert.ok(assetContained(path.resolve(os.tmpdir()), path.resolve(root)) && path.basename(root).startsWith('qbx-awc-host-'));
        await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
}
