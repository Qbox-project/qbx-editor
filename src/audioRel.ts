import { MAX_ASSET_BYTES } from './assetFormats';
import { assetHash } from './assetInventory';
import { isAudioRelFamily } from './audioPaths';

export const MAX_AUDIO_REL_BYTES = MAX_ASSET_BYTES;
const MAX_ENTRIES = 250_000;
const MAX_REFERENCES = 1_000_000;
const DATA_START = 8;
const SOUND_HEADER_FIELD_SIZES = [4, 2, 2, 2, 2, 2, 2, 2, 2, 2, 4, 4, 2, 2, 2, 4, 2, 2, 2, 2, 4, 2, 1, 1, 1, 4, 4, 2, 2, 2, 2, 2];

export interface SoundSetEvent { eventHash: number; soundHash: number }
export type SoundSetTarget = { create: string } | { hash: number; offset: number; length: number };

export interface AudioRelEntry {
    hash: number;
    name?: string;
    type: number;
    /** Relative to the start of the REL data block. */
    offset: number;
    length: number;
    simpleSound?: { container: number; containerName?: string; wave: number; slot: number };
    soundSet?: { events: SoundSetEvent[] };
}
export interface AudioRel {
    family: number;
    version: number;
    entries: AudioRelEntry[];
    readOnly?: string;
}
interface RelLayout extends AudioRel {
    dataLength: number;
    eventCount: number;
    names: Buffer;
    paths: Map<number, string>;
    hashes: number[];
    packs: number[];
}

function requireLayout(condition: boolean, problem: string): asserts condition {
    if (!condition) { throw new Error(`Invalid audio REL: ${problem}.`); }
}

export function audioHash(value: string): number {
    const text = value.trim();
    if (/^(0x|hash_)/i.test(text)) {
        if (!/^(?:0x|hash_)[\da-f]{1,8}$/i.test(text)) { throw new Error('Enter a 32-bit hexadecimal hash.'); }
        return parseInt(text.replace(/^(0x|hash_)/i, ''), 16);
    }
    if (!text || text.length > 1024 || /[^\x20-\x7e]/.test(text)) { throw new Error('Enter a printable ASCII name (up to 1,024 characters).'); }
    return assetHash(text);
}

function readPaths(table: Buffer): Map<number, string> {
    requireLayout(table.length >= 8, 'missing container path count');
    const count = table.readUInt32LE(4);
    const strings = 8 + count * 4;
    requireLayout(count <= MAX_ENTRIES && strings <= table.length, 'invalid container path count');
    const paths = new Map<number, string>();
    let position = strings;
    for (let i = 0; i < count; i++) {
        requireLayout(table.readUInt32LE(8 + i * 4) === position - strings, 'invalid container path offset');
        const end = table.indexOf(0, position);
        requireLayout(end >= position, 'unterminated container path');
        if (end > position && end - position <= 1024) {
            const name = table.toString('latin1', position, end);
            if (!/[^\x20-\x7e]/.test(name)) {
                paths.set(assetHash(name), name);
                // ContainerPaths commonly stores pack\bank while a SimpleSound references
                // the hash of pack/bank. Resolve either spelling in existing files.
                const container = name.replaceAll('\\', '/');
                if (container !== name) { paths.set(assetHash(container), container); }
            }
        }
        position = end + 1;
    }
    requireLayout(position === table.length, 'unexpected container path data');
    return paths;
}

/** DAT54 uses a field mask for its variable length sound header. A byte of AA suppresses that entire group. */
function soundPayloadOffset(record: Buffer): number {
    let payload = 5;
    for (let i = 0; i < SOUND_HEADER_FIELD_SIZES.length; i++) {
        const mask = record[1 + (i >>> 3)];
        if (mask !== 0xaa && (mask & (1 << (i % 8)))) { payload += SOUND_HEADER_FIELD_SIZES[i]; }
    }
    return payload;
}

function simpleFields(record: Buffer, paths: Map<number, string>): AudioRelEntry['simpleSound'] {
    const payload = soundPayloadOffset(record);
    if (payload + 9 !== record.length) { return undefined; }
    const container = record.readUInt32LE(payload);
    return { container, containerName: paths.get(container), wave: record.readUInt32LE(payload + 4), slot: record[payload + 8] };
}

function soundSetFields(record: Buffer, remainingEvents: number): AudioRelEntry['soundSet'] {
    const payload = soundPayloadOffset(record);
    if (payload + 4 > record.length) { return undefined; }
    const count = record.readInt32LE(payload);
    if (count < 0 || payload + 4 + count * 8 !== record.length) { return undefined; }
    requireLayout(count <= remainingEvents, 'too many sound set events');
    const events: SoundSetEvent[] = [];
    for (let offset = payload + 4; offset < record.length; offset += 8) {
        events.push({ eventHash: record.readUInt32LE(offset), soundHash: record.readUInt32LE(offset + 4) });
    }
    return { events };
}

function layout(bytes: Buffer): RelLayout {
    if (bytes.length > MAX_AUDIO_REL_BYTES) { throw new Error('Audio REL files are limited to 64 MiB.'); }
    let position = 0;
    function word(): number {
        requireLayout(position + 4 <= bytes.length, 'truncated integer');
        const value = bytes.readUInt32LE(position);
        position += 4;
        return value;
    }
    const family = word();
    if (!isAudioRelFamily(family)) { throw new Error('This file is not a supported GTA audio REL dictionary.'); }
    const dataLength = word();
    requireLayout(dataLength >= 4 && DATA_START + dataLength <= bytes.length, 'invalid data block length');
    const version = word();
    position = DATA_START + dataLength;
    const nameStart = position;
    const nameLength = word();
    requireLayout(nameLength >= 4 && position + nameLength <= bytes.length, 'invalid container path table length');
    position += nameLength;
    const names = bytes.subarray(nameStart, position);
    const paths = readPaths(names);
    const count = word();
    requireLayout(count <= MAX_ENTRIES, 'too many records');
    // The configuration form has an empty path table and a marker before its string index.
    const config = family === 4 && nameLength === 4 && count > 0 && position + 4 <= bytes.length && bytes.readUInt32LE(position) === 2524;
    if (config) { position += 4; }
    else { requireLayout(position + count * 12 <= bytes.length, 'truncated hash index'); }
    const entries: AudioRelEntry[] = [];
    let remainingEvents = MAX_REFERENCES;
    for (let i = 0; i < count; i++) {
        let name: string | undefined, hash: number;
        if (config) {
            requireLayout(position < bytes.length, 'truncated DAT4 name');
            const size = bytes[position++];
            requireLayout(size > 0 && position + size <= bytes.length, 'invalid DAT4 name length');
            name = bytes.toString('latin1', position, position + size).replace(/\0$/, '');
            requireLayout(!/[^\x20-\x7e]/.test(name), 'invalid DAT4 name');
            position += size;
            hash = assetHash(name);
        } else {
            hash = word();
            name = paths.get(hash);
        }
        const offset = word(), length = word();
        requireLayout(offset >= 4 && length > 0 && offset + length <= dataLength, 'record outside the data block');
        const start = DATA_START + offset;
        const type = family === 4 && !config ? 0 : bytes[start];
        const entry: AudioRelEntry = { hash, name, offset, length, type };
        if (family === 54 && type === 12) { entry.simpleSound = simpleFields(bytes.subarray(start, start + length), paths); }
        if (family === 54 && type === 32) {
            entry.soundSet = soundSetFields(bytes.subarray(start, start + length), remainingEvents);
            remainingEvents -= entry.soundSet?.events.length ?? 0;
        }
        entries.push(entry);
    }
    const physical = entries.slice().sort((a, b) => a.offset - b.offset);
    for (let i = 1; i < physical.length; i++) {
        requireLayout(physical[i - 1].offset + physical[i - 1].length <= physical[i].offset, 'overlapping records');
    }
    function referenceTable(pack: boolean): number[] {
        const size = word();
        requireLayout(size <= MAX_REFERENCES && position + size * 4 <= bytes.length, 'invalid reference table length');
        const references: number[] = [];
        for (let i = 0; i < size; i++) {
            const address = word();
            const offset = address - DATA_START;
            // References use absolute file positions. A four-byte field must fit entirely inside one record.
            let low = 0, high = physical.length;
            while (low < high) {
                const mid = (low + high) >>> 1;
                if (physical[mid].offset <= offset) { low = mid + 1; } else { high = mid; }
            }
            const owner = physical[low - 1];
            requireLayout(!!owner && offset + 4 <= owner.offset + owner.length, 'reference outside a record');
            if (family === 4 && !config && offset === owner.offset + (pack ? 4 : 0)) { owner.type = pack ? 8 : 4; }
            references.push(address);
        }
        return references;
    }
    const hashes = referenceTable(false), packs = referenceTable(true);
    let readOnly: string | undefined;
    if (family === 4) { readOnly = 'DAT4 speech and configuration dictionaries are read-only.'; }
    else if (position !== bytes.length) { readOnly = 'This dictionary has additional data after its reference tables.'; }
    return { family, version, entries, readOnly, dataLength, eventCount: MAX_REFERENCES - remainingEvents, names, paths, hashes, packs };
}

export function readAudioRel(bytes: Buffer): AudioRel {
    const { family, version, entries, readOnly } = layout(bytes);
    return { family, version, entries, readOnly };
}

function alignment(family: number, type: number): number {
    if (family >= 149) {
        if ([35, 37, 38, 101].includes(type)) { return 16; }
        if ([2, 3, 11, 14, 17, 29, 32, 41, 62, 64, 70].includes(type)) { return 4; }
    }
    if (family === 10 || (family === 15 && [0, 5, 6, 7, 8].includes(type))) { return 4; }
    return 1;
}

function withContainerPath(rel: RelLayout, path: string, hash: number): Buffer {
    if (rel.paths.has(hash)) { return rel.names; }
    if (/^(0x|hash_)/i.test(path)) { throw new Error('Enter the container path so it can be registered in this dictionary.'); }
    const source = rel.names;
    const count = source.readUInt32LE(4);
    requireLayout(count < MAX_ENTRIES, 'container path count limit reached');
    const strings = 8 + count * 4;
    const result = Buffer.alloc(source.length + 4 + path.length + 1);
    source.copy(result, 0, 0, strings);
    result.writeUInt32LE(result.length - 4, 0);
    result.writeUInt32LE(count + 1, 4);
    result.writeUInt32LE(source.length - strings, strings);
    source.copy(result, strings + 4, strings);
    result.write(path, source.length + 4, 'ascii');
    return result;
}

interface NewRecord { data: Buffer; hashRefs: number[]; packRefs: number[] }

type IndexEntry = Pick<AudioRelEntry, 'hash' | 'offset' | 'length'>;

/** Allocate a dictionary with its final index and relocations. The caller fills the data block. */
function encodeLayout(family: number, dataLength: number, names: Buffer, entries: IndexEntry[], hashes: number[], packs: number[]): Buffer {
    requireLayout(hashes.length <= MAX_REFERENCES && packs.length <= MAX_REFERENCES, 'reference count limit reached');
    // The game searches the hash index with the low byte first, then the upper 24 bits.
    const indexKey = (value: number) => ((value >>> 8) | (value << 24)) >>> 0;
    entries.sort((a, b) => indexKey(a.hash) - indexKey(b.hash));
    const length = DATA_START + dataLength + names.length + 12 + entries.length * 12 + (hashes.length + packs.length) * 4;
    if (length > MAX_AUDIO_REL_BYTES) { throw new Error('Adding this entry would exceed the 64 MiB audio REL limit.'); }
    const result = Buffer.alloc(length);
    result.writeUInt32LE(family, 0);
    result.writeUInt32LE(dataLength, 4);
    names.copy(result, DATA_START + dataLength);
    let position = DATA_START + dataLength + names.length;
    const word = (value: number) => { position = result.writeUInt32LE(value, position); };
    word(entries.length);
    for (const entry of entries) { word(entry.hash); word(entry.offset); word(entry.length); }
    for (const table of [hashes, packs]) { word(table.length); for (const address of table) { word(address); } }
    return result;
}

function append(bytes: Buffer, rel: RelLayout, name: string, record: NewRecord, names: Buffer): Buffer {
    const hash = audioHash(name);
    if (rel.entries.some(entry => entry.hash === hash)) { throw new Error('An entry with that name or hash already exists.'); }
    requireLayout(rel.entries.length < MAX_ENTRIES, 'record count limit reached');
    const boundary = alignment(rel.family, record.data[0]);
    const offset = Math.ceil(rel.dataLength / boundary) * boundary;
    const relocated = (refs: number[]) => refs.map(address => DATA_START + offset + address);
    const entries = [...rel.entries, { hash, offset, length: record.data.length }];
    const hashes = rel.hashes.concat(relocated(record.hashRefs));
    const packs = rel.packs.concat(relocated(record.packRefs));
    const result = encodeLayout(rel.family, offset + record.data.length, names, entries, hashes, packs);
    bytes.copy(result, DATA_START, DATA_START, DATA_START + rel.dataLength);
    record.data.copy(result, DATA_START + offset);
    return result;
}

export function appendAudioRelEntry(bytes: Buffer, sourceHash: number, name: string, offset?: number): Buffer {
    const rel = layout(bytes);
    if (rel.readOnly) { throw new Error(rel.readOnly); }
    const matches = rel.entries.filter(entry => entry.hash === sourceHash && (offset === undefined || entry.offset === offset));
    if (matches.length > 1) { throw new Error('Multiple entries have that hash. Select a specific record to copy.'); }
    const source = matches[0];
    if (!source) { throw new Error('The selected source entry no longer exists.'); }
    requireLayout(rel.eventCount + (source.soundSet?.events.length ?? 0) <= MAX_REFERENCES, 'too many sound set events');
    const start = DATA_START + source.offset, end = start + source.length;
    const relative = (table: number[]) => table.filter(address => address >= start && address < end).map(address => address - start);
    return append(bytes, rel, name, { data: bytes.subarray(start, end), hashRefs: relative(rel.hashes), packRefs: relative(rel.packs) }, rel.names);
}

export function appendSimpleSound(bytes: Buffer, name: string, container: string, wave: string, slot: number): Buffer {
    const rel = layout(bytes);
    if (rel.family !== 54) { throw new Error('Simple sounds can be added to DAT54 dictionaries.'); }
    if (rel.readOnly) { throw new Error(rel.readOnly); }
    if (!Number.isInteger(slot) || slot < 0 || slot > 255) { throw new Error('Wave slot must be a whole number between 0 and 255.'); }
    const containerPath = container.trim().replaceAll('\\', '/');
    const containerHash = audioHash(containerPath);
    const data = Buffer.alloc(14);
    data[0] = 12; // SimpleSound with the default sound header (zero flags).
    data.writeUInt32LE(containerHash, 5);
    data.writeUInt32LE(audioHash(wave), 9);
    data[13] = slot;
    return append(bytes, rel, name, { data, hashRefs: [], packRefs: [5] }, withContainerPath(rel, containerPath.replaceAll('/', '\\'), containerHash));
}

/** Add one Lua event to a new or selected DAT54 SoundSet using an existing local sound. */
export function appendSoundSetMapping(bytes: Buffer, set: SoundSetTarget, event: string, sound: string): Buffer {
    const rel = layout(bytes);
    if (rel.family !== 54) { throw new Error('Sound sets can be edited in DAT54 dictionaries.'); }
    if (rel.readOnly) { throw new Error(rel.readOnly); }
    requireLayout(rel.eventCount < MAX_REFERENCES, 'too many sound set events');
    const soundHash = audioHash(sound), eventHash = audioHash(event);
    const children = rel.entries.filter(entry => entry.hash === soundHash);
    if (children.length !== 1) { throw new Error('The child sound must resolve to one entry in this dictionary.'); }
    const child = children[0];
    if (child.type < 1 || child.type > 33 || child.type === 32 || (child.type === 12 && !child.simpleSound)) {
        throw new Error('The selected child entry is not a playable sound.');
    }

    const pair = Buffer.alloc(8);
    pair.writeUInt32LE(eventHash, 0);
    pair.writeUInt32LE(soundHash, 4);
    if ('create' in set) {
        const data = Buffer.alloc(17);
        data[0] = 32; // Default sound header, followed by the Int32 item count.
        data.writeInt32LE(1, 5);
        pair.copy(data, 9);
        return append(bytes, rel, set.create, { data, hashRefs: [13], packRefs: [] }, rel.names);
    }

    const matches = rel.entries.filter(entry => entry.hash === set.hash);
    if (matches.length > 1) { throw new Error('Multiple entries have the selected sound set hash.'); }
    const target = matches[0];
    if (!target || target.offset !== set.offset || target.length !== set.length) {
        throw new Error('The selected sound set has changed or no longer exists.');
    }
    if (!target.soundSet) { throw new Error('The selected entry is not a supported DAT54 SoundSet.'); }
    const events = target.soundSet.events;
    if (events.some(item => item.eventHash === eventHash)) { throw new Error('An event with that name or hash already exists in this sound set.'); }

    // CodeWalker authors SoundSet events in unsigned script-hash order. Keep any
    // existing relocation attached to its original pair when that pair changes slots.
    const end = target.offset + target.length;
    const address = DATA_START + end;
    const firstPair = address - events.length * pair.length;
    const ordered = [...events, { eventHash, soundHash }].map((item, index) => ({ ...item, index }))
        .sort((a, b) => a.eventHash - b.eventHash);
    const slots = new Uint32Array(ordered.length);
    ordered.forEach((item, slot) => { slots[item.index] = slot; });
    const entries = rel.entries.map(entry => {
        if (entry === target) { return { ...entry, length: entry.length + pair.length }; }
        return entry.offset >= end ? { ...entry, offset: entry.offset + pair.length } : entry;
    });
    const translate = (old: number) => {
        if (old < firstPair) { return old; }
        if (old >= address) { return old + pair.length; }
        const relative = old - firstPair;
        return firstPair + slots[Math.floor(relative / pair.length)] * pair.length + relative % pair.length;
    };
    const hashes = [...rel.hashes.map(translate), firstPair + slots[events.length] * pair.length + 4].sort((a, b) => a - b);
    const result = encodeLayout(rel.family, rel.dataLength + pair.length, rel.names, entries, hashes, rel.packs.map(translate));
    bytes.copy(result, DATA_START, DATA_START, firstPair);
    result.writeInt32LE(ordered.length, firstPair - 4);
    ordered.forEach((item, slot) => {
        const offset = firstPair + slot * pair.length;
        result.writeUInt32LE(item.eventHash, offset);
        result.writeUInt32LE(item.soundHash, offset + 4);
    });
    bytes.copy(result, address + pair.length, address, DATA_START + rel.dataLength);
    return result;
}

/** Stage the SimpleSound and its SoundSet mapping together for a single file write. */
export function createPlayableSoundRel(bytes: Buffer, set: SoundSetTarget, event: string,
    sound: { name: string; container: string; wave: string; slot: number }): Buffer {
    const staged = appendSimpleSound(bytes, sound.name, sound.container, sound.wave, sound.slot);
    return appendSoundSetMapping(staged, set, event, sound.name);
}
