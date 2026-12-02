const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const BlockUtility = require('../../src/engine/block-utility');
const Scratch3PenBlocks = require('../../src/extensions/scratch3_pen');
const Timer = require('../../src/util/timer');

/*
 * 真并行：多个场景同时在场（live），恰有一个是前台。
 *
 * 「在不在场上」和「看不看得见」是两件独立的事：后台场景的 target 留在 runtime.targets 里、
 * 线程照跑、声音照响，只是没有 drawable。本文件盯的就是这两件事没有被搅在一起。
 *
 * runtime._step() 需要一个渲染器才会走到 renderer.draw()，而 node 里没有 document；
 * 装一个「隐藏的文档」把那条分支挡掉，其余照常。
 */
if (typeof global.document === 'undefined') global.document = {hidden: true};

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const originals = vm => vm.runtime.scenes.allOriginalTargets();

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
 * 只记账的渲染器：本文件唯一关心的是「谁有 drawable」，别的方法一律空转。
 * @returns {object} 假渲染器，live 是还活着的 drawable id
 */
const makeRenderer = () => {
    let next = 1;
    const live = new Set();
    const impl = {
        live,
        createDrawable: () => {
            const id = next++;
            live.add(id);
            return id;
        },
        destroyDrawable: id => {
            live.delete(id);
        },
        getFencedPositionOfDrawable: (id, position) => position,
        getCurrentSkinSize: () => [0, 0],
        draw: () => undefined
    };
    return new Proxy(impl, {
        get: (target, key) => (key in target ? target[key] : () => undefined)
    });
};

/**
 * 一个「每帧走一格」的计数器脚本：hat → 重复执行 { 记一笔 }。
 * 用自定义积木而不是「将 x 增加 1」，是为了不依赖渲染器、不受围栏影响，每帧恰好一格。
 * @param {object} target target
 * @param {string} prefix 积木 id 前缀
 * @returns {string} 顶层 hat 的积木 id
 */
const addCounter = (target, prefix) => {
    const blocks = target.blocks;
    blocks.createBlock({
        id: `${prefix}-tick`,
        opcode: 'gandiSceneTest_tick',
        inputs: {},
        fields: {},
        next: null,
        parent: `${prefix}-forever`,
        shadow: false,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-forever`,
        opcode: 'control_forever',
        inputs: {SUBSTACK: {name: 'SUBSTACK', block: `${prefix}-tick`}},
        fields: {},
        next: null,
        parent: `${prefix}-hat`,
        shadow: false,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-hat`,
        opcode: 'event_whenflagclicked',
        inputs: {},
        fields: {},
        next: `${prefix}-forever`,
        parent: null,
        shadow: false,
        topLevel: true
    });
    blocks.resetCache();
    return `${prefix}-hat`;
};

/**
 * 「等 N 秒，然后把一个局部变量置成 done」。只用标准积木，所以解释器和编译器都能跑。
 * @param {object} target target
 * @param {string} prefix 积木 id 前缀
 * @param {number} seconds 等多久
 * @param {string} varId 局部变量 id
 * @returns {string} 顶层 hat 的积木 id
 */
const addWaitScript = (target, prefix, seconds, varId) => {
    const blocks = target.blocks;
    blocks.createBlock({
        id: `${prefix}-num`,
        opcode: 'math_positive_number',
        inputs: {},
        fields: {NUM: {name: 'NUM', value: String(seconds)}},
        next: null,
        parent: `${prefix}-wait`,
        shadow: true,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-wait`,
        opcode: 'control_wait',
        inputs: {DURATION: {name: 'DURATION', block: `${prefix}-num`, shadow: `${prefix}-num`}},
        fields: {},
        next: `${prefix}-set`,
        parent: `${prefix}-hat`,
        shadow: false,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-txt`,
        opcode: 'text',
        inputs: {},
        fields: {TEXT: {name: 'TEXT', value: 'done'}},
        next: null,
        parent: `${prefix}-set`,
        shadow: true,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-set`,
        opcode: 'data_setvariableto',
        inputs: {VALUE: {name: 'VALUE', block: `${prefix}-txt`, shadow: `${prefix}-txt`}},
        fields: {VARIABLE: {name: target.variables[varId].name, id: varId, variableType: ''}},
        next: null,
        parent: `${prefix}-wait`,
        shadow: false,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-hat`,
        opcode: 'event_whenflagclicked',
        inputs: {},
        fields: {},
        next: `${prefix}-wait`,
        parent: null,
        shadow: false,
        topLevel: true
    });
    blocks.resetCache();
    return `${prefix}-hat`;
};

/**
 * 「重复 N 次 { 记一笔 }」。线程标成 warp 之后，一整帧应当跑满 N 圈——除非 warpTimer 是旧的。
 * @param {object} target target
 * @param {string} prefix 积木 id 前缀
 * @param {number} times 圈数
 * @returns {string} 顶层 hat 的积木 id
 */
const addWarpLoop = (target, prefix, times) => {
    const blocks = target.blocks;
    blocks.createBlock({
        id: `${prefix}-tick`,
        opcode: 'gandiSceneTest_tick',
        inputs: {},
        fields: {},
        next: null,
        parent: `${prefix}-repeat`,
        shadow: false,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-times`,
        opcode: 'math_whole_number',
        inputs: {},
        fields: {NUM: {name: 'NUM', value: String(times)}},
        next: null,
        parent: `${prefix}-repeat`,
        shadow: true,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-repeat`,
        opcode: 'control_repeat',
        inputs: {
            TIMES: {name: 'TIMES', block: `${prefix}-times`, shadow: `${prefix}-times`},
            SUBSTACK: {name: 'SUBSTACK', block: `${prefix}-tick`}
        },
        fields: {},
        next: null,
        parent: `${prefix}-hat`,
        shadow: false,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-hat`,
        opcode: 'event_whenflagclicked',
        inputs: {},
        fields: {},
        next: `${prefix}-repeat`,
        parent: null,
        shadow: false,
        topLevel: true
    });
    blocks.resetCache();
    return `${prefix}-hat`;
};

/**
 * 一个「早就跑过头」的 warp 计时器：暂停前那一帧留下来的就长这样。
 * @param {object} thread 线程
 */
const staleWarpTimer = thread => {
    thread.warpTimer = new Timer();
    thread.warpTimer.start();
    // 一口气超过 WARP_TIME(500ms)：不清掉的话恢复后第一帧只跑一圈
    thread.warpTimer.startTime -= 5000;
};

/**
 * 装载完才挂渲染器，然后把前台那一批补上 drawable（装载时还没有渲染器）。
 * @param {object} runtime 运行时
 */
const installRenderer = runtime => {
    runtime.renderer = makeRenderer();
    runtime.targets.forEach(target => target.attachToStage());
};

/**
 * 给一个 target 挂一个光杆 hat。
 * @param {object} target target
 * @param {string} id 积木 id
 * @param {string} opcode hat 的 opcode
 * @param {object} [fields] 字段
 */
const addHat = (target, id, opcode, fields) => {
    target.blocks.createBlock({
        id,
        opcode,
        inputs: {},
        fields: fields || {},
        next: null,
        parent: null,
        shadow: false,
        topLevel: true
    });
    target.blocks.resetCache();
};

/**
 * 两个场景，各有一个都叫 Player 的角色。装好渲染器、计数器积木和探针积木。
 * @returns {Promise.<object>} vm 与几个 id
 */
const makeFixture = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    await settle();
    stubStorage(vm);

    const runtime = vm.runtime;
    const scenes = runtime.scenes;
    const sceneA = scenes.currentId;
    const sceneB = await vm.addScene('关卡二', emptyStageJSON(vm));
    await settle();

    const spriteA = originals(vm).find(t => !t.isStage && t.sceneId === sceneA);
    await vm.copySpriteToScene(spriteA.id, sceneB);
    await settle();
    const spriteB = scenes.get(sceneB).targets.find(t => !t.isStage);
    // 两个场景里各有一个「Player」：定域一旦失效，「移到 [Player]」就会作用到另一个场景那个身上
    spriteA.sprite.name = 'Player';
    spriteB.sprite.name = 'Player';

    installRenderer(runtime);

    const ticks = new Map();
    runtime._primitives.gandiSceneTest_tick = (args, util) => {
        ticks.set(util.target.id, (ticks.get(util.target.id) || 0) + 1);
        // 真实的动作积木都会请求重画，重复执行因此每帧只走一圈
        runtime.requestRedraw();
    };
    const probes = [];
    runtime._primitives.gandiSceneTest_probe = (args, util) => {
        // 这一句就是「移到 [Player]」「碰到 [Player]?」内部做的事，
        // 而它跑在 sequencer 设好的执行期场景上下文里
        probes.push({target: util.target, found: runtime.getSpriteTargetByName('Player')});
    };
    // 场景 hat 由扩展注册，测试里手工登记一个同名的
    runtime._hats.gandiScene_whenSceneStarts = {restartExistingThreads: true, edgeActivated: false};
    runtime._primitives.gandiScene_whenSceneStarts = () => true;

    return {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB, ticks, probes};
};

const step = (runtime, times) => {
    for (let i = 0; i < times; i++) runtime._step();
};

const idsIn = (list, sceneId) => list.filter(t => t.sceneId === sceneId).map(t => t.id);

test('后台运行：进场但不成为前台，脚本照跑、没有 drawable', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB, ticks} = await makeFixture();

    addCounter(spriteA, 'a');
    addCounter(spriteB, 'b');

    t.equal(scenes.get(sceneB).state, 'dormant', '关卡二一开始是休眠的');
    t.equal(runtime.targets.indexOf(spriteB), -1, '休眠场景的角色不在 runtime.targets 里');

    t.equal(vm.startScene(sceneB), true, '后台起关卡二');
    t.equal(scenes.get(sceneB).state, 'live', '关卡二在场了');
    t.equal(scenes.get(sceneA).state, 'live', '主场景还在场');
    t.equal(scenes.currentId, sceneA, '前台没有换');
    t.ok(runtime.targets.indexOf(spriteB) !== -1, '关卡二的角色进了 runtime.targets');
    t.equal(scenes.liveCount, 2, '两个场景同时在场');

    t.ok(spriteA.renderer && spriteA.drawableID !== null, '前台角色有 drawable');
    // 后台场景的角色也有 drawable，只是放在离屏组里、不画到舞台上（组的记账见 gandi_scene_view.js）
    t.ok(spriteB.renderer && spriteB.drawableID !== null, '后台角色有自己的 drawable（离屏组）');
    t.equal(runtime.getTargetForStage().sceneId, sceneA, '前台舞台仍是主场景的');

    // 两边各起一条计数线程
    runtime._pushThread('a-hat', spriteA);
    runtime._pushThread('b-hat', spriteB);
    step(runtime, 3);
    const aTicks = ticks.get(spriteA.id) || 0;
    const bTicks = ticks.get(spriteB.id) || 0;
    t.ok(aTicks > 0, '前台场景的脚本在跑');
    t.ok(bTicks > 0, '后台场景的脚本也在跑');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('showScene：换前台，两边的线程一条都不断', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB, ticks} = await makeFixture();

    addCounter(spriteA, 'a');
    addCounter(spriteB, 'b');
    vm.startScene(sceneB);
    const threadA = runtime._pushThread('a-hat', spriteA);
    const threadB = runtime._pushThread('b-hat', spriteB);
    step(runtime, 3);
    const beforeA = ticks.get(spriteA.id);
    const beforeB = ticks.get(spriteB.id);

    t.equal(vm.showScene(sceneB), true, '换到关卡二');
    t.equal(scenes.currentId, sceneB, '前台是关卡二了');
    t.equal(scenes.get(sceneA).state, 'live', '主场景仍然在场（只是不画了）');
    t.ok(spriteB.renderer && spriteB.drawableID !== null, '新前台拿到 drawable');
    t.ok(spriteA.renderer && spriteA.drawableID !== null, '老前台转到后台：drawable 留着（进离屏组）');
    t.equal(runtime.getTargetForStage().sceneId, sceneB, '舞台缓存跟着换到新前台');

    t.ok(runtime.threads.indexOf(threadA) !== -1, '主场景那条线程还在（这是本次需求的核心）');
    t.ok(runtime.threads.indexOf(threadB) !== -1, '关卡二那条线程也还在');
    step(runtime, 3);
    t.ok(ticks.get(spriteA.id) > beforeA, '主场景的计数器没有中断');
    t.ok(ticks.get(spriteB.id) > beforeB, '关卡二的计数器没有中断');

    // 换回去
    vm.showScene(sceneA);
    t.equal(scenes.currentId, sceneA, '换得回来');
    t.ok(spriteA.renderer && spriteA.drawableID !== null, '换回来重新拿到 drawable');
    t.ok(spriteB.drawableID !== null, '关卡二转到后台：drawable 留在离屏组');
    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('stopScene：只停这一个场景，前台场景不离场', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB, ticks} = await makeFixture();

    addCounter(spriteA, 'a');
    addCounter(spriteB, 'b');
    vm.startScene(sceneB);
    runtime._pushThread('a-hat', spriteA);
    runtime._pushThread('b-hat', spriteB);
    step(runtime, 3);

    // 前台场景：只停脚本，不离场（离场了就没人画了）
    t.equal(vm.stopScene(sceneA), true, '停主场景');
    t.equal(scenes.get(sceneA).state, 'live', '前台场景仍然在场');
    t.equal(scenes.currentId, sceneA, '前台没有换');
    t.ok(runtime.targets.indexOf(spriteA) !== -1, '前台角色还在 runtime.targets 里');
    const stoppedA = ticks.get(spriteA.id);
    const runningB = ticks.get(spriteB.id);
    step(runtime, 3);
    t.equal(ticks.get(spriteA.id), stoppedA, '主场景的计数器停了');
    t.ok(ticks.get(spriteB.id) > runningB, '关卡二的照常在跑');

    // 后台场景：停完顺带收回休眠
    t.equal(vm.stopScene(sceneB), true, '停关卡二');
    t.equal(scenes.get(sceneB).state, 'dormant', '后台场景停完回到休眠');
    t.equal(runtime.targets.indexOf(spriteB), -1, '它的 target 不在 runtime.targets 里了');
    t.ok(scenes.get(sceneB).targets.indexOf(spriteB) !== -1, '收回场景记录里了');
    t.equal(scenes.liveCount, 1, '只剩一个场景在场');
    const restB = ticks.get(spriteB.id);
    step(runtime, 3);
    t.equal(ticks.get(spriteB.id), restB, '关卡二的计数器也停了');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('executableTargets：同一场景内部的相对次序（图层顺序）必须保住', async t => {
    const {vm, runtime, scenes, sceneA, sceneB} = await makeFixture();

    const beforeA = idsIn(runtime.executableTargets, sceneA);
    const dormantB = scenes.get(sceneB).layerOrder.map(target => target.id);
    vm.startScene(sceneB);
    t.same(idsIn(runtime.executableTargets, sceneA), beforeA, '主场景的次序没被打乱');
    t.same(idsIn(runtime.executableTargets, sceneB), dormantB, '关卡二按它自己的图层顺序进来');
    t.ok(runtime.executableTargets[0].isStage, '第一个仍然是舞台（moveExecutable 假设这一条）');

    vm.showScene(sceneB);
    t.same(idsIn(runtime.executableTargets, sceneA), beforeA, '换前台不动执行序');
    t.same(idsIn(runtime.executableTargets, sceneB), dormantB, '关卡二的也没变');

    vm.stopScene(sceneA);
    vm.stopScene(sceneA);
    t.end();
});

test('广播不串场景；「当场景开始」只发给目标场景', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB} = await makeFixture();

    addHat(spriteA, 'recv-a', 'event_whenbroadcastreceived',
        {BROADCAST_OPTION: {name: 'BROADCAST_OPTION', id: 'msg', value: 'go'}});
    addHat(spriteB, 'recv-b', 'event_whenbroadcastreceived',
        {BROADCAST_OPTION: {name: 'BROADCAST_OPTION', id: 'msg', value: 'go'}});
    addHat(spriteA, 'start-a', 'gandiScene_whenSceneStarts');
    addHat(spriteB, 'start-b', 'gandiScene_whenSceneStarts');

    vm.startScene(sceneB, {fireHats: false});
    t.equal(scenes.liveCount, 2, '前提：两个场景同时在场');

    const clear = () => {
        runtime.threads.length = 0;
        runtime.threadMap.clear();
    };
    const targetsOfThreads = () => runtime.threads.map(thread => thread.target.id).sort();

    // BlockUtility.startHats 默认带上发起线程所属的场景，广播因此只在本场景里响
    const utility = new BlockUtility(runtime.sequencer, null);
    clear();
    utility.thread = {target: spriteA};
    utility.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'go'});
    t.same(targetsOfThreads(), [spriteA.id], '主场景发的广播只有主场景收到');

    clear();
    utility.thread = {target: spriteB};
    utility.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'go'});
    t.same(targetsOfThreads(), [spriteB.id], '关卡二发的广播只有关卡二收到');

    // 「当场景开始」只发给被起的那个场景
    clear();
    scenes._fireStartHats(sceneB);
    t.same(targetsOfThreads(), [spriteB.id], '起关卡二时只有关卡二的「当场景开始」响');

    clear();
    scenes._fireStartHats(sceneA);
    t.same(targetsOfThreads(), [spriteA.id], '起主场景时只有主场景的响');

    clear();
    t.end();
});

test('执行期场景上下文：同名角色各归各的场景', async t => {
    const {vm, runtime, scenes, sceneB, spriteA, spriteB, probes} = await makeFixture();

    // hat → 探针（探针里那一句正是「移到 [Player]」内部做的 getSpriteTargetByName）
    [[spriteA, 'pa'], [spriteB, 'pb']].forEach(([target, prefix]) => {
        target.blocks.createBlock({
            id: `${prefix}-probe`,
            opcode: 'gandiSceneTest_probe',
            inputs: {},
            fields: {},
            next: null,
            parent: `${prefix}-hat`,
            shadow: false,
            topLevel: false
        });
        target.blocks.createBlock({
            id: `${prefix}-hat`,
            opcode: 'event_whenflagclicked',
            inputs: {},
            fields: {},
            next: `${prefix}-probe`,
            parent: null,
            shadow: false,
            topLevel: true
        });
        target.blocks.resetCache();
    });

    vm.startScene(sceneB, {fireHats: false});
    t.equal(scenes.liveCount, 2, '前提：两个场景同时在场');
    t.equal(spriteA.sprite.name, spriteB.sprite.name, '前提：两个场景里各有一个同名角色');

    runtime._pushThread('pa-hat', spriteA);
    runtime._pushThread('pb-hat', spriteB);
    step(runtime, 3);

    t.equal(probes.length, 2, '两条探针都跑到了');
    probes.forEach(entry => {
        t.equal(entry.found.sceneId, entry.target.sceneId, '按名字找角色落在自己场景那一个身上');
        t.equal(entry.found, entry.target === spriteA ? spriteA : spriteB, '就是本场景那个 Player');
    });
    t.equal(runtime._sceneCtx, null, '跑完上下文清干净');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('克隆计数按场景独立；后台场景的克隆体不建 drawable', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB} = await makeFixture();

    vm.startScene(sceneB, {fireHats: false});
    const cloneA = spriteA.makeClone();
    runtime.addTarget(cloneA);
    const cloneB = spriteB.makeClone();
    runtime.addTarget(cloneB);

    t.equal(cloneA.sceneId, sceneA, '克隆体跟着本体的场景');
    t.equal(cloneB.sceneId, sceneB, '后台场景的克隆体也是');
    t.ok(cloneA.renderer && cloneA.drawableID !== null, '前台的克隆体有 drawable');
    t.ok(cloneB.renderer && cloneB.drawableID !== null, '后台的克隆体也有 drawable（建进本体所在的离屏组，不画到前台）');

    const states = vm.getSceneStates();
    t.equal(states.find(s => s.id === sceneA).cloneCount, 1, '主场景一个克隆体');
    t.equal(states.find(s => s.id === sceneB).cloneCount, 1, '关卡二也一个，各记各的');

    // 停掉后台场景：它的克隆体释放，计数归零，主场景那一份不受影响
    vm.stopScene(sceneB);
    const after = vm.getSceneStates();
    t.equal(after.find(s => s.id === sceneB).cloneCount, 0, '停掉的场景克隆计数清干净了');
    t.equal(after.find(s => s.id === sceneA).cloneCount, 1, '主场景的没被牵连');
    t.equal(runtime.targets.indexOf(cloneB), -1, '后台场景的克隆体释放掉了');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('暂停：只挂这一个场景的线程，别的场景连 hat 都不受影响', async t => {
    const {vm, runtime, scenes, sceneB, spriteA, spriteB} = await makeFixture();

    addHat(spriteA, 'flag-a', 'event_whenflagclicked');
    addHat(spriteB, 'flag-b', 'event_whenflagclicked');
    vm.startScene(sceneB, {fireHats: false});

    t.equal(scenes.pausedSceneIds(), null, '一个都没暂停时是 null，热路径靠它短路');
    t.equal(vm.pauseScene(sceneB), true, '暂停关卡二');
    t.ok(scenes.pausedSceneIds().has(sceneB), '暂停名单里有关卡二');
    t.equal(scenes.isThreadPaused({target: spriteB}), true, '关卡二的线程该原地不动');
    t.equal(scenes.isThreadPaused({target: spriteA}), false, '主场景的照跑');
    t.equal(scenes.isThreadPaused({target: {sceneId: '*'}}), false, '跨场景角色是全局单例，永远不暂停');

    // 暂停的场景连 hat 都不收：边沿 hat 每帧全量轮询，收下来只会堆一批跑不动的线程
    runtime.threads.length = 0;
    runtime.threadMap.clear();
    runtime.startHats('event_whenflagclicked');
    t.same(runtime.threads.map(thread => thread.target.id), [spriteA.id], '暂停的场景收不到 hat');

    t.equal(vm.getSceneStates().find(s => s.id === sceneB).paused, true, '状态里报出来了');
    t.equal(vm.resumeScene(sceneB), true, '继续');
    t.equal(scenes.pausedSceneIds(), null, '恢复后名单空了');
    t.ok(scenes.get(sceneB).pausedTotal >= 0, '暂停时长记了一笔（per-scene 计时用）');

    runtime.threads.length = 0;
    runtime.threadMap.clear();
    runtime.startHats('event_whenflagclicked');
    t.same(runtime.threads.map(thread => thread.target.id).sort(), [spriteA.id, spriteB.id].sort(),
        '恢复后两边都收得到');

    runtime.threads.length = 0;
    runtime.threadMap.clear();
    t.end();
});

test('SCENE_STATE_UPDATE 在 runtime 和 vm 两层都发得出来', async t => {
    /*
     * SCENES_UPDATE / SCENE_WILL_SWITCH / SCENE_SWITCHED 三个都在 vm 上转发过一层，
     * 只有进程状态这一个漏了。GUI 今天听的是 vm.runtime，补齐只是让新代码听哪层都行。
     */
    const {vm, sceneB} = await makeFixture();
    const seen = {runtime: 0, vm: 0};
    let lastPayload = null;
    vm.runtime.on('SCENE_STATE_UPDATE', () => seen.runtime++);
    vm.on('SCENE_STATE_UPDATE', states => {
        seen.vm++;
        lastPayload = states;
    });

    vm.startScene(sceneB, {fireHats: false});
    t.ok(seen.runtime > 0, 'runtime 那层发了');
    t.equal(seen.vm, seen.runtime, 'vm 那层一次不多一次不少');
    t.ok(Array.isArray(lastPayload), '负载是 states() 那张表');
    t.equal(lastPayload.find(state => state.id === sceneB).state, 'live', '表里那条就是刚起来的场景');
    t.end();
});

test('threadCount 不算监视器线程：卡片不该因为一个监视器就一直写「运行中」', async t => {
    /*
     * 判据与 runtime._nonMonitorThreadCount 那条一致（thread.updateMonitor）。
     * 一个会 yield 的监视器报告器每帧都留着一条线程，不滤掉的话场景卡片永远停在「运行中」，
     * 「正在运行的场景数」也永远归不了零。
     */
    const {vm, runtime, sceneA, spriteA} = await makeFixture();

    const stateOf = id => vm.getSceneStates().find(state => state.id === id);
    t.equal(stateOf(sceneA).threadCount, 0, '一开始一条线程都没有');

    addHat(spriteA, 'monitor-block', 'motion_xposition');
    runtime.addMonitorScript('monitor-block', spriteA);
    t.equal(runtime.threads.length, 1, '监视器线程确实排上了');
    t.equal(runtime.threads[0].updateMonitor, true, '它就是监视器线程');
    t.equal(stateOf(sceneA).threadCount, 0, '监视器线程不算这个场景在跑');

    // 换成一条真脚本：这一条必须数得到，否则上面那条是把功能整个删了
    runtime.threads.length = 0;
    runtime.threadMap.clear();
    addHat(spriteA, 'flag-a', 'event_whenflagclicked');
    runtime.startHats('event_whenflagclicked');
    t.equal(stateOf(sceneA).threadCount, 1, '真脚本照数');

    runtime.threads.length = 0;
    runtime.threadMap.clear();
    t.end();
});

test('receivesInput：键盘只发给前台，后台要显式打开', async t => {
    const {vm, runtime, scenes, sceneB, spriteA, spriteB} = await makeFixture();

    const fields = {KEY_OPTION: {name: 'KEY_OPTION', id: null, value: 'space'}};
    addHat(spriteA, 'key-a', 'event_whenkeypressed', fields);
    addHat(spriteB, 'key-b', 'event_whenkeypressed', fields);

    const pressed = () => {
        runtime.threads.length = 0;
        runtime.threadMap.clear();
        runtime.startInputHats('event_whenkeypressed', {KEY_OPTION: 'space'});
        return runtime.threads.map(thread => thread.target.id).sort();
    };

    t.equal(scenes.inputSceneIds(), null, '只有一个场景在场时不定域，与从前逐字节相同');
    t.same(pressed(), [spriteA.id], '单场景：只有它收得到');

    vm.startScene(sceneB, {fireHats: false});
    t.same(pressed(), [spriteA.id], '后台场景默认不收按键');

    t.equal(vm.setSceneReceivesInput(sceneB, true), true, '给关卡二打开');
    t.same(pressed(), [spriteA.id, spriteB.id].sort(), '打开之后后台也收得到');

    vm.pauseScene(sceneB);
    t.same(pressed(), [spriteA.id], '暂停的场景不收');
    vm.resumeScene(sceneB);

    t.equal(vm.setSceneReceivesInput(sceneB, false), true, '关掉');
    t.same(pressed(), [spriteA.id], '关掉之后又只有前台收');

    runtime.threads.length = 0;
    runtime.threadMap.clear();
    t.end();
});

test('switchTo 的老语义一个字都没变', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB, ticks} = await makeFixture();

    addCounter(spriteA, 'a');
    const events = [];
    runtime.on('SCENE_WILL_SWITCH', payload => events.push(['will', payload.from, payload.to, payload.source]));
    runtime.on('SCENE_SWITCHED', payload => events.push(['done', payload.from, payload.to, payload.source]));

    runtime._pushThread('a-hat', spriteA);
    const cloneA = spriteA.makeClone();
    runtime.addTarget(cloneA);
    step(runtime, 2);
    const before = ticks.get(spriteA.id);

    t.equal(vm.switchScene(sceneB), true, '切到关卡二');
    t.same(events, [
        ['will', sceneA, sceneB, 'editor'],
        ['done', sceneA, sceneB, 'editor']
    ], '两个事件的时机与载荷原样');

    t.equal(scenes.currentId, sceneB, '前台是关卡二');
    t.equal(scenes.get(sceneA).state, 'dormant', '老场景休眠了，不是留在后台');
    t.equal(runtime.targets.indexOf(spriteA), -1, '老场景的角色摘下来了');
    t.equal(runtime.targets.indexOf(cloneA), -1, '克隆体删掉了');
    t.equal(spriteA.renderer, null, '休眠 target 没有 drawable');
    t.ok(spriteB.renderer && spriteB.drawableID !== null, '新场景的角色有 drawable');
    t.equal(scenes.liveCount, 1, '仍然只有一个场景在场');
    t.ok(scenes.get(sceneA).targets.indexOf(spriteA) !== -1, '老场景收回自己的 target');
    t.ok(scenes.get(sceneA).layerOrder.length > 0, '图层顺序也收回来了');

    step(runtime, 2);
    t.equal(ticks.get(spriteA.id), before, '老场景的线程停了');

    // 切回来
    vm.switchScene(sceneA);
    t.equal(scenes.currentId, sceneA, '切得回来');
    t.equal(scenes.get(sceneA).state, 'live', '主场景又在场了');
    t.ok(spriteA.renderer && spriteA.drawableID !== null, '回来重新建了 drawable');
    t.equal(runtime.getTargetForStage().sceneId, sceneA, '舞台缓存回到主场景');
    t.equal(scenes.previousId, sceneB, '「上一个场景」记着关卡二');

    // 重新开始本场景：不换场景，克隆体和线程照样清掉
    runtime._pushThread('a-hat', spriteA);
    const clone2 = spriteA.makeClone();
    runtime.addTarget(clone2);
    step(runtime, 1);
    t.equal(vm.restartScene(), true, '重新开始本场景');
    t.equal(runtime.targets.indexOf(clone2), -1, '克隆体清掉了');
    t.equal(scenes.currentId, sceneA, '还在本场景');
    t.equal(scenes.get(sceneA).state, 'live', '本场景仍然在场');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('跨场景角色恒算前台（落笔画在舞台那张上）', async t => {
    const {runtime, sceneB, spriteA} = await makeFixture();
    const pen = new Scratch3PenBlocks(runtime);
    runtime.ext_pen = pen;
    runtime.scenes.startScene(sceneB, {fireHats: false});
    t.equal(pen._isBackground(spriteA), false, '前台角色');
    t.equal(pen._isBackground({sceneId: '*'}), false, '跨场景角色是全局单例，恒算前台');
    // 后台场景各有一张画笔层，见 gandi_scene_view.js「每个场景一张画笔层」
    t.end();
});

test('积木切到一个正在后台跑的场景：语义仍然是「那个场景从头开始」（编辑器点它是换到前台，见 gandi_scene_view.js）', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteB, ticks} = await makeFixture();

    addCounter(spriteB, 'b');
    vm.startScene(sceneB, {fireHats: false});
    runtime._pushThread('b-hat', spriteB);
    step(runtime, 3);
    t.ok(ticks.get(spriteB.id) > 0, '前提：关卡二在后台跑着');

    scenes.switchTo(sceneB, {source: 'script'});
    t.equal(scenes.currentId, sceneB, '切过去了');
    t.equal(scenes.get(sceneA).state, 'dormant', '老场景休眠');
    t.equal(scenes.liveCount, 1, '只剩一个场景在场，和从别的状态切过来一模一样');
    const before = ticks.get(spriteB.id);
    step(runtime, 3);
    t.equal(ticks.get(spriteB.id), before, '原来那条后台线程停了（切换 = 那个场景从头开始）');
    t.ok(spriteB.renderer && spriteB.drawableID !== null, '新前台有 drawable');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('绿旗 = 从头开始整个作品：后台场景全部收回休眠', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA} = await makeFixture();

    scenes.entryId = sceneA;
    vm.startScene(sceneB, {fireHats: false});
    vm.showScene(sceneB);
    t.equal(scenes.liveCount, 2, '前提：两个场景同时在场，前台是关卡二');

    runtime.greenFlag();
    t.equal(scenes.currentId, sceneA, '绿旗回到入口场景');
    t.equal(scenes.get(sceneB).state, 'dormant', '别的场景收回休眠');
    t.equal(scenes.liveCount, 1, '只剩入口场景在场');
    t.ok(spriteA.renderer && spriteA.drawableID !== null, '入口场景有 drawable');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('并行之后 allOriginalTargets 仍然一个不多一个不少', async t => {
    const {vm, scenes, sceneA, sceneB, spriteA, spriteB} = await makeFixture();

    const all = () => new Set(scenes.allOriginalTargets().map(target => target.id));
    const expected = new Set([spriteA.id, spriteB.id,
        scenes.stageOfScene(scenes.get(sceneA)).id, scenes.stageOfScene(scenes.get(sceneB)).id]);

    t.same(all(), expected, '一个在场一个休眠时');
    vm.startScene(sceneB, {fireHats: false});
    t.same(all(), expected, '两个都在场时（从前这里假定恰好一个场景的 targets 是 null）');
    t.equal(scenes.allOriginalTargets().length, 4, '没有谁被数了两遍');

    vm.showScene(sceneB);
    t.same(all(), expected, '换过前台之后');
    vm.stopScene(sceneA);
    t.same(all(), expected, '主场景收回休眠之后');

    // 序列化也要认这个判据：两个场景同时在场时，各存各的 target
    vm.showScene(sceneB);
    const json = JSON.parse(vm.toJSON());
    const perScene = json.scenes.map(scene => (Array.isArray(scene.targets) ? scene.targets.length : null));
    t.equal(perScene.filter(count => count === null).length, 1, '恰有一个场景写成顶层 targets');
    t.ok(json.targets.length >= 2, '顶层至少有舞台和角色');
    json.scenes.forEach(scene => {
        if (Array.isArray(scene.targets)) t.ok(scene.targets.length >= 2, '另一个场景也存了自己那一批');
    });

    t.end();
});

/*
 * 下面这一组盯的是「暂停一个场景」真正生效：sequencer 跳过它的线程、它的时间不走、声音停掉，
 * 而别的场景、跨场景角色、前台画面一概不受影响。
 */

test('暂停后台场景：它停住，前台照涨；恢复后从原值接着走', async t => {
    const {vm, runtime, scenes, sceneB, spriteA, spriteB, ticks} = await makeFixture();

    addCounter(spriteA, 'a');
    addCounter(spriteB, 'b');
    vm.startScene(sceneB, {fireHats: false});
    runtime._pushThread('a-hat', spriteA);
    const threadB = runtime._pushThread('b-hat', spriteB);
    step(runtime, 3);
    t.ok(ticks.get(spriteB.id) > 0, '前提：后台场景在跑');

    t.equal(vm.pauseScene(sceneB), true, '暂停关卡二');
    const pausedA = ticks.get(spriteA.id);
    const pausedB = ticks.get(spriteB.id);
    step(runtime, 5);
    t.equal(ticks.get(spriteB.id), pausedB, '暂停的场景一格都不走');
    t.ok(ticks.get(spriteA.id) > pausedA, '前台场景照常涨');
    t.ok(runtime.threads.indexOf(threadB) !== -1, '线程还在（原地不动，不是被停掉）');

    t.equal(vm.resumeScene(sceneB), true, '继续');
    step(runtime, 3);
    const resumed = ticks.get(spriteB.id);
    t.ok(resumed > pausedB, '恢复后接着涨');
    t.ok(resumed <= pausedB + 4, '是从原值接着走，不是把暂停那几帧补跑了');
    t.ok(runtime.threads.indexOf(threadB) !== -1, '还是原来那条线程，没有从头重启');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('暂停期间不空转：整帧耗时没有异常增长', async t => {
    // 这一条专门守着 sequencer 里那个 continue 的位置：只要它挪到 numActiveThreads++ 之后，
    // while 条件里的 numActiveThreads > 0 就永远成立，每帧空转满 WORK_TIME（0.75 × 33ms）——
    // 暂停一个场景反而把 CPU 烧满。
    const {vm, runtime, sceneB, spriteB, ticks} = await makeFixture();

    addCounter(spriteB, 'b');
    vm.startScene(sceneB, {fireHats: false});
    runtime._pushThread('b-hat', spriteB);
    step(runtime, 2);
    vm.pauseScene(sceneB);
    t.equal(runtime.threads.length, 1, '前提：只有暂停场景那一条线程');

    const before = ticks.get(spriteB.id);
    const workTime = 0.75 * runtime.currentStepTime;
    const startedAt = Date.now();
    step(runtime, 10);
    const elapsed = Date.now() - startedAt;
    t.equal(ticks.get(spriteB.id), before, '这十帧一格都没走');
    t.ok(elapsed < 10 * workTime * 0.5,
        `十帧共 ${elapsed}ms，远小于空转的 10 × ${Math.round(workTime)}ms`);

    vm.resumeScene(sceneB);
    step(runtime, 2);
    t.ok(ticks.get(spriteB.id) > before, '恢复后照常跑');
    t.end();
});

/**
 * 「wait 1 秒」跑到一半把场景暂停，等的那段时间不该算数。
 * @param {object} t tap
 * @param {boolean} compiled 走编译器还是解释器
 * @param {boolean} [foreground] 暂停的是不是唯一在场的前台场景（liveCount 恒为 1 的那条路径）
 * @returns {Promise.<void>} 跑完
 */
const runWaitCase = async (t, compiled, foreground) => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB} = await makeFixture();
    const WAIT_MS = 120;
    const PAUSE_MS = 260;
    const scene = foreground ? sceneA : sceneB;
    const sprite = foreground ? spriteA : spriteB;

    sprite.createVariable('w-var', '完成了', '');
    addWaitScript(sprite, 'w', WAIT_MS / 1000, 'w-var');
    // 后台那一档要先让第二个场景进场；前台那一档故意保持 liveCount === 1，
    // 那条路径上执行期场景上下文是空操作，场景时钟不能跟着一起被短路掉
    if (!foreground) vm.startScene(sceneB, {fireHats: false});
    if (compiled) vm.setCompilerOptions({enabled: true});

    const thread = runtime._pushThread('w-hat', sprite);
    t.equal(Boolean(thread.isCompiled), compiled, compiled ? '这条线程是编译过的' : '这条线程走解释器');
    runtime._step();
    const startedAt = Date.now();
    const done = () => sprite.variables['w-var'].value === 'done';
    t.equal(done(), false, '前提：wait 还没到期');

    // 场景暂停期间帧循环照跑（暂停的是一个场景，不是整个作品），所以这里也要照跑
    vm.pauseScene(scene);
    const until = Date.now() + PAUSE_MS;
    while (Date.now() < until) {
        runtime._step();
        await settle(20);
    }
    vm.resumeScene(scene);
    t.ok(scenes.get(scene).pausedTotal >= PAUSE_MS * 0.5, '这一段暂停记进了场景的 pausedTotal');

    runtime._step();
    t.ok(Date.now() - startedAt > WAIT_MS, '前提：按墙上时间早就到期了');
    t.equal(done(), false, '按场景时间还差得远，wait 没有到期');

    await settle(WAIT_MS + 80);
    step(runtime, 3);
    t.equal(done(), true, '再等够剩下的时间才走完');

    if (compiled) vm.setCompilerOptions({enabled: false});
    runtime.threads.length = 0;
    runtime.threadMap.clear();
};

test('wait 在暂停期间不走表（解释器）', async t => {
    await runWaitCase(t, false);
    t.end();
});

test('wait 在暂停期间不走表（编译器：jsexecute 的 Timer 也读 currentMSecs）', async t => {
    // 编译产物的 wait 直接读 runtime.currentMSecs，而 src/compiler/* 本轮一行都不能改；
    // 覆盖它的办法是 sequencer 每步一条线程时把 currentMSecs 顶成这条线程的场景时钟。
    // 这个用例守住「两条路径给出同一个答案」。
    await runWaitCase(t, true);
    t.end();
});

test('wait 在暂停期间不走表（只有一个场景在场时也一样）', async t => {
    // liveCount === 1 是最常见的局面（单场景作品把自己暂停），而执行期场景上下文在这条路径上
    // 是纯空操作——场景时钟不能跟着一起被短路掉，否则暂停最普通的那个场景反而不生效。
    await runWaitCase(t, false, true);
    t.end();
});

test('warp 循环：暂停恢复后不会只跑一圈', async t => {
    const {vm, runtime, scenes, sceneB, spriteB, ticks} = await makeFixture();
    const TIMES = 20;

    addWarpLoop(spriteB, 'w', TIMES);
    vm.startScene(sceneB, {fireHats: false});

    // 先证明这个断言分得清：warpTimer 是旧的时，一帧只跑一圈
    const control = runtime._pushThread('w-hat', spriteB);
    control.peekStackFrame().warpMode = true;
    staleWarpTimer(control);
    runtime._step();
    t.equal(ticks.get(spriteB.id), 1, '旧的 warpTimer 一帧只跑一圈（这正是没清干净的症状）');
    runtime.threads.length = 0;
    runtime.threadMap.clear();
    ticks.clear();

    const thread = runtime._pushThread('w-hat', spriteB);
    thread.peekStackFrame().warpMode = true;
    staleWarpTimer(thread);
    vm.pauseScene(sceneB);
    runtime._step();
    t.equal(ticks.get(spriteB.id) || 0, 0, '暂停期间一圈都不跑');
    t.equal(thread.warpTimer, null, '跳过时也把 warpTimer 清了（平时是 stepThread 之后那一行清的）');

    vm.resumeScene(sceneB);
    runtime._step();
    t.equal(ticks.get(spriteB.id), TIMES, '恢复后第一帧就跑满整个 warp 循环');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    runtime.threads.length = 0;
    runtime.threadMap.clear();
    t.end();
});

test('跨场景角色不受任何场景暂停的影响', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB, ticks} = await makeFixture();

    await vm.duplicateSprite(spriteA.id);
    await settle();
    const keeper = originals(vm).find(target => !target.isStage && target !== spriteA &&
        target.sceneId === sceneA);
    vm.setSpriteScenes(keeper.id, '*');
    t.equal(keeper.sceneId, '*', '前提：这是个跨场景角色');

    addCounter(spriteA, 'a');
    addCounter(spriteB, 'b');
    addCounter(keeper, 'k');
    vm.startScene(sceneB, {fireHats: false});
    runtime._pushThread('a-hat', spriteA);
    runtime._pushThread('b-hat', spriteB);
    runtime._pushThread('k-hat', keeper);
    step(runtime, 3);
    t.ok(ticks.get(keeper.id) > 0, '前提：跨场景角色在跑');

    // 两个场景全暂停，只剩跨场景角色该跑
    vm.pauseScene(sceneA);
    vm.pauseScene(sceneB);
    t.equal(scenes.isThreadPaused({target: keeper}), false, '它是全局单例，永远不暂停');
    const frozenA = ticks.get(spriteA.id);
    const frozenB = ticks.get(spriteB.id);
    const keeperBefore = ticks.get(keeper.id);
    step(runtime, 5);
    t.equal(ticks.get(spriteA.id), frozenA, '主场景停住了');
    t.equal(ticks.get(spriteB.id), frozenB, '关卡二也停住了');
    t.ok(ticks.get(keeper.id) > keeperBefore, '跨场景角色照跑');

    // 时间也一样：它按作品时钟走，不扣任何场景的暂停时长
    t.equal(scenes.pausedTotalOf({target: keeper}), 0, '跨场景角色的时钟不扣暂停');

    vm.resumeScene(sceneA);
    vm.resumeScene(sceneB);
    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    runtime.threads.length = 0;
    runtime.threadMap.clear();
    t.end();
});

test('暂停前台场景：画面还在，脚本停住，监视器冻在最后一个值', async t => {
    const {vm, runtime, scenes, sceneA, spriteA, ticks} = await makeFixture();

    addCounter(spriteA, 'a');
    runtime._pushThread('a-hat', spriteA);
    step(runtime, 3);
    const drawable = spriteA.drawableID;
    t.ok(ticks.get(spriteA.id) > 0, '前提：前台在跑');

    let monitorRuns = 0;
    const realRunAllMonitored = runtime.monitorBlocks.runAllMonitored;
    runtime.monitorBlocks.runAllMonitored = function (...args) {
        monitorRuns++;
        return realRunAllMonitored.apply(this, args);
    };
    try {
        t.equal(vm.pauseScene(sceneA), true, '暂停前台场景');
        t.equal(scenes.isForegroundPaused(), true, '前台在暂停中');
        const frozen = ticks.get(spriteA.id);
        monitorRuns = 0;
        step(runtime, 4);
        t.equal(ticks.get(spriteA.id), frozen, '脚本停住');
        t.equal(monitorRuns, 0, '监视器不再求值（最后那个值留在屏幕上）');

        // 暂停是「冻住」不是「停止」：drawable 还在，画面照旧
        t.equal(spriteA.drawableID, drawable, 'drawable 没被销毁，画面还在');
        t.equal(spriteA.renderer, runtime.renderer, '还挂在渲染器上');
        t.ok(runtime.renderer.live.has(drawable), '渲染器里那个 drawable 也还活着');

        vm.resumeScene(sceneA);
        t.equal(scenes.isForegroundPaused(), false, '恢复了');
        monitorRuns = 0;
        step(runtime, 2);
        t.ok(monitorRuns > 0, '监视器又开始求值');
        t.ok(ticks.get(spriteA.id) > frozen, '脚本又跑起来了');
    } finally {
        runtime.monitorBlocks.runAllMonitored = realRunAllMonitored;
    }

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('暂停 = 静音：逐 target 停声，恢复不续播', async t => {
    const {vm, runtime, scenes, sceneB, spriteA, spriteB} = await makeFixture();

    const stopped = [];
    runtime.ext_scratch3_sound = {
        _stopAllSoundsForTarget: target => stopped.push(target.id)
    };
    vm.startScene(sceneB, {fireHats: false});

    vm.pauseScene(sceneB);
    t.ok(stopped.indexOf(spriteB.id) !== -1, '暂停的场景逐个角色停声');
    t.equal(stopped.indexOf(spriteA.id), -1, '别的场景的声音一点不动');

    // 恢复不续播：除了「不去重新播」以外没有别的事要做，这里断言的是没人偷偷补播
    stopped.length = 0;
    vm.resumeScene(sceneB);
    t.same(stopped, [], '恢复不碰声音（也就不会续播）');

    // 停止场景走的是同一条静音路径
    stopped.length = 0;
    vm.stopScene(sceneB);
    t.ok(stopped.indexOf(spriteB.id) !== -1, '停止场景也静音');

    delete runtime.ext_scratch3_sound;
    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    t.end();
});

test('红旗与绿旗把暂停状态清干净（不然按下去什么都不动，还看不出为什么）', async t => {
    const {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB, ticks} = await makeFixture();

    addCounter(spriteA, 'a');
    addCounter(spriteB, 'b');
    scenes.entryId = sceneA;

    // 红旗：一条线程都不剩了，谁也不该还挂着「已暂停」
    vm.startScene(sceneB, {fireHats: false});
    vm.pauseScene(sceneA);
    vm.pauseScene(sceneB);
    t.ok(scenes.pausedSceneIds().size === 2, '前提：两个场景都暂停着');
    runtime.stopAll();
    t.equal(scenes.pausedSceneIds(), null, '红旗之后一个暂停都不剩');
    t.equal(scenes.get(sceneA).pausedTotal, 0, 'pausedTotal 也清了（没有在飞的 wait 需要它）');

    // 绿旗：暂停着的前台场景要能被绿旗救回来
    vm.pauseScene(sceneA);
    t.equal(scenes.get(sceneA).paused, true, '前提：前台暂停着');
    runtime.greenFlag();
    t.equal(scenes.get(sceneA).paused, false, '绿旗把前台的暂停清了');
    t.equal(scenes.isForegroundPaused(), false, '监视器也跟着恢复求值');

    runtime._pushThread('a-hat', spriteA);
    const before = ticks.get(spriteA.id) || 0;
    step(runtime, 3);
    t.ok((ticks.get(spriteA.id) || 0) > before, '绿旗之后脚本真的跑起来了');

    t.same(scenes._auditSceneIds(), [], 'sceneId 都对得上');
    runtime.threads.length = 0;
    runtime.threadMap.clear();
    t.end();
});
