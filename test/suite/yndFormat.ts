import * as assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { readYnd } from '../../src/yndFormat';

function container(pages: Buffer, systemFlags = 0x08000000, version = 1): Buffer {
    const header = Buffer.alloc(16);
    header.write('RSC7');
    header.writeUInt32LE(version, 4);
    header.writeUInt32LE(systemFlags, 8);
    header.writeUInt32LE(0x10000000, 12);
    return Buffer.concat([header, deflateRawSync(pages)]);
}

function pathPages(): Buffer {
    const pages = Buffer.alloc(512);
    pages.writeBigUInt64LE(0x50000100n, 0x10);
    pages.writeUInt32LE(2, 0x18);
    pages.writeUInt32LE(1, 0x1c);
    pages.writeUInt32LE(1, 0x20);
    pages.writeBigUInt64LE(0x50000080n, 0x28);
    pages.writeUInt32LE(3, 0x30);

    // The first node owns the last two links. Its native ID differs from its array index.
    pages.writeUInt16LE(755, 0x110);
    pages.writeUInt16LE(49000, 0x112);
    pages.writeUInt16LE(1, 0x11a);
    pages.writeInt16LE(-9, 0x11c);
    pages.writeInt16LE(33, 0x11e);
    pages.writeInt16LE(-31, 0x122);
    pages.set([0x08, 0x81], 0x120);
    pages.set([0x14, 0x16, 0x23, 0x4e], 0x124);
    pages.writeUInt16LE(755, 0x138);
    pages.writeUInt16LE(300, 0x13a);
    pages[0x14d] = 8;
    pages.set([0xf3, 0x02, 0x68, 0xbf, 0, 0, 0xa2, 0x11], 0x80);
    pages.set([0xf3, 0x02, 0x2c, 0x01, 0, 0, 0x4f, 0x14], 0x88);
    pages.set([0xf4, 0x02, 0x68, 0xbf, 0, 0, 0x1c, 0x33], 0x90);
    return pages;
}

export function yndFixture(): Buffer {
    return container(pathPages());
}

export async function runYndFormatTests(): Promise<void> {
    const pages = pathPages();
    assert.deepEqual((await readYnd(container(pages))).nodes, [
        { areaId: 755, id: 49000, position: [-2.25, 8.25, -0.96875],
            flags: 'Flags0=0x08, Flags1=0x81, Flags2=0x14, Flags3=0x23, Flags4=0x4e, Flags5=0x06',
            links: [{ areaId: 755, id: 300, forwardLanes: 2, backwardLanes: 3 },
                { areaId: 756, id: 49000, forwardLanes: 0, backwardLanes: 7 }] },
        { areaId: 755, id: 300, position: [0, 0, 0],
            flags: 'Flags0=0x00, Flags1=0x00, Flags2=0x00, Flags3=0x00, Flags4=0x00, Flags5=0x00',
            links: [{ areaId: 755, id: 49000, forwardLanes: 5, backwardLanes: 0 }] },
    ]);
    assert.deepEqual(await readYnd(container(Buffer.alloc(512))), { nodes: [] });
    await assert.rejects(readYnd(container(pages, 0x08000000, 2)), /version 2 is unsupported/);
    const rsc8 = Buffer.alloc(16);
    rsc8.write('RSC8');
    await assert.rejects(readYnd(rsc8), /RSC8/);
    await assert.rejects(readYnd(container(pages.subarray(0, 0x110))), /shorter than its declared system pages/);

    const malformed = (mutate: (buffer: Buffer) => void) => {
        const copy = Buffer.from(pages);
        mutate(copy);
        return readYnd(container(copy));
    };
    await assert.rejects(malformed((p) => p.writeUInt32LE(0xffffffff, 0x18)), /node inspection limit/);
    await assert.rejects(malformed((p) => p.writeUInt32LE(2, 0x1c)), /vehicle and pedestrian/);
    await assert.rejects(malformed((p) => p.writeBigUInt64LE(0n, 0x10)), /missing a required resource pointer/);
    await assert.rejects(malformed((p) => p.writeBigUInt64LE(0x500001f0n, 0x28)), /invalid resource pointer/);
    await assert.rejects(malformed((p) => p.writeBigUInt64LE(0x50000060n, 0x28)), /outside the system data/);
    await assert.rejects(malformed((p) => p.writeBigUInt64LE(0x50000120n, 0x28)), /overlap/);
    await assert.rejects(malformed((p) => p.writeUInt16LE(2, 0x11a)), /outside the link table/);
    const isolated = await malformed((p) => { p[0x125] = 7; p.writeUInt16LE(0xffff, 0x11a); });
    assert.deepEqual(isolated.nodes[0].links, []);

    // Many short ranges can all refer to the same 31 records.
    const repeated = Buffer.alloc(256 * 1024);
    repeated.writeBigUInt64LE(0x50000200n, 0x10);
    repeated.writeUInt32LE(4300, 0x18);
    repeated.writeUInt32LE(4300, 0x20);
    repeated.writeBigUInt64LE(0x50000070n, 0x28);
    repeated.writeUInt32LE(31, 0x30);
    for (let i = 0; i < 4300; i++) { repeated[0x200 + 40 * i + 37] = 31 << 3; }
    await assert.rejects(readYnd(container(repeated, 0x08000009)), /link reference inspection limit/);
}
