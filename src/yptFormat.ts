import { assetHash } from './assetInventory';
import { loadResourcePages } from './assetResource';
import { luaString } from './mapLua';
import { hexHash } from './mapView';
import { materials } from './modelFormat';

export interface YptTextureRef { name?: string; hash: number; external?: boolean; drawable?: string }
export interface YptEmitter { index: number; name?: string; particle?: string; textures: YptTextureRef[] }
export interface YptEffect { name?: string; hash?: number; emitters: YptEmitter[] }
export interface YptDictionary { name?: string; version: number; effects: YptEffect[] }

// CodeWalker's YptFile.GetVersion and ParticleEffectsList.Read identify these two RSC7
// layouts. Both store the effect dictionary at 0x48 and the emitter dictionary at 0x50.
export async function inspectYpt(data: Buffer): Promise<YptDictionary> {
    const pages = await loadResourcePages(data, 'YPT', [68, 71]);
    if (pages.system < 0x60) { throw new Error('YPT particle dictionary header is truncated.'); }
    let remaining = 200_000;
    function reserve(count: number): void {
        remaining -= count;
        if (remaining < 0) { throw new Error('YPT exceeds the inspection limit of 200,000 list entries and linked references.'); }
    }

    const names = new Map<number, string>();
    function nameAt(field: number): string | undefined {
        const address = pages.optionalPointer(field, 1);
        if (address === undefined) { return undefined; }
        let value = names.get(address);
        if (value === undefined) {
            // ResourcePages.text finds the NUL within this region. CodeWalker's particle strings are UTF-8.
            const length = pages.text(address).length;
            value = pages.bytes.toString('utf8', address, address + length);
            names.set(address, value);
        }
        return value || undefined;
    }

    function list(header: number, stride: number): { count: number; start: number } {
        const count = pages.u16(header + 8);
        if (count > pages.u16(header + 10)) { throw new Error('YPT list count exceeds its capacity.'); }
        reserve(count);
        return { count, start: count ? pages.pointer(header, count * stride) : 0 };
    }

    function dictionary(field: number, size: number): { at: number; hash?: number }[] {
        const header = pages.optionalPointer(field, 0x40);
        if (header === undefined) { return []; }
        const hashes = list(header + 0x20, 4), objects = list(header + 0x30, 8);
        const entries: { at: number; hash?: number }[] = [];
        for (let i = 0; i < objects.count; i++) {
            const at = pages.optionalPointer(objects.start + 8 * i, size);
            if (at !== undefined) { entries.push({ at, hash: i < hashes.count ? pages.u32(hashes.start + 4 * i) : undefined }); }
        }
        return entries;
    }

    const textureNames = new Map<number, string>();
    for (const { at, hash } of dictionary(0x20, 0x30)) {
        // The name is at 0x28 in both TextureBase layouts. Pixel data is unnecessary here.
        const name = nameAt(at + 0x28);
        if (hash !== undefined && name) { textureNames.set(hash, name); }
    }
    const drawables = new Map<number, number>();
    for (const { at, hash } of dictionary(0x30, 0x18)) {
        if (hash !== undefined) { drawables.set(hash, at); }
    }
    const particlesByName = new Map<string, number>(), particlesByHash = new Map<number, number>();
    const hashLabels = new Map<number, string>();
    for (const { at, hash } of dictionary(0x50, 0x28)) {
        if (hash !== undefined) { hashLabels.set(at, hexHash(hash)); }
    }
    for (const { at, hash } of dictionary(0x38, 0x220)) {
        const name = nameAt(at + 0x120);
        if (name) { particlesByName.set(name.toLowerCase(), at); }
        if (hash !== undefined) { particlesByHash.set(hash, at); hashLabels.set(at, hexHash(hash)); }
    }

    function nameHash(name: string | undefined): number {
        return name && /^[\x00-\x7f]+$/.test(name) ? assetHash(name) : 0;
    }

    // Model-based particles bind materials on the drawables listed by their particle rule.
    // Several rules can share a drawable, and several drawables can share a shader group.
    const texturesByGroup = new Map<number, string[]>();
    function collectDrawableTextures(particle: number, refs: YptTextureRef[]): void {
        const links = list(particle + 0x210, 0x30);
        for (let i = 0; i < links.count; i++) {
            const link = links.start + i * 0x30, label = nameAt(link + 0x10);
            const hash = pages.u32(link + 0x20) || nameHash(label);
            const drawable = pages.optionalPointer(link + 0x18, 0x18) ?? drawables.get(hash);
            const group = drawable === undefined ? undefined : pages.optionalPointer(drawable + 0x10, 0x40);
            if (group === undefined) { continue; }
            let names = texturesByGroup.get(group);
            if (!names) {
                reserve(pages.u16(group + 0x18));
                const unique = new Set<string>();
                for (const material of materials(pages, group, pages.header.version === 71)) {
                    reserve(material.textures.length);
                    for (const texture of material.textures) { unique.add(Buffer.from(texture.name, 'latin1').toString('utf8')); }
                }
                names = [...unique]; texturesByGroup.set(group, names);
            }
            reserve(names.length);
            for (const name of names) { refs.push({ name, hash: nameHash(name), drawable: label ?? (hash ? hexHash(hash) : 'Unnamed drawable') }); }
        }
    }

    const texturesByParticle = new Map<number, YptTextureRef[]>();
    function particleTextures(particle: number): YptTextureRef[] {
        const cached = texturesByParticle.get(particle);
        if (cached) { return cached; }
        const vars = list(particle + 0x1f0, 8), refs: YptTextureRef[] = [];
        for (let i = 0; i < vars.count; i++) {
            const field = vars.start + 8 * i, shaderVar = pages.optionalPointer(field, 0x18);
            if (shaderVar === undefined || pages.u8(shaderVar + 0x14) !== 6) { continue; }
            pages.pointer(field, 0x40);
            const hash = pages.u32(shaderVar + 0x38);
            const texture = pages.optionalPointer(shaderVar + 0x28, 0x30);
            const name = nameAt(shaderVar + 0x30) ?? (texture === undefined ? undefined : nameAt(texture + 0x28)) ?? (hash ? textureNames.get(hash) : undefined);
            refs.push({ name, hash, external: !!pages.u8(shaderVar + 0x3c) });
        }
        collectDrawableTextures(particle, refs);
        texturesByParticle.set(particle, refs);
        return refs;
    }

    function eventAt(at: number): YptEmitter {
        const emitter = pages.optionalPointer(at + 0x40, 0x28);
        const name = nameAt(at + 0x30) ?? (emitter === undefined ? undefined : nameAt(emitter + 0x20) ?? hashLabels.get(emitter));
        const particleName = nameAt(at + 0x38);
        let particle = pages.optionalPointer(at + 0x48, 0x220);
        if (particle === undefined && particleName) {
            particle = particlesByName.get(particleName.toLowerCase());
            const hash = nameHash(particleName);
            if (particle === undefined && hash) { particle = particlesByHash.get(hash); }
        }
        const textures = particle === undefined ? [] : particleTextures(particle);
        reserve(textures.length);
        const label = particleName ?? (particle === undefined ? undefined : nameAt(particle + 0x120) ?? hashLabels.get(particle));
        return { index: pages.u32(at + 8), name, particle: label, textures };
    }

    const effects: YptEffect[] = [];
    for (const { at, hash } of dictionary(0x48, 0x48)) {
        const events = list(at + 0x38, 8), emitters: YptEmitter[] = [];
        for (let i = 0; i < events.count; i++) {
            const event = pages.optionalPointer(events.start + 8 * i, 0x50);
            if (event !== undefined) { emitters.push(eventAt(event)); }
        }
        effects.push({ name: nameAt(at + 0x20), hash, emitters });
    }
    effects.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || (a.hash ?? 0) - (b.hash ?? 0));
    return { name: nameAt(0x10), version: pages.header.version!, effects };
}

/** Client-side CfxLua. Selection applies to the next start call and looped effects own a handle. */
export function yptLuaSnippet(dictionary: string, effect: string, looped: boolean): string {
    const args = 'effect, PlayerPedId(), 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, false, false, false';
    const playback = looped ? `local handle = StartParticleFxLoopedOnEntity(${args})
    if handle ~= 0 then
        Wait(3000)
        StopParticleFxLooped(handle, false)
    end` : `StartParticleFxNonLoopedOnEntity(${args})`;
    return `CreateThread(function()
    local dictionary = ${luaString(dictionary)}
    local effect = ${luaString(effect)}
    RequestNamedPtfxAsset(dictionary)
    for _ = 1, 100 do
        if HasNamedPtfxAssetLoaded(dictionary) then break end
        Wait(50)
    end
    if not HasNamedPtfxAssetLoaded(dictionary) then
        RemoveNamedPtfxAsset(dictionary)
        return
    end

    UseParticleFxAsset(dictionary)
    ${playback}
    RemoveNamedPtfxAsset(dictionary)
end)`;
}
