import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { MAX_ASSET_DIFF_BYTES } from '../../src/assetDiffFormat';
import { showGitAssetComparison } from '../../src/assetGitDiff';
import { readGitAssetFiles } from '../../src/assetGitFiles';
import { writeGxt2 } from '../../src/gxt2Format';

const exec = promisify(execFile);

/** Drive the real webview, then reload after the host has removed the working file. */
async function exerciseView(panel: vscode.WebviewPanel, uri: vscode.Uri, removeWorkingFile: () => Promise<void>): Promise<void> {
    await showGitAssetComparison(uri, panel);
    await removeWorkingFile();
    const html = panel.webview.html;
    const nonce = /<script nonce="([a-f0-9]+)">/.exec(html)?.[1];
    assert.ok(nonce);
    const result = new Promise<string>(resolve => {
        const timer = setTimeout(() => { listen.dispose(); resolve('Timed out waiting for the Git diff webview'); }, 20_000);
        const listen = panel.webview.onDidReceiveMessage(data => {
            if (data.type === 'testResult') { clearTimeout(timer); listen.dispose(); resolve(data.result); }
        });
    });
    panel.webview.html = html.replace('</body>', `<script nonce="${nonce}">
let reloaded = false, reloading = false;
const check = (condition, msg) => { if (!condition) throw new Error(msg); };
window.addEventListener('message', event => {
    if (event.data.type === 'loading') { reloading = reloaded; return; }
    // The first comparison can arrive twice: once when published, once in answer to 'ready'.
    if (reloaded && !reloading) return;
    try {
        check(event.data.type === 'diff', el('summary').textContent);
        if (reloaded) {
            check(el('revision').textContent.includes('Deleted'), 'Missing deleted status');
            check(el('totals').textContent.includes('1 removed'), 'Missing removal count');
            bridge.postMessage({type:'testResult',result:'ok'});
            return;
        }
        check(el('revision').textContent.includes('Modified') && el('revision').title === event.data.head, 'Missing status or revision');
        check(el('file').textContent === event.data.file, 'Missing repository path');
        check(el('totals').textContent.includes('55 added') && el('totals').textContent.includes('1 changed'), 'Wrong totals');
        check(el('rows').children.length === 50 && !el('next').disabled, 'Missing pagination');
        el('next').click(); check(el('rows').children.length === 6 && el('next').disabled, 'Wrong second page');
        el('filter').value = 'changed'; el('filter').dispatchEvent(new Event('change'));
        const values = [...el('rows').firstElementChild.cells].map(cell => cell.textContent);
        check(values[2].includes('Original') && values[3].includes('<b>Saved</b>'), 'Wrong before/after values');
        check(!el('rows').querySelector('b'), 'File text must render literally');
        el('search').value = 'absent phrase'; el('search').dispatchEvent(new Event('input'));
        check(!el('empty').hidden && el('table').hidden, 'Empty search results');
        el('search').value = 'ORIGINAL'; el('search').dispatchEvent(new Event('input'));
        check(el('rows').children.length === 1, 'Search by before value');
        reloaded = true; el('reload').click();
    } catch (error) { bridge.postMessage({type:'testResult',result:String(error)}); }
});</script></body>`);
    assert.equal(await result, 'ok');
}

export async function runAssetGitDiffHostTests(): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-asset-git-'));
    const repo = path.join(root, 'nested repository');
    const dir = path.join(repo, 'translations');
    const name = '-[one] $ café.gxt2';
    const file = path.join(dir, name);
    const uri = vscode.Uri.file(file);
    const original = writeGxt2(new Map([[0xfffeabcd, 'Original\r\nÅ']]));
    const staged = writeGxt2(new Map([[0xfffeabcd, 'Staged']]));
    const records = new Map<number, string>([[0xfffeabcd, '<b>Saved</b>']]);
    for (let i = 0; i < 55; i++) { records.set(i, 'Added ' + i); }
    const saved = writeGxt2(records);
    const git = async (directory: string, ...args: string[]) => (await exec('git',
        ['--literal-pathspecs', '-C', directory, '-c', 'user.name=Qbox Test', '-c', 'user.email=test@example.invalid',
            '-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + path.join(root, 'empty-hooks'), ...args],
        { windowsHide: true, env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'empty-config') } })).stdout.trim();
    const tabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
        tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('qbxLua.assetGitDiff'));
    const command = 'qbxLua.compareAssetWithHead';
    try {
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(file, original);
        await assert.rejects(readGitAssetFiles(file), /git repository|working tree/i);
        await git(root, 'init', '--quiet');
        await git(root, 'add', '--', '.');
        await git(root, 'commit', '-qm', 'Outer repository');
        const outerHead = await git(root, 'rev-parse', 'HEAD');
        await git(repo, 'init', '--quiet');
        const unborn = await readGitAssetFiles(file);
        assert.equal(unborn.status, 'Added');
        assert.equal(unborn.head, undefined);
        assert.equal(unborn.before, undefined);
        assert.deepEqual(unborn.after, original);
        await git(repo, 'add', '--', '.');
        await git(repo, 'commit', '-qm', 'Asset baseline');
        const head = await git(repo, 'rev-parse', 'HEAD');
        assert.notEqual(head, outerHead);
        assert.equal((await readGitAssetFiles(file)).status, 'Unchanged');
        const newPath = path.join(repo, 'new.gxt2');
        await fs.writeFile(newPath, saved);
        const added = await readGitAssetFiles(newPath);
        assert.equal(added.head, head);
        assert.equal(added.status, 'Added');
        assert.equal(added.before, undefined);
        assert.deepEqual(added.after, saved);
        await fs.truncate(newPath, MAX_ASSET_DIFF_BYTES + 1);
        await assert.rejects(readGitAssetFiles(newPath), /saved file exceeds/i);
        await fs.unlink(newPath);
        await assert.rejects(readGitAssetFiles(newPath), /missing from both HEAD and the working tree/);

        await fs.writeFile(file, staged);
        await git(repo, 'add', '--', 'translations/' + name);
        await fs.writeFile(file, saved);
        const indexPath = path.join(repo, '.git', 'index');
        const index = await fs.readFile(indexPath);
        assert.deepEqual(await readGitAssetFiles(file), {
            relativePath: 'translations/' + name, head, status: 'Modified', before: original, after: saved,
        });
        await vscode.commands.executeCommand('vscode.open', uri);
        await vscode.commands.executeCommand(command);
        assert.ok(tabs().some(tab => tab.label.includes(name)), 'palette uses the active custom editor');
        await vscode.window.tabGroups.close(tabs());
        await vscode.commands.executeCommand(command, uri);
        assert.ok(tabs().some(tab => tab.label.includes(name)), 'Explorer file argument');
        await vscode.window.tabGroups.close(tabs());

        const panel = vscode.window.createWebviewPanel('qbxLua.assetGitDiffTest', 'Git asset comparison test', vscode.ViewColumn.One);
        try {
            await exerciseView(panel, uri, async () => { await fs.unlink(file); await fs.rmdir(dir); });
        } finally { panel.dispose(); }
        assert.deepEqual(await readGitAssetFiles(file), {
            relativePath: 'translations/' + name, head, status: 'Deleted', before: original, after: undefined,
        });
        await vscode.commands.executeCommand(command, { resourceUri: uri });
        assert.ok(tabs().some(tab => tab.label.includes(name)), 'SCM resource argument with a deleted parent directory');
        assert.deepEqual(await fs.readFile(indexPath), index, 'comparison leaves the Git index intact');
        assert.equal(await git(repo, 'rev-parse', 'HEAD'), head);
    } finally {
        const opened = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
            tabs().includes(tab) || tab.input instanceof vscode.TabInputCustom && tab.input.uri.toString() === uri.toString());
        if (opened.length) { await vscode.window.tabGroups.close(opened); }
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
