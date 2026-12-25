import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { compareProfilerCaptures, MAX_PROFILER_BYTES, parseProfilerCapture, type ProfilerCapture, type ProfilerFrame, type ProfilerFrameSample } from './profilerCapture';
import { getProfilerHtml } from './profilerHtml';
import type { ProfilerPage, ProfilerResourceRow, ProfilerSection, ProfilerView } from './profilerView';
import { ResourceIndex } from './resources';
import { logSourceResources, resolveLogSource, validLogSource, type LogSource } from './runtimeLogSources';

const pageSize: Record<ProfilerSection, number> = { frames: 16, timings: 30, resources: 30 };
type ChooseCapture = (comparison: boolean) => Promise<vscode.Uri | undefined>;

async function chooseCapture(comparison: boolean): Promise<vscode.Uri | undefined> {
    const files = await vscode.window.showOpenDialog({
        title: comparison ? 'Compare a second FiveM profiler capture' : 'Open a FiveM profiler capture',
        openLabel: comparison ? 'Compare capture' : 'Open capture',
        filters: { 'Profiler JSON': ['json'] }, canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
    });
    return files?.[0];
}

export async function readProfilerCapture(uri: vscode.Uri): Promise<ProfilerCapture> {
    if (!(uri instanceof vscode.Uri) || uri.scheme !== 'file' || uri.query || uri.fragment) {
        throw new Error('Choose a local JSON file saved by FiveM.');
    }
    const file = await open(uri.fsPath, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
        const info = await file.stat();
        if (!info.isFile()) { throw new Error('Choose a regular JSON file saved by FiveM.'); }
        if (info.size > MAX_PROFILER_BYTES) { throw new Error(`The capture exceeds the ${MAX_PROFILER_BYTES / (1024 * 1024)} MiB limit.`); }
        const bytes = Buffer.allocUnsafe(info.size);
        for (let offset = 0; offset < bytes.length;) {
            const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
            if (!bytesRead) { throw new Error('The capture changed while it was being read. Open it again.'); }
            offset += bytesRead;
        }
        const end = await file.stat();
        if (info.size !== end.size || info.mtimeMs !== end.mtimeMs) {
            throw new Error('The capture changed while it was being read. Open it again.');
        }
        return parseProfilerCapture(bytes.toString('utf8').replace(/^\uFEFF/, ''));
    } finally { await file.close(); }
}

/** Recheck the selected workspace owner and the recorded line against the current files. */
async function openProfilerSource(source: LogSource, index: ResourceIndex, token: vscode.CancellationToken): Promise<void> {
    const candidates = logSourceResources(source, index.entries);
    if (!candidates.length || token.isCancellationRequested) { return; }
    const selected = candidates.length === 1 ? candidates[0] : (await vscode.window.showQuickPick(candidates.map(resource => ({
        label: resource.name, description: vscode.workspace.asRelativePath(resource.folder, true), detail: resource.folder.fsPath, resource,
    })), { title: 'Choose the resource for this profiler location', matchOnDescription: true, matchOnDetail: true }, token))?.resource;
    if (!selected || token.isCancellationRequested) { return; }
    const owner = await index.resolve(selected.folder);
    const uri = owner ? await resolveLogSource(source, owner) : undefined;
    if (token.isCancellationRequested) { return; }
    if (!uri) { throw new Error('The recorded Lua file is unavailable in this workspace resource.'); }
    const document = await vscode.workspace.openTextDocument(uri);
    if (token.isCancellationRequested || document.isClosed) { return; }
    if (source.line > document.lineCount) {
        throw new Error(`The capture points to line ${source.line}, but the workspace file has ${document.lineCount} lines.`);
    }
    const position = new vscode.Position(source.line - 1, 0);
    await vscode.window.showTextDocument(document, { preview: true, viewColumn: vscode.ViewColumn.One, selection: new vscode.Range(position, position) });
}

function page<T>(items: readonly T[], start: number, section: ProfilerSection): ProfilerPage<T> {
    return { start, total: items.length, rows: items.slice(start, start + pageSize[section]) };
}

export async function openProfilerCapture(uri?: vscode.Uri, index?: ResourceIndex): Promise<void> {
    const active = vscode.window.activeTextEditor?.document.uri;
    const target = uri ?? (active?.scheme === 'file' && /\.json$/i.test(active.path) ? active : await chooseCapture(false));
    if (!target) { return; }
    const panel = vscode.window.createWebviewPanel('qbxLua.profilerCapture', 'FiveM profiler capture', vscode.ViewColumn.Beside);
    await showProfilerCapture(target, panel, index);
}

interface LoadedCapture { name: string; path: string; capture: ProfilerCapture; byDuration: ProfilerFrame[] }

/** Attach a capture to a panel. Only the displayed page is sent across the webview boundary. */
export async function showProfilerCapture(uri: vscode.Uri, panel: vscode.WebviewPanel, workspaceIndex?: ResourceIndex,
    choose: ChooseCapture = chooseCapture): Promise<void> {
    const root = vscode.extensions.getExtension('qbox.qbx-lua')!.extensionUri;
    const dist = vscode.Uri.joinPath(root, 'dist');
    const index = workspaceIndex ?? new ResourceIndex();
    const offsets = { frames: 0, timings: 0, resources: 0 };
    let primary: LoadedCapture | undefined, comparison: LoadedCapture | undefined;
    let selected: ProfilerFrame | undefined;
    let timings: ProfilerFrameSample[] = [], resources: ProfilerResourceRow[] = [];
    let view: ProfilerView | undefined, error: string | undefined;
    let disposed = false, choosing = false, loadId = 0;
    let sourceRequest: vscode.CancellationTokenSource | undefined;
    const links = new Map<string, LogSource>();

    function select(frame?: ProfilerFrame): void {
        selected = frame;
        offsets.timings = 0;
        timings = frame ? [
            ...frame.resources.map(resource => ({ name: 'Resource time', resource: resource.name, totalMs: resource.totalMs, count: 1 })),
            ...frame.samples,
        ].sort((a, b) => b.totalMs - a.totalMs) : [];
    }

    function resetResources(): void {
        offsets.resources = 0;
        resources = primary && comparison ? compareProfilerCaptures(primary.capture, comparison.capture).map(row => ({
            name: row.name, primaryMs: row.beforeMsPerFrame, comparisonMs: row.afterMsPerFrame, deltaMs: row.deltaMsPerFrame,
        })) : (primary?.capture.resources ?? []).map(row => ({ name: row.name, primaryMs: row.msPerFrame }));
    }

    function publish(): void {
        if (disposed) { return; }
        sourceRequest?.cancel();
        links.clear();
        const revision = (view?.revision ?? 0) + 1;
        const owners = new Set(index.entries.map(resource => resource.name.toLowerCase()));
        const framePage = page(primary?.byDuration ?? [], offsets.frames, 'frames');
        const timingPage = page(timings, offsets.timings, 'timings');
        view = { revision, primary: primary?.name, primaryPath: primary?.path,
            comparison: comparison?.name, comparisonPath: comparison?.path, error,
            warnings: [...(primary?.capture.warnings ?? []), ...(comparison?.capture.warnings ?? []).map(w => `Comparison: ${w}`)].slice(0, 20),
            selected: selected && { number: selected.index, durationMs: selected.durationMs },
            slowestMs: primary?.byDuration[0]?.durationMs || 0,
            frames: { ...framePage, rows: framePage.rows.map(frame => ({ number: frame.index, durationMs: frame.durationMs })) },
            timings: { ...timingPage, rows: timingPage.rows.map((timing, i) => {
                const source = timing.source;
                let sourceId: string | undefined;
                if (source && validLogSource(source) && owners.has(source.resource.toLowerCase())) {
                    sourceId = `${revision}:${i}`;
                    links.set(sourceId, source);
                }
                return { label: timing.name, count: timing.count, resource: timing.resource, durationMs: timing.totalMs,
                    location: source && `@${source.resource}/${source.path}:${source.line}`, sourceId };
            }) }, resources: page(resources, offsets.resources, 'resources'),
        };
        void panel.webview.postMessage({ type: 'state', data: view });
    }

    async function load(target: vscode.Uri, asComparison: boolean, id: number): Promise<void> {
        try {
            const capture = await readProfilerCapture(target);
            if (disposed || loadId !== id) { return; }
            const loaded = { name: path.basename(target.fsPath), path: target.fsPath, capture,
                byDuration: [...capture.frames].sort((a, b) => b.durationMs - a.durationMs || a.index - b.index) };
            if (asComparison) { comparison = loaded; }
            else {
                primary = loaded; comparison = undefined;
                offsets.frames = 0; select(loaded.byDuration[0]);
                panel.title = 'Profiler: ' + loaded.name;
            }
            resetResources();
            error = undefined;
        } catch (reason) {
            if (disposed || loadId !== id) { return; }
            const name = target instanceof vscode.Uri ? path.basename(target.fsPath) : 'capture';
            error = `Could not open ${name}. ${reason instanceof Error ? reason.message : String(reason)} Use a file from profiler saveJSON.`;
        }
        publish();
    }

    async function handle(message: unknown): Promise<void> {
        if (disposed || !message || typeof message !== 'object') { return; }
        const request = message as Record<string, unknown>;
        if (request.type === 'ready') {
            if (view) { void panel.webview.postMessage({ type: 'state', data: view }); }
            return;
        }
        if (!view || request.revision !== view.revision) { return; }
        if (request.type === 'open' || request.type === 'compare') {
            const asComparison = request.type === 'compare';
            if (choosing || (asComparison && !primary)) { return; }
            choosing = true;
            const id = ++loadId;
            try {
                const target = await choose(asComparison);
                if (!disposed && loadId === id && target) { await load(target, asComparison, id); }
            } finally { choosing = false; }
            return;
        }
        if ((request.type === 'clear' || request.type === 'swap') && primary && comparison) {
            ++loadId;
            if (request.type === 'swap') {
                [primary, comparison] = [comparison, primary];
                offsets.frames = 0; select(primary.byDuration[0]); panel.title = 'Profiler: ' + primary.name;
            } else { comparison = undefined; }
            resetResources(); error = undefined; publish();
        } else if (request.type === 'selectFrame') {
            const frame = primary?.byDuration.slice(offsets.frames, offsets.frames + pageSize.frames).find(f => f.index === request.number);
            if (frame) { select(frame); error = undefined; publish(); }
        } else if (request.type === 'page') {
            const section = request.section, direction = request.direction;
            if ((section !== 'frames' && section !== 'timings' && section !== 'resources') || (direction !== 1 && direction !== -1)) { return; }
            const offset = offsets[section] + direction * pageSize[section];
            if (offset >= 0 && offset < view[section].total) { offsets[section] = offset; publish(); }
        } else if (request.type === 'openSource' && typeof request.id === 'string') {
            const source = links.get(request.id);
            if (!source || sourceRequest) { return; }
            const cancellation = new vscode.CancellationTokenSource();
            sourceRequest = cancellation;
            try { await openProfilerSource(source, index, cancellation.token); }
            catch (reason) {
                if (!cancellation.token.isCancellationRequested) { error = reason instanceof Error ? reason.message : String(reason); publish(); }
            } finally { sourceRequest = undefined; cancellation.dispose(); }
        }
    }

    panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [dist] };
    const subscriptions = [
        index.onDidChange(publish),
        panel.webview.onDidReceiveMessage(message => {
            void handle(message).catch(reason => { error = String(reason); publish(); });
        }),
        panel.onDidDispose(() => {
            disposed = true; sourceRequest?.cancel(); subscriptions.forEach(sub => sub.dispose());
            if (!workspaceIndex) { index.dispose(); }
        }),
    ];
    panel.webview.html = getProfilerHtml(panel.webview.asWebviewUri(vscode.Uri.joinPath(dist, 'profilerWebview.js')).toString(), randomBytes(16).toString('hex'));
    await load(uri, false, ++loadId);
}
