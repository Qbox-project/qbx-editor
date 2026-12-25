import { randomBytes } from 'node:crypto';
import { browserStyles } from './browserStyles';
import { viewerStyles } from './viewerStyles';
import { MAX_GXT2_TEXT_BYTES } from './gxt2Format';

export function getGxt2Html(): string {
    const nonce = randomBytes(16).toString('hex');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>GXT2 text entries</title><style nonce="${nonce}">
${browserStyles}
${viewerStyles}
.toolbar, .form-actions, .pagination { display:flex; flex-wrap:wrap; align-items:center; gap:8px; }
.toolbar { margin-top:10px; }
input[type=search] { flex:1 1 200px; }
.table-pane { flex:1; min-height:80px; }
table.data { margin:0; }
table.data td,table.data th { padding:7px 12px; }
tr[aria-current="true"] { background:var(--vscode-list-inactiveSelectionBackground); }
td { white-space:pre-wrap; }
td button { color:var(--vscode-textLink-foreground); background:transparent; padding:2px; text-align:left; font-family:var(--vscode-editor-font-family,monospace); }
td button:hover:not(:disabled) { background:transparent; text-decoration:underline; }
small { display:block; font-family:var(--vscode-editor-font-family,monospace); }
#summary { margin:8px 0 0; }
.pagination { justify-content:flex-end; }
dialog { background:var(--vscode-editor-background); color:var(--vscode-foreground); border:1px solid var(--vscode-panel-border,#555); width:min(580px,94vw); max-height:90vh; padding:16px; border-radius:4px; }
dialog::backdrop { background:rgba(0,0,0,.4); }
form label { display:block; font-weight:600; margin-bottom:3px; }
#key,textarea { width:100%; margin-bottom:8px; }
textarea { background:var(--vscode-input-background); color:var(--vscode-input-foreground); font:inherit; border:1px solid var(--vscode-input-border,transparent); border-radius:3px; padding:7px 9px; resize:vertical; }
textarea:focus { outline:2px solid var(--vscode-focusBorder); }
details pre { max-height:130px; overflow:auto; }
.notice { margin:6px 12px; }
</style></head>
<body><main class="app">
<header><h1 id="file">GXT2 text entries</h1>
<div class="toolbar"><input id="search" type="search" aria-label="Search GXT2 entries" placeholder="Find text, label or 0x hash" maxlength="256">
<button id="add" disabled>Add entry</button><button id="compare">Compare language…</button><button id="clear" hidden>Close comparison</button>
<select id="filter" aria-label="Translation differences" hidden>
<option value="all">All entries</option><option value="missing">Missing in comparison</option><option value="extra">Extra in comparison</option><option value="changed">Changed text</option><option value="equal">Identical text</option></select></div>
<p id="summary" class="muted" hidden></p></header>
<div id="error" class="notice" role="alert" hidden></div>
<section class="table-pane" aria-label="GXT2 records"><div class="table-scroll">
<table id="table" class="data" hidden><thead><tr><th scope="col">Label / hash</th><th scope="col" id="current">Text</th>
<th scope="col" id="other" hidden>Comparison</th><th scope="col" id="difference" hidden>Difference</th></tr></thead><tbody id="rows"></tbody></table>
<p id="empty" class="empty" hidden>No matching entries.</p></div>
<nav id="pages" class="pagination" aria-label="GXT2 entry pages" hidden><button id="previous">Previous</button><span id="range"></span><button id="next">Next</button></nav>
</section>
<dialog id="dialog" aria-label="GXT2 entry"><form id="edit"><div id="entry-error" class="notice" role="alert" hidden></div>
<label for="key">Label or hexadecimal hash</label><input id="key" maxlength="256" placeholder="MY_LABEL or 0xB779A091" required>
<label for="text">Text</label><textarea id="text" rows="3" maxlength="${2 * MAX_GXT2_TEXT_BYTES}"></textarea>
<p class="muted" id="escapes" hidden>Carriage returns appear as <code>\\r</code>. Use <code>\\\\</code> for a literal backslash.</p>
<details id="reference" hidden><summary id="reference-title"></summary><pre id="reference-text"></pre></details>
<div class="form-actions"><button type="submit" class="primary" id="apply">Apply edit</button><button type="button" id="cancel">Cancel</button></div></form></dialog>
<footer id="status" class="status-bar" role="status">Loading entries…</footer></main>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const el = id => document.getElementById(id);
const search = el('search'), filter = el('filter'), form = el('edit'), dialog = el('dialog'), key = el('key'), text = el('text');
const restored = vscode.getState() || {};
let page = Number.isSafeInteger(restored.page) ? restored.page : 0;
let revision, editRevision, add, escapeCR, pending = false, timer;
let selected = restored.selected;
search.value = typeof restored.query === 'string' ? restored.query.slice(0, 256) : '';
const differenceLabels = { missing: 'Missing in comparison', extra: 'Extra in comparison', changed: 'Changed', equal: 'Identical' };

function list() {
    vscode.setState({ query: search.value, page, selected });
    vscode.postMessage({ type: 'list', query: search.value, filter: filter.value, page });
}
function openForm(entry) {
    editRevision = entry.revision;
    add = entry.current === undefined;
    key.value = entry.key || '';
    key.readOnly = !!entry.key;
    // Textarea values normalize CR and CRLF to LF. Only entries containing CR need escaping.
    const raw = entry.current || '';
    escapeCR = raw.includes('\\r');
    text.value = escapeCR ? raw.replaceAll('\\\\', '\\\\\\\\').replaceAll('\\r', '\\\\r') : raw;
    el('escapes').hidden = !escapeCR;
    el('reference').hidden = entry.compared === undefined;
    el('reference').open = entry.compared !== undefined;
    el('reference-title').textContent = el('other').textContent;
    el('reference-text').textContent = entry.compared || '';
    el('apply').textContent = add ? 'Add entry' : 'Apply edit';
    if (!dialog.open) dialog.showModal();
    el('entry-error').hidden = true;
    el('error').hidden = true;
    (key.readOnly ? text : key).focus();
}
function entryRow(entry) {
    const tr = document.createElement('tr'), cell = tr.insertCell(), button = document.createElement('button');
    tr.dataset.key = entry.key;
    if (entry.key === selected) tr.setAttribute('aria-current', 'true');
    button.textContent = entry.label || entry.key;
    button.title = (entry.current === undefined ? 'Add ' : 'Edit ') + entry.key;
    button.addEventListener('click', () => {
        el('rows').querySelector('[aria-current]')?.removeAttribute('aria-current');
        selected = entry.key;
        tr.setAttribute('aria-current', 'true');
        vscode.setState({ query: search.value, page, selected });
        vscode.postMessage({ type: 'openEntry', key: entry.key, revision });
    });
    cell.append(button);
    if (entry.label) {
        const hash = document.createElement('small'); hash.textContent = entry.key; cell.append(hash);
    }
    tr.insertCell().textContent = entry.current ?? '—';
    if (entry.difference) {
        tr.insertCell().textContent = entry.compared ?? '—';
        tr.insertCell().textContent = differenceLabels[entry.difference];
    }
    return tr;
}
function render(state) {
    revision = state.revision;
    page = state.page;
    el('add').disabled = false;
    el('file').textContent = state.title;
    const comparing = state.comparison !== undefined, counts = state.counts;
    el('current').textContent = comparing ? state.title : 'Text';
    el('other').textContent = state.comparison || '';
    for (const id of ['other','difference','filter','clear','summary']) el(id).hidden = !comparing;
    if (!comparing) filter.value = 'all';
    el('summary').textContent = comparing ? state.comparison + ' · ' + counts.missing + ' missing · ' + counts.extra + ' extra · ' + counts.changed + ' changed · ' + counts.equal + ' identical' : '';
    el('rows').replaceChildren(...state.rows.map(entryRow));
    el('table').hidden = !state.rows.length;
    el('empty').hidden = !!state.rows.length;
    el('pages').hidden = state.pages < 2;
    el('range').textContent = 'Page ' + (page + 1) + ' of ' + state.pages;
    el('previous').disabled = page === 0;
    el('next').disabled = page + 1 >= state.pages;
    el('status').textContent = state.total.toLocaleString() + (state.total === 1 ? ' entry' : ' entries');
}
search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { page = 0; list(); }, 120); });
filter.addEventListener('change', () => { page = 0; list(); });
el('previous').addEventListener('click', () => { page--; list(); });
el('next').addEventListener('click', () => { page++; list(); });
el('add').addEventListener('click', () => openForm({ revision }));
el('compare').addEventListener('click', () => vscode.postMessage({ type: 'compare' }));
el('clear').addEventListener('click', () => vscode.postMessage({ type: 'clearComparison' }));
el('cancel').addEventListener('click', () => dialog.close());
form.addEventListener('submit', event => {
    event.preventDefault();
    if (pending) return;
    pending = true;
    el('apply').disabled = true;
    const value = escapeCR ? text.value.replace(/\\\\([\\\\r])/g, (_, c) => c === 'r' ? '\\r' : '\\\\') : text.value;
    vscode.postMessage({ type: 'apply', revision: editRevision, key: key.value, text: value, add });
});
window.addEventListener('message', ({ data }) => {
    if (data.type === 'state') render(data);
    if (data.type === 'reveal') {
        clearTimeout(timer);
        search.value = ''; filter.value = 'all'; selected = data.key;
        render(data.state);
        const row = Array.from(el('rows').rows).find(row => row.dataset.key === selected);
        if (row) {
            row.scrollIntoView({ block: 'center' });
            vscode.setState({ query: search.value, page, selected });
            if (!dialog.open) row.querySelector('button').focus();
            vscode.postMessage({ type: dialog.open && key.value !== selected ? 'definitionBlocked' : 'definitionShown', id: data.id });
        }
    }
    if (data.type === 'entry') openForm(data);
    if (data.type === 'error' || data.type === 'applied') {
        pending = false;
        el('apply').disabled = false;
        const error = el(dialog.open ? 'entry-error' : 'error');
        error.hidden = data.type !== 'error';
        error.textContent = data.message || '';
        if (data.type === 'applied' && dialog.open) dialog.close();
    }
});
list();
vscode.postMessage({ type: 'ready' });
</script></body></html>`;
}
