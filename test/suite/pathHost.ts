import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import * as vscode from 'vscode';
import { MapEditor } from '../../src/mapEditor';
import { openPathEditor } from '../../src/pathEditor';
import { openedTabs } from './openedTabs';
import { yndFixture } from './yndFormat';

/** Place the fixture's first node in the adjoining area, preserving its link back to the original junction. */
function adjacentRoad(bytes: Buffer): Buffer {
    const pages = inflateRawSync(bytes.subarray(16));
    const first = pages.readUInt32LE(0x10) - 0x50000000;
    pages.writeUInt32LE(1, 0x18); pages.writeUInt32LE(0, 0x20);
    pages.writeUInt16LE(756, first + 0x10);
    pages.writeInt16LE(32, first + 0x1c);
    return Buffer.concat([bytes.subarray(0, 16), deflateRawSync(pages)]);
}

/** Drive the actual bundled webview. Report assertions through a picker key that cannot match a host file. */
async function exercise(panel: vscode.WebviewPanel, steps: string[]): Promise<void> {
    const html = panel.webview.html, nonce = /<script nonce="([a-f0-9]+)" src=/.exec(html)?.[1];
    assert.ok(nonce);
    const marker = 'path-viewer-test:';
    const result = new Promise<string>(resolve => {
        const timer = setTimeout(() => { listen.dispose(); resolve('Timed out waiting for path viewer interactions'); }, 20_000);
        const listen = panel.webview.onDidReceiveMessage(message => {
            if (message?.type === 'addOverlay' && typeof message.key === 'string' && message.key.startsWith(marker)) {
                clearTimeout(timer); listen.dispose(); resolve(message.key.slice(marker.length));
            }
        });
    });
    const script = `
const byId = id => document.getElementById(id);
const assert = (condition, message) => { if (!condition) throw new Error(message); };
const choose = value => { byId('overlay-choice').value = value; byId('overlay-add').click(); };
const add = label => {
    const option = [...byId('overlay-choice').options].find(o => o.textContent === label);
    assert(option, 'Missing overlay option ' + label); choose(option.value);
};
const finish = message => {
    const option = new Option('Test result', ${JSON.stringify(marker)} + message);
    byId('overlay-choice').append(option); choose(option.value);
};
const detail = () => byId('plot-detail').textContent;
const tab = name => [...byId('tabs').children].find(item => item.textContent.startsWith(name)).click();
const steps = [${steps.map(step => '() => {' + step + '}').join(',')}];
window.addEventListener('message', event => {
    if (event.data?.type === 'error') finish(event.data.message);
    if (event.data?.type !== 'state' || !steps.length) return;
    try { steps.shift()(); if (!steps.length) finish('ok'); }
    catch (error) { steps.length = 0; finish(String(error)); }
});`;
    panel.webview.html = html.replace('</body>', `<script nonce="${nonce}">${script}</script></body>`);
    assert.equal(await result, 'ok');
}

export async function runPathHostTests(): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-path-host-'));
    const nav = vscode.Uri.file(path.join(root, 'courtyard.ynv')), road = vscode.Uri.file(path.join(root, 'junction.ynd'));
    const map = vscode.Uri.file(path.join(root, 'custom.ymap.xml'));
    const ext = vscode.extensions.getExtension('qbox.qbx-lua');
    assert.ok(ext);
    try {
        await fs.copyFile(path.resolve(__dirname, '../../../test/fixtures/ynv/courtyard.ynv'), nav.fsPath);
        const junction = yndFixture();
        await fs.writeFile(road.fsPath, junction);
        await fs.writeFile(path.join(root, 'adjacent.ynd'), adjacentRoad(junction));
        await fs.writeFile(map.fsPath, '<CMapData><entitiesExtentsMin x="-20" y="0" z="0"/><entitiesExtentsMax x="10" y="20" z="10"/>' +
            '<entities><Item type="CEntityDef"><archetypeName>custom_junction</archetypeName><position x="0" y="0" z="1"/></Item></entities></CMapData>');
        for (const uri of [nav, road]) {
            await vscode.commands.executeCommand('vscode.open', uri);
            await openedTabs('path viewer', ({ input }) =>
                input instanceof vscode.TabInputCustom && input.uri.toString() === uri.toString() && input.viewType === 'qbxLua.pathViewer');
        }
        const navPanel = vscode.window.createWebviewPanel('qbxLua.pathTest.nav', 'Navigation viewer test', vscode.ViewColumn.One);
        try {
            await openPathEditor(nav, navPanel);
            await exercise(navPanel, [
                `assert(!byId('panel-plot').hidden, 'YNV should open on the map');
                byId('plot-fit').click();
                const canvas = byId('plot'), rect = canvas.getBoundingClientRect();
                assert(rect.width > 0 && rect.height > 0, 'Plot canvas needs a visible extent');
                const initial = canvas.toDataURL(), checkbox = byId('layers').querySelector('input');
                checkbox.click(); assert(initial !== canvas.toDataURL(), 'Hiding the YNV layer should change the plotted geometry'); checkbox.click();
                canvas.setPointerCapture = () => {}; // Synthetic pointers have no native capture.
                for (const type of ['pointerdown', 'pointerup']) {
                    const event = new PointerEvent(type, {pointerId:1});
                    Object.defineProperties(event, {offsetX:{value:canvas.clientWidth/2}, offsetY:{value:canvas.clientHeight/2}});
                    canvas.dispatchEvent(event);
                }
                assert(detail().includes('Polygon #0') && detail().includes('Footpath'), 'Pick the central polygon: ' + detail());
                assert(detail().includes('Area 1503 · polygon #92') && detail().includes('Cross-area · Area not loaded'), 'Identify unloaded neighbor');
                byId('plot-detail').querySelector('.path-targets button').click();
                assert(detail().includes('Polygon #1') && detail().includes('Slope N'), 'Follow the local neighbor');
                add('custom.ymap.xml');`,
                `assert(byId('layers').textContent.includes('Placements · custom.ymap.xml'), 'Show the selected YMAP placements');
                assert(byId('layers').textContent.includes('YMAP entity extents'), 'Show custom map extents');
                assert(detail().includes('Polygon #1'), 'Retain the selected polygon when adding the map');`,
            ]);
        } finally { navPanel.dispose(); }

        const mapPanel = vscode.window.createWebviewPanel('qbxLua.pathTest.map', 'Map overlay test', vscode.ViewColumn.One);
        try {
            const editor = new MapEditor(ext.extensionUri, map, mapPanel);
            await editor.open(true);
            await exercise(mapPanel, [
                `tab('Top-down map'); add('junction.ynd');`,
                `assert(byId('layers').textContent.includes('junction.ynd · 2 nodes'), 'Road nodes in the YMAP viewer');
                tab('Paths'); byId('path-rows').firstElementChild.click();
                assert(detail().includes('Node #49000') && detail().includes('-2.25, 8.25, -0.97'), 'World node position and native ID');
                assert(detail().includes('Lanes to target: 2 · from target: 3'), 'Display both lane directions');
                assert(detail().includes('Area 756 · node #49000') && detail().includes('Cross-area · Area not loaded'), 'Report unresolved road target');
                byId('plot-detail').querySelector('.path-targets button').click();
                assert(detail().includes('Node #300') && detail().includes('Lanes to target: 5 · from target: 0'), 'Inspect one-way lane counts');
                byId('plot-detail').querySelector('.path-targets button').click();
                add('adjacent.ynd');`,
                `const targets = () => [...byId('plot-detail').querySelectorAll('.path-targets button')];
                assert(targets().length === 2, 'Resolve the cross-area target after loading its file');
                const layer = [...byId('layers').querySelectorAll('label')].find(item => item.textContent.includes('adjacent.ynd')).querySelector('input');
                layer.click(); assert(detail().includes('Target layer hidden'), 'Distinguish a hidden target from a missing area');
                layer.click(); targets()[1].click();
                assert(detail().includes('adjacent.ynd') && detail().includes('8.00, 8.25, -0.97'), 'Center the node from the adjoining file');
                [...byId('overlay-files').children].find(item => item.textContent.includes('adjacent.ynd')).querySelector('button').click();`,
                `assert(!byId('layers').textContent.includes('adjacent.ynd'), 'Remove an overlay from the map');
                assert(!detail().includes('Node #49000'), 'Remove the detached selection');`,
            ]);
        } finally { mapPanel.dispose(); }
    } finally {
        const paths = new Set([nav.toString(), road.toString()]);
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input }) => input instanceof vscode.TabInputCustom && paths.has(input.uri.toString()));
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}
