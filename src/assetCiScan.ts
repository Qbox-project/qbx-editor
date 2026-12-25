import { vehicleTextureDependencies } from './assetChecks';
import { editionInventory, streamFiles, streamFolderOf } from './assetEdition';
import { assetFileType, declarationTargets, finishAssetInventory, inspectInventoryFile, MAX_INVENTORY_FILES, newAssetInventory } from './assetInventory';
import type { AssetDeclaration, AssetEdition } from './assetTypes';
import { lexResourceLua, manifestArguments } from './resourceLuaSources';
import { MAX_MANIFEST_BYTES, type AssetCiResource, type AssetCiSnapshot } from './assetCiSources';

export const editions = ['enhanced', 'legacy'] as const;
export interface AssetCiFinding { path: string; line?: number; message: string }
type ResourceFindings = Record<AssetEdition, Map<string, AssetCiFinding>>;
const directives = new Set(['file', 'files', 'client_script', 'client_scripts', 'server_script', 'server_scripts', 'shared_script',
    'shared_scripts', 'ui_page', 'loadscreen', 'data_file', 'map']);
const blobPointer = Buffer.from('version https://git-lfs.github.com/spec/v1');

/** Literal, top-level manifest calls only. Listed values and curried data_file calls retain their source line. */
function manifestDeclarations(source: string, manifest: string) {
    const tokens = lexResourceLua(source), declarations: AssetDeclaration[] = [];
    let block = 0, depth = 0;
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i], previous = tokens[i - 1];
        if (token.kind === 'symbol') {
            if (['(', '{', '['].includes(token.text)) { depth++; }
            if ([')', '}', ']'].includes(token.text)) { depth = Math.max(0, depth - 1); }
            continue;
        }
        if (token.kind !== 'name') { continue; }
        if (['function', 'if', 'do', 'repeat'].includes(token.text)) { block++; continue; }
        if (['end', 'until'].includes(token.text)) { block = Math.max(0, block - 1); continue; }
        if (block || depth || !directives.has(token.text)) { continue; }
        if (previous?.kind === 'symbol' && ![')', '}', ']', ';'].includes(previous.text)
            || previous?.kind === 'name' && ['local', 'return', 'and', 'or', 'not'].includes(previous.text)) { continue; }
        const first = manifestArguments(tokens, i + 1);
        let paths = first.values, dataType: string | undefined, end = first.end;
        if (token.text === 'data_file') {
            const type = tokens[i + (tokens[i + 1]?.text === '(' && tokens[i + 1]?.kind === 'symbol' ? 2 : 1)];
            if (!type || type !== paths[0]) { continue; }
            dataType = type.text;
            paths = paths.slice(1);
            if (!paths.length && !first.computed) {
                const second = manifestArguments(tokens, first.end);
                paths = second.values; end = second.end;
            }
        }
        for (const literal of paths) {
            if (literal.text.length > 4096 || declarations.length >= 1000) { throw new Error('Manifest exceeds 1,000 literal paths or 4,096 characters per path.'); }
            const start = { line: literal.line, character: literal.column };
            declarations.push({ kind: token.text, dataType, value: literal.text, location: { uri: manifest, range: { start, end: start } } });
        }
        i = Math.max(i, end - 1);
    }
    return declarations;
}

export const repoPath = (resource: AssetCiResource, relative: string) => resource.folder ? `${resource.folder}/${relative}` : relative;

function assetProblem(file: string, message: string): string {
    if (message.startsWith(`Duplicate streamed asset name: ${file} (`)) { return 'duplicate name'; }
    for (const prefix of [file + ': ', `Could not inspect ${file}: `]) {
        if (message.startsWith(prefix)) { return message.slice(prefix.length); }
    }
    return message;
}

export async function scanAssetCiResource(snapshot: AssetCiSnapshot, resource: AssetCiResource, previousPaths?: Map<string, string>): Promise<ResourceFindings> {
    const inventory = newAssetInventory(resource.folder, { stream: 'absent', stream_enhanced: 'absent' });
    if (resource.files.size > MAX_INVENTORY_FILES || resource.files.size + resource.directories.size > 20_000) {
        throw new Error('Resource exceeds the 5,000-file or 20,000-entry inventory limit.');
    }
    if (resource.unsupported.length) { throw new Error(`Cannot inspect symbolic link or special file ${resource.unsupported[0]}.`); }
    inventory.skippedDirectories = resource.excluded;
    inventory.directories = resource.directories;
    for (const dir of resource.directories) {
        if (dir.split('/').length > 21) { throw new Error('Resource exceeds the inventory depth limit.'); }
        const folder = streamFolderOf(dir);
        if (folder && !dir.includes('/')) { inventory.streamDirectories[folder] = 'present'; }
    }
    const files = [...resource.files.keys()].sort();
    inventory.files = new Set(files);
    const types = files.map(file => assetFileType(file));
    const needsHeader = (extension: string) => extension === '.dat' || extension === '.dds' || extension.startsWith('.y') && extension !== '.ymf.xml';
    await snapshot.prepareHeaders(files.flatMap((file, i) => types[i] && needsHeader(types[i].extension) ? [resource.files.get(file)!] : []));

    async function read(file: string, limit: number, headerOnly = false) {
        const entry = resource.files.get(file)!;
        const bytes = await snapshot.read(entry, headerOnly ? Math.max(limit, blobPointer.length) : limit, headerOnly);
        if (bytes.subarray(0, blobPointer.length).equals(blobPointer)) { throw new Error(`${entry.path} contains a Git LFS pointer. The asset bytes are required for inspection.`); }
        return headerOnly ? bytes.subarray(0, limit) : bytes;
    }
    for (let i = 0; i < files.length; i++) {
        const type = types[i];
        if (!type) { continue; }
        const file = files[i], size = await snapshot.size(resource.files.get(file)!);
        // Keep I/O failures separate from actionable parser diagnostics (e.g. a truncated RSC7).
        const header = needsHeader(type.extension) ? await read(file, type.extension === '.dat' ? 8 : 160, true) : undefined;
        try { await inspectInventoryFile(inventory, file, size, type, async length => header!.subarray(0, length)); }
        catch (error) {
            inventory.issues.push({ severity: 'warning', path: file, message: `Could not inspect ${file}: ${error instanceof Error ? error.message : String(error)}` });
        }
    }
    finishAssetInventory(inventory);
    const source = await read(resource.manifest, MAX_MANIFEST_BYTES);
    const declarations = manifestDeclarations(new TextDecoder('utf-8', { fatal: true }).decode(source), resource.manifest);
    const result: ResourceFindings = { enhanced: new Map(), legacy: new Map() };
    const vehicleFiles = new Map<string, number>();
    for (const declaration of declarations) {
        const target = declarationTargets(declaration, inventory), line = declaration.location.range.start.line + 1;
        if (target.truncated || target.unverified) { throw new Error(`${resource.manifest} line ${line}: could not fully check ${declaration.value} within inventory coverage.`); }
        if (target.missing) {
            const warning = { path: repoPath(resource, resource.manifest), line, message: `Missing manifest target: ${declaration.value}` };
            for (const edition of editions) { result[edition].set(JSON.stringify(['manifest', declaration.dataType ?? declaration.kind.replace(/s$/, ''), declaration.value]), warning); }
        }
        if (declaration.dataType === 'VEHICLE_METADATA_FILE') {
            for (const file of target.matches) { if (!vehicleFiles.has(file)) { vehicleFiles.set(file, line); } }
        }
    }
    const streamed = streamFiles(inventory);
    const hasVehicles = Object.values(streamed).some(folder => [...folder.keys()].some(name => name.endsWith('.yft')));
    if (hasVehicles && vehicleFiles.size && resource.excluded.some(dir => streamFolderOf(dir))) {
        throw new Error('An excluded stream subdirectory prevents a complete vehicle dictionary check.');
    }
    // Undeclared backup XML yields informational diagnostics in the browser. Only declared XML can affect the gate.
    const declaredFiles = new Set(vehicleFiles.keys());
    const vehicles = hasVehicles && declaredFiles.size ? await vehicleTextureDependencies({ ...inventory, files: declaredFiles }, declaredFiles, () => true, read)
        : { dependencies: [], notes: [] };
    if (vehicles.notes.length) { throw new Error(vehicles.notes[0]); }

    for (const edition of editions) {
        const projection = editionInventory(inventory, edition, streamed, vehicles);
        const byId = new Map(projection.entries.map(entry => [entry.id, entry.path]));
        for (const issue of projection.issues) {
            if (issue.severity !== 'warning') { continue; }
            if (issue.vehicle) {
                const { metadata, model, dictionary } = issue.vehicle;
                result[edition].set(JSON.stringify(['vehicle', previousPaths?.get(metadata) ?? metadata, model.toLowerCase(), dictionary.toLowerCase()]), {
                    path: repoPath(resource, resource.manifest), line: vehicleFiles.get(metadata), message: issue.message,
                });
            } else {
                const file = issue.path ?? (issue.assetId && byId.get(issue.assetId)) ?? resource.manifest;
                const problem = assetProblem(file, issue.message);
                result[edition].set(JSON.stringify(['asset', previousPaths?.get(file) ?? file, problem]), { path: repoPath(resource, file), message: issue.message });
            }
        }
    }
    return result;
}
