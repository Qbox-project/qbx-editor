import { readAssetBytes, type AssetInventory } from './assetInventory';
import { parseXml } from './xmlLite';

interface VehicleTextureDependency { metadata: string; declared: boolean; model: string; dictionary: string }
export interface VehicleTextureCheck { dependencies: VehicleTextureDependency[]; notes: string[] }

const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 4 * MAX_FILE_BYTES;
const MAX_FILES = 64;
const MAX_PAIRS = 4096;

/** Read the explicit model/dictionary fields from a single vehicle Item. Never infer a dictionary from its model's filename. */
export async function vehicleTextureDependencies(inventory: AssetInventory, declared: ReadonlySet<string>, isCurrent: () => boolean,
    readFile = (file: string, limit: number) => readAssetBytes(inventory.root, file, limit)): Promise<VehicleTextureCheck> {
    const dependencies: VehicleTextureDependency[] = [], notes: string[] = [];
    // Prioritize manifest-backed XML, including declarations using unconventional filenames.
    const files = new Set([...declared].filter(file => inventory.files.has(file)));
    for (const file of inventory.files) { if (/(?:^|\/)vehicles\.meta$/i.test(file)) { files.add(file); } }
    const sizes = new Map(inventory.entries.map(entry => [entry.path, entry.size]));
    let remaining = MAX_TOTAL_BYTES;
    let inspected = 0;
    for (const file of files) {
        if (!isCurrent()) { throw new Error('Asset scan was superseded.'); }
        if (++inspected > MAX_FILES || remaining === 0) { notes.push('Vehicle dictionary checks stopped at the metadata scan limit (64 files or 4 MiB).'); break; }
        if ((sizes.get(file) ?? 0) > Math.min(remaining, MAX_FILE_BYTES)) {
            notes.push(`Vehicle dictionary references in ${file} are unverified because the file exceeds the remaining scan budget or 1 MiB per-file limit.`);
            continue;
        }
        try {
            const bytes = await readFile(file, Math.min(remaining, MAX_FILE_BYTES));
            remaining -= bytes.length;
            const root = parseXml(bytes.toString('utf8'));
            const data = root.name === 'CVehicleModelInfo__InitDataList' ? root.children.find(child => child.name === 'InitDatas') : undefined;
            if (!data) { notes.push(`Vehicle dictionary references in ${file} are unverified because the vehicle InitDatas layout was not recognized.`); continue; }
            const seen = new Set<string>();
            for (const item of data.children) {
                if (item.name !== 'Item') { continue; }
                const model = item.children.find(child => child.name === 'modelName')?.text.trim();
                const dictionary = item.children.find(child => child.name === 'txdName')?.text.trim();
                if (!model || !dictionary || model.length > 256 || dictionary.length > 256) { continue; }
                const key = JSON.stringify([model.toLowerCase(), dictionary.toLowerCase()]);
                if (seen.has(key)) { continue; }
                if (dependencies.length >= MAX_PAIRS) {
                    notes.push('Vehicle dictionary checks stopped after 4,096 metadata pairs.');
                    return { dependencies, notes };
                }
                seen.add(key);
                dependencies.push({ metadata: file, declared: declared.has(file), model, dictionary });
            }
        } catch { notes.push(`Vehicle dictionary references in ${file} are unverified because the metadata could not be read as vehicle XML.`); }
    }
    return { dependencies, notes };
}
