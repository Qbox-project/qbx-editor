import { randomBytes } from 'node:crypto';
import { browserStyles } from './browserStyles';

export function getResourceApiCheckHtml(): string {
    const nonce = randomBytes(16).toString('hex');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>Resource API changes</title><style nonce="${nonce}">${browserStyles}
h1,.row h2,.row p { overflow-wrap:anywhere; }
#summary { color:var(--vscode-descriptionForeground); }
#rows { flex:1; min-height:0; overflow:auto; padding:0 24px; }
.row { padding:12px 0; border-bottom:1px solid var(--vscode-panel-border); }
.row h2 { font-size:15px; margin:0; }
.row p { margin:5px 0; }
.row code { white-space:pre-wrap; overflow-wrap:anywhere; }
.row button { text-align:left; overflow-wrap:anywhere; }
</style></head><body><main class="app"><header><div class="heading"><h1 id="title">Resource API changes</h1><button id="reload" disabled>Reload</button></div>
<p id="summary" role="status">Reading resource sources…</p>
<label id="selector" hidden>Show <select id="group">
<option value="definitions">Definition changes</option><option value="affected">Affected calls</option><option value="review">Calls to review</option><option value="notes">Inspection notes</option>
</select></label></header><section id="rows" aria-label="Report entries"></section>
<nav id="pages" class="pagination" aria-label="Report pages" hidden><button id="previous">Previous</button><span id="range" role="status"></span><button id="next">Next</button></nav>
</main><script nonce="${nonce}">
const bridge = acquireVsCodeApi();
const el = id => document.getElementById(id);
const labels = { definitions:'Definition changes', affected:'Affected calls', review:'Calls to review', notes:'Inspection notes' };
const empty = { definitions:'No literal export or event definition changes found.', affected:'No definitively affected calls found.', review:'No questionable calls found.', notes:'No inspection notes.' };
let current;
function append(parent, tag, text) {
    const child = document.createElement(tag); child.textContent = text; parent.append(child); return child;
}
function render(row) {
    const item = document.createElement('article'); item.className = 'row';
    if (row.title) append(item, 'h2', row.title);
    if (row.status) append(item, 'p', row.status);
    for (const [label, value] of [['HEAD',row.before],['Saved',row.after]]) {
        if (value !== undefined) append(append(item, 'p', label + ' · '), 'code', value);
    }
    append(item, 'p', row.detail);
    if (row.link !== undefined) {
        const button = append(item, 'button', row.source);
        button.onclick = () => bridge.postMessage({type:'open', generation:current.generation, link:row.link});
    } else if (row.source) append(item, 'p', row.source);
    return item;
}
function page(group, number) {
    bridge.postMessage({type:'page', generation:current.generation, group, number});
}
el('previous').onclick = () => page(current.group, current.number - 1);
el('next').onclick = () => page(current.group, current.number + 1);
el('group').onchange = () => page(el('group').value, 0);
el('reload').onclick = () => bridge.postMessage({type:'reload'});
window.addEventListener('message', ({data}) => {
    if (!data || !['loading','error','report'].includes(data.type)) return;
    current = data;
    el('title').textContent = data.title;
    el('summary').textContent = data.summary;
    el('reload').disabled = data.type === 'loading';
    el('selector').hidden = data.type !== 'report';
    el('pages').hidden = data.type !== 'report' || data.counts[data.group] <= data.pageSize;
    const rows = el('rows'); rows.replaceChildren();
    if (data.type !== 'report') return;
    for (const option of el('group').options) option.textContent = labels[option.value] + ' (' + data.counts[option.value] + ')';
    el('group').value = data.group;
    for (const row of data.rows) rows.append(render(row));
    if (!data.rows.length) append(rows,'p',empty[data.group]);
    rows.scrollTop = 0;
    el('previous').disabled = data.number === 0;
    const end = data.number * data.pageSize + data.rows.length;
    el('next').disabled = end >= data.counts[data.group];
    el('range').textContent = (1 + data.number * data.pageSize) + '–' + end + ' of ' + data.counts[data.group];
});
bridge.postMessage({type:'ready'});
</script></body></html>`;
}
