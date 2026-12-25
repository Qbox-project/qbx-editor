import { TextDecoder } from 'node:util';
import { assetHash } from './assetInventory';

// CodeWalker.Core/GameFiles/FileTypes/Gxt2File.cs, Gxt2File.Load and Save.
const MAGIC = 0x47585432;
export const MAX_GXT2_BYTES = 64 * 1024 * 1024;
export const MAX_GXT2_ENTRIES = 500_000;
export const MAX_GXT2_TEXT_BYTES = 256 * 1024;
export const MAX_GXT2_QUERY = 256;
export const GXT2_PAGE_SIZE = 60;

export function formatGxt2Hash(hash: number): string {
    return '0x' + hash.toString(16).toUpperCase().padStart(8, '0');
}

export function gxt2Key(input: string): { hash: number; label?: string } {
    const key = input.trim();
    if (/^0x/i.test(key)) {
        if (!/^0x[\da-f]{1,8}$/i.test(key)) { throw new Error('Enter a 32-bit hexadecimal hash, such as 0xB779A091.'); }
        return { hash: Number.parseInt(key.slice(2), 16) };
    }
    if (!key || key.length > MAX_GXT2_QUERY || /[^\x20-\x7e]/.test(key)) {
        throw new Error('Enter a printable ASCII label of up to 256 characters or a hexadecimal hash.');
    }
    return { hash: assetHash(key), label: key };
}

export function gxt2TextLength(text: string): number {
    if (text.length > MAX_GXT2_TEXT_BYTES) { throw new Error('A GXT2 text record exceeds 256 KiB.'); }
    if (text.includes('\0')) { throw new Error('A GXT2 text record cannot contain a NUL character.'); }
    if (/[\uD800-\uDFFF]/u.test(text)) { throw new Error('A GXT2 text record contains an unpaired Unicode surrogate.'); }
    const length = Buffer.byteLength(text, 'utf8');
    if (length > MAX_GXT2_TEXT_BYTES) { throw new Error('A GXT2 text record exceeds 256 KiB.'); }
    return length;
}

export function checkGxt2Size(count: number, size: number): void {
    if (count > MAX_GXT2_ENTRIES) { throw new Error('GXT2 entry count exceeds 500,000.'); }
    if (size > MAX_GXT2_BYTES) { throw new Error('GXT2 data exceeds the 64 MiB limit.'); }
}

export interface Gxt2Table { entries: Map<number, string>; encodedSize: number }

export function readGxt2(bytes: Buffer): Gxt2Table {
    checkGxt2Size(0, bytes.length);
    if (bytes.length < 16 || bytes.readUInt32LE(0) !== MAGIC) { throw new Error('Invalid GXT2 header.'); }
    const count = bytes.readUInt32LE(4), strings = 16 + 8 * count;
    checkGxt2Size(count, strings);
    if (strings > bytes.length || bytes.readUInt32LE(strings - 8) !== MAGIC) { throw new Error('Invalid GXT2 index or text block marker.'); }
    if (bytes.readUInt32LE(strings - 4) !== bytes.length) { throw new Error('The declared GXT2 end offset differs from the file length.'); }

    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    const entries = new Map<number, string>();
    let encodedSize = strings;
    for (let i = 0; i < count; i++) {
        const index = 8 + 8 * i, hash = bytes.readUInt32LE(index), offset = bytes.readUInt32LE(index + 4);
        if (entries.has(hash)) { throw new Error(`Duplicate GXT2 hash ${formatGxt2Hash(hash)}.`); }
        if (offset < strings || offset >= bytes.length) { throw new Error('GXT2 text offset is outside the text block.'); }
        const range = bytes.subarray(offset, offset + MAX_GXT2_TEXT_BYTES + 1), length = range.indexOf(0);
        if (length < 0) { throw new Error('Unterminated GXT2 text record or text exceeds 256 KiB.'); }
        // Offsets can share or overlap strings. Bound their expanded size before decoding each reference.
        encodedSize += length + 1;
        checkGxt2Size(count, encodedSize);
        try { entries.set(hash, decoder.decode(range.subarray(0, length))); }
        catch { throw new Error(`Invalid UTF-8 in GXT2 record ${formatGxt2Hash(hash)}.`); }
    }
    return { entries, encodedSize };
}

export function writeGxt2(entries: ReadonlyMap<number, string>): Buffer {
    const strings = 16 + 8 * entries.size;
    let end = strings;
    checkGxt2Size(entries.size, end);
    for (const [hash, text] of entries) {
        if (!Number.isInteger(hash) || hash < 0 || hash > 0xffffffff) { throw new Error('Invalid unsigned GXT2 hash.'); }
        end += gxt2TextLength(text) + 1;
        checkGxt2Size(entries.size, end);
    }
    const bytes = Buffer.alloc(end);
    bytes.writeUInt32LE(MAGIC, 0);
    bytes.writeUInt32LE(entries.size, 4);
    bytes.writeUInt32LE(MAGIC, strings - 8);
    bytes.writeUInt32LE(end, strings - 4);
    let index = 8, offset = strings;
    for (const hash of [...entries.keys()].sort((a, b) => a - b)) {
        bytes.writeUInt32LE(hash, index);
        bytes.writeUInt32LE(offset, index + 4);
        offset += bytes.write(entries.get(hash)!, offset, 'utf8') + 1;
        index += 8;
    }
    return bytes;
}

export type Gxt2Difference = 'missing' | 'extra' | 'changed' | 'equal';
export type Gxt2Filter = Gxt2Difference | 'all';
export function gxt2Difference(current: string | undefined, compared: string | undefined): Gxt2Difference {
    if (current === undefined) { return 'extra'; }
    if (compared === undefined) { return 'missing'; }
    return current === compared ? 'equal' : 'changed';
}

export function searchGxt2(entries: ReadonlyMap<number, string>, other: ReadonlyMap<number, string> | undefined,
    labels: ReadonlyMap<number, string>, query: string, filter: Gxt2Filter) {
    const needle = query.slice(0, MAX_GXT2_QUERY).trim().toLowerCase();
    let exactHash: number | undefined;
    if (needle) {
        try { exactHash = gxt2Key(needle).hash; } catch { /* Unicode text and partial hashes are searchable. */ }
    }
    const counts = { missing: 0, extra: 0, changed: 0, equal: 0 };
    const matches: number[] = [];
    function visit(hash: number, current: string | undefined, compared: string | undefined): void {
        if (other) {
            const difference = gxt2Difference(current, compared);
            counts[difference]++;
            if (filter !== 'all' && filter !== difference) { return; }
        }
        if (!needle || hash === exactHash || formatGxt2Hash(hash).toLowerCase().includes(needle)
            || labels.get(hash)?.toLowerCase().includes(needle) || current?.toLowerCase().includes(needle)
            || compared?.toLowerCase().includes(needle)) { matches.push(hash); }
    }
    for (const [hash, current] of entries) { visit(hash, current, other?.get(hash)); }
    if (other) {
        for (const [hash, compared] of other) { if (!entries.has(hash)) { visit(hash, undefined, compared); } }
    }
    return { matches: matches.sort((a, b) => a - b), counts };
}
