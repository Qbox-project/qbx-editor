import type { ResourceLuaToken } from './manifestLite';
import { SqlLuaDocument, mayContainSqlQueries, type DatabaseCall, type TokenRange } from './sqlQueryLua';
import { identifier, identifierKey, keyword, luaStringRange, sqlTokens, symbol, tableName, type Dialect, type Span, type SqlToken } from './sqlQueryTokens';

export interface SqlQuerySource { uri: string; text: string; language: 'lua' | 'sql'; resource?: string }
export interface SqlTarget extends Span { uri: string }
interface SchemaTable {
    name: string;
    target: SqlTarget;
    complete: boolean;
    columns: Map<string, SqlTarget>;
}
interface TableEvent {
    dialect?: Dialect;
    resource?: string;
    name: string;
    target: SqlTarget;
    relationTarget?: SqlTarget;
    table?: SchemaTable;
    add?: string;
    drop?: string;
    uncertain?: boolean;
}

export function mayContainSqlSchema(source: SqlQuerySource): boolean {
    if (source.language === 'sql') { return /\b(?:CREATE|ALTER|DROP|RENAME)\b/i.test(source.text); }
    return mayContainSqlQueries(source.text) && /Schema|\b(?:CREATE|ALTER|DROP|RENAME)\b|\\|\[=+\[/i.test(source.text);
}

function declarativeTables(doc: SqlLuaDocument, call: DatabaseCall, source: SqlQuerySource, events: TableEvent[]) {
    function field(span: TokenRange | undefined, name: string) {
        const fields = doc.tableFields(span);
        if (!fields) { return undefined; }
        let value: TokenRange | undefined;
        for (const entry of fields) {
            const keyed = doc.keyed(entry);
            if (!keyed) { return undefined; }
            if (keyed.key.text === name) { if (value) { return undefined; } value = keyed.value; }
        }
        return value;
    }
    function target(key: ResourceLuaToken) {
        const range = key.kind === 'string' ? luaStringRange(source.text, key)({ start: 0, end: key.text.length }) : key;
        return { uri: source.uri, start: range.start, end: range.end };
    }
    const arg = call.arguments[0], ref = doc.literal(arg);
    const root = ref?.kind === 'name' ? doc.schemaValues.get(ref.text) : arg;
    const tables = doc.tableFields(field(root, 'tables'));
    if (!tables || tables.some(t => !doc.keyed(t))) { return; }
    for (const t of tables) {
        const entry = doc.keyed(t)!;
        const location = target(entry.key);
        const columns = new Map<string, SqlTarget>();
        const list = doc.tableFields(field(entry.value, 'columns'));
        let complete = !!list?.length;
        for (const c of list ?? []) {
            const column = doc.keyed(c);
            if (!column || column.key.kind === 'number') { complete = false; continue; }
            const name = column.key.text;
            if (columns.has(name)) { complete = false; continue; }
            columns.set(name, target(column.key));
        }
        const name = entry.key.text;
        events.push({ name, resource: source.resource, dialect: call.dialect, target: location, table: { name, target: location, columns, complete } });
    }
}

function commaGroups(tokens: SqlToken[], first: number, after: number): SqlToken[][] | undefined {
    const groups: SqlToken[][] = [];
    let depth = 0, start = first;
    for (let n = first; n < after; n++) {
        if (symbol(tokens[n], '(')) { depth++; }
        else if (symbol(tokens[n], ')')) { if (--depth < 0) { return undefined; } }
        else if (!depth && symbol(tokens[n], ',')) { groups.push(tokens.slice(start, n)); start = n + 1; }
    }
    if (depth) { return undefined; }
    groups.push(tokens.slice(start, after));
    return groups;
}
const constraints = ['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK', 'INDEX', 'KEY', 'FULLTEXT', 'SPATIAL', 'EXCLUDE'];

function readDdl(tokens: SqlToken[], source: SqlQuerySource, events: TableEvent[], mapped: (s: Span) => Span, dialect?: Dialect) {
    const target = (token: SqlToken): SqlTarget => ({ uri: source.uri, ...mapped({ start: token.start, end: token.end }) });
    let i = 1;
    const create = keyword(tokens[0], 'CREATE'), alter = keyword(tokens[0], 'ALTER');
    const rename = keyword(tokens[0], 'RENAME');
    if (!create && !alter && !rename && !keyword(tokens[0], 'DROP')) { return; }
    if (keyword(tokens[i], 'TEMPORARY', 'TEMP', 'UNLOGGED')) { i++; }
    if (!keyword(tokens[i++], 'TABLE')) { return; }
    if (keyword(tokens[i], 'IF')) { i++; if (keyword(tokens[i], 'NOT')) { i++; } if (!keyword(tokens[i++], 'EXISTS')) { return; } }
    if (keyword(tokens[i], 'ONLY')) { i++; }
    const relation = tableName(tokens, i);
    if (!relation) { return; }
    const name = relation.name, location = target(relation.token);
    const base = { name, target: location, relationTarget: location, dialect, resource: source.resource };
    i = relation.next;
    if (create) {
        const columns = new Map<string, SqlTarget>();
        let end = i + 1, depth = 1;
        if (symbol(tokens[i], '(')) {
            while (depth && end < tokens.length) {
                if (symbol(tokens[end], '(')) { depth++; } else if (symbol(tokens[end], ')')) { depth--; }
                end++;
            }
        }
        const items = !depth ? commaGroups(tokens, i + 1, end - 1) : undefined;
        let complete = !!items && !tokens.slice(end).some(t => keyword(t, 'INHERITS', 'AS', 'LIKE', 'SELECT', 'PARTITION'));
        for (const item of items ?? []) {
            if (keyword(item[0], ...constraints)) { continue; }
            if (!identifier(item[0]) || keyword(item[0], 'LIKE', 'PERIOD') || columns.has(identifierKey(item[0]))) { complete = false; continue; }
            columns.set(identifierKey(item[0]), target(item[0]));
        }
        events.push({ ...base, table: { name, target: location, columns, complete } });
        return;
    }
    if (!alter) {
        events.push({ ...base, uncertain: true });
        for (let n = i; n < tokens.length; n++) {
            if (symbol(tokens[n], ',') || keyword(tokens[n], 'TO')) {
                const other = tableName(tokens, n + 1);
                if (other) { events.push({ ...base, name: other.name, uncertain: true }); }
            }
        }
        return;
    }
    for (const part of commaGroups(tokens, i, tokens.length) ?? [[]]) {
        let n = 1;
        if (keyword(part[n], ...constraints)) { continue; }
        if (keyword(part[n], 'COLUMN')) { n++; }
        if (keyword(part[n], 'IF')) { n++; if (keyword(part[n], 'NOT')) { n++; } if (keyword(part[n], 'EXISTS')) { n++; } }
        const column = part[n];
        if (keyword(part[0], 'ADD') && identifier(column) && keyword(column, ...constraints)) { continue; }
        if (keyword(part[0], 'ADD') && identifier(column) && part[n + 1]) {
            events.push({ ...base, add: identifierKey(column), target: target(column) });
        } else if (keyword(part[0], 'DROP') && identifier(column)) {
            events.push({ ...base, drop: identifierKey(column), target: target(column) });
        } else if (keyword(part[0], 'RENAME', 'CHANGE') && identifier(column) && !keyword(column, 'TO', 'AS')) {
            const next = part[n + (keyword(part[n + 1], 'TO') ? 2 : 1)];
            if (identifier(next)) { events.push({ ...base, drop: identifierKey(column), add: identifierKey(next), target: target(next) }); }
            else { events.push({ ...base, uncertain: true }); }
        } else if (!keyword(part[0], 'MODIFY', 'ALTER', 'ALGORITHM', 'LOCK', 'OWNER', 'VALIDATE')) {
            events.push({ ...base, uncertain: true });
            if (keyword(part[0], 'RENAME') && keyword(column, 'TO', 'AS')) {
                const renamed = tableName(part, n + 1);
                if (renamed) { events.push({ ...base, name: renamed.name, uncertain: true }); }
            }
        }
    }
}

function ddl(sql: string, source: SqlQuerySource, events: TableEvent[], mapped: (s: Span) => Span, dialect?: Dialect) {
    if (!/\b(?:CREATE|ALTER|DROP|RENAME)\b/i.test(sql)) { return; }
    const tokens = sqlTokens(sql, dialect);
    if (!tokens) { return; }
    let start = 0;
    for (let n = 0; n <= tokens.length; n++) {
        if (n === tokens.length || symbol(tokens[n], ';')) {
            readDdl(tokens.slice(start, n), source, events, mapped, dialect);
            start = n + 1;
        }
    }
}

/** Multiple declarations, unsupported mutations and unordered migrations touching the same column have no definite target. */
export class SqlQuerySchema {
    private readonly cache = new Map<string, SchemaTable | undefined>();
    constructor(private readonly events: Map<string, TableEvent[]>, readonly partial: boolean) {}
    resolve(relation: string, dialect: Dialect, resource?: string): SchemaTable | undefined {
        const normalize = (id: string) => dialect === 'postgres' ? id : id.toLowerCase();
        let name = normalize(relation);
        const cacheKey = JSON.stringify([name, dialect, resource]);
        if (this.cache.has(cacheKey)) { return this.cache.get(cacheKey); }
        if ((dialect === 'sqlite' && name.startsWith('main.')) || (dialect === 'postgres' && name.startsWith('public.'))) {
            name = name.slice(name.indexOf('.') + 1);
        }
        const keys = [name];
        if (!name.includes('.') && dialect !== 'mysql') { keys.push((dialect === 'sqlite' ? 'main.' : 'public.') + name); }
        const rows = keys.flatMap(key => this.events.get(key.toLowerCase()) ?? [])
            .filter(e => keys.includes(normalize(e.name)) && (!e.dialect || e.dialect === dialect)
                && (dialect !== 'sqlite' || resource === undefined || !e.resource || e.resource === resource));
        const tables = rows.filter(e => e.table);
        let resolved: SchemaTable | undefined;
        const addition = rows.find(row => row.add && row.relationTarget);
        const table = tables[0]?.table ?? (addition && { name, target: addition.relationTarget!, complete: false, columns: new Map<string, SqlTarget>() });
        if (table && tables.length <= 1 && !rows.some(e => e.uncertain)) {
            const columns = new Map<string, SqlTarget>();
            const touched = new Map<string, string>();
            let complete = table.complete;
            for (const [col, target] of table.columns) {
                const key = normalize(col);
                if (columns.has(key)) { complete = false; touched.set(key, ''); }
                columns.set(key, target);
            }
            for (const row of rows) {
                if (row.table) { continue; }
                for (const id of [row.drop, row.add]) {
                    if (!id) { continue; }
                    const col = normalize(id);
                    if (touched.has(col) && touched.get(col) !== row.target.uri) { complete = false; touched.set(col, ''); }
                    else { touched.set(col, row.target.uri); }
                }
                if (row.drop) { columns.delete(normalize(row.drop)); }
                if (row.add) { columns.set(normalize(row.add), row.target); }
            }
            for (const [col, uri] of touched) { if (!uri) { columns.delete(col); } }
            resolved = { ...table, columns, complete };
        }
        // Cache only indexed names. Open documents may contain arbitrary text across many edits.
        if (rows.length) { this.cache.set(cacheKey, resolved); }
        return resolved;
    }
}

export function buildSqlQuerySchema(sources: readonly SqlQuerySource[]): SqlQuerySchema {
    const events: TableEvent[] = [];
    let partial = false;
    for (const source of sources) {
        if (!mayContainSqlSchema(source)) { continue; }
        if (source.language === 'sql') { ddl(source.text, source, events, s => s); continue; }
        let doc: SqlLuaDocument;
        try { doc = new SqlLuaDocument(source.text); }
        catch (error) {
            if (!(error instanceof RangeError)) { throw error; }
            partial = true; continue;
        }
        const seen = new Set<string>();
        for (const call of doc.calls) {
            const arg = call.arguments[0], token = doc.literal(arg);
            if (call.kind === 'schema') {
                const id = call.dialect + ':' + (doc.schemaValues.get(token?.text ?? '')?.first ?? arg.first);
                if (!seen.has(id)) { declarativeTables(doc, call, source, events); seen.add(id); }
            } else if (token?.kind === 'string') { ddl(token.text, source, events, luaStringRange(doc.source, token), call.dialect); }
        }
    }
    const byName = new Map<string, TableEvent[]>();
    for (const event of events) {
        const key = event.name.toLowerCase(), entries = byName.get(key);
        if (entries) { entries.push(event); } else { byName.set(key, [event]); }
    }
    return new SqlQuerySchema(byName, partial);
}
