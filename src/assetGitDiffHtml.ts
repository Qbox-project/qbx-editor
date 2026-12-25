import { randomBytes } from 'node:crypto';
import { browserStyles } from './browserStyles';

export function getAssetGitDiffHtml(): string {
    const nonce = randomBytes(16).toString('hex');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>Asset comparison</title><style nonce="${nonce}">
${browserStyles}
h1 { overflow-wrap:anywhere; font-size:19px; }
.heading { margin-bottom:6px; }
#revision, #summary { margin:6px 0; }
#revision { color:var(--vscode-descriptionForeground); }
.search-row { flex-wrap:wrap; margin-top:12px; }
#search { flex:1 1 190px; }
#notes { padding-left:20px; }
.records { flex:1; overflow:auto; min-height:0; padding:0 12px; }
table { table-layout:fixed; margin:0; }
th { position:sticky; top:0; }
th:first-child { width:13%; }
th:nth-child(2) { width:23%; }
td { white-space:pre-wrap; }
td small { display:block; color:var(--vscode-descriptionForeground); }
td.added { color:var(--vscode-gitDecoration-addedResourceForeground); }
td.changed { color:var(--vscode-gitDecoration-modifiedResourceForeground); }
td.removed { color:var(--vscode-gitDecoration-deletedResourceForeground); }
#empty { padding:8px; }
</style></head><body><main class="app">
<header><div class="heading"><h1 id="file">Asset comparison</h1><button id="reload" disabled>Reload</button></div>
<p id="revision"></p><p id="summary" role="status">Reading HEAD and the saved file…</p>
<p id="totals" hidden></p><ul id="notes" hidden></ul>
<div id="tools" class="search-row" hidden><input type="search" id="search" maxlength="256" placeholder="Find a record or value" aria-label="Find a record or value">
<select id="filter" aria-label="Change type"><option value="">All changes</option><option value="added">Added</option><option value="removed">Removed</option><option value="changed">Changed</option></select></div>
</header><div class="records"><p id="empty" hidden>No matching changes.</p>
<table id="table" hidden><thead><tr><th scope="col">Change</th><th scope="col">Record</th>
<th scope="col">Before · HEAD</th><th scope="col">After · Saved file</th></tr></thead><tbody id="rows"></tbody></table></div>
<nav id="pages" class="pagination" aria-label="Change pages" hidden><button id="previous">Previous</button>
<span id="range" role="status"></span><button id="next">Next</button></nav>
</main><script nonce="${nonce}">
const bridge = acquireVsCodeApi();
const el = id => document.getElementById(id);
const stored = bridge.getState() || {};
const search = el('search'), filter = el('filter');
search.value = typeof stored.query === 'string' ? stored.query.slice(0, 256) : '';
filter.value = ['added','removed','changed'].includes(stored.kind) ? stored.kind : '';
let page = Number.isSafeInteger(stored.page) ? stored.page : 0;
const pageSize = 50;
let changes = [];

function row(change) {
    const tr = document.createElement('tr');
    const kind = tr.insertCell();
    kind.className = change.kind;
    kind.textContent = change.kind.charAt(0).toUpperCase() + change.kind.slice(1);
    const record = tr.insertCell();
    record.textContent = change.label;
    if (change.key !== change.label) {
        const key = document.createElement('small'); key.textContent = change.key; record.append(key);
    }
    for (const value of [change.before, change.after]) {
        const cell = tr.insertCell();
        cell.textContent = value === undefined ? '—' : value === '' ? '(empty)' : value;
    }
    return tr;
}

function renderPage() {
    const needle = search.value.toLowerCase();
    const matches = changes.filter(change => (!filter.value || change.kind === filter.value) &&
        (!needle || [change.label,change.key,change.before,change.after].some(value => value?.toLowerCase().includes(needle))));
    const pages = Math.ceil(matches.length / pageSize);
    page = Math.max(0, Math.min(page, pages - 1));
    const start = page * pageSize;
    el('rows').replaceChildren(...matches.slice(start, start + pageSize).map(row));
    el('table').hidden = !matches.length;
    el('empty').hidden = !changes.length || !!matches.length;
    el('pages').hidden = !matches.length;
    el('range').textContent = (start + 1) + '–' + Math.min(matches.length, start + pageSize) + ' of ' + matches.length;
    el('previous').disabled = page === 0;
    el('next').disabled = page + 1 >= pages;
    bridge.setState({query: search.value, kind: filter.value, page});
    document.querySelector('.records').scrollTop = 0;
}
search.addEventListener('input', () => { page = 0; renderPage(); });
filter.addEventListener('change', () => { page = 0; renderPage(); });
el('previous').onclick = () => { page--; renderPage(); };
el('next').onclick = () => { page++; renderPage(); };
el('reload').onclick = () => { el('reload').disabled = true; bridge.postMessage({type:'reload'}); };

window.addEventListener('message', event => {
    const state = event.data;
    el('file').textContent = state.file;
    el('reload').disabled = state.type === 'loading';
    const diff = state.diff;
    el('revision').textContent = diff ? state.status + ' · ' + diff.format + ' · ' +
        (state.head ? 'HEAD ' + state.head.slice(0, 12) : 'HEAD has no commits') + ' → Saved working file' : '';
    el('revision').title = state.head || '';
    el('summary').textContent = diff ? diff.summary : state.message;
    el('summary').className = state.type === 'error' || diff?.status === 'error' ? 'notice' : '';
    el('totals').hidden = diff?.status !== 'ok';
    if (diff?.status === 'ok') {
        const counts = diff.counts;
        el('totals').textContent = counts.added + ' added · ' + counts.removed + ' removed · ' + counts.changed + ' changed';
    }
    const notes = diff?.notes || [];
    el('notes').replaceChildren(...notes.map(text => { const li = document.createElement('li'); li.textContent = text; return li; }));
    el('notes').hidden = !notes.length;
    changes = diff?.changes || [];
    el('tools').hidden = !changes.length;
    if (diff || state.type === 'error') { renderPage(); }
    else { for (const id of ['table','empty','pages']) el(id).hidden = true; }
});
bridge.postMessage({type:'ready'});
</script></body></html>`;
}
