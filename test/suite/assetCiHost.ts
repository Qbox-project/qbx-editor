import * as assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { resolvedTemporary } from './watchedTemporary';

const exec = promisify(execFile);

export async function runAssetCiHostTests(): Promise<void> {
    const root = await resolvedTemporary('qbx-action-host-');
    const workflow = path.join(root, '.github', 'workflows', 'fivem-assets.yml');
    const git = (...args: string[]) => exec('git', args, { cwd: root, windowsHide: true });
    try {
        await git('init', '-q');
        const resource = path.join(root, 'example');
        await fs.mkdir(resource);
        const manifest = path.join(resource, 'fxmanifest.lua');
        await fs.writeFile(manifest, "fx_version 'cerulean'\nfiles { 'existing.png' }\n");
        await vscode.commands.executeCommand('qbxLua.setUpAssetPrChecks', vscode.Uri.file(resource));
        assert.equal(vscode.window.activeTextEditor?.document.uri.toString(), vscode.Uri.file(workflow).toString());
        await git('add', '.');
        await git('-c', 'user.name=Qbox Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Baseline');
        await fs.appendFile(manifest, "files { 'introduced.png' }\n");
        const cli = path.join(root, '.github', 'actions', 'fivem-assets', 'assetCi.cjs');
        // The extension host executable is Electron. A child in Node mode runs the installed checker as CI does.
        await assert.rejects(exec(process.execPath, [cli, '--root', root, '--base', 'HEAD', '--format', 'github'],
            { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true }), (error: Error & { code?: number; stdout?: string }) => {
            assert.equal(error.code, 1);
            const warnings = error.stdout?.split(/\r?\n/).filter(line => line.startsWith('::warning')) ?? [];
            assert.equal(warnings.length, 2);
            for (const warning of warnings) {
                assert.match(warning, /file=example\/fxmanifest.lua,line=3::.*introduced\.png/);
            }
            return true;
        });
    } finally {
        if (vscode.window.activeTextEditor?.document.uri.toString() === vscode.Uri.file(workflow).toString()) {
            await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        }
        await fs.rm(root, { force: true, recursive: true, maxRetries: 3 });
    }
}
