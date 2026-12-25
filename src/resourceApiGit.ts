import * as path from 'node:path';
import { gitReader, objectId, readGitHead } from './gitReader';
import { buildResourceLuaSources, RESOURCE_LUA_LIMITS, type ResourceLuaSnapshot } from './resourceLuaSources';

interface BlobEntry { path: string; id: string; size: number }
const manifestNames = ['fxmanifest.lua', '__resource.lua'];
const listingBytes = 8 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** ls-tree emits raw, NUL-delimited names. Only the first tab separates metadata from a name. */
function selectBlobs(listing: Buffer, notes: Set<string>, files: Map<string, string>): BlobEntry[] {
    const blobs = new Map<string, BlobEntry>(), nested = new Set<string>();
    let entries = 0;
    for (let start = 0; start < listing.length;) {
        if (++entries > RESOURCE_LUA_LIMITS.entries) { throw new Error('The HEAD resource tree exceeds the 20,000-entry inspection limit.'); }
        const end = listing.indexOf(0, start), tab = listing.indexOf(9, start);
        if (end < 0 || tab < start || tab >= end) { throw new Error('Git returned an incomplete resource tree listing.'); }
        const [mode, type, id, bytes] = listing.toString('ascii', start, tab).split(/\s+/);
        let name: string;
        try { name = decoder.decode(listing.subarray(tab + 1, end)); }
        catch { notes.add('Skipped a HEAD path with an invalid UTF-8 name.'); start = end + 1; continue; }
        start = end + 1;
        if (!name.toLowerCase().endsWith('.lua')) { continue; }
        const parts = name.split('/'), leaf = parts.pop()!;
        if (parts.some(part => part.startsWith('.') || ['node_modules', 'vendor'].includes(part.toLowerCase()))) { continue; }
        // Never reinterpret a POSIX backslash as a directory separator on Windows.
        if (/[\\:\x00-\x1f]/.test(name)) { notes.add('Skipped a HEAD Lua path with unsupported characters.'); continue; }
        if (parts.length && manifestNames.includes(leaf)) {
            nested.add(parts.join('/'));
            // The common source builder uses these names to establish historical resource
            // boundaries. Their bodies are owned by another resource and need no object read.
            files.set(name, '');
        }
        if (type !== 'blob' || !/^100[0-7]{3}$/.test(mode)) { notes.add('Skipped non-regular HEAD Lua files.'); continue; }
        if (parts.length > RESOURCE_LUA_LIMITS.depth) { notes.add('The HEAD directory depth exceeds the 16-level inspection limit.'); continue; }
        const size = Number(bytes);
        if (!objectId.test(id) || !Number.isSafeInteger(size) || size < 0) { throw new Error('Git returned invalid Lua blob metadata.'); }
        blobs.set(name, { path: name, id, size });
    }
    const manifest = manifestNames.find(name => blobs.has(name));
    // A folder with loose Lua files at HEAD became a resource when its first manifest was added.
    if (!manifest) { return []; }
    const scripts = [...blobs.keys()].filter(name => {
        if (manifestNames.includes(name)) { return false; }
        for (let dir = path.posix.dirname(name); dir !== '.'; dir = path.posix.dirname(dir)) {
            if (nested.has(dir)) { return false; }
        }
        return true;
    }).sort();
    const selected: BlobEntry[] = [];
    let total = 0;
    for (const name of [manifest, ...scripts]) {
        const blob = blobs.get(name)!;
        if (selected.length >= RESOURCE_LUA_LIMITS.files) { notes.add('The HEAD snapshot reached the 512-file resource limit.'); break; }
        if (blob.size > RESOURCE_LUA_LIMITS.fileBytes) { notes.add('Skipped HEAD Lua files larger than 1 MiB.'); continue; }
        if (total + blob.size > RESOURCE_LUA_LIMITS.totalBytes) { notes.add('The HEAD snapshot reached the 8 MiB Lua source limit.'); continue; }
        selected.push(blob);
        total += blob.size;
    }
    return selected;
}

/** Read one immutable commit from the resource's nearest Git working tree. Object IDs are the
 * sole inputs to cat-file. Its raw batch format has no pathname, diff-driver or filter evaluation. */
export async function readResourceApiHead(directory: string, executable = 'git'): Promise<{ head?: string; snapshot: ResourceLuaSnapshot }> {
    if (!path.isAbsolute(directory)) { throw new Error('Choose a local resource folder.'); }
    const git = gitReader(executable, directory);
    if ((await git(['rev-parse', '--is-inside-work-tree'])).toString().trim() !== 'true') {
        throw new Error('Choose a resource in a Git working tree.');
    }
    const head = await readGitHead(git);
    const notes = new Set<string>(), files = new Map<string, string>();
    const blobs = head ? selectBlobs(await git(['ls-tree', '-rlz', head, '--', '.'], listingBytes), notes, files) : [];
    if (!blobs.length) { return { head, snapshot: { scripts: [], manifestExports: [], notes: [...notes] } }; }
    const bytes = blobs.reduce((total, blob) => total + blob.size + 100, 0);
    const batch = await git(['cat-file', '--batch'], bytes, false, blobs.map(blob => blob.id + '\n').join(''));
    let offset = 0;
    for (const blob of blobs) {
        const newline = batch.indexOf(10, offset);
        if (newline < 0 || batch.toString('ascii', offset, newline) !== `${blob.id} blob ${blob.size}`) {
            throw new Error('Git returned unexpected Lua blob metadata.');
        }
        const end = newline + 1 + blob.size;
        if (batch[end] !== 10) { throw new Error('Git returned an incomplete Lua blob.'); }
        try { files.set(blob.path, decoder.decode(batch.subarray(newline + 1, end))); }
        catch { notes.add('Skipped HEAD Lua files with invalid UTF-8 contents.'); }
        offset = end + 1;
    }
    if (offset !== batch.length) { throw new Error('Git returned unexpected data after the Lua blobs.'); }
    return { head, snapshot: buildResourceLuaSources(files, [...notes]) };
}
