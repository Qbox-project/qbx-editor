import * as assert from 'node:assert/strict';
import { appendAudioRelEntry, appendSimpleSound, audioHash, readAudioRel } from '../../src/audioRel';

function words(...values: number[]): Buffer {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => bytes.writeUInt32LE(value, i * 4));
    return bytes;
}

function dictionary(family: number, data: Buffer, paths: string[], index: Buffer, hashes: number[] = [], packs: number[] = []): Buffer {
    const strings = paths.map(name => Buffer.from(name + '\0', 'ascii'));
    let length = 0;
    const offsets = strings.map(string => { const offset = length; length += string.length; return offset; });
    const table = Buffer.concat([words(paths.length, ...offsets), ...strings]);
    return Buffer.concat([words(family, data.length), data, words(table.length), table, index, words(hashes.length, ...hashes), words(packs.length, ...packs)]);
}

/** Tiny fixture with a default sound header, an AWC path, and one pack relocation. */
export function simpleAudioFixture(): Buffer {
    const container = 'qbx_audio/tones';
    const data = Buffer.concat([words(696969), Buffer.from([12]), words(0, audioHash(container), audioHash('ping')), Buffer.from([7])]);
    return dictionary(54, data, [container], words(1, audioHash('demo_ping'), 4, 14), [], [17]);
}

export function runAudioRelTests(): void {
    const input = simpleAudioFixture();
    const initial = Buffer.from(input);
    const parsed = readAudioRel(input);
    assert.equal(parsed.family, 54);
    assert.equal(parsed.version, 696969);
    assert.deepEqual(parsed.entries[0].simpleSound, { container: audioHash('qbx_audio/tones'), containerName: 'qbx_audio/tones', wave: audioHash('ping'), slot: 7 });

    const cloned = appendAudioRelEntry(input, audioHash('DEMO_PING'), '0x000000FA');
    assert.deepEqual(input, initial);
    const copy = readAudioRel(cloned).entries.find(entry => entry.hash === 250)!;
    assert.deepEqual(copy.simpleSound, parsed.entries[0].simpleSound);
    assert.deepEqual(cloned.subarray(8, 8 + input.readUInt32LE(4)), input.subarray(8, 8 + input.readUInt32LE(4)));
    assert.deepEqual(cloned.subarray(-16), words(0, 2, 17, 8 + copy.offset + 5));

    const updated = appendSimpleSound(cloned, 'new_tone', 'new_bank\\tones', 'hash_1234ABCD', 255);
    assert.ok(updated.includes(Buffer.from('new_bank\\tones\0', 'ascii')));
    const result = readAudioRel(updated);
    const added = result.entries.find(entry => entry.hash === audioHash('new_tone'))!;
    assert.deepEqual(added.simpleSound, { container: audioHash('new_bank/tones'), containerName: 'new_bank/tones', wave: 0x1234abcd, slot: 255 });
    assert.deepEqual(result.entries.find(entry => entry.hash === 250)!.simpleSound, copy.simpleSound);
    assert.equal(updated.readUInt32LE(updated.length - 4), 8 + added.offset + 5);
    const indexKeys = result.entries.map(entry => (entry.hash % 256) * 0x1000000 + Math.floor(entry.hash / 256));
    assert.deepEqual(indexKeys, [...indexKeys].sort((a, b) => a - b));
    const registered = appendSimpleSound(updated, 'other_tone', '0x' + audioHash('new_bank/tones').toString(16), 'pong', 0);
    const nameStart = 8 + registered.readUInt32LE(4);
    assert.equal(registered.readUInt32LE(nameStart + 4), 2);
    assert.throws(() => appendSimpleSound(updated, 'other_tone', '0xDEADBEEF', 'pong', 0), /container path/);
    assert.throws(() => appendSimpleSound(input, 'Demo_Ping', 'path', 'wave', 1), /already exists/);
    for (const slot of [NaN, -1, 0.1, 256]) { assert.throws(() => appendSimpleSound(input, 'a', 'path', 'wave', slot), /slot/); }
    for (const value of ['', ' \t ', '0x100000000', 'hash_XX', 'a\x00b', 'á']) { assert.throws(() => audioHash(value)); }

    // Opaque record with a file-relative hash relocation and original padding.
    const record = Buffer.concat([words(38, 0x12345678), Buffer.from([0xaa])]);
    const game = dictionary(151, Buffer.concat([words(55), Buffer.alloc(12), record]), [], words(1, 1, 16, 9), [28]);
    const gameCopy = appendAudioRelEntry(game, 1, 'two');
    const other = readAudioRel(gameCopy).entries.find(entry => entry.hash === audioHash('two'))!;
    assert.equal(other.offset, 32);
    assert.deepEqual(gameCopy.subarray(8 + other.offset, 8 + other.offset + other.length), record);
    assert.deepEqual(gameCopy.subarray(-16), words(2, 28, 8 + other.offset + 4, 0));
    assert.throws(() => appendAudioRelEntry(game, 2, 'new'), /source entry/);
    const sameHash = dictionary(151, words(55, 6, 32), [], words(2, 1, 4, 4, 1, 8, 4));
    assert.throws(() => appendAudioRelEntry(sameHash, 1, 'new'), /multiple entries/i);
    const copied = readAudioRel(appendAudioRelEntry(sameHash, 1, 'new', 8));
    assert.equal(copied.entries.find(entry => entry.hash === audioHash('new'))?.type, 32);
    assert.deepEqual(copied.entries.filter(entry => entry.hash === 1).map(entry => entry.type), [6, 32]);
    assert.throws(() => appendSimpleSound(game, 'name', 'bank', 'wave', 0), /DAT54/);

    const empty = dictionary(54, words(696969), [], words(0));
    assert.equal(readAudioRel(appendSimpleSound(empty, 'first', 'bank/file', 'wave', 0)).entries.length, 1);
    const speech = dictionary(4, words(1, 0x87654321, 4, 0x12345678), ['my_bank'], words(2, 1, 4, 4, 2, 8, 8), [12], [20]);
    assert.deepEqual(readAudioRel(speech).entries.map(entry => entry.type), [4, 8]);
    const configIndex = Buffer.concat([words(1, 2524), Buffer.from([3]), Buffer.from('Foo'), words(4, 8)]);
    const config = dictionary(4, words(1, 2, 10), [], configIndex);
    assert.equal(readAudioRel(config).entries[0].name, 'Foo');
    assert.throws(() => appendAudioRelEntry(config, audioHash('Foo'), 'bar'), /read-only/);

    const trailer = Buffer.concat([input, Buffer.from([1])]);
    assert.match(readAudioRel(trailer).readOnly!, /additional data/);
    assert.throws(() => appendAudioRelEntry(trailer, parsed.entries[0].hash, 'new'), /additional data/);
    for (let length = 0; length < input.length; length++) { assert.throws(() => readAudioRel(input.subarray(0, length))); }
    const brokenRef = Buffer.from(input);
    brokenRef.writeUInt32LE(24, brokenRef.length - 4);
    assert.throws(() => readAudioRel(brokenRef), /reference outside/);
    const invalidTable = Buffer.from(input);
    invalidTable.writeUInt32LE(0xffffffff, 8 + input.readUInt32LE(4) + 4);
    assert.throws(() => readAudioRel(invalidTable), /path count/);
    assert.throws(() => readAudioRel(Buffer.from('not audio metadata')), /supported GTA audio REL/);
}
