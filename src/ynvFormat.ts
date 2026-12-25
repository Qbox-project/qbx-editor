import { loadResourcePages, type ResourcePages } from './assetResource';

type Point = [number, number, number];
interface PolygonRef { areaId: number; id: number }
interface YnvPolygon {
    id: number;
    points: Point[];
    neighbors: PolygonRef[];
    flags: string;
    /** The two stored references on each outgoing edge, in point order. 0x3fff marks an absent area or polygon. */
    edges: [PolygonRef, PolygonRef][];
}

const NO_POLYGON = 0x3fff;
// Polygon starts and vertex indices are u16. The last polygon can have up to 11 bits of corners.
const MAX_INDEX_COUNT = 0xffff + 0x7ff;
// Independently bound the output when multiple polygons refer to overlapping index ranges.
const MAX_OUTPUT_CORNERS = 128 * 1024;

/** Each navmesh list is split into contiguous runs. Save physical record offsets for logical index lookups. */
function records(pages: ResourcePages, field: number, stride: number, count: number, limit: number, name: string): Uint32Array {
    if (count > limit) { throw new Error(`YNV ${name} count exceeds the inspection limit of ${limit}.`); }
    const list = pages.optionalPointer(field, 48);
    if (list === undefined) {
        if (count) { throw new Error(`YNV is missing its ${name} list.`); }
        return new Uint32Array(0);
    }
    const partCount = pages.u32(list + 32);
    if (count !== pages.u32(list + 8) || partCount > count) { throw new Error(`YNV ${name} list counts are inconsistent.`); }
    const result = new Uint32Array(count);
    let written = 0;
    if (partCount) {
        const parts = pages.pointer(list + 16, partCount * 16);
        const offsets = pages.pointer(list + 24, partCount * 4);
        for (let i = 0; i < partCount; i++) {
            const part = parts + 16 * i;
            const length = pages.u32(part + 8);
            if (!length || length > count - written || pages.u32(offsets + 4 * i) !== written) {
                throw new Error(`YNV ${name} part ${i} has an invalid range.`);
            }
            const start = pages.pointer(part, length * stride);
            pages.need(start, length * stride);
            for (let j = 0; j < length; j++) { result[written++] = start + j * stride; }
        }
    }
    if (written !== count) { throw new Error(`YNV ${name} parts do not cover the declared list.`); }
    return result;
}

function vector(pages: ResourcePages, at: number): Point {
    const value: Point = [pages.f32(at), pages.f32(at + 4), pages.f32(at + 8)];
    if (!value.every(Number.isFinite)) { throw new Error('YNV contains non-finite world bounds.'); }
    return value;
}

const FLAG_LABELS: [number, string][][] = [
    [[0x4, 'Footpath'], [0x8, 'Underground'], [0x40, 'Steep slope'], [0x80, 'Water']],
    [[0x20, 'Path node'], [0x40, 'Interior'], [0x200, 'Flat ground'], [0x400, 'Road'], [0x800, 'Cell edge'],
        [0x1000, 'Train track'], [0x2000, 'Shallow water'], [0x10000, 'Mall footpath']],
    [[1 << 16, 'Slope S'], [1 << 17, 'Slope SE'], [1 << 18, 'Slope E'], [1 << 19, 'Slope NE'],
        [1 << 20, 'Slope N'], [1 << 21, 'Slope NW'], [1 << 22, 'Slope W'], [1 << 23, 'Slope SW']],
];

function polygonFlags(pages: ResourcePages, at: number): string {
    const words = [pages.u16(at), pages.u32(at + 36), pages.u32(at + 40)];
    const labels = FLAG_LABELS.flatMap((group, i) => group.filter(([mask]) => words[i] & mask).map(([, label]) => label));
    const raw = words.map((value) => '0x' + value.toString(16)).join(' / ');
    return labels.length ? `${labels.join(', ')} (${raw})` : raw;
}

function edgeRef(packed: number, areas: number[], owner: number, polygonCount: number): PolygonRef {
    const slot = packed & 31;
    const id = (packed >>> 5) & NO_POLYGON;
    // An open side can use an unassigned area slot. CodeWalker resolves it to the boundary marker.
    if (slot >= areas.length && id !== NO_POLYGON) { throw new Error('YNV edge references an invalid adjacent area slot.'); }
    const areaId = areas[slot] ?? NO_POLYGON;
    if (areaId === owner && id !== NO_POLYGON && id >= polygonCount) {
        throw new Error(`YNV edge references missing local polygon ${id}.`);
    }
    return { areaId, id };
}

/** Reads polygon surfaces and edge adjacency from an RSC7 v2 YNV. Neighbors are distinct and exclude self and boundary markers. */
export async function readYnv(bytes: Buffer): Promise<{ areaId: number; polygons: YnvPolygon[] }> {
    const magic = bytes.toString('latin1', 0, 4);
    if (magic !== 'RSC7' && magic !== 'RSC8' && magic !== 'FXAP') {
        throw new Error('Unsupported YNV container. Expected an RSC7 version 2 navmesh.');
    }
    if (magic !== 'FXAP' && bytes.length < 16) { throw new Error('YNV resource header is truncated.'); }
    const pages = await loadResourcePages(bytes, 'YNV', [2]);
    if (pages.system < 368) { throw new Error('YNV navmesh header is truncated.'); }
    const layout = pages.u32(0x14);
    if (layout !== 0x10011) { throw new Error(`Unsupported YNV navmesh layout 0x${layout.toString(16)}.`); }
    const areaId = pages.u32(0x140), areaCount = pages.u32(0x94);
    if (areaCount > 32) { throw new Error('YNV adjacent area table exceeds 32 entries.'); }
    const areas = Array.from({ length: areaCount }, (_, i) => pages.u32(0x98 + 4 * i));
    const indexCount = pages.u32(0x90);
    const vertices = records(pages, 0x70, 6, pages.u32(0x138), 0x10000, 'vertex');
    const indices = records(pages, 0x80, 2, indexCount, MAX_INDEX_COUNT, 'index');
    const edges = records(pages, 0x88, 8, indexCount, MAX_INDEX_COUNT, 'edge');
    const polyRecords = records(pages, 0x118, 48, pages.u32(0x13c), NO_POLYGON, 'polygon');
    const sector = pages.optionalPointer(0x120, 96);
    const origin: Point = sector === undefined ? [0, 0, 0] : vector(pages, sector);
    const size = vector(pages, 0x60);
    if (size.some((axis) => axis < 0)) { throw new Error('YNV contains negative world bounds.'); }

    const points = Array.from(vertices, (at): Point => [
        origin[0] + pages.u16(at) / 65535 * size[0],
        origin[1] + pages.u16(at + 2) / 65535 * size[1],
        origin[2] + pages.u16(at + 4) / 65535 * size[2],
    ]);
    const polygons: YnvPolygon[] = [];
    let corners = 0;
    for (const [id, at] of polyRecords.entries()) {
        const count = pages.u16(at + 2) >>> 5, first = pages.u16(at + 4);
        // DLC cells include two-corner polygons that stitch adjacent surfaces together.
        if (count < 2 || first + count > indexCount) { throw new Error(`YNV polygon ${id} has an invalid corner range.`); }
        corners += count;
        if (corners > MAX_OUTPUT_CORNERS) { throw new Error('YNV polygon corners exceed the inspection limit.'); }
        const poly: YnvPolygon = { id, points: [], edges: [], neighbors: [], flags: polygonFlags(pages, at) };
        const seen = new Set<number>();
        for (let i = first; i < first + count; i++) {
            const vertex = pages.u16(indices[i]);
            if (vertex >= points.length) { throw new Error(`YNV polygon ${id} references missing vertex ${vertex}.`); }
            poly.points.push(points[vertex]);
            const firstSide = edgeRef(pages.u32(edges[i]), areas, areaId, polyRecords.length);
            const secondSide = edgeRef(pages.u32(edges[i] + 4), areas, areaId, polyRecords.length);
            const sides: [PolygonRef, PolygonRef] = [firstSide, secondSide];
            poly.edges.push(sides);
            for (const ref of sides) {
                if (ref.id === NO_POLYGON || ref.areaId === NO_POLYGON || (ref.areaId === areaId && ref.id === id)) { continue; }
                const key = ref.areaId * 0x4000 + ref.id;
                if (!seen.has(key)) { poly.neighbors.push(ref); seen.add(key); }
            }
        }
        polygons.push(poly);
    }
    return { areaId, polygons };
}
