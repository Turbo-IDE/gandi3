/*
 * 同步引擎的无头测试：两台真 VM，各挂一个同步引擎，中间用内存里的 Y.Doc 互传更新，
 * 看各种编辑能不能收敛。跑法（在 gandi-gui-3.0 下）：
 *
 *   node src/collab/__tests__/run.mjs
 *
 * run.mjs 先用 esbuild 把 engine.ts 打成 CommonJS 放到临时目录，再跑这个文件。
 */
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const bundle = process.env.COLLAB_ENGINE_BUNDLE;
const {SyncEngine, ProjectSync, LOCAL, deriveBlocks, recordsFromVm, readBlocks, readBlock, halfAttached, between, reorder, spread, flattenPaint, unflatten, flattenScore, unflattenScore, diffFlat, fisOf} = require(bundle);
const Y = require('yjs');

const VM_ROOT = path.resolve(process.env.SCRATCH_VM_ROOT);
const makeTestVM = require(path.join(VM_ROOT, 'test/fixtures/make-test-vm.js'));
const fixture = name => fs.readFileSync(path.join(VM_ROOT, 'test/fixtures', name));

// 没有浏览器：给引擎要的几个全局
globalThis.requestAnimationFrame = fn => setTimeout(fn, 0);
globalThis.cancelAnimationFrame = id => clearTimeout(id);
globalThis.window = globalThis;

const settle = (ms = 30) => new Promise(r => setTimeout(r, ms));

/** 两个文档之间的"网络"。 */
const link = (a, b) => {
    const net = {paused: false, queue: []};
    const relay = (from, to) => from.on('update', (u, origin) => {
        if (origin === 'net') return;
        if (net.paused) net.queue.push([to, u]);
        else Y.applyUpdate(to, u, 'net');
    });
    relay(a, b);
    relay(b, a);
    net.resume = () => {
        net.paused = false;
        for (const [to, u] of net.queue.splice(0)) Y.applyUpdate(to, u, 'net');
    };
    return net;
};

const hooks = vm => ({
    busy: () => false,
    loadCostume: async (target, rec, id) => ({...rec, id, md5: rec.md5ext, asset: null, skinId: null}),
    loadSound: async (target, rec, id) => ({...rec, id, md5: rec.md5ext, asset: null}),
    createTarget: async (id, props) => {
        // 空壳角色：从 sprite3 装一个最小角色再改 id
        const sprite = {
            isStage: false, name: props.name, variables: {}, lists: {}, broadcasts: {}, blocks: {},
            comments: {}, currentCostume: 0,
            costumes: [{assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'c', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', dataFormat: 'svg', rotationCenterX: 0, rotationCenterY: 0}],
            sounds: [], volume: 100, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around'
        };
        await vm.addSprite(JSON.stringify(sprite), true);
        const t = vm.runtime.targets[vm.runtime.targets.length - 1];
        vm.runtime.changeTargetId?.(t, id);
        if (t.id !== id) {
            t.id = id;
        }
        return t;
    },
    deleteTarget: t => vm.deleteSprite(t.id, true),
    log: (...a) => console.log(...a)
});

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

const pair = async (sb3 = 'default.sb3', stageSize = null) => {
    const vmA = makeTestVM();
    const vmB = makeTestVM();
    await vmA.loadProject(fixture(sb3));
    if (stageSize) vmA.setStageSize(stageSize.width, stageSize.height);
    const docA = new Y.Doc();
    const engA = new SyncEngine(vmA, docA, hooks(vmA));
    engA.seed();
    // B 从 A 的文档起步（真实流程：服务端下发），VM 里先装同一份作品以便有舞台
    await vmB.loadProject(fixture(sb3));
    const docB = new Y.Doc();
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA), 'net');
    // B 的舞台 id 和 A 的不同（id 不持久）：按文档里的 id 改过来
    alignIds(vmB, docB);
    const engB = new SyncEngine(vmB, docB, hooks(vmB));
    if (process.env.PAIR_HOOK) (await import(new URL('file:///' + process.env.PAIR_HOOK.replace(/\\/g, '/')))).default({vmA, vmB, docA, docB});
    const net = link(docA, docB);
    await engA.start();
    await engB.start();
    await settle(50);
    return {vmA, vmB, docA, docB, engA, engB, net};
};

/** 按名字把 B 的角色 id 对齐到文档（测试替代"房间里的 VM 从文档装"）。 */
const alignIds = (vm, doc) => {
    const targets = doc.getMap('targets');
    for (const [id, y] of targets.entries()) {
        const props = y.get('props');
        const t = vm.runtime.targets.find(x => x.isOriginal && (props.isStage ? x.isStage : x.getName() === props.name));
        if (t && t.id !== id) {
            t.id = id;
        }
        // 造型 / 声音 id 也不持久：按名字对上
        if (t) {
            for (const kind of ['costumes', 'sounds']) {
                const recs = y.get(kind).toJSON();
                const list = kind === 'costumes' ? t.sprite.costumes : t.sprite.sounds;
                for (const [rid, rec] of Object.entries(recs)) {
                    const item = list.find(c => c.name === rec.name);
                    if (item) item.id = rid;
                }
            }
        }
    }
};

const snapshot = vm => {
    const out = {};
    for (const t of vm.runtime.targets.filter(x => x.isOriginal)) {
        out[t.id] = {
            name: t.getName(),
            // 按 JSON 比：VM 自己建的 mutation 对象和从文档读出来的原型不同，内容一样就算一样
            blocks: JSON.parse(JSON.stringify(recordsFromVm(t.blocks._blocks))),
            vars: Object.fromEntries(Object.entries(t.variables).map(([k, v]) => [k, [v.name, v.type]])),
            comments: Object.fromEntries(Object.entries(t.comments).map(([k, c]) => [k, c.text])),
            costumes: t.getCostumes().map(c => c.name)
        };
    }
    return out;
};

const converged = async (p, what = 'converge') => {
    for (let i = 0; i < 50; i++) {
        await settle(20);
        try {
            assert.deepEqual(snapshot(p.vmA), snapshot(p.vmB));
            return;
        } catch (e) {
            if (i === 49) {
                // 哪几项不一样（assert 的 diff 大了会被截掉，看不出是哪块积木）
                const a = snapshot(p.vmA);
                const b = snapshot(p.vmB);
                const diffs = [];
                for (const tid of new Set([...Object.keys(a), ...Object.keys(b)])) {
                    for (const part of ['name', 'blocks', 'vars', 'comments', 'costumes']) {
                        const x = a[tid]?.[part];
                        const y = b[tid]?.[part];
                        if (JSON.stringify(x) === JSON.stringify(y)) continue;
                        if (part === 'blocks' && x && y) {
                            for (const id of new Set([...Object.keys(x), ...Object.keys(y)])) {
                                if (JSON.stringify(x[id]) !== JSON.stringify(y[id])) diffs.push(`${tid}.blocks.${id}: A=${JSON.stringify(x[id])} B=${JSON.stringify(y[id])}`);
                            }
                        } else {
                            diffs.push(`${tid}.${part}: A=${JSON.stringify(x)?.slice(0, 200)} B=${JSON.stringify(y)?.slice(0, 200)}`);
                        }
                    }
                }
                throw new Error(`${what}: ${diffs.slice(0, 6).join('\n     ') || e.message.slice(0, 2000)}`);
            }
        }
    }
};

const sprite1 = vm => vm.runtime.targets.find(t => !t.isStage && t.isOriginal);

test('unloaded scene keeps its private sprite when another scene changes', async () => {
    const vm = makeTestVM();
    await vm.loadProject(fixture('default.sb3'));
    const doc = new Y.Doc();
    const engine = new SyncEngine(vm, doc, hooks(vm));
    engine.seed();
    await engine.start();
    const project = new ProjectSync(vm, doc);
    project.seed();
    project.onLocalScenesChanged = removed => engine.sceneStructureChanged(removed);
    await project.start();
    const stageJson = JSON.parse(vm.toJSON()).targets.find(target => target.isStage);
    const sceneId = await vm.addScene('Private', {...stageJson, variables: {}, lists: {}, broadcasts: {}});
    const sprite = sprite1(vm);
    vm.setSpriteScenes(sprite.id, [sceneId]);
    const entryId = vm.runtime.scenes.entryId;
    await vm.switchSceneAsync(sceneId);
    vm.setSpriteScenes(sprite.id, null);
    await vm.switchSceneAsync(entryId);
    await settle(100);
    assert.ok(doc.getMap('targets').has(sprite.id));
    assert.equal(vm.runtime.scenes.unloadScene(sceneId), true);
    assert.equal(vm.runtime.scenes.allOriginalTargets().some(target => target.id === sprite.id), false);
    engine.sceneStructureChanged();
    assert.equal(doc.getMap('targets').has(sprite.id), true, 'unloading is not a deletion');
    await vm.runtime.scenes.loadScene(sceneId);
    assert.ok(vm.runtime.scenes.getTargetInAnyScene(sprite.id), 'the private sprite survives reloading');
});

test('remote edits to an unloaded scene reconcile on reload', async () => {
    const p = await pair();
    const scenesA = p.vmA.runtime.scenes;
    const scenesB = p.vmB.runtime.scenes;
    const previousId = scenesB.scenes[0].id;
    const entryId = scenesA.scenes[0].id;
    scenesB.scenes[0].id = entryId;
    for (const key of ['entryId', 'currentId', 'editingId']) {
        if (scenesB[key] === previousId) scenesB[key] = entryId;
    }
    for (const target of scenesB.allOriginalTargets()) {
        if (target.sceneId === previousId) target.sceneId = entryId;
    }
    const projectA = new ProjectSync(p.vmA, p.docA);
    projectA.seed();
    projectA.onLocalScenesChanged = removed => p.engA.sceneStructureChanged(removed);
    projectA.onSceneVarsApplied = () => {
        p.engA.syncUnloadedSceneVars();
        p.engA.resyncTargets();
    };
    const projectB = new ProjectSync(p.vmB, p.docB);
    projectB.onSceneWillCreate = id => p.engB.beginRemoteScene(id);
    projectB.onSceneCreateFailed = id => p.engB.cancelRemoteScene(id);
    projectB.onSceneCreated = () => p.engB.resyncTargets();
    await projectA.start();
    await projectB.start();
    const stageJson = JSON.parse(p.vmA.toJSON()).targets.find(target => target.isStage);
    const sceneId = await p.vmA.addScene('Dormant remote', {...stageJson, variables: {}, lists: {}, broadcasts: {}});
    for (let attempt = 0; attempt < 40 && !scenesB.get(sceneId); attempt++) await settle(25);
    assert.ok(scenesB.get(sceneId));
    const privateId = await p.vmA.copySpriteToScene(sprite1(p.vmA).id, sceneId);
    for (let attempt = 0; attempt < 40 && !p.engB.targetById(privateId); attempt++) await settle(25);
    assert.ok(p.engB.targetById(privateId));
    assert.equal(scenesA.unloadScene(sceneId), true);
    const remote = p.engB.targetById(privateId);
    await p.vmB.switchSceneAsync(sceneId);
    const remoteStageForVars = scenesB.stageOfScene(scenesB.get(sceneId));
    remoteStageForVars.createVariable('offscreen-var', 'offscreen', '');
    p.vmB.setVariableScope('offscreen-var', 'scene');
    remoteStageForVars.variables['offscreen-var'].value = 73;
    p.engB.markLocal(remoteStageForVars.id, ['variables', 'values']);
    await p.vmB.switchSceneAsync(entryId);
    for (let attempt = 0; attempt < 40 &&
        (!p.docA.getMap('scenes').get('_sceneVars')?.includes('offscreen-var') ||
            p.docA.getMap('targets').get(remoteStageForVars.id)?.get('variables')?.get('offscreen-var')?.value !== 73);
        attempt++) await settle(25);
    assert.equal(p.docA.getMap('targets').get(remoteStageForVars.id).get('variables').get('offscreen-var').value, 73);
    for (let attempt = 0; attempt < 40 && !scenesA.sceneVarIds.has('offscreen-var'); attempt++) await settle(25);
    assert.ok(scenesA.sceneVarIds.has('offscreen-var'), 'remote scene scope applies before local scene reload');
    p.docB.getMap('monitors').set('offscreen-var', {
        spriteName: null, targetId: remoteStageForVars.id, opcode: 'data_variable',
        params: {VARIABLE: 'offscreen'}, mode: 'default', visible: true,
        x: 42, y: 57, width: 0, height: 0
    });
    remote.blocks.createBlock({
        id: 'dormant-remote-block', opcode: 'event_whenflagclicked', inputs: {}, fields: {},
        next: null, parent: null, topLevel: true, shadow: false, x: 12, y: 18
    });
    remote.codeFiles = {
        files: [{id: 'main-file', path: 'Main', order: 0}, {id: 'remote-file', path: 'Scripts/Remote', order: 1}],
        folders: ['Scripts'], assign: {'dormant-remote-block': 'remote-file'}
    };
    remote.extensionStorage = {'gandi3.engine': {objects: [{id: 'remote-object'}]}};
    p.engB.markLocal(privateId, ['blocks', 'codeFiles', 'ext']);
    for (let attempt = 0; attempt < 40 &&
        !p.docA.getMap('targets').get(privateId)?.get('blocks').has('dormant-remote-block'); attempt++) await settle(25);
    assert.ok(p.docA.getMap('targets').get(privateId).get('blocks').has('dormant-remote-block'));
    await scenesB.loadScene(sceneId);
    const addedId = await p.vmB.copySpriteToScene(sprite1(p.vmB).id, sceneId);
    for (let attempt = 0; attempt < 40 && !p.docA.getMap('targets').has(addedId); attempt++) await settle(25);
    assert.ok(p.docA.getMap('targets').has(addedId), 'remote addition reached the document');
    assert.equal(p.engA.targetById(addedId), null, 'remote addition waits for its unloaded scene');
    await scenesA.loadScene(sceneId);
    for (let attempt = 0; attempt < 40 && !p.vmA.runtime.getMonitorState().get('offscreen-var'); attempt++) await settle(25);
    assert.ok(p.vmA.runtime.getMonitorState().get('offscreen-var'),
        'loading without a prior save restores a remote monitor in the unloaded scene');
    assert.equal(scenesA.stageOfScene(scenesA.get(sceneId)).variables['offscreen-var']?.value, 73);
    assert.equal(scenesA.unloadScene(sceneId), true);
    const exportedWhileUnloaded = JSON.parse(p.vmA.toJSON()).scenes.find(scene => scene.id === sceneId);
    assert.ok(exportedWhileUnloaded.targets.some(target => target.blocks?.['dormant-remote-block']),
        'saving an unloaded scene includes remote block edits');
    const exportedPrivate = exportedWhileUnloaded.targets.find(target => target.id === privateId);
    assert.equal(exportedPrivate.gandi.codeFiles.assign['dormant-remote-block'], 'remote-file');
    assert.deepEqual(exportedPrivate.extensionStorage['gandi3.engine'].objects, [{id: 'remote-object'}]);
    assert.equal(exportedWhileUnloaded.targets.length, 3, 'saving an unloaded scene includes remote sprites');
    const exportedStage = exportedWhileUnloaded.targets.find(target => target.isStage);
    assert.deepEqual(exportedStage.variables['offscreen-var'], ['offscreen', 73],
        'new private variables in an unloaded scene retain their values');
    assert.equal(exportedWhileUnloaded.monitors?.find(monitor => monitor.id === 'offscreen-var')?.x, 42,
        'a remote monitor added while the scene is unloaded is saved with that scene');
    const addedInExport = exportedWhileUnloaded.targets.find(target => target.id === addedId);
    assert.ok(addedInExport?.costumes?.length, 'a new remote sprite retains its costumes in the export');
    const exportedProject = await p.vmA.saveProjectSb3('arraybuffer');
    const reopened = makeTestVM();
    await reopened.loadProject(exportedProject);
    const reopenedScene = reopened.runtime.scenes.get(sceneId);
    assert.equal(reopenedScene?.targetIds?.length ?? reopenedScene?.targets?.length, 3,
        'the exported collaboration reopens with the full unloaded scene');
    await reopened.runtime.scenes.loadScene(sceneId);
    const reloadedStage = reopened.runtime.scenes.stageOfScene(reopened.runtime.scenes.get(sceneId));
    assert.equal(reloadedStage.variables['offscreen-var']?.value, 73,
        'reloading the exported scene restores the remote private variable');
    assert.ok(reopened.runtime.getMonitorState().get('offscreen-var'),
        `reloading the exported scene restores its remote monitor: state=${reopenedScene.state} ` +
        `scope=${reopened.runtime.scenes.sceneVarIds.has('offscreen-var')} ` +
        `snapshot=${reopenedScene.json?.slice(0, 80)} monitors=${JSON.stringify([...reopened.runtime.getMonitorState().keys()])}`);
    assert.ok(reopened.runtime.scenes.getTargetInAnyScene(privateId)?.blocks.getBlock('dormant-remote-block'));
    const reopenedPrivate = reopened.runtime.scenes.getTargetInAnyScene(privateId);
    assert.equal(reopenedPrivate.codeFiles.assign['dormant-remote-block'], 'remote-file');
    assert.equal(reopenedPrivate.blocks.getBlock('dormant-remote-block').x, 12);
    assert.deepEqual(reopenedPrivate.extensionStorage['gandi3.engine'].objects, [{id: 'remote-object'}]);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>');
    const remoteAsset = p.vmA.runtime.storage.createAsset(p.vmA.runtime.storage.AssetType.ImageVector, 'svg', svg, null, true);
    const remoteMd5ext = `${remoteAsset.assetId}.svg`;
    const remoteCostume = {
        name: 'remote-only', fi: 'zz', assetId: remoteAsset.assetId, md5ext: remoteMd5ext,
        dataFormat: 'svg', rotationCenterX: 4, rotationCenterY: 4
    };
    p.engA.hooks.loadCostume = async (_target, rec, id) => ({...rec, id, asset: remoteAsset});
    p.docB.getMap('targets').get(privateId).get('costumes').set('remote-only-costume', remoteCostume);
    for (let attempt = 0; attempt < 40 &&
        !p.docA.getMap('targets').get(privateId).get('costumes').has('remote-only-costume'); attempt++) await settle(25);
    assert.throws(() => p.vmA.saveProjectSb3DontZip(), /Missing collaborative assets/,
        'synchronous export cannot silently omit remote media that has not been pinned');
    const loadCostume = p.engA.hooks.loadCostume;
    const snapshotBeforeFailure = scenesA.get(sceneId).json;
    p.engA.hooks.loadCostume = async () => null;
    await assert.rejects(scenesA.loadScene(sceneId), /Missing collaborative asset/,
        'the scene stays unloaded when remote media cannot be fetched');
    assert.equal(scenesA.get(sceneId).state, 'unloaded');
    assert.equal(scenesA.get(sceneId).json, snapshotBeforeFailure);
    p.engA.hooks.loadCostume = loadCostume;
    const withRemoteMedia = await p.vmA.saveProjectSb3('arraybuffer');
    const JSZip = require(path.join(VM_ROOT, 'node_modules/jszip'));
    const archive = await JSZip.loadAsync(withRemoteMedia);
    assert.ok(archive.file(remoteMd5ext), 'a remote costume in an unloaded scene is bundled with its bytes');
    const mediaReopened = makeTestVM();
    await mediaReopened.loadProject(withRemoteMedia);
    assert.ok(JSON.parse(mediaReopened.toJSON()).scenes.find(scene => scene.id === sceneId)
        .targets.find(target => target.id === privateId).costumes.some(costume => costume.md5ext === remoteMd5ext));
    await scenesA.loadScene(sceneId);
    assert.ok(scenesA.sceneVarIds.has('offscreen-var'), 'scene variable scope reaches the unloaded peer');
    assert.equal(p.docA.getMap('targets').get(remoteStageForVars.id)?.get('variables')?.get('offscreen-var')?.value, 73,
        'remote scene variable remains in the document while the scene is loading');
    for (let attempt = 0; attempt < 40 &&
        !p.engA.targetById(privateId)?.blocks.getBlock('dormant-remote-block'); attempt++) await settle(25);
    assert.ok(p.engA.targetById(privateId)?.blocks.getBlock('dormant-remote-block'), 'remote edit survived reload');
    for (let attempt = 0; attempt < 40 &&
        scenesA.stageOfScene(scenesA.get(sceneId)).variables['offscreen-var']?.value !== 73; attempt++) await settle(25);
    assert.equal(scenesA.stageOfScene(scenesA.get(sceneId)).variables['offscreen-var']?.value, 73,
        'reloading the local unloaded scene restores its private variable');
    for (let attempt = 0; attempt < 40 && !p.engA.targetById(addedId); attempt++) await settle(25);
    assert.equal(p.engA.targetById(addedId)?.sceneId, sceneId, 'remote addition joined its scene on reload');
    assert.equal(scenesA.unloadScene(sceneId), true);
    assert.equal(p.docA.getMap('targets').get(remoteStageForVars.id)?.get('variables')?.get('offscreen-var')?.value, 73,
        'unloading the local scene must not erase a remote private variable');
    p.vmB.moveSpriteToScene(addedId, entryId);
    for (let attempt = 0; attempt < 40 &&
        p.docA.getMap('targets').get(addedId)?.get('props')?.scene !== entryId; attempt++) await settle(25);
    assert.equal(p.docA.getMap('targets').get(addedId)?.get('props')?.scene, entryId);
    p.vmB.deleteSprite(privateId, true);
    p.engB.sceneStructureChanged();
    for (let attempt = 0; attempt < 40 && p.docA.getMap('targets').has(privateId); attempt++) await settle(25);
    assert.equal(p.docA.getMap('targets').has(privateId), false, 'remote deletion reached the document');
    await scenesA.loadScene(sceneId);
    for (let attempt = 0; attempt < 40 && p.engA.targetById(privateId); attempt++) await settle(25);
    assert.equal(p.engA.targetById(privateId), null, 'remote deletion survived reload');
    assert.equal(p.engA.allTargets().filter(target => target.id === addedId).length, 1,
        'remote move from an unloaded scene has no duplicate after reload');
    assert.equal(p.engA.targetById(addedId)?.sceneId, entryId);
    assert.equal(scenesA.unloadScene(sceneId), true);
    const remoteStage = scenesB.stageOfScene(scenesB.get(sceneId));
    remoteStage.blocks.createBlock({
        id: 'saved-after-leaving', opcode: 'event_whenflagclicked', inputs: {}, fields: {},
        next: null, parent: null, topLevel: true, shadow: false, x: 2, y: 4
    });
    p.engB.markLocal(remoteStage.id, ['blocks']);
    for (let attempt = 0; attempt < 40 &&
        !p.docA.getMap('targets').get(remoteStage.id)?.get('blocks').has('saved-after-leaving'); attempt++) await settle(25);
    p.engA.stop();
    const afterLeaving = JSON.parse(p.vmA.toJSON()).scenes.find(scene => scene.id === sceneId);
    assert.ok(afterLeaving.targets.some(target => target.blocks['saved-after-leaving']),
        'leaving collaboration retains remote edits in the unloaded scene snapshot');
    assert.ok(afterLeaving.monitors.some(monitor => monitor.id === 'offscreen-var'),
        'leaving collaboration retains remote monitors in the unloaded scene snapshot');
    assert.deepEqual(afterLeaving.targets.find(target => target.isStage).variables['offscreen-var'], ['offscreen', 73],
        'the private variable must remain in the offline snapshot');
    const localFile = await p.vmA.saveProjectSb3('arraybuffer');
    const localReopened = makeTestVM();
    await localReopened.loadProject(localFile);
    assert.ok(JSON.parse(localReopened.toJSON()).scenes.find(scene => scene.id === sceneId)
        .targets.some(target => target.blocks['saved-after-leaving']));
    assert.deepEqual(JSON.parse(localReopened.toJSON()).scenes.find(scene => scene.id === sceneId)
        .targets.find(target => target.isStage).variables['offscreen-var'], ['offscreen', 73],
    'the private variable must survive local SB3 reopening');
    await localReopened.runtime.scenes.loadScene(sceneId);
    assert.ok(localReopened.runtime.getMonitorState().get('offscreen-var'));
});

/** 测试存储里没有文本文件的资源类型，编辑器里是 installGandiAssetTypes 补的。 */
const withTextTypes = vm => {
    const AT = vm.runtime.storage.AssetType;
    for (const type of [
        {contentType: 'text/x-python', name: 'Python', runtimeFormat: 'py', immutable: false},
        {contentType: 'application/json', name: 'Json', runtimeFormat: 'json', immutable: false},
        {contentType: 'text/plain', name: 'GLSL', runtimeFormat: 'glsl', immutable: false}
    ]) {
        if (!AT[type.name]) AT[type.name] = type;
    }
    return AT;
};

test('code files: places sync -- a file in a sprite folder lands in the same place on the other VM', async () => {
    const p = await pair();
    const AT = withTextTypes(p.vmA);
    withTextTypes(p.vmB);
    // 测试存储没有资源服务：B 要装文件时从 A 的存储里取字节（真实流程是资源服务器），
    // 并给 loadGandiAsset 要的默认资源 id 一个值。
    p.vmB.runtime.storage.defaultAssetId = p.vmB.runtime.storage.defaultAssetId || {};
    p.vmA.runtime.storage.defaultAssetId = p.vmA.runtime.storage.defaultAssetId || {};
    p.vmB.runtime.gandi.supportedAssetTypes = [AT.Python, AT.Json, AT.GLSL];
    const originalLoad = p.vmB.runtime.storage.load.bind(p.vmB.runtime.storage);
    p.vmB.runtime.storage.load = (assetType, md5, ext) => {
        // 只接管文本文件；造型、声音照旧走原来的路，不然别的资源会被我截走。
        if (![AT.Python, AT.Json, AT.GLSL].includes(assetType)) return originalLoad(assetType, md5, ext);
        const found = p.vmA.runtime.gandi.assets.find(a => a.assetId === md5);
        return Promise.resolve(found ? found.asset : null);
    };
    const projectA = new ProjectSync(p.vmA, p.docA);
    projectA.seed();
    const projectB = new ProjectSync(p.vmB, p.docB);
    // B 看得见的那个角色 id：和 A 对齐（pair 已按名字对过）
    await projectA.start();
    await projectB.start();
    const owner = sprite1(p.vmA).id;
    // 文件内容要两边都拿得到：测试里没有资源服务，B 的 whenAssetReady 缺省直接放行，
    // 字节由 loadGandiAsset 从存储里取，取不到就是空壳，位置照样要对。
    p.vmA.createGandiAssetFile('ai', AT.Python, 'print(1)', {owner, folder: '武器/近战'});
    const rootFile = p.vmA.createGandiAssetFile('config', AT.Json, '{}');
    for (let i = 0; i < 60 && !p.vmB.runtime.gandi.assets.some(a => a.name === 'ai'); i++) await settle(25);
    const ai = p.vmB.runtime.gandi.assets.find(a => a.name === 'ai');
    assert.ok(ai, 'file arrived on B');
    const places = p.docA.getMap('gandi').get('places');
    assert.deepEqual(places.toJSON()[p.vmA.runtime.gandi.assets.find(a => a.name === 'ai').id], {owner, folder: '武器/近战'});
    assert.ok(!(rootFile.id in places.toJSON()), 'root files are not in the places table');
    for (let i = 0; i < 40 && ai.owner !== owner; i++) await settle(25);
    assert.equal(ai.owner, owner, 'owner arrives');
    assert.equal(ai.folder, '武器/近战', 'folder arrives');
    // 挪到根目录：位置表里的记录没了，B 跟着回到根目录
    p.vmA.moveGandiAssetById(p.vmA.runtime.gandi.assets.find(a => a.name === 'ai').id, {});
    for (let i = 0; i < 60 && ai.owner; i++) await settle(25);
    assert.equal(ai.owner || '', '', 'moved back to root on B');
    assert.equal(ai.folder || '', '');
});

test('code files: two people create the same name at one place -- both are kept, the later id is renamed', async () => {
    const p = await pair();
    const AT = withTextTypes(p.vmA);
    withTextTypes(p.vmB);
    p.vmA.runtime.storage.defaultAssetId = p.vmA.runtime.storage.defaultAssetId || {};
    p.vmB.runtime.storage.defaultAssetId = p.vmB.runtime.storage.defaultAssetId || {};
    p.vmA.runtime.gandi.supportedAssetTypes = [AT.Python, AT.Json, AT.GLSL];
    p.vmB.runtime.gandi.supportedAssetTypes = [AT.Python, AT.Json, AT.GLSL];
    const both = (assetType, md5) => {
        const found = [p.vmA, p.vmB].flatMap(v => v.runtime.gandi.assets).find(a => a.assetId === md5);
        return Promise.resolve(found ? found.asset : null);
    };
    const origA = p.vmA.runtime.storage.load.bind(p.vmA.runtime.storage);
    const origB = p.vmB.runtime.storage.load.bind(p.vmB.runtime.storage);
    for (const [vm, orig] of [[p.vmA, origA], [p.vmB, origB]]) {
        vm.runtime.storage.load = (assetType, md5, ext) =>
            ([AT.Python, AT.Json, AT.GLSL].includes(assetType) ? both(assetType, md5) : orig(assetType, md5, ext));
    }
    const projectA = new ProjectSync(p.vmA, p.docA);
    projectA.seed();
    const projectB = new ProjectSync(p.vmB, p.docB);
    await projectA.start();
    await projectB.start();
    // 两边都认得的角色：pair 按名字把 B 的角色 id 对齐到了文档，舞台不在此列。
    // 两个 VM 各自装的作品，舞台 id 不一样；让 B 的舞台用 A 的 id（真实流程里角色 id 来自文档，天然一致）。
    const owner = p.vmA.runtime.targets.find(t => t.isStage).id;
    p.vmB.runtime.targets.find(t => t.isStage).id = owner;
    assert.ok(p.vmB.runtime.getTargetById(owner), 'B knows the owner');
    // 网络断开时两边各建一个同名文件，再接上
    p.net.paused = true;
    p.vmA.createGandiAssetFile('data', AT.Json, '{"from":"A"}', {owner, folder: 'f'});
    p.vmB.createGandiAssetFile('data', AT.Json, '{"from":"B"}', {owner, folder: 'f'});
    await settle(60);
    p.net.resume();
    // 看「实际所在位置」：owner 找不到角色时 placeOf 会把它当根目录，那样就是真的出了问题。
    const names = vm => vm.runtime.gandi.assets
        .filter(a => vm.runtime.gandi.placeOf(a).folder === 'f').map(a => a.name).sort();
    for (let i = 0; i < 80 && !(names(p.vmA).length === 2 && names(p.vmB).length === 2); i++) await settle(25);
    assert.equal(names(p.vmA).length, 2, 'both files kept on A');
    assert.equal(names(p.vmB).length, 2, 'both files kept on B');
    await settle(200);
    assert.deepEqual(names(p.vmA), ['data', 'data 2'], 'one keeps its name, the other gets a number (A)');
    assert.deepEqual(names(p.vmB), ['data', 'data 2'], 'same result on B');
});

test('scenes: second VM receives new scenes, shared sprite membership and variable scope', async () => {
    const p = await pair();
    const scenesA = p.vmA.runtime.scenes;
    const scenesB = p.vmB.runtime.scenes;
    const originalId = scenesB.scenes[0].id;
    const entryId = scenesA.scenes[0].id;
    scenesB.scenes[0].id = entryId;
    for (const key of ['entryId', 'currentId', 'editingId']) {
        if (scenesB[key] === originalId) scenesB[key] = entryId;
    }
    for (const target of scenesB.allOriginalTargets()) {
        if (target.sceneId === originalId) target.sceneId = entryId;
    }
    const projectA = new ProjectSync(p.vmA, p.docA);
    projectA.seed();
    projectA.onLocalScenesChanged = removedSceneIds => p.engA.sceneStructureChanged(removedSceneIds);
    projectA.onSceneVarsApplied = () => p.engA.resyncTargets();
    const projectB = new ProjectSync(p.vmB, p.docB);
    projectB.onSceneWillCreate = id => p.engB.beginRemoteScene(id);
    projectB.onSceneCreateFailed = id => p.engB.cancelRemoteScene(id);
    projectB.onSceneCreated = () => p.engB.resyncTargets();
    await projectA.start();
    await projectB.start();
    const partialScenes = [];
    p.docA.getMap('scenes').observe(event => {
        for (const id of event.keysChanged) {
            if (id.startsWith('_') || !event.target.has(id)) continue;
            const stage = [...p.docA.getMap('targets')].find(([, target]) =>
                target.get('props')?.isStage && target.get('props')?.scene === id);
            if (!stage || !event.transaction.changed.get(p.docA.getMap('targets'))?.has(stage[0])) {
                partialScenes.push(id);
            }
        }
    });
    const stageJson = JSON.parse(p.vmA.toJSON()).targets.find(target => target.isStage);
    const sceneId = await p.vmA.addScene('Second', {...stageJson, variables: {}, lists: {}, broadcasts: {}});
    for (let attempt = 0; attempt < 40 && !p.docA.getMap('scenes').has(sceneId); attempt++) await settle(25);
    assert.ok(p.docA.getMap('scenes').has(sceneId));
    assert.deepEqual(partialScenes, [], 'a new scene and its stage appear in the same document transaction');
    for (let i = 0; i < 40 && !scenesB.get(sceneId); i++) await settle(25);
    assert.ok(scenesB.get(sceneId), 'new scene exists on B');
    p.vmA.renameScene(sceneId, 'Renamed second');
    p.vmA.reorderScene(sceneId, 0);
    p.vmA.setEntryScene(sceneId);
    for (let i = 0; i < 40 && (scenesB.get(sceneId)?.name !== 'Renamed second' ||
        scenesB.scenes[0]?.id !== sceneId || scenesB.entryId !== sceneId); i++) await settle(25);
    assert.equal(scenesB.get(sceneId).name, 'Renamed second');
    assert.equal(scenesB.scenes[0].id, sceneId);
    assert.equal(scenesB.entryId, sceneId);
    p.vmA.setEntryScene(entryId);
    const sourceStage = scenesA.stageOfScene(scenesA.get(sceneId));
    sourceStage.blocks.createBlock({
        id: 'scene-copy-source', opcode: 'event_whenflagclicked', inputs: {}, fields: {},
        next: null, parent: null, topLevel: true, shadow: false, x: 40, y: 40
    });
    p.engA.markLocal(sourceStage.id, ['blocks']);
    for (let attempt = 0; attempt < 40 &&
        !scenesB.stageOfScene(scenesB.get(sceneId))?.blocks.getBlock('scene-copy-source'); attempt++) await settle(25);
    assert.ok(scenesB.stageOfScene(scenesB.get(sceneId)).blocks.getBlock('scene-copy-source'));
    const copyId = await p.vmA.duplicateScene(sceneId);
    for (let i = 0; i < 40 && !scenesB.get(copyId); i++) await settle(25);
    assert.ok(scenesB.get(copyId), 'copied scene exists on B');
    const copiedStage = scenesA.stageOfScene(scenesA.get(copyId));
    for (let attempt = 0; attempt < 40 &&
        scenesB.stageOfScene(scenesB.get(copyId))?.id !== copiedStage.id; attempt++) await settle(25);
    const remoteCopiedStage = scenesB.stageOfScene(scenesB.get(copyId));
    assert.equal(remoteCopiedStage?.id, copiedStage.id);
    for (let attempt = 0; attempt < 40 &&
        !Object.values(remoteCopiedStage.blocks._blocks).some(block => block.opcode === 'event_whenflagclicked');
    attempt++) await settle(25);
    assert.ok(Object.values(remoteCopiedStage.blocks._blocks).some(block => block.opcode === 'event_whenflagclicked'),
        'copied scene stage retains its blocks on B');
    const partialRemovals = [];
    p.docA.getMap('scenes').observe(event => {
        if (event.keysChanged.has(copyId) && !event.target.has(copyId) &&
            !event.transaction.changed.get(p.docA.getMap('targets'))?.has(copiedStage.id)) {
            partialRemovals.push({scene: copyId, origin: event.transaction.origin,
                stageInDocument: p.docA.getMap('targets').has(copiedStage.id),
                stageInVm: scenesA.allOriginalTargets().some(target => target.id === copiedStage.id),
                baseScenes: projectA.base.get('scenes'), baseTargets: p.engA.getBase('__list', 'ids'),
                tombstones: [...projectA.scenesDeletedDuringApply], known: [...projectA.knownLocalSceneIds],
                remoteScenes: scenesB.scenes.map(scene => scene.id), remoteBase: projectB.base.get('scenes'),
                remoteTargetBase: p.engB.getBase('__list', 'ids')});
        }
    });
    p.vmA.deleteScene(copyId);
    for (let attempt = 0; attempt < 40 && p.docA.getMap('scenes').has(copyId); attempt++) await settle(25);
    assert.equal(partialRemovals.length, 0, `scene removal and stage removal share one transaction: ${JSON.stringify(partialRemovals)}`);
    for (let i = 0; i < 40 && scenesB.get(copyId); i++) await settle(25);
    assert.equal(scenesB.get(copyId), null);
    for (let attempt = 0; attempt < 40 && p.docB.getMap('targets').has(copiedStage.id); attempt++) await settle(25);
    assert.equal(p.docB.getMap('targets').has(copiedStage.id), false, 'deleted scene stage leaves the document');
    assert.ok(sprite1(p.vmA), `original sprite after deleting copy: ${JSON.stringify({
        current: scenesA.currentId, editing: scenesA.editingId,
        scenes: scenesA.scenes.map(scene => [scene.id, scene.state, scene.targets?.map(target => target.id)]),
        active: p.vmA.runtime.targets.map(target => [target.id, target.isStage]),
        originals: scenesA.allOriginalTargets().map(target => [target.id, target.sceneId, target.isStage]),
        document: [...p.docA.getMap('targets').keys()]
    })}`);
    p.vmA.setSpriteScenes(sprite1(p.vmA).id, '*');
    for (let i = 0; i < 40 && scenesB.getSpriteScenes(sprite1(p.vmA).id) !== '*'; i++) await settle(25);
    assert.equal(scenesB.getSpriteScenes(sprite1(p.vmA).id), '*');
    p.vmA.setSpriteScenes(sprite1(p.vmA).id, [entryId, sceneId]);
    for (let i = 0; i < 40 && JSON.stringify(scenesB.getSpriteScenes(sprite1(p.vmA).id)) !==
        JSON.stringify([entryId, sceneId]); i++) await settle(25);
    assert.deepEqual(scenesB.getSpriteScenes(sprite1(p.vmA).id), [entryId, sceneId]);
    const variableId = 'scene-sync-test';
    p.vmA.runtime.getTargetForStage().createVariable(variableId, 'scene sync', '');
    p.vmA.setVariableScope(variableId, 'scene');
    for (let i = 0; i < 40 && !scenesB.sceneVarIds.has(variableId); i++) await settle(25);
    assert.ok(scenesB.sceneVarIds.has(variableId), 'variable scope exists on B');
    await settle(100);
    const stageId = scenesA.stageOfScene(scenesA.get(sceneId)).id;
    for (let i = 0; i < 40 && scenesB.stageOfScene(scenesB.get(sceneId))?.id !== stageId; i++) await settle(25);
    assert.equal(scenesB.stageOfScene(scenesB.get(sceneId)).id, stageId,
        `doc stages=${JSON.stringify([...p.docA.getMap('targets')].filter(([, target]) => target.get('props')?.isStage)
            .map(([id, target]) => [id, target.get('props')?.scene]))}`);
    assert.equal(scenesA.unloadScene(sceneId), true);
    const remoteStage = p.docB.getMap('targets').get(stageId);
    assert.ok(remoteStage);
    p.docB.transact(() => remoteStage.get('variables').set('late-scene-variable', {
        name: 'late scene variable', type: '', value: 7
    }), LOCAL);
    await settle(100);
    assert.equal(scenesA.getTargetInAnyScene(stageId), null, 'unloaded target cannot receive updates yet');
    await scenesA.loadScene(sceneId);
    await settle(100);
    p.docB.getMap('scenes').set('_sceneVars', [variableId, 'late-scene-variable']);
    for (let i = 0; i < 40 && !scenesA.stageOfScene(scenesA.get(sceneId))?.variables['late-scene-variable']; i++) {
        await settle(25);
    }
    const reloaded = scenesA.stageOfScene(scenesA.get(sceneId));
    assert.equal(reloaded.variables['late-scene-variable']?.value, 7,
        `stage=${reloaded.id} expected=${stageId}, doc=${JSON.stringify(remoteStage.get('variables').toJSON())}, state=${scenesA.get(sceneId).state}, target=${p.engA.targetById(stageId)?.id}, dirty=${p.engA.remoteDirty.size}, list=${p.engA.remoteTargetsChanged}, applying=${p.engA.applying}, flushing=${p.engA.flushing}, scope=${JSON.stringify([...scenesA.sceneVarIds])}, docScope=${JSON.stringify(p.docA.getMap('scenes').get('_sceneVars'))}, own=${JSON.stringify([...Object.getOwnPropertyNames(reloaded.variables)])}, shape=${JSON.stringify(scenesA._sceneVarShapes.get('late-scene-variable'))}`);
    const vmC = makeTestVM();
    await vmC.loadProject(fixture('default.sb3'));
    const docC = new Y.Doc();
    Y.applyUpdate(docC, Y.encodeStateAsUpdate(p.docA), 'net');
    const scenesC = vmC.runtime.scenes;
    const oldId = scenesC.scenes[0].id;
    scenesC.scenes[0].id = entryId;
    for (const key of ['entryId', 'currentId', 'editingId']) {
        if (scenesC[key] === oldId) scenesC[key] = entryId;
    }
    for (const target of scenesC.allOriginalTargets()) {
        if (target.sceneId === oldId) target.sceneId = entryId;
    }
    for (const [id, target] of docC.getMap('targets')) {
        const props = target.get('props');
        const match = props.isStage ? scenesC.stageOfScene(scenesC.get(entryId)) :
            scenesC.allOriginalTargets().find(item => !item.isStage && item.getName() === props.name);
        if (match && (!props.isStage || props.scene === entryId)) match.id = id;
    }
    const projectC = new ProjectSync(vmC, docC);
    await projectC.start();
    const engC = new SyncEngine(vmC, docC, hooks(vmC));
    await engC.start();
    assert.equal(scenesC.get(sceneId)?.name, 'Renamed second');
    const joinedStage = scenesC.stageOfScene(scenesC.get(sceneId));
    assert.equal(joinedStage?.id, stageId, 'joining a multi-scene room adopts the document stage ID');
    assert.equal(joinedStage.variables['late-scene-variable']?.value, 7,
        'joining a multi-scene room restores its private stage variable');
    assert.deepEqual(scenesC.getSpriteScenes(sprite1(p.vmA).id), [entryId, sceneId]);
    assert.ok(scenesC.sceneVarIds.has('late-scene-variable'));
    engC.stop();
    projectC.stop();
    projectA.stop();
    projectB.stop();
    p.engA.stop();
    p.engB.stop();
});

test('scene membership edited during remote application reaches the document', async () => {
    const peers = await pair();
    const vm = peers.vmA;
    const stageJson = JSON.parse(vm.toJSON()).targets.find(target => target.isStage);
    await vm.addScene('Membership overlap', {...stageJson, variables: {}, lists: {}, broadcasts: {}});
    await settle(100);
    const sprite = sprite1(vm);
    let entered;
    let resume;
    const started = new Promise(resolve => { entered = resolve; });
    const paused = new Promise(resolve => { resume = resolve; });
    const original = peers.engA.applyTargetList.bind(peers.engA);
    peers.engA.applyTargetList = async (...args) => {
        entered();
        await paused;
        return original(...args);
    };
    peers.engA.remoteTargetsChanged = true;
    peers.engA.schedule();
    await Promise.race([started, settle(2000).then(() => { throw new Error('remote apply did not start'); })]);
    assert.equal(vm.setSpriteScenes(sprite.id, '*'), true);
    resume();
    for (let attempt = 0; attempt < 40 &&
        peers.docA.getMap('targets').get(sprite.id)?.get('props')?.scene !== '*'; attempt++) await settle(25);
    assert.equal(peers.docA.getMap('targets').get(sprite.id)?.get('props')?.scene, '*');
    assert.equal(peers.docB.getMap('targets').get(sprite.id)?.get('props')?.scene, '*');
    assert.equal(vm.runtime.scenes.getSpriteScenes(sprite.id), '*');

    peers.engA.hooks.canEditSceneMembership = () => false;
    peers.engA.hooks.canEditSpriteProps = () => true;
    let enteredMove;
    let resumeMove;
    const moveStarted = new Promise(resolve => { enteredMove = resolve; });
    const movePaused = new Promise(resolve => { resumeMove = resolve; });
    peers.engA.applyTargetList = async (...args) => {
        enteredMove();
        await movePaused;
        return original(...args);
    };
    peers.engA.remoteTargetsChanged = true;
    peers.engA.schedule();
    await Promise.race([moveStarted, settle(2000).then(() => { throw new Error('remote apply did not restart'); })]);
    assert.equal(vm.moveSpriteToScene(sprite.id, vm.runtime.scenes.scenes[1].id), sprite.id);
    resumeMove();
    const movedSceneId = vm.runtime.scenes.scenes[1].id;
    for (let attempt = 0; attempt < 40 &&
        peers.docA.getMap('targets').get(sprite.id)?.get('props')?.scene !== movedSceneId; attempt++) await settle(25);
    assert.equal(peers.docA.getMap('targets').get(sprite.id)?.get('props')?.scene, movedSceneId);
    assert.equal(peers.docB.getMap('targets').get(sprite.id)?.get('props')?.scene, movedSceneId);
    assert.equal(vm.runtime.scenes.getSpriteScenes(sprite.id), null);
    peers.engA.applyTargetList = original;
});

test('remote target ordering preserves a local stage until the scene is collected', async () => {
    const peers = await pair();
    const vm = peers.vmA;
    const stageJson = JSON.parse(vm.toJSON()).targets.find(target => target.isStage);
    const sceneId = await vm.addScene('Pending stage', {...stageJson, variables: {}, lists: {}, broadcasts: {}});
    vm.switchScene(sceneId);
    const stage = vm.runtime.scenes.stageOfScene(vm.runtime.scenes.get(sceneId));
    assert.ok(stage);
    assert.equal(peers.docA.getMap('targets').has(stage.id), false);
    await peers.engA.applyTargetList(new Map(), false);
    assert.ok(vm.runtime.targets.includes(stage), 'target ordering must not remove a local stage');
    assert.ok(peers.engA.allTargets().includes(stage));
    peers.engA.stop();
    peers.engB.stop();
});

test('copying a sprite to a dormant scene during remote application is not discarded', async () => {
    const peers = await pair();
    const stageJson = JSON.parse(peers.vmA.toJSON()).targets.find(target => target.isStage);
    const sceneId = await peers.vmA.addScene('Copy overlap', {...stageJson, variables: {}, lists: {}, broadcasts: {}});
    await settle(100);
    let entered;
    let resume;
    const started = new Promise(resolve => { entered = resolve; });
    const paused = new Promise(resolve => { resume = resolve; });
    const original = peers.engA.applyTargetList.bind(peers.engA);
    peers.engA.applyTargetList = async (...args) => {
        entered();
        await paused;
        return original(...args);
    };
    peers.engA.remoteTargetsChanged = true;
    peers.engA.schedule();
    await Promise.race([started, settle(2000).then(() => { throw new Error('remote apply did not start'); })]);
    const copiedId = await peers.vmA.copySpriteToScene(sprite1(peers.vmA).id, sceneId);
    assert.equal(peers.engA.targetById(copiedId)?.sceneId, sceneId);
    resume();
    for (let attempt = 0; attempt < 40 && !peers.docA.getMap('targets').has(copiedId); attempt++) await settle(25);
    assert.equal(peers.docA.getMap('targets').get(copiedId)?.get('props')?.scene, sceneId);
    assert.ok(peers.engA.targetById(copiedId));
    peers.engA.stop();
    peers.engB.stop();
});

test('unplug then delete in one flush removes the block from the document', async () => {
    // 右键删除中间一块：Blockly 先拔下来（move，VM 发 update）再删（delete），两条挨着到，一次收集。
    // 拔下来那一刻记下的记录不能在收集时把这块积木写回文档。
    const p = await pair();
    const t = sprite1(p.vmA);
    createScript(p.vmA, t,
        '<block type="event_whenflagclicked" id="hat1" x="10" y="20"><next><block type="motion_movesteps" id="mv1"><value name="STEPS"><shadow type="math_number" id="n1"><field name="NUM">10</field></shadow></value><next><block type="looks_hide" id="h1"></block></next></block></next></block>');
    await converged(p);
    t.blocks.blocklyListen({type: 'move', blockId: 'h1', oldParentId: 'mv1', newParentId: 'hat1', newInputName: undefined}, 'default', t);
    t.blocks.blocklyListen({type: 'move', blockId: 'mv1', oldParentId: 'hat1', newCoordinate: {x: 300, y: 300}}, 'default', t);
    t.blocks.blocklyListen({type: 'delete', blockId: 'mv1', oldXml: {}}, 'default', t);
    await converged(p, 'unplug + delete');
    const records = p.docA.getMap('targets').get(t.id).get('blocks');
    assert.equal(records.has('mv1'), false, 'deleted block stays out of the document');
    assert.equal(records.has('n1'), false, 'its shadow too');
    const tb = p.vmB.runtime.getTargetById(t.id);
    for (const blocks of [t.blocks, tb.blocks]) {
        assert.equal(blocks.getBlock('mv1'), undefined);
        assert.equal(blocks.getBlock('hat1').next, 'h1');
    }
});

test('self-check corrections are reported, not just applied', async () => {
    const peers = await pair();
    const reports = [];
    peers.engA.hooks.onDrift = r => reports.push(r);
    const t = sprite1(peers.vmA);
    // 一块不经过任何事件、文档里没有的积木：只有自检看得见
    t.blocks._blocks.stray = {id: 'stray', opcode: 'motion_movesteps', next: null, parent: null, inputs: {}, fields: {},
        shadow: false, topLevel: true, x: 0, y: 0};
    peers.engA.schedule();
    for (let i = 0; i < 60 && !reports.length; i++) await settle(25);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].kind, 'drift');
    assert.equal(reports[0].target, t.getName());
    assert.deepEqual(reports[0].counts, {onlyLocal: 1, onlyDoc: 0, differ: 0});
    assert.deepEqual(reports[0].onlyLocal[0], {id: 'stray', op: 'motion_movesteps', p: null, s: null});
    assert.equal('stray' in t.blocks._blocks, false, 'corrected from the document');
    peers.engA.stop();
    peers.engB.stop();
});

test('adding a sprite during remote application is not discarded', async () => {
    const peers = await pair();
    let entered;
    let resume;
    const started = new Promise(resolve => { entered = resolve; });
    const paused = new Promise(resolve => { resume = resolve; });
    const original = peers.engA.applyTargetList.bind(peers.engA);
    peers.engA.applyTargetList = async (...args) => {
        entered();
        await paused;
        return original(...args);
    };
    peers.engA.remoteTargetsChanged = true;
    peers.engA.schedule();
    await Promise.race([started, settle(2000).then(() => { throw new Error('remote apply did not start'); })]);
    const spriteJson = JSON.parse(peers.vmA.toJSON()).targets.find(target => !target.isStage);
    delete spriteJson.id;
    spriteJson.name = 'Added during remote apply';
    await peers.vmA.addSprite(JSON.stringify(spriteJson), true);
    const added = peers.engA.allTargets().find(target => target.getName() === spriteJson.name);
    assert.ok(added);
    resume();
    for (let attempt = 0; attempt < 40 && !peers.docA.getMap('targets').has(added.id); attempt++) await settle(25);
    assert.ok(peers.docA.getMap('targets').has(added.id));
    assert.ok(peers.engA.targetById(added.id));
    peers.engA.stop();
    peers.engB.stop();
});

test('deleting a sprite during remote application reaches the document', async () => {
    const peers = await pair();
    const spriteId = sprite1(peers.vmA).id;
    let entered;
    let resume;
    const started = new Promise(resolve => { entered = resolve; });
    const paused = new Promise(resolve => { resume = resolve; });
    const original = peers.engA.applyTargetList.bind(peers.engA);
    peers.engA.applyTargetList = async (...args) => {
        entered();
        await paused;
        return original(...args);
    };
    peers.engA.remoteTargetsChanged = true;
    peers.engA.schedule();
    await Promise.race([started, settle(2000).then(() => { throw new Error('remote apply did not start'); })]);
    peers.vmA.deleteSprite(spriteId);
    assert.equal(peers.engA.targetById(spriteId), null);
    resume();
    for (let attempt = 0; attempt < 40 && peers.docA.getMap('targets').has(spriteId); attempt++) await settle(25);
    assert.equal(peers.docA.getMap('targets').has(spriteId), false);
    assert.equal(peers.docB.getMap('targets').has(spriteId), false);
    assert.equal(peers.engA.targetById(spriteId), null);
    peers.engA.stop();
    peers.engB.stop();
});

test('scenes: simultaneous additions keep both scenes on both VMs', async () => {
    const peers = await pair();
    const scenesA = peers.vmA.runtime.scenes;
    const scenesB = peers.vmB.runtime.scenes;
    const originalId = scenesB.scenes[0].id;
    const entryId = scenesA.scenes[0].id;
    scenesB.scenes[0].id = entryId;
    for (const key of ['entryId', 'currentId', 'editingId']) {
        if (scenesB[key] === originalId) scenesB[key] = entryId;
    }
    for (const target of scenesB.allOriginalTargets()) {
        if (target.sceneId === originalId) target.sceneId = entryId;
    }
    let busyA = false;
    const projectA = new ProjectSync(peers.vmA, peers.docA, {busy: () => busyA});
    projectA.seed();
    const projectB = new ProjectSync(peers.vmB, peers.docB);
    for (const [project, engine] of [[projectA, peers.engA], [projectB, peers.engB]]) {
        project.onSceneWillCreate = id => engine.beginRemoteScene(id);
        project.onSceneCreateFailed = id => engine.cancelRemoteScene(id);
        project.onSceneCreated = () => engine.resyncTargets();
        project.onSceneVarsApplied = () => engine.resyncTargets();
        project.onLocalScenesChanged = removedSceneIds => engine.sceneStructureChanged(removedSceneIds);
    }
    await projectA.start();
    await projectB.start();
    peers.net.paused = true;
    const stageA = JSON.parse(peers.vmA.toJSON()).targets.find(target => target.isStage);
    const stageB = JSON.parse(peers.vmB.toJSON()).targets.find(target => target.isStage);
    const [aliceScene, bobScene] = await Promise.all([
        peers.vmA.addScene('Alice scene', {...stageA, variables: {}, lists: {}, broadcasts: {}}),
        peers.vmB.addScene('Bob scene', {...stageB, variables: {}, lists: {}, broadcasts: {}})
    ]);
    const transitions = [];
    const tracked = new Set([entryId, aliceScene, bobScene]);
    const beforeResume = {
        localA: scenesA.scenes.map(scene => scene.id), localB: scenesB.scenes.map(scene => scene.id),
        docA: [...peers.docA.getMap('scenes').keys()], docB: [...peers.docB.getMap('scenes').keys()]
    };
    for (const [side, doc] of [['A', peers.docA], ['B', peers.docB]]) {
        doc.getMap('scenes').observe(event => {
            for (const id of tracked) {
                if (event.keysChanged.has(id)) transitions.push([side, id, event.target.has(id), event.transaction.origin,
                    side === 'A' ? scenesA.scenes.map(scene => scene.id) : scenesB.scenes.map(scene => scene.id)]);
            }
        });
    }
    peers.net.resume();
    const expected = [entryId, aliceScene, bobScene].sort();
    for (let attempt = 0; attempt < 60; attempt++) {
        const actualA = scenesA.scenes.map(scene => scene.id).sort();
        const actualB = scenesB.scenes.map(scene => scene.id).sort();
        if (JSON.stringify(actualA) === JSON.stringify(expected) &&
            JSON.stringify(actualB) === JSON.stringify(expected)) break;
        await settle(25);
    }
    const observedA = scenesA.scenes.map(scene => scene.id).sort();
    const observedB = scenesB.scenes.map(scene => scene.id).sort();
    assert.equal(JSON.stringify(observedA), JSON.stringify(expected),
        `Alice scenes=${JSON.stringify(observedA)} expected=${JSON.stringify(expected)} docA=${JSON.stringify([...peers.docA.getMap('scenes').keys()])} docB=${JSON.stringify([...peers.docB.getMap('scenes').keys()])} Bob=${JSON.stringify(observedB)} beforeResume=${JSON.stringify(beforeResume)} transitions=${JSON.stringify(transitions)} pendingA=${JSON.stringify([...projectA.pendingLocalScenes])} pendingB=${JSON.stringify([...projectB.pendingLocalScenes])} baseA=${JSON.stringify(projectA.base.get('scenes'))} baseB=${JSON.stringify(projectB.base.get('scenes'))}`);
    assert.deepEqual(observedB, expected, 'Bob keeps both scenes');
    for (const sceneId of [aliceScene, bobScene]) {
        const documentStageId = () => [...peers.docA.getMap('targets')].find(([, target]) =>
            target.get('props')?.isStage && target.get('props')?.scene === sceneId)?.[0];
        for (let attempt = 0; attempt < 60; attempt++) {
            const stageId = documentStageId();
            if (stageId && scenesA.stageOfScene(scenesA.get(sceneId))?.id === stageId &&
                scenesB.stageOfScene(scenesB.get(sceneId))?.id === stageId &&
                peers.docB.getMap('targets').has(stageId)) break;
            await settle(25);
        }
        const stageId = documentStageId();
        assert.ok(stageId, `missing document stage for ${sceneId}`);
        assert.equal(scenesA.stageOfScene(scenesA.get(sceneId))?.id, stageId, 'Alice adopts document stage ID');
        assert.equal(scenesB.stageOfScene(scenesB.get(sceneId))?.id, stageId, 'Bob adopts document stage ID');
        assert.ok(peers.docB.getMap('targets').has(stageId));
    }
    busyA = true;
    const stageForAlice = JSON.parse(peers.vmA.toJSON()).targets.find(target => target.isStage);
    const stageForBob = JSON.parse(peers.vmB.toJSON()).targets.find(target => target.isStage);
    const [heldScene, remoteScene] = await Promise.all([
        peers.vmA.addScene('Held local scene', {...stageForAlice, variables: {}, lists: {}, broadcasts: {}}),
        peers.vmB.addScene('While Alice is busy', {...stageForBob, variables: {}, lists: {}, broadcasts: {}})
    ]);
    tracked.add(heldScene);
    tracked.add(remoteScene);
    await settle(200);
    assert.ok(scenesA.get(heldScene), 'busy Alice retains her uncollected scene');
    assert.equal(scenesA.get(remoteScene), null, 'remote scene waits until Alice is no longer busy');
    busyA = false;
    const finalExpected = [...expected, heldScene, remoteScene].sort();
    for (let attempt = 0; attempt < 80; attempt++) {
        if (JSON.stringify(scenesA.scenes.map(scene => scene.id).sort()) === JSON.stringify(finalExpected) &&
            JSON.stringify(scenesB.scenes.map(scene => scene.id).sort()) === JSON.stringify(finalExpected)) break;
        await settle(25);
    }
    assert.equal(JSON.stringify(scenesA.scenes.map(scene => scene.id).sort()), JSON.stringify(finalExpected),
        `busy scenes lost: A=${JSON.stringify(scenesA.scenes.map(scene => scene.id))} B=${JSON.stringify(scenesB.scenes.map(scene => scene.id))} docA=${JSON.stringify([...peers.docA.getMap('scenes').keys()])} docB=${JSON.stringify([...peers.docB.getMap('scenes').keys()])} transitions=${JSON.stringify(transitions)} pendingA=${JSON.stringify([...projectA.pendingLocalScenes])} pendingB=${JSON.stringify([...projectB.pendingLocalScenes])} baseA=${JSON.stringify(projectA.base.get('scenes'))} baseB=${JSON.stringify(projectB.base.get('scenes'))}`);
    assert.deepEqual(scenesB.scenes.map(scene => scene.id).sort(), finalExpected);
    projectA.stop();
    projectB.stop();
    peers.engA.stop();
    peers.engB.stop();
});

test('scene structure and scope edits during remote creation converge', async () => {
    const peers = await pair();
    const scenesA = peers.vmA.runtime.scenes;
    const scenesB = peers.vmB.runtime.scenes;
    const originalId = scenesB.scenes[0].id;
    const entryId = scenesA.scenes[0].id;
    scenesB.scenes[0].id = entryId;
    for (const key of ['entryId', 'currentId', 'editingId']) {
        if (scenesB[key] === originalId) scenesB[key] = entryId;
    }
    for (const target of scenesB.allOriginalTargets()) {
        if (target.sceneId === originalId) target.sceneId = entryId;
    }
    const projectA = new ProjectSync(peers.vmA, peers.docA);
    projectA.seed();
    const projectB = new ProjectSync(peers.vmB, peers.docB);
    for (const [project, engine] of [[projectA, peers.engA], [projectB, peers.engB]]) {
        project.onSceneWillCreate = id => engine.beginRemoteScene(id);
        project.onSceneCreateFailed = id => engine.cancelRemoteScene(id);
        project.onSceneCreated = () => engine.resyncTargets();
        project.onLocalScenesChanged = removedSceneIds => engine.sceneStructureChanged(removedSceneIds);
    }
    await projectA.start();
    await projectB.start();
    const stage = JSON.parse(peers.vmA.toJSON()).targets.find(target => target.isStage);
    const doomedId = await peers.vmA.addScene('Delete during apply', {...stage, variables: {}, lists: {}, broadcasts: {}});
    for (let attempt = 0; attempt < 40 && !scenesB.get(doomedId); attempt++) await settle(25);
    assert.ok(scenesB.get(doomedId));
    const transitions = [];
    const nameTransitions = [];
    for (const [side, doc] of [['A', peers.docA], ['B', peers.docB]]) {
        doc.getMap('scenes').observe(event => {
            if (event.keysChanged.has(doomedId)) transitions.push([side, doc.getMap('scenes').has(doomedId),
                event.transaction.origin, Date.now()]);
            if (event.keysChanged.has(entryId)) nameTransitions.push([side,
                doc.getMap('scenes').get(entryId)?.name, event.transaction.origin, Date.now()]);
        });
    }
    let entered;
    let resume;
    const started = new Promise(resolve => { entered = resolve; });
    const paused = new Promise(resolve => { resume = resolve; });
    const originalAdd = scenesA.add.bind(scenesA);
    scenesA.add = async (...args) => {
        if (args[3]?.id) {
            entered();
            await paused;
        }
        return originalAdd(...args);
    };
    try {
        const incomingId = await peers.vmB.addScene('Incoming while deleting', {...stage, variables: {}, lists: {}, broadcasts: {}});
        await Promise.race([started, settle(2000).then(() => { throw new Error('remote scene apply did not start'); })]);
        const knownBeforeDelete = [...projectA.knownLocalSceneIds];
        assert.equal(peers.vmA.deleteScene(doomedId), true);
        const copiedId = await peers.vmA.duplicateScene(entryId);
        const copiedInitialDocument = peers.docA.getMap('scenes').has(copiedId);
        const copiedTransitions = [];
        for (const [side, doc] of [['A', peers.docA], ['B', peers.docB]]) {
            doc.getMap('scenes').observe(event => {
                if (event.keysChanged.has(copiedId)) copiedTransitions.push([side, doc.getMap('scenes').has(copiedId),
                    event.transaction.origin, Date.now()]);
            });
        }
        assert.ok(scenesA.get(copiedId), 'local copy survives while the remote scene is pending');
        assert.equal(peers.vmA.renameScene(entryId, 'Renamed during apply'), true);
        assert.equal(peers.vmA.setEntryScene(copiedId), true);
        assert.equal(peers.vmA.reorderScene(copiedId, 0), true);
        scenesA.stageOfScene(scenesA.get(entryId)).createVariable('overlap-scope', 'overlap scope', '');
        assert.equal(peers.vmA.setVariableScope('overlap-scope', 'scene'), true);
        resume();
        for (let attempt = 0; attempt < 160 && (peers.docA.getMap('scenes').has(doomedId) ||
            !!scenesB.get(doomedId) || !scenesA.get(incomingId) ||
            !scenesB.get(copiedId) || !peers.docA.getMap('scenes').has(copiedId) ||
            scenesB.get(entryId)?.name !== 'Renamed during apply' || scenesB.entryId !== copiedId ||
            scenesB.scenes[0]?.id !== copiedId || !scenesB.sceneVarIds.has('overlap-scope')); attempt++) await settle(25);
        assert.equal(peers.docA.getMap('scenes').has(doomedId), false, `local deletion reaches the document: ${JSON.stringify({
            local: scenesA.scenes.map(scene => scene.id), remote: scenesB.scenes.map(scene => scene.id),
            docA: [...peers.docA.getMap('scenes').keys()], docB: [...peers.docB.getMap('scenes').keys()],
            base: projectA.base.get('scenes'), dirty: [...projectA.dirty], pending: [...projectA.remote],
            applying: projectA.applying, flushing: projectA.flushing, transitions,
            tombstones: [...projectA.scenesDeletedDuringApply], seen: [...projectA.knownLocalSceneIds], knownBeforeDelete
        })}`);
        assert.equal(!!scenesB.get(doomedId), false, 'the other collaborator removes the scene');
        assert.ok(scenesA.get(incomingId), 'remote scene still arrives');
        assert.equal(peers.docA.getMap('scenes').has(copiedId), true, `local copy reaches the document: ${JSON.stringify({
            local: scenesA.scenes.map(scene => scene.id), remote: scenesB.scenes.map(scene => scene.id),
            docA: [...peers.docA.getMap('scenes').keys()], docB: [...peers.docB.getMap('scenes').keys()],
            base: projectA.base.get('scenes'), dirty: [...projectA.dirty], pending: [...projectA.remote],
            applying: projectA.applying, flushing: projectA.flushing,
            pendingLocal: [...projectA.pendingLocalScenes], copiedInitialDocument, copiedTransitions
        })}`);
        assert.equal(!!scenesB.get(copiedId), true, 'the other collaborator receives the copy');
        assert.equal(scenesA.get(entryId)?.name, 'Renamed during apply', `local rename survives remote creation: ${JSON.stringify({
            local: scenesA.scenes.map(scene => [scene.id, scene.name]),
            remote: scenesB.scenes.map(scene => [scene.id, scene.name]),
            docA: peers.docA.getMap('scenes').get(entryId), docB: peers.docB.getMap('scenes').get(entryId),
            base: projectA.base.get('scenes'), dirty: [...projectA.dirty], pending: [...projectA.remote],
            applying: projectA.applying, flushing: projectA.flushing,
            pendingNames: [...projectA.sceneNamesDuringApply], nameTransitions
        })}`);
        assert.equal(scenesB.get(entryId)?.name, 'Renamed during apply', 'remote collaborator receives the rename');
        assert.equal(scenesA.entryId, copiedId, 'local entry survives remote creation');
        assert.equal(scenesB.entryId, copiedId, 'remote collaborator receives the entry change');
        assert.equal(scenesA.scenes[0]?.id, copiedId, 'local reorder survives remote creation');
        assert.equal(scenesB.scenes[0]?.id, copiedId, 'remote collaborator receives the reorder');
        assert.equal(scenesA.sceneVarIds.has('overlap-scope'), true, 'local scope survives remote creation');
        assert.equal(scenesB.sceneVarIds.has('overlap-scope'), true, 'remote collaborator receives the scope');
    } finally {
        resume();
        scenesA.add = originalAdd;
        projectA.stop();
        projectB.stop();
        peers.engA.stop();
        peers.engB.stop();
    }
});

test('scenes: concurrent identical names converge by scene ID', async () => {
    const peers = await pair();
    const sceneManagerA = peers.vmA.runtime.scenes;
    const sceneManagerB = peers.vmB.runtime.scenes;
    const previousId = sceneManagerB.scenes[0].id;
    const entryId = sceneManagerA.scenes[0].id;
    sceneManagerB.scenes[0].id = entryId;
    for (const key of ['entryId', 'currentId', 'editingId']) {
        if (sceneManagerB[key] === previousId) sceneManagerB[key] = entryId;
    }
    for (const target of sceneManagerB.allOriginalTargets()) {
        if (target.sceneId === previousId) target.sceneId = entryId;
    }
    const projects = [
        new ProjectSync(peers.vmA, peers.docA),
        new ProjectSync(peers.vmB, peers.docB)
    ];
    for (const [index, project] of projects.entries()) {
        const engine = index === 0 ? peers.engA : peers.engB;
        project.onSceneWillCreate = id => engine.beginRemoteScene(id);
        project.onSceneCreateFailed = id => engine.cancelRemoteScene(id);
        project.onSceneCreated = () => engine.resyncTargets();
        project.onLocalScenesChanged = removedSceneIds => engine.sceneStructureChanged(removedSceneIds);
    }
    projects[0].seed();
    await Promise.all(projects.map(project => project.start()));
    peers.net.paused = true;
    const stages = [peers.vmA, peers.vmB].map(vm => JSON.parse(vm.toJSON()).targets.find(target => target.isStage));
    const [aliceId, bobId] = await Promise.all([
        peers.vmA.addScene('Same name', {...stages[0], variables: {}, lists: {}, broadcasts: {}}),
        peers.vmB.addScene('Same name', {...stages[1], variables: {}, lists: {}, broadcasts: {}})
    ]);
    await settle(100);
    peers.net.resume();
    for (let attempt = 0; attempt < 80; attempt++) {
        const namesA = [aliceId, bobId].map(id => sceneManagerA.get(id)?.name);
        const namesB = [aliceId, bobId].map(id => sceneManagerB.get(id)?.name);
        if (namesA.every(Boolean) && JSON.stringify(namesA) === JSON.stringify(namesB) &&
            new Set(namesA).size === 2) break;
        await settle(25);
    }
    const namesA = [aliceId, bobId].map(id => sceneManagerA.get(id)?.name);
    const namesB = [aliceId, bobId].map(id => sceneManagerB.get(id)?.name);
    assert.deepEqual(namesA, namesB, 'a scene name must identify the same scene for both collaborators');
    assert.equal(new Set(namesA).size, 2, 'scene names stay unique');
    peers.net.paused = true;
    peers.vmA.renameScene(aliceId, 'Renamed together');
    peers.vmB.renameScene(bobId, 'Renamed together');
    await settle(100);
    peers.net.resume();
    for (let attempt = 0; attempt < 80; attempt++) {
        const namesA = [aliceId, bobId].map(id => sceneManagerA.get(id)?.name);
        const namesB = [aliceId, bobId].map(id => sceneManagerB.get(id)?.name);
        if (JSON.stringify(namesA) === JSON.stringify(namesB) && new Set(namesA).size === 2 &&
            namesA.some(name => name === 'Renamed together')) break;
        await settle(25);
    }
    assert.deepEqual([aliceId, bobId].map(id => sceneManagerA.get(id)?.name),
        [aliceId, bobId].map(id => sceneManagerB.get(id)?.name), 'concurrent rename resolves by ID');
    assert.equal(new Set([aliceId, bobId].map(id => sceneManagerA.get(id)?.name)).size, 2);
    const winner = [aliceId, bobId].find(id => sceneManagerA.get(id).name === 'Renamed together');
    const survivor = [aliceId, bobId].find(id => id !== winner);
    peers.vmA.deleteScene(winner);
    for (let attempt = 0; attempt < 80 &&
        (sceneManagerA.get(survivor)?.name !== peers.docA.getMap('scenes').get(survivor)?.name ||
            sceneManagerB.get(survivor)?.name !== peers.docB.getMap('scenes').get(survivor)?.name);
    attempt++) await settle(25);
    const persistedName = peers.docA.getMap('scenes').get(survivor)?.name;
    assert.ok(persistedName);
    assert.equal(sceneManagerA.get(survivor)?.name, persistedName);
    assert.equal(sceneManagerB.get(survivor)?.name, persistedName,
        'both collaborators follow the surviving scene name stored in the document');
    projects.forEach(project => project.stop());
    peers.engA.stop();
    peers.engB.stop();
});

/** 走 VM 的正常入口（和 Blockly 发来的事件一样）建一串积木。 */
const createScript = (vm, target, xml) => {
    vm.setEditingTarget(target.id);
    target.blocks.blocklyListen({type: 'create', blockId: 'x', xml: {outerHTML: xml}}, 'default', target);
};

test('fractional order', () => {
    const a = between(null, null);
    const b = between(a, null);
    const c = between(a, b);
    assert.ok(a < c && c < b);
    const s = spread(50);
    for (let i = 1; i < s.length; i++) assert.ok(s[i - 1] < s[i]);
    const cur = {a: s[0], b: s[1], c: s[2], d: s[3]};
    const moved = reorder(['a', 'd', 'b', 'c'], cur);
    assert.deepEqual(Object.keys(moved), ['d']);
    const next = {...cur, ...moved};
    const order = ['a', 'b', 'c', 'd'].sort((x, y) => (next[x] < next[y] ? -1 : 1));
    assert.deepEqual(order, ['a', 'd', 'b', 'c']);
});

test('derive: concurrent inserts into the same next slot keep both', () => {
    const recs = {
        h: {op: 'event_whenflagclicked', p: null, s: null, x: 0, y: 0},
        a: {op: 'motion_movesteps', p: 'h', s: 'next'},
        b: {op: 'looks_say', p: 'h', s: 'next'}
    };
    const out = deriveBlocks(recs);
    assert.equal(out.h.next, 'a');
    assert.equal(out.a.next, 'b');
    assert.equal(out.b.parent, 'a');
    assert.equal(Object.values(out).filter(b => b.topLevel).length, 1);
});

test('records: a shadow covered by a reporter keeps its slot (VM shape: shadow.parent is null)', () => {
    // VM 里的样子：STEPS 口里接着 rep，被盖住的 shadow cmdN 还在 inputs.STEPS.shadow 上，
    // 但 cmdN.parent 是 null（VM 在接上 rep 时把被盖住的 shadow 的 parent 清掉了）
    const vm = {
        cmd: {id: 'cmd', opcode: 'motion_movesteps', inputs: {STEPS: {name: 'STEPS', block: 'rep', shadow: 'cmdN'}}, fields: {},
            next: null, topLevel: true, parent: null, shadow: false, x: 0, y: 0},
        rep: {id: 'rep', opcode: 'motion_xposition', inputs: {}, fields: {}, next: null, topLevel: false, parent: 'cmd', shadow: false},
        cmdN: {id: 'cmdN', opcode: 'math_number', inputs: {}, fields: {NUM: {name: 'NUM', value: '10'}}, next: null,
            topLevel: false, parent: null, shadow: true}
    };
    const recs = recordsFromVm(vm);
    assert.equal(recs.cmdN.p, 'cmd', 'covered shadow must stay attached to its block');
    assert.equal(recs.cmdN.s, 'STEPS');
    const out = deriveBlocks(recs);
    assert.equal(out.cmd.inputs.STEPS.block, 'rep');
    assert.equal(out.cmd.inputs.STEPS.shadow, 'cmdN');
    // 派生出来和 VM 自己的样子一致：被盖住的 shadow 的 parent 是 null，而且不是顶层
    assert.equal(out.cmdN.parent, null);
    assert.equal(out.cmdN.topLevel, false);
    // 往返一次不产生差别（否则同步引擎会来回改）
    assert.deepEqual(recordsFromVm(out), recs);
    assert.equal(halfAttached(out), false, 'covered shadows are valid, not detached blocks');
    // 拖走 rep：派生出来 STEPS 回到 shadow
    delete recs.rep;
    const back = deriveBlocks(recs);
    assert.equal(back.cmd.inputs.STEPS.block, 'cmdN');
    assert.equal(back.cmd.inputs.STEPS.shadow, 'cmdN');
});
test('derive: stacking under a cap block (forever) never produces an impossible next', () => {
    // 两个人同时往 hat 下面接：一串以"重复执行"结尾，另一块排在它后面 —— 不能接在重复执行下面
    const recs = {
        hat: {op: 'event_whenflagclicked', p: null, s: null, x: 0, y: 0},
        loop: {op: 'control_forever', p: 'hat', s: 'next', o: 'a'},
        late: {op: 'looks_hide', p: 'hat', s: 'next', o: 'b'},
        under: {op: 'looks_show', p: 'loop', s: 'next'}
    };
    const out = deriveBlocks(recs);
    assert.equal(out.loop.next, null);
    assert.equal(out.late.topLevel, true);
    assert.equal(out.under.topLevel, true);
    assert.equal(out.hat.next, 'loop');
});
test('derive: cycle is broken deterministically', () => {
    const recs = {
        a: {op: 'x', p: 'b', s: 'next'},
        b: {op: 'y', p: 'a', s: 'next'}
    };
    const out = deriveBlocks(recs);
    assert.equal(out.a.topLevel, true);
    assert.equal(out.a.next, 'b');
    assert.equal(out.b.parent, 'a');
});

test('derive: orphan becomes top-level near its old script', () => {
    const recs = {
        h: {op: 'h', p: null, s: null, x: 100, y: 200},
        c: {op: 'c', p: 'gone', s: 'next'}
    };
    const out = deriveBlocks(recs);
    assert.equal(out.c.topLevel, true);
    assert.ok(Number.isFinite(out.c.x));
});

test('derive: two real blocks in one input -> one stays, one goes top-level', () => {
    const recs = {
        s: {op: 'looks_say', p: null, s: null, x: 0, y: 0},
        sh: {op: 'text', p: 's', s: 'MESSAGE', sh: 1, f: {TEXT: ['hi']}},
        r1: {op: 'operator_join', p: 's', s: 'MESSAGE'},
        r2: {op: 'operator_add', p: 's', s: 'MESSAGE'}
    };
    const out = deriveBlocks(recs);
    assert.deepEqual(out.s.inputs.MESSAGE, {name: 'MESSAGE', block: 'r1', shadow: 'sh'});
    assert.equal(out.r2.topLevel, true);
});
test('covered shadow remains well-formed through a same-slot reporter collision', () => {
    const recs = {
        s: {op: 'looks_say', p: null, s: null, x: 100, y: 200},
        sh: {op: 'text', p: 's', s: 'MESSAGE', sh: 1, f: {TEXT: ['hi']}},
        a: {op: 'operator_join', p: 's', s: 'MESSAGE'},
        a1: {op: 'text', p: 'a', s: 'STRING1', sh: 1, f: {TEXT: ['one']}},
        b: {op: 'operator_join', p: 's', s: 'MESSAGE'},
        b1: {op: 'text', p: 'b', s: 'STRING1', sh: 1, f: {TEXT: ['two']}}
    };
    const out = deriveBlocks(recs);
    assert.equal(out.s.inputs.MESSAGE.block, 'a');
    assert.equal(out.b.topLevel, true);
    assert.equal(out.b.inputs.STRING1.block, 'b1');
    assert.equal(halfAttached(out), false);
    assert.deepEqual(recordsFromVm(out).b1.p, 'b');
});
test('half-attached detection handles a long stack and rejects a broken link', () => {
    const records = {root: {op: 'event_whenflagclicked', p: null, s: null, x: 0, y: 0}};
    for (let index = 0; index < 1000; index++) {
        records[`block${index}`] = {op: 'motion_movesteps', p: index ? `block${index - 1}` : 'root', s: 'next'};
    }
    const blocks = deriveBlocks(records);
    assert.equal(halfAttached(blocks), false);
    blocks.root.next = 'block999';
    assert.equal(halfAttached(blocks), true);
});

test('round trip: VM blocks -> records -> VM blocks is identity for a real project', async () => {
    const vm = makeTestVM();
    await vm.loadProject(fixture('tw-conditional.sb3'));
    for (const t of vm.runtime.targets.filter(x => x.isOriginal)) {
        const recs = recordsFromVm(t.blocks._blocks);
        const back = deriveBlocks(recs);
        assert.deepEqual(recordsFromVm(back), recs, t.getName());
    }
});

test('seed + second VM converges', async () => {
    const p = await pair();
    await converged(p);
});

test('initial asset progress counts loaded, already present and skipped records', async () => {
    const vm = makeTestVM();
    await vm.loadProject(fixture('default.sb3'));
    const doc = new Y.Doc();
    new SyncEngine(vm, doc, hooks(vm)).seed();
    const total = [...doc.getMap('targets').values()].reduce((count, y) =>
        count + y.get('costumes').size + y.get('sounds').size, 0);
    const steps = [];
    const engine = new SyncEngine(vm, doc, {...hooks(vm),
        loadCostume: async () => null,
        loadSound: async () => null,
        onLoadProgress: (loaded, count) => steps.push([loaded, count])});
    await engine.applyAll();
    assert.ok(total > 0);
    assert.deepEqual(steps[0], [0, total]);
    assert.deepEqual(steps.at(-1), [total, total]);
    assert.deepEqual(steps.map(([loaded]) => loaded), Array.from({length: total + 1}, (_, i) => i));
});

test('blocks created on A appear on B', async () => {
    const p = await pair();
    const t = sprite1(p.vmA);
    createScript(p.vmA, t,
        '<block type="event_whenflagclicked" id="hat1" x="10" y="20"><next><block type="motion_movesteps" id="mv1"><value name="STEPS"><shadow type="math_number" id="n1"><field name="NUM">10</field></shadow></value></block></next></block>');
    await converged(p, 'create');
    const tb = p.vmB.runtime.getTargetById(t.id);
    assert.equal(tb.blocks.getBlock('hat1').next, 'mv1');
    assert.equal(tb.blocks.getBlock('n1').fields.NUM.value, '10');
    assert.ok(tb.blocks._scripts.includes('hat1'));
});

test('stage ratio is seeded and subsequent size changes sync in both directions', async () => {
    const p = await pair('default.sb3', {width: 640, height: 360});
    const size = () => p.docA.getMap('meta').get('stageSize');
    assert.deepEqual(size(), {width: 640, height: 360});
    assert.equal(p.vmB.runtime.stageWidth, 640);
    assert.equal(p.vmB.runtime.stageHeight, 360);

    p.vmB.setStageSize(480, 360);
    for (let attempt = 0; attempt < 50 && p.vmA.runtime.stageWidth !== 480; attempt++) {
        await settle(20);
    }
    assert.deepEqual(size(), {width: 480, height: 360});
    assert.equal(p.vmA.runtime.stageWidth, 480);

    p.vmA.setStageSize(640, 360);
    for (let attempt = 0; attempt < 50 && p.vmB.runtime.stageWidth !== 640; attempt++) {
        await settle(20);
    }
    assert.deepEqual(size(), {width: 640, height: 360});
    assert.equal(p.vmB.runtime.stageWidth, 640);
});

test('a palette-style create followed by a move keeps its editable parameter', async () => {
    const p = await pair();
    const target = sprite1(p.vmA);
    createScript(p.vmA, target,
        '<block type="motion_movesteps" id="paletteMove" x="0" y="0"><value name="STEPS"><shadow type="math_number" id="paletteNumber"><field name="NUM">5</field></shadow></value></block>');
    target.blocks.blocklyListen({type: 'move', blockId: 'paletteMove', newCoordinate: {x: 120, y: 180}}, 'default', target);
    await converged(p, 'palette create and move');
    const targetB = p.vmB.runtime.getTargetById(target.id);
    const records = p.docA.getMap('targets').get(target.id).get('blocks');
    assert.equal(readBlock(records, 'paletteNumber')?.p, 'paletteMove');
    for (const blocks of [target.blocks, targetB.blocks]) {
        assert.equal(blocks.getBlock('paletteMove').inputs.STEPS.block, 'paletteNumber');
        assert.equal(blocks.getBlock('paletteNumber').fields.NUM.value, '5');
    }
});

test('field change, move and delete propagate', async () => {
    const p = await pair();
    const t = sprite1(p.vmA);
    createScript(p.vmA, t,
        '<block type="event_whenflagclicked" id="hat1" x="10" y="20"><next><block type="motion_movesteps" id="mv1"><value name="STEPS"><shadow type="math_number" id="n1"><field name="NUM">10</field></shadow></value></block></next></block>');
    await converged(p);
    t.blocks.blocklyListen({type: 'change', blockId: 'n1', element: 'field', name: 'NUM', newValue: '42'}, 'default', t);
    await converged(p, 'change');
    t.blocks.blocklyListen({type: 'move', blockId: 'mv1', oldParentId: 'hat1', newCoordinate: {x: 300, y: 300}}, 'default', t);
    await converged(p, 'move');
    const tb = p.vmB.runtime.getTargetById(t.id);
    assert.equal(tb.blocks.getBlock('mv1').topLevel, true);
    assert.equal(tb.blocks.getBlock('hat1').next, null);
    t.blocks.blocklyListen({type: 'delete', blockId: 'mv1', oldXml: {}}, 'default', t);
    await converged(p, 'delete');
    assert.equal(tb.blocks.getBlock('mv1'), undefined);
    assert.equal(tb.blocks.getBlock('n1'), undefined);
});

test('concurrent edits to the same stack both survive', async () => {
    const p = await pair();
    const tA = sprite1(p.vmA);
    createScript(p.vmA, tA, '<block type="event_whenflagclicked" id="hat1" x="0" y="0"></block>');
    await converged(p);
    const tB = p.vmB.runtime.getTargetById(tA.id);
    // 断网：两边同时往帽子下面接
    p.net.paused = true;
    p.vmA.setEditingTarget(tA.id);
    tA.blocks.blocklyListen({type: 'create', blockId: 'a1', xml: {outerHTML: '<block type="motion_movesteps" id="a1" x="0" y="0"></block>'}}, 'default', tA);
    tA.blocks.blocklyListen({type: 'move', blockId: 'a1', newParentId: 'hat1'}, 'default', tA);
    p.vmB.setEditingTarget(tB.id);
    tB.blocks.blocklyListen({type: 'create', blockId: 'b1', xml: {outerHTML: '<block type="looks_hide" id="b1" x="0" y="0"></block>'}}, 'default', tB);
    tB.blocks.blocklyListen({type: 'move', blockId: 'b1', newParentId: 'hat1'}, 'default', tB);
    await settle(80);
    p.net.resume();
    await converged(p, 'concurrent');
    const chain = vm => {
        const t = vm.runtime.getTargetById(tA.id);
        const out = [];
        let id = t.blocks.getBlock('hat1').next;
        while (id) {
            out.push(id);
            id = t.blocks.getBlock(id).next;
        }
        return out.sort();
    };
    assert.deepEqual(chain(p.vmA), ['a1', 'b1']);
    assert.deepEqual(chain(p.vmB), ['a1', 'b1']);
});

test('concurrent drops into the same next slot keep both parameter shadows attached', async () => {
    const p = await pair();
    const targetA = sprite1(p.vmA);
    createScript(p.vmA, targetA, '<block type="event_whenflagclicked" id="sharedHat" x="0" y="0"></block>');
    await converged(p);
    const targetB = p.vmB.runtime.getTargetById(targetA.id);
    p.net.paused = true;
    const drop = (vm, target, blockId, shadowId, value) => {
        vm.setEditingTarget(target.id);
        target.blocks.blocklyListen({type: 'create', blockId, xml: {outerHTML:
            `<block type="motion_movesteps" id="${blockId}" x="0" y="0"><value name="STEPS"><shadow type="math_number" id="${shadowId}"><field name="NUM">${value}</field></shadow></value></block>`}}, 'default', target);
        target.blocks.blocklyListen({type: 'move', blockId, newParentId: 'sharedHat'}, 'default', target);
    };
    drop(p.vmA, targetA, 'firstMove', 'firstNumber', 1);
    drop(p.vmB, targetB, 'secondMove', 'secondNumber', 2);
    await settle(80);
    assert.ok(p.docA.getMap('targets').get(targetA.id).get('blocks').get('firstNumber'));
    assert.ok(p.docB.getMap('targets').get(targetB.id).get('blocks').get('secondNumber'));
    p.net.resume();
    await converged(p, 'simultaneous drop with parameters');
    for (const target of [targetA, targetB]) {
        const blocks = target.blocks._blocks;
        assert.equal(halfAttached(blocks), false);
        assert.ok(blocks.firstMove.inputs.STEPS);
        assert.ok(blocks.secondMove.inputs.STEPS);
        assert.equal(blocks.firstMove.inputs.STEPS.block, 'firstNumber');
        assert.equal(blocks.secondMove.inputs.STEPS.block, 'secondNumber');
        assert.equal(blocks.firstNumber.parent, 'firstMove');
        assert.equal(blocks.secondNumber.parent, 'secondMove');
    }
});

test('local drop during remote application survives the remote rebuild', async () => {
    const p = await pair();
    const targetA = sprite1(p.vmA);
    createScript(p.vmA, targetA, '<block type="event_whenflagclicked" id="raceHost" x="0" y="0"></block>');
    createScript(p.vmA, targetA, '<block type="looks_show" id="raceA" x="80" y="80"></block>');
    createScript(p.vmA, targetA, '<block type="looks_hide" id="raceB" x="160" y="80"></block>');
    await converged(p);
    const targetB = p.vmB.runtime.getTargetById(targetA.id);
    const applyBlocks = p.engA.applyBlocks;
    let interleaved = false;
    p.engA.applyBlocks = function (target, records) {
        if (!interleaved && target.id === targetA.id && records.raceB?.p === 'raceHost') {
            interleaved = true;
            target.blocks.blocklyListen({type: 'move', blockId: 'raceA', newParentId: 'raceHost'}, 'default', target);
        }
        return applyBlocks.call(this, target, records);
    };
    targetB.blocks.blocklyListen({type: 'move', blockId: 'raceB', newParentId: 'raceHost'}, 'default', targetB);
    await converged(p, 'drop during remote apply');
    assert.ok(interleaved);
    for (const vm of [p.vmA, p.vmB]) {
        const blocks = vm.runtime.getTargetById(targetA.id).blocks;
        const first = blocks.getBlock('raceHost').next;
        assert.deepEqual([first, blocks.getBlock(first).next].sort(), ['raceA', 'raceB']);
    }
});

for (const kind of ['costumes', 'sounds']) test(`removing a sprite while remote ${kind} loading waits does not flush a stale target`, async () => {
    const p = await pair();
    const sprite = sprite1(p.vmA);
    const record = p.docB.getMap('targets').get(sprite.id);
    const media = record.get(kind);
    const [mediaId, mediaRecord] = [...media][0];
    const errors = [];
    p.engA.hooks.log = (...args) => errors.push(args);
    let unblock;
    let loading;
    const blocked = new Promise(resolve => { unblock = resolve; });
    const started = new Promise(resolve => { loading = resolve; });
    const hook = kind === 'costumes' ? 'loadCostume' : 'loadSound';
    const load = p.engA.hooks[hook];
    p.engA.hooks[hook] = async (...args) => {
        loading();
        await blocked;
        return load(...args);
    };
    p.docB.transact(() => {
        media.set(mediaId, {...mediaRecord, md5ext: `11111111111111111111111111111111.${kind === 'costumes' ? 'svg' : 'wav'}`});
        record.set('props', {...record.get('props'), name: 'Renamed before removal'});
    }, LOCAL);
    await Promise.race([started, settle(3000).then(() => { throw new Error(`${kind} loading did not start`); })]);
    p.vmA.deleteSprite(sprite.id, true);
    unblock();
    await settle(150);
    assert.ok(!errors.some(args => args[0] === '[collab] flush failed'),
        `remote flush failed: ${errors.map(args => args.map(arg => arg?.stack ?? String(arg)).join(' ')).join('; ')}`);
    p.docB.getMap('targets').delete(sprite.id);
    await settle(100);
    assert.equal(p.engA.targetById(sprite.id), null);
});

test('local block event is collected even if the VM changes before the next frame', async () => {
    const p = await pair();
    const target = sprite1(p.vmA);
    createScript(p.vmA, target, '<block type="event_whenflagclicked" id="frameHost" x="0" y="0"></block>');
    createScript(p.vmA, target, '<block type="looks_show" id="frameChild" x="80" y="80"></block>');
    await converged(p);
    target.blocks.blocklyListen({type: 'move', blockId: 'frameChild', newParentId: 'frameHost'}, 'default', target);
    const records = readBlocks(p.docA.getMap('targets').get(target.id).get('blocks'));
    p.engA.applyBlocks(target, records);
    await converged(p, 'drop before next frame');
    for (const vm of [p.vmA, p.vmB]) {
        const blocks = vm.runtime.getTargetById(target.id).blocks;
        assert.equal(blocks.getBlock('frameHost').next, 'frameChild');
    }
});

test('frame creation, collapse, expansion and deletion converge', async () => {
    const p = await pair();
    const targetA = sprite1(p.vmA);
    const targetB = p.vmB.runtime.getTargetById(targetA.id);
    targetA.frames.blocklyListen({
        type: 'frame_create', frameId: 'sharedFrame', title: 'Shared', color: '100, 120, 140',
        locked: false, collapsed: false, blocks: [], x: 20, y: 30, width: 240, height: 180
    }, targetA);
    await settle(120);
    assert.equal(targetB.frames.getFrame('sharedFrame')?.collapsed, false);
    targetA.frames.blocklyListen({type: 'frame_change', frameId: 'sharedFrame', element: 'collapsed', newValue: {collapsed: true}}, targetA);
    await settle(120);
    assert.equal(targetB.frames.getFrame('sharedFrame')?.collapsed, true);
    assert.equal(p.docB.getMap('targets').get(targetA.id).get('frames').get('sharedFrame').collapsed, true);
    targetB.frames.blocklyListen({type: 'frame_change', frameId: 'sharedFrame', element: 'collapsed', newValue: {collapsed: false}}, targetB);
    await settle(120);
    assert.equal(targetA.frames.getFrame('sharedFrame')?.collapsed, false);
    targetB.frames.blocklyListen({type: 'frame_delete', frameId: 'sharedFrame'}, targetB);
    await settle(120);
    assert.equal(targetA.frames.getFrame('sharedFrame'), undefined);
});

test('local drop does not write a remote preview block back as detached', async () => {
    const p = await pair();
    const targetA = sprite1(p.vmA);
    for (const [id, type] of [['previewHost', 'event_whenflagclicked'], ['previewA', 'looks_show'], ['previewB', 'looks_hide']]) {
        createScript(p.vmA, targetA, `<block type="${type}" id="${id}" x="0" y="0"></block>`);
    }
    await converged(p);
    targetA.blocks.blocklyListen({type: 'move', blockId: 'previewA', newParentId: 'previewHost'}, 'default', targetA);
    await converged(p);
    const targetB = p.vmB.runtime.getTargetById(targetA.id);
    targetB.blocks.getBlock('previewHost').next = null;
    targetB.blocks.getBlock('previewA').parent = null;
    targetB.blocks.blocklyListen({type: 'move', blockId: 'previewB', newParentId: 'previewHost'}, 'default', targetB);
    await converged(p, 'remote preview is not a local edit');
    const table = p.docB.getMap('targets').get(targetA.id).get('blocks');
    assert.equal(readBlock(table, 'previewA').p, 'previewHost');
    assert.equal(readBlock(table, 'previewB').p, 'previewHost');
});

/** VM 积木表自洽：父子指针对得上、没有一块被两处引用、C 口 / 参数口里指着的积木存在且 parent 回指。 */
const wellFormed = (vm, targetId) => {
    const blocks = vm.runtime.getTargetById(targetId).blocks._blocks;
    const refs = new Map();
    const bad = [];
    const ref = (child, from) => {
        if (!child) return;
        if (!blocks[child]) {
            bad.push(`${from} -> missing ${child}`);
            return;
        }
        if (refs.has(child)) bad.push(`${child} referenced by ${refs.get(child)} and ${from}`);
        refs.set(child, from);
        if (blocks[child].parent !== from.split('.')[0]) bad.push(`${child}.parent=${blocks[child].parent} but ${from}`);
    };
    for (const id in blocks) {
        const b = blocks[id];
        ref(b.next, `${id}.next`);
        for (const name in b.inputs) {
            const inp = b.inputs[name];
            ref(inp.block, `${id}.${name}`);
            if (inp.shadow && inp.shadow !== inp.block) ref(inp.shadow, `${id}.${name}(shadow)`);
        }
    }
    // 环：沿 parent 往上走回到自己
    for (const id in blocks) {
        const seen = new Set();
        for (let cur = id; cur; cur = blocks[cur]?.parent) {
            if (seen.has(cur)) {
                bad.push(`cycle through ${cur}`);
                break;
            }
            seen.add(cur);
        }
    }
    for (const id in blocks) {
        const b = blocks[id];
        if (b.parent && !refs.has(id)) bad.push(`${id} has parent ${b.parent} but nobody points to it`);
        if (!b.parent && !b.topLevel) bad.push(`${id} is orphan but not topLevel`);
        if (b.topLevel && b.parent) bad.push(`${id} topLevel with parent`);
    }
    return bad;
};

/** 这块积木挂在父积木的哪个口上（Blockly 的 move 事件带 oldInputName，VM 靠它从 C 口 / 参数口里摘下来）。 */
const inputOf = (t, id) => {
    const b = t.blocks.getBlock(id);
    const pb = b?.parent ? t.blocks.getBlock(b.parent) : null;
    if (!pb || pb.next === id) return undefined;
    return Object.keys(pb.inputs).find(k => pb.inputs[k].block === id);
};
test('stress control: same drags on a lone VM (no collab) stay well-formed', async () => {
    const vm = makeTestVM();
    await vm.loadProject(fixture('default.sb3'));
    const tA = sprite1(vm);
    vm.setEditingTarget(tA.id);
    const xml = '<xml>' +
        '<block type="control_forever" id="loopA" x="0" y="0"></block>' +
        '<block type="control_if_else" id="ifB" x="0" y="200"></block>' +
        '<block type="control_repeat" id="rep" x="0" y="400"><value name="TIMES"><shadow type="math_whole_number" id="repN"><field name="NUM">10</field></shadow></value></block>' +
        Array.from({length: 8}, (_, i) => `<block type="looks_hide" id="k${i}" x="${300 + i * 10}" y="${i * 60}"></block>`).join('') +
        '</xml>';
    for (const el of xml.match(/<block [^]*?<\/block>/g)) {
        tA.blocks.blocklyListen({type: 'create', blockId: 'x', xml: {outerHTML: el}}, 'default', tA);
    }
    const slots = [['loopA', 'SUBSTACK'], ['ifB', 'SUBSTACK'], ['ifB', 'SUBSTACK2'], ['rep', 'SUBSTACK'], ['loopA', null], ['rep', null], [null, null]];
    let seed = 7;
    const rnd = n => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed % n;
    };
    const ids = Array.from({length: 8}, (_, i) => `k${i}`);
    for (let step = 0; step < 240; step++) {
        const id = ids[rnd(ids.length)];
        const t = tA;
        const b = t.blocks.getBlock(id);
        if (b.parent) {
            t.blocks.blocklyListen({type: 'move', blockId: id, oldParentId: b.parent, oldInputName: inputOf(t, id), newCoordinate: {x: 500 + rnd(200), y: rnd(400)}}, 'default', t);
        }
        const [parent, input] = slots[rnd(slots.length)];
        if (!parent) continue;
        let cur = parent;
        let loop = false;
        while (cur) {
            if (cur === id) loop = true;
            cur = t.blocks.getBlock(cur)?.parent;
        }
        if (loop) continue;
        const pb = t.blocks.getBlock(parent);
        const existing = input ? pb.inputs[input]?.block : pb.next;
        t.blocks.blocklyListen({type: 'move', blockId: id, newParentId: parent, newInputName: input ?? undefined}, 'default', t);
        if (existing && existing !== id) {
            let tail = id;
            while (t.blocks.getBlock(tail)?.next) tail = t.blocks.getBlock(tail).next;
            if (tail !== existing) {
                t.blocks.blocklyListen({type: 'move', blockId: existing, oldParentId: parent, oldInputName: input ?? undefined, newParentId: tail}, 'default', t);
            }
        }
        const bad = wellFormed(vm, tA.id);
        if (bad.length) throw new Error(`step ${step} (${id} -> ${parent}.${input}) malformed without collab:\n     ${bad.slice(0, 5).join('\n     ')}`);
    }
});
test('stress: both sides drag blocks in and out of C slots / next slots with jitter', async () => {
    const p = await pair();
    const tA = sprite1(p.vmA);
    p.vmA.setEditingTarget(tA.id);
    // 两个 C 形 + 一串散积木，和截图里一样：重复执行、如果、否则如果
    const xml = '<xml>' +
        '<block type="control_forever" id="loopA" x="0" y="0"></block>' +
        '<block type="control_if_else" id="ifB" x="0" y="200"></block>' +
        '<block type="control_repeat" id="rep" x="0" y="400"><value name="TIMES"><shadow type="math_whole_number" id="repN"><field name="NUM">10</field></shadow></value></block>' +
        Array.from({length: 8}, (_, i) => `<block type="looks_hide" id="k${i}" x="${300 + i * 10}" y="${i * 60}"></block>`).join('') +
        '</xml>';
    for (const el of xml.match(/<block [^]*?<\/block>/g)) {
        tA.blocks.blocklyListen({type: 'create', blockId: 'x', xml: {outerHTML: el}}, 'default', tA);
    }
    await converged(p, 'setup');
    const tB = p.vmB.runtime.getTargetById(tA.id);
    const slots = [['loopA', 'SUBSTACK'], ['ifB', 'SUBSTACK'], ['ifB', 'SUBSTACK2'], ['rep', 'SUBSTACK'], ['loopA', null], ['rep', null], [null, null]];
    let seed = Number(process.env.STRESS_SEED || 7);
    const rnd = n => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        return seed % n;
    };
    // 模拟 Blockly 拖动：先断开（move 到顶层），再接上（move 到新父积木）。和编辑器里一样逐条喂给 VM
    const drag = (vm, t, id) => {
        vm.setEditingTarget(t.id);
        const b = t.blocks.getBlock(id);
        if (!b) return;
        if (b.parent) {
            t.blocks.blocklyListen({type: 'move', blockId: id, oldParentId: b.parent, oldInputName: inputOf(t, id), newCoordinate: {x: 500 + rnd(200), y: rnd(400)}}, 'default', t);
        }
        const [parent, input] = slots[rnd(slots.length)];
        if (!parent || parent === id) {
            t.blocks.blocklyListen({type: 'move', blockId: id, newCoordinate: {x: 500 + rnd(200), y: rnd(400)}}, 'default', t);
            return;
        }
        // 接到 C 口 / next 口：已经有东西就插在前面（Blockly 的行为：新来的接进去，原来的接到它后面）
        const pb = t.blocks.getBlock(parent);
        if (!pb) return;
        // 别把积木接进它自己的子孙里
        let cur = parent;
        while (cur) {
            if (cur === id) return;
            cur = t.blocks.getBlock(cur)?.parent;
        }
        const existing = input ? pb.inputs[input]?.block : pb.next;
        t.blocks.blocklyListen({type: 'move', blockId: id, newParentId: parent, newInputName: input ?? undefined}, 'default', t);
        if (existing && existing !== id && t.blocks.getBlock(existing)) {
            // 把原来的挂到新来的这一块（一串）的末尾
            let tail = id;
            while (t.blocks.getBlock(tail)?.next) tail = t.blocks.getBlock(tail).next;
            if (tail !== existing) {
                t.blocks.blocklyListen({type: 'move', blockId: existing, oldParentId: parent, oldInputName: input ?? undefined, newParentId: tail}, 'default', t);
            }
        }
    };
    const ids = Array.from({length: 8}, (_, i) => `k${i}`);
    const rounds = Number(process.env.STRESS_ROUNDS || 40);
    for (let round = 0; round < rounds; round++) {
        // 一半的轮次断网（模拟两边在对方更新到达之前各自拖了几下）
        p.net.paused = round % 2 === 0;
        for (let k = 0; k < 3; k++) {
            drag(p.vmA, tA, ids[rnd(ids.length)]);
            drag(p.vmB, tB, ids[rnd(ids.length)]);
            await settle(rnd(3) * 10);
        }
        if (p.net.paused) {
            await settle(40);
            p.net.resume();
        }
        await settle(40);
        const badA = wellFormed(p.vmA, tA.id);
        const badB = wellFormed(p.vmB, tA.id);
        if (badA.length || badB.length) {
            throw new Error(`round ${round} malformed\n  A: ${badA.slice(0, 6).join('\n     ')}\n  B: ${badB.slice(0, 6).join('\n     ')}`);
        }
    }
    await converged(p, 'stress');
    // 文档里的记录和两边 VM 都一致
    const recA = recordsFromVm(tA.blocks._blocks);
    const recB = recordsFromVm(tB.blocks._blocks);
    assert.deepEqual(recA, recB);
});
test('variables: create, rename, delete', async () => {
    const p = await pair();
    const stageA = p.vmA.runtime.getTargetForStage();
    stageA.createVariable('v1', 'score', '');
    p.vmA.runtime.emitTargetVariablesChanged(stageA.id, ['v1', '', 'add', {name: 'score'}]);
    await converged(p, 'var create');
    const stageB = p.vmB.runtime.getTargetForStage();
    assert.equal(stageB.variables.v1.name, 'score');
    stageA.renameVariable('v1', 'points');
    p.vmA.runtime.emitTargetVariablesChanged(stageA.id, ['v1', '', 'rename', {name: 'points'}]);
    await converged(p, 'var rename');
    assert.equal(stageB.variables.v1.name, 'points');
    stageA.deleteVariable('v1');
    await converged(p, 'var delete');
    assert.equal(stageB.variables.v1, undefined);
});

test('variables: explicit value edits reach the other VM without synchronizing runtime drift', async () => {
    const peers = await pair();
    const stageA = peers.vmA.runtime.getTargetForStage();
    const stageB = peers.vmB.runtime.getTargetForStage();
    stageA.createVariable('explicit-value', 'score', '');
    await converged(peers, 'variable creation');
    stageB.variables['explicit-value'].value = 13;
    stageA.renameVariable('explicit-value', 'points');
    peers.vmA.runtime.emitTargetVariablesChanged(stageA.id, ['explicit-value', '', 'rename', {name: 'points'}]);
    for (let attempt = 0; attempt < 40 && stageB.variables['explicit-value'].name !== 'points';
    attempt++) await settle(25);
    assert.equal(stageB.variables['explicit-value'].name, 'points');
    assert.equal(stageB.variables['explicit-value'].value, 13, 'a remote rename does not reset runtime drift');
    stageA.variables['explicit-value'].value = 42;
    peers.engA.noteEdit(stageA.id, 'values');
    for (let attempt = 0; attempt < 40 &&
        peers.docB.getMap('targets').get(stageA.id).get('variables').get('explicit-value')?.value !== 42;
    attempt++) await settle(25);
    assert.equal(peers.docB.getMap('targets').get(stageA.id).get('variables').get('explicit-value')?.value, 42);
    for (let attempt = 0; attempt < 40 && stageB.variables['explicit-value'].value !== 42; attempt++) await settle(25);
    assert.equal(stageB.variables['explicit-value'].value, 42);
    stageB.variables['explicit-value'].value = 13;
    stageB.renameVariable('explicit-value', 'latest');
    peers.vmB.runtime.emitTargetVariablesChanged(stageB.id, ['explicit-value', '', 'rename', {name: 'latest'}]);
    stageA.variables['explicit-value'].value = 99;
    peers.engA.noteEdit(stageA.id, 'values');
    await peers.engA.collectLocal();
    for (let attempt = 0; attempt < 40 && stageB.variables['explicit-value'].value !== 99; attempt++) await settle(25);
    assert.equal(stageB.variables['explicit-value'].value, 99, 'remote value survives a pending local rename');
    assert.equal(stageB.variables['explicit-value'].name, 'latest');
});

test('variables: metadata collection cannot absorb a pending explicit value edit', async () => {
    const peers = await pair();
    const stage = peers.vmA.runtime.getTargetForStage();
    stage.createVariable('scope-value', 'score', '');
    await converged(peers, 'variable creation');
    stage.variables['scope-value'].value = 47;
    peers.engA.markLocal(stage.id, ['variables']);
    await peers.engA.collectLocal();
    assert.equal(peers.docA.getMap('targets').get(stage.id).get('variables').get('scope-value').value, 0,
        'metadata-only collection does not publish runtime drift');
    peers.engA.noteEdit(stage.id, 'values');
    await peers.engA.collectLocal();
    assert.equal(peers.docA.getMap('targets').get(stage.id).get('variables').get('scope-value').value, 47,
        'explicit value change is not swallowed by metadata collection');
});

test('variables: remote metadata rebase cannot absorb later explicit value edits', async () => {
    const peers = await pair();
    const stageA = peers.vmA.runtime.getTargetForStage();
    const stageB = peers.vmB.runtime.getTargetForStage();
    stageA.createVariable('remote-rebase-value', 'score', '');
    await converged(peers, 'variable creation');
    stageA.variables['remote-rebase-value'].value = 47;
    stageB.renameVariable('remote-rebase-value', 'renamed score');
    peers.vmB.runtime.emitTargetVariablesChanged(stageB.id,
        ['remote-rebase-value', '', 'rename', {name: 'renamed score'}]);
    for (let attempt = 0; attempt < 40 && stageA.variables['remote-rebase-value'].name !== 'renamed score';
    attempt++) await settle(25);
    assert.equal(stageA.variables['remote-rebase-value'].name, 'renamed score');
    assert.equal(stageA.variables['remote-rebase-value'].value, 47);
    peers.engA.noteEdit(stageA.id, 'values');
    await peers.engA.collectLocal();
    assert.equal(peers.docA.getMap('targets').get(stageA.id).get('variables').get('remote-rebase-value').value, 47);
});

test('variables: edits during remote application retain their document baseline', async () => {
    const peers = await pair();
    const stageA = peers.vmA.runtime.getTargetForStage();
    const stageB = peers.vmB.runtime.getTargetForStage();
    stageA.createVariable('during-apply', 'score', '');
    await converged(peers, 'initial variable');

    let entered;
    let resume;
    const started = new Promise(resolve => { entered = resolve; });
    const paused = new Promise(resolve => { resume = resolve; });
    const original = peers.engA.applyTarget.bind(peers.engA);
    peers.engA.applyTarget = async (...args) => {
        if (args[0] === stageA.id) {
            entered();
            await paused;
        }
        return original(...args);
    };
    peers.engA.remoteDirty.set(stageA.id, new Set(['props']));
    peers.engA.schedule();
    await Promise.race([started, settle(2000).then(() => { throw new Error('remote apply did not start'); })]);
    stageA.variables['during-apply'].value = 47;
    peers.engA.noteEdit(stageA.id, 'values');
    stageA.createVariable('created-during-apply', 'late', '');
    resume();
    for (let attempt = 0; attempt < 40 &&
        (stageB.variables['during-apply']?.value !== 47 || !stageB.variables['created-during-apply']);
    attempt++) await settle(25);
    assert.equal(peers.docB.getMap('targets').get(stageA.id).get('variables').get('during-apply')?.value, 47);
    assert.ok(stageB.variables['created-during-apply']);
});

test('variables: a non-enumerable scene ghost is replaced by a remote variable', async () => {
    const p = await pair();
    const stageA = p.vmA.runtime.getTargetForStage();
    const stageB = p.vmB.runtime.getTargetForStage();
    Object.defineProperty(stageB.variables, 'ghost-to-real', {
        value: {id: 'ghost-to-real', name: 'other scene', isSceneGhost: true},
        configurable: true,
        enumerable: false,
        writable: true
    });
    stageA.createVariable('ghost-to-real', 'now local', '');
    await converged(p, 'ghost replacement');
    assert.ok(Object.keys(stageB.variables).includes('ghost-to-real'));
    assert.equal(stageB.variables['ghost-to-real'].isSceneGhost, undefined);
    assert.equal(stageB.variables['ghost-to-real'].name, 'now local');
});

test('comments propagate', async () => {
    const p = await pair();
    const t = sprite1(p.vmA);
    t.createComment('c1', null, 'hello **world**', 10, 10, 200, 100, false);
    await converged(p, 'comment');
    const tb = p.vmB.runtime.getTargetById(t.id);
    assert.equal(tb.comments.c1.text, 'hello **world**');
});

test('runtime motion does not enter the document; explicit edit does', async () => {
    const p = await pair();
    const t = sprite1(p.vmA);
    const before = p.docA.getMap('targets').get(t.id).get('props').x;
    t.setXY(123, 45);
    p.vmA.runtime.emitProjectChanged();
    await settle(80);
    assert.equal(p.docA.getMap('targets').get(t.id).get('props').x, before);
    p.engA.noteEdit(t.id);
    await settle(80);
    assert.equal(p.docA.getMap('targets').get(t.id).get('props').x, 123);
    const tb = p.vmB.runtime.getTargetById(t.id);
    assert.equal(tb.x, 123);
});

test('costume rename and reorder', async () => {
    const p = await pair();
    const stage = p.vmA.runtime.getTargetForStage();
    const t = sprite1(p.vmA);
    const ids = t.getCostumes().map(c => c.id);
    t.renameCostume(0, 'renamed');
    await converged(p, 'rename costume');
    if (ids.length > 1) {
        t.reorderCostume(0, ids.length - 1);
        p.vmA.runtime.emitTargetCostumeChanged(t.id, ['reorder']);
        await converged(p, 'reorder costume');
        const tb = p.vmB.runtime.getTargetById(t.id);
        assert.equal(tb.getCostumes()[ids.length - 1].id, ids[0]);
    }
    assert.ok(stage);
});

test('sprite rename propagates', async () => {
    const p = await pair();
    const t = sprite1(p.vmA);
    p.vmA.renameSprite(t.id, 'Hero');
    await converged(p, 'rename sprite');
    assert.equal(p.vmB.runtime.getTargetById(t.id).getName(), 'Hero');
});

test('global-block style direct write to Blocks container is captured', async () => {
    const p = await pair();
    const t = sprite1(p.vmA);
    createScript(p.vmA, t, '<block type="looks_say" id="s1" x="0" y="0"><value name="MESSAGE"><shadow type="text" id="tx"><field name="TEXT">hi</field></shadow></value></block>');
    await converged(p);
    // 绕开事件直接改（查找替换 / 全局积木就是这样写没打开的角色）
    t.blocks._blocks.tx.fields.TEXT.value = 'replaced';
    p.vmA.runtime.emitProjectChanged();
    await settle(20);
    p.engA.noteEdit(t.id, 'motion');
    await converged(p, 'direct write');
    assert.equal(p.vmB.runtime.getTargetById(t.id).blocks.getBlock('tx').fields.TEXT.value, 'replaced');
});

/* ---- 阶段 2：画布 / 乐谱 --------------------------------------------- */

const paintDoc = () => ({
    rotationCentre: {x: 10, y: 10},
    children: [
        {id: 'a', kind: 'path', transform: {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0}, path: [], fills: [], strokes: []},
        {id: 'g', kind: 'group', transform: {a: 1, b: 0, c: 0, d: 1, e: 5, f: 5}, children: [
            {id: 'b', kind: 'text', transform: {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0}, text: 'hi', font: 'x', size: 12, fills: [], strokes: []}
        ]}
    ]
});
const buildPaint = flat => unflatten(flat, (id, v, kids) => (kids ? {...v, children: kids} : {...v}), v => v?.kind === 'group');
const codec = {encodeImage: () => null};

test('paint: flatten/unflatten round trip keeps order and nesting', () => {
    const doc = paintDoc();
    const {flat} = flattenPaint(doc, codec);
    assert.deepEqual(buildPaint(flat), doc.children);
});

/** 模拟两个会话对同一个 Y.Map 写（照 sync/media 的写法）。 */
const paintWriter = (m, doc, {seed = true} = {}) => {
    let base = {};
    const write = d => {
        const now = flattenPaint(d, codec, fisOf(base)).flat;
        m.doc.transact(() => diffFlat(now, base, (id, rec) => m.set(id, rec), id => m.delete(id)));
        base = now;
    };
    if (seed) write(doc);
    return {write, rebase: () => {
        base = {};
        m.forEach((v, k) => { if (k !== '_meta') base[k] = v; });
    }};
};

test('paint: concurrent edits to different nodes both land; same property = last writer', () => {
    const d1 = new Y.Doc();
    const d2 = new Y.Doc();
    const m1 = d1.getMap('paint').set('c', new Y.Map()) && d1.getMap('paint').get('c');
    const w1 = paintWriter(m1, paintDoc());
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
    const m2 = d2.getMap('paint').get('c');
    const w2 = paintWriter(m2, paintDoc(), {seed: false});
    w2.rebase();
    // 1 挪 a、2 改 b 的字；1 新加一个节点
    const doc1 = paintDoc();
    doc1.children[0] = {...doc1.children[0], transform: {...doc1.children[0].transform, e: 99}};
    doc1.children.push({id: 'new1', kind: 'path', transform: {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0}, path: [], fills: [], strokes: []});
    const doc2 = paintDoc();
    doc2.children[1].children[0] = {...doc2.children[1].children[0], text: 'hello'};
    w1.write(doc1);
    w2.write(doc2);
    Y.applyUpdate(d1, Y.encodeStateAsUpdate(d2));
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
    const flat1 = {};
    m1.forEach((v, k) => { flat1[k] = v; });
    const flat2 = {};
    m2.forEach((v, k) => { flat2[k] = v; });
    const t1 = buildPaint(flat1);
    assert.deepEqual(t1, buildPaint(flat2));
    assert.equal(t1[0].transform.e, 99);
    assert.equal(t1[1].children[0].text, 'hello');
    assert.equal(t1[2].id, 'new1');
});

test('paint: node moved into a group stays one node (id kept)', () => {
    const doc = paintDoc();
    const base = flattenPaint(doc, codec).flat;
    const moved = paintDoc();
    const a = moved.children.shift();
    moved.children[0].children.push(a);
    const now = flattenPaint(moved, codec, fisOf(base)).flat;
    assert.equal(now.a.p, 'g');
    const ops = [];
    diffFlat(now, base, id => ops.push(['set', id]), id => ops.push(['del', id]));
    assert.ok(!ops.some(o => o[0] === 'del'), 'no delete for a move');
});

const scoreDoc = () => ({
    bpm: 120, tempoMap: [], meter: [{bar: 0, num: 4, den: 4}], key: [{bar: 0, tonic: 0}], swing: 0, loop: null,
    tracks: [{id: 't1', name: 'Piano', instrument: {k: 'p'}, volume: 1, pan: 0, mute: false, solo: false, effects: [], colour: 0,
        regions: [{id: 'r1', at: 0, length: 4, notes: [
            {id: 'n1', start: 0, length: 1, pitch: 60, velocity: 100},
            {id: 'n2', start: 1, length: 1, pitch: 62, velocity: 100}
        ]}]}]
});

test('score: round trip', () => {
    const s = scoreDoc();
    const {meta, flat} = flattenScore(s);
    assert.deepEqual(unflattenScore(meta, flat), s);
});

test('score: two people add notes to the same region concurrently -> both kept', () => {
    const base = flattenScore(scoreDoc()).flat;
    const d1 = new Y.Doc();
    const m1 = d1.getMap('x');
    d1.transact(() => { for (const k in base) m1.set(k, base[k]); });
    const d2 = new Y.Doc();
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
    const m2 = d2.getMap('x');
    const s1 = scoreDoc();
    s1.tracks[0].regions[0].notes.push({id: 'na', start: 2, length: 1, pitch: 64, velocity: 90});
    const s2 = scoreDoc();
    s2.tracks[0].regions[0].notes.push({id: 'nb', start: 3, length: 1, pitch: 65, velocity: 90});
    s2.tracks[0].regions[0].notes[0] = {...s2.tracks[0].regions[0].notes[0], pitch: 48};
    const f1 = flattenScore(s1, fisOf(base)).flat;
    const f2 = flattenScore(s2, fisOf(base)).flat;
    d1.transact(() => diffFlat(f1, base, (id, r) => m1.set(id, r), id => m1.delete(id)));
    d2.transact(() => diffFlat(f2, base, (id, r) => m2.set(id, r), id => m2.delete(id)));
    Y.applyUpdate(d1, Y.encodeStateAsUpdate(d2));
    Y.applyUpdate(d2, Y.encodeStateAsUpdate(d1));
    const read = m => { const o = {}; m.forEach((v, k) => { o[k] = v; }); return o; };
    const r1 = unflattenScore({}, read(m1));
    assert.deepEqual(r1, unflattenScore({}, read(m2)));
    const notes = r1.tracks[0].regions[0].notes.map(n => n.id).sort();
    assert.deepEqual(notes, ['n1', 'n2', 'na', 'nb']);
    assert.equal(r1.tracks[0].regions[0].notes.find(n => n.id === 'n1').pitch, 48);
});

/*
 * MCP 在协作中写作品：直接改 VM（不发 VM 事件的那几样也改：积木页表、扩展存储），flushLocal 立刻把它们收进文档，
 * 另一台 VM 收到。没改的东西不写（三方比较），另一边正同时改的也不被覆盖。
 */
test('flushLocal collects silent VM writes (MCP) into the document at once', async () => {
    const p = await pair();
    const a = sprite1(p.vmA);
    // 静默写：积木页表（MCP 新建积木页走这一路，不发 VM 事件）+ 扩展存储 + 一块新积木（直接塞进积木表）
    a.codeFiles = {files: [{id: 'mcp-page', path: 'MCP页'}], assign: {}, folders: []};
    a.extensionStorage = {...(a.extensionStorage ?? {}), 'gandi3.engine': {objects: {mcp: {id: 'mcp'}}}};
    a.blocks._blocks['mcp-block'] = {id: 'mcp-block', opcode: 'motion_movesteps', inputs: {}, fields: {}, next: null,
        topLevel: true, parent: null, shadow: false, x: 40, y: 40};
    // B 同时在角色属性上改（不应被 A 的整体复查覆盖）
    const b = sprite1(p.vmB);
    b.setDraggable(true);
    p.vmB.runtime.emit('TARGET_SIMPLE_PROPERTY_CHANGED', [[b.id, {draggable: true}]]);
    assert.equal(await p.engA.flushLocal(), true);
    const yA = p.docA.getMap('targets').get(a.id);
    assert.ok(yA.get('blocks').get('mcp-block'), 'block reached A\'s document');
    assert.equal(yA.get('codeFiles').files[0].path, 'MCP页');
    assert.ok(yA.get('ext')?.['gandi3.engine']?.objects?.mcp, 'extension storage reached the document');
    await settle(300);
    const bAfter = sprite1(p.vmB);
    assert.ok(bAfter.blocks._blocks['mcp-block'], 'block reached B\'s VM');
    assert.equal(bAfter.codeFiles?.files?.[0]?.path, 'MCP页');
    assert.equal(bAfter.draggable, true, 'B\'s concurrent edit survives A\'s full recheck');
    assert.equal(sprite1(p.vmA).draggable, true, 'and reaches A');
    // 再调一次：什么都没变，不写
    let writes = 0;
    const count = () => { writes++; };
    p.docA.on('update', count);
    assert.equal(await p.engA.flushLocal(), true);
    p.docA.off('update', count);
    assert.equal(writes, 0, 'nothing written when nothing changed');
});

test('flushLocal writes nothing when read-only, and waits for a held pointer', async () => {
    const p = await pair();
    p.engA.readOnly = true;
    sprite1(p.vmA).blocks._blocks['ro-block'] = {id: 'ro-block', opcode: 'motion_movesteps', inputs: {}, fields: {},
        next: null, topLevel: true, parent: null, shadow: false, x: 0, y: 0};
    assert.equal(await p.engA.flushLocal(), true);
    assert.equal(p.docA.getMap('targets').get(sprite1(p.vmA).id).get('blocks').get('ro-block'), undefined);
    // 用户按着鼠标（拖动中）：收集推迟，到时限返回 false，改动留在脏表里，松手后照常写
    const q = await pair();
    let held = true;
    q.engA.hooks.busy = () => held;
    sprite1(q.vmA).blocks._blocks['held-block'] = {id: 'held-block', opcode: 'motion_movesteps', inputs: {}, fields: {},
        next: null, topLevel: true, parent: null, shadow: false, x: 0, y: 0};
    assert.equal(await q.engA.flushLocal(200), false);
    assert.equal(q.docA.getMap('targets').get(sprite1(q.vmA).id).get('blocks').get('held-block'), undefined);
    held = false;
    await settle(400);
    assert.ok(q.docA.getMap('targets').get(sprite1(q.vmA).id).get('blocks').get('held-block'), 'written after release');
});

test('one person moves a block while another edits its field: both survive (partwise merge)', async () => {
    const p = await pair();
    const tA = sprite1(p.vmA);
    createScript(p.vmA, tA, '<block type="event_whenkeypressed" id="key" x="10" y="10"><field name="KEY_OPTION">space</field></block>');
    await converged(p, 'setup');
    const tB = sprite1(p.vmB);
    // A 按着鼠标：别人的改动进了 A 的文档，但还没落到 A 的 VM
    let held = true;
    p.engA.hooks.busy = () => held;
    p.vmB.setEditingTarget(tB.id);
    tB.blocks.blocklyListen({type: 'change', blockId: 'key', element: 'field', name: 'KEY_OPTION', newValue: 'a'}, 'default', tB);
    await settle(120);
    assert.equal(readBlock(p.docA.getMap('targets').get(tA.id).get('blocks'), 'key').f.KEY_OPTION[0], 'a', 'B\'s edit reached A\'s document');
    assert.equal(tA.blocks._blocks.key.fields.KEY_OPTION.value, 'space', 'not applied to A\'s VM yet');
    // A 在这期间把这块积木挪了个地方
    p.vmA.setEditingTarget(tA.id);
    tA.blocks.blocklyListen({type: 'move', blockId: 'key', newCoordinate: {x: 300, y: 200}}, 'default', tA);
    held = false;
    await converged(p, 'after release');
    const rec = readBlock(p.docA.getMap('targets').get(tA.id).get('blocks'), 'key');
    assert.equal(rec.f.KEY_OPTION[0], 'a', 'B\'s field edit kept');
    assert.deepEqual([rec.x, rec.y], [300, 200], 'A\'s move kept');
    assert.equal(tA.blocks._blocks.key.fields.KEY_OPTION.value, 'a');
});

test('a block moved out by derive keeps its original parent in the document when only its field is edited', async () => {
    const p = await pair();
    const tA = sprite1(p.vmA);
    createScript(p.vmA, tA, '<block type="event_whenflagclicked" id="h" x="0" y="0"><next>' +
        '<block type="control_forever" id="f"></block></next></block>');
    createScript(p.vmA, tA, '<block type="event_whenkeypressed" id="k" x="400" y="0"><field name="KEY_OPTION">space</field></block>');
    await converged(p, 'setup');
    // 文档里有一块积木挂在「重复执行」下面（两个人同时接出来的那种）：派生把它挪到旁边
    const blocks = p.docA.getMap('targets').get(tA.id).get('blocks');
    p.docA.transact(() => blocks.set('w', {op: 'looks_hide', p: 'f', s: 'next'}), 'someone-else');
    await converged(p, 'moved out');
    assert.equal(tA.blocks._blocks.w.topLevel, true, 'derive moved it out');
    // 本地只改它旁边的东西（不动它）：文档里它仍然挂在原处
    p.vmA.setEditingTarget(tA.id);
    tA.blocks.blocklyListen({type: 'change', blockId: 'k', element: 'field', name: 'KEY_OPTION', newValue: 'b'}, 'default', tA);
    await converged(p, 'after edit');
    assert.equal(readBlock(blocks, 'w').p, 'f', 'still attached in the document');
});

test('offline: one moves a block, the other edits its field and its shape: all three survive', async () => {
    const p = await pair();
    const tA = sprite1(p.vmA);
    createScript(p.vmA, tA, '<block type="event_whenkeypressed" id="key" x="10" y="10"><field name="KEY_OPTION">space</field></block>');
    createScript(p.vmA, tA, '<block type="control_stop" id="stop" x="10" y="200"><mutation hasnext="false"></mutation><field name="STOP_OPTION">all</field></block>');
    await converged(p, 'setup');
    const tB = sprite1(p.vmB);
    // 断网：两边都看不到对方
    p.net.paused = true;
    p.vmA.setEditingTarget(tA.id);
    tA.blocks.blocklyListen({type: 'change', blockId: 'key', element: 'field', name: 'KEY_OPTION', newValue: 'a'}, 'default', tA);
    tA.blocks.blocklyListen({type: 'change', blockId: 'stop', element: 'mutation', newValue: '<mutation hasnext="true"></mutation>'}, 'default', tA);
    p.vmB.setEditingTarget(tB.id);
    tB.blocks.blocklyListen({type: 'move', blockId: 'key', newCoordinate: {x: 300, y: 200}}, 'default', tB);
    tB.blocks.blocklyListen({type: 'move', blockId: 'stop', newCoordinate: {x: 400, y: 400}}, 'default', tB);
    await settle(200);
    p.net.resume();
    await converged(p, 'after reconnect');
    for (const t of [tA, tB]) {
        const key = t.blocks._blocks.key;
        assert.equal(key.fields.KEY_OPTION.value, 'a', 'field edit kept');
        assert.deepEqual([Number(key.x), Number(key.y)], [300, 200], 'move kept');
        const stop = t.blocks._blocks.stop;
        assert.equal(String(stop.mutation.hasnext), 'true', 'shape change kept');
        assert.deepEqual([Number(stop.x), Number(stop.y)], [400, 400], 'move of the reshaped block kept');
    }
});

test('offline: one deletes a block while the other edits it: it stays deleted on both sides', async () => {
    const p = await pair();
    const tA = sprite1(p.vmA);
    createScript(p.vmA, tA, '<block type="event_whenkeypressed" id="gone" x="10" y="10"><field name="KEY_OPTION">space</field></block>');
    await converged(p, 'setup');
    const tB = sprite1(p.vmB);
    p.net.paused = true;
    p.vmA.setEditingTarget(tA.id);
    tA.blocks.blocklyListen({type: 'delete', blockId: 'gone', ids: ['gone']}, 'default', tA);
    p.vmB.setEditingTarget(tB.id);
    tB.blocks.blocklyListen({type: 'change', blockId: 'gone', element: 'field', name: 'KEY_OPTION', newValue: 'b'}, 'default', tB);
    tB.blocks.blocklyListen({type: 'move', blockId: 'gone', newCoordinate: {x: 50, y: 50}}, 'default', tB);
    await settle(200);
    p.net.resume();
    await converged(p, 'after reconnect');
    assert.equal(tA.blocks._blocks.gone, undefined);
    assert.equal(tB.blocks._blocks.gone, undefined);
    assert.equal(readBlock(p.docA.getMap('targets').get(tA.id).get('blocks'), 'gone'), undefined);
});

test('a room saved in the old format (one record per block) is read and edited without losing anything', async () => {
    const p = await pair();
    const tA = sprite1(p.vmA);
    const blocks = p.docA.getMap('targets').get(tA.id).get('blocks');
    // 老格式：整条记录
    p.docA.transact(() => {
        blocks.set('old-hat', {op: 'event_whenflagclicked', p: null, s: null, x: 40, y: 40});
        blocks.set('old-say', {op: 'looks_say', p: 'old-hat', s: 'next'});
        blocks.set('old-msg', {op: 'text', p: 'old-say', s: 'MESSAGE', sh: 1, f: {TEXT: ['hi']}});
    }, 'someone-else');
    await converged(p, 'legacy read');
    assert.equal(tA.blocks._blocks['old-say'].parent, 'old-hat');
    assert.equal(tA.blocks._blocks['old-msg'].fields.TEXT.value, 'hi');
    // 改一下：拆成新格式，内容不变
    p.vmA.setEditingTarget(tA.id);
    tA.blocks.blocklyListen({type: 'change', blockId: 'old-msg', element: 'field', name: 'TEXT', newValue: 'hello'}, 'default', tA);
    await converged(p, 'legacy edit');
    const rec = readBlock(blocks, 'old-msg');
    assert.deepEqual([rec.p, rec.s, rec.sh, rec.f.TEXT[0]], ['old-say', 'MESSAGE', 1, 'hello']);
    assert.equal(blocks.get('old-msg').p, undefined, 'the core entry no longer carries the parts');
    assert.equal(sprite1(p.vmB).blocks._blocks['old-msg'].fields.TEXT.value, 'hello');
});

/* ---- 瓦片地图 ---- */

const mapJson = vm => {
    const t = sprite1(vm);
    const json = vm.runtime.tilemaps.serializeTarget(t);
    if (json) delete json.current;
    return JSON.stringify(json ?? null);
};
const mapsConverged = async (p, what) => {
    for (let i = 0; i < 50; i++) {
        await settle(20);
        if (mapJson(p.vmA) === mapJson(p.vmB)) return;
    }
    assert.equal(mapJson(p.vmB), mapJson(p.vmA), what);
};
const makeMap = vm => {
    const t = sprite1(vm);
    const tm = vm.runtime.tilemaps;
    const tileset = tm.addTileset(t, {name: '地块', costumeName: t.sprite.costumes[0].name, tileWidth: 16, tileHeight: 16});
    const map = tm.addMap(t, {name: '关卡', cols: 100, rows: 60, layers: ['地面', '装饰']});
    return {t, tm, tileset, map, cell: tm.constructor.makeCell};
};

test('tilemap: a map made on one side arrives on the other, strokes follow', async () => {
    const p = await pair();
    const a = makeMap(p.vmA);
    a.tm.paint(a.t, a.map.layers[0], [[1, 1, a.cell(3, 0)], [70, 40, a.cell(4, 0)]]);
    await mapsConverged(p, 'new map');
    const tB = sprite1(p.vmB);
    const mapB = p.vmB.runtime.tilemaps.mapOf(tB);
    assert.equal(mapB.layers[0].get(70, 40), a.cell(4, 0));
    // 一笔只动一个键
    const table = p.docA.getMap('targets').get(a.t.id).get('tilemap');
    const before = new Map(table.entries());
    a.tm.paint(a.t, a.map.layers[0], [[2, 1, a.cell(5, 0)]]);
    await mapsConverged(p, 'stroke');
    const changed = [...table.keys()].filter(k => table.get(k) !== before.get(k));
    assert.deepEqual(changed, [`c ${a.map.id} ${a.map.layers[0].id} 0 0`]);
    // B 是就地改的：还是原来那张地图对象
    assert.equal(p.vmB.runtime.tilemaps.mapOf(tB), mapB);
    assert.equal(mapB.layers[0].get(2, 1), a.cell(5, 0));
});

test('tilemap: two people painting different chunks both keep their strokes', async () => {
    const p = await pair();
    const a = makeMap(p.vmA);
    await mapsConverged(p, 'new map');
    const tB = sprite1(p.vmB);
    const tmB = p.vmB.runtime.tilemaps;
    const mapB = tmB.mapOf(tB);
    p.net.paused = true;
    a.tm.paint(a.t, a.map.layers[0], [[1, 1, a.cell(3, 0)]]);
    tmB.paint(tB, mapB.layers[0], [[90, 50, a.cell(6, 0)]]);
    tmB.paint(tB, mapB.layers[1], [[1, 1, a.cell(7, 0)]]);
    await settle(60);
    p.net.resume();
    await mapsConverged(p, 'merge');
    assert.equal(a.map.layers[0].get(90, 50), a.cell(6, 0));
    assert.equal(a.map.layers[1].get(1, 1), a.cell(7, 0));
    assert.equal(mapB.layers[0].get(1, 1), a.cell(3, 0));
});

test('tilemap: same chunk painted on both sides converges to one of them', async () => {
    const p = await pair();
    const a = makeMap(p.vmA);
    await mapsConverged(p, 'new map');
    const tB = sprite1(p.vmB);
    const tmB = p.vmB.runtime.tilemaps;
    p.net.paused = true;
    a.tm.paint(a.t, a.map.layers[0], [[1, 1, a.cell(3, 0)]]);
    tmB.paint(tB, tmB.mapOf(tB).layers[0], [[2, 2, a.cell(6, 0)]]);
    await settle(60);
    p.net.resume();
    await mapsConverged(p, 'same chunk');
});

test('tilemap: layers, objects, tile flags, patterns and terrains sync without rebuilding the map', async () => {
    const p = await pair();
    const a = makeMap(p.vmA);
    a.tm.paint(a.t, a.map.layers[0], [[1, 1, a.cell(3, 0)]]);
    await mapsConverged(p, 'new map');
    const tB = sprite1(p.vmB);
    const tmB = p.vmB.runtime.tilemaps;
    const mapB = tmB.mapOf(tB);
    const groundB = mapB.layers[0];
    const top = a.tm.addLayer(a.t, a.map, {name: '顶'});
    a.tm.paint(a.t, top, [[5, 5, a.cell(9, 0)]]);
    a.tm.updateLayer(a.t, a.map, a.map.layers[1], {opacity: 0.4, sort: 'row'});
    const object = a.tm.addMarker(a.t, a.map, {type: '出生点', x: 32, y: 48});
    a.tm.setTile(a.t, a.tileset, 3, {collide: 'solid', name: '砖'});
    a.tm.addTerrain(a.t, a.tileset, {name: '草', mode: 'corner', at: 1});
    a.tm.addPattern(a.t, {name: '树', width: 2, height: 1, tiles: [1, 2], tilesetId: a.tileset.id});
    await mapsConverged(p, 'structure');
    assert.equal(tmB.mapOf(tB), mapB, 'same map object');
    assert.equal(mapB.layers[0], groundB, 'same layer object');
    assert.equal(mapB.layers.length, 3);
    assert.equal(mapB.layers[2].get(5, 5), a.cell(9, 0));
    assert.equal(mapB.layers[1].sort, 'row');
    assert.equal(mapB.markers[0].id, object.id);
    assert.equal(tmB.storeOf(tB).tilesets[0].tagsOf(3), 1);
    assert.equal(tmB.storeOf(tB).patterns[0].name, '树');
    // B 这边改回去也过得来
    tmB.updateMarker(tB, mapB, mapB.markers[0], {x: 96});
    tmB.removeLayer(tB, mapB, mapB.layers[2]);
    await mapsConverged(p, 'back');
    assert.equal(a.map.markers[0].x, 96);
    assert.equal(a.map.layers.length, 2);
});

test('tilemap: adding and removing maps, and removing the last one', async () => {
    const p = await pair();
    const a = makeMap(p.vmA);
    await mapsConverged(p, 'new map');
    const second = a.tm.addMap(a.t, {name: '第二关', cols: 20, rows: 20});
    a.tm.paint(a.t, second.layers[0], [[3, 3, a.cell(2, 0)]]);
    await mapsConverged(p, 'second map');
    const tB = sprite1(p.vmB);
    const tmB = p.vmB.runtime.tilemaps;
    assert.equal(tmB.storeOf(tB).maps.length, 2);
    tmB.removeMap(tB, tmB.storeOf(tB).maps[0]);
    await mapsConverged(p, 'remove map');
    assert.equal(a.tm.storeOf(a.t).maps.length, 1);
    assert.equal(a.tm.storeOf(a.t).maps[0].name, '第二关');
});

test('tilemap: strokes stay out of the workspace undo stack', async () => {
    const p = await pair();
    const undo = new Y.UndoManager([...p.docA.share.values()], {trackedOrigins: new Set([LOCAL])});
    const a = makeMap(p.vmA);
    a.tm.paint(a.t, a.map.layers[0], [[1, 1, a.cell(3, 0)]]);
    await mapsConverged(p, 'new map');
    assert.equal(undo.undoStack.length, 0, 'nothing for the workspace to undo');
});

test('tilemap: a joiner whose copy is stale takes the document, not the other way round', async () => {
    const p = await pair();
    const a = makeMap(p.vmA);
    a.tm.paint(a.t, a.map.layers[0], [[1, 1, a.cell(3, 0)]]);
    await mapsConverged(p, 'new map');
    // 第三个人：VM 里是没有地图的旧作品
    const vmC = makeTestVM();
    await vmC.loadProject(fixture('default.sb3'));
    const docC = new Y.Doc();
    Y.applyUpdate(docC, Y.encodeStateAsUpdate(p.docA), 'net');
    alignIds(vmC, docC);
    const engC = new SyncEngine(vmC, docC, hooks(vmC));
    // 还没落文档就有人报「地图改了」（图集装载完的通知就是这样）：不能拿空的去盖
    engC.noteTilemap(sprite1(vmC).id);
    await settle(30);
    link(p.docA, docC);
    await engC.start();
    await settle(60);
    assert.equal(mapJson(vmC), mapJson(p.vmA));
    assert.equal(a.map.layers[0].get(1, 1), a.cell(3, 0));
});

let failed = 0;
const only = process.env.ONLY;
for (const [name, fn] of tests) {
    if (only && !name.includes(only)) continue;
    try {
        await fn();
        console.log(`ok   ${name}`);
    } catch (e) {
        failed++;
        console.log(`FAIL ${name}\n     ${e.stack.split('\n').slice(0, 4).join('\n     ')}`);
    }
}
if (process.env.DEBUG) {
    await (await import(new URL(`file:///${process.env.DEBUG.replace(/\\/g, '/')}`))).default({pair, sprite1, settle, Y, createScript});
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
process.exit(failed ? 1 : 0);

