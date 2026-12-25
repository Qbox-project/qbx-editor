import { resourceLuaTokens } from './manifestLite';
import { lexResourceLua, type ResourceLuaToken as LuaToken } from './resourceLuaSources';
import { symbol, type Dialect } from './sqlQueryTokens';

export interface TokenRange { first: number; after: number }
export interface DatabaseCall {
    dialect: Dialect;
    kind: 'schema' | 'query' | 'store' | 'batch' | 'transaction';
    arguments: TokenRange[];
}
const facades = new Set(['MySQL', 'Postgres', 'SQLite', 'QBXSQL']);
const providers = new Set(['oxmysql', 'qbxsql', 'ghmattimysql', 'mysql-async']);
const databaseNames = /\b(?:MySQL|Postgres|SQLite|QBXSQL|oxmysql|qbxsql|ghmattimysql|mysql-async)\b/;

/** Cheap rejection for ordinary resources, followed by a token check for actual facade or provider access. */
export function mayContainSqlQueries(source: string): boolean {
    if (!databaseNames.test(source) && !(source.includes('exports') && /\\(?:x|u\{|\d|z)/.test(source))) { return false; }
    const exportsNames = new Set(['exports']);
    let before: LuaToken | undefined, previous: LuaToken | undefined;
    for (const token of resourceLuaTokens(source)) {
        if (token.kind === 'name' && facades.has(token.text) && !symbol(previous, '.') && !symbol(previous, ':')) { return true; }
        if (token.kind === 'name' && token.text === 'exports' && symbol(previous, '=') && before?.kind === 'name') {
            exportsNames.add(before.text);
        }
        if (before?.kind === 'name' && exportsNames.has(before.text) && providers.has(token.text)
            && (token.kind === 'name' && (symbol(previous, '.') || symbol(previous, ':')) || token.kind === 'string' && symbol(previous, '['))) {
            return true;
        }
        before = previous; previous = token;
    }
    return false;
}
const closeFor = new Map([['(', ')'], ['[', ']'], ['{', '}']]);
const closers = new Set(closeFor.values());

function classify(path: string[]): Omit<DatabaseCall, 'arguments'> | undefined {
    const [root] = path;
    let method = path.at(-1)!;
    if (method === 'await' && root !== 'exports') { path = path.slice(0, -1); method = path.at(-1)!; }
    let dialect: Dialect = root === 'Postgres' ? 'postgres' : root === 'SQLite' ? 'sqlite' : 'mysql';
    if (root === 'exports' && path.length === 3) {
        const provider = path[1];
        if (provider === 'qbxsql' && /^(postgres|sqlite)[A-Z]/.test(method)) {
            dialect = method.startsWith('postgres') ? 'postgres' : 'sqlite';
            method = method.slice(dialect.length);
            method = method[0].toLowerCase() + method.slice(1);
        }
        if (provider === 'qbxsql' && /^(ensureSchema|planSchema|adoptSchema|planSchemaAdoption)$/.test(method)) {
            return { dialect, kind: 'schema' };
        }
        if (provider === 'mysql-async' && /^mysql_(fetch_all|fetch_scalar|execute|insert|transaction|store)$/.test(method)) {
            method = method.slice(6);
        } else if (providers.has(provider) && provider !== 'mysql-async') {
            method = method.replace(/(?:Sync|_async)$/, '');
            if (!/^(query|single|scalar|insert|update|execute|prepare|rawExecute|fetch|store|transaction)$/.test(method)) { return undefined; }
        } else { return undefined; }
    } else if (path.length === 3 && path[1] === 'Schema' && ['QBXSQL', 'Postgres', 'SQLite'].includes(root)
        && /^(ensure|plan|adopt|planAdoption)$/.test(method)) {
        return { dialect, kind: 'schema' };
    } else if (root === 'MySQL' && path.length === 3 && /^(Async|Sync)$/.test(path[1])) {
        if (!/^(fetchAll|fetchSingle|fetchScalar|execute|insert|prepare|store|transaction)$/.test(method)) { return undefined; }
    } else if (path.length !== 2 || !(root === 'MySQL' ? /^(query|single|scalar|insert|update|execute|prepare|rawExecute|transaction)$/.test(method)
        : (root === 'Postgres' || root === 'SQLite') && /^(query|single|scalar|execute|transaction)$/.test(method))) { return undefined; }
    return { dialect, kind: method === 'store' ? 'store' : method === 'transaction' ? 'transaction'
        : method === 'prepare' || method === 'rawExecute' ? 'batch' : 'query' };
}

/** Delimiter pairs allow skipping whole nested expressions while identifying individual literal arguments. */
export class SqlLuaDocument {
    readonly tokens: LuaToken[];
    readonly calls: DatabaseCall[] = [];
    readonly schemaValues = new Map<string, TokenRange>();
    private readonly closes = new Map<number, number>();

    constructor(readonly source: string) {
        this.tokens = lexResourceLua(source);
        const stack: number[] = [];
        for (const [at, token] of this.tokens.entries()) {
            if (token.kind !== 'symbol') { continue; }
            if (closeFor.has(token.text)) { stack.push(at); }
            else if (closers.has(token.text)) {
                const open = stack.pop();
                if (open !== undefined && closeFor.get(this.tokens[open].text) === token.text) { this.closes.set(open, at); }
                else { stack.length = 0; }
            }
        }
        this.findCalls();
    }

    private path(at: number): { names: string[]; after: number } {
        const t = this.tokens;
        const names = [t[at++].text];
        while (names.length < 6) {
            if ((symbol(t[at], '.') || symbol(t[at], ':')) && t[at + 1]?.kind === 'name') {
                names.push(t[at + 1].text); at += 2;
            } else if (symbol(t[at], '[') && t[at + 1]?.kind === 'string' && symbol(t[at + 2], ']')) {
                names.push(t[at + 1].text); at += 3;
            } else { break; }
        }
        return { names, after: at };
    }

    private findCalls() {
        const t = this.tokens, assigned = new Set<string>(), aliases = new Map<string, string[]>();
        const declarations = new Map<string, number>(), references = new Map<string, number[]>();
        let depth = 0;
        for (let i = 0; i < t.length; i++) {
            if (t[i].kind !== 'name') { continue; }
            const name = t[i].text;
            if (symbol(t[i - 1], '.') || symbol(t[i - 1], ':')) { continue; }
            const occurrences = references.get(name);
            if (occurrences) { occurrences.push(i); } else { references.set(name, [i]); }
            if (['function', 'do', 'then', 'repeat'].includes(name)) { depth++; }
            if (['elseif', 'end', 'until'].includes(name)) { depth = Math.max(0, depth - 1); }
            if (name === 'function') {
                let p = i + 1;
                if (t[p]?.kind === 'name') { if (!symbol(t[p + 1], '.') && !symbol(t[p + 1], ':')) { assigned.add(t[p].text); } p = this.path(p).after; }
                if (symbol(t[p], '(')) {
                    for (let n = p + 1; n < (this.closes.get(p) ?? p); n++) { if (t[n].kind === 'name') { assigned.add(t[n].text); } }
                }
            }
            if (name === 'local' || name === 'for') {
                for (let n = i + 1; t[n]?.kind === 'name'; n += 2) {
                    if (assigned.has(t[n].text) || name === 'for' || depth || !symbol(t[n + 1], '=')) { declarations.delete(t[n].text); }
                    else { declarations.set(t[n].text, n); }
                    assigned.add(t[n].text);
                    if (!symbol(t[n + 1], ',')) { break; }
                }
            }
            if (symbol(t[i + 1], '=') && t[i - 1]?.text !== 'local') {
                let lhs = i;
                do {
                    assigned.add(t[lhs].text); declarations.delete(t[lhs].text);
                    lhs -= 2;
                } while (lhs >= 0 && symbol(t[lhs + 1], ',') && t[lhs].kind === 'name');
            }
        }
        const roots = new Set(['exports', 'MySQL', 'QBXSQL', 'SQLite', 'Postgres']);
        for (const [name, at] of declarations) {
            const first = at + 2;
            if (t[first]?.kind !== 'name' || !roots.has(t[first].text) || assigned.has(t[first].text)) { continue; }
            const path = this.path(first);
            if (this.endsInitializer(path.after)) {
                aliases.set(name, path.names);
            }
        }
        const schemaArguments = new Set<number>();
        for (let i = 0; i < t.length; i++) {
            const token = t[i], root = token.text;
            if (token.kind !== 'name' || symbol(t[i - 1], '.') || symbol(t[i - 1], ':')) { continue; }
            const alias = aliases.get(root);
            if (alias ? i <= declarations.get(root)! : !roots.has(root) || assigned.has(root)) { continue; }
            const { names, after } = this.path(i);
            const call = classify(alias ? [...alias, ...names.slice(1)] : names);
            if (!call) { continue; }
            let args: TokenRange[] | undefined;
            if (symbol(t[after], '(')) { args = this.fields(after); }
            else if (symbol(t[after], '{') && this.closes.has(after)) { args = [{ first: after, after: this.closes.get(after)! + 1 }]; }
            else if (t[after]?.kind === 'string') { args = [{ first: after, after: after + 1 }]; }
            if (!args?.length) { continue; }
            if (call.kind === 'schema' && args[0].after === args[0].first + 1) { schemaArguments.add(args[0].first); }
            this.calls.push({ ...call, arguments: args });
        }
        for (const [name, at] of declarations) {
            const first = at + 2, close = this.closes.get(first);
            if (!symbol(t[first], '{') || close === undefined || !this.endsInitializer(close + 1)) { continue; }
            // Escaped or mutated declarations cannot establish a closed list of columns.
            if (references.get(name)?.every(n => n === at || (n > close && (schemaArguments.has(n) || t[n - 1]?.text === 'return')))) {
                this.schemaValues.set(name, { first, after: close + 1 });
            }
        }
    }

    private endsInitializer(after: number) {
        const next = this.tokens[after];
        return !next || symbol(next, ';') || next.kind === 'name' && next.text !== 'and' && next.text !== 'or';
    }

    parenthesized(span: TokenRange) {
        return symbol(this.tokens[span.first], '(') && this.closes.get(span.first) === span.after - 1;
    }

    fields(open: number): TokenRange[] | undefined {
        const close = this.closes.get(open);
        if (close === undefined) { return undefined; }
        const spans: TokenRange[] = [];
        let first = open + 1;
        for (let n = first; n < close; n++) {
            const paired = this.closes.get(n);
            if (paired !== undefined) { n = paired; }
            else if (symbol(this.tokens[n], ',') || symbol(this.tokens[n], ';')) {
                if (n === first) { return undefined; }
                spans.push({ first, after: n }); first = n + 1;
            }
        }
        if (first < close) { spans.push({ first, after: close }); }
        return spans;
    }

    tableFields(span?: TokenRange) {
        return span && symbol(this.tokens[span.first], '{') && this.closes.get(span.first) === span.after - 1
            ? this.fields(span.first) : undefined;
    }
    literal(span?: TokenRange) {
        return span && span.after === span.first + 1 ? this.tokens[span.first] : undefined;
    }
    keyed(span: TokenRange) {
        const t = this.tokens, i = span.first;
        if (t[i].kind === 'name' && symbol(t[i + 1], '=')) { return { key: t[i], value: { first: i + 2, after: span.after } }; }
        if (symbol(t[i], '[') && ['number', 'string'].includes(t[i + 1]?.kind) && symbol(t[i + 2], ']') && symbol(t[i + 3], '=')) {
            return { key: t[i + 1], value: { first: i + 4, after: span.after } };
        }
        return undefined;
    }
}
