/// <reference lib="dom" />
import { button, element, fromHost, node } from './viewerDom.mjs';
import type { ProfilerSection, ProfilerView } from './profilerView.js';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const bridge = acquireVsCodeApi();
const sections: ProfilerSection[] = ['frames', 'timings', 'resources'];
const ms = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const delta = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 3, signDisplay: 'exceptZero' });
let view: ProfilerView | undefined;

function action(type: string, data?: Record<string, unknown>): void {
    bridge.postMessage({ type, revision: view?.revision, ...data });
}
for (const id of ['open', 'compare', 'swap', 'clear']) {
    element(id).addEventListener('click', () => action(id));
}
for (const section of sections) {
    element(`${section}-previous`).addEventListener('click', () => action('page', { section, direction: -1 }));
    element(`${section}-next`).addEventListener('click', () => action('page', { section, direction: 1 }));
}

function render(state: ProfilerView): void {
    element('title').textContent = state.primary || 'FiveM profiler capture';
    element('title').title = state.primaryPath || '';
    element('capture').hidden = !state.primary;
    element('error').hidden = !state.error;
    element('error').textContent = state.error || '';
    element('warnings').hidden = !state.warnings.length;
    element('warnings').replaceChildren(...state.warnings.map(text => node('li', text)));
    const compare = element<HTMLButtonElement>('compare');
    compare.disabled = !state.primary;
    compare.textContent = state.comparison ? 'Change comparison…' : 'Compare capture…';
    element('swap').hidden = element('clear').hidden = !state.comparison;
    if (!state.primary) { return; }
    for (const section of sections) {
        const page = state[section];
        element(`${section}-range`).textContent = page.total ? `${page.start + 1}–${page.start + page.rows.length} of ${page.total.toLocaleString()}` : '';
        element<HTMLButtonElement>(`${section}-previous`).disabled = page.start === 0;
        element<HTMLButtonElement>(`${section}-next`).disabled = page.start + page.rows.length >= page.total;
        element(`${section}-range`).parentElement!.hidden = !page.total;
    }
    const focusedFrame = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.frame : undefined;
    element('frames').replaceChildren(...state.frames.rows.map(frame => {
        const label = `Frame ${frame.number}`, duration = `${ms.format(frame.durationMs)} ms`;
        const item = button('', () => action('selectFrame', { number: frame.number }));
        item.dataset.frame = String(frame.number);
        item.className = 'frame';
        item.setAttribute('aria-pressed', String(frame.number === state.selected?.number));
        item.setAttribute('aria-label', label + ', ' + duration);
        const bar = node('progress');
        bar.max = state.slowestMs || 1;
        bar.value = frame.durationMs;
        bar.setAttribute('aria-hidden', 'true');
        item.append(node('span', label), bar, node('span', duration));
        return item;
    }));
    if (focusedFrame && /^\d+$/.test(focusedFrame)) {
        document.querySelector<HTMLElement>(`[data-frame="${focusedFrame}"]`)?.focus({ preventScroll: true });
    }
    element('timing-title').textContent = state.selected
        ? `Frame ${state.selected.number} · ${ms.format(state.selected.durationMs)} ms` : 'Frame timings';
    element('no-timings').hidden = state.timings.total > 0;
    element('timings').replaceChildren(...state.timings.rows.map(timing => {
        const row = node('tr');
        const scope = node('td', timing.count > 1 ? `${timing.label} (×${timing.count})` : timing.label);
        if (timing.location) {
            const location = node('span', undefined, 'location');
            if (timing.sourceId) {
                const link = button(timing.location, () => action('openSource', { id: timing.sourceId }), 'Open recorded Lua line');
                link.className = 'source';
                location.append(link);
            } else { location.textContent = timing.location; }
            scope.append(location);
        }
        row.append(node('td', timing.resource ?? '—'), scope, node('td', ms.format(timing.durationMs)));
        return row;
    }));
    const comparison = element('comparison-name');
    comparison.hidden = !state.comparison;
    comparison.title = state.comparisonPath || '';
    comparison.textContent = state.comparison ? `Compared with ${state.comparison}. Change is comparison minus primary.` : '';
    const headers = state.comparison
        ? ['Resource', 'Primary (ms/frame)', 'Comparison (ms/frame)', 'Change (ms/frame)']
        : ['Resource', 'Time (ms/frame)'];
    element('resource-columns').replaceChildren(...headers.map((label, index) => node('th', label, index ? 'number' : '')));
    element('resources').replaceChildren(...state.resources.rows.map(resource => {
        const row = node('tr');
        row.append(node('td', resource.name), node('td', ms.format(resource.primaryMs), 'number'));
        if (resource.comparisonMs !== undefined && resource.deltaMs !== undefined) {
            row.append(node('td', ms.format(resource.comparisonMs), 'number'), node('td', delta.format(resource.deltaMs), 'number'));
        }
        return row;
    }));
    element('no-resources').hidden = state.resources.total > 0;
}

window.addEventListener('message', (event: MessageEvent<{ type: string; data: ProfilerView }>) => {
    if (!fromHost(event) || event.data?.type !== 'state') { return; }
    view = event.data.data;
    render(view);
});
bridge.postMessage({ type: 'ready' });
