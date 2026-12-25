import * as path from 'node:path';
import * as vscode from 'vscode';
import { compareAssetBytes, supportsAssetDiff, type AssetDiffResult } from './assetDiffFormat';
import { message, record } from './assetFiles';
import { getAssetGitDiffHtml } from './assetGitDiffHtml';
import { readGitAssetFiles, type GitAssetFiles } from './assetGitFiles';

type ViewState =
    | { type: 'loading' | 'error'; file: string; message: string }
    | { type: 'diff'; file: string; head?: string; status: GitAssetFiles['status']; diff: AssetDiffResult };

function localFile(value: unknown): vscode.Uri | undefined {
    if (!(value instanceof vscode.Uri)) { return undefined; }
    if (value.scheme === 'file') { return value; }
    // VS Code's built-in Git editor can append .git to a tab URI. Its query carries the working-tree path.
    if (value.scheme === 'git') {
        try {
            const data: unknown = JSON.parse(value.query);
            if (record(data) && typeof data.path === 'string' && path.isAbsolute(data.path)) {
                return vscode.Uri.file(data.path);
            }
        } catch { /* An unknown Git URI can still be selected via the file picker. */ }
    }
    return undefined;
}

function activeFile(): vscode.Uri | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText) { return localFile(input.uri); }
    if (input instanceof vscode.TabInputTextDiff) { return localFile(input.modified) ?? localFile(input.original); }
    return localFile(vscode.window.activeTextEditor?.document.uri);
}

interface GitExtension { enabled: boolean; getAPI(version: 1): { git: { path: string } } }

function gitExecutable(): string {
    const ext = vscode.extensions.getExtension<GitExtension>('vscode.git');
    if (ext?.isActive && ext.exports.enabled) {
        try { return ext.exports.getAPI(1).git.path; } catch { /* The Git extension can still be initializing. */ }
    }
    return 'git';
}

export async function showGitAssetComparison(uri: vscode.Uri, panel: vscode.WebviewPanel): Promise<void> {
    const filename = path.basename(uri.fsPath);
    panel.webview.options = { enableScripts: true, enableCommandUris: false, localResourceRoots: [] };
    const loading: ViewState = { type: 'loading', file: filename, message: 'Reading HEAD and the saved file…' };
    let state: ViewState = loading;
    let busy = false, disposed = false;
    function publish(next: ViewState): void {
        if (disposed) { return; }
        state = next;
        void panel.webview.postMessage(next);
    }
    async function reload(): Promise<void> {
        if (busy || disposed) { return; }
        busy = true;
        publish(loading);
        try {
            if (!vscode.workspace.isTrusted) { throw new Error('Trust this workspace to compare assets with Git HEAD.'); }
            if (uri.scheme !== 'file') { throw new Error('Choose a local asset file.'); }
            const files = await readGitAssetFiles(uri.fsPath, gitExecutable());
            if (disposed) { return; }
            const diff = await compareAssetBytes(filename, files.before, files.after);
            publish({ type: 'diff', file: files.relativePath, status: files.status, head: files.head, diff });
        } catch (error) {
            publish({ type: 'error', file: filename, message: message(error) });
        } finally { busy = false; }
    }
    const listen = panel.webview.onDidReceiveMessage((data: unknown) => {
        if (!record(data) || disposed) { return; }
        if (data.type === 'ready') { void panel.webview.postMessage(state); }
        if (data.type === 'reload') { void reload(); }
    });
    panel.onDidDispose(() => { disposed = true; listen.dispose(); });
    panel.webview.html = getAssetGitDiffHtml();
    await reload();
}

export async function compareAssetWithHead(uriOrScmResource?: unknown): Promise<void> {
    if (!vscode.workspace.isTrusted) {
        void vscode.window.showWarningMessage('Trust this workspace to compare assets with Git HEAD.');
        return;
    }
    let uri: vscode.Uri | undefined;
    if (uriOrScmResource !== undefined) {
        uri = localFile(uriOrScmResource) ?? localFile(record(uriOrScmResource) ? uriOrScmResource.resourceUri : undefined);
        if (!uri) { void vscode.window.showWarningMessage('Choose a local asset file.'); return; }
    } else {
        uri = activeFile();
        if (!uri || !supportsAssetDiff(uri.fsPath)) {
            const chosen = await vscode.window.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false,
                defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri, openLabel: 'Compare with Git HEAD',
                filters: { 'Game assets': ['awc', 'gxt2', 'ynd', 'ynv', 'ypt', 'dat', 'rel', 'ymf', 'ymt', 'xml'] } });
            if (!chosen?.length) { return; }
            uri = localFile(chosen[0]);
        }
    }
    if (!uri || !supportsAssetDiff(uri.fsPath)) {
        void vscode.window.showWarningMessage('Choose an AWC, GXT2, YND, YNV, YPT, audio DAT or REL, YMF or YMT asset.');
        return;
    }
    const panel = vscode.window.createWebviewPanel('qbxLua.assetGitDiff', `Git HEAD ↔ ${path.basename(uri.fsPath)}`, vscode.ViewColumn.Beside);
    await showGitAssetComparison(uri, panel);
}
