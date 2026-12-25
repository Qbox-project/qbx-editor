import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { showResourceApiChanges } from '../../src/resourceApiCheck';
import { readResourceApiHead } from '../../src/resourceApiGit';
import { RESOURCE_LUA_LIMITS } from '../../src/resourceLuaSources';
import { ResourceIndex } from '../../src/resources';
import { openedTabs } from './openedTabs';

const exec = promisify(execFile);

function nextSignal(panel: vscode.WebviewPanel, signal: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { listen.dispose(); reject(new Error('Timed out waiting for resource API report ' + signal)); }, 20_000);
        const listen = panel.webview.onDidReceiveMessage(data => {
            if (data.type !== 'testResult' || data.result !== signal && !data.error) { return; }
            clearTimeout(timer);
            listen.dispose();
            if (data.error) { reject(new Error(data.error)); } else { resolve(); }
        });
    });
}

async function exerciseReport(panel: vscode.WebviewPanel, consumer: vscode.Uri, eventFile: string, savedEvent: string): Promise<void> {
    const html = panel.webview.html;
    const nonce = /<script nonce="([a-f0-9]+)">/.exec(html)?.[1];
    assert.ok(nonce);
    const clicked = nextSignal(panel, 'clicked');
    panel.webview.html = html.replace('</body>', `<script nonce="${nonce}">
let step = 'definitions';
const pages = {definitions:['definitions',0],review:['review',0],affected:['affected',0],next:['affected',1],click:['affected',0]};
function check(value, msg) { if (!value) throw new Error(msg); }
function signal(result, error) { bridge.postMessage({type:'testResult',result,error}); }
function group(name) { el('group').value = name; el('group').dispatchEvent(new Event('change')); }
window.addEventListener('message', ({data}) => {
    try {
        if (data.type === 'testStale') { step = 'stale'; el('rows').querySelector('button').click(); return; }
        if (data.type === 'testReload') { step = 'reloaded'; el('reload').click(); return; }
        if (data.type === 'loading') return;
        check(data.type === 'report', data.summary);
        // The first report can arrive twice: once when published, once in answer to 'ready'.
        if (pages[step] && (data.group !== pages[step][0] || data.number !== pages[step][1])) return;
        if (step === 'definitions') {
            check(data.counts.definitions === 4 && data.counts.affected === 43 && data.counts.review === 1, 'Initial counts ' + JSON.stringify(data.counts));
            check(data.summary.includes('HEAD ') && data.summary.includes('3 indexed'), 'Wrong revision or workspace ' + data.summary);
            const rows = el('rows').textContent;
            check(rows.includes('OldApi') && rows.includes('NewApi') && rows.includes('price(value, tax)'), 'Missing declarations or signatures ' + rows);
            check(!rows.includes('StagedOnly') && !rows.includes('NestedOnly'), 'A staged or nested definition leaked into the producer');
            step = 'review'; group('review');
        } else if (step === 'review') {
            check(el('rows').querySelector('button').textContent.includes('client.lua:3'), 'Missing questionable event site');
            check(el('rows').textContent.includes('position'), 'Missing reason to review the argument order');
            step = 'affected'; group('affected');
        } else if (step === 'affected') {
            check(el('rows').children.length === 40 && !el('next').disabled, 'Missing pagination');
            step = 'next'; el('next').click();
        } else if (step === 'next') {
            check(el('rows').children.length === 3 && el('next').disabled, 'Wrong second page');
            step = 'click'; el('previous').click();
        } else if (step === 'click') {
            check(el('rows').querySelector('button').textContent.includes('client.lua:2'), 'Missing exact other-repository location');
            step = 'waiting'; el('rows').querySelector('button').click(); signal('clicked');
        } else if (step === 'stale') {
            check(data.summary.includes('changed on disk'), 'Stale source was not rejected');
            step = 'waiting'; signal('stale');
        } else if (step === 'reloaded') {
            check(data.counts.definitions === 2 && data.counts.affected === 42, 'Reload did not recompute the comparison');
            step = 'done'; signal('done');
        }
    } catch (error) { signal('error', String(error)); }
});</script></body>`);
    await clicked;
    const deadline = Date.now() + 10_000;
    while (true) {
        const editor = vscode.window.activeTextEditor;
        if (editor?.document.uri.toString() === consumer.toString() && editor.document.getText(editor.selection) === "'api:price'") {
            assert.equal(editor.selection.start.line, 1);
            assert.equal(editor.selection.start.character, 'local p = "🚗"  TriggerServerEvent('.length);
            break;
        }
        if (Date.now() > deadline) { throw new Error('Clicking the finding did not select the current consumer event literal.'); }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    await fs.appendFile(consumer.fsPath, '\n-- Saved since inspection\n');
    const stale = nextSignal(panel, 'stale');
    await panel.webview.postMessage({ type: 'testStale' });
    await stale;
    await fs.writeFile(eventFile, savedEvent);
    const reloaded = nextSignal(panel, 'done');
    await panel.webview.postMessage({ type: 'testReload' });
    await reloaded;
}

export async function runResourceApiHostTests(): Promise<void> {
    const workspace = vscode.workspace.workspaceFolders![0].uri;
    const dir = await fs.mkdtemp(path.join(workspace.fsPath, 'qbx-api-host-'));
    const repo = path.join(dir, 'nested repository');
    const producer = path.join(repo, '[local]', 'api_core');
    const consumer = path.join(dir, 'other repo', 'api_consumer');
    const client = vscode.Uri.file(path.join(consumer, 'client.lua'));
    const oldFile = path.join(producer, 'scripts', '-[ old ] é.lua');
    const eventFile = path.join(producer, 'scripts', 'renamed event.lua');
    const oldEvent = "RegisterNetEvent('api:price', function(value) return value end)\n"
        + "RegisterNetEvent('api:review', function(x, y) return x - y end)\n";
    const git = async (directory: string, ...args: string[]) => (await exec('git',
        ['--literal-pathspecs', '-C', directory, '-c', 'user.name=Qbox Test', '-c', 'user.email=test@example.invalid',
            '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + path.join(dir, 'empty-hooks'), ...args],
        { windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(dir, 'empty-config') } })).stdout.trim();
    let index: ResourceIndex | undefined, panel: vscode.WebviewPanel | undefined;
    try {
        await fs.mkdir(path.join(producer, 'scripts'), { recursive: true });
        await fs.mkdir(path.join(producer, 'child'), { recursive: true });
        await fs.mkdir(consumer, { recursive: true });
        await fs.writeFile(path.join(producer, 'fxmanifest.lua'), "server_scripts {'scripts/*.lua'}\n");
        await fs.writeFile(oldFile, "exports('OldApi', function() return true end)\n");
        await fs.writeFile(path.join(producer, 'scripts', 'events.lua'), oldEvent);
        await fs.writeFile(path.join(producer, 'child', 'fxmanifest.lua'), "server_script 'other.lua'\n");
        await fs.writeFile(path.join(producer, 'child', 'other.lua'), "exports('NestedOnly', function() end)\n");
        await fs.writeFile(path.join(consumer, 'fxmanifest.lua'), "server_script 'server.lua'\nclient_script 'client.lua'\n");
        await fs.writeFile(client.fsPath, "\uFEFF-- consumer\r\nlocal p = \"🚗\"  TriggerServerEvent('api:price', 5)\r\nTriggerServerEvent('api:review', 1, 2)\r\n");
        await fs.writeFile(path.join(consumer, 'server.lua'), "exports.api_core:OldApi()\n".repeat(42));
        await git(dir, 'init', '-q');
        await git(dir, 'add', '--', '.');
        await git(dir, 'commit', '-qm', 'Outer repository');
        await git(repo, 'init', '-q');
        assert.equal((await readResourceApiHead(producer)).head, undefined, 'nested unborn repository is independent');
        await git(repo, 'add', '--', '.');
        await git(repo, 'commit', '-qm', 'Producer baseline');
        await git(consumer, 'init', '-q');
        await git(consumer, 'add', '--', '.');
        await git(consumer, 'commit', '-qm', 'Consumer snapshot');
        const baseline = await readResourceApiHead(producer);
        assert.equal(baseline.head, await git(repo, 'rev-parse', 'HEAD'));
        assert.notEqual(baseline.head, await git(dir, 'rev-parse', 'HEAD'));
        assert.deepEqual(baseline.snapshot.scripts.map(file => file.path), ['scripts/-[ old ] é.lua', 'scripts/events.lua']);
        await git(producer, 'mv', '--', 'scripts/events.lua', 'scripts/renamed event.lua');
        await fs.writeFile(eventFile, "exports('StagedOnly', function() end)\n");
        await git(producer, 'add', '--', 'scripts/renamed event.lua');
        await fs.writeFile(eventFile, "RegisterNetEvent('api:price', function(value, tax) return value + tax end)\n"
            + "RegisterNetEvent('api:review', function(y, x) return x - y end)\n");
        await fs.unlink(oldFile);
        await fs.writeFile(path.join(producer, 'scripts', 'fresh.lua'), "exports('NewApi', function() return true end)\n");
        const indexPath = path.join(repo, '.git', 'index'), gitIndex = await fs.readFile(indexPath);
        const ignoreFilters = path.join(repo, '.git', 'info', 'attributes');
        await fs.writeFile(ignoreFilters, '*.lua filter=api_host_test\n');
        await git(repo, 'config', 'filter.api_host_test.required', 'true');
        await git(repo, 'config', 'filter.api_host_test.clean', 'missing-api-host-filter');
        await git(repo, 'config', 'filter.api_host_test.smudge', 'missing-api-host-filter');

        const producerUri = vscode.Uri.file(producer);
        index = new ResourceIndex([vscode.Uri.file(dir)]);
        await index.ready;
        const resource = await index.resolve(producerUri);
        assert.ok(resource);
        panel = vscode.window.createWebviewPanel('qbxLua.resourceApiTest', 'Resource API check test', vscode.ViewColumn.Beside, { retainContextWhenHidden: true });
        await showResourceApiChanges(index, resource, panel);
        await exerciseReport(panel, client, eventFile, oldEvent);
        assert.deepEqual(await fs.readFile(indexPath), gitIndex, 'report kept the Git index intact');
        assert.equal(await git(repo, 'rev-parse', 'HEAD'), baseline.head);

        await vscode.commands.executeCommand('qbxLua.checkResourceApiChanges', vscode.Uri.file(eventFile));
        await vscode.window.tabGroups.close(await openedTabs('command resolves an explicit Lua URI to its producer', tab =>
            tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('qbxLua.resourceApiChanges')
            && tab.label.includes('api_core')));

        await fs.unlink(ignoreFilters);
        const oversize = path.join(producer, 'scripts', 'oversize.lua');
        await fs.writeFile(oversize, Buffer.alloc(RESOURCE_LUA_LIMITS.fileBytes + 1, 32));
        await git(producer, 'add', '--', 'scripts/oversize.lua');
        await git(producer, 'commit', '-qm', 'Oversized Lua baseline');
        const oversized = await readResourceApiHead(producer);
        assert.ok(oversized.snapshot.notes.some(note => note.includes('1 MiB')));
        assert.ok(oversized.snapshot.scripts.every(script => script.path !== 'scripts/oversize.lua'));
    } finally {
        panel?.dispose();
        index?.dispose();
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
            tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === client.toString());
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
