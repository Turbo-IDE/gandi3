// 场景名引用的读写：真实 VM（3 个场景）+ 真实 vmProjectSources / VirtualFiles + 真实 gandiScene schema。
//
//   node src/agent/__tests__/sceneRefsWrite.mjs
//
// 写 `gandiScene.switchTo("第二关")` → 存档里是场景 id → 读回是名字 → 改场景名后读回名字跟着变、存档 id 不变；
// 写错场景名被 E_UNKNOWN_SCENE 拒绝，整次写入作废。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {makeSceneProject, quiet} from './sceneFixture.mjs';

quiet();
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const dslBuilt = await build({entryPoints: [path.join(root, 'src/dsl/index.ts')], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent'});
const {exportSchema} = await import(`data:text/javascript;base64,${Buffer.from(dslBuilt.outputFiles[0].contents).toString('base64')}`);
const coreSchema = JSON.parse(fs.readFileSync(path.join(root, 'src/dsl/core-schema.json'), 'utf8'));

const p = await makeSceneProject({shared: false});
const {vm, ids, agent} = p;
await vm.extensionManager.loadExtensionURL('gandiScene');
const extensions = vm.runtime._blockInfo.map(category => ({id: category.id,
    blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo,
    version: category.version, url: category.url}));
const schema = {...coreSchema, ...exportSchema({Blocks: {}, Workspace: class { dispose() {} }}, extensions)};
const files = new agent.VirtualFiles(() => agent.vmProjectSources(vm, {schema: () => schema}),
    (p2, content, guard) => agent.createVmResource(vm, p2, content, undefined, undefined, {commitGuard: guard}));

const setName = (id, name) => vm.renameScene(id, name);
assert.equal(vm.getScenes().find(scene => scene.id === ids.second).name, 'Second');
setName(ids.second, '第二关');
setName(ids.third, '终章');

const main = vm.runtime.scenes.allOriginalTargets().find(target => target.id === ids.cat);
const pageOf = async () => (await files.list()).find(file => file.kind === 'blocks' && file.id.startsWith(`blocks:${ids.cat}:`));
const storedMenus = () => Object.values(main.blocks._blocks).filter(block => block.opcode === 'gandiScene_menu_scenes')
    .map(block => block.fields.scenes.value);
const snapshot = () => JSON.stringify(main.blocks._blocks);

// ---- 1. 写名字 → 存 id → 读回名字 ----
let page = await pageOf();
assert.ok(page, 'the cat has a block page');
const first = await files.read(page.id);
const written = await files.write(page.id, 'when.flagclicked(() => {\n    gandiScene.switchTo("第二关");\n});', first.rev);
assert.deepEqual(storedMenus(), [ids.second], 'the stored menu value is the scene id');
assert.match(written.content, /gandiScene\.switchTo\("第二关"\)/, 'reading back shows the scene name');
assert.ok(!written.content.includes(ids.second), 'the scene id never reaches the reader');

// 同一个场景用 id 前缀、完整 id、忽略大小写写都认，读回统一是名字
for (const ref of [ids.second, ids.second.slice(0, 6)]) {
    const cur = await files.read(page.id);
    const result = await files.write(page.id, `when.flagclicked(() => {\n    gandiScene.switchTo("${ref}");\n});`, cur.rev);
    assert.match(result.content, /switchTo\("第二关"\)/, ref);
    assert.deepEqual(storedMenus(), [ids.second]);
}

// ---- 2. 改场景名：读回名字跟着变，存档 id 不变 ----
const beforeRename = snapshot();
setName(ids.second, '第二章');
const afterRename = await files.read(page.id);
assert.match(afterRename.content, /gandiScene\.switchTo\("第二章"\)/, 'the name follows the rename');
assert.doesNotMatch(afterRename.content, /第二关/);
assert.deepEqual(storedMenus(), [ids.second], 'the stored id is unchanged');
assert.equal(snapshot(), beforeRename, 'a rename touches no block');
// 读到什么写回什么：存档逐字节不变
const echoed = await files.write(page.id, afterRename.content, afterRename.rev);
assert.match(echoed.content, /switchTo\("第二章"\)/);
assert.equal(snapshot(), beforeRename, 'writing the read text back changes nothing');
// 旧名字不再存在
const stale = await files.read(page.id);
await assert.rejects(files.write(page.id, 'gandiScene.switchTo("第二关");', stale.rev), error => {
    assert.equal(error.code, 'E_DSL');
    const codes = (error.details?.diagnostics ?? error.details ?? []).map?.(item => item.code) ?? [];
    assert.ok(codes.includes('E_UNKNOWN_SCENE'), JSON.stringify(error.details));
    return true;
});

// ---- 3. 写错场景名：整次写入作废 ----
page = await pageOf();
const current = await files.read(page.id);
const before = snapshot();
await assert.rejects(files.write(page.id,
    'when.flagclicked(() => {\n    motion.movesteps(99);\n    gandiScene.switchTo("第三关");\n});', current.rev), error => {
    assert.equal(error.code, 'E_DSL');
    const text = JSON.stringify(error.details ?? {}) + error.message;
    assert.match(text, /E_UNKNOWN_SCENE/);
    assert.match(text, /第二章/, 'the error lists the scene names');
    return true;
});
assert.equal(snapshot(), before, 'the rejected write changed nothing, not even the valid block next to it');
assert.equal((await files.read(page.id)).rev, current.rev, 'the page revision did not move');
// check（只读）同样报错、不落地
const checked = await files.check(page.id, 'gandiScene.switchTo("第三关");').catch(error => error);
assert.ok(checked.valid === false || checked.code === 'E_DSL', JSON.stringify(checked).slice(0, 400));
assert.equal(snapshot(), before);

// ---- 4. 卸载的场景也能引用 ----
vm.unloadScene(ids.third);
const afterUnload = await files.read(page.id);
const withUnloaded = await files.write(page.id, 'gandiScene.switchTo("终章");', afterUnload.rev);
assert.match(withUnloaded.content, /switchTo\("终章"\)/);
assert.deepEqual(storedMenus(), [ids.third]);

// ---- 5. VM 不允许场景重名（rename 抛错）：同名回退 id 的情形只会出现在载入的老作品里，由 dsl/__tests__/scene-refs.mjs 覆盖 ----
assert.throws(() => setName(ids.main, '终章'), /已经有叫/);

console.log('Scene refs (agent): write by name, stored id, read back by name, rename follows, bad name rejected atomically and unloaded scenes passed');
