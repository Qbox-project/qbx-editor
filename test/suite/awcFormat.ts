import * as assert from 'node:assert/strict';
import { awcWave, MAX_AWC_STREAMS, readAwc } from '../../src/awcFormat';

type TestEntry = { id: number; chunks: [number, Buffer][] };

// Assemble a directory from the packed on-disk fields independently of the reader.
function fixture(entries: TestEntry[], flags = 0xff01, bigEndian = false): Buffer {
    const indexed = Boolean(flags & 1);
    const records = 16 + (indexed ? 2 * entries.length : 0);
    const tags = records + entries.length * 4;
    const allChunks = entries.flatMap(entry => entry.chunks);
    const dataStart = tags + 8 * allChunks.length;
    const bytes = Buffer.alloc(dataStart + allChunks.reduce((n, [, data]) => n + data.length, 0));
    const u16 = (n: number, at: number) => bigEndian ? bytes.writeUInt16BE(n, at) : bytes.writeUInt16LE(n, at);
    const u32 = (n: number, at: number) => bigEndian ? bytes.writeUInt32BE(n, at) : bytes.writeUInt32LE(n, at);
    bytes.write(bigEndian ? 'TADA' : 'ADAT', 0);
    u16(1, 4);
    u16(flags, 6);
    u32(entries.length, 8);
    u32(dataStart, 12);
    let payload = dataStart;
    let tag = 0;
    entries.forEach((entry, index) => {
        if (indexed) { u16(tag, 16 + 2 * index); }
        u32(entry.chunks.length * 2 ** 29 + entry.id, records + index * 4);
        for (const [type, data] of entry.chunks) {
            const packed = BigInt(type) << 56n | BigInt(data.length) << 28n | BigInt(payload);
            if (bigEndian) { bytes.writeBigUInt64BE(packed, tags + tag * 8); }
            else { bytes.writeBigUInt64LE(packed, tags + tag * 8); }
            data.copy(bytes, payload);
            payload += data.length;
            tag++;
        }
    });
    return bytes;
}

function mono(samples: number, codec: number, audio: Buffer, bigEndian = false): TestEntry {
    const format = Buffer.alloc(20);
    if (bigEndian) {
        format.writeUInt32BE(samples);
        format.writeUInt16BE(22050, 8);
    } else {
        format.writeUInt32LE(samples);
        format.writeUInt16LE(22050, 8);
    }
    format[19] = codec;
    return { id: 0x1abcdeff, chunks: [[0xfa, format], [0x55, audio]] };
}

function samples(wave: Buffer): number[] {
    return Array.from({ length: (wave.length - 44) / 2 }, (_, index) => wave.readInt16LE(44 + 2 * index));
}

export function runAwcFormatTests(): void {
    const pcm = Buffer.from([0, 0x80, 5, 0, 0xff, 0x7f]);
    const entry = mono(3, 0, pcm);
    const bank = fixture([{ id: 5, chunks: [[0xbd, Buffer.alloc(0)]] }, entry]);
    const view = readAwc(bank);
    assert.equal(view.version, 1);
    assert.equal(view.streams[0].playable, false);
    assert.equal(view.streams[1].id, 0x1abcdeff);
    assert.equal(view.streams[1].name, undefined);
    assert.equal(view.streams[1].index, 1);
    assert.equal(view.streams[1].codec, 'PCM');
    assert.equal(view.streams[1].previewSamples, 3);
    assert.deepEqual(view.streams[1].chunks.map(c => c.type), [0xfa, 0x55]);
    const wave = awcWave(bank, 1);
    assert.equal(wave.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wave.readUInt32LE(4), wave.length - 8);
    assert.equal(wave.toString('ascii', 8, 16), 'WAVEfmt ');
    assert.equal(wave.readUInt16LE(20), 1);
    assert.equal(wave.readUInt16LE(22), 1);
    assert.equal(wave.readUInt32LE(24), 22050);
    assert.equal(wave.readUInt32LE(28), 44100);
    assert.equal(wave.readUInt16LE(32), 2);
    assert.equal(wave.readUInt16LE(34), 16);
    assert.equal(wave.toString('ascii', 36, 40), 'data');
    assert.equal(wave.readUInt32LE(40), 6);
    assert.deepEqual(wave.subarray(44), pcm);
    assert.deepEqual(awcWave(fixture([entry], 0xff00), 0), wave);
    for (const index of [-1, 0.1, 2, NaN]) { assert.throws(() => awcWave(bank, index), /index/i); }

    const adpcm = Buffer.from([0, 0, 100, 0, 0x17, 0xf9]);
    const odd = fixture([mono(3, 4, adpcm)]);
    assert.equal(readAwc(odd).streams[0].codec, 'ADPCM');
    assert.deepEqual(samples(awcWave(odd, 0)), [111, 117, 113]);
    for (const declared of [12, 13]) {
        const paddedCount = fixture([mono(declared, 4, adpcm)]);
        assert.equal(readAwc(paddedCount).streams[0].samples, declared);
        assert.equal(readAwc(paddedCount).streams[0].previewSamples, 4);
        assert.deepEqual(samples(awcWave(paddedCount, 0)), [111, 117, 113, 90]);
    }
    const crossing = Buffer.alloc(2048 + 5);
    crossing.writeInt16LE(55, 2);
    crossing.writeInt16LE(-700, 2050);
    crossing[2052] = 0x10;
    assert.deepEqual(samples(awcWave(fixture([mono(4090, 4, crossing)]), 0)).slice(-3), [55, -700, -699]);
    const clipped = Buffer.from([0, 0, 0xff, 0x7f, 0xf7]);
    assert.deepEqual(samples(awcWave(fixture([mono(2, 4, clipped)]), 0)), [32767, 32737]);

    const channelFormat = Buffer.alloc(28);
    channelFormat.writeUInt32LE(1, 8);
    channelFormat.writeUInt32LE(0x81234567, 12);
    channelFormat.writeUInt32LE(120, 16);
    channelFormat.writeUInt16LE(48000, 22);
    channelFormat[24] = 4;
    const container = { id: 0, chunks: [[0x48, channelFormat], [0x55, Buffer.alloc(32)]] } satisfies TestEntry;
    const multi = fixture([{ id: 0x1234567, chunks: [] }, container], 0xff05);
    const channels = readAwc(multi);
    assert.equal(channels.multiChannel, true);
    assert.equal(channels.streams[0].samples, 120);
    assert.equal(channels.streams[0].sampleRate, 48000);
    assert.equal(channels.streams[0].codec, 'ADPCM');
    assert.equal(channels.streams[1].codec, 'Unspecified');
    for (const stream of channels.streams) {
        assert.equal(stream.playable, false);
        assert.throws(() => awcWave(multi, stream.index), /interleaved/i);
    }
    channelFormat.writeUInt32LE(0xffffffff, 8);
    assert.throws(() => readAwc(fixture([container], 0xff05)), /channel directory/);

    const big = fixture([mono(3, 0, pcm, true)], 0xff01, true);
    const bigView = readAwc(big);
    assert.equal(bigView.bigEndian, true);
    assert.equal(bigView.streams[0].sampleRate, 22050);
    assert.throws(() => awcWave(big, 0), /Big-endian/);
    for (const [source, reason] of [
        [mono(3, 0xfd, pcm), /Unknown \(0xfd\)/], [mono(5, 0, pcm), /declared/],
        [mono(15, 4, adpcm), /declared/], [mono(1, 4, Buffer.alloc(3)), /header/],
        [mono(1, 4, Buffer.from([89, 0, 0, 0, 0])), /step index/],
    ] as const) {
        const unsupported = fixture([source, entry]);
        assert.equal(readAwc(unsupported).streams[0].playable, false);
        assert.throws(() => awcWave(unsupported, 0), reason);
        assert.deepEqual(awcWave(unsupported, 1), wave);
    }
    assert.throws(() => awcWave(fixture([entry], 0xff11), 0), /flags/);
    const largeFrames = 8 * 1024 * 1024;
    const large = fixture([mono(largeFrames, 0, Buffer.alloc(2 * largeFrames))]);
    assert.equal(readAwc(large).streams[0].previewSamples, largeFrames);
    assert.throws(() => awcWave(large, 0), /16 MiB/);
    for (const flags of [0xff02, 0xff08, 0xff0c]) { assert.throws(() => readAwc(fixture([], flags)), /encrypted/i); }
    for (let length = 0; length < bank.length; length++) { assert.throws(() => readAwc(bank.subarray(0, length))); }
    const changed = Buffer.from(bank);
    changed[0] |= 0x80;
    assert.throws(() => readAwc(changed), /signature/);
    changed[0] = bank[0];
    changed.writeUInt16LE(2, 4);
    assert.throws(() => readAwc(changed), /version/);
    changed.writeUInt16LE(1, 4);
    changed.writeUInt32LE(MAX_AWC_STREAMS + 1, 8);
    assert.throws(() => readAwc(changed), /stream count/);
    changed.writeUInt32LE(2, 8);
    changed.writeUInt16LE(7, 18);
    assert.throws(() => readAwc(changed), /chunk index/);
    changed.writeUInt16LE(1, 18);
    const [format, data] = view.streams[1].chunks;
    changed.writeBigUInt64LE(0x55n << 56n | 6n << 28n | BigInt(format.offset), data.descriptorOffset);
    assert.throws(() => readAwc(changed), /overlapping/);
    changed.writeBigUInt64LE(0x55n << 56n | 6n << 28n, data.descriptorOffset);
    assert.throws(() => readAwc(changed), /outside/);
    assert.throws(() => readAwc(fixture([{ id: 0, chunks: [[0xfa, Buffer.alloc(19)]] }])), /truncated mono format/);
    assert.deepEqual(readAwc(fixture([])).streams, []);
}
