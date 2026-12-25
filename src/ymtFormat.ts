import { TextDecoder } from 'node:util';
import { inspectResourceHeader, MAX_ASSET_BYTES } from './assetFormats';
import { isXml, MAX_MAP_XML_BYTES } from './mapFormat';
import { ARRAY_INFO, metaHash, parseMeta } from './metaFormat';
import { metaNames } from './metaNames';
import { floatText, hashText, MAX_META_XML_CHARACTERS, metaToXml } from './metaXml';
import { readPso, type PsoFile } from './psoFormat';
import { MAX_XML_ELEMENTS, parseXml } from './xmlLite';

const HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n';
const XML_NAME = /^[A-Za-z_][\w.-]*$/;
const INVALID_XML_CHAR = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/;

function escaped(value: string): string {
    if (INVALID_XML_CHAR.test(value)) { throw new Error('A metadata string contains an invalid XML character.'); }
    return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[ch]!);
}

class XmlOutput {
    private readonly parts = [HEADER];
    private length = HEADER.length;
    private records = 0;
    visit(depth: number): void {
        if (depth > 64 || ++this.records > MAX_XML_ELEMENTS) {
            throw new Error('YMT metadata exceeds the 64-level or 500,000-value inspection limit.');
        }
    }
    write(value: string): void {
        this.length += value.length;
        if (this.length > MAX_META_XML_CHARACTERS) { throw new Error('YMT XML exceeds the 32 MiB inspection limit.'); }
        this.parts.push(value);
    }
    line(depth: number, value: string): void { this.write('  '.repeat(depth) + value + '\n'); }
    toString(): string { return this.parts.join(''); }
}

function rbfXml(bytes: Buffer): string {
    let cursor = 4;
    const descriptors: string[] = [], out = new XmlOutput();
    function take(size: number): number {
        if (size < 0 || size > bytes.length - cursor) { throw new Error('RBF0 YMT contains a truncated or invalid-length record.'); }
        const from = cursor;
        cursor += size;
        return from;
    }
    function string(): string {
        const length = bytes.readInt16LE(take(2)), at = take(length);
        return bytes.toString('latin1', at, at + length);
    }
    function descriptor(): { type: number; name: string } {
        const at = take(2), id = bytes[at], type = bytes[at + 1];
        if (id === descriptors.length) {
            const name = string();
            if (!XML_NAME.test(name)) { throw new Error('RBF0 YMT contains a descriptor name that cannot be represented as an XML tag.'); }
            descriptors.push(name);
        }
        if (id >= descriptors.length) { throw new Error(`RBF0 YMT references undefined descriptor ${id}.`); }
        return { name: descriptors[id], type };
    }
    function scalar(type: number): string {
        switch (type) {
            case 0x10: return String(bytes.readUInt32LE(take(4)));
            case 0x20: return 'true';
            case 0x30: return 'false';
            case 0x40: return floatText(bytes.readFloatLE(take(4)));
            case 0x60: return escaped(string());
            default: throw new Error(`Unsupported RBF0 YMT scalar type 0x${type.toString(16)}.`);
        }
    }
    function marker(id: number): void {
        const at = take(2);
        if (bytes[at] !== id || bytes[at + 1] !== 0xff) { throw new Error('Invalid RBF0 YMT record marker.'); }
    }
    function structure(name: string, depth: number): void {
        out.visit(depth);
        const header = take(6), count = bytes.readInt16LE(header + 4);
        if (count < 0) { throw new Error('Invalid RBF0 YMT attribute count.'); }
        const attributes = new Set<string>();
        out.write('  '.repeat(depth) + '<' + name);
        for (let i = 0; i < count; i++) {
            out.visit(depth);
            const field = descriptor();
            if (attributes.has(field.name)) { throw new Error(`Duplicate RBF0 YMT attribute ${field.name}.`); }
            attributes.add(field.name);
            out.write(` ${field.name}="${scalar(field.type)}"`);
        }
        if (bytes[cursor] === 0xff) { marker(0xff); out.write(' />\n'); return; }
        out.write('>');
        let nested = false;
        while (bytes[cursor] !== 0xff) {
            if (bytes[cursor] === 0xfd) {
                out.visit(depth);
                marker(0xfd);
                const length = bytes.readInt32LE(take(4)), at = take(length), blob = bytes.subarray(at, at + length);
                if (!attributes.has('content') && length && blob[length - 1] === 0) {
                    if (length > MAX_META_XML_CHARACTERS) { throw new Error('RBF0 text exceeds the XML inspection limit.'); }
                    const value = blob.toString('latin1', 0, length - 1);
                    if (!INVALID_XML_CHAR.test(value)) {
                        for (let i = 0; i < value.length; i += 8192) { out.write(escaped(value.slice(i, i + 8192))); }
                        continue;
                    }
                }
                if (length * 2 > MAX_META_XML_CHARACTERS) { throw new Error('RBF0 binary data exceeds the XML inspection limit.'); }
                if (!nested) { out.write('\n'); nested = true; }
                out.line(depth + 1, `<Bytes encoding="hex">${blob.toString('hex')}</Bytes>`);
                continue;
            }
            if (!nested) { out.write('\n'); nested = true; }
            const field = descriptor();
            if (field.type === 0) { structure(field.name, depth + 1); continue; }
            out.visit(depth + 1);
            if (field.type === 0x50) {
                const at = take(12);
                const axes = ['x', 'y', 'z'].map((axis, i) => ` ${axis}="${floatText(bytes.readFloatLE(at + i * 4))}"`).join('');
                out.line(depth + 1, `<${field.name}${axes} />`);
            } else {
                const value = scalar(field.type);
                out.line(depth + 1, field.type === 0x60 ? `<${field.name}>${value}</${field.name}>` : `<${field.name} value="${value}" />`);
            }
        }
        marker(0xff);
        out.line(nested ? depth : 0, `</${name}>`);
    }
    const root = descriptor();
    if (root.type !== 0) { throw new Error('RBF0 YMT root must be a structure.'); }
    structure(root.name, 0);
    if (cursor !== bytes.length) { throw new Error('RBF0 YMT contains trailing data after the root structure.'); }
    return out.toString();
}

interface PsoField { name: number; type: number; subtype: number; offset: number; reference: number }
interface PsoStructure { size: number; fields: PsoField[] }
const VALUE = { bool: 0, i8: 1, u8: 2, i16: 3, u16: 4, i32: 5, u32: 6, float: 7, vec2: 8, vec3: 9, vec4: 10,
    string: 11, structure: 12, array: 13, enumeration: 14, flags: 15, vec3a: 20, vec4a: 21 } as const;
// These PSO identifier spellings supplement the map and ped META dictionary.
const PSO_NAMES = new Map(`CScenarioPointManifest CScenarioPointRegionDef CScenarioPointGroup VersionNumber RegionDefs
Groups InteriorNames Name AABB EnabledByDefault min max naOcclusionInteriorMetadata naOcclusionPathNodeChildMetadata
naOcclusionPathNodeMetadata naOcclusionPortalEntityMetadata naOcclusionPortalInfoMetadata PortalInfoList PathNodeList
InteriorProxyHash PortalIdx RoomIdx DestInteriorHash DestRoomIdx PortalEntityList LinkType MaxOcclusion EntityModelHashkey
IsDoor IsGlass Key PathNodeChildList PathNodeKey PortalInfoIdx`.split(/\s+/).map((name) => [metaHash(name), name]));

function psoSchema(section: Buffer) {
    const structures = new Map<number, PsoStructure>(), enums = new Map<number, Map<number, number>>();
    if (section.length < 12) { throw new Error('Truncated PSO schema header.'); }
    const count = section.readUInt32BE(8), tableEnd = 12 + count * 8;
    if (count > 4096 || tableEnd > section.length) { throw new Error('Invalid PSO schema index.'); }
    let remaining = 128_000;
    for (let i = 12; i < tableEnd; i += 8) {
        const name = section.readUInt32BE(i), at = section.readUInt32BE(i + 4);
        if (at < tableEnd || at + 4 > section.length) { throw new Error('PSO schema index points outside its definitions.'); }
        const kind = section[at];
        if (kind > 1) { throw new Error(`Unsupported PSO schema definition type ${kind}.`); }
        const entries = kind === 0 ? section.readUInt16BE(at + 2) : section.readUIntBE(at + 1, 3);
        const start = at + (kind === 0 ? 12 : 4), stride = kind === 0 ? 12 : 8;
        if (entries > remaining || start + entries * stride > section.length) { throw new Error('PSO schema entries are truncated or exceed the inspection limit.'); }
        remaining -= entries;
        if (kind === 1) {
            const values = new Map<number, number>();
            for (let j = 0; j < entries; j++) {
                const from = start + j * 8;
                values.set(section.readInt32BE(from + 4), section.readUInt32BE(from));
            }
            enums.set(name, values);
        } else {
            const fields: PsoField[] = [];
            for (let j = 0; j < entries; j++) {
                const from = start + j * 12;
                fields.push({ name: section.readUInt32BE(from), type: section[from + 4], subtype: section[from + 5],
                    offset: section.readUInt16BE(from + 6), reference: section.readUInt32BE(from + 8) });
            }
            structures.set(name, { size: section.readUInt32BE(at + 4), fields });
        }
    }
    return { structures, enums };
}

function psoXml(file: PsoFile): string {
    const out = new XmlOutput(), data = file.data;
    const knownName = (hash: number) => PSO_NAMES.get(hash) ?? metaNames().get(hash) ?? file.names.get(hash);
    function tagName(hash: number): string {
        const name = knownName(hash);
        return name && XML_NAME.test(name) ? name : hashText(hash);
    }
    const schema = file.sections.get('PSCH');
    if (!schema) { throw new Error(`PSO YMT root ${tagName(file.root.type)} has no embedded schema (PSCH) for field inspection.`); }
    const { structures, enums } = psoSchema(schema);
    function size(field: PsoField): number | undefined {
        switch (field.type) {
            case VALUE.bool: case VALUE.i8: case VALUE.u8: return 1;
            case VALUE.i16: case VALUE.u16: return 2;
            case VALUE.i32: case VALUE.u32: case VALUE.float: return 4;
            case VALUE.vec2: return 8;
            case VALUE.vec3: case VALUE.vec4: case VALUE.vec3a: case VALUE.vec4a: return 16;
            case VALUE.enumeration: return field.subtype === 0 ? 4 : field.subtype === 2 ? 1 : undefined;
            case VALUE.flags: return [4, 2, 1][field.subtype];
            case VALUE.string:
                switch (field.subtype) {
                    case 0: return field.reference >>> 16;
                    case 1: case 2: return 8;
                    case 3: return 16;
                    case 7: case 8: return 4;
                    default: return undefined;
                }
            case VALUE.structure:
                return field.subtype === 0 ? structures.get(field.reference)?.size
                    : field.subtype === 3 || field.subtype === 4 ? 8 : undefined;
            default: return undefined;
        }
    }
    function pointer(at: number) {
        const packed = data.readUInt32BE(at);
        if (!packed) { return undefined; }
        const block = file.blocks[(packed & 0xfff) - 1], relative = packed >>> 12;
        if (!block || relative >= block.length) { throw new Error('PSO YMT pointer falls outside its target block.'); }
        return { type: block.type, at: block.offset + relative, end: block.offset + block.length };
    }
    function stringValue(field: PsoField, at: number, width: number): string {
        if (field.subtype === 7 || field.subtype === 8) {
            const hash = data.readUInt32BE(at);
            return hash ? escaped(file.names.get(hash) ?? knownName(hash) ?? hashText(hash)) : '';
        }
        let value: Buffer;
        if (field.subtype === 0) { value = data.subarray(at, at + width); }
        else {
            const target = pointer(at);
            if (!target) { return ''; }
            const length = field.subtype === 3 ? data.readUInt16BE(at + 8) : Math.min(target.end - target.at, 65536);
            if (target.at + length > target.end) { throw new Error('PSO YMT string extends past its data block.'); }
            value = data.subarray(target.at, target.at + length);
            if (field.subtype !== 3 && !value.includes(0)) { throw new Error('Unterminated PSO YMT string.'); }
        }
        const nul = value.indexOf(0);
        return escaped(value.toString('latin1', 0, nul < 0 ? value.length : nul));
    }
    function unsupported(name: string, field: PsoField, depth: number): void {
        out.line(depth, `<${name} inspection="unsupported PSO field" type="${field.type}" subtype="${field.subtype}" reference="${hashText(field.reference)}" />`);
    }
    function array(name: string, field: PsoField, owner: PsoStructure, at: number, end: number, depth: number): void {
        const index = field.reference & 0xffff;
        const item = owner.fields[index < owner.fields.length ? index : index & 0xfff];
        if (!item || item.name !== ARRAY_INFO) { throw new Error(`PSO YMT array ${name} has no valid item definition.`); }
        const stride = size(item);
        if (!stride) {
            out.line(depth, `<${name} inspection="unsupported PSO array items" itemType="${item.type}" itemSubtype="${item.subtype}" />`);
            return;
        }
        let count: number, from: number;
        if (field.subtype === 0 || (field.subtype === 4 && item.type === VALUE.structure && item.subtype === 3)) {
            if (at + 16 > end) { throw new Error(`PSO YMT array descriptor for ${name} extends past its structure.`); }
            const expected = item.type === VALUE.structure && item.subtype === 0 ? item.reference : undefined;
            const range = file.array(at, stride, expected);
            count = range.count; from = range.offset;
        } else if (field.subtype === 1 || field.subtype === 2) {
            count = field.reference >>> 16; from = at;
            if (from + count * stride > end) { throw new Error(`Inline PSO YMT array ${name} exceeds its structure.`); }
        } else { unsupported(name, field, depth); return; }
        if (!count) { out.line(depth, `<${name} />`); return; }
        out.line(depth, `<${name}>`);
        for (let i = 0; i < count; i++) { render('Item', item, owner, from + i * stride, from + (i + 1) * stride, depth + 1); }
        out.line(depth, `</${name}>`);
    }
    function render(name: string, field: PsoField, owner: PsoStructure, at: number, end: number, depth: number): void {
        out.visit(depth);
        if (at > end) { throw new Error(`PSO YMT field ${name} starts beyond its structure.`); }
        if (field.type === VALUE.array) { array(name, field, owner, at, end, depth); return; }
        const width = size(field);
        if (width === undefined) { unsupported(name, field, depth); return; }
        if (at + width > end) { throw new Error(`PSO YMT field ${name} extends past its structure.`); }
        let value: string | number;
        switch (field.type) {
            case VALUE.structure: {
                if (field.subtype === 0) { structure(name, field.reference, at, end, depth); }
                else {
                    const target = pointer(at);
                    if (target) { structure(name, target.type, target.at, target.end, depth); }
                    else { out.line(depth, `<${name} />`); }
                }
                return;
            }
            case VALUE.string:
                out.line(depth, `<${name}>${stringValue(field, at, width)}</${name}>`); return;
            case VALUE.vec2: case VALUE.vec3: case VALUE.vec4: case VALUE.vec3a: case VALUE.vec4a: {
                const axes = field.type === VALUE.vec2 ? 'xy' : field.type === VALUE.vec3 || field.type === VALUE.vec3a ? 'xyz' : 'xyzw';
                const attrs = Array.from(axes, (axis, i) => ` ${axis}="${floatText(data.readFloatBE(at + 4 * i))}"`).join('');
                out.line(depth, `<${name}${attrs} />`); return;
            }
            case VALUE.bool: value = data[at] ? 'true' : 'false'; break;
            case VALUE.i8: value = data.readInt8(at); break;
            case VALUE.u8: value = data[at]; break;
            case VALUE.i16: value = data.readInt16BE(at); break;
            case VALUE.u16: value = data.readUInt16BE(at); break;
            case VALUE.i32: value = data.readInt32BE(at); break;
            case VALUE.u32: value = data.readUInt32BE(at); break;
            case VALUE.float: value = floatText(data.readFloatBE(at)); break;
            case VALUE.flags: value = '0x' + data.readUIntBE(at, width).toString(16).padStart(width * 2, '0'); break;
            case VALUE.enumeration: {
                const number = width === 1 ? data[at] : data.readInt32BE(at), hash = enums.get(field.reference)?.get(number);
                value = hash === undefined ? number : escaped(knownName(hash) ?? hashText(hash));
                break;
            }
            default: unsupported(name, field, depth); return;
        }
        out.line(depth, `<${name} value="${value}" />`);
    }
    function structure(name: string, type: number, at: number, limit: number, depth: number): void {
        const info = structures.get(type);
        if (!info) { throw new Error(`PSO YMT has no embedded definition for structure ${tagName(type)}.`); }
        const end = at + info.size;
        if (end > limit) { throw new Error(`PSO YMT structure ${name} extends past its data block.`); }
        const attr = name === tagName(type) ? '' : ` type="${tagName(type)}"`;
        out.line(depth, `<${name}${attr}>`);
        for (const field of info.fields) {
            if (field.name === ARRAY_INFO) { out.visit(depth); }
            else { render(tagName(field.name), field, info, at + field.offset, end, depth + 1); }
        }
        out.line(depth, `</${name}>`);
    }
    structure(tagName(file.root.type), file.root.type, file.root.offset, file.root.offset + file.root.length, 0);
    return out.toString();
}

/** Returns the original text of an XML YMT or an XML inspection view of its binary metadata. */
export async function inspectYmt(bytes: Buffer): Promise<{ format: string; xml: string }> {
    if (bytes.length > MAX_ASSET_BYTES) { throw new Error('YMT file exceeds the 64 MiB input limit.'); }
    const magic = bytes.toString('latin1', 0, 4);
    switch (magic) {
        case 'RSC7': return { format: 'RSC7 META', xml: metaToXml(await parseMeta(bytes)) };
        case 'PSIN': return { format: 'PSO', xml: psoXml(readPso(bytes)) };
        case 'RBF0': return { format: 'RBF0', xml: rbfXml(bytes) };
        case 'RSC8': case 'FXAP': throw new Error(inspectResourceHeader(bytes).notes.join(' '));
    }
    if (magic.startsWith('RBF')) { throw new Error('Unsupported RBF version. The YMT inspector reads RBF0.'); }
    const bom = bytes.length >= 2 ? bytes.readUInt16BE() : 0;
    if (bom === 0xfffe || bom === 0xfeff || isXml(bytes)) {
        if (bytes.length > MAX_MAP_XML_BYTES) { throw new Error('YMT XML exceeds the 32 MiB input limit.'); }
        const encoding = bom === 0xfffe ? 'utf-16le' : bom === 0xfeff ? 'utf-16be' : 'utf-8';
        const xml = new TextDecoder(encoding, { fatal: true }).decode(bytes);
        if (INVALID_XML_CHAR.test(xml)) { throw new Error('YMT XML contains an invalid XML character.'); }
        parseXml(xml);
        return { format: 'XML', xml };
    }
    throw new Error('Unrecognized YMT format. Expected RSC7 META, PSO (PSIN), RBF0, or text XML.');
}
