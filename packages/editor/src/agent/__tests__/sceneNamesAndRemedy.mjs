// 大纲 / 搜索里的场景名显示，以及读卸载场景内容文件的补救文案。真实 VM（3 个场景）+ 真实 gandiScene schema。
//
//   node src/agent/__tests__/sceneNamesAndRemedy.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {makeSceneProject, makeSingleSceneProject, quiet} from './sceneFixture.mjs';

quiet();
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const dslBuilt = await build({entryPoints: [path.join(root, 'src/dsl/index.ts')], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent'});
const {exportSchema} = await import(`data:text/javascript;base64,${Buffer.from(dslBuilt.outputFiles[0].contents).toString('base64')}`);
const coreSchema = JSON.parse(fs.readFileSync(path.join(root, 'src/dsl/core-schema.json'), 'utf8'));
const schemaOf = vm => {
    const extensions = vm.runtime._blockInfo.map(category => ({id: category.id,
        blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo,
        version: category.version, url: category.url}));
    return {...coreSchema, ...exportSchema({Blocks: {}, Workspace: class { dispose() {} }}, extensions)};
};
const filesOf = (agent, vm, schema) => new agent.VirtualFiles(() => agent.vmProjectSources(vm, {schema: () => schema}),
    (p2, content, guard) => agent.createVmResource(vm, p2, content, undefined, undefined, {commitGuard: guard}));
const summaries = outline => outline.targets.flatMap(row => row.scripts.map(script => script.summary));
const searchAdapter = files => ({assertCurrent: () => files.assertCurrent(), sourceList: () => files.sourceList(),
    revisionNow: file => files.revisionNow(file), getProjectRevision: () => 'g1'});

// ---- 1. 三场景：大纲与搜索显示场景名 ----
{
    const p = await makeSceneProject({shared: false});
    const {vm, ids, agent} = p;
    await vm.extensionManager.loadExtensionURL('gandiScene');
    vm.renameScene(ids.second, '第二关');
    vm.renameScene(ids.third, '终章');
    const schema = schemaOf(vm);
    const files = filesOf(agent, vm, schema);
    const page = (await files.list()).find(file => file.kind === 'blocks' && file.id.startsWith(`blocks:${ids.cat}:`));
    const cur = await files.read(page.id);
    await files.write(page.id, 'when.flagclicked(() => {\n    gandiScene.switchTo("第二关");\n});', cur.rev);

    const outline = agent.projectOutline(vm, schema);
    const hit = summaries(outline).find(text => text.includes('gandiScene.switchTo'));
    assert.ok(hit, `outline lists the script: ${JSON.stringify(summaries(outline))}`);
    assert.match(hit, /switchTo\("第二关"\)/, 'outline shows the scene name');
    assert.ok(!hit.includes(ids.second), 'outline never shows the raw scene id');

    const found = await agent.searchFiles(searchAdapter(files), {query: 'switchTo', kind: 'blocks'});
    const text = JSON.stringify(found);
    assert.match(text, /switchTo\(\\"第二关\\"\)/, 'search snippets show the scene name');
    assert.ok(!text.includes(ids.second), 'search never shows the raw scene id');

    // ---- 2. 同名回退完整 id（老作品里可能出现；VM 不允许改名重名，直接改记录） ----
    vm.runtime.scenes.get(ids.third).name = '第二关';
    const dup = agent.projectOutline(vm, schema);
    const dupHit = summaries(dup).find(item => item.includes('gandiScene.switchTo'));
    assert.ok(dupHit.includes(ids.second), `ambiguous name falls back to the full id: ${dupHit}`);
    assert.ok(!/switchTo\("第二关"\)/.test(dupHit));
}

// ---- 3. 单场景作品：输出不变（没有场景引用，摘要里不出现场景相关内容） ----
{
    const p = await makeSingleSceneProject();
    const schema = schemaOf(p.vm);
    const files = filesOf(p.agent, p.vm, schema);
    const cat = (await files.list()).find(file => file.kind === 'blocks');
    await files.write(cat.id, 'when.flagclicked(() => {\n    motion.movesteps(10);\n});', (await files.read(cat.id)).rev);
    const outline = p.agent.projectOutline(p.vm, schema);
    const all = summaries(outline);
    assert.ok(all.some(item => item.includes('movesteps(10)')) && all.every(item => !/gandiScene|scene/i.test(item)), JSON.stringify(all));
}

// ---- 4. E_SCENE_UNLOADED：文案指向 host-stage，不再说后台 load 能行 ----
{
    const p = await makeSceneProject({unloadThird: true});
    const {vm, ids, agent, files} = p;
    const third = vm.getScenes().find(scene => scene.id === ids.third);
    const dir = agent.sceneDirectory(third);
    const error = await files.read(`${dir}/Sprite1~abcdef/main.js`).catch(e => e);
    assert.equal(error.code, 'E_SCENE_UNLOADED');
    for (const text of [error.message, error.details.hint, error.details.fix]) {
        assert.match(text, /host-stage/);
        assert.match(text, /confirmHostStage/);
    }
    assert.match(error.message, /background runner/);
    assert.match(error.details.hint, /changes the project the user is looking at/);
    assert.match(error.details.fix, /a plain load only affects the background runner/);
    assert.equal(error.details.scene, ids.third);

    // 实测：在 host-stage（这里桩成同一个 vm）上 load 之后，编辑器里的文件可读，前台与编辑场景不动
    assert.equal(vm.runtime.scenes.get(ids.third).state, 'unloaded');
    const view = () => [vm.runtime.scenes.editingId, vm.runtime.scenes.currentId];
    const before = view();
    await agent.runSceneAction(vm, {action: 'load', scene: 'Third'}, {hostStage: true});
    assert.deepEqual(view(), before, 'loading on host-stage does not switch the editing or foreground scene');
    const listed = (await files.list()).filter(file => file.path.startsWith(`${dir}/`));
    const main = listed.find(file => file.path.endsWith('/stage/main.js'));
    assert.ok(main, 'after the host-stage load the scene content files are listed');
    assert.equal(typeof (await files.read(main.id)).content, 'string', 'and readable');
}

console.log('Scene names in outline/search and the unloaded-scene remedy passed');
