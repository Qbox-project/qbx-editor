/// <reference lib="dom" />
import type { AnimPose } from './animPose.js';
import { AnimStage, type StageTime } from './animStage.mjs';
import type { AnimAction, AnimClipRow, AnimMessage, AnimPlayback, AnimView } from './animTypes.js';
import { luaPlayAnim, luaString } from './mapLua.js';
import { bindCamera, fileMessage, hex, picker, setupPreview, showFile, showSelection, showStatus } from './previewDom.mjs';
import { button, element, facts, fromHost, node, record } from './viewerDom.mjs';

declare function acquireVsCodeApi(): { postMessage(message: AnimAction): void; getState(): unknown; setState(value: unknown): void };
const vscode = acquireVsCodeApi();
const saved = vscode.getState(), prior = record(saved) ? saved : {};
const state = {
    query: typeof prior.query === 'string' ? prior.query.slice(0, 256) : '', path: typeof prior.path === 'string' ? prior.path.slice(0, 4096) : '',
    clip: typeof prior.clip === 'string' ? prior.clip.slice(0, 512) : '', grid: prior.grid !== false, loop: prior.loop !== false,
    speed: typeof prior.speed === 'string' ? prior.speed : '1', natives: prior.natives === true,
};
let view: AnimView | undefined, selected: AnimClipRow | undefined, playback: AnimPlayback | undefined, request = 0, reported = false;
const canvas = element<HTMLCanvasElement>('figure'), scrub = element<HTMLInputElement>('scrub'), play = element<HTMLButtonElement>('play');
const previous = element<HTMLButtonElement>('step-back'), next = element<HTMLButtonElement>('step-forward'), phase = element<HTMLButtonElement>('copy-phase');
const speed = element<HTMLSelectElement>('speed'), loop = element<HTMLInputElement>('loop'), grid = element<HTMLInputElement>('grid');
function save(): void { vscode.setState({ ...state }); }
function copy(text: string, label: string): void { vscode.postMessage({ type: 'copy', text, label }); }
function seconds(value: number): string { return `${value.toFixed(2)} s`; }
function stageMessage(message: string): void { element('figure-message').textContent = message; element('figure-message').hidden = !message; }
function update(target: HTMLElement, value: string): void { if (target.textContent !== value) { target.textContent = value; } }

const stage = new AnimStage(canvas, (time: StageTime) => {
    const span = playback ? (playback.end - playback.start) / playback.rate : 0;
    if (play.dataset.playing !== String(time.playing)) {
        const label = time.playing ? 'Pause' : 'Play';
        play.dataset.playing = String(time.playing); play.setAttribute('aria-label', label); play.title = `${label} (Space)`;
    }
    const disabled = !playback || playback.frames < 2 || span <= 0;
    play.disabled = scrub.disabled = previous.disabled = next.disabled = disabled;
    phase.disabled = !playback;
    scrub.value = String(Math.round(time.phase * 10000));
    scrub.style.setProperty('--progress', `${time.phase * 100}%`);
    const elapsed = seconds(Math.max(0, time.phase * span));
    scrub.setAttribute('aria-valuetext', `${elapsed} of ${seconds(span)}`);
    update(element('elapsed'), elapsed); update(element('duration'), seconds(span));
    update(element('frame'), playback ? `Frame ${Math.round(time.frame) + 1} of ${playback.frames}` : '');
    update(phase, playback ? `Copy phase ${time.phase.toFixed(2)}` : 'Copy phase');
    if (!reported && playback && view && canvas.clientWidth && canvas.clientHeight) {
        reported = true; vscode.postMessage({ type: 'played', snapshotId: view.snapshotId, clip: playback.clip, frames: playback.frames });
    }
});

function renderDetail(): void {
    const clip = selected, detail = element('detail');
    detail.scrollTop = 0;
    if (!clip || !view) { detail.replaceChildren(node('p', 'This dictionary has no clips.', 'muted')); return; }
    const dictionary = view.dictionary, rows = [{ name: 'Dictionary', value: dictionary }, { name: 'Length', value: seconds(clip.duration) }];
    if (clip.kind === 'list') { rows.push({ name: 'Animations', value: String(clip.parts) }); }
    if (clip.frames) { rows.push({ name: 'Frames', value: `${clip.frames.toLocaleString()}${clip.fps ? ` at ${Number(clip.fps.toFixed(2))} fps` : ''}` }); }
    if (clip.rate !== 1) { rows.push({ name: 'Rate', value: `${Number(clip.rate.toFixed(4))}×` }); }
    if (clip.bones) { rows.push({ name: 'Source tracks', value: String(clip.bones) }); }
    const names = node('div', undefined, 'copy-row'), snippet = node('div', undefined, 'snippet-switch'), format = node('select'), code = node('pre');
    names.append(button('Copy clip', () => copy(clip.name, 'clip name')), button('Copy dictionary', () => copy(dictionary, 'dictionary name')),
        button('Copy both', () => copy(`${luaString(dictionary)}, ${luaString(clip.name)}`, 'dictionary and clip name')));
    format.setAttribute('aria-label', 'Lua snippet format');
    format.append(new Option('ox_lib', 'ox'), new Option('Natives', 'natives'));
    format.value = state.natives ? 'natives' : 'ox';
    function showSnippet(): void { code.textContent = luaPlayAnim(dictionary, clip!.name, state.natives ? 'natives' : 'ox'); }
    format.addEventListener('change', () => { state.natives = format.value === 'natives'; save(); showSnippet(); });
    showSnippet();
    const copyCode = button('Copy code', () => copy(code.textContent!, 'Lua snippet'));
    copyCode.className = 'primary'; snippet.append(format, copyCode);
    const notes = node('details'), list = node('ul', undefined, 'viewer-notes');
    notes.id = 'clip-notes'; list.id = 'note-list';
    notes.append(node('summary', 'Preview details'), list);
    if (clip.path) { notes.append(node('p', clip.path, 'muted')); }
    detail.replaceChildren(node('h2', clip.name || hex(clip.hash), 'detail-name'), node('p', hex(clip.hash), 'detail-sub'), facts(rows, 'facts compact'), names,
        node('h2', 'Play in Lua', 'section-label'), snippet, code, notes);
}
function select(clip: AnimClipRow | undefined): void {
    ++request; selected = clip; playback = undefined; reported = false;
    state.clip = clip?.name ?? ''; save(); stage.setClip(undefined); renderDetail();
    showSelection(clip ? clip.name || hex(clip.hash) : '');
    if (!clip) { stageMessage('No clips to preview.'); showStatus('Empty animation dictionary'); return; }
    stageMessage('Decoding animation…');
    vscode.postMessage({ type: 'animation', clip: clip.id, requestId: request });
}
const clips = picker<AnimClipRow>(element('clip-picker'), 'Clips', 'Search by name or hash',
    (clip) => ({ name: clip.name || hex(clip.hash), meta: seconds(clip.duration), search: `${clip.name} ${hex(clip.hash)} ${clip.path}` }),
    select, (value) => { state.query = value; save(); });
function floats(bytes: Uint8Array): Float32Array { return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); }

window.addEventListener('message', (event: MessageEvent<AnimMessage>) => {
    if (!fromHost(event)) { return; }
    const message = event.data;
    if (message?.type === 'loading' || message?.type === 'error') {
        ++request; view = undefined; playback = undefined; stage.setClip(undefined);
        if (message.type === 'error') { fileMessage(message.message, true); } else { fileMessage('Reading animation dictionary…'); }
    } else if (message?.type === 'state') {
        view = message.data;
        if (state.path !== view.path) { state.query = ''; state.clip = ''; }
        state.path = view.path;
        showFile(view, `${view.clips.length.toLocaleString()} clip${view.clips.length === 1 ? '' : 's'} · ${view.animations.toLocaleString()} animation${view.animations === 1 ? '' : 's'}`);
        element('clips').hidden = false;
        const clip = view.clips.find((entry) => entry.name === state.clip) ?? view.clips[0];
        clips(view.clips, clip, state.query); select(clip);
        vscode.postMessage({ type: 'loaded', snapshotId: view.snapshotId });
    } else if (message?.type === 'status') { showStatus(message.message, true); }
    else if (message?.type === 'animation' && message.requestId === request && message.data.clip === selected?.id && view) {
        const data = message.data, pose: AnimPose = { frames: data.frames, duration: data.duration, names: data.names, parents: data.parents, positions: floats(data.positions), rotations: floats(data.rotations), animated: 0, assumed: 0, otherBones: 0 };
        if (pose.positions.length !== data.frames * data.names.length * 3 || pose.rotations.length !== data.frames * data.names.length * 4 || data.parents.length !== data.names.length) {
            stageMessage('The animation data did not arrive intact.'); return;
        }
        playback = data; stageMessage('');
        const notes = [...view.notes, ...data.notes];
        element('note-list').replaceChildren(...notes.map((note) => node('li', note)));
        element('clip-notes').hidden = !selected.path && !notes.length;
        element<HTMLSelectElement>('camera').value = 'perspective';
        stage.setClip({ pose, start: data.start, end: data.end, rate: data.rate });
        showStatus(data.frames > 1 && data.end > data.start ? 'Drag to orbit · Scroll to zoom · Space to play or pause · ← → to step' : 'Single pose · Drag to orbit · Scroll to zoom');
    } else if (message?.type === 'noAnimation' && message.requestId === request) { stageMessage(message.message); showStatus('No skeleton preview'); }
});
canvas.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) { return; }
    if (event.key === ' ') { stage.toggle(); } else if (event.key === 'ArrowLeft') { stage.step(-1); } else if (event.key === 'ArrowRight') { stage.step(1); } else { return; }
    event.preventDefault();
});
bindCamera(canvas, stage.camera, () => stage.invalidate());
play.addEventListener('click', () => stage.toggle());
previous.addEventListener('click', () => stage.step(-1)); next.addEventListener('click', () => stage.step(1));
scrub.addEventListener('input', () => { stage.pause(); stage.seek(Number(scrub.value) / 10000); });
speed.value = state.speed;
if (!speed.value) { speed.value = '1'; }
stage.speed = Number(speed.value); stage.loop = loop.checked = state.loop; stage.grid = grid.checked = state.grid;
speed.addEventListener('change', () => { state.speed = speed.value; stage.speed = Number(speed.value); save(); });
loop.addEventListener('change', () => { stage.loop = state.loop = loop.checked; save(); });
grid.addEventListener('change', () => { stage.grid = state.grid = grid.checked; stage.invalidate(); save(); });
phase.addEventListener('click', () => copy(stage.state.phase.toFixed(3), 'phase'));
setupPreview(() => vscode.postMessage({ type: 'reload' }), copy);
vscode.postMessage({ type: 'ready' });
