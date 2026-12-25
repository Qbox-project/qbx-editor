import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

export async function copyDevelopmentCompanion(extension: vscode.Uri, parent: vscode.Uri, resource: string,
    shippedFiles: readonly string[]): Promise<vscode.Uri> {
    if (parent.scheme !== 'file') { throw new Error('Choose a local development server resources folder.'); }
    const root = await fs.realpath(parent.fsPath);
    const folder = path.join(root, resource);
    // Reserve a fresh directory even when two installs race. Publish the manifest last.
    const sources = await Promise.all(shippedFiles.map(name => fs.readFile(vscode.Uri.joinPath(extension, 'resources', resource, name).fsPath)));
    try {
        await fs.mkdir(folder);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
            throw new Error(`The destination already exists: ${folder}. Choose another resources folder.`);
        }
        throw error;
    }
    const identity = await fs.lstat(folder, { bigint: true });
    const ownsFolder = async () => {
        const current = await fs.lstat(folder, { bigint: true });
        return current.isDirectory() && current.ino === identity.ino && current.dev === identity.dev;
    };
    const created: { file: string; ino: bigint; dev: bigint; source: Buffer }[] = [];
    try {
        for (const [i, name] of shippedFiles.entries()) {
            if (!await ownsFolder()) { throw new Error('The installation folder changed during copying.'); }
            const file = path.join(folder, name);
            const handle = await fs.open(file, 'wx');
            try {
                const { ino, dev } = await handle.stat({ bigint: true });
                created.push({ file, ino, dev, source: sources[i] });
                await handle.writeFile(sources[i]);
            } finally { await handle.close(); }
        }
        return vscode.Uri.file(folder);
    } catch (error) {
        // Roll back our own unchanged files; a partial write or concurrent edit is left for inspection.
        for (const item of created.reverse()) {
            try {
                if (!await ownsFolder()) { break; }
                const stat = await fs.lstat(item.file, { bigint: true });
                if (stat.isFile() && stat.ino === item.ino && stat.dev === item.dev && stat.size === BigInt(item.source.length)
                    && (await fs.readFile(item.file)).equals(item.source)) { await fs.unlink(item.file); }
            } catch { /* Preserve replaced or locked files. */ }
        }
        try { if (await ownsFolder()) { await fs.rmdir(folder); } } catch { /* Preserve remaining files. */ }
        throw error;
    }
}

/** Read through a single file handle, with a hard cap even if the server replaces or grows the journal. */
export async function readDevelopmentJournal(uri: vscode.Uri, name: string, maximumBytes: number): Promise<string> {
    if (uri.scheme !== 'file') { throw new Error(`Choose a ${name} journal mapped to the extension host filesystem.`); }
    const file = await fs.open(uri.fsPath, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
        const stat = await file.stat();
        if (!stat.isFile()) { throw new Error(`The ${name} journal must be a regular file.`); }
        if (stat.size > maximumBytes) { throw new Error(`The ${name} journal exceeds ${maximumBytes / (1024 * 1024)} MiB.`); }
        const bytes = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const read = await file.read(bytes, length, bytes.length - length, length);
            if (!read.bytesRead) { break; }
            length += read.bytesRead;
        }
        if (length !== stat.size) { throw new Error('The journal changed while reading. Refresh to try again.'); }
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
    } finally { await file.close(); }
}
