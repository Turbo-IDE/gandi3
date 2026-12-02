/* Focused F08 regressions. Run: node scripts/check-project-export.mjs. No server/network/config. */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {build} from 'esbuild';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vmRequire = createRequire(path.resolve(root, '../vm/package.json'));
const VM = vmRequire('./src/virtual-machine');
const Sprite = vmRequire('./src/sprites/sprite');
const Storage = vmRequire('scratch-storage');
const JSZip = vmRequire('jszip');
const ExtendedJSON = vmRequire('@turbowarp/json');
const bundled = await build({entryPoints: [path.join(root, 'src/agent/projectExport.ts')], bundle: true,
    platform: 'node', format: 'esm', target: 'node18', write: false});
const {exportProjectSb3} = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const makeContext = () => {
    const controller = new AbortController();
    return {controller, generation: 'test-generation', signal: controller.signal,
        check() {if (controller.signal.aborted) throw Object.assign(new Error('cancelled'), {code: 'E_CANCELLED'});}};
};
const opts = (context = makeContext()) => ({context, assertBound() {}, assertCanRead() {}});
const stageJson = name => ({isStage: true, name, variables: {}, lists: {}, broadcasts: {}, blocks: {},
    comments: {}, costumes: [], sounds: [], currentCostume: 0, volume: 100, layerOrder: 0,
    tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null});
const vm = new VM();
vm.attachStorage(new Storage());
const stage = new Sprite(null, vm.runtime).createClone();
stage.isStage = true; stage.sprite.name = 'Entry';
vm.runtime.targets.push(stage); vm.editingTarget = stage;
vm.runtime.scenes.initAfterLoad();
vm.runtime.setFramerate(75); vm.runtime.setStageSize(640, 480);
const secondId = await vm.addScene('Dormant', stageJson('Dormant'));
const second = vm.runtime.scenes.get(secondId);
const dormantStage = second.targets.find(target => target.isStage);
for (const [target, prefix] of [[stage, 'entry'], [dormantStage, 'dormant']]) {
    target.codeFiles = {files: [{id: `${prefix}-main`, path: 'main', order: 0},
        {id: `${prefix}-logic`, path: 'logic', order: 1}], folders: [], assign: {}};
    for (let n = 0; n < 2; n++) {
        const id = `${prefix}-hat-${n}`;
        target.blocks.createBlock({id, opcode: 'event_whenflagclicked', next: null, parent: null,
            inputs: {}, fields: {}, shadow: false, topLevel: true, x: 20, y: 30});
        target.codeFiles.assign[id] = target.codeFiles.files[n].id;
    }
}
stage.extensionStorage['gandi3.engine'] = {scene: {lighting: {ambient: 0.25}},
    objects: {fixture: {data: {material: {emissive: true}}, items: {}}}};
const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><path d="M0 0h2v2H0z"/></svg>');
const asset = vm.runtime.storage.createAsset(vm.runtime.storage.AssetType.ImageVector, 'svg', svg, null, true);
dormantStage.sprite.costumes.push({name: 'Embedded', assetId: asset.assetId, dataFormat: 'svg',
    md5: `${asset.assetId}.svg`, asset, bitmapResolution: 1, rotationCenterX: 1, rotationCenterY: 1});
const orphanBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="3" height="3"/>');
const orphan = vm.runtime.storage.createAsset(vm.runtime.storage.AssetType.ImageVector, 'svg', orphanBytes, null, true);
await vm.runtime.library.add({name: 'Orphan', folder: 'Export', asset: orphan});
const wav = new Uint8Array(46), wavView = new DataView(wav.buffer);
const ascii = (offset, text) => {for (let n = 0; n < text.length; n++) wav[offset + n] = text.charCodeAt(n);};
ascii(0, 'RIFF'); wavView.setUint32(4, 38, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
wavView.setUint32(16, 16, true); wavView.setUint16(20, 1, true); wavView.setUint16(22, 1, true);
wavView.setUint32(24, 8000, true); wavView.setUint32(28, 16000, true);
wavView.setUint16(32, 2, true); wavView.setUint16(34, 16, true); ascii(36, 'data'); wavView.setUint32(40, 2, true);
// Existing VM audio updates may store ArrayBuffer; fingerprinting must preserve valid sound bytes.
const sound = vm.runtime.storage.createAsset(vm.runtime.storage.AssetType.Sound, 'wav', wav.buffer.slice(0), null, true);
dormantStage.sprite.sounds.push({name: 'Tone', assetId: sound.assetId, dataFormat: 'wav',
    md5: `${sound.assetId}.wav`, asset: sound, rate: 8000, sampleCount: 1});
const before = vm.toJSON();
let changed = 0; const onChanged = () => changed++;
vm.runtime.on('PROJECT_CHANGED', onChanged);
const result = await exportProjectSb3(vm, opts());
assert.equal(vm.toJSON(), before, 'no host comments, CAS or project data mutated');
assert.equal(changed, 0, 'no PROJECT_CHANGED from export');
assert.equal(result.manifest.sceneCount, 2);
assert.equal(result.manifest.pageCount, 4, 'real multi pages in entry and dormant scenes');
assert.equal(result.manifest.rigTargetCount, 1);
assert(result.manifest.extensions.includes('gandiLighting'), 'serialized rig extension, not loaded list');
assert.equal(result.manifest.opcodes.find(row => row.opcode === 'event_whenflagclicked').count, 4);
assert.equal(result.manifest.missingAssetCount, 0);
assert(result.manifest.libraryEntryCount >= 1, 'library table verified in archive');
const bytes = Buffer.from(result.content, 'base64');
assert.equal(bytes.length, result.bytes);
assert.equal(createHash('sha256').update(bytes).digest('hex'), result.sha256);
const zip = await JSZip.loadAsync(bytes);
const project = JSON.parse(await zip.file('project.json').async('string'));
const comment = Object.values(project.targets[0].comments).find(item => item.text.endsWith(' // _twconfig_'));
const settings = ExtendedJSON.parse(comment.text.split('\n').at(-1).replace(' // _twconfig_', ''));
assert.equal(settings.framerate, 75); assert.equal(settings.width, 640); assert.equal(settings.height, 480);
assert.deepEqual(await zip.file(`${asset.assetId}.svg`).async('uint8array'), svg);
assert.deepEqual(await zip.file(`${orphan.assetId}.svg`).async('uint8array'), orphanBytes);
assert.deepEqual(await zip.file(`${sound.assetId}.wav`).async('uint8array'), wav);
// Formal VM deserialization roundtrip on an inert fixture (no executable extension installation).
const safeProject = structuredClone(project); safeProject.extensions = []; safeProject.projectVersion = 3;
const copy = new VM(); copy.attachStorage(new Storage());
await copy.deserializeProject(safeProject, zip);
const roundtrip = JSON.parse(copy.toJSON());
assert.equal(roundtrip.scenes.length, 2);
assert.equal(roundtrip.targets[0].gandi.codeFiles.files.length, 2);
assert.deepEqual(roundtrip.targets[0].extensionStorage['gandi3.engine'], project.targets[0].extensionStorage['gandi3.engine']);
assert.equal(copy.runtime.frameLoop.framerate, 75);
assert.equal(copy.runtime.stageWidth, 640);
assert.equal(copy.runtime.stageHeight, 480);
await vm.unloadScene(secondId);
const unloadedExport = await exportProjectSb3(vm, opts());
assert.equal(unloadedExport.manifest.sceneCount, 2);
assert.equal(unloadedExport.manifest.pageCount, 4, 'unloaded scene pages preserved');
const unloadedZip = await JSZip.loadAsync(Buffer.from(unloadedExport.content, 'base64'));
assert.deepEqual(await unloadedZip.file(`${sound.assetId}.wav`).async('uint8array'), wav);
await assert.rejects(exportProjectSb3(vm, {...opts(), maxBytes: 1}), {code: 'E_EXPORT_SIZE'});
await assert.rejects(exportProjectSb3(vm, {...opts(), maxBytes: 999999999}), {code: 'E_EXPORT_LIMIT'});
await assert.rejects(exportProjectSb3(vm, {...opts(), assertBound() {throw Object.assign(new Error('bind'), {code: 'E_NOT_BOUND'});}}), {code: 'E_NOT_BOUND'});
await assert.rejects(exportProjectSb3(vm, {...opts(), assertCanRead() {throw Object.assign(new Error('read'), {code: 'E_PERM'});}}), {code: 'E_PERM'});
const originalSave = vm.saveProjectSb3;
const deferredSave = () => {
    let release; vm.saveProjectSb3 = function(type) {return new Promise(resolve => {release = () => resolve(originalSave.call(this, type));});};
    return () => release();
};
let release = deferredSave();
const cancel = makeContext(); const cancelled = exportProjectSb3(vm, opts(cancel));
cancel.controller.abort();
await assert.rejects(cancelled, {code: 'E_CANCELLED'}); release();
await new Promise(resolve => setImmediate(resolve));
release = deferredSave(); const resetContext = makeContext();
const reset = exportProjectSb3(vm, opts(resetContext));
vm.emit('PROJECT_LOADING'); resetContext.controller.abort();
await assert.rejects(reset, {code: 'E_STALE_EXPORT'}); release();
await new Promise(resolve => setImmediate(resolve));
release = deferredSave(); const editDuringSave = exportProjectSb3(vm, opts());
vm.runtime.emit('PROJECT_CHANGED'); release();
await assert.rejects(editDuringSave, {code: 'E_STALE_EXPORT'});
release = deferredSave(); const changedSettings = exportProjectSb3(vm, opts());
vm.runtime.setFramerate(90); release();
await assert.rejects(changedSettings, {code: 'E_STALE_EXPORT'});
vm.saveProjectSb3 = originalSave;
vm.runtime.off('PROJECT_CHANGED', onChanged);
vm.quit(); copy.quit();
console.log('F08 focused export: real scenes/pages/rig/media archive+VM roundtrip; no-host-mutation/settings/bind/perm/cap/cancel/reset passed');
