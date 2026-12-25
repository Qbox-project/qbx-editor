/// <reference lib="dom" />
import type { Vec3 } from './mapMath.js';
import type { NavPolygon, PathLayer, PathTarget, RoadLink, RoadNode } from './mapTypes.js';
import { button, facts, node, themeColor } from './viewerDom.mjs';

type Point = [number, number];
interface FeatureBase extends PathTarget { key: string; label: string; center: Vec3 }
export type PathFeature = FeatureBase & (
    { kind: 'ynd'; data: RoadNode } | { kind: 'ynv'; data: NavPolygon; bounds: [number, number, number, number] }
);
interface RoadSegment { from: PathFeature; to: PathFeature; link: RoadLink }
const targetKey = (kind: string, area: number, id: number): string => `${kind}/${area}/${id}`;
const formatPosition = (point: Vec3): string => point.map(axis => axis.toFixed(2)).join(', ');
export function pathColor(kind: 'ynd' | 'ynv'): string {
    return kind === 'ynd' ? themeColor('--vscode-charts-orange', '#d18616') : themeColor('--vscode-charts-green', '#89d185');
}
export function featureName(feature: PathFeature): string { return feature.kind === 'ynd' ? 'Node' : 'Polygon'; }

function polygonContains(x: number, y: number, feature: Extract<PathFeature, { kind: 'ynv' }>): boolean {
    const [minX, minY, maxX, maxY] = feature.bounds;
    if (x < minX || y < minY || x > maxX || y > maxY) { return false; }
    const points = feature.data.points;
    let contained = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [ax, ay] = points[i], [bx, by] = points[j];
        if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) { contained = !contained; }
    }
    return contained;
}

/** Targets carry a game area and local ID. Prefer the referring file when mods contain alternate versions of one area. */
export class PathPlot {
    readonly features: PathFeature[] = [];
    private readonly targets = new Map<string, PathFeature[]>();
    private readonly hiddenTargets = new Set<string>();
    private readonly areas = new Set<string>();
    private readonly segments: RoadSegment[] = [];

    constructor(layers: readonly PathLayer[], hidden: ReadonlySet<string> = new Set()) {
        for (const layer of layers) {
            const { label, key } = layer;
            if (hidden.has(key)) {
                if (layer.kind === 'ynv') {
                    for (const polygon of layer.polygons) { this.hiddenTargets.add(targetKey('ynv', layer.areaId, polygon.id)); }
                } else {
                    for (const road of layer.nodes) { this.hiddenTargets.add(targetKey('ynd', road.areaId, road.id)); }
                }
                continue;
            }
            if (layer.kind === 'ynd') {
                for (const data of layer.nodes) {
                    this.features.push({ kind: 'ynd', key, label, areaId: data.areaId, id: data.id, center: data.position, data });
                }
            } else {
                this.areas.add(`ynv/${layer.areaId}`);
                for (const data of layer.polygons) {
                    const center: Vec3 = [0, 0, 0], bounds: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
                    for (const [x, y, z] of data.points) {
                        center[0] += x; center[1] += y; center[2] += z;
                        bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
                        bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
                    }
                    for (let axis = 0; axis < 3; axis++) { center[axis] /= Math.max(1, data.points.length); }
                    this.features.push({ kind: 'ynv', key, label, areaId: layer.areaId, id: data.id, center, bounds, data });
                }
            }
        }
        for (const feature of this.features) {
            const key = targetKey(feature.kind, feature.areaId, feature.id);
            const group = this.targets.get(key);
            if (group) { group.push(feature); } else { this.targets.set(key, [feature]); }
            this.areas.add(`${feature.kind}/${feature.areaId}`);
        }
        for (const from of this.features) {
            if (from.kind !== 'ynd') { continue; }
            for (const link of from.data.links) {
                const to = this.resolve(from, link);
                if (to) { this.segments.push({ from, to, link }); }
            }
        }
    }

    resolve(from: PathFeature, target: PathTarget): PathFeature | undefined {
        const matches = this.targets.get(targetKey(from.kind, target.areaId, target.id));
        if (matches?.length === 1) { return matches[0]; }
        const local = matches?.filter(feature => feature.key === from.key);
        return local?.length === 1 ? local[0] : undefined;
    }
    find(previous: PathFeature): PathFeature | undefined {
        return this.targets.get(targetKey(previous.kind, previous.areaId, previous.id))?.find(feature => feature.key === previous.key);
    }
    includeBounds(include: (x: number, y: number) => void): void {
        for (const feature of this.features) {
            if (feature.kind === 'ynd') { include(feature.center[0], feature.center[1]); }
            else if (feature.data.points.length) { const [x0, y0, x1, y1] = feature.bounds; include(x0, y0); include(x1, y1); }
        }
    }
    hit(x: number, y: number, radius: number): PathFeature | undefined {
        let closest: PathFeature | undefined, polygon: PathFeature | undefined, distance = radius * radius;
        for (const feature of this.features) {
            if (feature.kind === 'ynd') {
                const d = (feature.center[0] - x) ** 2 + (feature.center[1] - y) ** 2;
                if (d <= distance) { distance = d; closest = feature; }
            } else if (polygonContains(x, y, feature)) { polygon = feature; }
        }
        return closest ?? polygon;
    }
    detail(feature: PathFeature, select: (next: PathFeature) => void, copy: (point: Vec3) => void): HTMLElement[] {
        const noun = featureName(feature);
        const rows = [{ name: 'File', value: feature.label }, { name: 'Area ID', value: String(feature.areaId) },
            { name: feature.kind === 'ynd' ? 'Position' : 'Vertex average', value: formatPosition(feature.center) },
            { name: 'Flags', value: feature.data.flags }];
        const parts: HTMLElement[] = [node('h2', `${noun} #${feature.id}`, 'detail-name'), facts(rows, 'facts compact'),
            button('Copy position', () => copy(feature.center))];
        const targets = feature.kind === 'ynd' ? feature.data.links : feature.data.neighbors;
        parts.push(node('h3', `${feature.kind === 'ynd' ? 'Links' : 'Neighbors'} (${targets.length})`, 'section-label'));
        const list = node('ul', undefined, 'path-targets');
        for (const target of targets) {
            const found = this.resolve(feature, target), item = node('li');
            const name = `Area ${target.areaId} · ${noun.toLowerCase()} #${target.id}`;
            item.append(found ? button(name, () => select(found), 'Select and center this target') : node('strong', name));
            const descriptions: string[] = [];
            if (feature.areaId !== target.areaId) { descriptions.push('Cross-area'); }
            if (!found) {
                const key = targetKey(feature.kind, target.areaId, target.id);
                descriptions.push(this.targets.has(key) ? 'Multiple matching targets' : this.hiddenTargets.has(key) ? 'Target layer hidden'
                    : this.areas.has(`${feature.kind}/${target.areaId}`) ? 'ID missing in loaded area' : 'Area not loaded');
            }
            if ('forwardLanes' in target) {
                const link = target as RoadLink;
                descriptions.push(`Lanes to target: ${link.forwardLanes} · from target: ${link.backwardLanes}`);
            }
            if (descriptions.length) { item.append(node('div', descriptions.join(' · '), 'muted')); }
            list.append(item);
        }
        parts.push(list);
        if (feature.kind === 'ynv') {
            const vertices = node('details');
            vertices.append(node('summary', `World vertices (${feature.data.points.length})`));
            const points = node('ol');
            for (const point of feature.data.points) { points.append(node('li', formatPosition(point))); }
            vertices.append(points); parts.push(vertices);
        }
        return parts;
    }
    draw(ctx: CanvasRenderingContext2D, screen: (x: number, y: number) => Point, width: number, height: number, selected?: PathFeature): void {
        if (!this.features.length) { return; }
        ctx.save();
        const nav = pathColor('ynv'), road = pathColor('ynd'), active = themeColor('--vscode-foreground', '#eee');
        const outside = (ax: number, ay: number, bx: number, by: number): boolean =>
            Math.max(ax, bx) < -10 || Math.max(ay, by) < -10 || Math.min(ax, bx) > width + 10 || Math.min(ay, by) > height + 10;
        const related = new Set<PathFeature>();
        if (selected?.kind === 'ynv') {
            for (const target of selected.data.neighbors) { const neighbor = this.resolve(selected, target); if (neighbor) { related.add(neighbor); } }
        }
        for (const feature of this.features) {
            if (feature.kind !== 'ynv' || !feature.data.points.length) { continue; }
            const [x0, y0, x1, y1] = feature.bounds, [ax, ay] = screen(x0, y0), [bx, by] = screen(x1, y1);
            if (outside(ax, ay, bx, by)) { continue; }
            ctx.beginPath();
            feature.data.points.forEach(([x, y], i) => { const [sx, sy] = screen(x, y); if (i === 0) { ctx.moveTo(sx, sy); } else { ctx.lineTo(sx, sy); } });
            ctx.closePath();
            ctx.fillStyle = feature === selected ? active : nav;
            ctx.globalAlpha = feature === selected ? 0.3 : related.has(feature) ? 0.25 : 0.09;
            ctx.fill(); ctx.globalAlpha = 1;
            ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = feature === selected ? 2.5 : 1; ctx.stroke();
        }
        if (selected?.kind === 'ynv') {
            const [ax, ay] = screen(selected.center[0], selected.center[1]);
            ctx.strokeStyle = active; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]); ctx.beginPath();
            for (const neighbor of related) { const [bx, by] = screen(neighbor.center[0], neighbor.center[1]); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); }
            ctx.stroke(); ctx.setLineDash([]);
        }
        const segment = ({ from, to, link }: RoadSegment, color: string): void => {
            const [ax, ay] = screen(from.center[0], from.center[1]), [bx, by] = screen(to.center[0], to.center[1]);
            if (outside(ax, ay, bx, by)) { return; }
            const dx = bx - ax, dy = by - ay, length = Math.hypot(dx, dy);
            ctx.strokeStyle = color; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
            if (length >= 16) {
                const arrow = (t: number, direction: number): void => {
                    const x = ax + dx * t, y = ay + dy * t, size = Math.min(6, length / 6);
                    const u = dx / length * size * direction, v = dy / length * size * direction;
                    ctx.moveTo(x - u + v * 0.6, y - v - u * 0.6); ctx.lineTo(x, y); ctx.lineTo(x - u - v * 0.6, y - v + u * 0.6);
                };
                if (link.forwardLanes > 0) { arrow(0.7, 1); }
                if (link.backwardLanes > 0) { arrow(0.3, -1); }
            }
            ctx.stroke();
        };
        ctx.lineWidth = 1.25;
        for (const edge of this.segments) { segment(edge, road); }
        if (selected?.kind === 'ynd') {
            ctx.lineWidth = 2.5;
            for (const edge of this.segments) { if (edge.from === selected) { segment(edge, active); } }
        }
        for (const feature of this.features) {
            if (feature.kind !== 'ynd') { continue; }
            const [x, y] = screen(feature.center[0], feature.center[1]);
            if (outside(x, y, x, y)) { continue; }
            ctx.fillStyle = feature === selected ? active : road;
            ctx.beginPath(); ctx.arc(x, y, feature === selected ? 6 : 3.5, 0, 2 * Math.PI); ctx.fill();
        }
        ctx.restore();
    }
}
