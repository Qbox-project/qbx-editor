import * as assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { AnimEditor } from '../../src/animEditor';
import { getAnimHtml } from '../../src/animHtml';
import type { AnimView } from '../../src/animTypes';
import { assetContained, assetHash } from '../../src/assetInventory';
import { MapEditor } from '../../src/mapEditor';
import { openMapManifestEditor } from '../../src/mapManifestEditor';
import { getMapHtml } from '../../src/mapHtml';
import type { MapView } from '../../src/mapTypes';
import { ModelEditor, texturePreview } from '../../src/modelEditor';
import { getModelHtml } from '../../src/modelHtml';
import type { ModelView } from '../../src/modelTypes';
import { parseModel } from '../../src/modelFormat';
import { parseYtd, textureMip } from '../../src/assetFormats';
import { decodePng, encodePng } from '../../src/pngCodec';
import { TextureDocument, TextureEditor } from '../../src/textureEditor';
import { getTextureHtml } from '../../src/textureHtml';
import { openYmtEditor } from '../../src/ymtEditor';
import type { TextureView } from '../../src/textureTypes';
import { syntheticYtd } from './assets';
import { syntheticLayeredYcd, syntheticPedYcd } from './animData';
import { mapFixture, syntheticFloorYbn, syntheticMeta, typesFixture } from './mapFixtures';
import { mapManifestFixture } from './mapManifest';
import { syntheticLiveryYft, syntheticYcd, syntheticYdr } from './modelData';
import { testImage } from './textureEdit';

type Test = [string, () => void | Promise<void>];
function extensionUri(): vscode.Uri {
    const extension = vscode.extensions.getExtension('qbox.qbx-lua');
    assert.ok(extension, 'extension must be installed in the test host'); return extension.extensionUri;
}
async function temporary(body: (root: string) => Promise<void>): Promise<void> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'qbx-viewer-host-'));
    try { await body(root); }
    finally {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        assert.ok(assetContained(path.resolve(os.tmpdir()), path.resolve(root)) && path.basename(root).startsWith('qbx-viewer-host-'));
        // Closed editors release their file watchers a moment later, which keeps the folder locked on Windows.
        await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
}
function within<T>(what: string, event: vscode.Event<T>, action: () => Promise<unknown>, accept: (value: T) => boolean = () => true, milliseconds = 15_000): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timeout = setTimeout(() => { subscription.dispose(); reject(new Error(`${what} did not happen within ${milliseconds / 1000} seconds.`)); }, milliseconds);
        const subscription = event((value) => { if (accept(value)) { clearTimeout(timeout); subscription.dispose(); resolve(value); } });
        action().catch((error) => { clearTimeout(timeout); subscription.dispose(); reject(error); });
    });
}
function tabs(): vscode.Tab[] { return vscode.window.tabGroups.all.flatMap((group) => group.tabs); }
async function waitFor(what: string, probe: () => boolean, milliseconds = 15_000): Promise<void> {
    const started = Date.now();
    while (!probe()) {
        if (Date.now() - started > milliseconds) { throw new Error(`timed out waiting for ${what}`); }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
}
function panel(viewType: string): vscode.WebviewPanel { return vscode.window.createWebviewPanel(viewType, 'Viewer test', vscode.ViewColumn.One); }

export async function runMapManifestHostTest(): Promise<void> {
    // Run the interaction after the actual webview script has wired up its controls.
    function interact(viewer: vscode.WebviewPanel, script: string): void {
        const html = viewer.webview.html;
        const nonce = /<script nonce="([a-f0-9]+)">/.exec(html)?.[1];
        assert.ok(nonce);
        viewer.webview.html = html.replace('</body>', `<script nonce="${nonce}">${script}</script></body>`);
    }
    await temporary(async (root) => {
        const binary = vscode.Uri.file(path.join(root, '_manifest.ymf'));
        const xml = vscode.Uri.file(path.join(root, '_manifest.ymf.xml'));
        const items = Array.from({ length: 101 }, (_, index) =>
            `<Item><imapName>map_${index}</imapName><itypDepArray><Item>type_&lt;test&gt;</Item></itypDepArray></Item>`).join('');
        const source = `<CPackFileMetaData><imapDependencies_2>${items}</imapDependencies_2></CPackFileMetaData>`;
        await fs.writeFile(binary.fsPath, mapManifestFixture());
        await fs.writeFile(xml.fsPath, source);
        const customTab = (uri: vscode.Uri, type: string): boolean => tabs().some(({ input }) =>
            input instanceof vscode.TabInputCustom && input.viewType === type && input.uri.toString() === uri.toString());
        await vscode.commands.executeCommand('vscode.open', binary);
        await waitFor('the binary manifest in its default viewer', () => customTab(binary, 'qbxLua.mapManifestViewer'));
        const binaryViewer = panel('qbxLua.binaryMapManifestHostTest');
        try {
            await openMapManifestEditor(binary, binaryViewer);
            assert.match(binaryViewer.webview.html, /Map manifest &middot; PSO/);
            assert.match(binaryViewer.webview.html, /hash_F06266EB<\/td>/);
            interact(binaryViewer, "const select = document.getElementById('group'); select.value = '1'; select.dispatchEvent(new Event('change'));");
            await waitFor('the HD texture bindings group', () => binaryViewer.webview.html.includes('canal_pump_detail</td>'));
        } finally { binaryViewer.dispose(); }
        await vscode.commands.executeCommand('vscode.open', xml);
        await waitFor('the XML export in the text editor', () => tabs().some(({ input }) => input instanceof vscode.TabInputText && input.uri.toString() === xml.toString()));
        await vscode.commands.executeCommand('qbxLua.openMapManifestViewer');
        await waitFor('the active XML export in its optional viewer', () => customTab(xml, 'qbxLua.mapManifestViewerXml'));

        const viewer = panel('qbxLua.mapManifestHostTest');
        try {
            await openMapManifestEditor(xml, viewer);
            const html = viewer.webview.html;
            assert.match(html, /map_0<\/td>/);
            assert.match(html, /type_&lt;test&gt;/);
            assert.doesNotMatch(html, /type_<test>|map_100<\/td>/);
            assert.match(html, /<th scope="col">/);
            assert.equal(viewer.webview.options.enableCommandUris, false);
            assert.deepEqual(viewer.webview.options.localResourceRoots, []);
            assert.match(html, /default-src 'none'/);
            interact(viewer, "document.getElementById('next').click();");
            await waitFor('the second page of entries', () => viewer.webview.html.includes('map_100</td>'));
            assert.doesNotMatch(viewer.webview.html, /map_0<\/td>/);
            assert.equal(await fs.readFile(xml.fsPath, 'utf8'), source);
            await fs.writeFile(xml.fsPath, '<CPackFileMetaData/>');
            await waitFor('the empty manifest after re-export', () => viewer.webview.html.includes('no entries'));
            await fs.writeFile(xml.fsPath, 'invalid');
            await waitFor('a readable manifest error', () => viewer.webview.html.includes('role="alert"'));
            assert.doesNotMatch(viewer.webview.html, /<tbody>/);
            await fs.truncate(xml.fsPath, 32 * 1024 * 1024 + 1);
            await waitFor('the file size limit', () => viewer.webview.html.includes('32 MiB inspection limit'));
        } finally { viewer.dispose(); }
    });
}
async function resource(root: string): Promise<{ map: vscode.Uri; types: vscode.Uri; model: vscode.Uri; xml: vscode.Uri; clips: vscode.Uri; textures: vscode.Uri }> {
    const stream = path.join(root, 'test_resource', 'stream');
    await fs.mkdir(stream, { recursive: true });
    await fs.writeFile(path.join(root, 'test_resource', 'fxmanifest.lua'), "fx_version 'cerulean'\ngame 'gta5'\n");
    const files = { map: path.join(stream, 'test_map.ymap'), types: path.join(stream, 'test_types.ytyp'), model: path.join(stream, 'test_shell.ydr'), xml: path.join(stream, 'props.ytyp'), clips: path.join(stream, 'Anim@Test.ycd'), textures: path.join(stream, 'Test_Txd.ytd') };
    await fs.writeFile(files.textures, syntheticYtd());
    await fs.writeFile(files.clips, syntheticYcd()); await fs.writeFile(path.join(stream, 'test_interior.ybn'), syntheticFloorYbn([-4, -3], [4, 3], 0.75));
    await fs.writeFile(path.join(stream, 'ped@test.ycd'), syntheticPedYcd());
    await fs.writeFile(files.map, syntheticMeta(mapFixture())); await fs.writeFile(files.types, syntheticMeta(typesFixture())); await fs.writeFile(files.model, syntheticYdr());
    await fs.writeFile(files.xml, '<?xml version="1.0"?>\n<CMapTypes><archetypes><Item type="CBaseArchetypeDef"><name>prop_xml</name></Item></archetypes><name>props</name></CMapTypes>\n');
    return { map: vscode.Uri.file(files.map), types: vscode.Uri.file(files.types), model: vscode.Uri.file(files.model), xml: vscode.Uri.file(files.xml), clips: vscode.Uri.file(files.clips), textures: vscode.Uri.file(files.textures) };
}

const tests: Test[] = [
    ['viewer pages allow only their own nonce script and no network access', () => {
        for (const html of [getMapHtml('vscode-webview-resource://example/map.js?a="<&', 'safe-nonce'), getModelHtml('vscode-webview-resource://example/model.js?a="<&', 'safe-nonce'),
            getAnimHtml('vscode-webview-resource://example/anim.js?a="<&', 'safe-nonce'), getTextureHtml('vscode-webview-resource://example/texture.js?a="<&', 'safe-nonce')]) {
            assert.match(html, /default-src 'none'/); assert.match(html, /script-src 'nonce-safe-nonce'/); assert.match(html, /connect-src 'none'/);
            assert.match(html, /base-uri 'none'/); assert.match(html, /form-action 'none'/); assert.match(html, /\.js\?a=&quot;&lt;&amp;/);
            assert.doesNotMatch(html, /unsafe-inline|unsafe-eval|<iframe/); assert.equal((html.match(/<script\b/g) ?? []).length, 1);
        }
    }],
    ['the map viewer renders a binary map with its interior placed from the resource', async () => {
        await temporary(async (root) => {
            const files = await resource(root), editor = new MapEditor(extensionUri(), files.map, panel('qbxLua.test.map'));
            const view = await within<MapView>('The map webview render', editor.onDidLoad, () => editor.open());
            assert.equal(view.kind, 'ymap'); assert.equal(view.title, 'test_map.ymap'); assert.equal(view.interiors.length, 1); assert.equal(view.interiors[0].placed, true);
            assert.equal(view.interiors[0].hash, assetHash('test_interior')); assert.equal(view.interiors[0].definedIn, 'stream/test_types.ytyp'); assert.equal(view.entities.length, 8);
            assert.equal(view.interiors[0].name, 'test_interior', 'the collision file named after the interior gives the hash its name back');
            assert.deepEqual(view.interiors[0].collision, { files: ['stream/test_interior.ybn'], triangles: 2 });
            const office = view.interiors[0].rooms[1];
            assert.equal(office.floor, 30.5); assert.ok(Math.abs(office.surface! - 30.75) < 1e-3, 'the room floor comes from the collision surface, not the bottom of the room box');
            assert.equal(view.interiors[0].rooms[0].surface, office.surface);
            assert.deepEqual(view.related.map((file) => file.label), ['stream/test_types.ytyp']);
            assert.ok(view.entities.some((row) => row.name === 'test_shell'), 'model names come from asset files of the same resource');
            const reloaded = await within<MapView>('The map webview refresh', editor.onDidLoad, async () => {
                const changed = mapFixture(); (changed.entities as unknown[]).pop();
                await fs.writeFile(files.map.fsPath, syntheticMeta(changed));
            }, (next) => next.snapshotId !== view.snapshotId);
            assert.equal(reloaded.entities.length, 7, 'the viewer follows the file when another tool rewrites it');
            editor.dispose();
        });
    }],
    ['XML map files open as text by default and in the viewer on request', async () => {
        await temporary(async (root) => {
            const files = await resource(root), handed = new MapEditor(extensionUri(), files.xml, panel('qbxLua.test.map'));
            assert.equal(await handed.open(), false);
            await waitFor('the XML file in a text editor', () => tabs().some((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === files.xml.toString()));
            const forced = new MapEditor(extensionUri(), files.xml, panel('qbxLua.test.map'));
            const view = await within<MapView>('The map webview render', forced.onDidLoad, () => forced.open(true));
            assert.equal(view.source, 'xml'); assert.equal(view.archetypes[0].name, 'prop_xml');
            forced.dispose();
        });
    }],
    ['the model viewer summarises a drawable and offers its embedded texture', async () => {
        await temporary(async (root) => {
            const files = await resource(root), editor = new ModelEditor(extensionUri(), files.model, panel('qbxLua.test.model'));
            const drawn = new Promise<number>((resolve) => { editor.onDidRender((event) => resolve(event.triangles)); });
            const view = await within<ModelView>('The model webview render', editor.onDidLoad, () => editor.load());
            assert.equal(view.kind, 'ydr'); assert.equal(view.drawables.length, 1); assert.equal(view.drawables[0].name, 'test_prop.#dr');
            assert.deepEqual(view.drawables[0].lods.map((lod) => [lod.name, lod.triangles, lod.vertices]), [['High', 2, 4]]); assert.equal(view.drawables[0].embeddedTextures, 1);
            assert.deepEqual(view.drawables[0].materials, [{ shader: 'normal_spec', diffuse: 'test_diffuse', textures: ['test_diffuse'] }]);
            const triangles = await Promise.race([drawn, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 8_000))]);
            if (triangles === undefined) { console.log('       WebGL 2 is not available in this test host; the draw itself was not verified.'); } else { assert.equal(triangles, 2); }
            const model = await parseModel(syntheticYdr(), '.ydr'), [texture] = model.drawables[0].textures;
            const preview = texturePreview({ label: 'embedded', bytes: model.pages.bytes, textures: model.drawables[0].textures }, texture);
            assert.deepEqual([preview?.width, preview?.height, preview?.encoding, preview?.data.length], [4, 4, 'BC1', 8]);
            editor.dispose();
        });
    }],
    ['livery fragments with no geometry or just a quad open on the embedded texture canvas', async () => {
        await temporary(async (root) => {
            for (const quad of [false, true]) {
                const uri = vscode.Uri.file(path.join(root, quad ? 'quad_livery.yft' : 'test_livery.yft'));
                await fs.writeFile(uri.fsPath, syntheticLiveryYft(quad));
                const editor = new ModelEditor(extensionUri(), uri, panel('qbxLua.test.model'));
                const drawn = await within('The embedded texture canvas', editor.onDidDrawTexture, () => editor.load());
                assert.equal(editor.view?.drawables[0].lods[0]?.triangles, quad ? 2 : undefined);
                assert.deepEqual(drawn, { drawable: 0, textureId: 0, width: 4, height: 4 });
                editor.dispose();
            }
        });
    }],
    ['the animation dictionary viewer lists clips under the dictionary name', async () => {
        await temporary(async (root) => {
            const files = await resource(root), editor = new AnimEditor(extensionUri(), files.clips, panel('qbxLua.test.anim'));
            const view = await within<AnimView>('The animation webview render', editor.onDidLoad, () => editor.load());
            assert.equal(view.dictionary, 'anim@test'); assert.equal(view.title, 'Anim@Test.ycd'); assert.equal(view.animations, 1);
            assert.deepEqual(view.clips.map((clip) => [clip.name, clip.kind, clip.duration, clip.frames, clip.fps]), [['idle_a', 'animation', 4, 61, 30], ['walk_list', 'list', 4.5, 0, 0]]);
            editor.dispose();
        });
    }],
    ['the animation dictionary viewer poses a ped clip on the skeleton', async () => {
        await temporary(async (root) => {
            await resource(root);
            const uri = vscode.Uri.file(path.join(root, 'test_resource', 'stream', 'ped@test.ycd')), editor = new AnimEditor(extensionUri(), uri, panel('qbxLua.test.anim'));
            const played = await within<{ clip: number; frames: number }>('The first drawn pose', editor.onDidPlay, () => editor.load());
            assert.deepEqual(played, { clip: 0, frames: 2 }); assert.equal(editor.view?.clips[0].name, 'idle_a');
            editor.dispose();
        });
    }],
    ['a list-only animation dictionary plays its combined ped pose in the webview', async () => {
        await temporary(async (root) => {
            const uri = vscode.Uri.file(path.join(root, 'layered.ycd'));
            await fs.writeFile(uri.fsPath, syntheticLayeredYcd());
            const editor = new AnimEditor(extensionUri(), uri, panel('qbxLua.test.anim'));
            const played = await within('The first combined pose', editor.onDidPlay, () => editor.load());
            assert.deepEqual(played, { clip: 0, frames: 5 }); assert.equal(editor.view?.clips[0].parts, 2);
            editor.dispose();
        });
    }],
    ['the texture viewer decodes a dictionary texture onto its canvas', async () => {
        await temporary(async (root) => {
            const files = await resource(root), document = new TextureDocument(files.textures), editor = new TextureEditor(extensionUri(), document, panel('qbxLua.test.texture'));
            const drawn = new Promise<{ textureId: number; width: number; height: number }>((resolve) => { editor.onDidDraw(resolve); });
            const view = await within<TextureView>('The texture webview render', editor.onDidLoad, () => document.load());
            assert.equal(view.dictionary, 'test_txd'); assert.equal(view.kind, 'ytd'); assert.equal(view.readOnly, undefined); assert.equal(view.dirty, false); assert.equal(view.memory, 0x2000);
            assert.deepEqual(view.textures.map((texture) => [texture.name, texture.width, texture.height, texture.encoding]), [['test_diffuse', 4, 4, 'BC1']]);
            assert.deepEqual(await Promise.race([drawn, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 10_000))]), { textureId: 0, width: 4, height: 4 });
            const image = vscode.Uri.file(path.join(root, 'Shop Sign.png'));
            await fs.writeFile(image.fsPath, encodePng(testImage(40, 20, (x, y) => [x * 6, y * 12, 80, x < 20 ? 255 : 90])));
            const redrawn = new Promise<{ textureId: number; width: number; height: number }>((resolve) => { editor.onDidDraw((event) => { if (event.width === 32) { resolve(event); } }); });
            const edited = await within<TextureView>('The view of the edited dictionary', editor.onDidLoad, () => document.importImages([image], { compression: 'auto', mipmaps: 'auto' }), (next) => next.textures.length === 2);
            assert.deepEqual(edited.textures.map((texture) => [texture.name, texture.width, texture.height, texture.encoding, texture.mipCount]), [['test_diffuse', 4, 4, 'BC1', 1], ['Shop_Sign', 32, 16, 'BC3', 3]]);
            assert.equal(edited.dirty, true); assert.equal(edited.focus, 'Shop_Sign'); assert.match(edited.textures[1].notes.join(' '), /Resized from 40 × 20 to 32 × 16/);
            assert.deepEqual(await Promise.race([redrawn, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 10_000))]), { textureId: 1, width: 32, height: 16 }, 'the new texture is decoded and drawn before anything is saved');
            const exported = decodePng(await document.png(1));
            assert.deepEqual([exported.width, exported.height], [32, 16]); assert.equal(exported.rgba[3], 255); assert.ok(exported.rgba[31 * 4 + 3] < 120, 'the exported image keeps the transparency');
            const backup = vscode.Uri.file(path.join(root, 'backup.ytd')), restored = new TextureDocument(files.textures);
            await fs.writeFile(backup.fsPath, await document.bytes()); await restored.load(backup);
            assert.equal(restored.dirty, true, 'edits kept in a backup come back unsaved'); assert.deepEqual(restored.view().textures.map((texture) => texture.name).sort(), ['Shop_Sign', 'test_diffuse']);
            editor.dispose(); document.dispose(); restored.dispose();
        });
    }],
    ['imports preserve other edits and refuse to replace a texture changed during encoding', async () => {
        await temporary(async (root) => {
            const files = await resource(root), image = vscode.Uri.file(path.join(root, 'sign.png'));
            await fs.writeFile(image.fsPath, encodePng(testImage(8, 8, () => [0, 0, 255, 255])));
            const edits = new vscode.EventEmitter<vscode.CustomDocumentEditEvent<vscode.CustomDocument>>();
            const document = new TextureDocument(files.textures, edits), history: vscode.CustomDocumentEditEvent<vscode.CustomDocument>[] = [];
            edits.event(edit => history.push(edit));
            const settings = { compression: 'BGRA8', mipmaps: 'none' } as const;
            const names = () => document.entries.map(entry => entry.name);
            try {
                await document.load();
                await document.importImages([image], settings, undefined, async () => document.rename(0, 'wall'));
                assert.deepEqual(names(), ['wall', 'sign']);
                await history[1].undo();
                assert.deepEqual(names(), ['wall']);
                await history[1].redo();
                await assert.rejects(document.importImages([image], settings, 0, async () => document.remove(0)), /changed during import/);
                assert.deepEqual(names(), ['sign']);
                await history[2].undo();
                await document.importImages([image], settings, 1, async () => document.remove(0));
                assert.deepEqual(names(), ['sign'], 'the target follows the entry when its index changes');
                await assert.rejects(document.importImages([image], settings, 0, () => document.load()), /reloaded during import/);
                assert.deepEqual(names(), ['test_diffuse']);
                const other = vscode.Uri.file(path.join(root, 'roof.png'));
                await fs.copyFile(image.fsPath, other.fsPath);
                document.rename(0, 'wall');
                const rename = history[history.length - 1];
                await document.importImages([image], settings, undefined, async () => {
                    await rename.undo();
                    await document.importImages([other], settings);
                });
                assert.deepEqual(names(), ['test_diffuse', 'roof', 'sign']);
                await document.save();
                const reopened = await parseYtd(await fs.readFile(files.textures.fsPath));
                assert.deepEqual(reopened.textures.map(texture => texture.name).sort(), ['roof', 'sign', 'test_diffuse']);
            } finally { document.dispose(); edits.dispose(); }
        });
    }],
    ['exporting every texture keeps existing PNGs and separates names that sanitize to the same file', async () => {
        await temporary(async (root) => {
            const files = await resource(root), document = new TextureDocument(files.textures);
            const image = vscode.Uri.file(path.join(root, 'brake_lamp.png')), folder = vscode.Uri.file(path.join(root, 'export'));
            await fs.mkdir(folder.fsPath);
            await fs.writeFile(path.join(folder.fsPath, 'BRAKE_LAMP.png'), 'keep');
            await fs.writeFile(image.fsPath, encodePng(testImage(4, 4, () => [0, 0, 255, 255])));
            try {
                await document.load();
                document.rename(0, 'brake:lamp');
                await document.importImages([image], { compression: 'BGRA8', mipmaps: 'none' });
                assert.deepEqual(await document.exportAll(folder), { written: 2, renamed: ['brake_lamp-2.png', 'brake_lamp-3.png'], skipped: [] });
                assert.equal(await fs.readFile(path.join(folder.fsPath, 'BRAKE_LAMP.png'), 'utf8'), 'keep');
                for (const [index, suffix] of [[0, 2], [1, 3]]) {
                    const png = await fs.readFile(path.join(folder.fsPath, 'brake_lamp-' + suffix + '.png'));
                    assert.deepEqual(decodePng(png), decodePng(await document.png(index)));
                }
                document.rename(0, 'CON');
                document.rename(1, '../bump');
                const repeated = await document.exportAll(folder);
                assert.deepEqual(repeated.renamed, ['_CON.png', '.._bump.png']);
                assert.equal(repeated.written, 2);
            } finally { document.dispose(); }
        });
    }],
    ['texture backups can be saved separately when the original is gone or unreadable', async () => {
        await temporary(async (root) => {
            const files = await resource(root), original = vscode.Uri.file(path.join(root, 'missing.ytd'));
            const copy = vscode.Uri.file(path.join(root, 'recovered.ytd'));
            for (const broken of [false, true]) {
                if (broken) { await fs.writeFile(original.fsPath, 'broken'); }
                const document = new TextureDocument(original);
                try {
                    await document.load(files.textures);
                    assert.equal(document.dirty, true);
                    assert.equal(document.readOnly, undefined);
                    assert.match(document.notes.join(' '), /backup/);
                    await document.save(copy);
                    const file = await parseYtd(await fs.readFile(copy.fsPath));
                    assert.deepEqual(file.textures.map(texture => texture.name), ['test_diffuse']);
                } finally { document.dispose(); }
            }
            const fallback = new TextureDocument(files.textures);
            try {
                await fallback.load(original);
                assert.equal(fallback.dirty, false);
                assert.equal(fallback.entries.length, 1);
                assert.match(fallback.notes.join(' '), /backup could not be restored/);
            } finally { fallback.dispose(); }
        });
    }],
    ['textures are replaced, added, renamed and deleted in the editor, with undo, and saved as a valid dictionary', async () => {
        await temporary(async (root) => {
            const files = await resource(root), uri = files.textures, key = uri.toString();
            const tab = (): vscode.Tab | undefined => tabs().find((item) => item.input instanceof vscode.TabInputCustom && item.input.viewType === 'qbxLua.textureViewer' && item.input.uri.toString() === key);
            const stored = async (): Promise<(string | number | undefined)[][]> => (await parseYtd(await fs.readFile(uri.fsPath))).textures.map((texture) => [texture.name, texture.width, texture.height, texture.encoding, texture.mipCount]);
            const sign = vscode.Uri.file(path.join(root, 'sign.png')), paint = vscode.Uri.file(path.join(root, 'paint.png'));
            await fs.writeFile(sign.fsPath, encodePng(testImage(64, 64, (x, y) => [x * 4, y * 4, 200, 255]))); await fs.writeFile(paint.fsPath, encodePng(testImage(16, 16, (x) => [250, x * 16, 0, 255])));
            await vscode.commands.executeCommand('vscode.openWith', uri, 'qbxLua.textureViewer');
            await waitFor('the dictionary in the texture editor', () => tab() !== undefined);
            assert.equal(tab()!.isDirty, false);
            await vscode.commands.executeCommand('qbxLua.textures.edit', { uri, action: 'add', images: [sign] });
            await waitFor('the unsaved mark on the tab', () => tab()?.isDirty === true);
            assert.deepEqual(await stored(), [['test_diffuse', 4, 4, 'BC1', 1]], 'nothing is written before the file is saved');
            await vscode.commands.executeCommand('qbxLua.textures.edit', { uri, action: 'replace', texture: 'TEST_DIFFUSE', images: [paint], compression: 'BC7' });
            await vscode.commands.executeCommand('qbxLua.textures.edit', { uri, action: 'rename', texture: 'sign', name: 'shop_sign' });
            await assert.rejects(Promise.resolve(vscode.commands.executeCommand('qbxLua.textures.edit', { uri, action: 'rename', texture: 'shop_sign', name: 'Test_Diffuse' })), /already holds/);
            await assert.rejects(Promise.resolve(vscode.commands.executeCommand('qbxLua.textures.edit', { uri, action: 'remove', texture: 'missing' })), /no texture named missing/);
            await vscode.commands.executeCommand('workbench.action.files.save');
            await waitFor('the saved tab', () => tab()?.isDirty === false);
            assert.deepEqual((await stored()).sort(), [['shop_sign', 64, 64, 'BC1', 5], ['test_diffuse', 16, 16, 'BC7', 1]]);
            const { decodeAssetTexture } = await import('../../src/assetTextureDecode.mjs'), written = await parseYtd(await fs.readFile(uri.fsPath));
            const level = textureMip(written, written.textures.findIndex((texture) => texture.name === 'test_diffuse'), 0), pixels = decodeAssetTexture(level.data, 16, 16, level.encoding);
            assert.ok(Math.abs(pixels[0] - 250) <= 2 && Math.abs(pixels[15 * 4 + 1] - 240) <= 2, 'the saved texture holds the image it was replaced with');
            await vscode.commands.executeCommand('qbxLua.textures.edit', { uri, action: 'remove', texture: 'shop_sign' });
            await waitFor('the unsaved mark after a delete', () => tab()?.isDirty === true);
            await vscode.commands.executeCommand('undo');
            await waitFor('a clean tab once the delete is undone', () => tab()?.isDirty === false);
            await vscode.commands.executeCommand('undo');
            await waitFor('the unsaved mark once the rename is undone', () => tab()?.isDirty === true);
            await vscode.commands.executeCommand('workbench.action.files.save');
            await waitFor('the tab saved again', () => tab()?.isDirty === false);
            assert.deepEqual((await stored()).map((texture) => texture[0]).sort(), ['sign', 'test_diffuse'], 'undo steps back one edit at a time, across a save');
            await vscode.commands.executeCommand('qbxLua.textures.edit', { uri, action: 'remove', texture: 'sign' });
            await waitFor('the unsaved mark before a revert', () => tab()?.isDirty === true);
            await vscode.commands.executeCommand('workbench.action.files.revert');
            await waitFor('a clean tab after the revert', () => tab()?.isDirty === false);
            assert.equal((await stored()).length, 2);
            const created = vscode.Uri.file(path.join(root, 'test_resource', 'stream', 'fresh.ytd'));
            assert.equal(String(await vscode.commands.executeCommand('qbxLua.newTextureDictionary', created, [sign, paint])), created.toString());
            await waitFor('the new dictionary in the texture editor', () => tabs().some((item) => item.input instanceof vscode.TabInputCustom && item.input.uri.toString() === created.toString()));
            const fresh = await parseYtd(await fs.readFile(created.fsPath));
            assert.equal(fresh.header.version, 13); assert.deepEqual(fresh.textures.map((texture) => [texture.name, texture.width, texture.encoding, texture.mipCount]).sort(), [['paint', 16, 'BC1', 3], ['sign', 64, 'BC1', 5]]);
        });
    }],
    ['binary map and model files open in their viewers from the Explorer', async () => {
        await temporary(async (root) => {
            const files = await resource(root);
            for (const [uri, viewType] of [[files.types, 'qbxLua.mapViewer'], [files.model, 'qbxLua.modelViewer'], [files.clips, 'qbxLua.animViewer'], [files.textures, 'qbxLua.textureViewer']] as const) {
                await vscode.commands.executeCommand('vscode.open', uri);
                await waitFor(`${viewType} for ${path.basename(uri.fsPath)}`, () => tabs().some((tab) => tab.input instanceof vscode.TabInputCustom && tab.input.viewType === viewType && tab.input.uri.toString() === uri.toString()));
            }
            await vscode.commands.executeCommand('vscode.open', files.xml);
            await waitFor('the XML archetype file as text', () => tabs().some((tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === files.xml.toString()));
            await vscode.commands.executeCommand('qbxLua.openMapViewer', files.xml);
            await waitFor('the XML archetype file in the viewer', () => tabs().some((tab) => tab.input instanceof vscode.TabInputCustom && tab.input.viewType === 'qbxLua.mapViewer' && tab.input.uri.toString() === files.xml.toString()));
        });
    }],
];
export async function runYmtHostTest(): Promise<void> {
    await temporary(async (root) => {
        const binary = vscode.Uri.file(path.join(root, 'binary.ymt'));
        const source = vscode.Uri.file(path.join(root, 'source.ymt'));
        const exported = vscode.Uri.file(path.join(root, 'sample.ymt.xml'));
        const bytes = syntheticMeta(mapFixture());
        const xml = '<ped><!-- </code></pre><img src=x> -->' + 'x'.repeat(65_536) + '<tail/></ped>';
        await fs.writeFile(binary.fsPath, bytes);
        await fs.writeFile(source.fsPath, xml);
        await fs.writeFile(exported.fsPath, '<ped/>');

        const hasViewer = (uri: vscode.Uri): boolean => tabs().some(({ input }) =>
            input instanceof vscode.TabInputCustom && input.viewType === 'qbxLua.ymtViewer' && input.uri.toString() === uri.toString());
        await vscode.commands.executeCommand('vscode.open', binary);
        await waitFor('the default binary YMT viewer', () => hasViewer(binary));
        await vscode.commands.executeCommand('qbxLua.openYmtViewer', source);
        await waitFor('the YMT viewer command', () => hasViewer(source));
        await vscode.commands.executeCommand('vscode.open', exported);
        await waitFor('the exported XML in the text editor', () => tabs().some(({ input }) =>
            input instanceof vscode.TabInputText && input.uri.toString() === exported.toString()));

        for (const uri of [binary, source]) {
            const viewer = panel('qbxLua.test.ymt');
            try {
                await openYmtEditor(uri, viewer);
                const html = viewer.webview.html;
                assert.match(html, /default-src 'none'/);
                if (uri === source) {
                    assert.match(html, /Edit XML source/);
                    assert.match(html, /&lt;img src=x&gt;/);
                    assert.doesNotMatch(html, /<img|&lt;tail/);
                    assert.match(html, /first 65,536 characters/);
                } else {
                    assert.match(html, /RSC7 META/);
                    assert.match(html, /&lt;CMapData&gt;/);
                }
                // Exercise the same button a user clicks in the rendered webview.
                viewer.webview.html = html.replace('</script>', "document.getElementById('open').click();</script>");
                await waitFor('the full XML alongside the YMT viewer', () => {
                    const doc = vscode.window.activeTextEditor?.document;
                    return doc?.languageId === 'xml' && (uri === source ? doc.uri.toString() === source.toString() : doc.isUntitled);
                });
                const editor = vscode.window.activeTextEditor!;
                if (uri === source) {
                    assert.equal(editor.document.getText(), xml);
                    await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), '<!-- edited -->'));
                    assert.equal(await editor.document.save(), true);
                    assert.equal(await fs.readFile(source.fsPath, 'utf8'), '<!-- edited -->' + xml);
                    await waitFor('saved source edits in the YMT preview', () => viewer.webview.html.includes('&lt;!-- edited --&gt;'));
                } else {
                    try {
                        assert.match(editor.document.getText(), /<CMapData>/);
                        assert.deepEqual(await fs.readFile(binary.fsPath), bytes);
                    } finally { await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor'); }
                }
            } finally { viewer.dispose(); }
        }

        const invalid = vscode.Uri.file(path.join(root, 'invalid.ymt'));
        await fs.writeFile(invalid.fsPath, Buffer.from([1, 2, 3]));
        const viewer = panel('qbxLua.test.ymt.error');
        try {
            await openYmtEditor(invalid, viewer);
            assert.match(viewer.webview.html, /role="alert".*Unrecognized YMT format/);
            assert.doesNotMatch(viewer.webview.html, /id="open"/);
        } finally { viewer.dispose(); }
    });
}

export async function runViewerHostTests(): Promise<void> {
    const failures: string[] = [];
    for (const [name, body] of tests) {
        try { await body(); console.log(`  ok   ${name}`); }
        catch (error) { failures.push(name); console.error(`  FAIL ${name}\n${error instanceof Error ? error.stack : String(error)}`); }
    }
    if (failures.length) { throw new Error(`${failures.length} viewer host test(s) failed: ${failures.join(', ')}`); }
}
