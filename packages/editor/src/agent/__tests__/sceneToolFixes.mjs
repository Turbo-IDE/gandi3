// 独立复核发现的多场景工具层问题的回归测试（真实 VM；回收站用真实的 rememberSprite，只把 IndexedDB 换成内存）：
//   B1 删除休眠场景时角色进回收站且能恢复；无法回收的在结果和 dry-run 里明说
//   B2 还原点先存、存成功才登记；存失败时操作不执行；失败且作品没动就撤销登记；改了一半抛错仍留着还原点
//   B4 删除入口场景时新入口只能是已加载的场景
//   B6 delete / set_variable_scope 的协作权限
//   S1 scene_edit 同队列、并发不交错
//   S2 set_variable_scope 在存还原点之前挡掉「不是这个场景 / 角色的变量」
//   S3 move / copy 角色与创建同一套重名规则（含跨场景角色），改名并告知
//   S4 ref 字段
//
//   node src/agent/__tests__/sceneToolFixes.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {blankStageOf, makeSceneProject, quiet} from './sceneFixture.mjs';

quiet();
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const rejectsWith = async (promise, code, message) => {
    await assert.rejects(promise, error => {
        assert.equal(error.code, code, `${message ?? ''} expected ${code}, got ${error.code}: ${error.message}`);
        return true;
    });
};

/** 真实的 src/trash/bin.ts：引擎换成可指向测试 VM 的对象，回收站存储换成内存。 */
const loadBin = async () => {
    const {outputFiles} = await build({stdin: {resolveDir: path.resolve(here, '..'), loader: 'ts', sourcefile: 'bin-entry.ts',
        contents: "export {rememberSprite, restoreTrash} from '@/trash/bin'; export {engine} from '@/vm/engine'; export {items} from '@/trash/store';"},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    plugins: [{name: 'trash-stubs', setup(b) {
        const virtual = (filter, contents) => {
            b.onResolve({filter}, args => ({path: args.path, namespace: 'stub'}));
            b.onLoad({filter, namespace: 'stub'}, () => ({contents, loader: 'js'}));
        };
        virtual(/^@\/vm\/engine$/, 'export const engine = {vm: null, storage: {AssetType: {}}};');
        virtual(/^@\/vm\/upload$/, 'export const storeAsset = () => ({});');
        virtual(/^@\/i18n$/, 'export const t = text => text;');
        virtual(/^@\/ui\/toast$/, 'export const toast = {info() {}, success() {}, error() {}};');
        b.onResolve({filter: /^(\.\/store|@\/trash\/store)$/}, () => ({path: 'trash-store', namespace: 'stub'}));
        b.onLoad({filter: /^trash-store$/, namespace: 'stub'}, () => ({loader: 'js', contents: `
            export const items = [];
            export const putTrash = async row => { items.push({...row, id: 'trash-' + items.length}); };
            export const getTrash = async id => items.find(row => row.id === id);
            export const dropTrash = async id => { const at = items.findIndex(row => row.id === id); if (at >= 0) items.splice(at, 1); };`}));
    }}]});
    return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
};
const bin = await loadBin();

const saver = (log, failures = 0) => {
    let left = failures;
    return async label => {
        if (left > 0) { left--; throw new Error('storage is full'); }
        log.push(label);
        return {id: `rp-${log.length}`};
    };
};

// ---------------------------------------------------------------- B1 休眠场景的角色进回收站，真实 rememberSprite
{
    const p = await makeSceneProject();
    const {vm, agent, ids} = p;
    bin.engine.vm = vm;
    const second = vm.runtime.scenes.get(ids.second);
    assert.equal(second.state, 'dormant');
    assert.equal(vm.runtime.getTargetById(ids.secondCat), undefined, 'a dormant scene sprite is not in runtime.targets');
    const hooks = {blankStage: () => blankStageOf(vm), recycleSprite: bin.rememberSprite};
    const done = await agent.sceneEdit(vm, {action: 'delete', scene: 'Second', confirm: true}, hooks);
    assert.deepEqual(done.recycledSprites, ['Sprite1'], 'the dormant scene sprite went to the recycle bin');
    assert.equal(done.notRecycled, undefined);
    assert.equal(done.warning, undefined);
    assert.equal(bin.items.length, 1);
    assert.equal(bin.items[0].kind, 'sprite');
    assert.equal(bin.items[0].name, 'Sprite1');
    assert.ok(bin.items[0].blob.size > 100, 'a real sprite3 package');
    // and it can be restored: the package comes back as a sprite
    const before = vm.runtime.scenes.allOriginalTargets().filter(target => !target.isStage).length;
    await bin.restoreTrash(bin.items[0].id);
    const after = vm.runtime.scenes.allOriginalTargets().filter(target => !target.isStage).length;
    assert.equal(after, before + 1, 'restored from the recycle bin');
    assert.equal(bin.items.length, 0);
}

// ---------------------------------------------------------------- B1 回收失败不静默：notRecycled、warning、dry-run 预告
{
    const p = await makeSceneProject({unloadThird: true});
    const {vm, agent} = p;
    const named = ['Sprite1'];
    // dry run of an unloaded scene already says its sprites cannot be recycled
    const dry = await agent.sceneEdit(vm, {action: 'delete', scene: 'Third'}, {recycleSprite: () => assert.fail('dry run recycles nothing')});
    assert.match(dry.warning, /NOT be put in the recycle bin/);
    assert.deepEqual(dry.notRecycled.map(item => item.name), named);
    // confirmed: listed with a reason, plus a warning
    const gone = await agent.sceneEdit(vm, {action: 'delete', scene: 'Third', confirm: true}, {recycleSprite: () => assert.fail('nothing exportable')});
    assert.deepEqual(gone.notRecycled.map(item => item.name), named);
    assert.match(gone.notRecycled[0].reason, /unloaded/);
    assert.match(gone.warning, /restore point/);
    // a loaded scene whose sprite the bin refuses (false) or throws on
    const q = await makeSceneProject();
    const refused = await q.agent.sceneEdit(q.vm, {action: 'delete', scene: 'Second', confirm: true}, {recycleSprite: () => false});
    assert.deepEqual(refused.recycledSprites, []);
    assert.equal(refused.notRecycled[0].name, 'Sprite1');
    assert.match(refused.warning, /NOT put in the recycle bin/);
    const r = await makeSceneProject();
    const threw = await r.agent.sceneEdit(r.vm, {action: 'delete', scene: 'Second', confirm: true}, {recycleSprite: () => { throw new Error('disk quota'); }});
    assert.match(threw.notRecycled[0].reason, /disk quota/);
    assert.equal(threw.deleted, true, 'the delete itself still goes ahead');
    // no recycle bin at all
    const s = await makeSceneProject();
    const dryNone = await s.agent.sceneEdit(s.vm, {action: 'delete', scene: 'Second'}, {});
    assert.match(dryNone.warning, /no recycle bin/);
}

// ---------------------------------------------------------------- B2 还原点先存；存失败 = 操作不执行、不登记
{
    const p = await makeSceneProject();
    const {vm, agent, files, ids} = p;
    const turns = new agent.TurnLog(files);
    const log = [];
    const deps = failures => ({turns, blankStage: () => blankStageOf(vm), recycleSprite: () => true, saveRestorePoint: saver(log, failures)});
    turns.begin('scenes');
    const failing = deps(1);
    await rejectsWith(agent.runSceneEdit(vm, {action: 'delete', scene: 'Second', confirm: true}, failing), 'E_RESTORE_POINT_FAILED');
    assert.equal(vm.getScenes().length, 3, 'the delete did not run');
    assert.equal(turns.list()[0].sceneOperations, undefined, 'nothing registered');
    assert.equal(turns.hasSceneOperation(), false);
    try { await agent.runSceneEdit(vm, {action: 'rename', scene: 'Second', name: 'X'}, deps(1)); } catch (error) {
        assert.match(error.message, /storage is full/);
        assert.match(error.message, /NOT run/);
    }
    // the retry works and the restore point is really there
    const ok = await agent.runSceneEdit(vm, {action: 'delete', scene: 'Second', confirm: true}, failing);
    assert.equal(ok.deleted, true);
    assert.equal(log.length, 1);
    assert.equal(turns.list()[0].restorePoint, 'rp-1', 'the retry saved its restore point');
    assert.deepEqual(turns.list()[0].sceneOperations, ['delete']);
    await assert.rejects(turns.undo(undefined, files), error => {
        assert.equal(error.code, 'E_UNDO_SCENE_OPS');
        assert.equal(error.details.restorePoint, 'rp-1', 'undo_turn points at a restore point that exists');
        return true;
    });
    void ids;
}

// ---------------------------------------------------------------- B2 失败且作品没动：撤销登记，不锁 undo_turn；改了一半抛错：保留还原点
{
    const p = await makeSceneProject();
    const {vm, agent, files} = p;
    const turns = new agent.TurnLog(files);
    const log = [];
    turns.begin('scenes');
    const boom = {turns, blankStage: () => { throw new Error('boom'); }, saveRestorePoint: saver(log)};
    await rejectsWith(agent.runSceneEdit(vm, {action: 'create', name: 'Fresh'}, boom), 'E_SCENE');
    assert.equal(vm.getScenes().length, 3);
    assert.equal(turns.list()[0].sceneOperations, undefined, 'a failed operation that changed nothing is not registered');
    assert.equal(turns.list()[0].restorePoint, undefined);
    assert.equal(log.length, 1, 'the restore point was saved before the attempt');
    // undo_turn is not locked: a file-less turn simply undoes
    const clean = await turns.undo(undefined, files);
    assert.equal(clean.skipped.length, 0);

    // edit and dry runs never save anything
    turns.begin('views');
    await agent.runSceneEdit(vm, {action: 'delete', scene: 'Second'}, {turns, saveRestorePoint: saver(log), recycleSprite: () => true});
    await agent.runSceneEdit(vm, {action: 'edit', scene: 'Second'}, {turns, saveRestorePoint: saver(log)});
    assert.equal(log.length, 1);
    vm.setEditingScene(vm.getScenes()[0].id);

    // changed halfway: the operation threw after the scene was gone -> the registration and restore point stay
    turns.begin('half');
    let armed = false;
    const half = {turns, saveRestorePoint: saver(log), recycleSprite: () => true,
        check: () => { if (armed && vm.getScenes().length === 2) throw new Error('cancelled halfway'); }};
    armed = true;
    await assert.rejects(agent.runSceneEdit(vm, {action: 'delete', scene: 'Second', confirm: true}, half), /cancelled halfway/);
    assert.equal(vm.getScenes().length, 2, 'the scene is gone');
    assert.deepEqual(turns.list().at(-1).sceneOperations, ['delete'], 'still registered: the project did change');
    assert.equal(turns.list().at(-1).restorePoint, 'rp-2');
}

// ---------------------------------------------------------------- B4 删除入口场景：新入口只能是已加载场景
{
    // [Third (unloaded), 主场景 (entry, foreground), Second]
    const p = await makeSceneProject({unloadThird: true});
    const {vm, agent, ids} = p;
    vm.reorderScene(ids.third, 0);
    assert.deepEqual(vm.getScenes().map(scene => scene.name), ['Third', '主场景', 'Second']);
    const dry = await agent.sceneEdit(vm, {action: 'delete', scene: '主场景'}, {});
    assert.equal(dry.willDelete.entrySceneMovesTo, 'Second', 'the dry run names the real new entry, not the unloaded first scene');
    assert.equal(dry.willDelete.foregroundMovesTo, 'Second');
    const done = await agent.sceneEdit(vm, {action: 'delete', scene: '主场景', confirm: true}, {recycleSprite: () => true});
    assert.equal(done.entryScene.name, 'Second');
    assert.equal(done.entrySceneMovedTo, 'Second');
    assert.equal(done.foregroundScene.name, 'Second');
    assert.equal(done.scenes.find(row => row.name === 'Third').state, 'unloaded');
    assert.equal(vm.runtime.scenes.entryId, ids.second);

    // no loaded scene left to take over: refused before anything changes
    const q = await makeSceneProject({unloadThird: true});
    q.vm.unloadScene(q.ids.second);
    const calls = [];
    for (const confirm of [undefined, true]) {
        await rejectsWith(q.agent.sceneEdit(q.vm, {action: 'delete', scene: '主场景', ...(confirm ? {confirm} : {})},
            {beforeEdit: action => calls.push(action)}), 'E_SCENE_ENTRY_STATE');
    }
    assert.equal(q.vm.getScenes().length, 3);
    assert.deepEqual(calls, []);
    assert.equal(q.vm.runtime.scenes.entryId, q.ids.main);

    // deleting the entry scene when it is not the foreground one
    const r = await makeSceneProject();
    r.vm.runtime.scenes.switchTo(r.ids.second, {source: 'editor'});
    const gone = await r.agent.sceneEdit(r.vm, {action: 'delete', scene: '主场景', confirm: true}, {recycleSprite: () => true});
    assert.equal(gone.entryScene.name, 'Second');
}

// ---------------------------------------------------------------- B6 / 权限补测
{
    const {assertScenePermission, scenePermissions} = (await makeSceneProject()).agent;
    assert.deepEqual(scenePermissions('delete'), ['edit.scenes', 'edit.sprites', 'edit.blocks']);
    assert.deepEqual(scenePermissions('set_variable_scope'), ['edit.scenes', 'edit.blocks']);
    const missing = (action, perms) => {
        try { assertScenePermission(action, {joining: false, collab: true, perms}); return null; } catch (error) {
            assert.equal(error.code, 'E_PERM'); return error;
        }
    };
    const refused = missing('delete', ['edit.scenes', 'edit.sprites']);
    assert.equal(refused.details.missingPermission, 'edit.blocks', 'delete without edit.blocks is refused before anything runs');
    assert.match(refused.message, /scene-switch blocks/);
    assert.equal(missing('set_variable_scope', ['edit.scenes']).details.missingPermission, 'edit.blocks');
    assert.equal(missing('set_variable_scope', ['edit.blocks']).details.missingPermission, 'edit.scenes');
    assert.equal(missing('delete', ['edit.scenes', 'edit.sprites', 'edit.blocks']), null);
}

// ---------------------------------------------------------------- S1 并发 scene_edit 走同一把队列
{
    const p = await makeSceneProject();
    const {vm, agent, files} = p;
    const recycled = [];
    const hooks = {blankStage: () => blankStageOf(vm), recycleSprite: id => { recycled.push(id); return true; }};
    const run = args => files.exclusive(() => agent.sceneEdit(vm, args, hooks));
    const created = await Promise.allSettled([run({action: 'create', name: 'N'}), run({action: 'create', name: 'N'})]);
    assert.deepEqual(created.map(item => item.status), ['fulfilled', 'rejected']);
    assert.equal(created[0].value.name, 'N');
    assert.equal(created[1].reason.code, 'E_SCENE_NAME_TAKEN', 'the second create is told the truth instead of reporting N while creating N2');
    assert.equal(vm.getScenes().filter(scene => scene.name.startsWith('N')).length, 1);
    const deleted = await Promise.allSettled([run({action: 'delete', scene: 'Second', confirm: true}), run({action: 'delete', scene: 'Second', confirm: true})]);
    assert.deepEqual(deleted.map(item => item.status), ['fulfilled', 'rejected']);
    assert.equal(deleted[1].reason.code, 'E_UNKNOWN_SCENE', 'the second delete finds nothing to delete');
    assert.equal(recycled.length, 1, 'the sprites were recycled once');
    // the queue keeps going after a rejection
    const after = await run({action: 'rename', scene: 'N', name: 'M'});
    assert.equal(after.changed, true);
}

// ---------------------------------------------------------------- S2 变量作用域在存还原点之前预检
{
    const p = await makeSceneProject();
    const {vm, agent, ids, files} = p;
    const list = await files.list();
    const page = list.find(file => file.kind === 'blocks' && file.id.startsWith(`blocks:${ids.cat}:`));
    const fresh = await files.read(page.id);
    await files.write(page.id, 'const p1 = stage.variable("p1", 7);\nwhen.flagclicked(() => { p1 = 8; });', fresh.rev);
    const p1 = Object.keys(vm.runtime.getTargetForStage().variables).find(id => vm.runtime.getTargetForStage().variables[id].name === 'p1');
    vm.setVariableScope(p1, 'scene'); // 编辑场景 = 主场景：p1 是主场景的场景变量
    assert.equal(vm.getVariableScope(p1), 'scene');
    const calls = [];
    const hooks = {blankStage: () => blankStageOf(vm), beforeEdit: action => calls.push(action)};
    const wrongHome = {action: 'set_variable_scope', variable: 'p1', scope: 'global', scene: 'Second', confirm: true};
    await assert.rejects(agent.sceneEdit(vm, wrongHome, hooks), error => {
        assert.equal(error.code, 'E_VARIABLE_SCOPE');
        assert.equal(error.details.belongsToScene, '主场景');
        assert.match(error.message, /scene variable of scene "主场景"/);
        return true;
    });
    assert.deepEqual(calls, [], 'rejected before any restore point');
    assert.equal(vm.getVariableScope(p1), 'scene');
    // through runSceneEdit: no restore point, nothing registered, undo_turn stays free
    const turns = new agent.TurnLog(files);
    turns.begin('vars');
    const log = [];
    await rejectsWith(agent.runSceneEdit(vm, wrongHome, {turns, saveRestorePoint: saver(log)}), 'E_VARIABLE_SCOPE');
    assert.deepEqual(log, []);
    assert.equal(turns.list()[0].sceneOperations, undefined);
    // the right scene works
    const right = await agent.sceneEdit(vm, {...wrongHome, scene: '主场景'}, hooks);
    assert.equal(right.changed, true);
    assert.equal(vm.getVariableScope(p1), 'global');

    assert.deepEqual(calls, ['set_variable_scope'], 'the correct call did save a restore point');
    calls.length = 0;
    // local -> local: already that sprite's / belongs to another sprite
    vm.setVariableScope(p1, 'local', {targetId: ids.cat});
    assert.equal(vm.getVariableScope(p1), 'local');
    const same = await agent.sceneEdit(vm, {action: 'set_variable_scope', variable: p1, scope: 'local', sprite: ids.cat, confirm: true}, hooks);
    assert.equal(same.changed, false);
    await assert.rejects(agent.sceneEdit(vm, {action: 'set_variable_scope', variable: p1, scope: 'local', sprite: ids.secondCat, confirm: true}, hooks), error => {
        assert.equal(error.code, 'E_VARIABLE_SCOPE');
        assert.match(error.message, /already belongs to sprite/);
        assert.doesNotMatch(error.message, /cloud/);
        return true;
    });
    assert.deepEqual(calls, []);
}

// ---------------------------------------------------------------- S3 move / copy 与同场景重名规则一致（含跨场景角色）
{
    const p = await makeSceneProject();
    const {vm, agent, ids} = p;
    const hooks = {blankStage: () => blankStageOf(vm)};
    // Second 里一个叫 Hud 的普通角色（主场景里有同名的跨场景角色 Hud）
    vm.runtime.scenes.getTargetInAnyScene(ids.secondCat).sprite.name = 'Hud'; // renameSprite would already refuse the shared name
    assert.equal(vm.runtime.scenes.getTargetInAnyScene(ids.secondCat).getName(), 'Hud');
    const moved = await agent.sceneEdit(vm, {action: 'move_sprite', sprite: ids.secondCat, scene: '主场景'}, hooks);
    assert.deepEqual(moved.renamed, {from: 'Hud', to: 'Hud2'}, 'a cross-scene Hud already shows in the main scene');
    assert.equal(moved.renamedTo, 'Hud2');
    assert.match(moved.note, /cross-scene sprites count/);
    const names = agent.listScenes(vm).scenes[0].sprites.map(item => item.name);
    assert.equal(new Set(names).size, names.length, `no duplicate names in the main scene: ${names}`);
    // copy: same rule
    const q = await makeSceneProject();
    q.vm.runtime.scenes.getTargetInAnyScene(q.ids.secondCat).sprite.name = 'Hud';
    const copied = await q.agent.sceneEdit(q.vm, {action: 'copy_sprite', sprite: q.ids.secondCat, scene: '主场景'}, {});
    assert.deepEqual(copied.renamed, {from: 'Hud', to: 'Hud2'});
    assert.equal(copied.copyName, 'Hud2');
    const names2 = q.agent.listScenes(q.vm).scenes[0].sprites.map(item => item.name);
    assert.equal(new Set(names2).size, names2.length, `no duplicate names after copy: ${names2}`);
    // the VM's own numbering is reported through the same field; a free name reports nothing
    const r = await makeSceneProject();
    const numbered = await r.agent.sceneEdit(r.vm, {action: 'copy_sprite', sprite: r.ids.cat, scene: 'Second'}, {});
    assert.deepEqual(numbered.renamed, {from: 'Sprite1', to: 'Sprite2'});
    r.vm.runtime.scenes.getTargetInAnyScene(r.ids.thirdCat).sprite.name = 'Zed';
    const free = await r.agent.sceneEdit(r.vm, {action: 'move_sprite', sprite: r.ids.thirdCat, scene: 'Second'}, {});
    assert.equal(free.renamed, undefined);
    assert.equal(free.renamedTo, undefined);
}

// ---------------------------------------------------------------- S4 / 其它 低优先级
{
    const p = await makeSceneProject({unloadThird: true});
    const {vm, agent, ids} = p;
    const listing = agent.listScenes(vm);
    assert.deepEqual(listing.scenes.map(row => row.ref), ['主场景', 'Second', 'Third'], 'a unique plain name is its own ref');
    // names that cannot go in front of an unquoted colon get a quoted id prefix
    await agent.sceneEdit(vm, {action: 'rename', scene: 'Second', name: 'Level: 2'}, {});
    await agent.sceneEdit(vm, {action: 'rename', scene: 'Third', name: 'two words'}, {});
    const renamed = agent.listScenes(vm).scenes;
    assert.equal(renamed[1].ref, `"${ids.second.slice(0, 6)}"`);
    assert.equal(renamed[2].ref, `"${ids.third.slice(0, 6)}"`);
    const edited = await agent.sceneEdit(vm, {action: 'reorder', scene: 'two words', index: 0}, {});
    assert.ok(edited.scenes.every(row => typeof row.ref === 'string' && row.ref), 'scene_edit results carry ref too');
    // control characters and long names are rejected
    await rejectsWith(agent.sceneEdit(vm, {action: 'rename', scene: '主场景', name: 'a\nb'}, {}), 'E_SCENE_NAME');
    await rejectsWith(agent.sceneEdit(vm, {action: 'rename', scene: '主场景', name: 'a\tb'}, {}), 'E_SCENE_NAME');
    await rejectsWith(agent.sceneEdit(vm, {action: 'create', name: 'x\u0007y'}, {blankStage: () => blankStageOf(vm)}), 'E_SCENE_NAME');
    // module sprites cannot change their scene list
    const target = vm.runtime.scenes.getTargetInAnyScene(ids.secondCat);
    target.isModule = true;
    await rejectsWith(agent.sceneEdit(vm, {action: 'set_sprite_scenes', sprite: ids.secondCat, scenes: '*'}, {}), 'E_SPRITE_MODULE');
}

console.log('scene tool review fixes: recycle bin for dormant scenes, restore point order, entry hand-over, permissions, serialisation, variable-scope precheck, sprite names, ref passed');
process.exit(0);
