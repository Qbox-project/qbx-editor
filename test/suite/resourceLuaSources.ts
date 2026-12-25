import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { buildResourceLuaSources, lexResourceLua, manifestArguments, readResourceLuaSources, RESOURCE_LUA_LIMITS } from '../../src/resourceLuaSources';

function testLexer() {
    const source = [
        '-- 😀 hidden(1)',
        '--[==[ hidden ]]',
        'also hidden ]==] /* ignored',
        'still ignored */ local café = "😀"; exports("key", fn)',
        'local h = `GlobalState.fake`',
        'local v = [=[',
        'GlobalState.ignored',
        ']=]; object += 0x1.Ap4 // 2 .. 3',
        String.raw`AddEventHandler('a\x3Ab\u{1f600}\097\z   b', callback)`,
    ].join('\r\n');
    const tokens = lexResourceLua(source);
    assert.deepEqual(tokens.filter(t => t.kind === 'hash').map(t => t.text), ['GlobalState.fake']);
    assert.ok(!tokens.some(t => ['hidden', 'ignored', 'GlobalState'].includes(t.text)));
    assert.ok(tokens.some(t => t.kind === 'string' && t.text === 'GlobalState.ignored\n'));
    assert.ok(tokens.some(t => t.kind === 'string' && t.text === 'a:b😀ab'));
    assert.ok(tokens.some(t => t.kind === 'symbol' && t.text === '+='));
    assert.ok(tokens.some(t => t.kind === 'number' && t.text === '0x1.Ap4'));
    const literal = tokens.find(t => t.kind === 'string' && t.text === 'key')!;
    assert.equal(source.slice(literal.start, literal.end), '"key"');
    assert.equal(literal.line, 3);
    assert.equal(literal.column, source.split('\r\n')[3].indexOf('"key"'));
    const afterLong = tokens.find(t => t.text === 'object')!;
    assert.deepEqual([afterLong.line, afterLong.column], [7, 5]);
    assert.deepEqual(lexResourceLua('a\r-- ignored\rb').map(t => [t.text, t.line, t.column]), [['a', 0, 0], ['b', 2, 0]]);
    assert.ok(!lexResourceLua("print('unfinished").some(t => t.kind === 'string'));
    assert.ok(!lexResourceLua(String.raw`export 'invalid\q'`).some(t => t.kind === 'string'));
    assert.deepEqual(lexResourceLua(String.raw`'\xc3\xa9'`).map(t => [t.kind, t.text]), [['string', 'é']]);
    assert.ok(!lexResourceLua(String.raw`'\xff'`).some(t => t.kind === 'string'));
}

const manifest = [
    "fx_version 'cerulean'",
    "client_scripts({ './client/*.lua', 'both.lua', '@dependency/import.lua', 'missing.lua' })",
    "shared_scripts { '[group]/**/*.lua', 'common.lua' }",
    "server_script('both.lua')",
    "server_scripts { resolve('guessed.lua'), 'server/sv?.lua' }",
    "if enabled then client_script 'conditional.lua' end",
    "server_script '../other/s.lua'",
    "exports { 'Read', [=[Read]=], resolve('Invented'), 'first' .. other }",
    "local e = '😀'; server_export(\"Publish\")",
    "object.export('no'); -- export 'no'",
].join('\r\n');
const fixture = new Map<string, string>([
    ['fxmanifest.lua', manifest], ['__resource.lua', "server_script 'common.lua'"],
    ['client/main.lua', ''], ['client/nested/main.lua', ''], ['common.lua', ''], ['both.lua', ''], ['server/sv1.lua', ''],
    ['[group]/top.lua', ''], ['[group]/two/deep.lua', ''], ['guessed.lua', ''], ['conditional.lua', ''],
    ['nested/__resource.lua', ''], ['nested/inner.lua', ''], ['nested/deep/file.lua', ''],
    ['vendor/lib.lua', ''], ['ui/node_modules/x.lua', ''], ['.git/ignored.lua', ''], ['data.json', ''],
]);

function testSnapshot() {
    const args = lexResourceLua("data_file('TYPE') { function() return a, 'inside', c end, 'path' }");
    const first = manifestArguments(args, 1);
    const second = manifestArguments(args, first.end);
    assert.deepEqual(first.values.map(t => t.text), ['TYPE']);
    assert.deepEqual(second.values.map(t => t.text), ['path']);
    assert.ok(second.computed);
    assert.equal(second.end, args.length);
    const snapshot = buildResourceLuaSources(fixture, ['Git blob omitted']);
    const sides = Object.fromEntries(snapshot.scripts.map(script => [script.path, script.side]));
    assert.deepEqual(sides, {
        'client/main.lua': 'client', 'client/nested/main.lua': 'unknown', 'common.lua': 'shared', 'both.lua': 'shared', 'server/sv1.lua': 'server',
        '[group]/top.lua': 'shared', '[group]/two/deep.lua': 'shared', 'guessed.lua': 'unknown', 'conditional.lua': 'unknown',
    });
    assert.deepEqual(snapshot.manifestExports.map(e => [e.name, e.side]), [['Read', 'client'], ['Read', 'client'], ['Publish', 'server']]);
    assert.deepEqual(snapshot.manifestExports.map(e => manifest.slice(e.start, e.end)), ["'Read'", '[=[Read]=]', '"Publish"']);
    for (const e of snapshot.manifestExports) {
        assert.equal(e.path, 'fxmanifest.lua');
        assert.equal(manifest.split('\r\n')[e.line].slice(e.column, e.column + e.end - e.start), manifest.slice(e.start, e.end));
    }
    for (const reason of ['import.lua', 'missing.lua', 'unsafe', 'computed', 'conditional', 'Git blob omitted']) {
        assert.ok(snapshot.notes.some(note => note.includes(reason)), reason);
    }
    const legacy = buildResourceLuaSources(new Map([['__resource.lua', "server_script [[legacy.lua]]\nserver_exports {'Hello'}"], ['legacy.lua', '']]));
    assert.deepEqual([legacy.scripts[0].side, legacy.manifestExports[0].path, ...legacy.notes], ['server', '__resource.lua']);
    const unknown = buildResourceLuaSources(new Map([['orphan.lua', '']]));
    assert.equal(unknown.scripts[0].side, 'unknown');
    assert.ok(unknown.notes.some(note => note.includes('manifest')));
    const bom = buildResourceLuaSources(new Map([['fxmanifest.lua', "\uFEFFexport 'init'; shared_script 'a.lua'"], ['a.lua', '\uFEFFreturn 1']]));
    assert.equal(bom.manifestExports[0].start, "export ".length);
    assert.equal(bom.scripts[0].source, 'return 1');
}

async function testSavedFiles() {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-lua-sources-'));
    const root = path.join(directory, 'resource');
    try {
        for (const [file, contents] of fixture) {
            const target = path.join(root, file);
            await fs.mkdir(path.dirname(target), { recursive: true });
            await fs.writeFile(target, contents);
        }
        assert.deepEqual(await readResourceLuaSources(root), buildResourceLuaSources(fixture));
        await fs.writeFile(path.join(root, 'huge.lua'), Buffer.alloc(RESOURCE_LUA_LIMITS.fileBytes + 1));
        await fs.writeFile(path.join(root, 'bad.lua'), Buffer.from([0xc3, 0x28]));
        await fs.writeFile(path.join(root, 'binary.lua'), Buffer.from([0, 1, 2]));
        const outside = path.join(directory, 'external');
        await fs.mkdir(outside);
        await fs.writeFile(path.join(outside, 'outside.lua'), 'exports("outside", fn)');
        await fs.symlink(outside, path.join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
        const partial = await readResourceLuaSources(root);
        assert.deepEqual(partial.scripts, buildResourceLuaSources(fixture).scripts);
        for (const reason of ['huge.lua', 'bad.lua', 'binary.lua', 'symbolic link']) {
            assert.ok(partial.notes.some(note => note.includes(reason)), reason);
        }
        await assert.rejects(readResourceLuaSources(root, { isCancellationRequested: true }), /cancelled/);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
}

function testLimits() {
    const files = new Map<string, string>([['fxmanifest.lua', "shared_script '**.lua'"]]);
    for (let at = 0; at < RESOURCE_LUA_LIMITS.files + 1; at++) { files.set(at + '.lua', '-- ok'); }
    const result = buildResourceLuaSources(files);
    assert.equal(result.scripts.length, RESOURCE_LUA_LIMITS.files - 1);
    assert.ok(result.notes.some(note => /file.*limit/.test(note)));
    const dense = buildResourceLuaSources(new Map([['dense.lua', ';'.repeat(RESOURCE_LUA_LIMITS.tokens + 1)]]));
    assert.deepEqual(dense.scripts, []);
    assert.ok(dense.notes.some(note => note.includes('token')));
    const text = '--' + 'x'.repeat(RESOURCE_LUA_LIMITS.fileBytes - 2);
    const total = buildResourceLuaSources(new Map(Array.from({ length: 10 }, (_, at) => [at + '.lua', text])));
    assert.equal(total.scripts.length, RESOURCE_LUA_LIMITS.totalBytes / RESOURCE_LUA_LIMITS.fileBytes);
    assert.ok(total.notes.some(note => note.includes('8 MiB')));
    const keys = buildResourceLuaSources(new Map([['..\\outside.lua', ''], ['/outside.lua', ''], ['C:/outside.lua', ''], ['ok.lua', '']]));
    assert.deepEqual(keys.scripts.map(script => script.path), ['ok.lua']);
    const largeListing = new Map<string, string>([['a.lua', ''], ['nested/a.lua', '']]);
    for (let at = 0; at < RESOURCE_LUA_LIMITS.entries; at++) { largeListing.set(at + '.json', ''); }
    largeListing.set('nested/__resource.lua', '');
    largeListing.set('fxmanifest.lua', "server_script '**.lua'");
    const bounded = buildResourceLuaSources(largeListing);
    assert.deepEqual(bounded.scripts.map(s => [s.path, s.side]), [['a.lua', 'server']]);
    assert.ok(bounded.notes.some(note => note.includes('20,000')));
}

export async function runResourceLuaSourcesTests(): Promise<void> {
    testLexer();
    testSnapshot();
    testLimits();
    await testSavedFiles();
}
