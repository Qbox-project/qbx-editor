import { randomBytes } from 'node:crypto';
import { browserStyles } from './browserStyles';
import type { EntitySnapshot } from './entityInspectorFormat';

const presence = {
    visible: 'Present', notVisible: 'Not visible', offline: 'Client offline', timeout: 'Timed out', unavailable: 'Unavailable',
} as const;
const time = (seconds: number) => seconds <= 8_640_000_000_000
    ? new Date(seconds * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC') : `${seconds} s since Unix epoch`;

export function snapshotLabel(snapshot: EntitySnapshot): string {
    return `Net ID ${snapshot.networkId} · player ${snapshot.playerSource} · ${time(snapshot.requestedAt)} · ${snapshot.id}`;
}

export function snapshotComparison(snapshot: EntitySnapshot) {
    const observations = [snapshot.server, ...snapshot.clients];
    const field = (label: string, values: string[]) => ({ label, values });
    const unmeasured = 'Not measured';
    const fields = [
        field('Entity presence', observations.map(row => presence[row.status])),
        field('Network ID', observations.map(row => row.status === 'visible' ? String(row.networkId) : unmeasured)),
        field('Entity type', observations.map(row => row.status === 'visible' ? row.entityType : unmeasured)),
        field('Model hash', observations.map(row => row.status === 'visible' ? '0x' + row.model.toString(16).padStart(8, '0') : unmeasured)),
        field('Owner (server ID)', observations.map(row => row.status === 'visible' && row.owner !== undefined ? String(row.owner) : unmeasured)),
        field('Entity routing bucket', [snapshot.server.status === 'visible' && snapshot.server.routingBucket !== undefined
            ? String(snapshot.server.routingBucket) : unmeasured, ...snapshot.clients.map(() => unmeasured)]),
        field('Player routing bucket (server reading)', ['—', ...snapshot.clients.map(row =>
            row.playerRoutingBucket !== undefined ? String(row.playerRoutingBucket) : unmeasured)]),
        field('Server timestamp', observations.map(row => time(row.sampledAt))),
    ];
    const states = snapshot.keys.map((key, index) => {
        const readings = observations.map(row => {
            if (row.status !== 'visible') { return { text: unmeasured, measured: false }; }
            const reading = row.state[index];
            switch (reading.status) {
                case 'value': return { text: reading.numberText ?? JSON.stringify(reading.value), measured: true };
                case 'missing': return { text: 'Key absent', measured: true };
                case 'unavailable': return { text: 'Read unavailable', measured: false };
                case 'unsupported': return { text: 'Unsupported value', measured: false };
            }
        });
        const measured = readings.filter(reading => reading.measured);
        const differs = new Set(measured.map(reading => reading.text)).size > 1;
        const comparison = differs ? 'Differs' : measured.length < readings.length ? 'Incomplete' : 'Matches';
        return { label: key, values: readings.map(reading => reading.text), comparison };
    });
    const headers = ['Server', ...snapshot.clients.map(client => `Client ${client.playerSource}`)];
    const selection = snapshot.selection === 'netId' ? 'network ID' : snapshot.selection;
    return { headers, fields, states, summary: `Requested by player ${snapshot.playerSource} · selection ${selection} · completed ${time(snapshot.completedAt)}` };
}

export function entityInspectorHtml(): string {
    const nonce = randomBytes(16).toString('hex');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>OneSync entity inspector</title><style nonce="${nonce}">
${browserStyles}
body { overflow:auto; } main { max-width:1100px; margin:auto; padding:24px; }
h2 { font-size:1.13em; margin:24px 0 6px; }
#journal, #summary { color:var(--vscode-descriptionForeground); overflow-wrap:anywhere; }
label { display:block; font-weight:600; margin-bottom:5px; } select { width:100%; }
.tables { overflow-x:auto; } .tables table { min-width:400px; }
th[scope="row"] { max-width:16em; background:transparent; } td { white-space:pre-wrap; }
td.difference { font-weight:600; color:var(--vscode-charts-orange,var(--vscode-foreground)); }
details { border-top:1px solid var(--vscode-panel-border); padding-top:14px; margin-top:20px; } summary { cursor:pointer; font-weight:600; }
</style></head><body><main>
<h1>OneSync entity inspector</h1>
<p id="journal"></p>
<div class="actions"><button id="map">Choose journal…</button><button id="refresh">Refresh</button></div>
<p role="status" id="status">Looking for the inspector journal…</p>
<section id="snapshots" hidden><label for="choices">Snapshot</label><select id="choices"></select></section>
<section id="review" hidden>
  <p id="summary"></p>
  <h2 id="observationsTitle">Entity observations</h2>
  <div class="tables"><table id="observations" aria-labelledby="observationsTitle"></table></div>
  <h2 id="statesTitle">Selected state keys</h2><p id="noKeys">No state keys were requested.</p>
  <div class="tables"><table id="states" aria-labelledby="statesTitle"></table></div>
</section>
<details id="setup"><summary>Capture a snapshot</summary>
<p>Install the companion in your development server’s resources folder, grant your test principal <code>command.qbx_inspect</code>, then run <code>ensure qbx_editor_inspect</code> in the server console.</p>
<button id="install">Install inspector companion…</button>
<p>In game, choose <code>current</code> for your vehicle or ped, <code>aimed</code> for a targeted vehicle or ped, or supply a network ID. Use up to two client server IDs and up to eight state keys.</p>
<pre>/qbx_inspect current clients=12,23 keys=garage:plate,locked</pre>
<p>The companion saves <code>snapshots.json</code> in its resource folder. Choose that file here if it is mapped outside the workspace.</p>
</details></main>
<script nonce="${nonce}">
const api = acquireVsCodeApi();
const el = id => document.getElementById(id);
let revision;
for (const type of ['refresh','map','install']) { el(type).addEventListener('click', () => api.postMessage({type})); }
el('choices').addEventListener('change', () => api.postMessage({type:'select',id:el('choices').value,revision}));
function cell(tag, text, scope) {
    const node = document.createElement(tag); node.textContent = text; if (scope) node.scope = scope; return node;
}
function table(id, first, headers, rows, compare) {
    const element = el(id); element.replaceChildren(); element.hidden = !rows.length;
    if (!rows.length) return;
    const head = element.createTHead().insertRow();
    for (const title of [first, ...headers]) head.appendChild(cell('th',title,'col'));
    if (compare) head.appendChild(cell('th','Comparison','col'));
    const body = element.createTBody();
    for (const row of rows) {
        const tr = body.insertRow(); tr.appendChild(cell('th',row.label,'row'));
        for (const text of row.values) tr.appendChild(cell('td',text));
        if (compare) {
            const verdict = cell('td',row.comparison);
            if (row.comparison === 'Differs') verdict.className = 'difference';
            tr.appendChild(verdict);
        }
    }
}
window.addEventListener('message', event => {
    const view = event.data;
    if (view?.type !== 'entityView') return;
    revision = view.revision;
    el('journal').textContent = view.journal;
    el('status').textContent = view.status;
    el('snapshots').hidden = !view.options.length;
    el('choices').replaceChildren(...view.options.map(item => new Option(item.label, item.id)));
    el('choices').value = view.selected ?? '';
    el('review').hidden = !view.detail;
    if (view.detail) {
        const detail = view.detail;
        el('summary').textContent = detail.summary;
        table('observations','Measurement',detail.headers,detail.fields,false);
        table('states','State key',detail.headers,detail.states,detail.headers.length > 1);
        el('noKeys').hidden = !!detail.states.length;
    }
});
api.postMessage({type:'ready'});
</script></body></html>`;
}
