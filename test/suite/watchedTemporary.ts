import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A folder for a test that watches it. `scripts/run-tests.mjs` deletes it after the editor quits: deleting a
 * folder that VS Code 1.85 on Linux has just stopped watching can end all file events for the rest of the run.
 */
export function watchedTemporary(prefix: string): Promise<string> {
    return fs.mkdtemp(path.join(process.env.QBX_TEST_WATCHED || os.tmpdir(), prefix));
}
