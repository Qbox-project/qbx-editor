import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AssetController } from '../../src/assetBrowser';
import type { ResourceAssets } from '../../src/assetTypes';
import { ResourceIndex } from '../../src/resources';
import { syntheticYtd } from './assets';
import { watchedTemporary } from './watchedTemporary';

async function exercisePanel(panel: vscode.WebviewPanel): Promise<void> {
    const html = panel.webview.html;
    const script = /<script nonce="([^"]+)" src=/.exec(html);
    assert.ok(script, 'The Resource Assets panel must load its bundled script.');
    // Both scripts use the single bridge supplied by VS Code. Only the test panel gets the probe.
    const bridge = `<script nonce="${script[1]}">
        const testBridge = acquireVsCodeApi();
        window.acquireVsCodeApi = () => testBridge;
    </script>`;
    const probe = `<script nonce="${script[1]}">
    (async () => {
        const el = id => document.getElementById(id);
        const check = (condition, message) => { if (!condition) throw new Error(message); };
        const change = (id, value) => { el(id).value = value; el(id).dispatchEvent(new Event('change')); };
        const paths = () => [...document.querySelectorAll('#results .result-name')].map(row => row.textContent);
        const message = (type, accept = () => true) => new Promise((resolve, reject) => {
            const listen = ({ data }) => {
                if (data.type === 'error') { window.removeEventListener('message', listen); reject(new Error(data.message)); }
                else if (data.type === type && accept(data)) { window.removeEventListener('message', listen); resolve(data); }
            };
            window.addEventListener('message', listen);
        });
        await message('state');
        check(el('edition').value === 'enhanced' && el('stream-folder').textContent === 'stream_enhanced/', 'Enhanced default and stream root');
        check(paths().includes('vehicles.meta') && paths().includes('stream_enhanced/coupe.yft'), 'Enhanced and shared inventory');
        check(!paths().some(p => p.startsWith('stream/')), 'Inactive Legacy files in Enhanced inventory');
        el('show-warnings').click();
        const finding = [...el('report-list').children].find(row => row.textContent.includes('paint.ytd'));
        check(finding && finding.textContent.includes('stream/paint.ytd') && finding.textContent.includes('stream_enhanced'), 'Missing actionable YTD warning');
        const detail = message('detail');
        finding.querySelector('button').click();
        await detail;
        check(el('detail-title').textContent === 'stream_enhanced/coupe.yft', 'Warning should open the affected model: ' + el('status').textContent + ' (' + el('detail-title').textContent + ')');
        change('mode', 'references');
        change('report-filter', 'unresolved');
        check(el('report-list').textContent.includes('paint') && !el('report-list').querySelector('.target-links button'), 'Enhanced reference should have no active dictionary');
        change('mode', 'assets');
        el('search').value = 'paint';
        change('category', 'texture');
        check(paths().length === 0, 'Enhanced filter included an inactive texture');
        const legacy = message('state', reply => reply.data.edition === 'legacy');
        change('edition', 'legacy');
        await legacy;
        check(el('stream-folder').textContent === 'stream/' && el('counts').textContent.includes('Legacy'), 'Legacy stream root and summary');
        check(paths().length === 1 && paths()[0] === 'stream/paint.ytd', 'Filtered Legacy inventory');
        check(el('detail').hidden, 'Inactive Enhanced detail survived edition switch');
        const pixels = message('pixels');
        el('results').querySelector('button').click();
        await pixels;
        check(el('preview').querySelector('canvas')?.width === 4, 'Missing Legacy YTD preview');
        const references = message('referenceMatches');
        el('find-references').click();
        await references;
        check(el('report-list').querySelector('.target-links button')?.textContent === 'stream/paint.ytd', 'Legacy reference target');
        change('mode', 'health');
        change('report-filter', 'warning');
        check(!el('report-list').textContent.includes('paint.ytd'), 'Enhanced warning remained active on Legacy');
        change('mode', 'assets');
        const refreshed = message('state');
        el('refresh').click();
        await refreshed;
        check(el('edition').value === 'legacy' && el('search').value === 'paint' && el('category').value === 'texture', 'Refresh lost edition or filters');
        await message('pixels');
        check(el('detail-title').textContent === 'stream/paint.ytd', 'Refresh lost selected texture');
        el('open-asset').click();
    })().then(() => testBridge.postMessage({ type: 'editionTestResult' }),
        error => testBridge.postMessage({ type: 'editionTestResult', error: String(error) }));
    </script>`;
    await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => { listen.dispose(); reject(new Error('Timed out driving the edition selector in the Resource Assets panel.')); }, 20_000);
        const listen = panel.webview.onDidReceiveMessage(reply => {
            if (reply?.type !== 'editionTestResult') { return; }
            clearTimeout(timeout); listen.dispose();
            if (reply.error) { reject(new Error(reply.error)); } else { resolve(); }
        });
        panel.webview.html = html.slice(0, script.index) + bridge + html.slice(script.index).replace('</body>', probe + '</body>');
    });
}

export async function runAssetEditionHostTests(): Promise<void> {
    const root = vscode.Uri.file(await watchedTemporary('qbx-asset-edition-'));
    const folder = vscode.Uri.joinPath(root, 'edition-fixture');
    const manifest = vscode.Uri.joinPath(folder, 'fxmanifest.lua');
    const dictionary = vscode.Uri.joinPath(folder, 'stream', 'paint.ytd');
    for (const stream of ['stream', 'stream_enhanced']) {
        await fs.mkdir(path.join(folder.fsPath, stream), { recursive: true });
        await fs.writeFile(path.join(folder.fsPath, stream, 'coupe.yft'), syntheticYtd().subarray(0, 16));
    }
    await fs.writeFile(dictionary.fsPath, syntheticYtd());
    await fs.writeFile(manifest.fsPath, "fx_version 'cerulean'\ngame 'gta5'\ndata_file 'VEHICLE_METADATA_FILE' 'vehicles.meta'\n");
    await fs.writeFile(path.join(folder.fsPath, 'vehicles.meta'), '<CVehicleModelInfo__InitDataList><InitDatas><Item><modelName>coupe</modelName><txdName>paint</txdName></Item></InitDatas></CVehicleModelInfo__InitDataList>');
    const location = { uri: manifest.toString(), range: { start: { line: 2, character: 0 }, end: { line: 2, character: 9 } } };
    const snapshot: ResourceAssets = { resource: { name: 'edition-fixture', uri: folder.toString(), manifestUri: location.uri },
        declarations: [{ kind: 'data_file', dataType: 'VEHICLE_METADATA_FILE', value: 'vehicles.meta', location }],
        references: [{ kind: 'textureDictionary', value: 'paint', location }], truncated: { declarations: 0, references: 0 }, notes: [] };
    const saved = new Map<string, unknown>([['qbxLua.assets.resource', folder.toString()]]);
    const memory: vscode.Memento = { keys: () => [...saved.keys()], get: <T>(key: string, fallback?: T) => (saved.get(key) ?? fallback) as T,
        update: async (key, value) => { saved.set(key, value); } };
    const extension = vscode.extensions.getExtension('qbox.qbx-lua');
    assert.ok(extension);
    const index = new ResourceIndex([root]);
    let requests = 0;
    const controller = new AssetController(extension.extensionUri, async () => { requests++; return snapshot; }, index, memory);
    const panel = vscode.window.createWebviewPanel('qbxLua.test.assetEdition', 'Asset editions', vscode.ViewColumn.One);
    const dictionaryTabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input }) =>
        input instanceof vscode.TabInputCustom && input.viewType === 'qbxLua.textureViewer' && input.uri.toString() === dictionary.toString());
    try {
        await controller.restore(panel);
        await exercisePanel(panel);
        assert.equal(requests, 2, 'Source metadata is requested during initial load and refresh.');
        const deadline = Date.now() + 10_000;
        while (!dictionaryTabs().length && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 50)); }
        assert.ok(dictionaryTabs().length, 'Open file should open the selected Legacy YTD in the texture editor.');
    } finally {
        controller.dispose(); index.dispose(); panel.dispose();
        const tabs = dictionaryTabs();
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
    }
}
