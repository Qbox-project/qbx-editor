import { browserStyles } from './browserStyles';
import type { ProfilerSection } from './profilerView';

function pagination(section: ProfilerSection): string {
    return `<nav class="pages" aria-label="${section} pages">
<span id="${section}-range"></span><button id="${section}-previous" aria-label="Previous ${section}">Previous</button>
<button id="${section}-next" aria-label="Next ${section}">Next</button></nav>`;
}

export function getProfilerHtml(scriptUri: string, nonce: string): string {
    const script = scriptUri.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>FiveM profiler capture</title><style nonce="${nonce}">
${browserStyles}
body { overflow:auto; }
header,main { padding:18px clamp(14px,3vw,34px); }
header { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; }
h1 { overflow-wrap:anywhere; }
h2 { font-size:16px; margin:0 0 8px; }
.actions,.pages { display:flex; flex-wrap:wrap; gap:6px; align-items:center; }
.pages { margin-top:10px; color:var(--vscode-descriptionForeground); font-size:12px; }
.pages button { padding:2px 6px; }
.pages span { margin-right:auto; }
#error { margin:12px clamp(14px,3vw,34px); color:var(--vscode-errorForeground,#f48771); overflow-wrap:anywhere; }
.frames-layout { display:grid; grid-template-columns:minmax(170px,1fr) minmax(0,3fr); gap:clamp(16px,3vw,40px); }
.resource-section { margin-top:24px; padding-top:16px; border-top:1px solid var(--vscode-panel-border,#444); }
table { border-collapse:collapse; width:100%; }
th,td { text-align:left; padding:5px 7px; overflow-wrap:anywhere; border-bottom:1px solid var(--vscode-panel-border,#444); }
th { font-size:12px; color:var(--vscode-descriptionForeground); font-weight:500; }
td:last-child:not(:first-child), th:last-child:not(:first-child), .number { text-align:right; font-variant-numeric:tabular-nums; }
.frame { display:flex; align-items:center; justify-content:space-between; gap:10px; width:100%; padding:3px 8px; color:inherit; background:transparent; font-variant-numeric:tabular-nums; }
.frame[aria-pressed=true] { color:var(--vscode-list-activeSelectionForeground,#fff); background:var(--vscode-list-activeSelectionBackground,#094771); }
progress { display:block; min-width:20px; width:22%; height:5px; accent-color:var(--vscode-charts-blue,#3794ff); }
.source { color:var(--vscode-textLink-foreground,#4daafc); background:transparent; padding:0; text-align:left; overflow-wrap:anywhere; }
.source:hover:not(:disabled) { background:transparent; text-decoration:underline; }
.location { display:block; color:var(--vscode-descriptionForeground); font-size:12px; overflow-wrap:anywhere; }
.empty-note,#comparison-name { margin:6px 0; color:var(--vscode-descriptionForeground); overflow-wrap:anywhere; }
@media(max-width:680px) { .frames-layout { grid-template-columns:1fr; } #frames { max-height:190px; overflow:auto; } }
</style></head><body>
<header><h1 id="title">FiveM profiler capture</h1>
<div class="actions"><button id="open">Open capture…</button><button id="compare" class="primary" disabled>Compare capture…</button>
<button id="swap" hidden>Swap captures</button><button id="clear" hidden>Clear comparison</button></div></header>
<p id="error" role="alert" hidden></p>
<ul id="warnings" aria-label="Capture warnings" hidden></ul>
<main id="capture" hidden><div class="frames-layout">
<section><h2>Slowest frames</h2><div id="frames"></div>${pagination('frames')}</section>
<section><h2 id="timing-title">Frame timings</h2>
<p class="empty-note">Times include nested scopes. Lua links open the recorded function line.</p>
<table aria-label="Frame timings"><thead><tr><th>Resource</th><th>Scope / Lua source</th><th>Duration (ms)</th></tr></thead><tbody id="timings"></tbody></table>
<p class="empty-note" id="no-timings" hidden>No timed scopes were recorded for this frame.</p>${pagination('timings')}</section></div>
<section class="resource-section"><h2>Resource time per frame</h2><p id="comparison-name" hidden></p>
<table aria-label="Resource time per frame"><thead><tr id="resource-columns"></tr></thead><tbody id="resources"></tbody></table>
<p class="empty-note" id="no-resources" hidden>No resource timings were recorded.</p>${pagination('resources')}</section></main>
<script nonce="${nonce}" src="${script}"></script></body></html>`;
}
