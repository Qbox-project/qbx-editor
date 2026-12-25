import * as assert from 'node:assert/strict';
import { analyzeSqlQueries, buildSqlQuerySchema, mayContainSqlQueries, type SqlQuerySource } from '../../src/sqlQueryAnalysis';

function source(uri: string, text: string, resource?: string): SqlQuerySource {
    return { uri, text, language: uri.endsWith('.lua') ? 'lua' : 'sql', resource };
}
const baseline = source('schema.sql', [
    '-- old documentation: CREATE TABLE ignored (x INT);',
    'CREATE TABLE `vehicles` (`id` INT PRIMARY KEY, plate VARCHAR(16), old_cost DECIMAL(8,2),',
    " retired TEXT DEFAULT 'do not parse ; , ?', CONSTRAINT owner_fk FOREIGN KEY (id) REFERENCES owners (id));",
    'CREATE TABLE owners (id INTEGER, name TEXT);',
].join('\r\n'));
const migration = source('migrations/002.sql', [
    'ALTER TABLE vehicles RENAME COLUMN old_cost TO price;',
    'ALTER TABLE vehicles ADD COLUMN owner_id INT, DROP COLUMN retired;',
    'ALTER TABLE vehicles ADD INDEX vehicles_owner (owner_id);',
].join('\r\n'));
const schema = buildSqlQuerySchema([migration, baseline]);

function columns(text: string, idx = schema, resource?: string) {
    return analyzeSqlQueries(text, idx, resource).diagnostics.filter(d => d.code === 'unknown-column').map(d => text.slice(d.start, d.end));
}
function counts(text: string) {
    return analyzeSqlQueries(text, schema).diagnostics.filter(d => d.code === 'placeholder-arity').map(d => text.slice(d.start, d.end));
}
function testMigrationsAndLinks() {
    const text = [
        "local icon = '🛻'",
        'MySQL.query.await([=[',
        ' SELECT v.plate AS registration, v.typo FROM vehicles AS v',
        ' JOIN owners AS o ON o.id = v.owner_id WHERE v.price > ? ORDER BY registration',
        ']=], { minimum })',
    ].join('\r\n');
    const result = analyzeSqlQueries(text, schema);
    assert.deepEqual(columns(text), ['typo']);
    const sources = new Map([baseline, migration].map(s => [s.uri, s.text]));
    const links = result.definitions.map(({ start, end, target }) =>
        [text.slice(start, end), sources.get(target.uri)!.slice(target.start, target.end)]);
    for (const pair of [['vehicles', '`vehicles`'], ['plate', 'plate'], ['typo', '`vehicles`'], ['owner_id', 'owner_id'], ['price', 'price']]) {
        assert.ok(links.some(link => link[0] === pair[0] && link[1] === pair[1]), `missing link ${pair}`);
    }
    assert.deepEqual(columns("MySQL.update.await('UPDATE vehicles SET old_cost = ?, retired = ? WHERE lost = ?', {1, 2, 3})"), ['old_cost', 'retired', 'lost']);
    assert.deepEqual(columns("exports['qbxsql']:insert_async('INSERT INTO vehicles (plate, number) VALUES (?, ?)', {plate, id})"), ['number']);
    assert.deepEqual(columns("MySQL.Sync.fetchAll('SELECT COUNT(mispelled), plate registration FROM vehicles ORDER BY registration')"), ['mispelled']);
    assert.deepEqual(columns("MySQL.Async.execute('DELETE FROM vehicles WHERE spellink = 4')"), ['spellink']);
    const partial = buildSqlQuerySchema([migration]), lookup = "MySQL.query.await('SELECT owner_id, other FROM vehicles')";
    assert.deepEqual(columns(lookup, partial), []);
    assert.ok(analyzeSqlQueries(lookup, partial).definitions.some(d => lookup.slice(d.start, d.end) === 'owner_id' && d.target.uri === migration.uri));
}
function testLuaSchemas() {
    const lua = source('schema.lua', [
        'local schema = {version=1,tables={homes={columns={["postal-code"]={type="text"},id={type="int"}}, indexes={{columns={"unrelated"}}}}}}',
        'Postgres.Schema.plan.await(schema)',
        'CreateThread(function() Postgres.Schema.ensure.await(schema) end)',
        'QBXSQL.Schema.ensure.await({version=1,tables={homes={columns={mysql_id={type="int"}}}}, migrations={{operations={{type="renameColumn",from="old",to="mysql_id"}}}}})',
        "exports.qbxsql:sqliteEnsureSchema({version=1,tables={prefs={columns={color={type='text'}}}}})",
    ].join('\n'), 'garage');
    const idx = buildSqlQuerySchema([lua, source('second.lua', "SQLite.Schema.ensure.await({version=1,tables={prefs={columns={language={type='text'}}}}})", 'hud')]);
    const pg = "Postgres.query.await([[SELECT \"postal-code\", id, mysql_id, unrelated FROM public.homes]])";
    assert.deepEqual(columns(pg, idx), ['mysql_id', 'unrelated']);
    const ref = analyzeSqlQueries(pg, idx).definitions.find(d => pg.slice(d.start, d.end) === '\"postal-code\"')!.target;
    assert.equal(lua.text.slice(ref.start, ref.end), 'postal-code');
    assert.deepEqual(columns("MySQL.query.await('SELECT mysql_id, old, id FROM homes')", idx), ['old', 'id']);
    const sqlite = "SQLite.query.await('SELECT rowid, color, language FROM prefs')";
    assert.deepEqual(columns(sqlite, idx, 'garage'), ['language']);
    assert.deepEqual(columns(sqlite, idx, 'hud'), ['color']);
    assert.deepEqual(columns(sqlite, idx), []);
}
function testInlineDdlAndOffsets() {
    const lua = source('init.lua', [
        "MySQL.query.await([=[\r\n CREATE TABLE boats (id INT)\r\n]=])",
        'MySQL.query.await("ALTER TABLE boats ADD COLUMN na\\x6de TEXT")',
    ].join('\r\n'));
    const idx = buildSqlQuerySchema([lua]);
    const text = String.raw`MySQL.query.await("SELECT '🛶', n\x61me, b\u{61}d FROM \z
       boats WHERE id = ? -- \xF0\x9F\x9B\xB6"
       , {})`;
    const result = analyzeSqlQueries(text, idx);
    assert.deepEqual(columns(text, idx), [String.raw`b\u{61}d`]);
    const name = result.definitions.find(d => text.slice(d.start, d.end) === String.raw`n\x61me`)!.target;
    assert.equal(lua.text.slice(name.start, name.end), String.raw`na\x6de`);
    assert.equal(result.diagnostics[1].start, text.indexOf('?'));
    const utf8 = String.raw`MySQL.query.await("SELECT '\xF0\x9F\x9B\xB6', wrong FROM boats")`;
    assert.deepEqual(columns(utf8, idx), ['wrong']);
}
function testParameterCounts() {
    assert.deepEqual(counts("MySQL.scalar.await([[SELECT '?', `?`, '?' /* ? */ FROM vehicles WHERE id = ? AND ?? = ? -- ?\n]], {id, col})"), ['?']);
    assert.deepEqual(counts("Postgres.query.await([[SELECT $$ $55 $$, '$9', $2::int, $2, $1, doc ? 'key' /* $8 */]], {1})"), ['$2']);
    assert.deepEqual(counts("exports.qbxsql:postgresExecute('SELECT $2, $1, $2', { 8, 9 })"), []);
    assert.deepEqual(counts("exports.qbxsql:sqliteQuery('SELECT ?', {1,2})"), ['{1,2}']);
    assert.deepEqual(counts("MySQL.Sync.fetchAll('SELECT @owner, @owner, :id', { ['@owner']=x })"), [':id']);
    assert.deepEqual(counts("MySQL.query.await('SELECT @id, :plate', {id=i, plate=p})"), []);
    assert.deepEqual(counts("MySQL.scalar.await('SELECT ?', { [1]=5 })"), []);
    assert.deepEqual(counts("MySQL.query.await('SELECT ?, ?', { v, call(a, b) })"), []);
    assert.deepEqual(counts("MySQL.query.await('SELECT ?, ?', { (call(a, b)) })"), ['?']);
    assert.deepEqual(counts("MySQL.query.await('SELECT ?', { ... })"), []);
    assert.deepEqual(counts("MySQL.query.await('SELECT ?, ?', args)"), []);
    assert.deepEqual(counts("MySQL.query.await('SELECT ?', function(rows) print(rows) end)"), ['?']);
    assert.deepEqual(counts("MySQL.prepare.await('SELECT ?, ?', {{1,2}, {3,4}, {5}})"), ['{5}']);
    assert.deepEqual(counts("MySQL.prepare.await('SELECT ?, ?', {row})"), []);
    assert.deepEqual(counts("MySQL.transaction.await({{'SELECT ?', {1}}, {query='SELECT ?, ?', values={2}}, 'SELECT ?'}, {9})"), ['?']);
    assert.deepEqual(counts("MySQL.Async.store('SELECT ?')"), []);
}
function testAmbiguityAndNonCode() {
    const query = "MySQL.query.await('SELECT missing FROM vehicles')";
    assert.deepEqual(columns(query, buildSqlQuerySchema([baseline, source('other.sql', 'CREATE TABLE vehicles (other text);')])), []);
    assert.deepEqual(columns(query, buildSqlQuerySchema([baseline, source('ext.sql', 'ALTER TABLE vehicles INHERIT fleet;')])), []);
    assert.deepEqual(columns(query, buildSqlQuerySchema([source('partial.sql', 'CREATE TABLE vehicles (LIKE fleet INCLUDING ALL, label text);')])), []);
    const computed = source('schema.lua', "QBXSQL.Schema.ensure.await({tables={vehicles={columns={id={}, [setting]={}}}}})");
    assert.deepEqual(columns(query, buildSqlQuerySchema([computed])), []);
    const modified = source('schema.lua', "local spec = {tables={vehicles={columns={id={}}}}}\nspec.tables.vehicles.columns.extra = {}\nQBXSQL.Schema.ensure.await(spec)");
    assert.deepEqual(columns(query, buildSqlQuerySchema([modified])), []);
    assert.deepEqual(columns("MySQL.query.await('SELECT maybe, owners.id FROM vehicles JOIN owners ON owners.id=vehicles.id')"), []);
    assert.deepEqual(columns("MySQL.query.await('WITH vehicles AS (SELECT value FROM items) SELECT missing FROM vehicles')"), []);
    assert.deepEqual(columns("MySQL.query.await('SELECT missing FROM vehicles UNION SELECT missing FROM others')"), []);
    assert.deepEqual(columns("MySQL.query.await('SELECT missing FROM vehicles' .. suffix)"), []);
    assert.deepEqual(columns("--[=[\n" + query + "\n]=]\nprint([=[" + query + "]=])\nthing." + query), []);
    assert.deepEqual(columns("local db = exports.oxmysql\ndb:query('SELECT nope FROM vehicles')"), ['nope']);
    assert.deepEqual(columns("local read = MySQL.query.await\nread('SELECT nope FROM vehicles')"), ['nope']);
    assert.deepEqual(columns("local MySQL = other\n" + query), []);
    assert.deepEqual(columns("local sql = MySQL.query.await\nsql = custom\nsql('SELECT nope FROM vehicles')"), []);
    assert.deepEqual(columns("local sql = MySQL.query.await\nsql, x = custom, nil\nsql('SELECT nope FROM vehicles')"), []);
    const mixedCase = buildSqlQuerySchema([source('pg.sql', 'CREATE TABLE \"Shops\" (\"TaxRate\" FLOAT, OPEN BOOLEAN);')]);
    assert.deepEqual(columns("Postgres.query.await([[SELECT taxrate, \"TaxRate\", OPEN FROM \"Shops\"]])", mixedCase), ['taxrate']);
    assert.deepEqual(columns("Postgres.query.await([[SELECT taxrate FROM shops]])", mixedCase), []);
    const limited = buildSqlQuerySchema([baseline, source('large.lua', 'QBXSQL.Schema.ensure.await(' + '1,'.repeat(105_000) + '1)')]);
    assert.equal(limited.partial, true);
    assert.deepEqual(columns(query, limited), []);
}
export function runSqlQueryAnalysisTests(): void {
    for (const text of [
        "exports('getVehicle', lookup)", 'exports.qbx_core:GetPlayer(source)', "exports['inventory']:get('oxmysql')",
        "exports('qbxsql', callback)", "-- MySQL.query.await('SELECT 1')\nexports.inventory:getItem(id)",
        String.raw`exports['qbx\x5fcore']:GetPlayer(source)`,
    ]) { assert.equal(mayContainSqlQueries(text), false, text); }
    for (const text of [
        'local read = MySQL.query.await', 'Postgres.scalar.await', 'SQLite.execute', 'QBXSQL.Schema.ensure',
        'local db = exports.qbxsql', "exports -- adapter\n . oxmysql:query()", "exports['mysql-async']:mysql_insert()",
        'exports[ [=[ghmattimysql]=] ]:execute()', String.raw`exports['q\x62xsql']:sqliteQuery()`,
        String.raw`local api = exports; api['\111xmysql']:query()`,
    ]) { assert.equal(mayContainSqlQueries(text), true, text); }
    testMigrationsAndLinks();
    testLuaSchemas();
    testInlineDdlAndOffsets();
    testParameterCounts();
    testAmbiguityAndNonCode();
}
