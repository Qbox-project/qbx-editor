import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { installAssetCiFiles } from '../../src/assetCiInstall';

export async function runAssetCiInstallTests(): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-asset-action-'));
    try {
        const extension = path.join(root, 'extension');
        const action = path.join(extension, 'actions', 'asset-check');
        const project = path.resolve(__dirname, '..', '..', '..');
        const repo = path.join(root, 'resource');
        await fs.mkdir(action, { recursive: true });
        await fs.mkdir(path.join(extension, 'dist'));
        await fs.mkdir(repo);
        for (const name of ['action.yml', 'pull-request.yml']) {
            await fs.copyFile(path.join(project, 'actions', 'asset-check', name), path.join(action, name));
        }
        const published = path.join(project, 'actions', 'asset-check', 'assetCi.cjs');
        const bundled = path.join(project, 'dist', 'assetCi.js');
        const checker = await fs.access(published).then(() => published, () => bundled);
        await fs.copyFile(checker, path.join(extension, 'dist', 'assetCi.js'));
        const [workflow, again] = await Promise.all([installAssetCiFiles(extension, repo), installAssetCiFiles(extension, repo)]);
        assert.equal(workflow, again);
        const yaml = await fs.readFile(workflow, 'utf8');
        assert.match(yaml, /uses: \.\/\.github\/actions\/fivem-assets/);
        assert.match(yaml, /github\.event\.pull_request\.base\.sha/);
        assert.match(yaml, /fetch-depth: 0/);
        const localAction = path.join(repo, '.github', 'actions', 'fivem-assets');
        assert.match(await fs.readFile(path.join(localAction, 'action.yml'), 'utf8'), /node "\$GITHUB_ACTION_PATH\/assetCi\.cjs"/);
        const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { windowsHide: true });
        git('init', '-q');
        git('add', '.');
        git('-c', 'user.name=Qbox Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Asset checks');
        const base = git('rev-parse', 'HEAD').toString().trim();
        execFileSync(process.execPath, [path.join(localAction, 'assetCi.cjs'), '--root', repo, '--base', base, '--head', 'HEAD', '--format', 'github'], { windowsHide: true });
        await fs.writeFile(workflow, yaml.replace(/\r?\n/g, '\r\n'));
        assert.equal(await installAssetCiFiles(extension, repo), workflow);
        await fs.writeFile(workflow, 'name: Custom checks\n');
        await assert.rejects(installAssetCiFiles(extension, repo), /different file/);
        assert.equal(await fs.readFile(workflow, 'utf8'), 'name: Custom checks\n');
    } finally { await fs.rm(root, { force: true, recursive: true, maxRetries: 3 }); }
}
