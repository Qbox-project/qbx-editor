import { MAX_ASSET_BYTES } from './assetFormats';

export const MAX_AWC_BYTES = MAX_ASSET_BYTES;
export const MAX_AWC_STREAMS = 16_384;
const MAX_WAVE_BYTES = 16 * 1024 * 1024;
const BLOCK_BYTES = 2048;
const BLOCK_HEADER = 4;
const STREAM_ID_MASK = 0x1fffffff;

/** Offsets and sizes refer to the original bank buffer. */
export interface AwcChunk {
    type: number;
    offset: number;
    size: number;
    descriptorOffset: number;
}

export interface AwcStream {
    /** The directory stores only the low 29 bits of the DAT54 FileName hash. */
    id: number;
    index: number;
    name?: string;
    sampleRate: number;
    samples: number;
    /** Decodable frames, including the short final ADPCM block if present. */
    previewSamples?: number;
    codec: string;
    codecId?: number;
    playable: boolean;
    reason?: string;
    chunks: AwcChunk[];
}

export interface AwcBank {
    version: number;
    flags: number;
    bigEndian: boolean;
    dataOffset: number;
    multiChannel: boolean;
    streams: AwcStream[];
}

function requireLayout(condition: boolean, problem: string): void {
    if (!condition) { throw new Error(`Invalid AWC bank: ${problem}.`); }
}

function chunkOf(stream: AwcStream, type: number): AwcChunk | undefined {
    return stream.chunks.find(chunk => chunk.type === type);
}

function describeCodec(id: number): string {
    if (id === 0) { return 'PCM'; }
    if (id === 4) { return 'ADPCM'; }
    return `Unknown (0x${id.toString(16).padStart(2, '0')})`;
}

function inspectMono(bytes: Buffer, stream: AwcStream): string | undefined {
    const data = chunkOf(stream, 0x55);
    if (stream.codecId === undefined) { return 'This entry has no mono format chunk.'; }
    if (stream.codecId !== 0 && stream.codecId !== 4) { return `Preview is unavailable for ${stream.codec}.`; }
    if (!data) { return 'This entry has no audio data chunk.'; }
    if (!stream.sampleRate || !stream.samples) { return 'The stream has no sample rate or frames.'; }
    let frames = stream.samples;
    if (stream.codecId === 0) {
        if (frames * 2 > data.size || data.size % 2 !== 0) { return 'PCM data does not contain the declared 16-bit frames.'; }
    } else {
        const tail = data.size % BLOCK_BYTES;
        if (tail > 0 && tail < BLOCK_HEADER) { return 'Incomplete ADPCM block header.'; }
        const blockCount = Math.ceil(data.size / BLOCK_BYTES);
        const capacity = (data.size - BLOCK_HEADER * blockCount) * 2;
        // Some authored banks report two samples for every byte, including the
        // per-block state. Only the nibbles following each header are audio.
        if (Math.floor(frames / 2) === data.size) { frames = capacity; }
        if (!frames || frames > capacity) { return 'ADPCM data does not contain the declared frames.'; }
        for (let offset = data.offset; offset < data.offset + data.size; offset += BLOCK_BYTES) {
            if (bytes.readUInt16LE(offset) > 88) { return 'Invalid ADPCM step index.'; }
        }
    }
    stream.previewSamples = frames;
    if (44 + frames * 2 > MAX_WAVE_BYTES) { return 'Decoded WAV exceeds the 16 MiB preview limit.'; }
    return undefined;
}

export function readAwc(bytes: Buffer): AwcBank {
    if (bytes.length > MAX_AWC_BYTES) { throw new Error('AWC files are limited to 64 MiB.'); }
    const magic = bytes.toString('latin1', 0, 4);
    if (magic !== 'ADAT' && magic !== 'TADA') {
        throw new Error('Expected an unencrypted AWC bank with an ADAT or TADA signature.');
    }
    requireLayout(bytes.length >= 16, 'truncated header');
    const bigEndian = magic === 'TADA';
    const u16 = (offset: number) => bigEndian ? bytes.readUInt16BE(offset) : bytes.readUInt16LE(offset);
    const u32 = (offset: number) => bigEndian ? bytes.readUInt32BE(offset) : bytes.readUInt32LE(offset);
    const version = u16(4);
    const flags = u16(6);
    if (flags & 0x0a) { throw new Error('Encrypted AWC audio is unsupported.'); }
    if (version !== 1) { throw new Error(`Unsupported AWC version ${version}.`); }
    const multiChannel = Boolean(flags & 4);
    const indexed = Boolean(flags & 1);
    const count = u32(8);
    const dataOffset = u32(12);
    requireLayout(count <= MAX_AWC_STREAMS, 'stream count exceeds the inspection limit');
    const streamStart = 16 + (indexed ? 2 * count : 0);
    const descriptorStart = streamStart + 4 * count;
    requireLayout(descriptorStart <= dataOffset && dataOffset <= bytes.length, 'directory exceeds bank bounds');

    const streams: AwcStream[] = [];
    const payloads: AwcChunk[] = [];
    let position = descriptorStart;
    for (let index = 0; index < count; index++) {
        const record = u32(streamStart + index * 4);
        const chunks: AwcChunk[] = [];
        const chunkCount = record >>> 29;
        if (indexed) {
            requireLayout(u16(16 + 2 * index) === (position - descriptorStart) / 8, 'inconsistent first chunk index');
        }
        requireLayout(position + 8 * chunkCount <= dataOffset, 'truncated chunk directory');
        for (let i = 0; i < chunkCount; i++, position += 8) {
            const high = u32(position + (bigEndian ? 0 : 4));
            const low = u32(position + (bigEndian ? 4 : 0));
            const type = high >>> 24;
            const size = (high & 0xffffff) * 16 + (low >>> 28);
            const offset = low & 0xfffffff;
            requireLayout(offset >= dataOffset && offset + size <= bytes.length, 'chunk outside audio payload');
            requireLayout(!chunks.some(chunk => chunk.type === type), 'duplicate chunk type within an entry');
            const chunk = { type, size, offset, descriptorOffset: position };
            chunks.push(chunk);
            if (size) { payloads.push(chunk); }
        }
        streams.push({ index, id: record & STREAM_ID_MASK, chunks, codec: 'Unspecified', samples: 0, sampleRate: 0, playable: false });
    }
    payloads.sort((a, b) => a.offset - b.offset);
    for (let i = 1; i < payloads.length; i++) {
        requireLayout(payloads[i].offset >= payloads[i - 1].offset + payloads[i - 1].size, 'overlapping chunks');
    }

    // Interleaved banks keep channel metadata on the container entry. The
    // other directory entries can legitimately have no chunks of their own.
    const channels = new Map<number, number>();
    for (const stream of streams) {
        const format = chunkOf(stream, 0x48);
        if (!format) { continue; }
        requireLayout(format.size >= 12, 'truncated stream format header');
        const channelsInFormat = u32(format.offset + 8);
        requireLayout(channels.size + channelsInFormat <= MAX_AWC_STREAMS && 12 + 16 * channelsInFormat <= format.size,
            'invalid channel directory length');
        for (let i = 0; i < channelsInFormat; i++) {
            const offset = format.offset + 12 + i * 16;
            const id = u32(offset) & STREAM_ID_MASK;
            requireLayout(!channels.has(id), 'duplicate interleaved channel ID');
            channels.set(id, offset);
        }
    }
    for (const stream of streams) {
        const format = chunkOf(stream, 0xfa);
        const channel = channels.get(stream.id);
        if (format) {
            requireLayout(format.size >= 20, 'truncated mono format chunk');
            stream.samples = u32(format.offset);
            stream.sampleRate = u16(format.offset + 8);
            stream.codecId = bytes[format.offset + 19];
        } else if (channel !== undefined) {
            stream.samples = u32(channel + 4);
            stream.sampleRate = u16(channel + 10);
            stream.codecId = bytes[channel + 12];
        }
        if (stream.codecId !== undefined) { stream.codec = describeCodec(stream.codecId); }
        if (multiChannel || channels.size || chunkOf(stream, 0x48)) { stream.reason = 'Interleaved channel data supports inspection only.'; }
        else if (bigEndian) { stream.reason = 'Big-endian audio supports inspection only.'; }
        else if ((flags & 0xfff0) !== 0xff00 && (flags & 0xfff0) !== 0) { stream.reason = 'Unrecognized bank flags.'; }
        else if (format && format.size !== 20 && format.size !== 24) { stream.reason = 'Unrecognized mono format size.'; }
        else { stream.reason = inspectMono(bytes, stream); }
        stream.playable = !stream.reason;
    }
    return { version, flags, bigEndian, dataOffset, multiChannel, streams };
}

// Standard IMA/DVI adaptive quantizer and index increments.
const IMA_STEPS = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60,
    66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371,
    408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878,
    2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845,
    8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086,
    29794, 32767,
];
const IMA_INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];

function decodeEffect(data: Buffer, pcm: Buffer): void {
    let out = 0;
    for (let block = 0; out < pcm.length; block += BLOCK_BYTES) {
        let index = data.readUInt16LE(block);
        let predictor = data.readInt16LE(block + 2);
        const end = Math.min(block + BLOCK_BYTES, data.length);
        for (let byte = block + BLOCK_HEADER; byte < end && out < pcm.length; byte++) {
            for (let shift = 0; shift <= 4 && out < pcm.length; shift += 4) {
                const nibble = (data[byte] >>> shift) & 15;
                const level = nibble & 7;
                const step = IMA_STEPS[index];
                // Each fractional contribution is truncated separately by the quantizer.
                const delta = (step >> 3) + (level & 4 ? step : 0)
                    + (level & 2 ? step >> 1 : 0) + (level & 1 ? step >> 2 : 0);
                predictor = Math.min(32767, Math.max(-32768, predictor + (nibble & 8 ? -delta : delta)));
                pcm.writeInt16LE(predictor, out);
                out += 2;
                index = Math.min(88, Math.max(0, index + IMA_INDEX[level]));
            }
        }
    }
}

/** Render the selected mono effect as 16-bit little-endian PCM. */
export function awcWave(bytes: Buffer, index: number): Buffer {
    const stream = readAwc(bytes).streams[index];
    if (!Number.isInteger(index) || !stream) { throw new Error('AWC stream index is outside the directory.'); }
    if (!stream.playable || !stream.previewSamples) { throw new Error(stream.reason ?? 'Preview unavailable.'); }
    const data = chunkOf(stream, 0x55)!;
    const pcmSize = stream.previewSamples * 2;
    const wave = Buffer.alloc(44 + pcmSize);
    wave.write('RIFF', 0);
    wave.writeUInt32LE(wave.length - 8, 4);
    wave.write('WAVEfmt ', 8);
    wave.writeUInt32LE(16, 16);
    wave.writeUInt16LE(1, 20);
    wave.writeUInt16LE(1, 22);
    wave.writeUInt32LE(stream.sampleRate, 24);
    wave.writeUInt32LE(stream.sampleRate * 2, 28);
    wave.writeUInt16LE(2, 32);
    wave.writeUInt16LE(16, 34);
    wave.write('data', 36);
    wave.writeUInt32LE(pcmSize, 40);
    if (stream.codecId === 0) { bytes.copy(wave, 44, data.offset, data.offset + pcmSize); }
    else { decodeEffect(bytes.subarray(data.offset, data.offset + data.size), wave.subarray(44)); }
    return wave;
}
