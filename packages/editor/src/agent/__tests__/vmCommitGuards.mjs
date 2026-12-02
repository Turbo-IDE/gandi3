import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const bundle = await build({stdin: {contents: `export * from './src/agent/vmProject';
    export * from './src/agent/virtualFiles'; export {encodePng} from './src/agent/pixels';`,
    resolveDir: root, loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false,
    logLevel: 'silent', alias: {'@': path.resolve(root, 'src')}, plugins: [{name: 'render-stub', setup(build) {
        build.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
    }}]});
const {vmProjectSources, createVmResource, VirtualFiles, encodePng} =
    await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const assetTypes = await build({stdin: {contents: `export {installGandiAssetTypes} from './src/vm/gandiAssets';`,
    resolveDir: root, loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false,
    logLevel: 'silent', define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'}});
const {installGandiAssetTypes} = await import(`data:text/javascript;base64,${Buffer.from(assetTypes.outputFiles[0].contents).toString('base64')}`);
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
vm.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(vm.runtime.storage);
try {
    await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
    const sprite = vm.runtime.targets.find(t => t.isOriginal && !t.isStage);
    const stage = vm.runtime.getStageForTarget(sprite);
    const files = new VirtualFiles(() => vmProjectSources(vm), (p, text, commitGuard) =>
        createVmResource(vm, p, text, undefined, undefined, {commitGuard}));
    const script = await files.write('/自动化/scripts/guardScript.js', 'const n = 1;', null);
    assert.equal(script.kind, 'script');
    assert.equal(script.rev, (await files.read(script.id)).rev, 'Script create uses VM insertion commit hook');
    const page = vmProjectSources(vm).find(f => f.id.startsWith(`blocks:${sprite.id}:`));
    const original = await files.read(page.id);
    stage.createVariable('guard-human', 'human', '', false);
    assert.notEqual((await files.read(page.id)).rev, original.rev, 'Stage dependencies invalidate a page revision');
    await assert.rejects(files.write(page.id, original.content, original.rev), {code: 'E_CONFLICT'});
    const before = await files.read(page.id);
    const snapshot = files.source(page.id).snapshot();
    await files.write(page.id, 'const aiOwned = sprite.variable("aiOwned", 1);\n' +
        'when.flagclicked(() => { data.set(aiOwned, 2); });', before.rev);
    const ai = Object.values(sprite.variables).find(v => v.name === 'aiOwned');
    assert.ok(ai);
    sprite.createVariable('later-human', 'laterHuman', '', false);
    await files.restore(page.id, snapshot, (await files.read(page.id)).rev);
    assert.ok(sprite.variables['later-human'], 'Restore must never delete an unrelated later human variable');
    assert.equal(sprite.variables[ai.id], undefined, 'Exact unreferenced AI-created variable can be cleaned up');
    await files.write(page.id, 'const aiChanged = sprite.variable("aiChanged", 1);\n' +
        'when.flagclicked(() => { data.set(aiChanged, 2); });', (await files.read(page.id)).rev);
    const changed = Object.values(sprite.variables).find(v => v.name === 'aiChanged');
    changed.value = 999;
    await files.restore(page.id, snapshot, (await files.read(page.id)).rev);
    assert.equal(sprite.variables[changed.id].value, 999, 'Human changes to an AI variable survive restore');
    const variableFile = await files.read(`variables:${sprite.id}`);
    const variableJson = JSON.parse(variableFile.content);
    variableJson['other-ai'] = {id: 'other-ai', name: 'otherAi', type: '', value: 1, isCloud: false};
    await files.write(variableFile.id, JSON.stringify(variableJson), variableFile.rev);
    await files.restore(page.id, snapshot, (await files.read(page.id)).rev);
    assert.ok(sprite.variables['other-ai'], 'Restore only cleans variables created by its own source');

    const owner = vmProjectSources(vm).find(f => f.id === `sprite:${sprite.id}`);
    const scenePrefix = owner.path.slice(0, owner.path.indexOf('/', 1));
    vm.runtime.origin = 'acceptance-origin';
    vm.runtime.extensionStorage = {human: {value: 1}};
    const createdSprite = await files.write(`${scenePrefix}/GuardActor/sprite.json`, '{"name":"GuardActor"}', null);
    assert.equal(createdSprite.kind, 'sprite', 'Real VM async sprite insertion records the whole create');
    assert.equal(vm.runtime.origin, 'acceptance-origin');
    assert.deepEqual(vm.runtime.extensionStorage, {human: {value: 1}}, 'Sprite preparation preserves global extension storage');
    const prefix = owner.path.slice(0, -'sprite.json'.length);
    const state = JSON.stringify([sprite.codeFiles, sprite.blocks._blocks, sprite.variables]);
    let events = 0;
    const onTargets = () => events++;
    vm.on('targetsUpdate', onTargets);
    await assert.rejects(files.write(`${prefix}invalid/invalid.js`, 'imaginary.block();', null), {code: 'E_DSL'});
    assert.equal(JSON.stringify([sprite.codeFiles, sprite.blocks._blocks, sprite.variables]), state,
        'Invalid page creation leaves no folders, metadata, blocks or variables');
    assert.equal(events, 0, 'Invalid page creation emits no target updates');
    vm.off('targetsUpdate', onTargets);
    const made = await files.write(`${prefix}new-page.js`, 'when.flagclicked(() => { motion.movesteps(3); });', null);
    assert.equal(made.kind, 'blocks');
    assert.match(made.content, /movesteps/);
    const coreSchema = JSON.parse(fs.readFileSync(path.resolve(root, 'src/dsl/core-schema.json'), 'utf8'));
    const schema = {...coreSchema, reviewext_ping: {shape: 'command', inputs: {}, fields: {}, parameters: []}};
    const extended = new VirtualFiles(() => vmProjectSources(vm, {schema: () => schema}), (p, text, commitGuard) =>
        createVmResource(vm, p, text, undefined, undefined, {schema: () => schema, commitGuard}));
    const extensionPage = await extended.write(`${prefix}extension-page.js`,
        'when.flagclicked(() => { reviewext.ping(); });', null);
    assert.match(extensionPage.content, /reviewext\.ping/, 'Created pages use supplied runtime schema');
    const targetBefore = await files.read(`sprite:${sprite.id}`);
    const savedTarget = sprite.id;
    const impostor = {...sprite};
    const lookup = vm.runtime.scenes.getTargetInAnyScene.bind(vm.runtime.scenes);
    vm.runtime.scenes.getTargetInAnyScene = id => id === savedTarget ? impostor : lookup(id);
    assert.throws(() => page.put('when.flagclicked(() => {});'),
        {code: 'E_CONFLICT'}, 'Old source object rejects a same-ID target replacement');
    vm.runtime.scenes.getTargetInAnyScene = lookup;
    assert.ok(targetBefore.rev);
    const svgCreated = await files.write(`${prefix}造型/guard-created.svg`,
        '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2"/></svg>', null);
    assert.equal(svgCreated.kind, 'svg', 'Real VM async costume insertion reports a create receipt');
    const vector = sprite.getCostumes().find(c => svgCreated.id.endsWith(`:${c.id}`));
    assert.ok(vector);
    const writtenVector = await files.write(svgCreated.id,
        '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="3"><rect width="3" height="3"/></svg>',
        (await files.read(svgCreated.id)).rev);
    assert.equal(writtenVector.rev, (await files.read(svgCreated.id)).rev,
        'Media receipt includes the complete state actually retained by the VM');

    const cancelError = Object.assign(new Error('cancelled operation'), {code: 'E_CANCELLED'});
    assert.throws(() => vmProjectSources(vm, {context: {assertCurrent() {throw cancelError;}}})
        .find(f => f.id === page.id).put('when.flagclicked(() => {});'), {code: 'E_CANCELLED'});

    const png = encodePng({width: 1, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255])});
    const costume = sprite.getCostumes()[0];
    Object.assign(costume, {dataFormat: 'png', bitmapResolution: 1, rotationCenterX: 0, rotationCenterY: 0,
        asset: vm.runtime.storage.createAsset(vm.runtime.storage.AssetType.ImageBitmap, 'png', png, null, true)});
    costume.assetId = costume.asset.assetId;
    let resume;
    let entered;
    const started = new Promise(resolve => entered = resolve);
    const wait = new Promise(resolve => resume = resolve);
    const codec = {audio: async () => {throw Error('unused');}, png: async () => {
        entered(); await wait;
        return {width: 1, height: 1, data: new Uint8ClampedArray([255, 0, 0, 255])};
    }};
    const media = new VirtualFiles(() => vmProjectSources(vm, {codec}));
    const pixelsId = `pixels:${sprite.id}:${costume.id}`;
    const read = media.read(pixelsId);
    await started;
    costume.rotationCenterX = 7;
    resume();
    await assert.rejects(read, {code: 'E_CONFLICT'}, 'Pixel read cannot mix old bytes and later metadata');
    const pngId = `costume:${sprite.id}:${costume.id}`;
    const pngBefore = await media.read(pngId);
    let allow = true;
    let release;
    let decoding;
    const decoded = new Promise(resolve => decoding = resolve);
    const decodeWait = new Promise(resolve => release = resolve);
    const guarded = new VirtualFiles(() => vmProjectSources(vm, {canWrite: () => allow,
        codec: {...codec, png: async () => {decoding(); await decodeWait;
            return {width: 1, height: 1, data: new Uint8ClampedArray([0, 0, 255, 255])};}}}));
    const write = guarded.write(pngId, Buffer.from(png).toString('base64'), pngBefore.rev);
    await decoded;
    const oldAsset = costume.asset;
    allow = false; release();
    await assert.rejects(write, {code: 'E_PERM'});
    assert.strictEqual(costume.asset, oldAsset, 'Permission loss during decode leaves costume unchanged');

    const writableMedia = new VirtualFiles(() => vmProjectSources(vm, {codec}));
    const pixelBefore = await writableMedia.read(pixelsId);
    const pixelWritten = await writableMedia.write(pixelsId, pixelBefore.content, pixelBefore.rev);
    assert.equal(pixelWritten.rev, (await writableMedia.read(pixelsId)).rev,
        'Headless bitmap library bookkeeping is inside the recorded commit');

    // Source-specific readonly is conjunctive with global permission, not overwritten by it.
    const colourfulCodec = {...codec, png: async () => ({width: 80, height: 1,
        data: Uint8ClampedArray.from(Array.from({length: 80}, (_, i) => [i * 5, i, 255, 255]).flat())})};
    const colourful = new VirtualFiles(() => vmProjectSources(vm, {codec: colourfulCodec, canWrite: () => true}));
    assert.equal((await colourful.read(pixelsId)).writable, false);
    console.log('VM dependency stamps, safe create/restore, media read race and permission guards passed');
} catch (error) {
    // Keep data-URL stacks out of test logs while preserving useful failure information.
    console.error(error.name, error.code, error.message);
    process.exitCode = 1;
} finally {vm.quit();}
