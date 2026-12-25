import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import { NuiController } from '../../src/nuiBrowser';
import { readNuiScenarioFile, writeNuiScenarioFile } from '../../src/nuiScenarioHost';
import type { NuiReplayProgress } from '../../src/nuiTypes';
import { ResourceIndex } from '../../src/resources';
import { watchedTemporary } from './watchedTemporary';

// Operate the real preview controls. Only the test panel adds this DOM driver to its own HTML.
// The resource iframe is cross-origin and runs the normal shipped bridge.
const controls = `
const byId = (id) => document.getElementById(id);
function field(id, value, event = 'input') {
    byId(id).value = value;
    byId(id).dispatchEvent(new Event(event, { bubbles: true }));
}
function add(kind, value) {
    field('scenario-kind', kind, 'change');
    field('scenario-value', value);
    byId('scenario-add').click();
}
async function until(test) {
    for (let i = 0; i < 250; i++) {
        if (test()) return;
        await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error('Timed out waiting for a scenario control.');
}
window.addEventListener('message', async event => {
    if (event.source === byId('preview').contentWindow || event.data?.type !== 'scenarioUiTest') return;
    const command = event.data.command;
    if (command === 'capture') {
        field('mocks', '{"getPlayer":{"label":"manual"}}');
        byId('apply-mocks').click();
        byId('scenario-record').click();
        field('mocks', '{"getPlayer":{"label":"scenario"}}');
        byId('apply-mocks').click();
        field('message', '{"action":"open"}');
        byId('send').click();
        await until(() => byId('scenario-count').textContent === '4 steps');
        byId('scenario-record').click();
        add('click', '#commit');
        add('expectCallback', 'getPlayer');
        const steps = JSON.parse(byId('scenario-steps').value);
        steps.at(-1).request = { clicked: true };
        steps.at(-1).response = { label: 'scenario' };
        field('scenario-steps', JSON.stringify(steps));
        field('scenario-name', 'Checkout');
        byId('scenario-save').click();
    } else if (command === 'openAndReplay') {
        await until(() => byId('notice').textContent.includes('Saved Checkout'));
        field('mocks', '{"getPlayer":{"label":"manual"}}');
        byId('apply-mocks').click();
        field('scenario-steps', '[]');
        byId('scenario-open').click();
        await until(() => byId('scenario-count').textContent === '6 steps' && !byId('scenario-play').disabled);
        byId('scenario-play').click();
    } else if (command === 'probeRestore') {
        await until(() => !byId('scenario-record').disabled);
        field('scenario-steps', '[]');
        field('scenario-name', 'Restored mocks');
        byId('scenario-record').click();
        field('message', '{"action":"probe"}');
        byId('send').click();
        await until(() => byId('scenario-count').textContent === '3 steps');
        byId('scenario-record').click();
        byId('scenario-save').click();
    } else if (command === 'cancel') {
        byId('scenario-cancel').click();
    } else if (command === 'reload') {
        byId('reload').click();
    }
});
`;

function instrument(panel: vscode.WebviewPanel): vscode.WebviewPanel {
    const webview = new Proxy(panel.webview, {
        set(target, property, value) {
            if (property === 'html') {
                const html = String(value);
                const nonce = /<script nonce="([^"]+)"/.exec(html)?.[1];
                assert.ok(nonce);
                target.html = html.replace('</body>', `<script nonce="${nonce}">${controls}</script></body>`);
                return true;
            }
            return Reflect.set(target, property, value, target);
        },
        get(target, property) {
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
    return new Proxy(panel, {
        get(target, property) {
            if (property === 'webview') { return webview; }
            const value = Reflect.get(target, property, target);
            return typeof value === 'function' ? value.bind(target) : value;
        },
        set: (target, property, value) => Reflect.set(target, property, value, target),
    });
}

async function waitFor(label: string, test: () => boolean | Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!await test()) {
        if (Date.now() > deadline) { throw new Error('Timed out waiting for ' + label); }
        await new Promise(resolve => setTimeout(resolve, 25));
    }
}

export async function runNuiScenarioHostTests(): Promise<void> {
    const extension = vscode.extensions.getExtension('qbox.qbx-lua');
    assert.ok(extension);
    const root = vscode.Uri.file(await watchedTemporary('qbx-nui-scenario-'));
    const folder = vscode.Uri.joinPath(root, 'shop');
    const page = vscode.Uri.joinPath(folder, 'web', 'index.html');
    const manifest = vscode.Uri.joinPath(folder, 'fxmanifest.lua');
    await fs.mkdir(vscode.Uri.joinPath(folder, 'web').fsPath, { recursive: true });
    await fs.writeFile(manifest.fsPath, "fx_version 'cerulean'\ngame 'gta5'\nui_page 'web/index.html'\n");
    await fs.writeFile(page.fsPath, `<!doctype html><html><head></head><body><button id="commit">Checkout</button><script>
        function callback(payload) { return fetch('https://' + GetParentResourceName() + '/getPlayer', {
            method: 'POST', body: JSON.stringify(payload)
        }).then(response => response.json()); }
        window.addEventListener('message', event => { if (event.data?.action) callback({ action: event.data.action }); });
        document.querySelector('#commit').onclick = () => callback({ clicked: true });
        </script></body></html>`);
    const file = vscode.Uri.joinPath(folder, 'Checkout.nui-scenario.json');
    const probe = vscode.Uri.joinPath(folder, 'Restored-mocks.nui-scenario.json');
    const index = new ResourceIndex([root]);
    const state = {
        keys: () => [], get: (key: string) => key.endsWith('.resource') ? folder.toString() : undefined,
        update: async () => {},
    } as vscode.Memento;
    const controller = new NuiController(extension.extensionUri, state, async () => ({
        resource: { name: 'shop', uri: folder.toString(), manifestUri: manifest.toString() },
        uiPage: 'web/index.html', callbacks: [], notes: [], truncated: 0,
    }), index, undefined, { showOpenDialog: async () => [file], showSaveDialog: async options => options?.defaultUri });
    const panel = vscode.window.createWebviewPanel('qbxLua.nuiPreview', 'NUI scenario test', vscode.ViewColumn.Beside);
    const history: NuiReplayProgress[] = [];
    let ready = 0;
    const subscriptions = [
        controller.onDidScenarioProgress(progress => history.push(progress)),
        controller.onDidPreviewReady(() => { ready++; }),
    ];
    const ui = async (command: string) => {
        assert.ok(await panel.webview.postMessage({ type: 'scenarioUiTest', command }), 'The test webview must be visible.');
    };
    try {
        await controller.restore(instrument(panel));
        await waitFor('the real iframe', () => ready === 1);
        await ui('capture');
        await waitFor('the recorded file', () => fs.stat(file.fsPath).then(s => s.size > 0, () => false));
        const captured = await readNuiScenarioFile(file, 'shop');
        assert.deepEqual(captured.steps, [
            { type: 'setMocks', mocks: { getPlayer: { label: 'manual' } } },
            { type: 'setMocks', mocks: { getPlayer: { label: 'scenario' } } },
            { type: 'sendMessage', message: { action: 'open' } },
            { type: 'expectCallback', name: 'getPlayer', request: { action: 'open' }, response: { label: 'scenario' } },
            { type: 'click', selector: '#commit' },
            { type: 'expectCallback', name: 'getPlayer', request: { clicked: true }, response: { label: 'scenario' } },
        ]);
        await assert.rejects(readNuiScenarioFile(file, 'other'), /belongs to resource/);
        await ui('openAndReplay');
        await waitFor('the replay result', () => history.some(p => p.state !== 'running'));
        assert.equal(history.at(-1)?.state, 'passed', history.at(-1)?.message);
        const wrong = vscode.Uri.joinPath(folder, 'Mismatch.nui-scenario.json');
        await writeNuiScenarioFile(wrong, { ...captured, steps: [
            ...captured.steps.slice(0, -1), { type: 'expectCallback', name: 'getPlayer', response: { label: 'wrong' } },
        ] });
        await controller.replayScenarioFile(wrong);
        assert.equal(history.at(-1)?.state, 'failed');
        assert.match(history.at(-1)!.message, /step 6.*getPlayer.*response mismatch/i);
        await ui('probeRestore');
        await waitFor('the manual mock after replay failure', () => fs.stat(probe.fsPath).then(s => s.size > 0, () => false));
        const restored = await readNuiScenarioFile(probe, 'shop');
        assert.deepEqual(restored.steps.at(-1), { type: 'expectCallback', name: 'getPlayer', request: { action: 'probe' }, response: { label: 'manual' } });

        const waiting = vscode.Uri.joinPath(folder, 'Waiting.nui-scenario.json');
        await writeNuiScenarioFile(waiting, { ...captured, steps: [{ type: 'expectCallback', name: 'never', timeoutMs: 15_000 }] });
        for (const command of ['cancel', 'reload']) {
            history.length = 0;
            const result = controller.replayScenarioFile(waiting);
            await waitFor('the pending callback expectation', () => history.some(p => p.message.includes('Expect callback')));
            await ui(command);
            await result;
            assert.equal(history.at(-1)?.state, 'cancelled', history.at(-1)?.message);
        }
        // A fresh tab run must not consume acknowledgements or callbacks from either cancelled replay.
        await controller.replayScenarioFile(file);
        assert.equal(history.at(-1)?.state, 'passed', history.at(-1)?.message);
        await fs.writeFile(page.fsPath, `<!doctype html><html><head></head><body><script>
            const origin = 'https://' + GetParentResourceName() + '/';
            const boot = fetch(origin + 'bootstrap', { method: 'POST' }).then(response => response.json());
            window.addEventListener('message', async event => {
                if (event.data?.action === 'inspect') await fetch(origin + 'bootResult', { method: 'POST', body: JSON.stringify(await boot) });
            });
        </script></body></html>`);
        await writeNuiScenarioFile(file, { ...captured, steps: [
            { type: 'setMocks', mocks: { bootstrap: { initialized: true } } },
            { type: 'expectCallback', name: 'bootstrap', response: { initialized: true } },
            { type: 'sendMessage', message: { action: 'inspect' } },
            { type: 'expectCallback', name: 'bootResult', request: { initialized: true } },
        ] });
        await controller.replayScenarioFile(file);
        assert.equal(history.at(-1)?.state, 'passed', history.at(-1)?.message);
    } finally {
        subscriptions.forEach(subscription => subscription.dispose());
        controller.dispose(); index.dispose(); panel.dispose();
    }
}
