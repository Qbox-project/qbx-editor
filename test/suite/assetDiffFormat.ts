import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { compareAssetBytes, MAX_ASSET_DIFF_BYTES, supportsAssetDiff } from '../../src/assetDiffFormat';
import { appendSoundSetMapping, readAudioRel } from '../../src/audioRel';
import { writeGxt2 } from '../../src/gxt2Format';
import { simpleAudioFixture } from './audioRel';
import { mapFixture, syntheticMeta } from './mapFixtures';
import { mapManifestFixture } from './mapManifest';
import { yndFixture } from './yndFormat';
import { syntheticYpt } from './yptFormat';

function resourceEdit(before: Buffer, edit: (pages: Buffer) => void): Buffer {
    const pages = inflateRawSync(before.subarray(16));
    edit(pages);
    return Buffer.concat([before.subarray(0, 16), deflateRawSync(pages)]);
}

async function testText(): Promise<void> {
    const before = writeGxt2(new Map([[3, 'shared'], [2, 'Left'], [4, 'Retired']]));
    const after = writeGxt2(new Map([[5, 'New'], [2, 'Right'], [3, 'shared']]));
    const diff = await compareAssetBytes('lang.GXT2', before, after);
    assert.equal(diff.status, 'ok');
    assert.deepEqual(diff.counts, { added: 1, removed: 1, changed: 1 });
    assert.deepEqual(diff.changes.map(row => [row.key, row.kind, row.before, row.after]), [
        ['Label 0x00000002', 'changed', 'Text: Left', 'Text: Right'],
        ['Label 0x00000004', 'removed', 'Text: Retired', undefined],
        ['Label 0x00000005', 'added', undefined, 'Text: New'],
    ]);
    assert.match((await compareAssetBytes('a.gxt2', after, Buffer.from(after))).summary, /identical/i);
    // Same entries, physically reordered index.
    const shuffled = Buffer.from(after);
    after.copy(shuffled, 8, 16, 24);
    after.copy(shuffled, 16, 8, 16);
    assert.match((await compareAssetBytes('a.gxt2', after, shuffled)).summary, /no semantic changes/i);
    const many = writeGxt2(new Map(Array.from({ length: 720 }, (_, i) => [i, String(i)])));
    const added = await compareAssetBytes('a.gxt2', undefined, many);
    assert.equal(added.counts.added, 720);
    assert.ok(added.changes.length < 720 && added.notes.some(note => note.includes('720')));
    const removed = await compareAssetBytes('a.gxt2', after, undefined);
    assert.match(removed.summary, /file removed/i);
    assert.equal(removed.counts.removed, 3);
    const prefix = 'x'.repeat(8000);
    const long = await compareAssetBytes('a.gxt2', writeGxt2(new Map([[5, prefix + 'départ']])),
        writeGxt2(new Map([[5, prefix + 'arrivée']])));
    assert.match(long.changes[0].before!, /départ/);
    assert.match(long.changes[0].after!, /arrivée/);
    assert.ok(long.changes[0].after!.length < 2000);
}

async function testAudio(): Promise<void> {
    // Unindexed synthetic mono AWC, one three-frame PCM stream and a 20-byte format chunk.
    const bank = Buffer.from('41444154010000ff010000002400000011000040400000600000005524000040010000fa' +
        '03000000ffffffff803e9cff00000000000000000000000000000000e80318fc0000', 'hex');
    const replaced = Buffer.from(bank);
    replaced[replaced.length - 1] = 3;
    const wave = await compareAssetBytes('pack.awc', bank, replaced);
    assert.deepEqual(wave.counts, { added: 0, removed: 0, changed: 1 });
    assert.equal(wave.changes[0].label, 'Stream 0x00000011');
    assert.match(wave.changes[0].after!, /Audio payload: 6 bytes, SHA-256 [\da-f]{64}$/);
    assert.notEqual(wave.changes[0].before, wave.changes[0].after);

    const simple = simpleAudioFixture();
    const set = appendSoundSetMapping(simple, { create: 'set' }, '0xCAFE', 'demo_ping');
    const entry = readAudioRel(set).entries.find(record => record.soundSet)!;
    const extra = appendSoundSetMapping(set, entry, '0xFEED', 'demo_ping');
    const event = await compareAssetBytes('sound.dat54.rel', set, extra);
    assert.deepEqual(await compareAssetBytes('sound.dat', set, extra), event);
    assert.equal(event.format, 'DAT54');
    assert.equal(event.counts.changed, 1);
    assert.match(event.changes[0].label, /Sound set/i);
    assert.match(event.changes[0].after!, /Event 0x0000FEED: 0x/);
    const slotted = Buffer.from(simple);
    slotted[25] = 8;
    assert.equal((await compareAssetBytes('sound.dat54.rel', simple, slotted)).changes[0].after, 'Slot: 8');
    const opaque = Buffer.from(simple);
    opaque.writeUInt32LE(151);
    const game = Buffer.from(opaque);
    game[25] = 9;
    const changed = await compareAssetBytes('game.dat151.rel', opaque, game);
    assert.equal(changed.format, 'DAT151');
    assert.equal(changed.counts.changed, 1);
    assert.match(changed.changes[0].after!, /Payload: .*SHA-256/);

    // Two DAT151 records use the same hash. Reverse their directory, then edit just one body.
    const words = [151, 12, 1, 38, 6, 4, 0, 2, 19, 4, 4, 19, 8, 4, 0, 0];
    const collision = Buffer.alloc(4 * words.length);
    words.forEach((value, i) => collision.writeUInt32LE(value, 4 * i));
    const edited = Buffer.from(collision);
    edited.writeUInt32LE(8, 36);
    edited.writeUInt32LE(4, 48);
    edited[13] = 9;
    const duplicates = await compareAssetBytes('game.dat151.rel', collision, edited);
    assert.deepEqual(duplicates.counts, { added: 0, removed: 0, changed: 1 });
    assert.match(duplicates.changes[0].key, /0x00000013/);
}

async function testMaps(): Promise<void> {
    const road = yndFixture();
    const altered = resourceEdit(road, pages => {
        pages.writeInt16LE(72, 0x11c); // 18 m
        pages[0x8e] = 0x20; // one forward lane, zero backward lanes
        pages.writeUInt16LE(17, 0x92); // redirect the second link to another node
    });
    const nodes = await compareAssetBytes('nodes755.ynd', road, altered);
    assert.equal(nodes.counts.changed, 1);
    const node = nodes.changes[0];
    assert.equal(node.label, 'Node 755:49000');
    assert.match(node.before!, /2 forward, 3 backward lanes/);
    assert.match(node.after!, /Link to 755:300: 1 forward, 0 backward lanes/);
    assert.match(node.after!, /Position: 18,/);
    assert.match(node.after!, /Link to 756:17/);
    const mesh = readFileSync(resolve(__dirname, '../../../test/fixtures/ynv/courtyard.ynv'));
    const moved = resourceEdit(mesh, p => p.writeFloatLE(4, p.readUInt32LE(0x120) - 0x50000000));
    const polygons = await compareAssetBytes('courtyard.ynv', mesh, moved);
    assert.equal(polygons.counts.changed, 2);
    assert.match(polygons.changes[0].before!, /Vertices: \(-20,/);
    assert.match(polygons.changes[0].after!, /Vertices: \(4,/);

    const particles = syntheticYpt();
    const renamed = syntheticYpt(68, (pages, o) => pages.write('hearth\0', pages.readUInt32LE(o.emitter + 0x20) - 0x50000000));
    const effects = await compareAssetBytes('smoke.ypt', particles, renamed);
    assert.equal(effects.counts.changed, 1);
    assert.match(effects.changes[0].label, /embers/);
    assert.match(effects.changes[0].after!, /Emitter 0: hearth/);
    const opaque = syntheticYpt(68, (pages, o) => pages.writeUInt32LE(42, o.effect + 0x70));
    const raw = await compareAssetBytes('smoke.ypt', particles, opaque);
    assert.match(raw.summary, /bytes differ/i);
    assert.match(raw.changes[0].after!, /SHA-256/);

    const ymf = mapManifestFixture();
    const different = Buffer.from(ymf);
    different.write('other_pump_detail', ymf.indexOf('canal_pump_detail'));
    const binding = await compareAssetBytes('map.ymf', ymf, different);
    assert.equal(binding.counts.changed, 1);
    assert.match(binding.changes[0].before!, /HD texture dictionary: canal_pump_detail/);
    assert.match(binding.changes[0].after!, /other_pump_detail/);
    const map = mapFixture();
    const metadata = await compareAssetBytes('data.ymt', syntheticMeta(map), syntheticMeta({ ...map, contentFlags: 121 }));
    assert.equal(metadata.status, 'ok');
    assert.equal(metadata.counts.changed, 1);
    assert.match(metadata.changes[0].label, /contentFlags/);
    assert.match(metadata.changes[0].after!, /121/);
    const xml = (content: string) => Buffer.from('<Meta>' + content + '</Meta>');
    const a = '<Item name="a" x="4"/>', b = '<Item name="b" x="9"/>';
    const xmlDiff = await compareAssetBytes('meta.ymt.xml', xml(a + b), xml(b + a.replace('4', '5')));
    assert.equal(xmlDiff.counts.changed, 1);
    assert.equal(xmlDiff.changes[0].after, '@x: 5');
}

export async function runAssetDiffFormatTests(): Promise<void> {
    for (const ext of ['awc', 'gxt2', 'YND', 'YNV', 'ypt', 'dat', 'dat54.rel', 'ymf', 'ymf.xml', 'ymt', 'ymt.xml']) {
        assert.ok(supportsAssetDiff('a.' + ext));
    }
    assert.equal(supportsAssetDiff('meta.xml'), false);
    assert.equal((await compareAssetBytes('a.dds', Buffer.alloc(0), undefined)).status, 'unsupported');
    assert.equal((await compareAssetBytes('a.awc', undefined, undefined)).status, 'error');
    assert.match((await compareAssetBytes('a.gxt2', undefined, Buffer.alloc(0))).summary, /after.*header/i);
    const oversize = await compareAssetBytes('a.awc', Buffer.alloc(MAX_ASSET_DIFF_BYTES + 1), undefined);
    assert.equal(oversize.status, 'error');
    assert.match(oversize.summary, /Before.*64 MiB/);
    const encrypted = Buffer.from('FXAP');
    assert.equal((await compareAssetBytes('a.ynd', encrypted, encrypted)).status, 'unsupported');
    await testText();
    await testAudio();
    await testMaps();
}
