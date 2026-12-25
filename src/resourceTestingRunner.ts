import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const CASE_TIMEOUT_MS = 10_000;
const RESULT_PREFIX = 'QBX_TEST_RESULT ';
const PATH_SETTING = 'qbxLua.testing.luaPath';

interface ProcessOutput {
    code: number;
    stdout: string;
    stderr: string;
}

function execute(executable: string, args: string[], cwd: string, signal: AbortSignal, timeout: number): Promise<ProcessOutput> {
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        execFile(executable, args, { cwd, signal, timeout, killSignal: 'SIGKILL', shell: false,
            windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
            if (signal.aborted) { reject(signal.reason); }
            else if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
                reject(new Error('The Lua process exceeded the 1 MiB output limit.'));
            } else if (error?.killed) { reject(new Error(`The Lua process timed out after ${timeout / 1000} seconds.`)); }
            else if (error && typeof error.code !== 'number') { reject(error); }
            else { resolve({ code: Number(error?.code ?? 0), stdout, stderr }); }
        });
    });
}

/** Search absolute PATH directories, keeping the resource working directory out of executable lookup. */
async function* executables(command: string): AsyncGenerator<string> {
    const windows = process.platform === 'win32';
    const name = windows && !/\.(?:exe|com)$/i.test(command) ? command + '.exe' : command;
    if (path.isAbsolute(name)) { yield name; return; }
    if (/[\\/]/.test(command)) { throw new Error(`Set ${PATH_SETTING} to an absolute path or a command on PATH.`); }
    for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
        const directory = windows ? entry.replace(/^"(.*)"$/, '$1') : entry;
        if (!path.isAbsolute(directory)) { continue; }
        const candidate = path.join(directory, name);
        try {
            await fs.access(candidate, windows ? constants.F_OK : constants.X_OK);
            if ((await fs.stat(candidate)).isFile()) { yield candidate; }
        } catch { /* Continue to the next PATH entry. */ }
    }
}

/** Called only by an explicit, trusted run. Even the version probe ignores LUA_INIT. */
export async function resolveResourceTestLua(configured: string, cwd: string, signal: AbortSignal): Promise<string> {
    const selected = configured.trim();
    const checked = new Set<string>();
    let detail = '';
    for (const name of selected ? [selected] : ['lua5.4', 'lua54', 'lua']) {
        for await (const executable of executables(name)) {
            signal.throwIfAborted();
            if (checked.has(executable)) { continue; }
            checked.add(executable);
            try {
                const { code, stdout, stderr } = await execute(executable, ['-E', '-v'], cwd, signal, 3_000);
                const version = (stdout + '\n' + stderr).trim();
                if (code === 0 && /^Lua 5\.4(?:\.\d+)?(?:\s|$)/.test(version)) { return executable; }
                detail = ` ${executable} reported ${version.slice(0, 160) || 'no version'}.`;
            } catch (error) {
                signal.throwIfAborted();
                detail = ' ' + (error instanceof Error ? error.message : String(error));
            }
            if (selected) { break; }
        }
    }
    throw new Error(`Could not start Lua 5.4${selected ? ' using ' + selected : ' on PATH'}. Set ${PATH_SETTING} to your Lua 5.4 executable.${detail}`);
}

export interface ResourceTestResult {
    status: 'passed' | 'failed';
    file: string;
    line: number;
    message: string;
    output: string;
}

export async function runResourceTestCase(lua: string, runner: string, resource: string, file: string,
    line: number, signal: AbortSignal, timeout = CASE_TIMEOUT_MS): Promise<ResourceTestResult> {
    const { code, stdout, stderr } = await execute(lua, ['-E', runner, resource, file, String(line)], resource, signal, timeout);
    const lines = stdout.split(/\r?\n/);
    const reports = lines.filter(value => value.startsWith(RESULT_PREFIX));
    const output = [lines.filter(value => !value.startsWith(RESULT_PREFIX)).join('\n').trimEnd(), stderr.trimEnd()].filter(Boolean).join('\n');
    if (code !== 0 && code !== 1 || reports.length !== 1) {
        throw new Error(output || `Lua exited with code ${code} without a valid test result.`);
    }
    let result;
    try { result = JSON.parse(reports[0].slice(RESULT_PREFIX.length)); } catch { /* Report a malformed result below. */ }
    if (result?.status !== (code === 0 ? 'passed' : 'failed') || typeof result.file !== 'string'
        || !path.isAbsolute(result.file) || !Number.isSafeInteger(result.line) || result.line < 1 || typeof result.message !== 'string') {
        throw new Error('The Lua runner returned an invalid test result.');
    }
    return { status: result.status, file: result.file, line: result.line, message: result.message, output };
}
