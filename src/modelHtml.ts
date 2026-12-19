import { cameraControl, icon, previewHtml, resetControl } from './previewHtml';
import { texturePanel, textureStyles } from './textureHtml';

export function getModelHtml(scriptUri: string, nonce: string): string {
    return previewHtml(scriptUri, nonce, {
        title: 'Model viewer', kind: 'model',
        styles: `${textureStyles}
.model-actions,.model-switch { display:flex; align-items:center; gap:8px; max-width:100%; }
.model-actions { flex-wrap:wrap; }
#drawable { max-width:min(100%,260px); }
.model-switch { gap:2px; padding:2px; border:1px solid var(--line); border-radius:6px; background:var(--surface); }
.model-switch button { background:transparent; color:var(--text); min-height:28px; }
.model-switch button[aria-pressed=true] { background:var(--vscode-list-activeSelectionBackground,#04395e); color:var(--vscode-list-activeSelectionForeground,#fff); }
#texture-count { font-variant-numeric:tabular-nums; background:color-mix(in srgb,currentColor 14%,transparent); border-radius:8px; padding:0 6px; font-size:.9em; }
#model-detail .detail-name { margin-bottom:2px; }
.materials { list-style:none; margin:0; padding:0; }
.materials li { display:grid; grid-template-columns:12px minmax(0,1fr); gap:3px 8px; padding:9px 0; border-top:1px solid var(--line); }
.materials li:first-child { border-top:0; padding-top:0; }
.materials .swatch { width:11px; height:11px; border-radius:3px; margin-top:4px; }
.materials .where,.material-map { grid-column:2; }
.material-map { display:flex; flex-wrap:wrap; gap:0 10px; align-items:baseline; justify-content:space-between; }
.materials .where,.material-map .muted { color:var(--muted); font-size:max(12px,.94em); }
.preview .materials button { padding:0; min-height:0; min-width:0; text-align:left; justify-content:start; }
#lod { max-width:140px; }
.model-tools { display:grid; grid-template-columns:auto 1fr auto; }
.model-tools .tool-group { gap:10px; }
@container (max-width:57em) {
    .model-tools:has(#lod:not([hidden])) { grid-template-columns:minmax(0,1fr) auto; }
    .model-tools:has(#lod:not([hidden])) .overlays { grid-area:2/1/3/-1; }
}
@container (max-width:48em) {
    .model-tools { grid-template-columns:minmax(0,1fr) auto; }
    .model-tools .overlays { grid-area:2/1/3/-1; }
    .model-tools .tool-group { gap:8px; }
}
@container (max-width:370px) { #shading { max-width:120px; } }
@media(max-width:980px) {
    .model-actions:has(#drawable:not([hidden])):has(#model-switch:not([hidden])) { grid-column:1 / -1; justify-content:space-between; }
}
@media(max-width:540px) { .model-actions { width:100%; justify-content:space-between; } }
`,
        actions: `<div class="model-actions"><select id="drawable" aria-label="Drawable" title="Drawable" hidden></select>
<div id="model-switch" class="model-switch" role="group" aria-label="Preview mode" hidden>
<button id="show-model" aria-pressed="true" aria-controls="stage">${icon('model')}3D model</button>
<button id="show-textures" aria-pressed="false" aria-controls="textures" title="Inspect embedded textures">${icon('texture')}Textures <span id="texture-count"></span></button>
</div></div>`,
        content: `<main id="stage" class="workbench" aria-label="3D model viewer" hidden>
<section class="viewport">
<div class="toolbar model-tools"><div class="tool-group">${cameraControl}
<select id="shading" title="Shading" aria-label="Shading"><option value="textured">Textured</option><option value="solid">Solid</option><option value="materials">Material colours</option><option value="normals">Normals</option></select>
<select id="lod" title="Detail level" aria-label="Detail level" hidden></select></div>
<div class="tool-group overlays"><label><input id="grid" type="checkbox" checked>Grid</label><label><input id="wireframe" type="checkbox">Wireframe</label><label title="Bounding box"><input id="box" type="checkbox">Bounds</label></div>
${resetControl}</div>
<div class="scene"><canvas id="scene" tabindex="0" aria-label="3D preview. Drag to orbit, hold Shift or use the right button to pan, scroll to zoom. Arrow keys orbit, plus and minus zoom, zero resets the view."></canvas>
<div id="stage-message" class="stage-message" role="status" hidden></div></div></section>
<aside class="inspector" aria-label="Model details"><div id="model-detail" class="inspector-content">
<h2 id="drawable-name" class="detail-name"></h2><p id="drawable-sub" class="detail-sub"></p>
<div id="copy" class="copy-row"></div>
<h2 class="section-label">Geometry</h2><dl id="facts" class="facts compact"></dl><div id="dimensions" class="copy-row"></div>
<div id="materials-section"><h2 id="materials-title" class="section-label">Materials</h2><ul id="materials" class="materials"></ul></div>
<ul id="notes" class="viewer-notes"></ul></div></aside></main>
${texturePanel()}`,
    });
}
