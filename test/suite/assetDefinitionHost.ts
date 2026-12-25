import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { assetHash } from '../../src/assetInventory';
import { appendSoundSetMapping } from '../../src/audioRel';
import { GXT2_PAGE_SIZE, writeGxt2 } from '../../src/gxt2Format';
import { simpleAudioFixture } from './audioRel';
import { syntheticYpt } from './yptFormat';

const command = 'qbxLua.goToAssetDefinition';

async function waitFor(description: string | (() => string), probe: () => boolean | Promise<boolean>) {
    const deadline = Date.now() + 15_000;
    while (!await probe()) {
        if (Date.now() >= deadline) { throw new Error(`Timed out waiting for ${typeof description === 'string' ? description : description()}.`); }
        await new Promise(resolve => setTimeout(resolve, 75));
    }
}

export async function runAssetDefinitionHostTests(): Promise<void> {
    const extension = vscode.extensions.getExtension('qbox.qbx-lua')!;
    await extension.activate();
    const binding = extension.packageJSON.contributes.keybindings.find((item: { command: string }) => item.command === command);
    assert.equal(binding.key.toLowerCase(), 'f12');
    for (const context of ['editorTextFocus', 'editorLangId == lua', '!isInEmbeddedEditor', '!referenceSearchVisible']) {
        assert.ok(binding.when.includes(context), `F12 requires ${context}`);
    }
    const workspace = vscode.workspace.workspaceFolders![0].uri;
    const directory = await fs.mkdtemp(path.join(workspace.fsPath, 'qbx-def-host-'));
    const file = (name: string) => vscode.Uri.file(path.join(directory, name));
    const id = path.basename(directory).replace(/-/g, '_');
    const lua = file('client.lua'), particle = file(`stream/${id}.ypt`);
    const labels = file('lang/english.gxt2'), audio = file('audio/host_sounds.dat54.rel');
    const docFiles = new Set([lua.toString(), particle.toString(), audio.toString(), labels.toString()]);
    const manifest = ["fx_version 'cerulean'", "game 'gta5'", "client_script 'client.lua'",
        "files { 'lang/english.gxt2', 'audio/host_sounds.dat54.rel' }", "data_file 'AUDIO_SOUNDDATA' 'audio/host_sounds.dat'"].join('\n');
    const label = id + '_LAST_PAGE', duplicate = id + '_AMBIGUOUS', soundSet = id + '_SOUNDSET';
    const targetText = new Map<number, string>();
    for (let i = 0; i <= GXT2_PAGE_SIZE; i++) { targetText.set(i, `Page filler ${i}`); }
    targetText.set(assetHash(label), 'The entry F12 should select.');
    targetText.set(assetHash(duplicate), 'Defined in two resources.');
    const source = [`UseParticleFxAsset('${id}')`, "StartParticleFxLoopedOnEntity('mist', PlayerPedId())",
        `UseParticleFxAsset('${id}')`, "StartParticleFxLoopedOnEntity('embers', PlayerPedId())",
        `GetLabelText('${label}')`, `PlaySoundFrontend(-1, 'f12_event', '${soundSet}', true)`,
        `GetLabelText('${duplicate}')`].join('\n');
    let sibling: string | undefined;
    try {
        await Promise.all(['stream', 'audio', 'lang'].map(dir => fs.mkdir(file(dir).fsPath)));
        await Promise.all([fs.writeFile(file('fxmanifest.lua').fsPath, manifest), fs.writeFile(lua.fsPath, source),
            fs.writeFile(particle.fsPath, syntheticYpt(71)), fs.writeFile(labels.fsPath, writeGxt2(targetText)),
            fs.writeFile(audio.fsPath, appendSoundSetMapping(simpleAudioFixture(), { create: soundSet }, 'f12_event', 'demo_ping'))]);
        const document = await vscode.workspace.openTextDocument(lua);
        async function cursor(needle: string) {
            const offset = source.indexOf(needle);
            assert.notEqual(offset, -1);
            const position = document.positionAt(offset + 1);
            await vscode.window.showTextDocument(document, { preview: false, selection: new vscode.Range(position, position) });
            await waitFor(`the cursor on ${needle}`, () => {
                const editor = vscode.window.activeTextEditor;
                return editor?.document === document && editor.selection.active.isEqual(position);
            });
        }
        async function expectCustom(needle: string, destination: vscode.Uri, viewType: string) {
            await cursor(needle);
            await vscode.commands.executeCommand(command);
            await waitFor(viewType, () => {
                const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
                return input instanceof vscode.TabInputCustom && input.uri.toString() === destination.toString() && input.viewType === viewType;
            });
        }
        // The particle and label commands complete once their webviews have selected the exact option or row.
        await expectCustom('mist', particle, 'qbxLua.yptViewer');
        await expectCustom('embers', particle, 'qbxLua.yptViewer');
        await expectCustom(label, labels, 'qbxLua.gxt2Editor');
        assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty, false);
        await expectCustom('f12_event', audio, 'qbxLua.audioEditor');

        const client = await vscode.workspace.openTextDocument(vscode.Uri.joinPath(workspace, 'myresource', 'client', 'main.lua'));
        const method = client.getText().indexOf('MyLib.createGarage');
        assert.ok(method >= 0);
        const at = client.positionAt(method + 8);
        await vscode.window.showTextDocument(client, { selection: new vscode.Range(at, at) });
        await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
        await waitFor('the cursor on MyLib.createGarage', () => {
            const editor = vscode.window.activeTextEditor;
            return editor?.document === client && editor.selection.active.isEqual(at);
        });
        const destination = vscode.Uri.joinPath(workspace, '[core]', 'mylib', 'init.lua');
        await waitFor('the language server to resolve MyLib.createGarage', async () => {
            const locations = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
                'vscode.executeDefinitionProvider', client.uri, at);
            return locations.some(item => path.relative(destination.fsPath, ('uri' in item ? item.uri : item.targetUri).fsPath) === '');
        });
        await vscode.commands.executeCommand(command);
        await waitFor(() => `Go to Definition on MyLib.createGarage (active tab ${vscode.window.tabGroups.activeTabGroup.activeTab?.label})`, () => {
            const editor = vscode.window.activeTextEditor;
            return editor !== undefined && path.relative(destination.fsPath, editor.document.uri.fsPath) === '';
        });

        sibling = await fs.mkdtemp(path.join(workspace.fsPath, 'aaa-qbx-def-host-'));
        const translation = vscode.Uri.file(path.join(sibling, 'english.gxt2'));
        docFiles.add(translation.toString());
        await fs.writeFile(path.join(sibling, 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\nfile 'english.gxt2'\n");
        await fs.writeFile(translation.fsPath, writeGxt2(new Map([[assetHash(duplicate), 'Another definition']])));
        async function answerChooser(action: string) {
            await cursor(duplicate);
            let finished = false;
            const lookup = Promise.resolve(vscode.commands.executeCommand(command)).finally(() => { finished = true; });
            await Promise.all([lookup, waitFor('the resource chooser', async () => {
                if (!finished) { await vscode.commands.executeCommand(action); }
                return finished;
            })]);
        }
        await answerChooser('workbench.action.closeQuickOpen');
        assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), lua.toString(), 'dismissing the chooser stays in Lua');
        await answerChooser('workbench.action.acceptSelectedQuickOpenItem');
        const chosen = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
        assert.ok(chosen instanceof vscode.TabInputCustom);
        assert.equal(chosen.uri.toString(), translation.toString(), 'the first resource in the chooser owns the selected label');
    } finally {
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input }) =>
            (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText) && docFiles.has(input.uri.toString()));
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
        if (sibling) { await fs.rm(sibling, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
    }
}
