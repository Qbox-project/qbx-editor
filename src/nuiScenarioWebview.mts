/// <reference lib="dom" />
import type { NuiAction, NuiMessage } from './nuiTypes.js';
import type { JsonValue, NuiCallbackExpectation, NuiScenario, NuiScenarioCallback, NuiScenarioStep } from './nuiScenario.js';

const maxBytes = 256 * 1024;
const encoder = new TextEncoder();
export interface ScenarioDraft { name: string; steps: string; $schema?: string }
type Hooks = {
    post: (message: NuiAction) => void;
    frame: (message: Record<string, unknown>) => void;
    persist: () => void;
    update: () => void;
    field: (kind: 'message' | 'mocks' | 'appliedMocks') => JsonValue;
    parseBody: (text: string) => JsonValue | undefined;
};
function control<T extends HTMLElement>(id: string): T { return document.getElementById('scenario-' + id) as T; }
function button(id: string): HTMLButtonElement { return control<HTMLButtonElement>(id); }
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export class ScenarioWorkbench {
    private readonly name = control<HTMLInputElement>('name');
    private readonly steps = control<HTMLTextAreaElement>('steps');
    private readonly kind = control<HTMLSelectElement>('kind');
    private readonly value = control<HTMLInputElement>('value');
    private ready = false;
    private resource = '';
    private token = '';
    private schema?: string;
    private recording = false;
    running = false;

    constructor(private readonly hooks: Hooks) {
        this.steps.maxLength = maxBytes;
        this.name.addEventListener('input', () => this.changed());
        this.steps.addEventListener('input', () => this.changed());
        this.kind.addEventListener('change', () => this.updateBuilder());
        button('add').addEventListener('click', () => this.edit(() => this.append(this.authoredStep())));
        button('record').addEventListener('click', () => this.edit(() => {
            if (this.recording) { this.stopRecording(); this.status('Recording stopped. Review the steps before saving or replaying.'); return; }
            this.append({ type: 'setMocks', mocks: this.hooks.field('appliedMocks') as Record<string, JsonValue> });
            this.recording = true;
            this.hooks.frame({ type: 'record', enabled: true });
            this.status('Recording messages, applied mocks, clicks and callback expectations.');
            this.refresh();
        }));
        for (const [id, type] of [['save', 'scenarioSave'], ['play', 'scenarioReplay']] as const) {
            button(id).addEventListener('click', () => this.edit(() => {
                const text = JSON.stringify(this.document(this.readSteps()));
                if (encoder.encode(text).length > maxBytes) { throw new Error('The scenario exceeds 256 KiB.'); }
                this.hooks.persist();
                this.hooks.post({ type, token: this.token, text });
            }));
        }
        button('cancel').addEventListener('click', () => this.hooks.post({ type: 'scenarioCancel', token: this.token }));
        button('open').addEventListener('click', () => this.hooks.post({ type: 'scenarioOpen', token: this.token }));
        this.updateBuilder();
        this.refresh();
    }

    private document(steps: NuiScenarioStep[]): NuiScenario {
        return { $schema: this.schema, version: 1, name: this.name.value.trim(), resource: this.resource, steps };
    }
    get draft(): ScenarioDraft { return { name: this.name.value, steps: this.steps.value, $schema: this.schema }; }
    attach(resource: string, token: string, draft?: ScenarioDraft, replay?: NuiScenario): void {
        this.resource = resource;
        this.token = token;
        this.ready = false;
        this.recording = false;
        this.running = !!replay;
        this.name.value = draft?.name ?? 'Interaction';
        this.schema = draft?.$schema;
        this.steps.value = draft?.steps ?? '[]';
        this.status('Record messages, clicks and callback activity, or add steps below.');
        if (replay) { this.load(replay); this.status(`Preparing a fresh preview for “${replay.name}”…`); }
        this.refresh();
    }
    frameReady(): void { this.ready = true; this.refresh(); }
    frameLost(): void {
        this.ready = false;
        if (this.recording) { this.stopRecording(); this.status('Recording stopped when the preview reloaded.'); }
        if (this.running) { this.hooks.post({ type: 'scenarioFrameLost', token: this.token }); }
        this.refresh();
    }
    host(message: NuiMessage): void {
        if (!('token' in message) || !this.token || message.token !== this.token) { return; }
        if (message.type === 'scenarioOpened') {
            this.load(message.scenario);
            this.status(`Opened “${message.scenario.name}”. Replay starts in a fresh preview.`);
            this.changed();
        } else if (message.type === 'scenarioProgress') {
            this.running = message.state === 'running';
            this.status(message.message, message.state);
            this.refresh();
            this.hooks.update();
        } else if (message.type === 'scenarioStep' && this.running && this.ready) {
            const step = message.step;
            const action = step.type === 'click' ? { type: 'click', selector: step.selector }
                : step.type === 'sendMessage' ? { type: 'message', data: step.message }
                : { type: 'configure', mocks: step.mocks };
            this.hooks.frame({ ...action, stepId: message.id });
        }
    }

    capture(step: NuiScenarioStep): void { if (this.recording) { this.edit(() => this.append(step)); } }
    captureClick(selector: unknown): void {
        if (!this.recording) { return; }
        if (typeof selector === 'string') { this.capture({ type: 'click', selector }); }
        else {
            this.stopRecording();
            this.status('Recording stopped at a click without a unique selector. Add a Click element step for this target and continue recording.', 'failed');
        }
    }
    callback(value: NuiScenarioCallback): void {
        if (this.running) { this.hooks.post({ type: 'scenarioCallback', token: this.token, callback: value }); }
        if (!this.recording) { return; }
        const step: NuiCallbackExpectation = { type: 'expectCallback', name: value.name };
        const omitted: string[] = [];
        for (const field of ['request', 'response'] as const) {
            if (!value[field]) { continue; }
            const parsed = value[field === 'request' ? 'requestTruncated' : 'responseTruncated'] ? undefined : this.hooks.parseBody(value[field]);
            if (parsed === undefined) { omitted.push(field); } else { step[field] = parsed; }
        }
        this.capture(step);
        if (this.recording && omitted.length) { this.status(`Recorded “${value.name}” without a ${omitted.join(' or ')} assertion. Only complete JSON bodies within the preview limits can be compared.`); }
    }
    overflow(): void {
        if (this.recording) {
            this.stopRecording();
            this.status('Recording stopped because preview activity exceeded 100 events per second. Review the captured steps.', 'failed');
        }
        if (this.running) { this.hooks.post({ type: 'scenarioOverflow', token: this.token }); }
    }
    private stopRecording(): void {
        this.recording = false;
        this.hooks.frame({ type: 'record', enabled: false });
        this.refresh();
    }
    private edit(action: () => void): void {
        try { action(); } catch (error) {
            if (this.recording) { this.stopRecording(); }
            this.status(errorText(error), 'failed');
        }
    }
    private authoredStep(): NuiScenarioStep {
        const value = this.value.value.trim();
        switch (this.kind.value) {
            case 'sendMessage': return { type: 'sendMessage', message: this.hooks.field('message') };
            case 'setMocks': return { type: 'setMocks', mocks: this.hooks.field('mocks') as Record<string, JsonValue> };
            case 'click':
                if (!value || /[\x00-\x1f\x7f]/.test(value)) { throw new Error('Enter a unique CSS selector.'); }
                return { type: 'click', selector: value };
            case 'expectCallback':
                if (!value || value.length > 256 || /[\x00-\x1f\x7f]/.test(value)) { throw new Error('Enter a callback name of up to 256 printable characters.'); }
                return { type: 'expectCallback', name: value };
            case 'delay':
                if (!/^\d+$/.test(value) || Number(value) > 30_000) { throw new Error('Enter a delay from 0 to 30,000 milliseconds.'); }
                return { type: 'delay', ms: Number(value) };
            default: throw new Error('Choose a step type.');
        }
    }
    private readSteps(): NuiScenarioStep[] {
        if (encoder.encode(this.steps.value).length > maxBytes) { throw new Error('Scenario steps exceed 256 KiB.'); }
        const parsed: unknown = JSON.parse(this.steps.value);
        if (!Array.isArray(parsed)) { throw new Error('Enter a JSON array in Edit steps.'); }
        return parsed as NuiScenarioStep[];
    }
    private load(scenario: NuiScenario): void {
        this.name.value = scenario.name;
        this.schema = scenario.$schema;
        this.steps.value = this.formatSteps(scenario.steps);
    }
    private formatSteps(steps: NuiScenarioStep[]): string {
        const pretty = JSON.stringify(steps, null, 2);
        return encoder.encode(pretty).length <= maxBytes ? pretty : JSON.stringify(steps);
    }
    private append(step: NuiScenarioStep): void {
        const steps = this.readSteps();
        if (steps.length >= 100) { throw new Error('A scenario can contain up to 100 steps.'); }
        steps.push(step);
        if (encoder.encode(JSON.stringify(this.document(steps))).length > maxBytes) {
            throw new Error('Adding this step would exceed 256 KiB.');
        }
        this.steps.value = this.formatSteps(steps);
        this.changed();
    }
    private changed(): void { this.refresh(); this.hooks.persist(); }
    private updateBuilder(): void {
        const label = this.kind.value === 'click' ? 'Unique CSS selector' : this.kind.value === 'expectCallback' ? 'Callback name'
            : this.kind.value === 'delay' ? 'Milliseconds' : '';
        this.value.value = '';
        this.value.hidden = !label;
        this.value.placeholder = label;
        this.value.setAttribute('aria-label', label);
        button('add').title = label ? 'Append this step to the scenario' : `Append the JSON from the ${this.kind.value === 'setMocks' ? 'Mock responses' : 'Message'} editor`;
    }
    private refresh(): void {
        let length: number | undefined;
        try { length = this.readSteps().length; } catch { /* Keep invalid draft editable. */ }
        control('count').textContent = length === undefined ? 'Invalid steps JSON' : `${length} ${length === 1 ? 'step' : 'steps'}`;
        const editing = !!this.token && !this.running && !this.recording;
        this.name.disabled = this.steps.disabled = this.kind.disabled = this.value.disabled = !editing;
        button('record').disabled = !this.ready || this.running || length === undefined;
        button('record').textContent = this.recording ? 'Stop recording' : 'Record';
        button('record').setAttribute('aria-pressed', String(this.recording));
        button('open').disabled = !editing;
        button('add').disabled = !editing || length === undefined;
        button('save').disabled = !editing || !length || !this.name.value.trim();
        button('play').disabled = button('save').disabled || !this.ready;
        button('cancel').hidden = !this.running;
    }
    private status(text: string, state = ''): void {
        const progress = control('progress');
        progress.textContent = text;
        progress.dataset.state = state;
    }
}
