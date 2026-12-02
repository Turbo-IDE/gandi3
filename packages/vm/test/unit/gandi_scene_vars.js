const test = require('tap').test;
const path = require('path');
const JSZip = require('@turbowarp/jszip');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Variable = require('../../src/engine/variable');
const MonitorRecord = require('../../src/engine/monitor-record');

/*
 * 跨场景角色（角色的场景名单）与场景变量（「仅本场景」的舞台变量）的序列化往返。
 * make-test-vm 没有渲染器 / 音频引擎，这里只看数据：写出来的 JSON 长什么样、读回来还是不是那回事。
 * 运行时行为（切场景时谁留在场上）是 A1 的部分，不在这里重复。
 *
 * 模型：**一个场景变量只存在于它所属场景的舞台表里**（和「仅本角色」完全对称）。别的场景的
 * 表里那个 id 上放的是不可枚举的占位实例 —— `Object.keys` / 序列化 / 积木栏都看不见它，
 * 只有编译器用的 `hasOwnProperty` 看得见（编译产物跨场景复用，判据不能分叉）。
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');
const decoder = new TextDecoder();

const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const loadDefault = vm => vm.loadProject(readFileToBuffer(DEFAULT_SB3));
const originals = vm => vm.runtime.scenes.allOriginalTargets();
const spriteNamed = (vm, name) => originals(vm).find(target => target.sprite.name === name);
const stageVars = vm => vm.runtime.getTargetForStage().variables;
const varIdNamed = (vm, name) => {
    const vars = stageVars(vm);
    return Object.keys(vars).find(id => vars[id].name === name) || null;
};
const sceneNamed = (vm, name) => {
    const scene = vm.runtime.scenes.scenes.find(s => s.name === name);
    return scene ? scene.id : null;
};
const stageOfScene = (vm, sceneId) => vm.runtime.scenes.stageOfScene(vm.runtime.scenes.get(sceneId));

/**
 * 给一个角色挂一段「把舞台变量的值抄进自己的局部变量」的脚本：读到的是哪个场景那一份，
 * 跑完看局部变量就知道。
 * @param {object} target 角色
 * @param {string} prefix 积木 id 前缀（同一个角色可以挂好几段）
 * @param {string} stageVarId 要读的舞台变量 id
 * @param {string} stageVarName 它的名字
 * @param {string} localVarId 抄到哪个局部变量
 * @returns {string} 顶层积木 id
 */
const addProbeScript = (target, prefix, stageVarId, stageVarName, localVarId) => {
    target.blocks.createBlock({
        id: `${prefix}-read`,
        opcode: 'data_variable',
        inputs: {},
        fields: {VARIABLE: {name: stageVarName, id: stageVarId, variableType: ''}},
        next: null,
        parent: `${prefix}-set`,
        shadow: false,
        topLevel: false
    });
    target.blocks.createBlock({
        id: `${prefix}-set`,
        opcode: 'data_setvariableto',
        inputs: {VALUE: {name: 'VALUE', block: `${prefix}-read`, shadow: null}},
        fields: {VARIABLE: {name: target.variables[localVarId].name, id: localVarId, variableType: ''}},
        next: null,
        parent: null,
        shadow: false,
        topLevel: true
    });
    target.blocks.resetCache();
    return `${prefix}-set`;
};

/**
 * 跑一遍 addProbeScript 挂的脚本。
 * @param {VirtualMachine} vm vm
 * @param {object} target 角色
 * @param {string} topBlock 顶层积木 id
 * @param {string} localVarId 局部变量 id
 * @returns {*} 脚本读到的值
 */
const runProbe = (vm, target, topBlock, localVarId) => {
    target.variables[localVarId].value = '没跑';
    vm.runtime._pushThread(topBlock, target);
    for (let i = 0; i < 20 && vm.runtime.threads.length > 0; i++) vm.runtime._step();
    return target.variables[localVarId].value;
};

// 新建场景走的是没有 zip 的装载路径，会问 storage 要资源；测试不能碰网络，用内存里已有的应答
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
 * 把当前作品打成 sb3 Buffer，资源随行。
 * @param {VirtualMachine} vm 作品所在的 vm
 * @param {function=} mutate 先改一手 project.json（模拟老编辑器保存出来的样子）
 * @returns {Promise<Buffer>} sb3
 */
const packProject = (vm, mutate) => {
    const files = vm.saveProjectSb3DontZip();
    const json = JSON.parse(decoder.decode(files['project.json']));
    if (mutate) mutate(json);
    const zip = new JSZip();
    zip.file('project.json', JSON.stringify(json));
    Object.keys(files).forEach(name => {
        if (name !== 'project.json') zip.file(name, files[name]);
    });
    return zip.generateAsync({type: 'nodebuffer'});
};

const targetNamed = (targets, name) => (targets || []).find(target => target.name === name);

/**
 * 造一个三场景的作品：Sprite1 是普通角色，Keeper 在所有场景，Guard 只在关卡二 / 关卡三；
 * 主场景上一个标量、一个列表是它的私有变量，关卡二上另有它自己的一对，还有一个全局标量。
 * @returns {Promise<object>} vm 与几个 id
 */
const makeFixture = async () => {
    const vm = makeTestVM();
    await loadDefault(vm);
    await settle();
    stubStorage(vm);

    const scenes = vm.runtime.scenes;
    const sceneA = scenes.currentId;
    const sceneB = await vm.addScene('关卡二', emptyStageJSON(vm));
    await settle();
    const sceneC = await vm.addScene('关卡三', emptyStageJSON(vm));
    await settle();
    vm.switchScene(sceneA);

    const stage = vm.runtime.getTargetForStage();
    stage.createVariable('sv-score', '分数', Variable.SCALAR_TYPE);
    stage.createVariable('sv-bag', '背包', Variable.LIST_TYPE);
    stage.createVariable('gv-coin', '金币', Variable.SCALAR_TYPE);
    vm.setVariableScope('sv-score', 'scene');
    vm.setVariableScope('sv-bag', 'scene');

    // 场景一的值
    stageVars(vm)['sv-score'].value = 'A分';
    stageVars(vm)['sv-bag'].value = ['a1', 'a2'];
    stageVars(vm)['gv-coin'].value = '共用';
    // 场景二自己那一对私有变量：新模型里它们只存在于场景二，场景一根本看不见
    vm.switchScene(sceneB);
    const stageB = vm.runtime.getTargetForStage();
    stageB.createVariable('bv-score', '关卡二分数', Variable.SCALAR_TYPE);
    stageB.createVariable('bv-bag', '关卡二背包', Variable.LIST_TYPE);
    vm.setVariableScope('bv-score', 'scene');
    vm.setVariableScope('bv-bag', 'scene');
    stageVars(vm)['bv-score'].value = 'B分';
    stageVars(vm)['bv-bag'].value = ['b1'];
    vm.switchScene(sceneA);

    await vm.duplicateSprite(spriteNamed(vm, 'Sprite1').id);
    await settle();
    const keeper = spriteNamed(vm, 'Sprite2');
    vm.renameSprite(keeper.id, 'Keeper');
    await vm.duplicateSprite(spriteNamed(vm, 'Sprite1').id);
    await settle();
    const guard = spriteNamed(vm, 'Sprite2');
    vm.renameSprite(guard.id, 'Guard');

    vm.setSpriteScenes(keeper.id, '*');
    vm.setSpriteScenes(guard.id, [sceneB, sceneC]);

    return {vm, scenes, sceneA, sceneB, sceneC, keeperId: keeper.id, guardId: guard.id};
};

test('跨场景角色与场景变量：写出来的形状', async t => {
    const {vm, sceneB, sceneC, keeperId, guardId} = await makeFixture();
    const json = JSON.parse(vm.toJSON());

    // 顶层 targets 是入口场景；跨场景角色接在它后面，老编辑器照常看得到
    const names = json.targets.map(target => target.name);
    t.same(names, ['Stage', 'Sprite1', 'Keeper', 'Guard'], '跨场景角色写进入口场景的 targets');
    t.equal(targetNamed(json.targets, 'Keeper').scenes, '*', "名单 '*' 原样写出");
    t.same(targetNamed(json.targets, 'Guard').scenes, [sceneB, sceneC], '具体名单写成 id 数组');
    t.notOk('scenes' in targetNamed(json.targets, 'Sprite1'), '单场景角色不写 scenes 键');
    t.notOk('scenes' in targetNamed(json.targets, 'Stage'), '舞台不写 scenes 键');

    // 没有渲染器时整份作品都不写 layerOrder（getLayerOrder() 一律 null），跨场景角色也一样
    t.ok(json.targets.every(target => !('layerOrder' in target)), '没有渲染器就一个 layerOrder 都不写');

    // 休眠场景里不能再有一份
    const dormant = json.scenes.filter(scene => Array.isArray(scene.targets));
    t.equal(dormant.length, 2, '两个休眠场景');
    t.ok(dormant.every(scene => scene.targets.every(target => target.isStage)),
        '跨场景角色不重复写进休眠场景');

    // 场景变量：只记「哪些 id 是私有的」，值在各自场景的舞台 JSON 里
    const sceneVars = json.gandi.sceneVars;
    t.equal(sceneVars.version, 2, 'sceneVars 带版本');
    t.same(sceneVars.ids.slice().sort(), ['bv-bag', 'bv-score', 'sv-bag', 'sv-score'],
        'ids 是四个场景变量（两个场景各两个）');
    t.notOk('values' in sceneVars, '值不再写在 sceneVars 里');
    t.notOk('template' in sceneVars, 'template 也没有了 —— 新场景不再继承别人的私有变量');

    // 入口舞台写：全局变量 + **入口场景自己那些**私有变量
    const stageJson = targetNamed(json.targets, 'Stage');
    t.equal(stageJson.variables['sv-score'][1], 'A分', '主场景自己的标量写在入口舞台 variables 里');
    t.same(stageJson.lists['sv-bag'][1], ['a1', 'a2'], '主场景自己的列表写在入口舞台 lists 里');
    t.equal(stageJson.variables['gv-coin'][1], '共用', '全局变量也在入口舞台 variables 里');
    t.notOk('bv-score' in stageJson.variables, '关卡二的私有变量不写进入口舞台');
    t.notOk('bv-bag' in stageJson.lists, '关卡二的私有列表也不写进入口舞台');

    // 别的场景的舞台写：只有它自己那一份（全局变量不重复写一遍）
    const stageOfB = dormant.find(scene => scene.id === sceneB).targets[0];
    t.same(stageOfB.variables, {'bv-score': ['关卡二分数', 'B分']}, '关卡二的舞台写它自己那个标量');
    t.same(stageOfB.lists, {'bv-bag': ['关卡二背包', ['b1']]}, '关卡二的舞台写它自己那个列表');
    const stageOfC = dormant.find(scene => scene.id === sceneC).targets[0];
    t.same(stageOfC.variables, {}, '一个私有变量都没有的场景写空表');

    t.equal(vm.getSpriteScenes(keeperId), '*', 'getSpriteScenes 与写出的一致');
    t.same(vm.getSpriteScenes(guardId), [sceneB, sceneC], 'getSpriteScenes 与写出的一致');
    vm.runtime.dispose();
    t.end();
});

test('跨场景角色的监视器跟着它写在顶层，不落进休眠场景', async t => {
    const {vm, guardId} = await makeFixture();
    // Guard 不在当前场景里，但它的监视器要和它本人一起写在入口场景那一份
    vm.runtime.requestAddMonitor(MonitorRecord({
        id: 'mon-guard',
        targetId: guardId,
        spriteName: 'Guard',
        opcode: 'data_variable',
        params: {VARIABLE: '血量'},
        value: 0,
        x: 5,
        y: 5
    }));
    const json = JSON.parse(vm.toJSON());

    t.ok(json.monitors.some(monitor => monitor.id === 'mon-guard'), '跨场景角色的监视器写在顶层');
    t.notOk(json.scenes.some(scene => (scene.monitors || []).some(monitor => monitor.id === 'mon-guard')),
        '休眠场景里没有它');
    vm.runtime.dispose();
    t.end();
});

test('入口场景休眠时：跨场景角色照样写进它的 targets，layerOrder 仍然合法', async t => {
    const {vm, sceneB, sceneC} = await makeFixture();
    // 入口是场景一；切到场景二之后入口休眠，它的图层顺序从记录里取，layerOrder 才写得出来
    vm.switchScene(sceneB);
    const json = JSON.parse(vm.toJSON());

    t.same(json.targets.map(target => target.name), ['Stage', 'Sprite1', 'Keeper', 'Guard'],
        '跨场景角色仍然接在入口场景后面');
    t.equal(targetNamed(json.targets, 'Keeper').scenes, '*', "名单 '*' 照旧");
    t.same(targetNamed(json.targets, 'Guard').scenes, [sceneB, sceneC], '具体名单照旧');
    t.equal(json.currentScene, sceneB, 'currentScene 是场景二');

    // sb3 schema 的硬约束：舞台必须 0，角色必须 >= 1，写错了整份作品打不开
    const orders = json.targets.map(target => target.layerOrder);
    t.equal(orders[0], 0, '舞台的 layerOrder 是 0');
    t.ok(orders.slice(1).every(order => Number.isInteger(order) && order >= 1), '角色的 layerOrder 都是 >= 1 的整数');
    t.equal(new Set(orders).size, orders.length, 'layerOrder 没有重复');

    // 当前场景是场景二，但入口舞台写的仍然是**入口场景自己**那一份 —— 各写各的，不再互相顶
    t.equal(targetNamed(json.targets, 'Stage').variables['sv-score'][1], 'A分', '入口舞台写入口场景那一份');
    t.notOk('bv-score' in targetNamed(json.targets, 'Stage').variables, '关卡二那一份没跑到入口舞台上');
    const bStage = json.scenes.find(scene => scene.id === sceneB).targets[0];
    t.equal(bStage.variables['bv-score'][1], 'B分', '关卡二那一份写在它自己的舞台上');
    vm.runtime.dispose();
    t.end();
});

test('跨场景角色与场景变量：读回来还是那回事', async t => {
    const source = await makeFixture();
    const sb3 = await packProject(source.vm);
    const before = JSON.parse(source.vm.toJSON());
    source.vm.runtime.dispose();

    const vm = makeTestVM();
    await vm.loadProject(sb3);
    await settle();
    const scenes = vm.runtime.scenes;
    const sceneA = sceneNamed(vm, '主场景') || scenes.entryId;
    const sceneB = sceneNamed(vm, '关卡二');
    const sceneC = sceneNamed(vm, '关卡三');
    const keeper = spriteNamed(vm, 'Keeper');
    const guard = spriteNamed(vm, 'Guard');

    t.equal(scenes.currentId, sceneA, '回到保存时的当前场景');
    t.equal(vm.getSpriteScenes(keeper.id), '*', "名单 '*' 读回来了");
    const guardScenes = vm.getSpriteScenes(guard.id);
    t.same(guardScenes.slice().sort(), [sceneB, sceneC].sort(), '具体名单读回来了');
    t.equal(vm.getSpriteScenes(spriteNamed(vm, 'Sprite1').id), null, 'Sprite1 仍是单场景角色');

    // 名单决定谁在场上
    t.ok(vm.runtime.targets.indexOf(keeper) !== -1, "'*' 的角色在场景一也在场上");
    t.equal(vm.runtime.targets.indexOf(guard), -1, '名单里没有场景一的角色不在场上');
    t.equal(scenes.getTargetInAnyScene(guard.id), guard, '但仍然找得到它');
    t.equal(new Set(originals(vm)).size, originals(vm).length, 'allOriginalTargets 每个角色只出现一次');

    const listA = scenes.list().find(scene => scene.id === sceneA);
    t.equal(listA.spriteCount, 1, 'spriteCount 不含跨场景角色');
    t.equal(listA.sharedCount, 1, 'sharedCount 只数出现在这个场景里的');
    t.equal(scenes.list().find(scene => scene.id === sceneB).sharedCount, 2, '场景二有两个跨场景角色');

    // 场景变量：作用域、自己那一份的值、别的场景那一份看不见
    t.equal(vm.getVariableScope('sv-score'), 'scene', '标量仍是场景变量');
    t.equal(vm.getVariableScope('sv-bag'), 'scene', '列表仍是场景变量');
    t.equal(vm.getVariableScope('gv-coin'), 'global', '没标记的还是全局变量');
    t.equal(stageVars(vm)['sv-score'].value, 'A分', '当前场景的值就是舞台表里那份');
    t.same(stageVars(vm)['sv-bag'].value, ['a1', 'a2'], '列表也是');
    t.notOk(Object.keys(stageVars(vm)).includes('bv-score'), '主场景的表里没有关卡二那个私有变量');
    const scalarNames = vm.runtime.getTargetForStage().getAllVariableNamesInScopeByType('');
    t.notOk(scalarNames.includes('关卡二分数'), '积木栏里也没有它');

    // 什么都没动就再存一次，字节要稳定 —— 存盘 → 回读 → 再存盘
    const after = JSON.parse(vm.toJSON());
    t.same(after.gandi.sceneVars.ids.slice().sort(), before.gandi.sceneVars.ids.slice().sort(), 'ids 二次往返一致');
    t.same(after.targets.find(target => target.isStage).variables,
        before.targets.find(target => target.isStage).variables, '入口舞台的变量二次往返一致');
    t.same(after.targets.find(target => target.isStage).lists,
        before.targets.find(target => target.isStage).lists, '入口舞台的列表二次往返一致');
    t.same(after.scenes.map(scene => (scene.targets || []).map(target => [target.variables, target.lists])),
        before.scenes.map(scene => (scene.targets || []).map(target => [target.variables, target.lists])),
        '各场景舞台的变量二次往返一致');
    t.same(after.targets.map(target => target.scenes), before.targets.map(target => target.scenes),
        '角色名单二次往返一致');

    vm.switchScene(sceneB);
    t.equal(stageVars(vm)['bv-score'].value, 'B分', '切过去拿到场景二自己那一份');
    t.same(stageVars(vm)['bv-bag'].value, ['b1'], '列表也是');
    t.equal(stageVars(vm)['gv-coin'].value, '共用', '全局变量不随场景换');
    t.notOk(Object.keys(stageVars(vm)).includes('sv-score'), '场景二看不见主场景那个私有变量');
    vm.switchScene(sceneC);
    t.notOk(Object.keys(stageVars(vm)).includes('sv-score'), '场景三两边的私有变量都看不见');
    t.notOk(Object.keys(stageVars(vm)).includes('bv-score'), '场景三也看不见关卡二那个');
    t.equal(stageVars(vm)['gv-coin'].value, '共用', '但全局变量它有');
    vm.switchScene(sceneA);
    t.equal(stageVars(vm)['sv-score'].value, 'A分', '转一圈回来还是场景一那份');
    vm.runtime.dispose();
    t.end();
});

test('删场景之后：它的私有变量跟着走，名单里也没有它', async t => {
    const {vm, sceneA, sceneB, sceneC, guardId} = await makeFixture();
    // 场景三自己也建一个私有变量，好验删场景是不是真把它连值一起带走了
    vm.switchScene(sceneC);
    vm.runtime.getTargetForStage().createVariable('cv-score', '关卡三分数', Variable.SCALAR_TYPE);
    vm.setVariableScope('cv-score', 'scene');
    stageVars(vm)['cv-score'].value = 'C分';
    vm.switchScene(sceneA);
    t.ok(JSON.parse(vm.toJSON()).gandi.sceneVars.ids.includes('cv-score'), '前提：场景三有一个私有变量');

    t.equal(vm.deleteScene(sceneC), true, '删掉场景三');
    const json = JSON.parse(vm.toJSON());
    t.notOk(json.gandi.sceneVars.ids.includes('cv-score'), '它的私有变量跟着场景走了');
    t.same(targetNamed(json.targets, 'Guard').scenes, [sceneB], '名单里也没有它了');
    t.same(json.scenes.map(scene => scene.id).sort(), [sceneA, sceneB].sort(), 'scenes 里没有它了');

    // 名单空了的角色变回单场景角色，写出去时连 scenes 键都不该有
    t.equal(vm.deleteScene(sceneB), true, '再删场景二，Guard 的名单空了');
    const json2 = JSON.parse(vm.toJSON());
    t.equal(vm.getSpriteScenes(guardId), null, '名单空了 → 变回单场景角色');
    t.notOk('scenes' in targetNamed(json2.targets, 'Guard'), '不再写 scenes 键');
    t.same(json2.gandi.sceneVars.ids.slice().sort(), ['sv-bag', 'sv-score'],
        '被删场景的私有变量也没了，只剩主场景自己那两个');
    t.notOk('bv-score' in targetNamed(json2.targets, 'Stage').variables,
        '被删场景的那份值没有漏进入口舞台');
    vm.runtime.dispose();
    t.end();
});

test('老作品：没有 sceneVars 就全是全局变量，没有 scenes 键就全是单场景角色', async t => {
    const vm = makeTestVM();
    await loadDefault(vm);
    await settle();

    const scenes = vm.runtime.scenes;
    t.equal(scenes.sceneVarIds.size, 0, '老作品没有场景变量');
    t.equal(scenes.sharedTargets().length, 0, '老作品没有跨场景角色');
    const varId = varIdNamed(vm, 'my variable');
    t.equal(vm.getVariableScope(varId), 'global', '老作品的舞台变量是全局变量');

    const json = JSON.parse(vm.toJSON());
    t.notOk(json.gandi && json.gandi.sceneVars, '没有场景变量就不写 gandi.sceneVars');
    t.ok(json.targets.every(target => !('scenes' in target)), '没有跨场景角色就不写 scenes 键');

    // 一份「被新编辑器存过、又被老编辑器存回去」的作品：sceneVars 没了，但舞台变量照旧
    const fixture = await makeFixture();
    const legacy = await packProject(fixture.vm, legacyJson => {
        delete legacyJson.gandi.sceneVars;
        legacyJson.targets.forEach(target => delete target.scenes);
    });
    fixture.vm.runtime.dispose();

    const vm2 = makeTestVM();
    await vm2.loadProject(legacy);
    await settle();
    t.equal(vm2.runtime.scenes.sceneVarIds.size, 0, '没有 sceneVars 键 = 一个场景变量都没有');
    t.equal(vm2.getVariableScope('sv-score'), 'global', '舞台变量一律当全局变量，不能悄悄变成场景变量');
    t.equal(stageVars(vm2)['sv-score'].value, 'A分', '入口舞台那一份还在');
    t.equal(vm2.getVariableScope('bv-score'), 'global', '别的场景舞台上那些也并成了全局变量');
    t.equal(stageVars(vm2)['bv-score'].value, 'B分', '它的值也一个不丢');
    t.equal(vm2.runtime.scenes.sharedTargets().length, 0, '没有 scenes 键 = 没有跨场景角色');
    t.equal(vm2.getSpriteScenes(spriteNamed(vm2, 'Keeper').id), null, 'Keeper 变回普通角色');
    t.ok(vm2.runtime.targets.indexOf(spriteNamed(vm2, 'Guard')) !== -1, 'Guard 落在入口场景里，在场上');

    vm.runtime.dispose();
    vm2.runtime.dispose();
    t.end();
});

test('名单里指向已不存在的场景：丢弃；丢空了就留在入口场景', async t => {
    const fixture = await makeFixture();
    const {sceneB} = fixture;
    const broken = await packProject(fixture.vm, json => {
        targetNamed(json.targets, 'Guard').scenes = ['没有这个场景', sceneB];
        // Keeper 的名单全是死 id，兑现后会空掉
        targetNamed(json.targets, 'Keeper').scenes = ['死了的场景一', '死了的场景二'];
    });
    fixture.vm.runtime.dispose();

    const vm = makeTestVM();
    await vm.loadProject(broken);
    await settle();
    const guard = spriteNamed(vm, 'Guard');
    const keeper = spriteNamed(vm, 'Keeper');
    t.same(vm.getSpriteScenes(guard.id), [sceneNamed(vm, '关卡二')], '死 id 被丢掉，活的留下');
    t.equal(vm.getSpriteScenes(keeper.id), null, '名单全死 → 变回单场景角色');
    t.ok(vm.runtime.targets.indexOf(keeper) !== -1, '它留在入口场景，在场上');
    t.equal(vm.runtime.scenes.list()[0].spriteCount, 2, '入口场景现在有两个自己的角色');
    vm.runtime.dispose();
    t.end();
});

test('保存时不在入口场景：读回来每个场景还是自己那一份值（播放器模式尤其）', async t => {
    // 舞台的 variables 表里存的是保存那一刻当前场景的值，而装载落地的活动场景是
    // 入口场景。两者不同的时候 initAfterLoad 要先把值搬正，否则播放器（不认
    // currentScene）会把别的场景那一份当成入口场景的。
    const {vm, sceneA, sceneB} = await makeFixture();
    vm.switchScene(sceneB);
    await settle();
    const sb3 = await packProject(vm);
    t.equal(JSON.parse(vm.toJSON()).currentScene, sceneB, '保存时当前场景是关卡二');
    vm.runtime.dispose();

    // 编辑器：落回保存时那个场景，拿到它自己那一份
    const editor = makeTestVM();
    await editor.loadProject(sb3);
    await settle();
    t.equal(editor.runtime.scenes.currentId, sceneB, '编辑器落在关卡二');
    t.equal(stageVars(editor)['bv-score'].value, 'B分', '关卡二自己那一份');
    t.notOk(Object.keys(stageVars(editor)).includes('sv-score'), '关卡二看不见主场景那个');
    editor.switchScene(sceneA);
    await settle();
    t.equal(stageVars(editor)['sv-score'].value, 'A分', '切回主场景是它自己那一份');
    t.same(stageVars(editor)['sv-bag'].value, ['a1', 'a2'], '列表也是');
    editor.switchScene(sceneB);
    await settle();
    t.equal(stageVars(editor)['bv-score'].value, 'B分', '再切回关卡二仍是 B分');
    editor.runtime.dispose();

    // 播放器：从入口场景开始，拿到的必须是入口场景那一份
    const player = makeTestVM();
    player.runtime.isPlayerOnly = true;
    await player.loadProject(sb3);
    await settle();
    t.equal(player.runtime.scenes.currentId, sceneA, '播放器落在入口场景');
    t.equal(stageVars(player)['sv-score'].value, 'A分', '入口场景拿到的是自己那一份');
    t.same(stageVars(player)['sv-bag'].value, ['a1', 'a2'], '列表也是');
    t.equal(stageVars(player)['gv-coin'].value, '共用', '全局变量不受影响');
    t.equal(player.runtime.scenes.stageOfScene(player.runtime.scenes.get(sceneB)).variables['bv-score'].value,
        'B分', '关卡二那一份也在它自己的舞台上');
    player.runtime.dispose();
    t.end();
});

test('.sprite3 不带场景名单，导入进来是单场景角色', async t => {
    const {vm, keeperId} = await makeFixture();
    const spriteJson = JSON.parse(vm.toJSON(keeperId));
    t.notOk('scenes' in spriteJson, '.sprite3 的 JSON 里没有 scenes 键');

    // 手工塞一个名单进去，导入端也不能认
    spriteJson.scenes = '*';
    spriteJson.name = 'Imported';
    await vm.addSprite(JSON.stringify(spriteJson));
    await settle();
    const imported = spriteNamed(vm, 'Imported');
    t.ok(imported, '角色导入成功');
    t.equal(vm.getSpriteScenes(imported.id), null, '导入的角色是单场景角色');
    t.equal(vm.runtime.scenes.isSharedTarget(imported), false, '没有被收进跨场景那一组');
    vm.runtime.dispose();
    t.end();
});

test('场景变量只在自己那个场景的表里；全局变量各表共用同一个实例', async t => {
    const {vm, sceneA, sceneB} = await makeFixture();
    const stageA = stageOfScene(vm, sceneA);
    const stageB = stageOfScene(vm, sceneB);
    const stageC = stageOfScene(vm, sceneNamed(vm, '关卡三'));

    t.not(stageA, stageB, '两个场景各有自己的舞台');
    t.not(stageA.variables, stageB.variables, '变量表不是同一个对象');

    // 看得见的那一半：Object.keys（积木栏、序列化、Object.assign 走的都是它）
    const keysOf = stage => Object.keys(stage.variables).sort();
    t.ok(keysOf(stageA).includes('sv-score') && keysOf(stageA).includes('sv-bag'),
        '主场景的表里有它自己那两个');
    t.notOk(keysOf(stageB).includes('sv-score'), '关卡二的表里没有主场景那个');
    t.notOk(keysOf(stageA).includes('bv-score'), '主场景的表里也没有关卡二那个');
    t.ok(keysOf(stageB).includes('bv-score'), '关卡二有它自己那个');
    t.notOk(keysOf(stageC).includes('sv-score') || keysOf(stageC).includes('bv-score'),
        '关卡三两边的都没有');

    /*
     * 看不见的那一半：编译产物按 Blocks 容器缓存、跨场景复用，irgen 只用
     * hasOwnProperty 判「这个 id 是不是舞台变量」，每张表的判据必须一模一样。
     * 别处的场景变量在这里是不可枚举的占位实例：hasOwnProperty 看得见，Object.keys 看不见。
     */
    const ownIdsOf = stage => Object.getOwnPropertyNames(stage.variables).sort();
    t.same(ownIdsOf(stageB), ownIdsOf(stageA), '每张表 hasOwnProperty 的 id 集合完全一致');
    t.same(ownIdsOf(stageC), ownIdsOf(stageA), '第三个场景也是');
    t.ok(Variable.isSceneGhost(stageB.variables['sv-score']), '关卡二那一格上是占位实例');
    t.equal(stageB.variables['sv-score'].value, '', '读出来是空字符串');
    stageB.variables['sv-score'].value = '想写进去';
    t.equal(stageB.variables['sv-score'].value, '', '写进去不落地');
    t.same(stageB.variables['sv-bag'].value, [], '列表占位实例读出来是空数组');
    t.equal(stageA.variables['sv-score'].value, 'A分', '主场景那一份一点没被碰到');

    // 全局变量与广播：同一个实例，改一处到处都改
    t.equal(stageA.variables['gv-coin'], stageB.variables['gv-coin'], '全局变量是同一个实例');
    stageA.variables['gv-coin'].value = '改了';
    t.equal(stageB.variables['gv-coin'].value, '改了', '改全局变量，别的场景立刻看得到');

    // 新建的全局变量要铺到每一张表上
    vm.runtime.getTargetForStage().createVariable('gv-new', '新的', Variable.SCALAR_TYPE);
    t.equal(stageB.variables['gv-new'], stageA.variables['gv-new'], '新建的全局变量共用一个实例');
    t.same(ownIdsOf(stageB), ownIdsOf(stageA), '新建之后 id 集合还是一致的');

    // 删掉也要一起删
    vm.runtime.getTargetForStage().deleteVariable('gv-new');
    t.notOk(Object.prototype.hasOwnProperty.call(stageB.variables, 'gv-new'), '删掉的全局变量各表都没了');
    t.same(ownIdsOf(stageB), ownIdsOf(stageA), '删掉之后 id 集合还是一致的');

    // 删掉一个场景变量：标记跟着走，别的表里的占位实例也要拿掉
    vm.runtime.getTargetForStage().deleteVariable('sv-bag');
    vm.runtime.emitTargetVariablesChanged(stageA.originalTargetId,
        ['sv-bag', Variable.LIST_TYPE, 'delete', {}]);
    t.equal(vm.getVariableScope('sv-bag'), 'local', '没有场景持有它了，不再是场景变量');
    t.notOk(Object.prototype.hasOwnProperty.call(stageB.variables, 'sv-bag'), '占位实例也拿掉了');
    t.same(ownIdsOf(stageB), ownIdsOf(stageA), 'id 集合仍然一致');

    vm.runtime.dispose();
    t.end();
});

test('作用域来回改：标成场景私有会从别的表里消失，改回全局会铺回去', async t => {
    const {vm, sceneA, sceneB} = await makeFixture();
    const stageA = stageOfScene(vm, sceneA);
    const stageB = stageOfScene(vm, sceneB);

    // 全局 → 场景私有：别的场景从此看不见它（那些场景里引用它的积木会变成「未定义」）
    const impactToScene = vm.getVariableScopeImpact('gv-coin', 'scene');
    t.equal(impactToScene.ok, true, '问得到影响面');
    t.same(impactToScene.scenes.slice().sort(), ['关卡三', '关卡二'].sort(), '会影响另外两个场景');
    t.same(impactToScene.losesValues, [], '变成私有不会丢别人的值（本来就没有别人的）');
    t.equal(vm.setVariableScope('gv-coin', 'scene'), true, '标成「仅本场景」');
    t.equal(vm.getVariableScope('gv-coin'), 'scene', '作用域改了');
    t.notOk(Object.keys(stageB.variables).includes('gv-coin'), '关卡二的表里没有它了');
    t.equal(stageA.variables['gv-coin'].value, '共用', '主场景这一份原样留着');

    // 场景私有 → 全局：当前这一份铺到所有表上，别人各自那一份会被丢掉
    const impactToGlobal = vm.getVariableScopeImpact('sv-score', 'global');
    t.same(impactToGlobal.losesValues, [], '关卡二没有同 id 的一份，什么都不会丢');
    t.equal(vm.setVariableScope('sv-score', 'global'), true, '改回全局');
    t.equal(vm.getVariableScope('sv-score'), 'global', '作用域改了');
    t.equal(stageB.variables['sv-score'], stageA.variables['sv-score'], '别的场景指回同一个实例');
    t.equal(stageB.variables['sv-score'].value, 'A分', '值就是当前场景那一份');
    t.notOk(JSON.parse(vm.toJSON()).gandi.sceneVars.ids.includes('sv-score'), '存盘时不再算场景变量');

    vm.runtime.dispose();
    t.end();
});

test('不切场景，直接对两个场景的舞台各写各的值，互不影响', async t => {
    // swap 模型做不到这件事（两个场景共用一个 Variable 对象），而它正是并行的前提
    const {vm, sceneA, sceneB} = await makeFixture();
    const stageA = stageOfScene(vm, sceneA);
    const stageB = stageOfScene(vm, sceneB);

    stageA.variables['sv-score'].value = '同时写 A';
    stageB.variables['bv-score'].value = '同时写 B';
    t.equal(stageA.variables['sv-score'].value, '同时写 A', 'A 的值没被 B 覆盖');
    t.equal(stageB.variables['bv-score'].value, '同时写 B', 'B 的值没被 A 覆盖');

    stageA.variables['sv-bag'].value.push('只在 A');
    t.same(stageA.variables['sv-bag'].value, ['a1', 'a2', '只在 A'], 'A 的列表加上了');
    t.same(stageB.variables['bv-bag'].value, ['b1'], 'B 自己那个列表不动');
    t.not(stageA.variables['sv-bag'].value, stageB.variables['bv-bag'].value, '两个场景不是同一个数组');

    // 切过去看到的还是刚才写进去的那份
    vm.switchScene(sceneB);
    t.equal(stageVars(vm)['bv-score'].value, '同时写 B', '切过去拿到的就是刚才写的那份');
    vm.switchScene(sceneA);
    t.equal(stageVars(vm)['sv-score'].value, '同时写 A', '切回来也是');

    vm.runtime.dispose();
    t.end();
});

test('跨场景角色的脚本引用别处的场景私有变量：读出来是空，不在角色身上凭空造变量', async t => {
    /*
     * 这一条守的是编译缓存那个坑。irgen 在**编译时**捕获舞台，用它判「这个 id 是舞台变量
     * 还是角色变量」；编译产物按 Blocks 容器缓存，同一个跨场景角色在不同场景里复用同一份
     * 产物。各场景的舞台表不再一致之后，这条判定会串味 —— 兜底是：别处的场景变量在每张
     * 舞台表里都占一个不可枚举的键，放着一个读出来是空、写进去不落地的占位实例。
     * 解释器（target.js 的查找链）与编译器（jsgen 直接写 stage.variables[id]）都要成立。
     */
    const {vm, sceneA, sceneB, keeperId} = await makeFixture();
    const runtime = vm.runtime;
    const keeper = runtime.scenes.getTargetInAnyScene(keeperId);
    keeper.createVariable('probe-var', '探针', Variable.SCALAR_TYPE);
    // 引用的是**主场景**那个私有变量，而 Keeper 在每个场景都在场
    const sceneProbe = addProbeScript(keeper, 'probe-scene', 'sv-score', '分数', 'probe-var');

    t.equal(runtime.compilerOptions.enabled, false, '前提：先跑解释器');
    t.equal(runProbe(vm, keeper, sceneProbe, 'probe-var'), 'A分', '解释器：在主场景读到主场景那一份');
    vm.switchScene(sceneB);
    t.equal(runProbe(vm, keeper, sceneProbe, 'probe-var'), '', '解释器：在关卡二读出来是空');
    t.notOk(Object.prototype.hasOwnProperty.call(keeper.variables, 'sv-score'),
        '解释器：没在角色身上凭空建一个同 id 的本地变量');
    t.equal(stageOfScene(vm, sceneA).variables['sv-score'].value, 'A分', '主场景那一份没被写坏');
    vm.switchScene(sceneA);
    t.equal(runProbe(vm, keeper, sceneProbe, 'probe-var'), 'A分', '解释器：切回来又读到了');

    vm.setCompilerOptions({enabled: true});
    t.equal(runProbe(vm, keeper, sceneProbe, 'probe-var'), 'A分', '编译器：在主场景读到主场景那一份');
    const cached = keeper.blocks.getCachedCompileResult(sceneProbe);
    t.ok(cached && cached.success, '前提：编译结果进了缓存');
    vm.switchScene(sceneB);
    t.doesNotThrow(() => runProbe(vm, keeper, sceneProbe, 'probe-var'), '编译器：在关卡二不抛异常');
    t.equal(keeper.variables['probe-var'].value, '', '编译器：读出来是空');
    t.equal(keeper.blocks.getCachedCompileResult(sceneProbe), cached, '用的还是同一份编译产物');
    t.notOk(Object.prototype.hasOwnProperty.call(keeper.variables, 'sv-score'),
        '编译器：也没在角色身上凭空建变量');
    t.notOk('sv-score' in JSON.parse(vm.toJSON(keeperId)).variables, '角色存盘时也没有它');
    vm.switchScene(sceneA);
    t.equal(runProbe(vm, keeper, sceneProbe, 'probe-var'), 'A分', '编译器：切回来又读到了');

    // 全局变量在哪个场景读到的都一样
    stageOfScene(vm, sceneA).variables['gv-coin'].value = '同一份';
    const globalProbe = addProbeScript(keeper, 'probe-global', 'gv-coin', '金币', 'probe-var');
    t.equal(runProbe(vm, keeper, globalProbe, 'probe-var'), '同一份', '全局变量：主场景');
    vm.switchScene(sceneB);
    t.equal(runProbe(vm, keeper, globalProbe, 'probe-var'), '同一份', '全局变量：关卡二读到的是同一个值');

    vm.setCompilerOptions({enabled: false});
    vm.runtime.dispose();
    t.end();
});

test('跨场景角色先在别的场景里编译：回到变量自己那个场景不能崩', async t => {
    /*
     * 上一条守的是「在别的场景里读出来是空」。这一条守的是**编译顺序反过来**：同一份编译产物
     * 先在别的场景里生成（那里看到的是占位实例），再回到变量自己那个场景跑。
     *
     * 踩的是数字槽：`irgen` 用 `!!varObj._slot` 判「读这个变量走 `.value` 还是 `._slot.v`」。
     * 占位实例要是自作主张地说「我有槽」，产物就会写 `._slot.v`，而真实例没进槽模式时
     * `_slot` 是 undefined —— 回到自己那个场景就 `Cannot read properties of undefined`。
     * 反过来（真实例进了槽、占位实例说没有）在别的场景里同样会崩。占位实例照着真实例回答。
     */
    const {vm, sceneA, sceneB, keeperId} = await makeFixture();
    const runtime = vm.runtime;
    const keeper = runtime.scenes.getTargetInAnyScene(keeperId);
    keeper.createVariable('probe-var', '探针', Variable.SCALAR_TYPE);
    const probe = addProbeScript(keeper, 'slot-probe', 'sv-score', '分数', 'probe-var');
    vm.setCompilerOptions({enabled: true});

    // 一、主场景那一份是字符串：不会进数字槽（fixture 给的就是 'A分'，此前没编译过）
    t.equal(stageOfScene(vm, sceneA).variables['sv-score'].value, 'A分', '前提：主场景那一份是字符串');
    vm.switchScene(sceneB);
    t.doesNotThrow(() => runProbe(vm, keeper, probe, 'probe-var'), '字符串：先在关卡二编译，不抛异常');
    vm.switchScene(sceneA);
    t.doesNotThrow(() => runProbe(vm, keeper, probe, 'probe-var'), '字符串：回主场景跑同一份产物，不抛异常');
    t.equal(runProbe(vm, keeper, probe, 'probe-var'), 'A分', '字符串：读到的是主场景那一份');

    // 二、主场景那一份是数字：编译器会把它搬进数字槽
    stageOfScene(vm, sceneA).variables['sv-score'].value = 7;
    keeper.blocks.resetCache();
    vm.switchScene(sceneB);
    t.doesNotThrow(() => runProbe(vm, keeper, probe, 'probe-var'), '数字：先在关卡二编译，不抛异常');
    t.ok(stageOfScene(vm, sceneA).variables['sv-score']._slot, '前提：主场景那一份确实进了数字槽');
    vm.switchScene(sceneA);
    t.doesNotThrow(() => runProbe(vm, keeper, probe, 'probe-var'), '数字：回主场景跑同一份产物，不抛异常');
    t.equal(runProbe(vm, keeper, probe, 'probe-var'), 7, '数字：读到的是主场景那一份');

    vm.setCompilerOptions({enabled: false});
    vm.runtime.dispose();
    t.end();
});

test('新建场景与复制场景：各拿自己的一份实例，并进来的全局变量铺到每一张表', async t => {
    const {vm, sceneA, sceneB} = await makeFixture();
    const scenes = vm.runtime.scenes;
    // hasOwnProperty 的 id 集合（含不可枚举的占位实例）—— 编译器判据看的就是这一批
    const idsOf = stage => Object.getOwnPropertyNames(stage.variables).sort();

    // 新建：一个别人的私有变量都不继承，全局变量共用实例
    const fresh = await vm.addScene('新的一关', emptyStageJSON(vm));
    await settle();
    t.notOk(Object.keys(stageOfScene(vm, fresh).variables).includes('sv-score'),
        '新场景不继承主场景的私有变量');
    t.notOk(Object.keys(stageOfScene(vm, fresh).variables).includes('bv-score'),
        '也不继承关卡二的');
    t.equal(stageOfScene(vm, fresh).variables['gv-coin'], stageOfScene(vm, sceneA).variables['gv-coin'],
        '新场景的全局变量是同一个实例');
    t.same(idsOf(stageOfScene(vm, fresh)), idsOf(stageOfScene(vm, sceneA)), '新场景的 id 集合一致');

    // 场景 JSON 自带的舞台变量并进前台那张表之后，要铺到每一个场景上
    const withVar = Object.assign({}, emptyStageJSON(vm), {variables: {'imported-var': ['外来的', 42]}});
    const imported = await vm.addScene('外来的一关', withVar);
    await settle();
    const canonical = vm.runtime.getTargetForStage().variables['imported-var'];
    t.ok(canonical, '并进来的变量落在前台舞台上');
    scenes.scenes.forEach(scene => {
        t.equal(stageOfScene(vm, scene.id).variables['imported-var'], canonical,
            `「${scene.name}」也拿到了并进来的全局变量（同一个实例）`);
    });

    // 复制：副本持有源场景那些私有变量的副本，值 = 源场景**此刻**的值
    const copy = await vm.duplicateScene(sceneB);
    await settle();
    t.equal(stageOfScene(vm, copy).variables['bv-score'].value, 'B分', '副本拿到源场景此刻的值');
    t.not(stageOfScene(vm, copy).variables['bv-score'], stageOfScene(vm, sceneB).variables['bv-score'],
        '副本是自己的实例');
    stageOfScene(vm, copy).variables['bv-score'].value = '副本改了';
    t.equal(stageOfScene(vm, sceneB).variables['bv-score'].value, 'B分', '改副本不影响源场景');
    t.equal(stageOfScene(vm, copy).variables['gv-coin'], stageOfScene(vm, sceneA).variables['gv-coin'],
        '副本的全局变量共用实例');
    t.same(idsOf(stageOfScene(vm, copy)), idsOf(stageOfScene(vm, sceneA)), '副本的 id 集合一致');
    t.notOk(Object.keys(stageOfScene(vm, copy).variables).includes('sv-score'),
        '副本也不继承主场景那个私有变量');
    t.same(scenes._auditSceneIds(), [], '一路下来 sceneId 都对得上');
    t.equal(imported === fresh, false, '两个新场景各是各的');

    vm.runtime.dispose();
    t.end();
});

/**
 * 造一份「老格式」的作品 JSON：`gandi.sceneVars` 是 version 1，非入口场景的舞台写空表，
 * 各场景那一份值记在 `values` 里 —— 也就是「每个场景都有全部场景变量、各存一份值」那个模型。
 * @param {object} stageJson 一个能用的舞台 target JSON
 * @returns {object} 老作品 JSON
 */
const makeLegacyProject = stageJson => {
    const emptyStage = extra => Object.assign({}, stageJson, {
        variables: {}, lists: {}, broadcasts: {}, layerOrder: 0
    }, extra || {});
    return {
        targets: [emptyStage({
            // 老模型：入口舞台那张表里装的是**保存那一刻当前场景**（这里就是入口场景）的值
            variables: {'old-score': ['老分数', '一关的分'], 'old-coin': ['老金币', 'G']},
            lists: {'old-bag': ['老背包', ['一关的包']]}
        })],
        monitors: [],
        extensions: [],
        scenes: [
            {id: 'legacy-1', name: '第一关'},
            {id: 'legacy-2', name: '第二关', targets: [emptyStage()], monitors: []},
            {id: 'legacy-3', name: '第三关', targets: [emptyStage()], monitors: []}
        ],
        entryScene: 'legacy-1',
        currentScene: 'legacy-1',
        gandi: {
            sceneVars: {
                version: 1,
                ids: ['old-score', 'old-bag'],
                // 老模型的模板值：没去过的场景（第三关）拿的就是它
                template: {'old-score': 0, 'old-bag': []},
                values: {'legacy-2': {'old-score': '二关的分', 'old-bag': ['二关的包']}}
            }
        },
        meta: {semver: '3.0.0', vm: '1.0.0', agent: 'legacy'}
    };
};

test('老作品迁移：每个场景那一份照原样保留，各自变成该场景的私有变量', async t => {
    /*
     * 老模型里一个场景变量在**每个场景**都有一份值。迁移规则是**照原样保留** —— 每个场景都
     * 留着它那一份，各自变成该场景的私有变量（同一个 id、各自的实例）。这是无损的：用户的
     * 值一个不丢，第三关那种「没去过、值就是模板」的场景也留着模板值那一份。
     */
    const seed = makeTestVM();
    await loadDefault(seed);
    await settle();
    const stageJson = JSON.parse(seed.toJSON()).targets.find(target => target.isStage);
    seed.runtime.dispose();

    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(makeLegacyProject(stageJson)));
    await settle(200);
    const scenes = vm.runtime.scenes;
    const stageOf = id => scenes.stageOfScene(scenes.get(id));

    t.equal(scenes.scenes.length, 3, '三个场景都读进来了');
    t.equal(vm.getVariableScope('old-score'), 'scene', '老的场景变量仍是场景变量');
    t.equal(vm.getVariableScope('old-bag'), 'scene', '列表也是');
    t.equal(vm.getVariableScope('old-coin'), 'global', '没标记的还是全局变量');

    // 三个场景各自那一份值：一个不丢
    t.equal(stageOf('legacy-1').variables['old-score'].value, '一关的分', '第一关那一份（原来在入口舞台里）');
    t.same(stageOf('legacy-1').variables['old-bag'].value, ['一关的包'], '第一关的列表');
    t.equal(stageOf('legacy-2').variables['old-score'].value, '二关的分', '第二关那一份（原来在 values 里）');
    t.same(stageOf('legacy-2').variables['old-bag'].value, ['二关的包'], '第二关的列表');
    t.equal(stageOf('legacy-3').variables['old-score'].value, 0, '第三关没去过，留着模板值那一份');
    t.same(stageOf('legacy-3').variables['old-bag'].value, [], '第三关的列表是空的');

    // 迁移之后它们是三份互不相干的私有变量
    t.not(stageOf('legacy-1').variables['old-score'], stageOf('legacy-2').variables['old-score'],
        '各是各的实例');
    t.not(stageOf('legacy-1').variables['old-bag'].value, stageOf('legacy-2').variables['old-bag'].value,
        '列表也不是同一个数组');
    t.equal(stageOf('legacy-1').variables['old-coin'], stageOf('legacy-2').variables['old-coin'],
        '全局变量仍然共用一个实例');

    // 存回去就是新格式：值写在各自场景的舞台上
    const json = JSON.parse(vm.toJSON());
    t.equal(json.gandi.sceneVars.version, 2, '存成新格式');
    t.same(json.gandi.sceneVars.ids.slice().sort(), ['old-bag', 'old-score'], 'ids 照旧是那两个');
    t.equal(targetNamed(json.targets, 'Stage').variables['old-score'][1], '一关的分',
        '第一关那一份写在入口舞台上');
    t.equal(targetNamed(json.targets, 'Stage').variables['old-coin'][1], 'G', '全局变量也在入口舞台上');
    const sceneJsonOf = id => json.scenes.find(scene => scene.id === id).targets[0];
    t.equal(sceneJsonOf('legacy-2').variables['old-score'][1], '二关的分', '第二关那一份写在它自己的舞台上');
    t.same(sceneJsonOf('legacy-2').lists['old-bag'][1], ['二关的包'], '列表也是');
    t.notOk('old-coin' in sceneJsonOf('legacy-2').variables, '全局变量不在别的场景里重复写一遍');
    t.equal(sceneJsonOf('legacy-3').variables['old-score'][1], 0, '第三关那一份（模板值）也写出去了');

    // 再读一次：值还是一样的，字节稳定
    const again = makeTestVM();
    await again.loadProject(JSON.stringify(json));
    await settle(200);
    const scenes2 = again.runtime.scenes;
    t.equal(scenes2.stageOfScene(scenes2.get('legacy-2')).variables['old-score'].value, '二关的分',
        '二次读回第二关那一份还在');
    const json2 = JSON.parse(again.toJSON());
    t.same(json2.gandi.sceneVars, json.gandi.sceneVars, '二次存盘 sceneVars 一致');
    t.same(json2.scenes.map(scene => (scene.targets || []).map(target => target.variables)),
        json.scenes.map(scene => (scene.targets || []).map(target => target.variables)),
        '二次存盘各场景的变量一致');
    again.runtime.dispose();
    vm.runtime.dispose();
    t.end();
});

test('场景私有变量的监视器：不在它那个场景里就不再求值', async t => {
    // _monitorState 是整个作品一份，全局变量的监视器 targetId 为空、前台过滤挡不住它，
    // 所以另外看一眼「这个 id 在当前场景的舞台表里吗」。
    const {vm, sceneA, sceneB} = await makeFixture();
    const runtime = vm.runtime;
    runtime.monitorBlocks.createBlock({
        id: 'sv-score',
        opcode: 'data_variable',
        inputs: {},
        fields: {VARIABLE: {name: '分数', id: 'sv-score', variableType: ''}},
        next: null,
        parent: null,
        shadow: false,
        topLevel: true,
        isMonitored: true,
        targetId: null
    });
    runtime.monitorBlocks.resetCache();

    const ran = () => {
        const seen = [];
        const original = runtime.addMonitorScript;
        runtime.addMonitorScript = blockId => seen.push(blockId);
        try {
            runtime.monitorBlocks.runAllMonitored(runtime);
        } finally {
            runtime.addMonitorScript = original;
        }
        return seen;
    };

    t.same(ran(), ['sv-score'], '在主场景照常求值');
    vm.switchScene(sceneB);
    t.same(ran(), [], '切到关卡二就不再求值了');
    t.equal(runtime.isMonitoredVariableInScene('sv-score'), false, '判据本身也说不该显示');
    t.equal(runtime.isMonitoredVariableInScene('gv-coin'), true, '全局变量的监视器照常');
    t.equal(runtime.isMonitoredVariableInScene(null), true, '不是变量监视器的一律照常');
    vm.switchScene(sceneA);
    t.same(ran(), ['sv-score'], '切回来又求值了');

    vm.runtime.dispose();
    t.end();
});

test('非入口场景的私有变量监视器在存档重开后仍保留', async t => {
    const {vm, sceneB} = await makeFixture();
    const stageB = stageOfScene(vm, sceneB);
    vm.runtime.requestAddMonitor(MonitorRecord({
        id: 'bv-score', targetId: stageB.id, spriteName: null,
        opcode: 'data_variable', params: {VARIABLE: '关卡二分数'},
        value: 0, mode: 'default', x: 18, y: 25, visible: true
    }));
    const saved = JSON.parse(vm.toJSON());
    t.equal(saved.scenes.find(scene => scene.id === sceneB).monitors[0].id, 'bv-score');
    const reopened = makeTestVM();
    await reopened.loadProject(await packProject(vm));
    t.equal(stageOfScene(reopened, sceneB).variables['bv-score'].value, 'B分');
    t.ok(reopened.runtime.getMonitorState().get('bv-score'), '私有变量表就位后再恢复监视器');
    vm.runtime.dispose();
    reopened.runtime.dispose();
    t.end();
});

test('编辑的场景不在前台：新建、删除、改作用域都落在编辑场景', async t => {
    // 舞台在演 A、编辑器在改 B（「在此编辑」、或者作品跑着时切过去）
    const {vm, sceneA, sceneB} = await makeFixture();
    const stageA = stageOfScene(vm, sceneA);
    const stageB = stageOfScene(vm, sceneB);
    vm.setEditingScene(sceneB);
    t.equal(vm.runtime.getTargetForStage(), stageA, '前台还是 A');
    const listen = e => stageB.blocks.blocklyListen(Object.assign({isLocal: false, isCloud: false}, e), 'default', stageB);

    // 新建全局变量：积木栏按编辑场景建在 B 的表上，同步不能把它当成「前台已经删掉的」抹掉
    listen({type: 'var_create', varId: 'ed-global', varName: '编辑时的全局', varType: ''});
    t.ok(Object.keys(stageB.variables).includes('ed-global'), 'B 的表里有它');
    t.equal(stageA.variables['ed-global'], stageB.variables['ed-global'], 'A 的表里是同一个实例');
    t.equal(vm.getVariableScope('ed-global'), 'global', '是全局变量');

    // 改成「仅本场景」：留在编辑场景 B，不是前台 A
    const impact = vm.getVariableScopeImpact('ed-global', 'scene');
    t.notOk(impact.scenes.includes('关卡二'), '影响面里不算编辑场景自己');
    t.ok(impact.scenes.includes('主场景'), '前台那个场景会看不见它');
    t.equal(vm.setVariableScope('ed-global', 'scene'), true, '标成「仅本场景」');
    t.ok(Object.keys(stageB.variables).includes('ed-global'), 'B 留着');
    t.notOk(Object.keys(stageA.variables).includes('ed-global'), 'A 看不见了');
    t.ok(Object.prototype.hasOwnProperty.call(stageA.variables, 'ed-global'), 'A 里放的是占位实例');
    t.ok(JSON.parse(vm.toJSON()).gandi.sceneVars.ids.includes('ed-global'), '存盘时算场景变量');

    // 改回全局：B 那一份铺回每一张表
    stageB.variables['ed-global'].value = 'B 的值';
    t.equal(vm.setVariableScope('ed-global', 'global'), true, '改回全局');
    t.equal(stageA.variables['ed-global'], stageB.variables['ed-global'], '又是同一个实例');
    t.equal(stageA.variables['ed-global'].value, 'B 的值', '值是编辑场景那一份');

    // 删除：同步不能把它从前台那张表里放回来
    listen({type: 'var_delete', varId: 'ed-global'});
    t.notOk(Object.prototype.hasOwnProperty.call(stageB.variables, 'ed-global'), 'B 里没了');
    t.notOk(Object.prototype.hasOwnProperty.call(stageA.variables, 'ed-global'), 'A 里也没了');

    vm.runtime.dispose();
    t.end();
});
