import * as vscode from 'vscode';
import { message } from './assetFiles';
import { readAudioMounts, matchingMount, type AudioMounts } from './audioMounts';
import { audioTypeName } from './audioTypeNames';
import { AWC_ID_MASK, findWaveBanks, hex, readWaveBank, referencedStream, type WaveBankLocation } from './awcReferences';
import { readAwc } from './awcFormat';
import { dictionaryOwner, lookupRecords, type Match, type Owner, type Snapshot } from './soundTraceLookup';

type Status = 'Found' | 'Missing' | 'Ambiguous' | 'Uninspected' | 'Path mismatch' | 'Type mismatch';
export interface TraceRow { link: string; status: Status; detail: string }
export interface TraceQuery {
    uri: vscode.Uri; source: string; setHash: number; eventHash: number; setName?: string; eventName?: string; childName?: string;
    snapshot?: Snapshot;
}
export interface SoundTraceReport {
    rows: TraceRow[];
    stream?: { bank: WaveBankLocation; wave: number; playable: boolean };
}
const named = (hash: number, name?: string) => name ? `${name} (${hex(hash)})` : hex(hash);
const ownerName = (owner: Owner) => vscode.workspace.asRelativePath(owner.uri, true);
const location = (match: Match) => `${ownerName(match.owner)} · record offset ${match.offset}`;

function chooseRecord(rows: TraceRow[], link: string, label: string, scope: string,
    result: Awaited<ReturnType<typeof lookupRecords>>): Match | undefined {
    const { total, matches, problems } = result;
    if (total > 1) {
        rows.push({ link, status: 'Ambiguous', detail: `${label} has ${total} candidate records.\n${matches.map(location).join('\n')}` });
        return;
    }
    if (problems.length) {
        rows.push({ link, status: 'Uninspected', detail: `${label} · ownership is uncertain in ${scope}.${total ? '\nCandidate: ' + location(matches[0]) : ''}\n${problems.join('\n')}` });
        return;
    }
    if (!total) {
        rows.push({ link, status: 'Missing', detail: `${label} has no matching record in ${scope}.` });
        return;
    }
    return matches[0];
}

function declaration(link: 'AUDIO_SOUNDDATA' | 'AUDIO_WAVEPACK', target: string, mounts: AudioMounts | undefined, failure?: string): TraceRow {
    if (failure) { return { link, status: 'Uninspected', detail: failure }; }
    if (!mounts) { return { link, status: 'Missing', detail: `No resource manifest for ${target}.` }; }
    const paths = link === 'AUDIO_SOUNDDATA' ? mounts.soundData : mounts.wavePacks;
    const match = matchingMount(paths, target);
    if (match) { return { link, status: 'Found', detail: `${mounts.manifest} · ${match}\nMatches ${target}` }; }
    if (mounts.uninspected?.[link]) {
        return { link, status: 'Uninspected', detail: `${mounts.manifest} contains a computed or nonlocal declaration. Its path could not be verified against ${target}.` };
    }
    if (!paths.length) { return { link, status: 'Missing', detail: `${mounts.manifest} has no matching literal declaration for ${target}.` }; }
    const visible = paths.slice(0, 8).join(', ') + (paths.length > 8 ? ', …' : '');
    return { link, status: 'Path mismatch', detail: `Expected ${target}\n${mounts.manifest} declares ${visible}` };
}

async function traceWave(rows: TraceRow[], report: SoundTraceReport, child: Match, mounts: AudioMounts | undefined,
    mountFailure: string | undefined, token: vscode.CancellationToken) {
    const sound = child.simpleSound!;
    const label = named(sound.container, sound.containerName);
    let banks: WaveBankLocation[];
    try { banks = await findWaveBanks(child.owner.uri, () => !token.isCancellationRequested, true, sound.container); }
    catch (error) { rows.push({ link: 'AWC container', status: 'Uninspected', detail: `${label} · ${message(error)}` }); return; }
    if (!banks.length) {
        rows.push({ link: 'AWC container', status: 'Missing', detail: `No local bank path matches ${label} in ${child.owner.root}.` });
        const paths = mounts?.wavePacks ?? [];
        rows.push({ link: 'AUDIO_WAVEPACK', status: paths.length || mountFailure || mounts?.uninspected?.AUDIO_WAVEPACK ? 'Uninspected' : 'Missing',
            detail: mountFailure ?? (paths.length ? `No local bank path to check against ${mounts!.manifest}.\nLiteral declarations: ${paths.slice(0, 8).join(', ')}` :
                `No literal AUDIO_WAVEPACK declaration for ${label}.`) });
        return;
    }
    // A declared candidate supplies the mounted identity. A lone unmounted candidate
    // still permits inspecting its local stream and explaining the broken declaration.
    const mounted = banks.filter(bank => mounts && matchingMount(mounts.wavePacks, bank.packDirectory));
    const candidates = mounted.length && !mounts?.uninspected?.AUDIO_WAVEPACK ? mounted : banks;
    if (candidates.length > 1) {
        rows.push({ link: 'AWC container', status: 'Ambiguous', detail: `${label} matches ${candidates.length} bank paths.\n${candidates.slice(0, 32).map(bank => bank.relative).join('\n')}` });
        return;
    }
    const bank = candidates[0];
    rows.push({ link: 'AWC container', status: 'Found', detail: `${named(sound.container, bank.container)}\n${bank.relative}` });
    const wave = `REL wave ${hex(sound.wave)} · AWC ID ${hex(sound.wave & AWC_ID_MASK)} · slot ${sound.slot}`;
    try {
        const streams = readAwc(await readWaveBank(bank)).streams;
        const matching = streams.filter(stream => stream.id === (sound.wave & AWC_ID_MASK));
        if (matching.length !== 1) {
            rows.push({ link: 'AWC stream', status: matching.length ? 'Ambiguous' : 'Missing',
                detail: `${wave}\n${bank.relative} contains ${matching.length} entries with this stream ID.` });
        } else {
            const stream = referencedStream(streams, sound.wave);
            rows.push({ link: 'AWC stream', status: 'Found', detail: `${wave}\nStream index ${stream.index} · ${stream.codec} · ${stream.sampleRate} Hz${stream.reason ? '\n' + stream.reason : ''}` });
            report.stream = { bank, wave: sound.wave, playable: stream.playable };
        }
    } catch (error) { rows.push({ link: 'AWC stream', status: 'Uninspected', detail: `${wave}\n${message(error)}` }); }
    rows.push(declaration('AUDIO_WAVEPACK', bank.packDirectory, mounts, mountFailure));
}

export async function buildSoundTrace(query: TraceQuery, token: vscode.CancellationToken): Promise<SoundTraceReport> {
    const rows: TraceRow[] = [{ link: 'Source', status: 'Found', detail: query.source }];
    const report: SoundTraceReport = { rows };
    const setLabel = named(query.setHash, query.setName), eventLabel = named(query.eventHash, query.eventName);
    const selected = query.snapshot ? await dictionaryOwner(query.uri) : undefined;
    const result = await lookupRecords(query.setHash, query.eventHash, token, selected, query.snapshot);
    const set = chooseRecord(rows, 'DAT54 sound set', setLabel, selected ? ownerName(selected) : 'saved workspace resource dictionaries', result);
    if (!set) {
        rows.push({ link: 'DAT54 event', status: 'Uninspected', detail: `${eventLabel} · a unique DAT54 sound set is required to inspect its mappings.` });
        return report;
    }
    let mounts: AudioMounts | undefined, mountFailure: string | undefined;
    try { if (set.owner.resource) { mounts = await readAudioMounts(set.owner.root); } }
    catch (error) { mountFailure = message(error); }
    const dictionaryMount = (owner: Owner): TraceRow => /\.dat(?:54\.rel)?$/i.test(owner.relative)
        ? declaration('AUDIO_SOUNDDATA', owner.relative.replace(/(\.dat)54\.rel$/i, '$1'), mounts, mountFailure)
        : { link: 'AUDIO_SOUNDDATA', status: 'Path mismatch', detail: `${owner.relative} has no corresponding logical .dat mount path.` };
    const mountRows = [dictionaryMount(set.owner)];
    rows.push({ link: 'DAT54 sound set', status: set.type === 32 ? 'Found' : 'Type mismatch',
        detail: `${setLabel} · ${audioTypeName(54, set.type) ?? 'record type ' + set.type}\n${location(set)}` });
    if (set.eventCount === undefined) {
        rows.push({ link: 'DAT54 event', status: 'Uninspected', detail: `${eventLabel} · the matching record has no inspectable SoundSet layout.` });
    } else if (set.eventCount !== 1 || set.child === undefined) {
        rows.push({ link: 'DAT54 event', status: set.eventCount ? 'Ambiguous' : 'Missing',
            detail: `${setLabel} contains ${set.eventCount} mappings for ${eventLabel}.` });
    } else {
        rows.push({ link: 'DAT54 event', status: 'Found', detail: `${eventLabel} → ${named(set.child, query.childName)}` });
        const children = await lookupRecords(set.child, undefined, token, set.owner, query.snapshot);
        const child = chooseRecord(rows, 'Child sound', named(set.child, query.childName), set.owner.root, children);
        if (child) {
            rows.push({ link: 'Child sound', status: child.simpleSound ? 'Found' : 'Uninspected',
                detail: `${named(set.child, query.childName ?? child.name)} · ${audioTypeName(54, child.type) ?? 'record type ' + child.type}\n${location(child)}${child.simpleSound ? '' : '\nThe wave references for this record layout are uninspected.'}` });
            if (child.owner.relative !== set.owner.relative) { mountRows.push(dictionaryMount(child.owner)); }
            if (child.simpleSound) { await traceWave(rows, report, child, mounts, mountFailure, token); }
        }
    }
    rows.push(...mountRows);
    if (token.isCancellationRequested) { throw new vscode.CancellationError(); }
    return report;
}
