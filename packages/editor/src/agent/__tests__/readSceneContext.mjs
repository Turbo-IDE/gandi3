// 多场景下读写积木页的上下文：场景改名竞态（场景表摘要进页修订号）、取不到本场景舞台时不静默回退、
// 指向看不见的变量的旧引用原样写回（不新建变量、不改指）。真 VM（3 个场景 + 跨场景角色）+ 真 vmProjectSources / VirtualFiles。
//
//   node src/agent/__tests__/readSceneContext.mjs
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

const p = await makeSceneProject({shared: true});
const {vm, ids, agent} = p;
await vm.extensionManager.loadExtensionURL('gandiScene');
const extensions = vm.runtime._blockInfo.map(category => ({id: category.id,
    blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo,
    version: category.version, url: category.url}));
const schema = {...coreSchema, ...exportSchema({Blocks: {}, Workspace: class { dispose() {} }}, extensions)};
const files = new agent.VirtualFiles(() => agent.vmProjectSources(vm, {schema: () => schema}),
    (p2, content, guard) => agent.createVmResource(vm, p2, content, undefined, undefined, {schema: () => schema, commitGuard: guard}));
let passed = 0;
const check = async (name, run) => {await run(); passed++; console.log(`PASS ${name}`);};
const pageOf = async id => (await files.list()).find(file => file.kind === 'blocks' && file.id.startsWith(`blocks:${id}:`));
const main = vm.runtime.scenes.allOriginalTargets().find(target => target.id === ids.cat);
const hud = vm.runtime.scenes.getTargetInAnyScene(ids.hud);
const snapshot = target => JSON.stringify(target.blocks._blocks);

await check('scene renamed between read and write: the stale revision is E_CONFLICT, not a silent re-point to another scene', async () => {
    vm.renameScene(ids.second, 'Level 1');
    const page = await pageOf(ids.cat);
    const first = await files.read(page.id);
    const written = await files.write(page.id, 'when.flagclicked(() => {\n    gandiScene.switchTo("Level 1");\n});', first.rev);
    const stored = () => Object.values(main.blocks._blocks).filter(block => block.opcode === 'gandiScene_menu_scenes')
        .map(block => block.fields.scenes.value);
    assert.deepEqual(stored(), [ids.second]);
    const read = await files.read(page.id);
    assert.match(read.content, /switchTo\("Level 1"\)/);
    // A 改名，B 接手了旧名字
    vm.renameScene(ids.second, 'Level One');
    vm.renameScene(ids.third, 'Level 1');
    const before = snapshot(main);
    await assert.rejects(files.write(page.id, read.content, read.rev), error => {
        assert.equal(error.code, 'E_CONFLICT');
        assert.ok(error.details.changed.includes('sceneNames'), `the conflict names the scene table: ${JSON.stringify(error.details.changed)}`);
        return true;
    });
    assert.equal(snapshot(main), before, 'nothing was written');
    assert.deepEqual(stored(), [ids.second], 'the block still points at the original scene');
    // 重新读：名字跟着变，原样写回无损
    const fresh = await files.read(page.id);
    assert.match(fresh.content, /switchTo\("Level One"\)/);
    assert.notEqual(fresh.rev, read.rev);
    await files.write(page.id, fresh.content, fresh.rev);
    assert.equal(snapshot(main), before);
    void written;
});

await check('a page without scene menu blocks keeps its revision when scenes are renamed', async () => {
    const page = await pageOf(ids.hud);
    const before = (await files.read(page.id)).rev;
    vm.renameScene(ids.second, 'Another name');
    assert.equal((await files.read(page.id)).rev, before);
});

await check('no stage for the sprite\'s scene: read, check and write all fail with E_STAGE_CONTEXT (no silent fallback to the entry stage)', async () => {
    const page = await pageOf(ids.hud);
    const read = await files.read(page.id);
    const entryStage = vm.runtime.scenes.entryStage;
    const before = snapshot(hud);
    vm.runtime.scenes.entryStage = () => undefined;
    try {
        const missing = error => error.code === 'E_STAGE_CONTEXT' && /stage of scene/.test(error.message);
        await assert.rejects(files.read(page.id), missing);
        await assert.rejects(files.check(page.id, read.content), missing);
        await assert.rejects(files.write(page.id, read.content, read.rev), missing);
    } finally { vm.runtime.scenes.entryStage = entryStage; }
    assert.equal(snapshot(hud), before);
    // 恢复后一切如常
    const again = await files.read(page.id);
    assert.equal(again.rev, read.rev);
    await files.write(page.id, again.content, again.rev);
});

await check('a block that references a variable id nobody can see: written back unchanged, no new variable, a warning says so', async () => {
    for (const target of [hud, main]) {
        const table = target.blocks._blocks;
        const set = `orphan-${target.id}`;
        const value = `orphan-v-${target.id}`;
        table[value] = {id: value, opcode: 'text', parent: set, next: null, shadow: true, topLevel: false, inputs: {},
            fields: {TEXT: {name: 'TEXT', value: '1'}}};
        table[set] = {id: set, opcode: 'data_setvariableto', parent: null, next: null, shadow: false, topLevel: true, x: 400, y: 400,
            fields: {VARIABLE: {name: 'VARIABLE', value: 'lives', id: 'SCENE_B_STAGE_VAR', variableType: ''}},
            inputs: {VALUE: {name: 'VALUE', block: value, shadow: value}}};
        target.blocks._scripts.push(set);
        target.blocks.resetCache();
        const page = await pageOf(target.id);
        const read = await files.read(page.id);
        assert.match(read.content, /lives = 1/);
        const before = snapshot(target);
        const stageBefore = JSON.stringify(Object.keys(vm.runtime.getTargetForStage().variables).sort());
        const sprite = Object.keys(target.variables).sort();
        const written = await files.write(page.id, read.content, read.rev);
        assert.equal(snapshot(target), before, 'block table byte-identical');
        assert.equal(table[set].fields.VARIABLE.id, 'SCENE_B_STAGE_VAR');
        assert.deepEqual(Object.keys(target.variables).sort(), sprite, 'no sprite variable was created');
        assert.equal(JSON.stringify(Object.keys(vm.runtime.getTargetForStage().variables).sort()), stageBefore);
        assert.ok((written.warnings ?? []).some(item => item.code === 'W_VARIABLE_NOT_VISIBLE'), JSON.stringify(written.warnings));
    }
});

console.log(`${passed} scene-context read/write checks passed`);
