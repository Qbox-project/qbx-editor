import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { ResourceTesting, resourceTestDeclarations } from '../../src/resourceTesting';
import { resolveResourceTestLua, runResourceTestCase } from '../../src/resourceTestingRunner';
import { ResourceIndex } from '../../src/resources';

interface Outcome { label: string; state: string; message?: vscode.TestMessage }

async function exerciseRun(testing: ResourceTesting, include?: vscode.TestItem[], exclude?: vscode.TestItem[],
    cancelAfterMs?: number): Promise<Outcome[]> {
    const request = new vscode.TestRunRequest(include, exclude);
    const real = testing.controller.createTestRun(request);
    const cancellation = new vscode.CancellationTokenSource();
    const results: Outcome[] = [];
    let ended = false;
    const run: vscode.TestRun = {
        ...real, token: real.token,
        enqueued: item => real.enqueued(item),
        started: item => real.started(item),
        appendOutput: (output, location, item) => real.appendOutput(output, location, item),
        passed: item => { results.push({ label: item.label, state: 'passed' }); real.passed(item); },
        skipped: item => { results.push({ label: item.label, state: 'skipped' }); real.skipped(item); },
        failed: (item, message) => {
            assert.ok(message instanceof vscode.TestMessage);
            results.push({ label: item.label, state: 'failed', message }); real.failed(item, message);
        },
        errored: (item, message) => {
            assert.ok(message instanceof vscode.TestMessage);
            results.push({ label: item.label, state: 'errored', message }); real.errored(item, message);
        },
        end: () => { real.end(); ended = true; },
    };
    const timer = cancelAfterMs === undefined ? undefined : setTimeout(() => cancellation.cancel(), cancelAfterMs);
    try { await testing.run(request, cancellation.token, run); }
    finally { clearTimeout(timer); cancellation.dispose(); if (!ended) { real.end(); } }
    assert.ok(ended);
    return results;
}

function child(parent: vscode.TestItemCollection, label: string): vscode.TestItem {
    const item = [...parent].map(([, item]) => item).find(item => item.label === label);
    assert.ok(item, `Missing ${label}`);
    return item;
}

export async function runResourceTestingHostTests(): Promise<void> {
    const workspace = vscode.workspace.workspaceFolders![0].uri;
    const temp = await fs.mkdtemp(path.join(workspace.fsPath, 'qbx-test-host-'));
    const root = path.join(temp, '[local]', 'garage'), nested = path.join(root, 'nested');
    const cases = path.join(root, 'spec', 'garage_test.lua');
    const source = path.join(root, 'garage logic.lua');
    const extension = vscode.extensions.getExtension('qbox.qbx-lua')!;
    const runner = path.join(extension.extensionPath, 'runtime/resource-tests/runner.lua');
    const config = vscode.workspace.getConfiguration('qbxLua.testing');
    const savedLua = config.inspect<string>('luaPath')?.globalValue;
    let changedConfig = false;
    let index: ResourceIndex | undefined, testing: ResourceTesting | undefined;
    try {
        await fs.mkdir(nested, { recursive: true });
        await fs.mkdir(path.dirname(cases));
        await fs.writeFile(path.join(root, 'fxmanifest.lua'), "fx_version 'cerulean'");
        await fs.writeFile(path.join(nested, '__resource.lua'), '');
        await fs.writeFile(source, 'local function store()\n    local stored = true\n    assert(not stored, "already stored")\nend\nreturn store\n');
        await fs.writeFile(cases, [
            '-- test("comment", function(t) end)',
            'local example = [[test("string", function(t) end)]]',
            '  test("player", function(t)',
            '    t.player(7, {name="Kai"})',
            '    t.equal(GetPlayerName(7), "Kai")',
            '  end)',
            'test("storage", function(t)',
            '    local store = t.load("garage logic.lua")',
            '    store()',
            'end)',
        ].join('\r\n'));
        const slow = path.join(root, 'slow_test.lua');
        await fs.writeFile(slow, "test('loop', function() while true do end end)");
        await fs.writeFile(path.join(nested, 'nested_test.lua'), "test('nested case', function() end)");
        await fs.writeFile(path.join(temp, 'orphan_test.lua'), "test('outside a manifest', function() end)");
        assert.deepEqual(resourceTestDeclarations("other.test('x', function() end)\n--[=[ test('y', function() end) ]=]\ntest('O\\'Brien', function(t) end)"),
            [{ name: "O'Brien", line: 2, column: 0 }]);
        assert.throws(() => resourceTestDeclarations("test('a', function() end) test('b', function() end)"), /own line/);

        index = new ResourceIndex([vscode.Uri.file(temp)]);
        const controller = vscode.tests.createTestController('qbxLua.hostResourceTests', 'Qbox host resource tests');
        testing = new ResourceTesting(controller, index, runner);
        await testing.refresh();
        const garage = child(controller.items, 'garage'), sub = child(controller.items, 'nested');
        assert.equal(controller.items.size, 2);
        assert.equal(garage.children.size, 2);
        assert.equal(child(sub.children, 'nested_test.lua').children.size, 1);
        const file = child(garage.children, 'spec/garage_test.lua'), slowFile = child(garage.children, 'slow_test.lua');
        const player = child(file.children, 'player'), storage = child(file.children, 'storage');
        assert.equal(file.children.size, 2);
        assert.deepEqual([player.range?.start.line, player.range?.start.character], [2, 2]);
        await vscode.commands.executeCommand('qbxLua.openResourceTests');

        if (!vscode.workspace.isTrusted) {
            const result = await exerciseRun(testing, [player]);
            assert.equal(result[0]?.state, 'errored');
            assert.match(String(result[0]?.message?.message), /Trust this workspace/);
            return;
        }
        await config.update('luaPath', path.join(temp, 'absent-lua'), vscode.ConfigurationTarget.Global);
        changedConfig = true;
        const unavailable = await exerciseRun(testing, [file, player], [storage]);
        assert.deepEqual(unavailable.map(result => [result.label, result.state]), [['player', 'errored']]);
        assert.match(String(unavailable[0].message?.message), /Lua 5\.4.*qbxLua\.testing\.luaPath/);
        const all = await exerciseRun(testing, undefined, [garage]);
        assert.deepEqual(all.map(result => result.label), ['nested case']);
        assert.deepEqual(await exerciseRun(testing, [player], [garage]), []);

        const signal = new AbortController().signal;
        let lua: string;
        try { lua = await resolveResourceTestLua(process.env.QBX_TEST_LUA_PATH ?? '', root, signal); }
        catch (error) {
            if (process.env.QBX_TEST_LUA_PATH) { throw error; }
            console.log('  Lua 5.4 unavailable on PATH. Set QBX_TEST_LUA_PATH to exercise the real interpreter in this host suite.');
            return;
        }
        const command = path.basename(lua).replace(/\.exe$/i, '');
        if (['lua5.4', 'lua54', 'lua'].includes(command)) {
            const previousPath = process.env.PATH;
            try {
                process.env.PATH = path.dirname(lua);
                assert.equal(path.dirname(await resolveResourceTestLua('', root, signal)), path.dirname(path.normalize(lua)));
                assert.equal(await resolveResourceTestLua(command, root, signal), path.normalize(lua));
            } finally {
                if (previousPath === undefined) { delete process.env.PATH; } else { process.env.PATH = previousPath; }
            }
        }
        await config.update('luaPath', lua, vscode.ConfigurationTarget.Global);
        const pass = await exerciseRun(testing, [garage], [storage, slowFile]);
        assert.deepEqual(pass, [{ label: 'player', state: 'passed' }]);
        const failure = await exerciseRun(testing, [storage]);
        assert.equal(failure[0]?.state, 'failed');
        assert.match(String(failure[0].message?.message), /already stored/);
        const location = failure[0].message?.location;
        assert.equal(location?.uri.fsPath, source);
        assert.equal(location?.range.start.line, 2, 'the assertion line in the loaded script');
        const editor = await vscode.window.showTextDocument(location!.uri, { selection: location!.range, preview: true });
        assert.match(editor.document.lineAt(editor.selection.start).text, /assert\(not stored/);
        await assert.rejects(runResourceTestCase(lua, runner, root, slow, 1, signal, 150), /timed out/);
        const cancelled = await exerciseRun(testing, [slowFile, player], undefined, 250);
        assert.deepEqual(cancelled, [{ label: 'loop', state: 'skipped' }, { label: 'player', state: 'skipped' }]);

        await fs.writeFile(cases, "test('renamed', function() end)");
        await fs.unlink(slow);
        await testing.refresh();
        assert.equal(garage.children.size, 1);
        assert.equal(file.children.size, 1);
        assert.ok(child(file.children, 'renamed'));
    } finally {
        if (changedConfig) { await config.update('luaPath', savedLua, vscode.ConfigurationTarget.Global); }
        testing?.dispose(); index?.dispose();
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
            tab.input instanceof vscode.TabInputText && tab.input.uri.fsPath === source);
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        await fs.rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
