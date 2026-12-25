import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { vehicleTextureDependencies } from '../../src/assetChecks';
import { editionInventory, selectStream, streamFiles } from '../../src/assetEdition';
import { assetContained, declarationTargets, inventoryAssets } from '../../src/assetInventory';
import type { AssetEdition } from '../../src/assetTypes';

async function temporary(body: (root: string) => Promise<void>): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-asset-edition-'));
    try { await body(root); }
    finally {
        assert.ok(assetContained(path.resolve(os.tmpdir()), path.resolve(root)) && path.basename(root).startsWith('qbx-asset-edition-'));
        await fs.rm(root, { recursive: true, force: true });
    }
}

async function file(root: string, relative: string, contents: string | Buffer): Promise<void> {
    const filename = path.join(root, relative);
    await fs.mkdir(path.dirname(filename), { recursive: true });
    await fs.writeFile(filename, contents);
}

// Only the container header is inspected by inventory. These synthetic bytes are not a playable model.
const header = Buffer.alloc(16);
header.write('RSC7'); header.writeUInt32LE(13, 4); header.writeUInt32LE(0x08000000, 8);
const noPairs = { dependencies: [], notes: [] };
const location = { uri: 'file:///edition/fxmanifest.lua', range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } } };

export async function runAssetEditionTests(): Promise<void> {
    await temporary(async root => {
        await file(root, 'shared/stream_enhanced/icon.png', 'image');
        await file(root, 'stream/taxi.yft', header);
        await file(root, 'stream_enhanced', 'ordinary root file');
        const fallback = await inventoryAssets(root);
        const enhanced = editionInventory(fallback, 'enhanced', streamFiles(fallback), noPairs);
        assert.equal(enhanced.streamFolder, 'stream'); assert.equal(enhanced.streamStatus, 'fallback');
        assert.deepEqual(enhanced.entries.map(entry => entry.path).sort(), ['shared/stream_enhanced/icon.png', 'stream/taxi.yft']);
        await fs.unlink(path.join(root, 'stream_enhanced')); await fs.mkdir(path.join(root, 'stream_enhanced'));
        const empty = await inventoryAssets(root);
        const dedicated = editionInventory(empty, 'enhanced', streamFiles(empty), noPairs);
        assert.equal(dedicated.streamFolder, 'stream_enhanced'); assert.equal(dedicated.streamStatus, 'dedicated');
        assert.deepEqual(dedicated.entries.map(entry => entry.path), ['shared/stream_enhanced/icon.png']);
        assert.ok(dedicated.issues.some(issue => issue.severity === 'info' && /empty stream_enhanced/.test(issue.message)));
        assert.ok(declarationTargets({ kind: 'file', value: 'stream/taxi.yft', location }, empty).matches.length);
        const legacy = editionInventory(empty, 'legacy', streamFiles(empty), noPairs);
        assert.equal(legacy.streamFolder, 'stream'); assert.equal(legacy.totalBytes, enhanced.totalBytes);
    });
    console.log('  ok   Enhanced selects an empty dedicated directory and falls back when that path is a file or absent');

    await temporary(async root => {
        const metadata = '<CVehicleModelInfo__InitDataList><InitDatas>' +
            '<Item><modelName>TAXI</modelName><txdName>CabLivery</txdName></Item>' +
            '<Item><modelName>sedan</modelName><txdName>vehshare</txdName></Item>' +
            '<!-- <Item><modelName>taxi</modelName><txdName>ignored</txdName></Item> -->' +
            '<Item><modelName>unpaired</modelName></Item><Item><txdName>unrelated</txdName></Item>' +
            '</InitDatas></CVehicleModelInfo__InitDataList>';
        await file(root, 'meta/vehicles.meta', metadata);
        await file(root, 'other/declarations.custom', metadata.replace('CabLivery', 'SpecialCab'));
        await file(root, 'backups/vehicles.meta', metadata.replace('CabLivery', 'UnPaired'));
        await file(root, 'meta/broken/vehicles.meta', '<Invalid>');
        await file(root, 'meta/large/vehicles.meta', Buffer.alloc(1024 * 1024 + 1));
        for (const relative of ['stream/legacy/TAXI.YFT', 'stream/skins/cablivery.YTD', 'stream/unpaired.ytd',
            'stream_enhanced/models/taxi.yft', 'stream_enhanced/sedan.yft', 'stream_enhanced/one/repeat.ydr', 'stream_enhanced/two/REPEAT.YDR']) {
            await file(root, relative, header);
        }
        // A shared non-stream file belongs in the browser, but cannot satisfy an auto-streamed dictionary check.
        await file(root, 'backups/cablivery.ytd', header);
        const inventory = await inventoryAssets(root), files = streamFiles(inventory);
        const vehicles = await vehicleTextureDependencies(inventory, new Set(['other/declarations.custom', 'meta/vehicles.meta']), () => true);
        assert.equal(vehicles.dependencies.length, 6);
        assert.ok(vehicles.notes.some(note => note.includes('broken/vehicles.meta') && note.includes('unverified')));
        assert.ok(vehicles.notes.some(note => note.includes('large/vehicles.meta') && note.includes('1 MiB')));
        const project = (edition: AssetEdition) => editionInventory(inventory, edition, files, vehicles);
        const enhanced = project('enhanced');
        const leftBehind = enhanced.issues.find(issue => issue.severity === 'warning' && /txdName/.test(issue.message));
        assert.ok(leftBehind); assert.match(leftBehind.message, /meta\/vehicles\.meta.*cablivery\.ytd.*stream_enhanced\/models\/taxi\.yft.*stream\/skins\/cablivery\.YTD/);
        assert.match(leftBehind.message, /Add cablivery\.ytd built for Enhanced to stream_enhanced/);
        assert.equal(leftBehind.assetId, enhanced.entries.find(entry => entry.name === 'taxi')?.id);
        assert.ok(enhanced.issues.some(issue => issue.severity === 'info' && /vehshare\.ytd.*base game/.test(issue.message)));
        assert.ok(enhanced.issues.some(issue => issue.severity === 'info' && /backups\/vehicles\.meta.*VEHICLE_METADATA_FILE declaration is unverified/.test(issue.message)));
        assert.ok(enhanced.issues.some(issue => issue.severity === 'info' && /Legacy-only streamed filename: stream\/unpaired\.ytd/.test(issue.message)));
        assert.equal(enhanced.issues.filter(issue => /Duplicate streamed/.test(issue.message)).length, 2);
        assert.ok(!enhanced.issues.some(issue => /-only streamed filename: .*taxi\.yft/i.test(issue.message)));
        const legacy = project('legacy');
        assert.ok(!legacy.issues.some(issue => issue.severity === 'warning'));
        assert.ok(!legacy.entries.some(entry => entry.path.startsWith('stream_enhanced/')));
        assert.ok(enhanced.entries.some(entry => entry.path === 'backups/cablivery.ytd'));
        inventory.skippedDirectories.push('stream_enhanced/.private');
        assert.ok(!project('enhanced').issues.some(issue => issue.severity === 'warning' && /txdName/.test(issue.message)));
        inventory.skippedDirectories.length = 0;
        inventory.incomplete = true;
        const partial = project('enhanced');
        assert.ok(partial.issues.some(issue => issue.severity === 'info' && /txdName.*unverified/.test(issue.message)));
        assert.ok(!partial.issues.some(issue => /-only streamed filename|built for Enhanced/.test(issue.message)));
        await assert.rejects(vehicleTextureDependencies(inventory, new Set(), () => false), /superseded/);
    });
    console.log('  ok   Stream differences, duplicate names and vehicle dictionary evidence follow the edition and scan coverage');

    await temporary(async root => {
        await file(root, 'stream/hatch.yft', header);
        await file(root, 'stream_enhanced/new/hatch.yft', header);
        await file(root, 'stream_enhanced/new/trim.ytd', header);
        await file(root, 'stream_enhanced/damaged.ytd', 'RSC7');
        await file(root, 'vehicles.meta', '<CVehicleModelInfo__InitDataList><InitDatas><Item><modelName>hatch</modelName><txdName>trim</txdName></Item></InitDatas></CVehicleModelInfo__InitDataList>');
        const inventory = await inventoryAssets(root), files = streamFiles(inventory);
        const pairs = await vehicleTextureDependencies(inventory, new Set(['vehicles.meta']), () => true);
        const legacy = editionInventory(inventory, 'legacy', files, pairs);
        assert.ok(legacy.issues.some(issue => issue.severity === 'warning' && /Legacy skips stream_enhanced\/new\/trim\.ytd.*built for Legacy to stream/.test(issue.message)));
        assert.ok(!legacy.issues.some(issue => /Could not inspect .*damaged/.test(issue.message)));
        const enhanced = editionInventory(inventory, 'enhanced', files, pairs);
        assert.ok(enhanced.issues.some(issue => issue.severity === 'warning' && /Could not inspect .*damaged/.test(issue.message)));
        assert.ok(!enhanced.issues.some(issue => /txdName/.test(issue.message)));
    });
    console.log('  ok   Legacy detects a dictionary left in the Enhanced tree and excludes that tree’s inspection errors');

    await temporary(async root => {
        await file(root, 'stream_enhanced/new.yft', header);
        const inventory = await inventoryAssets(root);
        const legacy = editionInventory(inventory, 'legacy', streamFiles(inventory), noPairs);
        assert.equal(legacy.streamStatus, 'none'); assert.equal(legacy.streamFolder, null); assert.equal(legacy.entries.length, 0);
        assert.ok(legacy.issues.some(issue => /Enhanced-only streamed filename: stream_enhanced\/new\.yft/.test(issue.message)));
        assert.deepEqual(selectStream('enhanced', { stream_enhanced: 'unknown', stream: 'present' }),
            { edition: 'enhanced', streamFolder: null, streamStatus: 'unknown' });
        assert.deepEqual(selectStream('enhanced', { stream_enhanced: 'absent', stream: 'absent' }),
            { edition: 'enhanced', streamFolder: null, streamStatus: 'none' });
    });
    console.log('  ok   Legacy has no stream for an Enhanced-only resource and unknown directory presence avoids assuming a fallback');
}
