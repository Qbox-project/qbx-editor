import { parseTree, type Node, type ParseError } from 'jsonc-parser';

export const MAX_JOURNAL_BYTES = 1024 * 1024;
interface Coordinates { x: string; y: string; z: string }
interface CaptureIdentity { id: string; sessionId: string; playerSource: number; capturedAt: number }
export type PlacementCapture = CaptureIdentity & (
    { kind: 'point'; point: Coordinates & { heading: string } }
    | { kind: 'polygon'; corners: Coordinates[] }
);

function fields(node: Node | undefined, count: number): Map<string, Node> {
    if (node?.type !== 'object') { throw new Error('Expected a journal object.'); }
    const result = new Map<string, Node>();
    for (const property of node.children ?? []) {
        const [key, value] = property.children!;
        if (result.has(key.value)) { throw new Error('Duplicate field in the placement journal.'); }
        result.set(key.value, value);
    }
    if (result.size !== count) { throw new Error('Unexpected fields in the placement journal.'); }
    return result;
}

function idField(node: Node | undefined): string {
    if (node?.type !== 'string' || !/^[a-zA-Z0-9-]{1,96}$/.test(node.value)) {
        throw new Error('Invalid capture or session ID.');
    }
    return node.value as string;
}

function integer(node: Node | undefined, min: number, max: number): number {
    if (node?.type !== 'number' || !Number.isSafeInteger(node.value) || node.value < min || node.value > max) {
        throw new Error('Invalid capture source or timestamp.');
    }
    return node.value as number;
}

// Keep the journal's exact numeric spelling for Lua. Conversion to doubles is only for bounds and drawing.
function scalar(source: string, node: Node | undefined, heading = false): string {
    if (node?.type !== 'number' || !Number.isFinite(node.value)
        || (heading ? node.value < 0 || node.value >= 360 : Math.abs(node.value) > 100_000)) {
        throw new Error(heading ? 'Invalid capture heading.' : 'Invalid capture coordinate.');
    }
    return source.slice(node.offset, node.offset + node.length);
}

function coordinates(source: string, values: Map<string, Node>): Coordinates {
    return { x: scalar(source, values.get('x')), y: scalar(source, values.get('y')), z: scalar(source, values.get('z')) };
}

export function parsePlacementJournal(source: string): PlacementCapture[] {
    if (Buffer.byteLength(source, 'utf8') > MAX_JOURNAL_BYTES) { throw new Error('Placement journal exceeds 1 MiB.'); }
    const errors: ParseError[] = [];
    const tree = parseTree(source, errors, { disallowComments: true, allowTrailingComma: false });
    if (errors.length || !tree) { throw new Error('Invalid placement journal JSON.'); }
    const root = fields(tree, 2);
    const version = root.get('version');
    if (version?.type !== 'number' || version.value !== 1) { throw new Error('Unsupported placement journal version.'); }
    const captures = root.get('captures');
    if (captures?.type !== 'array' || captures.children!.length > 32) {
        throw new Error('Expected an array of up to 32 captures.');
    }
    const ids = new Set<string>();
    const owners = new Map<string, number>();
    return captures.children!.map(node => {
        const entry = fields(node, 6);
        const identity = {
            id: idField(entry.get('id')), sessionId: idField(entry.get('sessionId')),
            playerSource: integer(entry.get('playerSource'), 1, Number.MAX_SAFE_INTEGER),
            capturedAt: integer(entry.get('capturedAt'), 1, 8_640_000_000_000),
        };
        if (ids.has(identity.id)) { throw new Error('Duplicate capture ID.'); }
        ids.add(identity.id);
        const owner = owners.get(identity.sessionId);
        if (owner !== undefined && owner !== identity.playerSource) { throw new Error('A capture session has more than one player source.'); }
        owners.set(identity.sessionId, identity.playerSource);
        switch (entry.get('kind')?.value) {
            case 'point': {
                const values = fields(entry.get('point'), 4);
                return { ...identity, kind: 'point', point: { ...coordinates(source, values), heading: scalar(source, values.get('heading'), true) } };
            }
            case 'polygon': {
                const corners = entry.get('corners');
                if (corners?.type !== 'array' || corners.children!.length < 3 || corners.children!.length > 128) {
                    throw new Error('A polygon needs 3 to 128 ordered corners.');
                }
                return { ...identity, kind: 'polygon', corners: corners.children!.map(corner => coordinates(source, fields(corner, 3))) };
            }
            default: throw new Error('Unknown placement capture kind.');
        }
    });
}

export function placementLua(capture: PlacementCapture): string {
    if (capture.kind === 'point') {
        const { x, y, z, heading } = capture.point;
        return `vec4(${x}, ${y}, ${z}, ${heading})`;
    }
    return ['{', ...capture.corners.map(({ x, y, z }) => `    vec3(${x}, ${y}, ${z}),`), '}'].join('\n');
}

/** Project with +Y up, equal X/Y scale and room for corner labels; coincident XY corners stay coincident. */
export function plotPlacement(capture: PlacementCapture): { x: number; y: number }[] {
    if (capture.kind === 'point') { return []; }
    const xs = capture.corners.map(corner => Number(corner.x));
    const ys = capture.corners.map(corner => Number(corner.y));
    const left = Math.min(...xs), right = Math.max(...xs), bottom = Math.min(...ys), top = Math.max(...ys);
    const span = Math.max((right - left) / 420, (top - bottom) / 220) || 1;
    return xs.map((x, i) => ({ x: 240 + (x - (left + right) / 2) / span, y: 140 - (ys[i] - (top + bottom) / 2) / span }));
}
