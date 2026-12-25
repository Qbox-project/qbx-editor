import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { runConvarExplorer } from '../../src/convarExplorer';
import { ResourceIndex } from '../../src/resources';

export async function runConvarHostTests(): Promise<void> {
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri;
    assert.ok(workspace);
    const root = await fs.mkdtemp(path.join(workspace.fsPath, 'convar-test-'));
    const resource = path.join(root, 'resources', 'garage'), other = path.join(root, 'staging');
    const staged = path.join(other, 'server.cfg'), current = path.join(other, '[current]', 'Server.CFG');
    const vendored = path.join(root, 'vendor', 'server.cfg');
    const entry = vscode.Uri.file(path.join(root, 'server.cfg')), include = path.join(root, 'cfg', 'details.cfg');
    const lua = vscode.Uri.file(path.join(resource, 'client.lua'));
    let index: ResourceIndex | undefined;
    try {
        await Promise.all([fs.mkdir(resource, { recursive: true }), fs.mkdir(path.dirname(current), { recursive: true }),
            fs.mkdir(path.dirname(vendored)), fs.mkdir(path.dirname(include))]);
        await Promise.all([
            fs.writeFile(entry.fsPath, 'set garage:limit 1\r\nexec cfg/details.cfg\r\nset sv_tebexSecret private-cfg\r\n'),
            fs.writeFile(staged, 'setr garage:limit 8'), fs.writeFile(vendored, 'set garage:limit 999'),
            fs.writeFile(include, 'set garage:limit 2'), fs.writeFile(path.join(resource, 'fxmanifest.lua'), "client_script 'client.lua'"),
            fs.writeFile(lua.fsPath, "\uFEFF-- 🚗\r\nlocal limit = GetConvarInt('garage:limit', 12)\r\nGetConvar('sv_tebexSecret', 'private-lua')"),
        ]);
        index = new ResourceIndex([vscode.Uri.file(root)]);
        await index.ready;
        const editor = await vscode.window.showTextDocument(lua);
        const pos = editor.document.positionAt(editor.document.getText().indexOf('ConvarInt'));
        editor.selection = new vscode.Selection(pos, pos);
        let step = 0;
        await runConvarExplorer(index, lua, async (items, options) => {
            step++;
            assert.doesNotMatch(JSON.stringify(items), /private-(cfg|lua)/);
            switch (step) {
                case 1:
                    assert.match(options.title!, /Choose the entry config/);
                    assert.ok(items.some(item => item.uri && !path.relative(item.uri.fsPath, staged)));
                    assert.ok(items.every(item => !item.uri || path.relative(item.uri.fsPath, vendored)));
                    return items.find(item => item.uri && !path.relative(item.uri.fsPath, entry.fsPath))!;
                case 2:
                    assert.match(options.title!, /garage:limit · Client read/);
                    assert.ok(items.some(item => item.description === 'garage · client' && item.label.includes('fallback 12') && item.detail?.endsWith('client.lua:2')));
                    assert.ok(items.some(item => item.description === 'overridden' && item.detail?.endsWith('server.cfg:1')));
                    assert.ok(items.some(item => item.description === 'last declaration' && item.label.includes('"2"')));
                    await fs.writeFile(include, '# changed\r\nsetr garage:limit 6');
                    return items.find(item => item.action === 'refresh')!;
                case 3:
                    assert.match(options.title!, /Replication requested/);
                    assert.doesNotMatch(options.title!, /Client read/);
                    assert.ok(items.some(item => item.label.includes('"6"') && item.detail?.endsWith('details.cfg:2')));
                    return items.find(item => item.action === 'back')!;
                case 4: return items.find(item => item.key === 'sv_tebexsecret')!;
                case 5:
                    assert.equal(items.filter(item => item.label.includes('[redacted]')).length, 2);
                    return items.find(item => item.action === 'back')!;
                case 6: return items.find(item => item.key === 'garage:limit')!;
                case 7: return items.find(item => item.detail?.endsWith('details.cfg:2'))!;
                default: throw new Error('Unexpected explorer step');
            }
        });
        assert.equal(step, 7);
        const selected = vscode.window.activeTextEditor!;
        assert.equal(selected.document.uri.fsPath, include);
        assert.equal(selected.selection.start.line, 1);
        assert.equal(selected.document.getText(selected.selection), 'garage:limit');

        step = 0;
        await runConvarExplorer(index, entry, async (items, options) => {
            step++;
            switch (step) {
                case 1:
                    assert.match(options.title!, /^Convar Explorer/);
                    return items.find(item => item.key === 'garage:limit');
                case 2:
                    assert.match(options.title!, /garage:limit/);
                    await fs.rename(staged, current);
                    return items.find(item => item.action === 'config');
                case 3: {
                    assert.match(options.title!, /Choose the entry config/);
                    assert.ok(items.every(item => !item.uri || path.relative(item.uri.fsPath, staged)), 'Discard the old filename');
                    const target = items.find(item => item.uri && !path.relative(item.uri.fsPath, current));
                    assert.ok(target, 'Missing staging config from candidates: ' + items.map(item => item.label).join(', '));
                    return target;
                }
                case 4:
                    assert.match(options.title!, /staging[/\\]\[current\][/\\]Server\.CFG/);
                    assert.ok(items.some(item => item.label.includes('"8"')));
                    assert.ok(items.every(item => !item.detail?.endsWith('details.cfg:2')));
                    return items.find(item => item.detail?.endsWith('client.lua:2'));
                default: throw new Error('Unexpected config switch');
            }
        });
        assert.equal(step, 4);
        const reader = vscode.window.activeTextEditor!;
        assert.equal(reader.document.uri.fsPath, lua.fsPath);
        assert.equal(reader.document.getText(reader.selection), "'garage:limit'");

        // Drive the contributed command with VS Code's actual Quick Pick. Explicit entry avoids
        // ambiguity across fixture workspaces. Start on a convar name in the config command.
        const command = 'qbxLua.openConvarExplorer';
        assert.ok((await vscode.commands.getCommands(true)).includes(command));
        const cfgEditor = await vscode.window.showTextDocument(entry);
        const secret = new vscode.Position(2, 8);
        cfgEditor.selection = new vscode.Selection(secret, secret);
        const commandDone = vscode.commands.executeCommand(command, entry);
        const until = Date.now() + 10_000;
        while (cfgEditor.document.getText(cfgEditor.selection) !== 'sv_tebexSecret' && Date.now() < until) {
            await new Promise(resolve => setTimeout(resolve, 100));
            await vscode.commands.executeCommand('workbench.action.acceptSelectedQuickOpenItem');
        }
        await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
        await commandDone;
        assert.equal(cfgEditor.document.getText(cfgEditor.selection), 'sv_tebexSecret', 'Registered command selects the cfg declaration');
    } finally {
        index?.dispose();
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
            tab.input instanceof vscode.TabInputText && tab.input.uri.fsPath.startsWith(root + path.sep));
        if (tabs.length) { await vscode.window.tabGroups.close(tabs, true); }
        await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}
