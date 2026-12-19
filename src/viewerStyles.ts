/** Layout shared by the single-file asset viewers, on top of `browserStyles`. */
export const viewerStyles = `
body { font:max(14px,var(--vscode-font-size,13px))/1.45 var(--vscode-font-family,system-ui,sans-serif); }
button,input,select { font:inherit; }
header { padding:12px 18px; }
.section-label { font-size:1.04em; }
input[type=checkbox],input[type=range] { accent-color:var(--vscode-focusBorder,#007fd4); }
.viewer-heading { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; margin-bottom:10px; }
.viewer-heading h1 { overflow-wrap:anywhere; font-size:1.35em; letter-spacing:0; }
.viewer-actions { display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; }
.viewer-bar { display:flex; align-items:flex-end; justify-content:space-between; gap:12px; flex-wrap:wrap; }
.viewer-options { display:flex; flex-wrap:wrap; align-items:center; gap:6px; font-size:0.95em; color:var(--vscode-descriptionForeground,#aaa); }
.viewer-options select { padding:3px 6px; font-size:0.95em; }
.tabs { display:flex; gap:2px; flex-wrap:wrap; }
.tabs button { background:transparent; border:0; border-bottom:2px solid transparent; border-radius:0; padding:6px 10px; color:var(--vscode-descriptionForeground,#aaa); }
.tabs button:hover:not(:disabled) { background:transparent; color:var(--vscode-foreground,#ddd); }
.tabs button[aria-selected="true"] { color:var(--vscode-foreground,#ddd); border-bottom-color:var(--vscode-focusBorder,#007fd4); }
.viewer-loading { padding:10px 24px; color:var(--vscode-descriptionForeground,#aaa); font-size:1em; }
.viewer-error { margin:12px 24px; }
.viewer-panel { flex:1; min-height:0; }
.viewer-panel.scroll { overflow:auto; padding:18px 24px; }
.viewer-panel.split { display:grid; grid-template-columns:minmax(0,1fr) minmax(240px,320px); }
.table-pane { display:flex; flex-direction:column; min-width:0; min-height:0; }
.table-tools { display:flex; gap:8px; padding:10px 12px; flex:none; }
.table-tools input { flex:1; }
.table-tools select { max-width:45%; }
.table-scroll { flex:1; min-height:0; overflow:auto; }
table.data { margin:0; font-size:1em; }
table.data th { position:sticky; top:0; z-index:1; white-space:nowrap; }
table.data td { font-variant-numeric:tabular-nums; }
table.data th.num,table.data td.num { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
table.data tbody tr { cursor:pointer; }
table.data tbody tr:hover { background:var(--vscode-list-hoverBackground,#2b2d2e); }
table.data tbody tr[aria-selected="true"] { background:var(--vscode-list-activeSelectionBackground,#04395e); color:var(--vscode-list-activeSelectionForeground,#fff); }
table.data tbody tr:focus-visible { outline:2px solid var(--vscode-focusBorder,#007fd4); outline-offset:-2px; }
td .muted,.muted { color:var(--vscode-descriptionForeground,#aaa); }
table.data tbody tr[aria-selected="true"] .muted { color:inherit; opacity:.8; }
.detail-side { border-left:1px solid var(--vscode-panel-border,#383838); overflow:auto; padding:16px 18px; min-width:0; }
.detail-name { font-size:1.15em; font-weight:600; line-height:1.4; overflow-wrap:anywhere; margin:0 0 4px; }
.detail-sub { font-size:0.95em; color:var(--vscode-descriptionForeground,#aaa); margin:0 0 10px; overflow-wrap:anywhere; }
.facts { display:grid; grid-template-columns:minmax(120px,max-content) minmax(0,1fr); gap:6px 16px; font-size:1em; margin:0 0 16px; }
.facts dt { color:var(--vscode-descriptionForeground,#aaa); }
.facts dd { margin:0; overflow-wrap:anywhere; font-variant-numeric:tabular-nums; }
.facts.compact { grid-template-columns:minmax(70px,max-content) minmax(0,1fr); gap:4px 10px; margin:10px 0; }
.viewer-notes { padding-left:18px; color:var(--vscode-descriptionForeground,#aaa); font-size:1em; overflow-wrap:anywhere; margin:0 0 16px; }
.copy-row { display:flex; flex-wrap:wrap; gap:5px; margin:8px 0; }
.copy-row button { padding:4px 8px; font-size:0.95em; }
.section-label.first { margin-top:0; }
.link-list { list-style:none; padding:0; margin:0; font-size:1em; }
.link-list li { margin:4px 0; }
.link { padding:0; background:transparent; border:0; border-radius:0; color:var(--vscode-textLink-foreground,#4daafc); text-align:left; overflow-wrap:anywhere; }
.link:hover:not(:disabled) { background:transparent; text-decoration:underline; }
.card { border:1px solid var(--vscode-panel-border,#383838); border-radius:4px; padding:14px 16px; margin:0 0 16px; }
.card h2 { font-size:1.15em; font-weight:600; line-height:1.4; margin:0 0 2px; overflow-wrap:anywhere; }
.card h3 { font-size:1em; font-weight:600; margin:16px 0 6px; }
.card table.data th { position:static; }
.card .table-scroll { overflow-x:auto; }
.row-actions { display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end; }
.row-actions button { padding:2px 6px; font-size:0.95em; }
@media(max-width:760px) { .viewer-panel.split { grid-template-columns:1fr; grid-template-rows:minmax(0,1fr) 40%; } .detail-side { border-left:0; border-top:1px solid var(--vscode-panel-border,#383838); max-height:none; min-height:0; } .viewer-panel.scroll { padding:14px 16px; } }
`;

/** Canvas viewers keep the controls with the preview and give the inspector its own scroll area. */
export const previewStyles = `
.preview {
    --line:var(--vscode-panel-border,#383838);
    --surface:var(--vscode-sideBar-background,#252526);
    --text:var(--vscode-foreground,#ddd);
    --muted:var(--vscode-descriptionForeground,#aaa);
    --hover:var(--vscode-list-hoverBackground,#303235);
    --focus:var(--vscode-focusBorder,#007fd4);
    --gutter:16px;
    min-width:0; overflow:auto;
}
.preview header,.file-heading,.file-actions,.toolbar,.tool-group,.preview button,.preview label,.status-bar { display:flex; align-items:center; gap:7px; }
.preview header { padding:10px var(--gutter); display:grid; grid-template-columns:minmax(0,1fr) auto auto; gap:12px; }
.file-heading { min-width:0; gap:10px; }
.file-heading svg { display:block; width:24px; height:24px; color:var(--vscode-textLink-foreground,#4daafc); }
.file-label { min-width:0; }
.file-label > * { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.file-label h1 { font-size:1.23em; letter-spacing:normal; line-height:1.3; }
.file-label .muted { margin-top:1px; font-size:max(12px,.93em); font-variant-numeric:tabular-nums; }
.file-label #selection { display:none; }
.collapsed #summary:has(+ #selection:not(:empty)) { display:none; }
.collapsed #selection:not(:empty) { display:block; }
.file-actions { gap:4px; grid-column:3; grid-row:1; }
.preview button,.preview select,.preview input[type=search] { min-height:30px; border-radius:4px; padding:4px 9px; font-size:1em; max-width:100%; }
.preview button { justify-content:center; flex:none; }
.preview button svg,.file-icon { flex:none; }
.preview .quiet { background:transparent; color:var(--text); padding:4px 7px; }
.preview .quiet:hover:not(:disabled) { background:var(--hover); }
.preview input[type=checkbox] { margin:0; width:14px; height:14px; cursor:pointer; }
.preview label { cursor:pointer; }
.preview button:focus-visible,.preview select:focus-visible,.preview input:focus-visible,.preview summary:focus-visible { outline:2px solid var(--focus); outline-offset:1px; }
.preview .workbench { flex:1; min-height:330px; display:grid; grid-template-columns:minmax(0,1fr) clamp(300px,29%,374px); grid-template-rows:minmax(0,1fr); overflow:hidden; }
.viewport,.inspector { display:flex; flex-direction:column; min-height:0; min-width:0; }
.viewport { container-type:inline-size; }
.toolbar { padding:8px var(--gutter); border-bottom:1px solid var(--line); flex-wrap:wrap; gap:6px 16px; }
.tool-group { gap:12px; flex-wrap:wrap; min-width:0; }
.toolbar label { min-height:30px; }
.toolbar .reset { margin-left:auto; }
.camera-control { color:var(--muted); }
.scene { flex:1; min-height:120px; min-width:0; overflow:hidden; position:relative; }
#stage .scene { background:radial-gradient(ellipse at 50% 40%,color-mix(in srgb,var(--text) 32%,transparent),transparent 84%); }
.scene canvas { position:absolute; inset:0; width:100%; height:100%; display:block; touch-action:none; cursor:grab; }
.scene canvas:active { cursor:grabbing; }
.scene canvas:focus-visible { outline:2px solid var(--focus); outline-offset:-2px; }
.stage-message { position:absolute; inset:0; margin:0; padding:20px; display:flex; align-items:center; justify-content:center; text-align:center; pointer-events:none; background:var(--vscode-editor-background,#1f1f1f); overflow-wrap:anywhere; }
.inspector { background:var(--surface); border-left:1px solid var(--line); }
.inspector-content { flex:1; min-height:0; overflow:auto; padding:var(--gutter); overflow-wrap:anywhere; }
.inspector .section-label { border-top:1px solid var(--line); padding-top:14px; margin:16px 0 10px; }
.inspector .facts { grid-template-columns:minmax(0,max-content) minmax(0,1fr); gap:6px 14px; margin:12px 0; }
.inspector .facts dt { max-width:9em; }
.inspector .facts dd { text-align:right; }
.inspector .copy-row { gap:6px; margin:10px 0; }
.inspector .copy-row button { flex:1 0 auto; }
.inspector .viewer-notes { margin:14px 0; padding-left:16px; }
.inspector .viewer-notes:empty { display:none; }
.viewer-notes li + li { margin-top:6px; }
.inspector details { margin-top:14px; }
.inspector summary { cursor:pointer; user-select:none; }
.picker { display:flex; flex-direction:column; min-height:min(136px,50%); flex:0 1 auto; max-height:50%; border-bottom:1px solid var(--line); }
.picker-search { display:grid; grid-template-columns:auto minmax(0,1fr); align-items:center; gap:8px; padding:10px var(--gutter) 8px; }
.picker-search strong { font-weight:600; }
.picker-search input { width:100%; grid-column:1 / -1; }
.picker-search .pagination { font-size:.94em; font-variant-numeric:tabular-nums; justify-content:flex-end; padding:0; border:0; text-align:center; }
.picker-search .pagination button { width:26px; min-height:26px; padding:0; font-size:1.35em; line-height:1; }
.picker-count { margin-left:auto; color:var(--muted); font-variant-numeric:tabular-nums; }
.picker-options { min-height:0; overflow:auto; padding-bottom:6px; }
.preview .picker-item { width:100%; background:transparent; color:var(--text); border-radius:0; text-align:left; justify-content:space-between; padding:7px var(--gutter); gap:8px; }
.preview .picker-item:hover { background:var(--hover); }
.preview .picker-item[aria-pressed=true] { background:var(--vscode-list-activeSelectionBackground,#04395e); color:var(--vscode-list-activeSelectionForeground,#fff); }
.preview .picker-item:focus-visible { outline-offset:-2px; }
.picker-item .label { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
.picker-item .meta { font-size:max(12px,.93em); white-space:nowrap; font-variant-numeric:tabular-nums; }
.picker-item:not([aria-pressed=true]) .meta { color:var(--muted); }
.picker .no-match { margin:6px var(--gutter) 10px; color:var(--muted); }
.preview .status-bar { flex:none; gap:12px; justify-content:space-between; font-size:max(12px,.93em); padding:3px var(--gutter); min-height:30px; overflow-wrap:anywhere; }
.preview .status-bar #path { min-height:24px; padding:2px 6px; color:inherit; }
.preview .status-bar #path:hover { color:var(--text); }
@container (max-width:45em) { .toolbar { gap:5px 10px; } .toolbar .reset span,.camera-control svg { display:none; } }
@media(max-width:760px) {
    .preview { --gutter:12px; }
    .preview .workbench { grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr) clamp(160px,34%,285px); min-height:460px; }
    .inspector { flex-direction:row; border-left:0; border-top:1px solid var(--line); }
    .picker { flex:0 0 42%; max-height:none; min-width:0; border-bottom:0; border-right:1px solid var(--line); }
    .inspector-content { min-width:0; }
    .preview header { gap:6px; grid-template-columns:minmax(0,1fr) auto; }
    .file-actions { grid-column:2; }
    .model-actions,.texture-actions { grid-column:1 / -1; }
    .preview header :is(.model-actions,.texture-actions):not(:has(> :not([hidden]))) { display:none; }
}
@media(max-width:540px) {
    .preview header { padding-block:8px; }
    .file-actions span,.preview .status-bar #path span { display:none; }
    .inspector { flex-direction:column; overflow:auto; }
    .inspector-content { flex:none; overflow:visible; }
    .picker { flex:none; border-right:0; border-bottom:1px solid var(--line); max-height:200px; }
}
.preview.collapsed .workbench { grid-template-columns:minmax(0,1fr); grid-template-rows:minmax(0,1fr); min-height:320px; }
.preview.collapsed .inspector { display:none; }
`;
