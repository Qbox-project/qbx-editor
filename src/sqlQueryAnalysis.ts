import { queryColumns } from './sqlQueryColumns';
import { SqlLuaDocument, mayContainSqlQueries, type DatabaseCall, type TokenRange } from './sqlQueryLua';
import { type SqlQuerySchema, type SqlTarget } from './sqlQuerySchema';
import { luaStringRange, sqlTokens, symbol, type Span, type SqlToken } from './sqlQueryTokens';

export { mayContainSqlQueries } from './sqlQueryLua';
export { buildSqlQuerySchema, mayContainSqlSchema, SqlQuerySchema, type SqlQuerySource } from './sqlQuerySchema';
export interface SqlQueryDiagnostic extends Span { code: 'unknown-column' | 'placeholder-arity'; message: string }
export interface SqlQueryDefinition extends Span { target: SqlTarget }
export interface SqlQueryAnalysis { diagnostics: SqlQueryDiagnostic[]; definitions: SqlQueryDefinition[] }

function supplied(doc: SqlLuaDocument, span?: TokenRange): number | Set<string> | undefined {
    const literal = doc.literal(span);
    if (!span || literal?.kind === 'name' && literal.text === 'nil' || doc.tokens[span.first]?.text === 'function') { return 0; }
    if (literal && (['number', 'string', 'hash'].includes(literal.kind) || literal.kind === 'name' && ['true', 'false'].includes(literal.text))) { return 1; }
    const fields = doc.tableFields(span);
    if (!fields) { return undefined; }
    const keys = new Set<string>();
    let numeric = 0, highest = -1;
    for (const field of fields) {
        const entry = doc.keyed(field);
        if (entry) {
            if (entry.key.kind === 'number' && /^\d+$/.test(entry.key.text)) {
                numeric++; highest = Math.max(highest, Number(entry.key.text)); keys.add(entry.key.text);
            } else if (entry.key.kind !== 'number') { keys.add(entry.key.text.replace(/^[@:]/, '')); }
            else { return undefined; }
        } else if (symbol(doc.tokens[field.first], '[') || doc.tokens.slice(field.first, field.after).some(t => t.kind === 'name' && t.text === 'function')) {
            return undefined;
        }
    }
    if (keys.size) {
        if (keys.size !== fields.length) { return undefined; }
        if (!numeric) { return keys; }
        return numeric === fields.length ? highest + (keys.has('0') ? 1 : 0) : undefined;
    }
    const last = fields.at(-1);
    if (last) {
        const token = doc.tokens[last.after - 1];
        // Final function calls and varargs in Lua list constructors may expand to any number of values.
        if (symbol(token, '...') || symbol(token, ')') && !doc.parenthesized(last)
            || (last.after > last.first + 1 && (token.kind === 'string' || symbol(token, '}')) && doc.tokens[last.first].kind === 'name')) { return undefined; }
    }
    return fields.length;
}

function arity(doc: SqlLuaDocument, call: DatabaseCall, tokens: SqlToken[], param: TokenRange | undefined, report: (message: string, token?: SqlToken, value?: TokenRange) => void) {
    if (call.kind === 'store') { return; }
    const placeholders = tokens.filter(t => t.kind === 'parameter');
    let required = 0;
    const names = new Set<string>();
    for (const p of placeholders) {
        if (call.dialect === 'postgres') {
            if (/^\$\d+$/.test(p.text)) { required = Math.max(required, Number(p.text.slice(1))); }
        } else if (p.text === '?' || call.dialect === 'mysql' && p.text === '??') { required++; }
        else if (call.dialect === 'mysql' && /^[@:]/.test(p.text)) { names.add(p.text.slice(1)); }
        else { return; }
    }
    if (required && names.size) { return; }
    function check(span?: TokenRange, batchRow = false) {
        const count = supplied(doc, span);
        if (count === undefined) { return; }
        if (names.size) {
            // MySQL @names are also session variables. Claim a binding only when a literal record is supplied.
            if (!(count instanceof Set)) { return; }
            const missing = [...names].filter(key => !count.has(key));
            const extra = [...count].filter(key => !names.has(key));
            if (missing.length || extra.length) {
                const detail = [missing.length && 'missing ' + missing.join(', '), extra.length && 'unused ' + extra.join(', ')].filter(Boolean).join(', ');
                report('Named SQL parameters are mismatched (' + detail + ').', placeholders.find(p => missing.includes(p.text.slice(1))), span);
            }
        } else if (typeof count === 'number' && count !== required) {
            const marker = placeholders.filter(p => call.dialect !== 'postgres' || p.text.startsWith('$')).find((p, index) =>
                call.dialect === 'postgres' ? Number(p.text.slice(1)) > count : index >= count);
            report(`SQL expects ${required} positional parameter${required === 1 ? '' : 's'}, but ${batchRow ? 'this batch row' : 'the call'} supplies ${count}.`, batchRow ? undefined : marker, span);
        }
    }
    const fields = call.kind === 'batch' && doc.tableFields(param);
    if (fields && fields.length && fields.every(field => doc.tableFields(field))) {
        fields.forEach(field => check(field, true));
    } else {
        // A list of variables could be a list of rows instead of one flat parameter list.
        if (fields && fields.length && fields.every(field => {
            const value = doc.literal(field);
            return !doc.keyed(field) && (!value || value.kind === 'name' && !['true', 'false', 'nil'].includes(value.text));
        })) { return; }
        check(param);
    }
}

export function analyzeSqlQueries(text: string, schema: SqlQuerySchema, resource?: string): SqlQueryAnalysis {
    const result: SqlQueryAnalysis = { diagnostics: [], definitions: [] };
    if (!mayContainSqlQueries(text)) { return result; }
    const doc = new SqlLuaDocument(text);
    function statement(call: DatabaseCall, query?: TokenRange, param?: TokenRange) {
        const literal = doc.literal(query);
        if (literal?.kind !== 'string') { return; }
        const tokens = sqlTokens(literal.text, call.dialect);
        if (!tokens?.length) { return; }
        const range = luaStringRange(text, literal);
        queryColumns(tokens, call.dialect, schema, resource, (token, target, unknown) => {
            const location = range(token);
            result.definitions.push({ ...location, target });
            if (unknown) { result.diagnostics.push({ ...location, code: 'unknown-column', message: `Unknown column '${unknown.column}' in table '${unknown.table}'.` }); }
        });
        arity(doc, call, tokens, param, (message, marker, value) => {
            const location = marker ? range(marker) : value ? { start: doc.tokens[value.first].start, end: doc.tokens[value.after - 1].end }
                : range(tokens[0]);
            result.diagnostics.push({ ...location, code: 'placeholder-arity', message });
        });
    }
    for (const call of doc.calls) {
        if (call.kind === 'schema') { continue; }
        const [first, second] = call.arguments;
        if (call.kind !== 'transaction') { statement(call, first, second); continue; }
        const shared = call.dialect === 'mysql' ? second : undefined;
        for (const row of doc.tableFields(first) ?? []) {
            const entries = doc.tableFields(row);
            if (!entries) { statement(call, row, shared); continue; }
            if (doc.literal(entries[0])?.kind === 'string') { statement(call, entries[0], entries[1]); continue; }
            const fields = new Map<string, TokenRange>();
            for (const entry of entries) {
                const keyed = doc.keyed(entry);
                if (!keyed || fields.has(keyed.key.text)) { fields.clear(); break; }
                fields.set(keyed.key.text, keyed.value);
            }
            statement(call, fields.get('query'), fields.get('parameters') ?? fields.get('values') ?? shared);
        }
    }
    return result;
}
