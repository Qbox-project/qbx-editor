import { previewHtml } from './previewHtml';

export const textureStyles = `
.texture-stage { flex:1; min-height:130px; overflow:auto; display:flex; container-type:size; padding:16px; }
.texture-stage canvas { display:block; flex:none; margin:auto; image-rendering:pixelated; width:min(100cqw,calc(100cqh * var(--aspect))); height:auto; background:#ccc conic-gradient(#aaa 25%,#ccc 0 50%,#aaa 0 75%,#ccc 0) 0 0/20px 20px; }
.texture-stage[data-background=dark] canvas { background:#171717; }
.texture-stage[data-background=light] canvas { background:#fafafa; }
.texture-stage[data-zoom=actual] canvas { width:auto; }
.texture-stage[data-zoom=double] canvas { width:calc(var(--width) * 2px); }
.texture-stage p { margin:auto; padding:16px; text-align:center; overflow-wrap:anywhere; }
.texture-tools { gap:6px 12px; }
.texture-tools label { min-width:0; color:var(--muted); }
.texture-tools select { min-width:0; }
#texture-picker .picker-item { display:grid; grid-template-columns:38px minmax(0,1fr); gap:1px 10px; }
#texture-picker canvas { grid-row:1 / 3; width:38px; height:38px; object-fit:contain; border-radius:3px; background:#bbb conic-gradient(#888 25%,#bbb 0 50%,#888 0 75%,#bbb 0) 0 0/10px 10px; }
#texture-picker .picker-item .label { white-space:nowrap; }
#texture-picker .meta { overflow:hidden; text-overflow:ellipsis; }
#texture-detail .primary { width:100%; margin-top:12px; }
#texture-settings label { display:grid; gap:4px; margin:10px 0; }
#texture-settings select { width:100%; }
#texture-notices:empty { display:none; }
#texture-notices p { margin:10px 0 0; }
.unsaved { color:var(--vscode-editorWarning-foreground,#cca700); }
.texture-actions { display:flex; gap:6px; flex-wrap:wrap; }
@container (max-width:49em) { .texture-tools { gap:6px; } .texture-tools label span { display:none; } }
@container (max-width:31em) {
    .texture-tools { display:grid; grid-template-columns:minmax(0,1.3fr) minmax(0,1fr); }
    .texture-tools select { width:100%; }
}
`;

export function texturePanel(editable = false): string {
    return `<main id="textures" class="workbench" aria-label="Texture viewer" hidden>
<section class="viewport"><div class="toolbar texture-tools">
<label><span>Mip</span><select id="mip" aria-label="Mip level" title="Mip level"></select></label>
<label><span>Channels</span><select id="channels" aria-label="Channels" title="Channels"><option value="rgba">RGBA</option><option value="rgb">RGB</option><option value="alpha">Alpha</option></select></label>
<label><span>Scale</span><select id="zoom" aria-label="Scale" title="Scale"><option value="fit">Fit</option><option value="actual">100%</option><option value="double">200%</option></select></label>
<label><span>Background</span><select id="background" aria-label="Background" title="Background"><option value="checker">Checker</option><option value="dark">Dark</option><option value="light">Light</option></select></label>
</div><div id="texture-stage" class="texture-stage" tabindex="0" aria-label="Texture preview" data-zoom="fit"><p>Select a texture.</p></div></section>
<aside class="inspector" aria-label="Texture details"><section id="texture-picker" class="picker" hidden></section>
<div class="inspector-content"><div id="texture-detail"></div>${editable ? `
<div id="texture-notices"></div>
<details id="texture-settings" hidden><summary>Image import settings</summary>
<label>New images as<select id="compression"><option value="auto">Automatic</option><option value="BC1">BC1 (DXT1), opaque</option><option value="BC3">BC3 (DXT5), transparency</option><option value="BC7">BC7, highest quality</option><option value="BGRA8">Uncompressed</option></select></label>
<label>Mip levels<select id="mipmaps"><option value="auto">Automatic</option><option value="all">Always generate</option><option value="none">None</option></select></label></details>` : ''}
</div></aside></main>`;
}

export function getTextureHtml(scriptUri: string, nonce: string): string {
    return previewHtml(scriptUri, nonce, {
        title: 'Texture viewer', kind: 'texture', styles: textureStyles,
        actions: `<div class="texture-actions"><button id="add" class="primary" hidden>Add or replace from PNG…</button><button id="export-all" hidden>Export all as PNG…</button></div>`,
        content: texturePanel(true),
    });
}
