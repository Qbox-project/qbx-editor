import { constants } from 'node:fs';
import { lstat, open, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { MAX_ASSET_DIFF_BYTES } from './assetDiffFormat';
import { gitReader, objectId, readGitHead } from './gitReader';

function isMissing(error: unknown): boolean {
    return error instanceof Error && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

function checkSize(size: number, version: string): void {
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_ASSET_DIFF_BYTES) {
        throw new Error(`${version} exceeds the ${MAX_ASSET_DIFF_BYTES / (1024 * 1024)} MiB comparison limit.`);
    }
}

async function savedBytes(file: string): Promise<Buffer | undefined> {
    try {
        const info = await lstat(file);
        if (!info.isFile()) { throw new Error('Choose a regular asset file.'); }
    } catch (error) {
        if (isMissing(error)) { return undefined; }
        throw error;
    }
    const handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
        const initial = await handle.stat();
        if (!initial.isFile()) { throw new Error('Choose a regular asset file.'); }
        checkSize(initial.size, 'The saved file');
        const bytes = Buffer.allocUnsafe(initial.size);
        let offset = 0;
        while (offset < bytes.length) {
            const read = await handle.read(bytes, offset, bytes.length - offset, offset);
            if (!read.bytesRead) { throw new Error('The saved file changed while reading. Reload the comparison.'); }
            offset += read.bytesRead;
        }
        const end = await handle.stat();
        if (end.size !== initial.size || end.mtimeMs !== initial.mtimeMs) {
            throw new Error('The saved file changed while reading. Reload the comparison.');
        }
        return bytes;
    } finally { await handle.close(); }
}

/** Deleted assets can lose their entire parent directory. Start Git discovery at the closest existing directory. */
async function enclosingDirectory(file: string): Promise<string> {
    let dir = path.dirname(file);
    for (;;) {
        try { if ((await stat(dir)).isDirectory()) { return dir; } }
        catch (error) { if (!isMissing(error)) { throw error; } }
        const parent = path.dirname(dir);
        if (parent === dir) { throw new Error('Could not locate the folder containing this asset.'); }
        dir = parent;
    }
}

export interface GitAssetFiles {
    relativePath: string;
    head: string | undefined;
    status: 'Added' | 'Deleted' | 'Modified' | 'Unchanged';
    before: Buffer | undefined;
    after: Buffer | undefined;
}

/** Compare the raw HEAD blob at this path to the saved working file. Neither side passes through Git filters. */
export async function readGitAssetFiles(file: string, executable = 'git'): Promise<GitAssetFiles> {
    if (!path.isAbsolute(file)) { throw new Error('Choose a local file with an absolute path.'); }
    const dir = await enclosingDirectory(file);
    const localPath = path.relative(dir, file).split(path.sep).join('/');
    const git = gitReader(executable, dir);
    const location = (await git(['rev-parse', '--is-inside-work-tree', '--show-prefix'])).toString().replace(/\n$/, '');
    if (!location.startsWith('true\n')) { throw new Error('Choose an asset in a Git working tree.'); }
    const relativePath = location.slice(5) + localPath;
    const head = await readGitHead(git);
    let before: Buffer | undefined;
    if (head) {
        const listing = await git(['ls-tree', '-z', '-l', head, '--', localPath]);
        if (listing.length) {
            const tab = listing.indexOf(9);
            const [mode, type, id, size] = listing.toString('ascii', 0, tab).split(/\s+/);
            if (listing.indexOf(0) !== listing.length - 1 || listing.toString('utf8', tab + 1, listing.length - 1) !== localPath ||
                type !== 'blob' || !/^100[0-7]{3}$/.test(mode) || !objectId.test(id)) {
                throw new Error('HEAD does not contain a regular file at this path.');
            }
            checkSize(Number(size), 'The HEAD blob');
            before = await git(['cat-file', 'blob', id], MAX_ASSET_DIFF_BYTES);
            if (before.length !== Number(size)) { throw new Error('Git returned an incomplete blob.'); }
        }
    }
    const after = await savedBytes(file);
    if (!before && !after) { throw new Error('This asset is missing from both HEAD and the working tree.'); }
    const status = !before ? 'Added' : !after ? 'Deleted' : before.equals(after) ? 'Unchanged' : 'Modified';
    return { relativePath, head, status, before, after };
}
