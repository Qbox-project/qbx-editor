import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { Gxt2Document, makeGxt2Provider } from '../../src/gxt2Editor';
import { GXT2_PAGE_SIZE, readGxt2, writeGxt2 } from '../../src/gxt2Format';

async function findTab(uri: vscode.Uri): Promise<vscode.Tab> {
    const deadline = Date.now() + 15_000;
    do {
        const tab = vscode.window.tabGroups.all.flatMap(group => group.tabs).find(({ input }) =>
            input instanceof vscode.TabInputCustom && input.viewType === 'qbxLua.gxt2Editor' && input.uri.toString() === uri.toString());
        if (tab) { return tab; }
        await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < deadline);
    throw new Error(`The GXT2 custom editor did not open ${uri.fsPath}.`);
}

export async function runGxt2HostTests(): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-gxt2-host-'));
    const uri = (name: string) => vscode.Uri.file(path.join(root, name));
    const source = uri('source.gxt2'), translation = uri('comparison.gxt2'), copy = uri('copy.gxt2');
    const events = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<vscode.CustomDocument>>();
    const edits: vscode.CustomDocumentEditEvent<vscode.CustomDocument>[] = [];
    const sub = events.event(event => edits.push(event));
    const documents: Gxt2Document[] = [];
    const provider = makeGxt2Provider(events);
    const cancellation = new vscode.CancellationTokenSource();
    const token = cancellation.token;
    async function open(target: vscode.Uri, backupId?: string): Promise<Gxt2Document> {
        const doc = await provider.openCustomDocument(target, { backupId, untitledDocumentData: undefined }, token) as Gxt2Document;
        documents.push(doc);
        return doc;
    }

    try {
        const entries = new Map<number, string>();
        for (let i = 0; i < GXT2_PAGE_SIZE + 1; i++) { entries.set(i, i === 0 ? '' : 'common'); }
        entries.set(0xb779a091, 'old');
        const original = writeGxt2(entries);
        const other = writeGxt2(new Map([[0xb779a091, 'Autre'], [0xffffffff, 'Extra entry'], [0, '']]));
        await fs.writeFile(source.fsPath, original);
        await fs.writeFile(translation.fsPath, other);

        const doc = await open(source);
        assert.equal(doc.view().rows.length, GXT2_PAGE_SIZE);
        assert.equal(doc.view('', 'all', 50).page, 1);
        assert.equal(doc.entry('ADDER').label, undefined);
        assert.equal(doc.view('ADDER').rows[0].key, '0xB779A091');
        await doc.compare(translation);
        assert.deepEqual(doc.view().counts, { changed: 1, extra: 1, missing: GXT2_PAGE_SIZE, equal: 1 });
        assert.equal(doc.view('autre', 'changed').rows[0].current, 'old');
        assert.equal(doc.entry('0xffffffff').current, undefined);
        assert.equal(edits.length, 0, 'comparing and searching leave the source clean');

        const newText = '~INPUT_CONTEXT~\r\nL’été 🚀 \uFEFF\\r <tag>';
        doc.change('ADDER', newText, false);
        assert.equal(doc.entry('0xb779a091').current, newText);
        assert.equal(doc.entry('0xb779a091').compared, 'Autre');
        assert.equal(edits.length, 1);
        doc.change('0xb779a091', newText, false);
        assert.equal(edits.length, 1, 'unchanged text does not dirty the document');
        assert.throws(() => doc.change('adder', 'duplicate', true), /already exists/);
        assert.throws(() => doc.change('0xFFFFFFFF', 'x', false), /no entry/);
        doc.change('0xFFFFFFFF', '', true);
        doc.change('MY_LABEL', 'new label', true);
        assert.equal(doc.view('my_label').rows[0].label, 'MY_LABEL');
        assert.equal(edits.length, 3);
        await edits[2].undo(); await edits[1].undo(); await edits[0].undo();
        assert.deepEqual(doc.entry('ADDER').current, 'old');
        assert.equal(doc.entry('0xffffffff').current, undefined);
        await edits[0].redo(); await edits[1].redo(); await edits[2].redo();
        assert.deepEqual(await fs.readFile(source.fsPath), original);
        assert.deepEqual(await fs.readFile(translation.fsPath), other);
        await provider.saveCustomDocument(doc, token);
        assert.equal(readGxt2(await fs.readFile(source.fsPath)).entries.get(0xb779a091), newText);
        assert.equal((await open(source)).entry('MY_LABEL').label, undefined, 'binary files contain hashes only');
        await edits[2].undo();
        doc.change('new_key', 'preserve unsaved text', true);
        const backup = await provider.backupCustomDocument(doc, { destination: uri('backups/dirty') }, token);
        const external = writeGxt2(new Map([[8, 'Externally saved']]));
        await fs.writeFile(source.fsPath, external);
        const restored = await open(source, backup.id);
        assert.equal(restored.entry('new_key').current, 'preserve unsaved text');
        for (const conflicted of [doc, restored]) {
            await assert.rejects(async () => provider.saveCustomDocument(conflicted, token), /changed on disk/);
            await assert.rejects(async () => provider.saveCustomDocumentAs(conflicted, source.with({ fragment: 'alias' }), token), /changed on disk/);
            assert.deepEqual(await fs.readFile(source.fsPath), external);
        }
        await provider.saveCustomDocumentAs(restored, copy, token);
        assert.equal((await open(copy)).entry('new_key').current, 'preserve unsaved text');
        assert.deepEqual(await fs.readFile(source.fsPath), external);
        await provider.revertCustomDocument(doc, token);
        assert.deepEqual(doc.view('', 'missing').rows.map(row => row.current), ['Externally saved']);
        assert.throws(() => edits[3].undo(), /changed since/);
        doc.clearComparison();
        assert.equal(doc.view().comparison, undefined);
        backup.delete();

        await vscode.commands.executeCommand('vscode.open', source);
        assert.equal((await findTab(source)).isDirty, false);
        await vscode.commands.executeCommand('qbxLua.openGxt2Editor', copy);
        await findTab(copy);
    } finally {
        for (const doc of documents) { doc.dispose(); }
        cancellation.dispose(); sub.dispose(); events.dispose();
        const opened = new Set([source.toString(), copy.toString()]);
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input }) =>
            input instanceof vscode.TabInputCustom && opened.has(input.uri.toString()));
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
}
