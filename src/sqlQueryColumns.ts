import type { SqlQuerySchema, SqlTarget } from './sqlQuerySchema';
import { identifier, identifierKey, keyword, symbol, tableName, type SqlToken, type Dialect } from './sqlQueryTokens';

type Table = ReturnType<SqlQuerySchema['resolve']>;
export type Reference = (token: SqlToken, target: SqlTarget, unknown?: { column: string; table: string }) => void;
const clauses = ['WHERE', 'GROUP', 'ORDER', 'LIMIT', 'OFFSET', 'HAVING', 'RETURNING', 'FOR', 'WINDOW', 'FETCH'];
const joinWords = ['JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'NATURAL', 'STRAIGHT_JOIN'];
const values = ['ALL', 'NULL', 'TRUE', 'FALSE', 'DEFAULT', 'DISTINCT', 'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP',
    'LOCALTIME', 'LOCALTIMESTAMP', 'CURRENT_USER', 'SESSION_USER', 'SYSTEM_USER', 'USER', 'CURRENT_ROLE', 'CURRENT_CATALOG',
    'CURRENT_SCHEMA', 'UTC_DATE', 'UTC_TIME', 'UTC_TIMESTAMP', 'NOW', 'INTERVAL', 'BINARY', 'EXISTS', 'NOT', 'CASE', 'END', 'UNKNOWN'];
const comparison = ['IS', 'IN', 'LIKE', 'ILIKE', 'BETWEEN', 'REGEXP', 'RLIKE', 'GLOB', 'MATCH'];

/** Restrict references to unambiguous syntactic positions in a single query block. */
export function queryColumns(tokens: SqlToken[], dialect: Dialect, schema: SqlQuerySchema, resource: string | undefined, reference: Reference) {
    if (symbol(tokens.at(-1), ';')) { tokens = tokens.slice(0, -1); }
    if (!keyword(tokens[0], 'SELECT', 'INSERT', 'REPLACE', 'UPDATE', 'DELETE') || tokens.some((t, i) =>
        symbol(t, ';') || (i > 0 && keyword(t, 'SELECT', 'UNION', 'INTERSECT', 'EXCEPT', 'WITH', 'USING', 'LATERAL')))) { return; }
    const depths: number[] = [];
    let depth = 0;
    for (const token of tokens) {
        if (symbol(token, ')')) { depth--; }
        depths.push(depth);
        if (depth < 0) { return; }
        if (symbol(token, '(')) { depth++; }
    }
    if (depth) { return; }
    function find(start: number, words: string[]) {
        for (let n = start; n < tokens.length; n++) { if (!depths[n] && keyword(tokens[n], ...words)) { return n; } }
        return tokens.length;
    }
    function lists(first: number, after: number, level: number, visit: (start: number, end: number) => void) {
        for (let n = first; n < after; n++) {
            if (depths[n] === level && symbol(tokens[n], ',')) { visit(first, n); first = n + 1; }
        }
        if (first < after) { visit(first, after); }
    }
    const aliases = new Map<string, Table>(), outputNames = new Set<string>();
    const keyOf = (token: SqlToken) => dialect === 'postgres' ? identifierKey(token) : token.text.toLowerCase();
    let sole: Table, tables = 0;
    function relation(at: number, after: number, allowAlias = true) {
        const parsed = tableName(tokens, at);
        if (!parsed || parsed.next > after) { return undefined; }
        if (allowAlias && symbol(tokens[parsed.next], '(')) { return undefined; }
        const table = schema.resolve(parsed.name, dialect, resource);
        if (table) { reference(parsed.token, table.target); }
        sole = table; tables++;
        let next = parsed.next, alias = parsed.token;
        if (allowAlias && next < after && keyword(tokens[next], 'AS')) {
            if (!identifier(tokens[++next]) || next >= after) { return undefined; }
            alias = tokens[next++];
        } else if (allowAlias && next < after && identifier(tokens[next]) && !keyword(tokens[next], ...joinWords, 'ON', 'INDEXED', 'USE', 'FORCE', 'IGNORE', 'NOT', 'PARTITION')) {
            alias = tokens[next++];
        }
        const key = keyOf(alias);
        aliases.set(key, aliases.has(key) ? undefined : table);
        return next;
    }
    function column(start: number, end: number, outputVisible = false) {
        let table = tables === 1 ? sole : undefined, col = tokens[start];
        if (end === start + 3 && identifier(col) && symbol(tokens[start + 1], '.')) {
            table = aliases.get(keyOf(col));
            col = tokens[start + 2];
        } else if (end !== start + 1 || (outputVisible && outputNames.has(keyOf(col)))) { return; }
        if (!table || !identifier(col) || keyword(col, ...values)) { return; }
        const name = keyOf(col);
        const target = table.columns.get(name);
        if (target) { reference(col, target); }
        else if (!schema.partial && table.complete && !(dialect === 'sqlite' && ['rowid', 'oid', '_rowid_'].includes(name))
            && !(dialect === 'postgres' && ['ctid', 'tableoid', 'xmin', 'xmax', 'cmin', 'cmax'].includes(name))) {
            reference(col, table.target, { column: col.text, table: table.name });
        }
    }
    function predicate(start: number, end: number, outputVisible = false) {
        for (let n = start; n < end; n++) {
            if (n !== start && !keyword(tokens[n - 1], 'AND', 'OR', 'NOT') && !symbol(tokens[n - 1], '(')) { continue; }
            const after = symbol(tokens[n + 1], '.') ? n + 3 : n + 1;
            if (after >= end || !identifier(tokens[n])) { continue; }
            if (keyword(tokens[after], ...comparison, 'NOT') || (tokens[after].kind === 'symbol' && /^[=<>!]$/.test(tokens[after].text))) {
                column(n, after, outputVisible);
                let rhs = after + 1;
                while (rhs < end && tokens[rhs].kind === 'symbol' && /^[=<>]$/.test(tokens[rhs].text)) { rhs++; }
                const rhsEnd = symbol(tokens[rhs + 1], '.') ? rhs + 3 : rhs + 1;
                if (identifier(tokens[rhs]) && (rhsEnd === end || keyword(tokens[rhsEnd], 'AND', 'OR') || symbol(tokens[rhsEnd], ')'))) {
                    if (!keyword(tokens[after], 'IS')) { column(rhs, rhsEnd, outputVisible); }
                }
            }
        }
    }
    function projection(start: number, end: number) {
        while (keyword(tokens[start], 'DISTINCT', 'ALL', 'DISTINCTROW', 'SQL_NO_CACHE', 'SQL_CACHE', 'SQL_CALC_FOUND_ROWS',
            'HIGH_PRIORITY', 'STRAIGHT_JOIN', 'SQL_SMALL_RESULT', 'SQL_BIG_RESULT', 'SQL_BUFFER_RESULT')) { start++; }
        if (start >= end) { return; }
        if (identifier(tokens[end - 1]) && end > start + 1) {
            if (keyword(tokens[end - 2], 'AS')) { outputNames.add(keyOf(tokens[end - 1])); end -= 2; }
            else if (identifier(tokens[end - 2]) || ['string', 'number'].includes(tokens[end - 2].kind) || symbol(tokens[end - 2], ')')) {
                outputNames.add(keyOf(tokens[end - 1])); end--;
            }
        }
        if (identifier(tokens[start]) && symbol(tokens[start + 1], '(') && symbol(tokens[end - 1], ')')
            && keyword(tokens[start], 'COUNT', 'MIN', 'MAX', 'SUM', 'AVG', 'UPPER', 'LOWER', 'COALESCE', 'LENGTH')) {
            const first = keyword(tokens[start + 2], 'DISTINCT') ? start + 3 : start + 2;
            lists(first, end - 1, 1, (a, b) => column(a, b));
        } else { column(start, end); }
    }
    let clause = tokens.length;
    if (keyword(tokens[0], 'SELECT', 'DELETE')) {
        const from = find(1, ['FROM']);
        if (from === tokens.length || (keyword(tokens[0], 'DELETE') && from !== 1)) { return; }
        clause = find(from + 1, clauses);
        let at = relation(from + 1, clause);
        const conditions: [number, number][] = [];
        while (at !== undefined && at < clause) {
            if (keyword(tokens[at], 'ON')) {
                const start = ++at;
                while (at < clause && (depths[at] || (!symbol(tokens[at], ',') && !keyword(tokens[at], ...joinWords)))) { at++; }
                conditions.push([start, at]);
            } else {
                if (symbol(tokens[at], ',')) { at++; }
                else {
                    while (at < clause && keyword(tokens[at], ...joinWords) && !keyword(tokens[at], 'JOIN', 'STRAIGHT_JOIN')) { at++; }
                    if (!keyword(tokens[at], 'JOIN', 'STRAIGHT_JOIN')) { return; }
                    at++;
                }
                at = relation(at, clause);
            }
        }
        if (at !== clause) { return; }
        if (keyword(tokens[0], 'SELECT')) { lists(1, from, 0, projection); }
        for (const [first, end] of conditions) { predicate(first, end); }
    } else if (keyword(tokens[0], 'UPDATE')) {
        const set = find(1, ['SET']);
        if (relation(1, set) !== set || find(set + 1, ['FROM']) < tokens.length) { return; }
        clause = find(set + 1, clauses);
        lists(set + 1, clause, 0, (a, b) => {
            const eq = symbol(tokens[a + 1], '.') ? a + 3 : a + 1;
            if (symbol(tokens[eq], '=')) { column(a, eq); column(eq + 1, b); }
        });
    } else {
        const into = find(1, ['INTO']);
        if (into >= tokens.length) { return; }
        const at = relation(into + 1, tokens.length, false);
        if (at === undefined) { return; }
        if (symbol(tokens[at], '(')) {
            let end = at + 1;
            while (end < tokens.length && depths[end]) { end++; }
            lists(at + 1, end, 1, (a, b) => column(a, b));
        }
        clause = find(at, ['RETURNING']);
    }
    while (clause < tokens.length) {
        const after = find(clause + 1, clauses);
        if (keyword(tokens[clause], 'WHERE', 'HAVING')) { predicate(clause + 1, after, true); }
        else if (keyword(tokens[clause], 'RETURNING')) { lists(clause + 1, after, 0, projection); }
        else if (keyword(tokens[clause], 'GROUP', 'ORDER') && keyword(tokens[clause + 1], 'BY')) {
            lists(clause + 2, after, 0, (a, b) => {
                if (keyword(tokens[b - 1], 'ASC', 'DESC')) { b--; } column(a, b, true);
            });
        }
        clause = after;
    }
}
