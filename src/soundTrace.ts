import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { luaAssetReference, MAX_LUA_SOURCE_LENGTH } from './assetDefinitionLua';
import { assetContained, assetHash } from './assetInventory';
import { message, record } from './assetFiles';
import { audioPlayerScript, waveMessage } from './audioPlayerHtml';
import { awcWave, readAwc } from './awcFormat';
import { readWaveBank, referencedStream } from './awcReferences';
import { buildSoundTrace, type SoundTraceReport, type TraceQuery } from './soundTraceReport';

function escape(text: string): string {
    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}
function traceHtml(report: SoundTraceReport) {
    const nonce = randomBytes(16).toString('hex');
    const rows = report.rows.map(({ link, status, detail }) => `<li><h2>${escape(link)}</h2>
        <span class="status ${status === 'Found' ? 'found' : status === 'Uninspected' ? 'unknown' : 'issue'}">${status}</span>
        <p>${escape(detail)}</p></li>`).join('');
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; media-src blob:; base-uri 'none'; form-action 'none'">
<title>Trace Sound</title><style nonce="${nonce}">
body { color:var(--vscode-editor-foreground); background:var(--vscode-editor-background); font:var(--vscode-font-size)/1.5 var(--vscode-font-family); }
main { max-width:820px; margin:24px auto; padding:0 12px; }
h1 { font-size:1.55em; } h2 { font-size:1.05em; margin:0; }
ol { list-style:none; padding:0; }
li { display:grid; grid-template-columns:1fr auto; gap:3px 14px; padding:12px 0; border-top:1px solid var(--vscode-panel-border); }
p { grid-column:1/-1; margin:0; white-space:pre-wrap; overflow-wrap:anywhere; }
.status { font-weight:600; } .issue { color:var(--vscode-errorForeground); } .unknown { color:var(--vscode-editorWarning-foreground); }
.found { color:var(--vscode-descriptionForeground); }
button { font:inherit; border:1px solid var(--vscode-contrastBorder,transparent); border-radius:2px; padding:4px 10px; cursor:pointer; color:var(--vscode-button-foreground); background:var(--vscode-button-background); }
button:focus-visible { outline:2px solid var(--vscode-focusBorder); } audio { display:block; margin-top:10px; max-width:100%; } [hidden] { display:none !important; }
</style></head><body><main><h1>Trace Sound</h1><ol>${rows}</ol>
${report.stream?.playable ? '<button id="audition">Audition wave</button>' : ''}
${report.stream ? '<button id="open">Open stream in wave bank</button>' : ''}
<audio id="player" aria-label="Traced wave stream" controls preload="none" hidden></audio></main>
<script nonce="${nonce}">const vscode = acquireVsCodeApi();
${audioPlayerScript}
const audition = document.getElementById('audition');
audition?.addEventListener('click', () => { audition.disabled = true; clearPlayer(); vscode.postMessage({type:'play', request:playRequest}); });
document.getElementById('open')?.addEventListener('click', () => vscode.postMessage({type:'open'}));
window.addEventListener('message', ({data}) => {
    if (data.type === 'wave') playWave(data, 0);
    if (data.type === 'done' && audition) audition.disabled = false;
});
</script></body></html>`;
}

let panel: vscode.WebviewPanel | undefined;
let pending: vscode.CancellationTokenSource | undefined;

export async function showSoundTrace(query: TraceQuery, current: () => boolean): Promise<vscode.WebviewPanel | undefined> {
    pending?.cancel();
    const cancellation = new vscode.CancellationTokenSource();
    pending = cancellation;
    try {
        const report = await buildSoundTrace(query, cancellation.token);
        if (!current() || cancellation.token.isCancellationRequested) { return; }
        panel?.dispose();
        const view = vscode.window.createWebviewPanel('qbxLua.soundTrace', 'Trace Sound', vscode.ViewColumn.Beside,
            { enableScripts: true, enableCommandUris: false, localResourceRoots: [] });
        panel = view;
        let busy = false;
        const receive = view.webview.onDidReceiveMessage(async (value: unknown) => {
            const target = report.stream;
            if (!target || !record(value) || (value.type !== 'open' && value.type !== 'play')) { return; }
            if (busy) { return; }
            if (value.type === 'play' && (!target.playable || !Number.isSafeInteger(value.request))) { return; }
            busy = true;
            try {
                const bank = target.bank;
                if (path.relative(bank.root, await fs.realpath(bank.root))) {
                    throw new Error('The saved resource root changed. Run Trace Sound again.');
                }
                const bytes = await readWaveBank(bank);
                const stream = referencedStream(readAwc(bytes).streams, target.wave);
                if (panel !== view) { return; }
                if (value.type === 'play') {
                    await view.webview.postMessage(waveMessage(awcWave(bytes, stream.index), 0, value.request));
                } else {
                    const file = await fs.realpath(path.join(bank.root, bank.relative));
                    if (!assetContained(bank.root, file) || !/\.awc$/i.test(file)) { throw new Error('The saved wave bank path changed. Run Trace Sound again.'); }
                    await vscode.commands.executeCommand('qbxLua.openAwcEditor', vscode.Uri.file(file), stream.id);
                }
            } catch (error) { if (panel === view) { void vscode.window.showErrorMessage(message(error)); } }
            finally { busy = false; if (panel === view) { void view.webview.postMessage({type: 'done'}); } }
        });
        view.onDidDispose(() => { receive.dispose(); if (panel === view) { panel = undefined; } });
        view.webview.html = traceHtml(report);
        return view;
    } finally { if (pending === cancellation) { pending = undefined; } cancellation.dispose(); }
}

export async function traceSound(): Promise<void> {
    try {
        const active = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        if (active instanceof vscode.TabInputCustom && active.viewType === 'qbxLua.audioEditor') {
            await (await import('./audioEditor.js')).traceSelectedSound(active.uri);
            return;
        }
        const editor = vscode.window.activeTextEditor;
        if (editor?.document.languageId === 'lua' && editor.document.uri.scheme === 'file') {
            const doc = editor.document, at = editor.selection.active, version = doc.version;
            if (!vscode.workspace.getWorkspaceFolder(doc.uri)) { throw new Error('Open the FiveM resource workspace to trace a Lua sound event.'); }
            if (doc.offsetAt(doc.lineAt(doc.lineCount - 1).range.end) > MAX_LUA_SOURCE_LENGTH) { throw new Error('The Lua file exceeds the literal lookup limit.'); }
            const ref = luaAssetReference(doc.getText(), doc.offsetAt(at));
            if (ref?.kind === 'sound' && ref.soundSet) {
                await showSoundTrace({ uri: doc.uri, source: `${vscode.workspace.asRelativePath(doc.uri, true)} · line ${at.line + 1} · saved resource assets`,
                    eventHash: assetHash(ref.name), eventName: ref.name, setHash: assetHash(ref.soundSet), setName: ref.soundSet },
                () => doc.version === version && vscode.window.activeTextEditor === editor && editor.selection.active.isEqual(at));
                return;
            }
        }
        void vscode.window.showInformationMessage('Place the cursor inside a literal sound event in a supported PlaySound call, or select a DAT54 event in the Audio Editor.');
    } catch (error) {
        if (!(error instanceof vscode.CancellationError)) { void vscode.window.showErrorMessage(message(error)); }
    }
}
