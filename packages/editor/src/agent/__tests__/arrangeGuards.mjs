// arrange 工具：逐页权限（skipped）和撤销前的「用户手动挪过的块不还原」（skippedMoved）。
// 运行：node src/agent/__tests__/arrangeGuards.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const stubEngine = `export const engine = {get vm() { return globalThis.__arrangeTestEngine.vm; }};
export const targetById = id => engine.vm.runtime.getTargetById(id);`;
// arrangeApply 会把整个编辑器拖进来：换成只写 VM 坐标的替身（工作区那一半在浏览器里才有）
const stubApply = `export const liveWorkspaceFor = () => null;
export const schemaLabelOf = () => () => undefined;
export const commitArrange = (blockly, ws, targetId, plan) => {
    const target = globalThis.__arrangeTestEngine.vm.runtime.getTargetById(targetId);
    for (const move of plan.blocks) Object.assign(target.blocks._blocks[move.id], {x: move.to.x, y: move.to.y});
};`;
const bundle = await build({stdin: {contents: `export * from './src/agent/vmProject';
    export * from './src/agent/virtualFiles'; export {arrangeProject} from './src/agent/arrange';`,
    resolveDir: root, loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false,
    logLevel: 'silent', alias: {'@': path.resolve(root, 'src')}, plugins: [{name: 'stubs', setup(b) {
        b.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
        b.onResolve({filter: /^@\/vm\/engine$/}, () => ({path: 'engine-stub', namespace: 'stub'}));
        b.onResolve({filter: /^@[/]blocks[/]arrangeApply$/}, () => ({path: 'apply-stub', namespace: 'stub'}));
        b.onLoad({filter: /.*/, namespace: 'stub'}, args => ({contents: args.path === 'apply-stub' ? stubApply : stubEngine, loader: 'js'}));
    }}]});
const {vmProjectSources, createVmResource, VirtualFiles, arrangeProject} =
    await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const assetTypes = await build({stdin: {contents: `export {installGandiAssetTypes} from './src/vm/gandiAssets';`,
    resolveDir: root, loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false,
    logLevel: 'silent', define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'}});
const {installGandiAssetTypes} = await import(`data:text/javascript;base64,${Buffer.from(assetTypes.outputFiles[0].contents).toString('base64')}`);
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
vm.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(vm.runtime.storage);
globalThis.__arrangeTestEngine = {vm};
globalThis.window = globalThis.window ?? {Blockly: undefined};
try {
    await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
    const sprite = vm.runtime.targets.find(target => target.isOriginal && !target.isStage);
    const files = new VirtualFiles(() => vmProjectSources(vm), (p, text, commitGuard) =>
        createVmResource(vm, p, text, undefined, undefined, {commitGuard}));
    const page = vmProjectSources(vm).find(file => file.id.startsWith(`blocks:${sprite.id}:`));
    const original = await files.read(page.id);
    const hats = ['when.flagclicked(() => {', 'when.keypressed("a", () => {', 'when.keypressed("b", () => {'];
    const source = hats.map((hat, i) => `@at(0, 0) ${hat} looks.say("s${i}"); });`).join('\n');
    await files.write(page.id, source, original.rev);
    const list = vmProjectSources(vm).map(file => ({id: file.id, path: file.path, kind: file.kind}));
    const rootsNow = () => Object.values(sprite.blocks._blocks).filter(block => block.topLevel && !block.shadow);
    // 写入时的自动排布会把脚本摆开：直接改 VM 积木坐标，造出「叠在 (0,0)」的页面（不经过 compileDsl 的排布）
    assert.equal(rootsNow().length, 3, 'three scripts were written');
    for (const block of rootsNow()) Object.assign(block, {x: 0, y: 0});
    assert.equal(new Set(rootsNow().map(block => `${block.x},${block.y}`)).size, 1, 'premise: three scripts stacked at (0,0)');

    // 逐页权限：不让动的页跳过，结果里列出 skipped，位置不变
    const denied = arrangeProject(list, {mode: 'all'}, {allow: file => file.id === page.id ? 'no edit.blocks permission' : null});
    assert.deepEqual(denied.skipped, [{page: page.path, reason: 'no edit.blocks permission'}]);
    assert.equal(new Set(rootsNow().map(block => `${block.x},${block.y}`)).size, 1, 'skipped page was not moved');
    assert.equal(denied.scripts, 0);

    // 排布，然后用户手动挪一块，再撤销：被挪过的那块不还原
    const done = arrangeProject(list, {mode: 'all'}, {});
    assert.ok(!done.skipped);
    assert.ok(new Set(rootsNow().map(block => `${block.x},${block.y}`)).size === 3, 'arranged apart');
    const [moved, ...others] = rootsNow();
    const arrangedAt = others.map(block => [block.id, block.x, block.y]);
    moved.x += 500;
    moved.y += 500;
    const movedAt = [moved.x, moved.y];
    const undone = arrangeProject(list, {undo: true}, {});
    assert.equal(undone.undone, true);
    assert.deepEqual((undone.skippedMoved ?? []).map(item => item.id), [moved.id], JSON.stringify(undone));
    assert.deepEqual([moved.x, moved.y], movedAt, 'the block the user moved keeps the user position');
    for (const [id] of arrangedAt) {
        const block = sprite.blocks._blocks[id];
        assert.deepEqual([block.x, block.y], [0, 0], 'untouched blocks go back to where they were');
    }
    console.log('arrange guards ok');
} finally {
    vm.quit?.();
}
