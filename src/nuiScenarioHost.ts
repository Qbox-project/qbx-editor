import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { MAX_NUI_SCENARIO_BYTES, parseNuiScenario, runNuiScenario } from './nuiScenario';
import type { NuiScenario, NuiScenarioAction, NuiScenarioCallback } from './nuiScenario';
import type { NuiMessage, NuiReplayProgress } from './nuiTypes';

const extension = '.nui-scenario.json';
function scenarioPath(uri: vscode.Uri): string {
    if (uri.scheme !== 'file' || uri.authority || uri.query || uri.fragment || !uri.fsPath.toLowerCase().endsWith(extension)) {
        throw new Error('Choose a local *.nui-scenario.json file.');
    }
    return uri.fsPath;
}

export async function readNuiScenarioFile(uri: vscode.Uri, resourceName: string): Promise<NuiScenario> {
    const handle = await fs.open(scenarioPath(uri), constants.O_RDONLY | constants.O_NONBLOCK);
    try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > MAX_NUI_SCENARIO_BYTES) { throw new Error('Choose a scenario file of at most 256 KiB.'); }
        const buffer = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < buffer.length) {
            const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
            if (!bytesRead) { break; }
            length += bytesRead;
        }
        if (length !== stat.size) { throw new Error('The scenario changed while opening. Open it again.'); }
        return parseNuiScenario(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length)), resourceName);
    } finally { await handle.close(); }
}

export async function writeNuiScenarioFile(uri: vscode.Uri, scenario: NuiScenario): Promise<void> {
    const filename = scenarioPath(uri);
    const pretty = JSON.stringify(scenario, null, 2) + '\n';
    const text = Buffer.byteLength(pretty) <= MAX_NUI_SCENARIO_BYTES ? pretty : JSON.stringify(scenario);
    parseNuiScenario(text, scenario.resource);
    await vscode.workspace.fs.writeFile(vscode.Uri.file(filename), Buffer.from(text));
}

/** Bridges a single runner to its newly loaded frame. Each action waits for that frame's acknowledgement. */
export class NuiPreviewReplay {
    private readonly abort = new AbortController();
    private nextId = 0;
    private pending?: { id: number; finish: (error?: string) => void };
    private listener?: (callback: NuiScenarioCallback) => void;
    private markReady?: () => void;
    private readonly startupNames = new Set<string>();
    private readonly startupCallbacks: NuiScenarioCallback[] = [];
    private failed = false;

    constructor(readonly scenario: NuiScenario, private readonly token: string,
        private readonly send: (message: Extract<NuiMessage, { type: 'scenarioStep' }>) => void,
        private readonly report: (progress: NuiReplayProgress) => void) {
        for (const step of scenario.steps) {
            if (step.type === 'sendMessage' || step.type === 'click') { break; }
            if (step.type === 'expectCallback') { this.startupNames.add(step.name); }
        }
    }

    ready(): void { this.markReady?.(); }
    callback(value: NuiScenarioCallback): void {
        if (this.listener) { this.listener(value); }
        else if (!this.abort.signal.aborted && this.startupNames.has(value.name)) {
            if (this.startupCallbacks.length >= 100) { this.fail('More than 100 pending callbacks arrived during startup.'); }
            else { this.startupCallbacks.push(value); }
        }
    }
    acknowledge(id: number, error?: string): void { if (this.pending?.id === id) { this.pending.finish(error); } }
    cancel(reason: string): void { this.abort.abort(new Error(reason)); }
    fail(reason: string): void {
        if (!this.abort.signal.aborted) { this.failed = true; this.abort.abort(new Error(reason)); }
    }

    private waitForFrame(): Promise<void> {
        const signal = this.abort.signal;
        return new Promise((resolve, reject) => {
            const finish = (error?: Error): void => {
                clearTimeout(timer);
                signal.removeEventListener('abort', aborted);
                this.markReady = undefined;
                if (error) { reject(error); } else { resolve(); }
            };
            const aborted = () => finish(signal.reason as Error);
            const timer = setTimeout(() => finish(new Error('The preview bridge did not become ready within 10 seconds.')), 10_000);
            this.markReady = () => finish();
            signal.addEventListener('abort', aborted, { once: true });
            if (signal.aborted) { aborted(); }
        });
    }

    private execute(step: NuiScenarioAction, signal: AbortSignal): Promise<void> {
        const id = ++this.nextId;
        return new Promise((resolve, reject) => {
            const finish = (error?: string): void => {
                signal.removeEventListener('abort', aborted);
                this.pending = undefined;
                if (error !== undefined) { reject(new Error(error)); } else { resolve(); }
            };
            const aborted = () => finish('Replay stopped while waiting for the preview.');
            this.pending = { id, finish };
            signal.addEventListener('abort', aborted, { once: true });
            if (signal.aborted) { aborted(); return; }
            this.send({ type: 'scenarioStep', token: this.token, id, step });
        });
    }

    async run(): Promise<void> {
        const { scenario, token } = this;
        const signal = this.abort.signal;
        const report = (state: NuiReplayProgress['state'], message: string): void =>
            this.report({ type: 'scenarioProgress', token, state, message });
        try {
            report('running', `Preparing a fresh preview for “${scenario.name}”…`);
            await this.waitForFrame();
            await runNuiScenario(scenario, {
                execute: (step, actionSignal) => this.execute(step, actionSignal),
                subscribeCallbacks: (listener) => {
                    this.listener = listener;
                    this.startupCallbacks.forEach(listener);
                    this.startupCallbacks.length = 0;
                    this.startupNames.clear();
                    return () => { this.listener = undefined; };
                },
                onStep: (index, step) => {
                    const detail = step.type === 'expectCallback' ? `Expect callback “${step.name}”`
                        : step.type === 'click' ? `Click ${step.selector}`
                        : step.type === 'delay' ? `Wait ${step.ms} ms`
                        : step.type === 'sendMessage' ? 'Send message' : 'Set mock responses';
                    report('running', `Step ${index + 1} of ${scenario.steps.length} · ${detail}`);
                },
            }, signal);
            report('passed', `Passed “${scenario.name}” · ${scenario.steps.length} steps.`);
        } catch (error) {
            const cause: unknown = signal.aborted ? signal.reason : error;
            const detail = cause instanceof Error ? cause.message : String(cause);
            const cancelled = signal.aborted && !this.failed;
            report(cancelled ? 'cancelled' : 'failed', `${cancelled ? 'Cancelled' : 'Failed'} “${scenario.name}” · ${detail}`);
        } finally {
            this.pending?.finish('Replay finished.');
            this.listener = undefined;
        }
    }
}
