import { execFile } from 'node:child_process';

const METADATA_LIMIT = 64 * 1024;
export const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function gitReader(executable: string, dir: string) {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
    // A shell launched from a Git hook can carry the parent repository's paths.
    for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) {
        delete (env as NodeJS.ProcessEnv)[key];
    }
    return (args: string[], maxBuffer = METADATA_LIMIT, quietMissing = false, input?: string): Promise<Buffer> =>
        new Promise((resolve, reject) => {
            const child = execFile(executable, ['--literal-pathspecs', '-C', dir, ...args],
                { env, windowsHide: true, encoding: 'buffer', maxBuffer, timeout: 30_000 }, (error, stdout, stderr) => {
                    if (!error) { resolve(stdout); return; }
                    if (quietMissing && error.code === 1 && !stderr.length) { resolve(Buffer.alloc(0)); return; }
                    const reason = error.code === 'ENOENT' ? 'The Git executable could not be found.' :
                        stderr.toString('utf8', 0, 2048).trim() || (error.killed ? 'Git timed out.' : error.message.slice(0, 2048));
                    reject(new Error(reason));
                });
            // A failed command can close its pipe before consuming all batch object names.
            child.stdin?.on('error', () => {});
            child.stdin?.end(input);
        });
}

export async function readGitHead(git: ReturnType<typeof gitReader>): Promise<string | undefined> {
    const head = (await git(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], METADATA_LIMIT, true)).toString().trim() || undefined;
    if (head) {
        if (!objectId.test(head)) { throw new Error('Git returned an invalid HEAD revision.'); }
    } else {
        // A missing symbolic branch is the normal state of a newly initialized repository.
        const ref = (await git(['symbolic-ref', '--quiet', 'HEAD'])).toString().trim();
        if (!ref.startsWith('refs/heads/') || (await git(['rev-parse', '--verify', '--quiet', ref], METADATA_LIMIT, true)).length) {
            throw new Error('Git could not resolve the HEAD commit.');
        }
    }
    return head;
}
