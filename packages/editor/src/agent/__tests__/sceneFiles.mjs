// 多场景文件树：跨场景角色、卸载场景、scene.json、在非编辑场景建角色、路径特殊字符、变量表回滚一致性、
// 不切换用户视野。真实 VM（2~3 个场景）+ 真实 vmProjectSources / VirtualFiles / TurnLog。
import assert from 'node:assert/strict';
import {makeSceneProject, quiet} from './sceneFixture.mjs';

quiet();
const sceneOf = (p, key) => p.vm.getScenes().find(scene => scene.id === p.ids[key]);
const view = vm => ({editing: vm.runtime.scenes.editingId, foreground: vm.runtime.scenes.currentId,
    editingTarget: vm.editingTarget?.id ?? null});
const tables = vm => vm.runtime.scenes.scenes.map(scene => {
    const stage = vm.runtime.scenes.stageOfScene(scene);
    return Object.getOwnPropertyNames(stage.variables).sort();
});
const assertTablesAgree = (vm, message) => {
    const all = tables(vm);
    for (const names of all) assert.deepEqual(names, all[0], `${message}: every scene stage must hold the same variable ids`);
};
const rejectsWith = async (promise, code, message) => {
    await assert.rejects(promise, error => {
        assert.equal(error.code, code, `${message ?? ''} expected ${code}, got ${error.code}: ${error.message}`);
        return true;
    });
};
const read = async (files, path) => (await files.list()).find(file => file.path === path);

// ---------------------------------------------------------------- tree coverage
{
    const p = await makeSceneProject({unloadThird: true});
    const {vm, files, ids} = p;
    const list = await files.list();
    const paths = list.map(file => file.path);
    assert.equal(new Set(paths).size, paths.length, 'paths are unique');
    const main = sceneOf(p, 'main'); const second = sceneOf(p, 'second'); const third = sceneOf(p, 'third');
    // every scene has a scene.json, including the unloaded one
    for (const scene of [main, second, third]) {
        const entry = list.find(file => file.kind === 'scene' && file.id === `scene:${scene.id}`);
        assert.ok(entry, `scene.json for ${scene.name}`);
        assert.equal(entry.path, `${p.agent.sceneDirectory(scene)}/scene.json`);
    }
    // the unloaded scene shows only its scene.json
    const thirdDir = p.agent.sceneDirectory(third);
    assert.deepEqual(paths.filter(path => path.startsWith(`${thirdDir}/`)), [`${thirdDir}/scene.json`]);
    const thirdJson = JSON.parse((await files.read(`scene:${third.id}`)).content);
    assert.equal(thirdJson.state, 'unloaded');
    assert.ok(thirdJson.sprites.some(sprite => sprite.id === ids.thirdCat), 'the summary still names the unloaded scene sprites');
    // reading a content file of the unloaded scene is a structured error, and never loads it
    const hidden = `${thirdDir}/Sprite1~abcdef/main.js`;
    await rejectsWith(files.read(hidden), 'E_SCENE_UNLOADED');
    await rejectsWith(files.read(`blocks:${ids.thirdCat}:whatever`), 'E_SCENE_UNLOADED');
    assert.equal(vm.runtime.scenes.get(ids.third).state, 'unloaded', 'reading must not load the scene');
    try { await files.read(hidden); } catch (error) {
        assert.equal(error.details.scene, ids.third);
        assert.equal(error.details.sceneJson, `${thirdDir}/scene.json`);
    }
    // an unknown path in a loaded scene is still a plain not-found
    await rejectsWith(files.read(`${p.agent.sceneDirectory(main)}/Nobody~123456/main.js`), 'E_NOT_FOUND');

    // cross-scene sprites live under /全局~shared and are fully readable
    const shared = paths.filter(path => path.startsWith(`${p.agent.SHARED_DIRECTORY}/`));
    assert.ok(shared.some(path => path.endsWith('/main.js')) && shared.some(path => path.endsWith('/sprite.json')) &&
        shared.some(path => path.endsWith('/variables.json')) && shared.some(path => path.endsWith('.svg')) &&
        shared.some(path => path.endsWith('.wav')), `shared sprite files: ${shared.join(', ')}`);
    const sharedSprite = list.find(file => file.id === `sprite:${ids.hud}`);
    assert.ok(sharedSprite.path.startsWith(`${p.agent.SHARED_DIRECTORY}/Hud~`));
    const spriteJson = JSON.parse((await files.read(sharedSprite.id)).content);
    assert.equal(spriteJson.shared, true);
    assert.equal(spriteJson.scenes, '*');
    assert.equal(spriteJson.scene, null);
    // ... and a normal sprite reports its own scene
    const normal = JSON.parse((await files.read(`sprite:${ids.secondCat}`)).content);
    assert.equal(normal.scene, 'Second');
    assert.deepEqual(normal.scenes, [ids.second]);
    assert.equal(normal.shared, undefined);
}

// ---------------------------------------------------------------- shared sprite: write DSL, sprite.json, costume
{
    const p = await makeSceneProject();
    const {vm, files, ids} = p;
    const before = view(vm);
    const list = await files.list();
    const page = list.find(file => file.kind === 'blocks' && file.id.startsWith(`blocks:${ids.hud}:`));
    assert.ok(page, 'shared sprite has a block page');
    const fresh = await files.read(page.id);
    const written = await files.write(page.id, 'when.flagclicked(() => { motion.movesteps(5); });', fresh.rev);
    assert.match(written.content, /motion\.movesteps\(5\)/);
    const target = vm.runtime.scenes.getTargetInAnyScene(ids.hud);
    assert.ok(Object.values(target.blocks._blocks).some(block => block.opcode === 'motion_movesteps'));
    // sprite.json write (x) on the shared sprite
    const sprite = await files.read(`sprite:${ids.hud}`);
    const spec = JSON.parse(sprite.content);
    await files.write(sprite.id, JSON.stringify({...spec, x: 42, scene: 'ignored', shared: false, scenes: []}), sprite.rev);
    assert.equal(target.x, 42);
    assert.equal(vm.runtime.scenes.isSharedTarget(target), true, 'read-only scene fields in sprite.json are ignored');
    // a new costume
    const order = list.find(file => file.kind === 'order' && file.id === `costume-order:${ids.hud}`);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><rect width="10" height="10" fill="#0a0"/></svg>';
    const made = await files.write(order.path.replace('order.json', 'extra.svg'), svg, null);
    assert.ok(made.id.startsWith(`costume:${ids.hud}:`));
    assert.deepEqual(view(vm), before, 'writing a cross-scene sprite does not move the user view');
}

// ---------------------------------------------------------------- scene.json read / write / undo
{
    const p = await makeSceneProject();
    const {vm, files, agent, ids} = p;
    const turns = new agent.TurnLog(files);
    const before = view(vm);
    const second = await files.read(`scene:${ids.second}`);
    const doc = JSON.parse(second.content);
    assert.equal(doc.name, 'Second'); assert.equal(doc.order, 1); assert.equal(doc.isEntry, false); assert.equal(doc.state, 'dormant');
    assert.deepEqual(doc.sprites.map(sprite => sprite.name), ['Sprite1']);
    assert.deepEqual(doc.sharedSprites.map(sprite => sprite.name), ['Hud']);
    assert.ok(doc.writable.includes('name'));
    // validation
    for (const [patch, code] of [[{name: ''}, 'E_SCENE_NAME'], [{name: 'Third'}, 'E_SCENE_NAME_TAKEN'], [{name: 5}, 'E_SCENE_FIELD'],
        [{id: 'other'}, 'E_SCENE_FIELD'], [{order: -1}, 'E_SCENE_FIELD'], [{order: 1.5}, 'E_SCENE_FIELD']]) {
        await rejectsWith(files.write(second.id, JSON.stringify({...doc, ...patch}), second.rev), code, JSON.stringify(patch));
    }
    await rejectsWith(files.write(second.id, '{not json', second.rev), 'E_JSON');
    const mainJson = await files.read(`scene:${ids.main}`);
    await rejectsWith(files.write(mainJson.id, JSON.stringify({isEntry: false}), mainJson.rev), 'E_SCENE_ENTRY');
    await files.write(second.id, JSON.stringify({isEntry: false}), second.rev); // already not the entry: nothing to do
    assert.equal(vm.getScenes()[1].name, 'Second', 'rejected writes change nothing');
    // read-only information in the document is ignored on write
    await files.write(second.id, JSON.stringify({...doc, state: 'live', isForeground: true, sprites: []}), second.rev);
    assert.equal(vm.runtime.scenes.get(ids.second).state, 'dormant');
    // rename + entry + order in one write, one turn
    turns.begin('scene.json');
    const fresh = await files.read(second.id);
    const written = await files.write(second.id, JSON.stringify({name: 'Level 2', isEntry: true, order: 0}), fresh.rev);
    assert.equal(written.path, `${agent.sceneDirectory({id: ids.second, name: 'Level 2'})}/scene.json`);
    assert.deepEqual(vm.getScenes().map(scene => scene.name), ['Level 2', '主场景', 'Third']);
    assert.equal(vm.getScenes().find(scene => scene.isEntry).id, ids.second);
    assert.deepEqual(view(vm), before, 'scene.json writes do not move the user view');
    // the sprite files moved with the rename, ids are stable
    assert.ok((await files.list()).some(file => file.id === `sprite:${ids.secondCat}` && file.path.startsWith('/Level 2~')));
    // undo restores name, order and the previous entry scene
    const undone = await turns.undo(undefined, files);
    assert.equal(undone.skipped.length, 0, JSON.stringify(undone.skipped));
    assert.deepEqual(vm.getScenes().map(scene => scene.name), ['主场景', 'Second', 'Third']);
    assert.equal(vm.getScenes().find(scene => scene.isEntry).id, ids.main);
    // an unloaded scene cannot become the entry scene
    const q = await makeSceneProject({unloadThird: true});
    const third = await q.files.read(`scene:${q.ids.third}`);
    await rejectsWith(q.files.write(third.id, JSON.stringify({isEntry: true}), third.rev), 'E_SCENE_ENTRY_STATE');
    // scene.json cannot be deleted (scene_edit delete is the only way)
    await rejectsWith(files.remove(`scene:${ids.third}`, (await files.read(`scene:${ids.third}`)).rev), 'E_READ_ONLY');
}

// ---------------------------------------------------------------- creating sprites in any loaded scene
{
    const p = await makeSceneProject({unloadThird: false});
    const {vm, files, agent, ids} = p;
    const before = view(vm);
    const mainDir = agent.sceneDirectory(sceneOf(p, 'main'));
    const secondDir = agent.sceneDirectory(sceneOf(p, 'second'));
    const thirdDir = agent.sceneDirectory(sceneOf(p, 'third'));
    // a dormant, non-editing scene
    const made = await files.write(`${secondDir}/Hero/sprite.json`, '{"name":"Hero","x":7,"y":8}', null);
    const hero = vm.runtime.scenes.getTargetInAnyScene(made.id.slice('sprite:'.length));
    assert.ok(hero, 'sprite exists');
    assert.equal(vm.runtime.scenes.sceneOfTarget(hero.id).id, ids.second, 'created in the requested scene');
    assert.ok(made.path.startsWith(`${secondDir}/Hero~`), made.path);
    assert.equal(hero.x, 7);
    assert.deepEqual(view(vm), before, 'creating a sprite in another scene keeps editing scene, foreground and editing target');
    assert.equal(vm.runtime.scenes.allOriginalTargets().filter(target => target.getName() === 'Hero').length, 1,
        'no stray copy of the new sprite is left behind in the editing scene');
    // the same name in another scene is allowed (the VM allows cross-scene names)
    const same = await files.write(`${thirdDir}/Hero/sprite.json`, '{"name":"Hero"}', null);
    assert.ok(same.path.startsWith(`${thirdDir}/Hero~`));
    // the editing scene works as before, including a name that exists in a *background* scene
    const inMain = await files.write(`${mainDir}/Hero/sprite.json`, '{"name":"Hero"}', null);
    assert.ok(inMain.path.startsWith(`${mainDir}/Hero~`));
    // ... but a duplicate inside one scene is refused, in a dormant scene as well as in the editing scene
    await rejectsWith(files.write(`${secondDir}/Hero/sprite.json`, '{"name":"Hero"}', null), 'E_CREATE');
    await rejectsWith(files.write(`${mainDir}/Hero/sprite.json`, '{"name":"Hero"}', null), 'E_CREATE');
    await rejectsWith(files.write(`${secondDir}/Sprite1/sprite.json`, '{"name":"Sprite1"}', null), 'E_CREATE'); // the copy of the cat
    // a cross-scene sprite name is visible in every scene
    await rejectsWith(files.write(`${secondDir}/Hud/sprite.json`, '{"name":"Hud"}', null), 'E_CREATE');
    // unknown scene
    await rejectsWith(files.write('/Nowhere~000000/Hero/sprite.json', '{"name":"Hero"}', null), 'E_CREATE');
    // new cross-scene sprite
    const globalSprite = await files.write(`${agent.SHARED_DIRECTORY}/Overlay/sprite.json`, '{"name":"Overlay"}', null);
    assert.ok(globalSprite.path.startsWith(`${agent.SHARED_DIRECTORY}/Overlay~`), globalSprite.path);
    assert.equal(vm.getSpriteScenes(globalSprite.id.slice('sprite:'.length)), '*');
    await rejectsWith(files.write(`${agent.SHARED_DIRECTORY}/Hero/sprite.json`, '{"name":"Hero"}', null), 'E_CREATE', 'shared name must be globally unique');
    assert.deepEqual(view(vm), before, 'none of the creations moved the user view');
    // creating a block page in a dormant scene's sprite keeps the view too
    const heroDir = made.path.slice(0, -'sprite.json'.length);
    await files.write(`${heroDir}ai/patrol.js`, 'when.flagclicked(() => { motion.movesteps(1); });', null);
    assert.deepEqual(view(vm), before);
    // the turn log can undo a creation in another scene
    const turns = new agent.TurnLog(files);
    turns.begin('create');
    const extra = await files.write(`${thirdDir}/Extra/sprite.json`, '{"name":"Extra"}', null);
    const undone = await turns.undo(undefined, files);
    assert.deepEqual(undone.removed, [extra.path]);
    assert.equal(vm.runtime.scenes.getTargetInAnyScene(extra.id.slice('sprite:'.length)), null);
    assert.deepEqual(view(vm), before);

    // unloaded scene: structured error, no side effect
    const q = await makeSceneProject({unloadThird: true});
    const count = q.vm.runtime.scenes.allOriginalTargets().length;
    await rejectsWith(q.files.write(`${q.agent.sceneDirectory(sceneOf(q, 'third'))}/Hero/sprite.json`, '{"name":"Hero"}', null), 'E_SCENE_UNLOADED');
    assert.equal(q.vm.runtime.scenes.allOriginalTargets().length, count);
}

// ---------------------------------------------------------------- creation with running scenes: names stay as requested
{
    const p = await makeSceneProject();
    const {vm, files, agent, ids} = p;
    const secondDir = agent.sceneDirectory(sceneOf(p, 'second'));
    const mainDir = agent.sceneDirectory(sceneOf(p, 'main'));
    assert.equal(vm.startScene(ids.second, {background: true}), true);
    assert.equal(vm.runtime.scenes.get(ids.second).state, 'live', 'Second runs in the background');
    const before = view(vm);
    const inSecond = await files.write(`${secondDir}/Hero/sprite.json`, '{"name":"Hero"}', null);
    assert.ok(inSecond.path.startsWith(`${secondDir}/Hero~`), inSecond.path);
    assert.ok(vm.runtime.targets.some(target => target.id === inSecond.id.slice('sprite:'.length)), 'a running scene keeps its sprites on the stage list');
    // the editing scene: the VM would call this one "Hero2" because a running scene has a Hero; the requested name is kept
    const inMain = await files.write(`${mainDir}/Hero/sprite.json`, '{"name":"Hero"}', null);
    assert.ok(inMain.path.startsWith(`${mainDir}/Hero~`), `a name taken only in another running scene is not suffixed: ${inMain.path}`);
    assert.equal(vm.runtime.scenes.getTargetInAnyScene(inMain.id.slice('sprite:'.length)).getName(), 'Hero');
    assert.deepEqual(view(vm), before);
    // the running scene is the foreground, the user edits another one: still no switch
    assert.equal(vm.showScene(ids.second), true);
    const shown = view(vm);
    assert.notEqual(shown.editing, shown.foreground);
    const front = await files.write(`${secondDir}/Villain/sprite.json`, '{"name":"Villain","x":3}', null);
    const villain = vm.runtime.targets.find(target => target.id === front.id.slice('sprite:'.length));
    assert.equal(villain?.sceneId, ids.second);
    assert.deepEqual(view(vm), shown, 'creating in the foreground scene while editing another one moves nothing');
}

// ---------------------------------------------------------------- every write path keeps the user view
{
    const p = await makeSceneProject();
    const {vm, files, agent, ids} = p;
    const before = view(vm);
    const list = await files.list();
    const secondPage = list.find(file => file.kind === 'blocks' && file.id.startsWith(`blocks:${ids.secondCat}:`));
    const secondVars = list.find(file => file.id === `variables:${ids.secondCat}`);
    const secondSprite = list.find(file => file.id === `sprite:${ids.secondCat}`);
    const fresh = await files.read(secondPage.id);
    await files.write(secondPage.id, 'const hp = sprite.variable("hp", 3);\nwhen.flagclicked(() => { hp = 4; });', fresh.rev);
    assert.deepEqual(view(vm), before, 'page write in a dormant scene');
    const vars = await files.read(secondVars.id);
    await files.write(secondVars.id, JSON.stringify({...JSON.parse(vars.content), mp: {id: 'mp', name: 'mp', type: '', value: 1, isCloud: false}}), vars.rev);
    assert.deepEqual(view(vm), before, 'variables.json write in a dormant scene');
    const sprite = await files.read(secondSprite.id);
    await files.write(sprite.id, JSON.stringify({...JSON.parse(sprite.content), x: 11}), sprite.rev);
    assert.deepEqual(view(vm), before, 'sprite.json write in a dormant scene');
    const order = list.find(file => file.id === `costume-order:${ids.secondCat}`);
    // the VM can only add costumes / sounds to running scenes: a structured error, not an empty rejection
    await rejectsWith(files.write(order.path.replace('order.json', 'z.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4" viewBox="0 0 4 4"><rect width="4" height="4"/></svg>', null), 'E_SCENE_DORMANT');
    assert.deepEqual(view(vm), before, 'costume creation in a dormant scene');
    // a stage variable declared from a non-foreground scene reaches every scene stage
    const stagePage = list.find(file => file.kind === 'blocks' && file.path.startsWith(`${agent.sceneDirectory(sceneOf(p, 'second'))}/stage/`));
    const stageFresh = await files.read(stagePage.id);
    await files.write(stagePage.id, 'const lives = stage.variable("lives", 3);\nwhen.flagclicked(() => { lives = 2; });', stageFresh.rev);
    assert.ok(tables(vm).every(names => names.some(name => vm.runtime.scenes.stageOfScene(vm.runtime.scenes.scenes[0]).variables[name]?.name === 'lives')));
    assertTablesAgree(vm, 'stage declaration from a dormant scene');
    assert.deepEqual(view(vm), before, 'stage page write in a dormant scene');
}

// ---------------------------------------------------------------- variable tables stay consistent (rollback, undo, variables.json)
{
    const p = await makeSceneProject();
    const {vm, files, agent, ids} = p;
    const list = await files.list();
    assertTablesAgree(vm, 'baseline');
    // variables.json on a non-foreground stage: the new variable used to be wiped by the next sync
    const stageVars = list.find(file => file.kind === 'variables' && file.path.startsWith(`${agent.sceneDirectory(sceneOf(p, 'second'))}/stage/`));
    const current = await files.read(stageVars.id);
    await files.write(stageVars.id, JSON.stringify({...JSON.parse(current.content),
        fresh: {id: 'fresh', name: 'fresh', type: '', value: 5, isCloud: false}}), current.rev);
    assertTablesAgree(vm, 'variables.json on a non-foreground stage');
    assert.ok(vm.runtime.scenes.stageOfScene(vm.runtime.scenes.scenes[0]).variables.fresh, 'the variable reached the foreground scene');
    assert.equal(vm.getVariableScope('fresh'), 'global');

    // a failed page write rolls the new variables back out of every table
    const page = list.find(file => file.kind === 'blocks' && file.id.startsWith(`blocks:${ids.secondCat}:`));
    const secondSprite = vm.runtime.scenes.getTargetInAnyScene(ids.secondCat);
    const baseline = tables(vm);
    const reset = secondSprite.blocks.resetCache;
    let armed = true; // fail the commit once; the rollback itself calls resetCache too
    secondSprite.blocks.resetCache = (...args) => { if (armed) { armed = false; throw new Error('injected failure'); } return reset.apply(secondSprite.blocks, args); };
    const fresh = await files.read(page.id);
    await assert.rejects(files.write(page.id, 'const boom = stage.variable("boom", 1);\nconst line = sprite.list("line", []);\n' +
        'when.flagclicked(() => { boom = 2; });', fresh.rev), /injected failure/);
    secondSprite.blocks.resetCache = reset;
    assert.deepEqual(tables(vm), baseline, 'rollback leaves the variable tables as they were');
    assertTablesAgree(vm, 'rollback');
    assert.equal(vm.runtime.scenes.sceneVarIds.has('boom'), false);

    // undoing a page that declared a stage variable removes it from every scene
    const turns = new agent.TurnLog(files);
    turns.begin('declare');
    const again = await files.read(page.id);
    await files.write(page.id, 'const score = stage.variable("score", 0);\nwhen.flagclicked(() => { score = 1; });', again.rev);
    assert.ok(tables(vm)[0].some(name => vm.runtime.scenes.stageOfScene(vm.runtime.scenes.scenes[0]).variables[name]?.name === 'score'));
    assertTablesAgree(vm, 'after declaration');
    const undone = await turns.undo(undefined, files);
    assert.equal(undone.skipped.length, 0, JSON.stringify(undone.skipped));
    assert.deepEqual(tables(vm), baseline, 'undo removes the stage variable from every scene');
    assertTablesAgree(vm, 'after undo');

    // the same with a scene-private variable present: its ghosts survive the roll back
    vm.setVariableScope('fresh', 'scene');
    const privateBaseline = tables(vm);
    assertTablesAgree(vm, 'scene-private baseline');
    turns.begin('declare again');
    const third = await files.read(page.id);
    await files.write(page.id, 'const combo = stage.variable("combo", 0);\nwhen.flagclicked(() => { combo = 1; });', third.rev);
    await turns.undo(undefined, files);
    assert.deepEqual(tables(vm), privateBaseline);
    assertTablesAgree(vm, 'after undo with a scene variable');
}

// ---------------------------------------------------------------- path round trip with hostile characters
{
    const p = await makeSceneProject();
    const {vm, files, agent, ids} = p;
    // ids that start with ~ . and carry / % ? # ! ( ) in their first six characters; names with ~ / % ? # \
    const wild = await vm.runtime.scenes.add('we~ird/na%me#?\\x', [{...JSON.parse(vm.toJSON()).targets.find(target => target.isStage),
        variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {}}], null, {id: '~.%/#?!()abcdefghijk'});
    const dotted = await vm.runtime.scenes.add('~', [{...JSON.parse(vm.toJSON()).targets.find(target => target.isStage),
        variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {}}], null, {id: '..~/..~/abcdefgh'});
    assert.equal(wild, '~.%/#?!()abcdefghijk');
    const list = await files.list();
    const paths = list.map(file => file.path);
    assert.equal(new Set(paths).size, paths.length, 'paths stay unique');
    const wildDir = agent.sceneDirectory({id: wild, name: 'we~ird/na%me#?\\x'});
    assert.equal(wildDir, '/we~ird%2Fna%25me%23%3F%5Cx~~.%25%2F%23%3F');
    const dottedDir = agent.sceneDirectory({id: dotted, name: '~'});
    assert.equal(dottedDir, '/~~..~%2F..');
    for (const dir of [wildDir, dottedDir]) {
        const entry = list.find(file => file.path === `${dir}/scene.json`);
        assert.ok(entry, `scene.json under ${dir}`);
        assert.equal((await files.read(entry.path)).id, entry.id, 'read by path gives the same file as by id');
        assert.ok(paths.some(path => path.startsWith(`${dir}/stage/`)));
    }
    // create a sprite with ~ and a slash in its name under such a scene, then read it back by path
    const tilde = await files.write(`${wildDir}/a%7Eb%2Fc/sprite.json`, '{"name":"a~b c"}', null).catch(error => error);
    assert.ok(tilde.id?.startsWith('sprite:'), tilde.message ?? 'created');
    assert.ok(tilde.path.startsWith(`${wildDir}/a~b c~`), tilde.path);
    assert.equal((await files.read(tilde.path)).id, tilde.id);
    // sprite names with ~ round trip and stay distinct from a sibling whose name looks like "<name>~<id6>"
    const left = await files.write(`${wildDir}/x/sprite.json`, '{"name":"x"}', null);
    const six = left.id.slice('sprite:'.length, 'sprite:'.length + 6);
    if (!six.includes('/') && !six.includes('\\')) { // a random id can contain "/" (not allowed in a sprite name); the case needs a name that looks like <name>~<id6>
        const impostor = await files.write(`${wildDir}/y/sprite.json`, JSON.stringify({name: `x~${six}`}), null);
        assert.notEqual(impostor.path, left.path);
        assert.equal((await files.read(left.path)).id, left.id);
        assert.equal((await files.read(impostor.path)).id, impostor.id);
        const dirOf = path => path.slice(0, path.lastIndexOf('/sprite.json'));
        assert.ok(!impostor.path.startsWith(`${dirOf(left.path)}/`), 'one sprite directory is never a prefix of another');
    }
    // list_scenes paths for these scenes are the same strings
    const table = agent.sceneTable(vm);
    assert.ok(table.scenes.some(row => row.id === wild && row.path === wildDir));
    // the scene name in the path follows a rename, the file ids do not
    const idBefore = (await files.read(`${wildDir}/scene.json`)).id;
    const fresh = await files.read(`${wildDir}/scene.json`);
    await files.write(fresh.id, JSON.stringify({name: 'calm'}), fresh.rev);
    assert.equal((await files.read(idBefore)).path, `${agent.sceneDirectory({id: wild, name: 'calm'})}/scene.json`);
    void ids;
}

console.log('scene file tree: shared sprites, unloaded scenes, scene.json, cross-scene creation, hostile paths, variable-table consistency and a stable user view passed');
process.exit(0);
