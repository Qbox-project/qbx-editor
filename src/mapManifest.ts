import { isXml, MAX_MAP_XML_BYTES } from './mapFormat';
import { metaHash } from './metaFormat';
import { hashText } from './metaXml';
import { readPso, type PsoFile } from './psoFormat';
import { parseXml, type XmlElement } from './xmlLite';

export interface MapManifestGroup { name: string; columns: string[]; rows: string[][] }
export interface MapManifest { format: 'PSO' | 'XML'; groups: MapManifestGroup[] }

const ROOTS = ['CPackFileMetaData', 'CMfMapData'];
const MAX_ROWS = 60_000, MAX_TEXT = 8 * 1024 * 1024;
const HASH_ARRAY_BLOCK = 6;

type FieldKind = 'hash' | 'hashes' | 'text64' | 'uint' | 'mapFlags' | 'manifestFlags' | 'assetType';
type Field = [key: string, label: string, kind: FieldKind, offset: number];
interface GroupLayout { key: string; name: string; type: string; offset: number; stride: number; fields: Field[] }

// Offsets are relative to the 96-byte manifest root and to each inline array record.
const GROUPS: GroupLayout[] = [
    { key: 'MapDataGroups', name: 'Map data groups', type: 'CMapDataGroup', offset: 0, stride: 56, fields: [
        ['Name', 'Map', 'hash', 0], ['Bounds', 'Bounds', 'hashes', 8], ['Flags', 'Flags', 'mapFlags', 24],
        ['WeatherTypes', 'Weather types', 'hashes', 32], ['HoursOnOff', 'Active hours mask', 'uint', 48],
    ] },
    { key: 'HDTxdBindingArray', name: 'HD texture bindings', type: 'CHDTxdAssetBinding', offset: 16, stride: 132, fields: [
        ['targetAsset', 'Target asset', 'text64', 4], ['HDTxd', 'HD texture dictionary', 'text64', 68], ['assetType', 'Asset type', 'assetType', 0],
    ] },
    { key: 'imapDependencies', name: 'Map pack dependencies', type: 'CImapDependency', offset: 32, stride: 12, fields: [
        ['imapName', 'Map', 'hash', 0], ['itypName', 'Archetype dictionary', 'hash', 4], ['packFileName', 'Pack file', 'hash', 8],
    ] },
    { key: 'imapDependencies_2', name: 'Map dependencies', type: 'CImapDependencies', offset: 48, stride: 24, fields: [
        ['imapName', 'Map', 'hash', 0], ['itypDepArray', 'Required archetype dictionaries', 'hashes', 8], ['manifestFlags', 'Flags', 'manifestFlags', 4],
    ] },
    { key: 'itypDependencies_2', name: 'Archetype dependencies', type: 'CItypDependencies', offset: 64, stride: 24, fields: [
        ['itypName', 'Archetype dictionary', 'hash', 0], ['itypDepArray', 'Required archetype dictionaries', 'hashes', 8], ['manifestFlags', 'Flags', 'manifestFlags', 4],
    ] },
    { key: 'Interiors', name: 'Interior bounds', type: 'CInteriorBoundsFiles', offset: 80, stride: 24, fields: [
        ['Name', 'Interior', 'hash', 0], ['Bounds', 'Bounds', 'hashes', 8],
    ] },
];

class Budget {
    private rows = 0;
    private characters = 0;
    addRows(count: number): void {
        this.rows += count;
        if (this.rows > MAX_ROWS) { throw new Error('Map manifest exceeds the 60,000-row inspection limit.'); }
    }
    text(value: string): string {
        // Include room for separators when multiple dependency names occupy one cell.
        this.characters += value.length + 2;
        if (this.characters > MAX_TEXT) { throw new Error('Map manifest text exceeds the inspection budget.'); }
        return value;
    }
}

function xmlValue(element: XmlElement): string {
    return (element.attributes.value ?? element.text).trim();
}

function xmlGroups(root: XmlElement, budget: Budget): MapManifestGroup[] {
    if (!ROOTS.includes(root.name)) { throw new Error(`Expected a GTA map manifest, found XML root <${root.name}>.`); }
    const groups: MapManifestGroup[] = [];
    for (const layout of GROUPS) {
        const rows: string[][] = [];
        for (const list of root.children.filter(node => node.name === layout.key)) {
            for (const item of list.children) {
                if (item.name !== 'Item') { continue; }
                budget.addRows(1);
                rows.push(layout.fields.map(([key, , kind]) => {
                    const element = item.children.find(child => child.name === key);
                    if (!element) { return ''; }
                    if (kind === 'hashes' && element.children.length) {
                        return element.children.filter(child => child.name === 'Item').map(child => budget.text(xmlValue(child))).join(', ');
                    }
                    return budget.text(xmlValue(element));
                }));
            }
        }
        if (rows.length) { groups.push({ name: layout.name, columns: layout.fields.map(field => field[1]), rows }); }
    }
    return groups;
}

function flags(value: number, labels: string[]): string {
    const names = labels.filter((_, index) => (value & (1 << index)) !== 0);
    const unknown = (value & ~((1 << labels.length) - 1)) >>> 0;
    if (unknown) { names.push('0x' + unknown.toString(16).toUpperCase()); }
    return names.join(' ');
}

function binaryValue(file: PsoFile, kind: FieldKind, at: number, budget: Budget): string {
    const data = file.data;
    function name(offset: number): string {
        const hash = data.readUInt32BE(offset);
        return budget.text(hash ? file.names.get(hash) ?? hashText(hash) : '');
    }
    switch (kind) {
        case 'hash': return name(at);
        case 'hashes': {
            const array = file.array(at, 4, HASH_ARRAY_BLOCK), names: string[] = [];
            for (let i = 0; i < array.count; i++) { names.push(name(array.offset + 4 * i)); }
            return names.join(', ');
        }
        case 'text64': {
            const bytes = data.subarray(at, at + 64), end = bytes.indexOf(0);
            return budget.text(bytes.toString('utf8', 0, end < 0 ? bytes.length : end));
        }
        case 'uint': return budget.text(String(data.readUInt32BE(at)));
        case 'mapFlags': return budget.text(flags(data.readUInt32BE(at), ['TIME_DEPENDENT', 'WEATHER_DEPENDENT']));
        case 'manifestFlags': return budget.text(flags(data.readUInt32BE(at), ['INTERIOR_DATA']));
        case 'assetType': {
            const type = data.readUInt32BE(at);
            return budget.text(['AT_TXD', 'AT_DRB', 'AT_DWD', 'AT_FRG'][type] ?? String(type));
        }
    }
}

function binaryGroups(file: PsoFile, budget: Budget): MapManifestGroup[] {
    if (!ROOTS.some(type => metaHash(type) === file.root.type)) {
        throw new Error(`Expected a GTA map manifest, found PSO root ${hashText(file.root.type)}.`);
    }
    if (file.root.length < 96) { throw new Error('Truncated PSO map manifest root.'); }
    const groups: MapManifestGroup[] = [];
    for (const layout of GROUPS) {
        const array = file.array(file.root.offset + layout.offset, layout.stride, metaHash(layout.type));
        if (!array.count) { continue; }
        budget.addRows(array.count);
        const rows: string[][] = [];
        for (let i = 0; i < array.count; i++) {
            const start = array.offset + i * layout.stride;
            rows.push(layout.fields.map(([, , kind, offset]) => binaryValue(file, kind, start + offset, budget)));
        }
        groups.push({ name: layout.name, columns: layout.fields.map(field => field[1]), rows });
    }
    return groups;
}

/** Reads the six dependency tables of the GTA V map pack manifest in PSO or CodeWalker XML. */
export function readMapManifest(bytes: Buffer): MapManifest {
    const budget = new Budget();
    if (bytes.length > MAX_MAP_XML_BYTES) { throw new Error('Map manifest exceeds the 32 MiB inspection limit.'); }
    if (isXml(bytes)) { return { format: 'XML', groups: xmlGroups(parseXml(bytes.toString('utf8')), budget) }; }
    if (bytes.toString('latin1', 0, 4) !== 'PSIN') {
        throw new Error('Unsupported map manifest encoding. Open a PSO binary or a CodeWalker XML export.');
    }
    return { format: 'PSO', groups: binaryGroups(readPso(bytes), budget) };
}
