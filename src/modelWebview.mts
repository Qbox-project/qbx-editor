/// <reference lib="dom" />
import { decodeAssetTexture } from './assetTextureDecode.mjs';
import { luaCoords } from './mapLua.js';
import { materialColour, ModelRenderer, type Shading } from './modelRenderer.mjs';
import type { ModelAction, ModelDrawableView, ModelMessage, ModelView } from './modelTypes.js';
import { PreviewCamera } from './previewCamera.js';
import { bindCamera, fileMessage, nameHash, setupPreview, showFile, showSelection, showStatus } from './previewDom.mjs';
import { texturePanel } from './texturePanel.mjs';
import type { PreviewTexture } from './textureTypes.js';
import { button, element, fromHost, node, record } from './viewerDom.mjs';

declare function acquireVsCodeApi(): { postMessage(message: ModelAction): void; getState(): unknown; setState(value: unknown): void };
const vscode = acquireVsCodeApi();
const saved = vscode.getState(), prior = record(saved) ? saved : {};
const SHADINGS: readonly Shading[] = ['textured', 'solid', 'materials', 'normals'];
const state = {
    shading: (SHADINGS.includes(prior.shading as Shading) ? prior.shading : 'textured') as Shading,
    wireframe: prior.wireframe === true, grid: prior.grid !== false, box: prior.box === true,
    path: typeof prior.path === 'string' ? prior.path.slice(0, 4096) : '', drawable: typeof prior.drawable === 'number' ? prior.drawable : 0,
    textures: prior.textures === true, texture: typeof prior.texture === 'string' ? prior.texture.slice(0, 1024) : '',
    query: typeof prior.query === 'string' ? prior.query.slice(0, 256) : '',
};
const canvas = element<HTMLCanvasElement>('scene'), camera = new PreviewCamera(Math.PI / 4);
const drawableSelect = element<HTMLSelectElement>('drawable'), lodSelect = element<HTMLSelectElement>('lod'), shading = element<HTMLSelectElement>('shading');
const found = new Map<string, string>(), byName = new Map<string, PreviewTexture>();
let view: ModelView | undefined, renderer: ModelRenderer | undefined, sequence = 0, meshRequest = 0, textureRequest = 0, lod = 0;
let embedded: PreviewTexture[] | undefined, inspected = false, modelStatus = '';
function save(): void { vscode.setState({ ...state }); }
function stageMessage(message: string): void { element('stage-message').textContent = message; element('stage-message').hidden = !message; }
function status(message: string): void { modelStatus = message; if (!state.textures) { showStatus(message); } }
function copy(text: string, label: string): void { vscode.postMessage({ type: 'copy', text, label }); }
function fixed(value: number, digits = 3): string { return Number.isFinite(value) ? value.toFixed(digits) : '0'; }
function drawable(): ModelDrawableView | undefined { return view?.drawables[state.drawable]; }
function options(): void {
    if (!renderer) { return; }
    renderer.options = { shading: view?.kind === 'ybn' && state.shading === 'textured' ? 'materials' : state.shading, wireframe: state.wireframe, grid: state.grid, box: state.box };
    renderer.invalidate();
}

const inspector = texturePanel({
    copy,
    request: (textureId, mip, requestId) => vscode.postMessage({ type: 'pixels', snapshotId: view!.snapshotId, drawable: state.drawable, textureId, mip, requestId }),
    drawn: ({ textureId, width, height }) => vscode.postMessage({ type: 'drawn', snapshotId: view!.snapshotId, drawable: state.drawable, textureId, width, height }),
    export: (texture) => vscode.postMessage({ type: 'export', snapshotId: view!.snapshotId, drawable: state.drawable, textureId: texture.id }),
    changed: (texture, query) => { state.texture = texture?.name ?? ''; state.query = query; save(); },
});

function switchMode(textures: boolean, focus?: PreviewTexture): void {
    const current = drawable();
    state.textures = textures && !!current?.embeddedTextures;
    element('stage').hidden = state.textures; element('textures').hidden = !state.textures;
    element('show-model').setAttribute('aria-pressed', String(!state.textures));
    element('show-textures').setAttribute('aria-pressed', String(state.textures));
    showSelection(state.textures ? state.texture : '');
    if (state.textures) {
        showStatus('Embedded textures · Read-only');
        if (embedded && (!inspected || focus)) {
            const diffuse = current?.materials.map((material) => byName.get(material.diffuse?.toLowerCase() ?? '')).find((texture) => texture?.previewMip !== undefined);
            inspector.show(embedded, focus ?? embedded.find((texture) => texture.name === state.texture) ?? diffuse, focus ? '' : state.query);
            inspected = true;
        }
    } else {
        showStatus(modelStatus);
        if (!meshRequest && renderer && current?.lods.length) { requestMesh(); }
        renderer?.invalidate();
    }
    save();
}

function renderMaterials(): void {
    const current = drawable();
    if (!view || !current) { return; }
    const rows = view.collision ? view.collision.materials.map((material) => ({ index: material.type, name: `Surface type ${material.type}`, where: `${material.triangles.toLocaleString()} triangles`, maps: [] }))
        : current.materials.map((material, index) => {
            const diffuse = material.diffuse?.toLowerCase(), source = diffuse && found.get(diffuse);
            const maps = [...new Set(material.textures)].map((name) => byName.get(name.toLowerCase())).filter((item): item is PreviewTexture => !!item);
            const where = !diffuse ? 'No diffuse texture' : byName.has(diffuse) ? '' : [material.diffuse, source].filter(Boolean).join(' · ');
            return { index, name: material.shader, where, maps };
        });
    element('materials-title').textContent = view.collision ? `Surface types (${rows.length})` : `Materials (${rows.length})`;
    element('materials-section').hidden = !rows.length;
    element('materials').replaceChildren(...rows.map((row) => {
        const item = node('li'), swatch = node('span', undefined, 'swatch'), [r, g, b] = materialColour(row.index);
        swatch.style.background = `rgb(${Math.round(r * 255)},${Math.round(g * 255)},${Math.round(b * 255)})`;
        item.append(swatch, node('span', row.name, 'name'));
        if (row.where) { item.append(node('span', row.where, 'where')); }
        for (const texture of row.maps) {
            const link = button(texture.name, () => { switchMode(true, texture); element('show-textures').focus(); }, 'View embedded texture');
            const map = node('div', undefined, 'material-map');
            link.className = 'link'; map.append(link);
            if (texture.usage) { map.append(node('span', texture.usage, 'muted')); }
            item.append(map);
        }
        return item;
    }));
}

function renderDetail(): void {
    const current = drawable();
    element('model-detail').hidden = !current;
    if (!view) { return; }
    const level = current?.lods.find((entry) => entry.level === lod);
    const label = { yft: 'Fragment', ydr: 'Drawable', ydd: 'Drawable dictionary', ybn: 'Collision' }[view.kind];
    showFile(view, [label, view.kind === 'ydd' ? `${view.drawables.length} drawables` : '', level ? `${level.triangles.toLocaleString()} triangles` : ''].filter(Boolean).join(' · '));
    if (!current) { return; }
    const size = current.max.map((value, axis) => value - current.min[axis]) as [number, number, number];
    const rows = [{ name: 'Size', value: `${size.map((value) => fixed(value, 2)).join(' × ')} m` }, { name: 'Box min', value: current.min.map((value) => fixed(value)).join(', ') },
        { name: 'Box max', value: current.max.map((value) => fixed(value)).join(', ') }];
    if (level) { rows.push({ name: 'Triangles', value: level.triangles.toLocaleString() }, { name: 'Vertices', value: level.vertices.toLocaleString() }); }
    if (view.collision) { rows.push({ name: 'Bounds', value: view.collision.kinds.map((kind) => `${kind.count} ${kind.name.toLowerCase()}`).join(', ') }, { name: 'Polygons', value: view.collision.polygons.toLocaleString() }); }
    else {
        rows.push({ name: 'Detail levels', value: current.lods.map((entry) => `${entry.name} to ${fixed(entry.distance, 0)} m`).join(' · ') || 'None' });
        if (current.skeleton) { rows.push({ name: 'Skeleton', value: 'Yes' }); }
        if (current.lights) { rows.push({ name: 'Lights', value: String(current.lights) }); }
    }
    const name = current.name.replace(/\.#?\w+$/, ''), hash = /^0x[\da-f]{8}$/i.test(name) ? name : nameHash(name);
    element('drawable-name').textContent = name; element('drawable-sub').textContent = hash;
    element('facts').replaceChildren(...rows.flatMap((row) => [node('dt', row.name), node('dd', row.value)]));
    element('copy').replaceChildren(button('Copy name', () => copy(name, 'name')), button('Copy model', () => copy(/^[A-Za-z_]\w*$/.test(name) ? '`' + name + '`' : hash, 'model')));
    element('dimensions').replaceChildren(button('Copy size', () => copy(luaCoords(size, 'vec', 3), 'size')), button('Copy box', () => copy(`${luaCoords(current.min, 'vec', 3)}, ${luaCoords(current.max, 'vec', 3)}`, 'bounding box corners')));
    element('notes').replaceChildren(...[...view.notes, ...current.notes].map((note) => node('li', note)));
    renderMaterials();
}

function requestMesh(): void {
    const current = drawable();
    if (!current?.lods.length || !renderer) { return; }
    meshRequest = ++sequence;
    stageMessage('Building mesh…'); status('Building mesh…');
    vscode.postMessage({ type: 'mesh', drawable: current.id, lod, requestId: meshRequest });
}

function selectDrawable(restore: boolean): void {
    if (!view) { return; }
    const current = drawable();
    textureRequest = meshRequest = 0;
    found.clear(); byName.clear(); embedded = undefined; inspected = false;
    inspector.clear(); renderer?.clearMeshes(); renderer?.clearTextures();
    if (!restore) { state.query = state.texture = ''; }
    element('model-switch').hidden = !current?.embeddedTextures;
    element('texture-count').textContent = String(current?.embeddedTextures ?? 0);
    lod = current?.lods[0]?.level ?? 0;
    lodSelect.replaceChildren(...(current?.lods ?? []).map((entry) => {
        const option = node('option', `${entry.name} LOD`);
        option.title = `${entry.triangles.toLocaleString()} triangles`;
        option.value = String(entry.level); return option;
    }));
    lodSelect.hidden = (current?.lods.length ?? 0) < 2;
    element('model-detail').scrollTop = 0;
    renderDetail();
    if (current?.embeddedTextures) { vscode.postMessage({ type: 'embedded', snapshotId: view.snapshotId, drawable: current.id }); }
    if (!current?.lods.length) {
        stageMessage(current ? 'This drawable has no geometry to show.' : 'This dictionary has no drawables.');
        status('No renderable geometry');
    } else {
        const flat = current.max[2] - current.min[2] < Math.max(current.max[0] - current.min[0], current.max[1] - current.min[1]) * 0.1;
        camera.frame(current.min, current.max, [-2.15, flat ? 0.75 : 0.45]);
        element<HTMLSelectElement>('camera').value = 'perspective';
        try { renderer ??= new ModelRenderer(canvas, camera); }
        catch (reason) { stageMessage(reason instanceof Error ? reason.message : String(reason)); status('WebGL 2 unavailable'); }
    }
    // A livery fragment can be a placeholder quad with the artwork stored only in the dictionary.
    const textureFirst = !renderer || !current?.lods.length || (view.kind === 'yft' && current.lods[0].triangles <= 2);
    switchMode(restore && renderer && current?.lods.length ? state.textures : textureFirst);
}

window.addEventListener('message', (event: MessageEvent<ModelMessage>) => {
    if (!fromHost(event)) { return; }
    const message = event.data;
    if (message?.type === 'loading' || message?.type === 'error') {
        view = undefined; meshRequest = textureRequest = 0; inspector.clear();
        element('model-switch').hidden = drawableSelect.hidden = true;
        if (message.type === 'error') { fileMessage(message.message, true); } else { fileMessage('Reading model…'); }
    } else if (message?.type === 'state') {
        view = message.data;
        const restore = state.path === view.path && !!view.drawables[state.drawable];
        state.path = view.path;
        if (!restore) { state.drawable = Math.max(0, view.drawables.findIndex((entry) => entry.lods.length || entry.embeddedTextures)); }
        drawableSelect.replaceChildren(...view.drawables.map((entry) => { const option = node('option', entry.name); option.value = String(entry.id); return option; }));
        drawableSelect.hidden = view.drawables.length < 2; drawableSelect.value = String(state.drawable);
        shading.options[0].hidden = view.kind === 'ybn'; shading.value = view.kind === 'ybn' && state.shading === 'textured' ? 'materials' : state.shading;
        selectDrawable(restore);
        vscode.postMessage({ type: 'loaded', snapshotId: view.snapshotId });
    } else if (message?.type === 'status') { showStatus(message.message, true); }
    else if (message?.type === 'embedded' && message.snapshotId === view?.snapshotId && message.drawable === state.drawable) {
        embedded = message.textures;
        for (const texture of embedded) { byName.set(texture.name.toLowerCase(), texture); }
        renderMaterials();
        if (state.textures) { switchMode(true); }
    } else if (message?.type === 'pixels') { inspector.receive(message.requestId, message.data); }
    else if (message?.type === 'noPixels') { inspector.receive(message.requestId, message.message); }
    else if (message?.type === 'mesh' && message.requestId === meshRequest && renderer && view) {
        const current = drawable();
        if (!current || current.id !== message.data.drawable || lod !== message.data.lod) { return; }
        renderer.setMesh(message.data.buffer, message.data.meshes, current.min, current.max, current.materials);
        options(); stageMessage(renderer.triangles ? '' : 'No geometry of this detail level can be shown.');
        if (message.data.notes.length) { element('notes').append(...message.data.notes.map((note) => node('li', note))); }
        status('Drag to orbit · Shift-drag to pan · Scroll to zoom');
        vscode.postMessage({ type: 'rendered', snapshotId: view.snapshotId, drawable: current.id, triangles: renderer.triangles });
        if (!textureRequest && current.materials.some((material) => material.diffuse)) {
            textureRequest = ++sequence; vscode.postMessage({ type: 'textures', drawable: current.id, requestId: textureRequest });
        }
    } else if (message?.type === 'meshError' && message.requestId === meshRequest) { stageMessage(message.message); status('Mesh unavailable'); }
    else if (message?.type === 'texture' && message.requestId === textureRequest && renderer) {
        try {
            const { name, source, width, height, encoding, data } = message.data;
            renderer.setTexture(name, width, height, decodeAssetTexture(data, width, height, encoding));
            found.set(name.toLowerCase(), source);
        } catch (reason) { status(`Texture ${message.data.name} could not be decoded. ${reason instanceof Error ? reason.message : String(reason)}`); }
    } else if (message?.type === 'texturesDone' && message.requestId === textureRequest) {
        for (const name of message.missing) { found.set(name, 'Missing in this resource'); }
        renderMaterials();
    }
});
bindCamera(canvas, camera, () => renderer?.invalidate());
shading.addEventListener('change', () => { state.shading = SHADINGS.includes(shading.value as Shading) ? shading.value as Shading : 'textured'; save(); options(); });
for (const key of ['wireframe', 'grid', 'box'] as const) {
    const box = element<HTMLInputElement>(key);
    box.checked = state[key];
    box.addEventListener('change', () => { state[key] = box.checked; save(); options(); });
}
drawableSelect.addEventListener('change', () => { state.drawable = Number(drawableSelect.value) || 0; selectDrawable(false); });
lodSelect.addEventListener('change', () => { lod = Number(lodSelect.value) || 0; renderDetail(); requestMesh(); });
element('show-model').addEventListener('click', () => switchMode(false));
element('show-textures').addEventListener('click', () => switchMode(true));
setupPreview(() => vscode.postMessage({ type: 'reload' }), copy);
vscode.postMessage({ type: 'ready' });
