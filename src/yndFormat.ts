import { MAX_ASSET_BYTES } from './assetFormats';
import { loadResourcePages, type ResourcePages } from './assetResource';

export interface YndLink {
    areaId: number;
    id: number;
    forwardLanes: number;
    backwardLanes: number;
}

export interface YndNode {
    areaId: number;
    id: number;
    position: [number, number, number];
    flags: string;
    links: YndLink[];
}

// CodeWalker's NodeDictionary, Node and NodeLink layouts for YND resource version 1.
const ROOT_SIZE = 0x70;
const NODE_SIZE = 0x28;
const LINK_SIZE = 8;
const MAX_NODES = 65_536;
const MAX_LINK_REFERENCES = 131_072;

function systemTable(pages: ResourcePages, field: number, count: number, stride: number): number {
    if (count === 0) { return 0; }
    const length = count * stride;
    const start = pages.pointer(field, length);
    if (start < ROOT_SIZE || start + length > pages.system) {
        throw new Error('YND table lies outside the system data following its dictionary.');
    }
    return start;
}

export async function readYnd(bytes: Buffer): Promise<{ nodes: YndNode[] }> {
    if (bytes.length > MAX_ASSET_BYTES) { throw new Error('YND exceeds the 64 MiB input limit.'); }
    const pages = await loadResourcePages(bytes, 'YND', [1]);
    pages.need(0, ROOT_SIZE);
    const nodeCount = pages.u32(0x18);
    const linkCount = pages.u32(0x30);
    if (nodeCount > MAX_NODES) { throw new Error('YND exceeds the 65,536-node inspection limit.'); }
    if (pages.u32(0x1c) + pages.u32(0x20) !== nodeCount) {
        throw new Error('YND vehicle and pedestrian node counts do not sum to the node count.');
    }
    const nodeTable = systemTable(pages, 0x10, nodeCount, NODE_SIZE);
    const linkTable = systemTable(pages, 0x28, linkCount, LINK_SIZE);
    if (nodeCount && linkCount && nodeTable < linkTable + linkCount * LINK_SIZE && linkTable < nodeTable + nodeCount * NODE_SIZE) {
        throw new Error('YND node and link tables overlap.');
    }

    const nodes: YndNode[] = [];
    let references = 0;
    for (let index = 0; index < nodeCount; index++) {
        const at = nodeTable + index * NODE_SIZE;
        const firstLink = pages.u16(at + 0x1a);
        const linkCountFlags = pages.u8(at + 0x25);
        const count = linkCountFlags >>> 3;
        if (count && firstLink + count > linkCount) { throw new Error(`YND node at index ${index} references links outside the link table.`); }
        // Bound the output even when many nodes reference the same link range.
        references += count;
        if (references > MAX_LINK_REFERENCES) { throw new Error('YND exceeds the 131,072-link reference inspection limit.'); }
        const links: YndLink[] = [];
        for (let i = 0; i < count; i++) {
            const link = linkTable + (firstLink + i) * LINK_SIZE;
            const lanes = pages.u8(link + 6);
            links.push({
                areaId: pages.u16(link), id: pages.u16(link + 2),
                forwardLanes: (lanes >>> 5) & 7, backwardLanes: (lanes >>> 2) & 7,
            });
        }
        // CodeWalker XML exposes the low three LinkCountFlags bits as Flags5.
        const flags = [pages.u8(at + 0x20), pages.u8(at + 0x21), pages.u8(at + 0x24),
            pages.u8(at + 0x26), pages.u8(at + 0x27), linkCountFlags & 7];
        nodes.push({
            areaId: pages.u16(at + 0x10), id: pages.u16(at + 0x12),
            position: [pages.i16(at + 0x1c) / 4, pages.i16(at + 0x1e) / 4, pages.i16(at + 0x22) / 32],
            flags: flags.map((value, i) => `Flags${i}=0x${value.toString(16).padStart(2, '0')}`).join(', '),
            links,
        });
    }
    return { nodes };
}
