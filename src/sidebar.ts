import * as vscode from 'vscode';
import type { ResourceIndex } from './resources';

interface Tool { label: string; command: string; icon: string; detail: string; trusted?: boolean }
interface ToolGroup { label: string; tools: Tool[] }
type ToolNode = Tool | ToolGroup;

export const TOOL_GROUPS: readonly ToolGroup[] = [
    { label: 'Maps, models and assets', tools: [
        { label: 'Browse Resource Assets', command: 'qbxLua.openAssets', icon: 'file-media', detail: 'Search a resource\'s files, preview textures and media, and check manifest declarations.' },
        { label: 'Open Map Viewer', command: 'qbxLua.openMapViewer', icon: 'map', detail: 'Read a .ymap or .ytyp: entities, interiors, rooms and copyable coordinates.' },
        { label: 'Open Map Manifest Viewer', command: 'qbxLua.openMapManifestViewer', icon: 'list-tree', detail: 'Inspect the map dependencies and other entries in a .ymf or .ymf.xml manifest.' },
        { label: 'Open Model Viewer', command: 'qbxLua.openModelViewer', icon: 'symbol-misc', detail: 'Preview a .ydr, .ydd, .yft or .ybn in 3D and inspect embedded textures.' },
        { label: 'Open Texture Viewer', command: 'qbxLua.openTextureViewer', icon: 'file-media', detail: 'Preview the textures of a .ytd or a .dds, and replace, add or delete them from PNG files.' },
        { label: 'Open YMT Viewer', command: 'qbxLua.openYmtViewer', icon: 'code', detail: 'Inspect .ymt metadata and open its XML in the text editor.' },
        { label: 'New Texture Dictionary', command: 'qbxLua.newTextureDictionary', icon: 'new-file', detail: 'Make a .ytd from PNG files, with mip levels and compression done for you.' },
        { label: 'Open Audio Editor', command: 'qbxLua.openAudioEditor', icon: 'unmute', detail: 'Inspect a GTA audio dictionary, duplicate records or add a wave reference.' },
        { label: 'Open Wave Bank', command: 'qbxLua.openAwcEditor', icon: 'unmute', detail: 'Browse wave streams, listen to a sample, or import recordings into a supported bank.' },
        { label: 'Create Playable Sound', command: 'qbxLua.createPlayableSound', icon: 'add', detail: 'Map a DAT54 event to a wave and copy the Lua call that plays it.' },
        { label: 'Compare Asset with Git HEAD', command: 'qbxLua.compareAssetWithHead', icon: 'git-compare', detail: 'Review changes inside a saved binary asset against its committed version.', trusted: true },
        { label: 'Open Particle Dictionary', command: 'qbxLua.openYptViewer', icon: 'sparkle', detail: 'Browse effects, emitters and textures, and copy a CfxLua playback snippet.' },
        { label: 'Open Navigation and Road Paths', command: 'qbxLua.openPathViewer', icon: 'map', detail: 'Inspect walkable polygons, road links and lane directions on a map.' },
        { label: 'Open Text Dictionary', command: 'qbxLua.openGxt2Editor', icon: 'symbol-string', detail: 'Find labels by text or hash, edit translations and compare language dictionaries.' },
        { label: 'Open Animation Dictionary', command: 'qbxLua.openAnimViewer', icon: 'run-all', detail: 'Play a .ycd clip on a skeleton and copy the Lua code to use it.' },
        { label: 'Add Asset Name List', command: 'qbxLua.addAssetNameList', icon: 'list-flat', detail: 'Turn model hashes back into names with a list of game object names.' },
    ] },
    { label: 'Resources', tools: [
        { label: 'Create Resource', command: 'qbxLua.resources.create', icon: 'add', detail: 'Create a resource from a plain Lua, ox_lib or Qbox starter.' },
        { label: 'Resource Details', command: 'qbxLua.resources.details', icon: 'info', detail: 'Events, exports and dependencies of a resource.' },
        { label: 'Open NUI Preview', command: 'qbxLua.openNuiPreview', icon: 'browser', detail: 'Preview a built interface and mock its messages and callbacks.', trusted: true },
        { label: 'Open Runtime Log', command: 'qbxLua.openRuntimeLog', icon: 'output', detail: 'Follow a server log with links to Lua source.' },
        { label: 'Open Profiler Capture', command: 'qbxLua.openProfilerCapture', icon: 'graph-line', detail: 'Inspect slow frames and compare resource time across FiveM profiler captures.' },
        { label: 'Open Placement Capture', command: 'qbxLua.openPlacementCapture', icon: 'location', detail: 'Review a position or polygon captured in game and insert its coordinates into Lua.' },
        { label: 'Open Convar Explorer', command: 'qbxLua.openConvarExplorer', icon: 'settings-gear', detail: 'Follow convar assignments and Lua reads through server.cfg and its includes.' },
        { label: 'Open OneSync Entity Inspector', command: 'qbxLua.openEntityInspector', icon: 'inspect', detail: 'Compare an entity on the server and selected test clients, including visibility, ownership and state.' },
        { label: 'Open Resource Tests', command: 'qbxLua.openResourceTests', icon: 'beaker', detail: 'Discover resource Lua tests and run selected cases in the VS Code Testing panel.' },
        { label: 'Open State Bag Explorer', command: 'qbxLua.openStateBagExplorer', icon: 'list-tree', detail: 'Find state bag readers, writers and change handlers across resources.' },
        { label: 'Configure Resource Connection', command: 'qbxLua.resources.configureConnection', icon: 'plug', detail: 'Set the RCON connection used to start, stop and restart resources.', trusted: true },
        { label: 'Refresh Server Resource List', command: 'qbxLua.resources.refresh', icon: 'sync', detail: 'Make the running server find resources added since it started.', trusted: true },
    ] },
    { label: 'Checks', tools: [
        { label: 'Check SQL Queries', command: 'qbxLua.checkSqlQueries', icon: 'database', detail: 'Find unknown columns and placeholder mismatches in resource Lua and open the schema definition.' },
        { label: 'Check Resource API Changes', command: 'qbxLua.checkResourceApiChanges', icon: 'references', detail: 'Compare exports and events with Git HEAD and open affected Lua calls.', trusted: true },
        { label: 'Set Up Pull Request Asset Checks', command: 'qbxLua.setUpAssetPrChecks', icon: 'git-pull-request', detail: 'Install the Enhanced and Legacy checks in a repository’s GitHub Actions workflow.', trusted: true },
        { label: 'Workspace Health', command: 'qbxLua.workspaceHealth', icon: 'pulse', detail: 'Duplicate resource names and unresolved dependencies.' },
        { label: 'Check Resource Data', command: 'qbxLua.checkResourceData', icon: 'checklist', detail: 'Vehicle and weapon metadata, data files, streamed assets that collide or are too large, and Asset Escrow.' },
        { label: 'Show Locale Matrix', command: 'qbxLua.showLocaleMatrix', icon: 'globe', detail: 'Which translations each language of a resource is missing.' },
    ] },
    { label: 'Reference and snippets', tools: [
        { label: 'Open FiveM Reference', command: 'qbxLua.openReference', icon: 'book', detail: 'Search natives, controls, ped flags, blips, markers and model names offline.' },
        { label: 'Open Snippet Browser', command: 'qbxLua.openSnippets', icon: 'symbol-snippet', detail: 'Preview and insert recipes and your own snippets.' },
        { label: 'Open Lua Utilities', command: 'qbxLua.openLuaUtilities', icon: 'tools', detail: 'Hashes, colours and JSON to Lua.' },
    ] },
    { label: 'Language server', tools: [
        { label: 'Show Tools and Status', command: 'qbxLua.showStatus', icon: 'check', detail: 'Every tool in one list, with what the language server has indexed.' },
        { label: 'Reindex Workspace', command: 'qbxLua.reindex', icon: 'refresh', detail: 'Read every file and manifest again.' },
        { label: 'Restart Language Server', command: 'qbxLua.restartServer', icon: 'debug-restart', detail: 'Restart and reload workspace configuration.' },
        { label: 'Show Output', command: 'qbxLua.showOutput', icon: 'output', detail: 'What the language server logged.' },
    ] },
    { label: 'Coding assistants', tools: [
        { label: 'Copy MCP Configuration', command: 'qbxLua.copyMcpConfiguration', icon: 'copy', detail: 'A ready configuration that gives Claude Code, Cursor and other assistants the read-only FiveM tools.' },
        { label: 'Show Coding Assistant Setup', command: 'qbxLua.assistantSetup', icon: 'question', detail: 'How the assistant tools work and what they can read.' },
    ] },
];

class ToolsProvider implements vscode.TreeDataProvider<ToolNode> {
    getChildren(node?: ToolNode): ToolNode[] { return node ? ('tools' in node ? node.tools : []) : [...TOOL_GROUPS]; }
    getTreeItem(node: ToolNode): vscode.TreeItem {
        if ('tools' in node) { return new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded); }
        const item = new vscode.TreeItem(node.label);
        item.iconPath = new vscode.ThemeIcon(node.icon); item.tooltip = node.detail; item.command = { command: node.command, title: node.label };
        return item;
    }
}

/** Resources as folder URIs, the argument every resource command already accepts from the Explorer menu. */
class ResourcesProvider implements vscode.TreeDataProvider<vscode.Uri>, vscode.Disposable {
    private readonly changed = new vscode.EventEmitter<void>();
    readonly onDidChangeTreeData = this.changed.event;
    private readonly subscription: vscode.Disposable;
    /** The folders that hold a `.fxap` file: resources whose Lua files Asset Escrow encrypted. */
    private escrowed = new Set<string>();
    constructor(private readonly index: ResourceIndex) { this.subscription = index.onDidChange(() => this.changed.fire()); }
    async getChildren(node?: vscode.Uri): Promise<vscode.Uri[]> {
        if (node) { return []; }
        await this.index.ready;
        const folders = [...this.index.entries].sort((a, b) => a.name.localeCompare(b.name) || a.folder.path.localeCompare(b.folder.path)).map((resource) => resource.folder);
        const marked = await Promise.all(folders.map((folder) => vscode.workspace.fs.stat(vscode.Uri.joinPath(folder, '.fxap')).then(() => true, () => false)));
        this.escrowed = new Set(folders.filter((_, index) => marked[index]).map((folder) => folder.toString()));
        return folders;
    }
    getTreeItem(folder: vscode.Uri): vscode.TreeItem {
        const resource = this.index.entries.find((entry) => entry.folder.toString() === folder.toString());
        const item = new vscode.TreeItem(resource?.name ?? vscode.workspace.asRelativePath(folder, false));
        const escrowed = this.escrowed.has(folder.toString());
        item.description = `${vscode.workspace.asRelativePath(vscode.Uri.joinPath(folder, '..'), true)}${escrowed ? ' · escrowed' : ''}`;
        item.tooltip = escrowed ? `${folder.fsPath}\nProtected by Asset Escrow: its encrypted Lua files cannot be read or edited.` : folder.fsPath;
        item.iconPath = new vscode.ThemeIcon(escrowed ? 'lock' : 'package'); item.contextValue = 'qbxLua.resource';
        item.command = { command: 'qbxLua.resources.openManifest', title: 'Open Manifest', arguments: [folder] };
        return item;
    }
    dispose(): void { this.subscription.dispose(); this.changed.dispose(); }
}

export function registerSidebar(index: ResourceIndex): vscode.Disposable {
    const resources = new ResourcesProvider(index);
    return vscode.Disposable.from(resources, vscode.window.registerTreeDataProvider('qbxLua.resourcesView', resources), vscode.window.registerTreeDataProvider('qbxLua.toolsView', new ToolsProvider()));
}
