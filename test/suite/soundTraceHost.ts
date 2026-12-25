import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AudioDocument } from '../../src/audioEditor';
import { appendSoundSetMapping, audioHash, readAudioRel } from '../../src/audioRel';
import { AWC_ID_MASK } from '../../src/awcReferences';
import { showSoundTrace } from '../../src/soundTrace';
import { buildSoundTrace, type SoundTraceReport, type TraceQuery } from '../../src/soundTraceReport';
import { simpleAudioFixture } from './audioRel';

// Independently encoded mono PCM AWC with three synthetic samples.
function syntheticBank(id: number) {
    const bytes = Buffer.from('41444154010000ff0100000024000000' + '11000040' +
        '4000006000000055' + '24000040010000fa' + '03000000ffffffff803e9cff0000000000000000' +
        '0000000000000000' + 'e80318fc0000', 'hex');
    bytes.writeUInt32LE(0x40000000 + id, 16);
    return bytes;
}

async function waitForTab(label: string) {
    const end = Date.now() + 15_000;
    while (vscode.window.tabGroups.activeTabGroup.activeTab?.label !== label) {
        if (Date.now() > end) { assert.fail(`Expected active tab ${label}, got ${vscode.window.tabGroups.activeTabGroup.activeTab?.label}`); }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

async function checkPlayer(query: TraceQuery, bank: vscode.Uri) {
    const view = await showSoundTrace(query, () => true);
    assert.ok(view);
    try {
        const test = new Promise<void>((resolve, reject) => {
            const timeout = setTimeout(() => reject(new Error('Trace Sound did not deliver the selected PCM stream.')), 15_000);
            view.webview.onDidReceiveMessage(data => {
                if (data.type !== 'tracePlayerResult') { return; }
                clearTimeout(timeout);
                try {
                    assert.equal(data.before, true);
                    assert.deepEqual(data.samples, [1000, -1000, 0]);
                    assert.equal(data.loaded, true);
                    resolve();
                } catch (error) { reject(error); }
            });
        });
        const html = view.webview.html, nonce = /<script nonce="([a-f0-9]+)">/.exec(html)?.[1];
        assert.ok(nonce);
        assert.match(html, /media-src blob:/);
        view.webview.html = html.replace('</body>', `<script nonce="${nonce}">
            const before = audioPlayer.hidden && !audioPlayer.hasAttribute('src');
            let opened = false;
            window.addEventListener('message', ({data}) => {
                if (data.type === 'wave') {
                    vscode.postMessage({type:'tracePlayerResult', before, samples:Array.from(new Int16Array(data.wav, 44)), loaded:audioPlayer.src.startsWith('blob:')});
                }
                if (data.type === 'done' && !opened) { opened = true; document.getElementById('open').click(); }
            });
            document.getElementById('audition').click();
        </script></body>`);
        await test;
        await waitForTab(path.basename(bank.fsPath));
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        assert.ok(tab instanceof vscode.TabInputCustom && tab.viewType === 'qbxLua.awcEditor' && tab.uri.toString() === bank.toString());
    } finally { view.dispose(); }
}

export async function runSoundTraceHostTests(): Promise<void> {
    await vscode.extensions.getExtension('qbox.qbx-lua')!.activate();
    const workspace = vscode.workspace.workspaceFolders![0].uri;
    const root = await fs.mkdtemp(path.join(workspace.fsPath, 'qbx-trace-'));
    const file = (name: string) => vscode.Uri.file(path.join(root, name));
    const lua = file('client.lua'), rel = file('audio/trace.dat54.rel'), bank = file('packs/qbx_audio/tones.awc');
    const manifest = file('fxmanifest.lua'), set = path.basename(root) + '_set', event = 'trace_ping';
    const source = `PlaySoundFromEntity(-1, '${event}', PlayerPedId(), '${set}', false, 0)`;
    const setHash = audioHash(set), eventHash = audioHash(event);
    const query: TraceQuery = { source, uri: lua, setHash, setName: set, eventHash, eventName: event };
    const cancellation = new vscode.CancellationTokenSource();
    const trace = (input = query) => buildSoundTrace(input, cancellation.token);
    const row = (result: SoundTraceReport, link: string) => {
        const match = result.rows.find(item => item.link === link);
        assert.ok(match, JSON.stringify(result.rows));
        return match;
    };
    const mounts = (dat: string, pack: string) => `fx_version 'cerulean'\ngame 'gta5'\ndata_file 'AUDIO_SOUNDDATA' '${dat}'\ndata_file 'AUDIO_WAVEPACK' '${pack}'`;
    const goodManifest = mounts('audio/trace.dat', 'packs/qbx_audio');
    const saved = appendSoundSetMapping(simpleAudioFixture(), { create: set }, event, 'demo_ping');
    const waveId = audioHash('ping') & AWC_ID_MASK;
    const edits = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<AudioDocument>>();
    let document: AudioDocument | undefined;
    try {
        await fs.mkdir(path.dirname(rel.fsPath), { recursive: true });
        await fs.mkdir(path.dirname(bank.fsPath), { recursive: true });
        await Promise.all([fs.writeFile(lua.fsPath, source), fs.writeFile(rel.fsPath, saved),
            fs.writeFile(manifest.fsPath, goodManifest), fs.writeFile(bank.fsPath, syntheticBank(waveId))]);
        const complete = await trace();
        assert.deepEqual(complete.rows.map(item => item.status), Array(8).fill('Found'), JSON.stringify(complete.rows));
        assert.equal(complete.stream?.wave, audioHash('ping'));
        assert.equal(complete.stream?.playable, true);
        await checkPlayer(query, bank);

        const doc = await vscode.workspace.openTextDocument(lua), at = doc.positionAt(source.indexOf(event) + 1);
        const focusLua = async () => {
            await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One, selection: new vscode.Range(at, at) });
            await waitForTab('client.lua');
        };
        await focusLua();
        await vscode.commands.executeCommand('qbxLua.traceSound');
        await waitForTab('Trace Sound');
        await focusLua();
        await vscode.commands.executeCommand('qbxLua.goToAssetDefinition');
        await waitForTab('trace.dat54.rel');
        await vscode.commands.executeCommand('qbxLua.traceSound');
        await waitForTab('Trace Sound');

        const absent = await trace({ ...query, eventHash: audioHash('missing'), eventName: 'missing' });
        assert.equal(row(absent, 'DAT54 event').status, 'Missing');
        assert.equal(absent.stream, undefined);
        const setMissing = await trace({ ...query, setHash: audioHash('no_set') });
        assert.equal(row(setMissing, 'DAT54 sound set').status, 'Missing');

        document = await AudioDocument.open(rel, { backupId: undefined, untitledDocumentData: undefined }, edits);
        document.createPlayable(set, 'unsaved_event', 'demo_ping', [], undefined);
        const offset = readAudioRel(saved).entries.find(entry => entry.hash === setHash)!.offset;
        const selected = document.traceEvent(setHash, offset, audioHash('unsaved_event'));
        const dirty = await trace(selected);
        assert.match(row(dirty, 'Source').detail, /unsaved/);
        assert.equal(row(dirty, 'DAT54 event').status, 'Found');
        assert.ok(dirty.stream?.playable);
        assert.equal(row(await trace({ ...query, eventHash: selected.eventHash }), 'DAT54 event').status, 'Missing');
        document.dispose(); document = undefined;

        await fs.writeFile(manifest.fsPath, mounts('audio/trace.dat54.rel', 'packs'));
        const wrong = await trace();
        assert.equal(row(wrong, 'AUDIO_SOUNDDATA').status, 'Path mismatch');
        assert.equal(row(wrong, 'AUDIO_WAVEPACK').status, 'Path mismatch');
        assert.match(row(wrong, 'AUDIO_WAVEPACK').detail, /Expected packs\/qbx_audio/);
        assert.ok(wrong.stream?.playable);
        await fs.writeFile(manifest.fsPath, "data_file 'AUDIO_SOUNDDATA' (folder .. '/trace.dat')\ndata_file 'AUDIO_WAVEPACK' (pack)");
        const computed = await trace();
        assert.equal(row(computed, 'AUDIO_SOUNDDATA').status, 'Uninspected');
        assert.equal(row(computed, 'AUDIO_WAVEPACK').status, 'Uninspected');
        const copyBank = file('alternate/qbx_audio/tones.awc');
        await fs.mkdir(path.dirname(copyBank.fsPath), { recursive: true });
        await fs.writeFile(copyBank.fsPath, syntheticBank(waveId));
        const twins = await trace();
        assert.equal(row(twins, 'AWC container').status, 'Ambiguous');
        assert.equal(twins.stream, undefined);
        await fs.unlink(copyBank.fsPath);
        await fs.writeFile(manifest.fsPath, goodManifest);
        const opaqueBank = syntheticBank(waveId);
        opaqueBank[36 + 19] = 0xff;
        await fs.writeFile(bank.fsPath, opaqueBank);
        const unsupported = await trace();
        assert.equal(row(unsupported, 'AWC stream').status, 'Found');
        assert.equal(unsupported.stream?.playable, false);
        const duplicateId = Buffer.alloc(24);
        syntheticBank(waveId).copy(duplicateId, 0, 0, 16);
        duplicateId.writeUInt32LE(2, 8);
        duplicateId.writeUInt32LE(24, 12);
        duplicateId.writeUInt32LE(waveId, 16);
        duplicateId.writeUInt32LE(waveId, 20);
        await fs.writeFile(bank.fsPath, duplicateId);
        assert.equal(row(await trace(), 'AWC stream').status, 'Ambiguous');
        await fs.writeFile(bank.fsPath, syntheticBank(waveId ^ 1));
        assert.equal(row(await trace(), 'AWC stream').status, 'Missing');
        await fs.unlink(bank.fsPath);
        assert.equal(row(await trace(), 'AWC container').status, 'Missing');
        await fs.writeFile(file('copy.dat54.rel').fsPath, saved);
        assert.equal(row(await trace(), 'DAT54 sound set').status, 'Ambiguous');
        await fs.writeFile(file('copy.dat54.rel').fsPath, simpleAudioFixture());
        assert.equal(row(await trace(), 'Child sound').status, 'Ambiguous');
        await fs.unlink(file('copy.dat54.rel').fsPath);
        const opaque = Buffer.from(saved);
        opaque[8 + readAudioRel(saved).entries.find(entry => entry.hash === audioHash('demo_ping'))!.offset] = 4;
        await fs.writeFile(rel.fsPath, opaque);
        assert.equal(row(await trace(), 'Child sound').status, 'Uninspected');
        const absentChild = Buffer.from(saved);
        absentChild.writeUInt32LE(audioHash('absent_child'), 8 + offset + 13);
        await fs.writeFile(rel.fsPath, absentChild);
        assert.equal(row(await trace(), 'Child sound').status, 'Missing');
    } finally {
        document?.dispose(); edits.dispose(); cancellation.dispose();
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input, label }) =>
            label === 'Trace Sound' || ((input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText)
                && [lua.toString(), rel.toString(), bank.toString()].includes(input.uri.toString())));
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}
