import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { openYptEditor } from '../../src/yptEditor';
import { syntheticYpt } from './yptFormat';

async function waitFor(description: string, ready: () => boolean): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!ready()) {
        if (Date.now() >= deadline) { throw new Error(`Timed out waiting for ${description}.`); }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
}

interface CopyResult { name: string; emitters: string; notice: string }

function selectAndCopy(viewer: vscode.WebviewPanel): Promise<CopyResult> {
    const html = viewer.webview.html;
    const nonce = /<script nonce="([^"]+)">/.exec(html)?.[1];
    assert.ok(nonce, 'loaded particle viewer must have an interaction script');
    // Run after the viewer has registered its listeners. Observe the rendered controls as results arrive.
    const probe = `<script nonce="${nonce}">
        (() => {
            const effects = document.getElementById('effects');
            const heading = document.getElementById('detail-name');
            const copy = document.getElementById('copy');
            const notice = document.getElementById('notice');
            let selected = false, clicked = false;
            function interact() {
                if (!selected && effects.options.length) {
                    const target = Array.from(effects.options).find(option => option.textContent === 'mist');
                    if (!target) {
                        observer.disconnect();
                        vs.postMessage({ type: 'yptHostResult', error: 'Effect list is missing the readable name mist.' });
                        return;
                    }
                    selected = true;
                    effects.value = target.value;
                    effects.dispatchEvent(new Event('change'));
                } else if (selected && !clicked && heading.textContent === 'mist' && !copy.disabled) {
                    clicked = true;
                    const playback = document.getElementById('playback');
                    playback.value = 'looped';
                    playback.dispatchEvent(new Event('change'));
                    copy.click();
                } else if (clicked && notice.textContent) {
                    observer.disconnect();
                    vs.postMessage({ type: 'yptHostResult', name: heading.innerText,
                        emitters: document.getElementById('emitters').innerText, notice: notice.innerText });
                }
            }
            const observer = new MutationObserver(interact);
            observer.observe(document.querySelector('main'), { attributes: true, childList: true, subtree: true });
            interact();
        })();
    </script>`;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            subscription.dispose();
            reject(new Error('Timed out selecting mist and copying its snippet in the YPT webview.'));
        }, 15_000);
        const subscription = viewer.webview.onDidReceiveMessage(result => {
            if (result?.type !== 'yptHostResult') { return; }
            clearTimeout(timer);
            subscription.dispose();
            if (result.error) { reject(new Error(result.error)); } else { resolve(result); }
        });
        viewer.webview.html = html.replace('</body>', probe + '</body>');
    });
}

export async function runYptHostTests(): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-ypt-host-'));
    const uri = vscode.Uri.file(path.join(root, 'test_particles.ypt'));
    const fileTabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input }) =>
        (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText) && input.uri.toString() === uri.toString());
    try {
        await fs.writeFile(uri.fsPath, syntheticYpt(71));
        await vscode.commands.executeCommand('vscode.open', uri);
        await waitFor('the default particle viewer', () => fileTabs().some(({ input }) =>
            input instanceof vscode.TabInputCustom && input.viewType === 'qbxLua.yptViewer'));

        // VS Code exposes the custom tab's identity but only the provider receives its WebviewPanel.
        const viewer = vscode.window.createWebviewPanel('qbxLua.test.ypt', 'Particle viewer interaction', vscode.ViewColumn.One);
        try {
            await openYptEditor(uri, viewer);
            const clipboard = await vscode.env.clipboard.readText();
            try {
                const result = await selectAndCopy(viewer);
                assert.equal(result.name, 'mist');
                assert.match(result.emitters, /\bvent\b/);
                assert.match(result.emitters, /\bhaze\b/);
                assert.match(result.emitters, /fog_tile\s*\(external\)/);
                assert.match(result.notice, /copied.*mist/i);
                const snippet = await vscode.env.clipboard.readText();
                assert.match(snippet, /local dictionary = 'test_particles'/);
                assert.match(snippet, /local effect = 'mist'/);
                assert.match(snippet, /RequestNamedPtfxAsset\(dictionary\)[\s\S]*HasNamedPtfxAssetLoaded\(dictionary\)/);
                assert.match(snippet, /UseParticleFxAsset\(dictionary\)\s+local handle = StartParticleFxLoopedOnEntity\(effect, PlayerPedId\(\)/);
                assert.match(snippet, /StopParticleFxLooped\(handle, false\)/);
            } finally { await vscode.env.clipboard.writeText(clipboard); }

            await fs.writeFile(uri.fsPath, Buffer.from('RSC7'));
            await waitFor('the truncated YPT error', () => viewer.webview.html.includes('role="alert"'));
            assert.match(viewer.webview.html, /role="alert"[^>]*>[^<]*YPT[^<]*truncated/i);
            assert.doesNotMatch(viewer.webview.html, /<button\b[^>]*id="copy"/);
        } finally { viewer.dispose(); }
    } finally {
        const tabs = fileTabs();
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
}
