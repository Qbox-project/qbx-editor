import type { AssetInventory } from './assetInventory';
import type { AssetEdition, AssetIssue, EditionSelection, StreamFolder } from './assetTypes';
import type { VehicleTextureCheck } from './assetChecks';

export type StreamDirectories = Record<StreamFolder, 'present' | 'absent' | 'unknown'>;

/** Only the reserved directories at the resource root participate in stream selection. */
export function streamFolderOf(relative: string): StreamFolder | undefined {
    const slash = relative.indexOf('/');
    const root = slash < 0 ? relative : relative.slice(0, slash);
    const name = process.platform === 'win32' ? root.toLowerCase() : root;
    return name === 'stream' || name === 'stream_enhanced' ? name : undefined;
}

export function selectStream(edition: AssetEdition, directories: StreamDirectories): EditionSelection {
    if (edition === 'enhanced' && directories.stream_enhanced !== 'absent') {
        return directories.stream_enhanced === 'present'
            ? { edition, streamFolder: 'stream_enhanced', streamStatus: 'dedicated' }
            : { edition, streamFolder: null, streamStatus: 'unknown' };
    }
    if (directories.stream === 'present') {
        return { edition, streamFolder: 'stream', streamStatus: edition === 'enhanced' ? 'fallback' : 'dedicated' };
    }
    return { edition, streamFolder: null, streamStatus: directories.stream === 'absent' ? 'none' : 'unknown' };
}

export function availableInEdition(relative: string, selection: EditionSelection): boolean {
    // A regular file named "stream_enhanced" at the root cannot override stream.
    const folder = relative.includes('/') ? streamFolderOf(relative) : undefined;
    return !folder || folder === selection.streamFolder;
}

function streamCoverageComplete(inventory: AssetInventory, folder: StreamFolder): boolean {
    return !inventory.incomplete && !inventory.skippedDirectories.some(directory => streamFolderOf(directory) === folder);
}

/** Index physical filenames, including those whose header could not be inspected. */
export function streamFiles(inventory: AssetInventory): Record<StreamFolder, Map<string, string>> {
    const files: Record<StreamFolder, Map<string, string>> = { stream: new Map(), stream_enhanced: new Map() };
    for (const relative of inventory.files) {
        const folder = streamFolderOf(relative);
        const slash = relative.lastIndexOf('/');
        if (!folder || slash < 0) { continue; }
        const key = relative.slice(slash + 1).toLowerCase();
        if (!files[folder].has(key)) { files[folder].set(key, relative); }
    }
    return files;
}

export function editionInventory(inventory: AssetInventory, edition: AssetEdition, files: ReturnType<typeof streamFiles>, vehicles: VehicleTextureCheck) {
    const selection = selectStream(edition, inventory.streamDirectories);
    const entries = inventory.entries.filter(entry => availableInEdition(entry.path, selection));
    const ids = new Set(entries.map(entry => entry.id));
    const issues: AssetIssue[] = inventory.issues.filter(issue => (!issue.assetId || ids.has(issue.assetId))
        && (!issue.path || availableInEdition(issue.path, selection)));
    const notes = [...inventory.notes, ...vehicles.notes];
    const label = edition === 'enhanced' ? 'Enhanced' : 'Legacy';
    const otherLabel = edition === 'enhanced' ? 'Legacy' : 'Enhanced';
    const folder = selection.streamFolder;
    const other = selectStream(edition === 'enhanced' ? 'legacy' : 'enhanced', inventory.streamDirectories);
    if (selection.streamStatus === 'unknown') {
        notes.push(`The ${label} stream folder could not be determined. Only files outside the reserved stream directories are shown.`);
    }
    if (folder === 'stream_enhanced' && !files[folder].size && streamCoverageComplete(inventory, folder)) {
        issues.push({ severity: 'info', message: 'Enhanced selects the empty stream_enhanced folder and skips stream. Add Enhanced-ready files to stream_enhanced if this resource should stream assets on Enhanced.' });
    }
    const byPath = new Map(inventory.entries.map(entry => [entry.path, entry]));
    if (selection.streamStatus !== 'unknown' && other.streamStatus !== 'unknown' && folder !== other.streamFolder) {
        notes.push('Edition differences compare streamed filenames across subfolders. Each edition can intentionally ship its own set.');
        for (const candidate of [folder, other.streamFolder]) {
            if (!candidate) { continue; }
            const counterpart = candidate === folder ? other.streamFolder : folder;
            const owner = candidate === folder ? label : otherLabel;
            const compared = candidate === folder ? otherLabel : label;
            const complete = !counterpart || streamCoverageComplete(inventory, counterpart);
            for (const [key, relative] of files[candidate]) {
                if (counterpart && files[counterpart].has(key)) { continue; }
                const entry = byPath.get(relative);
                if (!entry) { continue; }
                issues.push({ severity: 'info', assetId: candidate === folder ? entry.id : undefined,
                    message: complete ? `${owner}-only streamed filename: ${relative}.`
                        : `${relative} was found for ${owner}. Its ${compared} counterpart is unverified because the scan is partial.` });
            }
        }
    }
    if (folder) {
        const complete = streamCoverageComplete(inventory, folder);
        const opposite = other.streamFolder && other.streamFolder !== folder ? files[other.streamFolder] : undefined;
        const available = files[folder];
        for (const dependency of vehicles.dependencies) {
            if (!dependency.declared && !availableInEdition(dependency.metadata, selection)) { continue; }
            const model = available.get(dependency.model.toLowerCase() + '.yft');
            const dictionary = dependency.dictionary.toLowerCase() + '.ytd';
            if (!model || available.has(dictionary)) { continue; }
            const elsewhere = opposite?.get(dictionary);
            let evidence = `${dependency.metadata} names ${dictionary} (txdName) for ${model}.`;
            if (!dependency.declared) { evidence += ' Its VEHICLE_METADATA_FILE declaration is unverified.'; }
            let message: string;
            if (!complete) { message = `${evidence} No match was seen in ${folder}. Its presence is unverified because the scan is partial.`; }
            else if (elsewhere) {
                message = `${evidence} ${label} skips ${elsewhere}. Add ${dictionary} built for ${label} to ${folder}, or verify that the base game or another resource supplies it.`;
            } else {
                message = `${evidence} No local match in ${folder}. Verify whether the base game or another resource supplies this dictionary.`;
            }
            const metadataId = byPath.get(dependency.metadata)?.id;
            issues.push({ severity: complete && elsewhere && dependency.declared ? 'warning' : 'info', message, vehicle: dependency,
                assetId: byPath.get(model)?.id ?? (metadataId && ids.has(metadataId) ? metadataId : undefined) });
        }
    }
    return { ...selection, entries, issues, notes, totalBytes: entries.reduce((sum, entry) => sum + entry.size, 0) };
}
