import { editions, repoPath, scanAssetCiResource, type AssetCiFinding } from './assetCiScan';
import { matchAssetCiResources, previousAssetCiPaths, readAssetCiSnapshots } from './assetCiSources';
import type { AssetEdition } from './assetTypes';

export interface AssetCiOptions { root: string; base: string; head?: string }
type OutputFormat = 'text' | 'github' | 'json';
interface ScanError { path?: string; message: string }
export interface AssetCiReport {
    base: string; head: string;
    resources: { compared: number; added: string[]; deleted: string[]; renamed: { from: string; to: string }[] };
    editions: Record<AssetEdition, AssetCiFinding[]>;
    errors: ScanError[];
}
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const emptyReport = (base: string, head: string): AssetCiReport => ({ base, head, resources: { compared: 0, added: [], deleted: [], renamed: [] },
    editions: { enhanced: [], legacy: [] }, errors: [] });

export async function compareAssetCi(options: AssetCiOptions): Promise<AssetCiReport> {
    const report = emptyReport(options.base, options.head ?? 'working tree');
    try {
        const { before, after } = await readAssetCiSnapshots(options.root, options.base, options.head);
        report.base = before.revision; report.head = after.revision;
        const pairs = await matchAssetCiResources(before, after);
        const retained = new Set(pairs.values());
        report.resources.deleted = [...before.resources.values()].filter(resource => !retained.has(resource)).map(resource => resource.folder || '.').sort();
        for (const folder of [...after.resources.keys()].sort()) {
            const current = after.resources.get(folder)!, previous = pairs.get(folder);
            if (!previous) { report.resources.added.push(folder || '.'); }
            else if (previous.folder !== folder) { report.resources.renamed.push({ from: previous.folder || '.', to: folder || '.' }); }
            if (previous?.treeId && previous.treeId === current.treeId) { continue; }
            report.resources.compared++;
            let side = 'baseline';
            try {
                const prior = previous ? await scanAssetCiResource(before, previous) : undefined;
                side = 'head';
                const previousPaths = previous ? await previousAssetCiPaths(previous, current, after, before.revision) : undefined;
                const latest = await scanAssetCiResource(after, current, previousPaths);
                for (const edition of editions) {
                    for (const [key, finding] of latest[edition]) {
                        if (!prior?.[edition].has(key)) { report.editions[edition].push(finding); }
                    }
                }
            } catch (error) {
                report.errors.push({ path: repoPath(current, current.manifest), message: `Incomplete ${side} scan for ${folder || '.'}: ${messageOf(error)}` });
            }
        }
    } catch (error) { report.errors.push({ message: messageOf(error) }); }
    return report;
}

function commandData(value: string) {
    return value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
        .replace(/[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/g, c => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}
function commandProperty(value: string) { return commandData(value).replaceAll(':', '%3A').replaceAll(',', '%2C'); }
function singleLine(value: string) {
    return value.replace(/[\x00-\x1f\x7f]/g, c => c === '\n' ? '\\n' : c === '\r' ? '\\r' : `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}
function diagnostic(format: OutputFormat, level: 'warning' | 'error', title: string, message: string, file?: string, line?: number) {
    if (format === 'github') {
        const properties = [`title=${commandProperty(title)}`];
        if (file) { properties.push(`file=${commandProperty(file)}`); }
        if (line !== undefined) { properties.push(`line=${line}`); }
        return `::${level} ${properties.join(',')}::${commandData(message)}`;
    }
    const location = file ? `${singleLine(file)}${line === undefined ? '' : ':' + line} ` : '';
    return `${location}[${title}] ${singleLine(message)}`;
}
export function formatAssetCiReport(report: AssetCiReport, format: OutputFormat): string {
    if (format === 'json') { return JSON.stringify(report, null, 2); }
    const lines: string[] = [];
    for (const edition of editions) {
        const title = edition === 'enhanced' ? 'Enhanced' : 'Legacy';
        const warnings = report.editions[edition];
        lines.push(`${title}: ${warnings.length} new actionable warning${warnings.length === 1 ? '' : 's'}`);
        for (const warning of warnings) { lines.push(diagnostic(format, 'warning', title, warning.message, warning.path, warning.line)); }
    }
    for (const error of report.errors) { lines.push(diagnostic(format, 'error', 'Asset scan', error.message, error.path)); }
    return lines.join('\n');
}
const usage = 'Usage: node assetCi.js --base <git revision> [--head <git revision>] [--root <repository root>] [--format text|github|json]\n' +
    'Omit --head to check saved files. Exit 0 for clean, 1 for new warnings and 2 for an incomplete scan or invalid arguments.';
export async function runAssetCiCli(args: string[], write: (message: string) => void = console.log): Promise<number> {
    if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) { write(usage); return 0; }
    const options = new Map<string, string>();
    let format: OutputFormat = 'text';
    try {
        for (let i = 0; i < args.length; i += 2) {
            const key = args[i], value = args[i + 1];
            if (!['--root', '--base', '--head', '--format'].includes(key) || !value || value.startsWith('--') || options.has(key)) {
                throw new Error(usage);
            }
            options.set(key, value);
            if (key === '--format') {
                if (value !== 'text' && value !== 'github' && value !== 'json') { throw new Error(usage); }
                format = value;
            }
        }
        const base = options.get('--base');
        if (!base) { throw new Error(usage); }
        const report = await compareAssetCi({ root: options.get('--root') ?? '.', base, head: options.get('--head') });
        write(formatAssetCiReport(report, format));
        return report.errors.length ? 2 : editions.some(edition => report.editions[edition].length) ? 1 : 0;
    } catch (error) {
        const report = emptyReport(options.get('--base') ?? '', options.get('--head') ?? 'working tree');
        report.errors.push({ message: messageOf(error) });
        write(formatAssetCiReport(report, format));
        return 2;
    }
}

if (require.main === module) {
    void runAssetCiCli(process.argv.slice(2)).then(code => { process.exitCode = code; });
}
