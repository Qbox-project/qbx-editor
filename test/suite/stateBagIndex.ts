import * as assert from 'node:assert/strict';
import { buildResourceLuaSources, type ResourceLuaScript } from '../../src/resourceLuaSources';
import { buildStateBagIndex, searchStateBagIndex, stateBagReferenceLabel } from '../../src/stateBagIndex';

function inspect(lines: string[]) {
    const script: ResourceLuaScript = { path: 'logic/test.lua', source: lines.join('\r\n'), side: 'shared' };
    const notes: string[] = [];
    const index = buildStateBagIndex({ scripts: [script], manifestExports: [], notes: [] }, notes);
    assert.deepEqual(notes, []);
    for (const ref of index) {
        assert.equal(ref.path, script.path);
        assert.equal(ref.side, script.side);
        const prefix = script.source.slice(0, ref.start).split('\r\n');
        assert.equal(ref.line, prefix.length - 1);
        assert.equal(ref.column, prefix.at(-1)!.length);
    }
    return index;
}

function testAccesses(): void {
    const lines = [
        "local read = Player(getSource(1, 2)).state['status:cuffed?']",
        "Entity(vehicle).state.status = read",
        "LocalPlayer.state:set('job.grade', f({ 2, 1 }), true)",
        "GlobalState:set([=[job:leader]=], {x = 0}, false)",
        "GlobalState.shallow.child = read",
        "GlobalState['a'], GlobalState.b = Player(id).state.a, LocalPlayer.state.b",
        "GlobalState.count += GlobalState['step']",
        "local a = LocalPlayer.state['key:' .. id]",
        "Entity(vehicle).state:set(key, nested(one, two), isOwner())",
        "Player(id).state:set('omitted', value)",
        "print('🦉', GlobalState[ [=[déjà:!]=] ])",
        "local a = LocalPlayer.state:get('unsupported')",
        "if data?.settings?[key] then print(Player(source)?.state?['optional']) end",
    ];
    const index = inspect(lines);
    assert.deepEqual(index.map(ref => [ref.bag, ref.key, ref.operation, ref.replication]), [
        ['Player', 'status:cuffed?', 'read', undefined],
        ['Entity', 'status', 'write', 'default'],
        ['LocalPlayer', 'job.grade', 'write', 'explicit true'],
        ['GlobalState', 'job:leader', 'write', 'explicit false'],
        ['GlobalState', 'shallow', 'read', undefined],
        ['GlobalState', 'a', 'write', 'default'], ['GlobalState', 'b', 'write', 'default'],
        ['Player', 'a', 'read', undefined], ['LocalPlayer', 'b', 'read', undefined],
        ['GlobalState', 'count', 'read', undefined], ['GlobalState', 'count', 'write', 'default'],
        ['GlobalState', 'step', 'read', undefined],
        ['LocalPlayer', undefined, 'read', undefined], ['Entity', undefined, 'write', 'dynamic'],
        ['Player', 'omitted', 'write', 'omitted'], ['GlobalState', 'déjà:!', 'read', undefined],
        ['Player', 'optional', 'read', undefined],
    ]);
    const source = lines.join('\r\n');
    assert.deepEqual(index.map(ref => source.slice(ref.start, ref.end)), [
        "'status:cuffed?'", 'status', "'job.grade'", '[=[job:leader]=]', 'shallow',
        "'a'", 'b', 'a', 'b', 'count', 'count', "'step'", "'key:' .. id", 'key', "'omitted'", '[=[déjà:!]=]', "'optional'",
    ]);
    assert.deepEqual(index.filter(ref => ref.keyKind === 'dynamic').map(ref => ref.line), [7, 8]);
}

function testHandlersAndSearch(): void {
    const index = inspect([
        "AddStateBagChangeHandler('inv:lock', 'entity:42', function(bagName, key, value, reserved, replicated)",
        "    if replicated then GlobalState.audit = value end",
        "end)",
        "local observe = AddStateBagChangeHandler",
        "observe(nil, nil, listener)",
        "observe('inv:lock', bagId, listener)",
        "observe(key .. ':item', 'player:9', listener)",
        "observe('nil', 'nil', listener)",
        "observe('*', '', listener)",
        "local key, filter, flag = 'name:test', nil, false",
        "observe(key, filter, listener)",
        "LocalPlayer.state:set(key, 1, flag)",
    ]);
    assert.deepEqual(index.filter(ref => ref.operation === 'handler').map(ref =>
        [ref.keyKind, ref.key, ref.bagFilterKind, ref.bagFilter, ref.replication]), [
        ['literal', 'inv:lock', 'literal', 'entity:42', undefined],
        ['wildcard', undefined, 'wildcard', undefined, undefined],
        ['literal', 'inv:lock', 'dynamic', undefined, undefined],
        ['dynamic', undefined, 'literal', 'player:9', undefined],
        ['literal', 'nil', 'literal', 'nil', undefined],
        ['literal', '*', 'literal', '', undefined],
        ['literal', 'name:test', 'wildcard', undefined, undefined],
    ]);
    assert.deepEqual(index.filter(ref => ref.operation === 'write').map(ref => [ref.key, ref.replication]),
        [['audit', 'default'], ['name:test', 'explicit false']]);
    assert.match(stateBagReferenceLabel(index[0]), /shared.*handler.*inv:lock.*entity:42.*logic\/test\.lua:1:26/);
    assert.deepEqual(searchStateBagIndex(index, 'INV:LOCK').map(ref => ref.line), [0, 5]);
    assert.deepEqual(searchStateBagIndex(index, 'all keys').map(ref => ref.line), [4]);
    assert.deepEqual(searchStateBagIndex(index, 'unknown:filter'), []);
}

function testAliasesAndShadowing(): void {
    const index = inspect([
        "local Player = Player",
        "local player = Player(source)",
        "local state, global = player['state'], GlobalState",
        "local second = (state)",
        "do local state = {}; state.ignored = true; print(second.kept) end",
        "local middle = {state = {}; GlobalState = {foo = 'fake'}, [global.lookup] = 2}",
        "state['outer'] = middle",
        "local function nested(state, LocalPlayer)",
        "    state.shadow = 1; LocalPlayer.state.fake = true; print(second.captured)",
        "end",
        "for state, GlobalState in pairs(list) do state.shadow = true; GlobalState.fake = true end",
        "repeat local GlobalState = {}; GlobalState.x = 1 until GlobalState.x",
        "state, other = {}, state.previous",
        "state.stale = true",
        "second.validCopy = true",
        "local stale = Entity(vehicle).state",
        "CreateThread(function() print(stale.later) end)",
        "stale = {}; stale.lost = 2",
        "local branch = LocalPlayer.state",
        "if flag then branch = {} end; branch.uncertain = 1",
        "local loop = GlobalState",
        "while keep do print(loop.uncertain); loop = other end",
        "local onlyIf = flag and Entity(vehicle).state; onlyIf.uncertain = true",
        "local wrapper = Entity; local holder = wrapper(vehicle); local bag = holder.state",
        "local setter = bag.set; setter(bag, 'alias:set', {x = 1}, true)",
        "bag.set(bag, 'dot:set', 1, false)",
        "bag.set = 3",
        "local function shadows(Player, Entity, AddStateBagChangeHandler)",
        "    Player(source).state.fake = 3; Entity(v).state.fake = 1; AddStateBagChangeHandler('fake', nil, listener)",
        "end",
        "do local _ENV = {}; GlobalState.fake = 3 end",
        "Entity = customEntity; Entity(v).state.fake = 2",
    ]);
    assert.deepEqual(index.map(ref => [ref.bag, ref.key, ref.operation]), [
        ['Player', 'kept', 'read'], ['GlobalState', 'lookup', 'read'], ['Player', 'outer', 'write'],
        ['Player', 'captured', 'read'], ['Player', 'previous', 'read'], ['Player', 'validCopy', 'write'],
        ['Entity', 'alias:set', 'write'], ['Entity', 'dot:set', 'write'], ['Entity', 'set', 'write'],
    ]);
}

function testNonCodeAndSides(): void {
    const fixture = [
        "-- LocalPlayer.state.comment = 1",
        "--[=[ AddStateBagChangeHandler('block', nil, cb) ]=]",
        "/* GlobalState.block = false */",
        "local msg = [[Entity(x).state:set('quoted', 1, true)]]",
        "local text = \"Player(source).state.text -- \\\"escaped\\\"\"",
        "local hash = `GlobalState.hash`",
        "other.GlobalState.fake = true; other:Player(x).state.fake = 1",
        "local shape = { Player = f, GlobalState = {flag = true}, AddStateBagChangeHandler = cb }",
        "shape.AddStateBagChangeHandler('fake', nil, cb); shape.Player().state.fake = 1",
        "local Marker = GlobalState.flag",
    ].join('\n');
    const snapshot = buildResourceLuaSources(new Map([
        ['fxmanifest.lua', "client_script 'cli.lua'\nserver_script 'sv.lua'\nshared_script 'common.lua'"],
        ['cli.lua', fixture], ['sv.lua', 'GlobalState.flag = false'],
        ['common.lua', 'GlobalState.flag = true'], ['spare.lua', "GlobalState.flag = '?'"],
        ['broken.lua', 'local state = GlobalState\nif flag then'],
    ]));
    const notes: string[] = [], index = buildStateBagIndex(snapshot, notes);
    assert.deepEqual(index.map(ref => [ref.path, ref.side, ref.key, ref.operation, ref.replication]), [
        ['cli.lua', 'client', 'flag', 'read', undefined], ['common.lua', 'shared', 'flag', 'write', 'default'],
        ['spare.lua', 'unknown', 'flag', 'write', 'default'], ['sv.lua', 'server', 'flag', 'write', 'default'],
    ]);
    assert.equal(notes.length, 1);
    assert.match(notes[0], /broken\.lua/);
}

function testControlFlow(): void {
    const index = inspect([
        "local branch, loop = GlobalState, LocalPlayer.state",
        "if a then if b then branch = {} end elseif branch.condition then print(branch.before) else print(branch.alternative) end",
        "print(branch.after)",
        "while keep do print(loop.each) end; loop = {}",
        "local looping = GlobalState; while keep do print(looping.stale); if a then looping = other end end",
        "local kept = GlobalState; local copy = kept; kept = {}; RegisterCommand('test', function() print(copy.closure) end)",
        "local raw = {}; Entity(raw).state.ordinary = true",
        "do local _ENV = {}; AddStateBagChangeHandler = ordinary end; AddStateBagChangeHandler('outer', nil, cb)",
        "local global = GlobalState; _ENV['GlobalState'] = {}; GlobalState.stale = true; print(global.copy)",
        "do local Entity = ordinaryEntity; _G.Entity = ordinaryEntity end; print(Entity(v).state.stale)",
    ]);
    assert.deepEqual(index.map(ref => ref.key), ['condition', 'before', 'alternative', 'each', 'closure', 'outer', 'copy']);
    const goto = inspect([
        "local alias = GlobalState",
        "::retry:: print(alias.uncertain)",
        "alias = {}; if keep then goto retry end",
    ]);
    assert.deepEqual(goto, []);
}

export function runStateBagIndexTests(): void {
    testAccesses();
    testHandlersAndSearch();
    testAliasesAndShadowing();
    testNonCodeAndSides();
    testControlFlow();
}
