import { combineAnimations, decodeAnimation, MAX_ANIMATION_VALUES, type AnimData } from './animFormat';
import { loadResourcePages, type ResourcePages } from './assetResource';

export const MAX_CLIPS = 20_000;
const MAX_LIST_ENTRIES = 100_000;
export interface ClipInfo {
    hash: number; name: string; path: string; kind: 'animation' | 'list' | 'other'; duration: number; rate: number;
    frames: number; fps: number; bones: number; sequences: number; parts: number;
}
export interface ClipWindow { animation: number; start: number; end: number; rate: number }
export interface ClipFile { clips: ClipInfo[]; animations: number; notes: string[]; pages: ResourcePages; windows: Map<ClipInfo, ClipWindow[]> }

/** The name scripts pass to TaskPlayAnim: the clip's file name without folder or extension, in lower case. */
export function clipName(path: string): string { return path.replace(/^.*[\\/:]/, '').replace(/\.[^.]*$/, '').toLowerCase(); }

function positive(value: number, fallback = 0): number { return Number.isFinite(value) && value > 0 ? value : fallback; }

function readWindows(pages: ResourcePages, clip: number, info: ClipInfo): ClipWindow[] {
    const list = info.kind === 'list', windows: ClipWindow[] = [];
    // A list stores contiguous 24-byte entries: three floats, padding, then the animation pointer.
    const from = list ? pages.optionalPointer(clip + 0x50, info.parts * 24) : clip + 0x50;
    if (from === undefined) { return windows; }
    let longest = 0;
    for (let index = 0; index < info.parts; index++) {
        const entry = from + index * 24, timing = list ? entry : entry + 8;
        const animation = pages.optionalPointer(list ? entry + 16 : entry, 0x60);
        const start = positive(pages.f32(timing)), end = positive(pages.f32(timing + 4)), rate = positive(pages.f32(timing + 8), 1);
        const span = Math.max(0, end - start) / rate;
        if (!list) { info.rate = rate; info.duration = span; }
        if (animation === undefined) { continue; }
        windows.push({ animation, start, end, rate });
        const frames = pages.u16(animation + 0x14), length = positive(pages.f32(animation + 0x18));
        const fps = frames > 1 && length ? (frames - 1) / length : 0;
        info.sequences += pages.u16(animation + 0x48); info.bones += pages.u16(animation + 0x58);
        if (!list) { info.frames = frames; info.fps = fps; }
        else if (frames && span > 0) { longest = Math.max(longest, span); info.fps = Math.max(info.fps, fps * rate); }
    }
    if (!list) { info.parts = windows.length; }
    else if (windows.length) {
        info.duration ||= longest;
        // Include both endpoints, just like an individual animation. Round away float32 timing noise.
        info.frames = info.fps && info.duration ? Math.max(1, Math.round(info.fps * info.duration)) + 1 : 1;
    }
    return windows;
}

export async function parseClips(data: Buffer): Promise<ClipFile> {
    const pages = await loadResourcePages(data, 'YCD', [46]);
    pages.need(0, 0x40);
    const capacity = pages.u16(0x30), buckets = capacity ? pages.optionalPointer(0x28, capacity * 8) : undefined, file: ClipFile = { clips: [], animations: 0, notes: [], pages, windows: new Map() };
    const map = pages.optionalPointer(0x18, 0x30);
    if (map !== undefined) { file.animations = pages.u16(map + 0x22); }
    let visited = 0, entries = 0;
    for (let bucket = 0; buckets !== undefined && bucket < capacity; bucket++) {
        let entry = pages.optionalPointer(buckets + bucket * 8, 0x20);
        while (entry !== undefined) {
            if (++visited > MAX_CLIPS) { file.notes.push(`Only the first ${MAX_CLIPS.toLocaleString('en-US')} clips are listed.`); return file; }
            const clip = pages.optionalPointer(entry + 0x08, 0x70);
            if (clip !== undefined) {
                const type = pages.u32(clip + 0x10), nameAt = pages.optionalPointer(clip + 0x18, 1), path = nameAt === undefined ? '' : pages.text(nameAt, 512);
                const info: ClipInfo = { hash: pages.u32(entry), name: clipName(path), path, kind: type === 1 ? 'animation' : type === 2 ? 'list' : 'other', duration: 0, rate: 1, frames: 0, fps: 0, bones: 0, sequences: 0, parts: 0 };
                if (type === 1) { info.parts = 1; }
                if (type === 2) {
                    info.parts = pages.u16(clip + 0x58); info.duration = positive(pages.f32(clip + 0x60));
                    entries += info.parts;
                    if (entries > MAX_LIST_ENTRIES) { throw new Error('This dictionary exceeds the 100,000 animation list entry limit.'); }
                }
                if (info.parts) { file.windows.set(info, readWindows(pages, clip, info)); }
                file.clips.push(info);
            }
            entry = pages.optionalPointer(entry + 0x10, 0x20);
        }
    }
    file.clips.sort((a, b) => a.name.localeCompare(b.name));
    return file;
}

/** Single clips use source time. List entries run together on a new timeline starting at zero. */
export function decodeClip(file: ClipFile, clip: ClipInfo): { data: AnimData; start: number; end: number } | undefined {
    const windows = file.windows.get(clip);
    if (!windows?.length) { return undefined; }
    if (clip.kind === 'animation') {
        const { animation, start, end } = windows[0];
        return { data: decodeAnimation(file.pages, animation), start, end };
    }
    const sources = new Map<number, AnimData>();
    let values = 0;
    for (const { animation } of windows) {
        values += file.pages.u16(animation + 0x14) * file.pages.u16(animation + 0x58);
        if (values > MAX_ANIMATION_VALUES) { throw new Error('This animation list exceeds the four-million-value preview limit.'); }
        if (!sources.has(animation)) { sources.set(animation, decodeAnimation(file.pages, animation)); }
    }
    const layers = windows.map((part) => ({ ...part, data: sources.get(part.animation)! })).filter((part) => part.data.frames);
    if (!layers.length) { return undefined; }
    const data = combineAnimations(layers, clip.frames, clip.duration);
    return { data, start: 0, end: data.duration };
}
