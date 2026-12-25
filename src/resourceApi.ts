/** Compare literal FiveM Lua declarations and calls in two saved source inventories. */
import { lexResourceLua, RESOURCE_LUA_LIMITS, type ResourceLuaScript, type ResourceLuaSnapshot, type ResourceLuaToken } from './resourceLuaSources';

export interface ApiResource extends ResourceLuaSnapshot { id: string; name: string }
export interface ApiLocation { resource: string; id: string; path: string; line: number; start: number; end: number }
type ApiKind = 'export' | 'event';
type Confidence = 'definite' | 'review';
export interface ApiChange {
    kind: ApiKind;
    name: string;
    change: 'added' | 'removed' | 'changed';
    before?: string;
    after?: string;
    detail: string;
    location: ApiLocation;
    confidence: Confidence;
}
export interface ApiFinding {
    kind: ApiKind;
    name: string;
    location: ApiLocation;
    detail: string;
    confidence: Confidence;
}
export interface ResourceApiReport { changes: ApiChange[]; findings: ApiFinding[]; notes: string[] }

type Side = 'server' | 'client' | 'shared' | 'unknown';
type RuntimeSide = Exclude<Side, 'shared'>;
type Primitive = 'nil' | 'boolean' | 'number' | 'string' | 'table' | 'function';
interface Parameter { name: string; type?: string; optional: boolean }
interface Signature { params: Parameter[]; vararg?: Parameter }
interface Endpoint {
    kind: ApiKind;
    name: string;
    side: RuntimeSide;
    network: boolean;
    signature?: Signature;
    location: ApiLocation;
    uncertain: boolean;
}
interface Call {
    kind: ApiKind;
    name: string;
    resource?: string;
    location: ApiLocation;
    target: Side;
    network: boolean;
    args: (Primitive | undefined)[];
    openTail: boolean;
    uncertain: boolean;
}
interface Inventory {
    endpoints: Map<string, Endpoint[]>;
    calls: Call[];
    incomplete: Set<ApiKind>;
    notes: Set<string>;
}

function runtimeSides(side: Side): RuntimeSide[] {
    return side === 'shared' ? ['client', 'server'] : [side];
}

function endpointKey(kind: ApiKind, name: string): string {
    return kind + '\0' + name;
}

function addEndpoint(index: Inventory, endpoint: Endpoint): void {
    const key = endpointKey(endpoint.kind, endpoint.name);
    const entries = index.endpoints.get(key);
    if (entries) { entries.push(endpoint); } else { index.endpoints.set(key, [endpoint]); }
}

function parameterText(param: Parameter): string {
    return param.name + (param.optional ? '?' : '') + (param.type ? ': ' + param.type : '');
}

function endpointText(endpoint: Endpoint): string {
    const mode = endpoint.kind === 'event' ? (endpoint.network ? ' network/local' : ' local') : '';
    const signature = endpoint.signature;
    const args = signature ? [...signature.params.map(parameterText), ...(signature.vararg ? [parameterText(signature.vararg)] : [])].join(', ') : '?';
    return endpoint.side + mode + ' ' + endpoint.name + '(' + args + ')';
}

/** Parameter names are not part of Lua's calling convention. A permutation of the same distinct
 * names is evidence of a source reorder. A wholesale rename or two values of the same type cannot
 * establish that a caller supplied them in the old order. */
function reordered(left: Signature, right: Signature): boolean {
    const old = left.params.map(param => param.name);
    const current = right.params.map(param => param.name);
    const names = new Set(old);
    return old.length === current.length && names.size === old.length && new Set(current).size === current.length
        && current.every(name => names.has(name)) && old.some((name, at) => name !== current[at]);
}

function sameContract(left: Endpoint, right: Endpoint): boolean {
    if (left.side !== right.side || left.network !== right.network) { return false; }
    const a = left.signature, b = right.signature;
    if (!a || !b) { return a === b; }
    return !!a.vararg === !!b.vararg && a.vararg?.type === b.vararg?.type && a.params.length === b.params.length && !reordered(a, b)
        && a.params.every((p, at) => p.optional === b.params[at].optional && p.type === b.params[at].type);
}

function describe(entries: Endpoint[]): string | undefined {
    return entries.length ? [...new Set(entries.map(endpointText))].sort().join(' / ') : undefined;
}

function compareEndpoints(before: Endpoint[], after: Endpoint[], partial: boolean): ApiChange | undefined {
    if (before.every(entry => after.some(other => sameContract(entry, other)))
        && after.every(entry => before.some(other => sameContract(entry, other)))) { return undefined; }
    const entry = after.find(item => !before.some(old => sameContract(old, item))) ?? after[0] ?? before[0];
    const change = !before.length ? 'added' : !after.length ? 'removed' : 'changed';
    const uncertain = partial || [...before, ...after].some(item => item.uncertain || item.side === 'unknown')
        || (change === 'changed' && [...before, ...after].some(item => !item.signature));
    const detail = change === 'added' ? 'Declaration added in saved sources.'
        : change === 'removed' ? 'HEAD declaration absent from saved sources.'
        : 'Declared signature, execution side or network registration changed.';
    return { kind: entry.kind, name: entry.name, location: entry.location, change,
        before: describe(before), after: describe(after), detail, confidence: uncertain ? 'review' : 'definite' };
}

function compatibleType(actual: Primitive, param: Parameter): boolean | undefined {
    if (actual === 'nil' && param.optional) { return true; }
    if (!param.type) { return undefined; }
    const types = param.type.split('|');
    if (types.includes(actual)) { return true; }
    // Class names, aliases, integer refinements and structured types need a type checker.
    if (types.some(type => !['boolean', 'string', 'number', 'nil', 'table', 'function'].includes(type))) { return undefined; }
    return false;
}

/** A mismatch describes the declared parameter list. Lua itself permits surplus and missing values. */
function mismatch(signature: Signature, call: Call): string | undefined {
    const lastRequired = signature.params.reduce((last, param, at) => param.optional ? last : at + 1, 0);
    if (!call.openTail && call.args.length < lastRequired) {
        return 'passes ' + call.args.length + ' argument(s), with a required parameter at position ' + lastRequired;
    }
    if (!signature.vararg && call.args.length > signature.params.length) {
        return 'passes ' + (call.openTail ? 'at least ' : '') + call.args.length + ' argument(s) to ' + signature.params.length + ' declared parameter(s)';
    }
    for (let at = 0; at < call.args.length; at++) {
        const type = call.args[at], param = signature.params[at] ?? signature.vararg;
        if (type && param && compatibleType(type, param) === false) {
            return 'passes ' + type + ' at position ' + (at + 1) + ', declared as ' + parameterText(param);
        }
    }
    return undefined;
}

function reachable(entries: Endpoint[], side: RuntimeSide, network: boolean): Endpoint[] {
    return entries.filter(entry => (side === 'unknown' || entry.side === 'unknown' || entry.side === side)
        && (!network || entry.network));
}

function needsOrderReview(left: Signature, right: Signature, call: Call): boolean {
    return reordered(left, right) && left.params.some((p, at) =>
        p.name !== right.params[at].name && (at < call.args.length || call.openTail));
}

function needsTypeReview(left: Signature, right: Signature, call: Call): boolean {
    return call.args.some((actual, at) => {
        const was = left.params[at] ?? left.vararg, now = right.params[at] ?? right.vararg;
        if (!was || !now?.type || was.type === now.type || (actual && compatibleType(actual, now) !== undefined)) { return false; }
        const admitted = new Set(now.type.split('|'));
        if (now.optional) { admitted.add('nil'); }
        return !was.type || was.type.split('|').some(type => !admitted.has(type));
    });
}

function staleCall(call: Call, before: Endpoint[], after: Endpoint[], others: Endpoint[], partial: boolean): ApiFinding | undefined {
    const sides = call.target === 'unknown' ? ['unknown' as const] : runtimeSides(call.target);
    for (const side of sides) {
        const old = reachable(before, side, call.network).filter(entry => !entry.signature || !mismatch(entry.signature, call));
        if (!old.length) { continue; } // A call which already disagreed with HEAD is not a regression.
        const now = reachable(after, side, call.network);
        const elsewhere = reachable(others, side, call.network);
        // Event triggers broadcast. A remaining compatible handler may be the intended listener.
        if (elsewhere.some(entry => !entry.signature || !mismatch(entry.signature, call))) { continue; }
        let detail: string;
        let uncertain = partial || call.uncertain || call.target === 'unknown' || call.target === 'shared'
            || [...old, ...now].some(entry => entry.uncertain || entry.side === 'unknown');
        if (now.length === 0) {
            detail = 'HEAD had a matching ' + side + (call.network ? ' network' : '') + ' declaration. The saved producer has none.';
        } else {
            const compatible = now.filter(entry => !entry.signature || !mismatch(entry.signature, call));
            if (compatible.length) {
                const reviews = new Set<string>();
                for (const entry of compatible) {
                    for (const prev of old) {
                        if (entry.signature && prev.signature && needsOrderReview(prev.signature, entry.signature, call)) { reviews.add('order'); }
                        else if (entry.signature && prev.signature && needsTypeReview(prev.signature, entry.signature, call)) { reviews.add('type'); }
                        else { reviews.add('none'); }
                    }
                }
                if (reviews.has('none')) { continue; }
                uncertain = true;
                detail = reviews.has('order') ? 'Parameter names changed position. Check the positional arguments at this call.'
                    : 'The declared type changed. The argument type at this call could not be established.';
            } else {
                uncertain ||= old.every(entry => !entry.signature);
                detail = 'The call ' + mismatch(now[0].signature!, call) + ' in the saved ' + side + ' declaration.';
            }
        }
        return { kind: call.kind, name: call.name, location: call.location, detail, confidence: uncertain ? 'review' : 'definite' };
    }
    return undefined;
}

interface Span { from: number; to: number } // Half-open token indexes.
interface Binding { at: number; local: boolean; signature?: Signature }
interface Script extends ResourceLuaScript {
    tokens: ResourceLuaToken[];
    lines: string[];
    mate: Int32Array;
    depth: Int32Array;
    bindings: Map<string, Binding[]>;
    complete: boolean;
}

function syntax(script: Script, at: number): string | undefined {
    const token = script.tokens[at];
    return token?.kind === 'symbol' || token?.kind === 'name' ? token.text : undefined;
}

function splitArgs(script: Script, open: number): Span[] | undefined {
    if (syntax(script, open) !== '(' || script.mate[open] <= open) { return undefined; }
    const end = script.mate[open], args: Span[] = [];
    if (end === open + 1) { return args; }
    let from = open + 1;
    for (let at = from; at <= end; at++) {
        if (at === end || syntax(script, at) === ',') {
            if (at === from) { return undefined; }
            args.push({ from, to: at }); from = at + 1;
        } else if (script.mate[at] > at) {
            at = script.mate[at]; // includes the entire body of a function-valued argument
        }
    }
    return args;
}

function signatureAt(script: Script, open: number, anchorLine: number): Signature | undefined {
    const args = splitArgs(script, open);
    if (!args) { return undefined; }
    const annotations = new Map<string, { type?: string; optional: boolean }>();
    for (let line = anchorLine - 1; line >= 0; line--) {
        const comment = script.lines[line].trimStart();
        if (!comment.startsWith('---')) { break; }
        if (/^---@overload\b/.test(comment)) { return undefined; }
        const annotation = /^---@param\s+([A-Za-z_]\w*|\.\.\.)(\?)?\s+(.+)/.exec(comment.replace(/^---@vararg\b/, '---@param ...'));
        if (!annotation) { continue; }
        const [, name, question, rest] = annotation;
        // Keep only fully understood simple type expressions. In particular, a table generic,
        // array, literal or function signature must never be treated as its leading identifier.
        const simple = /^([a-zA-Z_]\w*(?:\s*\|\s*[a-zA-Z_]\w*)*)(\?)?(?:\s+(?![|<[(])\S.*|\s*)$/.exec(rest);
        const types = simple?.[1].split(/\s*\|\s*/);
        annotations.set(name, { type: types ? [...new Set(types)].sort().join('|') : undefined,
            optional: !!question || !!simple?.[2] || !!types?.includes('nil') });
    }
    const params: Parameter[] = [];
    let vararg: Parameter | undefined;
    for (const arg of args) {
        if (arg.to - arg.from !== 1) { return undefined; }
        const token = script.tokens[arg.from];
        if (token.kind === 'symbol' && token.text === '...' && arg === args.at(-1)) {
            vararg = { name: '...', type: annotations.get('...')?.type, optional: false };
        }
        else if (token.kind === 'name') {
            const annotation = annotations.get(token.text);
            params.push({ name: token.text, type: annotation?.type, optional: annotation?.optional ?? false });
        } else { return undefined; }
    }
    return { params, vararg };
}

/** Match Lua delimiters and function/block boundaries once, so commas in a callback body never
 * count as call arguments and nested declarations cannot masquerade as top-level bindings. */
function readScript(file: ResourceLuaScript): Script {
    const tokens = lexResourceLua(file.source);
    const script: Script = { ...file, tokens, lines: file.source.split(/\r\n|\n|\r/), mate: new Int32Array(tokens.length).fill(-1),
        depth: new Int32Array(tokens.length), bindings: new Map(), complete: tokens.length < RESOURCE_LUA_LIMITS.tokens };
    const opens = new Map([['(', ')'], ['[', ']'], ['{', '}'], ['function', 'end'], ['do', 'end'], ['if', 'end'], ['repeat', 'until']]);
    const closes = new Set(opens.values());
    const stack: { at: number; close: string }[] = [];
    const parent = new Int32Array(tokens.length);
    for (let at = 0; at < tokens.length; at++) {
        script.depth[at] = stack.length;
        parent[at] = stack.at(-1)?.at ?? -1;
        const word = syntax(script, at);
        if (!word) { continue; }
        const close = opens.get(word);
        if (close) { stack.push({ at, close }); }
        else if (closes.has(word)) {
            const opening = stack.pop();
            if (!opening || opening.close !== word) { script.complete = false; }
            else { script.mate[opening.at] = at; script.mate[at] = opening.at; }
        }
    }
    if (stack.length) { script.complete = false; }
    function bind(name: string, value: Binding): void {
        const entries = script.bindings.get(name);
        if (entries) { entries.push(value); } else { script.bindings.set(name, [value]); }
    }
    const localDeclarations = new Set<number>(), topLocals = new Set<string>();
    for (let at = 0; at < tokens.length; at++) {
        if (tokens[at].kind !== 'name') { continue; }
        const name = tokens[at].text, prev = syntax(script, at - 1), next = syntax(script, at + 1);
        if (name === 'local' || name === 'for') {
            for (let pos = at + 1; tokens[pos]?.kind === 'name' && tokens[pos].text !== 'function'; pos += 2) {
                localDeclarations.add(pos);
                if (syntax(script, pos + 1) !== ',') { break; }
            }
        } else if (name === 'function') {
            // A parameter may shadow a native or a named callback in a nested scope.
            let open = at + 1;
            while (tokens[open]?.kind === 'name' || ['.', ':'].includes(syntax(script, open) ?? '')) { open++; }
            for (const arg of splitArgs(script, open) ?? []) {
                if (arg.to === arg.from + 1 && tokens[arg.from].kind === 'name') {
                    bind(tokens[arg.from].text, { at: arg.from, local: true });
                }
            }
        }
        if (prev === '.' || prev === ':') { continue; }
        if (syntax(script, parent[at]) === '{' && next === '=') { continue; } // Table key.
        const named = prev === 'function' && next === '(';
        const assigned = next === '=' && syntax(script, at + 2) === 'function';
        if (named || assigned || next === '=' || localDeclarations.has(at)) {
            const start = named ? at - 1 : at;
            const top = script.depth[start] === 0;
            const declaredLocal = localDeclarations.has(at) || syntax(script, start - 1) === 'local';
            if (declaredLocal && top && syntax(script, start - 1) !== 'for') { topLocals.add(name); }
            const local = declaredLocal || topLocals.has(name);
            bind(name, { at, local, signature: (named || assigned) && top
                ? signatureAt(script, named ? at + 1 : at + 3, tokens[start].line) : undefined });
        }
    }
    return script;
}

function locate(resource: ApiResource, path: string, token: Pick<ResourceLuaToken, 'line' | 'start' | 'end'>): ApiLocation {
    return { resource: resource.name, id: resource.id, path, start: token.start, end: token.end, line: token.line };
}

function literalName(script: Script, span?: Span): ResourceLuaToken | undefined {
    if (!span || span.to !== span.from + 1) { return undefined; }
    const token = script.tokens[span.from];
    return token.kind === 'string' && token.text.length ? token : undefined;
}

function callArgs(script: Script, at: number): Span[] | undefined {
    const arg = at + 1;
    if (script.tokens[arg]?.kind === 'string') { return [{ from: arg, to: arg + 1 }]; }
    return splitArgs(script, arg);
}

function literalType(script: Script, arg: Span): Primitive | undefined {
    let { from, to } = arg;
    while (syntax(script, from) === '(' && script.mate[from] === to - 1) { from++; to--; }
    const token = script.tokens[from];
    if (to === from + 1) {
        if (token.kind === 'string') { return 'string'; }
        if (token.kind === 'number' || token.kind === 'hash') { return 'number'; }
        if (token.kind === 'name' && token.text === 'nil') { return 'nil'; }
        if (token.kind === 'name' && ['true', 'false'].includes(token.text)) { return 'boolean'; }
    }
    if (to === from + 2 && syntax(script, from) === '-' && script.tokens[from + 1].kind === 'number') { return 'number'; }
    if (script.mate[from] === to - 1) {
        if (syntax(script, from) === '{') { return 'table'; }
        if (syntax(script, from) === 'function') { return 'function'; }
    }
    return undefined;
}

function canExpand(script: Script, arg: Span): boolean {
    if (arg.from + 1 === arg.to) { return syntax(script, arg.from) === '...'; }
    // Only a prefix expression whose *last suffix* is a call can contribute multiple values.
    // Parentheses, logical operators and arithmetic force one value even when they contain calls.
    let at = arg.from;
    if (syntax(script, at) === '(') { at = script.mate[at] + 1; }
    else if (script.tokens[at].kind === 'name') { at++; } else { return false; }
    let called = false;
    while (at < arg.to) {
        const suffix = syntax(script, at);
        if (suffix === '.' || suffix === ':') {
            if (script.tokens[at + 1]?.kind !== 'name') { return false; }
            at += 2; called = false;
        } else if (suffix === '(' || suffix === '{' || suffix === '[') {
            at = script.mate[at] + 1; called = suffix !== '[';
        } else if (script.tokens[at].kind === 'string') { at++; called = true; }
        else { return false; }
    }
    return called;
}

function recordCall(index: Inventory, call: Omit<Call, 'openTail' | 'args'>, script: Script, spans: Span[]): void {
    const tail = spans.at(-1);
    const openTail = !!tail && literalType(script, tail) === undefined && canExpand(script, tail);
    index.calls.push({ ...call, openTail, args: (openTail ? spans.slice(0, -1) : spans).map(span => literalType(script, span)) });
}

function note(index: Inventory, resource: ApiResource, file: Script, at: number, detail: string, incomplete?: ApiKind): void {
    if (incomplete) { index.incomplete.add(incomplete); }
    if (index.notes.size < 100) {
        index.notes.add(resource.name + '/' + file.path + ':' + (file.tokens[at].line + 1) + ' — ' + detail);
    } else { index.notes.add('Further source coverage notes omitted.'); }
}

function callbackSignature(script: Script, arg: Span | undefined, at: number): Signature | undefined {
    if (!arg) { return undefined; }
    const start = arg.from;
    if (syntax(script, start) === 'function' && script.mate[start] === arg.to - 1) {
        const fnLine = script.tokens[start].line, docsAtFunction = script.lines[fnLine - 1]?.trimStart().startsWith('---');
        const anchor = docsAtFunction ? fnLine : script.tokens[at].line;
        return signatureAt(script, start + 1, anchor);
    }
    if (start + 1 === arg.to && script.tokens[start].kind === 'name') {
        const bindings = script.bindings.get(script.tokens[start].text);
        if (bindings?.length === 1 && bindings[0].at < at) { return bindings[0].signature; }
    }
    return undefined;
}

const registers = new Set(['AddEventHandler', 'RegisterNetEvent', 'RegisterServerEvent']);
const triggers = new Set(['TriggerEvent', 'TriggerServerEvent', 'TriggerClientEvent']);

function scanScript(resource: ApiResource, script: Script, index: Inventory, registrations: Map<string, Set<RuntimeSide>>,
    conditionalRegistrations: Map<string, Set<RuntimeSide>>): void {
    if (!script.complete) {
        index.incomplete.add('event'); index.incomplete.add('export');
        index.notes.add(resource.name + '/' + script.path + ' has unmatched Lua delimiters or exceeds the token limit.');
        return;
    }
    for (let at = 0; at < script.tokens.length; at++) {
        const token = script.tokens[at], native = token.text;
        if (token.kind !== 'name' || (native !== 'exports' && !registers.has(native) && !triggers.has(native))) { continue; }
        const prev = syntax(script, at - 1);
        if (prev === ':' || prev === '.' || prev === 'function') { continue; }
        const kind = native === 'exports' ? 'export' : 'event';
        const registrar = native === 'exports' || registers.has(native);
        if (script.bindings.has(native)) {
            note(index, resource, script, at, 'Shadowed ' + native + ' reference skipped.', registrar ? kind : undefined);
            continue;
        }
        const access = syntax(script, at + 1);
        if (native === 'exports' && (access === '.' || access === '[')) {
            const property = script.tokens[at + 2];
            const valid = access === '.' ? property?.kind === 'name'
                : property?.kind === 'string' && script.mate[at + 1] === at + 3;
            const method = access === '.' ? at + 4 : at + 5;
            const args = valid && syntax(script, method - 1) === ':' && script.tokens[method]?.kind === 'name'
                ? callArgs(script, method) : undefined;
            if (!args) { note(index, resource, script, at, 'Dynamic or unsupported export access skipped.'); continue; }
            recordCall(index, { kind, name: script.tokens[method].text, resource: property.text,
                location: locate(resource, script.path, script.tokens[method]), target: script.side, network: false,
                uncertain: false }, script, args);
            continue;
        }
        const args = callArgs(script, at);
        const name = literalName(script, args?.[0]);
        if (!args || !name) {
            note(index, resource, script, at, 'Dynamic or unsupported ' + native + ' reference skipped.', registrar ? kind : undefined);
            continue;
        }
        const location = locate(resource, script.path, name);
        if (registrar) {
            const uncertain = script.depth[at] > 0 || prev === 'and' || prev === 'or';
            if (native !== 'AddEventHandler' && kind === 'event') {
                const events = uncertain ? conditionalRegistrations : registrations;
                const sides = events.get(name.text) ?? new Set<RuntimeSide>();
                for (const side of runtimeSides(script.side)) { sides.add(side); }
                events.set(name.text, sides);
                if (args.length === 1) { continue; } // A lone network registration does not install a listener.
            }
            const callback = args[1], type = callback && literalType(script, callback);
            if (args.length !== 2 || (type && type !== 'function' && type !== 'table')) {
                note(index, resource, script, at, 'Unsupported callback arguments for ' + native + '.',
                    args.length > 2 ? kind : undefined);
                continue;
            }
            const signature = callbackSignature(script, callback, at);
            if (!signature) { note(index, resource, script, at, 'Unresolved ' + native + ' callback for ' + name.text + '.'); }
            for (const side of runtimeSides(script.side)) {
                addEndpoint(index, { kind, name: name.text, side, location, signature, uncertain: uncertain || !signature,
                    network: kind === 'event' && native !== 'AddEventHandler' });
            }
        } else {
            const network = native !== 'TriggerEvent', clientTarget = native === 'TriggerClientEvent';
            if (network && script.side === (clientTarget ? 'client' : 'server')) { continue; }
            if (clientTarget && args.length < 2) {
                note(index, resource, script, at, 'TriggerClientEvent is missing a player target.'); continue;
            }
            recordCall(index, { kind, name: name.text, location, network,
                target: network ? clientTarget ? 'client' : 'server' : script.side, uncertain: script.side === 'unknown' },
            script, args.slice(clientTarget ? 2 : 1));
        }
    }
}

function inventory(resource: ApiResource): Inventory {
    const notes = new Set(resource.notes.map(text => resource.name + ': ' + text));
    const index: Inventory = { endpoints: new Map(), calls: [], notes,
        incomplete: new Set(resource.notes.length ? ['export', 'event'] : []) };
    const registrations = new Map<string, Set<RuntimeSide>>(), conditionalRegistrations = new Map<string, Set<RuntimeSide>>();
    const manifestNames = new Set(resource.manifestExports.map(entry => entry.name));
    const globals = new Map<string, { side: Side; signature?: Signature }[]>();
    for (const file of resource.scripts) {
        const script = readScript(file);
        scanScript(resource, script, index, registrations, conditionalRegistrations);
        for (const [name, bindings] of script.bindings) {
            if (!manifestNames.has(name)) { continue; }
            const declarations = bindings.filter(binding => !binding.local).map(binding => ({
                side: script.side, signature: script.complete ? binding.signature : undefined,
            }));
            if (declarations.length) {
                const known = globals.get(name);
                if (known) { known.push(...declarations); } else { globals.set(name, declarations); }
            }
        }
    }
    for (const manifest of resource.manifestExports) {
        const globalsOnSide = (globals.get(manifest.name) ?? []).filter(decl => decl.side === manifest.side
            || decl.side === 'shared' || decl.side === 'unknown');
        const signature = globalsOnSide.length === 1 && globalsOnSide[0].side !== 'unknown' ? globalsOnSide[0].signature : undefined;
        if (!signature) { notes.add(resource.name + '/' + manifest.path + ': unresolved manifest export signature for ' + manifest.name + '.'); }
        addEndpoint(index, { kind: 'export', name: manifest.name, side: manifest.side, network: false, uncertain: false,
            signature, location: locate(resource, manifest.path, manifest) });
    }
    for (const [key, entries] of index.endpoints) {
        const { name, kind } = entries[0];
        if (kind === 'event') {
            const known = registrations.get(name), conditional = conditionalRegistrations.get(name);
            for (const handler of entries) {
                if (handler.network) { continue; }
                if (known?.has(handler.side)) { handler.network = true; }
                else if (conditional?.has(handler.side)) { handler.network = true; handler.uncertain = true; }
            }
        } else if (entries.length > 1) {
            const sides = new Set<RuntimeSide>(), duplicate = new Set<RuntimeSide>();
            for (const entry of entries) {
                if (sides.has(entry.side)) { duplicate.add(entry.side); }
                sides.add(entry.side);
            }
            for (const entry of entries) {
                if (duplicate.has(entry.side)) {
                    entry.uncertain = true;
                    notes.add(resource.name + ' has multiple ' + entry.side + ' declarations for export ' + entry.name + '.');
                }
            }
        }
        if (entries.length > 1) {
            // Repeated identical listeners do not create new caller signatures.
            const unique = new Map<string, Endpoint>();
            for (const entry of entries) {
                const signature = endpointText(entry);
                if (!unique.has(signature) || !entry.uncertain) { unique.set(signature, entry); }
            }
            index.endpoints.set(key, [...unique.values()]);
        }
    }
    return index;
}

/** Source-only comparison. Events are addressed by name and target side across the workspace,
 * whereas an export call addresses a particular resource name. Resource IDs distinguish folders
 * with the same basename and keep report links tied to the indexed source. */
export function compareResourceApi(head: ApiResource, saved: ApiResource, workspace: readonly ApiResource[]): ResourceApiReport {
    const baseline = inventory(head), current = inventory(saved);
    const changes: ApiChange[] = [], findings: ApiFinding[] = [];
    const changed = new Set<string>();
    for (const key of new Set([...baseline.endpoints.keys(), ...current.endpoints.keys()])) {
        const before = baseline.endpoints.get(key) ?? [], after = current.endpoints.get(key) ?? [];
        const kind = (after[0] ?? before[0]).kind;
        const change = compareEndpoints(before, after, baseline.incomplete.has(kind) || current.incomplete.has(kind));
        if (change) { changes.push(change); changed.add(key); }
    }
    const notes = new Set([...Array.from(baseline.notes, text => 'HEAD — ' + text), ...current.notes]);
    const relevantCall = (call: Call) => (call.kind === 'event' || call.resource === saved.name) && changed.has(endpointKey(call.kind, call.name));
    const calls = current.calls.filter(relevantCall), listeners = new Map<string, Endpoint[]>();
    let duplicateProducer = false, partialListeners = false;
    const seen = new Set([saved.id]);
    for (const resource of workspace) {
        if (seen.has(resource.id)) { continue; }
        seen.add(resource.id);
        duplicateProducer ||= resource.name === saved.name;
        const other = inventory(resource);
        partialListeners ||= other.incomplete.has('event');
        for (const note of other.notes) { notes.add(note); }
        for (const call of other.calls) { if (relevantCall(call)) { calls.push(call); } }
        for (const [key, entries] of other.endpoints) {
            if (entries[0].kind !== 'event' || !changed.has(key)) { continue; }
            const existing = listeners.get(key);
            if (existing) { for (const entry of entries) { existing.push(entry); } }
            else { listeners.set(key, entries.slice()); }
        }
    }
    if (duplicateProducer) { notes.add('Several workspace folders use the resource name ' + saved.name + '. Export call targets are ambiguous.'); }
    for (const call of calls) {
        const key = endpointKey(call.kind, call.name);
        const partial = baseline.incomplete.has(call.kind) || current.incomplete.has(call.kind)
            || (call.kind === 'export' ? duplicateProducer : partialListeners);
        const finding = staleCall(call, baseline.endpoints.get(key) ?? [], current.endpoints.get(key) ?? [], listeners.get(key) ?? [], partial);
        if (finding) { findings.push(finding); }
    }
    changes.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    findings.sort((a, b) => a.location.id.localeCompare(b.location.id) || a.location.path.localeCompare(b.location.path)
        || a.location.start - b.location.start);
    return { changes, findings, notes: [...notes] };
}
