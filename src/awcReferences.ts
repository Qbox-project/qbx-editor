import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { assetGlobMatches, assetHash, readAssetBytes } from './assetInventory';
import { scanAssetScope } from './assetScope';
import { audioHash, type AudioRelEntry } from './audioRel';
import { MAX_AWC_BYTES, readAwc, type AwcStream } from './awcFormat';
import { parseManifest } from './manifestLite';

export const AWC_ID_MASK = 0x1fffffff;
export const hex = (value: number): string => '0x' + value.toString(16).toUpperCase().padStart(8, '0');
const manifests = ['fxmanifest.lua', '__resource.lua'];
export interface WaveBankLocation { root: string; relative: string; container: string; hash: number }
type Sound = NonNullable<AudioRelEntry['simpleSound']>;

/** Match literal manifest paths against discovered directories. Never open a path taken from REL or Lua. */
export async function findWaveBanks(uri: vscode.Uri, current: () => boolean = () => true): Promise<WaveBankLocation[]> {
    if (uri.scheme !== 'file') { throw new Error('Wave pack lookup requires a local resource folder.'); }
    const scope = await scanAssetScope(uri.fsPath, current);
    if (!current()) { return []; }
    const files = scope.files.filter(file => file.extension === '.awc');
    const declared: string[] = [];
    let hasWavepacks = false;
    if (scope.resource) {
        const manifest = (await Promise.all(manifests.map(async name =>
            (await stat(path.join(scope.root, name)).catch(() => undefined))?.isFile() ? name : undefined))).find(Boolean);
        if (!manifest) { throw new Error('The resource manifest changed during wave pack lookup.'); }
        const source = await readAssetBytes(scope.root, manifest, 1024 * 1024);
        for (const entry of parseManifest(source.toString('utf8'))) {
            if (entry.name !== 'data_file' || entry.values[0]?.text.toUpperCase() !== 'AUDIO_WAVEPACK') { continue; }
            hasWavepacks = true;
            for (const value of entry.values.slice(1)) {
                const directory = value.text.replaceAll('\\', '/');
                if (!directory || directory.startsWith('@') || directory.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(directory)
                    || directory.split('/').includes('..')) { continue; }
                declared.push(directory.replace(/^\.\//, '').replace(/\/+$/, '') || '.');
            }
        }
    }
    const exact = new Set(declared.filter(pattern => !/[?*]/.test(pattern)).map(pattern => pattern.toLowerCase()));
    const globs = declared.filter(pattern => /[?*]/.test(pattern)).map(pattern => pattern.toLowerCase());
    const directories = new Map<string, boolean>();
    const sameResource = new Map<string, boolean>([['.', true]]);
    async function belongs(directory: string): Promise<boolean> {
        const cached = sameResource.get(directory);
        if (cached !== undefined) { return cached; }
        const parent = path.posix.dirname(directory);
        const local = await belongs(parent) && !(await Promise.all(manifests.map(async name =>
            (await stat(path.join(scope.root, directory, name)).catch(() => undefined))?.isFile()))).some(Boolean);
        sameResource.set(directory, local);
        return local;
    }
    let budget = 32_000_000;
    function mounted(directory: string): boolean {
        const key = directory.toLowerCase();
        const prior = directories.get(key);
        if (prior !== undefined) { return prior; }
        const matches = exact.has(key) || globs.some(pattern => {
            budget -= Math.max(1, pattern.length * key.length);
            if (budget < 0) { throw new Error('Wave pack patterns exceeded the local scan limit.'); }
            return assetGlobMatches(pattern, key);
        });
        directories.set(key, matches);
        return matches;
    }
    const results: WaveBankLocation[] = [];
    for (const file of files) {
        if (!current()) { break; }
        const parts = file.relative.split('/');
        parts[parts.length - 1] = file.stem;
        const containers = new Set<string>();
        if (hasWavepacks) {
            for (let depth = parts.length - 1; depth > 0; depth--) {
                if (mounted(parts.slice(0, depth).join('/'))) { containers.add(parts.slice(depth - 1).join('/')); }
            }
            if (exact.has('.')) { containers.add(path.basename(scope.root) + '/' + parts.join('/')); }
        } else {
            containers.add(parts.slice(-2).join('/'));
        }
        if (!containers.size || !await belongs(path.posix.dirname(file.relative))) { continue; }
        for (const container of containers) {
            if (/^[\x20-\x7e]{1,1024}$/.test(container)) {
                results.push({ root: scope.root, relative: file.relative, container, hash: assetHash(container) });
            }
        }
    }
    if (!results.length && scope.incomplete) { throw new Error('No matching wave packs were found within the local resource scan limit.'); }
    return results;
}

export function containerMatches(bank: WaveBankLocation, container: number): boolean {
    return bank.hash === container || assetHash(bank.container.replaceAll('/', '\\')) === container;
}

export async function readWaveBank(bank: WaveBankLocation): Promise<Buffer> {
    return readAssetBytes(bank.root, bank.relative, MAX_AWC_BYTES);
}

export function referencedStream(streams: readonly AwcStream[], wave: number): AwcStream {
    const matches = streams.filter(stream => stream.id === (wave & AWC_ID_MASK));
    if (!matches.length) { throw new Error(`The bank has no stream with AWC ID ${hex(wave & AWC_ID_MASK)} for REL hash ${hex(wave)}.`); }
    if (matches.length > 1) { throw new Error('Multiple directory entries share the referenced AWC stream ID. Open the bank to inspect them.'); }
    return matches[0];
}

/** A selected bare AWC ID cannot supply the three high bits of the REL hash. */
export function waveIdentityProblem(input: string, id: number): string | undefined {
    const value = input.trim();
    if (/^(?:0x|hash_)/i.test(value) && !/^(?:0x|hash_)[\da-f]{8}$/i.test(value)) { return 'Enter all eight hexadecimal digits of the DAT54 hash.'; }
    try {
        if ((audioHash(value) & AWC_ID_MASK) !== id) { return `The low 29 bits must match AWC stream ID ${hex(id)}.`; }
    } catch (error) { return error instanceof Error ? error.message : String(error); }
    return undefined;
}

export function namesInBank(streams: readonly AwcStream[], names: ReadonlyMap<number, string>): Map<number, Set<string>> {
    const candidates = new Map<number, Set<string>>(streams.map(stream => [stream.id, new Set<string>()]));
    for (const [hash, name] of names) {
        const id = hash & AWC_ID_MASK, matches = candidates.get(id);
        if (matches && !waveIdentityProblem(name, id)) { matches.add(name); }
    }
    return candidates;
}

function chooseBank(banks: WaveBankLocation[], title: string) {
    return vscode.window.showQuickPick(banks.map(bank => ({
        label: bank.container, description: hex(bank.hash), detail: bank.relative, bank,
    })), { title, placeHolder: 'Find by container name, hash or resource path', matchOnDescription: true, matchOnDetail: true });
}

interface StreamOption extends vscode.QuickPickItem { stream: AwcStream; known: string[] }

/** Hash a typed name or full hash so an unlisted identity can still locate its 29-bit directory entry. */
async function chooseStream(options: StreamOption[]): Promise<{ choice: StreamOption; typed?: string } | undefined> {
    const picker = vscode.window.createQuickPick<StreamOption>();
    picker.title = 'Choose Wave Stream';
    picker.placeholder = 'Find by stream name, AWC ID or full REL hash';
    picker.matchOnDescription = picker.matchOnDetail = true;
    picker.items = options;
    const byId = new Map(options.map(option => [option.stream.id, option]));
    let pinned: StreamOption | undefined;
    picker.onDidChangeValue(value => {
        let match: StreamOption | undefined;
        try { match = byId.get(audioHash(value) & AWC_ID_MASK); } catch { /* Partial search input. */ }
        if (pinned === match) { return; }
        pinned = match;
        picker.items = match ? options.map(option => option === match ? { ...option, alwaysShow: true } : option) : options;
    });
    try {
        return await new Promise(resolve => {
            picker.onDidAccept(() => {
                const choice = picker.selectedItems[0];
                if (!choice) { return; }
                const input = picker.value.trim();
                // A user often searches for the visible AWC ID. In that case still ask for its missing bits.
                const typed = !waveIdentityProblem(input, choice.stream.id)
                    && (!/^(?:0x|hash_)/i.test(input) || audioHash(input) > AWC_ID_MASK) ? input : undefined;
                resolve({ choice, typed });
                picker.hide();
            });
            picker.onDidHide(() => resolve(undefined));
            picker.show();
        });
    } finally { picker.dispose(); }
}

export async function resolveWaveReference(uri: vscode.Uri, sound: Sound, current: () => boolean) {
    const banks = (await findWaveBanks(uri, current)).filter(bank => containerMatches(bank, sound.container));
    if (!current()) { return; }
    if (!banks.length) { throw new Error(`No local wave bank matches ${sound.containerName ?? hex(sound.container)} in this resource. Check its AUDIO_WAVEPACK declarations.`); }
    const bank = banks.length === 1 ? banks[0] : (await chooseBank(banks, 'Choose Matching Wave Bank'))?.bank;
    if (!bank || !current()) { return; }
    const bytes = await readWaveBank(bank);
    const stream = referencedStream(readAwc(bytes).streams, sound.wave);
    return { uri: vscode.Uri.file(path.join(bank.root, bank.relative)), bytes, stream };
}

export async function pickWaveReference(uri: vscode.Uri, names: ReadonlyMap<number, string>, entries: readonly AudioRelEntry[], current: () => boolean) {
    const banks = await findWaveBanks(uri, current);
    if (!current()) { return; }
    if (!banks.length) { throw new Error('No local wave banks found. Check the resource wave pack declarations or use Add simple sound to enter a path manually.'); }
    const bank = (await chooseBank(banks, 'Choose Wave Bank'))?.bank;
    if (!bank || !current()) { return; }
    const streams = readAwc(await readWaveBank(bank)).streams;
    if (!current()) { return; }
    if (!streams.length) { throw new Error('The selected wave bank contains no streams.'); }
    const candidates = namesInBank(streams, names);
    const backslashHash = assetHash(bank.container.replaceAll('/', '\\'));
    for (const { simpleSound } of entries) {
        if (simpleSound && (simpleSound.container === bank.hash || simpleSound.container === backslashHash)) {
            const name = names.get(simpleSound.wave), id = simpleSound.wave & AWC_ID_MASK;
            candidates.get(id)?.add(name && !waveIdentityProblem(name, id) ? name : hex(simpleSound.wave));
        }
    }
    const options = streams.map(stream => {
        const values = candidates.get(stream.id)!;
        if (stream.name && !waveIdentityProblem(stream.name, stream.id)) { values.add(stream.name); }
        const known = [...values];
        return { label: known.join(', ') || hex(stream.id), description: 'AWC ID ' + hex(stream.id),
            detail: [stream.codec, ...known.map(name => hex(audioHash(name)))].join(' · '), stream, known };
    });
    const picked = await chooseStream(options);
    if (!picked || !current()) { return; }
    const { choice, typed } = picked;
    referencedStream(streams, choice.stream.id); // A duplicate directory ID cannot identify either entry in a REL.
    const wave = await vscode.window.showInputBox({ title: 'Confirm DAT54 Wave Identity',
        prompt: `AWC stores 29 bits (${hex(choice.stream.id)}). Enter the stream name or full 32-bit REL hash, including its high three bits.`,
        value: typed ?? (choice.known.length === 1 ? choice.known[0] : undefined),
        validateInput: value => waveIdentityProblem(value, choice.stream.id) });
    return wave && current() ? { container: bank.container, wave } : undefined;
}
