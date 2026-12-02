// 多场景夹具：真实 VM（scratch-vm 的 make-test-vm）+ 真实 vmProjectSources / VirtualFiles / scenes。
// 不是测试文件：sceneManage.mjs 与 sceneFiles.mjs 共用它。
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

if (typeof globalThis.document === 'undefined') globalThis.document = {hidden: true};
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const require = createRequire(import.meta.url);

let agentPromise;
/** 把 src/agent 里要测的模块打成一个 ESM 包（一个包，FileError 才是同一个类）。 */
export const loadAgent = () => agentPromise ??= (async () => {
    const {outputFiles} = await build({
        stdin: {resolveDir: path.resolve(here, '..'), loader: 'ts', sourcefile: 'entry.ts', contents: `
            export * from './vmProject'; export * from './virtualFiles'; export * from './scenes';
            export * from './turns'; export * from './collabPerms'; export * from './sceneModel';
            export {projectOutline} from './outline'; export {runSceneAction} from './sceneRuntime'; export {searchFiles} from './fileQuery';
            export {segment, sceneDirectory, targetDirectory, sceneError, SHARED_DIRECTORY} from './scenePaths';`},
        bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
        plugins: [{name: 'browser-render-stub', setup(b) {
            b.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
        }}]});
    return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
})();

const stubStorage = vm => {
    const known = new Map();
    vm.runtime.scenes.allOriginalTargets().forEach(target => {
        target.sprite.costumes.concat(target.sprite.sounds).forEach(item => {
            if (item.asset) known.set(item.asset.assetId, item.asset);
        });
    });
    vm.runtime.storage.load = (assetType, md5) => Promise.resolve(known.get(md5) || null);
};
/** 只记账的渲染器：node 里没有 WebGL，造型加载与场景进出场只需要这些方法存在。 */
export const makeRenderer = () => {
    let next = 1;
    const impl = {createDrawable: () => next++, destroyDrawable: () => undefined, createSVGSkin: () => next++,
        createBitmapSkin: () => next++, getSkinSize: () => [10, 10], getSkinRotationCenter: () => [5, 5],
        getFencedPositionOfDrawable: (id, position) => position, getCurrentSkinSize: () => [10, 10], draw: () => undefined};
    return new Proxy(impl, {get: (target, key) => (key in target ? target[key] : () => undefined)});
};
export const blankStageOf = vm => Object.assign({}, JSON.parse(vm.toJSON()).targets.find(target => target.isStage),
    {variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {}});

/**
 * 2~3 个场景的作品：
 *   主场景（入口 / 前台 / 编辑）：舞台 + Sprite1（猫）
 *   Second：舞台 + 一份 Sprite1 的副本（同名，VM 允许跨场景重名）
 *   Third：舞台（可卸载）
 *   跨场景角色 Hud（sceneSet '*'）
 */
export const makeSceneProject = async ({third = true, unloadThird = false, shared = true} = {}) => {
    const agent = await loadAgent();
    const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
    const vm = makeVM();
    await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
    stubStorage(vm);
    vm.attachRenderer(makeRenderer());
    const ids = {main: vm.getScenes()[0].id};
    ids.second = await vm.addScene('Second', blankStageOf(vm));
    if (third) ids.third = await vm.addScene('Third', blankStageOf(vm));
    const cat = vm.runtime.scenes.allOriginalTargets().find(target => !target.isStage);
    ids.cat = cat.id;
    ids.secondCat = await vm.copySpriteToScene(cat.id, ids.second);
    if (third) ids.thirdCat = await vm.copySpriteToScene(cat.id, ids.third);
    if (shared) {
        ids.hud = await vm.copySpriteToScene(cat.id, ids.main);
        vm.runtime.scenes.getTargetInAnyScene(ids.hud).sprite.name = 'Hud';
        vm.setSpriteScenes(ids.hud, '*');
    }
    if (unloadThird && third) vm.unloadScene(ids.third);
    const files = new VirtualFilesFor(agent, vm);
    return {agent, vm, ids, files: files.files, sources: files.sources, create: files.create};
};

class VirtualFilesFor {
    constructor(agent, vm) {
        this.sources = () => agent.vmProjectSources(vm);
        this.create = async (p, content, guard) => agent.createVmResource(vm, p, content, undefined, undefined, {commitGuard: guard});
        this.files = new agent.VirtualFiles(this.sources, this.create);
    }
}

export const quiet = () => {
    // scratch-vm 在没有渲染器 / 音频引擎时会 warn，测试输出里没用
    const warn = console.warn;
    console.warn = (...args) => { if (!/No (audio engine|rendering module)/.test(args.join(' '))) warn(...args); };
};

/** 只有一个场景的作品（第二个场景出现时才会自动装 gandiScene 扩展）。 */
export const makeSingleSceneProject = async () => {
    const agent = await loadAgent();
    const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
    const vm = makeVM();
    await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
    stubStorage(vm);
    vm.attachRenderer(makeRenderer());
    const files = new VirtualFilesFor(agent, vm);
    return {agent, vm, files: files.files, ids: {main: vm.getScenes()[0].id}};
};
