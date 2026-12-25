/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

// Runs only inside the separate-origin sandboxed preview frame. No game/Lua code is executed.
interface PreviewConfig { token: string; resourceName: string; origin: string; prefix: string }
const globals = globalThis as typeof globalThis & { __qbxNuiPreviewConfig?: PreviewConfig; GetParentResourceName?: () => string };
const config = globals.__qbxNuiPreviewConfig;
delete globals.__qbxNuiPreviewConfig;
if (!config) { throw new Error('Missing NUI preview configuration.'); }
const { token, resourceName, origin, prefix } = config;
globals.GetParentResourceName = () => resourceName;
const MAX_TEXT = 8192;
const MAX_BODY = 65_536;
const mocks = new Map<string, string>();
const nativeFetch = window.fetch.bind(window);
let dispatching = false;
let recording = false;
let replaying = false;
let activityWindow = 0;
let activityCount = 0;
let overflowReported = false;
let configured = false;
let configuredResolve: () => void = () => undefined;
const configuration = new Promise<void>((resolve) => { configuredResolve = resolve; });
const configurationTimeout = setTimeout(() => { configured = true; configuredResolve(); }, 2000);

function text(value: unknown): string {
    try { return (typeof value === 'string' ? value : JSON.stringify(value) ?? String(value)).slice(0, MAX_TEXT); }
    catch { return '[unserializable value]'; }
}

function post(message: Record<string, unknown>): void {
    const now = Date.now();
    if (now - activityWindow >= 1000) { activityWindow = now; activityCount = 0; overflowReported = false; }
    if (message.type !== 'ready' && message.type !== 'scenarioAck' && activityCount++ >= 100) {
        if ((recording || replaying) && !overflowReported) {
            overflowReported = true;
            window.parent.postMessage({ channel: 'qbx-nui', token, type: 'scenarioOverflow' }, '*');
        }
        return;
    }
    window.parent.postMessage({ channel: 'qbx-nui', token, ...message }, '*');
}

function error(message: unknown): void { post({ type: 'error', message: text(message) }); }

function clickTarget(selector: unknown): void {
    if (typeof selector !== 'string' || !selector.trim() || selector.length > 512 || /[\x00-\x1f\x7f]/.test(selector)) {
        throw new Error('Enter a printable CSS selector of up to 512 characters.');
    }
    const matches = document.querySelectorAll(selector);
    if (matches.length !== 1) { throw new Error(`Selector “${selector}” matched ${matches.length} elements. Choose one unique element.`); }
    const target = matches[0];
    if (!(target instanceof HTMLElement) || target.matches(':disabled') || target.closest('[inert]')
        || !target.getClientRects().length || getComputedStyle(target).visibility !== 'visible') {
        throw new Error(`Selector “${selector}” is unavailable for clicking.`);
    }
    const link = target.closest('a[href],area[href]');
    if (link && (!link.getAttribute('href')?.startsWith('#') || link.hasAttribute('target') || link.hasAttribute('download'))
        || target.matches('input[type="file"]') || target.closest('label')?.control?.matches('input[type="file"]')) {
        throw new Error('Scenario clicks must stay in the current preview without opening a file or navigating.');
    }
    target.click();
}

function selectorFor(event: MouseEvent): string | undefined {
    if (!(event.target instanceof Element)) { return undefined; }
    const target = event.target.closest('button,input,select,textarea,label,a,[role="button"],[role="tab"],[role="menuitem"]') ?? event.target;
    for (const attr of ['data-testid', 'id', 'data-test', 'name', 'aria-label']) {
        const value = target.getAttribute(attr);
        if (!value || value.length > 200) { continue; }
        const escaped = CSS.escape(value);
        const selector = attr === 'id' ? `#${escaped}` : `[${attr}="${escaped}"]`;
        if (selector.length <= 512 && document.querySelectorAll(selector).length === 1) { return selector; }
    }
    return undefined;
}

window.addEventListener('click', (event) => {
    if (recording && event.isTrusted) { post({ type: 'recordClick', selector: selectorFor(event) ?? null }); }
}, true);

window.addEventListener('message', (event: MessageEvent<unknown>) => {
    if (dispatching || event.source !== window.parent || !event.data || typeof event.data !== 'object' || Array.isArray(event.data)) { return; }
    const message = event.data as Record<string, unknown>;
    if (message.channel !== 'qbx-nui' || message.token !== token) { return; }
    event.stopImmediatePropagation();
    if (message.type === 'record') { recording = message.enabled === true; return; }
    if (message.type === 'configure' && message.mocks && typeof message.mocks === 'object' && !Array.isArray(message.mocks)) {
        if (typeof message.replaying === 'boolean') { replaying = message.replaying; }
        const next = new Map<string, string>();
        let size = 0;
        for (const [name, value] of Object.entries(message.mocks).slice(0, 100)) {
            if (!name || name.length > 256 || /[\x00-\x1f\x7f]/.test(name)) { continue; }
            try {
                const json = JSON.stringify(value);
                if (json === undefined || json.length > 65536 || size + json.length > 65536) { continue; }
                next.set(name, json);
                size += json.length;
            } catch { /* Only serializable JSON mock values are accepted. */ }
        }
        mocks.clear();
        for (const [name, value] of next) { mocks.set(name, value); }
        configured = true;
        clearTimeout(configurationTimeout);
        configuredResolve();
    } else if (message.type === 'message') {
        dispatching = true;
        try { window.dispatchEvent(new MessageEvent('message', { data: message.data, source: window.parent })); }
        finally { dispatching = false; }
    } else if (message.type === 'click') {
        try { clickTarget(message.selector); }
        catch (reason) {
            post({ type: 'scenarioAck', id: message.stepId, error: text(reason instanceof Error ? reason.message : reason) });
            return;
        }
    }
    if (Number.isSafeInteger(message.stepId)) { post({ type: 'scenarioAck', id: message.stepId }); }
});

function callbackName(url: URL): string | undefined {
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname.toLowerCase() !== resourceName.toLowerCase() || url.port || url.username || url.password) { return undefined; }
    try {
        const name = decodeURIComponent(url.pathname.slice(1));
        return name && name.length <= 256 && !/[\x00-\x1f\x7f]/.test(name) ? name : undefined;
    } catch { return undefined; }
}

function assetUrl(url: URL): URL {
    if (url.origin !== origin || url.username || url.password) { throw new TypeError('NUI preview blocks external network requests.'); }
    if (!url.pathname.startsWith(prefix)) { url.pathname = prefix + url.pathname.replace(/^\/+/, ''); }
    return url;
}

interface BodySample { value: string; truncated: boolean }
function sample(value: string, truncated = false): BodySample {
    return { value: value.slice(0, MAX_BODY), truncated: truncated || value.length > MAX_BODY };
}
function responseFor(name: string, request: BodySample): string {
    const matched = mocks.has(name);
    const response = mocks.get(name) ?? JSON.stringify({ error: 'No mock response configured' });
    const limit = recording || replaying ? MAX_BODY : MAX_TEXT;
    post({ type: 'callback', name, request: request.value.slice(0, limit), requestTruncated: request.truncated || request.value.length > limit,
        response: response.slice(0, limit), responseTruncated: response.length > limit, matched });
    return response;
}

function bodyText(body: Document | XMLHttpRequestBodyInit | null | undefined): BodySample {
    if (body == null) { return sample(''); }
    if (typeof body === 'string') { return sample(body); }
    if (body instanceof URLSearchParams) { return sample(body.toString()); }
    if (body instanceof FormData) {
        const entries: Record<string, string> = Object.create(null) as Record<string, string>;
        let count = 0;
        for (const [name, value] of body) {
            if (++count > 20) { break; }
            entries[name.slice(0, 256)] = typeof value === 'string' ? value.slice(0, 512) : `[file: ${value.name.slice(0, 256)}]`;
        }
        return sample(text(entries), true);
    }
    if (body instanceof ArrayBuffer) { return sample(new TextDecoder().decode(new Uint8Array(body, 0, Math.min(body.byteLength, MAX_BODY))), body.byteLength > MAX_BODY); }
    if (ArrayBuffer.isView(body)) { return sample(new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, Math.min(body.byteLength, MAX_BODY))), body.byteLength > MAX_BODY); }
    if (body instanceof Blob) { return sample(`[Blob: ${body.size} bytes]`, true); }
    return sample('[Document]', true);
}

async function requestText(input: RequestInfo | URL, init?: RequestInit): Promise<BodySample> {
    if (init?.body instanceof Blob) { return sample(await init.body.slice(0, MAX_BODY).text(), init.body.size > MAX_BODY); }
    if (init?.body !== undefined && !(init.body instanceof ReadableStream)) { return bodyText(init.body); }
    const reader = init?.body instanceof ReadableStream ? init.body.getReader() : input instanceof Request ? input.clone().body?.getReader() : undefined;
    if (!reader) { return sample(''); }
    const decoder = new TextDecoder();
    let result = '';
    let bytes = 0;
    try {
        while (bytes <= MAX_BODY) {
            const chunk = await reader.read();
            if (chunk.done) { break; }
            if (!(chunk.value instanceof Uint8Array)) { return sample(result, true); }
            const view = chunk.value.subarray(0, MAX_BODY + 1 - bytes);
            result += decoder.decode(view, { stream: true });
            bytes += view.length;
        }
        return sample(result + decoder.decode(), bytes > MAX_BODY);
    } finally { void reader.cancel().catch(() => undefined); }
}

window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input), document.baseURI);
    const name = callbackName(url);
    if (name !== undefined) {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        if (signal?.aborted) { throw new DOMException('The request was aborted.', 'AbortError'); }
        const request = await requestText(input, init);
        if (!configured) { await configuration; }
        if (signal?.aborted) { throw new DOMException('The request was aborted.', 'AbortError'); }
        return new Response(responseFor(name, request), { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
    }
    try {
        const asset = assetUrl(url).href;
        return await nativeFetch(input instanceof Request ? new Request(asset, input) : asset, init);
    } catch (reason) { error(reason instanceof Error ? reason.message : reason); throw reason; }
};

const NativeXHR = window.XMLHttpRequest;
class PreviewXHR extends NativeXHR {
    private mockName: string | undefined;
    private mockUrl = '';
    private mockState = 0;
    private mockStatus = 0;
    private mockBody = '';
    private mockType: XMLHttpRequestResponseType = '';
    private mockAsync = true;
    private mockSent = false;
    private generation = 0;

    override open(method: string, url: string | URL, async = true, username?: string | null, password?: string | null): void {
        const parsed = new URL(String(url), document.baseURI);
        const name = callbackName(parsed);
        this.generation++;
        if (this.mockName === undefined) { super.abort(); }
        this.mockName = name;
        if (name === undefined) { super.open(method, assetUrl(parsed).href, async, username, password); return; }
        this.mockUrl = parsed.href;
        this.mockState = 1;
        this.mockStatus = 0;
        this.mockBody = '';
        this.mockType = '';
        this.mockAsync = async;
        this.mockSent = false;
        this.dispatchEvent(new Event('readystatechange'));
    }

    override get readyState(): number { return this.mockName === undefined ? super.readyState : this.mockState; }
    override get status(): number { return this.mockName === undefined ? super.status : this.mockStatus; }
    override get statusText(): string { return this.mockName === undefined ? super.statusText : this.mockStatus === 200 ? 'OK' : ''; }
    override get responseURL(): string { return this.mockName === undefined ? super.responseURL : this.mockState >= 2 ? this.mockUrl : ''; }
    override get responseType(): XMLHttpRequestResponseType { return this.mockName === undefined ? super.responseType : this.mockType; }
    override set responseType(value: XMLHttpRequestResponseType) {
        if (this.mockName === undefined) { super.responseType = value; }
        else { if (this.mockSent) { throw new DOMException('The request was sent.', 'InvalidStateError'); } this.mockType = value; }
    }
    override get responseText(): string {
        if (this.mockName === undefined) { return super.responseText; }
        if (this.mockType && this.mockType !== 'text') { throw new DOMException('Response is not text.', 'InvalidStateError'); }
        return this.mockState >= 3 ? this.mockBody : '';
    }
    override get response(): unknown {
        if (this.mockName === undefined) { return super.response; }
        if (!this.mockType || this.mockType === 'text') { return this.mockState >= 3 ? this.mockBody : ''; }
        if (this.mockState !== 4 || this.mockStatus !== 200) { return null; }
        if (this.mockType === 'json') { return JSON.parse(this.mockBody) as unknown; }
        if (this.mockType === 'arraybuffer') { return new TextEncoder().encode(this.mockBody).buffer; }
        if (this.mockType === 'blob') { return new Blob([this.mockBody], { type: 'application/json' }); }
        return null;
    }
    override get responseXML(): Document | null { return this.mockName === undefined ? super.responseXML : null; }
    override setRequestHeader(name: string, value: string): void {
        if (this.mockName === undefined) { super.setRequestHeader(name, value); return; }
        if (this.mockState !== 1 || this.mockSent) { throw new DOMException('The request is not open.', 'InvalidStateError'); }
    }
    override getResponseHeader(name: string): string | null {
        return this.mockName === undefined ? super.getResponseHeader(name) : this.mockState >= 2 && name.toLowerCase() === 'content-type' ? 'application/json; charset=utf-8' : null;
    }
    override getAllResponseHeaders(): string {
        return this.mockName === undefined ? super.getAllResponseHeaders() : this.mockState >= 2 ? 'content-type: application/json; charset=utf-8\r\n' : '';
    }
    override overrideMimeType(mime: string): void { if (this.mockName === undefined) { super.overrideMimeType(mime); } }
    override send(body?: Document | XMLHttpRequestBodyInit | null): void {
        if (this.mockName === undefined) { super.send(body); return; }
        if (this.mockState !== 1 || this.mockSent) { throw new DOMException('The request is not open.', 'InvalidStateError'); }
        this.mockSent = true;
        const generation = this.generation;
        const name = this.mockName;
        const request = bodyText(body);
        this.dispatchEvent(new ProgressEvent('loadstart'));
        const finish = (): void => {
            if (generation !== this.generation || !this.mockSent) { return; }
            this.mockBody = responseFor(name, request);
            this.mockStatus = 200;
            for (const state of [2, 3, 4]) {
                if (generation !== this.generation) { return; }
                this.mockState = state;
                this.dispatchEvent(new Event('readystatechange'));
            }
            if (generation !== this.generation) { return; }
            this.mockSent = false;
            const progress = { lengthComputable: true, loaded: this.mockBody.length, total: this.mockBody.length };
            this.dispatchEvent(new ProgressEvent('progress', progress));
            if (generation !== this.generation) { return; }
            this.dispatchEvent(new ProgressEvent('load', progress));
            if (generation === this.generation) { this.dispatchEvent(new ProgressEvent('loadend', progress)); }
        };
        if (this.mockAsync) { if (configured) { queueMicrotask(finish); } else { void configuration.then(finish); } }
        else { finish(); }
    }
    override abort(): void {
        if (this.mockName === undefined) { super.abort(); return; }
        this.generation++;
        const sent = this.mockSent;
        this.mockSent = false;
        this.mockBody = '';
        this.mockStatus = 0;
        this.mockState = sent ? 4 : 0;
        if (sent) {
            this.dispatchEvent(new Event('readystatechange'));
            this.dispatchEvent(new ProgressEvent('abort'));
            this.dispatchEvent(new ProgressEvent('loadend'));
        }
        this.mockState = 0;
    }
}
window.XMLHttpRequest = PreviewXHR;
post({ type: 'configureRequest' });
window.addEventListener('error', (event) => error(event.message || 'A preview asset could not be loaded.'), true);
window.addEventListener('unhandledrejection', (event) => error(event.reason instanceof Error ? event.reason.message : event.reason));
const ready = (): void => post({ type: 'ready' });
if (document.readyState === 'loading') { document.addEventListener('DOMContentLoaded', ready, { once: true }); }
else { queueMicrotask(ready); }
