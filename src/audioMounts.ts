import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import { assetGlobMatches, readAssetBytes } from './assetInventory';
import { luaTokens, type LuaToken } from './manifestLite';

export interface AudioMounts { manifest: string; hasWavePacks: boolean; wavePacks: string[]; soundData: string[] }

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
    const tokens = luaTokens(source);
    for (let i = 0; i < tokens.length; i++) {
        if (tokens[i].kind !== 'name' || tokens[i].text !== 'data_file' || symbol(tokens[i - 1], '.') || symbol(tokens[i - 1], ':')) { continue; }
        let at = i + 1;
        const opened = symbol(tokens[at], '(');
        if (opened) { at++; }
        if (tokens[at]?.kind !== 'string') { continue; }
        const type = tokens[at++].text.toUpperCase();
        const paths = type === 'AUDIO_WAVEPACK' ? result.wavePacks : type === 'AUDIO_SOUNDDATA' ? result.soundData : undefined;
        if (!paths) { continue; }
        if (type === 'AUDIO_WAVEPACK') { result.hasWavePacks = true; }
        let close = false;
        if (opened) {
            if (symbol(tokens[at], ',')) { close = true; at++; }
            else if (symbol(tokens[at], ')')) { at++; }
            else { continue; }
        }
        if (!close && symbol(tokens[at], '(')) { close = true; at++; }
        const args = pathArguments(tokens, at);
        if (!args || (close && !symbol(tokens[args.end], ')')) || symbol(tokens[args.end + (close ? 1 : 0)], '..')) { continue; }
        for (const value of args.paths) {
            const declared = value.replaceAll('\\', '/');
            if (!declared || declared.startsWith('@') || declared.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(declared)
                || declared.split('/').includes('..')) { continue; }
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

export function mountedPath(patterns: readonly string[], target: string): boolean {
    let budget = 32_000_000;
    return patterns.some(pattern => {
        if (!/[?*]/.test(pattern)) { return target === pattern; }
        budget -= pattern.length * target.length;
        if (budget < 0) { throw new Error('Audio mount patterns exceeded the local lookup limit.'); }
        return assetGlobMatches(pattern, target);
    });
}
