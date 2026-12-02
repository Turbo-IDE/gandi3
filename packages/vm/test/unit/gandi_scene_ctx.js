const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Thread = require('../../src/engine/thread');
const BlockUtility = require('../../src/engine/block-utility');
const Variable = require('../../src/engine/variable');

/*
 * 定域地基：每个 target 知道自己属于哪个场景（target.sceneId），执行期场景上下文
 * （runtime._sceneCtx）让线程看到自己场景的舞台与角色，startHats 与克隆计数按场景分。
 *
 * 眼下恰有一个场景在场（liveCount === 1），所以「多个场景同时在 runtime.targets 里」的那些
 * 用例要自己把休眠场景的 target 临时推进去模拟——定域逻辑本身与在不在场无关。
 * make-test-vm 没有渲染器：renderer / drawableID 一直是 null，其它逻辑照常。
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const originals = vm => vm.runtime.scenes.allOriginalTargets();
const spriteNamed = (vm, name) => originals(vm).find(target => target.sprite.name === name);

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
 * 两个场景，各有一个都叫 Sprite1 的角色（设计允许跨场景重名），外加一个跨场景角色 Keeper。
 * @returns {Promise.<object>} vm 与几个 id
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

    // 两个场景里各有一个 Sprite1：定域出错时按名字找角色会找到另一个场景那个
    await vm.copySpriteToScene(spriteNamed(vm, 'Sprite1').id, sceneB);
    await settle();

    await vm.duplicateSprite(spriteNamed(vm, 'Sprite1').id);
    await settle();
    const keeper = spriteNamed(vm, 'Sprite2');
    vm.renameSprite(keeper.id, 'Keeper');
    vm.setSpriteScenes(keeper.id, '*');

    return {vm, scenes, sceneA, sceneB, keeperId: keeper.id};
};

/**
 * 休眠场景里的 target（不在 runtime.targets 里）。
 * @param {SceneManager} scenes 场景管理器
 * @param {string} sceneId 场景 id
 * @returns {Array.<object>} target
 */
const dormantTargets = (scenes, sceneId) => (scenes.get(sceneId).targets || []).slice();

/**
 * 把休眠场景的 target 临时推进 runtime，模拟「两个场景同时在场」。
 * @param {VirtualMachine} vm vm
 * @param {Array.<object>} targets 要推进去的 target
 * @returns {function} 还原
 */
const coPresent = (vm, targets) => {
    const runtime = vm.runtime;
    const targetsBefore = runtime.targets.slice();
    const executablesBefore = runtime.executableTargets.slice();
    runtime.targets = runtime.targets.concat(targets);
    runtime.executableTargets = runtime.executableTargets.concat(targets);
    return () => {
        runtime.targets = targetsBefore;
        runtime.executableTargets = executablesBefore;
    };
};

/**
 * 给一个 target 挂一个顶层 hat 积木。
 * @param {object} target target
 * @param {string} id 积木 id
 * @param {string} opcode hat 的 opcode
 */
const addHat = (target, id, opcode) => {
    target.blocks.createBlock({
        id,
        opcode,
        inputs: {},
        fields: {},
        next: null,
        parent: null,
        shadow: false,
        topLevel: true
    });
    target.blocks.resetCache();
};

/**
 * 当前每条线程的 target，按 id 排序。target 对象太大，断言一律比 id。
 * @param {VirtualMachine} vm vm
 * @returns {Array.<string>} target id
 */
const threadTargets = vm => vm.runtime.threads.map(thread => thread.target.id).sort();

/**
 * @param {Array.<object>} targets target
 * @returns {Array.<string>} 排好序的 id
 */
const idsOf = targets => targets.map(target => target.id).sort();

/**
 * @param {VirtualMachine} vm vm
 */
const clearThreads = vm => {
    vm.runtime.threads.length = 0;
    vm.runtime.threadMap.clear();
};

test('sceneId：每个 target 都知道自己属于哪个场景', async t => {
    const {vm, scenes, sceneA, sceneB, keeperId} = await makeFixture();
    const runtime = vm.runtime;

    const stageA = runtime.getTargetForStage();
    t.equal(stageA.sceneId, sceneA, '在场的舞台归当前场景');
    t.equal(spriteNamed(vm, 'Sprite1').sceneId, sceneA, '在场的角色也是');

    const bTargets = dormantTargets(scenes, sceneB);
    t.ok(bTargets.length >= 2, '关卡二里有舞台和角色');
    t.same(new Set(bTargets.map(target => target.sceneId)), new Set([sceneB]), '休眠场景的 target 归它自己');

    const keeper = scenes.getTargetInAnyScene(keeperId);
    t.equal(keeper.sceneId, '*', '跨场景角色恒为星号');
    t.same(scenes._auditSceneIds(), [], '刚建好：没有对不上的');

    // 克隆体继承
    const clone = spriteNamed(vm, 'Sprite1').makeClone();
    t.equal(clone.sceneId, sceneA, '克隆体跟着本体的场景');
    const keeperClone = keeper.makeClone();
    t.equal(keeperClone.sceneId, '*', '跨场景角色的克隆体也是星号');
    t.same(scenes._auditSceneIds(), [], '有克隆体时也对得上');
    clone.dispose();
    keeperClone.dispose();

    // 切场景：归属跟着换
    vm.switchScene(sceneB);
    t.equal(runtime.getTargetForStage().sceneId, sceneB, '切过去以后在场的舞台是关卡二的');
    t.equal(scenes.get(sceneA).targets.every(target => target.sceneId === sceneA), true, '休眠的一组还是原来的场景');
    t.equal(keeper.sceneId, '*', '跨场景角色不受切换影响');
    t.same(scenes._auditSceneIds(), [], '切换之后：没有对不上的');

    // 角色搬家
    const moved = scenes.get(sceneA).targets.find(target => !target.isStage);
    vm.moveSpriteToScene(moved.id, sceneB);
    t.equal(moved.sceneId, sceneB, '搬到别的场景，归属跟着改');
    t.same(scenes._auditSceneIds(), [], '搬家之后：没有对不上的');

    // 复制场景
    const copyId = await vm.duplicateScene(sceneB);
    await settle();
    t.same(scenes._auditSceneIds(), [], '复制场景之后：没有对不上的');
    t.equal(scenes.get(copyId).targets.every(target => target.sceneId === copyId), true, '副本的 target 归副本');

    // 跨场景角色改回单场景角色
    vm.setSpriteScenes(keeperId, null);
    t.equal(keeper.sceneId, scenes.currentId, '不再跨场景就归当前场景');
    t.same(scenes._auditSceneIds(), [], '取消跨场景之后：没有对不上的');

    t.end();
});

test('sceneOfTarget / isForeground：对外语义不变', async t => {
    const {vm, scenes, sceneA, sceneB, keeperId} = await makeFixture();

    t.equal(scenes.sceneOfTarget(vm.runtime.getTargetForStage().id).id, sceneA, '在场的 target 归当前场景');
    const bSprite = dormantTargets(scenes, sceneB).find(target => !target.isStage);
    t.equal(scenes.sceneOfTarget(bSprite.id).id, sceneB, '休眠 target 归它的场景');
    t.equal(scenes.sceneOfTarget(keeperId), null, '跨场景角色仍然返回 null（序列化依赖这一条）');
    t.equal(scenes.sceneOfTarget('这个 id 不存在'), null, '找不到也返回 null');

    t.equal(scenes.sceneIdOf(bSprite), sceneB, 'sceneIdOf 读字段');
    t.equal(scenes.sceneOf(bSprite).id, sceneB, 'sceneOf 拿到场景记录');
    t.equal(scenes.sceneOf(scenes.getTargetInAnyScene(keeperId)), null, '跨场景角色不属于任何一个场景');

    t.equal(scenes.isForeground(vm.runtime.getTargetForStage()), true, '前台场景的 target 算前台');
    t.equal(scenes.isForeground(bSprite), false, '别的场景的不算');
    t.equal(scenes.isForeground(scenes.getTargetInAnyScene(keeperId)), true, '跨场景角色恒算前台');

    t.end();
});

test('执行期场景上下文：舞台与按名字找角色都定域', async t => {
    const {vm, scenes, sceneA, sceneB, keeperId} = await makeFixture();
    const runtime = vm.runtime;

    t.equal(runtime._sceneCtx, null, '平时没有上下文');

    const stageA = runtime.getTargetForStage();
    const stageB = dormantTargets(scenes, sceneB).find(target => target.isStage);
    const insideStage = runtime.withSceneContext(scenes.get(sceneB), () => runtime.getTargetForStage());
    t.equal(insideStage, stageB, '上下文里拿到的是那个场景的舞台');
    t.equal(runtime._sceneCtx, null, '出来就清干净了');
    t.equal(runtime.getTargetForStage(), stageA, '上下文外仍是前台舞台');

    // 嵌套与异常
    runtime.withSceneContext(scenes.get(sceneB), () => {
        runtime.withSceneContext(scenes.get(sceneA), () => {
            t.equal(runtime.getTargetForStage(), stageA, '内层上下文生效');
        });
        t.equal(runtime.getTargetForStage(), stageB, '内层退出后恢复外层');
    });
    t.throws(() => runtime.withSceneContext(scenes.get(sceneB), () => {
        throw new Error('boom');
    }), /boom/, '异常照常抛出');
    t.equal(runtime._sceneCtx, null, '抛异常也把上下文清干净');

    // 两个场景同时在场时按名字找角色
    const spriteA = spriteNamed(vm, 'Sprite1');
    const bTargets = dormantTargets(scenes, sceneB);
    const spriteB = bTargets.find(target => !target.isStage);
    t.equal(spriteB.sprite.name, 'Sprite1', '两个场景里都有一个 Sprite1');
    const restore = coPresent(vm, bTargets);
    try {
        t.equal(runtime.getSpriteTargetByName('Sprite1'), spriteA, '没有上下文时按 targets 顺序取，就是前台那个');
        t.equal(runtime.withSceneContext(scenes.get(sceneA), () => runtime.getSpriteTargetByName('Sprite1')),
            spriteA, '主场景的上下文里拿到主场景那个');
        t.equal(runtime.withSceneContext(scenes.get(sceneB), () => runtime.getSpriteTargetByName('Sprite1')),
            spriteB, '关卡二的上下文里拿到关卡二那个');
        t.equal(runtime.withSceneContext(scenes.get(sceneB), () => runtime.getSpriteTargetByName('Keeper')),
            scenes.getTargetInAnyScene(keeperId), '跨场景角色在任何上下文里都找得到');
        t.equal(runtime.withSceneContext(scenes.get(sceneB), () => runtime.getTargetForStage()), stageB,
            '同时在场时舞台也是本场景那个');
    } finally {
        restore();
    }

    t.equal(runtime.getStageForTarget(spriteB), stageB, 'getStageForTarget 按 target 定域');
    t.equal(runtime.getStageForTarget(spriteA), stageA, '前台角色拿到前台舞台');
    t.equal(runtime.getStageForTarget(scenes.getTargetInAnyScene(keeperId)), stageA,
        '跨场景角色回落到前台舞台');
    t.equal(runtime.getStageForTarget(null), stageA, '没有 target 时也回落到前台舞台');
    t.equal(runtime.sceneIdOfTarget(spriteB), sceneB, 'sceneIdOfTarget 转发到 scenes');

    t.end();
});

test('建线程那一刻就设好上下文（编译产物的舞台在这里求值）', async t => {
    const {vm, scenes, sceneA, sceneB} = await makeFixture();
    const runtime = vm.runtime;

    // 工厂（以及没有缓存时的编译）在 compileAndInstantiate 里求值；tryCompile 在它外面套上线程所属
    // 场景的上下文。接手上一条线程的编译产物时不求值，也就用不着上下文。
    const seen = [];
    const original = Thread.prototype.compileAndInstantiate;
    Thread.prototype.compileAndInstantiate = function () {
        seen.push(runtime._sceneCtx);
    };
    const compilerWasEnabled = runtime.compilerOptions.enabled;
    runtime.compilerOptions.enabled = true;
    try {
        const spriteA = spriteNamed(vm, 'Sprite1');
        addHat(spriteA, 'hat-a', 'event_whenflagclicked');
        runtime._pushThread('hat-a', spriteA);
        t.equal(seen.length, 1, '建线程时编译了一次');
        t.equal(seen[0], scenes.get(sceneA), '编译时的上下文是这条线程所属的场景');

        const spriteB = dormantTargets(scenes, sceneB).find(target => !target.isStage);
        addHat(spriteB, 'hat-b', 'event_whenflagclicked');
        runtime._pushThread('hat-b', spriteB);
        t.equal(seen[1], scenes.get(sceneB), '另一个场景的线程拿到另一个场景的上下文');
        t.equal(runtime._sceneCtx, null, '建完线程上下文清干净');
    } finally {
        Thread.prototype.compileAndInstantiate = original;
        runtime.compilerOptions.enabled = compilerWasEnabled;
        clearThreads(vm);
    }

    t.end();
});

test('startHats 定域：只发给本场景，跨场景角色永远收得到', async t => {
    const {vm, scenes, sceneA, sceneB, keeperId} = await makeFixture();
    const runtime = vm.runtime;

    const spriteA = spriteNamed(vm, 'Sprite1');
    const bTargets = dormantTargets(scenes, sceneB);
    const spriteB = bTargets.find(target => !target.isStage);
    const keeper = scenes.getTargetInAnyScene(keeperId);
    addHat(spriteA, 'hat-a', 'event_whenflagclicked');
    addHat(spriteB, 'hat-b', 'event_whenflagclicked');
    addHat(keeper, 'hat-k', 'event_whenflagclicked');

    const restore = coPresent(vm, bTargets);
    try {
        clearThreads(vm);
        runtime.startHats('event_whenflagclicked');
        t.same(threadTargets(vm), idsOf([spriteA, spriteB, keeper]), '不给场景就不过滤');

        clearThreads(vm);
        runtime.startHats('event_whenflagclicked', null, null, null, sceneB);
        t.same(threadTargets(vm), idsOf([spriteB, keeper]), '给了关卡二：只有它和跨场景角色');

        clearThreads(vm);
        runtime.startHats('event_whenflagclicked', null, null, null, sceneA);
        t.same(threadTargets(vm), idsOf([spriteA, keeper]), '给了主场景：只有它和跨场景角色');

        clearThreads(vm);
        runtime.startHats('event_whenflagclicked', null, null, null, '*');
        t.same(threadTargets(vm), idsOf([spriteA, spriteB, keeper]), '拿星号当条件等于不过滤');

        // BlockUtility 默认带上发起线程的场景，广播因此天然只在本场景
        const utility = new BlockUtility(runtime.sequencer, null);
        utility.thread = {target: spriteB};
        clearThreads(vm);
        utility.startHats('event_whenflagclicked');
        t.same(threadTargets(vm), idsOf([spriteB, keeper]), 'util.startHats 默认按发起者的场景');

        utility.thread = {target: keeper};
        clearThreads(vm);
        utility.startHats('event_whenflagclicked');
        t.same(threadTargets(vm), idsOf([spriteA, spriteB, keeper]), '跨场景角色发起的不过滤');
    } finally {
        restore();
        clearThreads(vm);
    }

    t.end();
});

test('克隆计数按场景独立', async t => {
    const {vm, scenes, sceneA, sceneB} = await makeFixture();
    const runtime = vm.runtime;
    runtime.setRuntimeOptions({maxClones: 3});

    for (let i = 0; i < 3; i++) {
        t.equal(runtime.clonesAvailable(sceneA), true, '主场景还有克隆额度');
        runtime.changeCloneCounter(1, sceneA);
    }
    t.equal(runtime.clonesAvailable(sceneA), false, '主场景刷满了');
    t.equal(runtime.clonesAvailable(sceneB), true, '关卡二不受影响');
    t.equal(runtime._cloneCounter, 3, '总数照旧是个数字');

    // 全局硬顶：每场景 3 个，总量最多 3 乘 3
    for (let i = 0; i < 3; i++) runtime.changeCloneCounter(1, sceneB);
    for (let i = 0; i < 3; i++) runtime.changeCloneCounter(1, '第三个场景');
    t.equal(runtime.clonesAvailable('第四个场景'), false, '总量到硬顶，谁都不能再克隆');

    runtime.clearCloneCounter(sceneA);
    t.equal(runtime.clonesAvailable(sceneA), true, '清掉一个场景的计数，它的额度回来了');
    t.equal(runtime._cloneCounter, 6, '总数跟着减');
    runtime.clearCloneCounter();
    t.equal(runtime._cloneCounter, 0, '全清');

    // 真的克隆一遍
    const sprite = spriteNamed(vm, 'Sprite1');
    const clone = sprite.makeClone();
    t.equal(runtime._cloneCountByScene.get(sceneA), 1, '克隆记在自己场景名下');
    clone.dispose();
    t.equal(runtime._cloneCountByScene.has(sceneA), false, '销毁后清零');
    t.equal(runtime._cloneCounter, 0, '总数也回到 0');

    // 删场景要把计数清掉，否则重新加载的场景一进来就「克隆已满」
    runtime.changeCloneCounter(2, sceneB);
    scenes.remove(sceneB);
    t.equal(runtime._cloneCountByScene.has(sceneB), false, '删场景清掉它的计数');

    t.end();
});

test('moveExecutable 对不在执行序里的 target 不再破坏数组', async t => {
    const {vm, scenes, sceneB} = await makeFixture();
    const runtime = vm.runtime;

    const stranger = dormantTargets(scenes, sceneB).find(target => !target.isStage);
    const before = runtime.executableTargets.slice();
    t.equal(runtime.moveExecutable(stranger, Infinity), -1, '不在执行序里就什么都不做');
    t.same(idsOf(runtime.executableTargets), idsOf(before), '别人的 target 一个都没少');

    t.equal(runtime.setExecutablePosition(stranger, 0), -1, 'setExecutablePosition 同理');
    t.same(idsOf(runtime.executableTargets), idsOf(before), '数组仍然完好');

    // 在执行序里的照常移动
    const sprite = spriteNamed(vm, 'Sprite1');
    const moved = runtime.moveExecutable(sprite, Infinity);
    t.equal(moved, runtime.executableTargets.indexOf(sprite), '返回的是新位置');
    t.equal(runtime.executableTargets.length, before.length, '长度不变');

    t.end();
});

/**
 * 给一个角色挂一段「把舞台变量的值抄进自己的局部变量」的脚本：读到的是哪个场景那一份，
 * 跑完看局部变量就知道。
 * @param {object} target 角色
 * @param {string} prefix 积木 id 前缀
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
 * 跑一遍探针脚本，返回它读到的值。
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

test('两个场景同时在场：线程在哪个场景起就读哪个场景的舞台变量（解释器与编译器都是）', async t => {
    // 编译产物的工厂头（const stage = runtime.getTargetForStage()）在建线程那一刻求值，
    // 所以 _pushThread 必须带上这条线程所属场景的上下文；解释期的变量查找则靠 sequencer
    // 每步一条线程设的上下文。两条路径都要在「两个场景同时在场」时成立——W2 打开
    // liveCount > 1 之后每一帧都依赖这条，这个用例就是守住它的。
    const {vm, scenes, sceneB} = await makeFixture();
    const runtime = vm.runtime;

    /*
     * 舞台上一个场景变量：**同一个 id 在两个场景各持一份**。
     * 新模型里这只有老作品迁移过来时才有（老模型每个场景都有全部场景变量，迁移规则是照原样
     * 保留），这里直接照那个形状装出来 —— 它同时也是最难的那种：两张表同一个 id、不同实例，
     * 编译产物按 Blocks 容器缓存、跨场景复用。
     */
    const stageA = runtime.getTargetForStage();
    stageA.createVariable('sv-score', '分数', '');
    vm.setVariableScope('sv-score', 'scene');
    stageA.variables['sv-score'].value = 'A分';
    const stageB = scenes.stageOfScene(scenes.get(sceneB));
    // 别的场景那一格上现在是不可枚举的占位实例，得用 defineProperty 换成可枚举的真条目
    Object.defineProperty(stageB.variables, 'sv-score', {
        value: new Variable('sv-score', '分数', '', false, stageB.id),
        writable: true,
        enumerable: true,
        configurable: true
    });
    t.not(stageB.variables['sv-score'], stageA.variables['sv-score'], '前提：两个场景各一个实例');
    stageB.variables['sv-score'].value = 'B分';

    const spriteA = spriteNamed(vm, 'Sprite1');
    const bTargets = dormantTargets(scenes, sceneB);
    const spriteB = bTargets.find(target => !target.isStage);
    spriteA.createVariable('probe-a', '探针', '');
    spriteB.createVariable('probe-b', '探针', '');
    const probeA = addProbeScript(spriteA, 'pa', 'sv-score', '分数', 'probe-a');
    const probeB = addProbeScript(spriteB, 'pb', 'sv-score', '分数', 'probe-b');

    const restore = coPresent(vm, bTargets);
    // 本轮 liveCount 恒为 1（切场景是摘下来 / 装回去），这里手动开到 2 模拟 W2 的并行局面
    scenes.liveCount = 2;
    try {
        t.equal(runtime.compilerOptions.enabled, false, '前提：先跑解释器');
        t.equal(runProbe(vm, spriteA, probeA, 'probe-a'), 'A分', '解释器：主场景的线程读到主场景那一份');
        t.equal(runProbe(vm, spriteB, probeB, 'probe-b'), 'B分', '解释器：关卡二的线程读到关卡二那一份');

        vm.setCompilerOptions({enabled: true});
        t.equal(runProbe(vm, spriteA, probeA, 'probe-a'), 'A分', '编译器：主场景的线程读到主场景那一份');
        t.equal(runProbe(vm, spriteB, probeB, 'probe-b'), 'B分', '编译器：关卡二的线程读到关卡二那一份');
        t.ok(spriteB.blocks.getCachedCompileResult(probeB), '前提：编译结果进了缓存');
        t.equal(runProbe(vm, spriteB, probeB, 'probe-b'), 'B分', '复用缓存的编译产物仍然读关卡二那一份');
    } finally {
        vm.setCompilerOptions({enabled: false});
        scenes.liveCount = 1;
        restore();
        clearThreads(vm);
    }

    t.equal(runtime._sceneCtx, null, '跑完上下文清干净');
    t.same(scenes._auditSceneIds(), [], 'sceneId 一路都对得上');

    t.end();
});
