const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const MonitorRecord = require('../../src/engine/monitor-record');
const Variable = require('../../src/engine/variable');

/*
 * 卸载与懒加载。这一整个文件盯的都是同一件事：**卸载不能丢用户的内容**。
 *
 * 卸载一个场景以后它的 target 就没了，而「作品里有什么」的每一次扫描
 * （保存、广播回收、扩展集合、资源清单）走的都是 allOriginalTargets()，
 * 那批 target 一个都不在里面。所以每一条都要单独有用例守住。
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const targetOfJson = (json, name) => json.targets.find(target => target.name === name);
const originals = vm => vm.runtime.scenes.allOriginalTargets();

/**
 * 把作品里所有资源钉进 storage 的本地缓存。新建场景与重载场景走的都是「没有 zip」那条路，
 * 字节由 storage.load 取；不钉住就会去问网络，测试不能碰网络。
 * @param {object} vm vm
 */
const pinAssets = vm => {
    const helper = vm.runtime.storage.builtinHelper;
    originals(vm).forEach(target => {
        target.sprite.costumes.concat(target.sprite.sounds).forEach(item => {
            const asset = item.asset;
            if (asset && asset.data) helper._store(asset.assetType, asset.dataFormat, asset.data, asset.assetId);
        });
    });
};

const emptyStageJSON = vm => Object.assign(
    {},
    JSON.parse(vm.toJSON()).targets.find(target => target.isStage),
    {variables: {}, lists: {}, broadcasts: {}}
);

/**
 * 一个「每帧走一格」的计数器脚本，绿旗启动。
 * @param {object} target target
 * @param {string} prefix 积木 id 前缀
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
};

/**
 * 给一个 target 挂一个光杆积木。
 * @param {object} target target
 * @param {string} id 积木 id
 * @param {string} opcode opcode
 * @param {object} [fields] 字段
 */
const addBlock = (target, id, opcode, fields) => {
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
 * 两个场景：入口/前台的「主场景」与休眠的「关卡二」，各有一个角色。
 * @returns {Promise.<object>} vm 与几个 id
 */
const makeFixture = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    await settle();
    pinAssets(vm);

    const runtime = vm.runtime;
    const scenes = runtime.scenes;
    const sceneA = scenes.currentId;
    const sceneB = await vm.addScene('关卡二', emptyStageJSON(vm));
    await settle();

    const spriteA = originals(vm).find(target => !target.isStage && target.sceneId === sceneA);
    await vm.copySpriteToScene(spriteA.id, sceneB);
    await settle();
    pinAssets(vm);

    const spriteB = scenes.get(sceneB).targets.find(target => !target.isStage);
    const stageB = scenes.get(sceneB).targets.find(target => target.isStage);

    // 场景 hat 由扩展注册，测试里手工登记一个同名的
    const hats = runtime._hats;
    const primitives = runtime._primitives;
    hats.gandiScene_whenSceneStarts = {restartExistingThreads: true, edgeActivated: false};
    primitives.gandiScene_whenSceneStarts = () => true;
    primitives.gandiSceneTest_tick = () => {
        runtime.requestRedraw();
    };

    return {vm, runtime, scenes, sceneA, sceneB, spriteA, spriteB, stageB};
};

test('卸载一个休眠场景：target 释放、扫描不到、sceneId 自检干净', async t => {
    const {vm, scenes, sceneB, spriteB, stageB} = await makeFixture();
    const record = scenes.get(sceneB);
    const targetsBefore = record.targets.slice();

    t.equal(vm.unloadScene(sceneB), true, '卸载成功');
    t.equal(record.state, 'unloaded', 'state 变成 unloaded');
    t.same(record.targets, [], 'targets 是空数组而不是 null（null 是「在场上」的哨兵）');
    t.equal(typeof record.json, 'string', '快照是字符串，不是 parsed object');

    targetsBefore.forEach(target => {
        t.equal(target.sprite.clones.length, 0, `${target.getName()} 已经 dispose`);
    });
    t.equal(originals(vm).indexOf(spriteB), -1, 'allOriginalTargets 里没有它的角色了');
    t.equal(originals(vm).indexOf(stageB), -1, 'allOriginalTargets 里没有它的舞台了');
    t.same(scenes._auditSceneIds(), [], 'sceneId 自检干净');

    t.equal(scenes.isSceneLoaded(sceneB), false, 'isSceneLoaded 认得出卸载态');
    t.equal(scenes.isSceneReady(sceneB), false, 'isSceneReady 不能因为回落而误报别人的状态');
    t.equal(vm.getScenes().find(s => s.id === sceneB).spriteCount, 1, '面板照旧看得到角色数');
    t.equal(vm.getSceneStates().find(s => s.id === sceneB).state, 'unloaded', '状态表报 unloaded');
    t.end();
});

test('存盘 → 回读 → 再存盘：卸载过的场景一字不差', async t => {
    const {vm, sceneB, spriteB} = await makeFixture();

    /*
     * 造一个只有这个场景在用的监视器：不随快照存下来的话，保存时 sceneOfTarget 对卸载的场景
     * 返回 null，它就会被挪到入口场景名下。
     * 用变量监视器而不是角色专属的（x 坐标那种）：后者的 id 由 targetId 推出来，
     * 而整份作品重新装载本来就会换掉所有 target id，那跟卸载没关系。
     */
    const monitorVarId = 'unload-monitor-var';
    spriteB.variables[monitorVarId] =
        new Variable(monitorVarId, '血量', Variable.SCALAR_TYPE, false, spriteB.id);
    vm.runtime.requestAddMonitor(MonitorRecord({
        id: monitorVarId,
        targetId: spriteB.id,
        spriteName: spriteB.getName(),
        opcode: 'data_variable',
        params: {VARIABLE: '血量'},
        value: 0,
        mode: 'default',
        x: 0,
        y: 0,
        visible: true
    }));

    const before = JSON.parse(vm.toJSON());
    const beforeScene = before.scenes.find(s => s.id === sceneB);
    t.ok(beforeScene && beforeScene.targets.length === 2, '卸载前这个场景有两个 target');
    t.equal(beforeScene.monitors.length, 1, '监视器写在这个场景名下');
    const beforeFiles = vm.serializeAssets().map(desc => desc.fileName);

    vm.unloadScene(sceneB);

    const after = JSON.parse(vm.toJSON());
    t.same(after.scenes.find(s => s.id === sceneB), beforeScene, '卸载后写出去的是同一份 JSON');
    t.same(after.monitors, before.monitors, '这个场景的监视器没有被挪到入口场景');
    const afterFiles = vm.serializeAssets().map(desc => desc.fileName);
    beforeFiles.forEach(name => {
        t.ok(afterFiles.indexOf(name) !== -1, `资源清单里还有 ${name}`);
    });

    // 回读：换一个 VM 从存出来的 JSON 装回去，再存一次
    const vm2 = makeTestVM();
    vm.assets.forEach(asset => {
        if (asset && asset.data) {
            vm2.runtime.storage.builtinHelper._store(asset.assetType, asset.dataFormat, asset.data, asset.assetId);
        }
    });
    await vm2.loadProject(JSON.stringify(after));
    await settle();
    const again = JSON.parse(vm2.toJSON());
    t.same(again.scenes.find(s => s.id === sceneB), beforeScene, '回读再存盘还是同一份');
    t.equal(vm2.runtime.scenes.get(sceneB).targets.length, 2, '回读之后那个场景的 target 都在');
    t.end();
});

test('重载：id、积木、造型、变量、监视器都回来了', async t => {
    const {vm, scenes, sceneB, spriteB, stageB} = await makeFixture();

    const varId = 'unload-local-var';
    spriteB.variables[varId] = new Variable(varId, '关卡进度', Variable.SCALAR_TYPE, false, spriteB.id);
    spriteB.variables[varId].value = '42';
    addBlock(spriteB, 'unload-extra-block', 'motion_movesteps');

    // id 由 targetId 推出来：卸载重载还原了 target id，这个 id 才会稳定
    const monitorId = `${spriteB.id}_xposition`;
    vm.runtime.requestAddMonitor(MonitorRecord({
        id: monitorId,
        targetId: spriteB.id,
        spriteName: spriteB.getName(),
        opcode: 'motion_xposition',
        params: {},
        value: 0,
        mode: 'default',
        x: 0,
        y: 0,
        visible: true
    }));

    const spriteIdBefore = spriteB.id;
    const stageIdBefore = stageB.id;
    const blockCountBefore = Object.keys(spriteB.blocks._blocks).length;
    const costumeCountBefore = spriteB.sprite.costumes.length;
    const soundCountBefore = spriteB.sprite.sounds.length;

    vm.unloadScene(sceneB);
    t.equal(vm.runtime.getMonitorState().has(monitorId), false, '卸载时监视器从运行时摘掉了');

    await vm.loadScene(sceneB);

    const record = scenes.get(sceneB);
    t.equal(record.state, 'dormant', '装回来是休眠态');
    t.equal(record.targets.length, 2, 'target 都回来了');
    const stageAfter = record.targets.find(target => target.isStage);
    const spriteAfter = record.targets.find(target => !target.isStage);
    t.equal(spriteAfter.id, spriteIdBefore, '角色 id 与卸载前相同');
    t.equal(stageAfter.id, stageIdBefore, '舞台 id 与卸载前相同');
    t.equal(Object.keys(spriteAfter.blocks._blocks).length, blockCountBefore, '积木数一致');
    t.equal(spriteAfter.sprite.costumes.length, costumeCountBefore, '造型数一致');
    t.equal(spriteAfter.sprite.sounds.length, soundCountBefore, '声音数一致');
    t.equal(spriteAfter.variables[varId].value, '42', '角色变量的值回来了');
    t.equal(spriteAfter.sceneId, sceneB, 'sceneId 标回来了');
    t.same(scenes._auditSceneIds(), [], 'sceneId 自检干净');

    const monitor = vm.runtime.getMonitorState().get(monitorId);
    t.ok(monitor, '监视器回来了');
    t.equal(monitor.get('targetId'), spriteIdBefore, '监视器还挂在原来那个角色上，没有被挪到别的场景');
    t.equal(scenes.isSceneLoaded(sceneB), true, 'isSceneLoaded 变成 true');
    t.end();
});

test('改全局变量的名字，卸载场景快照里的 sensing_of 一起跟着改', async t => {
    /*
     * `sensing_of` 是**按名字**引用变量的（fields.PROPERTY 存的是名字，不是 id），
     * 而 Target.renameVariable 只扫得到 allOriginalTargets()。卸载的场景一个 target 都没有，
     * 漏掉它，卸载 → 改名 → 装回来，那些积木就指着一个不存在的变量名。
     */
    const {vm, runtime, scenes, sceneB, spriteB} = await makeFixture();

    const stage = runtime.getTargetForStage();
    const varId = 'sensing-of-global';
    stage.variables[varId] = new Variable(varId, '得分', Variable.SCALAR_TYPE, false, stage.id);

    // 「舞台 的 [得分]」：菜单是 shadow，block 与 shadow 是同一块（未插别的积木）
    spriteB.blocks.createBlock({
        id: 'so-menu',
        opcode: 'sensing_of_object_menu',
        inputs: {},
        fields: {OBJECT: {name: 'OBJECT', value: '_stage_'}},
        next: null,
        parent: 'so-block',
        shadow: true,
        topLevel: false
    });
    spriteB.blocks.createBlock({
        id: 'so-block',
        opcode: 'sensing_of',
        inputs: {OBJECT: {name: 'OBJECT', block: 'so-menu', shadow: 'so-menu'}},
        fields: {PROPERTY: {name: 'PROPERTY', value: '得分'}},
        next: null,
        parent: null,
        shadow: false,
        topLevel: true
    });
    spriteB.blocks.resetCache();

    // 先验一遍休眠场景那条老路还在（这一条 W1 就有了，别一起改坏）
    stage.renameVariable(varId, '分数');
    t.equal(spriteB.blocks.getBlock('so-block').fields.PROPERTY.value, '分数', '休眠场景的积木照旧改得到');

    vm.unloadScene(sceneB);
    t.equal(scenes.get(sceneB).state, 'unloaded', '场景卸掉了');
    t.match(scenes.get(sceneB).json, /"分数"/, '快照里存着改名后的那个名字');

    stage.renameVariable(varId, '总分');

    await vm.loadScene(sceneB);
    const spriteAfter = scenes.get(sceneB).targets.find(target => !target.isStage);
    t.equal(spriteAfter.blocks.getBlock('so-block').fields.PROPERTY.value, '总分',
        '卸载期间改的名字，装回来的积木上也是新的');
    t.equal(spriteAfter.blocks.getBlock('so-menu').fields.OBJECT.value, '_stage_', '菜单那一格没被动过');
    t.end();
});

test('sensing_of 改名只动该动的：别的名字、别的角色、被别的积木顶掉的槽都不碰', async t => {
    const {vm, runtime, scenes, sceneB, spriteB} = await makeFixture();

    const stage = runtime.getTargetForStage();
    const varId = 'sensing-of-global-2';
    stage.variables[varId] = new Variable(varId, '得分', Variable.SCALAR_TYPE, false, stage.id);

    const addSensingOf = (id, objectValue, property, obscured) => {
        spriteB.blocks.createBlock({
            id: `${id}-menu`,
            opcode: 'sensing_of_object_menu',
            inputs: {},
            fields: {OBJECT: {name: 'OBJECT', value: objectValue}},
            next: null,
            parent: id,
            shadow: true,
            topLevel: false
        });
        if (obscured) {
            // 槽里插了别的积木：活着那条按 block !== shadow 跳过，快照那条按 inputs[0] !== 1 跳过
            spriteB.blocks.createBlock({
                id: `${id}-obscure`,
                opcode: 'motion_xposition',
                inputs: {},
                fields: {},
                next: null,
                parent: id,
                shadow: false,
                topLevel: false
            });
        }
        spriteB.blocks.createBlock({
            id,
            opcode: 'sensing_of',
            inputs: {OBJECT: {
                name: 'OBJECT',
                block: obscured ? `${id}-obscure` : `${id}-menu`,
                shadow: `${id}-menu`
            }},
            fields: {PROPERTY: {name: 'PROPERTY', value: property}},
            next: null,
            parent: null,
            shadow: false,
            topLevel: true
        });
    };
    addSensingOf('hit', '_stage_', '得分', false);
    addSensingOf('other-name', '_stage_', '血量', false);
    addSensingOf('other-object', spriteB.getName(), '得分', false);
    addSensingOf('obscured', '_stage_', '得分', true);
    spriteB.blocks.resetCache();

    vm.unloadScene(sceneB);
    stage.renameVariable(varId, '总分');
    await vm.loadScene(sceneB);

    const blocks = scenes.get(sceneB).targets.find(target => !target.isStage).blocks;
    t.equal(blocks.getBlock('hit').fields.PROPERTY.value, '总分', '该改的改了');
    t.equal(blocks.getBlock('other-name').fields.PROPERTY.value, '血量', '别的变量名不碰');
    t.equal(blocks.getBlock('other-object').fields.PROPERTY.value, '得分', '别的角色那一块不碰');
    t.equal(blocks.getBlock('obscured').fields.PROPERTY.value, '得分', '槽里插了积木的不碰');
    t.end();
});

test('只被卸载场景使用的广播不会被工作区更新回收掉', async t => {
    const {vm, runtime, scenes, sceneB, spriteB} = await makeFixture();

    const stage = runtime.getTargetForStage();
    const messageId = 'unload-only-broadcast';
    stage.variables[messageId] =
        new Variable(messageId, '关卡二专用', Variable.BROADCAST_MESSAGE_TYPE, false, stage.id);
    scenes.syncStageVariables();
    addBlock(spriteB, 'unload-broadcast-block', 'event_whenbroadcastreceived',
        {BROADCAST_OPTION: {name: 'BROADCAST_OPTION', id: messageId, value: '关卡二专用', variableType: 'broadcast_msg'}});

    vm.unloadScene(sceneB);
    t.ok(scenes.unloadedBroadcastIds().has(messageId), '影子索引记住了这条广播');

    vm.emitWorkspaceUpdate();
    t.ok(runtime.getTargetForStage().variables[messageId], '广播回收没有把它当垃圾删掉');

    // 对照：谁都不用的广播照旧该被回收
    const orphanId = 'unload-orphan-broadcast';
    stage.variables[orphanId] = new Variable(orphanId, '没人用', Variable.BROADCAST_MESSAGE_TYPE, false, stage.id);
    vm.emitWorkspaceUpdate();
    t.notOk(runtime.getTargetForStage().variables[orphanId], '没人用的广播照旧被回收');
    t.end();
});

test('只被卸载场景使用的自定义扩展仍然写进 extensions / wildExtensions', async t => {
    const {vm, runtime, sceneB, spriteB} = await makeFixture();

    runtime.gandi.wildExtensions.unloadTestExt = {id: 'unloadTestExt', url: 'https://example.invalid/ext.js'};
    addBlock(spriteB, 'unload-ext-block', 'unloadTestExt_doThing');

    vm.unloadScene(sceneB);
    const json = JSON.parse(vm.toJSON());
    t.ok(json.extensions.indexOf('unloadTestExt') !== -1, 'extensions 里还有它');
    t.ok(json.gandi && json.gandi.wildExtensions && json.gandi.wildExtensions.unloadTestExt,
        'wildExtensions 里还写着它的 URL');
    t.end();
});

test('前台场景与入口场景不能卸载', async t => {
    const {vm, scenes, sceneA, sceneB} = await makeFixture();

    t.throws(() => vm.unloadScene(sceneA), /前台/, '前台场景抛错');

    // 切到关卡二，主场景就只是入口了
    vm.switchScene(sceneB);
    await settle();
    t.equal(scenes.currentId, sceneB, '切过去了');
    t.throws(() => vm.unloadScene(sceneA), /入口/, '入口场景抛错');
    t.throws(() => vm.unloadScene(sceneB), /前台/, '新的前台场景也抛错');
    t.end();
});

test('卸载一个正在后台跑的场景：先把它停下来', async t => {
    const {vm, runtime, scenes, sceneB, spriteB} = await makeFixture();

    addCounter(spriteB, 'b');
    vm.startScene(sceneB);
    runtime.startHats('event_whenflagclicked', null, null, null, sceneB);
    runtime._step();
    t.equal(scenes.get(sceneB).state, 'live', '关卡二在后台跑着');
    t.ok(vm.getSceneStates().find(s => s.id === sceneB).threadCount > 0, '它有线程');

    t.equal(vm.unloadScene(sceneB), true, '卸载成功');
    t.equal(scenes.get(sceneB).state, 'unloaded', '变成卸载态');
    t.equal(vm.getSceneStates().find(s => s.id === sceneB).threadCount, 0,
        '线程数立刻归零（已完成的线程要等下一帧才摘掉，states 得自己滤掉）');
    t.equal(scenes.pausedClock, false, '没有留下一个永远为真的 pausedClock');
    t.end();
});

test('切换到一个没装载的场景：自动装回来再切过去，「当场景开始」照发', async t => {
    const {vm, runtime, scenes, sceneB, spriteB} = await makeFixture();

    addBlock(spriteB, 'b-start-hat', 'gandiScene_whenSceneStarts');
    vm.unloadScene(sceneB);

    t.equal(scenes.requestSwitch(sceneB), true, '接受了切换请求');
    runtime._step();
    t.not(scenes.currentId, sceneB, '还没装完就不切——切过去会得到一个没有舞台的空场景');

    for (let i = 0; i < 40 && scenes.currentId !== sceneB; i++) {
        await settle(5);
        runtime._step();
    }
    t.equal(scenes.currentId, sceneB, '装完之后切过去了');
    t.equal(scenes.get(sceneB).state, 'live', '它在场上');
    t.ok(runtime.targets.some(target => target.sceneId === sceneB && target.isStage), '舞台真的装进来了');
    t.ok(runtime.threads.some(thread => thread.topBlock === 'b-start-hat'), '「当场景开始」发出去了');
    t.end();
});

test('unloadIdleScenes 不碰前台、入口和在场的场景', async t => {
    const {vm, scenes, sceneA, sceneB} = await makeFixture();

    const sceneC = await vm.addScene('关卡三', emptyStageJSON(vm));
    await settle();
    pinAssets(vm);
    const sceneD = await vm.addScene('关卡四', emptyStageJSON(vm));
    await settle();
    pinAssets(vm);

    vm.startScene(sceneC);
    t.equal(scenes.get(sceneC).state, 'live', '关卡三在后台跑着');

    t.equal(vm.unloadIdleScenes(), 2, '只卸掉了两个闲着的休眠场景');
    t.equal(scenes.get(sceneA).state, 'live', '入口兼前台没被碰');
    t.equal(scenes.get(sceneB).state, 'unloaded', '闲着的休眠场景被卸了');
    t.equal(scenes.get(sceneD).state, 'unloaded', '另一个也被卸了');
    t.equal(scenes.get(sceneC).state, 'live', '在场的场景没被碰');
    t.end();
});

/**
 * 只记账皮肤的假渲染器。**destroySkin 对不认识的 id 要抛**——真渲染器就是这么干的
 * （this._allSkins[skinId].dispose()），不模拟这一点就测不出「skinId 为 null 的造型」那个守卫。
 * @returns {object} 假渲染器，skins 是还活着的皮肤 id
 */
const makeSkinRenderer = () => {
    let next = 1;
    const skins = new Set();
    const impl = {
        skins,
        createSkin: () => {
            const id = next++;
            skins.add(id);
            return id;
        },
        destroySkin: id => {
            if (!skins.has(id)) throw new TypeError(`no such skin: ${id}`);
            skins.delete(id);
        },
        createDrawable: () => next++,
        getFencedPositionOfDrawable: (id, position) => position,
        getCurrentSkinSize: () => [0, 0],
        draw: () => undefined
    };
    return new Proxy(impl, {get: (target, key) => (key in target ? target[key] : () => undefined)});
};

test('卸载真的把皮肤和解码后的音频放掉了', async t => {
    const {vm, runtime, sceneB, spriteB, stageB} = await makeFixture();

    const renderer = makeSkinRenderer();
    runtime.renderer = renderer;
    // 无头环境里 loadCostume 建不出真皮肤，手工发一批，模拟「这个场景已经占着显存」
    [stageB, spriteB].forEach(target => {
        target.sprite.costumes.forEach(costume => {
            costume.skinId = renderer.createSkin();
        });
    });
    /*
     * 再混一个「还没装载完」的造型（skinId 是 null）。Sprite.dispose 从前不加守卫，
     * destroySkin(null) 抛在 forEach 里会**中断整个循环**，这个角色后面所有造型的纹理就都泄漏了。
     */
    const placeholder = Object.assign({}, spriteB.sprite.costumes[0], {name: '还没装好', skinId: null});
    spriteB.sprite.costumes.unshift(placeholder);

    let banksDisposed = 0;
    [stageB, spriteB].forEach(target => {
        target.sprite.soundBank = {dispose: () => {
            banksDisposed++;
        }};
    });

    t.ok(renderer.skins.size >= 3, '卸载前占着好几张皮肤');
    vm.unloadScene(sceneB);
    t.equal(renderer.skins.size, 0, '皮肤一张不剩（skinId 为 null 的那个没有中断循环）');
    t.equal(banksDisposed, 2, '两个 soundBank 都放掉了，解码后的音频跟着走');
    t.end();
});

test('卸载不会丢掉这个场景自己那些私有变量，也不会让别的编辑动作把它写坏', async t => {
    const {vm, runtime, scenes, sceneA, sceneB} = await makeFixture();

    // 关卡二自己的私有变量：新模型里它只存在于关卡二的舞台表里
    vm.switchScene(sceneB);
    const varId = 'unload-scene-var';
    const stageB = runtime.getTargetForStage();
    stageB.createVariable(varId, '关卡分', Variable.SCALAR_TYPE);
    t.equal(vm.setVariableScope(varId, 'scene'), true, '标成「仅本场景」');
    stageB.variables[varId].value = 'B 的分数';
    vm.switchScene(sceneA);
    const stageA = runtime.getTargetForStage();
    t.notOk(Object.keys(stageA.variables).includes(varId), '主场景看不见它');

    vm.unloadScene(sceneB);
    const json = JSON.parse(vm.toJSON());
    t.ok(json.gandi.sceneVars.ids.includes(varId), '卸载之后它仍然算场景变量');
    t.same(json.scenes.find(scene => scene.id === sceneB).targets[0].variables,
        {[varId]: ['关卡分', 'B 的分数']},
        '卸载态的值从快照那一刻记下的那一份里写出去 —— 漏了这一步下次存盘它就没了');
    t.notOk(varId in targetOfJson(json, 'Stage').variables, '也没有漏进入口舞台');

    // 装回来，值要还在
    await vm.loadScene(sceneB);
    const stageBack = scenes.get(sceneB).targets.find(target => target.isStage);
    t.equal(stageBack.variables[varId].value, 'B 的分数', '重载之后值回来了');
    t.notOk(Object.keys(runtime.getTargetForStage().variables).includes(varId),
        '主场景仍然看不见它');
    t.equal(scenes.getVariableScope(varId), 'scene', '还是场景变量');
    t.equal(sceneA, scenes.currentId, '前台没变');
    t.end();
});

test('卸载态的场景挡住会把内容写丢的编辑动作', async t => {
    const {vm, scenes, sceneA, sceneB, spriteA} = await makeFixture();

    vm.unloadScene(sceneB);
    t.throws(() => vm.setEntryScene(sceneB), /入口/, '不能设成入口场景（顶层 targets 在快照里没有）');
    await t.rejects(vm.duplicateScene(sceneB), /加载/, '不能复制（会得到一个没有舞台的场景）');
    await t.rejects(vm.copySpriteToScene(spriteA.id, sceneB), /加载/, '不能把角色复制进去');
    t.throws(() => vm.moveSpriteToScene(spriteA.id, sceneB), /加载/, '不能把角色搬进去');
    t.equal(scenes.get(sceneA).state, 'live', '主场景没受影响');
    t.equal(scenes.get(sceneB).state, 'unloaded', '关卡二还是卸载态');
    t.end();
});

test('切换排着队的时候被卸载：等它装回来，不切进一个空场景', async t => {
    const {vm, runtime, scenes, sceneA, sceneB} = await makeFixture();

    t.equal(scenes.requestSwitch(sceneB), true, '先排一次切换');
    // 排好队之后才卸载：走的不是 requestSwitch 里那条「目标已经是卸载态」的路
    vm.unloadScene(sceneB);
    runtime._step();
    t.equal(scenes.currentId, sceneA, '还没装回来就不切');

    for (let i = 0; i < 40 && scenes.currentId !== sceneB; i++) {
        await settle(5);
        runtime._step();
    }
    t.equal(scenes.currentId, sceneB, '装回来之后照常切过去');
    t.ok(runtime.targets.some(target => target.sceneId === sceneB && target.isStage), '舞台真的在场上');
    t.end();
});
