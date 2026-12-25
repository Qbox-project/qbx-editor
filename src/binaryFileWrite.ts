import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, open, realpath, rename, stat, unlink } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

/** Save As through a local path alias still writes the original file. */
export async function isSameAssetFile(source: vscode.Uri, target: vscode.Uri): Promise<boolean> {
    if (source.toString() === target.toString()) { return true; }
    if (source.scheme !== 'file' || target.scheme !== 'file') { return false; }
    if (!path.relative(source.fsPath, target.fsPath)) { return true; }
    const resolve = (file: string) => realpath(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') { return undefined; }
        throw error;
    });
    const [original, destination] = await Promise.all([resolve(source.fsPath), resolve(target.fsPath)]);
    return !!original && !!destination && !path.relative(original, destination);
}

/** Stage a local binary in the same directory so a failed write preserves the previous file. */
export async function writeBinaryAsset(uri: vscode.Uri, bytes: Buffer, checkDisk: () => Promise<void>): Promise<void> {
    if (uri.scheme !== 'file') {
        await checkDisk();
        await vscode.workspace.fs.writeFile(uri, bytes);
        return;
    }
    let target = uri.fsPath, mode: number | undefined;
    try { target = await realpath(target); await access(target, constants.W_OK); mode = (await stat(target)).mode; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; } }
    const temporary = path.join(path.dirname(target), `.qbx-asset-${randomUUID()}.tmp`);
    const handle = await open(temporary, 'wx', mode);
    try {
        try {
            await handle.writeFile(bytes);
            if (mode !== undefined && process.platform !== 'win32') { await handle.chmod(mode & 0o777); }
        } finally { await handle.close(); }
        await checkDisk();
        await rename(temporary, target);
    } finally { await unlink(temporary).catch(() => undefined); }
}
