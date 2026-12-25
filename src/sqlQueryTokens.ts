import type { ResourceLuaToken } from './manifestLite';

export type Dialect = 'mysql' | 'postgres' | 'sqlite';
export interface Span { start: number; end: number }
export interface SqlToken extends Span {
    kind: 'word' | 'identifier' | 'string' | 'parameter' | 'number' | 'symbol';
    text: string;
}

/** Map decoded Lua text back to the original UTF-16 offsets, including removed whitespace and escaped bytes. */
export function luaStringRange(source: string, token: ResourceLuaToken): (span: Span) => Span {
    const raw = source.slice(token.start, token.end);
    const long = /^\[(=*)\[/.exec(raw);
    let at = long ? long[0].length : 1;
    const end = raw.length - (long ? long[0].length : 1);
    if (long) { at += /^(?:\r\n|\n\r|[\r\n])/.exec(raw.slice(at))?.[0].length ?? 0; }
    if (raw.slice(at, end) === token.text) {
        const base = token.start + at;
        return ({ start, end }) => ({ start: base + start, end: base + end });
    }
    const starts: number[] = [], ends: number[] = [];
    const escape = /\\(?:z[ \t\r\n\v\f]*|x[\da-fA-F]{2}|\d{1,3}|u\{[\da-fA-F]+\}|\r\n|\n\r|[\s\S])/y;
    const byte = /\\(?:x([\da-fA-F]{2})|(\d{1,3}))/y;
    function record(start: number, width: number) {
        for (let i = 0; i < width; i++) { starts.push(token.start + start); ends.push(token.start + at); }
    }
    while (at < end) {
        const start = at;
        if (long || raw[at] !== '\\') {
            at += long && (raw.startsWith('\r\n', at) || raw.startsWith('\n\r', at)) ? 2 : 1;
            record(start, 1);
            continue;
        }
        escape.lastIndex = at;
        const escaped = escape.exec(raw)![0];
        at += escaped.length;
        if (escaped[1] === 'z') { continue; }
        byte.lastIndex = start;
        const bytes = byte.exec(raw);
        if (bytes) {
            const value = bytes[1] ? parseInt(bytes[1], 16) : Number(bytes[2]);
            // The shared lexer has already validated this byte sequence as UTF-8.
            const length = value < 128 ? 1 : value < 224 ? 2 : value < 240 ? 3 : 4;
            for (let next = 1; next < length; next++) { byte.exec(raw); }
            at = byte.lastIndex;
            record(start, length === 4 ? 2 : 1);
        } else {
            record(start, escaped.startsWith('\\u{') && parseInt(escaped.slice(3, -1), 16) > 0xffff ? 2 : 1);
        }
    }
    return ({ start, end }) => ({ start: starts[start] ?? token.end, end: ends[end - 1] ?? token.end });
}

/** Omit comments and keep strings atomic. An unfinished construct invalidates the input. */
export function sqlTokens(sql: string, dialect?: Dialect): SqlToken[] | undefined {
    const tokens: SqlToken[] = [];
    const lex = /\s+|--|\/\*|0[xX][\da-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[\p{L}_][\p{L}\p{M}\p{N}_$]*|\$[1-9]\d*|\$(?:[a-zA-Z_]\w*)?\$|::|@@\w+|[@:]\w+|\?\?|\?[0-9]*|[\s\S]/guy;
    let match: RegExpExecArray | null;
    while ((match = lex.exec(sql))) {
        const start = match.index;
        let text = match[0], kind: SqlToken['kind'] = 'symbol';
        if (/^\s/u.test(text)) { continue; }
        if ((text === '--' && (dialect !== 'mysql' || /\s/.test(sql[lex.lastIndex] ?? ' ')))
            || (text === '#' && dialect !== 'postgres' && dialect !== 'sqlite')) {
            while (lex.lastIndex < sql.length && !/[\r\n]/.test(sql[lex.lastIndex])) { lex.lastIndex++; }
            continue;
        }
        if (text === '/*') {
            let depth = 1;
            while (depth && lex.lastIndex < sql.length) {
                if (sql.startsWith('*/', lex.lastIndex)) { depth--; lex.lastIndex += 2; }
                else if (dialect === 'postgres' && sql.startsWith('/*', lex.lastIndex)) { depth++; lex.lastIndex += 2; }
                else { lex.lastIndex++; }
            }
            if (depth || sql[start + 2] === '!') { return undefined; }
            continue;
        }
        if (/^\$.*\$$/.test(text) && dialect !== 'mysql' && dialect !== 'sqlite') {
            const end = sql.indexOf(text, lex.lastIndex);
            if (end < 0) { return undefined; }
            lex.lastIndex = end + text.length;
            kind = 'string';
        } else if (['"', "'", '`'].includes(text) || (text === '[' && (!dialect || dialect === 'sqlite'))) {
            const close = text === '[' ? ']' : text;
            kind = text === "'" || (dialect === 'mysql' && text === '"') ? 'string' : 'identifier';
            const escaped = dialect === 'mysql' || !dialect ||
                (dialect === 'postgres' && /[Ee]/.test(sql[start - 1] ?? '') && kind === 'string');
            let closed = false, value = '';
            while (lex.lastIndex < sql.length) {
                const ch = sql[lex.lastIndex++];
                if (ch === close) {
                    if (text !== '[' && sql[lex.lastIndex] === close) { value += close; lex.lastIndex++; continue; }
                    closed = true; break;
                }
                value += ch === '\\' && escaped ? sql[lex.lastIndex++] ?? '' : ch;
            }
            if (!closed) { return undefined; }
            text = value;
        } else if (/^[\p{L}_]/u.test(text)) { kind = 'word'; }
        else if (/^\d/.test(text)) { kind = 'number'; }
        else if (/^(?:\?|[@:]\w|\$\d)/.test(text)) { kind = 'parameter'; }
        tokens.push({ kind, text, start, end: lex.lastIndex });
    }
    return tokens;
}

export function identifier(token?: SqlToken): token is SqlToken {
    return token?.kind === 'word' || token?.kind === 'identifier';
}
export function keyword(token: SqlToken | undefined, ...words: string[]): boolean {
    return token?.kind === 'word' && words.includes(token.text.toUpperCase());
}
export function symbol(token: { kind: string; text: string } | undefined, value: string): boolean {
    return token?.kind === 'symbol' && token.text === value;
}
/** PostgreSQL folds bare SQL identifiers and preserves quoted ones. */
export function identifierKey(token: SqlToken) {
    return token.kind === 'identifier' ? token.text : token.text.toLowerCase();
}
export function tableName(tokens: SqlToken[], at: number) {
    const first = tokens[at];
    if (!identifier(first) || first.text.includes('.')) { return undefined; }
    if (!symbol(tokens[at + 1], '.')) { return { name: identifierKey(first), token: first, next: at + 1 }; }
    const last = tokens[at + 2];
    if (!identifier(last) || last.text.includes('.') || symbol(tokens[at + 3], '.')) { return undefined; }
    return { name: identifierKey(first) + '.' + identifierKey(last), token: last, next: at + 3 };
}
