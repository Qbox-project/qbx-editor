// CitizenFX saveJSON writer: code/components/citizen-scripting-core/src/Profiler.cpp
// https://github.com/citizenfx/fivem/blob/f6f39b53fad10abbfbf3f73dbdd15a2e5f13fa1d/code/components/citizen-scripting-core/src/Profiler.cpp
export const MAX_PROFILER_BYTES = 32 * 1024 * 1024;
const MAX_EVENTS = 250_000;
const MAX_FRAMES = 20_000;
const MAX_OVERLAPS = 500_000;
const FRAME_CATEGORY = 'disabled-by-default-devtools.timeline.frame';
const SCOPE_CATEGORY = 'blink.user_timing';

export interface ProfilerSource { resource: string; path: string; line: number }
export interface ProfilerFrameSample {
    resource: string;
    name: string;
    /** One-based function definition line recorded by Lua. */
    source?: ProfilerSource;
    /** Inclusive wall time; different scope names may overlap. */
    totalMs: number;
    count: number;
}
export interface ProfilerSample extends ProfilerFrameSample { msPerFrame: number }
export interface ProfilerFrame {
    index: number;
    startMs: number;
    durationMs: number;
    resources: { name: string; totalMs: number }[];
    samples: ProfilerFrameSample[];
}
export interface ProfilerResource { name: string; totalMs: number; msPerFrame: number; peakMs: number }
export interface ProfilerCapture {
    frames: ProfilerFrame[];
    resources: ProfilerResource[];
    samples: ProfilerSample[];
    warnings: string[];
}
export interface ProfilerResourceChange {
    name: string;
    beforeMsPerFrame: number;
    afterMsPerFrame: number;
    deltaMsPerFrame: number;
}

interface Span { name: string; start: number; end: number; order: number; endOrder?: number }
interface FrameInterval { start: number; end: number }
interface Track {
    stack: Omit<Span, 'end'>[];
    spans: Span[];
    resource?: string;
}
function object(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function time(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}
function label(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= 2048 &&
        !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(value);
}
function resourceName(value: unknown): value is string {
    return label(value) && value.length <= 128 && !/[\\/:@()[\]"'<>|?*]/.test(value) &&
        value.trim() === value && !value.startsWith('.');
}

// Bound native JSON.parse's allocation even for densely packed arrays of tiny values.
function traceEvents(text: string): unknown[] {
    if (text.length > MAX_PROFILER_BYTES || Buffer.byteLength(text) > MAX_PROFILER_BYTES) {
        throw new Error('Profiler capture exceeds the 32 MiB file limit.');
    }
    let depth = 0, tokens = 0, quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (quoted) {
            if (c === 92) { i++; }
            else if (c === 34) { quoted = false; }
        } else if (c === 34) { quoted = true; }
        else if (c === 91 || c === 123) { depth++; tokens++; }
        else if (c === 93 || c === 125) { depth--; }
        else if (c === 44) { tokens++; }
        if (depth > 64 || tokens > 3_000_000) { throw new Error('Profiler capture exceeds the JSON complexity limit.'); }
    }
    let root: unknown;
    try { root = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text); }
    catch { throw new Error('Profiler capture contains invalid JSON.'); }
    const events = object(root) ? root.traceEvents : root;
    if (!Array.isArray(events)) { throw new Error('Expected a FiveM profiler saveJSON traceEvents array.'); }
    if (events.length > MAX_EVENTS) { throw new Error('Profiler capture exceeds the 250,000 event limit.'); }
    return events;
}

function readTrace(events: unknown[]) {
    const frames: FrameInterval[] = [], tracks = new Map<number, Track>();
    let currentFrame: number | undefined, previousEnd: number | undefined;
    let invalidFrames = 0, invalidScopes = 0, citizenTrace = false;
    for (const [order, event] of events.entries()) {
        // The writer uses pid 1, tid 1 for frames, tid 2 for resource instrumentation,
        // and tids >= 3 for the optional per-resource IScriptProfiler function traces.
        if (!object(event) || event.pid !== 1 || !time(event.tid) || !Number.isInteger(event.tid)) { continue; }
        const { name, ts, cat, ph, tid } = event;
        if (tid === 1 && name === 'TracingStartedInBrowser' && ph === 'I' && object(event.args) && object(event.args.data)) {
            const descriptors = event.args.data.frames;
            if (Array.isArray(descriptors) && descriptors.some(frame => object(frame) && frame.name === 'CitizenFX')) {
                citizenTrace = true;
            }
        }
        if (tid === 1 && cat === FRAME_CATEGORY && (ph === 'I' || ph === 'i')) {
            if (!time(ts)) { invalidFrames++; continue; }
            if (name === 'BeginFrame') {
                if (currentFrame !== undefined) { invalidFrames++; }
                currentFrame = ts;
            } else if (name === 'ActivateLayerTree' || name === 'DrawFrame') {
                if (currentFrame !== undefined && ts >= currentFrame && currentFrame >= (previousEnd ?? 0)) {
                    if (frames.length === MAX_FRAMES) { throw new Error('Profiler capture exceeds the 20,000 frame limit.'); }
                    frames.push({ start: currentFrame, end: ts });
                    previousEnd = ts;
                } else if (currentFrame !== undefined || previousEnd !== ts) { invalidFrames++; }
                currentFrame = undefined;
            }
            continue;
        }
        if (tid < 2) { continue; }
        const metadata = tid > 2 && ph === 'M' && cat === '__metadata' && name === 'thread_name';
        if (!metadata && cat !== SCOPE_CATEGORY && !(ph === 'E' && cat === undefined)) { continue; }
        let track = tracks.get(tid);
        if (!track) { track = { stack: [], spans: [] }; tracks.set(tid, track); }
        if (metadata) {
            if (object(event.args) && resourceName(event.args.name)) { track.resource = event.args.name; }
            continue;
        }
        if (ph !== 'B' && ph !== 'E' && ph !== 'X') { continue; }
        if (!time(ts) || (ph !== 'E' && !label(name))) {
            // A malformed synchronous event breaks the pairing of the containing stack.
            if (ph !== 'X') { track.stack.length = 0; }
            invalidScopes++;
            continue;
        }
        if (ph === 'B' && typeof name === 'string') {
            if (track.stack.length >= 1024) { throw new Error('Profiler capture exceeds the scope nesting limit.'); }
            track.stack.push({ name, start: ts, order });
        } else if (ph === 'E') {
            const begin = track.stack.pop();
            if (!begin || (name !== undefined && name !== begin.name) || ts < begin.start) {
                invalidScopes++;
                track.stack.length = 0;
            } else { track.spans.push({ ...begin, end: ts, endOrder: order }); }
        } else if (typeof name === 'string' && time(event.dur) && time(ts + event.dur)) {
            track.spans.push({ name, start: ts, end: ts + event.dur, order });
        } else { invalidScopes++; }
    }
    if (currentFrame !== undefined) { invalidFrames++; }
    if (!frames.length) { throw new Error('No complete FiveM profiler frames were found. Record more frames and export with profiler saveJSON.'); }
    if (!citizenTrace && !tracks.get(2)?.spans.some(span => span.name === 'Resource Manager Tick' || wrapper(span.name))) {
        throw new Error('Expected FiveM resource scopes or CitizenFX metadata in the profiler saveJSON capture.');
    }
    for (const track of tracks.values()) {
        invalidScopes += track.stack.length;
        // The native writer preserves synchronous call order within a microsecond.
        // Complete-event exports require duration to identify the enclosing interval.
        const completeEvents = track.spans.some(span => span.endOrder === undefined);
        track.spans.sort((a, b) => a.start - b.start || (completeEvents ? b.end - a.end : 0) || a.order - b.order);
    }
    return { frames, tracks, invalidFrames, invalidScopes };
}

// Lua_CreateThreadInternal in LuaScriptRuntime.cpp and event/ref names in scheduler.lua.
// lmprof_record.c:getfuncinfo appends " (short_src:linedefined)" on the detailed track.
function luaSource(name: string, owner: string, detailed: boolean): ProfilerSource | undefined {
    const range = /^(?:thread(?:_now)? |event .+ \[|ref call \[)([^\[\]]+\.lua)\[(\d{1,10})\.\.(\d{1,10})\](\]?)$/i.exec(name);
    const location = range ?? (detailed ? / \(([^()]+\.lua):(\d{1,10})\)$/i.exec(name) : null);
    if (!location) { return undefined; }
    const line = Number(location[2]);
    if (line < 1 || line > 0x7fffffff) { return undefined; }
    if (range && (Number(range[3]) < line || Number(range[3]) > 0x7fffffff ||
        range[4] !== (/^thread(?:_now)? /i.test(name) ? '' : ']'))) { return undefined; }
    const file = location[1];
    let resource = owner, path = file;
    if (file.startsWith('@')) {
        const slash = file.indexOf('/');
        if (slash < 2) { return undefined; }
        resource = file.slice(1, slash);
        path = file.slice(slash + 1);
    }
    if (!resourceName(resource) || /[\\:@%<>"'|?*]/.test(path) ||
        path.split('/').some(part => !part || part === '.' || part === '..' || part.startsWith('...') || part.trim() !== part)) {
        return undefined;
    }
    return { resource, path, line };
}

function wrapper(name: string): string | undefined {
    const match = /^(?:tick|event:.+) \(([^()]+)\)$/.exec(name);
    return resourceName(match?.[1]) ? match[1] : undefined;
}
function byTime(a: { totalMs: number; name: string }, b: { totalMs: number; name: string }): number {
    return b.totalMs - a.totalMs || a.name.localeCompare(b.name);
}

export function parseProfilerCapture(text: string): ProfilerCapture {
    const trace = readTrace(traceEvents(text));
    const frames = trace.frames.map(() => ({
        resources: new Map<string, number>(), samples: new Map<string, ProfilerFrameSample>(),
    }));
    let overlaps = 0;
    function inFrames(start: number, end: number, visit: (index: number, from: number, to: number) => void): void {
        // Binary search avoids scanning every frame for every scope. Bound intervals
        // spanning many frames explicitly because the output can exceed the input size.
        let low = 0, high = frames.length;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (trace.frames[mid].end <= start) { low = mid + 1; } else { high = mid; }
        }
        for (let i = low; i < frames.length; i++) {
            const frame = trace.frames[i];
            if (frame.start >= end && !(start === end && frame.start === start)) { break; }
            if (++overlaps > MAX_OVERLAPS) { throw new Error('Profiler capture exceeds the frame/scope overlap limit.'); }
            const from = Math.max(start, frame.start), to = Math.min(end, frame.end);
            if (from >= to && !(start === end && frame.start <= start && start < frame.end)) { continue; }
            visit(i, from, to);
        }
    }

    function resourceTime(name: string, start: number, end: number): void {
        inFrames(start, end, (i, from, to) => {
            const totals = frames[i].resources;
            totals.set(name, (totals.get(name) ?? 0) + (to - from));
        });
    }
    const sampleGroups = new Map<string, { resource: string; name: string; source?: ProfilerSource; spans: Span[] }>();
    function addSample(resource: string, span: Span, detailed: boolean): void {
        const key = resource + '\0' + span.name;
        let sample = sampleGroups.get(key);
        if (!sample) {
            const source = luaSource(span.name, resource, detailed);
            const namedScope = /^(?:thread(?:_now)? |event |ref call \[)/i.test(span.name) || span.name.includes(' -> tick ');
            const luaDetail = detailed && (span.name === 'Thread' || /\.lua(?::\d+)?\)$/i.test(span.name));
            if (!source && !namedScope && !luaDetail) { return; }
            sample = { resource, name: span.name, source, spans: [] };
            sampleGroups.set(key, sample);
        }
        sample.spans.push(span);
    }

    // Attribute each slice of the renderer's wall clock to its innermost active
    // resource. A nested event in another resource interrupts the caller's time.
    const active: { name: string; end: number; endOrder?: number }[] = [];
    let cursor = 0;
    function finishResource(): void {
        const last = active.pop()!;
        if (cursor < last.end) { resourceTime(last.name, cursor, last.end); }
        cursor = last.end;
    }
    for (const span of trace.tracks.get(2)?.spans ?? []) {
        while (active.length) {
            const last = active[active.length - 1];
            if (last.end > span.start || (last.end === span.start && last.endOrder !== undefined && last.endOrder > span.order)) { break; }
            finishResource();
        }
        const parent = active.at(-1), resource = wrapper(span.name);
        if (parent && span.end > parent.end) { trace.invalidScopes++; continue; }
        if (resource) {
            if (parent && cursor < span.start) { resourceTime(parent.name, cursor, span.start); }
            // Preserve observed resources even when all of their time belongs to a nested call.
            inFrames(span.start, span.end, i => {
                if (!frames[i].resources.has(resource)) { frames[i].resources.set(resource, 0); }
            });
            active.push({ name: resource, end: span.end, endOrder: span.endOrder });
            cursor = span.start;
        } else if (parent) { addSample(parent.name, span, false); }
    }
    while (active.length) { finishResource(); }
    for (const track of trace.tracks.values()) {
        if (track.resource) { for (const span of track.spans) { addSample(track.resource, span, true); } }
    }

    const samples: ProfilerSample[] = [];
    for (const [key, { resource, name, source, spans }] of sampleGroups) {
        let lastEnd = 0, total = 0, count = 0;
        spans.sort((a, b) => a.start - b.start || b.end - a.end);
        for (const span of spans) {
            let observed = false;
            inFrames(span.start, span.end, (i, from, to) => {
                const duration = Math.max(0, to - Math.max(from, lastEnd));
                let sample = frames[i].samples.get(key);
                if (!sample) {
                    sample = { resource, name, source, totalMs: 0, count: 0 };
                    frames[i].samples.set(key, sample);
                }
                sample.count++;
                sample.totalMs += duration / 1000;
                observed = true;
                total += duration;
            });
            if (observed) { count++; }
            lastEnd = Math.max(lastEnd, span.end);
        }
        if (count) { samples.push({ resource, name, source, totalMs: total / 1000, msPerFrame: total / frames.length / 1000, count }); }
    }

    const resourceTotals = new Map<string, { totalUs: number; peakUs: number }>();
    const resultFrames: ProfilerFrame[] = frames.map((frame, i) => {
        const { start, end } = trace.frames[i];
        const times = Array.from(frame.resources, ([name, us]) => {
            let row = resourceTotals.get(name);
            if (!row) { row = { totalUs: 0, peakUs: 0 }; resourceTotals.set(name, row); }
            row.totalUs += us;
            row.peakUs = Math.max(row.peakUs, us);
            return { name, totalMs: us / 1000 };
        }).sort(byTime);
        return { index: i + 1, startMs: start / 1000, durationMs: (end - start) / 1000,
            resources: times, samples: [...frame.samples.values()].sort(byTime) };
    });
    const warnings: string[] = [];
    if (trace.invalidFrames) { warnings.push(`Ignored ${trace.invalidFrames} incomplete or inconsistent frame marker(s).`); }
    if (trace.invalidScopes) { warnings.push(`Ignored ${trace.invalidScopes} incomplete or inconsistent scope(s).`); }
    const resources = Array.from(resourceTotals, ([name, row]) => ({
        name, totalMs: row.totalUs / 1000, peakMs: row.peakUs / 1000, msPerFrame: row.totalUs / frames.length / 1000,
    })).sort(byTime);
    return { frames: resultFrames, resources, samples: samples.sort(byTime), warnings };
}

export function compareProfilerCaptures(before: ProfilerCapture, after: ProfilerCapture): ProfilerResourceChange[] {
    const previous = new Map(before.resources.map(r => [r.name, r.msPerFrame]));
    const current = new Map(after.resources.map(r => [r.name, r.msPerFrame]));
    return Array.from(new Set([...previous.keys(), ...current.keys()]), name => {
        const beforeMsPerFrame = previous.get(name) ?? 0, afterMsPerFrame = current.get(name) ?? 0;
        return { name, beforeMsPerFrame, afterMsPerFrame, deltaMsPerFrame: afterMsPerFrame - beforeMsPerFrame };
    }).sort((a, b) => Math.abs(b.deltaMsPerFrame) - Math.abs(a.deltaMsPerFrame) || a.name.localeCompare(b.name));
}
