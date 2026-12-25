import * as assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { assetHash } from '../../src/assetInventory';
import { inspectYpt, yptLuaSnippet } from '../../src/yptFormat';

interface FixtureOffsets { effect: number; effectsDictionary: number; textureVar: number; emitter: number; particle: number }
/** Original RSC7 fixture with active timeline entries followed by unused pointer slots. */
export function syntheticYpt(version = 68, mutate?: (pages: Buffer, offsets: FixtureOffsets) => void): Buffer {
    const pages = Buffer.alloc(32 * 1024);
    let tail = 0x60;
    function allocate(size: number): number {
        const at = tail;
        tail += Math.ceil(size / 16) * 16;
        assert.ok(tail <= pages.length, 'fixture exceeds its declared system page');
        return at;
    }
    function pointer(field: number, target: number): void { pages.writeBigUInt64LE(0x50000000n + BigInt(target), field); }
    function named(field: number, value: string): void {
        const text = allocate(value.length + 1);
        pages.write(value, text, 'ascii'); pointer(field, text);
    }
    function list(field: number, values: readonly number[], pointers: boolean, spare = 0): void {
        const width = pointers ? 8 : 4;
        const items = allocate((values.length + spare) * width);
        pointer(field, items);
        pages.writeUInt16LE(values.length, field + 8); pages.writeUInt16LE(values.length + spare, field + 10);
        values.forEach((value, i) => { if (pointers) { pointer(items + i * width, value); } else { pages.writeUInt32LE(value, items + i * width); } });
        if (spare) { pages.writeBigUInt64LE(0x12345678n, items + values.length * width); } // capacity is not the active count
    }
    function dictionary(field: number, names: string[], objects: number[]): number {
        const at = allocate(0x40); pointer(field, at);
        list(at + 0x20, names.map(assetHash), false); list(at + 0x30, objects, true);
        return at;
    }
    function textureVar(hashName: string): number {
        const at = allocate(0x40);
        pages[at + 0x14] = 6; pages.writeUInt32LE(assetHash(hashName), at + 0x38);
        return at;
    }
    function particle(name: string | undefined, vars: number[]): number {
        const at = allocate(0x240);
        if (name) { named(at + 0x120, name); }
        list(at + 0x1f0, vars, true);
        return at;
    }
    function emitter(name: string): number {
        const at = allocate(0x630);
        named(at + 0x20, name); return at;
    }
    function effect(name: string, events: number[]): number {
        const at = allocate(0x3c0);
        named(at + 0x20, name); list(at + 0x38, events, true, 32 - events.length);
        return at;
    }

    named(0x10, 'fixture_internal');
    const coal = allocate(version === 71 ? 0x80 : 0x90), glow = allocate(version === 71 ? 0x80 : 0x90);
    named(coal + 0x28, 'coal_tile'); named(glow + 0x28, 'glow_tile');
    dictionary(0x20, ['glow_tile'], [glow]);
    const coalVar = textureVar('coal_tile'), glowVar = textureVar('glow_tile'), fogVar = textureVar('fog_tile');
    pointer(coalVar + 0x28, coal);
    named(fogVar + 0x30, 'fog_tile'); pages[fogVar + 0x3c] = 1;
    const unknown = textureVar('unknown'), vector = allocate(0x40);
    pages.writeUInt32LE(0xc001cafe, unknown + 0x38);
    pages[vector + 0x14] = 4;
    pages.writeBigUInt64LE(0xdeadbeefn, vector + 0x28);
    const cinder = particle('cinder', [vector, coalVar, glowVar]), haze = particle('haze', [fogVar, unknown]);
    const trail = particle(undefined, [coalVar]);
    dictionary(0x38, ['haze', 'trail', 'cinder'], [haze, trail, cinder]);

    // A PTFX drawable binds its material textures using the platform's drawable shader layout.
    const drawable = allocate(0xb0), group = allocate(0x40), shader = allocate(0x40);
    const tile = allocate(0x90), params = allocate(0x20), link = allocate(0x30);
    named(tile + 0x28, 'mist_plane_tile'); named(link + 0x10, 'mist_plane');
    pointer(drawable + 0x10, group); list(group + 0x10, [shader], true);
    pointer(haze + 0x210, link); pages.writeUInt16LE(1, haze + 0x218); pages.writeUInt16LE(1, haze + 0x21a);
    if (version === 71) {
        pointer(link + 0x18, drawable);
        const refs = allocate(8); pointer(shader + 0x10, refs); pointer(refs, tile);
        pointer(shader + 0x20, params); pages[params + 1] = pages[params + 4] = 1;
        pages.writeUInt32LE(assetHash('DiffuseTex'), params + 8);
    } else {
        dictionary(0x30, ['mist_plane'], [drawable]); pages.writeUInt32LE(assetHash('mist_plane'), link + 0x20);
        pointer(shader, params); pages[shader + 0x10] = 1; pointer(params + 8, tile);
        pages.writeUInt32LE(assetHash('DiffuseSampler'), params + 0x10);
    }

    const brazier = emitter('brazier'), vent = emitter('vent');
    dictionary(0x50, ['brazier', 'vent'], [brazier, vent]);
    const burn = allocate(0x70), streak = allocate(0x70), puff = allocate(0x70);
    pointer(burn + 0x40, brazier); pointer(burn + 0x48, cinder);
    pages.writeUInt32LE(1, streak + 8); named(streak + 0x30, 'rim'); named(streak + 0x38, 'trail');
    pointer(puff + 0x40, vent); named(puff + 0x38, 'haze');
    const embers = effect('embers', [burn, streak]), mist = effect('mist', [puff]);
    const effectsDictionary = dictionary(0x48, ['mist', 'embers'], [mist, embers]);

    mutate?.(pages, { effect: embers, effectsDictionary, textureVar: coalVar, emitter: brazier, particle: cinder });
    const header = Buffer.alloc(16);
    header.write('RSC7'); header.writeUInt32LE(version, 4);
    header.writeUInt32LE((version >>> 4) * 0x10000000 + (1 << 7), 8);
    header.writeUInt32LE((version & 15) * 0x10000000, 12);
    return Buffer.concat([header, deflateRawSync(pages)]);
}

export async function runYptFormatTests(): Promise<void> {
    for (const version of [68, 71]) {
        const file = await inspectYpt(syntheticYpt(version));
        assert.equal(file.name, 'fixture_internal'); assert.equal(file.version, version);
        assert.deepEqual(file.effects.map(effect => [effect.name, effect.hash]), [['embers', assetHash('embers')], ['mist', assetHash('mist')]]);
        const [embers, mist] = file.effects;
        assert.deepEqual(embers.emitters.map(emitter => [emitter.index, emitter.name, emitter.particle]), [[0, 'brazier', 'cinder'], [1, 'rim', 'trail']]);
        assert.deepEqual(embers.emitters.map(emitter => emitter.textures.map(ref => ref.name)), [['coal_tile', 'glow_tile'], ['coal_tile']]);
        assert.deepEqual(mist.emitters, [{ index: 0, name: 'vent', particle: 'haze', textures: [
            { name: 'fog_tile', hash: assetHash('fog_tile'), external: true }, { name: undefined, hash: 0xc001cafe, external: false },
            { name: 'mist_plane_tile', hash: assetHash('mist_plane_tile'), drawable: 'mist_plane' },
        ] }]);
    }
    const unnamed = await inspectYpt(syntheticYpt(68, (pages, { effect }) => pages.writeBigUInt64LE(0n, effect + 0x20)));
    assert.ok(unnamed.effects.some(effect => effect.name === undefined && effect.hash === assetHash('embers')));
    const hashNames = await inspectYpt(syntheticYpt(71, (pages, { emitter, particle }) => {
        pages.writeBigUInt64LE(0n, emitter + 0x20); pages.writeBigUInt64LE(0n, particle + 0x120);
    }));
    const event = hashNames.effects[0].emitters[0];
    assert.equal(Number(event.name), assetHash('brazier')); assert.equal(Number(event.particle), assetHash('cinder'));
    const unicode = await inspectYpt(syntheticYpt(71, (pages, { effect }) => {
        const name = Number(pages.readBigUInt64LE(effect + 0x20) - 0x50000000n);
        pages.write('brûlé\0', name, 'utf8');
    }));
    assert.ok(unicode.effects.some(effect => effect.name === 'brûlé'));
    const empty = await inspectYpt(syntheticYpt(71, pages => pages.writeBigUInt64LE(0n, 0x48)));
    assert.deepEqual(empty.effects, []);
    await assert.rejects(inspectYpt(syntheticYpt(68, (pages, { effect }) => pages.writeUInt16LE(33, effect + 0x40))), /count exceeds its capacity/);
    await assert.rejects(inspectYpt(syntheticYpt(71, (pages, { textureVar }) => pages.writeBigUInt64LE(0x50007fffn, textureVar + 0x28))), /invalid resource pointer/);
    await assert.rejects(inspectYpt(syntheticYpt(68, (pages, { effectsDictionary }) => pages.writeBigUInt64LE(0n, effectsDictionary + 0x30))), /missing a required resource pointer/);
    await assert.rejects(inspectYpt(syntheticYpt(71, (pages, { effectsDictionary, effect }) => {
        const eventList = Number(pages.readBigUInt64LE(effect + 0x38) - 0x50000000n), event = pages.readBigUInt64LE(eventList);
        pages.writeBigUInt64LE(0x50006000n, effect + 0x38); pages.writeUInt16LE(256, effect + 0x40); pages.writeUInt16LE(256, effect + 0x42);
        for (let i = 0; i < 256; i++) { pages.writeBigUInt64LE(event, 0x6000 + i * 8); }
        pages.writeBigUInt64LE(0x50007000n, effectsDictionary + 0x30);
        pages.writeUInt16LE(512, effectsDictionary + 0x38); pages.writeUInt16LE(512, effectsDictionary + 0x3a);
        for (let i = 0; i < 512; i++) { pages.writeBigUInt64LE(0x50000000n + BigInt(effect), 0x7000 + i * 8); }
    })), /inspection limit/);
    await assert.rejects(inspectYpt(syntheticYpt(70)), /version 70 is unsupported/);
    await assert.rejects(inspectYpt(Buffer.from('FXAP')), /escrow/i);

    const single = yptLuaSnippet("dict's", "sparks\\\nblue", false), loop = yptLuaSnippet('custom', 'mist', true);
    assert.ok(single.includes("local dictionary = 'dict\\'s'"));
    assert.ok(single.includes("local effect = 'sparks\\\\\\nblue'"));
    for (const snippet of [single, loop]) {
        assert.match(snippet, /RequestNamedPtfxAsset\(dictionary\)[\s\S]+for _ = 1, 100 do[\s\S]+HasNamedPtfxAssetLoaded\(dictionary\)[\s\S]+Wait\(50\)/);
        assert.match(snippet, /if not HasNamedPtfxAssetLoaded\(dictionary\) then\s+RemoveNamedPtfxAsset\(dictionary\)\s+return/);
        assert.match(snippet, /RemoveNamedPtfxAsset\(dictionary\)\s+end\)$/);
    }
    assert.match(single, /UseParticleFxAsset\(dictionary\)\s+StartParticleFxNonLoopedOnEntity\(effect, PlayerPedId\(\)/);
    assert.doesNotMatch(single, /StopParticleFxLooped/);
    assert.match(loop, /UseParticleFxAsset\(dictionary\)\s+local handle = StartParticleFxLoopedOnEntity\(effect, PlayerPedId\(\)/);
    assert.match(loop, /StopParticleFxLooped\(handle, false\)\s+end\s+RemoveNamedPtfxAsset/);
    console.log('  ok   Legacy and Gen9 YPT effects, emitter links, shader texture references and CfxLua snippets');
}
