import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ResourceIndex } from './resources';
import {
    analyzeSqlQueries, buildSqlQuerySchema, mayContainSqlQueries, mayContainSqlSchema,
    type SqlQuerySource, type SqlQueryDefinition, type SqlQuerySchema,
} from './sqlQueryAnalysis';

const limits = { resources: 128, files: 2048, fileBytes: 1024 * 1024, totalBytes: 32 * 1024 * 1024, findings: 20_000 };
const excluded = '**/{.git,.svn,.vscode-test,node_modules,vendor}/**';
const filePattern = '**/*.{[sS][qQ][lL],[lL][uU][aA]}';
const sourceName = 'Qbox SQL';

function language(uri: vscode.Uri): 'lua' | 'sql' | undefined {
    if (uri.scheme !== 'file' || /\/(?:\.git|\.svn|\.vscode-test|node_modules|vendor)\//i.test(uri.path)) { return; }
    if (/\.sql$/i.test(uri.path)) { return 'sql'; }
    if (/\.lua$/i.test(uri.path) && !/\/(?:fxmanifest|__resource)\.lua$/i.test(uri.path)) { return 'lua'; }
    return;
}

function documentSize(document: vscode.TextDocument): number {
    return document.offsetAt(document.lineAt(document.lineCount - 1).range.end);
}

interface Source extends SqlQuerySource {
    bytes: number;
    isSchema: boolean;
    isQuery: boolean;
    lines?: number[];
}

function lineStarts(source: Source): number[] {
    if (!source.lines) {
        source.lines = [0];
        for (const match of source.text.matchAll(/\r\n|\n|\r/g)) { source.lines.push(match.index! + match[0].length); }
    }
    return source.lines;
}

function range(source: Source, start: number, end: number): vscode.Range {
    const lines = lineStarts(source);
    const position = (offset: number) => {
        let low = 0, high = lines.length;
        while (low + 1 < high) {
            const middle = Math.floor((low + high) / 2);
            if (lines[middle] <= offset) { low = middle; } else { high = middle; }
        }
        return new vscode.Position(low, offset - lines[low]);
    };
    return new vscode.Range(position(start), position(end));
}

interface Inventory { files: Map<string, vscode.Uri>; partial: boolean }
interface Findings { diagnostics: vscode.Diagnostic[]; definitions: SqlQueryDefinition[] }
interface Snapshot {
    sources: Map<string, Source>;
    schemas: Source[];
    schema: SqlQuerySchema;
    findings: Map<string, Findings>;
    partial: boolean;
    completeSources: boolean;
    count: number;
}

/** Once a resource query needs a schema, track changes within its workspace folder. */
class FolderChecker implements vscode.Disposable {
    private readonly subscriptions: vscode.Disposable[] = [];
    private inventory?: Inventory;
    private snapshot?: Snapshot;
    private readonly dirty = new Set<string>();
    private readonly published = new Map<string, vscode.Uri>();
    private current = false;
    private disposed = false;
    private pending?: Promise<void>;
    private cancellation?: vscode.CancellationTokenSource;
    private timer?: ReturnType<typeof setTimeout>;

    constructor(readonly folder: vscode.WorkspaceFolder, private readonly index: ResourceIndex,
        private readonly diagnostics: vscode.DiagnosticCollection) {
        const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, filePattern));
        // A quick delete and recreate arrives as one change, after a scan may have missed the file.
        this.subscriptions.push(watcher, watcher.onDidChange(uri => this.fileChanged(uri, !this.inventory?.files.has(uri.toString()))),
            watcher.onDidCreate(uri => this.fileChanged(uri, true)), watcher.onDidDelete(uri => this.fileChanged(uri, true)));
    }

    fileChanged(uri: vscode.Uri, membership = false): void {
        if (this.disposed) { return; }
        if (vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() !== this.folder.uri.toString()) { return; }
        const kind = language(uri);
        if (!kind || (kind === 'lua' && !this.index.containing(uri))) { return; }
        const key = uri.toString();
        this.dirty.add(key);
        if (this.published.delete(key)) { this.diagnostics.delete(uri); }
        if (membership) { this.inventory = undefined; }
        this.invalidate();
    }

    reset(): void {
        if (this.disposed) { return; }
        this.inventory = undefined;
        this.snapshot = undefined;
        this.dirty.clear();
        this.invalidate();
    }

    pathChanged(uri: vscode.Uri, created: boolean): void {
        if (language(uri)) { this.fileChanged(uri, true); return; }
        const prefix = uri.toString() + '/';
        if (this.inventory && [...this.inventory.files.keys()].some(key => key.startsWith(prefix))) { this.reset(); return; }
        if (created) {
            void vscode.workspace.fs.stat(uri).then(stat => {
                if (stat.type & vscode.FileType.Directory) { this.reset(); }
            }, () => {});
        }
    }

    /** A manual check takes ownership of this scan and can cancel it. */
    async check(token: vscode.CancellationToken): Promise<Snapshot | undefined> {
        this.inventory = undefined;
        this.snapshot = undefined;
        this.current = false;
        this.cancellation?.cancel();
        if (this.timer) { clearTimeout(this.timer); this.timer = undefined; }
        const stop = token.onCancellationRequested(() => this.cancellation?.cancel());
        try { return await this.ensure(token); }
        finally { stop.dispose(); }
    }

    private invalidate(): void {
        this.current = false;
        this.cancellation?.cancel();
        if (this.timer) { clearTimeout(this.timer); }
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.ensure().catch(() => this.clearDiagnostics());
        }, 200);
    }

    private async discover(token: vscode.CancellationToken): Promise<Inventory> {
        const inventory: Inventory = { files: new Map(), partial: false };
        const folderKey = this.folder.uri.toString();
        const resources = this.index.entries.filter(r => vscode.workspace.getWorkspaceFolder(r.folder)?.uri.toString() === folderKey);
        const search = async (base: vscode.Uri, pattern: string) => {
            const available = limits.files - inventory.files.size;
            // Older VS Code hosts share cancellation between concurrent file searches. Let this
            // bounded request finish so an editor change cannot cancel ResourceIndex's manifest search.
            const found = await vscode.workspace.findFiles(new vscode.RelativePattern(base, pattern), excluded, available + 1);
            if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
            if (found.length > available) { inventory.partial = true; }
            for (const uri of found.sort((a, b) => a.path.localeCompare(b.path))) {
                if (inventory.files.size >= limits.files) { break; }
                if (language(uri) && vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() === folderKey) {
                    inventory.files.set(uri.toString(), uri);
                }
            }
        };
        if (resources.length > limits.resources) { inventory.partial = true; }
        await search(this.folder.uri, '**/*.[sS][qQ][lL]');
        for (const resource of resources.slice(0, limits.resources)) {
            if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
            if (inventory.files.size >= limits.files) { inventory.partial = true; break; }
            await search(resource.folder, '**/*.[lL][uU][aA]');
        }
        return inventory;
    }

    private async read(uri: vscode.Uri, budget: number, doc?: vscode.TextDocument): Promise<Source> {
        const { readAssetBytes } = await import('./assetInventory.js');
        const root = this.folder.uri.fsPath;
        const relative = path.relative(root, uri.fsPath).split(path.sep).join('/');
        let text: string, bytes: number;
        if (doc?.isDirty) {
            if (documentSize(doc) > budget) { throw new Error('Editor buffer exceeds the scan budget.'); }
            // Apply the same regular-file and workspace containment checks to unsaved overlays.
            await readAssetBytes(root, relative, 0, true);
            text = doc.getText();
            bytes = Buffer.byteLength(text);
            if (bytes > budget) { throw new Error('Editor buffer exceeds the scan budget.'); }
        } else {
            const lua = language(uri) === 'lua';
            const escrow = (buffer: Buffer) => lua && buffer.toString('latin1', 0, 4) === 'FXAP';
            let buffer: Buffer;
            try { buffer = await readAssetBytes(root, relative, budget); }
            catch (error) {
                // Escrow files can be larger than the text budget. Their headers identify them
                // as binary assets outside the checker's source inventory.
                if (!lua) { throw error; }
                buffer = await readAssetBytes(root, relative, 4, true);
                if (!escrow(buffer)) { throw error; }
            }
            bytes = buffer.length;
            text = escrow(buffer) ? '' : new TextDecoder('utf-8', { fatal: true }).decode(buffer);
        }
        const source = { uri: uri.toString(), text, language: language(uri)!, resource: this.index.containing(uri)?.folder.toString() };
        return { ...source, bytes, isSchema: mayContainSqlSchema(source), isQuery: source.language === 'lua' && mayContainSqlQueries(text) };
    }

    private async scan(token: vscode.CancellationToken): Promise<void> {
        const inventory = this.inventory ?? await this.discover(token);
        if (token.isCancellationRequested) { return; }
        this.inventory = inventory;
        const documents = new Map(vscode.workspace.textDocuments.map(doc => [doc.uri.toString(), doc]));
        const sources = new Map<string, Source>();
        let partial = inventory.partial, bytes = 0;
        for (const [key, uri] of inventory.files) {
            if (token.isCancellationRequested) { return; }
            const budget = Math.min(limits.fileBytes, limits.totalBytes - bytes);
            if (!budget) { partial = true; break; }
            const old = this.snapshot?.sources.get(key);
            try {
                const source = old && !this.dirty.has(key) ? old : await this.read(uri, budget, documents.get(key));
                if (source.bytes > budget) { partial = true; continue; }
                sources.set(key, source);
                bytes += source.bytes;
            } catch { partial = true; }
        }
        if (token.isCancellationRequested) { return; }
        const schemas = [...sources.values()].filter(source => source.isSchema).sort((a, b) => a.uri.localeCompare(b.uri));
        const previous = this.snapshot;
        const reusable = previous && previous.schemas.length === schemas.length && schemas.every((s, i) => previous.schemas[i] === s);
        const schema = reusable ? previous.schema : buildSqlQuerySchema(schemas);
        partial ||= schema.partial;
        const completeSources = !partial;
        const findings = new Map<string, Findings>();
        let count = 0, total = 0, scripts = 0;
        for (const [key, source] of sources) {
            if (!source.isQuery) { continue; }
            if (++scripts % 12 === 0) { await new Promise<void>(resolve => setImmediate(resolve)); }
            if (token.isCancellationRequested) { return; }
            if (total >= limits.findings) { partial = true; break; }
            let result = reusable && !previous.partial && previous.completeSources === completeSources && previous.sources.get(key) === source
                ? previous.findings.get(key) : undefined;
            if (!result) {
                let analyzed: ReturnType<typeof analyzeSqlQueries>;
                try { analyzed = analyzeSqlQueries(source.text, schema, source.resource); }
                catch (error) {
                    if (!(error instanceof RangeError)) { throw error; }
                    partial = true;
                    continue;
                }
                const unverified = new Set(completeSources ? [] : analyzed.diagnostics.filter(d => d.code === 'unknown-column').map(d => d.start));
                const definitions = completeSources ? analyzed.definitions : analyzed.definitions.filter(d => !unverified.has(d.start));
                const diagnostics = analyzed.diagnostics.filter(d => completeSources || d.code !== 'unknown-column')
                    .slice(0, limits.findings - total).map(item => {
                        const diagnostic = new vscode.Diagnostic(range(source, item.start, item.end), item.message, vscode.DiagnosticSeverity.Warning);
                        diagnostic.source = sourceName;
                        diagnostic.code = item.code;
                        return diagnostic;
                    });
                result = { diagnostics, definitions: definitions.slice(0, limits.findings - total - diagnostics.length) };
                if (analyzed.diagnostics.length + analyzed.definitions.length > limits.findings - total) { partial = true; }
            }
            if (result.diagnostics.length + result.definitions.length > limits.findings - total) { partial = true; break; }
            findings.set(key, result);
            total += result.diagnostics.length + result.definitions.length;
            count += result.diagnostics.length;
        }
        if (token.isCancellationRequested) { return; }
        const updates: [vscode.Uri, vscode.Diagnostic[] | undefined][] = [];
        for (const [key, uri] of this.published) {
            if (!findings.get(key)?.diagnostics.length) { updates.push([uri, undefined]); this.published.delete(key); }
        }
        for (const [key, result] of findings) {
            if (result.diagnostics.length && (!this.published.has(key) || result !== previous?.findings.get(key))) {
                const uri = inventory.files.get(key)!;
                updates.push([uri, result.diagnostics]);
                this.published.set(key, uri);
            }
        }
        this.diagnostics.set(updates);
        this.snapshot = { sources, schemas, schema, completeSources, findings, partial, count };
        this.dirty.clear();
        this.current = true;
    }

    async ensure(token?: vscode.CancellationToken): Promise<Snapshot | undefined> {
        while (!this.current && !this.disposed && !token?.isCancellationRequested) {
            if (!this.pending) {
                const cancel = new vscode.CancellationTokenSource();
                this.cancellation = cancel;
                this.pending = this.scan(cancel.token).catch(error => {
                    if (!cancel.token.isCancellationRequested) { throw error; }
                }).finally(() => { this.pending = undefined; this.cancellation = undefined; cancel.dispose(); });
            }
            await this.pending;
        }
        return this.current && !this.disposed && !token?.isCancellationRequested ? this.snapshot : undefined;
    }

    private clearDiagnostics(): void {
        for (const uri of this.published.values()) { this.diagnostics.delete(uri); }
        this.published.clear();
    }

    dispose(): void {
        this.disposed = true;
        if (this.timer) { clearTimeout(this.timer); }
        this.cancellation?.cancel();
        this.subscriptions.forEach(subscription => subscription.dispose());
        this.clearDiagnostics();
    }
}

export function registerSqlQueryChecker(context: vscode.ExtensionContext, index: ResourceIndex): void {
    const diagnostics = vscode.languages.createDiagnosticCollection('qbxSqlQueries');
    const folders = new Map<string, FolderChecker>();
    const checker = (folder: vscode.WorkspaceFolder) => {
        const key = folder.uri.toString();
        let active = folders.get(key);
        if (!active) { active = new FolderChecker(folder, index, diagnostics); folders.set(key, active); }
        return active;
    };
    function queryFolder(doc: vscode.TextDocument): vscode.WorkspaceFolder | undefined {
        if (language(doc.uri) !== 'lua' || !index.containing(doc.uri) || documentSize(doc) > limits.fileBytes || !mayContainSqlQueries(doc.getText())) { return; }
        return vscode.workspace.getWorkspaceFolder(doc.uri);
    }
    const open = (doc: vscode.TextDocument) => {
        const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
        if (!folder || folders.has(folder.uri.toString())) { return; }
        if (queryFolder(doc)) { checker(folder).reset(); }
    };
    const changed = (doc: vscode.TextDocument) => {
        const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
        const active = folder && folders.get(folder.uri.toString());
        if (active) { active.fileChanged(doc.uri); } else { open(doc); }
    };
    const operation = (uri: vscode.Uri, created: boolean) => {
        const folder = vscode.workspace.getWorkspaceFolder(uri);
        if (folder) { folders.get(folder.uri.toString())?.pathChanged(uri, created); }
    };
    const ready = () => {
        const roots = new Set(index.entries.map(r => vscode.workspace.getWorkspaceFolder(r.folder)?.uri.toString()));
        for (const [key, active] of folders) {
            if (roots.has(key)) { active.reset(); } else { active.dispose(); folders.delete(key); }
        }
        for (const doc of vscode.workspace.textDocuments) { open(doc); }
    };
    let disposed = false;
    context.subscriptions.push(new vscode.Disposable(() => {
        disposed = true; folders.forEach(active => active.dispose()); folders.clear();
        diagnostics.dispose();
    }), index.onDidChange(ready), index.onDidChangeFolders(() => folders.forEach(active => active.reset())),
    vscode.workspace.onDidOpenTextDocument(open),
    vscode.workspace.onDidChangeTextDocument(event => { if (event.contentChanges.length) { changed(event.document); } }),
    vscode.workspace.onDidSaveTextDocument(changed),
    vscode.workspace.onDidCloseTextDocument(doc => {
        const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
        if (folder) { folders.get(folder.uri.toString())?.fileChanged(doc.uri); }
    }),
    vscode.workspace.onDidCreateFiles(event => event.files.forEach(uri => operation(uri, true))),
    vscode.workspace.onDidDeleteFiles(event => event.files.forEach(uri => operation(uri, false))),
    vscode.workspace.onDidRenameFiles(event => event.files.forEach(({ oldUri, newUri }) => { operation(oldUri, false); operation(newUri, true); })),
    vscode.languages.registerDefinitionProvider({ scheme: 'file', language: 'lua' }, {
        async provideDefinition(doc, position, token) {
            const version = doc.version;
            await index.ready;
            const folder = !disposed && !token.isCancellationRequested && queryFolder(doc);
            if (!folder) { return; }
            const result = await checker(folder).ensure(token);
            if (!result || doc.version !== version || token.isCancellationRequested || doc.isClosed) { return; }
            const source = result.sources.get(doc.uri.toString());
            if (!source) { return; }
            const start = lineStarts(source)[position.line];
            if (start === undefined) { return; }
            const offset = start + position.character;
            const references = result.findings.get(doc.uri.toString())?.definitions ?? [];
            return references.filter(ref => offset >= ref.start && offset < ref.end).flatMap(ref => {
                const target = result.sources.get(ref.target.uri);
                return target ? [new vscode.Location(vscode.Uri.parse(target.uri), range(target, ref.target.start, ref.target.end))] : [];
            });
        },
    }), vscode.commands.registerCommand('qbxLua.checkSqlQueries', async () => {
        await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking FiveM SQL queries', cancellable: true },
            async (_progress, token) => {
                await index.refresh();
                if (token.isCancellationRequested || disposed) { return; }
                const roots = (vscode.workspace.workspaceFolders ?? []).filter(f =>
                    index.entries.some(r => vscode.workspace.getWorkspaceFolder(r.folder)?.uri.toString() === f.uri.toString()));
                if (!roots.length) { void vscode.window.showInformationMessage('Open a workspace containing a FiveM resource to check SQL queries.'); return; }
                let count = 0, partial = false;
                for (const folder of roots) {
                    if (token.isCancellationRequested || disposed) { return; }
                    const result = await checker(folder).check(token);
                    if (!result) { return; }
                    count += result.count;
                    partial ||= result.partial;
                }
                const message = `SQL query check found ${count} warning${count === 1 ? '' : 's'}.`
                    + (partial ? ' Scan coverage was limited. Some files or results were skipped.' : '');
                void vscode.window.showInformationMessage(message, ...(count ? ['Show Problems'] : [])).then(choice => {
                    if (choice) { void vscode.commands.executeCommand('workbench.actions.view.problems'); }
                });
            });
    }));
    void index.ready.then(() => { if (!disposed) { for (const doc of vscode.workspace.textDocuments) { open(doc); } } }).catch(() => {});
}
