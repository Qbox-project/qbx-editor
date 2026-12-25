import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ResourceIndex } from '../../src/resources';
import { StateBagExplorer } from '../../src/stateBagExplorer';

async function waitFor(description: string, matches: () => boolean): Promise<void> {
    const deadline = Date.now() + 8000;
    while (!matches() && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 40)); }
    assert.ok(matches(), description);
}

// Use the packaged webview script, its DOM controls, and the actual extension-host message bridge.
async function exercise(panel: vscode.WebviewPanel, writer: vscode.TextDocument): Promise<void> {
    const html = panel.webview.html, script = /<script nonce="([a-f0-9]+)" src=/.exec(html);
    assert.ok(script);
    const bridge = `<script nonce="${script[1]}">const testBridge = acquireVsCodeApi();window.acquireVsCodeApi=()=>testBridge;</script>`;
    const probe = `<script nonce="${script[1]}">
(async () => {
    const byId = id => document.getElementById(id);
    const check = (v, message) => { if (!v) throw new Error(message); };
    const wait = predicate => new Promise(resolve => {
        function receive(event) { if (predicate(event.data)) { window.removeEventListener('message', receive); resolve(event.data); } }
        window.addEventListener('message', receive);
    });
    const state = predicate => wait(message => message?.type === 'state' && message.data.phase === 'ready' && predicate(message.data)).then(message => message.data);
    // A late file event refreshes the explorer, which then ignores actions on the outdated view.
    const repeat = async (act, done, finished = () => false) => {
        const again = ({data}) => { if (data?.type === 'state' && data.data.phase === 'ready' && !finished(data.data)) act(); };
        window.addEventListener('message', again);
        try { act(); return await done; } finally { window.removeEventListener('message', again); }
    };
    const click = (target, predicate) => repeat(() => { const button = target(); check(button, 'Missing button'); button.click(); }, state(predicate), predicate);
    const findKey = label => Array.from(byId('results').querySelectorAll('button')).find(b => b.firstElementChild.textContent === label);
    const search = async text => {
        const input = byId('search'), matches = v => v.query === text;
        return repeat(() => { input.value = text; input.dispatchEvent(new Event('input')); }, state(matches), matches);
    };
    const source = () => Array.from(byId('locations').querySelectorAll('tr')).find(tr =>
        tr.textContent.includes('explicit true') && tr.textContent.includes('server'))?.querySelector('button');
    let view = await state(v => v.selected?.label === 'isCuffed');
    const rows = byId('locations').textContent;
    for (const text of ['Write','Read','Change handler','Entity','Player','client','server','shared','explicit true','explicit false','All keys','player:12','Any bag']) {
        check(rows.includes(text), 'Missing evidence: ' + text + ' in ' + rows);
    }
    check(view.selected.count === 4 && view.locations.total === 5 && view.dynamicCount === 1, 'Literal hits, all-key handlers and dynamic keys must stay distinguishable');
    await search('DYNAMIC');
    await click(() => findKey('Dynamic keys'), v => v.selected?.kind === 'dynamic');
    check(byId('locations').textContent.includes('GlobalState') && byId('coverage').textContent.includes('runtime'), 'Dynamic-key evidence');
    await search('no-such-state-bag');
    check(!byId('keys-empty').hidden, 'Empty search results');
    await search('cuff');
    view = await click(() => findKey('isCuffed'), v => v.selected?.label === 'isCuffed');
    const oldGeneration = view.generation, oldId = view.locations.rows.find(r => r.replication === 'explicit true').id;
    const dirty = wait(message => message?.type === 'dirtyComplete');
    testBridge.postMessage({type:'stateBagTestDirty'}); await dirty;
    await click(source, v => v.error?.includes('Save the current Lua editor'));
    const refreshed = state(v => v.generation > oldGeneration && v.locations.rows.some(r => r.replication === 'explicit true' && r.line === 2));
    testBridge.postMessage({type:'stateBagTestSave'});
    view = await refreshed;
    check(view.selected.label === 'isCuffed' && view.query === 'cuff', 'Keep selected key and search after saving');
    const savedGeneration = view.generation;
    view = await click(() => byId('refresh'), v => v.generation > savedGeneration && v.selected?.label === 'isCuffed');
    testBridge.postMessage({type:'openSource', id:oldId, generation:oldGeneration});
    testBridge.postMessage({type:'openSource', id:-1, generation:view.generation, path:'../other.lua'});
    const stayed = wait(message => message?.type === 'staleConfirmed');
    testBridge.postMessage({type:'stateBagTestConfirmStale'}); await stayed;
    const opened = wait(message => message?.type === 'sourceConfirmed');
    testBridge.postMessage({type:'stateBagTestConfirmSource'}); await repeat(() => source()?.click(), opened);
    await search('garage');
    await click(() => findKey('GarageName'), v => v.selected?.label === 'GarageName');
    const removed = state(v => !v.selected && v.error?.includes('no longer present'));
    testBridge.postMessage({type:'stateBagTestRemove'}); await removed;
    check(!byId('error').hidden && byId('location-table').hidden, 'Removed key clears stale locations');
})().then(() => testBridge.postMessage({type:'stateBagTestResult'}), error => testBridge.postMessage({type:'stateBagTestResult', error:String(error)}));
</script>`;
    let subscription: vscode.Disposable | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await new Promise<void>((resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Timed out driving the state bag explorer webview.')), 30_000);
            subscription = panel.webview.onDidReceiveMessage(message => {
                void (async () => {
                    if (message?.type === 'stateBagTestDirty') {
                        const editor = await vscode.window.showTextDocument(writer, vscode.ViewColumn.One);
                        assert.ok(await editor.edit(edit => edit.insert(new vscode.Position(0, 0), '-- updated\n-- saved\n')));
                        await panel.webview.postMessage({ type: 'dirtyComplete' });
                    } else if (message?.type === 'stateBagTestSave') {
                        assert.ok(await writer.save());
                    } else if (message?.type === 'stateBagTestConfirmStale') {
                        await new Promise(resolve => setTimeout(resolve, 150));
                        assert.ok(vscode.window.visibleTextEditors.find(editor => editor.document === writer)?.selection.isEmpty,
                            'Stale or unknown source ids must not change the selection');
                        await panel.webview.postMessage({ type: 'staleConfirmed' });
                    } else if (message?.type === 'stateBagTestConfirmSource') {
                        await waitFor('Source navigation selects the exact writer key in the saved file', () => {
                            const editor = vscode.window.activeTextEditor;
                            return editor?.document.uri.toString() === writer.uri.toString() && editor.selection.start.line === 2
                                && writer.getText(editor.selection) === "'isCuffed'";
                        });
                        const start = writer.lineAt(2).text.indexOf("'isCuffed'");
                        assert.equal(vscode.window.activeTextEditor!.selection.start.character, start);
                        await panel.webview.postMessage({ type: 'sourceConfirmed' });
                    } else if (message?.type === 'stateBagTestRemove') {
                        const editor = await vscode.window.showTextDocument(writer, vscode.ViewColumn.One);
                        const start = writer.getText().indexOf('GarageName');
                        assert.ok(start >= 0);
                        assert.ok(await editor.edit(edit => edit.replace(new vscode.Range(writer.positionAt(start), writer.positionAt(start + 10)), 'DepotName')));
                        assert.ok(await writer.save());
                    } else if (message?.type === 'stateBagTestResult') {
                        if (message.error) { throw new Error(message.error); }
                        resolve();
                    }
                })().catch(reject);
            });
            panel.webview.html = html.slice(0, script.index) + bridge + html.slice(script.index).replace('</body>', probe + '</body>');
        });
    } finally { subscription?.dispose(); if (timer) { clearTimeout(timer); } }
}

export async function runStateBagHostTests(): Promise<void> {
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri;
    assert.ok(workspace);
    const folder = await fs.mkdtemp(path.join(workspace.fsPath, 'state-bag-test-'));
    const writerPath = path.join(folder, 'producer', 'server.lua'), readerPath = path.join(folder, 'consumer', 'client.lua');
    let index: ResourceIndex | undefined, panel: vscode.WebviewPanel | undefined;
    const tabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs);
    const explorers = () => tabs().filter(tab => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('qbxLua.stateBagExplorer'));
    try {
        await Promise.all(['producer', 'consumer'].map(name => fs.mkdir(path.join(folder, name))));
        await Promise.all([
            fs.writeFile(path.join(folder, 'producer', 'fxmanifest.lua'), "server_script 'server.lua'\nshared_script 'shared.lua'\n"),
            fs.writeFile(path.join(folder, 'consumer', 'fxmanifest.lua'), "client_script 'client.lua'\n"),
            fs.writeFile(writerPath, "\uFEFFlocal tag = '🚙'; Player(source).state:set('isCuffed', true, true)\r\nGlobalState.GarageName = 'depot'\r\n"),
            fs.writeFile(readerPath, "local cuffed = LocalPlayer.state.isCuffed\nEntity(vehicle).state:set('isCuffed', false, false)\nlocal x = GlobalState[key]\n"),
            fs.writeFile(path.join(folder, 'producer', 'shared.lua'), "AddStateBagChangeHandler('isCuffed', 'player:12', function() end)\nAddStateBagChangeHandler(nil, nil, function() end)\n"),
        ]);
        index = new ResourceIndex([vscode.Uri.file(folder)]);
        await index.ready;
        const writer = await vscode.workspace.openTextDocument(writerPath);
        const editor = await vscode.window.showTextDocument(writer, vscode.ViewColumn.One);
        const position = writer.positionAt(writer.getText().indexOf('isCuffed') + 2);
        editor.selection = new vscode.Selection(position, position);
        assert.ok((await vscode.commands.getCommands(true)).includes('qbxLua.openStateBagExplorer'));
        await vscode.commands.executeCommand('qbxLua.openStateBagExplorer');
        await vscode.commands.executeCommand('qbxLua.openStateBagExplorer');
        await waitFor('The registered command opens one reusable state bag explorer', () => explorers().length === 1);
        await vscode.window.tabGroups.close(explorers());
        panel = vscode.window.createWebviewPanel('qbxLua.stateBagHostTest', 'State bag test', vscode.ViewColumn.Beside);
        await new StateBagExplorer(index, panel).refresh(editor);
        await exercise(panel, writer);
    } finally {
        panel?.dispose(); index?.dispose();
        for (const doc of vscode.workspace.textDocuments) {
            if (doc.isDirty && doc.uri.fsPath.startsWith(folder + path.sep)) { await doc.save(); }
        }
        const opened = tabs().filter(tab => explorers().includes(tab) || tab.input instanceof vscode.TabInputText
            && tab.input.uri.fsPath.startsWith(folder + path.sep));
        if (opened.length) { await vscode.window.tabGroups.close(opened, true); }
        await fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}
