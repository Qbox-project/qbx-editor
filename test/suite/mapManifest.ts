import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { readMapManifest } from '../../src/mapManifest';
import { metaHash } from '../../src/metaFormat';
import { readPso } from '../../src/psoFormat';

const fixtures = path.resolve(__dirname, '../../../test/fixtures/mapManifest');

/** The original XML beside this fixture was compiled with CodeWalker's XmlPso writer. */
export function mapManifestFixture(): Buffer {
    return readFileSync(path.join(fixtures, '_manifest.ymf'));
}

function section(tag: string, payload: Buffer): Buffer {
    const header = Buffer.alloc(8);
    header.write(tag); header.writeUInt32BE(payload.length + 8, 4);
    return Buffer.concat([header, payload]);
}

export function runMapManifestTests(): void {
    const binary = mapManifestFixture(), xml = readFileSync(path.join(fixtures, '_manifest.ymf.xml'));
    const fromBinary = readMapManifest(binary), fromXml = readMapManifest(xml);
    assert.equal(fromBinary.format, 'PSO');
    assert.equal(fromXml.format, 'XML');
    assert.deepEqual(fromBinary.groups.map(group => [group.name, group.columns]), fromXml.groups.map(group => [group.name, group.columns]));
    // Independent values from CodeWalker's PSO-to-XML export, including unknown hashes.
    assert.deepEqual(fromBinary.groups.map(group => [group.name, group.rows]), [
        ['Map data groups', [['hash_F06266EB', 'hash_B2A5D102, hash_04532451', 'TIME_DEPENDENT WEATHER_DEPENDENT', 'hash_48BF72A9', '8388611']]],
        ['HD texture bindings', [['canal_pump_shell', 'canal_pump_detail', 'AT_DRB']]],
        ['Map pack dependencies', [['hash_3F5C0095', 'hash_435E836B', 'hash_CAC2967F']]],
        ['Map dependencies', [['hash_CA921632', 'hash_4D2D3061, hash_435E836B', 'INTERIOR_DATA'], ['hash_25DBD7B8', '', '']]],
        ['Archetype dependencies', [['hash_4D2D3061', 'hash_5C36F687, hash_EE010203', 'INTERIOR_DATA']]],
        ['Interior bounds', [['hash_65761DB2', 'hash_7CDC2558, hash_4EBD1047']]],
    ]);

    const stringTables = [
        section('STRF', Buffer.from('canal_pump_night\0canal_bank\0canal_rail\0RAIN\0canal_approach\0canal_signs\0canal_pack\0')),
        section('STRS', Buffer.from('canal_pump_map\0canal_shells\0canal_lights\0canal_doors\0canal_pump_room\0canal_floor\0canal_walls\0')),
    ];
    assert.deepEqual(readMapManifest(Buffer.concat([binary, ...stringTables])).groups, fromXml.groups);
    assert.deepEqual(fromXml.groups[3].rows, [['canal_pump_map', 'canal_shells, canal_signs', 'INTERIOR_DATA'], ['canal_lights', '', '']]);
    assert.deepEqual(fromXml.groups[5].rows, [['canal_pump_room', 'canal_floor, canal_walls']]);
    assert.deepEqual(readMapManifest(Buffer.from('\uFEFF <?xml version="1.0"?><CMfMapData><Interiors/></CMfMapData>')), { format: 'XML', groups: [] });
    assert.deepEqual(readMapManifest(Buffer.from(xml.toString().replaceAll('CPackFileMetaData', 'CMfMapData'))), fromXml);
    for (const invalid of ['<CMapData/>', '<CPackFileMetaData><Interiors></CPackFileMetaData>', 'RBF\0', 'RSC7', '']) {
        assert.throws(() => readMapManifest(Buffer.from(invalid)), /manifest|XML/);
    }

    const pso = readPso(binary), map = pso.sections.get('PMAP')!;
    const rootId = map.readUInt32BE(8), mapAt = pso.data.length;
    const rootEntry = mapAt + 16 + (rootId - 1) * 16;
    assert.ok(rootId > 1, 'fixture exercises a root located after its dependencies');
    function changed(at: number, value: number): Buffer {
        const copy = Buffer.from(binary);
        copy.writeUInt32BE(value, at);
        return copy;
    }
    assert.deepEqual(readMapManifest(changed(rootEntry, metaHash('CMfMapData'))), fromBinary);
    assert.throws(() => readMapManifest(changed(rootEntry, metaHash('CMapTypes'))), /PSO root/);
    assert.throws(() => readMapManifest(changed(rootEntry + 12, 95)), /manifest root/);
    assert.throws(() => readMapManifest(changed(rootEntry + 4, mapAt)), /outside PSIN/);
    assert.throws(() => readMapManifest(changed(mapAt + 8, 0)), /root block ID/);
    assert.throws(() => readMapManifest(changed(4, 0)), /section/);
    assert.throws(() => readMapManifest(binary.subarray(0, mapAt)), /PMAP/);
    assert.throws(() => readMapManifest(binary.subarray(0, binary.length - 1)), /section/);
    assert.throws(() => readMapManifest(Buffer.concat([binary, map])), /Duplicate PSO section/);
    assert.throws(() => readMapManifest(Buffer.concat([binary, section('STRS', Buffer.from('unterminated'))])), /string/);

    const mapArray = pso.root.offset + 48;
    const firstMap = pso.array(mapArray, 24).offset;
    assert.throws(() => readMapManifest(changed(mapArray, rootId)), /wrong block type/);
    // The following record and hash reads still fit in PSIN, but would cross their individual PMAP blocks.
    assert.throws(() => readMapManifest(changed(mapArray + 8, 0x00030003)), /outside its block/);
    assert.throws(() => readMapManifest(changed(firstMap + 8, 0xfffff001)), /outside its block/);
    assert.equal(readMapManifest(changed(firstMap + 4, 0x80000001)).groups[3].rows[0][2], 'INTERIOR_DATA 0x80000000');

    const extendedMap = Buffer.concat([map.subarray(0, 12), Buffer.alloc(4), map.subarray(12, 16), Buffer.alloc(4), map.subarray(16)]);
    extendedMap.writeUInt32BE(extendedMap.length, 4);
    assert.deepEqual(readMapManifest(Buffer.concat([pso.data, extendedMap, binary.subarray(mapAt + map.length)])), fromBinary);

    assert.throws(() => readMapManifest(Buffer.from('<CPackFileMetaData><Interiors>' + '<Item/>'.repeat(60_001) + '</Interiors></CPackFileMetaData>')), /row inspection limit/);
}
