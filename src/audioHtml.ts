import { randomBytes } from 'node:crypto';
import { audioPlayerScript } from './audioPlayerHtml';
import { browserStyles } from './browserStyles';
import { viewerStyles } from './viewerStyles';

export function getAudioHtml(): string {
    const nonce = randomBytes(16).toString('hex');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; media-src blob:; base-uri 'none'; form-action 'none'">
<title>FiveM audio entries</title><style nonce="${nonce}">
${browserStyles}
${viewerStyles}
.viewer-heading { align-items:baseline; margin-bottom:0; }
.viewer-actions { justify-content:flex-start; }
.controls { display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-top:12px; }
.controls input { flex:1 1 200px; min-width:0; }
#read-only { margin:8px 0 0; }
.table-pane { flex:1; }
table.data td,table.data th { border-width:0 0 1px; padding:6px 16px; vertical-align:middle; }
table.data tbody tr:has(input:checked) { background:var(--vscode-list-activeSelectionBackground,#04395e); color:var(--vscode-list-activeSelectionForeground,#fff); }
.entry-label { display:flex; align-items:center; gap:9px; cursor:pointer; }
.entry-label input { flex:none; margin:0; accent-color:var(--vscode-focusBorder); }
.entry-label span { display:block; }
.entry-hash { font:0.95em var(--vscode-editor-font-family,monospace); }
.entry-name + .entry-hash { opacity:.78; font-size:.86em; }
.pagination { justify-content:flex-end; }
#sound-details,#set-details { border-top:1px solid var(--vscode-panel-border,#383838); padding:8px 16px; margin:0; max-height:40vh; overflow:auto; }
#set-details h2 { font-size:1em; margin:0 0 6px; }
#set-details pre { overflow:auto; padding:8px; background:var(--vscode-textCodeBlock-background); }
#reference-actions { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
#player { height:32px; max-width:100%; }
[hidden] { display:none !important; }
@media(max-width:500px) { table.data td,table.data th { padding:6px 8px; } }
</style></head>
<body><main class="app">
<header>
<div class="viewer-heading"><h1 id="file">Audio entries</h1><span id="family" class="muted"></span></div>
<div class="controls">
<input id="search" type="search" maxlength="256" placeholder="Find by name, hash or record type" aria-label="Find audio entries" disabled>
<div class="viewer-actions">
<button id="playable" class="primary" title="Map a SimpleSound or saved wave stream to an event callable from Lua" hidden>Create playable sound…</button>
<button id="clone" class="primary" title="Copy the selected entry under a new name or hash" disabled>Add from selection…</button>
<button id="sound" hidden>Add simple sound…</button>
<button id="pick-sound" hidden>Add from wave bank…</button>
</div></div>
<p id="read-only" class="muted" hidden></p>
</header>
<div id="error" class="viewer-error notice" role="alert" hidden></div>
<section class="table-pane" aria-label="Audio entries">
<div class="table-scroll">
<table id="entries" class="data" aria-label="Audio entry index" hidden>
<thead><tr><th scope="col">Entry name / hash</th><th scope="col">Record type</th><th scope="col" class="num">Bytes</th></tr></thead>
<tbody id="rows"></tbody></table>
<p id="empty" class="empty" hidden></p>
</div>
<nav id="pages" class="pagination" aria-label="Entry pages" hidden>
<button id="previous">Previous</button><span id="range"></span><button id="next">Next</button>
</nav></section>
<dl id="sound-details" class="facts compact" aria-label="Selected simple sound" hidden>
<dt>Container</dt><dd><button id="open-reference" title="Open the referenced stream in its wave bank"><span id="container"></span></button></dd>
<dt>REL wave hash (32-bit)</dt><dd id="reference-actions"><button id="wave" class="entry-hash" title="Play the referenced wave stream"></button><audio id="player" aria-label="Referenced stream audio" controls preload="none" hidden></audio></dd>
<dt>AWC stream ID (29-bit)</dt><dd id="awc-id" class="entry-hash"></dd>
<dt>Wave slot</dt><dd id="slot"></dd>
</dl>
<section id="set-details" aria-label="Selected SoundSet" hidden>
<h2 id="set-title">Sound set</h2>
<div class="viewer-actions"><button id="previous-event" aria-label="Previous sound event">Previous</button><span id="event-range"></span><button id="next-event" aria-label="Next sound event">Next</button></div>
<dl id="mapping" class="facts compact"><dt>Event</dt><dd id="event-name"></dd><dt>Sound</dt><dd id="mapped-sound"></dd></dl>
<button id="trace-event" hidden>Trace Sound</button>
<div id="playable-example" hidden>
<p>Include the AWC and compiled DAT54 in the manifest’s files list, save the dictionary and reload the resource before playing this event.</p>
<ul id="mount-notes"></ul>
<button id="copy-lua">Copy Lua example</button>
<pre id="lua-example"></pre></div>
</section>
<footer id="status" class="status-bar" role="status">Loading audio entries…</footer>
</main>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const el = (id) => document.getElementById(id);
const search = el('search');
const rows = el('rows');
const pageSize = 100;
const restored = vscode.getState() || {};
let page = Number.isSafeInteger(restored.page) ? restored.page : 0;
let selectedEntry;
let eventHash = restored.eventHash;
let state;
let matches = [];
search.value = typeof restored.query === 'string' ? restored.query : '';
${audioPlayerScript}
let resolving;

function hashLabel(value) {
    return '0x' + (value >>> 0).toString(16).toUpperCase().padStart(8, '0');
}
function namedHash(name, hash) {
    return name && name.toUpperCase() !== hashLabel(hash).toUpperCase() ? name + ' (' + hashLabel(hash) + ')' : hashLabel(hash);
}
function showEvent(entry) {
    const events = entry?.soundSet?.events;
    el('set-details').hidden = !events;
    if (!events) { eventHash = undefined; return; }
    const index = Math.max(0, events.findIndex(item => item.eventHash === eventHash));
    const event = events[index];
    eventHash = event?.eventHash;
    el('set-title').textContent = 'Sound set ' + namedHash(entry.name, entry.hash);
    el('previous-event').disabled = index === 0;
    el('next-event').disabled = index + 1 >= events.length;
    el('event-range').textContent = event ? 'Event ' + (index + 1) + ' of ' + events.length : 'Empty sound set';
    el('mapping').hidden = !event;
    el('trace-event').hidden = !event;
    el('event-name').textContent = event ? namedHash(event.eventName, event.eventHash) : '';
    el('mapped-sound').textContent = event ? namedHash(event.soundName, event.soundHash) : '';
    el('playable-example').hidden = !event?.example;
    el('lua-example').textContent = event?.example?.code || '';
    el('mount-notes').replaceChildren(...(event?.example?.notes || []).map(note => {
        const li = document.createElement('li'); li.textContent = note; return li;
    }));
}
function selectEntry(entry) {
    if (selectedEntry !== entry) {
        clearPlayer();
        if (resolving !== undefined) vscode.postMessage({ type: 'cancelReference' });
    }
    selectedEntry = entry;
    el('clone').disabled = !entry || !!state?.readOnly;
    const sound = entry?.simpleSound;
    el('sound-details').hidden = !sound;
    const containerName = sound?.containerName;
    el('container').textContent = sound
        ? (containerName ? containerName + ' (' + hashLabel(sound.container) + ')' : hashLabel(sound.container))
        : '';
    el('wave').textContent = sound ? 'Play ' + hashLabel(sound.wave) : '';
    el('awc-id').textContent = sound ? hashLabel(sound.wave & 0x1fffffff) : '';
    el('slot').textContent = sound ? String(sound.slot) : '';
    showEvent(entry);
    vscode.setState({ query: search.value, selected: entry?.hash ?? null,
        offset: entry?.offset, page, eventHash });
}
function entryRow(entry) {
    const row = document.createElement('tr');
    const label = document.createElement('label');
    label.className = 'entry-label';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'template';
    radio.value = String(entry.hash);
    radio.checked = selectedEntry === entry;
    radio.addEventListener('change', () => selectEntry(entry));
    const identity = document.createElement('span');
    if (entry.name) {
        const name = document.createElement('span');
        name.className = 'entry-name';
        name.textContent = entry.name;
        identity.append(name);
    }
    const hash = document.createElement('span');
    hash.className = 'entry-hash';
    hash.textContent = hashLabel(entry.hash);
    identity.append(hash);
    label.append(radio, identity);
    row.insertCell().append(label);
    row.insertCell().textContent = entry.typeName ? entry.typeName + ' (' + entry.type + ')' : 'Type ' + entry.type;
    const size = row.insertCell();
    size.className = 'num';
    size.textContent = entry.size.toLocaleString();
    return row;
}
function renderPage() {
    const pageCount = Math.ceil(matches.length / pageSize);
    page = Math.max(0, Math.min(page, pageCount - 1));
    const visible = matches.slice(page * pageSize, (page + 1) * pageSize);
    selectEntry(visible.includes(selectedEntry) ? selectedEntry : undefined);
    rows.replaceChildren(...visible.map(entryRow));
    el('entries').hidden = !visible.length;
    el('empty').hidden = !state || !!visible.length;
    el('empty').textContent = state?.entries.length ? 'No matching audio entries.' : 'This file has no audio entries.';
    el('pages').hidden = pageCount < 2;
    el('previous').disabled = page === 0;
    el('next').disabled = page + 1 >= pageCount;
    el('range').textContent = pageCount ? 'Page ' + (page + 1) + ' of ' + pageCount : '';
    const count = matches.length.toLocaleString();
    el('status').textContent = !state ? '' : search.value.trim()
        ? count + ' of ' + state.entries.length.toLocaleString() + ' entries match'
        : count + (matches.length === 1 ? ' entry' : ' entries');
    document.querySelector('.table-scroll').scrollTop = 0;
}
function filter() {
    const query = search.value.toLowerCase().trim();
    const entries = state?.entries ?? [];
    matches = query ? entries.filter((entry) =>
        [entry.name || '', hashLabel(entry.hash), entry.hash, entry.typeName || '', 'type ' + entry.type]
            .some((value) => String(value).toLowerCase().includes(query))) : entries;
    renderPage();
}
rows.addEventListener('click', (event) => {
    if (event.target.closest('label')) return;
    event.target.closest('tr')?.querySelector('input').click();
});
search.addEventListener('input', () => { page = 0; filter(); });
el('previous').addEventListener('click', () => { page--; renderPage(); });
el('next').addEventListener('click', () => { page++; renderPage(); });
el('clone').addEventListener('click', () => {
    if (state && !state.readOnly && selectedEntry)
        vscode.postMessage({ type: 'clone', revision: state.revision, hash: selectedEntry.hash, offset: selectedEntry.offset });
});
el('sound').addEventListener('click', () => {
    if (state && !state.readOnly && state.canAddSound)
        vscode.postMessage({ type: 'addSound', revision: state.revision });
});
el('pick-sound').addEventListener('click', () => {
    if (state?.canAddSound) vscode.postMessage({ type: 'pickSound', revision: state.revision });
});
function createPlayable() {
    if (!state?.canAddSound) {
        el('status').textContent = 'Choose a writable DAT54 sound dictionary to create a playable sound.';
        return;
    }
    vscode.postMessage({ type: 'createPlayable', revision: state.revision, hash: selectedEntry?.hash, offset: selectedEntry?.offset });
}
el('playable').addEventListener('click', createPlayable);
function moveEvent(step) {
    const events = selectedEntry?.soundSet?.events || [];
    const next = events[events.findIndex(event => event.eventHash === eventHash) + step];
    if (next) { eventHash = next.eventHash; selectEntry(selectedEntry); }
}
el('previous-event').addEventListener('click', () => moveEvent(-1));
el('next-event').addEventListener('click', () => moveEvent(1));
function traceSelected(id) {
    vscode.postMessage({ type: 'traceSelected', revision: state?.revision, hash: selectedEntry?.hash,
        offset: selectedEntry?.offset, eventHash, id });
}
el('trace-event').addEventListener('click', () => traceSelected());
el('copy-lua').addEventListener('click', () => {
    if (selectedEntry && state && eventHash !== undefined) {
        vscode.postMessage({ type: 'copyLua', revision: state.revision, hash: selectedEntry.hash, offset: selectedEntry.offset, eventHash });
    }
});
function referenceAction(type) {
    if (!selectedEntry?.simpleSound || !state || resolving !== undefined) return;
    clearPlayer();
    resolving = playRequest;
    el('wave').disabled = el('open-reference').disabled = true;
    vscode.postMessage({ type, revision: state.revision, hash: selectedEntry.hash, offset: selectedEntry.offset, request: playRequest });
}
el('wave').addEventListener('click', () => referenceAction('playReference'));
el('open-reference').addEventListener('click', () => referenceAction('openReference'));
window.addEventListener('message', ({ data }) => {
    if (data.type === 'wave') { playWave(data, state?.revision); return; }
    if (data.type === 'referenceDone') {
        if (resolving === data.request) { resolving = undefined; el('wave').disabled = el('open-reference').disabled = false; }
        return;
    }
    if (data.type !== 'state' && data.type !== 'error') return;
    clearPlayer();
    state = data.type === 'state' ? data : undefined;
    const saved = vscode.getState();
    selectedEntry = undefined;
    if (state && saved?.selected != null) {
        selectedEntry = state.entries.find(entry => entry.hash === saved.selected && entry.offset === saved.offset);
        eventHash = saved.eventHash;
    }
    const reveal = data.request?.type === 'reveal' ? data.request : undefined;
    let found = false;
    if (state && reveal) {
        const index = state.entries.findIndex(entry => entry.hash === reveal.setHash &&
            entry.soundSet?.events.some(event => event.eventHash === reveal.eventHash));
        if (index >= 0) {
            found = true; search.value = ''; page = Math.floor(index / pageSize);
            selectedEntry = state.entries[index]; eventHash = reveal.eventHash;
        }
    }
    document.title = state?.title ?? 'Audio entries';
    el('file').textContent = document.title;
    el('family').textContent = state ? 'DAT' + state.family : '';
    el('read-only').textContent = state?.readOnly || '';
    el('read-only').hidden = !state?.readOnly;
    el('error').textContent = state ? '' : data.message;
    el('error').hidden = !!state;
    el('sound').hidden = !state?.canAddSound;
    el('pick-sound').hidden = !state?.canAddSound;
    el('playable').hidden = !state?.canAddSound;
    el('sound').disabled = !state?.canAddSound || !!state.readOnly;
    search.disabled = !state;
    filter();
    if (found) {
        rows.querySelector('input:checked')?.scrollIntoView({ block: 'nearest' });
        el('set-details').scrollTop = 0;
    } else if (reveal) {
        el('status').textContent = 'The requested sound-set event is absent from the open dictionary.';
    }
    if (data.request?.type === 'createPlayable') createPlayable();
    if (data.request?.type === 'traceSelected') { traceSelected(data.id); return; }
    if (Number.isSafeInteger(data.id)) vscode.postMessage({ type: 'requestShown', id: data.id,
        failed: reveal ? !found : !state?.canAddSound });
});
vscode.postMessage({ type: 'ready' });
</script></body></html>`;
}
