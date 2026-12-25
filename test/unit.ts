import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { test } from 'node:test';
import { runAnimDataTests } from './suite/animData';
import { runAssetTests } from './suite/assets';
import { runAudioRelTests } from './suite/audioRel';
import { runSoundSetFormatTests } from './suite/soundSetFormat';
import { runAssetDiffFormatTests } from './suite/assetDiffFormat';
import { runAssetEditionTests } from './suite/assetEdition';
import { runProfilerCaptureTests } from './suite/profilerCapture';
import { runNuiScenarioTests } from './suite/nuiScenario';
import { runResourceLuaSourcesTests } from './suite/resourceLuaSources';
import { runSqlQueryAnalysisTests } from './suite/sqlQueryAnalysis';
import { runConvarTests } from './suite/convar';
import { runResourceApiTests } from './suite/resourceApi';
import { runStateBagIndexTests } from './suite/stateBagIndex';
import { runAssetCiTests } from './suite/assetCi';
import { runAssetCiInstallTests } from './suite/assetCiInstall';
import { runAwcFormatTests } from './suite/awcFormat';
import { runAwcWriteTests } from './suite/awcWrite';
import { runGxt2FormatTests } from './suite/gxt2Format';
import { runYptFormatTests } from './suite/yptFormat';
import { runYnvFormatTests } from './suite/ynvFormat';
import { runYndFormatTests } from './suite/yndFormat';
import { runAssistantToolsTests } from './suite/assistantTools';
import { runCheckTests } from './suite/checks';
import { runLuaUtilitiesCoreTests } from './suite/luaUtilities';
import { runMapDataTests } from './suite/mapData';
import { runMapManifestTests } from './suite/mapManifest';
import { runModelDataTests } from './suite/modelData';
import { runNuiPreviewServerTests } from './suite/nuiPreviewServer';
import { runRconTests } from './suite/rcon';
import { runRuntimeLogCoreTests } from './suite/runtimeLogCore';
import { runTextureEditTests } from './suite/textureEdit';
import { runYmtFormatTests } from './suite/ymtFormat';

// out/test/unit.js: the packaged MCP entry and the bundled server sit two folders up.
const root = path.resolve(__dirname, '..', '..');
const server = path.join(root, 'server', `${process.platform}-${process.arch}`, process.platform === 'win32' ? 'qbx-lua-ls.exe' : 'qbx-lua-ls');
const packaged = existsSync(path.join(root, 'dist', 'assistantMcp.js')) && existsSync(server);

/**
 * The suites that need no editor: `node --test` runs them in seconds on any platform, without a
 * VS Code download or the sibling language-server checkout. `scripts/run-tests.mjs` runs the rest
 * in an extension host.
 */
const suites: [name: string, run: () => Promise<void>][] = [
    ['RCON transport uses exact targets and bounded authenticated responses', runRconTests],
    ['runtime log following, bounds and trace parsing', runRuntimeLogCoreTests],
    ['NUI local asset serving, isolation and lifetime', runNuiPreviewServerTests],
    ['Portable NUI scenarios and callback expectations', async () => runNuiScenarioTests()],
    ['Saved resource Lua sources and script sides', async () => runResourceLuaSourcesTests()],
    ['SQL query columns, definitions and bound parameters', async () => runSqlQueryAnalysisTests()],
    ['Convar assignments, Lua reads and client visibility', async () => runConvarTests()],
    ['Resource API changes and affected Lua calls', async () => runResourceApiTests()],
    ['State bag keys, operations and replication', async () => runStateBagIndexTests()],
    ['Pull request asset checks and GitHub annotations', async () => runAssetCiTests()],
    ['Installing the pull request workflow', async () => runAssetCiInstallTests()],
    ['Lua utility calculations and conversion', runLuaUtilitiesCoreTests],
    ['Asset formats, texture decoding and bounded inventory', runAssetTests],
    ['Edition-specific streamed assets and vehicle texture checks', async () => runAssetEditionTests()],
    ['FiveM profiler capture frames, timings and comparisons', async () => runProfilerCaptureTests()],
    ['Audio dictionaries, wave references and record additions', async () => runAudioRelTests()],
    ['DAT54 sound sets and event mappings', async () => runSoundSetFormatTests()],
    ['Semantic binary asset diffs', async () => runAssetDiffFormatTests()],
    ['AWC stream directories and WAV decoding', async () => runAwcFormatTests()],
    ['AWC wave import and replacement', async () => runAwcWriteTests()],
    ['GXT2 label dictionaries and UTF-8 translations', async () => runGxt2FormatTests()],
    ['Particle dictionary effects and references', async () => runYptFormatTests()],
    ['Navigation mesh polygons and connections', async () => runYnvFormatTests()],
    ['Road path nodes, coordinates and lanes', async () => runYndFormatTests()],
    ['Texture editing: PNG input, mip levels, encodings and dictionary writing', runTextureEditTests],
    ['Map data decoding, XML export, world placement and Lua snippets', runMapDataTests],
    ['Map manifest dependencies from binary PSO and XML', async () => runMapManifestTests()],
    ['YMT metadata inspection across supported containers', runYmtFormatTests],
    ['Model and collision decoding', runModelDataTests],
    ['Animation decoding and ped skeleton poses', runAnimDataTests],
    ['Resource data checks, locale matrix and their reports', runCheckTests],
    [`Structured assistant tools and portable MCP${packaged ? '' : ' (packaged server not built: process test skipped)'}`, () => runAssistantToolsTests({ editor: false, packaged })],
];

for (const [name, run] of suites) {
    test(name, { timeout: 120000 }, run);
}
