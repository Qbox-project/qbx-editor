import { randomBytes } from 'node:crypto';
import { browserStyles } from './browserStyles';

export function placementCaptureHtml(): string {
    const nonce = randomBytes(16).toString('hex');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>Placement capture</title><style nonce="${nonce}">
${browserStyles}
body { overflow:auto; }
main { max-width:860px; padding:24px; margin:auto; }
h1 { margin:0; } h2 { font-size:1.1em; margin:18px 0 6px; }
.actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
.path, .meta { overflow-wrap:anywhere; color:var(--vscode-descriptionForeground); }
label { display:block; font-weight:600; margin-bottom:5px; }
select { max-width:100%; width:100%; }
summary { cursor:pointer; }
details { border-top:1px solid var(--vscode-panel-border); padding-top:12px; margin-top:18px; }
svg { width:100%; max-height:280px; background:var(--vscode-textCodeBlock-background); }
polygon { fill:var(--vscode-charts-blue,#4d99cf); fill-opacity:.16; stroke:var(--vscode-charts-blue,#4d99cf); stroke-width:2; }
circle { fill:var(--vscode-charts-blue,#4d99cf); } text { fill:var(--vscode-foreground); font-size:12px; }
.primary { background:var(--vscode-button-background); color:var(--vscode-button-foreground); }
</style></head><body><main>
<h1>Placement capture</h1>
<p class="path" id="journal"></p>
<div class="actions"><button id="refresh">Refresh</button><button id="map">Choose journal…</button></div>
<p id="status" role="status">Looking for the placement journal…</p>
<section id="captures" hidden><label for="choices">Capture</label><select id="choices"></select></section>
<section id="review" hidden>
<p id="identity" class="meta"></p>
<figure id="plot" hidden><svg viewBox="0 0 480 280" role="img" aria-label="Ordered polygon corners, top-down"></svg>
<figcaption>Top-down view · +Y up · corners in capture order</figcaption></figure>
<h2>Lua preview</h2><pre><code id="lua"></code></pre>
<button id="insert" class="primary">Insert at Lua selection</button></section>
<p class="meta" id="target"></p>
<details id="setup"><summary>Development server setup</summary>
<ol><li>Install <code>qbx_editor_capture</code> in your development server’s resources folder.</li>
<li>Grant your development principal <code>command.qbx_capture</code> with ACE and run <code>ensure qbx_editor_capture</code> on the server.</li>
<li>In game, use <code>/qbx_capture point</code> at the desired position and heading. For a polygon use <code>/qbx_capture start</code>, <code>/qbx_capture add</code> at each corner, then <code>/qbx_capture finish</code>.</li>
<li>Select the ID printed in game. If the server’s resources are outside the workspace, choose the mapped <code>captures.json</code> produced by your server.</li></ol>
<button id="install">Install placement companion…</button></details>
</main><script nonce="${nonce}">
const api = acquireVsCodeApi();
const el = id => document.getElementById(id);
let revision;
const send = type => api.postMessage({ type, revision, id: el('choices').value });
for (const action of ['refresh','map','install','insert']) el(action).addEventListener('click', () => send(action));
el('choices').addEventListener('change', () => send('select'));
function shape(name, attributes) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
    return node;
}
window.addEventListener('message', event => {
    const view = event.data;
    if (view?.type !== 'placementView') return;
    revision = view.revision;
    el('journal').textContent = view.journal;
    el('target').textContent = view.target;
    el('status').textContent = view.status;
    el('captures').hidden = !view.options.length;
    const choices = el('choices');
    choices.replaceChildren(new Option('Choose the capture ID from your game', ''));
    for (const item of view.options) choices.add(new Option(item.label, item.id));
    choices.value = view.selected || '';
    el('review').hidden = !view.selected;
    el('insert').disabled = !view.canInsert;
    el('identity').textContent = view.identity;
    el('lua').textContent = view.lua;
    if (!view.journal) el('setup').open = true;
    const svg = document.querySelector('svg');
    svg.replaceChildren();
    el('plot').hidden = !view.plot.length;
    if (view.plot.length) {
        svg.append(shape('polygon', { points: view.plot.map(p => p.x + ',' + p.y).join(' ') }));
        view.plot.forEach((p, index) => {
            const label = shape('text', { x:p.x + 5, y:p.y - 5 });
            label.textContent = String(index + 1);
            svg.append(shape('circle', { cx:p.x, cy:p.y, r:3 }), label);
        });
    }
});
api.postMessage({ type:'ready' });
</script></body></html>`;
}
