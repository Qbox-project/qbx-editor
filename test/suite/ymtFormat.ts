import * as assert from 'node:assert/strict';
import { metaHash } from '../../src/metaFormat';
import { parseXml } from '../../src/xmlLite';
import { inspectYmt } from '../../src/ymtFormat';
import { syntheticMeta } from './mapFixtures';

function section(tag: string, length: number): Buffer {
    const bytes = Buffer.alloc(length);
    bytes.write(tag); bytes.writeUInt32BE(length, 4);
    return bytes;
}

type Field = [name: string | number, type: number, subtype: number, offset: number, reference?: number];
function schemaStructure(size: number, fields: Field[]): Buffer {
    const bytes = Buffer.alloc(12 + fields.length * 12);
    bytes.writeUInt16BE(fields.length, 2); bytes.writeUInt32BE(size, 4);
    fields.forEach(([name, type, subtype, offset, reference], i) => {
        const from = 12 + i * 12;
        bytes.writeUInt32BE(typeof name === 'string' ? metaHash(name) : name, from);
        bytes[from + 4] = type; bytes[from + 5] = subtype;
        bytes.writeUInt16BE(offset, from + 6); bytes.writeUInt32BE(reference ?? 0, from + 8);
    });
    return bytes;
}

function scenarioPso() {
    const rootType = metaHash('CScenarioPointManifest'), groupType = metaHash('CScenarioPointGroup');
    const data = section('PSIN', 64);
    // The first group is padding. The pointer selects the second group within the same PMAP block.
    data.writeUInt32BE(metaHash('test_group'), 16); data[20] = 1;
    data.writeUInt32BE(0x8001, 24);
    data.writeInt32BE(-7, 32);
    data.writeUInt32BE(2, 40); data.writeUInt16BE(1, 48); data.writeUInt16BE(1, 50);
    data.writeInt32BE(2, 56);
    const map = section('PMAP', 64);
    map.writeUInt32BE(3, 8); map.writeUInt16BE(3, 12); map.writeUInt16BE(0x7070, 14);
    [[groupType, 8, 16], [12, 24, 8], [rootType, 32, 32]].forEach(([type, at, length], i) => {
        const entry = 16 + 16 * i;
        map.writeUInt32BE(type, entry); map.writeUInt32BE(at, entry + 4); map.writeUInt32BE(length, entry + 12);
    });
    const modeType = metaHash('TestMode'), enumeration = Buffer.alloc(12);
    enumeration.writeUInt32BE(0x01000001); enumeration.writeUInt32BE(metaHash('MODE_TEST'), 4); enumeration.writeInt32BE(2, 8);
    const definitions: [number, Buffer][] = [
        [rootType, schemaStructure(32, [['VersionNumber', 5, 0, 0], [0x100, 12, 3, 0], ['Groups', 13, 0, 8, 1],
            ['mode', 14, 0, 24, modeType], ['extra', 0x7f, 9, 28]])],
        [groupType, schemaStructure(8, [['Name', 11, 7, 0], ['EnabledByDefault', 0, 0, 4]])],
        [modeType, enumeration],
    ];
    let cursor = 12 + definitions.length * 8;
    const schema = section('PSCH', cursor + definitions.reduce((sum, pair) => sum + pair[1].length, 0));
    schema.writeUInt32BE(definitions.length, 8);
    definitions.forEach(([type, bytes], i) => {
        schema.writeUInt32BE(type, 12 + i * 8); schema.writeUInt32BE(cursor, 16 + i * 8);
        bytes.copy(schema, cursor); cursor += bytes.length;
    });
    const words = Buffer.from('test_group\0MODE_TEST\0mode\0extra\0');
    const names = section('STRS', 8 + words.length);
    words.copy(names, 8);
    return { data, map, schema, names, pack: () => Buffer.concat([data, map, schema, names]) };
}

function rbfDescriptor(id: number, type: number, name: string): Buffer {
    return Buffer.concat([Buffer.from([id, type, name.length, 0]), Buffer.from(name)]);
}

export async function runYmtFormatTests(): Promise<void> {
    const xml = '<CPedVariationInfo>\n  <name>tailor &amp; co</name>\n</CPedVariationInfo>';
    assert.deepEqual(await inspectYmt(Buffer.from('\ufeff' + xml)), { format: 'XML', xml });
    assert.equal((await inspectYmt(Buffer.from('\ufeff' + xml, 'utf16le'))).xml, xml);
    await assert.rejects(inspectYmt(Buffer.from('<root><name></root>')), /closing tag/);
    await assert.rejects(inspectYmt(Buffer.from('<root/>\x00')), /XML character/);
    await assert.rejects(inspectYmt(Buffer.from([0x3c, 0xff])), /encoded data/);
    const oversizedXml = Buffer.alloc(32 * 1024 * 1024 + 1);
    oversizedXml[0] = 0x3c;
    await assert.rejects(inspectYmt(oversizedXml), /32 MiB/);

    // Use a version-2 META payload whose root is independent of the map viewer's accepted document types.
    const meta = await inspectYmt(syntheticMeta({ $type: 'CBlockDesc', version: 42, exportedBy: 'test & demo' }));
    assert.equal(meta.format, 'RSC7 META');
    assert.match(meta.xml, /<CBlockDesc>/);
    assert.match(meta.xml, /<version value="42" \/>/);
    assert.match(meta.xml, /<exportedBy>test &amp; demo<\/exportedBy>/);
    await assert.rejects(inspectYmt(syntheticMeta({ $type: 'CBlockDesc' }, { mutate: (pages) => pages.writeInt32LE(0, 0x1c) })), /root data block/);

    const pso = scenarioPso(), inspected = await inspectYmt(pso.pack());
    assert.equal(inspected.format, 'PSO');
    const root = parseXml(inspected.xml);
    assert.equal(root.name, 'CScenarioPointManifest');
    assert.equal(root.children[0].attributes.value, '-7');
    const group = root.children.find((field) => field.name === 'Groups')!.children[0];
    assert.equal(group.attributes.type, 'CScenarioPointGroup');
    assert.equal(group.children[0].text, 'test_group');
    assert.equal(group.children[1].attributes.value, 'true');
    assert.match(inspected.xml, /<mode value="MODE_TEST" \/>/);
    assert.match(inspected.xml, /<extra inspection="unsupported PSO field" type="127" subtype="9"/);
    // Occlusion metadata uses arrays of contiguous structures. Their descriptors use the same packed offsets.
    const contiguous = scenarioPso(), itemField = contiguous.schema.readUInt32BE(16) + 24;
    contiguous.schema[itemField + 5] = 0;
    contiguous.schema.writeUInt32BE(metaHash('CScenarioPointGroup'), itemField + 8);
    contiguous.data.writeUInt32BE(0x8001, 40);
    assert.equal((await inspectYmt(contiguous.pack())).xml, inspected.xml);
    contiguous.data.writeUInt32BE(2, 40);
    await assert.rejects(inspectYmt(contiguous.pack()), /wrong block type/);
    await assert.rejects(inspectYmt(Buffer.concat([pso.data, pso.map])), /no embedded schema/);
    pso.data.writeUInt32BE(0xfff, 24);
    await assert.rejects(inspectYmt(pso.pack()), /pointer falls outside/);
    pso.schema.writeUInt32BE(0xffffffff, 16);
    await assert.rejects(inspectYmt(pso.pack()), /schema index/);

    const close = Buffer.from([255, 255]), rbf = Buffer.concat([
        Buffer.from('RBF0'), rbfDescriptor(0, 0, 'CMapParentTxds'), Buffer.from([0, 0, 0, 0, 1, 0]),
        rbfDescriptor(1, 0x60, 'platform'), Buffer.from([2, 0]), Buffer.from('PC'),
        rbfDescriptor(2, 0, 'parent'), Buffer.alloc(6), Buffer.from([253, 255, 4, 0, 0, 0]), Buffer.from('a&b\0'), close,
        rbfDescriptor(3, 0x20, 'enabled'), Buffer.from([3, 0x30]), close,
    ]);
    const rbfResult = await inspectYmt(rbf);
    assert.equal(rbfResult.format, 'RBF0');
    assert.match(rbfResult.xml, /<CMapParentTxds platform="PC">/);
    assert.match(rbfResult.xml, /<parent>a&amp;b<\/parent>/);
    assert.match(rbfResult.xml, /<enabled value="true" \/>[\s\S]*<enabled value="false" \/>/);
    const vector = Buffer.alloc(12);
    vector.writeFloatLE(-1.25, 0); vector.writeFloatLE(0.5, 4); vector.writeFloatLE(12, 8);
    const rbfVector = Buffer.concat([rbf.subarray(0, -2), rbfDescriptor(4, 0x50, 'location'), vector,
        Buffer.from([253, 255, 3, 0, 0, 0, 0, 2, 255]), close]);
    const withVector = await inspectYmt(rbfVector);
    assert.match(withVector.xml, /<location x="-1.25" y="0.5" z="12" \/>/);
    assert.match(withVector.xml, /<Bytes encoding="hex">0002ff<\/Bytes>/);
    await assert.rejects(inspectYmt(rbf.subarray(0, -2)), /truncated/);
    await assert.rejects(inspectYmt(Buffer.concat([rbf, close])), /trailing data/);
    await assert.rejects(inspectYmt(Buffer.from('RBF1')), /unsupported RBF version/i);
    await assert.rejects(inspectYmt(Buffer.from('FXAP')), /escrow/i);
    await assert.rejects(inspectYmt(Buffer.from('random bytes')), /Unrecognized YMT format/);
    console.log('  ok   XML, RSC7 META, PSO and RBF0 YMT inspection');
}
