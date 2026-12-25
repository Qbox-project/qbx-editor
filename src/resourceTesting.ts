import * as path from 'node:path';
import * as vscode from 'vscode';
import { assetContained, readAssetBytes } from './assetInventory';
import { resourceLuaTokens, type ResourceLuaToken } from './manifestLite';
import { resolveResourceTestLua, runResourceTestCase } from './resourceTestingRunner';
import { ResourceIndex, type Resource } from './resources';

const PATTERN = '**/*_test.lua';
const EXCLUDE = '**/{node_modules,.git,vendor,.vscode-test}/**';
const SOURCE_LIMIT = 1024 * 1024;
const OPEN_COMMAND = 'qbxLua.openResourceTests';

interface Declaration { name: string; line: number; column: number }
interface Case { item: vscode.TestItem; resource: Resource; file: vscode.Uri; declaration: Declaration }

/** Match literal, one-line global test calls. The Lua tokenizer consumes strings and comments atomically. */
export function resourceTestDeclarations(source: string): Declaration[] {
    const found: Declaration[] = [];
    const recent: ResourceLuaToken[] = [];
    for (const token of resourceLuaTokens(source)) {
        recent.push(token);
        if (recent.length > 9) { recent.shift(); }
        if (token.kind !== 'symbol' || token.text !== ')') { continue; }
        const parameter = recent.at(-2)?.kind === 'name';
        const length = parameter ? 8 : 7;
        const [call, open, label, comma, callback, args] = recent.slice(-length);
        const before = recent.at(-length - 1);
        if (call?.kind !== 'name' || call.text !== 'test' || call.line !== token.line
            || before?.kind === 'symbol' && (before.text === '.' || before.text === ':')
            || open?.kind !== 'symbol' || open.text !== '(' || label?.kind !== 'string'
            || comma?.kind !== 'symbol' || comma.text !== ',' || callback?.kind !== 'name' || callback.text !== 'function'
            || args?.kind !== 'symbol' || args.text !== '(') { continue; }
        if (found.at(-1)?.line === call.line) {
            throw new Error(`Put each test declaration on its own line (line ${call.line + 1}).`);
        }
        found.push({ name: label.text, line: call.line, column: call.column });
    }
    return found;
}

function relativeFile(resource: Resource, uri: vscode.Uri): string {
    return path.relative(resource.folder.fsPath, uri.fsPath).split(path.sep).join('/');
}

async function declarationsOnDisk(resource: Resource, uri: vscode.Uri): Promise<Declaration[]> {
    const bytes = await readAssetBytes(resource.folder.fsPath, relativeFile(resource, uri), SOURCE_LIMIT);
    return resourceTestDeclarations(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
}

function messageOf(error: unknown): string { return error instanceof Error ? error.message : String(error); }

/** The controller owns saved test items. Discovery and refresh never resolve or launch a Lua interpreter. */
export class ResourceTesting implements vscode.Disposable {
    private readonly disposables: vscode.Disposable[] = [];
    private readonly cases = new WeakMap<vscode.TestItem, Case>();
    private readonly files = new Map<string, vscode.TestItem>();
    private readonly changedFiles = new Map<string, vscode.Uri>();
    private readonly shutdown = new AbortController();
    private pending?: Promise<void>;
    private scanAll = false;
    private initialized = false;

    constructor(readonly controller: vscode.TestController, private readonly index: ResourceIndex, private readonly runner: string) {
        controller.resolveHandler = () => this.ensureDiscovered();
        controller.refreshHandler = async () => { await index.refresh(); await this.refresh(); };
        this.disposables.push(controller.createRunProfile('Run Lua resource tests', vscode.TestRunProfileKind.Run,
            (request, token) => this.run(request, token), true));
        const watcher = vscode.workspace.createFileSystemWatcher(PATTERN);
        const changed = (uri: vscode.Uri) => {
            if (this.initialized) { this.changedFiles.set(uri.toString(), uri); this.updateInBackground(); }
        };
        const rescan = () => {
            if (this.initialized) { this.scanAll = true; this.updateInBackground(); }
        };
        this.disposables.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
            index.onDidChange(rescan), index.onDidChangeFolders(rescan),
            vscode.workspace.onDidSaveTextDocument(doc => { if (doc.uri.path.endsWith('_test.lua')) { changed(doc.uri); } }),
            vscode.workspace.onDidOpenTextDocument(doc => {
                if (!this.initialized && doc.uri.path.endsWith('_test.lua')) { this.initializeInBackground(); }
            }));
        if (vscode.workspace.textDocuments.some(doc => doc.uri.path.endsWith('_test.lua'))) { this.initializeInBackground(); }
    }

    dispose(): void {
        this.shutdown.abort();
        for (const disposable of this.disposables) { disposable.dispose(); }
        this.controller.dispose();
    }

    refresh(): Promise<void> {
        this.initialized = true;
        this.scanAll = true;
        return this.update();
    }

    private ensureDiscovered(): Promise<void> {
        return this.initialized ? this.update() : this.refresh();
    }

    private initializeInBackground(): void {
        this.initialized = true;
        this.scanAll = true;
        this.updateInBackground();
    }

    private updateInBackground(): void {
        void this.update().catch(error => console.warn('Qbox resource test discovery:', messageOf(error)));
    }

    private update(): Promise<void> {
        if (!this.pending) {
            this.pending = this.scan().finally(() => { this.pending = undefined; });
        }
        return this.pending;
    }

    private async scan(): Promise<void> {
        await this.index.ready;
        while (!this.shutdown.signal.aborted && (this.scanAll || this.changedFiles.size)) {
            let uris: readonly vscode.Uri[];
            if (this.scanAll) {
                this.scanAll = false;
                this.changedFiles.clear();
                uris = this.index.entries.length ? await vscode.workspace.findFiles(PATTERN, EXCLUDE) : [];
                if (this.shutdown.signal.aborted) { return; }
                const current = new Set(uris.map(uri => uri.toString()));
                for (const [id, file] of this.files) {
                    if (!current.has(id)) { this.removeFile(file); }
                }
            } else {
                uris = [...this.changedFiles.values()];
                this.changedFiles.clear();
            }
            for (const uri of uris) {
                if (this.shutdown.signal.aborted) { return; }
                await this.updateFile(uri);
            }
        }
    }

    private removeFile(file: vscode.TestItem): void {
        const root = file.parent;
        root?.children.delete(file.id);
        if (root && !root.children.size) { this.controller.items.delete(root.id); }
        this.files.delete(file.id);
    }

    private async updateFile(uri: vscode.Uri): Promise<void> {
        const id = uri.toString(), resource = this.index.containing(uri);
        let file = this.files.get(id);
        if (file && file.parent?.id !== resource?.folder.toString()) { this.removeFile(file); file = undefined; }
        if (!resource) { return; }
        let declarations: Declaration[] = [], readError: string | undefined;
        try { declarations = await declarationsOnDisk(resource, uri); } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { readError = messageOf(error); }
        }
        if (this.shutdown.signal.aborted) { return; }
        if (!declarations.length && !readError) {
            if (file) { this.removeFile(file); }
            return;
        }
        const rootId = resource.folder.toString();
        let root = this.controller.items.get(rootId);
        if (!root) {
            root = this.controller.createTestItem(rootId, resource.name, resource.folder);
            root.description = vscode.workspace.asRelativePath(resource.folder, true);
            this.controller.items.add(root);
        }
        if (!file) {
            file = this.controller.createTestItem(id, relativeFile(resource, uri), uri);
            root.children.add(file);
            this.files.set(id, file);
        }
        file.error = readError;
        const children = declarations.map(declaration => {
            const caseId = JSON.stringify([declaration.line + 1, declaration.name]);
            const item = file!.children.get(caseId) ?? this.controller.createTestItem(caseId, declaration.name, uri);
            item.range = new vscode.Range(declaration.line, declaration.column, declaration.line, declaration.column + 4);
            this.cases.set(item, { item, resource, file: uri, declaration });
            return item;
        });
        file.children.replace(children);
    }

    private selected(request: vscode.TestRunRequest): vscode.TestItem[] {
        const excluded = new Set(request.exclude);
        const leaves = new Set<vscode.TestItem>();
        const visit = (item: vscode.TestItem) => {
            if (excluded.has(item)) { return; }
            if (this.cases.has(item) || item.error) { leaves.add(item); }
            else { item.children.forEach(visit); }
        };
        for (const item of request.include ?? [...this.controller.items].map(([, root]) => root)) {
            let parent = item.parent;
            while (parent && !excluded.has(parent)) { parent = parent.parent; }
            if (!parent) { visit(item); }
        }
        return [...leaves];
    }

    async run(request: vscode.TestRunRequest, token: vscode.CancellationToken, run = this.controller.createTestRun(request)): Promise<void> {
        const cancellation = new AbortController();
        const abort = () => cancellation.abort();
        const listeners = [token.onCancellationRequested(abort), run.token.onCancellationRequested(abort)];
        this.shutdown.signal.addEventListener('abort', abort);
        if (token.isCancellationRequested || run.token.isCancellationRequested || this.shutdown.signal.aborted) { abort(); }
        try {
            await this.ensureDiscovered();
            const items = this.selected(request);
            for (const item of items) { run.enqueued(item); }
            const interpreters = new Map<string, Promise<string>>();
            for (const item of items) {
                if (cancellation.signal.aborted) { run.skipped(item); continue; }
                const test = this.cases.get(item);
                if (!vscode.workspace.isTrusted) {
                    run.errored(item, new vscode.TestMessage('Trust this workspace to run its Lua resource tests.'));
                } else if (!test) {
                    run.errored(item, new vscode.TestMessage(item.error ?? 'Could not discover this test file.'));
                } else {
                    await this.execute(test, interpreters, run, cancellation.signal);
                }
            }
        } finally {
            listeners.forEach(listener => listener.dispose());
            this.shutdown.signal.removeEventListener('abort', abort);
            run.end();
        }
    }

    private async execute(test: Case, interpreters: Map<string, Promise<string>>, run: vscode.TestRun, signal: AbortSignal): Promise<void> {
        const { item, resource, file, declaration } = test;
        const start = Date.now();
        run.started(item);
        try {
            if (vscode.workspace.textDocuments.some(doc => doc.uri.toString() === file.toString() && doc.isDirty)) {
                throw new Error('Save this test file before running its tests.');
            }
            if (this.index.containing(file)?.folder.toString() !== resource.folder.toString() ||
                !(await declarationsOnDisk(resource, file)).some(test => test.line === declaration.line && test.name === declaration.name)) {
                throw new Error('The saved test declaration changed. Refresh the Testing panel and run it again.');
            }
            const setting = vscode.workspace.getConfiguration('qbxLua.testing', resource.folder).get<string>('luaPath', '');
            let interpreter = interpreters.get(setting);
            if (!interpreter) {
                interpreter = resolveResourceTestLua(setting, resource.folder.fsPath, signal);
                interpreters.set(setting, interpreter);
            }
            const result = await runResourceTestCase(await interpreter, this.runner, resource.folder.fsPath, file.fsPath, declaration.line + 1, signal);
            if (result.output) { run.appendOutput(result.output.replace(/\r?\n/g, '\r\n') + '\r\n', undefined, item); }
            if (result.status === 'passed') { run.passed(item, Date.now() - start); }
            else {
                const message = new vscode.TestMessage(result.message);
                if (assetContained(resource.folder.fsPath, result.file)) {
                    message.location = new vscode.Location(vscode.Uri.file(result.file), new vscode.Position(result.line - 1, 0));
                }
                run.failed(item, message, Date.now() - start);
            }
        } catch (error) {
            if (signal.aborted) { run.skipped(item); }
            else { run.errored(item, new vscode.TestMessage(messageOf(error)), Date.now() - start); }
        }
    }
}

export function registerResourceTesting(context: vscode.ExtensionContext, index: ResourceIndex): void {
    const controller = vscode.tests.createTestController('qbxLua.resourceTests', 'Qbox Lua resource tests');
    const testing = new ResourceTesting(controller, index, context.asAbsolutePath('runtime/resource-tests/runner.lua'));
    context.subscriptions.push(testing, vscode.commands.registerCommand(OPEN_COMMAND, async () => {
        await vscode.commands.executeCommand('workbench.view.testing.focus');
        await testing.refresh();
    }));
}
