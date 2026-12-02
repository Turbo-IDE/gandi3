const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Variable = require('../../src/engine/variable');

/*
 * 「舞台在演哪个场景」与「编辑器在看哪个场景」是两个东西。
 *
 * - 前台 `scenes.currentId`：舞台画面、运行中的脚本、监视器。积木、绿旗、红旗都动得了它。
 * - 编辑 `scenes.editingId`：角色列表、工作区、积木栏。**只有用户在编辑器里的动作动得了它。**
 *
 * 从前是一个变量干两件事：积木一切场景，用户正在改的工作区、角色列表、积木栏全被换走。
 * 这份测试盯着分家之后的三条：切换来源决定编辑场景跟不跟、休眠场景照样能编辑、
 * 积木栏里的舞台变量是编辑场景那一份。
 *
 * make-test-vm 没有渲染器 / 音频引擎，这里只看数据。
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const originals = vm => vm.runtime.scenes.allOriginalTargets();
const spriteNamed = (vm, name) => originals(vm).find(target => target.sprite.name === name);

// 新建场景走的是没有 zip 的装载路径，会问 storage 要资源；测试不碰网络，用内存里已有的应答
const stubStorage = vm => {
    const known = new Map();
    originals(vm).forEach(target => {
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

/**
 * 两个场景：A（默认作品，有 Sprite1）和 B（空的，只有舞台）。
 * @returns {Promise.<object>} vm 与两个场景 id
 */
const makeFixture = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    await settle();
    stubStorage(vm);
    const scenes = vm.runtime.scenes;
    const sceneA = scenes.currentId;
    const sceneB = await vm.addScene('关卡二', emptyStageJSON(vm));
    await settle();
    return {vm, scenes, sceneA, sceneB};
};

test('积木切场景不动编辑场景，编辑器切换两个一起动', async t => {
    const {vm, scenes, sceneA, sceneB} = await makeFixture();
    t.equal(scenes.currentId, sceneA, '一开始舞台演 A');
    t.equal(scenes.editingId, sceneA, '一开始也在编辑 A');

    const sprite = spriteNamed(vm, 'Sprite1');
    vm.setEditingTarget(sprite.id);
    t.equal(vm.editingTarget.id, sprite.id, '在编辑 A 里的角色');

    // 积木切场景：source 'script'
    scenes.switchTo(sceneB, {source: 'script', fireHats: false});
    t.equal(scenes.currentId, sceneB, '舞台换到 B 了');
    t.equal(scenes.editingId, sceneA, '编辑场景没动');
    t.equal(vm.editingTarget.id, sprite.id, '工作区还是原来那个角色');
    t.equal(vm.runtime.targets.indexOf(vm.editingTarget), -1, '它已经不在场上了，可照样在编辑');

    // 绿旗那条路（切回入口场景）同样不动编辑场景
    scenes.switchTo(sceneA, {source: 'greenflag', fireHats: false});
    t.equal(scenes.currentId, sceneA, '舞台回到 A');
    t.equal(scenes.editingId, sceneA, '编辑场景仍然是 A');

    // 用户在编辑器里切：两个一起去
    vm.switchScene(sceneB);
    t.equal(scenes.currentId, sceneB, '舞台去了 B');
    t.equal(scenes.editingId, sceneB, '编辑器也去了 B');
    t.end();
});

test('只换编辑场景 / 只换前台 / 跟过去', async t => {
    const {vm, scenes, sceneA, sceneB} = await makeFixture();

    t.equal(vm.setEditingScene(sceneB), true, '只换编辑场景');
    t.equal(scenes.editingId, sceneB, '编辑器在 B');
    t.equal(scenes.currentId, sceneA, '舞台还在演 A');
    t.equal(vm.getEditingSceneId(), sceneB, 'vm.getEditingSceneId 报的是 B');

    // 「显示场景 X」只换前台：目标要先在场上
    scenes.startScene(sceneB, {background: true, fireHats: false});
    t.equal(vm.showScene(sceneB), true, '只换前台');
    t.equal(scenes.currentId, sceneB, '舞台演 B 了');
    t.equal(scenes.editingId, sceneB, '编辑场景没被它动过（本来就是 B）');

    t.equal(vm.setEditingScene(sceneA), true, '回 A 编辑');
    t.equal(scenes.currentId, sceneB, '舞台仍然演 B');
    t.equal(vm.followStageScene(), true, '跟过去');
    t.equal(scenes.editingId, sceneB, '编辑场景对齐到前台');
    t.end();
});

test('角色名单按编辑场景出，不按前台', async t => {
    const {vm, scenes, sceneB} = await makeFixture();
    const sprite = spriteNamed(vm, 'Sprite1');
    vm.setEditingTarget(sprite.id);

    scenes.switchTo(sceneB, {source: 'script', fireHats: false});
    const names = vm.runtime.scenes.editingPanelTargets().map(target => target.getName());
    t.ok(names.indexOf('Sprite1') !== -1, '列的还是 A 的角色');
    t.equal(scenes.currentId, sceneB, '舞台演的是 B');

    let payload = null;
    vm.on('targetsUpdate', data => {
        payload = data;
    });
    vm.emitTargetsUpdate(false);
    const reported = payload.targetList.map(one => one.name);
    t.ok(reported.indexOf('Sprite1') !== -1, 'targetsUpdate 的载荷也是 A 的');
    t.end();
});

test('积木栏里的舞台变量是编辑场景那一份', async t => {
    const {vm, scenes, sceneA, sceneB} = await makeFixture();
    const stageA = scenes.stageOfScene(scenes.get(sceneA));
    const stageB = scenes.stageOfScene(scenes.get(sceneB));

    // 各给一个「仅本场景」的舞台变量：它只住在自己场景那张表里
    stageA.createVariable('va', '甲的血量', Variable.SCALAR_TYPE);
    vm.setVariableScope('va', 'scene');
    vm.switchScene(sceneB);
    stageB.createVariable('vb', '乙的分数', Variable.SCALAR_TYPE);
    vm.setVariableScope('vb', 'scene');

    // 回 A 编辑，然后让积木把舞台切到 B
    vm.switchScene(sceneA);
    const sprite = spriteNamed(vm, 'Sprite1');
    vm.setEditingTarget(sprite.id);
    scenes.switchTo(sceneB, {source: 'script', fireHats: false});
    t.equal(scenes.currentId, sceneB, '舞台演 B');
    t.equal(scenes.editingId, sceneA, '还在编辑 A');

    const inScope = sprite.getAllVariableNamesInScopeByType(Variable.SCALAR_TYPE);
    t.ok(inScope.indexOf('甲的血量') !== -1, '看得见自己场景的变量');
    t.equal(inScope.indexOf('乙的分数'), -1, '看不见别的场景的变量');
    t.equal(vm.runtime.getStageForTarget(sprite), stageA, '它读的是 A 的舞台');
    t.equal(vm.runtime.getEditingStage(), stageA, '编辑器看的也是 A 的舞台');
    t.end();
});

test('休眠场景里的角色照样改名、排序、删除', async t => {
    const {vm, scenes, sceneA, sceneB} = await makeFixture();
    const sprite = spriteNamed(vm, 'Sprite1');
    await vm.duplicateSprite(sprite.id);
    await settle();
    vm.setEditingTarget(sprite.id);

    // 积木把舞台切走，A 收回休眠 —— 编辑器留在 A
    scenes.switchTo(sceneB, {source: 'script', fireHats: false});
    t.equal(scenes.get(sceneA).state, 'dormant', 'A 休眠了');
    t.equal(scenes.editingId, sceneA, '编辑器还在 A');

    vm.renameSprite(sprite.id, '主角');
    t.equal(sprite.getName(), '主角', '休眠角色改得了名');

    const before = scenes.editingPanelTargets().map(target => target.id);
    t.equal(vm.reorderTarget(1, 2), true, '休眠场景里排得了序');
    const after = scenes.editingPanelTargets().map(target => target.id);
    t.not(after.join(), before.join(), '顺序真的变了');

    const doomed = scenes.editingPanelTargets().find(target => !target.isStage && target !== sprite);
    vm.deleteSprite(doomed.id);
    t.equal(scenes.editingPanelTargets().indexOf(doomed), -1, '删掉的角色不在名单里了');
    t.equal((scenes.get(sceneA).targets || []).indexOf(doomed), -1, '场景记录里也没有它了');

    // 改动留在 target 上，切回去还在
    vm.switchScene(sceneA);
    t.equal(spriteNamed(vm, '主角').id, sprite.id, '切回去改名还在');
    t.end();
});

test('删掉正在编辑的场景 / 不许卸载正在编辑的场景', async t => {
    const {vm, scenes, sceneA, sceneB} = await makeFixture();
    vm.setEditingScene(sceneB);
    t.equal(scenes.editingId, sceneB, '在编辑 B');
    t.equal(scenes.currentId, sceneA, '舞台演 A');

    t.throws(() => vm.unloadScene(sceneB), '正在编辑的场景卸不掉');

    vm.deleteScene(sceneB);
    t.equal(scenes.editingId, sceneA, '删掉之后编辑跟到前台');
    t.ok(vm.editingTarget, '编辑目标没有指空');
    t.end();
});

test('导入成场景：作品里的模块角色（#modules/）收进跨场景角色，运行、停止之后照样存进作品', async t => {
    const source = makeTestVM();
    await source.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    const sprite = source.runtime.targets.find(target => !target.isStage);
    source.renameSprite(sprite.id, '#modules/工具箱');
    const sb3 = await source.saveProjectSb3('arraybuffer');

    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    const scenes = vm.runtime.scenes;
    const id = await vm.importSceneSb3(sb3, {name: '导入的'});
    const modules = () => scenes.allOriginalTargets().filter(target => target.isModule);
    t.equal(modules().length, 1, '模块角色在');
    t.ok(scenes.isSharedTarget(modules()[0]), '收进了跨场景角色');
    t.notOk((scenes.get(id).targets || []).some(target => target.isModule), '不再挂在导入的场景记录里');

    vm.startScene(id);
    vm.stopScene(id);
    vm.startScene(id);
    vm.showScene(id);
    t.equal(vm.runtime.targets.filter(target => target.isModule).length, 1, '进出场景几次，场上只有一个');
    const json = JSON.parse(vm.toJSON());
    const saved = json.targets.concat(...json.scenes.map(scene => scene.targets || []))
        .filter(target => target.name === '#modules/工具箱');
    t.equal(saved.length, 1, '存盘里恰好一份');
    t.end();
});
