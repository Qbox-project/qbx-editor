import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A folder for a test that watches it. `scripts/run-tests.mjs` deletes it after the editor quits: deleting a
 * folder that VS Code 1.85 on Linux has just stopped watching can end all file events for the rest of the run.
 */
export function watchedTemporary(prefix: string): Promise<string> {
    return resolvedTemporary(prefix, process.env.QBX_TEST_WATCHED);
}

/** The runners' temporary folder is a link on macOS and a short 8.3 name on Windows, while the tools report real paths. */
export async function resolvedTemporary(prefix: string, parent = os.tmpdir()): Promise<string> {
    return fs.realpath(await fs.mkdtemp(path.join(parent, prefix)));
}
