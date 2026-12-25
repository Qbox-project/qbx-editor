import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { MAX_PROFILER_BYTES } from '../../src/profilerCapture';
import { readProfilerCapture, showProfilerCapture } from '../../src/profilerEditor';
import { ResourceIndex } from '../../src/resources';

function trace(count: number, tickMs: number): string {
    const traceEvents: { pid: number; tid: number; ts: number; ph: string; cat: string; name: string }[] = [];
    const frame = (ts: number, name: string) => traceEvents.push({ pid: 1, tid: 1, ts, ph: 'I', name, cat: 'disabled-by-default-devtools.timeline.frame' });
    const scope = (ts: number, ph: string, name: string) => traceEvents.push({ pid: 1, tid: 2, ts, ph, name, cat: 'blink.user_timing' });
    let start = 0;
    for (let i = 0; i < count; ++i) {
        frame(start, 'BeginFrame');
        scope(start + 100, 'B', 'tick (myresource)');
        const source = `thread @myresource/server/main.lua[${i === count - 1 ? '9999..9999' : '2..3'}]`;
        scope(start + 200, 'B', source);
        scope(start + tickMs * 1000, 'E', source);
        scope(start + tickMs * 1000 + 100, 'E', 'tick (myresource)');
        frame(start + (8 + i) * 1000, 'DrawFrame');
        start += (9 + i) * 1000;
    }
    return JSON.stringify({ traceEvents });
}

async function waitFor(description: string, ready: () => boolean): Promise<void> {
    const deadline = Date.now() + 5000;
    while (!ready() && Date.now() < deadline) { await new Promise(resolve => setTimeout(resolve, 50)); }
    assert.ok(ready(), description);
}

/** Drive the bundled script through VS Code's webview message bridge. */
async function exercise(panel: vscode.WebviewPanel): Promise<void> {
    const html = panel.webview.html;
    const script = /<script nonce="([a-f0-9]+)" src=/.exec(html);
    assert.ok(script);
    const bridge = `<script nonce="${script[1]}">
const testBridge = acquireVsCodeApi();
window.acquireVsCodeApi = () => testBridge;
</script>`;
    const probe = `<script nonce="${script[1]}">
(async () => {
    const id = name => document.getElementById(name), text = name => id(name).textContent;
    const check = (v, msg) => { if (!v) throw new Error(msg); };
    const state = predicate => new Promise(resolve => {
        const receive = event => {
            if (event.data?.type !== 'state' || !predicate(event.data.data)) return;
            window.removeEventListener('message', receive); resolve(event.data.data);
        };
        window.addEventListener('message', receive);
    });
    async function click(target, predicate) {
        const updated = state(predicate); target.click(); return await updated;
    }
    const source = () => id('timings').querySelector('.source');
    let data = await state(d => d.primary === 'before.json');
    check(data.selected.number === 18 && text('timing-title').includes('25.00 ms'), 'Initial selection must be the slowest frame');
    check(id('frames').children.length === 16 && !id('frames-next').disabled, 'Bounded slow-frame page');
    check(text('resources').includes('myresource') && text('resources').includes('4.00'), 'Average resource time over 18 frames');
    check(source()?.textContent.endsWith('main.lua:9999'), 'Recorded source for the slowest frame');
    await click(source(), d => d.error?.includes('9999'));
    check(text('error').includes('workspace file'), 'Stale line should explain why navigation failed');
    await click(id('frames-next'), d => d.frames.start === 16);
    check(id('frames').children.length === 2, 'Last frame page');
    const select = id('frames').querySelector('[data-frame="1"]');
    data = await click(select, d => d.selected?.number === 1);
    check(text('timing-title').includes('8.00 ms') && source()?.textContent.endsWith('main.lua:2'), 'Selected frame updates its own timings');
    const oldSourceId = data.timings.rows.find(row => row.sourceId).sourceId;
    await click(id('compare'), d => d.error?.includes('unrelated.json'));
    check(text('error').includes('profiler saveJSON') && text('resources').includes('4.00'), 'Invalid comparison must preserve primary and explain the input');
    await click(id('compare'), d => d.comparison === 'after.json');
    const numbers = () => [...id('resources').firstElementChild.cells].slice(1).map(cell => Number(cell.textContent));
    check(JSON.stringify(numbers()) === '[4,2,-2]', 'Comparison normalized by each capture frame count: ' + numbers());
    await click(id('compare'), d => d.comparison === 'replacement.json');
    check(JSON.stringify(numbers()) === '[4,6,2]', 'Replace the comparison capture');
    await click(id('swap'), d => d.primary === 'replacement.json');
    check(text('title') === 'replacement.json' && JSON.stringify(numbers()) === '[6,4,-2]', 'Swap primary and comparison');
    await click(id('swap'), d => d.primary === 'before.json');
    data = await click(id('clear'), d => !d.comparison);
    check(id('clear').hidden && id('resources').firstElementChild.cells.length === 2, 'Clear comparison');
    testBridge.postMessage({type:'openSource', id:oldSourceId, revision:data.revision, path:'other.lua'});
    await click(id('frames').querySelector('[data-frame="17"]'), d => d.selected?.number === 17);
    source().click();
})().then(() => testBridge.postMessage({type:'profilerTestResult'}), error => testBridge.postMessage({type:'profilerTestResult', error:String(error)}));
</script>`;
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { listen.dispose(); reject(new Error('Timed out driving the profiler webview.')); }, 25_000);
        const listen = panel.webview.onDidReceiveMessage(message => {
            if (message?.type !== 'profilerTestResult') { return; }
            clearTimeout(timer); listen.dispose();
            if (message.error) { reject(new Error(message.error)); } else { resolve(); }
        });
        panel.webview.html = html.slice(0, script.index) + bridge + html.slice(script.index).replace('</body>', probe + '</body>');
    });
}

export async function runProfilerHostTests(): Promise<void> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-profiler-host-'));
    const uri = (name: string) => vscode.Uri.file(path.join(dir, name + '.json'));
    const before = uri('before'), after = uri('after'), replacement = uri('replacement'), unrelated = uri('unrelated');
    const index = new ResourceIndex();
    const profilerTabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
        tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('qbxLua.profilerCapture'));
    try {
        await Promise.all([fs.writeFile(before.fsPath, trace(18, 4)), fs.writeFile(after.fsPath, trace(2, 2)),
            fs.writeFile(replacement.fsPath, trace(1, 6)), fs.writeFile(unrelated.fsPath, '{"theme":"light"}'), index.ready]);
        const large = uri('oversized');
        await fs.writeFile(large.fsPath, ''); await fs.truncate(large.fsPath, MAX_PROFILER_BYTES + 1);
        await assert.rejects(readProfilerCapture(large), /MiB limit/);
        await assert.rejects(readProfilerCapture(unrelated));
        await vscode.commands.executeCommand('vscode.open', before);
        assert.ok(vscode.window.activeTextEditor?.document.uri.toString() === before.toString(), 'JSON opens in the ordinary text editor.');
        await vscode.commands.executeCommand('qbxLua.openProfilerCapture', before);
        await waitFor('Open capture from an Explorer URI.', () => profilerTabs().some(tab => tab.label.includes('before.json')));
        await vscode.window.tabGroups.close(profilerTabs());
        const panel = vscode.window.createWebviewPanel('qbxLua.profilerHostTest', 'Profiler capture test', vscode.ViewColumn.Beside);
        try {
            const choices = [unrelated, after, replacement];
            await showProfilerCapture(before, panel, index, async comparison => {
                assert.equal(comparison, true); return choices.shift();
            });
            await exercise(panel);
            assert.equal(choices.length, 0);
            const expected = vscode.Uri.joinPath(vscode.workspace.workspaceFolders![0].uri, 'myresource', 'server', 'main.lua');
            await waitFor('Real source button opens the recorded workspace file.', () =>
                vscode.window.activeTextEditor?.document.uri.toString() === expected.toString());
            assert.equal(vscode.window.activeTextEditor?.selection.start.line, 1, 'Real source button opens line 2.');
        } finally { panel.dispose(); }
    } finally {
        index.dispose();
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab =>
            profilerTabs().includes(tab) || tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === before.toString());
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
}
