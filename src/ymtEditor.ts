import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { message, readBounded, watchFile } from './assetFiles';
import { MAX_ASSET_BYTES } from './assetFormats';
import { inspectYmt } from './ymtFormat';

type Inspection = Awaited<ReturnType<typeof inspectYmt>>;
const PREVIEW_CHARACTERS = 64 * 1024;

function escapeText(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function page(filename: string, inspection?: Inspection, error?: string): string {
    const nonce = randomBytes(16).toString('hex');
    let body = '<p role="status">Reading YMT metadata…</p>';
    if (error !== undefined) {
        body = `<p role="alert">Could not read the YMT file. ${escapeText(error)}</p>`;
    } else if (inspection) {
        const action = inspection.format === 'XML' ? 'Edit XML source' : 'Open as XML';
        body = `<div class="toolbar"><span>${escapeText(inspection.format)}</span><button id="open">${action}</button></div>
            ${inspection.xml.length > PREVIEW_CHARACTERS ? '<p>Showing the first 65,536 characters. Open the XML editor for the full document.</p>' : ''}
            <pre aria-label="XML preview"><code>${escapeText(inspection.xml.slice(0, PREVIEW_CHARACTERS))}</code></pre>`;
    }
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>FiveM YMT Viewer</title><style nonce="${nonce}">
body { padding: 16px 24px; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); font: var(--vscode-font-size)/1.5 var(--vscode-font-family); }
h1 { margin: 0 0 8px; font-size: 1.4em; overflow-wrap: anywhere; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
button { font: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 1px solid var(--vscode-contrastBorder, transparent); border-radius: 2px; padding: 4px 10px; cursor: pointer; }
button:hover { background: var(--vscode-button-hoverBackground); }
button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
pre { padding-top: 12px; border-top: 1px solid var(--vscode-panel-border); overflow: auto; font: var(--vscode-editor-font-size)/1.5 var(--vscode-editor-font-family); }
code { font: inherit; }
</style></head><body><main><h1>${escapeText(filename)}</h1>${body}</main>
<script nonce="${nonce}">const vs = acquireVsCodeApi(); document.getElementById('open')?.addEventListener('click', () => vs.postMessage('openXml'));</script></body></html>`;
}

async function openYmtXml(uri: vscode.Uri, inspection: Inspection): Promise<void> {
    let document = inspection.format === 'XML'
        ? await vscode.workspace.openTextDocument(uri)
        : await vscode.workspace.openTextDocument({ language: 'xml', content: inspection.xml });
    if (document.languageId !== 'xml') {
        document = await vscode.languages.setTextDocumentLanguage(document, 'xml');
    }
    await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: false });
}

export async function openYmtEditor(uri: vscode.Uri, panel: vscode.WebviewPanel): Promise<void> {
    const filename = path.posix.basename(uri.path);
    panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [] };
    let inspection: Inspection | undefined;
    let generation = 0;
    async function load(): Promise<void> {
        const current = ++generation;
        inspection = undefined;
        panel.webview.html = page(filename);
        try {
            const bytes = await readBounded(uri, MAX_ASSET_BYTES);
            if (generation !== current) { return; }
            const result = await inspectYmt(bytes);
            if (generation !== current) { return; }
            inspection = result;
            panel.webview.html = page(filename, result);
        } catch (error) {
            if (generation === current) { panel.webview.html = page(filename, undefined, message(error)); }
        }
    }
    const watcher = watchFile(uri, () => void load());
    const actions = panel.webview.onDidReceiveMessage(async (action: unknown) => {
        if (action !== 'openXml' || !inspection) { return; }
        try { await openYmtXml(uri, inspection); }
        catch (error) { void vscode.window.showErrorMessage(`Could not open ${filename} as XML. ${message(error)}`); }
    });
    panel.onDidDispose(() => { ++generation; inspection = undefined; watcher.dispose(); actions.dispose(); });
    await load();
}
