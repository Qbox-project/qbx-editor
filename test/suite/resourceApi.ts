import * as assert from 'node:assert/strict';
import { compareResourceApi, type ApiResource } from '../../src/resourceApi';
import { buildResourceLuaSources } from '../../src/resourceLuaSources';

function resource(name: string, server = '', client = '', manifest = ''): ApiResource {
    const files = new Map([
        ['fxmanifest.lua', "server_script 'sv.lua'\nclient_script 'cl.lua'\n" + manifest],
        ['sv.lua', server], ['cl.lua', client],
    ]);
    return { name, id: '/resources/' + name, ...buildResourceLuaSources(files) };
}

function testExports(): void {
    const old = resource('foo', "exports('Work', function(x) end)\nexports('Gone', function() end)");
    const saved = resource('foo', [
        '---@param label string', '---@param amount number', '---@param fast? boolean',
        'local function work(label, amount, fast) end', "exports('Work', work)", "exports('NewName', function() end)",
    ].join('\n'));
    const source = [
        "exports.foo:Work('x')", "exports['foo']:Work('x', 3)", "exports.foo:Gone()",
        "exports.other:Gone()", "exports.foo:Work(returnMany())", "exports.foo:Work((returnMany()))",
        "exports.foo:Work('x', 3, true, 'extra')", "-- exports.foo:Gone()", "local text = 'exports.foo:Gone()'",
    ].join('\n');
    const consumer = resource('jobs', source, 'exports.foo:Gone()');
    const report = compareResourceApi(old, saved, [consumer, saved, consumer]);
    assert.deepEqual(report.changes.map(change => [change.name, change.change]), [
        ['Gone', 'removed'], ['NewName', 'added'], ['Work', 'changed'],
    ]);
    assert.match(report.changes[2].after!, /Work\(label: string, amount: number, fast\?: boolean\)/);
    assert.deepEqual(report.findings.map(hit => [hit.location.path, hit.location.line, hit.confidence]), [
        ['sv.lua', 0, 'definite'], ['sv.lua', 2, 'definite'], ['sv.lua', 5, 'definite'],
    ]);
    for (const hit of report.findings) {
        assert.equal(hit.location.id, consumer.id);
        assert.equal(source.slice(hit.location.start, hit.location.end), hit.name);
    }

    const optional = resource('foo', "---@param tag? string\nexports('Work', function(tag, ...) end)");
    const strict = resource('foo', "---@param tag string\nexports('Work', function(tag) end)");
    const arity = compareResourceApi(optional, strict, [resource('jobs', [
        "exports.foo:Work()", "exports.foo:Work('ok')", "exports.foo:Work('ok', read())",
        "exports.foo:Work('ok', flag, read())", "exports.foo:Work(nil)", "exports.foo:Work(...)",
    ].join('\n'))]);
    assert.deepEqual(arity.findings.map(hit => hit.location.line), [0, 3, 4]);
    assert.match(arity.changes[0].before!, /tag\?: string, \.\.\./);
    const oldTail = resource('foo', "---@vararg string\nexports('Work', function(...) end)");
    const newTail = resource('foo', "---@param ... number\nexports('Work', function(...) end)");
    const tails = compareResourceApi(oldTail, newTail, [resource('jobs', [
        "exports.foo:Work('x', 'y')", 'exports.foo:Work(value)', 'exports.foo:Work(4)',
    ].join('\n'))]);
    assert.deepEqual(tails.findings.map(hit => [hit.location.line, hit.confidence]), [[0, 'definite'], [1, 'review']]);
    const sameName = { ...resource('foo'), id: '/other/foo' };
    assert.equal(compareResourceApi(old, saved, [consumer, sameName]).findings[0].confidence, 'review');
}

function testManifestAndSides(): void {
    const old = resource('foo', 'function Ping(id) end', '', "server_exports { 'Ping' }");
    const saved = resource('foo', '', 'function Ping(id) end', "export 'Ping'");
    const calls = resource('jobs', "exports['foo']:Ping(9)", 'exports.foo:Ping(9)');
    const changed = compareResourceApi(old, saved, [calls]);
    assert.deepEqual(changed.changes.map(row => [row.before, row.after]), [['server Ping(id)', 'client Ping(id)']]);
    assert.deepEqual(changed.findings.map(hit => hit.location.path), ['sv.lua']);
    const localFunction = resource('foo', 'local function Ping(x, y) end', '', "server_export 'Ping'");
    const unresolved = compareResourceApi(old, localFunction, [calls]);
    assert.match(unresolved.changes[0].after!, /Ping\(\?\)/);
    assert.equal(unresolved.changes[0].confidence, 'review');
    assert.deepEqual(unresolved.findings, []);
    const localAssignment = resource('foo', 'local Ping\nPing = function(x, y) end', '', "server_export 'Ping'");
    assert.match(compareResourceApi(old, localAssignment, [calls]).changes[0].after!, /Ping\(\?\)/);
}

function testOrderAndTypes(): void {
    const old = resource('foo', "---@param label string\n---@param count number\nexports('Use', function(label, count) end)");
    const saved = resource('foo', "---@param label string\n---@param count number\nexports('Use', function(count, label) end)");
    const caller = resource('jobs', [
        "exports.foo:Use('label', 2)", "exports.foo:Use(x, y)", "exports.foo:Use(2, 'label')",
    ].join('\n'));
    const report = compareResourceApi(old, saved, [caller]);
    assert.deepEqual(report.findings.map(hit => [hit.location.line, hit.confidence]), [[0, 'definite'], [1, 'review']]);
    const oldPair = resource('foo', "exports('Pair', function(x, y) end)");
    const swapped = resource('foo', "exports('Pair', function(y, x) end)");
    const renamed = resource('foo', "exports('Pair', function(left, right) end)");
    const pairCalls = resource('jobs', 'exports.foo:Pair(3, 8)');
    assert.equal(compareResourceApi(oldPair, swapped, [pairCalls]).findings[0].confidence, 'review');
    assert.deepEqual(compareResourceApi(oldPair, renamed, [pairCalls]).changes, []);
}

function testEvents(): void {
    const before = resource('foo', [
        "RegisterNetEvent('server:run')", 'local function run(id) end', "AddEventHandler('server:run', run)",
        "AddEventHandler('local:only', function(x) end)",
    ].join('\n'), "RegisterNetEvent('client:run', function(id) end)");
    const after = resource('foo', "AddEventHandler('server:run', function(id) end)",
        "RegisterNetEvent('client:run', function(id, color) end)");
    const server = [
        "TriggerClientEvent('client:run', -1, 42)", "TriggerClientEvent('client:run', player, 42, 'green')",
        "TriggerEvent('local:only', value)", "TriggerEvent('server:run', 9)",
    ].join('\n');
    const client = [
        "TriggerServerEvent('server:run', 9)", "TriggerServerEvent('local:only', value)",
        "TriggerEvent('local:only', value)", "TriggerEvent('client:run', 42)",
    ].join('\n');
    const consumer = resource('ui', server, client);
    const report = compareResourceApi(before, after, [consumer]);
    assert.deepEqual(report.findings.map(hit => [hit.location.path, hit.location.line, hit.name]), [
        ['cl.lua', 0, 'server:run'], ['cl.lua', 3, 'client:run'], ['sv.lua', 0, 'client:run'], ['sv.lua', 2, 'local:only'],
    ]);
    const other = resource('also-listens', "RegisterNetEvent('server:run', function(id) end)\nAddEventHandler('local:only', function(x) end)");
    const broadcast = compareResourceApi(before, after, [consumer, other]);
    assert.deepEqual(broadcast.findings.map(hit => hit.name), ['client:run', 'client:run']);
    const two = resource('foo', "RegisterServerEvent('both', function(x) end)\nAddEventHandler('both', function(x, y) end)");
    const one = resource('foo', "RegisterNetEvent('both', function(x) end)");
    const stillHandled = compareResourceApi(two, one, [resource('ui', '', "TriggerServerEvent('both', x)")]);
    assert.deepEqual(stillHandled.findings, []);
    assert.deepEqual(compareResourceApi(resource('foo', "RegisterNetEvent('flag')"), resource('foo'), [consumer]).changes, []);
    const nilHandler = resource('foo', "RegisterNetEvent('flag', nil)\nAddEventHandler('none')");
    assert.deepEqual(compareResourceApi(nilHandler, resource('foo'), [consumer]).changes, []);
}

function testPartial(): void {
    const old = resource('foo', "exports('Gone', function() end)");
    const dynamic = resource('foo', "exports(prefix .. 'Gone', fn)");
    const consumer = resource('jobs', "exports.foo:Gone()\nexports[target]:Gone()");
    const partial = compareResourceApi(old, dynamic, [consumer]);
    assert.equal(partial.changes[0].confidence, 'review');
    assert.deepEqual(partial.findings.map(hit => hit.confidence), ['review']);
    assert.ok(partial.notes.some(note => note.includes('Dynamic')));
    const malformed = resource('foo', "exports('uncertain', function(");
    assert.equal(compareResourceApi(old, malformed, [consumer]).findings[0].confidence, 'review');
    const partialInput = resource('foo');
    partialInput.notes.push('One source exceeded the size limit.');
    assert.equal(compareResourceApi(old, partialInput, [consumer]).findings[0].confidence, 'review');
    const shadow = resource('jobs', "local exports = fake\nexports.foo:Gone()");
    assert.deepEqual(compareResourceApi(old, resource('foo'), [shadow]).findings, []);
    const multipleBindings = resource('foo', [
        'local function cb(x) end', 'cb = getCallback()', "exports('Gone', cb)",
    ].join('\n'));
    assert.deepEqual(compareResourceApi(old, multipleBindings, [consumer]).findings, []);
}

export function runResourceApiTests(): void {
    testExports();
    testManifestAndSides();
    testOrderAndTypes();
    testEvents();
    testPartial();
}
