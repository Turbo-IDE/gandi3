const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Thread = require('../../src/engine/thread');

/*
 * 积木「把 [角色] 移到场景 [X]」（gandiScene_moveSpriteToScene）。
 *
 * 盯的是三件事：
 * 1. 搬过去之后脚本怎么样（在场的场景接着跑、休眠的场景停掉、卸载的先装回来再搬）；
 * 2. 停止 / 绿旗时搬回去，存盘里角色属于哪个场景不变（含跨场景角色、原场景被卸载、
 *    角色被删、作品被换掉）；
 * 3. 解释器与编译器两条路都走得通（目标场景卸载着时，积木要在原地等）。
 */
if (typeof global.document === 'undefined') global.document = {hidden: true};

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');
const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

const stubStorage = vm => {
    const known = new Map();
    vm.runtime.scenes.allOriginalTargets().forEach(target => {
        target.sprite.costumes.concat(target.sprite.sounds).forEach(item => {
            if (item.asset) known.set(item.asset.assetId, item.asset);
        });
    });
    vm.runtime.storage.load = (assetType, md5) => Promise.resolve(known.get(md5) || null);
};

const emptyStageJSON = vm => Object.assign(
    {},
    JSON.parse(vm.toJSON()).targets.find(target => target.isStage),
    {variables: {}, lists: {}, broadcasts: {}}
);

const step = (runtime, times) => {
    for (let i = 0; i < times; i++) runtime._step();
};

/**
 * 默认作品 + 扩展 + 场景「关卡二」（里面抄了一份角色，和 A 里那个同名）。
 * @param {{compiled: boolean}} [options] compiled 打开编译器
 * @returns {Promise.<object>} vm / runtime / scenes / ext / sceneA / sceneB / spriteA / spriteB
 */
const makeFixture = async (options = {}) => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    await settle();
    stubStorage(vm);
    if (options.compiled) vm.setCompilerOptions({enabled: true});
    const runtime = vm.runtime;
    await vm.extensionManager.loadExtensionURL('gandiScene');
    await settle();
    const scenes = runtime.scenes;
    const sceneA = scenes.currentId;
    const spriteA = runtime.targets.find(target => !target.isStage);
    const sceneB = await vm.addScene('关卡二', emptyStageJSON(vm));
    await settle();
    await vm.copySpriteToScene(spriteA.id, sceneB);
    await settle();
    const spriteB = scenes.get(sceneB).targets.find(target => !target.isStage);
    return {vm, runtime, scenes, ext: runtime.ext_gandiScene, sceneA, sceneB, spriteA, spriteB};
};

/**
 * 「当绿旗被点击 → 把 [SPRITE] 移到场景 [SCENE] → 重复执行 { 计数 + 1 }」。
 * 计数一直涨 = 这条脚本搬完之后还在跑。
 * @param {RenderedTarget} target 角色
 * @param {string} spriteValue 菜单值（`_myself_` 或角色名）
 * @param {string} sceneId 目标场景 id
 * @returns {string} 计数变量 id
 */
const addMoveScript = (target, spriteValue, sceneId) => {
    const blocks = target.blocks;
    const varId = `count-${target.id}`;
    target.createVariable(varId, '计数', '');
    target.variables[varId].value = 0;
    const make = block => blocks.createBlock(Object.assign({
        inputs: {}, fields: {}, next: null, parent: null, shadow: false, topLevel: false
    }, block));
    make({id: 'm-hat', opcode: 'event_whenflagclicked', next: 'm-move', topLevel: true});
    make({id: 'm-sprite', opcode: 'gandiScene_menu_spritesOrMyself', parent: 'm-move', shadow: true,
        fields: {spritesOrMyself: {name: 'spritesOrMyself', value: spriteValue}}});
    make({id: 'm-scene', opcode: 'gandiScene_menu_scenes', parent: 'm-move', shadow: true,
        fields: {scenes: {name: 'scenes', value: sceneId}}});
    make({id: 'm-move', opcode: 'gandiScene_moveSpriteToScene', parent: 'm-hat', next: 'm-forever',
        inputs: {
            SPRITE: {name: 'SPRITE', block: 'm-sprite', shadow: 'm-sprite'},
            SCENE: {name: 'SCENE', block: 'm-scene', shadow: 'm-scene'}
        }});
    make({id: 'm-num', opcode: 'math_number', parent: 'm-change', shadow: true,
        fields: {NUM: {name: 'NUM', value: '1'}}});
    make({id: 'm-change', opcode: 'data_changevariableby', parent: 'm-forever',
        inputs: {VALUE: {name: 'VALUE', block: 'm-num', shadow: 'm-num'}},
        fields: {VARIABLE: {name: 'VARIABLE', id: varId, value: '计数', variableType: ''}}});
    make({id: 'm-forever', opcode: 'control_forever', parent: 'm-move',
        inputs: {SUBSTACK: {name: 'SUBSTACK', block: 'm-change', shadow: null}}});
    blocks.resetCache();
    return varId;
};

const liveThreadsOf = (runtime, target) =>
    runtime.threads.filter(thread => thread.target === target && thread.status !== Thread.STATUS_DONE);

const savedLayout = vm => {
    const json = JSON.parse(vm.toJSON());
    const names = targets => (targets || []).filter(t => !t.isStage).map(t => t.name);
    return {
        top: names(json.targets),
        scenes: json.scenes.map(scene => ({id: scene.id, sprites: scene.targets ? names(scene.targets) : null}))
    };
};

// ----------------------------------------------------------------------

test('积木声明：在「场景之间通信」组里，菜单是「自己」+ 角色、场景', async t => {
    const {ext, spriteA} = await makeFixture();
    const info = ext.getInfo();
    const block = info.blocks.find(entry => entry.opcode === 'moveSpriteToScene');
    t.ok(block, '有这块积木');
    t.equal(block.blockType, 'command', '命令积木');
    t.equal(block.arguments.SPRITE.menu, 'spritesOrMyself', 'SPRITE 用新菜单');
    t.equal(block.arguments.SPRITE.defaultValue, '_myself_', '默认是「自己」');
    t.equal(block.arguments.SCENE.menu, 'scenes', 'SCENE 用现成的场景菜单');
    t.notOk(block.compile, '会等待，不声明 compile');
    t.ok(info.menus.spritesOrMyself.acceptReporters, '角色菜单能塞报告积木');

    // 往前找最近的那个组标题
    const index = info.blocks.indexOf(block);
    const group = info.blocks.slice(0, index).reverse()
        .find(entry => typeof entry === 'string' && /\|(fold|fold-closed)$/.test(entry));
    t.equal(group, `---${ext.t('group.message')}|fold-closed`, '在「场景之间通信」组里');

    const items = ext.getSpriteOrMyselfMenuItems(spriteA.id);
    t.equal(items[0].value, '_myself_', '角色里第一项是「自己」');
    t.notOk(items.some(item => item.value === spriteA.getName()), '不列自己的名字');
    const stage = ext.runtime.targets.find(target => target.isStage);
    const stageItems = ext.getSpriteOrMyselfMenuItems(stage.id);
    t.notOk(stageItems.some(item => item.value === '_myself_'), '舞台上没有「自己」');
    t.ok(stageItems.length > 0, '舞台上也不是空的');
    t.ok(stageItems.some(item => item.value === spriteA.getName()), '舞台上列出角色');
});

const backgroundCase = async (t, compiled) => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB} = await makeFixture({compiled});
    const originalName = spriteA.getName();
    const before = savedLayout(vm);
    const varId = addMoveScript(spriteA, '_myself_', sceneB);
    let changed = 0;
    runtime.on('PROJECT_CHANGED', () => changed++);

    vm.greenFlag();
    vm.startScene(sceneB);
    t.equal(scenes.get(sceneB).state, 'live', '关卡二在后台跑着');
    step(runtime, 3);

    t.equal(spriteA.sceneId, sceneB, '角色归到关卡二');
    t.ok(runtime.targets.includes(spriteA), '还在场上（后台场景也在场）');
    t.not(spriteA.getName(), spriteB.getName(), '和关卡二里那个同名角色错开了名字');
    t.equal(liveThreadsOf(runtime, spriteA).length, 1, '脚本没停');
    const counted = spriteA.variables[varId].value;
    step(runtime, 3);
    t.ok(spriteA.variables[varId].value > counted, `搬过去之后脚本接着跑（${counted} → ${spriteA.variables[varId].value}）`);
    t.equal(changed, 0, '积木搬家不把作品标脏');
    if (compiled) t.ok(liveThreadsOf(runtime, spriteA)[0].isCompiled, '走的是编译器');

    vm.stopAll();
    t.equal(spriteA.sceneId, sceneA, '停止后回到原来的场景');
    t.equal(spriteA.getName(), originalName, '名字也改回来了');
    t.ok(runtime.targets.includes(spriteA), '原场景是前台，回到场上');
    t.same(savedLayout(vm), before, '存盘里的布局和搬之前一模一样');
    t.equal(scenes._scriptMoves.size, 0, '记录清空');
};

test('搬到后台运行中的场景：脚本接着跑，停止后搬回（解释器）', async t => {
    await backgroundCase(t, false);
});

test('搬到后台运行中的场景：脚本接着跑，停止后搬回（编译器）', async t => {
    await backgroundCase(t, true);
});

test('搬到休眠场景：脚本停掉；绿旗搬回来', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA} = await makeFixture();
    const before = savedLayout(vm);
    addMoveScript(spriteA, '_myself_', sceneB);
    vm.greenFlag();
    step(runtime, 3);

    t.equal(scenes.get(sceneB).state, 'dormant', '关卡二休眠着');
    t.ok(scenes.get(sceneB).targets.includes(spriteA), '角色进了关卡二的休眠列表');
    t.notOk(runtime.targets.includes(spriteA), '不在场上了');
    t.equal(liveThreadsOf(runtime, spriteA).length, 0, '它的脚本停了');
    t.not(JSON.stringify(savedLayout(vm)), JSON.stringify(before), '跑着的时候存盘看得到搬家（运行时状态）');

    vm.greenFlag();
    t.equal(spriteA.sceneId, sceneA, '绿旗搬回原场景');
    t.ok(runtime.targets.includes(spriteA), '回到场上');
    vm.stopAll();
    t.same(savedLayout(vm), before, '停止后的存盘布局还是原样');
});

const unloadedCase = async (t, compiled) => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA} = await makeFixture({compiled});
    const before = savedLayout(vm);
    addMoveScript(spriteA, '_myself_', sceneB);
    t.equal(vm.unloadScene(sceneB), true, '先把关卡二卸载');
    t.equal(scenes.get(sceneB).state, 'unloaded', '卸载着');

    vm.greenFlag();
    step(runtime, 1);
    t.equal(spriteA.sceneId, sceneA, '还没装好：角色还在原地');
    t.equal(liveThreadsOf(runtime, spriteA).length, 1, '脚本停在这块积木上等');
    await settle(60);
    step(runtime, 2);

    t.equal(scenes.get(sceneB).state, 'dormant', '关卡二装回来了');
    t.ok(scenes.get(sceneB).targets.includes(spriteA), '然后角色搬了进去');
    t.equal(liveThreadsOf(runtime, spriteA).length, 0, '搬进休眠场景，脚本停了');

    vm.stopAll();
    t.equal(spriteA.sceneId, sceneA, '停止后搬回');
    t.same(savedLayout(vm), before, '存盘布局原样');
};

test('目标场景卸载着：先装回来再搬（解释器）', async t => {
    await unloadedCase(t, false);
});

test('目标场景卸载着：先装回来再搬（编译器）', async t => {
    await unloadedCase(t, true);
});

test('目标场景装不回来：什么都不做，脚本接着往下走', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA} = await makeFixture();
    const varId = addMoveScript(spriteA, '_myself_', sceneB);
    vm.unloadScene(sceneB);
    scenes.loadScene = () => Promise.reject(new Error('装不回来'));
    vm.greenFlag();
    step(runtime, 1);
    await settle();
    step(runtime, 3);
    t.equal(spriteA.sceneId, sceneA, '角色没动');
    t.ok(spriteA.variables[varId].value > 0, '脚本没有卡住，也没被打断');
});

test('跨场景角色：搬了变单场景，停止后变回跨场景', async t => {
    const {vm, runtime, scenes, sceneB, spriteA} = await makeFixture();
    scenes.setSpriteScenes(spriteA.id, '*');
    t.ok(scenes.isSharedTarget(spriteA), '先设成跨场景角色');
    const before = savedLayout(vm);
    addMoveScript(spriteA, '_myself_', sceneB);
    vm.greenFlag();
    step(runtime, 3);
    t.notOk(scenes.isSharedTarget(spriteA), '搬过去之后不再是跨场景角色');
    t.equal(spriteA.sceneId, sceneB, '归关卡二');

    vm.stopAll();
    t.ok(scenes.isSharedTarget(spriteA), '停止后又是跨场景角色');
    t.equal(scenes.getSpriteScenes(spriteA.id), '*', '名单还是「全部场景」');
    t.ok(runtime.targets.includes(spriteA), '在前台场景里看得见');
    t.same(savedLayout(vm), before, '存盘布局原样');
});

test('克隆体先删掉；同场景、舞台、找不到的角色都不动', async t => {
    const {runtime, scenes, sceneA, sceneB, spriteA, ext} = await makeFixture();
    const clone = spriteA.makeClone();
    runtime.addTarget(clone);
    t.equal(spriteA.sprite.clones.length, 2, '有一个克隆体');
    scenes.startScene(sceneB);
    t.equal(scenes.moveSpriteByScript(spriteA.id, sceneB), true, '搬了');
    t.equal(spriteA.sprite.clones.length, 1, '克隆体被删了');
    t.notOk(runtime.targets.includes(clone), '克隆体不在场上了');

    t.equal(scenes.moveSpriteByScript(spriteA.id, sceneB), false, '已经在那儿：不动');
    const stage = runtime.targets.find(target => target.isStage && target.sceneId === sceneA);
    t.equal(scenes.moveSpriteByScript(stage.id, sceneB), false, '舞台：不动');
    t.equal(scenes.moveSpriteByScript('不存在', sceneB), false, '找不到角色：不动');
    t.equal(scenes.moveSpriteByScript(spriteA.id, '不存在'), false, '找不到场景：不动');

    // 克隆体说「自己」不算数
    const clone2 = spriteA.makeClone();
    runtime.addTarget(clone2);
    t.equal(ext._spriteFromMenu('_myself_', {target: clone2}), null, '克隆体的「自己」不搬本体');
    t.equal(ext._spriteFromMenu('_myself_', {target: stage}), null, '舞台的「自己」不搬');
});

test('停止时原场景已经卸载：先装回来再搬回去', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteB} = await makeFixture();
    const before = savedLayout(vm);
    t.equal(scenes.moveSpriteByScript(spriteB.id, sceneA), true, '关卡二的角色被搬到前台场景');
    t.ok(runtime.targets.includes(spriteB), '在场上');
    t.equal(vm.unloadScene(sceneB), true, '然后关卡二被卸载');

    vm.stopAll();
    t.equal(spriteB.sceneId, sceneA, '停止那一刻原场景还没装回来，先留在原地');
    await settle(80);
    t.equal(scenes.get(sceneB).state, 'dormant', '原场景装回来了');
    t.ok(scenes.get(sceneB).targets.includes(spriteB), '角色搬回了原场景');
    t.notOk(runtime.targets.includes(spriteB), '不在前台了');
    t.same(savedLayout(vm), before, '存盘布局原样');
});

test('搬完之后角色被删 / 原场景被删 / 作品被换掉：停止时不抛错', async t => {
    {
        const {vm, scenes, sceneB, spriteA} = await makeFixture();
        scenes.moveSpriteByScript(spriteA.id, sceneB);
        vm.deleteSprite(spriteA.id);
        t.doesNotThrow(() => vm.stopAll(), '角色被删：停止不抛错');
        t.equal(scenes._scriptMoves.size, 0, '记录清空');
    }
    {
        const {vm, runtime, scenes, sceneA, sceneB, spriteB} = await makeFixture();
        scenes.moveSpriteByScript(spriteB.id, sceneA);
        // 删场景先 stopAll：角色在场景被删之前就搬回去了，跟着原场景一起走 —— 和没跑过一样
        vm.deleteScene(sceneB);
        await settle();
        t.notOk(runtime.targets.includes(spriteB), '原场景被删：角色先搬回去，随原场景一起删掉');
        t.equal(scenes._scriptMoves.size, 0, '记录清空');
        t.doesNotThrow(() => vm.stopAll(), '之后再停止也不抛错');
    }
    {
        const {vm, scenes, sceneB, spriteA} = await makeFixture();
        scenes.moveSpriteByScript(spriteA.id, sceneB);
        await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
        await settle();
        t.equal(vm.runtime.scenes._scriptMoves.size, 0, '换作品：记录清空');
        t.doesNotThrow(() => vm.stopAll(), '换作品之后停止不抛错');
    }
});

test('编辑器里亲手搬过：以编辑器为准，停止时不再搬回去', async t => {
    const {vm, scenes, sceneA, sceneB, spriteA} = await makeFixture();
    let changed = 0;
    vm.runtime.on('PROJECT_CHANGED', () => changed++);
    scenes.moveSpriteByScript(spriteA.id, sceneB);
    t.equal(changed, 0, '积木搬家不标脏');
    vm.moveSpriteToScene(spriteA.id, sceneA);
    t.ok(changed > 0, '编辑器搬家标脏');
    t.equal(scenes._scriptMoves.size, 0, '记录划掉了');
    vm.moveSpriteToScene(spriteA.id, sceneB);
    vm.stopAll();
    t.equal(spriteA.sceneId, sceneB, '停止后留在编辑器搬到的地方');
});
