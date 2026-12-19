/// <reference lib="dom" />
import { luaString } from './mapLua.js';
import { fileMessage, setupPreview, showFile, showStatus } from './previewDom.mjs';
import type { EncodeOptions } from './textureEncode.js';
import { texturePanel } from './texturePanel.mjs';
import type { TextureAction, TextureMessage, TextureView } from './textureTypes.js';
import { button, element, fromHost, node, record } from './viewerDom.mjs';

declare function acquireVsCodeApi(): { postMessage(message: TextureAction): void; getState(): unknown; setState(value: unknown): void };
const vscode = acquireVsCodeApi();
const saved = vscode.getState(), prior = record(saved) ? saved : {};
const state = { query: typeof prior.query === 'string' ? prior.query.slice(0, 256) : '', path: typeof prior.path === 'string' ? prior.path.slice(0, 4096) : '',
    texture: typeof prior.texture === 'string' ? prior.texture.slice(0, 512) : '', compression: typeof prior.compression === 'string' ? prior.compression.slice(0, 16) : 'auto',
    mipmaps: typeof prior.mipmaps === 'string' ? prior.mipmaps.slice(0, 16) : 'auto' };
let view: TextureView | undefined;
const compression = element<HTMLSelectElement>('compression'), mipmaps = element<HTMLSelectElement>('mipmaps');
function save(): void { vscode.setState({ ...state }); }
function copy(text: string, label: string): void { vscode.postMessage({ type: 'copy', text, label }); }
function settings(): EncodeOptions { return { compression: compression.value, mipmaps: mipmaps.value } as EncodeOptions; }

const panel = texturePanel({
    copy,
    request: (textureId, mip, requestId) => vscode.postMessage({ type: 'pixels', textureId, mip, requestId }),
    drawn: ({ textureId, width, height }) => vscode.postMessage({ type: 'drawn', snapshotId: view!.snapshotId, textureId, width, height }),
    export: (texture) => vscode.postMessage({ type: 'export', snapshotId: view!.snapshotId, textureId: texture.id }),
    changed: (texture, query) => { state.texture = texture?.name ?? ''; state.query = query; save(); },
    actions: (texture) => {
        const { dictionary, snapshotId, kind, readOnly } = view!, textureId = texture.id, rows: HTMLElement[] = [];
        if (kind === 'ytd') {
            const names = node('div', undefined, 'copy-row');
            names.append(button('Copy dictionary', () => copy(dictionary, 'dictionary name')),
                button('Copy both', () => copy(`${luaString(dictionary)}, ${luaString(texture.name)}`, 'dictionary and texture name'), 'Copy dictionary and texture name'));
            rows.push(names);
        }
        if (!readOnly) {
            const edits = node('div', undefined, 'copy-row');
            edits.append(button('Replace with PNG…', () => vscode.postMessage({ type: 'replace', snapshotId, textureId, options: settings() })),
                button('Rename…', () => vscode.postMessage({ type: 'rename', snapshotId, textureId })), button('Delete', () => vscode.postMessage({ type: 'remove', snapshotId, textureId }), 'Undo brings it back'));
            rows.push(edits);
        }
        return rows;
    },
});

function show(data: TextureView): void {
    view = data;
    if (state.path !== data.path) { state.query = ''; state.texture = ''; }
    state.path = data.path;
    const count = data.textures.length, memory = data.memory / 1048576;
    showFile(data, `${count.toLocaleString()} texture${count === 1 ? '' : 's'} · ${memory.toFixed(1)} MiB${data.readOnly ? ' · Read-only' : data.dirty ? ' · Unsaved' : ''}`);
    element('textures').hidden = false;
    element('add').hidden = element('texture-settings').hidden = !!data.readOnly;
    element('export-all').hidden = data.kind !== 'ytd' || !count;
    const notices = element('texture-notices');
    notices.replaceChildren();
    if (data.dirty) { notices.append(node('p', 'Save the file to keep these edits, or undo to step back.', 'unsaved')); }
    if (data.kind === 'ytd') {
        if (!count) { notices.append(button('Copy dictionary', () => copy(data.dictionary, 'dictionary name'))); }
        if (memory > 16) { notices.append(node('p', 'FiveM reports dictionaries above 16 MiB as oversized. Use smaller textures or split the dictionary.', 'unsaved')); }
        if (data.readOnly) { notices.append(node('p', `Read-only because ${data.readOnly}.`)); }
    }
    notices.append(...data.notes.map((note) => node('p', note, 'muted')));
    const focus = data.textures.find((texture) => texture.name === (data.focus ?? state.texture));
    panel.show(data.textures, focus, data.focus ? '' : state.query);
    showStatus(data.readOnly ? 'Read-only texture preview' : data.dirty ? 'Unsaved changes' : 'Changes are written when you save.');
    vscode.postMessage({ type: 'loaded', snapshotId: data.snapshotId });
}

window.addEventListener('message', (event: MessageEvent<TextureMessage>) => {
    if (!fromHost(event)) { return; }
    const message = event.data;
    if (message?.type === 'loading' || message?.type === 'error') {
        view = undefined; panel.clear(); element('add').hidden = element('export-all').hidden = true;
        if (message.type === 'error') { fileMessage(message.message, true); } else { fileMessage('Reading textures…'); }
    } else if (message?.type === 'state') { show(message.data); }
    else if (message?.type === 'status') { showStatus(message.message, true); }
    else if (message?.type === 'pixels') { panel.receive(message.requestId, message.data); }
    else if (message?.type === 'noPixels') { panel.receive(message.requestId, message.message); }
});
for (const key of ['compression', 'mipmaps'] as const) {
    const control = element<HTMLSelectElement>(key);
    control.value = state[key];
    if (!control.value) { control.value = 'auto'; }
    control.addEventListener('change', () => { state[key] = control.value; save(); });
}
element('add').addEventListener('click', () => { if (view) { vscode.postMessage({ type: 'add', snapshotId: view.snapshotId, options: settings() }); } });
element('export-all').addEventListener('click', () => { if (view) { vscode.postMessage({ type: 'exportAll', snapshotId: view.snapshotId }); } });
setupPreview(() => vscode.postMessage({ type: 'reload' }), copy);
vscode.postMessage({ type: 'ready' });
