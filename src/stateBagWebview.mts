/// <reference lib="dom" />
import { button, element, fromHost, node } from './viewerDom.mjs';
import type { StateBagLocation, StateBagView } from './stateBagView.js';

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const bridge = acquireVsCodeApi();
const search = element<HTMLInputElement>('search');
let current: StateBagView | undefined;

function action(type: string, fields?: Record<string, unknown>): void {
    bridge.postMessage({ type, generation: current?.generation, ...fields });
}
search.addEventListener('input', () => action('search', { query: search.value }));
element('refresh').addEventListener('click', () => action('refresh'));
for (const section of ['keys', 'locations'] as const) {
    for (const [direction, offset] of [['previous', -1], ['next', 1]] as const) {
        element(`${section}-${direction}`).addEventListener('click', () => action('page', { section, direction: offset }));
    }
}

function location(item: StateBagLocation): HTMLTableRowElement {
    const row = node('tr');
    const operation = { read: 'Read', write: 'Write', handler: 'Change handler' }[item.operation];
    const kind = node('td', operation);
    if (item.replication) { kind.append(node('small', 'Replication: ' + item.replication)); }
    const scope = node('td', item.scope);
    if (item.coverage) { scope.append(node('small', item.coverage)); }
    const source = node('td', item.resource + ' · ' + item.side);
    const link = button(`${item.path}:${item.line + 1}:${item.column + 1}`, () => action('openSource', { id: item.id }));
    link.className = 'location';
    const line = node('div'); line.append(link); source.append(line);
    row.append(kind, scope, source);
    return row;
}

function render(view: StateBagView): void {
    if (current && current.generation > view.generation) { return; }
    if (!current || view.generation !== current.generation || document.activeElement !== search) { search.value = view.query; }
    current = view;
    search.disabled = view.phase !== 'ready';
    element('status').textContent = view.status;
    element('error').textContent = view.error || '';
    element('error').hidden = !view.error;
    element('notes').hidden = !view.notes.length;
    element('notes-title').textContent = `Scan notes (${view.notes.length})`;
    element('note-list').replaceChildren(...view.notes.map(note => node('li', note)));
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.keyId : undefined;
    const buttons = view.keys.rows.map(key => {
        const item = button('', () => action('select', { id: key.id }));
        item.className = 'result'; item.dataset.keyId = String(key.id);
        item.setAttribute('aria-pressed', String(key.id === view.selected?.id));
        const category = key.kind === 'literal' ? 'Literal key' : key.kind === 'wildcard' ? 'Wildcard' : 'Runtime expressions';
        item.append(node('span', key.label, 'result-name'), node('span', `${category} · ${key.count} ${key.count === 1 ? 'reference' : 'references'}`, 'result-meta'));
        const entry = node('li'); entry.append(item);
        return entry;
    });
    element('results').replaceChildren(...buttons);
    if (focused && /^\d+$/.test(focused)) { document.querySelector<HTMLElement>(`[data-key-id="${focused}"]`)?.focus({ preventScroll: true }); }
    element('keys-empty').hidden = view.phase !== 'ready' || !!buttons.length;
    element('keys-empty').textContent = view.query ? 'No matching keys or handlers.' : 'No state bag references found.';
    element('selected').textContent = view.selected?.label ?? '';
    element('coverage').textContent = !view.selected ? '' : view.selected.kind === 'dynamic' ? 'These key expressions are resolved at runtime.'
        : view.selected.kind === 'wildcard' ? 'These handlers listen for changes to every key on matching bags.'
        : [view.locations.total > (view.selected?.count ?? 0) ? 'Includes handlers for all keys.' : '',
            view.dynamicCount ? `See Dynamic keys for ${view.dynamicCount} runtime-resolved ${view.dynamicCount === 1 ? 'reference' : 'references'}.` : ''].filter(Boolean).join(' ');
    element('coverage').hidden = !element('coverage').textContent;
    element('locations-empty').textContent = view.phase === 'ready' && !view.selected && view.keys.total ? 'Select a key to inspect its Lua references.' : '';
    element('location-table').hidden = !view.locations.total;
    element('locations').replaceChildren(...view.locations.rows.map(location));
    for (const section of ['keys', 'locations'] as const) {
        const page = view[section], range = element(`${section}-range`);
        range.textContent = `${page.start + 1}–${page.start + page.rows.length} of ${page.total}`;
        range.parentElement!.hidden = !page.total;
        element<HTMLButtonElement>(`${section}-previous`).disabled = page.start === 0;
        element<HTMLButtonElement>(`${section}-next`).disabled = page.start + page.rows.length >= page.total;
    }
}
window.addEventListener('message', (event: MessageEvent<{ type: string; data: StateBagView }>) => {
    if (fromHost(event) && event.data?.type === 'state') { render(event.data.data); }
});
bridge.postMessage({ type: 'ready' });
