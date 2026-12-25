/** Static string arguments of FiveM natives. Offsets are UTF-16 offsets, as in TextDocument. */
export interface LuaAssetReference {
    kind: 'particle' | 'sound' | 'label';
    name: string;
    dictionary?: string;
    soundSet?: string;
}

export const MAX_LUA_SOURCE_LENGTH = 1024 * 1024;
const MAX_TOKENS = 100_000;
const MAX_NAME = 1024;
const particleStarts = new Set([
    'StartParticleFxLoopedAtCoord', 'StartParticleFxLoopedOnEntity', 'StartParticleFxLoopedOnEntityBone',
    'StartParticleFxLoopedOnPedBone', 'StartParticleFxNonLoopedAtCoord', 'StartParticleFxNonLoopedOnEntity',
    'StartParticleFxNonLoopedOnPedBone', 'StartNetworkedParticleFxLoopedOnEntity', 'StartNetworkedParticleFxLoopedOnEntityBone',
    'StartNetworkedParticleFxNonLoopedAtCoord', 'StartNetworkedParticleFxNonLoopedOnEntity',
    'StartNetworkedParticleFxNonLoopedOnEntityBone', 'StartNetworkedParticleFxNonLoopedOnPedBone',
    'StartParticleFxLoopedOnEntity_2', 'StartParticleFxLoopedOnEntityBone_2', 'StartParticleFxNonLoopedAtCoord_2',
    'StartParticleFxNonLoopedOnEntity_2', 'StartParticleFxNonLoopedOnPedBone_2',
]);
const selectors = new Set(['UseParticleFxAsset', 'UseParticleFxAssetNextCall', 'SetPtfxAssetNextCall']);
const soundSetArgument = new Map([['PlaySound', 2], ['PlaySoundFrontend', 2], ['PlaySoundFromEntity', 3], ['PlaySoundFromCoord', 5]]);
const labels = new Set([
    'GetLabelText', 'GetFilenameForAudioConversation', 'DoesTextLabelExist', 'AddTextComponentSubstringTextLabel',
    'AddTextComponentItemString', 'BeginTextCommandBusyString', 'BeginTextCommandBusyspinnerOn', 'BeginTextCommandClearPrint',
    'BeginTextCommandDisplayHelp', 'BeginTextCommandDisplayText', 'BeginTextCommandGetWidth', 'BeginTextCommandIsMessageDisplayed',
    'BeginTextCommandIsThisHelpMessageBeingDisplayed', 'BeginTextCommandLineCount', 'BeginTextCommandObjective',
    'BeginTextCommandOverrideButtonText', 'BeginTextCommandPrint', 'BeginTextCommandScaleformString', 'BeginTextCommandSetBlipName',
    'BeginTextCommandThefeedPost', 'BeginTextCommandTimer', 'BeginTextCommandWidth', 'BeginTextComponent',
    'SetLoadingPromptTextEntry', 'SetNotificationTextEntry', 'SetTextComponentFormat', 'SetTextEntry', 'SetTextEntryForWidth',
    'SetTextEntry_2', 'SetTextGxtEntry', 'DisplayHelpTextThisFrame', 'GetLengthOfStringWithThisTextLabel',
]);
const otherLabelArguments = new Map<string, number[]>([
    ['SetBlipNameFromTextFile', [1]], ['SetWarningMessage', [0, 2]], ['SetWarningMessageWithHeader', [0, 1, 3]],
    ['SetWarningMessageWithHeaderExtended', [0, 1, 4]], ['SetWarningMessageWithAlert', [0, 1, 4]],
    ['SetWarningMessageWithHeaderAndSubstringFlags', [0, 1, 3]],
]);
const hashLabels = new Set(['AddTextComponentSubstringTextLabelHashKey', 'OverrideMultiplayerChatPrefix']);

interface Token {
    syntax: string;
    literal?: string;
    parent: number;
    mate: number;
}

const escapes: Readonly<Record<string, string>> = { a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v',
    '\\': '\\', "'": "'", '"': '"', '\n': '\n', '\r': '\n', '\r\n': '\n' };

function readQuote(source: string, start: number): { end: number; literal?: string } {
    const quote = source[start];
    let value = '', valid = true, at = start + 1;
    const escape = /z[ \t\v\f\r\n]*|x[\da-fA-F]{2}|u\{[\da-fA-F]+\}|\d{1,3}|\r\n|[\s\S]/y;
    while (at < source.length) {
        let char = source[at++];
        if (char === quote) { return { end: at, literal: valid ? value : undefined }; }
        if (char === '\r' || char === '\n') { break; }
        if (char === '\\') {
            escape.lastIndex = at;
            const sequence = escape.exec(source)?.[0];
            if (!sequence) { break; }
            at = escape.lastIndex;
            if (sequence.startsWith('z')) { continue; }
            if (sequence in escapes) { char = escapes[sequence]; }
            else {
                const byte = sequence.length > 1 && sequence[0] === 'x' ? parseInt(sequence.slice(1), 16)
                    : sequence.startsWith('u{') ? parseInt(sequence.slice(2, -1), 16) : Number(sequence);
                if (!Number.isInteger(byte) || byte < 0x20 || byte > 0x7e) { valid = false; }
                else { char = String.fromCharCode(byte); }
            }
        }
        if (value.length >= MAX_NAME || char < ' ' || char > '~') { valid = false; }
        if (valid) { value += char; }
    }
    return { end: at };
}

/** Skip complete comments and strings even when they contain parentheses, commas or other native names. */
function lex(source: string, cursor: number): { tokens: Token[]; selected: number } | undefined {
    const next = /\s+|--\[(=*)\[|--[^\r\n]*|\/\*|\[(=*)\[|`[^`\r\n]*`?|[A-Za-z_]\w*|\.\.\.?|[\s\S]/gy;
    const closeFor: Readonly<Record<string, string>> = { ')': '(', '}': '{', ']': '[' };
    const tokens: Token[] = [];
    let parent = -1, selected = -1;
    for (let match: RegExpExecArray | null; (match = next.exec(source));) {
        let syntax = match[0], end = next.lastIndex, literal: string | undefined;
        if (/^\s/.test(syntax)) { continue; }
        if (match[1] !== undefined || match[2] !== undefined || syntax === '/*') {
            const endMarker = syntax === '/*' ? '*/' : ']' + (match[1] ?? match[2]) + ']';
            const at = source.indexOf(endMarker, end);
            next.lastIndex = at < 0 ? source.length : at + endMarker.length;
            if (match[2] === undefined) { continue; }
            if (at >= end && at - end <= MAX_NAME + 2) {
                const text = source.slice(end, at).replace(/^(?:\r\n|\n\r|[\r\n])/, '');
                if (!/[^\x20-\x7e]/.test(text)) { literal = text; }
            }
            end = next.lastIndex; syntax = '';
        } else if (syntax.startsWith('--')) { continue; }
        else if (syntax === '"' || syntax === "'") {
            ({ end, literal } = readQuote(source, match.index));
            next.lastIndex = end; syntax = '';
        } else if (syntax.startsWith('`') && syntax.length > 2 && syntax.endsWith('`')) {
            const text = syntax.slice(1, -1);
            if (text.length <= MAX_NAME && !/[^\x20-\x7e]/.test(text)) { literal = text; }
            syntax = '`';
        }
        if (tokens.length === MAX_TOKENS) { return undefined; }
        const index = tokens.length;
        const token = { syntax, literal, parent, mate: -1 };
        tokens.push(token);
        if (literal && cursor >= match.index && cursor < end) { selected = index; }
        if (syntax === '(' || syntax === '[' || syntax === '{') { parent = index; }
        if (syntax === ')' || syntax === ']' || syntax === '}') {
            if (tokens[parent]?.syntax === closeFor[syntax]) {
                tokens[parent].mate = index; token.mate = parent; parent = tokens[parent].parent;
            } else { parent = -1; }
        }
    }
    return selected >= 0 ? { tokens, selected } : undefined;
}

function bareFunction(tokens: Token[], index: number): string | undefined {
    if (['.', ':', 'function'].includes(tokens[index - 1]?.syntax)) { return undefined; }
    return tokens[index]?.syntax;
}

/** Only carry a selector through a direct start, including a return or simple assignment of its handle. */
function selectedDictionary(tokens: Token[], fn: number): string | undefined {
    let before = fn - 1;
    if (tokens[before]?.syntax === 'return') { before--; }
    else if (tokens[before]?.syntax === '=' && /^[a-zA-Z_]\w*$/.test(tokens[before - 1]?.syntax ?? '')) {
        before -= 2;
        if (tokens[before]?.syntax === 'local') { before--; }
    }
    while (tokens[before]?.syntax === ';') { before--; }
    const last = tokens[before];
    if (!last) { return undefined; }
    let selector = before - 1, argument = last;
    if (last.syntax === ')' && last.mate === before - 2) {
        selector = last.mate - 1; argument = tokens[last.mate + 1];
    }
    if (argument.syntax !== '' || !argument.literal) { return undefined; }
    if (!selectors.has(bareFunction(tokens, selector) ?? '') || tokens[selector].parent !== tokens[fn].parent) { return undefined; }
    // A selector used in an expression (e.g. "flag and UseParticleFxAsset(...)") may not run.
    const prior = tokens[selector - 1]?.syntax;
    if (prior && ![';', ')', '}', ']', '`'].includes(prior)) {
        if (!/^\w+$/.test(prior) || ['and', 'or', 'not', 'if', 'elseif', 'while', 'until', 'return'].includes(prior)) {
            return undefined;
        }
    }
    return argument.literal;
}

function callArguments(tokens: Token[], open: number): (number | undefined)[] {
    const args: (number | undefined)[] = [];
    const end = tokens[open].mate;
    let start = open + 1;
    for (let at = start; at <= end; at++) {
        const token = tokens[at];
        if (token.syntax === 'function') { return []; } // A bare function body may contain other comma-separated expressions.
        if (at === end || token.syntax === ',') {
            args.push(at === start + 1 ? start : undefined);
            start = at + 1;
        } else if (token.mate > at) { at = token.mate; }
    }
    return args;
}

export function luaAssetReference(source: string, cursor: number): LuaAssetReference | undefined {
    if (source.length > MAX_LUA_SOURCE_LENGTH) { return undefined; }
    const scanned = lex(source, cursor);
    if (!scanned) { return undefined; }
    const { tokens, selected } = scanned, literal = tokens[selected], name = literal.literal!;
    let args: (number | undefined)[], fn: number;
    if (literal.syntax === '' && bareFunction(tokens, selected - 1) && /^[A-Za-z_]/.test(tokens[selected - 1].syntax)) {
        fn = selected - 1; args = [selected]; // Lua's single-string call form.
    } else {
        if (tokens[literal.parent]?.syntax !== '(' || tokens[literal.parent].mate < 0) { return undefined; }
        fn = literal.parent - 1; args = callArguments(tokens, literal.parent);
    }
    const native = bareFunction(tokens, fn);
    if (!native) { return undefined; }
    if (literal.syntax === '`') {
        return hashLabels.has(native) && args[0] === selected ? { kind: 'label', name } : undefined;
    }
    if (args[0] === selected && particleStarts.has(native)) {
        return { kind: 'particle', name, dictionary: selectedDictionary(tokens, fn) };
    }
    const set = soundSetArgument.get(native);
    if (set !== undefined && args[1] === selected) {
        const soundSet = tokens[args[set] ?? -1];
        if (soundSet?.syntax === '' && soundSet.literal) { return { kind: 'sound', name, soundSet: soundSet.literal }; }
    }
    if ((labels.has(native) && args[0] === selected) || otherLabelArguments.get(native)?.includes(args.indexOf(selected))) {
        return { kind: 'label', name };
    }
    return undefined;
}
