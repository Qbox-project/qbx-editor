import type { MapView, PathLayer } from './mapTypes';
import { readYnd } from './yndFormat';
import { readYnv } from './ynvFormat';

export function isPathFile(file: string): boolean { return /\.yn[dv]$/i.test(file); }
export function isMapPlacementFile(file: string): boolean { return /\.ymap(?:\.xml)?$/i.test(file); }

export async function readPathLayer(bytes: Buffer, key: string, label: string): Promise<PathLayer> {
    if (/\.ynv$/i.test(label)) {
        const { areaId, polygons } = await readYnv(bytes);
        // The plot uses distinct neighbors. Leave the per-edge decoding records in the host.
        return { key, label, kind: 'ynv', areaId, polygons: polygons.map(({ id, points, neighbors, flags }) => ({ id, points, neighbors, flags })) };
    }
    const { nodes } = await readYnd(bytes);
    return { key, label, kind: 'ynd', nodes };
}
export function pathRecordCount(layer: PathLayer): number {
    return layer.kind === 'ynd' ? layer.nodes.reduce((sum, node) => sum + 1 + node.links.length, 0)
        : layer.polygons.reduce((sum, polygon) => sum + 1 + polygon.points.length + polygon.neighbors.length, 0);
}

export function pathView(layer: PathLayer, path: string, snapshotId: string): MapView {
    const facts = layer.kind === 'ynv'
        ? [{ name: 'Format', value: 'YNV pedestrian navigation mesh' }, { name: 'Area', value: String(layer.areaId) },
            { name: 'Polygons', value: String(layer.polygons.length) }]
        : [{ name: 'Format', value: 'YND road and path nodes' },
            { name: 'Areas', value: [...new Set(layer.nodes.map(node => node.areaId))].join(', ') || 'None' },
            { name: 'Nodes', value: String(layer.nodes.length) },
            { name: 'Links', value: String(layer.nodes.reduce((sum, node) => sum + node.links.length, 0)) }];
    return { kind: layer.kind, path, title: layer.label, source: 'binary', snapshotId, facts, notes: [],
        pathLayers: [layer], groups: [], entities: [], interiors: [], archetypes: [], carGenerators: [], related: [] };
}
