import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { resolveAssetDefinitions } from '../../src/assetDefinitionIndex';
import { luaAssetReference, MAX_LUA_SOURCE_LENGTH } from '../../src/assetDefinitionLua';
import { assetContained, assetHash } from '../../src/assetInventory';
import { appendSoundSetMapping } from '../../src/audioRel';
import { writeGxt2 } from '../../src/gxt2Format';
import { simpleAudioFixture } from './audioRel';
import { syntheticYpt } from './yptFormat';

function reference(source: string) {
    const cursor = source.indexOf('|');
    assert.notEqual(cursor, -1);
    return luaAssetReference(source.slice(0, cursor) + source.slice(cursor + 1), cursor);
}

function testArguments(): void {
    for (const native of ['UseParticleFxAssetNextCall', 'UseParticleFxAsset', 'SetPtfxAssetNextCall']) {
        assert.deepEqual(reference(`${native}("smoke"); -- comment\nlocal handle = StartParticleFxLoopedOnEntity('mi|st', entity)`),
            { kind: 'particle', name: 'mist', dictionary: 'smoke' });
    }
    assert.deepEqual(reference("local p = ped\nUseParticleFxAsset 'smoke'\nStartParticleFxLoopedOnEntity('mi|st', p)"),
        { kind: 'particle', name: 'mist', dictionary: 'smoke' });
    for (const before of [
        'if flag then UseParticleFxAsset("wrong") end', 'UseParticleFxAsset("consumed")\nStartParticleFxLoopedAtCoord(anyName, x)',
        'UseParticleFxAsset("stale")\nWait(0)', 'UseParticleFxAsset(variable)', 'RequestNamedPtfxAsset("unselected")',
        'local flag = ok and UseParticleFxAsset("conditional")', 'local flag = ok or not UseParticleFxAsset("conditional")',
        'helper.UseParticleFxAsset("other")',
        'if flag then UseParticleFxAsset("branch") else', '-- UseParticleFxAsset("comment")',
    ]) {
        assert.deepEqual(reference(before + "\nStartNetworkedParticleFxLoopedOnEntityBone('mi|st', entity)"),
            { kind: 'particle', name: 'mist', dictionary: undefined });
    }
    assert.deepEqual(reference(String.raw`PlaySoundFromEntity(ids[choose(a, b)], 'd\x69|ng', ped({x, y}), "set\095one", false)`),
        { kind: 'sound', name: 'ding', soundSet: 'set_one' });
    assert.deepEqual(reference("PlaySoundFromCoord(-1, [=[di|ng]=], one(), b, c, 'joint', false)"),
        { kind: 'sound', name: 'ding', soundSet: 'joint' });
    assert.deepEqual(reference(String.raw`GetLabelText "O\'B|RIEN"`), { kind: 'label', name: "O'BRIEN" });
    assert.deepEqual(reference("SetBlipNameFromTextFile(blips[key(a, b)], 'BL|IP')"), { kind: 'label', name: 'BLIP' });
    assert.deepEqual(reference("AddTextComponentSubstringTextLabelHashKey(`BL|IP`)"), { kind: 'label', name: 'BLIP' });
    assert.deepEqual(reference("SetWarningMessageWithHeader('TITLE', 'FIRST', flags, 'SEC|OND')"), { kind: 'label', name: 'SECOND' });
    for (const unrelated of [
        "-- GetLabelText('X|')", "--[==[ ignored ]=] GetLabelText('X|') ]==]", "/* GetLabelText('X|') */",
        "local script = [[ GetLabelText('X|') ]]", 'log("GetLabelText(\'X|\')")', "local hash = `GetLabelText('X|')`",
        "module.GetLabelText('X|')", "module:GetLabelText('X|')", "FakeGetLabelText('X|')", "BeginTextCommandFake('X|')",
        "StartParticleFxNonLoopedAtCoord(effect, 'X|')", "StartParticleFxFake('X|')",
        "PlaySoundFrontend(-1, event, 'DI|CT')", "PlaySoundFromEntity(-1, 'X|', 'wrong', dynamicSet)",
        "PlaySoundFrontend(-1, 'X|' .. suffix, 'set')", "GetLabelText('X|' or name)", "GetLabelText(choose('X|'))",
        "AddTextComponentSubstringPlayerName('X|')", "GetLabelText(`X|`)", "PlaySoundFrontend(-1, 'X|', `SET`)",
        String.raw`GetLabelText('ba\q|d')`,
        String.raw`GetLabelText('ba\256|d')`, "GetLabelText('X|",
    ]) { assert.equal(reference(unrelated), undefined, unrelated); }
    assert.equal(reference("GetLabelText('X|')" + ' '.repeat(MAX_LUA_SOURCE_LENGTH)), undefined);
}

export async function runAssetDefinitionIndexTests(): Promise<void> {
    testArguments();
    const workspace = vscode.workspace.workspaceFolders?.find(folder => folder.uri.scheme === 'file');
    assert.ok(workspace, 'asset definition host tests require a local workspace');
    const root = await fs.mkdtemp(path.join(workspace.uri.fsPath, 'qbx-definition-'));
    const group = path.join(root, 'server-data', 'resources', '[custom]');
    const token = new vscode.CancellationTokenSource();
    try {
        const labelHash = assetHash('QBX_LABEL');
        const labels = writeGxt2(new Map([[labelHash, 'Found']]));
        const sound = (set: string) => appendSoundSetMapping(simpleAudioFixture(), { create: set }, 'DING', 'demo_ping');
        for (const [resource, manifest, dictionary, set] of [
            ['alpha', 'fxmanifest.lua', 'weather', 'PHONE'], ['beta', '__resource.lua', 'other', 'TABLET'],
            ['gamma', 'fxmanifest.lua', 'weather', 'PHONE'], ['loose', '', 'weather', 'PHONE'],
        ]) {
            const dir = path.join(group, resource);
            await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
            if (manifest) { await fs.writeFile(path.join(dir, manifest), ''); }
            await fs.writeFile(path.join(dir, 'assets', dictionary + '.ypt'), syntheticYpt());
            await fs.writeFile(path.join(dir, 'assets', resource === 'beta' ? 'sounds.dat' : 'sounds.dat54.rel'), sound(set));
            await fs.writeFile(path.join(dir, 'assets', 'american.gxt2'), labels);
        }
        await fs.writeFile(path.join(group, 'alpha', 'assets', 'corrupt.gxt2'), Buffer.from('not GXT2'));
        const script = path.join(group, 'alpha', 'client.lua');
        await fs.writeFile(script, [
            "UseParticleFxAssetNextCall('weather')", "local handle = StartParticleFxLoopedOnEntity('mist', ped)",
            "StartParticleFxNonLoopedAtCoord('mist', x)", "UseParticleFxAsset('absent')", "StartParticleFxLoopedAtCoord('mist', x)",
            "PlaySoundFrontend(-1, 'DING', 'PHONE', true)", "PlaySoundFromEntity(-1, 'DING', ped, 'TABLET', false, 0)",
            "GetLabelText('QBX_LABEL')", "DoesTextLabelExist('QBX_OTHER')",
        ].join('\n'));
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(script));
        async function lookup(line: number, name: string) {
            const column = doc.lineAt(line).text.indexOf(name);
            assert.notEqual(column, -1);
            const results = await resolveAssetDefinitions(doc, new vscode.Position(line, column + 1), token.token);
            return results.filter(match => assetContained(root, match.uri.fsPath));
        }
        const selected = await lookup(1, 'mist');
        assert.deepEqual(selected.map(hit => [hit.resource, hit.kind, hit.name, hit.hash]), [
            ['alpha', 'particle', 'mist', assetHash('mist')], ['gamma', 'particle', 'mist', assetHash('mist')],
        ]);
        assert.deepEqual((await lookup(2, 'mist')).map(hit => hit.resource), ['alpha', 'beta', 'gamma']);
        assert.deepEqual(await lookup(4, 'mist'), []);
        assert.deepEqual((await lookup(5, 'DING')).map(hit => [hit.resource, hit.setHash, hit.hash]),
            ['alpha', 'gamma'].map(resource => [resource, assetHash('PHONE'), assetHash('DING')]));
        assert.deepEqual((await lookup(6, 'DING')).map(hit => hit.resource), ['beta']);
        assert.deepEqual((await lookup(7, 'QBX_LABEL')).map(hit => hit.resource), ['alpha', 'beta', 'gamma']);
        const edited = path.join(group, 'alpha', 'assets', 'american.gxt2');
        await fs.writeFile(edited, writeGxt2(new Map([[assetHash('QBX_OTHER'), 'Found']]))); // same file length
        assert.deepEqual((await lookup(7, 'QBX_LABEL')).map(hit => hit.resource), ['beta', 'gamma']);
        assert.deepEqual((await lookup(8, 'QBX_OTHER')).map(hit => hit.resource), ['alpha']);
        await fs.rename(path.join(group, 'beta', '__resource.lua'), path.join(group, 'beta', 'disabled.lua'));
        assert.deepEqual((await lookup(7, 'QBX_LABEL')).map(hit => hit.resource), ['gamma']);
        const pending = lookup(1, 'mist');
        token.cancel();
        assert.deepEqual(await pending, []);
        assert.deepEqual(await lookup(1, 'mist'), []);
    } finally {
        token.dispose();
        await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
}
