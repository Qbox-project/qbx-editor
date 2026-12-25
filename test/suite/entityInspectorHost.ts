import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { copyEntityInspectorCompanion, openEntityInspector, readEntityJournal } from '../../src/entityInspector';
import { MAX_INSPECTOR_BYTES, parseEntityJournal } from '../../src/entityInspectorFormat';
import { snapshotComparison } from '../../src/entityInspectorHtml';
import { ResourceIndex } from '../../src/resources';
import { watchedTemporary } from './watchedTemporary';

const firstTime = 1_800_000_000;
const keys = ['locked', 'garage:plate', 'fuel', 'cargo', 'latest'];
const state = [
    { key: 'locked', status: 'value', value: false },
    { key: 'garage:plate', status: 'value', value: '<table>GARAGE & CO</table>' },
    { key: 'fuel', status: 'missing' },
    { key: 'cargo', status: 'unsupported' },
    { key: 'latest', status: 'unavailable' },
];
const entity = { sampledAt: firstTime, status: 'visible', networkId: 88, entityType: 'vehicle', model: 0xffffffff, owner: 12, state };
const first = {
    id: 'one', playerSource: 10, requestedAt: firstTime, completedAt: firstTime + 1, networkId: 88, selection: 'aimed',
    keys, server: { ...entity, routingBucket: 0 },
    clients: [
        { ...entity, playerSource: 12, playerRoutingBucket: 0, state: [{ ...state[0], value: true }, ...state.slice(1)] },
        { sampledAt: firstTime + 1, status: 'notVisible', playerSource: 23, playerRoutingBucket: 7 },
    ],
};
const second = { ...first, id: 'two', clients: [
    { sampledAt: firstTime + 1, status: 'timeout', playerSource: 12, playerRoutingBucket: 0 },
    { sampledAt: firstTime + 1, status: 'offline', playerSource: 23 },
] };
const journal = (...snapshots: unknown[]) => JSON.stringify({ version: 1, snapshots });

interface View {
    count: number; journal: string; selected: string; visible: boolean; status: string;
    observations: string[][]; states: string[][];
}

// Listen after the shipped renderer and exercise its actual snapshot selector.
const driver = `
window.addEventListener('message', event => {
    if (event.data?.type === 'selectForTest') {
        el('choices').value = event.data.id;
        el('choices').dispatchEvent(new Event('change'));
    }
    if (event.data?.type === 'entityView') {
        const cells = id => Array.from(el(id).rows, row => Array.from(row.cells, cell => cell.textContent));
        api.postMessage({type:'observed',count:el('choices').options.length,selected:el('choices').value,
            visible:!el('review').hidden,journal:el('journal').textContent,status:el('status').textContent,
            observations:cells('observations'),states:cells('states')});
    }
});`;

export async function runEntityInspectorHostTests(): Promise<void> {
    const extension = vscode.extensions.getExtension('qbox.qbx-lua')!.extensionUri;
    const root = vscode.Uri.file(await watchedTemporary('qbx-entity-inspector-'));
    const folder = await copyEntityInspectorCompanion(extension, root);
    const shipped = ['.gitignore', 'client.lua', 'fxmanifest.lua', 'journal.lua', 'sample.lua', 'server.lua'];
    assert.deepEqual((await fs.readdir(folder.fsPath)).sort(), shipped);
    for (const name of shipped) {
        assert.deepEqual(await fs.readFile(vscode.Uri.joinPath(folder, name).fsPath),
            await fs.readFile(vscode.Uri.joinPath(extension, 'resources', 'qbx_editor_inspect', name).fsPath));
    }
    const client = vscode.Uri.joinPath(folder, 'client.lua');
    await fs.appendFile(client.fsPath, '\n-- local edit\n');
    await assert.rejects(copyEntityInspectorCompanion(extension, root), /already exists/);
    assert.match(await fs.readFile(client.fsPath, 'utf8'), /local edit/);
    const file = vscode.Uri.joinPath(root, 'mapped [snapshots].json');
    const index = new ResourceIndex([root]);
    const panel = vscode.window.createWebviewPanel('qbxLua.entityInspector', 'OneSync Entity Inspector Test', vscode.ViewColumn.Active);
    let view: View | undefined;
    panel.webview.onDidReceiveMessage(message => { if (message?.type === 'observed') { view = message; } });
    const wait = async (label: string, match: (v: View) => boolean): Promise<View> => {
        const deadline = Date.now() + 15_000;
        while (!view || !match(view)) {
            if (Date.now() >= deadline) { throw new Error(`Timed out waiting for ${label}. Last view: ${JSON.stringify(view)}`); }
            await new Promise(resolve => setTimeout(resolve, 25));
        }
        return view;
    };
    try {
        await openEntityInspector(extension, index, file, panel);
        panel.webview.html = panel.webview.html.replace('</script>', driver + '</script>');
        await wait('the absent mapped journal', view => !view.visible && view.journal === file.fsPath && /waiting/i.test(view.status));
        await fs.writeFile(file.fsPath, journal(first, second));
        const latest = await wait('the latest snapshot', view => view.visible && view.selected === 'two' && view.count === 2);
        assert.deepEqual(latest.observations[0], ['Measurement', 'Server', 'Client 12', 'Client 23']);
        assert.deepEqual(latest.observations[1], ['Entity presence', 'Present', 'Timed out', 'Client offline']);
        assert.deepEqual(latest.states[1], ['locked', 'false', 'Not measured', 'Not measured', 'Incomplete']);
        assert.ok(await panel.webview.postMessage({ type: 'selectForTest', id: 'one' }));
        const selected = await wait('the chosen snapshot', view => view.selected === 'one');
        assert.deepEqual(selected.observations.slice(1, 8), [
            ['Entity presence', 'Present', 'Present', 'Not visible'],
            ['Network ID', '88', '88', 'Not measured'],
            ['Entity type', 'vehicle', 'vehicle', 'Not measured'],
            ['Model hash', '0xffffffff', '0xffffffff', 'Not measured'],
            ['Owner (server ID)', '12', '12', 'Not measured'],
            ['Entity routing bucket', '0', 'Not measured', 'Not measured'],
            ['Player routing bucket (server reading)', '—', '0', '7'],
        ]);
        assert.deepEqual(selected.states.slice(1), [
            ['locked', 'false', 'true', 'Not measured', 'Differs'],
            ['garage:plate', '"<table>GARAGE & CO</table>"', '"<table>GARAGE & CO</table>"', 'Not measured', 'Incomplete'],
            ['fuel', 'Key absent', 'Key absent', 'Not measured', 'Incomplete'],
            ['cargo', 'Unsupported value', 'Unsupported value', 'Not measured', 'Incomplete'],
            ['latest', 'Read unavailable', 'Read unavailable', 'Not measured', 'Incomplete'],
        ]);
        const serverOnly = { ...first, id: 'three', clients: [], keys: [], server: { ...entity, state: [], routingBucket: 0 } };
        await fs.writeFile(file.fsPath, journal(first, second, serverOnly));
        await wait('preserved selection after an append', view => view.count === 3 && view.selected === 'one');
        await fs.writeFile(file.fsPath, journal(serverOnly));
        const rotated = await wait('the rotated snapshot', view => view.selected === 'three' && /expired/.test(view.status));
        assert.deepEqual(rotated.observations[0], ['Measurement', 'Server']);
        assert.equal(rotated.states.length, 0);
        await fs.writeFile(file.fsPath, '{"version":2,"snapshots":[]}');
        await wait('a rejected version clearing stale observations', view => !view.visible && !view.count && /version/i.test(view.status));
        await fs.writeFile(file.fsPath, Buffer.alloc(MAX_INSPECTOR_BYTES + 1));
        await assert.rejects(readEntityJournal(file), /1 MiB/);
        await fs.unlink(file.fsPath);
        await wait('a removed journal', view => !view.visible && /waiting/i.test(view.status));
        await assert.rejects(readEntityJournal(vscode.Uri.parse('https://example.invalid/snapshots.json')), /mapped/);
        assert.throws(() => parseEntityJournal(journal(first, first)), /duplicate snapshot/);
        assert.throws(() => parseEntityJournal(journal({ ...first, clients: [first.clients[0], first.clients[0]] })), /duplicate client/);
        assert.throws(() => parseEntityJournal(journal({ ...second, clients: [{ ...second.clients[0], state }] })), /unobserved entity data/);
        const numbers = journal(first).replace('"value":false', '"value":9007199254740992').replace('"value":true', '"value":9007199254740993');
        const [large] = parseEntityJournal(numbers);
        assert.deepEqual(snapshotComparison(large).states[0], { label: 'locked', comparison: 'Differs',
            values: ['9007199254740992', '9007199254740993', 'Not measured'] });
    } finally { panel.dispose(); index.dispose(); }
}
