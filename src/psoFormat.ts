import { hashName } from './metaFormat';

export const MAX_PSO_BYTES = 32 * 1024 * 1024;
const MAX_SECTIONS = 128, MAX_BLOCKS = 4095, MAX_ARRAY_ITEMS = 250_000;
const MAX_STRINGS = 65_536, MAX_STRING_BYTES = 4096;

export interface PsoBlock { type: number; offset: number; length: number }
export interface PsoFile {
    /** All offsets in blocks and arrays are relative to the start of PSIN, including its header. */
    data: Buffer; root: PsoBlock; blocks: PsoBlock[]; sections: Map<string, Buffer>; names: Map<number, string>;
    array(at: number, stride: number, expectedType?: number): { offset: number; count: number };
}

function readSections(bytes: Buffer): Map<string, Buffer> {
    if (bytes.length > MAX_PSO_BYTES) { throw new Error('PSO exceeds the 32 MiB inspection limit.'); }
    if (bytes.toString('latin1', 0, 4) !== 'PSIN') { throw new Error('Expected a PSO file beginning with PSIN.'); }
    const sections = new Map<string, Buffer>();
    for (let at = 0; at < bytes.length;) {
        if (at + 8 > bytes.length) { throw new Error('Truncated PSO section header.'); }
        const tag = bytes.toString('latin1', at, at + 4), length = bytes.readUInt32BE(at + 4);
        if (length < 8 || at + length > bytes.length) { throw new Error(`Invalid length for PSO section ${tag}.`); }
        if (sections.has(tag)) { throw new Error(`Duplicate PSO section ${tag}.`); }
        if (sections.size >= MAX_SECTIONS) { throw new Error('PSO section count exceeds the inspection limit.'); }
        sections.set(tag, bytes.subarray(at, at + length));
        at += length;
    }
    return sections;
}

function readNames(sections: Map<string, Buffer>): Map<number, string> {
    const names = new Map<number, string>();
    let strings = 0;
    for (const tag of ['STRF', 'STRS']) {
        const section = sections.get(tag);
        if (!section) { continue; }
        for (let at = 8; at < section.length;) {
            const end = section.indexOf(0, at);
            if (end < 0 || end - at > MAX_STRING_BYTES) { throw new Error(`Invalid or oversized string in PSO ${tag}.`); }
            if (++strings > MAX_STRINGS) { throw new Error('PSO string count exceeds the inspection limit.'); }
            if (end > at) {
                const name = section.toString('utf8', at, end);
                names.set(hashName(name), name);
                names.set(hashName(name.toLowerCase()), name);
            }
            at = end + 1;
        }
    }
    return names;
}

export function readPso(bytes: Buffer): PsoFile {
    const sections = readSections(bytes), data = sections.get('PSIN')!, map = sections.get('PMAP');
    if (!map || map.length < 16) { throw new Error('PSO is missing its PMAP block table.'); }
    const rootId = map.readUInt32BE(8);
    let count = map.readInt16BE(12), table = 16;
    // The extended PMAP header places the block count after the original header.
    if (count <= 0) {
        if (map.length < 24) { throw new Error('Truncated extended PMAP header.'); }
        count = map.readUInt16BE(16); table = 24;
    }
    if (count > MAX_BLOCKS || table + count * 16 > map.length || rootId < 1 || rootId > count) {
        throw new Error('Invalid PSO block count or root block ID.');
    }
    const blocks: PsoBlock[] = [];
    for (let i = 0; i < count; i++) {
        const entry = table + 16 * i, type = map.readUInt32BE(entry);
        const offset = map.readUInt32BE(entry + 4), length = map.readUInt32BE(entry + 12);
        if (offset < 8 || offset + length > data.length) { throw new Error(`PSO block ${i + 1} extends outside PSIN.`); }
        blocks.push({ type, offset, length });
    }

    let remainingItems = MAX_ARRAY_ITEMS;
    function array(at: number, stride: number, expectedType?: number): { offset: number; count: number } {
        if (!Number.isSafeInteger(at) || at < 8 || at + 16 > data.length || !Number.isSafeInteger(stride) || stride < 1) {
            throw new Error('Invalid PSO array descriptor.');
        }
        // PSO stores its pointer in two big-endian words, with the low word first.
        const packed = data.readUInt32BE(at), count = data.readUInt16BE(at + 8);
        if (!count) { return { offset: 0, count: 0 }; }
        const block = blocks[(packed & 0xfff) - 1], relative = packed >>> 12;
        if (!block || (expectedType !== undefined && block.type !== expectedType) || relative + count * stride > block.length) {
            throw new Error('PSO array points outside its block or to the wrong block type.');
        }
        remainingItems -= count;
        if (remainingItems < 0) { throw new Error('PSO arrays exceed the inspection budget.'); }
        return { offset: block.offset + relative, count };
    }
    return { data, blocks, root: blocks[rootId - 1], sections, names: readNames(sections), array };
}
