import * as assert from 'node:assert/strict';
import { clientConfigWarning, configVisibility, convarInclude, convarReads, groupConvars, inspectConvarConfig } from '../../src/convar';
import { buildResourceLuaSources } from '../../src/resourceLuaSources';

export async function runConvarTests(): Promise<void> {
    const snapshot = buildResourceLuaSources(new Map([
        ['fxmanifest.lua', "client_scripts {'client/*.lua'}\nserver_script 'server.lua'\nshared_script 'shared.lua'"],
        ['client/main.lua', [
            "-- GetConvar('comment','fake')", "local text = [[GetConvar('string','fake')]]",
            "local rate = GetConvarFloat(\n 'Garage:Rate', -.25)", "local on = GetConvarBool('garage:on', true)",
            "local label = GetConvar('name', [=[North \"lot\"]=])", "local fallback = GetConvar('empty', '')",
            "GetConvar('expr', GetConvar('nested', 'a'))", "GetConvar('sv_stateBagStrictMode', '0')",
            "GetConvar('mysql_connection_string', 'private-client-default')",
            "GetConvar(variable, '')", "GetConvar('computed' .. id, '')", "object.GetConvar('member', '')",
        ].join('\n')],
        ['server.lua', "GetConvarInt('Garage:Rate', 42)\nGetConvar('dsn', 'mysql://alice:private-dsn@localhost/db')"],
        ['shared.lua', "GetConvar('sharedOnly', 'no')"],
        ['other.lua', "GetConvar('unknownSide', replacement)"],
    ]));
    const reads = snapshot.scripts.flatMap(script => convarReads(script, 'garage'));
    assert.deepEqual(reads.filter(read => read.name === 'Garage:Rate').map(read => [read.getter, read.side, read.fallback]),
        [['GetConvarFloat', 'client', '-.25'], ['GetConvarInt', 'server', '42']]);
    assert.deepEqual(reads.filter(read => ['expr', 'nested', 'empty', 'name', 'garage:on'].includes(read.name)).map(read => read.fallback),
        ['true', '"North \\"lot\\""', '""', 'computed in Lua', '"a"']);
    assert.ok(!reads.some(read => ['comment', 'string', 'member', 'computed'].includes(read.name)));
    assert.equal(reads.find(read => read.name === 'unknownSide')?.side, 'unknown');
    assert.equal(reads.find(read => read.name === 'sharedOnly')?.side, 'shared');
    const location = reads.find(read => read.getter === 'GetConvarFloat')!;
    const lua = snapshot.scripts.find(script => script.path === location.path)!.source;
    assert.equal(lua.slice(location.start, location.end), "'Garage:Rate'");
    assert.equal(lua.slice(location.cursorStart, location.cursorEnd), "GetConvarFloat(\n 'Garage:Rate', -.25)");

    const files = new Map([
        ['server.cfg', '\uFEFFset garage:rate 1; exec cfg/garage.cfg\r\nset garage:rate 4; exec cfg/repeat.cfg\r\nexec cfg/repeat.cfg\r\nset sharedOnly true\nset unknownSide true\nset sv_stateBagStrictMode 1\nsv_licenseKey private-license\nset steam_webApiKey private-steam\nset mysql_connection_string private-cfg\nset\u00a0extra \"space\u00a0kept\"'],
        ['cfg/garage.cfg', 'sets GARAGE:RATE \"two; # lots\" # note\nexec @garage/default.cfg'],
        ['resources/[qbx]/garage/default.cfg', 'set garage:rate 3\nsetr garage:on false\nset garage:on true'],
        ['cfg/repeat.cfg', 'seta history repeated\nhistory latest'],
    ]);
    const visits: string[] = [];
    const mounts = new Map([['garage', 'resources/[qbx]/garage']]);
    async function read(file: string) {
        visits.push(file);
        const source = files.get(file);
        if (source === undefined) { throw new Error('Missing fixture'); }
        return source;
    }
    const config = await inspectConvarConfig('server.cfg', read, mounts);
    assert.equal(config.complete, true, config.notes.join('\n'));
    assert.deepEqual(visits, ['server.cfg', 'cfg/garage.cfg', 'resources/[qbx]/garage/default.cfg', 'cfg/repeat.cfg', 'cfg/repeat.cfg']);
    const groups = groupConvars(reads, config.declarations), rate = groups.get('garage:rate')!;
    assert.deepEqual(rate.declarations.map(site => [site.command, site.value, site.line]), [
        ['set', '"1"', 0], ['sets', '"two; # lots"', 0], ['set', '"3"', 0], ['set', '"4"', 1],
    ]);
    assert.equal(groups.get('history')!.declarations.length, 4);
    assert.equal(groups.get('extra')!.declarations[0].value, '"space\u00a0kept"');
    assert.equal(configVisibility(rate, true), 'Server info · no setr in config');
    assert.equal(clientConfigWarning(rate, true), true);
    for (const key of ['sharedonly', 'unknownside', 'garage:on', 'empty', 'sv_statebagstrictmode']) {
        assert.equal(clientConfigWarning(groups.get(key)!, true), false, key);
    }
    assert.equal(configVisibility(groups.get('garage:on')!, true), 'Replication requested by setr');
    assert.doesNotMatch(JSON.stringify([...groups.values()]), /private-(client|dsn|cfg|license|steam)/);

    files.set('bad.cfg', 'exec bad.cfg; exec ../outside.cfg; exec https://example.invalid/x.cfg; exec $dynamic.cfg; exec missing.cfg\nsetr $unknown yes\nvstr commands\nset garage:rate 5');
    visits.length = 0;
    const partial = await inspectConvarConfig('bad.cfg', read);
    assert.deepEqual(visits, ['bad.cfg', 'missing.cfg']);
    assert.equal(partial.complete, false);
    assert.match(partial.notes.join('\n'), /recursive exec/);
    assert.equal(clientConfigWarning(rate, partial.complete), false);
    assert.equal(partial.declarations.at(-1)?.value, '"5"');
    files.set('unfinished.cfg', 'set value "unterminated\u00a0text; setr another true');
    const unfinished = await inspectConvarConfig('unfinished.cfg', read);
    assert.equal(unfinished.complete, false);
    assert.equal(unfinished.declarations.length, 0);
    for (const target of ['\\\\share\\remote.cfg', 'C:\\other.cfg', '/etc/server.cfg', 'file.cfg:stream.cfg', '@absent/file.cfg']) {
        assert.equal(convarInclude(target, mounts), undefined);
    }
    files.set('repeat.cfg', 'exec other.cfg; exec other.cfg');
    files.set('other.cfg', 'exec third.cfg; exec third.cfg');
    files.set('third.cfg', 'set foo bar');
    assert.equal((await inspectConvarConfig('repeat.cfg', read)).declarations.length, 4);
}
