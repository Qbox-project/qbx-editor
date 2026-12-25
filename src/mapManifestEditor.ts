import { randomBytes } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { message, readBounded, record, watchFile } from './assetFiles';
import { readAssetBytes } from './assetInventory';
import { browserStyles } from './browserStyles';
import { MAX_MAP_XML_BYTES } from './mapFormat';
import { readMapManifest, type MapManifest } from './mapManifest';

const PAGE_SIZE = 100;

function escapeHtml(text: string): string {
    return text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}

async function manifestBytes(uri: vscode.Uri): Promise<Buffer> {
    if (uri.scheme === 'file') {
        const file = await realpath(uri.fsPath);
        return readAssetBytes(path.dirname(file), path.basename(file), MAX_MAP_XML_BYTES);
    }
    return readBounded(uri, MAX_MAP_XML_BYTES);
}

type Focus = 'group' | 'previous' | 'next';
function entries(manifest: MapManifest, selected: number, page: number, focus?: Focus): string {
    const group = manifest.groups[selected];
    if (!group) { return '<p role="status">This manifest contains no entries in the supported groups.</p>'; }
    const start = page * PAGE_SIZE;
    const pages = Math.ceil(group.rows.length / PAGE_SIZE);
    const options = manifest.groups.map((item, index) =>
        `<option value="${index}"${index === selected ? ' selected' : ''}>${escapeHtml(item.name)} (${item.rows.length.toLocaleString()})</option>`).join('');
    const columns = group.columns.map((column) => `<th scope="col">${escapeHtml(column)}</th>`).join('');
    const rows = group.rows.slice(start, start + PAGE_SIZE).map((row) =>
        `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('');
    // Keep keyboard focus on an available control after moving to the first or last page.
    const target = focus === 'previous' && page === 0 ? 'next' : focus === 'next' && page + 1 >= pages ? 'previous' : focus;
    const autofocus = (control: Focus) => control === target ? ' autofocus' : '';
    const navigation = pages <= 1 ? '' : `<nav aria-label="Entry pages">
<button id="previous"${page === 0 ? ' disabled' : ''}${autofocus('previous')}>Previous</button>
<span role="status">Page ${page + 1} of ${pages.toLocaleString()}</span>
<button id="next"${page + 1 >= pages ? ' disabled' : ''}${autofocus('next')}>Next</button></nav>`;
    return `<div class="controls"><label>Manifest group <select id="group"${autofocus('group')}>${options}</select></label>${navigation}</div>
<div class="entries" tabindex="0" role="region" aria-label="Manifest entries"><table>
<caption>${escapeHtml(group.name)} &middot; ${start + 1}&ndash;${Math.min(start + PAGE_SIZE, group.rows.length).toLocaleString()} of ${group.rows.length.toLocaleString()} entries</caption>
<thead><tr>${columns}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

function html(title: string, format: string, contents: string): string {
    const nonce = randomBytes(16).toString('hex');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>FiveM Map Manifest Viewer</title><style nonce="${nonce}">${browserStyles}
body { padding:clamp(12px,3vw,28px); }
main { max-width:1100px; margin:auto; }
header { padding:0 0 14px; }
h1 { overflow-wrap:anywhere; }
.format,caption { color:var(--vscode-descriptionForeground); }
.format { margin:2px 0 0; }
.controls,nav { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
.controls { justify-content:space-between; margin-block:16px; }
label { min-width:0; }
select { max-width:100%; }
.entries { overflow-x:auto; }
table { margin:0; }
caption { text-align:left; padding-bottom:8px; }
td { white-space:pre-wrap; font-family:var(--vscode-editor-font-family,monospace); }
[role=alert] { color:var(--vscode-errorForeground); overflow-wrap:anywhere; }
</style></head><body><main><header><h1>${escapeHtml(title)}</h1>${format ? `<p class="format">Map manifest &middot; ${escapeHtml(format)}</p>` : ''}</header>
${contents}</main><script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const group = document.getElementById('group');
group?.addEventListener('change', () => vscode.postMessage({ type: 'group', index: Number(group.value) }));
for (const type of ['previous', 'next']) {
    document.getElementById(type)?.addEventListener('click', () => vscode.postMessage({ type }));
}
</script></body></html>`;
}

/** Displays one page at a time and follows replacements of the manifest on disk. */
export async function openMapManifestEditor(uri: vscode.Uri, panel: vscode.WebviewPanel): Promise<void> {
    const title = path.posix.basename(uri.path);
    let manifest: MapManifest | undefined;
    let selected = 0, page = 0, generation = 0;
    let disposed = false;
    panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [] };
    const render = (focus?: Focus): void => {
        if (manifest && !disposed) { panel.webview.html = html(title, manifest.format, entries(manifest, selected, page, focus)); }
    };
    const load = async (): Promise<void> => {
        const current = ++generation;
        try {
            const bytes = await manifestBytes(uri);
            if (disposed || generation !== current) { return; }
            const next = readMapManifest(bytes);
            const name = manifest?.groups[selected]?.name;
            selected = Math.max(0, next.groups.findIndex((group) => group.name === name));
            const count = next.groups[selected]?.rows.length ?? 0;
            page = next.groups[selected]?.name === name ? Math.min(page, Math.max(0, Math.ceil(count / PAGE_SIZE) - 1)) : 0;
            manifest = next;
            render();
        } catch (error) {
            if (disposed || generation !== current) { return; }
            manifest = undefined;
            panel.webview.html = html(title, '', `<p role="alert">Could not read the map manifest. ${escapeHtml(message(error))}</p>`);
        }
    };
    const subscriptions = [
        watchFile(uri, () => { void load(); }),
        panel.webview.onDidReceiveMessage((action: unknown) => {
            if (!manifest || !record(action)) { return; }
            if (action.type === 'group' && typeof action.index === 'number' && Number.isSafeInteger(action.index) && manifest.groups[action.index]) {
                selected = action.index; page = 0; render('group');
            } else if (action.type === 'previous' && page > 0) {
                --page; render('previous');
            } else if (action.type === 'next' && (page + 1) * PAGE_SIZE < (manifest.groups[selected]?.rows.length ?? 0)) {
                ++page; render('next');
            }
        }),
        panel.onDidDispose(() => { disposed = true; manifest = undefined; subscriptions.forEach((subscription) => subscription.dispose()); }),
    ];
    panel.webview.html = html(title, '', '<p role="status">Reading map manifest…</p>');
    await load();
}
