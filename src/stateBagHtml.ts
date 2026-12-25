import { browserStyles } from './browserStyles';

function pages(name: string): string {
    return `<nav class="pagination" aria-label="${name} pages"><button id="${name}-previous">Previous</button>
<span id="${name}-range"></span><button id="${name}-next">Next</button></nav>`;
}

export function stateBagHtml(scriptUri: string, nonce: string): string {
    const script = scriptUri.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>State bag explorer</title><style nonce="${nonce}">${browserStyles}
.heading { margin-top:0; } .result[aria-pressed=true] { background:var(--vscode-list-activeSelectionBackground,#04395e); color:var(--vscode-list-activeSelectionForeground,#fff); }
.location { color:var(--vscode-textLink-foreground,#4daafc); text-align:left; background:transparent; padding:0; overflow-wrap:anywhere; }
.location:hover:not(:disabled) { background:transparent; text-decoration:underline; }
td small { display:block; color:var(--vscode-descriptionForeground,#aaa); }
#coverage,#notes,#status,#locations-empty { color:var(--vscode-descriptionForeground,#aaa); }
#notes { padding:8px 16px; max-height:28vh; overflow:auto; flex:none; }
#notes summary { cursor:pointer; } .results-pane > p { padding:0 12px; }
.detail-pane .pagination { border-top:0; padding:0; } h2 { font-size:17px; overflow-wrap:anywhere; }
</style></head><body><main class="app">
<header><div class="heading"><h1>State bag explorer</h1><button id="refresh">Refresh</button></div>
<input type="search" class="search-field" id="search" placeholder="Search state bag keys" aria-label="Search state bag keys" maxlength="512"></header>
<div class="workspace"><section class="results-pane" aria-label="Keys">
<p id="keys-empty" hidden></p><ul id="results"></ul>${pages('keys')}</section>
<section class="detail-pane" aria-label="Key references"><h2 id="selected"></h2><p id="coverage" hidden></p>
<p id="error" class="notice" role="alert" hidden></p><p id="locations-empty"></p>
<table id="location-table" hidden><thead><tr><th>Operation</th><th>Bag</th><th>Lua source</th></tr></thead><tbody id="locations"></tbody></table>
${pages('locations')}</section></div>
<details id="notes" hidden><summary id="notes-title">Scan notes</summary><ul id="note-list"></ul></details>
<div class="status-bar" id="status" role="status">Reading saved workspace Lua…</div>
</main><script nonce="${nonce}" src="${script}"></script></body></html>`;
}
