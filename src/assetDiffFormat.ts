import { createHash } from 'node:crypto';
import { MAX_ASSET_BYTES } from './assetFormats';
import { readAudioRel, type AudioRelEntry } from './audioRel';
import { audioTypeName } from './audioTypeNames';
import { readAwc } from './awcFormat';
import { readGxt2, formatGxt2Hash as hex } from './gxt2Format';
import { readMapManifest } from './mapManifest';
import { hashName } from './metaFormat';
import { parseXml, type XmlElement } from './xmlLite';
import { inspectYmt } from './ymtFormat';
import { readYnd } from './yndFormat';
import { readYnv } from './ynvFormat';
import { inspectYpt } from './yptFormat';

export const MAX_ASSET_DIFF_BYTES = MAX_ASSET_BYTES;
const MAX_RECORDS = 100_000, MAX_FIELDS = 400_000, MAX_TEXT = 64 * 1024 * 1024;
const MAX_CHANGES = 300, MAX_DETAIL = 1800;

export interface AssetDiffChange {
    kind: 'added' | 'removed' | 'changed';
    key: string;
    label: string;
    before?: string;
    after?: string;
}
export interface AssetDiffResult {
    format: string;
    status: 'ok' | 'unsupported' | 'error';
    summary: string;
    counts: { added: number; removed: number; changed: number };
    changes: AssetDiffChange[];
    notes: string[];
}

function formatOf(filename: string): string | undefined {
    const extension = /\.(awc|gxt2|ynd|ynv|ypt|dat|rel|ym[ft](?:\.xml)?)$/i.exec(filename)?.[1].split('.')[0].toUpperCase();
    return extension === 'DAT' ? 'REL' : extension;
}
export function supportsAssetDiff(filename: string): boolean { return formatOf(filename) !== undefined; }

type Fields = Record<string, string>;
interface Entry { label: string; fields: Fields }

function digest(data: Buffer | string): string { return createHash('sha256').update(data).digest('hex'); }
function fingerprint(data: Buffer): string { return `${data.length} bytes, SHA-256 ${digest(data)}`; }
function boundedKey(value: string): string {
    return value.length <= 384 ? value : `${value.slice(0, 300)}… [SHA-256 ${digest(value)}]`;
}

class Snapshot {
    readonly entries = new Map<string, Entry[]>();
    metadata: Fields = {};
    coverage?: string;
    private records = 0;
    private fields = 0;
    private characters = 0;
    add(label: string, fields: Fields, key = label): void {
        this.records++;
        this.characters += key.length + label.length;
        for (const [name, value] of Object.entries(fields)) {
            this.fields++;
            this.characters += name.length + value.length;
        }
        if (this.records > MAX_RECORDS || this.fields > MAX_FIELDS || this.characters > MAX_TEXT) {
            throw new Error('Semantic comparison exceeds the limit of 100,000 records, 400,000 fields or 64 Mi characters per revision.');
        }
        const group = this.entries.get(key);
        const entry = { label, fields };
        if (group) { group.push(entry); } else { this.entries.set(key, [entry]); }
    }
}

function relFields(bytes: Buffer, family: number, entry: AudioRelEntry): Fields {
    const record = bytes.subarray(8 + entry.offset, 8 + entry.offset + entry.length);
    const fields: Fields = { Type: `${audioTypeName(family, entry.type) ?? 'Record'} (${entry.type})` };
    if (entry.name !== undefined) { fields.Name = entry.name; }
    if (entry.simpleSound) {
        const { container, containerName, wave, slot } = entry.simpleSound;
        fields.Container = containerName ? `${containerName} (${hex(container)})` : hex(container);
        fields.Wave = hex(wave);
        fields.Slot = String(slot);
        fields['Sound header'] = fingerprint(record.subarray(0, -9));
    } else if (entry.soundSet) {
        const events = entry.soundSet.events;
        if (events.length > MAX_FIELDS) { throw new Error('Sound set exceeds the semantic comparison field limit.'); }
        fields['Sound header'] = fingerprint(record.subarray(0, record.length - 4 - 8 * events.length));
        // A SoundSet maps event hashes to sounds. Preserve duplicate mappings in their lookup order.
        const targets = new Map<number, string[]>();
        for (const { eventHash, soundHash } of events) {
            const sounds = targets.get(eventHash);
            if (sounds) { sounds.push(hex(soundHash)); } else { targets.set(eventHash, [hex(soundHash)]); }
        }
        for (const [event, sounds] of targets) { fields[`Event ${hex(event)}`] = sounds.join(', '); }
    } else { fields.Payload = fingerprint(record); }
    return fields;
}

function ymtRecords(snapshot: Snapshot, root: XmlElement): void {
    const identityNames = /^(name|id|key|hash|modelName)$/i;
    function identity(node: XmlElement): string | undefined {
        const attribute = Object.entries(node.attributes).find(([name]) => identityNames.test(name));
        if (attribute) { return attribute[1]; }
        const field = node.children.find(child => identityNames.test(child.name) && !child.children.length);
        return field && (field.attributes.value ?? field.text.trim());
    }
    function visit(node: XmlElement, path: string): void {
        const fields: Fields = Object.create(null);
        for (const [name, value] of Object.entries(node.attributes)) { fields[`@${name}`] = value; }
        const text = node.children.length && !node.text.trim() ? '' : node.text;
        if (text) {
            fields.Text = node.name === 'Bytes' && node.attributes.encoding === 'hex' && text.length % 2 === 0 && !/[^\da-f]/i.test(text)
                ? fingerprint(Buffer.from(text, 'hex')) : text;
        }
        if (!node.children.length || Object.keys(fields).length) { snapshot.add(path, fields); }
        const occurrences = new Map<string, number>();
        for (const child of node.children) {
            const id = identity(child);
            const part = boundedKey(child.name) + (id ? `[id=${JSON.stringify(boundedKey(id))}]` : '');
            const index = (occurrences.get(part) ?? 0) + 1;
            occurrences.set(part, index);
            visit(child, boundedKey(`${path}/${part}${index > 1 ? `[#${index}]` : ''}`));
        }
    }
    visit(root, boundedKey(root.name));
}

async function inspect(format: string, bytes: Buffer): Promise<Snapshot> {
    if (bytes.toString('latin1', 0, 4) === 'FXAP') { throw new Error('Encrypted asset escrow content cannot be inspected.'); }
    const view = new Snapshot();
    switch (format) {
        case 'AWC': {
            const bank = readAwc(bytes);
            view.metadata = { Version: String(bank.version), Flags: hex(bank.flags), 'Byte order': bank.bigEndian ? 'Big endian' : 'Little endian' };
            for (const stream of bank.streams) {
                const fields: Fields = { Codec: stream.codec, 'Sample rate': `${stream.sampleRate} Hz`, Frames: String(stream.samples) };
                if (stream.sampleRate) { fields.Duration = `${(stream.samples / stream.sampleRate).toFixed(3)} s`; }
                for (const chunk of stream.chunks) {
                    fields[chunk.type === 0x55 ? 'Audio payload' : `Chunk 0x${chunk.type.toString(16)}`] =
                        fingerprint(bytes.subarray(chunk.offset, chunk.offset + chunk.size));
                }
                view.add(`Stream ${hex(stream.id)}`, fields);
            }
            break;
        }
        case 'GXT2':
            for (const [hash, text] of readGxt2(bytes).entries) { view.add(`Label ${hex(hash)}`, { Text: text }); }
            break;
        case 'YND': {
            const { nodes } = await readYnd(bytes);
            view.coverage = 'The YND reader compares node positions, flags, link destinations and directional lane counts.';
            for (const node of nodes) {
                const fields: Fields = { Position: node.position.join(', '), Flags: node.flags };
                for (const link of node.links) {
                    const target = `Link to ${link.areaId}:${link.id}`;
                    const lanes = `${link.forwardLanes} forward, ${link.backwardLanes} backward lanes`;
                    fields[target] = fields[target] ? `${fields[target]} | ${lanes}` : lanes;
                }
                view.add(`Node ${node.areaId}:${node.id}`, fields);
            }
            break;
        }
        case 'YNV': {
            const mesh = await readYnv(bytes);
            view.metadata = { Area: String(mesh.areaId) };
            view.coverage = 'The YNV reader compares polygon vertices, adjacency and flags.';
            for (const poly of mesh.polygons) {
                const sides = poly.edges.map(edge => edge.map(ref => ref.id === 0x3fff || ref.areaId === 0x3fff ? 'boundary' : `${ref.areaId}:${ref.id}`).join(' / '));
                view.add(`Polygon ${mesh.areaId}:${poly.id}`, { Vertices: poly.points.map(p => `(${p.join(', ')})`).join(' '),
                    Edges: sides.join(', '), Flags: poly.flags });
            }
            break;
        }
        case 'YPT': {
            const dictionary = await inspectYpt(bytes);
            view.metadata = { Dictionary: dictionary.name ?? '(unnamed)', Version: String(dictionary.version) };
            view.coverage = 'The YPT reader compares effects, emitters, particles and texture references. Embedded textures and particle parameters are outside this view.';
            for (const effect of dictionary.effects) {
                const id = effect.hash === undefined ? effect.name ?? '(unnamed)' : hex(effect.hash);
                const fields: Fields = { Name: effect.name ?? '(unnamed)' };
                for (const emitter of effect.emitters) {
                    const textures = emitter.textures.map(ref => `${ref.name ? ref.name + ' ' : ''}${hex(ref.hash)}${ref.external ? ' external' : ''}${ref.drawable ? ' on ' + ref.drawable : ''}`).sort();
                    const field = `Emitter ${emitter.index}`;
                    const value = `${emitter.name ?? '(unnamed)'} → ${emitter.particle ?? '(unspecified particle)'}; textures: ${textures.join(', ') || '(none)'}`;
                    fields[field] = fields[field] ? `${fields[field]}\n${value}` : value;
                }
                const label = effect.name && effect.hash !== undefined ? `${effect.name} ${id}` : id;
                view.add(`Effect ${label}`, fields, `Effect ${id}`);
            }
            break;
        }
        case 'REL': {
            const rel = readAudioRel(bytes);
            view.metadata = { Family: `DAT${rel.family}`, Version: String(rel.version) };
            view.coverage = 'REL records are matched by name hash. Opaque record bodies use payload fingerprints. File-level path and relocation tables are only partially represented.';
            for (const entry of rel.entries) {
                const key = `DAT${rel.family} record ${hex(entry.hash)}`;
                const type = audioTypeName(rel.family, entry.type);
                view.add(type ? `${type} ${hex(entry.hash)}` : key, relFields(bytes, rel.family, entry), key);
            }
            break;
        }
        case 'YMF': {
            const manifest = readMapManifest(bytes);
            view.coverage = 'The YMF reader compares the six supported map manifest dependency tables.';
            for (const group of manifest.groups) {
                for (const row of group.rows) {
                    const fields = Object.fromEntries(group.columns.map((column, i) => [column, row[i]]));
                    // PSO manifests can gain a string table which resolves previously unnamed hashes.
                    const name = row[0];
                    const id = group.columns[0] === 'Target asset' || !name ? name :
                        hex(/^hash_[\da-f]{8}$/i.test(name) ? Number.parseInt(name.slice(5), 16) : hashName(name.toLowerCase()));
                    view.add(`${group.name} / ${name || '(unnamed)'}`, fields, `${group.name} / ${id}`);
                }
            }
            break;
        }
        case 'YMT': {
            const ymt = await inspectYmt(bytes);
            ymtRecords(view, parseXml(ymt.xml));
            if (ymt.format !== 'XML') { view.coverage = 'The YMT reader compares fields exposed in its XML inspection view.'; }
            break;
        }
    }
    return view;
}

function describe(fields: Fields, names: string[], other?: Fields): string {
    if (!names.length) { return '(empty)'; }
    let detail = '';
    for (const name of names) {
        const value = fields[name] ?? '(absent)';
        const fieldName = boundedKey(name);
        const room = MAX_DETAIL - detail.length - fieldName.length - 4;
        if (room < 40) { return detail + '\n…'; }
        let excerpt = value;
        if (value.length > room) {
            // Show the actual edit even when two long strings have the same visible prefix.
            const previous = other?.[name];
            let first = 0;
            if (previous !== undefined) {
                while (first < value.length && first < previous.length && value[first] === previous[first]) { first++; }
            }
            const start = Math.max(0, Math.min(first - Math.floor(room / 3), value.length - room + 2));
            const end = start + room - 2;
            excerpt = (start ? '…' : '') + value.slice(start, end) + (end < value.length ? '…' : '');
        }
        detail += (detail ? '\n' : '') + fieldName + ': ' + excerpt;
    }
    return detail;
}

function recordChange(result: AssetDiffResult, key: string, before?: Entry, after?: Entry): void {
    const names = new Set([...Object.keys(before?.fields ?? {}), ...Object.keys(after?.fields ?? {})]);
    const changed = [...names].filter(name => before?.fields[name] !== after?.fields[name]);
    if (before && after && !changed.length) { return; }
    const kind = !before ? 'added' : !after ? 'removed' : 'changed';
    result.counts[kind]++;
    if (result.changes.length < MAX_CHANGES) {
        const label = (after ?? before)!.label;
        result.changes.push({ kind, key: boundedKey(key), label: boundedKey(label),
            before: before && describe(before.fields, changed, after?.fields),
            after: after && describe(after.fields, changed, before?.fields) });
    }
}

function signature(entry: Entry): string {
    return digest(JSON.stringify(Object.keys(entry.fields).sort().map(key => [key, entry.fields[key]])));
}

// Some dictionaries contain several records with the same hash. Cancel exact matches
// first so inserting or reordering a duplicate does not turn its siblings into edits.
function compareGroup(result: AssetDiffResult, key: string, oldGroup: Entry[], newGroup: Entry[]): void {
    if (oldGroup.length <= 1 && newGroup.length <= 1) {
        recordChange(result, key, oldGroup[0], newGroup[0]);
        return;
    }
    const remaining = new Map<string, Entry[]>();
    for (const entry of oldGroup) {
        const hash = signature(entry), matches = remaining.get(hash);
        if (matches) { matches.push(entry); } else { remaining.set(hash, [entry]); }
    }
    const unmatched: Entry[] = [];
    for (const entry of newGroup) {
        if (!remaining.get(signature(entry))?.pop()) { unmatched.push(entry); }
    }
    const old = [...remaining.values()].flat();
    for (let i = 0; i < Math.max(old.length, unmatched.length); i++) {
        recordChange(result, `${key} [${i + 1}]`, old[i], unmatched[i]);
    }
}

/** Compare two saved revisions. Undefined is an absent file and a zero-byte Buffer is a present file. */
export async function compareAssetBytes(filename: string, before: Buffer | undefined, after: Buffer | undefined): Promise<AssetDiffResult> {
    const format = formatOf(filename);
    const result: AssetDiffResult = { format: format ?? 'Unknown', status: 'ok', summary: '',
        counts: { added: 0, removed: 0, changed: 0 }, changes: [], notes: [] };
    if (!format) {
        result.status = 'unsupported';
        result.summary = 'Semantic comparison is unavailable for this file type.';
        return result;
    }
    if (!before && !after) {
        result.status = 'error';
        result.summary = 'Both revisions are missing.';
        return result;
    }
    let side = 'Before';
    try {
        for (const [label, bytes] of [['Before', before], ['After', after]] as const) {
            side = label;
            if (bytes && bytes.length > MAX_ASSET_DIFF_BYTES) { throw new Error('File exceeds the 64 MiB input limit.'); }
        }
        side = 'Before';
        const left = before ? await inspect(format, before) : new Snapshot();
        const identical = before && after && before.equals(after);
        side = 'After';
        const right = identical ? left : after ? await inspect(format, after) : new Snapshot();
        if (format === 'REL') { result.format = right.metadata.Family ?? left.metadata.Family; }
        if (identical) {
            result.summary = 'No changes. The two files are byte-for-byte identical.';
            return result;
        }
        if (before && after) {
            recordChange(result, 'File properties', { label: 'File properties', fields: left.metadata }, { label: 'File properties', fields: right.metadata });
        }
        const keys = new Set([...left.entries.keys(), ...right.entries.keys()]);
        for (const key of [...keys].sort()) { compareGroup(result, key, left.entries.get(key) ?? [], right.entries.get(key) ?? []); }

        const coverage = right.coverage ?? left.coverage;
        if (coverage) { result.notes.push(coverage); }
        const { added, removed, changed } = result.counts;
        const total = added + removed + changed;
        const prefix = !before ? 'File added. ' : !after ? 'File removed. ' : '';
        if (total) {
            result.summary = `${prefix}${added} added, ${removed} removed, ${changed} changed.`;
        } else if (before && after && coverage) {
            result.summary = 'File bytes differ. The inspected fields match.';
            result.notes.push('The difference may be in the encoding, layout or fields outside the inspection view.');
            recordChange(result, 'File bytes', { label: 'Binary representation', fields: { Fingerprint: fingerprint(before) } },
                { label: 'Binary representation', fields: { Fingerprint: fingerprint(after) } });
        } else { result.summary = prefix ? prefix + 'The file contains no entries.' : 'No semantic changes.'; }
        if (total > result.changes.length) {
            result.notes.push(`Showing the first ${result.changes.length} of ${total} changes. Counts include all changes.`);
        }
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        result.status = /unsupported|not a supported|cannot be inspected|not decoded|unrecognized YMT format/i.test(message) ? 'unsupported' : 'error';
        result.summary = `${side} revision: ${boundedKey(message)}`;
    }
    return result;
}
