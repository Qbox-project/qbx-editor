export const AUDIO_REL_SUFFIXES: ReadonlyMap<string, string> = new Map([
    ['AUDIO_GAMEDATA', '151.rel'],
    ['AUDIO_SOUNDDATA', '54.rel'],
    ['AUDIO_SYNTHDATA', '10.rel'],
    ['AUDIO_DYNAMIXDATA', '15.rel'],
    ['AUDIO_SPEECHDATA', '4.rel'],
]);

/** Audio data_file declarations refer to the compiled REL by its logical .dat path. */
export function compiledAudioPath(dataType: string | undefined, declared: string): string | undefined {
    const suffix = dataType && AUDIO_REL_SUFFIXES.get(dataType.toUpperCase());
    return suffix && /\.dat$/i.test(declared) ? declared + suffix : undefined;
}

const REL_FAMILIES = new Set([4, 10, 15, 16, 22, 54, 149, 150, 151]);
export function isAudioRelFamily(value: number): boolean { return REL_FAMILIES.has(value); }
