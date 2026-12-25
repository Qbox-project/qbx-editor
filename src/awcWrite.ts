import { MAX_AWC_BYTES, MAX_AWC_STREAMS, readAwc, type AwcBank } from './awcFormat';

const DATA = 0x55;
const FORMAT = 0xfa;
const PEAK = 0x36;
const MARKERS = 0xbd;
const PEAK_FRAMES = 4096;
const PCM_GUID = Buffer.from('0100000000001000800000aa00389b71', 'hex');

interface Wave { sampleRate: number; pcm: Buffer }
interface Chunk { type: number; bytes: Buffer; offset: number }
interface Entry { id: number; chunks: Chunk[] }

function waveRate(format: Buffer): number {
    if (format.length < 16) { throw new Error('Truncated WAV format.'); }
    const tag = format.readUInt16LE(0);
    if (tag === 0xfffe) {
        if (format.length !== 40 || format.readUInt16LE(16) !== 22 || format.readUInt16LE(18) !== 16
            || !format.subarray(24).equals(PCM_GUID)) {
            throw new Error('WAV extensible format must specify 16-bit integer PCM.');
        }
        const mask = format.readUInt32LE(20);
        if ((mask & (mask - 1)) !== 0) { throw new Error('WAV channel mask must describe mono audio.'); }
    } else if (tag !== 1 || !(format.length === 16 || (format.length === 18 && format.readUInt16LE(16) === 0))) {
        throw new Error('Import requires a mono 16-bit PCM WAV.');
    }
    if (format.readUInt16LE(2) !== 1 || format.readUInt16LE(14) !== 16) {
        throw new Error('Import requires a mono 16-bit PCM WAV.');
    }
    const rate = format.readUInt32LE(4);
    if (!rate || rate > 0xffff) { throw new Error('AWC sample rates must be between 1 and 65535 Hz.'); }
    if (format.readUInt32LE(8) !== rate * 2 || format.readUInt16LE(12) !== 2) {
        throw new Error('Invalid byte rate or block alignment for mono 16-bit PCM.');
    }
    return rate;
}

function readWave(bytes: Buffer): Wave {
    if (bytes.length > MAX_AWC_BYTES) { throw new Error('WAV import exceeds the 64 MiB limit.'); }
    if (bytes.length < 12 || bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WAVE'
        || bytes.readUInt32LE(4) !== bytes.length - 8) { throw new Error('Invalid RIFF/WAVE file or length.'); }
    let rate: number | undefined, pcm: Buffer | undefined;
    for (let cursor = 12; cursor < bytes.length;) {
        if (cursor + 8 > bytes.length) { throw new Error('Truncated WAV chunk header.'); }
        const kind = bytes.toString('latin1', cursor, cursor + 4);
        const size = bytes.readUInt32LE(cursor + 4);
        const start = cursor + 8;
        cursor = start + size + size % 2;
        if (cursor > bytes.length) { throw new Error('Truncated WAV chunk payload or padding.'); }
        if (kind === 'fmt ') {
            if (rate !== undefined) { throw new Error('Multiple WAV format chunks.'); }
            rate = waveRate(bytes.subarray(start, start + size));
        } else if (kind === 'data') {
            if (pcm) { throw new Error('Multiple WAV data chunks.'); }
            if (!size || size % 2) { throw new Error('Expected complete, nonempty 16-bit WAV samples.'); }
            pcm = bytes.subarray(start, start + size);
        }
    }
    if (!rate || !pcm) { throw new Error('The WAV requires both format and data chunks.'); }
    return { sampleRate: rate, pcm };
}

function writableBank(bytes: Buffer): AwcBank {
    const bank = readAwc(bytes);
    if (bank.bigEndian || bank.multiChannel) { throw new Error('Editing requires a little-endian single-channel SFX bank.'); }
    if (![0, 1, 0xff00, 0xff01].includes(bank.flags)) { throw new Error('Unsupported AWC bank flags.'); }
    const ids = new Set<number>();
    for (const stream of bank.streams) {
        if (ids.has(stream.id)) { throw new Error('The bank has duplicate 29-bit stream IDs.'); }
        ids.add(stream.id);
        for (const chunk of stream.chunks) {
            if (![DATA, FORMAT, PEAK, MARKERS].includes(chunk.type)) {
                throw new Error(`Unsupported SFX chunk 0x${chunk.type.toString(16)}.`);
            }
        }
        const format = stream.chunks.find(chunk => chunk.type === FORMAT);
        if (!format || !stream.previewSamples) {
            throw new Error(stream.reason ?? 'Editing requires valid mono PCM or ADPCM entries.');
        }
        const peak = stream.chunks.find(chunk => chunk.type === PEAK);
        if (peak && (format.size !== 24 || peak.size % 2)) { throw new Error('Unrecognized AWC peak table.'); }
        const markers = stream.chunks.find(chunk => chunk.type === MARKERS);
        if (markers && markers.size % 16) { throw new Error('Incomplete AWC sample marker.'); }
    }
    // Unknown bytes could carry extra records or offsets. Only discard zero padding.
    const chunks = bank.streams.flatMap(stream => stream.chunks);
    let end = 16 + bank.streams.length * (bank.flags & 1 ? 6 : 4) + chunks.length * 8;
    for (const chunk of chunks.filter(c => c.size).sort((a, b) => a.offset - b.offset)) {
        if (bytes.subarray(end, chunk.offset).some(byte => byte !== 0)) { throw new Error('Unrecognized bytes between AWC chunks.'); }
        end = chunk.offset + chunk.size;
    }
    if (bytes.subarray(end).some(byte => byte !== 0)) { throw new Error('Unrecognized data after the AWC chunks.'); }
    return bank;
}

export function awcWriteProblem(bytes: Buffer): string | undefined {
    try { writableBank(bytes); return undefined; }
    catch (error) { return error instanceof Error ? error.message : String(error); }
}

function entriesOf(bytes: Buffer, bank: AwcBank): Entry[] {
    return bank.streams.map(stream => ({
        id: stream.id,
        chunks: stream.chunks.map(chunk => ({ type: chunk.type, offset: 0, bytes: bytes.subarray(chunk.offset, chunk.offset + chunk.size) })),
    }));
}

function recordingChunks(wave: Wave, existing?: Entry): Chunk[] {
    const oldFormat = existing?.chunks.find(chunk => chunk.type === FORMAT)?.bytes;
    if (existing?.chunks.some(chunk => chunk.type === MARKERS)) { throw new Error('Replacing a stream with sample markers is unsupported.'); }
    const format = oldFormat ? Buffer.from(oldFormat) : Buffer.alloc(24);
    if (!oldFormat) { format.writeInt32LE(-1, 4); }
    const loop = format.readInt32LE(4);
    if ((loop !== -1 && loop !== 0) || format.subarray(12, 19).some(byte => byte !== 0)) {
        throw new Error('Replacing a stream with explicit loop or playback boundaries is unsupported.');
    }
    const frames = wave.pcm.length / 2;
    format.writeUInt32LE(frames, 0);
    format.writeUInt16LE(wave.sampleRate, 8);
    format[19] = 0; // Mono PCM
    const chunks: Chunk[] = [];
    if (format.length === 24) {
        // The format stores the first window. Extra entries cover subsequent *complete* windows.
        const windows = Math.max(1, Math.floor(frames / PEAK_FRAMES));
        const peaks = Buffer.alloc((windows - 1) * 2);
        for (let window = 0; window < windows; window++) {
            let peak = 0;
            const end = Math.min(frames, (window + 1) * PEAK_FRAMES);
            for (let i = window * PEAK_FRAMES; i < end; i++) { peak = Math.max(peak, Math.abs(wave.pcm.readInt16LE(i * 2))); }
            const value = Math.min(peak * 2, 0xffff);
            if (window === 0) { format.writeUInt16LE(value, 20); }
            else { peaks.writeUInt16LE(value, (window - 1) * 2); }
        }
        if (peaks.length) { chunks.push({ type: PEAK, bytes: peaks, offset: 0 }); }
    }
    chunks.push({ type: DATA, bytes: wave.pcm, offset: 0 }, { type: FORMAT, bytes: format, offset: 0 });
    return chunks;
}

function payloadOrder(chunk: Chunk): number {
    if (chunk.type === DATA) { return 2; }
    return chunk.type === MARKERS ? 1 : 0;
}

function encode(bank: AwcBank, entries: Entry[]): Buffer {
    const indexed = Boolean(bank.flags & 1);
    const streamStart = 16 + (indexed ? entries.length * 2 : 0);
    const descriptorStart = streamStart + entries.length * 4;
    const chunks = entries.flatMap(entry => entry.chunks);
    const dataStart = descriptorStart + chunks.length * 8;
    let end = dataStart;
    for (const chunk of chunks.sort((a, b) => payloadOrder(a) - payloadOrder(b))) {
        const alignment = chunk.type === DATA ? 16 : chunk.type === MARKERS ? 4 : 1;
        chunk.offset = Math.ceil(end / alignment) * alignment;
        end = chunk.offset + chunk.bytes.length;
    }
    // This also bounds both the chunk length and offset below their 28-bit field limits.
    if (end > MAX_AWC_BYTES) { throw new Error('The edited AWC bank exceeds the 64 MiB limit.'); }
    const result = Buffer.alloc(end);
    result.write('ADAT');
    result.writeUInt16LE(bank.version, 4);
    result.writeUInt16LE(bank.flags, 6);
    result.writeUInt32LE(entries.length, 8);
    result.writeUInt32LE(dataStart, 12);
    let descriptor = descriptorStart;
    entries.forEach((entry, index) => {
        if (indexed) {
            const first = (descriptor - descriptorStart) / 8;
            if (first > 0xffff) { throw new Error('The bank exceeds the 16-bit first-chunk index limit.'); }
            result.writeUInt16LE(first, 16 + index * 2);
        }
        result.writeUInt32LE(entry.id + entry.chunks.length * 0x20000000, streamStart + index * 4);
        for (const chunk of entry.chunks) {
            const info = (BigInt(chunk.type) << 56n) | (BigInt(chunk.bytes.length) << 28n) | BigInt(chunk.offset);
            result.writeBigUInt64LE(info, descriptor);
            descriptor += 8;
            chunk.bytes.copy(result, chunk.offset);
        }
    });
    return result;
}

export function addAwcWave(bytes: Buffer, id: number, wav: Buffer): Buffer {
    if (!Number.isInteger(id) || id < 0 || id > 0x1fffffff) { throw new Error('An AWC stream ID must be an unsigned 29-bit integer.'); }
    const bank = writableBank(bytes);
    if (bank.streams.length >= MAX_AWC_STREAMS) { throw new Error('Adding a recording would exceed the AWC stream limit.'); }
    if (bank.streams.some(stream => stream.id === id)) { throw new Error('An AWC stream with this 29-bit ID already exists.'); }
    const entries = entriesOf(bytes, bank);
    entries.push({ id, chunks: recordingChunks(readWave(wav)) });
    entries.sort((a, b) => a.id - b.id);
    return encode(bank, entries);
}

export function replaceAwcWave(bytes: Buffer, index: number, wav: Buffer): Buffer {
    const bank = writableBank(bytes);
    if (!Number.isInteger(index) || index < 0 || index >= bank.streams.length) { throw new Error('AWC stream index is outside the directory.'); }
    const entries = entriesOf(bytes, bank);
    entries[index].chunks = recordingChunks(readWave(wav), entries[index]);
    return encode(bank, entries);
}
