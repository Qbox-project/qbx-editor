import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { compareAssetCi, formatAssetCiReport, runAssetCiCli } from '../../src/assetCi';
import { assetContained } from '../../src/assetInventory';

const header = Buffer.alloc(16);
header.write('RSC7'); header.writeUInt32LE(13, 4); header.writeUInt32LE(0x08000000, 8);
const metadata = '<CVehicleModelInfo__InitDataList><InitDatas><Item><modelName>taxi</modelName><txdName>cab</txdName></Item>' +
    '</InitDatas></CVehicleModelInfo__InitDataList>';

export async function runAssetCiTests(): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-asset-ci-'));
    const git = (...args: string[]) => execFileSync('git', ['--literal-pathspecs', '-C', root, ...args],
        { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 }).trim();
    const write = async (filename: string, value: string | Buffer) => {
        await fs.mkdir(path.dirname(path.join(root, filename)), { recursive: true });
        await fs.writeFile(path.join(root, filename), value);
    };
    const commit = (name: string) => {
        git('add', '--all'); git('commit', '-qm', name); return git('rev-parse', 'HEAD');
    };
    try {
        git('init', '-q'); git('config', 'user.email', 'asset-ci@example.invalid'); git('config', 'user.name', 'Asset CI Tests');
        git('config', 'commit.gpgsign', 'false'); git('config', 'core.autocrlf', 'false');
        const old = 'resources/[cars]/previous', car = 'resources/[cars]/moved';
        const manifest = ["fx_version 'cerulean'", "files { 'existing-issue.png', 'meta/**/vehicle*.custom' }",
            "-- data_file 'VEHICLE_METADATA_FILE' 'absent.meta'", "data_file('VEHICLE_METADATA_FILE')('meta/**/vehicle?.custom')",
            "data_file(dynamicType, 'computed-type.meta')", "data_file('VEHICLE_METADATA_FILE', 'computed/' .. computedPath)",
            "files { 'dynamic' .. computedPath }", "if onTheServer then files { 'conditional' } end",
            "os.execute('example manifest code must never run')"].join('\n');
        await write(old + '/fxmanifest.lua', manifest);
        await write(old + '/__resource.lua', "files { 'ignored-secondary-manifest.png' }");
        await write(old + '/stream/taxi.yft', header); await write(old + '/stream/cab.ytd', header);
        await write(old + '/stream_enhanced/taxi.yft', header); await write(old + '/stream_enhanced/cab.ytd', header);
        await write(old + '/meta/vehicle1.custom', metadata);
        await write(old + '/before.dds', 'invalid DDS');
        await write('fxmanifest.lua', "files { 'old-root-issue.txt' }");
        await write('removed/__resource.lua', "files { 'removed-issue.png' }");
        const base = commit('baseline');
        git('mv', old, car); git('rm', '-qr', 'removed'); await fs.unlink(path.join(root, car, 'stream_enhanced/cab.ytd'));
        git('mv', car + '/before.dds', car + '/after.dds');
        await write('new-resource/__resource.lua', "files {\n  'brand-new.png'\n}");
        await write('fxmanifest.lua', "\nfiles { 'old-root-issue.txt', 'new-root-issue.txt' }");
        const head = commit('moved resource and new dependency warning');
        await write(car + '/stream_enhanced/cab.ytd', header);
        await write('new-resource/brand-new.png', 'saved');

        const report = await compareAssetCi({ root, base, head });
        assert.deepEqual(report.errors, []);
        assert.deepEqual(report.resources.renamed, [{ from: old, to: car }]);
        assert.deepEqual(report.resources.added, ['new-resource']); assert.deepEqual(report.resources.deleted, ['removed']);
        assert.deepEqual(report.editions.enhanced.map(finding => [finding.path, finding.line]), [
            ['fxmanifest.lua', 2], ['new-resource/__resource.lua', 2], [car + '/fxmanifest.lua', 4],
        ]);
        assert.deepEqual(report.editions.legacy.map(finding => finding.path), ['fxmanifest.lua', 'new-resource/__resource.lua']);
        assert.match(report.editions.enhanced[2].message, /meta\/vehicle1\.custom names cab\.ytd.*stream_enhanced\/taxi\.yft.*stream\/cab\.ytd/);
        const saved = await compareAssetCi({ root, base });
        assert.deepEqual(saved.errors, []); assert.deepEqual(saved.resources.renamed, report.resources.renamed);
        assert.deepEqual(saved.editions.enhanced.map(finding => finding.message), ['Missing manifest target: new-root-issue.txt']);
        assert.ok((await fs.readFile(path.join(root, car, 'stream_enhanced/cab.ytd'))).equals(header));
        assert.equal(await fs.readFile(path.join(root, 'new-resource/brand-new.png'), 'utf8'), 'saved');
        let output = '';
        const cli = (extra: string[]) => runAssetCiCli(['--root', root, '--base', base, ...extra], value => { output = value; });
        assert.equal(await cli(['--head', head, '--format', 'json']), 1);
        assert.deepEqual(JSON.parse(output), report);
        assert.equal(await cli(['--head', base]), 0); assert.match(output, /Enhanced: 0.*\nLegacy: 0/);
        assert.equal(await cli(['--head', 'missing-revision', '--format', 'github']), 2);
        assert.match(output, /::error title=Asset scan::.*Fetch/);
        console.log('  ok   Git trees and saved files compare separate edition warnings across resource moves, additions and removals');

        // A Legacy-only regression in the saved tree, with an invalid header reported on its affected edition.
        await fs.unlink(path.join(root, car, 'stream/cab.ytd'));
        await write(car + '/stream/damaged.yft', 'RSC7');
        const changed = await compareAssetCi({ root, base: head });
        assert.deepEqual(changed.errors, []);
        assert.deepEqual(changed.editions.enhanced, []);
        assert.ok(changed.editions.legacy.some(warning => warning.path === car + '/stream/damaged.yft' && warning.message.includes('Truncated')));
        assert.ok(changed.editions.legacy.some(warning => warning.message.includes('Legacy skips stream_enhanced/cab.ytd')));
        report.editions.enhanced = [{ path: 'category/%:,\r\n::error::folder/fxmanifest.lua', line: 9, message: 'percent%\r\n::error::message' }];
        report.editions.legacy = [];
        const annotations = formatAssetCiReport(report, 'github').split('\n');
        assert.equal(annotations.length, 3);
        assert.equal(annotations[1], '::warning title=Enhanced,file=category/%25%3A%2C%0D%0A%3A%3Aerror%3A%3Afolder/fxmanifest.lua,line=9::percent%25%0D%0A::error::message');
        console.log('  ok   Legacy annotations stay edition-specific and workflow command fields escape untrusted content');

        await write(car + '/meta/vehicle1.custom', '<unclosed');
        assert.equal(await cli(['--format', 'json']), 2);
        assert.match(JSON.parse(output).errors[0].message, /Incomplete head scan.*vehicle1\.custom/);
        await write(car + '/meta/vehicle1.custom', metadata);
        await write(car + '/stream/damaged.yft', 'version https://git-lfs.github.com/spec/v1\noid sha256:0000\nsize 100\n');
        assert.equal(await cli(['--format', 'json']), 2);
        assert.match(JSON.parse(output).errors[0].message, /Git LFS pointer/);
        git('update-index', '--skip-worktree', 'fxmanifest.lua');
        assert.equal(await cli(['--format', 'json']), 2);
        assert.match(JSON.parse(output).errors[0].message, /working tree is sparse/);
        assert.equal(await cli(['--head', base, '--format', 'text']), 0);
        const gitInput = (input: string, ...args: string[]) => execFileSync('git', ['-C', root, ...args],
            { input, encoding: 'utf8', windowsHide: true, timeout: 15_000 }).trim();
        const rootManifest = git('rev-parse', base + ':fxmanifest.lua');
        const damagedBlob = gitInput('RSC7', 'hash-object', '-w', '--stdin');
        // Build raw Git tree entries, including a filename that cannot be checked out on Windows.
        const strangeFile = 'percent%,\n::error::not-a-command.yft';
        const makeTree = (object: string, filename: string) => gitInput(`100644 blob ${rootManifest}\tfxmanifest.lua\0` +
            `100644 blob ${object}\t${filename}\0`, 'mktree', '--missing', '-z');
        const strangeHead = git('commit-tree', makeTree(damagedBlob, strangeFile), '-p', base, '-m', 'unusual filename');
        assert.equal(await cli(['--head', strangeHead, '--format', 'github']), 1);
        assert.match(output, /file=percent%25%2C%0A%3A%3Aerror%3A%3Anot-a-command\.yft::/);
        assert.equal(output.split('\n').length, 4);
        const incomplete = git('commit-tree', makeTree('f'.repeat(base.length), 'absent-object.yft'), '-p', base, '-m', 'partial objects');
        assert.equal(await cli(['--head', incomplete, '--format', 'json']), 2);
        assert.match(JSON.parse(output).errors[0].message, /absent-object\.yft/);
        console.log('  ok   Missing objects, unavailable asset data and sparse working trees yield explicit operational failures');
    } finally {
        assert.ok(assetContained(path.resolve(os.tmpdir()), path.resolve(root)) && path.basename(root).startsWith('qbx-asset-ci-'));
        await fs.rm(root, { force: true, recursive: true });
    }
}
