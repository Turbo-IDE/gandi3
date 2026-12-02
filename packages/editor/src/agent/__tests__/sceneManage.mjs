// list_scenes / scene_edit：真实 VM（2~3 个场景，含共享角色、卸载场景）上的每个动作、每个拒绝码、confirm、pathMap、
// 权限先于执行、还原点与 undo_turn 的语义、不切换用户视野。
import assert from 'node:assert/strict';
import {blankStageOf, makeSceneProject, makeSingleSceneProject, quiet} from './sceneFixture.mjs';

quiet();
const view = vm => ({editing: vm.runtime.scenes.editingId, foreground: vm.runtime.scenes.currentId,
    editingTarget: vm.editingTarget?.id ?? null});
const tables = vm => vm.runtime.scenes.scenes.map(scene => Object.getOwnPropertyNames(vm.runtime.scenes.stageOfScene(scene).variables).sort());
const assertTablesAgree = (vm, message) => {
    const all = tables(vm);
    for (const names of all) assert.deepEqual(names, all[0], `${message}: variable tables disagree`);
};
const rejectsWith = async (promise, code, message) => {
    await assert.rejects(promise, error => {
        assert.equal(error.code, code, `${message ?? ''} expected ${code}, got ${error.code}: ${error.message}`);
        return true;
    });
};
const hooksFor = (vm, extra = {}) => ({blankStage: () => blankStageOf(vm), ...extra});

// ---------------------------------------------------------------- list_scenes
{
    const p = await makeSceneProject({unloadThird: true});
    const {vm, agent, ids} = p;
    const listing = agent.listScenes(vm);
    assert.equal(listing.count, 3);
    assert.deepEqual(listing.scenes.map(scene => [scene.name, scene.state, scene.order]), [['主场景', 'live', 0], ['Second', 'dormant', 1], ['Third', 'unloaded', 2]]);
    const [main, second, third] = listing.scenes;
    assert.equal(main.isEntry, true); assert.equal(main.isForeground, true); assert.equal(main.isEditing, true);
    assert.equal(second.isEntry, false); assert.equal(second.isForeground, false); assert.equal(second.isEditing, false);
    assert.equal(main.path, agent.sceneDirectory({id: ids.main, name: '主场景'}));
    assert.deepEqual(main.sprites.map(item => [item.name, item.shared]), [['Sprite1', false], ['Hud', true]]);
    assert.deepEqual(second.sprites.map(item => [item.name, item.shared]), [['Sprite1', false], ['Hud', true]]);
    assert.deepEqual(third.sprites.map(item => [item.name, item.shared]), [['Sprite1', false], ['Hud', true]], 'the unloaded scene still names its sprites');
    assert.ok(main.sprites[0].path.startsWith(`${main.path}/Sprite1~`));
    assert.ok(main.sprites[1].path.startsWith(`${agent.SHARED_DIRECTORY}/Hud~`));
    assert.equal(main.stage.path, `${main.path}/stage`);
    assert.equal(main.threadCount, 0); assert.equal(main.cloneCount, 0); assert.equal(typeof main.paused, 'boolean'); assert.equal(typeof main.receivesInput, 'boolean');
    assert.deepEqual(listing.sharedSprites.map(item => [item.name, item.id, item.scenes]), [['Hud', ids.hud, '*']]);
    assert.equal(listing.entryScene.id, ids.main); assert.equal(listing.editingScene.id, ids.main); assert.equal(listing.foregroundScene.id, ids.main);
    // a sprite shared with a list of scenes
    vm.setSpriteScenes(ids.hud, [ids.second]);
    const partial = agent.listScenes(vm);
    assert.deepEqual(partial.sharedSprites[0].scenes, [ids.second]); assert.deepEqual(partial.sharedSprites[0].sceneNames, ['Second']);
    assert.ok(!partial.scenes[0].sprites.some(item => item.shared)); assert.ok(partial.scenes[1].sprites.some(item => item.shared));
    // outline carries the scene table and the shared sprite rows
    const outline = agent.projectOutline(vm, undefined);
    assert.deepEqual(outline.scenes.map(row => [row.name, row.state]), [['主场景', 'live'], ['Second', 'dormant'], ['Third', 'unloaded']]);
    assert.ok(outline.targets.some(row => row.scene === '全局' && row.target === 'Hud' && row.path.startsWith(agent.SHARED_DIRECTORY)));
    assert.deepEqual(outline.sharedSprites.map(item => item.name), ['Hud']);
    // a VM without scenes reports an empty table instead of throwing
    assert.deepEqual(agent.listScenes({}).scenes, []);
}

// ---------------------------------------------------------------- create / rename / duplicate
{
    const p = await makeSingleSceneProject();
    const {vm, agent} = p;
    assert.equal(vm.extensionManager.isExtensionLoaded('gandiScene'), false, 'one scene: no scene extension yet');
    const before = view(vm);
    const created = await agent.sceneEdit(vm, {action: 'create', name: 'Level 2'}, hooksFor(vm));
    assert.equal(created.ok, true);
    assert.equal(vm.extensionManager.isExtensionLoaded('gandiScene'), true, 'the scene extension is installed before create returns');
    assert.equal(created.viewUnchanged, true);
    assert.deepEqual(view(vm), before);
    assert.equal(created.scenes.length, 2);
    const row = created.scenes.find(scene => scene.id === created.scene);
    assert.equal(row.name, 'Level 2'); assert.equal(row.state, 'dormant'); assert.equal(row.order, 1);
    assert.deepEqual(created.created, [row.path, `${row.path}/stage`], 'the new directories are listed');
    assert.equal(created.pathMap, undefined);
    // errors
    await rejectsWith(agent.sceneEdit(vm, {action: 'create', name: 'Level 2'}, hooksFor(vm)), 'E_SCENE_NAME_TAKEN');
    await rejectsWith(agent.sceneEdit(vm, {action: 'create', name: '   '}, hooksFor(vm)), 'E_ARGS');
    await rejectsWith(agent.sceneEdit(vm, {action: 'create'}, hooksFor(vm)), 'E_ARGS');
    await rejectsWith(agent.sceneEdit(vm, {action: 'create', name: 'x'.repeat(65)}, hooksFor(vm)), 'E_SCENE_NAME');
    await rejectsWith(agent.sceneEdit(vm, {action: 'create', name: 'No hook'}, {}), 'E_SCENE');
    await rejectsWith(agent.sceneEdit(vm, {action: 'fly', name: 'x'}, hooksFor(vm)), 'E_ARGS');
    await rejectsWith(agent.sceneEdit(vm, {action: 'rename', scene: 'Nowhere', name: 'x'}, hooksFor(vm)), 'E_UNKNOWN_SCENE');
    assert.equal(vm.getScenes().length, 2);
    // copyFrom keeps the sprites and goes right after its source
    const copy = await agent.sceneEdit(vm, {action: 'create', name: 'Copy of main', copyFrom: '主场景'}, hooksFor(vm));
    assert.deepEqual(copy.scenes.map(scene => scene.name), ['主场景', 'Copy of main', 'Level 2']);
    assert.equal(copy.copiedFrom, '主场景');
    assert.equal(copy.created.length, 3, 'scene dir, stage and the copied sprite');
    // rename: the pathMap names every directory that moved (scene, stage, sprites), ids are unchanged
    const renamed = await agent.sceneEdit(vm, {action: 'rename', scene: copy.scene, name: 'Copy: renamed'}, hooksFor(vm));
    assert.equal(renamed.changed, true);
    const oldDir = copy.scenes.find(scene => scene.id === copy.scene).path;
    const newDir = renamed.scenes.find(scene => scene.id === copy.scene).path;
    assert.notEqual(oldDir, newDir);
    assert.equal(renamed.pathMap[oldDir], newDir);
    assert.equal(renamed.pathMap[`${oldDir}/stage`], `${newDir}/stage`);
    assert.equal(Object.keys(renamed.pathMap).length, 3, JSON.stringify(renamed.pathMap));
    assert.ok(Object.entries(renamed.pathMap).every(([from, to]) => from.startsWith(oldDir) && to.startsWith(newDir)));
    assert.equal((await agent.sceneEdit(vm, {action: 'rename', scene: copy.scene, name: 'Copy: renamed'}, hooksFor(vm))).changed, false);
    await rejectsWith(agent.sceneEdit(vm, {action: 'rename', scene: copy.scene, name: 'Level 2'}, hooksFor(vm)), 'E_SCENE_NAME_TAKEN');
    await rejectsWith(agent.sceneEdit(vm, {action: 'rename', scene: copy.scene, name: ' '}, hooksFor(vm)), 'E_ARGS');
    // duplicate: with a name, and without (the VM numbers it)
    const dup = await agent.sceneEdit(vm, {action: 'duplicate', scene: 'Level 2', name: 'Level 2b'}, hooksFor(vm));
    assert.equal(dup.name, 'Level 2b');
    const plain = await agent.sceneEdit(vm, {action: 'duplicate', scene: 'Level 2'}, hooksFor(vm));
    assert.ok(plain.name && !['Level 2', 'Level 2b'].includes(plain.name), 'the VM picked a free name');
    await rejectsWith(agent.sceneEdit(vm, {action: 'duplicate', scene: 'Level 2', name: 'Level 2b'}, hooksFor(vm)), 'E_SCENE_NAME_TAKEN');
    assert.deepEqual(view(vm), before, 'create / rename / duplicate never move the user view');
    assert.equal(plain.viewUnchanged, true);
    assertTablesAgree(vm, 'after creating scenes');
}

// ---------------------------------------------------------------- scene references: id, name, id prefix, ambiguity
{
    const p = await makeSceneProject();
    const {vm, agent, ids} = p;
    const byId = await agent.sceneEdit(vm, {action: 'rename', scene: ids.second, name: 'Two'}, hooksFor(vm));
    assert.equal(byId.changed, true);
    const byPrefix = await agent.sceneEdit(vm, {action: 'rename', scene: ids.second.slice(0, 6), name: 'Deux'}, hooksFor(vm));
    assert.equal(byPrefix.changed, true);
    assert.equal(vm.runtime.scenes.get(ids.second).name, 'Deux');
    await agent.sceneEdit(vm, {action: 'rename', scene: ids.third, name: 'DEUX'}, hooksFor(vm));
    await rejectsWith(agent.sceneEdit(vm, {action: 'rename', scene: 'deux', name: 'x'}, hooksFor(vm)), 'E_SCENE_AMBIGUOUS');
    try { await agent.sceneEdit(vm, {action: 'rename', scene: 'deux', name: 'x'}, hooksFor(vm)); } catch (error) {
        assert.equal(error.details.candidates.length, 2, 'the ambiguity lists its candidates');
    }
    try { await agent.sceneEdit(vm, {action: 'rename', scene: 'Missing', name: 'x'}, hooksFor(vm)); } catch (error) {
        assert.match(error.message, /Deux/); assert.match(error.message, /主场景/, 'unknown scene lists every scene name');
    }
}

// ---------------------------------------------------------------- delete: dry run, confirm, recycle, rejections
{
    const p = await makeSceneProject();
    const {vm, agent, ids} = p;
    const before = view(vm);
    const calls = [];
    const recycled = [];
    const hooks = hooksFor(vm, {beforeEdit: action => calls.push(action), recycleSprite: id => { recycled.push(id); return true; }});
    // dry run: no confirm → what would be deleted, nothing changes, no restore point
    const dry = await agent.sceneEdit(vm, {action: 'delete', scene: 'Second'}, hooks);
    assert.equal(dry.dryRun, true); assert.equal(dry.deleted, false);
    assert.equal(dry.willDelete.spriteCount, 1);
    assert.equal(dry.willDelete.sprites[0].name, 'Sprite1');
    assert.ok(dry.willDelete.sprites[0].blocks >= 0);
    assert.deepEqual(dry.willDelete.sharedSpritesKept.map(item => item.name), ['Hud']);
    assert.match(dry.requires, /confirm:true/);
    assert.equal(vm.getScenes().length, 3);
    assert.deepEqual(calls, [], 'a dry run never saves a restore point');
    assert.deepEqual(recycled, []);
    // confirm must be exactly true
    assert.equal((await agent.sceneEdit(vm, {action: 'delete', scene: 'Second', confirm: 'yes'}, hooks)).dryRun, true);
    assert.equal((await agent.sceneEdit(vm, {action: 'delete', scene: 'Second', confirm: 1}, hooks)).dryRun, true);
    // a block elsewhere that names the scene by id counts as a reference
    const mainCat = vm.runtime.scenes.getTargetInAnyScene(ids.cat);
    mainCat.blocks.createBlock({id: 'ref1', opcode: 'gandiScene_switch', inputs: {}, fields: {SCENE: {name: 'SCENE', value: ids.second}},
        next: null, parent: null, shadow: false, topLevel: true});
    const withRef = await agent.sceneEdit(vm, {action: 'delete', scene: 'Second'}, hooks);
    assert.equal(withRef.willDelete.sceneReferences.blocks, 1);
    assert.deepEqual(withRef.willDelete.sceneReferences.sprites, ['Sprite1']);
    // confirmed: sprites go to the recycle bin first, then the scene goes; pathMap says null for what disappeared
    const done = await agent.sceneEdit(vm, {action: 'delete', scene: 'Second', confirm: true}, hooks);
    assert.equal(done.deleted, true);
    assert.deepEqual(recycled, [ids.secondCat]);
    assert.deepEqual(done.recycledSprites, ['Sprite1']);
    assert.deepEqual(calls, ['delete'], 'one restore-point hook call before the real change');
    assert.deepEqual(done.scenes.map(scene => scene.name), ['主场景', 'Third']);
    const secondDir = agent.sceneDirectory({id: ids.second, name: 'Second'});
    assert.equal(done.pathMap[secondDir], null);
    assert.equal(done.pathMap[`${secondDir}/stage`], null);
    assert.ok(Object.keys(done.pathMap).some(path => path.startsWith(`${secondDir}/Sprite1~`)));
    assert.deepEqual(view(vm), before);
    assert.equal(done.viewUnchanged, true);
    assertTablesAgree(vm, 'after deleting a scene');
    // the shared sprite survives
    assert.ok(vm.runtime.scenes.getTargetInAnyScene(ids.hud));
    // deleting the entry scene hands the role to another scene
    await agent.sceneEdit(vm, {action: 'set_entry', scene: 'Third'}, hooks);
    const entryGone = await agent.sceneEdit(vm, {action: 'delete', scene: 'Third', confirm: true}, hooks);
    assert.equal(entryGone.entryScene.name, '主场景');
    // the last scene
    await rejectsWith(agent.sceneEdit(vm, {action: 'delete', scene: '主场景', confirm: true}, hooks), 'E_SCENE_LAST');
    await rejectsWith(agent.sceneEdit(vm, {action: 'delete', scene: '主场景'}, hooks), 'E_SCENE_LAST', 'even as a dry run');
    assert.equal(vm.getScenes().length, 1);
}
{
    const p = await makeSceneProject();
    const {vm, agent} = p;
    // busy: a scene switch is in progress
    vm.runtime.scenes._switching = true;
    await rejectsWith(agent.sceneEdit(vm, {action: 'delete', scene: 'Second', confirm: true}, hooksFor(vm)), 'E_SCENE_BUSY');
    vm.runtime.scenes._switching = false;
    assert.equal(vm.getScenes().length, 3, 'a busy rejection deletes nothing');
    // an unloaded scene can be deleted (nothing to recycle; the dry run says so)
    const q = await makeSceneProject({unloadThird: true});
    const ok = await q.agent.sceneEdit(q.vm, {action: 'delete', scene: 'Second', confirm: true}, hooksFor(q.vm, {recycleSprite: () => true}));
    assert.equal(ok.deleted, true);
    const dry = await q.agent.sceneEdit(q.vm, {action: 'delete', scene: 'Third'}, hooksFor(q.vm));
    assert.match(dry.willDelete.recycleBin, /unloaded/);
    assert.equal(dry.willDelete.spriteCount, 1);
    const gone = await q.agent.sceneEdit(q.vm, {action: 'delete', scene: 'Third', confirm: true}, hooksFor(q.vm, {recycleSprite: () => assert.fail('nothing to recycle')}));
    assert.deepEqual(gone.recycledSprites, []);
}

// ---------------------------------------------------------------- reorder / set_entry / edit
{
    const p = await makeSceneProject({unloadThird: true});
    const {vm, agent, ids} = p;
    const before = view(vm);
    const moved = await agent.sceneEdit(vm, {action: 'reorder', scene: 'Third', index: 0}, hooksFor(vm));
    assert.deepEqual(moved.scenes.map(scene => scene.name), ['Third', '主场景', 'Second']);
    assert.equal(moved.changed, true); assert.equal(moved.from, 2);
    assert.equal((await agent.sceneEdit(vm, {action: 'reorder', scene: 'Third', index: 0}, hooksFor(vm))).changed, false);
    const clamped = await agent.sceneEdit(vm, {action: 'reorder', scene: 'Third', index: 99}, hooksFor(vm));
    assert.deepEqual(clamped.scenes.map(scene => scene.name), ['主场景', 'Second', 'Third']);
    await rejectsWith(agent.sceneEdit(vm, {action: 'reorder', scene: 'Third', index: -1}, hooksFor(vm)), 'E_ARGS');
    await rejectsWith(agent.sceneEdit(vm, {action: 'reorder', scene: 'Third', index: 1.5}, hooksFor(vm)), 'E_ARGS');
    await rejectsWith(agent.sceneEdit(vm, {action: 'reorder', scene: 'Third'}, hooksFor(vm)), 'E_ARGS');
    // set_entry: an unloaded scene cannot be the entry
    await rejectsWith(agent.sceneEdit(vm, {action: 'set_entry', scene: 'Third'}, hooksFor(vm)), 'E_SCENE_ENTRY_STATE');
    const entry = await agent.sceneEdit(vm, {action: 'set_entry', scene: 'Second'}, hooksFor(vm));
    assert.equal(entry.entryScene.name, 'Second'); assert.equal(entry.previousEntry, ids.main);
    assert.equal((await agent.sceneEdit(vm, {action: 'set_entry', scene: 'Second'}, hooksFor(vm))).changed, false);
    assert.deepEqual(view(vm), before);
    // the unloaded one cannot be edited either; once loaded everything works
    await rejectsWith(agent.sceneEdit(vm, {action: 'edit', scene: 'Third'}, hooksFor(vm)), 'E_SCENE_UNLOADED');
    await vm.loadScene(ids.third);
    assert.equal((await agent.sceneEdit(vm, {action: 'set_entry', scene: 'Third'}, hooksFor(vm))).changed, true);
    // edit is the one action that moves the view, and says so
    vm.setEntryScene(ids.main);
    const edit = await agent.sceneEdit(vm, {action: 'edit', scene: 'Second'}, hooksFor(vm));
    assert.equal(edit.changed, true);
    assert.equal(edit.viewUnchanged, false);
    assert.match(edit.warning, /editing/);
    assert.equal(vm.runtime.scenes.editingId, ids.second);
    assert.equal(vm.runtime.scenes.currentId, ids.main, 'edit never moves the running scene');
}

// ---------------------------------------------------------------- sprites: move / copy / shared
{
    const p = await makeSceneProject({unloadThird: true});
    const {vm, agent, ids} = p;
    const before = view(vm);
    const mainRow = agent.listScenes(vm).scenes[0];
    const catDir = mainRow.sprites[0].path;
    // an ambiguous name (both scenes have a Sprite1) lists its candidates; id / path work
    await rejectsWith(agent.sceneEdit(vm, {action: 'move_sprite', sprite: 'Sprite1', scene: 'Second'}, hooksFor(vm)), 'E_AMBIGUOUS_SPRITE');
    await rejectsWith(agent.sceneEdit(vm, {action: 'move_sprite', sprite: 'Nobody', scene: 'Second'}, hooksFor(vm)), 'E_UNKNOWN_SPRITE');
    await rejectsWith(agent.sceneEdit(vm, {action: 'move_sprite', sprite: `${mainRow.path}/stage`, scene: 'Second'}, hooksFor(vm)), 'E_SPRITE_STAGE');
    await rejectsWith(agent.sceneEdit(vm, {action: 'move_sprite', sprite: ids.cat, scene: 'Third'}, hooksFor(vm)), 'E_SCENE_UNLOADED');
    await rejectsWith(agent.sceneEdit(vm, {action: 'move_sprite', sprite: ids.thirdCat, scene: 'Second'}, hooksFor(vm)), 'E_SCENE_UNLOADED');
    // move by path: the name conflicts with Second's Sprite1, so the VM renames it; the result says so and pathMap follows
    const moved = await agent.sceneEdit(vm, {action: 'move_sprite', sprite: catDir, scene: 'Second'}, hooksFor(vm));
    assert.equal(moved.changed, true);
    assert.ok(moved.renamedTo && moved.renamedTo !== 'Sprite1', 'renamed on conflict');
    const newDir = Object.values(moved.pathMap).find(path => path?.startsWith(`${agent.sceneDirectory({id: ids.second, name: 'Second'})}/`));
    assert.ok(newDir, JSON.stringify(moved.pathMap));
    assert.equal(moved.pathMap[catDir], newDir);
    assert.equal(vm.runtime.scenes.sceneOfTarget(ids.cat).id, ids.second);
    // the cat was the sprite the user is editing: moving it takes it out of their view, which viewUnchanged now reports
    assert.equal(before.editingTarget, ids.cat);
    assert.equal(moved.viewUnchanged, false, 'moving the sprite being edited changes what the user sees');
    assert.equal(vm.runtime.scenes.editingId, before.editing);
    assert.equal(vm.runtime.scenes.currentId, before.foreground);
    // moving into the scene it is already in is a no-op
    assert.equal((await agent.sceneEdit(vm, {action: 'move_sprite', sprite: ids.cat, scene: 'Second'}, hooksFor(vm))).changed, false);
    // copy
    const copied = await agent.sceneEdit(vm, {action: 'copy_sprite', sprite: ids.cat, scene: '主场景'}, hooksFor(vm));
    assert.equal(copied.changed, true); assert.ok(copied.copy && copied.copy !== ids.cat);
    assert.equal(vm.runtime.scenes.sceneOfTarget(copied.copy).id, ids.main);
    assert.equal(copied.created.length, 1);
    await rejectsWith(agent.sceneEdit(vm, {action: 'copy_sprite', sprite: ids.cat, scene: 'Third'}, hooksFor(vm)), 'E_SCENE_UNLOADED');
    // set_sprite_scenes: a list of references, '*', null
    const only = await agent.sceneEdit(vm, {action: 'set_sprite_scenes', sprite: copied.copy, scenes: ['Second', ids.main.slice(0, 6)]}, hooksFor(vm));
    assert.deepEqual(only.spriteScenes.slice().sort(), [ids.main, ids.second].sort());
    assert.deepEqual(only.spriteSceneNames.slice().sort(), ['Second', '主场景'].sort());
    assert.equal(vm.runtime.scenes.isSharedTarget(vm.runtime.scenes.getTargetInAnyScene(copied.copy)), true);
    const all = await agent.sceneEdit(vm, {action: 'set_sprite_scenes', sprite: copied.copy, scenes: '*'}, hooksFor(vm));
    assert.equal(all.spriteScenes, '*');
    const none = await agent.sceneEdit(vm, {action: 'set_sprite_scenes', sprite: copied.copy, scenes: null}, hooksFor(vm));
    assert.equal(none.spriteScenes, null);
    assert.ok(Object.values(none.pathMap ?? {}).every(path => path === null || !path.startsWith(agent.SHARED_DIRECTORY)), 'no longer under /全局~shared');
    assert.equal(vm.runtime.scenes.isSharedTarget(vm.runtime.scenes.getTargetInAnyScene(copied.copy)), false);
    await rejectsWith(agent.sceneEdit(vm, {action: 'set_sprite_scenes', sprite: copied.copy, scenes: []}, hooksFor(vm)), 'E_ARGS');
    await rejectsWith(agent.sceneEdit(vm, {action: 'set_sprite_scenes', sprite: copied.copy, scenes: 'Second'}, hooksFor(vm)), 'E_ARGS');
    await rejectsWith(agent.sceneEdit(vm, {action: 'set_sprite_scenes', sprite: copied.copy, scenes: ['Atlantis']}, hooksFor(vm)), 'E_UNKNOWN_SCENE');
    await rejectsWith(agent.sceneEdit(vm, {action: 'set_sprite_scenes', sprite: `${mainRow.path}/stage`, scenes: '*'}, hooksFor(vm)), 'E_SPRITE_STAGE');
    // moving a shared sprite into a scene: it stops being shared
    const hud = await agent.sceneEdit(vm, {action: 'move_sprite', sprite: 'Hud', scene: 'Second'}, hooksFor(vm));
    assert.match(hud.note, /cross-scene before/);
    assert.equal(vm.runtime.scenes.isSharedTarget(vm.runtime.scenes.getTargetInAnyScene(ids.hud)), false);
    assert.equal(vm.runtime.scenes.editingId, before.editing);
    assert.equal(vm.runtime.scenes.currentId, before.foreground);
}

// ---------------------------------------------------------------- variable scope
{
    const p = await makeSceneProject();
    const {vm, agent, ids, files} = p;
    const before = view(vm);
    // a stage variable declared with the DSL is global
    const list = await files.list();
    const page = list.find(file => file.kind === 'blocks' && file.id.startsWith(`blocks:${ids.cat}:`));
    const fresh = await files.read(page.id);
    await files.write(page.id, 'const coins = stage.variable("coins", 7);\nwhen.flagclicked(() => { coins = 8; });', fresh.rev);
    const coinsId = Object.keys(vm.runtime.getTargetForStage().variables).find(id => vm.runtime.getTargetForStage().variables[id].name === 'coins');
    assert.equal(vm.getVariableScope(coinsId), 'global');
    assertTablesAgree(vm, 'declared');
    // errors
    await rejectsWith(agent.sceneEdit(vm, {action: 'set_variable_scope', variable: 'nonesuch', scope: 'scene'}, hooksFor(vm)), 'E_UNKNOWN_VARIABLE');
    await rejectsWith(agent.sceneEdit(vm, {action: 'set_variable_scope', variable: 'coins', scope: 'wide'}, hooksFor(vm)), 'E_ARGS');
    await rejectsWith(agent.sceneEdit(vm, {action: 'set_variable_scope', variable: 'coins', scope: 'local'}, hooksFor(vm)), 'E_ARGS', 'local needs a sprite');
    // dry run: the impact is returned and nothing changes
    const calls = [];
    const hooks = hooksFor(vm, {beforeEdit: action => calls.push(action)});
    const dry = await agent.sceneEdit(vm, {action: 'set_variable_scope', variable: 'coins', scope: 'scene'}, hooks);
    assert.equal(dry.dryRun, true); assert.equal(dry.changed, false);
    assert.deepEqual(dry.impact.scenes.slice().sort(), ['Second', 'Third']);
    assert.equal(dry.appliesTo, '主场景');
    assert.equal(vm.getVariableScope(coinsId), 'global'); assert.deepEqual(calls, []);
    // confirmed, for a scene that is not the one being edited: the editing scene is the same afterwards
    const done = await agent.sceneEdit(vm, {action: 'set_variable_scope', variable: coinsId, scope: 'scene', scene: 'Second', confirm: true}, hooks);
    assert.equal(done.changed, true); assert.equal(done.to, 'scene'); assert.equal(done.appliesTo, 'Second');
    assert.equal(vm.getVariableScope(coinsId), 'scene');
    assert.equal(done.viewUnchanged, true);
    assert.deepEqual(view(vm), before);
    assert.deepEqual(calls, ['set_variable_scope']);
    const stageOf = key => vm.runtime.scenes.stageOfScene(vm.runtime.scenes.get(ids[key]));
    assert.equal(Object.keys(stageOf('second').variables).includes(coinsId), true, 'the chosen scene keeps the real variable');
    assert.equal(Object.keys(stageOf('main').variables).includes(coinsId), false, 'the others only hold a ghost');
    assertTablesAgree(vm, 'after scoping a variable to a scene');
    // already there: nothing to do
    assert.equal((await agent.sceneEdit(vm, {action: 'set_variable_scope', variable: coinsId, scope: 'scene'}, hooks)).changed, false);
    // back to global: the chosen scene's value survives, the others lose theirs (reported in the dry run)
    const backDry = await agent.sceneEdit(vm, {action: 'set_variable_scope', variable: 'coins', scope: 'global', scene: 'Second'}, hooks);
    assert.equal(backDry.dryRun, true);
    const back = await agent.sceneEdit(vm, {action: 'set_variable_scope', variable: 'coins', scope: 'global', scene: 'Second', confirm: true}, hooks);
    assert.equal(back.to, 'global');
    assertTablesAgree(vm, 'after making a variable global again');
    assert.deepEqual(view(vm), before);
    // local: needs a sprite; the impact lists the sprites whose blocks would break
    const local = await agent.sceneEdit(vm, {action: 'set_variable_scope', variable: 'coins', scope: 'local', sprite: ids.cat}, hooks).catch(error => error);
    assert.ok(local.dryRun === true || local.changed === true, `local scope result: ${local.code ?? ''} ${local.message ?? ''}`);
    assert.deepEqual(view(vm), before);
}

// ---------------------------------------------------------------- the VM's own refusals map to codes (nothing is swallowed)
{
    const p = await makeSceneProject({unloadThird: true});
    const {vm, agent, ids} = p;
    const code = work => { try { work(); } catch (error) { return agent.sceneError(error).code; } return null; };
    assert.equal(code(() => vm.setEntryScene(ids.third)), 'E_SCENE_ENTRY_STATE', 'the real VM refusal');
    assert.equal(code(() => vm.renameScene(ids.second, 'Third')), 'E_SCENE_NAME_TAKEN');
    assert.equal(code(() => vm.renameScene(ids.second, '  ')), 'E_SCENE_NAME');
    assert.equal(code(() => vm.renameScene('nope', 'x')), 'E_UNKNOWN_SCENE');
    assert.equal(code(() => vm.unloadScene(ids.main)), 'E_SCENE_UNLOAD_FOREGROUND', 'the foreground scene cannot be unloaded');
    // the other unload refusals and a superseded load have their own codes (the same ones scene_runtime uses)
    const mapped = message => agent.sceneError(new Error(message)).code;
    assert.equal(mapped('正在编辑的场景不能卸载，先切到别的场景'), 'E_SCENE_UNLOAD_EDITING');
    assert.equal(mapped('入口场景不能卸载'), 'E_SCENE_UNLOAD_ENTRY');
    assert.equal(mapped('场景正在加载，稍后再卸载'), 'E_SCENE_LOADING');
    assert.equal(mapped('场景加载已被取代'), 'E_SCENE_LOAD_SUPERSEDED');
    assert.equal(code(() => vm.setEditingScene(ids.third)), 'E_SCENE_UNLOADED');
    assert.equal(code(() => vm.moveSpriteToScene(ids.cat, ids.third)), 'E_SCENE_UNLOADED');
    assert.equal(code(() => vm.moveSpriteToScene('nope', ids.second)), 'E_UNKNOWN_SPRITE');
    assert.equal(code(() => vm.moveSpriteToScene(vm.runtime.getTargetForStage().id, ids.second)), 'E_SPRITE_STAGE');
    vm.runtime.scenes._switching = true;
    assert.equal(code(() => vm.deleteScene(ids.second)), 'E_SCENE_BUSY');
    vm.runtime.scenes._switching = false;
    const single = await makeSingleSceneProject();
    assert.equal(code(() => single.vm.deleteScene(single.ids.main)), 'E_SCENE_LAST', 'the real VM refusal');
    let thrown;
    try { single.vm.deleteScene(single.ids.main); } catch (error) { thrown = error; }
    assert.equal(agent.sceneError(thrown).code, 'E_SCENE_LAST');
    assert.equal(agent.sceneError(thrown).details.vmMessage, thrown.message, 'the VM text is kept');
    assert.equal(agent.sceneError(new Error('something new')).code, 'E_SCENE');
}

// ---------------------------------------------------------------- permissions come first
{
    const {assertScenePermission, scenePermissions} = (await makeSceneProject()).agent;
    assert.deepEqual(scenePermissions('rename'), ['edit.scenes']);
    assert.deepEqual(scenePermissions('reorder'), ['edit.scenes']);
    assert.deepEqual(scenePermissions('set_entry'), ['edit.scenes']);
    assert.deepEqual(scenePermissions('delete'), ['edit.scenes', 'edit.sprites', 'edit.blocks'], 'delete rewrites scene-switch blocks elsewhere');
    for (const action of ['move_sprite', 'copy_sprite', 'set_sprite_scenes']) assert.deepEqual(scenePermissions(action), ['edit.scenes', 'edit.sprites'], action);
    assert.deepEqual(scenePermissions('edit'), [], 'switching the local editing view changes no project data');
    // not in a room: always allowed
    assertScenePermission('delete', {joining: false, collab: false, perms: []});
    // in a room: every missing permission is named, before anything is touched
    const need = (action, perms) => {
        try { assertScenePermission(action, {joining: false, collab: true, perms}); return null; } catch (error) {
            assert.equal(error.code, 'E_PERM'); return error.details.missingPermission;
        }
    };
    assert.equal(need('rename', []), 'edit.scenes');
    assert.equal(need('rename', ['edit.sprites']), 'edit.scenes');
    assert.equal(need('rename', ['edit.scenes']), null);
    assert.equal(need('move_sprite', ['edit.scenes']), 'edit.sprites');
    assert.equal(need('move_sprite', ['edit.sprites']), 'edit.scenes');
    assert.equal(need('move_sprite', ['edit.scenes', 'edit.sprites']), null);
    assert.equal(need('set_sprite_scenes', ['edit.sprites']), 'edit.scenes');
    assert.equal(need('edit', []), null);
    assert.throws(() => assertScenePermission('rename', {joining: true, collab: false, perms: []}), {code: 'E_PERM'});
}

// ---------------------------------------------------------------- restore point once per turn, undo_turn points at restore
{
    const p = await makeSceneProject();
    const {vm, agent, files, ids} = p;
    const turns = new agent.TurnLog(files);
    const saved = [];
    const deps = {turns, blankStage: () => blankStageOf(vm), recycleSprite: () => true,
        saveRestorePoint: async label => { saved.push(label); return {id: `rp-${saved.length}`}; }};
    turns.begin('scenes');
    // a dry run and the view switch never save a restore point or mark the turn
    await agent.runSceneEdit(vm, {action: 'delete', scene: 'Second'}, deps);
    await agent.runSceneEdit(vm, {action: 'edit', scene: 'Second'}, deps);
    vm.setEditingScene(ids.main);
    assert.deepEqual(saved, []);
    assert.equal(turns.list()[0].sceneOperations, undefined);
    // the first real change saves one; the second one in the same turn does not
    await agent.runSceneEdit(vm, {action: 'rename', scene: 'Second', name: 'Two'}, deps);
    await agent.runSceneEdit(vm, {action: 'reorder', scene: 'Two', index: 2}, deps);
    assert.equal(saved.length, 1);
    // 传的是动作名，说明（「场景操作之前：rename」）由 tools.tsx 翻译
    assert.equal(saved[0], 'rename');
    const listed = turns.list();
    assert.deepEqual(listed[0].sceneOperations, ['rename', 'reorder']);
    assert.equal(listed[0].restorePoint, 'rp-1');
    assert.match(listed[0].note, /cannot be undone step by step/);
    // undo_turn refuses and points at restore
    await assert.rejects(turns.undo(undefined, files), error => {
        assert.equal(error.code, 'E_UNDO_SCENE_OPS');
        assert.equal(error.details.restorePoint, 'rp-1');
        assert.match(error.message, /restore with restore point rp-1/);
        assert.deepEqual(error.details.sceneOperations, ['rename', 'reorder']);
        return true;
    });
    assert.equal(vm.runtime.scenes.get(ids.second).name, 'Two', 'nothing was undone');
    assert.equal(turns.list().length, 1, 'the turn is still there');
    // a new turn saves a new restore point
    turns.begin('next');
    await agent.runSceneEdit(vm, {action: 'rename', scene: 'Two', name: 'Second'}, deps);
    assert.equal(saved.length, 2);
    // an action that fails validation saves nothing
    await rejectsWith(agent.runSceneEdit(vm, {action: 'rename', scene: 'Second', name: '主场景'}, deps), 'E_SCENE_NAME_TAKEN');
    assert.equal(saved.length, 2);
    // a plain file turn is undoable as before
    const turns2 = new agent.TurnLog(files);
    turns2.begin('files only');
    const doc = await files.read(`scene:${ids.second}`);
    await files.write(doc.id, JSON.stringify({name: 'Via file'}), doc.rev);
    const undone = await turns2.undo(undefined, files);
    assert.equal(undone.skipped.length, 0);
    assert.equal(vm.runtime.scenes.get(ids.second).name, 'Second');
}

console.log('list_scenes / scene_edit: every action and rejection code, confirm, pathMap, permissions first, restore point and undo hint, stable user view passed');
process.exit(0);
