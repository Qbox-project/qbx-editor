import * as vscode from 'vscode';
import type { AssetDefinition } from './assetDefinitionIndex';

async function openDefinition(target: AssetDefinition): Promise<void> {
    switch (target.kind) {
        case 'particle':
            return (await import('./yptEditor.js')).openParticleDefinition(target.uri, target.name, target.hash);
        case 'label':
            return (await import('./gxt2Editor.js')).openLabelDefinition(target.uri, target.hash);
        case 'sound':
            if (target.setHash === undefined) { throw new Error('The sound event has no sound set.'); }
            return (await import('./audioEditor.js')).openAudioDefinition(target.uri, target.setHash, target.hash);
    }
}

export async function goToAssetDefinition(): Promise<void> {
    const native = () => vscode.commands.executeCommand('editor.action.revealDefinition');
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.languageId !== 'lua' || editor.document.uri.scheme !== 'file') {
        await native();
        return;
    }
    const document = editor.document, position = editor.selection.active, version = document.version;
    const cancellation = new vscode.CancellationTokenSource();
    const changed = () => vscode.window.activeTextEditor !== editor || editor.document.version !== version || !editor.selection.active.isEqual(position);
    const cancelIfChanged = () => { if (changed()) { cancellation.cancel(); } };
    const listeners = vscode.Disposable.from(vscode.window.onDidChangeActiveTextEditor(cancelIfChanged),
        vscode.window.onDidChangeTextEditorSelection(cancelIfChanged), vscode.workspace.onDidChangeTextDocument(cancelIfChanged));
    try {
        const { resolveAssetDefinitions } = await import('./assetDefinitionIndex.js');
        const targets = await resolveAssetDefinitions(document, position, cancellation.token);
        if (changed() || cancellation.token.isCancellationRequested) { return; }
        if (!targets.length) { await native(); return; }
        let target = targets[0];
        if (targets.length > 1) {
            const choices = targets.map(match => ({ label: match.resource, description: match.name,
                detail: vscode.workspace.asRelativePath(match.uri, true), target: match }));
            const selected = await vscode.window.showQuickPick(choices, { title: 'Go to Game Asset Definition',
                placeHolder: 'Choose the resource containing the definition', matchOnDescription: true, matchOnDetail: true }, cancellation.token);
            if (!selected || changed()) { return; }
            target = selected.target;
        }
        await openDefinition(target);
    } catch (error) {
        if (!(error instanceof vscode.CancellationError)) { throw error; }
    } finally { listeners.dispose(); cancellation.dispose(); }
}
