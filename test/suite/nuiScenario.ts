import * as assert from 'node:assert/strict';
import {
    assertNuiScenarioCallback, MAX_NUI_SCENARIO_BYTES, MAX_NUI_SCENARIO_STEPS, parseNuiScenario, runNuiScenario,
    type NuiScenarioCallback, type NuiScenarioDriver,
} from '../../src/nuiScenario';

const resource = 'inventory-ui';
function scenarioJson(steps: unknown[], extra: Record<string, unknown> = {}): string {
    return JSON.stringify({ version: 1, resource, name: 'Restore the inventory slot', steps, ...extra });
}
const send = { type: 'sendMessage', message: { action: 'open', on: true } };
const click = { type: 'click', selector: '[data-testid="move-item"]' };
const delay = { type: 'delay', ms: 1 };
const expectMove = { type: 'expectCallback', name: 'move', request: { from: 2, to: 4 }, response: null, timeoutMs: 100 };
const moved: NuiScenarioCallback = { name: 'move', request: '{"to":4,"from":2}', response: 'null' };

function testFormat(): void {
    const steps = [{ type: 'setMocks', mocks: { move: null } }, send, click, delay, expectMove];
    const text = scenarioJson(steps, { $schema: './scenario.schema.json' });
    const scenario = parseNuiScenario('\uFEFF' + text, resource);
    assert.deepEqual(scenario, JSON.parse(text));
    assert.deepEqual(parseNuiScenario(JSON.stringify(scenario)), scenario);
    assert.throws(() => parseNuiScenario(text, 'another-resource'), /belongs to resource "inventory-ui"/);
    assert.throws(() => parseNuiScenario('{'), /Invalid scenario JSON/);
    for (const [extra, expected] of [
        [{ version: 2 }, /version 1/], [{ name: ' \t' }, /Scenario name/], [{ name: 'a'.repeat(81) }, /Scenario name/],
        [{ resource: '../inventory' }, /folder name/], [{ $schema: {} }, /must be a string/], [{ title: 'unused' }, /Unknown property "title"/],
    ] as const) {
        assert.throws(() => parseNuiScenario(scenarioJson(steps, extra)), expected);
    }
    for (const [step, expected] of [
        [null, /object/], [{ type: 'run' }, /Step type/], [{ type: 'sendMessage' }, /Missing message/],
        [{ type: 'setMocks', mocks: [] }, /mocks/], [{ type: 'setMocks', mocks: { '': 1 } }, /callback names/],
        [{ type: 'setMocks', mocks: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [i, true])) }, /at most 100/],
        [{ type: 'click', selector: '  ' }, /selector/], [{ type: 'click', selector: 'x'.repeat(513) }, /selector/],
        [{ ...expectMove, name: 'bad\nname' }, /Callback name/], [{ ...expectMove, paylod: {} }, /Unknown property "paylod"/],
        [{ ...expectMove, timeoutMs: 0 }, /timeoutMs/], [{ ...expectMove, timeoutMs: 30001 }, /timeoutMs/],
        [{ ...delay, ms: -1 }, /ms/], [{ ...delay, ms: 0.1 }, /whole number/],
    ] as const) {
        const invalid = () => parseNuiScenario(scenarioJson([send, step]));
        assert.throws(invalid, /Step 2:/);
        assert.throws(invalid, expected);
    }
    assert.throws(() => parseNuiScenario(scenarioJson([])), /1–100 steps/);
    assert.equal(parseNuiScenario(scenarioJson(Array(MAX_NUI_SCENARIO_STEPS).fill(send))).steps.length, MAX_NUI_SCENARIO_STEPS);
    assert.throws(() => parseNuiScenario(scenarioJson(Array(MAX_NUI_SCENARIO_STEPS + 1).fill(send))), /1–100 steps/);
    assert.throws(() => parseNuiScenario(scenarioJson([...Array(4).fill({ type: 'delay', ms: 30_000 }), expectMove])), /Step 5: Combined/);
    assert.throws(() => parseNuiScenario(scenarioJson([{ ...send, message: 'é'.repeat(32768) }])), /Step 1: message exceeds 64 KiB/);
    assert.throws(() => parseNuiScenario(scenarioJson([{ ...send, message: 'é'.repeat(MAX_NUI_SCENARIO_BYTES / 2) }])), /256 KiB/);
    assert.throws(() => parseNuiScenario(scenarioJson([{ ...send, message: Array(10000).fill(null) }])), /10000 values/);
    const token = '"placeholder"';
    const simple = scenarioJson([{ ...send, message: 'placeholder' }]);
    assert.throws(() => parseNuiScenario(simple.replace(token, '['.repeat(8000) + '0' + ']'.repeat(8000))), /64 levels/);
    assert.throws(() => parseNuiScenario(simple.replace(token, '1e500')), /out-of-range number/);
    const reserved = parseNuiScenario(simple.replace(token, '{"__proto__":{"custom":true},"constructor":null}'));
    assert.ok(reserved.steps[0].type === 'sendMessage');
    assert.ok(Object.hasOwn(reserved.steps[0].message as object, '__proto__'));
    assert.ok(!Object.hasOwn(Object.prototype, 'custom'));
}

function testAssertions(): void {
    const expectation = parseNuiScenario(scenarioJson([expectMove])).steps[0];
    assert.ok(expectation.type === 'expectCallback');
    assert.doesNotThrow(() => assertNuiScenarioCallback(expectation, moved));
    assert.throws(() => assertNuiScenarioCallback(expectation, { ...moved, name: 'undo' }), /Expected callback "move"/);
    assert.throws(() => assertNuiScenarioCallback(expectation, { ...moved, request: '{"from":2,"to":4,"extra":1}' }), /request mismatch/);
    assert.throws(() => assertNuiScenarioCallback(expectation, { ...moved, response: '{}' }), /response mismatch/);
    assert.throws(() => assertNuiScenarioCallback(expectation, { ...moved, response: 'incomplete' }), /response is not valid/);
    assert.throws(() => assertNuiScenarioCallback(expectation, { ...moved, responseTruncated: true }), /response was truncated/);
    assert.doesNotThrow(() => assertNuiScenarioCallback({ type: 'expectCallback', name: 'move' }, { ...moved, request: '', response: '' }));
    assert.throws(() => assertNuiScenarioCallback({ type: 'expectCallback', name: 'move', request: [1, 2] }, { ...moved, request: '[2,1]' }), /request mismatch/);
    assert.throws(() => assertNuiScenarioCallback({ type: 'expectCallback', name: 'move', request: { constructor: null } }, { ...moved, request: '{"other":null}' }), /request mismatch/);
}

function fixture(execute?: (step: Parameters<NuiScenarioDriver['execute']>[0], signal: AbortSignal) => Promise<void>) {
    let listener: ((event: NuiScenarioCallback) => void) | undefined;
    const indexes: number[] = [];
    const actions: string[] = [];
    const driver: NuiScenarioDriver = {
        subscribeCallbacks(callback) {
            assert.equal(listener, undefined);
            listener = callback;
            return () => { listener = undefined; };
        },
        async execute(step, signal) {
            assert.ok(listener, 'subscribe before triggering an action');
            actions.push(step.type);
            await execute?.(step, signal);
        },
        onStep(index) { indexes.push(index); },
    };
    return { driver, indexes, actions, emit: (event: NuiScenarioCallback) => listener?.(event), subscribed: () => !!listener };
}

async function testReplay(): Promise<void> {
    const early = fixture(async (step) => {
        if (step.type === 'click') {
            early.emit({ ...moved, name: 'irrelevant' });
            const first = { ...moved };
            early.emit(first);
            first.request = 'null'; // The assertion must use the value observed before the action acknowledgment.
            early.emit({ ...moved, request: '"second"' });
        }
    });
    await runNuiScenario(parseNuiScenario(scenarioJson([
        { type: 'setMocks', mocks: { move: null } }, send, click, delay, expectMove,
        { ...expectMove, request: 'second' },
    ])), early.driver);
    assert.deepEqual(early.actions, ['setMocks', 'sendMessage', 'click']);
    assert.deepEqual(early.indexes, [0, 1, 2, 3, 4, 5]);
    assert.ok(!early.subscribed());

    const live = fixture();
    const awaiting = runNuiScenario(parseNuiScenario(scenarioJson([expectMove])), live.driver);
    assert.ok(live.subscribed());
    live.emit({ ...moved, name: 'unexpected' });
    live.emit(moved);
    await awaiting;
    assert.ok(!live.subscribed());

    const outOfOrder = fixture(async () => {
        outOfOrder.emit({ ...moved, name: 'second' });
        outOfOrder.emit({ ...moved, name: 'first' });
    });
    await assert.rejects(runNuiScenario(parseNuiScenario(scenarioJson([send,
        { type: 'expectCallback', name: 'first', timeoutMs: 10 },
        { type: 'expectCallback', name: 'second', timeoutMs: 10 },
    ])), outOfOrder.driver), /step 3 \(expectCallback\): Timed out.*"second"/);
    assert.ok(!outOfOrder.subscribed());

    const mismatch = fixture(async () => { mismatch.emit({ ...moved, request: 'false' }); mismatch.emit(moved); });
    await assert.rejects(runNuiScenario(parseNuiScenario(scenarioJson([click, expectMove, send])), mismatch.driver), /step 2 \(expectCallback\): Callback "move" request mismatch/);
    assert.deepEqual(mismatch.actions, ['click']);
    assert.ok(!mismatch.subscribed());

    const oversized = fixture(async () => { oversized.emit({ ...moved, request: 'é'.repeat(32769) }); });
    await assert.rejects(runNuiScenario(parseNuiScenario(scenarioJson([send, expectMove])), oversized.driver), /request was truncated/);
    await runNuiScenario(parseNuiScenario(scenarioJson([send, { type: 'expectCallback', name: 'move', response: null }])), oversized.driver);
    assert.ok(!oversized.subscribed());

    const burst = fixture(async () => { for (let i = 0; i < 101; i++) { burst.emit(moved); } });
    await assert.rejects(runNuiScenario(parseNuiScenario(scenarioJson([send, expectMove])), burst.driver), /100 pending callbacks/);
    assert.ok(!burst.subscribed());

    const rejected = fixture(async () => { throw new Error('Selector matched 2 elements.'); });
    await assert.rejects(runNuiScenario(parseNuiScenario(scenarioJson([click, send])), rejected.driver), /step 1 \(click\): Selector matched 2/);
    assert.deepEqual(rejected.actions, ['click']);
    assert.ok(!rejected.subscribed());
}

async function testCancellation(): Promise<void> {
    const control = new AbortController();
    const steps = parseNuiScenario(scenarioJson([send, click]));
    let localSignal: AbortSignal | undefined;
    let finish!: () => void;
    const stuck = fixture(async (_step, signal) => {
        localSignal = signal;
        await new Promise<void>((resolve) => { finish = resolve; });
    });
    const replay = runNuiScenario(steps, stuck.driver, control.signal);
    control.abort();
    await assert.rejects(replay, /step 1 \(sendMessage\): Scenario replay cancelled/);
    assert.ok(localSignal?.aborted);
    assert.ok(!stuck.subscribed());
    finish();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(stuck.actions, ['sendMessage']);
    await assert.rejects(runNuiScenario(steps, stuck.driver, control.signal), /cancelled/);
    assert.ok(!stuck.subscribed());

    for (const step of [{ ...delay, ms: 30_000 }, { ...expectMove, timeoutMs: 30_000 }]) {
        const abort = new AbortController();
        const waiting = fixture();
        const run = runNuiScenario(parseNuiScenario(scenarioJson([step, send])), waiting.driver, abort.signal);
        abort.abort();
        await assert.rejects(run, /Scenario replay cancelled/);
        assert.ok(!waiting.subscribed());
        assert.deepEqual(waiting.actions, []);
    }
}

export async function runNuiScenarioTests(): Promise<void> {
    testFormat();
    testAssertions();
    await testReplay();
    await testCancellation();
}
