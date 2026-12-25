import * as vscode from 'vscode';
import { MapEditor } from './mapEditor';

export async function openPathEditor(uri: vscode.Uri, panel: vscode.WebviewPanel, extensionUri?: vscode.Uri): Promise<void> {
    const root = extensionUri ?? vscode.extensions.getExtension('qbox.qbx-lua')?.extensionUri;
    if (!root) { throw new Error('The Qbox Lua path viewer bundle could not be located.'); }
    const editor = new MapEditor(root, uri, panel);
    await editor.load();
}
