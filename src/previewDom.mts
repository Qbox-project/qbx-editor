/// <reference lib="dom" />
import { button, element, matches, node, tokens } from './viewerDom.mjs';
import type { CameraAngle, PreviewCamera } from './previewCamera.js';

export function setupPreview(reload: () => void, copy: (text: string, label: string) => void): void {
    const details = element('toggle-details');
    details.addEventListener('click', () => {
        const hidden = document.querySelector('.preview')!.classList.toggle('collapsed');
        details.setAttribute('aria-expanded', String(!hidden));
    });
    element('reload').addEventListener('click', reload);
    element('path').addEventListener('click', () => copy(element('path').title, 'file path'));
}

export function showFile(file: { title: string; path: string }, summary: string): void {
    element('loading').hidden = element('error').hidden = true;
    element('title').textContent = file.title; element('title').title = file.path;
    element('path').title = file.path; element('path').hidden = false;
    element('summary').textContent = element('summary').title = summary;
}

export function showSelection(text: string): void {
    const selection = element('selection');
    selection.textContent = selection.title = text;
}

let currentStatus = '', timeout = 0;
export function showStatus(text: string, temporary = false): void {
    window.clearTimeout(timeout);
    element('status').textContent = text;
    if (temporary) { timeout = window.setTimeout(() => { element('status').textContent = currentStatus; }, 4000); }
    else { currentStatus = text; }
}

export function hex(value: number): string { return `0x${(value >>> 0).toString(16).toUpperCase().padStart(8, '0')}`; }

export function nameHash(name: string): string {
    let value = 0;
    for (const char of name.toLowerCase()) {
        value = (value + (char.charCodeAt(0) & 0xff)) >>> 0;
        value = (value + (value << 10)) >>> 0; value ^= value >>> 6;
    }
    value = (value + (value << 3)) >>> 0; value ^= value >>> 11;
    return hex(value + (value << 15));
}

export function fileMessage(text: string, error = false): void {
    element('loading').hidden = error; element('error').hidden = !error; element('path').hidden = true;
    element(error ? 'error' : 'loading').textContent = text;
    document.querySelectorAll<HTMLElement>('.workbench').forEach((panel) => { panel.hidden = true; });
    showSelection(''); element('summary').textContent = ''; showStatus('');
}

export function bindCamera(canvas: HTMLCanvasElement, camera: PreviewCamera, invalidate: () => void): void {
    const control = element<HTMLSelectElement>('camera');
    let drag: { id: number; x: number; y: number; pan: boolean } | undefined;
    function reset(): void { control.value = 'perspective'; camera.reset(); invalidate(); }
    function orbit(dx: number, dy: number): void { camera.orbit(dx, dy); control.value = 'custom'; }
    element('reset').addEventListener('click', reset);
    control.addEventListener('change', () => {
        if (control.value !== 'custom') { camera.reset(control.value as CameraAngle); invalidate(); }
    });
    canvas.addEventListener('pointerdown', (event) => {
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, pan: event.shiftKey || event.button !== 0 };
        canvas.setPointerCapture(event.pointerId);
    });
    canvas.addEventListener('pointermove', (event) => {
        if (!drag || drag.id !== event.pointerId) { return; }
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        drag.x = event.clientX; drag.y = event.clientY;
        if (drag.pan) { camera.pan(dx, dy, canvas.clientHeight); } else { orbit(dx, dy); }
        invalidate();
    });
    canvas.addEventListener('lostpointercapture', () => { drag = undefined; });
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
    canvas.addEventListener('wheel', (event) => { event.preventDefault(); camera.zoom(event.deltaY < 0 ? 1 / 1.15 : 1.15); invalidate(); }, { passive: false });
    canvas.addEventListener('keydown', (event) => {
        if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) { return; }
        if (event.key === 'ArrowLeft') { orbit(-12, 0); } else if (event.key === 'ArrowRight') { orbit(12, 0); }
        else if (event.key === 'ArrowUp') { orbit(0, 12); } else if (event.key === 'ArrowDown') { orbit(0, -12); }
        else if (event.key === '+' || event.key === '=') { camera.zoom(1 / 1.15); } else if (event.key === '-') { camera.zoom(1.15); }
        else if (event.key === '0') { reset(); } else { return; }
        event.preventDefault(); invalidate();
    });
    new ResizeObserver(invalidate).observe(canvas);
    new MutationObserver(invalidate).observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
}

/** A searchable list for clips and textures. Limit live elements even for large dictionaries. */
export function picker<T>(container: HTMLElement, label: string, placeholder: string,
    describe: (item: T) => { name: string; meta: string; search: string }, select: (item: T) => void, changeQuery: (query: string) => void,
    decorate?: (page: readonly T[], choices: HTMLElement) => void) {
    const search = node('input'), count = node('span', '', 'picker-count'), header = node('div', undefined, 'picker-search');
    const choices = node('div', undefined, 'picker-options'), controls = node('nav', undefined, 'pagination'), range = node('span');
    const size = 100;
    let items: readonly T[] = [], selected: T | undefined, offset = 0, page: readonly T[] = [];
    search.type = 'search'; search.maxLength = 256; search.placeholder = placeholder; search.setAttribute('aria-label', `Search ${label.toLowerCase()}`);
    const previous = button('‹', () => { offset -= size; render(); }, 'Previous page'), next = button('›', () => { offset += size; render(); }, 'Next page');
    previous.setAttribute('aria-label', 'Previous page'); next.setAttribute('aria-label', 'Next page');
    controls.append(previous, range, next); controls.setAttribute('aria-label', `${label} pages`);
    header.append(node('strong', label), count, controls, search);
    container.append(header, choices);
    function mark(value: T | undefined): void {
        selected = value;
        page.forEach((item, index) => choices.children[index].setAttribute('aria-pressed', String(item === selected)));
    }
    function render(reveal = false): void {
        const query = tokens(search.value), filtered = query.length ? items.filter((item) => matches(describe(item).search, query)) : items;
        if (reveal && selected !== undefined) { offset = Math.max(0, Math.floor(filtered.indexOf(selected) / size)) * size; }
        count.textContent = query.length ? `${filtered.length.toLocaleString()} of ${items.length.toLocaleString()}` : items.length.toLocaleString();
        page = filtered.slice(offset, offset + size);
        choices.replaceChildren(...page.map((item, index) => {
            const { name, meta } = describe(item);
            const row = button('', () => { mark(item); select(item); }, name);
            row.className = 'picker-item'; row.append(node('span', name, 'label'), node('span', meta, 'meta'));
            row.addEventListener('keydown', (event) => {
                const target = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1 : event.key === 'Home' ? 0 : event.key === 'End' ? page.length - 1 : -1;
                if (target >= 0 && target < page.length) { event.preventDefault(); (choices.children[target] as HTMLButtonElement).focus(); }
            });
            return row;
        }));
        decorate?.(page, choices);
        mark(selected);
        if (!page.length) { choices.append(node('p', `No matching ${label.toLowerCase()}.`, 'no-match')); }
        count.hidden = filtered.length > size; controls.hidden = !count.hidden;
        previous.disabled = !offset; next.disabled = offset + size >= filtered.length;
        range.textContent = `${offset + 1}–${offset + page.length} / ${filtered.length.toLocaleString()}`;
        choices.scrollTop = 0;
        if (reveal && selected !== undefined && page.includes(selected)) {
            const row = choices.children[page.indexOf(selected)] as HTMLElement;
            choices.scrollTop = row.offsetTop - choices.offsetTop - (choices.clientHeight - row.offsetHeight) / 2;
        }
    }
    search.addEventListener('input', () => { offset = 0; changeQuery(search.value); render(); });
    search.addEventListener('keydown', (event) => {
        if (!page.length) { return; }
        const first = choices.firstElementChild as HTMLButtonElement;
        if (event.key === 'ArrowDown') { event.preventDefault(); first.focus(); }
        else if (event.key === 'Enter') { event.preventDefault(); first.click(); }
    });
    return (values: readonly T[], current: T | undefined, query: string): void => {
        items = values; selected = current; offset = 0; search.value = query;
        container.hidden = items.length < 2;
        render(true);
    };
}
