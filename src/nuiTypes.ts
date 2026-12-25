import type { ResourceIdentity, ResourceLocation } from './resourceDetailsTypes';
import type { NuiScenario, NuiScenarioAction, NuiScenarioCallback } from './nuiScenario';

export interface NuiResource {
    resource: ResourceIdentity;
    uiPage: string | null;
    callbacks: { name: string; location: ResourceLocation }[];
    truncated: number;
    notes: string[];
}
export type NuiRequest = (method: 'qbx/nuiResource', params: { uri: string }) => Promise<unknown>;
export interface NuiPreset { name: string; message: string; mocks: string }
export interface NuiView {
    resource: { name: string; path: string; uri: string };
    uiPage: string | null;
    frameUrl: string | null;
    token: string | null;
    callbacks: { id: string; name: string; source: string }[];
    truncated: number;
    notes: string[];
    presets: NuiPreset[];
    replay?: NuiScenario;
}
export interface NuiReplayProgress {
    type: 'scenarioProgress';
    token: string;
    state: 'running' | 'passed' | 'failed' | 'cancelled';
    message: string;
}
export type NuiMessage = { type: 'state'; data: NuiView } | { type: 'notice' | 'error'; message: string }
    | { type: 'scenarioOpened'; token: string; scenario: NuiScenario }
    | { type: 'scenarioStep'; token: string; id: number; step: NuiScenarioAction }
    | NuiReplayProgress;
export type NuiAction = { type: 'ready' | 'chooseResource' | 'reload' }
    | { type: 'openSource'; id: string }
    | { type: 'savePreset'; preset: NuiPreset }
    | { type: 'deletePreset'; name: string }
    | { type: 'previewReady' | 'scenarioOpen' | 'scenarioCancel' | 'scenarioFrameLost' | 'scenarioOverflow'; token: string }
    | { type: 'scenarioSave' | 'scenarioReplay'; token: string; text: string }
    | { type: 'scenarioCallback'; token: string; callback: NuiScenarioCallback }
    | { type: 'scenarioAck'; token: string; id: number; error?: string };
