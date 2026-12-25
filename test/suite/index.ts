import * as assert from 'node:assert/strict';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { runResourceTests } from './resources';
import { runResourceControlTests } from './resourceControls';
import { runReferenceBrowserTests } from './referenceBrowser';
import { runSnippetTests } from './snippets';
import { runResourceWizardTests } from './resourceWizard';
import { runResourceDetailsTests } from './resourceDetails';
import { runRuntimeToolsTests } from './runtimeTools';
import { runNuiToolsTests } from './nuiTools';
import { runLuaUtilitiesTests } from './luaUtilities';
import { runAssistantToolsTests } from './assistantTools';
import { runAssetHostTests } from './assetsHost';
import { runMapManifestHostTest, runViewerHostTests, runYmtHostTest } from './viewersHost';
import { runAudioHostTests } from './audioHost';
import { runAwcHostTests } from './awcHost';
import { runAssetDefinitionHostTests } from './assetDefinitionHost';
import { runAssetDefinitionIndexTests } from './assetDefinitionIndex';
import { runAssetGitDiffHostTests } from './assetGitDiffHost';
import { runAssetEditionHostTests } from './assetEditionHost';
import { runProfilerHostTests } from './profilerHost';
import { runSoundTraceHostTests } from './soundTraceHost';
import { runNuiScenarioHostTests } from './nuiScenarioHost';
import { runSqlQueryHostTests } from './sqlQueryHost';
import { runConvarHostTests } from './convarHost';
import { runEntityInspectorHostTests } from './entityInspectorHost';
import { runResourceTestingHostTests } from './resourceTestingHost';
import { runResourceApiHostTests } from './resourceApiHost';
import { runPlacementCaptureHostTests } from './placementCaptureHost';
import { runStateBagHostTests } from './stateBagHost';
import { runAssetCiHostTests } from './assetCiHost';
import { runGxt2HostTests } from './gxt2Host';
import { runPathHostTests } from './pathHost';
import { runYptHostTests } from './yptHost';
import { runSettingsSchemaTests } from './settingsSchema';
import { runHoverLevelTests } from './hoverLevels';
import { runSqlHighlightingTests } from './sqlHighlighting';
import { runEditorToolTests } from './editorTools';

import { runTests, type Test } from './runner';

function workspaceFile(relative: string): vscode.Uri {
    const folder = vscode.workspace.workspaceFolders?.[0];
    assert.ok(folder, 'the fixture workspace should be open');
    return vscode.Uri.file(path.join(folder.uri.fsPath, relative));
}

function positionOf(document: vscode.TextDocument, needle: string, delta: number): vscode.Position {
    const offset = document.getText().indexOf(needle);
    assert.ok(offset >= 0, `${needle} not found`);
    return document.positionAt(offset + delta);
}

async function waitFor<T>(what: string, probe: () => Promise<T | undefined> | T | undefined, timeoutMs = 20000): Promise<T> {
    const started = Date.now();
    for (;;) {
        const value = await probe();
        if (value !== undefined) {
            return value;
        }
        if (Date.now() - started > timeoutMs) {
            throw new Error(`timed out waiting for ${what}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
}

function hoverText(hovers: vscode.Hover[]): string {
    return hovers
        .flatMap((hover) => hover.contents)
        .map((content) => (typeof content === 'string' ? content : content.value))
        .join('\n');
}

/** The suites that need no editor run under `node --test`; see `test/unit.ts`. */
const tests: Test[] = [
    ['resource discovery follows folders and manifest lifecycle', runResourceTests],
    ['resource connection storage and Explorer integration', runResourceControlTests],
    ['reference browser search, actions and editor integration', runReferenceBrowserTests],
    ['snippet browser storage, actions and editor integration', runSnippetTests],
    ['resource wizard templates, creation and cancellation', runResourceWizardTests],
    ['resource details snapshots, navigation and editor integration', runResourceDetailsTests],
    ['runtime logs and workspace health editor integration', runRuntimeToolsTests],
    ['Development tools: FiveM profiler capture and comparison', runProfilerHostTests],
    ['FiveM developer tools: check SQL queries against workspace schemas', runSqlQueryHostTests],
    ['FiveM developer tools: explore convar assignments and Lua reads', runConvarHostTests],
    ['FiveM developer tools: inspect OneSync observations from selected clients', runEntityInspectorHostTests],
    ['FiveM developer tools: discover and run resource Lua tests', runResourceTestingHostTests],
    ['FiveM workspace tools: compare resource APIs and open affected calls', runResourceApiHostTests],
    ['FiveM workspace tools: preview and insert in-game placements', runPlacementCaptureHostTests],
    ['FiveM workspace tools: navigate state bag readers and writers', runStateBagHostTests],
    ['FiveM workspace tools: install and run the pull request asset check', runAssetCiHostTests],
    ['NUI presets, resource lifecycle and real editor preview', runNuiToolsTests],
    ['Development tools: portable NUI scenario recording and replay', runNuiScenarioHostTests],
    ['Lua utility calculations, conversion and editor insertion', runLuaUtilitiesTests],
    ['Structured assistant tools and editor API', () => runAssistantToolsTests({ packaged: false })],
    ['Asset browser resource lifecycle and real editor rendering', runAssetHostTests],
    ['Development tools: Enhanced and Legacy streamed assets', runAssetEditionHostTests],
    ['Map and model viewers in real editor tabs', runViewerHostTests],
    ['YMT viewer file associations, XML preview and editing', runYmtHostTest],
    ['Map manifest viewer file associations, tables and refresh', runMapManifestHostTest],
    ['FiveM audio editor document lifecycle and file associations', runAudioHostTests],
    ['Development tools: trace a Lua sound event to its wave stream', runSoundTraceHostTests],
    ['Game assets: wave bank preview, edits and DAT54 selection', runAwcHostTests],
    ['Game assets: resolve Lua literals across resources', runAssetDefinitionIndexTests],
    ['Game assets: go to the matching binary asset entry', runAssetDefinitionHostTests],
    ['Game assets: compare saved assets with Git HEAD', runAssetGitDiffHostTests],
    ['Game assets: text dictionary translations and editing', runGxt2HostTests],
    ['Game assets: navigation mesh and road overlays', runPathHostTests],
    ['Game assets: particle dictionaries and playback snippets', runYptHostTests],
    ['settings.json suggests and checks the rules of the running server', runSettingsSchemaTests],
    ['hover levels follow the buttons, the default level and the remembered one', runHoverLevelTests],
    ['SQL highlighting of database calls, marked strings and query functions', runSqlHighlightingTests],
    ['palette and menus, the tool list, MCP setup, restored tabs, reports and server.cfg', runEditorToolTests],
    [
        'activates and answers status requests',
        async () => {
            const extension = vscode.extensions.getExtension('qbox.qbx-lua');
            assert.ok(extension, 'extension should be installed in the test host');
            await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua')).then((doc) => vscode.window.showTextDocument(doc));
            await waitFor('activation', () => (extension.isActive ? true : undefined));
            const commands = await vscode.commands.getCommands(true);
            for (const command of ['qbxLua.restartServer', 'qbxLua.reindex', 'qbxLua.showStatus', 'qbxLua.showOutput', 'qbxLua.showSnippets', 'qbxLua.openReference']) {
                assert.ok(commands.includes(command), `${command} should be registered`);
            }
        },
    ],
    [
        'problems are reported for files that were never opened',
        async () => {
            const uri = workspaceFile('myresource/server/main.lua');
            const diagnostics = await waitFor('workspace diagnostics', () => {
                const found = vscode.languages.getDiagnostics(uri).filter((d) => d.source === 'qbx-lint');
                return found.length > 0 ? found : undefined;
            });
            assert.equal(diagnostics[0].severity, vscode.DiagnosticSeverity.Warning);
        },
    ],
    [
        'workspace.ignoreDir clears and restores diagnostics without a restart',
        async () => {
            const uri = workspaceFile('myresource/server/main.lua');
            const reported = () => vscode.languages.getDiagnostics(uri).some((d) => d.source === 'qbx-lint');
            const config = vscode.workspace.getConfiguration('qbxLua');
            const key = 'workspace.ignoreDir';
            const previous = config.inspect<string[]>(key)?.globalValue;
            assert.deepEqual(config.get(key), []);
            await waitFor('initial diagnostics', () => reported() || undefined);
            try {
                await config.update(key, ['myresource/server/*.lua'], vscode.ConfigurationTarget.Global);
                await waitFor('ignored diagnostics to clear', () => !reported() || undefined);
            } finally {
                await config.update(key, previous, vscode.ConfigurationTarget.Global);
            }
            await waitFor('diagnostics to return', () => reported() || undefined);
        },
    ],
    [
        'hover shows documentation from another resource',
        async () => {
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const position = positionOf(document, 'MyLib.round(1.2345', 8);
            const text = await waitFor('hover', async () => {
                const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', document.uri, position);
                const value = hoverText(hovers ?? []);
                return value.includes('MyLib.round') ? value : undefined;
            });
            assert.match(text, /function MyLib\.round\(value: number, decimals\?: integer\): number/);
            assert.match(text, /Rounds a number/);
        },
    ],
    [
        'hovers render the HTML that doc comments write, as the LuaLS client has them do',
        async () => {
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const position = positionOf(document, 'MyLib.round(1.2345', 8);
            const hovers = await waitFor('hover', async () => {
                const result = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', document.uri, position);
                return hoverText(result ?? []).includes('MyLib.round') ? result : undefined;
            });
            const contents = hovers.flatMap((hover) => hover.contents).filter((content): content is vscode.MarkdownString => content instanceof vscode.MarkdownString);
            assert.ok(contents.length > 0, 'the hover should be markdown');
            assert.ok(contents.every((content) => content.supportHtml), 'the markdown should allow HTML such as <b> and <br>');
        },
    ],
    [
        'hovers open at qbxLua.hover.verbosity with buttons to show more and less',
        async () => {
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const position = positionOf(document, 'local garage', 7);
            const hovers = await waitFor('hover', async () => {
                const result = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', document.uri, position);
                return hoverText(result ?? []).includes('local garage: Garage {') ? result : undefined;
            });
            const garage = hovers.filter((hover) => hoverText([hover]).includes('local garage'));
            assert.equal(garage.length, 1, 'only the hover with buttons should answer, not the one of the language client');
            const [hover] = garage as (vscode.Hover & { canIncreaseVerbosity?: boolean; canDecreaseVerbosity?: boolean })[];
            // VS Code versions before hover buttons show the same hover without them.
            assert.deepEqual([hover.canIncreaseVerbosity, hover.canDecreaseVerbosity], 'VerboseHover' in vscode ? [true, true] : [undefined, undefined]);
        },
    ],
    [
        'native argument hovers explain controls and ped flags in the editor',
        async () => {
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const editor = await vscode.window.showTextDocument(document);
            const original = document.getText();
            const control = 'IsControlJustPressed(0, 38)';
            const flag = 'SetPedConfigFlag(PlayerPedId(), 48, true)';
            try {
                await editor.edit((edit) => edit.insert(document.positionAt(original.length), `\n${control}\n${flag}\n`));
                for (const [call, literal, expected] of [[control, '38', 'INPUT_PICKUP'], [flag, '48', 'CPED_CONFIG_FLAG_BlockWeaponSwitching']]) {
                    const position = positionOf(document, call, call.indexOf(literal));
                    const hovers = await waitFor('native argument hover', async () => {
                        const result = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', document.uri, position);
                        return hoverText(result ?? []).includes(expected) ? result : undefined;
                    });
                    const text = hoverText(hovers);
                    assert.match(text, /https:\/\/(docs\.fivem\.net|github\.com\/citizenfx)/);
                    assert.ok(hovers.some((hover) => hover.range && document.getText(hover.range) === literal), 'hover range should cover only the ID');
                    if (call === control) {
                        assert.match(text, /\bE\b/);
                        assert.match(text, /\bLB\b/);
                        assert.match(text, /default/i);
                    }
                }
                const groupPosition = positionOf(document, control, control.indexOf('0'));
                const groupHover = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', document.uri, groupPosition);
                assert.ok(!hoverText(groupHover ?? []).includes('INPUT_NEXT_CAMERA'), 'pad group zero must not be mistaken for control zero');
            } finally {
                const whole = new vscode.Range(new vscode.Position(0, 0), document.positionAt(document.getText().length));
                await editor.edit((edit) => edit.replace(whole, original));
                await document.save();
            }
        },
    ],
    [
        'completion offers members, natives and event names',
        async () => {
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const members = await vscode.commands.executeCommand<vscode.CompletionList>(
                'vscode.executeCompletionItemProvider',
                document.uri,
                positionOf(document, 'MyLib.round(1.2345', 6),
            );
            const labels = members.items.map((item) => (typeof item.label === 'string' ? item.label : item.label.label));
            assert.ok(labels.includes('createGarage') && labels.includes('round'), labels.join(', '));

            const events = await vscode.commands.executeCommand<vscode.CompletionList>(
                'vscode.executeCompletionItemProvider',
                document.uri,
                positionOf(document, "'myresource:server:ping'", 3),
            );
            const eventLabels = events.items.map((item) => (typeof item.label === 'string' ? item.label : item.label.label));
            assert.ok(eventLabels.includes('myresource:server:ping'), eventLabels.join(', '));
        },
    ],
    [
        'event suggestions keep their namespace while typing colons',
        async () => {
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const editor = await vscode.window.showTextDocument(document);
            const original = document.getText();
            const end = document.positionAt(original.length);
            try {
                await editor.edit((edit) => edit.insert(end, "\nTriggerServerEvent('')"));
                const start = document.positionAt(document.getText().length - 2);
                editor.selection = new vscode.Selection(start, start);
                await vscode.commands.executeCommand('editor.action.triggerSuggest');
                for (const character of 'myresource:server:p') {
                    await vscode.commands.executeCommand('type', { text: character });
                    const cursor = editor.selection.active;
                    await waitFor('event completion range', async () => {
                        const list = await vscode.commands.executeCommand<vscode.CompletionList>(
                            'vscode.executeCompletionItemProvider', document.uri, cursor,
                        );
                        const event = list.items.find((item) =>
                            (typeof item.label === 'string' ? item.label : item.label.label) === 'myresource:server:ping');
                        const range = event?.range;
                        const insert = range instanceof vscode.Range ? range : range?.inserting;
                        return insert?.start.isEqual(start) && insert.end.isEqual(cursor) ? true : undefined;
                    });
                    // Let the suggest widget consume the same document change before the next key.
                    await new Promise((resolve) => setTimeout(resolve, 100));
                }
                await vscode.commands.executeCommand('acceptSelectedSuggestion');
                assert.equal(document.lineAt(start.line).text, "TriggerServerEvent('myresource:server:ping')");
            } finally {
                await vscode.commands.executeCommand('hideSuggestWidget');
                const whole = new vscode.Range(new vscode.Position(0, 0), document.positionAt(document.getText().length));
                await editor.edit((edit) => edit.replace(whole, original));
                await document.save();
            }
        },
    ],
    [
        'Enter continues LuaCATS annotation lines and clears an empty one',
        async () => {
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const editor = await vscode.window.showTextDocument(document);
            const original = document.getText();
            const cursor = () => `${editor.selection.active.line}:${editor.selection.active.character}`;
            try {
                await editor.edit((edit) => edit.insert(document.positionAt(original.length), '\n    ---@param event string'));
                const line = document.lineCount - 1;
                const end = document.lineAt(line).range.end;
                editor.selection = new vscode.Selection(end, end);
                await vscode.commands.executeCommand('type', { text: '\n' });
                await waitFor('the ---@ continuation', () => (document.lineAt(line + 1).text === '    ---@' ? true : undefined));
                assert.ok(editor.selection.active.isEqual(new vscode.Position(line + 1, 8)), `cursor after ---@, at ${cursor()}`);

                await vscode.commands.executeCommand('type', { text: '\n' });
                await waitFor('the bare ---@ to clear', () =>
                    (document.lineCount === line + 2 && document.lineAt(line + 1).text.trim() === '' ? true : undefined));
                assert.equal(editor.selection.active.line, line + 1, `cursor stays on the cleared line, at ${cursor()}`);
            } finally {
                const whole = new vscode.Range(new vscode.Position(0, 0), document.positionAt(document.getText().length));
                await editor.edit((edit) => edit.replace(whole, original));
                await document.save();
            }
        },
    ],
    [
        'framework callbacks expose local payloads and navigate to their own handlers',
        async () => {
            const server = await vscode.workspace.openTextDocument(workspaceFile('myresource/server/main.lua'));
            const client = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const originals = [server, client].map((document) => ({ document, text: document.getText() }));
            const edit = new vscode.WorkspaceEdit();
            edit.insert(server.uri, server.positionAt(server.getText().length), `
local CallbackQB = exports['qb-core']:GetCoreObject()
local CallbackESX = exports['es_extended']:getSharedObject()
---@param source integer
---@param cb function
---@param garageId string
local function editorQbHandler(source, cb, garageId) cb(garageId) end
---@param source integer
---@param cb function
---@param vehicleId integer
local function editorEsxHandler(source, cb, vehicleId) cb(vehicleId) end
CallbackQB.Functions.CreateCallback('editor:lookup', editorQbHandler)
CallbackESX.RegisterServerCallback('editor:lookup', editorEsxHandler)
`);
            edit.insert(client.uri, client.positionAt(client.getText().length), `
local CallbackQB = exports['qb-core']:GetCoreObject()
local CallbackESX = exports['es_extended']:getSharedObject()
CallbackQB.Functions.TriggerCallback('editor:lookup', function(result) end, 'central')
CallbackESX.TriggerServerCallback('editor:lookup', function(result) end, 42)
`);
            try {
                assert.ok(await vscode.workspace.applyEdit(edit));
                for (const [trigger, registration, payload, label] of [
                    ['CallbackQB.Functions.TriggerCallback', 'CallbackQB.Functions.CreateCallback', "'central'", 'garageId: string'],
                    ['CallbackESX.TriggerServerCallback', 'CallbackESX.RegisterServerCallback', '42', 'vehicleId: integer'],
                ]) {
                    const callStart = client.getText().indexOf(`${trigger}('editor:lookup'`);
                    const namePosition = client.positionAt(callStart + trigger.length + 3);
                    const suggestions = await waitFor('framework callback completion', async () => {
                        const result = await vscode.commands.executeCommand<vscode.CompletionList>(
                            'vscode.executeCompletionItemProvider', client.uri, namePosition,
                        );
                        return result?.items.find((item) =>
                            (typeof item.label === 'string' ? item.label : item.label.label) === 'editor:lookup');
                    });
                    assert.match(suggestions.detail ?? '', new RegExp(label));
                    const payloadPosition = client.positionAt(client.getText().indexOf(payload, callStart) + 1);
                    const signature = await vscode.commands.executeCommand<vscode.SignatureHelp>(
                        'vscode.executeSignatureHelpProvider', client.uri, payloadPosition,
                    );
                    assert.ok(signature?.signatures[0].label.includes(label), JSON.stringify(signature));
                    assert.equal(signature.activeParameter, 2);
                    const locations = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
                        'vscode.executeDefinitionProvider', client.uri, namePosition,
                    );
                    assert.equal(locations.length, 1, JSON.stringify(locations));
                    const location = locations[0];
                    const target = 'targetUri' in location ? location.targetUri : location.uri;
                    const range = 'targetUri' in location ? (location.targetSelectionRange ?? location.targetRange) : location.range;
                    assert.equal(target.toString(), server.uri.toString());
                    assert.ok(server.lineAt(range.start.line).text.startsWith(registration));
                    const hints = await vscode.commands.executeCommand<vscode.InlayHint[]>(
                        'vscode.executeInlayHintProvider', client.uri, client.lineAt(payloadPosition.line).range,
                    );
                    assert.ok(hints.some((hint) => hint.label === `${label.split(':')[0]}:`), JSON.stringify(hints));
                }
            } finally {
                const restore = new vscode.WorkspaceEdit();
                for (const { document, text } of originals) {
                    restore.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
                }
                assert.ok(await vscode.workspace.applyEdit(restore));
                await Promise.all(originals.map(({ document }) => document.save()));
            }
        },
    ],
    [
        'typing a letter after ---@ lists the annotation tags',
        async () => {
            assert.equal(vscode.workspace.getConfiguration('editor', { languageId: 'lua' }).get('suggest.preview'), true);
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const editor = await vscode.window.showTextDocument(document);
            const original = document.getText();
            try {
                await editor.edit((edit) => edit.insert(document.positionAt(original.length), '\n---@param event string'));
                const line = document.lineCount - 1;
                const end = document.lineAt(line).range.end;
                editor.selection = new vscode.Selection(end, end);
                await vscode.commands.executeCommand('type', { text: '\n' });
                await waitFor('the ---@ continuation', () => (document.lineAt(line + 1).text === '---@' ? true : undefined));
                await vscode.commands.executeCommand('type', { text: 'r' });
                await waitFor('the return tag to be accepted', async () => {
                    await vscode.commands.executeCommand('acceptSelectedSuggestion');
                    return document.lineAt(line + 1).text.startsWith('---@return ') ? true : undefined;
                });
            } finally {
                await vscode.commands.executeCommand('hideSuggestWidget');
                const whole = new vscode.Range(new vscode.Position(0, 0), document.positionAt(document.getText().length));
                await editor.edit((edit) => edit.replace(whole, original));
                await document.save();
            }
        },
    ],
    [
        'annotation highlighting colors callback roles and side attributes',
        async () => {
            const fs = await import('node:fs/promises');
            const os = await import('node:os');
            const file = vscode.Uri.file(path.join(os.tmpdir(), `qbx-luacats-highlight-${process.pid}.lua`));
            await fs.writeFile(file.fsPath, [
                '---@callback register shop',
                '---@class (exact, server) Account',
                '---@field private (client) hud table',
                '---@overload (client) fun(id: integer)',
            ].join('\n'));
            try {
                const tokens = await vscode.commands.executeCommand<{ c: string; t: string }[]>('_workbench.captureSyntaxTokens', file);
                const scopes = (text: string) => tokens.find((token) => token.c.trim() === text)?.t ?? '';
                // VS Code's own Lua grammar colors the rest of each line, as before.
                for (const [text, scope] of [
                    ['@callback', 'storage.type.annotation.luacats'],
                    ['register', 'storage.modifier.luacats'],
                    ['shop', 'entity.name.namespace.luacats'],
                    ['exact, server', 'storage.modifier.attribute.luacats'],
                    ['Account', 'support.class.lua'],
                    ['private', 'storage.modifier.luacats'],
                    ['client', 'storage.modifier.attribute.luacats'],
                    ['hud', 'entity.name.variable.lua'],
                    ['integer', 'support.type.lua'],
                ]) {
                    const seen = tokens.map((token) => `${JSON.stringify(token.c)} ${token.t}`).join('\n');
                    assert.ok(scopes(text).split(' ').includes(scope), `${text}: expected ${scope} in "${scopes(text)}"\n${seen}`);
                }
            } finally {
                await fs.rm(file.fsPath, { force: true });
            }
        },
    ],
    [
        'annotation highlighting colors the targets and signatures of @extend',
        async () => {
            const fs = await import('node:fs/promises');
            const os = await import('node:os');
            const file = vscode.Uri.file(path.join(os.tmpdir(), `qbx-luacats-extend-${process.pid}.lua`));
            await fs.writeFile(file.fsPath, [
                '---@extend OnAction (server) fun(action: "jobUpdated", handler: fun(job: Job)): number',
                '---@extend lib.callback.register fun(name: string)',
                '---@extend Player:on fun(name: string)',
            ].join('\n'));
            try {
                const tokens = await vscode.commands.executeCommand<{ c: string; t: string }[]>('_workbench.captureSyntaxTokens', file);
                const seen = tokens.map((token) => `${JSON.stringify(token.c)} ${token.t}`).join('\n');
                // Each token is looked for after the previous one, so the same text on different lines is told apart.
                let from = 0;
                for (const [text, scope] of [
                    ['@extend', 'storage.type.annotation.luacats'],
                    ['OnAction', 'entity.name.function.luacats'],
                    ['server', 'storage.modifier.attribute.luacats'],
                    ['fun', 'keyword.control.lua'],
                    ['action', 'entity.name.variable.lua'],
                    ['Job', 'support.type.lua'],
                    ['number', 'support.type.lua'],
                    ['@extend', 'storage.type.annotation.luacats'],
                    ['lib.callback', 'support.class.luacats'],
                    ['.', 'keyword.operator.luacats'],
                    ['register', 'entity.name.function.luacats'],
                    ['string', 'support.type.lua'],
                    ['Player', 'support.class.luacats'],
                    [':', 'keyword.operator.luacats'],
                    ['on', 'entity.name.function.luacats'],
                ]) {
                    const index = tokens.findIndex((token, i) => i >= from && token.c.trim() === text);
                    assert.ok(index >= 0, `${text}: not found after token ${from}\n${seen}`);
                    assert.ok(tokens[index].t.split(' ').includes(scope), `${text}: expected ${scope} in "${tokens[index].t}"\n${seen}`);
                    from = index + 1;
                }
            } finally {
                await fs.rm(file.fsPath, { force: true });
            }
        },
    ],
    [
        'annotation highlighting colors @as casts in block and line comments',
        async () => {
            const fs = await import('node:fs/promises');
            const os = await import('node:os');
            const file = vscode.Uri.file(path.join(os.tmpdir(), `qbx-luacats-cast-${process.pid}.lua`));
            await fs.writeFile(file.fsPath, [
                "local saved = json.decode('{}') --[[@as SavedAppearance?]]",
                'local names = {} --[[@as string[] ]]',
                'local ids = {} --[==[@as integer[]]==]',
                "local get = load('') --[==[@as fun(id: integer): Item|nil]==]",
                'print(saved --[[@as table]], 2)',
                "local other = json.decode('{}') ---@as Outfit?",
            ].join('\n'));
            try {
                const tokens = await vscode.commands.executeCommand<{ c: string; t: string }[]>('_workbench.captureSyntaxTokens', file);
                const seen = tokens.map((token) => `${JSON.stringify(token.c)} ${token.t}`).join('\n');
                // Each token is looked for after the previous one, so the same text on different lines is told apart.
                let from = 0;
                // VS Code may join the [ and ] of an array type into one token.
                const matches = (token: { c: string }, text: string) => token.c.trim() === text || (text === '[' && token.c.trim() === '[]');
                for (const [text, scope] of [
                    ['@as', 'storage.type.annotation.luacats'],
                    ['SavedAppearance', 'support.type.lua'],
                    ['?', 'keyword.operator.lua'],
                    [']]', 'punctuation.definition.comment.end.lua'],
                    ['string', 'support.type.lua'],
                    ['[', 'keyword.operator.lua'],
                    [']]', 'punctuation.definition.comment.end.lua'],
                    ['integer', 'support.type.lua'],
                    ['[', 'keyword.operator.lua'],
                    [']==]', 'punctuation.definition.comment.end.lua'],
                    ['fun', 'keyword.control.lua'],
                    ['id', 'entity.name.variable.lua'],
                    ['integer', 'support.type.lua'],
                    ['Item', 'support.type.lua'],
                    ['|', 'keyword.operator.lua'],
                    [']==]', 'punctuation.definition.comment.end.lua'],
                    ['table', 'support.type.lua'],
                    ['2', 'constant.numeric'],
                    ['@as', 'storage.type.annotation.luacats'],
                    ['Outfit', 'support.type.lua'],
                ]) {
                    const index = tokens.findIndex((token, i) => i >= from && matches(token, text));
                    assert.ok(index >= 0, `${text}: not found after token ${from}\n${seen}`);
                    const scopes = tokens[index].t.split(' ');
                    assert.ok(scopes.some((name) => name === scope || name.startsWith(`${scope}.`)), `${text}: expected ${scope} in "${tokens[index].t}"\n${seen}`);
                    from = index + 1;
                }
                const two = tokens.find((token) => token.c.trim() === '2');
                assert.ok(two && !two.t.includes('comment'), `the code after a cast is no comment: ${two?.t}`);
            } finally {
                await fs.rm(file.fsPath, { force: true });
            }
        },
    ],
    [
        'block comments that hold ---@as or ---@extend end at their closing brackets',
        async () => {
            const fs = await import('node:fs/promises');
            const os = await import('node:os');
            const file = vscode.Uri.file(path.join(os.tmpdir(), `qbx-luacats-block-${process.pid}.lua`));
            await fs.writeFile(file.fsPath, [
                '--[[ local saved = load() ---@as string ]] local first = 1',
                '--[==[ ---@extend Foo fun(): string ]==] local second = 2',
            ].join('\n'));
            try {
                const tokens = await vscode.commands.executeCommand<{ c: string; t: string }[]>('_workbench.captureSyntaxTokens', file);
                const seen = tokens.map((token) => `${JSON.stringify(token.c)} ${token.t}`).join('\n');
                for (const name of ['first', 'second']) {
                    const token = tokens.find((candidate) => candidate.c.trim() === name);
                    assert.ok(token && !token.t.includes('comment'), `${name} is code after the comment\n${seen}`);
                }
            } finally {
                await fs.rm(file.fsPath, { force: true });
            }
        },
    ],
    [
        'callback wrapper call snippets reopen suggestions in the name',
        async () => {
            const shared = await vscode.workspace.openTextDocument(workspaceFile('myresource/shared/config.lua'));
            const client = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const originals = [shared, client].map((document) => ({ document, text: document.getText() }));
            const edit = new vscode.WorkspaceEdit();
            edit.insert(shared.uri, shared.positionAt(shared.getText().length), `
---@callback await
---@param name string
---@param ... any
function AwaitEditorProbe(name, ...) end
`);
            edit.insert(client.uri, client.positionAt(client.getText().length), '\nAwaitEditorPro');
            try {
                assert.ok(await vscode.workspace.applyEdit(edit));
                const position = client.positionAt(client.getText().length);
                const snippet = await waitFor('the wrapper call snippet', async () => {
                    const result = await vscode.commands.executeCommand<vscode.CompletionList>(
                        'vscode.executeCompletionItemProvider', client.uri, position,
                    );
                    return result?.items.find((item) => item.insertText instanceof vscode.SnippetString
                        && item.insertText.value === "AwaitEditorProbe('$1'$2)");
                });
                assert.equal(snippet.command?.command, 'editor.action.triggerSuggest');
            } finally {
                const restore = new vscode.WorkspaceEdit();
                for (const { document, text } of originals) {
                    restore.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), text);
                }
                assert.ok(await vscode.workspace.applyEdit(restore));
                await Promise.all(originals.map(({ document }) => document.save()));
            }
        },
    ],
    [
        'snippets are offered while typing a statement',
        async () => {
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const editor = await vscode.window.showTextDocument(document);
            const end = document.positionAt(document.getText().length);
            const original = document.getText();
            try {
                for (const [typed, label] of [['CreateThr', 'CreateThread'], ['oncac', 'onCache'], ['thre', 'thread']]) {
                    await editor.edit((edit) => edit.replace(new vscode.Range(end, document.positionAt(document.getText().length)), `\n${typed}`));
                    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
                        'vscode.executeCompletionItemProvider',
                        document.uri,
                        document.positionAt(document.getText().length),
                    );
                    const found = list.items.filter((item) => typeof item.label !== 'string' && item.label.description === 'snippet');
                    const labels = found.map((item) => (typeof item.label === 'string' ? item.label : item.label.label));
                    assert.ok(labels.includes(label), `${typed}: ${labels.join(', ') || 'no snippets'} of ${list.items.length} items`);
                }
            } finally {
                const whole = new vscode.Range(new vscode.Position(0, 0), document.positionAt(document.getText().length));
                await editor.edit((edit) => edit.replace(whole, original));
                await document.save();
            }
        },
    ],
    [
        'manifest snippets write strings in the quote of the document, in manifests only',
        async () => {
            const fs = await import('node:fs/promises');
            const os = await import('node:os');
            const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-manifest-snippet-'));
            const snippetLabels = async (document: vscode.TextDocument, text: string): Promise<Map<string, vscode.CompletionItem>> => {
                const editor = await vscode.window.showTextDocument(document);
                const whole = new vscode.Range(new vscode.Position(0, 0), document.positionAt(document.getText().length));
                await editor.edit((edit) => edit.replace(whole, text));
                const list = await vscode.commands.executeCommand<vscode.CompletionList>(
                    'vscode.executeCompletionItemProvider', document.uri, document.positionAt(text.length),
                );
                return new Map(list.items.filter((item) => item.kind === vscode.CompletionItemKind.Snippet)
                    .map((item) => [typeof item.label === 'string' ? item.label : item.label.label, item]));
            };
            const script = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const original = script.getText();
            try {
                await fs.writeFile(path.join(folder, 'fxmanifest.lua'), '');
                const manifest = await vscode.workspace.openTextDocument(path.join(folder, 'fxmanifest.lua'));
                const body = async (text: string): Promise<string> => {
                    const item = (await snippetLabels(manifest, text)).get('fxmanifest');
                    assert.ok(item?.insertText instanceof vscode.SnippetString, 'a manifest offers the fxmanifest snippet');
                    return item.insertText.value;
                };
                assert.match(await body("local label = 'x'\nfxmanif"), /^fx_version 'cerulean'$/m);
                assert.match(await body('local label = "x"\nfxmanif'), /^fx_version "cerulean"$/m);
                await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');

                assert.ok(!(await snippetLabels(script, `${original}\nfxmanif`)).has('fxmanifest'), 'a script is not offered a whole manifest');
                assert.ok(!(await snippetLabels(script, `${original}\nman`)).has('manifest'), 'nor under the manifest prefix');
                assert.ok((await snippetLabels(script, `${original}\nqbxconf`)).has('qbxconfig'), 'a script is still offered the config module');
            } finally {
                const editor = await vscode.window.showTextDocument(script);
                const whole = new vscode.Range(new vscode.Position(0, 0), script.positionAt(script.getText().length));
                await editor.edit((edit) => edit.replace(whole, original));
                await script.save();
                await fs.rm(folder, { recursive: true, force: true });
            }
        },
    ],
    [
        'diagnostics come from qbx-lint with manifest context',
        async () => {
            const uri = workspaceFile('myresource/server/main.lua');
            await vscode.workspace.openTextDocument(uri).then((doc) => vscode.window.showTextDocument(doc));
            const diagnostics = await waitFor('diagnostics', () => {
                const found = vscode.languages.getDiagnostics(uri).filter((d) => d.source === 'qbx-lint');
                return found.length > 0 ? found : undefined;
            });
            const codes = diagnostics.map((d) => String(typeof d.code === 'object' ? d.code.value : d.code));
            assert.ok(codes.includes('fivem/import-not-declared'), codes.join(', '));
        },
    ],
    [
        'formats a document and reports cross-file problems',
        async () => {
            const uri = workspaceFile('shop/client.lua');
            const document = await vscode.workspace.openTextDocument(uri);
            const edits = await vscode.commands.executeCommand<vscode.TextEdit[] | undefined>(
                'vscode.executeFormatDocumentProvider',
                uri,
                { tabSize: 4, insertSpaces: true },
            );
            assert.deepEqual(edits ?? [], [], `${document.fileName} is already formatted`);

            const diagnostics = await waitFor('shop diagnostics', () => {
                const found = vscode.languages.getDiagnostics(uri).filter((d) => d.source === 'qbx-lint');
                return found.length > 0 ? found : undefined;
            });
            const codes = diagnostics.map((d) => String(typeof d.code === 'object' ? d.code.value : d.code));
            for (const expected of ['fivem/event-argument-count', 'fivem/event-wrong-side', 'qbox/unknown-locale-key']) {
                assert.ok(codes.includes(expected), `${expected} missing from ${codes.join(', ')}`);
            }
            const locale = vscode.languages.getDiagnostics(workspaceFile('shop/locales/en.json'));
            assert.ok(locale.some((d) => d.message.includes('never_used')), 'unused locale keys are reported on the JSON file');
        },
    ],
    [
        'resource folders that appear or vanish on disk reach the language index without a manual reindex',
        async () => {
            const extension = vscode.extensions.getExtension('qbox.qbx-lua');
            assert.ok(extension?.isActive, 'extension should be active');
            const api = extension.exports as { call(name: string, input: unknown): Promise<{ data: { total: number } }> };
            const folder = workspaceFile('probe_dropped_in');
            const script = vscode.Uri.joinPath(folder, 'client', 'main.lua');
            const listed = async (): Promise<number> => (await api.call('qbx_list_resources', { query: 'probe_dropped_in' })).data.total;
            assert.equal(await listed(), 0);
            // Plain file-system writes, like unzipping a download or a git checkout: no editor events.
            const fs = await import('node:fs/promises');
            await fs.mkdir(path.join(folder.fsPath, 'client'), { recursive: true });
            try {
                await fs.writeFile(path.join(folder.fsPath, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\nlua54 'yes'\nclient_script 'client/main.lua'\n");
                await fs.writeFile(script.fsPath, 'ProbeDroppedIn = DoesNotExistAnywhere()\n');
                await waitFor('the new resource in the server index', async () => ((await listed()) === 1 ? true : undefined), 30000);
                await waitFor('workspace diagnostics for the new script', () => {
                    const found = vscode.languages.getDiagnostics(script).filter((d) => d.source === 'qbx-lint');
                    return found.length > 0 ? found : undefined;
                }, 30000);
            } finally {
                await fs.rm(folder.fsPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
            }
            await waitFor('the removed resource to leave the server index', async () => ((await listed()) === 0 ? true : undefined), 30000);
            // The index can drop the resource while the script is still on disk or its problems are
            // still being withdrawn, so they are waited for rather than expected at once.
            await waitFor('the diagnostics of the removed script to clear', () => (vscode.languages.getDiagnostics(script).length === 0 ? true : undefined), 30000);
        },
    ],
    [
        'go to definition crosses resources',
        async () => {
            const document = await vscode.workspace.openTextDocument(workspaceFile('myresource/client/main.lua'));
            const locations = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
                'vscode.executeDefinitionProvider',
                document.uri,
                positionOf(document, 'MyLib.createGarage', 8),
            );
            assert.ok(locations.length > 0, 'expected a definition');
            const first = locations[0];
            const target = 'targetUri' in first ? first.targetUri : first.uri;
            assert.ok(target.fsPath.split(path.sep).join('/').endsWith('mylib/init.lua'), target.fsPath);
        },
    ],
];

export async function run(): Promise<void> {
    await runTests(tests);
}
