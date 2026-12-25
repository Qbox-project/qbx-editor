/**
 * A reader for the two kinds of Lua data the resource checks need without the language server: the
 * directives of a resource manifest and the string tables of locale files. It reads tokens and
 * evaluates nothing, so a manifest that computes its values is read only as far as its literals go.
 */

export interface LuaToken { kind: 'name' | 'string' | 'number' | 'symbol' | 'hash'; text: string; line: number }
export interface ResourceLuaToken extends LuaToken { start: number; end: number; column: number }
export interface ManifestValue { text: string; line: number }
export interface ManifestEntry { name: string; line: number; values: ManifestValue[] }

export const MAX_LUA_TOKENS = 200_000;
const KEYWORDS = new Set(['and', 'break', 'do', 'else', 'elseif', 'end', 'false', 'for', 'function', 'goto', 'if', 'in', 'local', 'nil', 'not', 'or', 'repeat', 'return', 'then', 'true', 'until', 'while']);
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', '\\': '\\', '"': '"', "'": "'", '\n': '\n', '\r': '\n', '\r\n': '\n', '\n\r': '\n' };
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function quotedString(source: string, start: number): { end: number; value?: string } {
    const part = /[^"'\\\r\n]+|\\(z[ \t\v\f\r\n]*|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|\d{1,3}|\r\n|\n\r|[\s\S])|["']/y;
    part.lastIndex = start + 1;
    let end = part.lastIndex, value = '', valid = true;
    // Hex/decimal escapes are bytes, including consecutive bytes of a UTF-8 character.
    let bytes: number[] = [];
    function flushBytes() {
        if (!bytes.length) { return; }
        try { value += utf8.decode(Uint8Array.from(bytes)); } catch { valid = false; }
        bytes = [];
    }
    for (let match: RegExpExecArray | null; (match = part.exec(source));) {
        end = part.lastIndex;
        const escape = match[1];
        if (escape && (/^\d/.test(escape) || /^x[\da-fA-F]{2}$/.test(escape))) {
            const byte = escape[0] === 'x' ? parseInt(escape.slice(1), 16) : Number(escape);
            if (byte > 255) { valid = false; } else { bytes.push(byte); }
            continue;
        }
        flushBytes();
        if (match[0] === source[start]) { return { end, value: valid ? value : undefined }; }
        if (escape === undefined) { value += match[0]; }
        else if (escape.startsWith('z')) { continue; }
        else if (escape in ESCAPES) { value += ESCAPES[escape]; }
        else if (escape.startsWith('u{')) {
            const point = parseInt(escape.slice(2, -1), 16);
            if (point <= 0x10ffff) { value += String.fromCodePoint(point); } else { valid = false; }
        } else { valid = false; }
    }
    return { end };
}

/** Comments are consumed before looking for identifiers. Locations refer to the unmodified UTF-16 source. */
export function* resourceLuaTokens(source: string): Generator<ResourceLuaToken> {
    const next = /\s+|--\[(=*)\[|--[^\r\n]*|\/\*|\[(=*)\[|`[^`\r\n]*`?|[A-Za-z_]\w*|0[xX](?:[\da-fA-F]+(?:\.(?!\.)[\da-fA-F]*)?|\.[\da-fA-F]+)(?:[pP][+-]?\d+)?|(?:\d+(?:\.(?!\.)\d*)?|\.\d+)(?:[eE][+-]?\d+)?|\.\.\.|\.\.=?|<<=?|>>=?|\/\/=?|[=!<>~+*/%^&|-]=|::|[\s\S]/gy;
    const newline = /\r\n|[\r\n]/g;
    let line = 0, lineStart = 0;
    for (let match: RegExpExecArray | null; (match = next.exec(source));) {
        const start = match.index, first = match[0], column = start - lineStart, startLine = line;
        let kind: LuaToken['kind'] | undefined, text = first;
        if (match[1] !== undefined || match[2] !== undefined || first === '/*') {
            const close = first === '/*' ? '*/' : ']' + (match[1] ?? match[2]) + ']';
            const body = next.lastIndex, end = source.indexOf(close, body);
            next.lastIndex = end < 0 ? source.length : end + close.length;
            if (match[2] !== undefined) {
                kind = end < 0 ? 'symbol' : 'string';
                text = end < 0 ? source.slice(start) : source.slice(body, end).replace(/^(?:\r\n|\n\r|[\r\n])/, '').replace(/\r\n|\n\r|\r/g, '\n');
            }
        } else if (first === '"' || first === "'") {
            const literal = quotedString(source, start);
            next.lastIndex = literal.end;
            kind = literal.value === undefined ? 'symbol' : 'string';
            text = literal.value ?? source.slice(start, literal.end);
        } else if (first.startsWith('`')) {
            const closed = first.length > 1 && first.endsWith('`');
            kind = closed ? 'hash' : 'symbol';
            text = closed ? first.slice(1, -1) : first;
        } else if (!/^\s/.test(first) && !first.startsWith('--')) {
            kind = /^[A-Za-z_]/.test(first) ? 'name' : /^\d|^\.\d/.test(first) ? 'number' : 'symbol';
        }
        const end = next.lastIndex;
        // Only scan the token itself. Searching the remaining source for every single-line token is quadratic.
        if (kind === undefined || kind === 'string' || end - start !== first.length) {
            const raw = source.slice(start, end);
            newline.lastIndex = 0;
            while (newline.exec(raw)) { line++; lineStart = start + newline.lastIndex; }
        }
        if (kind) { yield { kind, text, line: startLine, column, start, end }; }
    }
}

/** The tokens of Lua source with comments dropped, strings unescaped and lines counted from zero. */
export function luaTokens(source: string): LuaToken[] {
    const tokens: LuaToken[] = [];
    for (const token of resourceLuaTokens(source)) {
        tokens.push(token);
        if (tokens.length === MAX_LUA_TOKENS) { break; }
    }
    return tokens;
}

function symbol(token: LuaToken | undefined, text: string): boolean {
    return token?.kind === 'symbol' && token.text === text;
}

/**
 * The directives of a manifest in order: `name 'value'`, `name { 'a', 'b' }`, `name('value')` and
 * the curried `data_file 'TYPE' 'path'`. `values` holds the string literals of a directive in the
 * order they are written; the keys of `['key'] = value` entries are left out.
 */
export function parseManifest(source: string): ManifestEntry[] {
    const tokens = luaTokens(source), entries: ManifestEntry[] = [];
    let at = 0;
    const strings = (values: ManifestValue[]): boolean => {
        const token = tokens[at];
        if (token?.kind === 'string') {
            values.push({ text: token.text, line: token.line });
            at++;
            return true;
        }
        const close = symbol(token, '{') ? '}' : symbol(token, '(') ? ')' : undefined;
        if (!close) { return false; }
        let depth = 0;
        do {
            const current = tokens[at];
            if (current.kind === 'symbol' && (current.text === '{' || current.text === '(')) { depth++; }
            else if (current.kind === 'symbol' && (current.text === '}' || current.text === ')')) { depth--; }
            else if (current.kind === 'string' && !(symbol(tokens[at - 1], '[') && symbol(tokens[at + 1], ']'))) { values.push({ text: current.text, line: current.line }); }
            at++;
        } while (depth > 0 && at < tokens.length);
        return true;
    };
    while (at < tokens.length) {
        const token = tokens[at], before = tokens[at - 1], after = tokens[at + 1];
        const callable = token.kind === 'name' && !KEYWORDS.has(token.text)
            && !(before && (symbol(before, '.') || symbol(before, ':') || (before.kind === 'name' && (before.text === 'local' || before.text === 'function'))))
            && after && (after.kind === 'string' || symbol(after, '{') || symbol(after, '('));
        if (!callable) { at++; continue; }
        const entry: ManifestEntry = { name: token.text, line: token.line, values: [] };
        at++;
        while (strings(entry.values)) { /* Each further argument of a curried directive. */ }
        entries.push(entry);
    }
    return entries;
}

/** The values of every directive called one of `names`, such as `file` and `files`. */
export function manifestValues(entries: readonly ManifestEntry[], ...names: string[]): ManifestValue[] {
    return entries.filter((entry) => names.includes(entry.name)).flatMap((entry) => entry.values);
}

export interface LuaString { value: string; line: number }

/**
 * The strings of the tables a Lua file assigns or returns, by dotted key: `error = { missing =
 * 'x' }` yields `error.missing`. This is the shape of locale files (`Locales['en'] = { ... }`,
 * `local Translations = { ... }`, `return { ... }`). Values that are not string literals are left
 * out, and of a concatenation the first literal counts.
 */
export function luaStringTable(source: string): Map<string, LuaString> {
    const tokens = luaTokens(source), found = new Map<string, LuaString>();
    let at = 0;
    const table = (prefix: string, depth: number): void => {
        at++;
        while (at < tokens.length && !symbol(tokens[at], '}')) {
            let key: string | undefined;
            if (tokens[at].kind === 'name' && symbol(tokens[at + 1], '=')) {
                key = tokens[at].text;
                at += 2;
            } else if (symbol(tokens[at], '[') && (tokens[at + 1]?.kind === 'string' || tokens[at + 1]?.kind === 'number') && symbol(tokens[at + 2], ']') && symbol(tokens[at + 3], '=')) {
                key = tokens[at + 1].text;
                at += 4;
            }
            const value = tokens[at];
            if (symbol(value, '{')) {
                if (key !== undefined && depth < 16) { table(`${prefix}${key}.`, depth + 1); } else { skip(); }
            } else if (value?.kind === 'string' && key !== undefined) {
                found.set(prefix + key, { value: value.text, line: value.line });
                at++;
            }
            let nesting = 0;
            while (at < tokens.length && !(nesting === 0 && (symbol(tokens[at], ',') || symbol(tokens[at], ';') || symbol(tokens[at], '}')))) {
                if (symbol(tokens[at], '{') || symbol(tokens[at], '(')) { nesting++; }
                else if (symbol(tokens[at], '}') || symbol(tokens[at], ')')) { nesting--; }
                at++;
            }
            if (symbol(tokens[at], ',') || symbol(tokens[at], ';')) { at++; }
        }
        at++;
    };
    const skip = (): void => {
        let nesting = 0;
        do {
            if (symbol(tokens[at], '{')) { nesting++; } else if (symbol(tokens[at], '}')) { nesting--; }
            at++;
        } while (nesting > 0 && at < tokens.length);
    };
    while (at < tokens.length) {
        const opens = symbol(tokens[at], '{') && (symbol(tokens[at - 1], '=') || (tokens[at - 1]?.kind === 'name' && tokens[at - 1].text === 'return'));
        if (opens) { table('', 0); } else { at++; }
    }
    return found;
}
