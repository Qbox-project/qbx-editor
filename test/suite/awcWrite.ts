import * as assert from 'node:assert/strict';
import { awcWave, readAwc } from '../../src/awcFormat';
import { addAwcWave, awcWriteProblem, replaceAwcWave } from '../../src/awcWrite';

// Independently laid out, unindexed version-1 bank with a 20-byte format and three PCM frames.
const legacyBank = Buffer.from(
    '41444154010000ff0100000024000000' +
    '11000040' +
    '4000006000000055' + '24000040010000fa' +
    '03000000ffffffff803e9cff0000000000000000' +
    '0000000000000000' +
    'e80318fc0000', 'hex');

function riffChunk(name: string, value: Buffer): Buffer {
    const result = Buffer.alloc(8 + value.length + value.length % 2);
    result.write(name);
    result.writeUInt32LE(value.length, 4);
    value.copy(result, 8);
    return result;
}

function waveFormat(rate = 32000): Buffer {
    const format = Buffer.alloc(16);
    format.writeUInt16LE(1, 0);
    format.writeUInt16LE(1, 2);
    format.writeUInt32LE(rate, 4);
    format.writeUInt32LE(rate * 2, 8);
    format.writeUInt16LE(2, 12);
    format.writeUInt16LE(16, 14);
    return format;
}

function riff(...chunks: Buffer[]): Buffer {
    const header = Buffer.from('RIFF    WAVE', 'ascii');
    const result = Buffer.concat([header, ...chunks]);
    result.writeUInt32LE(result.length - 8, 4);
    return result;
}

function entryPayloads(bank: Buffer, id: number): Buffer[] {
    const stream = readAwc(bank).streams.find(stream => stream.id === id)!;
    return stream.chunks.map(chunk => bank.subarray(chunk.offset, chunk.offset + chunk.size));
}

export function runAwcWriteTests(): void {
    const original = Buffer.from(legacyBank);
    const pcm = Buffer.alloc(16386); // Two complete peak windows and a one-frame tail.
    pcm.writeInt16LE(-32768, 0);
    pcm.writeInt16LE(701, 8192);
    pcm.writeInt16LE(-999, pcm.length - 2);
    const data = riffChunk('data', pcm);
    const fmt = riffChunk('fmt ', waveFormat());
    const junk = riffChunk('JUNK', Buffer.from([1, 2, 3]));
    const wave = riff(fmt, junk, data);
    const click = riff(fmt, riffChunk('data', Buffer.from([1, 0, 0, 0])));
    assert.equal(awcWriteProblem(original), undefined);
    const first = addAwcWave(original, 1, wave);
    assert.deepEqual(original, legacyBank);
    assert.deepEqual(readAwc(first).streams.map(s => s.id), [1, 17]);
    assert.deepEqual(entryPayloads(first, 17), entryPayloads(original, 17));
    const [peaks, samples, format] = entryPayloads(first, 1);
    assert.equal(peaks.toString('hex'), '7a05');
    assert.deepEqual(samples, pcm);
    assert.equal(format.readUInt16LE(20), 65535);
    assert.equal(format.readInt32LE(4), -1);
    assert.deepEqual(awcWave(first, 0).subarray(44), pcm);

    const withIndex = Buffer.from('41444154010001ff0000000010000000', 'hex');
    const one = addAwcWave(withIndex, 0x1fffffff, click);
    const two = addAwcWave(one, 0, wave);
    assert.equal(two.readUInt16LE(16), 0);
    assert.equal(two.readUInt16LE(18), 3);
    assert.equal(two.readUInt32LE(12), 68);
    const bank = readAwc(two);
    assert.deepEqual(bank.streams.map(s => s.id), [0, 0x1fffffff]);
    for (const stream of bank.streams) {
        const audio = stream.chunks.find(chunk => chunk.type === 0x55)!;
        assert.equal(audio.offset % 16, 0);
        assert.ok(stream.chunks.filter(chunk => chunk.type !== 0x55).every(chunk => chunk.offset < audio.offset));
    }

    const shortened = replaceAwcWave(two, 0, click);
    assert.equal(shortened.readUInt16LE(18), 2);
    assert.deepEqual(awcWave(shortened, 0), click);
    assert.deepEqual(entryPayloads(shortened, 0x1fffffff), entryPayloads(two, 0x1fffffff));
    assert.deepEqual(entryPayloads(shortened, 0)[1].subarray(20), Buffer.from([2, 0, 0, 0]));
    const grown = replaceAwcWave(shortened, 0, wave);
    assert.deepEqual(grown, two);
    const legacy = replaceAwcWave(original, 0, wave);
    const legacyFormat = entryPayloads(legacy, 17)[1];
    assert.equal(legacyFormat.length, 20);
    assert.equal(legacyFormat.readInt16LE(10), -100);
    assert.deepEqual(awcWave(legacy, 0).subarray(44), pcm);

    const extensible = Buffer.concat([waveFormat(), Buffer.from('16001000040000000100000000001000800000aa00389b71', 'hex')]);
    extensible.writeUInt16LE(0xfffe);
    assert.deepEqual(addAwcWave(one, 0, riff(riffChunk('fmt ', extensible), data)), two);
    extensible[24] = 3;
    assert.throws(() => addAwcWave(one, 0, riff(riffChunk('fmt ', extensible), data)), /PCM/);
    assert.throws(() => addAwcWave(one, 0x1fffffff, click), /already exists/);
    for (const id of [-1, 0x20000000, 0x100000001, NaN, 1.5]) { assert.throws(() => addAwcWave(original, id, click), /29-bit/); }
    for (const i of [-1, 1, Infinity, NaN, 0.1]) { assert.throws(() => replaceAwcWave(original, i, click), /index/); }
    for (const [offset, value] of [[0, 3], [2, 2], [12, 4], [14, 8]]) {
        const invalid = waveFormat();
        invalid.writeUInt16LE(value, offset);
        assert.throws(() => replaceAwcWave(original, 0, riff(riffChunk('fmt ', invalid), data)));
    }
    for (const rate of [0, 96000]) { assert.throws(() => addAwcWave(original, 0, riff(riffChunk('fmt ', waveFormat(rate)), data)), /sample rates/); }
    for (const invalid of [riff(fmt), riff(data), riff(fmt, fmt, data), riff(fmt, data, data),
        riff(fmt, riffChunk('data', Buffer.from([1]))), riff(fmt, riffChunk('data', Buffer.alloc(0))),
        wave.subarray(0, -1), riff(fmt, junk.subarray(0, -1)), riff(Buffer.alloc(2))]) {
        assert.throws(() => replaceAwcWave(original, 0, invalid));
    }
    const highMagic = Buffer.from(wave);
    highMagic[0] |= 0x80;
    assert.throws(() => replaceAwcWave(original, 0, highMagic), /RIFF/);
    const marked = Buffer.from(original);
    marked.writeInt32LE(1, 40);
    assert.equal(awcWriteProblem(marked), undefined);
    assert.throws(() => replaceAwcWave(marked, 0, click), /loop/);
    assert.deepEqual(entryPayloads(addAwcWave(marked, 18, wave), 17), entryPayloads(marked, 17));

    // Sample markers are stream-relative. They survive relocation with their original stream.
    const markers = Buffer.alloc(86);
    original.copy(markers, 0, 0, 20);
    markers.writeUInt32LE(44, 12);
    markers.writeUInt32LE(3 * 0x20000000 + 17, 16);
    markers.writeBigUInt64LE(0x5500000060000050n, 20);
    markers.writeBigUInt64LE(0xfa0000014000002cn, 28);
    markers.writeBigUInt64LE(0xbd00000100000040n, 36);
    original.copy(markers, 44, 36, 56);
    markers.writeUInt32LE(0x78563412, 64);
    original.copy(markers, 80, 64);
    assert.equal(awcWriteProblem(markers), undefined);
    assert.throws(() => replaceAwcWave(markers, 0, click), /markers/);
    const relocated = addAwcWave(markers, 0, click);
    assert.deepEqual(entryPayloads(relocated, 17), entryPayloads(markers, 17));
    assert.equal(readAwc(relocated).streams[1].chunks.find(chunk => chunk.type === 0xbd)!.offset % 4, 0);

    const encrypted = Buffer.from(original); encrypted.writeUInt16LE(0xff02, 6);
    const multi = Buffer.from(original); multi.writeUInt16LE(0xff04, 6);
    const extraFlags = Buffer.from(original); extraFlags.writeUInt16LE(0xff20, 6);
    const gap = Buffer.from(original); gap[61] = 1;
    const unknown = Buffer.from(original); unknown[27] = 0xee;
    const badIndex = Buffer.from(two); badIndex.writeUInt16LE(1, 18);
    const duplicate = Buffer.from(two); duplicate.writeUInt32LE(2 * 0x20000000, 24);
    for (const invalid of [encrypted, multi, extraFlags, gap, unknown, badIndex, duplicate,
        Buffer.concat([original, Buffer.from([255])]), original.subarray(0, -1)]) {
        assert.ok(awcWriteProblem(invalid));
        assert.throws(() => addAwcWave(invalid, 5, wave));
        assert.throws(() => replaceAwcWave(invalid, 0, click));
    }
}
