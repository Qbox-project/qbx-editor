import { MAX_NUI_JSON_BYTES } from './nuiPresets';

export const MAX_NUI_SCENARIO_BYTES = 256 * 1024;
export const MAX_NUI_SCENARIO_STEPS = 100;
export const DEFAULT_NUI_CALLBACK_TIMEOUT_MS = 3000;
const MAX_STEP_WAIT_MS = 30_000;
const MAX_REPLAY_MS = 120_000;
const ACK_TIMEOUT_MS = 5000;
const MAX_BUFFERED_CALLBACKS = 100;

export type JsonValue = null | boolean | number | string | JsonValue[] | { [name: string]: JsonValue };
export type NuiScenarioAction =
    | { type: 'sendMessage'; message: JsonValue }
    | { type: 'setMocks'; mocks: { [name: string]: JsonValue } }
    | { type: 'click'; selector: string };
export interface NuiCallbackExpectation {
    type: 'expectCallback';
    name: string;
    request?: JsonValue;
    response?: JsonValue;
    timeoutMs?: number;
}
export type NuiScenarioStep = NuiScenarioAction | NuiCallbackExpectation | { type: 'delay'; ms: number };
export interface NuiScenario {
    $schema?: string;
    version: 1;
    resource: string;
    name: string;
    steps: NuiScenarioStep[];
}
export interface NuiScenarioCallback {
    name: string;
    request: string;
    response: string;
    requestTruncated?: boolean;
    responseTruncated?: boolean;
}
export interface NuiScenarioDriver {
    execute(step: NuiScenarioAction, signal: AbortSignal): Promise<void>;
    subscribeCallbacks(listener: (event: NuiScenarioCallback) => void): () => void;
    onStep?(index: number, step: NuiScenarioStep): void;
}

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkKeys(object: Record<string, unknown>, allowed: string[]): void {
    const extra = Object.keys(object).find((key) => !allowed.includes(key));
    if (extra !== undefined) { throw new Error(`Unknown property ${JSON.stringify(extra.slice(0, 80))}.`); }
}

function printable(value: unknown, max: number): value is string {
    return typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
}

function milliseconds(value: unknown, min: number, field: string): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > MAX_STEP_WAIT_MS) {
        throw new Error(`${field} must be a whole number between ${min} and ${MAX_STEP_WAIT_MS}.`);
    }
    return value;
}

// Called only on JSON.parse output. Bound recursion before serialization or comparison.
function jsonField(value: unknown, field: string): JsonValue {
    if (value === undefined) { throw new Error(`Missing ${field}.`); }
    let nodes = 0;
    function check(item: unknown, depth: number): void {
        if (++nodes > 10000 || depth > 64) { throw new Error(`${field} exceeds 10000 values or 64 levels of nesting.`); }
        if (typeof item === 'number' && !Number.isFinite(item)) { throw new Error(`${field} contains an out-of-range number.`); }
        if (item !== null && typeof item === 'object') {
            for (const child of Object.values(item)) { check(child, depth + 1); }
        }
    }
    check(value, 0);
    if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_NUI_JSON_BYTES) { throw new Error(`${field} exceeds 64 KiB.`); }
    return value as JsonValue;
}

function parseStep(value: unknown): NuiScenarioStep {
    if (!record(value)) { throw new Error('Each step must be an object.'); }
    switch (value.type) {
        case 'sendMessage':
            checkKeys(value, ['type', 'message']);
            return { type: value.type, message: jsonField(value.message, 'message') };
        case 'setMocks':
            checkKeys(value, ['type', 'mocks']);
            if (!record(value.mocks) || Object.keys(value.mocks).length > 100
                || Object.keys(value.mocks).some((name) => !printable(name, 256))) {
                throw new Error('mocks must be an object with at most 100 callback names of 1–256 printable characters.');
            }
            return { type: value.type, mocks: jsonField(value.mocks, 'mocks') as Record<string, JsonValue> };
        case 'click':
            checkKeys(value, ['type', 'selector']);
            if (!printable(value.selector, 512) || !value.selector.trim()) { throw new Error('selector must contain 1–512 printable characters.'); }
            return { type: value.type, selector: value.selector };
        case 'expectCallback': {
            checkKeys(value, ['type', 'name', 'request', 'response', 'timeoutMs']);
            if (!printable(value.name, 256)) { throw new Error('Callback name must contain 1–256 printable characters.'); }
            const step: NuiCallbackExpectation = { type: value.type, name: value.name };
            if (Object.hasOwn(value, 'request')) { step.request = jsonField(value.request, 'request'); }
            if (Object.hasOwn(value, 'response')) { step.response = jsonField(value.response, 'response'); }
            if (Object.hasOwn(value, 'timeoutMs')) { step.timeoutMs = milliseconds(value.timeoutMs, 1, 'timeoutMs'); }
            return step;
        }
        case 'delay':
            checkKeys(value, ['type', 'ms']);
            return { type: value.type, ms: milliseconds(value.ms, 0, 'ms') };
        default:
            throw new Error('Step type must be sendMessage, setMocks, click, expectCallback or delay.');
    }
}

function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

/** Parse a portable team file. The caller supplies the name of the selected resource on load. */
export function parseNuiScenario(text: string, expectedResource?: string): NuiScenario {
    if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > MAX_NUI_SCENARIO_BYTES) { throw new Error('Scenario files are limited to 256 KiB.'); }
    let value: unknown;
    try { value = JSON.parse(text.replace(/^\uFEFF/, '')); }
    catch (error) { throw new Error(`Invalid scenario JSON. ${errorText(error)}`); }
    if (!record(value) || value.version !== 1) { throw new Error('Expected a NUI scenario object with version 1.'); }
    checkKeys(value, ['$schema', 'version', 'resource', 'name', 'steps']);
    if (typeof value.resource !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(value.resource)) {
        throw new Error('resource must be a resource folder name of 1–128 letters, digits, underscores, dots or hyphens.');
    }
    if (expectedResource !== undefined && expectedResource !== value.resource) {
        throw new Error(`Scenario belongs to resource "${value.resource}". The selected resource is "${expectedResource}".`);
    }
    if (!printable(value.name, 80) || !value.name.trim()) { throw new Error('Scenario name must contain 1–80 printable characters.'); }
    if (!Array.isArray(value.steps) || !value.steps.length || value.steps.length > MAX_NUI_SCENARIO_STEPS) {
        throw new Error(`Scenario needs 1–${MAX_NUI_SCENARIO_STEPS} steps.`);
    }
    let totalWait = 0;
    const steps = value.steps.map((raw: unknown, index: number) => {
        try {
            const step = parseStep(raw);
            if (step.type === 'delay') { totalWait += step.ms; }
            if (step.type === 'expectCallback') { totalWait += step.timeoutMs ?? DEFAULT_NUI_CALLBACK_TIMEOUT_MS; }
            if (totalWait > MAX_REPLAY_MS) { throw new Error('Combined delays and callback timeouts exceed 120 seconds.'); }
            return step;
        } catch (error) { throw new Error(`Step ${index + 1}: ${errorText(error)}`); }
    });
    const result: NuiScenario = { version: 1, resource: value.resource, name: value.name, steps };
    if (Object.hasOwn(value, '$schema')) {
        if (typeof value.$schema !== 'string') { throw new Error('$schema must be a string.'); }
        result.$schema = value.$schema;
    }
    return result;
}

function equalJson(left: JsonValue, right: JsonValue): boolean {
    if (left === right) { return true; }
    if (Array.isArray(left)) {
        return Array.isArray(right) && left.length === right.length && left.every((item, index) => equalJson(item, right[index]));
    }
    if (!record(left) || !record(right)) { return false; }
    const keys = Object.keys(left);
    return keys.length === Object.keys(right).length && keys.every((key) => Object.hasOwn(right, key) && equalJson(left[key], right[key]));
}

/** Assert the observed body, distinguishing an omitted check from an explicit JSON null. */
export function assertNuiScenarioCallback(step: NuiCallbackExpectation, event: NuiScenarioCallback): void {
    if (event.name !== step.name) { throw new Error(`Expected callback "${step.name}", received "${event.name}".`); }
    for (const field of ['request', 'response'] as const) {
        const expected = step[field];
        if (expected === undefined) { continue; }
        if (event[`${field}Truncated` as const]) { throw new Error(`Callback "${step.name}" ${field} was truncated in the preview.`); }
        let actual: JsonValue;
        try {
            if (typeof event[field] !== 'string' || Buffer.byteLength(event[field], 'utf8') > MAX_NUI_JSON_BYTES) { throw new Error('Body exceeds 64 KiB.'); }
            actual = jsonField(JSON.parse(event[field]), field);
        } catch (error) { throw new Error(`Callback "${step.name}" ${field} is not valid bounded JSON. ${errorText(error)}`); }
        if (!equalJson(expected, actual)) {
            throw new Error(`Callback "${step.name}" ${field} mismatch. Expected ${JSON.stringify(expected).slice(0, 240)}, received ${JSON.stringify(actual).slice(0, 240)}.`);
        }
    }
}

function captureCallback(event: NuiScenarioCallback): NuiScenarioCallback {
    const captured: NuiScenarioCallback = {
        name: event.name, request: event.request, response: event.response,
        requestTruncated: event.requestTruncated, responseTruncated: event.responseTruncated,
    };
    for (const field of ['request', 'response'] as const) {
        if (captured[field].length > MAX_NUI_JSON_BYTES || Buffer.byteLength(captured[field], 'utf8') > MAX_NUI_JSON_BYTES) {
            captured[field] = '';
            captured[`${field}Truncated` as const] = true;
        }
    }
    return captured;
}

/** Replay a parsed scenario. Each expectation consumes callbacks through the first matching name, in arrival order. */
export async function runNuiScenario(scenario: NuiScenario, driver: NuiScenarioDriver, signal?: AbortSignal): Promise<void> {
    const controller = new AbortController();
    const cancel = () => controller.abort(new Error('Scenario replay cancelled.'));
    if (signal?.aborted) { throw new Error('Scenario replay cancelled.'); }
    signal?.addEventListener('abort', cancel, { once: true });

    const buffer: NuiScenarioCallback[] = [];
    const names = scenario.steps.filter((step): step is NuiCallbackExpectation => step.type === 'expectCallback').map((step) => step.name);
    let waiting: { name: string; resolve: (event: NuiScenarioCallback) => void } | undefined;
    const observe = (event: NuiScenarioCallback): void => {
        if (controller.signal.aborted) { return; }
        if (waiting) {
            if (event.name === waiting.name) {
                waiting.resolve(captureCallback(event));
                waiting = undefined;
            }
        } else if (names.includes(event.name)) {
            if (buffer.length === MAX_BUFFERED_CALLBACKS) { controller.abort(new Error('More than 100 pending callbacks arrived during replay.')); }
            else { buffer.push(captureCallback(event)); }
        }
    };
    const nextCallback = (name: string): Promise<NuiScenarioCallback> => {
        names.shift();
        const index = buffer.findIndex((event) => event.name === name);
        if (index >= 0) { return Promise.resolve(buffer.splice(0, index + 1)[index]); }
        buffer.length = 0;
        return new Promise((resolve) => { waiting = { name, resolve }; });
    };

    // Always settle the race, even if a disposed preview never acknowledges an action.
    const stopped = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
    const deadline = setTimeout(() => controller.abort(new Error('Scenario exceeded 120 seconds.')), MAX_REPLAY_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe: (() => void) | undefined;
    let index = 0;
    async function replay(): Promise<void> {
        unsubscribe = driver.subscribeCallbacks(observe);
        for (const step of scenario.steps) {
            controller.signal.throwIfAborted();
            driver.onStep?.(index, step);
            controller.signal.throwIfAborted();
            if (step.type === 'delay') {
                await Promise.race([stopped, new Promise<void>((resolve) => { timer = setTimeout(resolve, step.ms); })]);
            } else if (step.type === 'expectCallback') {
                const ms = step.timeoutMs ?? DEFAULT_NUI_CALLBACK_TIMEOUT_MS;
                timer = setTimeout(() => controller.abort(new Error(`Timed out after ${ms} ms waiting for callback "${step.name}".`)), ms);
                assertNuiScenarioCallback(step, await Promise.race([stopped, nextCallback(step.name)]));
            } else {
                timer = setTimeout(() => controller.abort(new Error(`The preview did not acknowledge ${step.type} within 5 seconds.`)), ACK_TIMEOUT_MS);
                await Promise.race([stopped, driver.execute(step, controller.signal)]);
            }
            controller.signal.throwIfAborted();
            clearTimeout(timer);
            index++;
        }
    }
    try {
        await Promise.race([stopped, replay()]);
    } catch (error) {
        if (!controller.signal.aborted) { controller.abort(error); }
        const step = scenario.steps[index];
        throw new Error(`Scenario "${scenario.name}", step ${index + 1} (${step?.type ?? 'setup'}): ${errorText(error)}`);
    } finally {
        clearTimeout(timer);
        clearTimeout(deadline);
        signal?.removeEventListener('abort', cancel);
        unsubscribe?.();
        waiting = undefined;
        buffer.length = 0;
    }
}
