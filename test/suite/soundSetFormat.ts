import * as assert from 'node:assert/strict';
import { appendAudioRelEntry, appendSoundSetMapping, audioHash, createPlayableSoundRel, readAudioRel } from '../../src/audioRel';
import { simpleAudioFixture } from './audioRel';

function words(...values: number[]): Buffer {
    const data = Buffer.alloc(values.length * 4);
    values.forEach((value, i) => data.writeUInt32LE(value, i * 4));
    return data;
}

function lookup(bytes: Buffer, name: string) {
    const entry = readAudioRel(bytes).entries.find(item => item.hash === audioHash(name));
    assert.ok(entry, name);
    return entry;
}

// Independently encoded SoundSet with a volume field, two AA-suppressed header groups,
// a gap, a later SimpleSound, an opaque record with a hash reference, and trailing data padding.
function existingSetFixture(): Buffer {
    const set = Buffer.concat([Buffer.from([32]), words(0xaa00aa04), Buffer.from([0xf0, 0xff]),
        words(1, audioHash('first_event'), audioHash('child'))]);
    const simple = Buffer.concat([Buffer.from([12]), words(0, 123, 456), Buffer.from([7])]);
    const opaque = Buffer.concat([Buffer.from([0xfa, 0xb, 0xc]), words(999), Buffer.from([0xfd])]);
    const data = Buffer.concat([words(696969), set, Buffer.from([0xdd, 0xee]), simple, opaque, Buffer.from([0x99, 0x88])]);
    const index = words(3, audioHash('set'), 4, 19, audioHash('child'), 25, 14, audioHash('opaque'), 39, 8);
    return Buffer.concat([words(54, data.length), data, words(4, 0), index, words(2, 27, 50, 1, 38)]);
}

export function runSoundSetFormatTests(): void {
    const original = existingSetFixture();
    const target = lookup(original, 'set');
    const first = { eventHash: audioHash('first_event'), soundHash: audioHash('child') };
    assert.deepEqual(target.soundSet?.events, [first]);
    const second = { eventHash: 0xfedcba98, soundHash: first.soundHash };
    const edited = appendSoundSetMapping(original, target, 'hash_FEDCBA98', 'Child');
    const grown = lookup(edited, 'set');
    assert.deepEqual(grown.soundSet?.events, [first, second].sort((a, b) => a.eventHash - b.eventHash));
    const lower = appendSoundSetMapping(edited, grown, '0x00000001', 'child');
    assert.equal(lookup(lower, 'set').soundSet?.events[0].eventHash, 1);
    assert.equal(grown.offset, target.offset);
    assert.equal(grown.length, target.length + 8);
    assert.deepEqual(edited.subarray(8, 19), original.subarray(8, 19)); // version, type, flags and volume
    assert.deepEqual(edited.subarray(39, 65), original.subarray(31, 57)); // gap, later records and trailing padding
    assert.equal(lookup(edited, 'opaque').offset, 47);
    assert.deepEqual(lookup(edited, 'child').simpleSound, lookup(original, 'child').simpleSound);
    assert.deepEqual(edited.subarray(-24), words(3, 27, 35, 58, 1, 46));

    const copy = appendAudioRelEntry(edited, grown.hash, 'set_copy', grown.offset);
    const cloned = lookup(copy, 'set_copy');
    assert.deepEqual(cloned.soundSet, grown.soundSet);
    assert.deepEqual(copy.subarray(-32), words(5, 27, 35, 58, 8 + cloned.offset + 15, 8 + cloned.offset + 23, 1, 46));

    // An event name is scoped to its set. A set with a suppressed header and no items
    // is a valid destination for its first mapping.
    const another = appendSoundSetMapping(edited, { create: 'another' }, 'first_event', 'child');
    assert.deepEqual(lookup(another, 'another').soundSet?.events, [first]);
    const emptySetData = Buffer.concat([words(696969), Buffer.from([32]), words(0xaaaaaaaa, 0),
        Buffer.from([12]), words(0, 123, 456), Buffer.from([7])]);
    const withEmptySet = Buffer.concat([words(54, emptySetData.length), emptySetData, words(4, 0, 2,
        audioHash('empty'), 4, 9, first.soundHash, 13, 14, 0, 1, 26)]);
    const emptyTarget = lookup(withEmptySet, 'empty');
    assert.deepEqual(emptyTarget.soundSet?.events, []);
    const filled = appendSoundSetMapping(withEmptySet, emptyTarget, 'first_event', 'child');
    assert.deepEqual(lookup(filled, 'empty').soundSet?.events, [first]);
    assert.deepEqual(filled.subarray(-16), words(1, 25, 1, 34));

    const simple = { name: 'child_two', container: 'test_bank/tones', wave: 'example_wave', slot: 2 };
    const empty = words(54, 4, 696969, 4, 0, 0, 0, 0);
    const playable = createPlayableSoundRel(empty, { create: 'set' }, 'trigger', simple);
    const added = lookup(playable, 'child_two'), created = lookup(playable, 'set');
    assert.equal(added.simpleSound?.wave, audioHash(simple.wave));
    assert.deepEqual(created.soundSet?.events, [{ eventHash: audioHash('trigger'), soundHash: added.hash }]);
    assert.deepEqual(playable.subarray(-16), words(1, 8 + created.offset + 13, 1, 8 + added.offset + 5));
    const linked = createPlayableSoundRel(edited, grown, 'third', simple);
    const linkedChild = lookup(linked, 'child_two');
    assert.deepEqual(lookup(linked, 'set').soundSet?.events,
        [first, second, { eventHash: audioHash('third'), soundHash: linkedChild.hash }].sort((a, b) => a.eventHash - b.eventHash));
    assert.deepEqual(linked.subarray(-32), words(4, 27, 35, 43, 66, 2, 54, 8 + linkedChild.offset + 5));

    // Both text aliases and explicit hashes identify the same binary entry/event.
    const source = Buffer.from(original);
    assert.throws(() => appendSoundSetMapping(source, { create: 'Set' }, 'new', 'child'), /already exists/);
    assert.throws(() => appendSoundSetMapping(source, target, '0x' + first.eventHash.toString(16), 'child'), /already exists/);
    assert.throws(() => createPlayableSoundRel(source, target, 'FIRST_EVENT', simple), /already exists/);
    assert.throws(() => createPlayableSoundRel(source, target, 'other', { ...simple, name: 'CHILD' }), /already exists/);
    assert.throws(() => createPlayableSoundRel(empty, { create: simple.name }, 'other', simple), /already exists/);
    assert.deepEqual(source, original);
    assert.throws(() => appendSoundSetMapping(edited, target, 'other', 'child'), /changed/);
    assert.throws(() => appendSoundSetMapping(source, { ...target, offset: target.offset + 1 }, 'other', 'child'), /changed/);
    assert.throws(() => appendSoundSetMapping(source, target, 'other', 'missing'), /child sound/);
    assert.throws(() => appendSoundSetMapping(source, target, 'other', 'set'), /playable sound/);
    assert.throws(() => appendSoundSetMapping(source, lookup(source, 'child'), 'other', 'child'), /SoundSet/);

    const collision = Buffer.from(original);
    const thirdIndexHash = 8 + original.readUInt32LE(4) + 8 + 4 + 24;
    collision.writeUInt32LE(target.hash, thirdIndexHash);
    assert.throws(() => appendSoundSetMapping(collision, target, 'new', 'child'), /multiple entries/i);
    collision.writeUInt32LE(first.soundHash, thirdIndexHash);
    assert.throws(() => appendSoundSetMapping(collision, target, 'new', 'child'), /one entry/);

    for (const count of [2, -1, 0x7fffffff]) {
        const malformed = Buffer.from(original);
        malformed.writeInt32LE(count, 19);
        assert.equal(lookup(malformed, 'set').soundSet, undefined);
        assert.throws(() => appendSoundSetMapping(malformed, target, 'other', 'child'), /SoundSet/);
    }
    const otherFamily = Buffer.from(empty);
    otherFamily.writeUInt32LE(151);
    assert.throws(() => appendSoundSetMapping(otherFamily, { create: 'new' }, 'event', 'child'), /DAT54/);
    assert.throws(() => appendSoundSetMapping(Buffer.concat([original, Buffer.from([0])]), target, 'new', 'child'), /additional data/);
    const existing = appendSoundSetMapping(simpleAudioFixture(), { create: 'qbx_set' }, 'qbx_event', 'demo_ping');
    assert.equal(lookup(existing, 'qbx_set').soundSet?.events[0].soundHash, audioHash('demo_ping'));
}
