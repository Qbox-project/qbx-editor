import { lexResourceLua, type ResourceLuaScript, type ResourceLuaSide, type ResourceLuaSnapshot, type ResourceLuaToken } from './resourceLuaSources';

type Bag = 'Player' | 'Entity' | 'LocalPlayer' | 'GlobalState';
type KeyKind = 'literal' | 'wildcard' | 'dynamic';
type Replication = 'default' | 'explicit true' | 'explicit false' | 'dynamic' | 'omitted';

export interface StateBagReference {
    path: string;
    side: ResourceLuaSide;
    /** Zero-based UTF-16 positions. The range covers the key at its use site. */
    line: number;
    column: number;
    start: number;
    end: number;
    key?: string;
    keyKind: KeyKind;
    bag: Bag | 'handler';
    operation: 'read' | 'write' | 'handler';
    replication?: Replication;
    bagFilter?: string;
    bagFilterKind?: KeyKind;
}

type Value =
    | { kind: 'constructor' | 'holder' | 'bag' | 'setter'; bag: Bag }
    | { kind: 'handler' | 'nil' | 'environment' | 'other' }
    | { kind: 'string'; text: string }
    | { kind: 'boolean'; flag: boolean };
interface Expression {
    first: ResourceLuaToken;
    last: ResourceLuaToken;
    value?: Value;
    variable?: string;
    global?: string | null;
    member?: StateBagReference;
}
interface Binding { id: number; value?: Value }
interface Scope { locals: Map<string, Binding>; flow: 'block' | 'function' | 'loop'; start: number }
interface Mutations { all: Set<number | string>; loops: Map<number, Set<number | string>>; hasGoto: boolean }
interface ConditionalWrites { locals: Map<Binding, Value>; globals: Set<string> }

const globals = new Map<string, Value>([
    ['Player', { kind: 'constructor', bag: 'Player' }],
    ['Entity', { kind: 'constructor', bag: 'Entity' }],
    ['LocalPlayer', { kind: 'holder', bag: 'LocalPlayer' }],
    ['GlobalState', { kind: 'bag', bag: 'GlobalState' }],
    ['AddStateBagChangeHandler', { kind: 'handler' }],
    ['_ENV', { kind: 'environment' }], ['_G', { kind: 'environment' }],
]);
const binary = new Set(['and', 'or', '<', '>', '<=', '>=', '~=', '!=', '==', '|', '~', '&', '<<', '>>', '..', '+', '-', '*', '/', '//', '%', '^']);
const unary = new Set(['not', '-', '~', '#']);
const assignment = new Set(['=', '+=', '-=', '*=', '/=', '//=', '%=', '^=', '..=', '&=', '|=', '<<=', '>>=']);
const blockEnd = new Set(['end', 'until', 'elseif', 'else']);

function keyKind(expression: Expression, allowWildcard: boolean): KeyKind {
    if (expression.value?.kind === 'string') { return 'literal'; }
    return allowWildcard && expression.value?.kind === 'nil' ? 'wildcard' : 'dynamic';
}

/** Walk Lua statements and expressions so that table fields, parameter names and unrelated
 * receivers cannot introduce aliases. Only simple, lexically bound values carry evidence. */
class StateBagAnalyzer {
    private at = 0;
    private depth = 0;
    private readonly scopes: Scope[] = [{ locals: new Map(), flow: 'block', start: 0 }];
    private readonly overwrittenGlobals = new Set<string>();
    private conditional?: ConditionalWrites;
    readonly references: StateBagReference[] = [];

    constructor(private readonly script: ResourceLuaScript, private readonly tokens: ResourceLuaToken[],
        private readonly mutated: Mutations) {}

    run(): void {
        this.block();
        if (this.at !== this.tokens.length) { this.fail(); }
    }

    private syntax(offset = 0): string {
        const token = this.tokens[this.at + offset];
        return token?.kind === 'name' || token?.kind === 'symbol' ? token.text : '';
    }
    private fail(): never {
        const line = this.tokens[this.at]?.line ?? this.tokens.at(-1)?.line ?? 0;
        throw new SyntaxError(`unrecognized or incomplete Lua syntax near line ${line + 1}`);
    }
    private take(): ResourceLuaToken { return this.tokens[this.at++] ?? this.fail(); }
    private accept(text: string): boolean {
        if (this.syntax() !== text) { return false; }
        this.at++;
        return true;
    }
    private expect(text: string): void { if (!this.accept(text)) { this.fail(); } }
    private name(): ResourceLuaToken {
        if (this.tokens[this.at]?.kind !== 'name') { this.fail(); }
        return this.take();
    }
    private scope(flow: Scope['flow'], body: () => void): void {
        this.scopes.push({ locals: new Map(), flow, start: this.at });
        body();
        this.scopes.pop();
    }
    private declare(name: ResourceLuaToken, value?: Value): void {
        this.scopes[this.scopes.length - 1].locals.set(name.text, { id: name.start, value });
    }
    private lookup(name: string) {
        for (let i = this.scopes.length - 1; i >= 0; i--) {
            const binding = this.scopes[i].locals.get(name);
            if (binding) { return { binding, scope: i }; }
        }
        return { binding: undefined, scope: -1 };
    }
    private unstable(id: number | string, declared: number): boolean {
        if (!this.mutated.all.has(id)) { return false; }
        // A backward goto can revisit uses in the declaring block, too.
        if (this.mutated.hasGoto) { return true; }
        for (let i = declared + 1; i < this.scopes.length; i++) {
            const scope = this.scopes[i];
            if (scope.flow === 'function' || scope.flow === 'loop' && this.mutated.loops.get(scope.start)?.has(id)) { return true; }
        }
        return false;
    }
    private globalValue(name: string): Value | undefined {
        return this.overwrittenGlobals.has(name) || this.unstable(name, -1) ? undefined : globals.get(name);
    }
    private resolve(name: string): Value | undefined {
        const { binding, scope } = this.lookup(name);
        if (binding) { return this.unstable(binding.id, scope) ? undefined : binding.value; }
        if (!globals.has(name)) { return undefined; }
        const environment = this.lookup('_ENV');
        if (environment.binding ? environment.binding.value?.kind !== 'environment' || this.unstable(environment.binding.id, environment.scope)
            : !this.globalValue('_ENV')) { return undefined; }
        return this.globalValue(name);
    }
    private mutation(id: string | number, declared: number): void {
        this.mutated.all.add(id);
        for (let i = declared + 1; i < this.scopes.length; i++) {
            const scope = this.scopes[i];
            if (scope.flow !== 'loop') { continue; }
            let writes = this.mutated.loops.get(scope.start);
            if (!writes) { writes = new Set(); this.mutated.loops.set(scope.start, writes); }
            writes.add(id);
        }
    }
    private invalidate(name: string, global = false): void {
        const { binding, scope } = global ? { binding: undefined, scope: -1 } : this.lookup(name);
        if (binding) {
            if (binding.value) { this.mutation(binding.id, scope); this.clearLocal(binding); }
        } else if (globals.has(name) && (global || this.lookup('_ENV').binding?.value?.kind !== 'other')) {
            this.mutation(name, -1);
            this.clearGlobal(name);
        }
    }
    private clearLocal(binding: Binding): void {
        if (binding.value) { this.conditional?.locals.set(binding, binding.value); }
        binding.value = undefined;
    }
    private clearGlobal(name: string): void {
        if (!this.overwrittenGlobals.has(name)) { this.conditional?.globals.add(name); }
        this.overwrittenGlobals.add(name);
    }
    private record(bag: StateBagReference['bag'], operation: StateBagReference['operation'], key: Expression): StateBagReference {
        const { line, column, start } = key.first;
        return { path: this.script.path, side: this.script.side, start, end: key.last.end, line, column, bag, operation,
            keyKind: keyKind(key, operation === 'handler'), key: key.value?.kind === 'string' ? key.value.text : undefined };
    }
    private field(receiver: Expression, key: Expression): Expression {
        const value = receiver.value, text = key.value?.kind === 'string' ? key.value.text : undefined;
        const field: Expression = { first: receiver.first, last: key.last };
        if (value?.kind === 'environment') {
            field.value = text === undefined ? undefined : this.globalValue(text);
            field.global = text ?? null;
        }
        if (value?.kind === 'holder' && text === 'state') { field.value = { kind: 'bag', bag: value.bag }; }
        if (value?.kind === 'bag') {
            field.member = this.record(value.bag, 'read', key);
            // The CfxLua bag metatable returns a function for this special lookup.
            if (text === 'set') { field.value = { kind: 'setter', bag: value.bag }; }
            else { this.references.push(field.member); }
        }
        return field;
    }
    private call(value: Value | undefined, args: Expression[], method = false): Value | undefined {
        if (value?.kind === 'constructor' && args.length) {
            const arg = args[0].value;
            // Entity wraps numbers, Player also wraps strings. Both pass other values through.
            if (arg && !(value.bag === 'Player' && arg.kind === 'string')) { return arg; }
            return { kind: 'holder', bag: value.bag };
        }
        if (value?.kind === 'setter') {
            // In bag.set(bag, key, value, flag), the first argument occupies Lua's self slot.
            const offset = method ? 0 : 1, key = args[offset], replicate = args[offset + 2];
            if (key && args[offset + 1]) {
                const ref = this.record(value.bag, 'write', key);
                ref.replication = !replicate ? 'omitted' : replicate.value?.kind === 'boolean'
                    ? (replicate.value.flag ? 'explicit true' : 'explicit false') : 'dynamic';
                this.references.push(ref);
            }
        } else if (value?.kind === 'handler' && args.length >= 3) {
            const ref = this.record('handler', 'handler', args[0]), filter = args[1];
            ref.bagFilterKind = keyKind(filter, true);
            if (filter.value?.kind === 'string') { ref.bagFilter = filter.value.text; }
            this.references.push(ref);
        }
        return undefined;
    }
    private write(target: Expression, compound: boolean): void {
        if (target.variable) { this.invalidate(target.variable); }
        if (target.global === null) { for (const name of globals.keys()) { this.invalidate(name, true); } }
        else if (target.global !== undefined) { this.invalidate(target.global, true); }
        if (!target.member) { return; }
        const ref = compound ? { ...target.member } : target.member;
        ref.operation = 'write';
        ref.replication = 'default';
        if (compound || target.value?.kind === 'setter') { this.references.push(ref); }
    }
    private stringKey(token: ResourceLuaToken): Expression {
        return { first: token, last: token, value: { kind: 'string', text: token.text } };
    }

    private expressions(): Expression[] {
        const items: Expression[] = [];
        do { items.push(this.expression()); } while (this.accept(','));
        return items;
    }
    private expression(): Expression {
        this.enter();
        const first = this.tokens[this.at], result = this.operand();
        let computed = false;
        // All binary operators discard our static value, regardless of precedence.
        while (binary.has(this.syntax())) { this.at++; this.operand(); computed = true; }
        this.depth--;
        return computed ? { first, last: this.tokens[this.at - 1] } : result;
    }
    private operand(): Expression {
        const first = this.tokens[this.at];
        let negated = false;
        while (unary.has(this.syntax())) { this.at++; negated = true; }
        const item = this.atom();
        return negated ? { first, last: item.last } : item;
    }
    private atom(): Expression {
        const syntax = this.syntax(), token = this.take();
        let expr: Expression = { first: token, last: token };
        if (syntax === '(') {
            expr.value = this.expression().value;
            this.expect(')');
        } else if (syntax === '{') {
            this.tableBody();
            expr.value = { kind: 'other' };
        } else if (syntax === 'function') {
            this.functionBody(false);
            expr.value = { kind: 'other' };
        } else if (token.kind === 'string') {
            return this.stringKey(token);
        } else if (syntax === 'nil') {
            expr.value = { kind: 'nil' };
        } else if (syntax === 'true' || syntax === 'false') {
            expr.value = { kind: 'boolean', flag: syntax === 'true' };
        } else if (token.kind === 'name') {
            expr.variable = syntax;
            expr.value = this.resolve(syntax);
        } else if (token.kind !== 'hash' && token.kind !== 'number' && syntax !== '...') {
            this.fail();
        }
        expr.last = this.tokens[this.at - 1];
        while (this.at < this.tokens.length) {
            // CfxLua supports nil-safe suffixes such as player?.job and grades?[level].
            if (this.syntax() === '?' && ['.', '[', ':', '('].includes(this.syntax(1))) { this.at++; }
            if (this.accept('.')) {
                expr = this.field(expr, this.stringKey(this.name()));
            } else if (this.accept('[')) {
                expr = this.field(expr, this.expression());
                this.expect(']');
            } else if (this.accept(':')) {
                const method = this.name();
                const setter: Value | undefined = expr.value?.kind === 'bag' && method.text === 'set'
                    ? { kind: 'setter', bag: expr.value.bag } : undefined;
                this.call(setter, this.arguments(), true);
                expr = { first: expr.first, last: method };
            } else if (this.syntax() === '(' || this.syntax() === '{' || this.tokens[this.at]?.kind === 'string') {
                const value = this.call(expr.value, this.arguments());
                expr = { first: expr.first, last: this.tokens[this.at - 1], value };
            } else { break; }
            expr.last = this.tokens[this.at - 1];
        }
        return expr;
    }
    private arguments(): Expression[] {
        if (this.accept('(')) {
            const args = this.syntax() === ')' ? [] : this.expressions();
            this.expect(')');
            return args;
        }
        if (this.tokens[this.at]?.kind === 'string') { return [this.stringKey(this.take())]; }
        const first = this.tokens[this.at];
        this.expect('{');
        this.enter();
        this.tableBody();
        this.depth--;
        return [{ first, last: this.tokens[this.at - 1], value: { kind: 'other' } }];
    }
    private tableBody(): void {
        while (!this.accept('}')) {
            if (this.accept('[')) {
                this.expression(); this.expect(']'); this.expect('=');
            } else if (this.tokens[this.at]?.kind === 'name' && this.syntax(1) === '=') {
                this.at += 2; // name = value is a string field, never an assignment to a Lua local.
            }
            this.expression();
            if (!this.accept(',') && !this.accept(';')) { this.expect('}'); return; }
        }
    }
    private enter(): void {
        if (++this.depth > 192) { this.fail(); }
    }
    private block(): void {
        this.enter();
        while (this.at < this.tokens.length && !blockEnd.has(this.syntax())) { this.statement(); }
        this.depth--;
    }
    private functionBody(method: boolean): void {
        this.scope('function', () => {
            const open = this.tokens[this.at];
            this.expect('(');
            if (method) { this.declare({ ...open, text: 'self' }); }
            if (this.syntax() !== ')') {
                do {
                    if (this.accept('...')) { break; }
                    this.declare(this.name());
                } while (this.accept(','));
            }
            this.expect(')'); this.block(); this.expect('end');
        });
    }
    private ifStatement(): void {
        const outer = this.conditional, changed = new Set<Binding>(), changedGlobals = new Set<string>();
        const branch = () => {
            const writes: ConditionalWrites = { locals: new Map(), globals: new Set() };
            this.conditional = writes;
            this.scope('block', () => this.block());
            // An alternative branch starts with the values from before this branch.
            for (const [binding, original] of writes.locals) { binding.value = original; changed.add(binding); }
            for (const name of writes.globals) { this.overwrittenGlobals.delete(name); changedGlobals.add(name); }
            this.conditional = outer;
        };
        do {
            this.expression(); this.expect('then'); branch();
        } while (this.accept('elseif'));
        if (this.accept('else')) { branch(); }
        this.expect('end');
        for (const binding of changed) { this.clearLocal(binding); }
        for (const name of changedGlobals) { this.clearGlobal(name); }
    }
    private statement(): void {
        if (this.accept(';') || this.accept('break')) { return; }
        if (this.accept('goto')) { this.mutated.hasGoto = true; this.name(); return; }
        if (this.accept('::')) { this.name(); this.expect('::'); return; }
        if (this.accept('return')) {
            if (this.at < this.tokens.length && !blockEnd.has(this.syntax()) && this.syntax() !== ';') { this.expressions(); }
            return;
        }
        if (this.accept('local')) {
            if (this.accept('function')) { this.declare(this.name()); this.functionBody(false); return; }
            const names: ResourceLuaToken[] = [];
            do {
                names.push(this.name());
                if (this.accept('<')) { this.name(); this.expect('>'); }
            } while (this.accept(','));
            const values = this.accept('=') ? this.expressions() : [];
            // The RHS sees the prior bindings, including in "local Player = Player".
            names.forEach((name, i) => this.declare(name, values[i]?.value));
            return;
        }
        if (this.accept('function')) {
            const name = this.name();
            let target: Expression = { first: name, last: name, variable: name.text, value: this.resolve(name.text) };
            while (this.accept('.')) { target = this.field(target, this.stringKey(this.name())); }
            const method = this.accept(':');
            if (method) { target = this.field(target, this.stringKey(this.name())); }
            this.write(target, false);
            this.functionBody(method);
            return;
        }
        if (this.accept('if')) { this.ifStatement(); return; }
        if (this.accept('do')) {
            this.scope('block', () => this.block()); this.expect('end'); return;
        }
        if (this.accept('while')) {
            this.scope('loop', () => { this.expression(); this.expect('do'); this.block(); });
            this.expect('end');
            return;
        }
        if (this.accept('repeat')) {
            this.scope('loop', () => { this.block(); this.expect('until'); this.expression(); });
            return;
        }
        if (this.accept('for')) {
            const names: ResourceLuaToken[] = [];
            do { names.push(this.name()); } while (this.accept(','));
            if (!this.accept('=')) { this.expect('in'); }
            this.expressions(); this.expect('do');
            this.scope('loop', () => { for (const name of names) { this.declare(name); } this.block(); });
            this.expect('end');
            return;
        }
        const targets = this.expressions(), op = this.syntax();
        if (assignment.has(op)) {
            this.at++;
            this.expressions(); // RHS still sees the values from before a simultaneous assignment.
            for (const target of targets) { this.write(target, op !== '='); }
        }
    }
}

/** Inspect one saved resource. Optional notes describe scripts omitted due to syntax or token limits. */
export function buildStateBagIndex(snapshot: ResourceLuaSnapshot, notes?: string[]): StateBagReference[] {
    const index: StateBagReference[] = [];
    for (const script of snapshot.scripts) {
        if (!/\b(?:Entity|Player|LocalPlayer|GlobalState|AddStateBagChangeHandler)\b/.test(script.source)) { continue; }
        try {
            const tokens = lexResourceLua(script.source);
            const mutated: Mutations = { all: new Set(), loops: new Map(), hasGoto: false };
            let analyzer = new StateBagAnalyzer(script, tokens, mutated);
            analyzer.run();
            // A callback or later loop iteration may observe a reassignment that occurs
            // after its body in source order. Revisit captured bindings with that knowledge.
            if (mutated.all.size) { analyzer = new StateBagAnalyzer(script, tokens, mutated); analyzer.run(); }
            analyzer.references.sort((a, b) => a.start - b.start);
            for (const ref of analyzer.references) { index.push(ref); }
        } catch (error) {
            if (!(error instanceof SyntaxError || error instanceof RangeError)) { throw error; }
            notes?.push(`Skipped ${script.path}: ${error.message}.`);
        }
    }
    return index;
}

export function stateBagReferenceLabel(ref: StateBagReference): string {
    const bag = ref.bag === 'handler' ? 'AddStateBagChangeHandler'
        : ref.bag === 'Player' || ref.bag === 'Entity' ? `${ref.bag}(...).state`
        : ref.bag === 'LocalPlayer' ? 'LocalPlayer.state' : 'GlobalState';
    const key = ref.keyKind === 'wildcard' ? 'all keys' : ref.keyKind === 'dynamic' ? 'dynamic key' : JSON.stringify(ref.key);
    const filter = ref.bagFilterKind === 'literal' ? `bag filter ${JSON.stringify(ref.bagFilter)}`
        : ref.bagFilterKind === 'wildcard' ? 'all bags' : ref.bagFilterKind === 'dynamic' ? 'dynamic bag filter' : undefined;
    const details = [ref.side, ref.operation, bag, key, filter, ref.replication && `replication ${ref.replication}`].filter(Boolean);
    return `${details.join(' · ')} · ${ref.path}:${ref.line + 1}:${ref.column + 1}`;
}

export function searchStateBagIndex(index: readonly StateBagReference[], query: string): StateBagReference[] {
    const text = query.trim().toLowerCase();
    return index.filter(ref => !text || ref.key?.toLowerCase().includes(text) || stateBagReferenceLabel(ref).toLowerCase().includes(text));
}
