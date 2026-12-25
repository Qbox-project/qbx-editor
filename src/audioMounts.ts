import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import { assetGlobMatches, readAssetBytes } from './assetInventory';
import { luaTokens, type LuaToken } from './manifestLite';

type AudioMountType = 'AUDIO_SOUNDDATA' | 'AUDIO_WAVEPACK';
export interface AudioMounts {
    manifest: string; hasWavePacks: boolean; wavePacks: string[]; soundData: string[];
    uninspected?: Partial<Record<AudioMountType, boolean>>;
}

const symbol = (token: LuaToken | undefined, text: string) => token?.kind === 'symbol' && token.text === text;

/** A literal string or a table containing only literal strings. */
function pathArguments(tokens: LuaToken[], at: number): { paths: string[]; end: number } | undefined {
    if (tokens[at]?.kind === 'string') { return { paths: [tokens[at].text], end: at + 1 }; }
    if (!symbol(tokens[at++], '{')) { return; }
    const paths: string[] = [];
    while (tokens[at]?.kind === 'string') {
        paths.push(tokens[at++].text);
        if (!symbol(tokens[at], ',') && !symbol(tokens[at], ';')) { break; }
        at++;
    }
    return symbol(tokens[at], '}') ? { paths, end: at + 1 } : undefined;
}

/** Read literal arguments in curried and parenthesized data_file calls. A computed
 * argument cannot establish that the resource mounts the path written in a string. */
export function audioMounts(source: string, manifest: string): AudioMounts {
    const result: AudioMounts = { manifest, hasWavePacks: false, wavePacks: [], soundData: [] };
    function uninspected(type: AudioMountType) { (result.uninspected ??= {})[type] = true; }
    const tokens = luaTokens(source);
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].kind !== 'name' || tokens[i].text !== 'data_file' || symbol(tokens[i - 1], '.') || symbol(tokens[i - 1], ':')) { continue; }
        let at = i + 1;
        const opened = symbol(tokens[at], '(');
        if (opened) { at++; }
        if (tokens[at]?.kind !== 'string') { uninspected('AUDIO_SOUNDDATA'); uninspected('AUDIO_WAVEPACK'); continue; }
        const type = tokens[at++].text.toUpperCase();
        if (type !== 'AUDIO_WAVEPACK' && type !== 'AUDIO_SOUNDDATA') { continue; }
        const paths = type === 'AUDIO_WAVEPACK' ? result.wavePacks : result.soundData;
        if (type === 'AUDIO_WAVEPACK') { result.hasWavePacks = true; }
        let close = false;
        if (opened) {
            if (symbol(tokens[at], ',')) { close = true; at++; }
            else if (symbol(tokens[at], ')')) { at++; }
            else { uninspected(type); continue; }
        }
        if (!close && symbol(tokens[at], '(')) { close = true; at++; }
        const args = pathArguments(tokens, at);
        if (!args || (close && !symbol(tokens[args.end], ')')) || symbol(tokens[args.end + (close ? 1 : 0)], '..')) {
            uninspected(type); continue;
        }
        for (const value of args.paths) {
            const declared = value.replaceAll('\\', '/');
            if (!declared || declared.startsWith('@') || declared.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(declared)
                || declared.split('/').includes('..')) { uninspected(type); continue; }
            paths.push(path.posix.normalize(declared).replace(/\/+$/, '') || '.');
        }
    }
    return result;
}

export async function readAudioMounts(root: string): Promise<AudioMounts> {
    for (const manifest of ['fxmanifest.lua', '__resource.lua']) {
        if ((await stat(path.join(root, manifest)).catch(() => undefined))?.isFile()) {
            return audioMounts((await readAssetBytes(root, manifest, 1024 * 1024)).toString('utf8'), manifest);
        }
    }
    throw new Error('The resource manifest changed during audio lookup.');
}

export function matchingMount(patterns: readonly string[], target: string): string | undefined {
    let budget = 32_000_000;
    return patterns.find(pattern => {
        if (!/[?*]/.test(pattern)) { return target === pattern; }
        budget -= pattern.length * target.length;
        if (budget < 0) { throw new Error('Audio mount patterns exceeded the local lookup limit.'); }
        return assetGlobMatches(pattern, target);
    });
}

export function mountedPath(patterns: readonly string[], target: string): boolean {
    return matchingMount(patterns, target) !== undefined;
}
