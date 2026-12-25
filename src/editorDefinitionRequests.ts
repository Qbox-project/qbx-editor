import * as vscode from 'vscode';

/** openWith may resolve before the custom editor's webview has started. Keep the
 * request until the active panel confirms that the requested item is on screen. */
export class EditorDefinitionRequests<T> {
    private sequence = 0;
    private readonly changed = new vscode.EventEmitter<string>();
    private readonly pending = new Map<string, { id: number; target: T; finish(error?: Error): void }>();

    constructor(private readonly viewType: string) {}

    async open(uri: vscode.Uri, target: T): Promise<void> {
        await vscode.commands.executeCommand('vscode.openWith', uri, this.viewType);
        const key = uri.toString();
        this.pending.get(key)?.finish(new vscode.CancellationError());
        await new Promise<void>((resolve, reject) => {
            const finish = (error?: Error) => {
                clearTimeout(timer);
                this.pending.delete(key);
                if (error) { reject(error); } else { resolve(); }
            };
            const timer = setTimeout(() => finish(new Error('The asset editor did not display the requested definition.')), 30_000);
            this.pending.set(key, { target, id: ++this.sequence, finish });
            this.changed.fire(key);
        });
    }

    attach(uri: vscode.Uri, panel: vscode.WebviewPanel, reveal: (target: T, id: number) => void) {
        const key = uri.toString();
        let ready = false;
        let delivered: number | undefined;
        const deliver = () => {
            const request = this.pending.get(key);
            if (!panel.active || !ready || !request) { return; }
            delivered = request.id;
            try { reveal(request.target, request.id); }
            catch (error) { request.finish(error instanceof Error ? error : new Error(String(error))); }
        };
        const subscription = this.changed.event(changed => { if (changed === key) { deliver(); } });
        const visibility = panel.onDidChangeViewState(deliver);
        panel.onDidDispose(() => {
            subscription.dispose();
            visibility.dispose();
            const request = this.pending.get(key);
            if (request && delivered === request.id) { request.finish(new vscode.CancellationError()); }
        });
        return {
            loading() { ready = false; },
            ready() { ready = true; deliver(); },
            shown: (id: unknown, error?: Error) => {
                const request = this.pending.get(key);
                if (request && request.id === id) { request.finish(error); }
            },
        };
    }
}
