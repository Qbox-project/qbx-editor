import * as vscode from 'vscode';

/** The tab list can lag behind the command that opened the tab. */
export async function openedTabs(what: string, matches: (tab: vscode.Tab) => boolean): Promise<vscode.Tab[]> {
    const deadline = Date.now() + 20_000;
    while (true) {
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(matches);
        if (tabs.length) { return tabs; }
        if (Date.now() > deadline) { throw new Error('Timed out waiting for a tab: ' + what); }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}
