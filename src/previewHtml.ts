import { browserStyles } from './browserStyles';
import { previewStyles, viewerStyles } from './viewerStyles';

function attribute(value: string): string { return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!); }

const paths = {
    model: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5m-9 5v10',
    animation: 'M14 5a2 2 0 1 1 4 0 2 2 0 1 1-4 0ZM4 11l4-3 5 1 3 4 5-1m-8-3-3 6 5 2 1 5m-6-7-3 4H2',
    texture: 'M3 4h18v16H3zM3 17l5-5 4 4 4-6 5 5M8 8a1 1 0 1 0 0 .1',
    reload: 'M20 5v6h-6m6 0a8 8 0 1 0-2 6',
    panel: 'M3 4h18v16H3zM15 4v16',
    copy: 'M9 9h12v12H9zM15 6V3H3v12h3',
    reset: 'M3 8V4h5m8 0h5v4m0 8v4h-5m-8 0H3v-4m6-4a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    previous: 'M5 5v14m14 0L9 12l10-7z',
    next: 'M19 5v14M5 5l10 7-10 7z',
    play: 'M6 4v16l13-8z',
    pause: 'M8 5v14m8-14v14',
    camera: 'M3 6h12v12H3zM15 10l6-3v10l-6-3',
};
export function icon(name: keyof typeof paths): string {
    return `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}

/** All interpolated page fragments are extension constants. File data is assigned as text in the webview. */
export function previewHtml(scriptUri: string, nonce: string, page: {
    title: string; kind: 'model' | 'animation' | 'texture'; styles: string; actions?: string; content: string;
}): string {
    const safe = attribute(nonce);
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${safe}'; style-src 'nonce-${safe}'; img-src 'none'; connect-src 'none'; font-src 'none'; base-uri 'none'; form-action 'none';">
<title>FiveM ${page.title}</title><style nonce="${safe}">${browserStyles}${viewerStyles}${previewStyles}${page.styles}</style></head>
<body><div class="app preview"><header>
<div class="file-heading"><span class="file-icon">${icon(page.kind)}</span><div class="file-label"><h1 id="title">${page.title}</h1><div id="summary" class="muted"></div><div id="selection" class="muted"></div></div></div>
${page.actions ?? ''}
<div class="file-actions"><button id="toggle-details" class="quiet" aria-label="Details" aria-expanded="true" title="Show or hide details">${icon('panel')}<span>Details</span></button>
<button id="reload" class="quiet" aria-label="Reload file" title="Reload file">${icon('reload')}</button></div></header>
<div id="loading" class="viewer-loading" role="status">Reading file…</div><div id="error" class="notice viewer-error" role="alert" hidden></div>
${page.content}
<footer class="status-bar"><span id="status" role="status" aria-live="polite"></span><button id="path" class="quiet" aria-label="Copy file path" hidden>${icon('copy')}<span>Copy path</span></button></footer>
</div><script nonce="${safe}" src="${attribute(scriptUri)}"></script></body></html>`;
}

export const cameraControl = `<label class="camera-control" title="Camera angle">${icon('camera')}<select id="camera" aria-label="Camera angle">
<option value="perspective">Perspective</option><option value="front">Front</option><option value="right">Right</option><option value="back">Back</option><option value="left">Left</option><option value="top">Top</option><option value="custom" hidden>Custom</option></select></label>`;
export const resetControl = `<button id="reset" class="quiet reset" title="Reset view (0)" aria-label="Reset view">${icon('reset')}<span>Reset view</span></button>`;
