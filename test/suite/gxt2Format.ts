import * as assert from 'node:assert/strict';
import { formatGxt2Hash, gxt2Key, gxt2TextLength, MAX_GXT2_TEXT_BYTES, readGxt2, searchGxt2, writeGxt2 } from '../../src/gxt2Format';

// Generated independently with CodeWalker.Core Gxt2File.Save (485d56bec00262ed7fa472261cce7bbc6202b96e).
const golden = Buffer.from('325458470300000001000000280000007856341229000000ffffffff37000000'
    + '325458473f000000007e727e436166c3a97e737e0d0a00efbbbff09f9a8000', 'hex');

export function runGxt2FormatTests(): void {
    const sample = new Map<number, string>([[1, ''], [0x12345678, '~r~Café~s~\r\n'], [0xffffffff, '\uFEFF🚀']]);
    assert.deepEqual(readGxt2(golden), { entries: sample, encodedSize: golden.length });
    assert.deepEqual(writeGxt2(new Map([...sample].reverse())), golden);
    const empty = Buffer.from('32545847000000003254584710000000', 'hex');
    assert.deepEqual(writeGxt2(new Map()), empty);
    assert.deepEqual(readGxt2(empty).entries, new Map());
    assert.deepEqual(gxt2Key('ADDER'), { label: 'ADDER', hash: 0xb779a091 });
    assert.deepEqual(gxt2Key('0XFfF'), { hash: 0xfff });
    assert.equal(formatGxt2Hash(0), '0x00000000');
    for (const invalid of ['', '0x', '0x100000000', '0xffoops', 'emoji🚀', 'ab\0cd']) { assert.throws(() => gxt2Key(invalid)); }
    assert.throws(() => gxt2TextLength('a\0b'), /NUL/);
    assert.throws(() => gxt2TextLength('\ud800'), /surrogate/);
    assert.throws(() => gxt2TextLength('é'.repeat(MAX_GXT2_TEXT_BYTES / 2 + 1)), /256 KiB/);
    assert.throws(() => writeGxt2(new Map([[-1, 'bad']])), /unsigned/);

    function replaceWord(offset: number, value: number): Buffer {
        const copy = Buffer.from(golden); copy.writeUInt32LE(value, offset); return copy;
    }
    assert.throws(() => readGxt2(Buffer.alloc(12)), /header/);
    assert.throws(() => readGxt2(replaceWord(0, 0x32545847)), /header/);
    assert.throws(() => readGxt2(replaceWord(4, 500001)), /count/);
    assert.throws(() => readGxt2(replaceWord(4, 10)), /index/);
    assert.throws(() => readGxt2(replaceWord(32, 0)), /marker/);
    assert.throws(() => readGxt2(replaceWord(36, golden.length - 1)), /end offset/);
    assert.throws(() => readGxt2(replaceWord(12, 39)), /text offset/);
    assert.throws(() => readGxt2(replaceWord(12, golden.length)), /text offset/);
    assert.throws(() => readGxt2(replaceWord(16, 1)), /Duplicate/);
    assert.throws(() => readGxt2(replaceWord(12, 48)), /UTF-8/); // Offset points inside é.
    const shared = readGxt2(replaceWord(12, 41));
    assert.equal(shared.entries.get(1), sample.get(0x12345678));
    assert.equal(shared.encodedSize, golden.length + 13);
    const unterminated = Buffer.from(golden); unterminated[unterminated.length - 1] = 65;
    assert.throws(() => readGxt2(unterminated), /Unterminated/);
    // Sharing a single long string cannot cause an unbounded allocation when editing or serializing.
    const n = 257, start = 16 + n * 8, overlapping = Buffer.alloc(start + MAX_GXT2_TEXT_BYTES + 1, 0x61);
    empty.copy(overlapping, 0, 0, 4); overlapping.writeUInt32LE(n, 4);
    for (let i = 0; i < n; i++) { overlapping.writeUInt32LE(i, 8 + 8 * i); overlapping.writeUInt32LE(start, 12 + 8 * i); }
    empty.copy(overlapping, start - 8, 0, 4);
    overlapping.writeUInt32LE(overlapping.length, start - 4); overlapping[overlapping.length - 1] = 0;
    assert.throws(() => readGxt2(overlapping), /64 MiB/);

    const current = new Map([[0xb779a091, ''], [7, '🗺 Café'], [3, 'same']]);
    const compared = new Map([[8, 'Andere'], [7, 'マップ'], [3, 'same']]);
    const names = new Map([[7, 'CUSTOM_MAP']]);
    const result = searchGxt2(current, compared, names, '', 'all');
    assert.deepEqual(result.counts, { missing: 1, extra: 1, changed: 1, equal: 1 });
    assert.deepEqual(result.matches, [3, 7, 8, 0xb779a091]);
    assert.deepEqual(searchGxt2(current, compared, names, 'ADDER', 'missing').matches, [0xb779a091]);
    assert.deepEqual(searchGxt2(current, compared, names, '00000008', 'extra').matches, [8]);
    assert.deepEqual(searchGxt2(current, compared, names, 'custom', 'changed').matches, [7]);
    assert.deepEqual(searchGxt2(current, compared, names, 'CAFÉ', 'changed').matches, [7]);
    assert.deepEqual(searchGxt2(current, compared, names, 'マップ', 'changed').matches, [7]);
    assert.deepEqual(searchGxt2(current, compared, names, 'same', 'equal').matches, [3]);
}
