import * as path from 'node:path';
import * as vscode from 'vscode';
import { message } from './assetFiles';
import { findScopeRoot } from './assetScope';
import type { AudioDocument } from './audioEditor';
import { mountedPath, readAudioMounts } from './audioMounts';
import { audioHash } from './audioRel';
import { containerMatches, findWaveBanks, hex, type WaveBankLocation } from './awcReferences';

export interface NewSimpleSound { name: string; container: string; wave: string; slot: number }
export interface PlayableExample { code: string; notes: string[] }

function luaString(value: string): string {
    return "'" + value.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('\n', '\\n').replaceAll('\r', '\\r') + "'";
}

export function playableLua(set: string, event: string, container: string | undefined): string {
    return [
        'CreateThread(function()',
        `    local bank = ${luaString(container?.replaceAll('\\', '/') ?? '<pack>/<bank>')}`,
        '    local deadline = GetGameTimer() + 5000',
        '    while not RequestScriptAudioBank(bank, false) do',
        '        if GetGameTimer() >= deadline then',
        "            print('Could not load audio bank ' .. bank)",
        '            return',
        '        end',
        '        Wait(0)',
        '    end',
        '    local soundId = GetSoundId()',
        '    if soundId ~= -1 then',
        `        PlaySoundFromEntity(soundId, ${luaString(event)}, PlayerPedId(), ${luaString(set)}, false, 0)`,
        '        while not HasSoundFinished(soundId) do',
        '            Wait(0)',
        '        end',
        '        ReleaseSoundId(soundId)',
        '    end',
        '    ReleaseNamedScriptAudioBank(bank)',
        'end)',
    ].join('\n');
}

export function nativeNameProblem(value: string): string | undefined {
    if (/^(0x|hash_)/i.test(value.trim())) { return 'Enter the actual name passed to the Lua native. A hexadecimal hash cannot supply that name.'; }
    try { audioHash(value); } catch (error) { return message(error); }
    return undefined;
}

export async function checkSoundMounts(uri: vscode.Uri, container: number, containerName: string | undefined,
    current: () => boolean, pickedBank?: WaveBankLocation): Promise<{ notes: string[]; containerName?: string }> {
    if (uri.scheme !== 'file') { return { containerName, notes: ['Open the DAT54 in its local FiveM resource to check AUDIO_SOUNDDATA and AUDIO_WAVEPACK.'] }; }
    const { root, resource } = await findScopeRoot(uri.fsPath);
    if (!resource) { return { containerName, notes: ['Place the DAT54 and AWC under a resource with fxmanifest.lua. Declare the logical .dat path as AUDIO_SOUNDDATA and the wave bank directory as AUDIO_WAVEPACK.'] }; }
    const mounts = await readAudioMounts(root);
    const relative = path.relative(root, uri.fsPath).split(path.sep).join('/');
    const notes: string[] = [];
    if (!/\.dat(?:54\.rel)?$/i.test(relative)) {
        notes.push('Save this dictionary as <name>.dat54.rel and declare its <name>.dat path as AUDIO_SOUNDDATA.');
    } else {
        const logical = relative.replace(/(\.dat)54\.rel$/i, '$1');
        if (!mountedPath(mounts.soundData, logical)) {
            notes.push(`No matching literal AUDIO_SOUNDDATA declaration in ${mounts.manifest}. Add: data_file 'AUDIO_SOUNDDATA' ${luaString(logical)}`);
        }
    }
    const banks = pickedBank && pickedBank.root === root ? [pickedBank]
        : (await findWaveBanks(uri, current, true)).filter(bank => containerMatches(bank, container));
    if (!banks.length) {
        notes.push(`Could not locate the saved AWC for ${containerName ?? hex(container)}. Place its bank in this resource and declare its directory in ${mounts.manifest} with data_file 'AUDIO_WAVEPACK' '<wave pack directory>'.`);
    } else if (!banks.some(bank => mountedPath(mounts.wavePacks, bank.packDirectory))) {
        const directories = [...new Set(banks.map(bank => bank.packDirectory))];
        if (directories.length === 1) {
            notes.push(`No matching literal AUDIO_WAVEPACK declaration in ${mounts.manifest}. Add: data_file 'AUDIO_WAVEPACK' ${luaString(directories[0])}`);
        } else {
            notes.push(`Several local banks match. Add data_file 'AUDIO_WAVEPACK' for the intended directory in ${mounts.manifest}: ${directories.join(', ')}.`);
        }
    }
    if (!notes.length) { notes.push(`Found matching AUDIO_WAVEPACK and AUDIO_SOUNDDATA declarations in ${mounts.manifest}.`); }
    const bankNames = new Set(banks.map(bank => bank.container));
    return { containerName: containerName ?? (bankNames.size === 1 ? banks[0].container : undefined), notes };
}

/** Stage the complete edit after all dialogs and I/O. Cancel or a stale revision changes nothing. */
export async function promptPlayableSound(document: AudioDocument, selectedHash: unknown, selectedOffset: unknown, current: () => boolean) {
    const title = 'Create Playable Sound';
    const selected = document.soundReference(selectedHash, selectedOffset);
    const picked = selected ? undefined : await document.pickWave(current, true);
    if ((!picked && !selected) || !current()) { return; }
    const existing = picked ? document.soundsForWave(picked.bank, picked.wave) : [];
    let childHash = selected && typeof selectedHash === 'number' ? selectedHash : existing[0]?.hash;
    if (existing.length > 1) {
        const child = await vscode.window.showQuickPick(existing.map(entry => ({ label: entry.name ?? hex(entry.hash), description: hex(entry.hash), entry })),
            { title, placeHolder: 'Choose the SimpleSound that should play this stream' });
        if (!child || !current()) { return; }
        childHash = child.entry.hash;
    }
    const set = (await vscode.window.showInputBox({ title, prompt: 'Sound-set name used by Lua (existing or new)',
        validateInput: input => document.setNameProblem(input) }))?.trim();
    if (!set || !current()) { return; }
    const event = (await vscode.window.showInputBox({ title, prompt: 'Event name to play within this sound set',
        validateInput: input => document.setNameProblem(set, input) }))?.trim();
    if (!event || !current()) { return; }
    let sound: string | NewSimpleSound;
    if (childHash !== undefined) { sound = hex(childHash); }
    else if (picked) {
        const name = (await vscode.window.showInputBox({ title, prompt: 'Name for the new SimpleSound entry', value: set + '_' + event,
            validateInput: input => {
                const problem = document.nameProblem(input);
                return problem ?? (audioHash(input) === audioHash(set) ? 'Use a different name from the sound set.' : undefined);
            } }))?.trim();
        if (!name || !current()) { return; }
        sound = { name, container: picked.container, wave: picked.wave, slot: 0 };
    } else { return; }
    let containerName = picked?.container ?? selected?.containerName;
    let notes: string[];
    try {
        ({ notes, containerName } = await checkSoundMounts(document.uri, picked?.bank.hash ?? selected!.container,
            containerName, current, picked?.bank));
    } catch (error) {
        notes = [`Could not check the saved resource manifest. Verify the AUDIO_SOUNDDATA path and AUDIO_WAVEPACK directory. ${message(error)}`];
    }
    if (!current()) { return; }
    if (!containerName) { notes.push("Replace '<pack>/<bank>' in the Lua example with the wave pack and bank name."); }
    document.createPlayable(set, event, sound, notes, containerName);
    return { setHash: audioHash(set), eventHash: audioHash(event) };
}
