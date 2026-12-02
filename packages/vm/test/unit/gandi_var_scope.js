const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Variable = require('../../src/engine/variable');
const MonitorRecord = require('../../src/engine/monitor-record');

/*
 * 改一个已经有的变量归谁：角色私有 ↔ 舞台（全局 / 仅本场景）。
 *
 * 「仅本角色」这一档和另外两档不一样 —— 它是**搬家**：变量在角色和舞台之间换主人，id 和值都不动。
 * 所以要盯的是三件事：变量落在了正确的那张表里（而且从旧的那张彻底消失，多场景下是每一张）、
 * 监视器跟着改口（舞台上的没有 targetId，角色的有）、名字撞了不许搬。
 *
 * 场景那两档之间的换法在 gandi_scene_vars.js，这里不重复。
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const loadDefault = vm => vm.loadProject(readFileToBuffer(DEFAULT_SB3));
const originals = vm => vm.runtime.scenes.allOriginalTargets();
const spriteOf = vm => originals(vm).find(target => !target.isStage);
const stageOf = vm => vm.runtime.getTargetForStage();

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
 * 每个场景的舞台表里，这个 id 是不是**真条目**（占位实例不算）。
 * @param {object} stage 舞台
 * @param {string} id 变量 id
 * @returns {boolean} 是不是真条目
 */
const realIn = (stage, id) => {
    const variable = stage.variables[id];
    return !!variable && !Variable.isSceneGhost(variable);
};

const allStages = vm => vm.runtime.scenes.scenes.map(scene => vm.runtime.scenes.stageOfScene(scene));

test('角色私有 → 全局：搬上舞台，每个场景都看得见', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    await settle();
    stubStorage(vm);
    const sceneA = vm.runtime.scenes.currentId;
    await vm.addScene('关卡二', emptyStageJSON(vm));
    await settle();
    vm.switchScene(sceneA);

    const sprite = spriteOf(vm);
    sprite.createVariable('lv-speed', '速度', Variable.SCALAR_TYPE);
    sprite.variables['lv-speed'].value = 7;

    t.equal(vm.getVariableScope('lv-speed'), 'local', '一开始是角色私有的');
    t.equal(vm.getVariableOwner('lv-speed').name, sprite.getName(), '说得出归谁');

    t.ok(vm.setVariableScope('lv-speed', 'global'), '改成全局');
    t.equal(vm.getVariableScope('lv-speed'), 'global', '现在是全局的');
    t.notOk(sprite.variables['lv-speed'], '角色身上没有了');
    allStages(vm).forEach(stage => t.ok(realIn(stage, 'lv-speed'), '每个场景的舞台上都有'));
    t.equal(stageOf(vm).variables['lv-speed'].value, 7, '值跟着走');
    t.equal(
        stageOf(vm).variables['lv-speed'],
        vm.runtime.scenes.stageOfScene(vm.runtime.scenes.scenes[1]).variables['lv-speed'],
        '各表里是同一个实例'
    );
    t.end();
});

test('全局 → 角色私有：从每张舞台表里消失，只剩那个角色有', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    await settle();
    stubStorage(vm);
    const sceneA = vm.runtime.scenes.currentId;
    await vm.addScene('关卡二', emptyStageJSON(vm));
    await settle();
    vm.switchScene(sceneA);

    const sprite = spriteOf(vm);
    stageOf(vm).createVariable('gv-coin', '金币', Variable.SCALAR_TYPE);
    stageOf(vm).variables['gv-coin'].value = 30;

    const impact = vm.getVariableScopeImpact('gv-coin', 'local', {targetId: sprite.id});
    t.ok(impact.ok, '这一步做得了');
    t.equal(impact.blocked, null, '没有拦住的理由');

    t.ok(vm.setVariableScope('gv-coin', 'local', {targetId: sprite.id}), '改成仅本角色');
    t.equal(vm.getVariableScope('gv-coin'), 'local', '现在是角色私有的');
    t.equal(vm.getVariableOwner('gv-coin').targetId, sprite.id, '归那个角色');
    t.equal(sprite.variables['gv-coin'].value, 30, '值跟着走');
    allStages(vm).forEach(stage =>
        t.notOk(
            Object.prototype.hasOwnProperty.call(stage.variables, 'gv-coin'),
            '每张舞台表里都没有了（连占位实例也没有）'
        )
    );
    t.end();
});

test('仅本场景 → 角色私有：场景标记和占位实例一起撤掉', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    await settle();
    stubStorage(vm);
    const sceneA = vm.runtime.scenes.currentId;
    await vm.addScene('关卡二', emptyStageJSON(vm));
    await settle();
    vm.switchScene(sceneA);

    const sprite = spriteOf(vm);
    stageOf(vm).createVariable('sv-hp', '血量', Variable.SCALAR_TYPE);
    vm.setVariableScope('sv-hp', 'scene');
    t.equal(vm.getVariableScope('sv-hp'), 'scene', '先是场景私有的');

    t.ok(vm.setVariableScope('sv-hp', 'local', {targetId: sprite.id}), '改成仅本角色');
    t.equal(vm.getVariableScope('sv-hp'), 'local', '现在是角色私有的');
    t.notOk(vm.runtime.scenes.sceneVarIds.has('sv-hp'), '不再算场景变量');
    allStages(vm).forEach(stage =>
        t.notOk(
            Object.prototype.hasOwnProperty.call(stage.variables, 'sv-hp'),
            '占位实例也清干净了'
        )
    );
    t.end();
});

test('名字撞了不许搬', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    await settle();
    stubStorage(vm);
    const sprite = spriteOf(vm);

    stageOf(vm).createVariable('gv-score', '分数', Variable.SCALAR_TYPE);
    sprite.createVariable('lv-score', '分数', Variable.SCALAR_TYPE);

    const up = vm.getVariableScopeImpact('lv-score', 'global');
    t.notOk(up.ok, '角色的那个搬不上舞台');
    t.match(up.blocked, /已经有一个叫/, '说得出为什么');
    t.notOk(vm.setVariableScope('lv-score', 'global'), '真的没搬');
    t.equal(vm.getVariableScope('lv-score'), 'local', '还在角色身上');

    const down = vm.getVariableScopeImpact('gv-score', 'local', {targetId: sprite.id});
    t.notOk(down.ok, '舞台上那个也搬不下去');
    t.match(down.blocked, /已经有一个叫/, '同样说得出为什么');
    t.notOk(vm.setVariableScope('gv-score', 'local', {targetId: sprite.id}), '真的没搬');
    t.ok(stageOf(vm).variables['gv-score'], '还在舞台上');
    t.end();
});

test('监视器跟着改口', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    await settle();
    stubStorage(vm);
    const sprite = spriteOf(vm);

    stageOf(vm).createVariable('gv-coin', '金币', Variable.SCALAR_TYPE);
    // 勾上监视器：舞台变量的监视器没有 targetId
    vm.runtime.monitorBlocks.createBlock({
        id: 'gv-coin',
        opcode: 'data_variable',
        inputs: {},
        fields: {VARIABLE: {name: '金币', id: 'gv-coin', variableType: ''}},
        next: null,
        parent: null,
        shadow: false,
        topLevel: true,
        isMonitored: true,
        targetId: null
    });
    vm.runtime.requestAddMonitor(MonitorRecord({
        id: 'gv-coin',
        targetId: null,
        spriteName: null,
        opcode: 'data_variable',
        params: {VARIABLE: '金币'},
        value: '',
        mode: 'default'
    }));

    vm.setVariableScope('gv-coin', 'local', {targetId: sprite.id});
    const monitor = vm.runtime.requestUpdateMonitor && vm.runtime._monitorState.get('gv-coin');
    t.equal(monitor.get('targetId'), sprite.id, '监视器认了新主人');
    t.equal(monitor.get('spriteName'), sprite.getName(), '名字也跟上了');
    t.equal(vm.runtime.monitorBlocks.getBlock('gv-coin').targetId, sprite.id, '监视器积木上也记了');

    vm.setVariableScope('gv-coin', 'global');
    const back = vm.runtime._monitorState.get('gv-coin');
    t.equal(back.get('targetId'), null, '搬回舞台之后又没有 targetId 了');
    t.equal(back.get('spriteName'), null, '角色名也清了');
    t.end();
});

test('存盘读回来还在原处', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    await settle();
    stubStorage(vm);
    const sprite = spriteOf(vm);

    stageOf(vm).createVariable('gv-coin', '金币', Variable.SCALAR_TYPE);
    stageOf(vm).variables['gv-coin'].value = 12;
    vm.setVariableScope('gv-coin', 'local', {targetId: sprite.id});

    const json = JSON.parse(vm.toJSON());
    const stageJSON = json.targets.find(target => target.isStage);
    const spriteJSON = json.targets.find(target => !target.isStage);
    t.notOk(stageJSON.variables['gv-coin'], '不在舞台那一段里');
    t.ok(spriteJSON.variables['gv-coin'], '在角色那一段里');
    t.equal(spriteJSON.variables['gv-coin'][1], 12, '值也存下来了');

    await vm.loadProject(json);
    await settle();
    t.equal(vm.getVariableScope('gv-coin'), 'local', '读回来还是角色私有的');
    t.equal(spriteOf(vm).variables['gv-coin'].value, 12, '值还在');
    t.end();
});
