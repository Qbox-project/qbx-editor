import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { readYnv } from '../../src/ynvFormat';

// CodeWalker XmlYnv.GetYnv(courtyard.ynv.xml).Save() produced the original binary fixture.
const fixture = path.resolve(__dirname, '../../../test/fixtures/ynv/courtyard.ynv');

function address(pages: Buffer, at: number): number { return pages.readUInt32LE(at) - 0x50000000; }
function listData(pages: Buffer, rootField: number): number {
    return address(pages, address(pages, address(pages, rootField) + 16));
}

export async function runYnvFormatTests(): Promise<void> {
    const bytes = readFileSync(fixture);
    const mesh = await readYnv(bytes);
    assert.equal(mesh.areaId, 1502);
    assert.equal(mesh.polygons.length, 2);
    const [quad, tri] = mesh.polygons;
    assert.deepEqual([quad.id, tri.id], [0, 1]);
    assert.deepEqual(quad.points, [[-20, 12, -1], [-8, 12, 0], [-8, 16, 1], [-20, 16, -1]]);
    assert.deepEqual(tri.points, [[-20, 16, -1], [-8, 16, 1], [-8, 18, 2]]);
    assert.deepEqual(quad.neighbors, [{ areaId: 1503, id: 92 }, { areaId: 1502, id: 1 }]);
    assert.deepEqual(tri.neighbors, [{ areaId: 1502, id: 0 }, { areaId: 1503, id: 93 }, { areaId: 1503, id: 94 }]);
    const boundary = { areaId: 0x3fff, id: 0x3fff };
    assert.deepEqual(quad.edges[0], [boundary, boundary]);
    assert.deepEqual(quad.edges[2], [{ areaId: 1502, id: 0 }, { areaId: 1502, id: 1 }]);
    assert.match(quad.flags, /Footpath, Flat ground/);
    assert.match(tri.flags, /Interior, Cell edge, Slope N/);

    function variant(mutate: (pages: Buffer) => void): Buffer {
        const pages = inflateRawSync(bytes.subarray(16));
        mutate(pages);
        return Buffer.concat([bytes.subarray(0, 16), deflateRawSync(pages)]);
    }

    // Break the single index run inside the quad and place its second part elsewhere on the page.
    const split = variant(pages => {
        const list = address(pages, 0x80), data = listData(pages, 0x80);
        const parts = 0x1e00, offsets = parts + 32, tail = offsets + 16;
        pages.writeBigUInt64LE(BigInt(0x50000000 + parts), list + 16);
        pages.writeBigUInt64LE(BigInt(0x50000000 + offsets), list + 24);
        pages.writeUInt32LE(2, list + 32);
        pages.writeBigUInt64LE(BigInt(0x50000000 + data), parts);
        pages.writeUInt32LE(2, parts + 8);
        pages.writeBigUInt64LE(BigInt(0x50000000 + tail), parts + 16);
        pages.writeUInt32LE(5, parts + 24);
        pages.writeUInt32LE(0, offsets);
        pages.writeUInt32LE(2, offsets + 4);
        pages.copy(pages, tail, data + 4, data + 14);
        pages.fill(0xff, data + 4, data + 14);
    });
    assert.deepEqual(await readYnv(split), mesh);
    const openSide = variant(pages => pages.writeUInt32LE((0x3fff << 5) | 31, listData(pages, 0x88)));
    assert.deepEqual(await readYnv(openSide), mesh);
    const stitch = variant(pages => pages.writeUInt16LE(2 << 5, listData(pages, 0x118) + 2));
    const stitchedMesh = await readYnv(stitch);
    assert.deepEqual(stitchedMesh.polygons[0].points, quad.points.slice(0, 2));
    assert.deepEqual(stitchedMesh.polygons[1], tri);
    const empty = variant(pages => {
        for (const field of [0x70, 0x80, 0x88, 0x118, 0x120]) { pages.writeBigUInt64LE(0n, field); }
        for (const field of [0x90, 0x138, 0x13c]) { pages.writeUInt32LE(0, field); }
    });
    assert.deepEqual(await readYnv(empty), { areaId: 1502, polygons: [] });

    const invalidVersion = Buffer.from(bytes);
    invalidVersion.writeUInt32LE(99, 4);
    await assert.rejects(readYnv(invalidVersion), /version 99 is unsupported/);
    await assert.rejects(readYnv(Buffer.from('<NavMesh/>')), /Unsupported YNV container/);
    await assert.rejects(readYnv(Buffer.from('RSC7')), /YNV resource header is truncated/);
    await assert.rejects(readYnv(Buffer.concat([Buffer.from('RSC8'), Buffer.alloc(12)])), /RSC8.*unsupported/);
    await assert.rejects(readYnv(Buffer.from('FXAP')), /escrow/i);
    await assert.rejects(readYnv(variant(p => p.writeUInt32LE(0, 0x14))), /Unsupported YNV navmesh layout/);
    await assert.rejects(readYnv(variant(p => p.writeUInt32LE(33, 0x94))), /adjacent area table/);
    await assert.rejects(readYnv(variant(p => p.writeUInt32LE(0xffffffff, 0x138))), /vertex count exceeds/);
    await assert.rejects(readYnv(variant(p => p.writeBigUInt64LE(0n, 0x88))), /missing its edge list/);
    await assert.rejects(readYnv(variant(p => p.writeUInt32LE(2, address(p, 0x118) + 32))), /invalid range|invalid resource pointer/);
    await assert.rejects(readYnv(variant(p => p.writeBigUInt64LE(0x50001fffn, address(p, address(p, 0x80) + 16)))), /invalid resource pointer/);
    await assert.rejects(readYnv(variant(p => p.writeFloatLE(NaN, address(p, 0x120)))), /non-finite world bounds/);
    await assert.rejects(readYnv(variant(p => p.writeUInt16LE(0xffff, listData(p, 0x118) + 4))), /invalid corner range/);
    await assert.rejects(readYnv(variant(p => p.writeUInt16LE(5, listData(p, 0x80)))), /missing vertex 5/);
    await assert.rejects(readYnv(variant(p => p.writeUInt32LE(31, listData(p, 0x88)))), /invalid adjacent area slot/);
    await assert.rejects(readYnv(variant(p => p.writeUInt32LE(2 << 5, listData(p, 0x88)))), /missing local polygon 2/);
    console.log('  ok   YNV coordinates, multipart boundaries, polygon flags and area links');
}
