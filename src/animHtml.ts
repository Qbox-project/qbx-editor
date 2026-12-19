import { cameraControl, icon, previewHtml, resetControl } from './previewHtml';

export function getAnimHtml(scriptUri: string, nonce: string): string {
    return previewHtml(scriptUri, nonce, {
        title: 'Animation dictionary', kind: 'animation',
        styles: `
.legend,.legend span,.transport,.timeline,.transport-group { display:flex; align-items:center; }
.legend { gap:14px; color:var(--muted); }
.legend span { gap:6px; }
.legend span::before { content:''; width:9px; height:9px; border-radius:50%; background:var(--vscode-charts-blue,#3794ff); }
.legend span:last-child::before { background:var(--vscode-charts-orange,#d18616); }
.player { flex:none; border-top:1px solid var(--line); padding:10px var(--gutter) 12px; font-variant-numeric:tabular-nums; }
.timeline { gap:10px; white-space:nowrap; }
.preview .timeline input { appearance:none; margin:0; min-height:20px; flex:1; min-width:48px; padding:0; cursor:pointer; background:transparent; border:0; }
.timeline input::-webkit-slider-runnable-track { height:4px; background:linear-gradient(to right,var(--focus) var(--progress,0%),var(--line) var(--progress,0%)); border-radius:2px; }
.timeline input::-webkit-slider-thumb { appearance:none; width:14px; height:14px; margin-top:-5px; background:var(--vscode-textLink-foreground,#4daafc); border-radius:50%; }
.timeline input:disabled { opacity:.5; cursor:default; }
.timeline #elapsed,.timeline #duration { min-width:4.6em; }
.timeline #duration { text-align:right; color:var(--muted); }
.transport { flex-wrap:wrap; gap:8px 14px; margin-top:8px; }
.transport-group { gap:6px; }
.transport .playback { gap:4px; }
.transport .playback button { width:32px; height:32px; padding:0; }
#play svg { fill:currentColor; stroke-width:2.5; }
#play[data-playing=true] svg:first-child,#play:not([data-playing=true]) svg:last-child { display:none; }
#frame { white-space:nowrap; color:var(--muted); }
.transport .timing { margin-left:auto; gap:12px; }
#copy-phase { font-variant-numeric:tabular-nums; white-space:nowrap; }
#detail pre { font:1em/1.55 var(--vscode-editor-font-family,monospace); margin:10px 0; padding:10px; }
#detail .snippet-switch { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:6px; }
#detail .snippet-switch select { flex:1; }
@container (max-width:41em) {
    .transport { gap:6px 12px; }
    .transport .timing { flex-basis:100%; margin:0; justify-content:space-between; }
    #frame { margin-left:auto; }
    .legend { margin-left:auto; }
    .toolbar .reset { margin-left:0; }
}
@container (max-width:26.5em) {
    .legend { gap:8px; }
    .toolbar { justify-content:space-between; }
    .toolbar .legend { order:1; width:100%; justify-content:center; }
}
@media(max-width:540px) { #clips { min-height:490px; } .collapsed #clips { min-height:330px; } }
`,
        content: `<main id="clips" class="workbench" aria-label="Animation viewer" hidden>
<section class="viewport">
<div class="toolbar">${cameraControl}<label><input id="grid" type="checkbox" checked>Grid</label>
<div class="legend" aria-label="Skeleton colours"><span>Left</span><span>Right</span></div>${resetControl}</div>
<div class="scene"><canvas id="figure" tabindex="0" aria-label="Skeleton preview. Drag to orbit, Shift-drag to pan, scroll to zoom. Space plays or pauses. Left and right step one frame."></canvas>
<div id="figure-message" class="stage-message" role="status" hidden></div></div>
<div class="player">
<div class="timeline"><span id="elapsed">0.00 s</span><input id="scrub" type="range" min="0" max="10000" value="0" aria-label="Position in the clip" disabled><span id="duration">0.00 s</span></div>
<div class="transport">
<div class="transport-group playback"><button id="step-back" class="quiet" title="Previous frame (←)" aria-label="Previous frame" disabled>${icon('previous')}</button>
<button id="play" class="primary" aria-label="Play" title="Play (Space)" disabled>${icon('play')}${icon('pause')}</button>
<button id="step-forward" class="quiet" title="Next frame (→)" aria-label="Next frame" disabled>${icon('next')}</button></div>
<span id="frame"></span>
<div class="transport-group timing"><select id="speed" title="Playback speed" aria-label="Playback speed"><option value="0.25">0.25×</option><option value="0.5">0.5×</option><option value="1" selected>1×</option><option value="1.5">1.5×</option><option value="2">2×</option></select>
<label><input id="loop" type="checkbox" checked>Loop</label><button id="copy-phase" disabled title="Copy the current phase from 0 to 1">Copy phase</button></div>
</div></div></section>
<aside class="inspector" aria-label="Animation details"><section id="clip-picker" class="picker" hidden></section>
<div id="detail" class="inspector-content"></div></aside></main>`,
    });
}
