import * as vscode from 'vscode';

interface GitExtension { enabled: boolean; getAPI(version: 1): { git: { path: string } } }

export function gitExecutable(): string {
    const ext = vscode.extensions.getExtension<GitExtension>('vscode.git');
    if (ext?.isActive && ext.exports.enabled) {
        try { return ext.exports.getAPI(1).git.path; } catch { /* The Git extension can still be initializing. */ }
    }
    return 'git';
}
