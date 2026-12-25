import type { StateBagReference } from './stateBagIndex';

export interface StateBagPage<T> { start: number; total: number; rows: T[] }
export interface StateBagChoice { id: number; label: string; kind: StateBagReference['keyKind']; count: number }
export interface StateBagLocation {
    id: number; resource: string; path: string; line: number; column: number;
    operation: StateBagReference['operation']; side: StateBagReference['side']; scope: string;
    replication?: StateBagReference['replication']; coverage: string;
}
export interface StateBagView {
    generation: number; phase: 'loading' | 'ready' | 'error'; status: string; error?: string;
    query: string; selected?: StateBagChoice; keys: StateBagPage<StateBagChoice>;
    locations: StateBagPage<StateBagLocation>; dynamicCount: number; notes: string[];
}
