export type ProfilerSection = 'frames' | 'timings' | 'resources';
export interface ProfilerPage<T> { rows: T[]; start: number; total: number }
export interface ProfilerFrameRow { number: number; durationMs: number }
export interface ProfilerTimingRow { label: string; count: number; resource?: string; durationMs: number; location?: string; sourceId?: string }
export interface ProfilerResourceRow { name: string; primaryMs: number; comparisonMs?: number; deltaMs?: number }

export interface ProfilerView {
    revision: number;
    primary?: string;
    primaryPath?: string;
    comparison?: string;
    comparisonPath?: string;
    error?: string;
    warnings: string[];
    selected?: ProfilerFrameRow;
    slowestMs: number;
    frames: ProfilerPage<ProfilerFrameRow>;
    timings: ProfilerPage<ProfilerTimingRow>;
    resources: ProfilerPage<ProfilerResourceRow>;
}
