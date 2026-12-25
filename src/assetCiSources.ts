import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { assetContained, readAssetBytes } from './assetInventory';
import { gitReader, objectId } from './gitReader';

const MiB = 1024 * 1024;
const MAX_TREE_ENTRIES = 100_000;
const MAX_LIST_BYTES = 16 * MiB;
const MAX_BLOB_BYTES = 64 * MiB;
const MAX_GIT_BYTES = 512 * MiB;
export const MAX_MANIFEST_BYTES = MiB;
type Git = ReturnType<typeof gitReader>;
type Entry = { kind: 'file' | 'directory' | 'excluded' | 'link' | 'submodule'; path: string; size?: number; id?: string };
export interface AssetCiResource {
    folder: string;
    manifest: string;
    treeId?: string;
    files: Map<string, Entry>;
    directories: Set<string>;
    excluded: string[];
    unsupported: string[];
}
export interface AssetCiSnapshot {
    revision: string;
    resources: Map<string, AssetCiResource>;
    size(file: Entry): Promise<number>;
    read(file: Entry, limit: number, headerOnly?: boolean): Promise<Buffer>;
    prepareHeaders(files: Entry[]): Promise<void>;
}
const manifestName = (name: string) => name === 'fxmanifest.lua' || name === '__resource.lua';
const excludedDirectory = (name: string) => name.startsWith('.') || ['node_modules', 'vendor'].includes(name.toLowerCase());
const parent = (filename: string) => filename.slice(0, Math.max(filename.lastIndexOf('/'), 0));

function groupResources(entries: Map<string, Entry>, rootId?: string): Map<string, AssetCiResource> {
    const resources = new Map<string, AssetCiResource>();
    for (const entry of entries.values()) {
        const name = path.posix.basename(entry.path);
        if (entry.kind === 'submodule') { throw new Error(`Resource discovery cannot inspect submodule ${entry.path}. Run the checker in that repository.`); }
        if (!manifestName(name) || entry.kind === 'directory') { continue; }
        if (entry.kind !== 'file') { throw new Error(`Resource manifest ${entry.path} is not a regular file.`); }
        const folder = parent(entry.path);
        if (resources.has(folder) && name !== 'fxmanifest.lua') { continue; }
        resources.set(folder, { folder, manifest: name, treeId: folder ? entries.get(folder)?.id : rootId,
            files: new Map(), directories: new Set(['']), excluded: [], unsupported: [] });
    }
    // The closest manifest owns a file, including for a repository-root resource with nested resources.
    for (const entry of entries.values()) {
        let directory = parent(entry.path);
        while (!resources.has(directory) && directory) { directory = parent(directory); }
        const resource = resources.get(directory);
        if (!resource) { continue; }
        const name = directory ? entry.path.slice(directory.length + 1) : entry.path;
        if (entry.kind === 'file') { resource.files.set(name, entry); }
        else if (entry.kind === 'directory' && !resources.has(entry.path)) { resource.directories.add(name); }
        else if (entry.kind === 'excluded' || resources.has(entry.path)) { resource.excluded.push(name); }
        else { resource.unsupported.push(name); }
    }
    return resources;
}

function nulRecords(bytes: Buffer): string[] {
    if (!bytes.length) { return []; }
    if (bytes[bytes.length - 1] !== 0) { throw new Error('Git returned an incomplete path listing.'); }
    // Refuse ambiguous replacement characters instead of targeting the wrong file.
    const records = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, -1)).split('\0');
    if (records.length > MAX_TREE_ENTRIES) { throw new Error('Repository discovery exceeds 100,000 entries.'); }
    return records;
}

async function commitId(git: Git, revision: string) {
    if (!revision || revision.length > 1024 || revision.includes('\0')) { throw new Error('Choose a valid Git revision.'); }
    try {
        const id = (await git(['rev-parse', '--verify', '--end-of-options', revision + '^{commit}'])).toString().trim();
        if (objectId.test(id)) { return id; }
    } catch { /* Include the requested ref and the recovery for shallow clones. */ }
    throw new Error(`Git revision ${revision} is unavailable. Fetch the requested commit and its trees and blobs before running the check.`);
}

/** Git emits raw objects, with no checkout, attributes, filters, archives or repository scripts. */
function gitBlobs(git: Git) {
    const headers = new Map<string, Buffer>();
    let remaining = MAX_GIT_BYTES;
    async function batch(files: Entry[]) {
        let bytes = 0;
        for (const file of files) {
            const size = file.size!;
            if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BLOB_BYTES) {
                throw new Error(`Cannot inspect ${file.path}. Its Git blob is missing or exceeds 64 MiB.`);
            }
            bytes += size;
        }
        if (bytes > remaining) { throw new Error('The comparison exceeds the 512 MiB total Git blob read limit.'); }
        remaining -= bytes;
        const objects = await git(['cat-file', '--batch'], bytes + files.length * 128,
            false, files.map(file => file.id + '\n').join(''));
        const result: Buffer[] = [];
        let offset = 0;
        for (const file of files) {
            const newline = objects.indexOf(10, offset);
            if (newline < offset || objects.toString('ascii', offset, newline) !== `${file.id} blob ${file.size}`) {
                throw new Error(`Git could not read the recorded blob for ${file.path}. Fetch the complete objects for both revisions.`);
            }
            offset = newline + 1;
            result.push(objects.subarray(offset, offset + file.size!));
            offset += file.size!;
            if (objects[offset++] !== 10) { throw new Error(`Git returned an incomplete blob for ${file.path}.`); }
        }
        if (offset !== objects.length) { throw new Error('Git returned unexpected batch data.'); }
        return result;
    }
    async function prepareHeaders(files: Entry[]) {
        let pending: Entry[] = [], size = 0;
        async function flush() {
            const result = await batch(pending);
            result.forEach((value, i) => headers.set(pending[i].id!, Buffer.from(value.subarray(0, 160))));
            pending = []; size = 0;
        }
        for (const file of new Map(files.map(file => [file.id, file])).values()) {
            if (headers.has(file.id!)) { continue; }
            if (pending.length && (size + file.size! > 4 * MiB || pending.length >= 512)) { await flush(); }
            pending.push(file); size += file.size!;
        }
        if (pending.length) { await flush(); }
    }
    async function read(file: Entry, limit: number, headerOnly = false): Promise<Buffer> {
        if (!headerOnly && file.size! > limit) { throw new Error(`${file.path} exceeds the ${limit}-byte read limit.`); }
        const cached = headers.get(file.id!);
        const wanted = Math.min(file.size!, limit);
        if (cached && cached.length >= wanted) { return cached.subarray(0, wanted); }
        const [bytes] = await batch([file]);
        return bytes.subarray(0, wanted);
    }
    return { read, prepareHeaders };
}

async function gitSnapshot(git: Git, blobs: ReturnType<typeof gitBlobs>, revision: string): Promise<AssetCiSnapshot> {
    const commit = await commitId(git, revision);
    const listing = await git(['ls-tree', '-r', '-t', '-l', '-z', commit], MAX_LIST_BYTES);
    const entries = new Map<string, Entry>();
    for (const record of nulRecords(listing)) {
        const tab = record.indexOf('\t');
        const [mode, type, id, size] = record.slice(0, tab).split(/\s+/);
        if (tab < 0 || !objectId.test(id)) { throw new Error('Git returned invalid tree metadata.'); }
        const filename = record.slice(tab + 1), parts = filename.split('/');
        if (parts.slice(0, -1).some(excludedDirectory)) { continue; }
        const kind = type === 'tree' ? (excludedDirectory(parts.at(-1)!) ? 'excluded' : 'directory') :
            mode === '160000' ? 'submodule' : mode === '120000' ? 'link' : /^100[0-7]{3}$/.test(mode) && type === 'blob' ? 'file' : undefined;
        if (!kind || parts.length > 64 || parts.some(part => !part || part === '.' || part === '..')) {
            throw new Error(`Unsupported Git tree entry at ${filename}.`);
        }
        entries.set(filename, { path: filename, id, size: Number(size), kind });
    }
    return { revision: commit, resources: groupResources(entries, commit), ...blobs, size: async file => {
        if (!Number.isSafeInteger(file.size) || file.size! < 0) { throw new Error(`Missing Git blob for ${file.path}. Fetch the complete repository objects.`); }
        return file.size!;
    } };
}

async function workSnapshot(git: Git, root: string): Promise<AssetCiSnapshot> {
    const index = nulRecords(await git(['ls-files', '-t', '--stage', '-z'], MAX_LIST_BYTES));
    if (index.some(record => record.startsWith('S '))) {
        throw new Error('The saved working tree is sparse. Supply --head HEAD to compare complete Git trees, or populate the working tree.');
    }
    if (index.some(record => record.startsWith('H 160000 '))) { throw new Error('The working tree contains a submodule. Run the checker in its resource repository.'); }
    const entries = new Map<string, Entry>();
    async function visit(relative: string, depth: number) {
        const filename = path.join(root, relative);
        const directory = await fs.realpath(filename);
        if (!assetContained(root, directory) || directory !== filename) { throw new Error(`Directory changed during discovery: ${relative}.`); }
        for await (const child of await fs.opendir(directory)) {
            if (child.name === '.git') { continue; }
            const name = relative ? `${relative}/${child.name}` : child.name;
            const kind = child.isDirectory() ? (excludedDirectory(child.name) ? 'excluded' : 'directory') :
                child.isFile() ? 'file' : 'link';
            entries.set(name, { path: name, kind });
            if (entries.size > MAX_TREE_ENTRIES || depth > 64) { throw new Error('Saved resource discovery exceeds 100,000 entries or 64 directory levels.'); }
            if (kind === 'directory') { await visit(name, depth + 1); }
        }
    }
    await visit('', 0);
    return { revision: 'working tree', resources: groupResources(entries), prepareHeaders: async () => {},
        size: async file => {
            const filename = path.join(root, file.path);
            if (await fs.realpath(filename) !== filename) { throw new Error(`File changed during discovery: ${file.path}.`); }
            const stat = await fs.lstat(filename);
            if (!stat.isFile()) { throw new Error(`Expected a regular file at ${file.path}.`); }
            return stat.size;
        }, read: (file, limit, headerOnly) => readAssetBytes(root, file.path, limit, headerOnly) };
}

export async function readAssetCiSnapshots(directory: string, base: string, head?: string) {
    const root = await fs.realpath(directory), run = gitReader('git', root);
    const git: Git = (args, ...options) => run(['--no-pager', '--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], ...options);
    const top = (await git(['rev-parse', '--is-inside-work-tree', '--show-prefix'])).toString();
    if (top !== 'true\n\n') { throw new Error('--root must be the top directory of a Git working tree.'); }
    const blobs = gitBlobs(git);
    const before = await gitSnapshot(git, blobs, base);
    const after = head === undefined ? await workSnapshot(git, root) : await gitSnapshot(git, blobs, head);
    return { before, after };
}

function blobId(bytes: Buffer, revision: string): string {
    return createHash(revision.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

/** Match only unambiguous exact-content moves of regular files, never copies from paths that still exist. */
export async function previousAssetCiPaths(previous: AssetCiResource, current: AssetCiResource, after: AssetCiSnapshot, base: string) {
    const prior = new Map<string, string | null>(), next = new Map<string, string | null>();
    const sizes = new Set<number>();
    for (const [file, entry] of previous.files) {
        if (current.files.has(file)) { continue; }
        prior.set(entry.id!, prior.has(entry.id!) ? null : file); sizes.add(entry.size!);
    }
    const paths = new Map<string, string>();
    if (!prior.size) { return paths; }
    let remaining = 8 * MiB;
    for (const [file, entry] of current.files) {
        if (previous.files.has(file)) { continue; }
        let id = entry.id;
        if (!id) {
            const size = await after.size(entry);
            if (!sizes.has(size) || size > MAX_MANIFEST_BYTES || size > remaining) { continue; }
            id = blobId(await after.read(entry, size), base); remaining -= size;
        }
        if (prior.get(id)) { next.set(id, next.has(id) ? null : file); }
    }
    for (const [id, file] of next) { if (file) { paths.set(file, prior.get(id)!); } }
    return paths;
}

/** Match moves using unchanged content at the same relative path. A surviving resource cannot supply a baseline to a new copy. */
export async function matchAssetCiResources(before: AssetCiSnapshot, after: AssetCiSnapshot) {
    const pairs = new Map<string, AssetCiResource>();
    let removed = [...before.resources.values()].filter(resource => !after.resources.has(resource.folder));
    let added = [...after.resources.values()].filter(resource => !before.resources.has(resource.folder));
    for (const [folder, resource] of before.resources) { if (after.resources.has(folder)) { pairs.set(folder, resource); } }
    if (!removed.length || !added.length) { return pairs; }
    // Identical moved trees need no scan, even when several resources share common manifest and asset blobs.
    const trees = new Map<string, AssetCiResource[]>();
    for (const resource of removed) {
        if (!resource.treeId) { continue; }
        if (!trees.has(resource.treeId)) { trees.set(resource.treeId, []); }
        trees.get(resource.treeId)!.push(resource);
    }
    for (const resource of added) {
        const old = resource.treeId && trees.get(resource.treeId)?.pop();
        if (old) { pairs.set(resource.folder, old); }
    }
    const matched = new Set(pairs.values());
    removed = removed.filter(resource => !matched.has(resource));
    added = added.filter(resource => !pairs.has(resource.folder));
    if (!removed.length || !added.length) { return pairs; }
    const prior = new Map<string, AssetCiResource | null>(), next = new Map<string, AssetCiResource | null>();
    function evidence(map: Map<string, AssetCiResource | null>, key: string, resource: AssetCiResource) {
        map.set(key, map.has(key) && map.get(key) !== resource ? null : resource);
    }
    for (const resource of removed) {
        for (const [file, entry] of resource.files) { evidence(prior, file + '\0' + entry.id, resource); }
    }
    // Hash only bounded files with a possible counterpart when pairing unstaged working-tree moves.
    const paths = new Set(removed.flatMap(resource => [...resource.files.keys()]));
    let budget = 32 * MiB;
    for (const resource of added) {
        const files = [resource.manifest, ...[...resource.files.keys()].filter(file => file !== resource.manifest).sort()];
        for (const file of files) {
            if (!paths.has(file)) { continue; }
            const entry = resource.files.get(file)!;
            let id = entry.id;
            if (!id) {
                const size = await after.size(entry);
                if (size > MAX_MANIFEST_BYTES || size > budget) { continue; }
                const bytes = await after.read(entry, size);
                budget -= size;
                id = blobId(bytes, before.revision);
                if (!prior.has(file + '\0' + id) && manifestName(file)) {
                    // autocrlf checkouts can use CRLF for a manifest stored in Git with LF.
                    const lf = Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));
                    id = blobId(lf, before.revision);
                }
            }
            evidence(next, file + '\0' + id, resource);
        }
    }
    const predecessors = new Map<AssetCiResource, Set<AssetCiResource>>(), successors = new Map<AssetCiResource, Set<AssetCiResource>>();
    for (const [key, newRoot] of next) {
        const oldRoot = prior.get(key);
        if (!oldRoot || !newRoot) { continue; }
        if (!predecessors.has(newRoot)) { predecessors.set(newRoot, new Set()); }
        if (!successors.has(oldRoot)) { successors.set(oldRoot, new Set()); }
        predecessors.get(newRoot)!.add(oldRoot); successors.get(oldRoot)!.add(newRoot);
    }
    for (const [newRoot, candidates] of predecessors) {
        const [oldRoot] = candidates;
        if (candidates.size === 1 && successors.get(oldRoot)?.size === 1) { pairs.set(newRoot.folder, oldRoot); }
    }
    return pairs;
}
