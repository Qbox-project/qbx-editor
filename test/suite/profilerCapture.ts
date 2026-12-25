import * as assert from 'node:assert/strict';
import { compareProfilerCaptures, MAX_PROFILER_BYTES, parseProfilerCapture } from '../../src/profilerCapture';

// Original fixture values in the public CitizenFX ConvertToJSON wire format.
// https://github.com/citizenfx/fivem/blob/f6f39b53fad10abbfbf3f73dbdd15a2e5f13fa1d/code/components/citizen-scripting-core/src/Profiler.cpp
const frameCategory = 'disabled-by-default-devtools.timeline.frame';
const timingCategory = 'blink.user_timing';
function marker(name: string, ts: number) {
    return { pid: 1, tid: 1, cat: frameCategory, name, ph: 'I', s: 't', ts, args: { layerTreeId: null } };
}
function scope(name: string, ph: string, ts: number, tid = 2) {
    return { pid: 1, tid, cat: timingCategory, name, ph, ts };
}
function complete(name: string, ts: number, dur: number, tid = 2) {
    return { ...scope(name, 'X', ts, tid), dur };
}
function threadName(tid: number, name: string) {
    return { pid: 1, tid, cat: '__metadata', name: 'thread_name', ph: 'M', ts: 0, args: { name } };
}
function parse(events: unknown[]) {
    return parseProfilerCapture(JSON.stringify({ traceEvents: events }));
}

function frameAndResourceTimings(): void {
    const thread = 'thread @Garage/client/Main.lua[12..45]';
    const event = 'event door:close [@Library/doors.lua[7..14]]';
    const capture = parse([
        threadName(1, 'CrBrowserMain'), threadName(2, 'CrRendererMain'), threadName(3, 'Garage'),
        marker('BeginFrame', 100), scope('Resource Manager Tick', 'B', 105),
        scope('tick (Garage)', 'B', 1000), scope(thread, 'B', 1100),
        scope('private label (unrelated)', 'B', 1200), scope('private label (unrelated)', 'E', 1500),
        scope('event:door:close (Doors)', 'B', 2000), scope(event, 'B', 2100),
        { ...scope('UpdateCounters', 'I', 2200), cat: 'disabled-by-default-devtools.timeline', args: { data: { jsHeapSizeUsed: 500 } } },
        scope(event, 'E', 2900), scope('event:door:close (Doors)', 'E', 3000),
        scope('checkDoor (@Garage/lib/doors.lua:60)', 'B', 3100, 3),
        scope('checkDoor (@Garage/lib/doors.lua:60)', 'E', 3400, 3),
        scope(thread, 'E', 4100), scope('tick (Garage)', 'E', 5000),
        scope('Resource Manager Tick', 'E', 5050),
        { ...marker('ActivateLayerTree', 5100), args: { frameId: 37, layerTreeId: null } },
        marker('DrawFrame', 5100), { ...scope('Screenshot', 'O', 5100, 1), cat: 'disabled-by-default-devtools.screenshot', args: { snapshot: 'abc' } },
        marker('BeginFrame', 10_000), scope('tick (Garage)', 'B', 11_000), scope('tick (Garage)', 'E', 12_000),
        marker('DrawFrame', 25_500),
        marker('BeginFrame', 35_000), scope('Resource Manager Tick', 'B', 35_001),
    ]);
    assert.deepEqual(capture.frames.map(f => [f.index, f.startMs, f.durationMs]), [[1, 0.1, 5], [2, 10, 15.5]]);
    assert.deepEqual(capture.resources, [
        { name: 'Garage', totalMs: 4, peakMs: 3, msPerFrame: 2 },
        { name: 'Doors', totalMs: 1, peakMs: 1, msPerFrame: 0.5 },
    ]);
    assert.deepEqual(capture.frames.map(f => f.resources.map(r => [r.name, r.totalMs])), [[['Garage', 3], ['Doors', 1]], [['Garage', 1]]]);
    assert.deepEqual(capture.frames[0].samples.map(s => [s.resource, s.totalMs, s.source]), [
        ['Garage', 3, { resource: 'Garage', path: 'client/Main.lua', line: 12 }],
        ['Doors', 0.8, { resource: 'Library', path: 'doors.lua', line: 7 }],
        ['Garage', 0.3, { resource: 'Garage', path: 'lib/doors.lua', line: 60 }],
    ]);
    assert.equal(capture.frames[1].samples.length, 0);
    assert.equal(capture.samples[0].msPerFrame, 1.5);
    assert.ok(capture.warnings.some(w => w.includes('frame')));
    assert.ok(capture.warnings.some(w => w.includes('scope')));
}

function variationAndOverlap(): void {
    const label = 'thread_now scripts/client.lua[22..30]';
    const events = [
        marker('BeginFrame', 1000), marker('DrawFrame', 5000), marker('BeginFrame', 6000), marker('ActivateLayerTree', 8000),
        complete('tick (A)', 500, 10_000), complete('tick (A)', 900, 9200),
        complete(label, 1500, 7000), complete(label, 2000, 5500),
        complete('tick (B)', 3000, 1000), complete('ref call [@A/shared.lua[18..25]]', 3200, 500),
        complete('tick (A)', 5200, 100), // idle gap between ticks
        complete('tick (unused)', 12000, 200), // outside recording
        { ...complete('tick (chrome)', 1000, 1500), pid: 44 },
        { ...complete('tick (foreign category)', 1000, 1500), cat: 'devtools.timeline' },
        complete('an arbitrary annotation (fake resource)', 1000, 1500),
        scope('tick (zero)', 'B', 7700), { pid: 1, tid: 2, ph: 'E', ts: 7700 },
    ];
    const capture = parseProfilerCapture('\uFEFF' + JSON.stringify(events));
    assert.deepEqual(capture, parseProfilerCapture(JSON.stringify({ traceEvents: events, displayTimeUnit: 'ns' })));
    assert.deepEqual(capture.frames.map(f => f.resources.map(r => [r.name, r.totalMs])), [[['A', 3], ['B', 1]], [['A', 2], ['zero', 0]]]);
    assert.deepEqual(capture.frames.map(f => [f.samples[0].name, f.samples[0].totalMs, f.samples[0].count]), [[label, 3.5, 2], [label, 2, 2]]);
    assert.deepEqual(capture.samples[0], { resource: 'A', name: label, source: { resource: 'A', path: 'scripts/client.lua', line: 22 },
        count: 2, totalMs: 5.5, msPerFrame: 2.75 });
    assert.deepEqual(capture.samples[1].source, { resource: 'A', path: 'shared.lua', line: 18 });
    assert.equal(capture.samples[1].resource, 'B');
    assert.deepEqual(capture.warnings, []);
}

function partialAndSourceLabels(): void {
    const unresolved = [
        'thread .../long.lua[1..3]', 'thread @mod/../private.lua[1..3]',
        'thread @mod/C:/private.lua[1..3]', 'thread citizen:/scripting/lua/scheduler.lua[1..2]',
        'thread @mod/main.lua[0..4]', 'thread @mod/main.lua[5..4]', 'thread @mod/main.lua[-1..4]',
        'thread @mod/main.lua[2147483648..2147483649]', 'thread @mod/main.lua[1..3]]',
        'ref call [@mod/main.lua[1..7]', 'event link [https://example.test/a.lua[1..2]]',
        'thread custom worker', 'thread /usr/lib/module.lua[29..30]', 'thread @mod/a%2Fb.lua[1..2]',
    ];
    const capture = parse([
        marker('DrawFrame', 200), marker('BeginFrame', 500), marker('BeginFrame', 1000), marker('DrawFrame', 9000),
        complete('tick (mod)', 1400, 6500), ...unresolved.map((name, i) => complete(name, 1500 + i * 10, 10)),
        complete('thread @Other Res/with space.lua[17..20]', 2000, 100),
        complete('tick (x)', 2000, -5), scope('tick (lost)', 'B', 8000), scope('different (junk)', 'E', 8200),
        scope('tick (unfinished)', 'B', 8500), null, false, { ph: 'X', dur: '10' },
    ]);
    for (const name of unresolved) {
        const row = capture.samples.find(s => s.name === name);
        assert.ok(row, name);
        assert.equal(row.source, undefined, name);
    }
    assert.deepEqual(capture.samples[0].source, { resource: 'Other Res', path: 'with space.lua', line: 17 });
    assert.deepEqual(capture.resources.map(r => r.name), ['mod']);
    assert.deepEqual(capture.frames.map(f => f.durationMs), [8]);
    assert.ok(capture.warnings.length > 0);
}

function tiedTimestamps(): void {
    const capture = parse([
        marker('BeginFrame', 0),
        scope('thread outside', 'B', 100), scope('thread outside', 'E', 100),
        scope('tick (outer)', 'B', 100), scope('event:call (inner)', 'B', 100),
        scope('thread inner', 'B', 200), scope('thread inner', 'E', 200),
        scope('event:call (inner)', 'E', 200),
        scope('thread outer', 'B', 200), scope('thread outer', 'E', 200),
        scope('tick (outer)', 'E', 200), marker('DrawFrame', 1000),
    ]);
    assert.deepEqual(capture.resources.map(r => [r.name, r.totalMs]), [['inner', 0.1], ['outer', 0]]);
    assert.deepEqual(capture.samples.map(s => [s.resource, s.name, s.totalMs]), [
        ['inner', 'thread inner', 0], ['outer', 'thread outer', 0],
    ]);
}

function normalizedComparison(): void {
    function recording(frameCount: number, stable: number, only: string, extra: number) {
        const events: unknown[] = [];
        for (let i = 0; i < frameCount; i++) {
            const start = i * 10000;
            events.push(marker('BeginFrame', start), complete('tick (same)', start, stable),
                complete(`tick (${only})`, start + 3000, extra), marker('DrawFrame', start + 9000));
        }
        return parse(events);
    }
    const before = recording(2, 1000, 'old', 2000), after = recording(5, 1000, 'new', 3000);
    assert.deepEqual(compareProfilerCaptures(before, after), [
        { name: 'new', beforeMsPerFrame: 0, afterMsPerFrame: 3, deltaMsPerFrame: 3 },
        { name: 'old', beforeMsPerFrame: 2, afterMsPerFrame: 0, deltaMsPerFrame: -2 },
        { name: 'same', beforeMsPerFrame: 1, afterMsPerFrame: 1, deltaMsPerFrame: 0 },
    ]);
    assert.equal(compareProfilerCaptures(recording(11, 701, 'old', 100), recording(99, 701, 'old', 100))
        .find(change => change.name === 'same')?.deltaMsPerFrame, 0);
}

function malformedAndLimits(): void {
    assert.throws(() => parseProfilerCapture('{'), /invalid JSON/);
    for (const value of ['{}', 'null', '{"traceEvents":{}}', '{"ticks":[],"events":[]}']) {
        assert.throws(() => parseProfilerCapture(value), /traceEvents/);
    }
    assert.throws(() => parse([scope('tick (res)', 'B', 2), scope('tick (res)', 'E', 12)]), /complete FiveM profiler frames/);
    assert.throws(() => parse([marker('BeginFrame', 5), marker('DrawFrame', 3)]), /complete FiveM profiler frames/);
    const chromeFrames = [marker('BeginFrame', 5), marker('DrawFrame', 200)];
    assert.throws(() => parse(chromeFrames), /CitizenFX metadata/);
    const idle = parse([{ pid: 1, tid: 1, ts: 0, ph: 'I', name: 'TracingStartedInBrowser', cat: 'disabled-by-default-devtools.timeline',
        args: { data: { frames: [{ frame: 'FADE', name: 'CitizenFX', url: 'https://cfx.re/', processId: 1 }] } } }, ...chromeFrames]);
    assert.deepEqual(idle.frames[0].resources, []);
    assert.throws(() => parseProfilerCapture('é'.repeat(MAX_PROFILER_BYTES / 2 + 1)), /file limit/);
    assert.throws(() => parseProfilerCapture('[' + '0,'.repeat(250_000) + '0]'), /event limit/);
    assert.throws(() => parseProfilerCapture('['.repeat(65) + ']'.repeat(65)), /complexity limit/);
    assert.throws(() => parse(Array.from({ length: 1025 }, (_, i) => scope('work', 'B', i))), /nesting limit/);
    const manyFrames = Array.from({ length: 1000 }, (_, i) => [marker('BeginFrame', 2 * i), marker('DrawFrame', 2 * i + 1)]).flat();
    assert.throws(() => parse([...manyFrames, complete('tick (owner)', 0, 2000),
        ...Array.from({ length: 501 }, () => complete('thread worker', 0, 2000))]), /overlap limit/);
}

export function runProfilerCaptureTests(): void {
    frameAndResourceTimings();
    variationAndOverlap();
    partialAndSourceLabels();
    tiedTimestamps();
    normalizedComparison();
    malformedAndLimits();
}
