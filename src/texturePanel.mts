/// <reference lib="dom" />
import { decodeAssetTexture } from './assetTextureDecode.mjs';
import { nameHash, picker, showSelection } from './previewDom.mjs';
import type { PreviewTexture, TexturePixels } from './textureTypes.js';
import { button, element, facts, node } from './viewerDom.mjs';

interface TextureCallbacks {
    request(textureId: number, mip: number, requestId: number): void;
    drawn(data: TexturePixels): void;
    copy(text: string, label: string): void;
    export(texture: PreviewTexture): void;
    actions?(texture: PreviewTexture): HTMLElement[];
    changed(texture: PreviewTexture | undefined, query: string): void;
}

/** The selected texture and its searchable list, shared by dictionaries and embedded model textures. */
export function texturePanel(callbacks: TextureCallbacks) {
    const stage = element('texture-stage'), mip = element<HTMLSelectElement>('mip'), channels = element<HTMLSelectElement>('channels');
    let sequence = 0, requestId = 0, selected: PreviewTexture | undefined, query = '';
    let pixels: { data: Uint8Array; width: number; height: number } | undefined;
    const pending = new Map<number, HTMLCanvasElement>();
    // Load only a small stored mip for visible rows. Never trigger a full-size decode for a thumbnail.
    const observe = new IntersectionObserver((entries) => {
        if (!selected) { return; }
        for (const { target, isIntersecting } of entries) {
            if (!isIntersecting || !target.isConnected) { continue; }
            observe.unobserve(target);
            const canvas = target as HTMLCanvasElement;
            pending.set(++sequence, canvas);
            callbacks.request(Number(canvas.dataset.texture), Number(canvas.dataset.mip), sequence);
        }
    });
    function thumbnails(page: readonly PreviewTexture[], choices: HTMLElement): void {
        observe.disconnect(); observe.takeRecords(); pending.clear();
        if (element('texture-picker').hidden) { return; }
        page.forEach((texture, index) => {
            const canvas = node('canvas');
            canvas.setAttribute('aria-hidden', 'true');
            canvas.dataset.texture = String(texture.id);
            choices.children[index].prepend(canvas);
            if (!texture.encoding || texture.scaled) { return; }
            for (let level = 0; level < texture.mipCount; level++) {
                if (Math.max(texture.width, texture.height) >> level > 64) { continue; }
                canvas.dataset.mip = String(level); observe.observe(canvas); break;
            }
        });
    }
    const list = picker<PreviewTexture>(element('texture-picker'), 'Textures', 'Search name, size or format',
        (texture) => ({ name: texture.name, meta: `${texture.width} × ${texture.height} · ${texture.format}`,
            search: `${texture.name} ${texture.format} ${texture.width}x${texture.height} ${texture.usage ?? ''}` }),
        select, (value) => { query = value; callbacks.changed(selected, query); }, thumbnails);

    function message(text: string): void {
        pixels = undefined; stage.replaceChildren(node('p', text));
    }
    function draw(): void {
        if (!pixels) { return; }
        const { width, height, data } = pixels, canvas = node('canvas'), context = canvas.getContext('2d');
        if (!context) { message('Canvas rendering is unavailable.'); return; }
        canvas.width = width; canvas.height = height;
        canvas.style.setProperty('--aspect', String(width / height)); canvas.style.setProperty('--width', String(width));
        const rgba = new Uint8ClampedArray(data);
        if (channels.value !== 'rgba') {
            for (let index = 0; index < rgba.length; index += 4) {
                if (channels.value === 'alpha') { rgba[index] = rgba[index + 1] = rgba[index + 2] = rgba[index + 3]; }
                rgba[index + 3] = 255;
            }
        }
        context.putImageData(new ImageData(rgba, width, height), 0, 0);
        if (selected && channels.value === 'rgba') {
            const thumb = document.querySelector<HTMLCanvasElement>(`#texture-picker canvas[data-texture="${selected.id}"]:not([data-mip])`);
            if (thumb) {
                const scale = Math.min(1, 64 / Math.max(width, height));
                thumb.width = Math.max(1, Math.round(width * scale)); thumb.height = Math.max(1, Math.round(height * scale));
                thumb.getContext('2d')?.drawImage(canvas, 0, 0, thumb.width, thumb.height);
            }
        }
        canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', `${selected?.name}, ${width} by ${height} pixels, ${channels.value}`);
        stage.replaceChildren(canvas);
    }
    function request(): void {
        requestId = ++sequence;
        if (!selected) { message('This file has no textures.'); return; }
        if (!selected.encoding || selected.previewMip === undefined) { message(selected.notes.join(' ') || 'No preview is available for this texture.'); return; }
        message('Decoding texture…');
        callbacks.request(selected.id, Number(mip.value), requestId);
    }
    function select(texture: PreviewTexture | undefined): void {
        selected = texture; callbacks.changed(texture, query);
        showSelection(texture ? `${texture.name} · ${texture.width} × ${texture.height}` : '');
        const detail = element('texture-detail');
        detail.replaceChildren(); detail.parentElement!.scrollTop = 0;
        mip.replaceChildren(); mip.disabled = texture?.previewMip === undefined || texture.mipCount === 1 || !!texture.scaled;
        if (texture) {
            for (let index = 0; index < texture.mipCount; index++) {
                const width = Math.max(1, texture.width >> index), height = Math.max(1, texture.height >> index);
                const option = node('option', texture.scaled ? 'Reduced preview' : `${index} · ${width} × ${height}`);
                option.value = String(index); option.disabled = !texture.scaled && width * height > 1024 * 1024; mip.append(option);
                if (texture.scaled) { break; }
            }
            mip.value = String(texture.previewMip ?? 0);
            const hash = nameHash(texture.name), actions = node('div', undefined, 'copy-row');
            actions.append(button('Copy name', () => callbacks.copy(texture.name, 'texture name')), button('Copy hash', () => callbacks.copy(hash, 'hash')));
            const rows = [{ name: 'Size', value: `${texture.width} × ${texture.height} px` }, { name: 'Format', value: texture.format }, { name: 'Mip levels', value: String(texture.mipCount) }];
            if (texture.usage) { rows.push({ name: 'Shader input', value: texture.usage }); }
            detail.append(node('h2', texture.name, 'detail-name'), node('p', hash, 'detail-sub'), facts(rows, 'facts compact'),
                actions, ...(callbacks.actions?.(texture) ?? []));
            if (texture.encoding && texture.width <= 4096 && texture.height <= 4096) {
                const save = button('Export as PNG…', () => callbacks.export(texture), 'Export the original size with all channels');
                save.className = 'primary'; detail.append(save);
            }
            const notes = node('ul', undefined, 'viewer-notes');
            notes.append(...texture.notes.map((note) => node('li', note)));
            if (texture.encoding && (texture.width > 4096 || texture.height > 4096)) {
                notes.append(node('li', 'PNG export supports textures up to 4096 × 4096 pixels.'));
            }
            detail.append(notes);
        }
        request();
    }
    mip.addEventListener('change', request); channels.addEventListener('change', draw);
    for (const key of ['zoom', 'background']) {
        const control = element<HTMLSelectElement>(key);
        control.addEventListener('change', () => { stage.dataset[key] = control.value; });
    }
    return {
        show(textures: readonly PreviewTexture[], focus?: PreviewTexture, search = ''): void {
            query = search;
            const texture = focus ?? textures.find((item) => item.previewMip !== undefined) ?? textures[0];
            list(textures, texture, query); select(texture);
        },
        clear(): void {
            requestId = ++sequence; selected = undefined; observe.disconnect(); observe.takeRecords(); pending.clear();
            showSelection('');
            message('Reading textures…'); element('texture-detail').replaceChildren(); element('texture-picker').hidden = true;
        },
        receive(id: number, data: TexturePixels | string): void {
            const thumb = pending.get(id);
            if (thumb) {
                pending.delete(id);
                if (typeof data === 'string' || data.width > 64 || data.height > 64 || data.textureId !== Number(thumb.dataset.texture)) { return; }
                try {
                    const rgba = decodeAssetTexture(data.data, data.width, data.height, data.encoding, 64 * 64);
                    thumb.width = data.width; thumb.height = data.height;
                    thumb.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(rgba), data.width, data.height), 0, 0);
                } catch { /* Missing or unreadable small mips do not prevent selecting the main image. */ }
                return;
            }
            if (id !== requestId || !selected) { return; }
            if (typeof data === 'string') { message(data); return; }
            if (data.textureId !== selected.id || data.mip !== Number(mip.value)) { return; }
            try {
                pixels = { width: data.width, height: data.height, data: decodeAssetTexture(data.data, data.width, data.height, data.encoding) };
                draw();
                if (pixels) { callbacks.drawn(data); }
            } catch (reason) { message(reason instanceof Error ? reason.message : String(reason)); }
        },
    };
}
