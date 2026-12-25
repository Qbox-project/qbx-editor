import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { copyFromWebview, message as errorText, readBounded, record, watchFile } from './assetFiles';
import { MAX_ASSET_BYTES } from './assetFormats';
import { assetHash } from './assetInventory';
import { loadNameLists } from './assetNames';
import { scanAssetScope, scopeNames, type AssetScope, type ScopeFile } from './assetScope';
import { parseBounds } from './boundsFormat';
import { appendTriangles, MAX_SURFACE_TRIANGLES, SurfaceIndex } from './mapCollision';
import { isXml, readMapFile } from './mapFormat';
import { getMapHtml } from './mapHtml';
import { add, rotate, type Vec3 } from './mapMath';
import type { MapAction, MapMessage, MapView } from './mapTypes';
import { buildMapView, type LinkedMapFile } from './mapView';
import type { MetaFile } from './metaFormat';
import type { LodMesh } from './modelFormat';
import { metaToXml } from './metaXml';
import { isMapPlacementFile, isPathFile, pathRecordCount, pathView, readPathLayer } from './pathLayers';

export const MAP_VIEW_TYPE = 'qbxLua.mapViewer';
const MAX_LINKED_FILES = 200, MAX_LINKED_BYTES = 16 * 1024 * 1024, MAX_COLLISION_FILES = 48, SURFACE_MARGIN = 0.5;
const MAX_OVERLAYS = 12, MAX_PATH_RECORDS = 512 * 1024;
const viewerRequests = new Set<string>();


/** Opens the viewer for a map file even when XML map files are set to open as text. */
export async function openMapViewer(uri: vscode.Uri): Promise<void> {
    viewerRequests.add(uri.toString());
    await vscode.commands.executeCommand('vscode.openWith', uri, MAP_VIEW_TYPE);
}

export class MapEditor implements vscode.Disposable {
    private generation = 0;
    private disposed = false;
    private ready = false;
    private handOff = false;
    private snapshot: MapMessage = { type: 'loading' };
    private meta: MetaFile | undefined;
    private names = new Map<number, string>();
    private xml = false;
    private scope: AssetScope | undefined;
    private baseView?: MapView;
    private readonly surfaces = new Map<number, SurfaceIndex>();
    private readonly related = new Map<string, vscode.Uri>();
    private readonly overlayFiles = new Map<string, { uri: vscode.Uri; watcher: vscode.Disposable }>();
    private readonly subscriptions: vscode.Disposable[] = [];
    private readonly loaded = new vscode.EventEmitter<MapView>();
    readonly onDidLoad = this.loaded.event;
    view: MapView | undefined;

    constructor(extensionUri: vscode.Uri, readonly uri: vscode.Uri, private readonly panel: vscode.WebviewPanel) {
        panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'dist')] };
        panel.webview.html = getMapHtml(panel.webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'dist', 'mapWebview.js')).toString(), randomBytes(16).toString('hex'));
        this.subscriptions.push(watchFile(uri, () => void this.load()), this.loaded,
            vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration('qbxLua.assets.nameLists')) { void this.load(); } }),
            panel.webview.onDidReceiveMessage((message: unknown) => { void this.handle(message).catch((error) => this.post({ type: 'status', message: errorText(error) })); }),
            panel.onDidDispose(() => this.dispose()));
    }
    /** Loads the file, unless it is XML that the settings send to the text editor; resolves false when it handed the file over. */
    async open(forceViewer = false): Promise<boolean> {
        const forced = viewerRequests.delete(this.uri.toString()) || forceViewer;
        const bytes = await readBounded(this.uri, MAX_ASSET_BYTES).catch(() => undefined);
        if (bytes && !forced && isXml(bytes) && vscode.workspace.getConfiguration('qbxLua', this.uri).get<string>('mapViewer.xmlFiles', 'text') === 'text') {
            // The swap waits for the page to load: closing this editor while the workbench is still opening it fails there.
            this.handOff = true;
            return false;
        }
        await this.load(bytes);
        return true;
    }
    private current(generation: number): boolean { return !this.disposed && this.generation === generation; }
    private post(message: MapMessage): void {
        if (message.type !== 'status' && message.type !== 'surfaces') { this.snapshot = message; }
        if (!this.disposed && this.ready) { void this.panel.webview.postMessage(message); }
    }
    private async linked(self: string, isCurrent: () => boolean): Promise<LinkedMapFile[]> {
        const files: LinkedMapFile[] = [];
        if (this.uri.scheme !== 'file') { return files; }
        const scope = await scanAssetScope(this.uri.fsPath, isCurrent);
        if (!isCurrent()) { return files; }
        this.scope = scope; this.names = scopeNames(scope);
        const candidates = scope.files.filter((file) => ['.ymap', '.ytyp', '.ymap.xml', '.ytyp.xml'].includes(file.extension) && path.resolve(file.path) !== self).slice(0, MAX_LINKED_FILES);
        for (const candidate of candidates) {
            if (!isCurrent()) { break; }
            const document = await fs.stat(candidate.path).then((stat) => stat.size > MAX_LINKED_BYTES ? undefined : fs.readFile(candidate.path))
                .then((bytes) => bytes && readMapFile(bytes)).then((parsed) => parsed?.document, () => undefined);
            if (!document || !isCurrent()) { continue; }
            const id = String(files.length);
            files.push({ id, label: candidate.relative, document });
            this.related.set(id, vscode.Uri.file(candidate.path));
        }
        return files;
    }
    /**
     * Indexes the collision of each interior so picked points get real surface heights. A collision file belongs to the
     * archetype it is named after: the interior itself, or an entity placed inside it.
     */
    private async collision(view: MapView, isCurrent: () => boolean): Promise<void> {
        const files = new Map<number, ScopeFile>(), meshes = new Map<string, LodMesh | undefined>();
        for (const file of this.scope?.files ?? []) { if (file.extension === '.ybn' && /^[\x21-\x7e]+$/.test(file.stem) && !files.has(assetHash(file.stem))) { files.set(assetHash(file.stem), file); } }
        const mesh = async (file: ScopeFile): Promise<LodMesh | undefined> => {
            if (!meshes.has(file.path) && meshes.size < MAX_COLLISION_FILES) {
                meshes.set(file.path, await fs.stat(file.path).then((stat) => stat.size > MAX_ASSET_BYTES ? undefined : fs.readFile(file.path)).then((bytes) => bytes && parseBounds(bytes)).then((bounds) => bounds?.mesh, () => undefined));
            }
            return meshes.get(file.path);
        };
        for (const [index, interior] of view.interiors.entries()) {
            const triangles: number[] = [], used: string[] = [];
            const include = async (file: ScopeFile | undefined, transform: (point: Vec3) => Vec3): Promise<void> => {
                const part = file && triangles.length < MAX_SURFACE_TRIANGLES * 9 ? await mesh(file) : undefined;
                if (file && part && isCurrent()) { appendTriangles(part, transform, triangles); if (!used.includes(file.relative)) { used.push(file.relative); } }
            };
            await include(files.get(interior.hash), (point) => add(interior.position, rotate(interior.rotation, point)));
            for (const row of view.entities) {
                const group = view.groups[row.group];
                if (group?.interior !== index || !group.enabled || row.hash === interior.hash) { continue; }
                await include(files.get(row.hash), (point) => add(row.position, rotate(row.rotation, [point[0] * row.scale[0], point[1] * row.scale[0], point[2] * row.scale[1]])));
            }
            if (!triangles.length || !isCurrent()) { continue; }
            const surface = new SurfaceIndex(Float32Array.from(triangles));
            this.surfaces.set(index, surface);
            interior.collision = { files: used, triangles: surface.count };
            for (const room of interior.rooms) {
                const heights = surface.heights(room.center[0], room.center[1]).filter((height) => height >= room.floor - SURFACE_MARGIN && height <= room.ceiling - SURFACE_MARGIN);
                if (heights.length) { room.surface = heights[heights.length - 1]; }
            }
        }
    }
    async load(bytes?: Buffer): Promise<void> {
        const generation = ++this.generation;
        this.baseView = undefined;
        this.post({ type: 'loading' });
        try {
            const data = bytes ?? await readBounded(this.uri, MAX_ASSET_BYTES);
            if (isPathFile(this.uri.path)) {
                const layer = await readPathLayer(data, this.uri.toString(), path.posix.basename(this.uri.path));
                if (!this.current(generation)) { return; }
                const view = pathView(layer, this.uri.scheme === 'file' ? this.uri.fsPath : this.uri.toString(true), randomBytes(16).toString('hex'));
                if (this.uri.scheme === 'file') {
                    const scope = await scanAssetScope(this.uri.fsPath, () => this.current(generation)).catch((error) => {
                        view.notes.push(`Related files could not be listed: ${errorText(error)}`);
                        return undefined;
                    });
                    if (!this.current(generation)) { return; }
                    this.scope = scope;
                    this.names = scope ? scopeNames(scope) : new Map();
                }
                this.baseView = view;
                await this.loadOverlays(generation);
                return;
            }
            const parsed = await readMapFile(data);
            if (!this.current(generation)) { return; }
            this.related.clear(); this.surfaces.clear(); this.scope = undefined;
            this.names = new Map();
            const notes: string[] = [];
            const files = await this.linked(path.resolve(this.uri.fsPath), () => this.current(generation)).catch((error) => {
                notes.push(`Related files were not read: ${errorText(error)}`);
                return [] as LinkedMapFile[];
            });
            if (!this.current(generation)) { return; }
            const lists = await loadNameLists(vscode.workspace.getConfiguration('qbxLua').get<string[]>('assets.nameLists', []));
            if (!this.current(generation)) { return; }
            notes.push(...lists.notes);
            for (const [hash, name] of lists.names) { if (!this.names.has(hash)) { this.names.set(hash, name); } }
            const view: MapView = { snapshotId: randomBytes(16).toString('hex'),
                ...buildMapView(parsed.document, path.posix.basename(this.uri.path), this.uri.scheme === 'file' ? this.uri.fsPath : this.uri.toString(true), { names: this.names, files }) };
            view.notes.unshift(...notes);
            await this.collision(view, () => this.current(generation)).catch((error) => view.notes.push(`Collision was not read: ${errorText(error)}`));
            if (!this.current(generation)) { return; }
            this.meta = parsed.meta; this.xml = parsed.document.source === 'xml';
            this.baseView = view;
            await this.loadOverlays(generation);
        } catch (error) {
            if (this.current(generation)) { this.view = undefined; this.meta = undefined; this.post({ type: 'error', message: errorText(error) }); }
        }
    }
    private acceptsOverlay(file: string): boolean {
        return isPathFile(file) || (isPathFile(this.uri.path) && isMapPlacementFile(file));
    }
    private async loadOverlays(generation: number): Promise<void> {
        const base = this.baseView;
        if (!base || !this.current(generation)) { return; }
        const view = { ...base, pathLayers: base.pathLayers?.slice() };
        if (view.kind !== 'ytyp') {
            const scopeFiles = this.scope?.files ?? [];
            view.overlayChoices = scopeFiles.filter(file => this.acceptsOverlay(file.path)).map(file => ({
                key: vscode.Uri.file(file.path).toString(), label: file.relative,
            })).filter(file => file.key !== this.uri.toString() && !this.overlayFiles.has(file.key));
            view.overlays = [];
            let totalRecords = view.pathLayers?.reduce((sum, layer) => sum + pathRecordCount(layer), 0) ?? 0;
            for (const [key, { uri }] of this.overlayFiles) {
                if (!this.current(generation)) { return; }
                const label = scopeFiles.find(file => file.path === uri.fsPath)?.relative ?? path.posix.basename(uri.path);
                try {
                    const bytes = await readBounded(uri, MAX_ASSET_BYTES);
                    if (!this.current(generation)) { return; }
                    if (isPathFile(uri.path)) {
                        const layer = await readPathLayer(bytes, key, label);
                        const records = pathRecordCount(layer);
                        if (totalRecords + records > MAX_PATH_RECORDS) { throw new Error('The combined path overlays exceed the geometry inspection limit. Remove another file to load this overlay.'); }
                        totalRecords += records;
                        (view.pathLayers ??= []).push(layer);
                    } else {
                        const { document } = await readMapFile(bytes);
                        if (document.kind !== 'ymap') { throw new Error('Expected YMAP placement data.'); }
                        const map = buildMapView(document, label, uri.fsPath, { files: [], names: this.names });
                        view.groups = map.groups; view.entities = map.entities; view.carGenerators = map.carGenerators; view.bounds = map.bounds;
                        if (view.groups.length) { view.groups[0].label = `Placements · ${label}`; }
                    }
                    view.overlays.push({ key, label });
                } catch (error) {
                    view.overlays.push({ key, label, error: errorText(error) });
                }
            }
        }
        if (this.current(generation)) { this.view = view; this.post({ type: 'state', data: view }); }
    }
    private async refreshOverlays(): Promise<void> {
        // A primary file read already in flight will pick up the latest overlay selection.
        if (this.baseView) {
            this.baseView.snapshotId = randomBytes(16).toString('hex');
            await this.loadOverlays(++this.generation);
        }
    }
    private async addOverlay(key?: string): Promise<void> {
        if (!this.view || this.view.kind === 'ytyp') { return; }
        let files: readonly vscode.Uri[];
        if (key !== undefined) {
            const choice = this.scope?.files.find(file => this.acceptsOverlay(file.path) && vscode.Uri.file(file.path).toString() === key);
            if (!choice) { return; }
            files = [vscode.Uri.file(choice.path)];
        } else {
            const filters = isPathFile(this.uri.path) ? ['ynv', 'ynd', 'ymap', 'ymap.xml'] : ['ynv', 'ynd'];
            files = await vscode.window.showOpenDialog({ title: 'Choose map overlays', canSelectMany: true,
                defaultUri: vscode.Uri.joinPath(this.uri, '..'), filters: { 'Map overlays': filters } }) ?? [];
        }
        let changed = false, limited = false;
        if (this.disposed) { return; }
        for (const uri of files) {
            const key = uri.toString();
            if (!this.acceptsOverlay(uri.path) || key === this.uri.toString() || this.overlayFiles.has(key)) { continue; }
            if (isMapPlacementFile(uri.path)) {
                for (const [prior, file] of this.overlayFiles) {
                    if (isMapPlacementFile(file.uri.path)) { file.watcher.dispose(); this.overlayFiles.delete(prior); }
                }
            }
            if (this.overlayFiles.size >= MAX_OVERLAYS) { limited = true; continue; }
            this.overlayFiles.set(key, { uri, watcher: watchFile(uri, () => void this.refreshOverlays()) });
            changed = true;
        }
        if (changed) { await this.refreshOverlays(); }
        if (limited) { this.post({ type: 'status', message: `Remove an overlay to add another. Up to ${MAX_OVERLAYS} can be open at once.` }); }
    }
    private async handle(value: unknown): Promise<void> {
        if (this.disposed || !record(value) || typeof value.type !== 'string') { return; }
        const message = value as MapAction;
        if (message.type === 'ready' && this.handOff) {
            this.handOff = false;
            await vscode.commands.executeCommand('vscode.openWith', this.uri, 'default', this.panel.viewColumn);
            this.panel.dispose();
        } else if (message.type === 'ready') { this.ready = true; this.post(this.snapshot); }
        else if (message.type === 'loaded') { if (this.view && message.snapshotId === this.view.snapshotId) { this.loaded.fire(this.view); } }
        else if (message.type === 'reload') { await this.load(); }
        else if (message.type === 'addOverlay') { await this.addOverlay(message.key); }
        else if (message.type === 'removeOverlay') {
            const file = this.overlayFiles.get(message.key);
            if (file) { file.watcher.dispose(); this.overlayFiles.delete(message.key); await this.refreshOverlays(); }
        } else if (message.type === 'copy') {
            const status = await copyFromWebview(message.text, message.label);
            if (status) { this.post({ type: 'status', message: status }); }
        } else if (message.type === 'surfaces') {
            const { requestId, interior, x, y, low, high } = message;
            if (![requestId, interior, x, y, low, high].every((part) => typeof part === 'number' && Number.isFinite(part))) { return; }
            this.post({ type: 'surfaces', requestId, heights: (this.surfaces.get(interior)?.heights(x, y) ?? []).filter((height) => height >= low && height <= high).slice(0, 32) });
        } else if (message.type === 'openText' || (message.type === 'exportXml' && this.xml)) {
            await vscode.commands.executeCommand('vscode.openWith', this.uri, 'default', vscode.ViewColumn.Beside);
        } else if (message.type === 'exportXml' && this.meta) {
            const names = this.names, content = metaToXml(this.meta, (hash) => names.get(hash));
            if (this.disposed) { return; }
            await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'xml', content }), { viewColumn: vscode.ViewColumn.Beside, preview: false });
        } else if (message.type === 'openRelated') {
            const uri = typeof message.id === 'string' ? this.related.get(message.id) : undefined;
            if (uri) { await openMapViewer(uri); }
        }
    }
    dispose(): void {
        if (this.disposed) { return; }
        this.disposed = true; ++this.generation;
        for (const file of this.overlayFiles.values()) { file.watcher.dispose(); }
        this.subscriptions.forEach((subscription) => subscription.dispose());
    }
}
