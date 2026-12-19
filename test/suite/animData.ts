import * as assert from 'node:assert/strict';
import { combineAnimations, MAX_ANIMATION_VALUES, type AnimData } from '../../src/animFormat';
import { buildPedPose, poseBounds, poseWorld, type AnimPose } from '../../src/animPose';
import { PED_SKELETON } from '../../src/animSkeleton';
import { decodeClip, parseClips } from '../../src/clipFormat';
import { PreviewCamera, type Vec3 } from '../../src/previewCamera';
import { syntheticYcd } from './modelData';

type Test = [string, () => void | Promise<void>];
const system = (offset: number): bigint => BigInt(0x50000000 + offset);
class BitWriter {
    private readonly bytes: number[] = [];
    private position = 0;
    write(value: number, bits: number): void {
        for (let bit = 0; bit < bits; bit++, this.position++) {
            while (this.bytes.length <= this.position >> 3) { this.bytes.push(0); }
            if (Math.floor(value / 2 ** bit) % 2) { this.bytes[this.position >> 3] |= 1 << (this.position & 7); }
        }
    }
    buffer(length: number): Buffer { const result = Buffer.alloc(length); Buffer.from(this.bytes).copy(result); return result; }
}
function floats(...values: number[]): Buffer { const result = Buffer.alloc(values.length * 4); values.forEach((value, index) => result.writeFloatLE(value, index * 4)); return result; }
function ints(...values: number[]): Buffer { const result = Buffer.alloc(values.length * 4); values.forEach((value, index) => result.writeInt32LE(value, index * 4)); return result; }
interface Channel { type: number; track: number; index: number; body?: Buffer; frameBits?: number; frame?: (frame: number) => number }
/** Lays out one sequence block as the game stores it: channel bodies, per-frame bits, channel counts, then packed track and index words. */
function sequence(channels: Channel[], frames: number, chunkSize = 64): Buffer {
    const ordered = [...channels].sort((a, b) => a.type - b.type), bodies = Buffer.concat(ordered.map((channel) => channel.body ?? Buffer.alloc(0)));
    const frameLength = Math.ceil(ordered.reduce((sum, channel) => sum + (channel.frameBits ?? 0), 0) / 32) * 4, frameData = Buffer.alloc(frameLength * frames);
    for (let frame = 0; frame < frames; frame++) {
        const writer = new BitWriter();
        for (const channel of ordered) { if (channel.frameBits && channel.frame) { writer.write(channel.frame(frame), channel.frameBits); } }
        writer.buffer(frameLength).copy(frameData, frame * frameLength);
    }
    const counts = Buffer.alloc(18), info: Buffer[] = [];
    for (let type = 0; type < 9; type++) {
        const list = ordered.filter((channel) => channel.type === type), words = Buffer.alloc(Math.ceil(list.length / 4) * 8);
        counts.writeUInt16LE(list.length, type * 2);
        list.forEach((channel, index) => words.writeUInt16LE((channel.track << 2) | channel.index, index * 2));
        info.push(words);
    }
    const data = Buffer.concat([bodies, frameData, counts, ...info]), header = Buffer.alloc(0x20);
    header.writeUInt32LE(data.length, 4); header.writeUInt32LE(bodies.length, 0x0c); header.writeUInt16LE(frames, 0x16); header.writeUInt16LE(frameLength, 0x18); header[0x1e] = chunkSize;
    return Buffer.concat([header, data]);
}
function rawBits(value: number): number { const view = new DataView(new ArrayBuffer(4)); view.setFloat32(0, value, true); return view.getUint32(0, true); }
function linear(values: number[], quantum: number, offset: number): Buffer {
    const writer = new BitWriter();
    writer.write(values[0], 8);
    let increment = 0;
    for (let index = 1; index < values.length; index++) {
        const delta = values[index] - values[index - 1] - increment, size = Math.abs(delta);
        writer.write(size & 3, 2); writer.write(0, size >> 2); writer.write(1, 1);
        if (size) { writer.write(delta < 0 ? 1 : 0, 1); }
        increment += delta;
    }
    writer.write(1, 1);
    return Buffer.concat([ints(6, (8 << 8) | (2 << 16)), floats(quantum, offset), writer.buffer(8)]);
}
/** A dictionary whose first clip plays the given tracks; each track is `[bone tag, track kind]`. */
function animated(tracks: [number, number][], block: Buffer, frames: number, duration: number, mutate?: (pages: Buffer) => void): Buffer {
    return syntheticYcd((pages) => {
        pages.writeUInt16LE(frames, 0x514); pages.writeUInt16LE(127, 0x516); pages.writeFloatLE(duration, 0x518);
        pages.writeBigUInt64LE(system(0x600), 0x540); pages.writeUInt16LE(1, 0x548); pages.writeBigUInt64LE(system(0x680), 0x550); pages.writeUInt16LE(tracks.length, 0x558);
        pages.writeBigUInt64LE(system(0x800), 0x600);
        tracks.forEach(([bone, kind], index) => { pages.writeUInt16LE(bone, 0x680 + index * 4); pages[0x680 + index * 4 + 3] = kind; });
        block.copy(pages, 0x800);
        pages.writeFloatLE(0, 0x358); pages.writeFloatLE(duration, 0x35c); pages.writeFloatLE(1, 0x360);
        mutate?.(pages);
    });
}
const tag = (name: string): number => PED_SKELETON.find((bone) => bone.name === name)!.tag;
/** Two frames of a ped that turns its left thigh a quarter turn forward; every other bone keeps its bind pose. */
export function syntheticPedYcd(): Buffer {
    const quaternion = (track: number, x: number, y: number, z: number): Channel => ({ type: 0, track, index: 0, body: floats(x, y, z) });
    return animated([[tag('SKEL_ROOT'), 1], [tag('SKEL_L_Thigh'), 1], [tag('SKEL_L_Calf'), 1], [tag('SKEL_R_Thigh'), 1]],
        sequence([quaternion(0, 0, 0, 0), quaternion(1, 0, 0, Math.SQRT1_2), quaternion(2, 0, 0, 0), quaternion(3, 0, 0, 0)], 2), 2, 0.5);
}
/** A list-only dictionary: the body plays at 4 fps, a separate finger track at 1 fps
 * starts a second into its source and plays at double speed. Neither layer is a full ped. */
export function syntheticLayeredYcd(mutate?: (pages: Buffer) => void): Buffer {
    const raw = (track: number, index: number, samples: number[]): Channel => ({ type: 3, track, index, frameBits: 32, frame: (frame) => rawBits(samples[frame]) });
    const body = sequence([raw(0, 0, [0, 1, 2, 3, 4]), { type: 0, track: 1, index: 0, body: floats(0, 0, 0) },
        { type: 0, track: 2, index: 0, body: floats(0, 0, 0) }], 5);
    const finger = sequence([raw(0, 0, [1, 0, Math.SQRT1_2, 1, 0]), { type: 2, track: 0, index: 1, body: floats(0) },
        { type: 2, track: 0, index: 2, body: floats(0) }, { type: 7, track: 0, index: 3 }], 5);
    return animated([[0, 0], [0, 1], [tag('SKEL_L_Thigh'), 1]], body, 5, 1, (pages) => {
        pages.writeBigUInt64LE(system(0x260), 0x200); pages.writeUInt16LE(1, 0x32); pages.writeUInt16LE(2, 0x122);
        pages.writeBigUInt64LE(system(0x700), 0x450); pages.writeUInt16LE(2, 0x458); pages.writeUInt16LE(2, 0x45a); pages.writeFloatLE(1, 0x460);
        floats(0, 1, 1).copy(pages, 0x700); pages.writeBigUInt64LE(system(0x500), 0x710);
        floats(1, 3, 2).copy(pages, 0x718); pages.writeBigUInt64LE(system(0x1000), 0x728);
        pages.writeUInt16LE(5, 0x1014); pages.writeUInt16LE(127, 0x1016); pages.writeFloatLE(4, 0x1018);
        pages.writeBigUInt64LE(system(0x1100), 0x1040); pages.writeUInt16LE(1, 0x1048);
        pages.writeBigUInt64LE(system(0x1180), 0x1050); pages.writeUInt16LE(1, 0x1058); pages.writeBigUInt64LE(system(0x1200), 0x1100);
        pages.writeUInt16LE(tag('SKEL_L_Finger00'), 0x1180); pages[0x1183] = 1; finger.copy(pages, 0x1200);
        mutate?.(pages);
    });
}
function close(actual: ArrayLike<number>, expected: number[], message: string): void {
    assert.equal(actual.length, expected.length, message);
    expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) < 1e-4, `${message} [${index}]: ${actual[index]} is not ${value}`));
}
function value(data: AnimData, frame: number, track: number): number[] { return Array.from(data.values.subarray((frame * data.tracks.length + track) * 4, (frame * data.tracks.length + track) * 4 + 4)); }

const tests: Test[] = [
    ['animation lists merge separate body and finger tracks on the clip timeline', async () => {
        const file = await parseClips(syntheticLayeredYcd()), [clip] = file.clips;
        assert.deepEqual([clip.kind, clip.parts, clip.frames, clip.fps, clip.bones], ['list', 2, 5, 4, 4]);
        const { data, start, end } = decodeClip(file, clip)!;
        assert.deepEqual([start, end, data.duration, data.frames, buildPedPose(data)?.animated], [0, 1, 1, 5, 3]);
        for (let frame = 0; frame < 5; frame++) {
            close(value(data, frame, 0), [frame, 0, 0, 0], 'body position');
            close(value(data, frame, 3), [Math.sin(Math.PI * frame / 8), 0, 0, Math.cos(Math.PI * frame / 8)], 'finger rotation');
        }
        const partial = await parseClips(syntheticLayeredYcd((pages) => pages.writeBigUInt64LE(0n, 0x728)));
        assert.equal(decodeClip(partial, partial.clips[0])?.data.tracks.length, 3);
        const fallback = await parseClips(syntheticLayeredYcd((pages) => pages.writeFloatLE(NaN, 0x460)));
        assert.equal(fallback.clips[0].duration, 1);
    }],
    ['list windows loop, retain independent tracks and blend rotations on the short arc', () => {
        const body: AnimData = { frames: 2, duration: 1, tracks: [{ bone: 1, track: 0 }, { bone: 1, track: 1 }],
            values: new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0]) };
        const overlay: AnimData = { frames: 2, duration: 1, tracks: [{ bone: 1, track: 1 }], values: new Float32Array([0, 0, 0, 1, 0, 0, 0, -1]) };
        const data = combineAnimations([body, overlay].map((source) => ({ data: source, start: 0, end: 1, rate: 1 })), 5, 2);
        assert.deepEqual(data.tracks, body.tracks);
        close([0, 1, 2, 3, 4].map((frame) => value(data, frame, 0)[0]), [0, 1, 0, 1, 2], 'shorter body loop');
        close(value(data, 1, 1), [0, 0, 0, 1], 'opposite signs');
    }],
    ['fractional list windows wrap at interior frame boundaries and hold the final pose', () => {
        for (const rate of [0.5, 1, 2]) {
            const end = Math.fround(0.1 * rate);
            const data: AnimData = { frames: 4, duration: end, tracks: [{ bone: 1, track: 0 }],
                values: new Float32Array([0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0]) };
            const combined = combineAnimations([{ data, start: 0, end, rate }], 31, 1);
            close([0, 1, 2, 3, 4, 5, 6, 30].map(frame => value(combined, frame, 0)[0]), [0, 1, 2, 0, 1, 2, 0, 3], 'fractional loop');
        }
    }],
    ['animation lists bound the entry table, decoded layers and combined frame count', async () => {
        await assert.rejects(parseClips(syntheticLayeredYcd((pages) => pages.writeBigUInt64LE(system(0x3ff0), 0x450))), /invalid resource pointer/);
        await assert.rejects(parseClips(syntheticLayeredYcd((pages) => pages.writeBigUInt64LE(system(0x3fff), 0x728))), /invalid resource pointer/);
        const long = await parseClips(syntheticLayeredYcd((pages) => pages.writeFloatLE(1e8, 0x460)));
        assert.throws(() => decodeClip(long, long.clips[0]), /combined animation exceeds/);
        const big = await parseClips(syntheticLayeredYcd((pages) => { pages.writeUInt16LE(65535, 0x1014); pages.writeUInt16LE(64, 0x1058); }));
        assert.throws(() => decodeClip(big, big.clips[0]), /animation list exceeds/);
    }],
    ['every animation channel encoding decodes to the values that were stored', async () => {
        const frames = 4, indirectBody = new BitWriter(), steps = [5, 7, 12, 14], picks = [0, 2, 1, 0];
        [10, 20, 30].forEach((entry) => indirectBody.write(entry, 8));
        const channels: Channel[] = [
            { type: 1, track: 0, index: 0, body: floats(1, 2, 3) }, { type: 0, track: 1, index: 0, body: floats(0.6, 0, 0) },
            ...[0, 1, 2].map((axis): Channel => ({ type: 4, track: 2, index: axis, body: Buffer.concat([ints(10), floats(0.01, -1)]), frameBits: 10, frame: (frame) => axis === 0 ? 100 + frame * 10 : 100 })),
            { type: 7, track: 2, index: 3 },
            ...[0, 1, 2].map((axis): Channel => ({ type: 3, track: 3, index: axis, frameBits: 32, frame: (frame) => rawBits([frame * 0.5, -frame, 7][axis]) })),
            { type: 5, track: 4, index: 0, body: Buffer.concat([ints(2, 8, 1), floats(0.5, 1), indirectBody.buffer(4)]), frameBits: 2, frame: (frame) => picks[frame] },
            { type: 2, track: 4, index: 1, body: floats(4) }, { type: 2, track: 4, index: 2, body: floats(5) },
            { type: 6, track: 5, index: 0, body: linear(steps, 0.25, -1) }, { type: 2, track: 5, index: 1, body: floats(8) }, { type: 2, track: 5, index: 2, body: floats(9) },
        ];
        const file = await parseClips(animated([[100, 0], [100, 1], [200, 1], [300, 0], [400, 0], [500, 0]], sequence(channels, frames), frames, 0.1));
        const clip = file.clips.find((entry) => entry.name === 'idle_a')!, decoded = decodeClip(file, clip)!;
        assert.deepEqual([decoded.data.frames, decoded.data.tracks.length, decoded.start], [frames, 6, 0]); close([decoded.data.duration, decoded.end], [0.1, 0.1], 'timing');
        assert.deepEqual(decoded.data.tracks.slice(0, 3), [{ bone: 100, track: 0 }, { bone: 100, track: 1 }, { bone: 200, track: 1 }]);
        for (let frame = 0; frame < frames; frame++) {
            const x = frame * 0.1;
            close(value(decoded.data, frame, 0), [1, 2, 3, 0], `static vector, frame ${frame}`);
            close(value(decoded.data, frame, 1), [0.6, 0, 0, 0.8], `static quaternion, frame ${frame}`);
            close(value(decoded.data, frame, 2), [x, 0, 0, Math.sqrt(1 - x * x)], `quantized rotation with a derived component, frame ${frame}`);
            close(value(decoded.data, frame, 3), [frame * 0.5, -frame, 7, 0], `raw floats, frame ${frame}`);
            close(value(decoded.data, frame, 4), [[6, 11, 16][picks[frame]], 4, 5, 0], `indexed floats, frame ${frame}`);
            close(value(decoded.data, frame, 5), [steps[frame] * 0.25 - 1, 8, 9, 0], `delta-coded floats, frame ${frame}`);
        }
        assert.equal(decodeClip(file, file.clips.find((entry) => entry.kind === 'list')!), undefined);
    }],
    ['damaged or oversized animations are rejected', async () => {
        const block = sequence([{ type: 1, track: 0, index: 0, body: floats(1, 2, 3) }], 2);
        const decode = async (mutate: (pages: Buffer) => void): Promise<unknown> => { const file = await parseClips(animated([[100, 0]], block, 2, 0.1, mutate)); return decodeClip(file, file.clips.find((entry) => entry.name === 'idle_a')!); };
        await assert.rejects(decode((pages) => pages.writeUInt32LE(8, 0x804)), /sequence is truncated/);
        await assert.rejects(decode((pages) => pages.writeUInt16LE(900, 0x800 + 0x20 + 12 + 2)), /more channels than it holds/);
        await assert.rejects(decode((pages) => pages.writeUInt32LE(0x7fffffff, 0x804)), /truncated or contains an invalid offset/);
        await assert.rejects(decode((pages) => pages.writeUInt16LE(0xffff, 0x816)), /declared frame count/);
        await assert.rejects(decode((pages) => { pages.writeUInt16LE(0xffff, 0x514); pages.writeUInt16LE(Math.ceil(MAX_ANIMATION_VALUES / 0xffff) + 1, 0x558); }), /four-million-value preview limit/);
        const empty = await decode((pages) => pages.writeUInt16LE(0, 0x548)) as { data: AnimData };
        assert.equal(empty.data.frames, 0);
    }],
    ['clips map onto the ped skeleton and fill unanimated bones from the bind pose', async () => {
        const file = await parseClips(syntheticPedYcd()), decoded = decodeClip(file, file.clips.find((entry) => entry.name === 'idle_a')!)!, pose = buildPedPose(decoded.data)!;
        assert.deepEqual([pose.frames, pose.animated, pose.assumed, pose.otherBones, pose.names.length], [2, 4, PED_SKELETON.length - 1, 0, PED_SKELETON.length]);
        const world = poseWorld(pose, 0), at = (name: string): number[] => Array.from(world.subarray(pose.names.indexOf(name) * 3, pose.names.indexOf(name) * 3 + 3));
        close(at('SKEL_ROOT'), [0, 0, 0], 'root'); close(at('SKEL_R_Thigh'), [0.096, 0, -0.074], 'right hip is on +X, below the pelvis');
        close(at('SKEL_R_Foot'), [0.096, 0, -0.894], 'a straight right leg reaches down'); close(at('SKEL_Head'), [0, -0.01, 0.664], 'the spine points up');
        close(at('SKEL_L_Thigh'), [-0.096, 0, -0.074], 'left hip'); close(at('SKEL_L_Calf'), [-0.096, 0.407, -0.074], 'a thigh turned a quarter turn points forward');
        assert.equal(buildPedPose({ frames: 2, duration: 1, tracks: [{ bone: 100, track: 1 }, { bone: 0, track: 1 }], values: new Float32Array(16) }), undefined);
    }],
    ['poses blend between frames along the shorter rotation', () => {
        const data: AnimData = { frames: 2, duration: 1, tracks: [{ bone: 0, track: 0 }, { bone: 0, track: 1 }, { bone: tag('SKEL_L_Thigh'), track: 1 }, { bone: tag('SKEL_R_Thigh'), track: 1 }],
            values: new Float32Array([0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, -1, 0, 0, 0, 1, 0, 0, 0, 1]) };
        const pose = buildPedPose(data)!, middle = poseWorld(pose, 0.5), foot = pose.names.indexOf('SKEL_L_Foot') * 3;
        close(Array.from(middle.subarray(0, 3)), [0, 0, 0.5], 'the root is halfway between its two positions');
        close(Array.from(middle.subarray(foot, foot + 3)), [-0.096, 0, 0.5 - 0.894], 'a rotation stored with the opposite sign is the same rotation');
        close(Array.from(poseWorld(pose, 9).subarray(0, 3)), [0, 0, 1], 'frames past the end hold the last pose');
        data.values[0] = NaN;
        assert.throws(() => buildPedPose(data), /invalid bone positions/);
    }],
    ['camera framing accounts for the head and excludes unplayed source frames', () => {
        const pose: AnimPose = { names: ['SKEL_Head'], parents: [-1], frames: 3, duration: 2, animated: 1, assumed: 0, otherBones: 0,
            positions: new Float32Array([-500, 300, 10, 4, 8, 0, 6, 8, 0]), rotations: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]) };
        const { min, max, points, angle } = poseBounds(pose, 1, 2);
        close(min, [4, 7.9, -0.1], 'played minimum');
        close(max, [6.2, 8.1, 0.1], 'played maximum');
        assert.ok(angle[1] > 0.5, 'look down on a horizontal pose');
        const camera = new PreviewCamera(Math.PI / 5);
        camera.frame(min, max, angle, points);
        close(camera.target, [5.1, 8, 0], 'frame the played motion');
    }],
    ['camera presets fit off-centre models in both axes and preserve a manual view on resize', () => {
        const camera = new PreviewCamera(Math.PI / 4);
        const min: Vec3 = [-86, 701, -1], max: Vec3 = [-69, 703, 4];
        camera.frame(min, max, [1, 0.6]);
        for (const angle of ['perspective', 'top', 'left', 'front', 'right', 'back'] as const) {
            camera.reset(angle);
            for (const [width, height] of [[1200, 240], [230, 900]]) {
                camera.resize(width, height);
                for (let corner = 0; corner < 8; corner++) {
                    const relative = min.map((v, axis) => (corner & (1 << axis) ? max[axis] : v) - camera.eye[axis]);
                    const dot = (v: Vec3): number => v.reduce((sum, component, axis) => sum + component * relative[axis], 0);
                    const halfHeight = -dot(camera.direction) * Math.tan(camera.field / 2);
                    assert.ok(Math.abs(dot(camera.up)) < halfHeight && Math.abs(dot(camera.right)) < halfHeight * width / height, angle);
                }
            }
        }
        camera.pan(40, 5, 900); camera.zoom(0.7); camera.orbit(25, 30);
        const eye = camera.eye;
        camera.resize(0, 0); camera.resize(1200, 600);
        close(camera.eye, eye, 'preserve manual view');
        camera.reset();
        close(camera.target, [-77.5, 702, 1.5], 'reset restores the model centre');
    }],
];
export async function runAnimDataTests(): Promise<void> {
    const failures: string[] = [];
    for (const [name, body] of tests) {
        try { await body(); console.log(`  ok   ${name}`); }
        catch (error) { failures.push(name); console.error(`  FAIL ${name}\n${error instanceof Error ? error.stack : String(error)}`); }
    }
    if (failures.length) { throw new Error(`${failures.length} animation data test(s) failed: ${failures.join(', ')}`); }
}
