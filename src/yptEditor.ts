import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { EditorDefinitionRequests } from './editorDefinitionRequests';
import { message, readBounded, record, watchFile } from './assetFiles';
import { MAX_ASSET_BYTES } from './assetFormats';
import { browserStyles } from './browserStyles';
import { hexHash } from './mapView';
import { viewerStyles } from './viewerStyles';
import { inspectYpt, yptLuaSnippet, type YptDictionary, type YptEffect } from './yptFormat';

const PAGE_SIZE = 100;
const definitions = new EditorDefinitionRequests<{ name: string; hash: number }>('qbxLua.yptViewer');

export function openParticleDefinition(uri: vscode.Uri, name: string, hash: number): Promise<void> {
    return definitions.open(uri, { name, hash });
}
function escape(text: string): string {
    return text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
function effectLabel(effect: YptEffect): string {
    return effect.name ?? (effect.hash === undefined ? 'Unnamed effect' : hexHash(effect.hash));
}
function matches(effect: YptEffect, query: string): boolean {
    const contains = (text?: string) => text?.toLowerCase().includes(query);
    return !query || !!contains(effect.name) || (effect.hash !== undefined && !!contains(hexHash(effect.hash))) ||
        effect.emitters.some(emitter => contains(emitter.name) || contains(emitter.particle) ||
            emitter.textures.some(texture => contains(texture.name) || contains(texture.drawable) || (texture.hash !== 0 && contains(hexHash(texture.hash)))));
}
function emitterTable(effect: YptEffect): string {
    if (!effect.emitters.length) { return '<p class="muted">No emitter events in this effect.</p>'; }
    const rows = effect.emitters.map(emitter => {
        const textures = emitter.textures.map(texture => {
            const label = texture.name ?? (texture.hash ? hexHash(texture.hash) : 'Unnamed texture');
            const source = texture.drawable ? 'drawable ' + texture.drawable : texture.external ? 'external' : '';
            return escape(label) + (source ? ` <span class="muted">(${escape(source)})</span>` : '');
        });
        return `<tr><td>${emitter.index}</td><td>${escape(emitter.name ?? 'Unresolved')}</td><td>${escape(emitter.particle ?? 'Unresolved')}</td><td>${textures.join('<br>') || '—'}</td></tr>`;
    });
    return `<table><thead><tr><th scope="col">Event</th><th scope="col">Emitter rule</th><th scope="col">Particle rule</th><th scope="col">Textures</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function html(title: string, version?: number, sourceName?: string, error?: string): string {
    const nonce = randomBytes(16).toString('hex');
    const summary = version ? `<p class="muted">${version === 71 ? 'Enhanced (Gen9)' : 'Legacy'} &middot; RSC7 v${version}${sourceName ? ' &middot; Internal name ' + escape(sourceName) : ''}</p>` : '';
    const workspace = `<div class="workspace">
<section class="results-pane" aria-label="Particle effects">
<label for="search">Find effects</label>
<input type="search" id="search" maxlength="256" placeholder="Effect, emitter, particle or texture">
<select id="effects" aria-label="Matching effects" size="12"></select>
<p id="range" class="muted" role="status"></p>
<nav id="pages" aria-label="Effect pages" hidden><button id="previous">Previous</button> <button id="next">Next</button></nav>
</section>
<section class="detail-pane" id="detail" aria-label="Selected effect" hidden>
<h2 id="detail-name"></h2><p id="hash" class="muted"></p>
<div class="copy-row"><select id="playback" aria-label="Snippet playback"><option value="single">One-shot</option><option value="looped">Looped</option></select>
<button id="copy" class="primary">Copy CfxLua snippet</button></div>
<p id="notice" role="status" class="muted"></p><div id="emitters"></div>
</section></div>`;
    const content = error !== undefined ? `<p class="viewer-error notice" role="alert">Could not read the YPT file. ${escape(error)}</p>`
        : version ? workspace : '<p class="viewer-loading" role="status">Reading particle dictionary…</p>';
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'">
<title>FiveM Particle Viewer</title><style nonce="${nonce}">${browserStyles}${viewerStyles}
header h1 { font-size:1.35em; overflow-wrap:anywhere; } header p,#hash,#notice:empty { margin:0; }
.results-pane { padding:14px; gap:8px; } #effects { flex:1; min-height:60px; padding:0; width:100%; }
#effects option { padding:5px 8px; } #range { margin:0; } .detail-pane { padding:16px; }
#emitters { overflow-x:auto; } td { overflow-wrap:anywhere; } .copy-row { margin:12px 0; align-items:center; }
</style></head><body><main class="app"><header><h1>${escape(title)}</h1>${summary}</header>${content}</main>
<script nonce="${nonce}">
const vs = acquireVsCodeApi();
const el = id => document.getElementById(id);
if (el('search')) {
    const saved = vs.getState() || {}, search = el('search'), effects = el('effects'), playback = el('playback');
    let page = Number.isSafeInteger(saved.page) ? saved.page : 0, selected = saved.selected, index = saved.index, request = 0, timer, reveal;
    search.value = typeof saved.query === 'string' ? saved.query.slice(0, 256) : '';
    playback.value = saved.looped ? 'looped' : 'single';
    const save = () => vs.setState({ query: search.value, page, selected, index, looped: playback.value === 'looped' });
    const browse = () => {
        el('copy').disabled = true;
        vs.postMessage({ type: 'browse', request: ++request, page, selected, index, query: search.value });
    };
    search.addEventListener('input', () => {
        clearTimeout(timer);
        ++request;
        page = 0;
        el('copy').disabled = true;
        timer = setTimeout(browse, 75);
    });
    effects.addEventListener('change', () => { index = Number(effects.value); selected = effects.selectedOptions[0]?.textContent; browse(); });
    el('previous').addEventListener('click', () => { --page; browse(); });
    el('next').addEventListener('click', () => { ++page; browse(); });
    playback.addEventListener('change', save);
    el('copy').addEventListener('click', () => vs.postMessage({
        type: 'copy', revision: el('copy').dataset.revision, index: Number(effects.value), looped: playback.value === 'looped'
    }));
    window.addEventListener('message', event => {
        const state = event.data;
        if (state.type === 'reveal') {
            clearTimeout(timer);
            search.value = '';
            page = state.page;
            index = state.index;
            selected = state.label;
            reveal = state;
            browse();
            return;
        }
        if (state.type === 'notice') { el('notice').textContent = state.text; return; }
        if (state.type !== 'results' || state.request !== request) { return; }
        effects.replaceChildren(...state.options.map(item => new Option(item.label, String(item.index))));
        index = state.index;
        effects.value = String(index);
        page = state.page;
        selected = state.label;
        el('range').textContent = state.range;
        el('pages').hidden = state.pages <= 1;
        el('previous').disabled = page <= 0;
        el('next').disabled = page + 1 >= state.pages;
        el('detail').hidden = state.index === -1;
        el('detail-name').textContent = state.label || '';
        el('hash').textContent = state.hash;
        el('copy').disabled = playback.disabled = !state.canCopy;
        el('copy').dataset.revision = state.revision;
        el('notice').textContent = state.notice;
        el('emitters').innerHTML = state.table;
        save();
        if (reveal && effects.selectedIndex >= 0 && Number(effects.value) === reveal.index && selected === reveal.label) {
            effects.focus();
            vs.postMessage({ type: 'definitionShown', id: reveal.id });
            reveal = undefined;
        }
    });
    browse();
    vs.postMessage({ type: 'ready' });
}
</script></body></html>`;
}

export async function openYptEditor(uri: vscode.Uri, panel: vscode.WebviewPanel): Promise<void> {
    const title = path.posix.basename(uri.path), dictionary = title.replace(/\.ypt$/i, '');
    panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [] };
    let revision = 0, file: YptDictionary | undefined, previousQuery: string | undefined, filtered: number[] = [];
    let loadError: string | undefined;
    const selection = definitions.attach(uri, panel, ({ name, hash }, id) => {
        if (!file) { throw new Error(loadError || 'The particle dictionary could not be loaded.'); }
        const label = name.toLowerCase();
        const index = file.effects.findIndex(effect => effect.name?.toLowerCase() === label && (effect.hash === undefined || effect.hash === hash));
        const match = index >= 0 ? index : file.effects.findIndex(effect => effect.hash === hash);
        if (match < 0) { throw new Error('This effect no longer exists in the particle dictionary.'); }
        void panel.webview.postMessage({ type: 'reveal', id, index: match, page: Math.floor(match / PAGE_SIZE), label: effectLabel(file.effects[match]) });
    });
    async function load(): Promise<void> {
        const current = ++revision;
        selection.loading();
        loadError = undefined;
        file = undefined;
        previousQuery = undefined;
        filtered = [];
        panel.webview.html = html(title);
        try {
            const bytes = await readBounded(uri, MAX_ASSET_BYTES);
            if (current !== revision) { return; }
            const result = await inspectYpt(bytes);
            if (current !== revision) { return; }
            file = result;
            panel.webview.html = html(title, result.version, result.name !== dictionary ? result.name : undefined);
        } catch (error) {
            if (current === revision) {
                loadError = message(error);
                panel.webview.html = html(title, undefined, undefined, loadError);
                selection.ready();
            }
        }
    }

    const watcher = watchFile(uri, () => void load());
    const actions = panel.webview.onDidReceiveMessage(async (action: unknown) => {
        if (!record(action)) { return; }
        if (action.type === 'definitionShown') { selection.shown(action.id); return; }
        if (!file) { return; }
        if (action.type === 'ready') { selection.ready(); return; }
        if (action.type === 'browse' && typeof action.query === 'string' && typeof action.request === 'number' && Number.isSafeInteger(action.request) &&
            typeof action.page === 'number' && Number.isSafeInteger(action.page)) {
            const query = action.query.slice(0, 256).trim().toLowerCase();
            if (previousQuery !== query) {
                previousQuery = query;
                filtered = [];
                file.effects.forEach((effect, index) => { if (matches(effect, query)) { filtered.push(index); } });
            }
            const pages = Math.ceil(filtered.length / PAGE_SIZE);
            const page = Math.max(0, Math.min(action.page, pages - 1)), start = page * PAGE_SIZE;
            const options = filtered.slice(start, start + PAGE_SIZE).map(index => ({ index, label: effectLabel(file!.effects[index]) }));
            const choice = options.find(item => item.index === action.index && item.label === action.selected)
                ?? options.find(item => item.label === action.selected) ?? options[0];
            const effect = choice && file.effects[choice.index], canCopy = !!effect?.name && !!dictionary;
            const range = filtered.length ? `${start + 1}–${start + options.length} of ${filtered.length.toLocaleString()} effects`
                : file.effects.length ? 'No matching effects.' : 'No effects in this dictionary.';
            await panel.webview.postMessage({ type: 'results', request: action.request, revision: String(revision), options, page, pages, range,
                index: choice?.index ?? -1, label: choice?.label, hash: effect?.hash === undefined ? '' : hexHash(effect.hash), canCopy,
                notice: effect && !canCopy ? 'The snippet requires a dictionary filename and a stored effect name.' : '',
                table: effect ? emitterTable(effect) : '' });
        } else if (action.type === 'copy' && action.revision === String(revision) && typeof action.looped === 'boolean' &&
            typeof action.index === 'number' && Number.isSafeInteger(action.index) && dictionary) {
            const effect = file.effects[action.index];
            if (!effect?.name) { return; }
            let text: string;
            try { await vscode.env.clipboard.writeText(yptLuaSnippet(dictionary, effect.name, action.looped)); text = `Copied the CfxLua snippet for ${effect.name}.`; }
            catch (error) { text = `Could not copy the snippet. ${message(error)}`; }
            if (action.revision === String(revision)) { await panel.webview.postMessage({ type: 'notice', text }); }
        }
    });
    panel.onDidDispose(() => { ++revision; file = undefined; watcher.dispose(); actions.dispose(); });
    await load();
}
