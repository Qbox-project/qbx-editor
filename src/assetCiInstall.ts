import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const parts = [
    ['dist/assetCi.js', '.github/actions/fivem-assets/assetCi.cjs'],
    ['actions/asset-check/action.yml', '.github/actions/fivem-assets/action.yml'],
    ['actions/asset-check/pull-request.yml', '.github/workflows/fivem-assets.yml'],
] as const;

function missing(error: unknown): boolean {
    return (error as NodeJS.ErrnoException)?.code === 'ENOENT';
}

async function ensureDirectory(root: string, relative: string): Promise<void> {
    let dir = root;
    for (const component of relative.split('/')) {
        dir = path.join(dir, component);
        try { await fs.mkdir(dir); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') { throw error; } }
        if (!(await fs.lstat(dir)).isDirectory()) { throw new Error(`Choose a repository with a regular directory at ${dir}.`); }
    }
}

async function alreadyInstalled(filename: string, bytes: Buffer): Promise<boolean> {
    try {
        const info = await fs.lstat(filename);
        if (info.isFile() && info.size <= bytes.length * 2) {
            const existing = await fs.readFile(filename);
            if (existing.equals(bytes) || existing.toString('utf8').replace(/\r\n/g, '\n') === bytes.toString('utf8').replace(/\r\n/g, '\n')) { return true; }
        }
    } catch (error) { if (missing(error)) { return false; } throw error; }
    throw new Error(`A different file already exists at ${filename}. Review it before installing the workflow.`);
}

/** Publish the checker before the workflow. A retry accepts identical files from a previous install. */
export async function installAssetCiFiles(extensionRoot: string, repository: string): Promise<string> {
    const root = await fs.realpath(repository);
    const files = await Promise.all(parts.map(async ([source, relative]) => ({
        relative, filename: path.join(root, relative), bytes: await fs.readFile(path.join(extensionRoot, source)),
    })));
    for (const file of files) {
        await ensureDirectory(root, path.posix.dirname(file.relative));
        await alreadyInstalled(file.filename, file.bytes);
    }
    for (const file of files) {
        if (await alreadyInstalled(file.filename, file.bytes)) { continue; }
        const stage = await fs.mkdtemp(path.join(path.dirname(file.filename), '.qbx-assets-'));
        const stagedFile = path.join(stage, 'file');
        try {
            await fs.writeFile(stagedFile, file.bytes);
            try { await fs.link(stagedFile, file.filename); }
            catch (error) {
                const code = (error as NodeJS.ErrnoException).code;
                if (code === 'EEXIST' && await alreadyInstalled(file.filename, file.bytes)) { continue; }
                if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(code ?? '')) { throw error; }
                try { await fs.copyFile(stagedFile, file.filename, constants.COPYFILE_EXCL); }
                catch (copyError) {
                    if ((copyError as NodeJS.ErrnoException).code !== 'EEXIST' || !await alreadyInstalled(file.filename, file.bytes)) { throw copyError; }
                }
            }
        } finally {
            await fs.rm(stagedFile, { force: true });
            await fs.rmdir(stage);
        }
    }
    return files[files.length - 1].filename;
}
