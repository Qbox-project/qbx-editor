import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { copyPlacementCompanion, openPlacementCapture, readPlacementJournal } from '../../src/placementCapture';
import { MAX_JOURNAL_BYTES, parsePlacementJournal } from '../../src/placementCaptureFormat';
import { ResourceIndex } from '../../src/resources';
import { watchedTemporary } from './watchedTemporary';

const point = '{"id":"mine","sessionId":"session-1","playerSource":1,"capturedAt":1760000000,"kind":"point","point":{"x":12.34567890123456789,"y":-0.00,"z":1.2500e+1,"heading":345.123456789}}';
const polygon = '{"id":"polygon","sessionId":"session-2","playerSource":2,"capturedAt":1760000001,"kind":"polygon","corners":[{"x":0,"y":0,"z":-1},{"x":20,"y":0,"z":2},{"x":20,"y":10.00,"z":3}]}';
const journal = (...entries: string[]) => '{"version":1,"captures":[' + entries.join(',') + ']}';
const pointLua = 'vec4(12.34567890123456789, -0.00, 1.2500e+1, 345.123456789)';
const polygonLua = '{\n    vec3(0, 0, -1),\n    vec3(20, 0, 2),\n    vec3(20, 10.00, 3),\n}';

interface Observed {
    count: number; selected: string; lua: string; svg: string; journal: string; target: string;
    status: string; insertEnabled: boolean; identity: string;
}

// Instrument only this test panel. Every selection and insert goes through the shipped controls.
const driver = `
window.addEventListener('message', event => {
    if (event.data?.type === 'placementTest') {
        if (event.data.id) {
            el('choices').value = event.data.id;
            el('choices').dispatchEvent(new Event('change'));
        } else { el(event.data.action).click(); }
    } else if (event.data?.type === 'placementView') {
        api.postMessage({type:'observed', count: el('choices').options.length - 1, selected: el('choices').value,
            lua:el('lua').textContent, svg:document.querySelector('svg').innerHTML, journal:el('journal').textContent,
            target:el('target').textContent, status:el('status').textContent, identity:el('identity').textContent,
            insertEnabled:!el('review').hidden && !el('insert').disabled });
    }
});`;

async function until(description: string, match: () => boolean): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!match()) {
        if (Date.now() >= deadline) { throw new Error('Timed out waiting for ' + description); }
        await new Promise(resolve => setTimeout(resolve, 25));
    }
}

async function review(extension: vscode.Uri, index: ResourceIndex, document: vscode.TextDocument, selection: vscode.Selection) {
    const panel = vscode.window.createWebviewPanel('qbxLua.placementCapture', 'Placement Capture Test', vscode.ViewColumn.Two);
    const editor = await vscode.window.showTextDocument(document, vscode.ViewColumn.One);
    editor.selection = selection;
    const state: { observed?: Observed } = {};
    panel.webview.onDidReceiveMessage(message => {
        if (message?.type === 'observed') { state.observed = message; }
    });
    try {
        await openPlacementCapture(extension, index, panel);
        panel.reveal(vscode.ViewColumn.Two);
        panel.webview.html = panel.webview.html.replace('</script>', driver + '</script>');
        await until('the placement panel', () => !!state.observed);
    } catch (error) { panel.dispose(); throw error; }
    const command = async (operation: { action: string } | { id: string }) => {
        assert.ok(await panel.webview.postMessage({ type: 'placementTest', ...operation }));
    };
    const wait = (description: string, matches: (view: Observed) => boolean) =>
        until(description, () => !!state.observed && matches(state.observed));
    return { panel, command, wait };
}

export async function runPlacementCaptureHostTests(): Promise<void> {
    const extension = vscode.extensions.getExtension('qbox.qbx-lua')!.extensionUri;
    const root = vscode.Uri.file(await watchedTemporary('qbx-placement-host-'));
    const installed = await copyPlacementCompanion(extension, root);
    assert.deepEqual((await fs.readdir(installed.fsPath)).sort(), ['.gitignore', 'client.lua', 'fxmanifest.lua', 'server.lua']);
    assert.match(await fs.readFile(vscode.Uri.joinPath(installed, '.gitignore').fsPath, 'utf8'), /captures\.json/);
    const client = vscode.Uri.joinPath(installed, 'client.lua');
    await fs.appendFile(client.fsPath, '\n-- local edit\n');
    await assert.rejects(copyPlacementCompanion(extension, root), /already exists/i);
    assert.match(await fs.readFile(client.fsPath, 'utf8'), /local edit/);
    const file = vscode.Uri.joinPath(installed, 'captures.json');
    const config = vscode.Uri.joinPath(root, 'config.lua');
    await fs.writeFile(config.fsPath, 'local spot = old\nlocal zone = {}\n');
    const doc = await vscode.workspace.openTextDocument(config);
    const index = new ResourceIndex([root]);
    const panels: vscode.WebviewPanel[] = [];
    try {
        const first = await review(extension, index, doc, new vscode.Selection(0, 13, 0, 16));
        panels.push(first.panel);
        await first.wait('the discovered companion and empty state', v => v.journal === file.fsPath && /waiting/i.test(v.status));
        await fs.writeFile(file.fsPath, journal(point));
        await first.wait('a watched capture awaiting explicit selection', v => v.count === 1 && !v.selected && !v.insertEnabled);
        await first.command({ id: 'mine' });
        await first.wait('the exact point preview', v => v.lua === pointLua && v.insertEnabled && v.identity.includes('session-1'));
        await fs.writeFile(file.fsPath, journal(point, polygon));
        await first.wait('another developer’s capture', v => v.count === 2 && v.selected === 'mine' && v.lua === pointLua);
        assert.match(doc.getText(), /local spot = old/);
        await first.command({ action: 'insert' });
        await until('the exact point at the original selection', () => doc.lineAt(0).text === 'local spot = ' + pointLua);

        const second = await review(extension, index, doc, new vscode.Selection(1, 13, 1, 15));
        panels.push(second.panel);
        await second.command({ id: 'polygon' });
        await second.wait('the polygon table and ordered drawing', v => v.lua === polygonLua && v.svg.includes('<polygon')
            && (v.svg.match(/<circle/g) || []).length === 3 && v.svg.includes('>3</text>') && v.insertEnabled);
        await fs.writeFile(file.fsPath, journal(point, polygon.replace('"z":-1', '"z":-2')));
        await second.wait('changed geometry clearing a selection', v => !v.selected && !v.insertEnabled && v.count === 2);
        await fs.writeFile(file.fsPath, journal(point, polygon));
        await second.command({ action: 'refresh' });
        await second.wait('the explicit refresh', v => v.count === 2 && !v.status);
        await second.command({ id: 'polygon' });
        await second.wait('the selected polygon', v => v.lua === polygonLua && v.insertEnabled);
        await second.command({ action: 'insert' });
        await until('the ordered polygon in Lua', () => doc.getText().replace(/\r\n/g, '\n').includes('local zone = ' + polygonLua));

        const stale = await review(extension, index, doc, new vscode.Selection(0, 0, 0, 0));
        panels.push(stale.panel);
        await stale.command({ id: 'mine' });
        await stale.wait('the selection before a concurrent edit', v => v.insertEnabled);
        const change = new vscode.WorkspaceEdit();
        change.insert(doc.uri, new vscode.Position(0, 0), '-- another edit\n');
        assert.ok(await vscode.workspace.applyEdit(change));
        await stale.wait('the invalidated Lua selection', v => !v.insertEnabled && /changed or closed/.test(v.target));
        const changed = doc.getText();
        await stale.command({ action: 'insert' });
        await fs.writeFile(file.fsPath, '{"version":2,"captures":[]}');
        await stale.wait('the unknown journal version', v => !v.count && !v.insertEnabled && /version/i.test(v.status));
        assert.equal(doc.getText(), changed);
        await fs.writeFile(file.fsPath, Buffer.alloc(MAX_JOURNAL_BYTES + 1));
        await assert.rejects(readPlacementJournal(file), /1 MiB/);
        assert.throws(() => parsePlacementJournal(journal(point, point)), /duplicate capture/i);
        assert.throws(() => parsePlacementJournal(journal(point.replace('345.123456789', '360'))), /heading/);
        assert.throws(() => parsePlacementJournal(journal(point, polygon.replace('session-2', 'session-1'))), /player source/);
    } finally { for (const panel of panels) { panel.dispose(); } index.dispose(); }
}
