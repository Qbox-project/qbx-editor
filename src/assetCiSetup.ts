import * as vscode from 'vscode';
import { installAssetCiFiles } from './assetCiInstall';
import { gitExecutable } from './editorGit';
import { gitReader } from './gitReader';

export async function setUpAssetChecks(extensionUri: vscode.Uri, target?: vscode.Uri): Promise<void> {
    if (!vscode.workspace.isTrusted) { throw new Error('Trust this workspace to install a GitHub Actions workflow.'); }
    const dir = target ?? (await vscode.window.showOpenDialog({ title: 'Choose the Git repository for FiveM asset checks',
        openLabel: 'Set Up Pull Request Asset Checks', canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
        defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri }))?.[0];
    if (!dir) { return; }
    if (dir.scheme !== 'file') { throw new Error('Choose a local Git repository.'); }
    const root = (await gitReader(gitExecutable(), dir.fsPath)(['rev-parse', '--show-toplevel'])).toString('utf8').replace(/\r?\n$/, '');
    const workflow = await installAssetCiFiles(extensionUri.fsPath, root);
    await vscode.window.showTextDocument(vscode.Uri.file(workflow));
    void vscode.window.showInformationMessage('Commit .github/actions/fivem-assets and .github/workflows/fivem-assets.yml to enable the pull request check.');
}
