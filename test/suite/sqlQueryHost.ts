import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

async function waitFor(description: string, probe: () => boolean | Promise<boolean>): Promise<void> {
    const deadline = Date.now() + 20_000;
    while (!await probe()) {
        if (Date.now() > deadline) { throw new Error('Timed out waiting for ' + description); }
        await new Promise(resolve => setTimeout(resolve, 75));
    }
}

/** VS Code on Linux never watches a folder created inside another before that one is watched. */
async function watchedFolders(root: vscode.Uri, folders: string[]): Promise<void> {
    const created = new Set<string>();
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(root, '**'), false, true, true);
    const subscription = watcher.onDidCreate(uri => created.add(uri.fsPath));
    try {
        for (const folder of folders) {
            const target = vscode.Uri.file(folder).fsPath;
            await fs.mkdir(folder);
            await waitFor('the watcher to report ' + folder, () => created.has(target));
        }
    } finally { subscription.dispose(); watcher.dispose(); }
}

export async function runSqlQueryHostTests(): Promise<void> {
    await vscode.extensions.getExtension('qbox.qbx-lua')!.activate();
    const root = vscode.workspace.workspaceFolders![0].uri;
    const directory = path.join(root.fsPath, 'qbx-sql-host-' + Date.now().toString(36));
    const file = (name: string) => vscode.Uri.file(path.join(directory, name));
    const lua = file('[scripts]/consumer/server.lua'), schema = file('db/schema.lua'), migration = file('migrations/base.sql');
    const savedLua = file('consumer-copy.lua'), renamed = file('migrations/renamed.sql');
    const oversizedMigration = file('migrations/large.sql');
    const table = path.basename(directory).replace(/-/g, '_');
    const queryText = [
        '-- 🚙',
        `local plate = MySQL.query.await('SELECT vehicle_plate FROM ${table} WHERE id = ?', { id, plate })`,
        `local owner = MySQL.scalar.await('SELECT owner FROM ${table}_owners')`,
    ].join('\r\n');
    const schemaText = `QBXSQL.Schema.ensure.await({version=1,tables={\r\n  ${table}={columns={id={type='int'},plate={type='text'}}}\r\n}})\r\n`;
    const ddl = `-- migration\r\nCREATE TABLE ${table}_owners (id INTEGER, owner TEXT);\r\n`;
    const found = (uri: vscode.Uri) => vscode.languages.getDiagnostics(uri).filter(d => d.source === 'Qbox SQL');
    const codes = (uri: vscode.Uri) => found(uri).map(d => d.code).sort().join(',');
    const documents: vscode.TextDocument[] = [];
    async function editor(uri: vscode.Uri) {
        const doc = await vscode.workspace.openTextDocument(uri);
        documents.push(doc);
        await vscode.window.showTextDocument(doc, { preview: false });
        return doc;
    }
    async function replace(doc: vscode.TextDocument, from: string, to: string) {
        const offset = doc.getText().indexOf(from);
        assert.ok(offset >= 0);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(doc.uri, new vscode.Range(doc.positionAt(offset), doc.positionAt(offset + from.length)), to);
        assert.ok(await vscode.workspace.applyEdit(edit));
    }
    async function hasDefinition(doc: vscode.TextDocument, identifier: string, target: vscode.Uri, targetRange: vscode.Range) {
        const offset = doc.getText().indexOf(identifier);
        assert.ok(offset >= 0);
        const results = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[]>(
            'vscode.executeDefinitionProvider', doc.uri, doc.positionAt(offset + 1));
        return results.some(item => {
            const uri = 'uri' in item ? item.uri : item.targetUri;
            const location = 'range' in item ? item.range : item.targetSelectionRange ?? item.targetRange;
            return path.relative(uri.fsPath, target.fsPath) === '' && location.isEqual(targetRange);
        });
    }
    try {
        await watchedFolders(root, [directory, ...['[scripts]', '[scripts]/consumer', 'db', 'migrations'].map(name => path.join(directory, name))]);
        const manifest = "fx_version 'cerulean'\ngame 'gta5'\nserver_script '*.lua'\n";
        const escrow = Buffer.alloc(1024 * 1024 + 8, 0xff);
        escrow.write('FXAP');
        await Promise.all([fs.writeFile(lua.fsPath, queryText), fs.writeFile(schema.fsPath, schemaText), fs.writeFile(migration.fsPath, ddl),
            fs.writeFile(file('db/encrypted.lua').fsPath, escrow),
            ...[lua, schema].map(uri => fs.writeFile(path.join(path.dirname(uri.fsPath), 'fxmanifest.lua'), manifest))]);
        const doc = await editor(lua);
        await waitFor('automatic SQL warnings', () => codes(lua) === 'placeholder-arity,unknown-column');
        assert.equal(doc.getText(found(lua).find(d => d.code === 'unknown-column')!.range), 'vehicle_plate');
        const tableStart = schemaText.split('\r\n')[1].indexOf(table);
        assert.ok(await hasDefinition(doc, 'vehicle_plate', schema, new vscode.Range(1, tableStart, 1, tableStart + table.length)));
        const ownerStart = ddl.split('\r\n')[1].lastIndexOf('owner');
        const ownerRange = new vscode.Range(1, ownerStart, 1, ownerStart + 'owner'.length);
        assert.ok(await hasDefinition(doc, 'owner FROM', migration, ownerRange));

        const schemaDoc = await editor(schema);
        await replace(schemaDoc, ',plate=', ',vehicle_plate=');
        assert.ok(schemaDoc.isDirty);
        await waitFor('an unsaved cross-resource column declaration', () => codes(lua) === 'placeholder-arity');
        const columnStart = schemaDoc.lineAt(1).text.indexOf('vehicle_plate');
        assert.ok(await hasDefinition(doc, 'vehicle_plate', schema, new vscode.Range(1, columnStart, 1, columnStart + 'vehicle_plate'.length)));
        await schemaDoc.save();

        await replace(doc, '{ id, plate }', '{ id }');
        assert.ok(doc.isDirty);
        await vscode.commands.executeCommand('qbxLua.checkSqlQueries');
        assert.equal(codes(lua), '', 'the manual scan includes unsaved queries');
        await doc.save();

        const rename = new vscode.WorkspaceEdit();
        rename.renameFile(migration, renamed);
        assert.ok(await vscode.workspace.applyEdit(rename));
        await waitFor('definitions to follow the renamed migration', () => hasDefinition(doc, 'owner FROM', renamed, ownerRange));
        await fs.writeFile(renamed.fsPath, ddl.replace('owner TEXT', 'citizen TEXT'));
        await waitFor('an external migration edit', () => found(lua).some(d => d.code === 'unknown-column' && doc.getText(d.range) === 'owner'));

        // Moving the query out of a resource removes the old diagnostic and the new path stays quiet.
        const move = new vscode.WorkspaceEdit();
        move.renameFile(lua, savedLua);
        assert.ok(await vscode.workspace.applyEdit(move));
        await waitFor('stale diagnostics to leave the renamed Lua file', () => !found(lua).length);
        await vscode.commands.executeCommand('qbxLua.checkSqlQueries');
        assert.equal(codes(savedLua), '');

        await fs.writeFile(lua.fsPath, queryText);
        await waitFor('the recreated query file', () => codes(lua) === 'placeholder-arity,unknown-column');
        await fs.writeFile(oversizedMigration.fsPath, '--' + 'x'.repeat(1024 * 1024));
        await waitFor('the partial schema scan to retain parameter warnings', () => codes(lua) === 'placeholder-arity');
        await fs.unlink(oversizedMigration.fsPath);
        await waitFor('schema coverage to recover', () => codes(lua) === 'placeholder-arity,unknown-column');
        await fs.unlink(renamed.fsPath);
        await waitFor('warnings from a deleted migration to clear', () => codes(lua) === 'placeholder-arity');
        await fs.unlink(lua.fsPath);
        await waitFor('warnings from a deleted query to clear', () => !found(lua).length);
    } finally {
        for (const doc of documents) { if (!doc.isClosed && doc.isDirty) { await doc.save(); } }
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(({ input }) =>
            input instanceof vscode.TabInputText && input.uri.fsPath.startsWith(directory + path.sep));
        if (tabs.length) { await vscode.window.tabGroups.close(tabs); }
        await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}
