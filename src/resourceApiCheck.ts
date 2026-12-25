import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { message, record } from './assetFiles';
import { assetContained, readAssetBytes } from './assetInventory';
import { gitExecutable } from './editorGit';
import { compareResourceApi, type ApiLocation, type ApiResource, type ResourceApiReport } from './resourceApi';
import { getResourceApiCheckHtml } from './resourceApiCheckHtml';
import { readResourceApiHead } from './resourceApiGit';
import { readResourceLuaSources, RESOURCE_LUA_LIMITS } from './resourceLuaSources';
import type { Resource, ResourceIndex } from './resources';

const PAGE_SIZE = 40;
const WORKSPACE_BYTES = 64 * 1024 * 1024;
type Group = 'definitions' | 'affected' | 'review' | 'notes';
interface ReportRow { title?: string; status?: string; before?: string; after?: string; detail: string; source?: string; link?: number }
interface SourceLink { folder: vscode.Uri; path: string; digest: string; range: vscode.Range }
interface Report { groups: Record<Group, ReportRow[]>; links: SourceLink[]; summary: string }
type State = { type: 'error' | 'loading'; title: string; summary: string }
    | { type: 'report'; title: string; summary: string; group: Group; counts: Record<Group, number>;
        generation: number; number: number; pageSize: number; rows: ReportRow[] };

function requireTrust(): void {
    if (!vscode.workspace.isTrusted) { throw new Error('Trust this workspace to check resource API changes with Git HEAD.'); }
}

/** ResourceIndex identifies lexical containment. Verify the physical directory before inspecting it. */
async function localFolder(folder: vscode.Uri): Promise<string> {
    requireTrust();
    const workspace = vscode.workspace.getWorkspaceFolder(folder);
    if (!workspace || workspace.uri.scheme !== 'file' || folder.scheme !== 'file') {
        throw new Error('Choose a resource in an open local workspace folder.');
    }
    const root = await realpath(workspace.uri.fsPath);
    const target = await realpath(folder.fsPath);
    if (!assetContained(root, target)) { throw new Error('The resource folder resolves outside its workspace folder.'); }
    return target;
}

// VS Code may normalize mixed line endings in a TextDocument. Positions below come from the actual
// snapshot rather than applying raw blob offsets to a document with a different end-of-line width.
function digest(source: string): string {
    return createHash('sha256').update(source.replace(/\r\n?/g, '\n')).digest('hex');
}
function lineStarts(source: string): number[] {
    const starts = [0];
    for (const match of source.matchAll(/\r\n|\r|\n/g)) { starts.push(match.index! + match[0].length); }
    return starts;
}
function position(starts: number[], offset: number): vscode.Position {
    let low = 0, high = starts.length;
    while (low + 1 < high) {
        const mid = Math.floor((low + high) / 2);
        if (starts[mid] <= offset) { low = mid; } else { high = mid; }
    }
    return new vscode.Position(low, offset - starts[low]);
}

function reportRows(report: ResourceApiReport, workspace: ApiResource[], summary: string): Report {
    const groups: Record<Group, ReportRow[]> = { definitions: [], affected: [], review: [], notes: [] };
    const links: SourceLink[] = [];
    const sources = new Map(workspace.map(resource => [resource.id, new Map(resource.scripts.map(script => [script.path, script.source]))]));
    const fingerprints = new Map<string, { digest: string; starts: number[] }>();
    const locationLabel = (location: ApiLocation) =>
        vscode.workspace.asRelativePath(vscode.Uri.joinPath(vscode.Uri.parse(location.id), location.path), true) + ':' + (location.line + 1);
    for (const change of report.changes) {
        groups.definitions.push({ title: `${change.kind} · ${change.name}`, status: change.change + (change.confidence === 'review' ? ' · review' : ''),
            before: change.before, after: change.after, detail: change.detail,
            source: (change.change === 'removed' ? 'HEAD · ' : 'Saved · ') + locationLabel(change.location) });
    }
    for (const finding of report.findings) {
        const loc = finding.location, folder = vscode.Uri.parse(loc.id);
        const source = sources.get(loc.id)?.get(loc.path);
        const row: ReportRow = { title: `${finding.kind} · ${finding.name}`, detail: finding.detail, source: locationLabel(loc) };
        if (source !== undefined && Number.isSafeInteger(loc.start) && Number.isSafeInteger(loc.end)
            && loc.start >= 0 && loc.start < loc.end && loc.end <= source.length) {
            const key = folder.toString() + '\0' + loc.path;
            let file = fingerprints.get(key);
            if (!file) { file = { digest: digest(source), starts: lineStarts(source) }; fingerprints.set(key, file); }
            const start = position(file.starts, loc.start);
            if (start.line === loc.line) {
                row.link = links.length;
                links.push({ folder, path: loc.path, digest: file.digest, range: new vscode.Range(start, position(file.starts, loc.end)) });
            }
        }
        groups[finding.confidence === 'definite' ? 'affected' : 'review'].push(row);
    }
    for (const detail of report.notes) { groups.notes.push({ detail }); }
    return { groups, links, summary };
}

/** Recheck both the saved source and the actual editor buffer. A click on a stale result must
 * never place the caret on some unrelated call that happens to occupy the old offsets. */
async function openCall(index: ResourceIndex, link: SourceLink, isCurrent: () => boolean): Promise<void> {
    const root = await localFolder(link.folder);
    const uri = vscode.Uri.joinPath(link.folder, link.path);
    if (!link.path.toLowerCase().endsWith('.lua') || index.containing(uri)?.folder.toString() !== link.folder.toString()) {
        throw new Error('Resource membership changed. Reload the API check.');
    }
    const file = path.join(root, link.path);
    if (path.relative(await realpath(file), file) !== '') { throw new Error('The Lua file moved. Reload the API check.'); }
    const bytes = await readAssetBytes(root, link.path, RESOURCE_LUA_LIMITS.fileBytes);
    if (digest(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) !== link.digest) {
        throw new Error('The Lua source changed on disk. Reload the API check.');
    }
    if (!isCurrent()) { return; }
    const document = await vscode.workspace.openTextDocument(uri);
    if (document.isClosed || !document.validateRange(link.range).isEqual(link.range) || digest(document.getText()) !== link.digest) {
        throw new Error('The editor contents changed. Save the Lua file and reload the API check.');
    }
    if (isCurrent()) { await vscode.window.showTextDocument(document, { selection: link.range, viewColumn: vscode.ViewColumn.One, preview: true }); }
}

async function buildReport(index: ResourceIndex, resource: Resource, token: vscode.CancellationToken): Promise<Report> {
    await index.refresh();
    const owner = await index.resolve(resource.folder);
    if (!owner) { throw new Error('The selected resource no longer has a manifest in this workspace.'); }
    const root = await localFolder(resource.folder);
    const baseline = await readResourceApiHead(root, gitExecutable());
    const id = resource.folder.toString(), name = resource.name;
    const saved: ApiResource = { ...await readResourceLuaSources(root, token), id, name };
    const workspace = [saved];
    const entries = index.entries.filter(entry => entry.folder.toString() !== id);
    if (entries.length >= 512) { throw new Error('The API check supports up to 512 indexed resources. Open a smaller workspace to compare.'); }
    let bytes = saved.scripts.reduce((total, script) => total + Buffer.byteLength(script.source), 0);
    for (const entry of entries) {
        if (token.isCancellationRequested) { throw new Error('Resource API check cancelled.'); }
        const snapshot = await readResourceLuaSources(await localFolder(entry.folder), token);
        for (const script of snapshot.scripts) { bytes += Buffer.byteLength(script.source); }
        if (bytes > WORKSPACE_BYTES) { throw new Error('The workspace exceeds the 64 MiB Lua source limit. Open a smaller workspace to compare.'); }
        workspace.push({ ...snapshot, id: entry.folder.toString(), name: entry.name });
    }
    const result = compareResourceApi({ ...baseline.snapshot, id, name }, saved, workspace);
    const revision = baseline.head ? 'HEAD ' + baseline.head.slice(0, 12) : 'HEAD has no commits';
    const summary = revision + ' → Saved working tree · ' + workspace.length + ' indexed resource(s)';
    return reportRows(result, workspace, summary);
}

export async function showResourceApiChanges(index: ResourceIndex, resource: Resource, panel: vscode.WebviewPanel): Promise<void> {
    panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [] };
    const title = 'API changes · ' + resource.name;
    const loading: State = { type: 'loading', title, summary: 'Reading Git HEAD and saved workspace sources…' };
    let state: State = loading, report: Report | undefined;
    let generation = 0, disposed = false, busy = false;
    const cancellation = new vscode.CancellationTokenSource();
    function publish(next: State): void {
        if (disposed) { return; }
        state = next;
        void panel.webview.postMessage(state);
    }
    function page(group: Group, requested: number): void {
        if (!report) { return; }
        const { definitions, affected, review, notes } = report.groups;
        const counts = { definitions: definitions.length, affected: affected.length, review: review.length, notes: notes.length };
        const number = Math.max(0, Math.min(requested, Math.ceil(counts[group] / PAGE_SIZE) - 1));
        publish({ type: 'report', title, summary: report.summary, group, counts, generation, number, pageSize: PAGE_SIZE,
            rows: report.groups[group].slice(number * PAGE_SIZE, (number + 1) * PAGE_SIZE) });
    }
    async function reload(): Promise<void> {
        if (busy || disposed) { return; }
        busy = true;
        generation++;
        report = undefined;
        publish(loading);
        try {
            requireTrust();
            const next = await buildReport(index, resource, cancellation.token);
            if (!disposed) { report = next; page('definitions', 0); }
        } catch (error) { publish({ type: 'error', title, summary: message(error) }); }
        finally { busy = false; }
    }
    const listen = panel.webview.onDidReceiveMessage((data: unknown) => {
        if (!record(data) || disposed) { return; }
        if (data.type === 'ready') { void panel.webview.postMessage(state); return; }
        if (data.type === 'reload') { void reload(); return; }
        if (!report || data.generation !== generation) { return; }
        if (data.type === 'page' && typeof data.number === 'number' && Number.isSafeInteger(data.number)
            && typeof data.group === 'string' && Object.hasOwn(report.groups, data.group)) { page(data.group as Group, data.number); }
        if (data.type === 'open' && typeof data.link === 'number' && Number.isSafeInteger(data.link)) {
            const link = report.links[data.link], version = generation;
            if (link) {
                void openCall(index, link, () => !disposed && generation === version && vscode.workspace.isTrusted)
                    .catch(error => {
                        if (!disposed && generation === version && state.type === 'report') {
                            publish({ ...state, summary: report!.summary + ' · ' + message(error) });
                        }
                    });
            }
        }
    });
    panel.onDidDispose(() => { disposed = true; report = undefined; cancellation.cancel(); cancellation.dispose(); listen.dispose(); });
    panel.webview.html = getResourceApiCheckHtml();
    await reload();
}

export async function checkResourceApiChanges(index: ResourceIndex, uri?: vscode.Uri): Promise<void> {
    try {
        requireTrust();
        await index.refresh();
        const local = async (target: vscode.Uri) => target.scheme === 'file' && vscode.workspace.getWorkspaceFolder(target)
            ? await index.resolve(target) ?? (target.path.toLowerCase().endsWith('.lua') ? index.containing(target) : undefined) : undefined;
        let resource: Resource | undefined;
        if (uri !== undefined) {
            resource = uri instanceof vscode.Uri ? await local(uri) : undefined;
            if (!resource) { throw new Error('Choose an indexed resource folder, manifest, or Lua file in a local workspace.'); }
        } else {
            const active = vscode.window.activeTextEditor?.document.uri;
            resource = active && await local(active);
            if (!resource) {
                const entries = index.entries.filter(item => item.folder.scheme === 'file');
                if (!entries.length) { throw new Error('Open a local workspace folder containing a FiveM resource manifest.'); }
                resource = entries.length === 1 ? entries[0] : (await vscode.window.showQuickPick(entries.map(item => ({
                    label: item.name, description: vscode.workspace.asRelativePath(item.folder, true), item,
                })), { title: 'Check Resource API Changes', placeHolder: 'Select the resource to compare with its Git HEAD' }))?.item;
            }
        }
        if (!resource) { return; }
        const panel = vscode.window.createWebviewPanel('qbxLua.resourceApiChanges', 'API changes · ' + resource.name, vscode.ViewColumn.Beside);
        await showResourceApiChanges(index, resource, panel);
    } catch (error) { void vscode.window.showWarningMessage(message(error)); }
}
