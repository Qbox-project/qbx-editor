import { randomBytes } from 'node:crypto';
import { audioPlayerScript } from './audioPlayerHtml';
import { browserStyles } from './browserStyles';
import { viewerStyles } from './viewerStyles';

export function getAwcHtml(): string {
    const nonce = randomBytes(16).toString('hex');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; media-src blob:; base-uri 'none'; form-action 'none'">
<title>Wave bank</title><style nonce="${nonce}">
${browserStyles}
${viewerStyles}
.viewer-bar input { flex:1 1 200px; min-width:0; }
.table-pane { flex:1; }
table.data td,table.data th { padding:6px 12px; vertical-align:middle; }
.identity { display:flex; align-items:center; gap:8px; cursor:pointer; }
.identity span { overflow-wrap:anywhere; }
.hash { font-family:var(--vscode-editor-font-family,monospace); }
.pagination { justify-content:flex-end; }
#preview { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:8px 16px; border-top:1px solid var(--vscode-panel-border); }
#player { height:32px; max-width:100%; }
#read-only { margin-bottom:0; }
[hidden] { display:none !important; }
</style></head>
<body><main class="app">
<header><div class="viewer-heading"><h1 id="file">Wave bank</h1></div>
<div class="viewer-bar"><input id="search" type="search" aria-label="Find streams" placeholder="Find by name, AWC ID or codec" maxlength="256" disabled>
<div class="viewer-actions"><button id="add" class="primary" disabled>Add WAV…</button><button id="replace" disabled>Replace with WAV…</button></div></div>
<p id="read-only" class="muted" hidden></p></header>
<div id="error" class="viewer-error notice" role="alert" hidden></div>
<section class="table-pane" aria-label="Bank streams"><div class="table-scroll">
<table id="streams" class="data" aria-label="Wave streams" hidden><thead><tr><th>Stream name / AWC ID</th><th>Codec</th>
<th class="num">Sample rate</th><th class="num">Duration</th></tr></thead><tbody id="rows"></tbody></table>
<p id="empty" class="empty" hidden></p></div>
<nav id="pages" class="pagination" aria-label="Stream pages" hidden><button id="previous">Previous</button><span id="range"></span><button id="next">Next</button></nav>
</section>
<div id="preview" hidden><button id="play">Play stream</button><span id="reason" class="muted"></span><audio id="player" aria-label="Stream audio" controls preload="none" hidden></audio></div>
<footer id="status" class="status-bar" role="status">Loading wave bank…</footer></main>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const el = id => document.getElementById(id);
const search = el('search'), rows = el('rows'), saved = vscode.getState() || {};
const hex = value => '0x' + value.toString(16).toUpperCase().padStart(8, '0');
const pageSize = 100;
let state, matches = [], selected;
let page = Number.isSafeInteger(saved.page) ? saved.page : 0;
search.value = typeof saved.query === 'string' ? saved.query : '';
${audioPlayerScript}
function select(stream) {
    if (selected !== stream) clearPlayer();
    selected = stream;
    el('replace').disabled = !stream || !!state?.readOnly;
    el('preview').hidden = !stream;
    el('play').disabled = !stream?.playable;
    el('reason').textContent = stream?.reason || '';
    vscode.setState({ query: search.value, page, index: stream?.index, id: stream?.id });
}
function rowFor(stream) {
    const row = document.createElement('tr');
    const label = document.createElement('label');
    label.className = 'identity';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'stream';
    radio.checked = stream === selected;
    radio.addEventListener('change', () => select(stream));
    const identity = document.createElement('span');
    if (stream.name) identity.append(document.createTextNode(stream.name), document.createElement('br'));
    const id = document.createElement('span');
    id.className = 'hash';
    id.textContent = hex(stream.id);
    identity.append(id);
    label.append(radio, identity);
    row.insertCell().append(label);
    row.insertCell().textContent = stream.codec;
    const rate = row.insertCell(), duration = row.insertCell();
    rate.className = duration.className = 'num';
    rate.textContent = stream.sampleRate ? stream.sampleRate.toLocaleString() + ' Hz' : '—';
    duration.textContent = stream.sampleRate ? (stream.samples / stream.sampleRate).toFixed(2) + ' s' : '—';
    return row;
}
function render() {
    const pages = Math.ceil(matches.length / pageSize);
    page = Math.max(0, Math.min(page, pages - 1));
    const visible = matches.slice(page * pageSize, (page + 1) * pageSize);
    select(visible.includes(selected) ? selected : undefined);
    rows.replaceChildren(...visible.map(rowFor));
    el('streams').hidden = !visible.length;
    el('empty').hidden = !state || !!visible.length;
    el('empty').textContent = state?.streams.length ? 'No matching streams.' : 'This bank has no streams.';
    el('pages').hidden = pages <= 1;
    el('previous').disabled = page === 0;
    el('next').disabled = page + 1 >= pages;
    el('range').textContent = 'Page ' + (page + 1) + ' of ' + pages;
    el('status').textContent = !state ? '' : search.value.trim()
        ? matches.length.toLocaleString() + ' of ' + state.streams.length.toLocaleString() + ' streams match'
        : matches.length.toLocaleString() + (matches.length === 1 ? ' stream' : ' streams');
    document.querySelector('.table-scroll').scrollTop = 0;
}
function filter() {
    const query = search.value.toLowerCase().trim();
    matches = (state?.streams || []).filter(stream => !query ||
        [stream.name || '', hex(stream.id), String(stream.id), stream.codec].some(text => text.toLowerCase().includes(query)));
    render();
}
rows.addEventListener('click', event => {
    if (!event.target.closest('label')) event.target.closest('tr')?.querySelector('input').click();
});
search.addEventListener('input', () => { page = 0; filter(); });
el('previous').addEventListener('click', () => { page--; render(); });
el('next').addEventListener('click', () => { page++; render(); });
el('add').addEventListener('click', () => { if (state && !state.readOnly) vscode.postMessage({ type: 'add', revision: state.revision }); });
el('replace').addEventListener('click', () => { if (state && selected && !state.readOnly) vscode.postMessage({ type: 'replace', index: selected.index, revision: state.revision }); });
el('play').addEventListener('click', () => {
    if (!selected?.playable) return;
    clearPlayer();
    vscode.postMessage({ type: 'preview', index: selected.index, revision: state.revision, request: playRequest });
});
window.addEventListener('message', ({ data }) => {
    if (data.type === 'wave') { playWave(data, state?.revision); return; }
    if (data.type !== 'state' && data.type !== 'error') return;
    clearPlayer();
    state = data.type === 'state' ? data : undefined;
    const restored = vscode.getState();
    selected = state?.streams.find(stream => stream.index === restored?.index && stream.id === restored?.id);
    if (state && data.revealId !== undefined) {
        search.value = '';
        selected = state.streams.find(stream => stream.id === data.revealId);
        page = selected ? Math.floor(selected.index / pageSize) : 0;
    }
    document.title = state?.title || 'Wave bank';
    el('file').textContent = document.title;
    el('read-only').textContent = state?.readOnly || '';
    el('read-only').hidden = !state?.readOnly;
    el('add').disabled = !state || !!state.readOnly;
    el('error').textContent = state ? '' : data.message;
    el('error').hidden = !!state;
    search.disabled = !state;
    filter();
    if (data.revealId !== undefined && state) {
        if (selected) rows.querySelector('input:checked')?.scrollIntoView({ block: 'nearest' });
        else el('status').textContent = 'The referenced stream is absent from the open bank.';
    }
});
vscode.postMessage({ type: 'ready' });
</script></body></html>`;
}
