import { findNodeAtLocation, parseTree } from 'jsonc-parser';

export const MAX_INSPECTOR_BYTES = 1024 * 1024;
type StateReading =
    | { key: string; status: 'value'; value: string | number | boolean; numberText?: string }
    | { key: string; status: 'missing' | 'unsupported' | 'unavailable' };
type EntityReading =
    | { status: 'visible'; networkId: number; entityType: 'ped' | 'vehicle'; model: number;
        owner?: number; routingBucket?: number; state: StateReading[] }
    | { status: 'notVisible' | 'offline' | 'timeout' | 'unavailable' };
type Observation = EntityReading & { sampledAt: number };
type ClientObservation = Observation & { playerSource: number; playerRoutingBucket?: number };

export interface EntitySnapshot {
    id: string;
    playerSource: number;
    requestedAt: number;
    completedAt: number;
    networkId: number;
    selection: 'current' | 'aimed' | 'netId';
    keys: string[];
    server: Observation;
    clients: ClientObservation[];
}

function invalid(field: string): never { throw new Error(`Invalid ${field} in the entity inspector journal.`); }

function object(value: unknown, field: string, fields: readonly string[]): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) { return invalid(field); }
    if (Object.keys(value).some(key => !fields.includes(key))) { return invalid(field); }
    return value as Record<string, unknown>;
}

function array(value: unknown, limit: number, field: string): unknown[] {
    if (!Array.isArray(value) || value.length > limit) { return invalid(field); }
    return value;
}

function integer(value: unknown, field: string, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > maximum) { return invalid(field); }
    return value;
}

const MAX_SOURCE = 0x7fffffff;
const ENTITY_FIELDS = ['status', 'sampledAt', 'networkId', 'entityType', 'model', 'owner', 'state'];
function epoch(value: unknown): number { return integer(value, 'timestamp', 1); }

function stateReading(value: unknown, key: string): StateReading {
    const reading = object(value, 'state reading', ['key', 'status', 'value']);
    if (reading.key !== key) { return invalid('state key order'); }
    const status = reading.status;
    if (status === 'value') {
        const scalar = reading.value;
        if (typeof scalar === 'boolean' || (typeof scalar === 'number' && Number.isFinite(scalar))
            || (typeof scalar === 'string' && Buffer.byteLength(scalar, 'utf8') <= 256 && !/[\uD800-\uDFFF]/u.test(scalar))) {
            return { key, status, value: scalar };
        }
    } else if ((status === 'missing' || status === 'unsupported' || status === 'unavailable') && !('value' in reading)) {
        return { key, status };
    }
    return invalid('state reading');
}

function observation(row: Record<string, unknown>, networkId: number, keys: string[]): Observation {
    const sampledAt = epoch(row.sampledAt);
    if (row.status !== 'visible') {
        if (row.status !== 'notVisible' && row.status !== 'offline' && row.status !== 'timeout' && row.status !== 'unavailable') {
            return invalid('observation status');
        }
        if (['networkId', 'entityType', 'model', 'owner', 'routingBucket', 'state'].some(key => key in row)) {
            return invalid('unobserved entity data');
        }
        return { status: row.status, sampledAt };
    }
    if (row.networkId !== networkId || (row.entityType !== 'ped' && row.entityType !== 'vehicle')) { return invalid('observed entity'); }
    const state = array(row.state, 8, 'state readings');
    if (state.length !== keys.length) { return invalid('state reading count'); }
    return {
        sampledAt, status: 'visible', networkId, entityType: row.entityType, model: integer(row.model, 'model', 0, 0xffffffff),
        owner: row.owner === undefined ? undefined : integer(row.owner, 'owner', 1, MAX_SOURCE),
        routingBucket: row.routingBucket === undefined ? undefined : integer(row.routingBucket, 'routing bucket', 0, MAX_SOURCE),
        state: state.map((item, index) => stateReading(item, keys[index])),
    };
}

function snapshot(value: unknown): EntitySnapshot {
    const raw = object(value, 'snapshot', ['id', 'playerSource', 'requestedAt', 'completedAt', 'networkId', 'selection', 'keys', 'server', 'clients']);
    if (typeof raw.id !== 'string' || !/^[a-zA-Z0-9-]{1,96}$/.test(raw.id)) { return invalid('snapshot ID'); }
    if (raw.selection !== 'current' && raw.selection !== 'aimed' && raw.selection !== 'netId') { return invalid('selection'); }
    const networkId = integer(raw.networkId, 'network ID', 1, 65535);
    const requestedAt = epoch(raw.requestedAt);
    const completedAt = integer(raw.completedAt, 'completion time', requestedAt);
    const keys = array(raw.keys, 8, 'state keys').map(key => {
        if (typeof key !== 'string' || !/^[a-zA-Z0-9_:.-]{1,64}$/.test(key)) { return invalid('state key'); }
        return key;
    });
    if (new Set(keys).size !== keys.length) { return invalid('duplicate state key'); }
    const server = observation(object(raw.server, 'server observation', [...ENTITY_FIELDS, 'routingBucket']), networkId, keys);
    if (server.status === 'offline' || server.status === 'timeout') { return invalid('server observation status'); }
    const clients = array(raw.clients, 2, 'selected clients').map(value => {
        const row = object(value, 'client observation', [...ENTITY_FIELDS, 'playerSource', 'playerRoutingBucket']);
        return { ...observation(row, networkId, keys), playerSource: integer(row.playerSource, 'client source', 1, MAX_SOURCE),
            playerRoutingBucket: row.playerRoutingBucket === undefined ? undefined : integer(row.playerRoutingBucket, 'player routing bucket', 0, MAX_SOURCE) };
    });
    if (new Set(clients.map(row => row.playerSource)).size !== clients.length) { return invalid('duplicate client source'); }
    if ([server, ...clients].some(row => row.sampledAt < requestedAt || row.sampledAt > completedAt)) { return invalid('sample timestamp'); }
    return {
        id: raw.id, playerSource: integer(raw.playerSource, 'requester', 1, MAX_SOURCE), requestedAt,
        completedAt, networkId, selection: raw.selection, keys, server, clients,
    };
}

export function parseEntityJournal(text: string): EntitySnapshot[] {
    if (Buffer.byteLength(text, 'utf8') > MAX_INSPECTOR_BYTES) { throw new Error('Entity inspector journal exceeds 1 MiB.'); }
    let data: unknown;
    try { data = JSON.parse(text); } catch { throw new Error('Invalid entity inspector journal JSON.'); }
    const root = object(data, 'journal', ['version', 'snapshots']);
    if (root.version !== 1) { throw new Error('Unsupported entity inspector journal version.'); }
    const snapshots = array(root.snapshots, 32, 'snapshots (maximum 32)').map(snapshot);
    if (new Set(snapshots.map(item => item.id)).size !== snapshots.length) { return invalid('duplicate snapshot ID'); }
    // Lua can record 64-bit integers. Use their journal spelling for comparisons and display
    // when Number would round distinct integer values to the same double.
    let tree: ReturnType<typeof parseTree>;
    snapshots.forEach((item, index) => {
        [item.server, ...item.clients].forEach((row, column) => {
            if (row.status !== 'visible') { return; }
            row.state.forEach((reading, keyIndex) => {
                if (reading.status !== 'value' || typeof reading.value !== 'number' || Math.abs(reading.value) <= Number.MAX_SAFE_INTEGER) { return; }
                tree ??= parseTree(text);
                const origin = column === 0 ? ['server'] : ['clients', column - 1];
                const token = findNodeAtLocation(tree!, ['snapshots', index, ...origin, 'state', keyIndex, 'value']);
                if (!token || token.type !== 'number') { return invalid('numeric state reading'); }
                const numberText = text.slice(token.offset, token.offset + token.length);
                reading.numberText = /^-?\d+$/.test(numberText) ? numberText : String(reading.value);
            });
        });
    });
    return snapshots;
}
