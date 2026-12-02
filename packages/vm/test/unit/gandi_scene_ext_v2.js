const test = require('tap').test;
const path = require('path');
const formatMessage = require('format-message');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const BlockUtility = require('../../src/engine/block-utility');
const GandiSceneBlocks = require('../../src/extensions/gandi_scene');

/*
 * 场景扩展 v2：进程管理、带参数的 hat、C 形积木、可变参数积木。
 *
 * 这里盯三类东西：
 * 1. 元数据（积木数、分组、双语、菜单永不为空、只在舞台出现的那几块）；
 * 2. 带参数的 hat 走完 startHatsWithParams → thread.hatParam → 椭圆的全程，
 *    **解释器与编译器两条路都验**（irgen 那条 if 是两者唯一的分叉点）；
 * 3. 进程 / 内存动词真的改变了 runtime.scenes.states() 里的状态。
 *
 * runtime._step() 需要渲染器才会走到 renderer.draw()，node 里没有 document；
 * 装一个「隐藏的文档」把那条分支挡掉。
 */
if (typeof global.document === 'undefined') global.document = {hidden: true};

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

const settle = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const originals = vm => vm.runtime.scenes.allOriginalTargets();

// 新建 / 重载场景走的是没有 zip 的装载路径，会问 storage 要资源；测试不能碰网络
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
 * 只记账的渲染器：这里不关心画面，只要 attachToStage / detachFromStage 有地方落。
 * @returns {object} 假渲染器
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
 * 「hat → 把椭圆里的参数存进一个变量」。
 *
 * 椭圆（`ccw_hat_parameter`）在解释器里是 scratch3_procedures 的原语、在编译器里
 * 被 irgen 直接翻成读 `thread.hatParam`，所以这一条脚本同时验了两条路径。
 *
 * @param {object} target 角色
 * @param {string} prefix 积木 id 前缀
 * @param {string} hatOpcode hat 的 opcode
 * @param {?object} hatInputs hat 自己的 input（比如消息名）
 * @param {string} paramKey 椭圆上的字，也就是 hatParam 的键
 * @param {string} varId 存结果的变量
 */
const addHatParamScript = (target, prefix, hatOpcode, hatInputs, paramKey, varId) => {
    const blocks = target.blocks;
    blocks.createBlock({
        id: `${prefix}-param`,
        opcode: 'ccw_hat_parameter',
        inputs: {},
        fields: {VALUE: {name: 'VALUE', value: paramKey}},
        next: null,
        parent: `${prefix}-set`,
        shadow: false,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-set`,
        opcode: 'data_setvariableto',
        inputs: {VALUE: {name: 'VALUE', block: `${prefix}-param`, shadow: null}},
        fields: {VARIABLE: {name: target.variables[varId].name, id: varId, variableType: ''}},
        next: null,
        parent: `${prefix}-hat`,
        shadow: false,
        topLevel: false
    });
    blocks.createBlock({
        id: `${prefix}-hat`,
        opcode: hatOpcode,
        inputs: hatInputs || {},
        fields: {},
        next: `${prefix}-set`,
        parent: null,
        shadow: false,
        topLevel: true
    });
    blocks.resetCache();
};

/**
 * 给一块积木造一个文本 shadow 输入。
 * @param {object} target 角色
 * @param {string} id shadow 积木 id
 * @param {string} parent 宿主积木 id
 * @param {string} value 文本
 * @returns {object} 可以直接放进 inputs 的条目
 */
const textInput = (target, id, parent, value) => {
    target.blocks.createBlock({
        id,
        opcode: 'text',
        inputs: {},
        fields: {TEXT: {name: 'TEXT', value}},
        next: null,
        parent,
        shadow: true,
        topLevel: false
    });
    return {block: id, shadow: id};
};

/**
 * 「hat → 重复执行 {}」：只为了让这个场景的线程数不为 0。
 * @param {object} target 角色
 * @param {string} prefix 积木 id 前缀
 */
const addForever = (target, prefix) => {
    const blocks = target.blocks;
    blocks.createBlock({
        id: `${prefix}-forever`,
        opcode: 'control_forever',
        inputs: {},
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
 * 一个装好扩展的 VM，外加一个空场景「关卡二」和抄进去的一个角色。
 *
 * 场景是照一份「只剩舞台」的 JSON 建的，所以第二个场景里本来一个角色都没有 ——
 * 要挂脚本就得先抄一个过去。
 *
 * @param {{compiled: boolean, second: boolean}} [options] compiled 打开编译器；second 建第二个场景
 * @returns {Promise.<object>} vm / runtime / scenes / ext / sceneA / sceneB / spriteA / spriteB
 */
const makeFixture = async (options = {}) => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    await settle();
    stubStorage(vm);
    if (options.compiled) vm.setCompilerOptions({enabled: true});

    const runtime = vm.runtime;
    runtime.renderer = makeRenderer();
    runtime.targets.forEach(target => target.attachToStage());

    /*
     * 走扩展管理器这条正路，而**不是**自己 new 一个再 _registerInternalExtension。
     * vm.addScene 在场景数到 2 时会自动 loadExtensionURL('gandiScene')（见
     * virtual-machine.js 的 _ensureSceneExtension），先占住位子就只会有一份实例；
     * 否则测试里那份和积木栏里跑的那份是两个对象，谁改状态谁自己知道。
     */
    await vm.extensionManager.loadExtensionURL('gandiScene');
    // _registerExtensionInfo 走的是 dispatch 的 Promise，原语要下一拍才登记好
    await settle();
    const ext = runtime.ext_gandiScene;

    const scenes = runtime.scenes;
    const sceneA = scenes.currentId;
    const spriteA = runtime.targets.find(target => !target.isStage);
    let sceneB = null;
    let spriteB = null;
    if (options.second !== false) {
        sceneB = await vm.addScene('关卡二', emptyStageJSON(vm));
        await settle();
        await vm.copySpriteToScene(spriteA.id, sceneB);
        await settle();
        spriteB = scenes.get(sceneB).targets.find(target => !target.isStage);
    }
    return {vm, runtime, scenes, ext, sceneA, sceneB, spriteA, spriteB};
};

const step = (runtime, times) => {
    for (let i = 0; i < times; i++) runtime._step();
};

const stateOf = (vm, id) => vm.getSceneStates().find(entry => entry.id === id);

// 只有含中文的默认值才需要有英文版本（'1' 这种两边一样）
const hasNonAscii = str => Array.from(str).some(ch => ch.charCodeAt(0) > 127);

const utilityFor = (runtime, target) => {
    const utility = new BlockUtility(runtime.sequencer, null);
    utility.thread = {target};
    return utility;
};

// ----------------------------------------------------------------------
// 元数据
// ----------------------------------------------------------------------

test('积木清单：常用的 7 块裸露在最上面，另外 44 块分六组，其中 7 块收起来不进积木栏', async t => {
    const {ext, vm} = await makeFixture({second: false});
    t.type(ext, GandiSceneBlocks, '积木栏里跑的就是这个扩展类的实例');
    const info = ext.getInfo();

    const blocks = info.blocks.filter(entry => typeof entry === 'object' && entry.opcode);
    const separators = info.blocks.filter(entry => typeof entry === 'string');
    const buttons = info.blocks.filter(entry => typeof entry === 'object' && !entry.opcode);

    t.equal(blocks.length, 51, '51 块积木，一块都没删（W12 加了「把 [角色] 移到场景」，又加了「场景画面」四块）');

    /*
     * 重新排版**不许删 opcode**：一件事有两块积木时，收起来的那块加
     * `hideFromPalette`（积木栏里不出现，老作品里照常在、照常跑），而不是删掉。
     * 这七块分三类：被别的积木取代的、Scratch 里拆不开的 JSON、调试用的读数。
     */
    const hidden = blocks.filter(block => block.hideFromPalette).map(block => block.opcode);
    t.same(hidden, [
        'switchToWithParam', 'whenSceneStartsWithParam', 'getParamsJSON', 'sceneState',
        'sceneThreadCount', 'isReady', 'sceneNamesJSON'
    ], '收起来的七块就是这几块（W11 又收起两块：单对参数的切换、JSON 椭圆的 hat）');
    t.equal(blocks.length - hidden.length, 44, '积木栏里看得见 44 块');

    /*
     * 分组标记分两种，别混为一谈：
     *  - `---组名|fold-closed` 开一个**组**（容器），折起来时里面的东西整段消失；
     *  - `---小标题` 是组**里**的小标题，不带折叠后缀，不会把组切断。
     * 后缀是给编辑器看的（gandi-gui-3.0 的 blocks/foldGroups 把它剥掉再画成一行
     * 可点的标题），VM 只负责原样带过去。
     */
    const groups = separators.filter(sep => /\|(fold|fold-closed)$/.test(sep));
    const subs = separators.filter(sep => !/\|(fold|fold-closed)$/.test(sep));
    t.equal(groups.length, 6, '六个组：切换与参数 / 场景之间通信 / 同时运行多个场景 / 按需装入与卸载 / 场景清单 / 场景画面');
    t.same(groups.map(sep => /\|fold-closed$/.test(sep)), [true, true, true, true, true, true],
        '六个组全部默认折起');
    t.equal(subs.length, 4, '四条组内小标题：运行与停止 / 查询状态 / 装入 / 卸载');
    separators.forEach(sep => {
        t.match(sep, /^---.+/, `分隔带组名：${sep}`);
    });

    const firstBlock = info.blocks.findIndex(entry => typeof entry === 'object' && entry.opcode);
    const firstGroup = info.blocks.findIndex(entry =>
        typeof entry === 'string' && /\|(fold|fold-closed)$/.test(entry));
    t.ok(firstBlock < firstGroup, '第一个组在第一块积木**之后**：一进来看到的是积木不是灰条');

    /*
     * 组的内容。一个组从它的标记开始，到下一个**组**标记为止 —— 中间的小标题只是
     * 内容的一部分。这一条就是照这个规则数的，挪错组不会被块数抓到。
     */
    const bare = [];
    const grouped = [];
    for (const entry of info.blocks) {
        if (typeof entry === 'string' && /\|(fold|fold-closed)$/.test(entry)) {
            grouped.push({name: entry.slice(3).split('|')[0], blocks: [], subs: []});
        } else if (typeof entry === 'string') {
            (grouped.length ? grouped[grouped.length - 1].subs : []).push(entry.slice(3));
        } else if (entry.opcode) {
            (grouped.length ? grouped[grouped.length - 1].blocks : bare).push(entry.opcode);
        }
    }
    t.same(bare, [
        'whenSceneStarts', 'whenSceneEnds', 'switchTo', 'goBack', 'restart',
        'currentScene', 'isCurrent'
    ], '裸露的头七块：进场 / 离场 / 切走 / 回上一个 / 重开 / 我在哪 / 我是不是它');
    t.ok(bare.length >= 5 && bare.length <= 7,
        `露在外面的是 ${bare.length} 块，没有超过 7 块`);
    t.same(grouped[0].blocks, [
        'whenEnteredFrom', 'switchToWithParams', 'switchToWithParam',
        'getParam', 'hasParam', 'setParam', 'clearParams',
        'whenSceneStartsWithParams', 'whenSceneStartsWithParam', 'getParamsJSON'
    ], '切换与参数：可扩展的那两块排在被它取代的老积木前面');
    t.same(grouped[1].blocks, ['broadcastTo', 'broadcastAll', 'sendToScene', 'whenSceneMessage', 'moveSpriteToScene'],
        '场景之间通信：广播和点对点消息，外加把角色移到别的场景');
    t.same(grouped.map(group => group.blocks.length), [10, 5, 11, 8, 6, 4],
        '各组块数（含收起来的）：切换与参数 10、通信 5、并行 11、装卸 8、清单 6、场景画面 4');
    const visible = group => group.blocks.filter(opcode => !hidden.includes(opcode)).length;
    t.same(grouped.map(visible), [7, 5, 9, 7, 5, 4],
        '各组积木栏里看得见的块数：7 / 5 / 9 / 7 / 5 / 4');
    t.same(grouped.map(group => group.subs.length), [0, 0, 2, 2, 0, 0],
        '小标题只在最长的两组里：并行两小节、装卸两小节');

    /*
     * 一件事只留一块的那几对，改到脸上就分得开为止；改的全是**文案**，opcode 一个没动。
     */
    const textOf = opcode => blocks.find(block => block.opcode === opcode).text;
    t.not(textOf('preload'), textOf('preloadScenes'), '「预加载一个」和「预加载好几个」在积木脸上分得开');
    t.notMatch(textOf('preload'), /等待|wait/, '「等」不写进名字，写在 tooltip 里');
    t.notMatch(textOf('runScene'), /（|\(/, '「后台」提到名字前面，不再挂个括号当补丁');
    t.notMatch(textOf('clearParams'), /待传/, '积木上不出现「待传」这种实现词');
    t.notOk(blocks.filter(block => !block.hideFromPalette).some(block => /线程|thread/.test(block.text)),
        '积木栏里看得见的积木，名字里不出现「线程」');

    /*
     * 行内图标：一块都不留。从前只有运行 / 暂停 / 停止三块带 ▶⏸⏹，一列排下来
     * 参差不齐；危险动作已经靠深一档的配色区分，不需要图标再说一遍。
     */
    const withImage = blocks.filter(block =>
        Object.values(block.arguments || {}).some(arg => arg.type === 'image'));
    t.same(withImage.map(block => block.opcode), [], '没有任何一块带行内图标');

    t.equal(buttons.length, 1, '一个「管理场景…」按钮');
    t.equal(buttons[0].blockType, 'button', '它是 BUTTON');
    /*
     * 排在最前面，不是最后。flyout 比它的宿主容器高出约 29px，排在最后的东西滚到底
     * 也只露出几个像素 —— 实测这颗按钮只露 8px，鼠标够不着。
     */
    t.equal(info.blocks.indexOf(buttons[0]), 0, '按钮排在积木栏最前面（排最后会被 flyout 裁掉）');
    /*
     * extension-manager 对 BUTTON 会把 blockInfo 里的 callFunc 无条件改写成
     * `dispatch.call(serviceName, blockInfo.func)`，所以真正要有的是**类上的同名方法**；
     * 只写 callFunc 的话点下去是 `undefined.apply`。
     */
    t.equal(buttons[0].func, 'MANAGE_SCENES', '按钮按名字派发');
    t.type(ext.MANAGE_SCENES, 'function', '类上真有这个方法，dispatch 才叫得到');
    let manageRequests = 0;
    vm.runtime.on('GANDI_SCENE_MANAGE', () => manageRequests++);
    ext.MANAGE_SCENES();
    t.equal(manageRequests, 1, '点一下只请求打开一次面板');

    // 每块积木都要有原语，收起来的那几块也一样（EVENT 型没有原语，那是设计如此）
    const missing = blocks.filter(block => block.blockType !== 'event' && typeof ext[block.opcode] !== 'function');
    t.same(missing.map(block => block.opcode), [], '除 EVENT 外每块积木都有实现');

    // 清单里点名要有的那几块
    const opcodes = blocks.map(block => block.opcode);
    [
        'whenSceneStartsWithParam', 'runScene', 'runScenes', 'stopScene', 'pauseScene', 'resumeScene',
        'showScene', 'sceneState', 'sceneIsRunning', 'runningSceneCount', 'sceneThreadCount', 'setSceneInput',
        'preload', 'preloadScenes', 'loadSceneThen', 'unloadScene', 'unloadScenes', 'isSceneLoaded',
        'unloadIdleScenes', 'broadcastTo', 'broadcastAll', 'sendToScene', 'whenSceneMessage', 'moveSpriteToScene',
        'sceneCount', 'sceneNameAt', 'sceneExists', 'getParamsJSON', 'sceneNamesJSON', 'isReady'
    ].forEach(opcode => {
        t.ok(opcodes.includes(opcode), `清单里有 ${opcode}`);
    });

    // 能力选型
    const byOpcode = opcode => blocks.find(block => block.opcode === opcode);
    t.equal(byOpcode('whenSceneStartsWithParam').blockType, 'event', '带参数的 hat 是 EVENT');
    t.equal(byOpcode('whenSceneStartsWithParam').isEdgeActivated, false, '而且关掉了边沿触发');
    t.equal(byOpcode('whenSceneStartsWithParam').arguments.PARAMS.type, 'ccw_hat_parameter', '椭圆是 CCW_HAT_PARAMETER');
    t.equal(byOpcode('whenSceneMessage').arguments.DATA.type, 'ccw_hat_parameter', '消息 hat 也带一个椭圆');
    t.equal(byOpcode('whenSceneMessage').hideFromPalette, undefined, '带椭圆的消息 hat 是留在积木栏里的那块');
    t.equal(byOpcode('loadSceneThen').blockType, 'conditional', '「加载完成后」是 C 形');
    t.equal(byOpcode('loadSceneThen').branchCount, 1, '一条分支');
    t.equal(grouped[3].blocks[0], 'loadSceneThen', '而且排在「按需装入与卸载」的第一块（最好用的那块）');
    t.ok(byOpcode('stopScene').color1, '危险操作有自己的颜色');
    t.not(byOpcode('stopScene').color1, info.color1, '而且比分类色深一档');
    t.ok(byOpcode('unloadScene').color1 && byOpcode('unloadIdleScenes').color1, '卸载也是');
    t.equal(byOpcode('pauseScene').color1, undefined, '暂停不是危险动作，用分类色');
    t.same(byOpcode('unloadScene').filter, ['stage'], '卸载只在舞台上出现');
    t.same(byOpcode('unloadIdleScenes').filter, ['stage'], '卸载闲置场景只在舞台上出现');
    t.same(byOpcode('setSceneInput').filter, ['stage'], '输入定域只在舞台上出现');
    t.equal(byOpcode('switchTo').filter, undefined, '常用的「切换到场景」在角色里也要有');
    t.equal(byOpcode('runScene').filter, undefined, '「运行场景」在角色里也要有');
    t.ok(info.docsURI.startsWith('https://'), '文档按钮只放行 http/https');

    /*
     * tooltip 逐块过一遍：有的那几条不许复述积木上的字。
     * 没有实义就不写 —— 「继续场景 [X]」「场景数量」这种自己已经说清楚了。
     */
    const stripped = text => text.replace(/\[[^\]]*]/g, '').replace(/[\s？?…]/g, '');
    blocks.forEach(block => {
        if (!block.tooltip) return;
        t.not(block.tooltip, stripped(block.text), `${block.opcode} 的 tooltip 不是把积木上的字抄一遍`);
        t.ok(block.tooltip.length >= 6, `${block.opcode} 的 tooltip 说了点东西`);
    });
    hidden.forEach(opcode => {
        // 当前 locale 可能是 en，两种语言的开头都认
        t.match(byOpcode(opcode).tooltip, /^(老积木：|Older block: )/,
            `${opcode} 收起来了，tooltip 头一句就告诉老作品的作者该改用哪块`);
    });

    /*
     * 可扩展参数段的声明（W11）。
     *
     * `getInfo()` 给的是**原始声明**：`[EXPAND]` 还在 text 里，槽的参数还没长出来。
     * 摊平和展开发生在 `_prepareBlockInfo`，所以起始槽数、shadow、默认值这些要去
     * `runtime._blockInfo` 上那份**准备好的** info 里看 —— 积木栏 XML 也是照那一份
     * 生成的，两边错一位就是「从积木栏拖出来少一个槽」。
     */
    const category = vm.runtime._blockInfo.find(entry => entry.id === 'gandiScene');
    const prepared = opcode => category.blocks
        .find(block => block.json && block.json.type === `gandiScene_${opcode}`).info;
    // 摊平后的规格是一段一份的数组（单段也是长度 1），这几块都只有一段
    const seg = opcode => prepared(opcode).expandable[0];
    ['runScenes', 'preloadScenes', 'unloadScenes'].forEach(opcode => {
        const decl = byOpcode(opcode).expandable;
        t.same(decl.slot.map(item => item.name), ['SCENE'], `${opcode} 的可重复单元是一个场景槽`);
        t.match(byOpcode(opcode).text, /\[EXPAND]/, `${opcode} 的 text 里写的是 [EXPAND]`);
        const ready = prepared(opcode);
        const one = seg(opcode);
        t.same(one.names, ['SCENE'], `${opcode} 摊平后槽名还是 SCENE`);
        t.equal(one.start, 2, `${opcode} 起始两个槽`);
        t.ok(ready.arguments.SCENE1 && ready.arguments.SCENE2, `${opcode} 的槽从 1 起编号`);
        t.equal(ready.arguments.SCENE3, undefined, `${opcode} 基线只展开两个槽`);
        t.equal(one.members[0].shadow.type, 'gandiScene_menu_scenes',
            `${opcode} 的槽垫的是场景菜单`);
    });

    // 键值对那块：一个可重复单元由三项组成（[键] = [值]），而且段夹在积木中间
    const kv = seg('switchToWithParams');
    t.same(kv.names, ['KEY', 'VALUE'], '「切换到场景，参数 [键]=[值]」一个单元两个输入');
    t.same(kv.members.map(item => item.kind), ['input', 'text', 'input'], '中间夹着一个 =');
    t.equal(kv.between[2], '，', '槽与槽之间是中文逗号');
    t.equal(kv.min, 0, '可以一个参数都不带');
    t.equal(kv.prefixText[0], ext.t('switchToWithParams.prefix0'), '0 个槽时换一种说法');
    t.not(kv.prefixText[0], kv.prefixText[1], '0 个槽和有槽时说的不是同一句');
    t.equal(prepared('switchToWithParams').arguments.KEY1.defaultValue, ext.t('default.key'),
        '第 1 个槽的键默认叫「关卡」');
    t.equal(prepared('switchToWithParams').arguments.KEY2, undefined, '起始只有一个槽');

    // 具名参数的 hat：起始 0 个槽，每颗椭圆是一个 ccw_hat_parameter
    const hat = seg('whenSceneStartsWithParams');
    t.equal(hat.start, 0, 'hat 一开始是干净的「当场景开始」，参数自己加');
    t.equal(hat.rename, true, '而且每颗椭圆可以改名');
    t.equal(hat.members[0].shadow.type, 'ccw_hat_parameter', '椭圆就是 ccw_hat_parameter');
    t.equal(hat.members[0].shadow.field, 'VALUE', '名字写在它的 VALUE 字段上（那也是取值的键）');
    t.equal(hat.defaults.PARAM[0], ext.t('default.key'), '第一颗椭圆默认叫「关卡」');
    t.not(hat.defaults.PARAM[0], hat.defaults.PARAM[1], '每颗椭圆的默认名字都不一样（键不能撞）');
    t.equal(byOpcode('whenSceneStartsWithParams').blockType, 'event', '它也是 EVENT');

    // 只有无参数的 reporter 才有监视器勾选框——有参数的别白费劲
    const checkboxes = category.blocks.filter(block => block.json && block.json.checkboxInFlyout)
        .map(block => block.json.type);
    t.ok(checkboxes.includes('gandiScene_runningSceneCount'), '「正在运行的场景数」可以勾监视器');
    t.notOk(checkboxes.includes('gandiScene_sceneExists'), '有参数的谓词没有勾选框');
});

test('收起来的六块：积木栏里没有，但注册照旧、老作品里还跑得起来', async t => {
    const {vm, runtime, ext} = await makeFixture({second: false});
    const hidden = ext.getInfo().blocks
        .filter(entry => typeof entry === 'object' && entry.hideFromPalette)
        .map(entry => entry.opcode);

    /*
     * `hideFromPalette` 只在 `getBlocksXML` 里被读到（runtime.js 里那一处 filter），
     * 积木本身照样进 `_blockInfo`、照样注册原语 —— 老作品打开时就是靠这一点。
     */
    const xml = runtime.getBlocksXML(vm.editingTarget)
        .find(entry => entry.id === 'gandiScene').xml;
    /*
     * 比 opcode 要连引号一起比。`switchToWithParam` 是 `switchToWithParams` 的前缀，
     * 只用 includes 的话「收起来的那块不在积木栏里」会被留下的那块顶掉。
     */
    const inPalette = opcode => xml.includes(`type="gandiScene_${opcode}"`);
    hidden.forEach(opcode => {
        t.notOk(inPalette(opcode), `积木栏的 XML 里没有 ${opcode}`);
    });
    ['switchTo', 'switchToWithParams', 'whenSceneStartsWithParams', 'runScene',
        'sceneIsRunning', 'isSceneLoaded'].forEach(opcode => {
        t.ok(inPalette(opcode), `留下的 ${opcode} 还在积木栏里`);
    });

    const category = runtime._blockInfo.find(entry => entry.id === 'gandiScene');
    hidden.forEach(opcode => {
        t.ok(category.blocks.some(block => block.json && block.json.type === `gandiScene_${opcode}`),
            `${opcode} 仍然登记着 scratch-blocks 定义（不然老作品里画不出来）`);
        t.type(runtime.getOpcodeFunction(`gandiScene_${opcode}`),
            opcode === 'whenSceneStartsWithParam' ? 'undefined' : 'function',
            `${opcode} 的原语还在（EVENT 型本来就没有原语）`);
    });
});

test('老作品：用了 sceneState / getParamsJSON 的工程 loadProject 之后照样跑', async t => {
    /*
     * `hideFromPalette` 的关键验证 —— 造一份**只可能来自旧版本**的作品：
     * 脚本里嵌着两块现在已经从积木栏收起来的积木，走 `vm.loadProject` 进去，
     * 点绿旗，看变量有没有被写上。
     */
    const sb3Block = (opcode, extra) => Object.assign({
        opcode,
        next: null,
        parent: null,
        inputs: {},
        fields: {},
        shadow: false,
        topLevel: false
    }, extra || {});
    const sb3Costume = (name, assetId) => ({
        name,
        bitmapResolution: 1,
        dataFormat: 'svg',
        assetId,
        md5ext: `${assetId}.svg`,
        rotationCenterX: 0,
        rotationCenterY: 0
    });
    const project = {
        targets: [
            {
                isStage: true,
                name: 'Stage',
                variables: {},
                lists: {},
                broadcasts: {},
                blocks: {},
                comments: {},
                currentCostume: 0,
                costumes: [sb3Costume('backdrop1', 'cd21514d0531fdffb22204e0ec5ed84a')],
                sounds: [],
                volume: 100,
                layerOrder: 0,
                tempo: 60,
                videoTransparency: 50,
                videoState: 'off',
                textToSpeechLanguage: null
            },
            {
                isStage: false,
                name: '角色1',
                variables: {'v-state': ['状态', ''], 'v-json': ['参数串', '']},
                lists: {},
                broadcasts: {},
                comments: {},
                blocks: {
                    hat: sb3Block('event_whenflagclicked', {next: 'set1', topLevel: true, x: 0, y: 0}),
                    set1: sb3Block('data_setvariableto', {
                        next: 'set2',
                        parent: 'hat',
                        inputs: {VALUE: [3, 'state', [10, '']]},
                        fields: {VARIABLE: ['状态', 'v-state']}
                    }),
                    // 收起来的老积木，里面还套着一块留下来的「当前场景」
                    state: sb3Block('gandiScene_sceneState', {
                        parent: 'set1',
                        inputs: {SCENE: [3, 'cur', 'stateMenu']}
                    }),
                    stateMenu: sb3Block('gandiScene_menu_scenes', {
                        parent: 'state',
                        fields: {scenes: ['', null]},
                        shadow: true
                    }),
                    cur: sb3Block('gandiScene_currentScene', {parent: 'state'}),
                    set2: sb3Block('data_setvariableto', {
                        parent: 'set1',
                        inputs: {VALUE: [3, 'json', [10, '']]},
                        fields: {VARIABLE: ['参数串', 'v-json']}
                    }),
                    json: sb3Block('gandiScene_getParamsJSON', {parent: 'set2'})
                },
                currentCostume: 0,
                costumes: [sb3Costume('costume1', 'bcf454acf82e4504149f7ffe07081dbc')],
                sounds: [],
                volume: 100,
                layerOrder: 1,
                visible: true,
                x: 0,
                y: 0,
                size: 100,
                direction: 90,
                draggable: false,
                rotationStyle: 'all around'
            }
        ],
        monitors: [],
        extensions: ['gandiScene'],
        meta: {semver: '3.0.0', vm: '1.0.0', agent: 'w10'}
    };

    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project));
    await settle();
    vm.runtime.renderer = makeRenderer();
    vm.runtime.targets.forEach(target => target.attachToStage());

    const sprite = vm.runtime.targets.find(target => !target.isStage);
    t.ok(sprite, '角色装进来了');
    const opcodes = Object.values(sprite.blocks._blocks).map(block => block.opcode);
    t.ok(opcodes.includes('gandiScene_sceneState'), '收起来的 sceneState 还在作品里');
    t.ok(opcodes.includes('gandiScene_getParamsJSON'), '收起来的 getParamsJSON 也还在');

    vm.greenFlag();
    step(vm.runtime, 4);
    const ext = vm.runtime.ext_gandiScene;
    t.ok([ext.t('state.running'), ext.t('state.ready')].includes(sprite.variables['v-state'].value),
        `sceneState 跑出了状态：${JSON.stringify(sprite.variables['v-state'].value)}`);
    t.equal(sprite.variables['v-json'].value, '{}', 'getParamsJSON 跑出了空参数对象');
});

test('每一块积木、每一条菜单文案都有 en 与 zh-cn 两份', async t => {
    const {ext} = await makeFixture({second: false});
    const before = formatMessage.setup().locale;

    formatMessage.setup({locale: 'zh-cn'});
    const zh = ext.getInfo();
    const zhMenu = ext.getSceneOrAnyMenuItems()[0].text;
    const zhOnOff = ext.getOnOffMenuItems().map(item => item.text);
    const zhState = ext.sceneState({SCENE: ext.scenes.currentId});

    formatMessage.setup({locale: 'en'});
    const en = ext.getInfo();
    const enMenu = ext.getSceneOrAnyMenuItems()[0].text;
    const enOnOff = ext.getOnOffMenuItems().map(item => item.text);
    const enState = ext.sceneState({SCENE: ext.scenes.currentId});

    formatMessage.setup({locale: before});

    t.not(zh.name, en.name, '分类名两种语言不一样');
    t.equal(zh.blocks.length, en.blocks.length, '两种语言的条目数一致');

    // 逐条遍历：文案、tooltip、分组标题一个都不能漏
    for (let i = 0; i < zh.blocks.length; i++) {
        const zhEntry = zh.blocks[i];
        const enEntry = en.blocks[i];
        if (typeof zhEntry === 'string') {
            t.not(zhEntry, enEntry, `分组标题 ${zhEntry} 有英文`);
            continue;
        }
        const name = zhEntry.opcode || zhEntry.func;
        t.not(zhEntry.text, enEntry.text, `${name} 的文案有英文`);
        if (zhEntry.tooltip) {
            t.not(zhEntry.tooltip, enEntry.tooltip, `${name} 的 tooltip 有英文`);
        }
        // 参数默认值里也有要翻译的（消息名、参数名）
        Object.keys(zhEntry.arguments || {}).forEach(argName => {
            const zhArg = zhEntry.arguments[argName];
            const enArg = enEntry.arguments[argName];
            if (typeof zhArg.defaultValue === 'string' && hasNonAscii(zhArg.defaultValue)) {
                t.not(zhArg.defaultValue, enArg.defaultValue, `${name}.${argName} 的默认值有英文`);
            }
        });
    }

    t.not(zhMenu, enMenu, '「任意场景」有英文');
    t.same(zhOnOff.length, 2, '开关菜单两项');
    t.not(zhOnOff[0], enOnOff[0], '「开」有英文');
    t.not(zhOnOff[1], enOnOff[1], '「关」有英文');
    t.not(zhState, enState, '状态字符串有英文');
});

test('两个场景菜单在任何时候都不返回空数组', async t => {
    const {vm, ext, scenes, sceneB} = await makeFixture();

    t.ok(ext.getSceneMenuItems().length > 0, '两个场景时非空');
    t.ok(ext.getSceneOrAnyMenuItems().length > 0, '两个场景时非空（含任意场景）');

    vm.deleteScene(sceneB);
    await settle();
    t.equal(scenes.list().length, 1, '删到只剩一个场景');
    t.ok(ext.getSceneMenuItems().length > 0, '只剩一个场景时仍然非空');
    t.ok(ext.getSceneOrAnyMenuItems().length > 0, '只剩一个场景时仍然非空（含任意场景）');

    // 一个场景都没有是理论状态（SceneManager 会自愈出一个），但菜单必须自己顶住：
    // _getExtensionMenuItems 拿到空数组会直接 throw，积木栏整块空白
    const list = scenes.list.bind(scenes);
    scenes.list = () => [];
    t.equal(ext.getSceneMenuItems().length, 1, '一个场景都没有时给占位项');
    t.equal(ext.getSceneMenuItems()[0].value, '', '占位项的值是空串');
    t.ok(ext.getSceneOrAnyMenuItems().length > 0, '一个场景都没有时「任意场景」还在');
    scenes.list = list;
});

// ----------------------------------------------------------------------
// 带参数的 hat
// ----------------------------------------------------------------------

const hatParamCase = async (t, compiled) => {
    const {vm, runtime, sceneA, spriteA: sprite} = await makeFixture({compiled, second: false});
    sprite.createVariable('v-param', 'got', '');
    addHatParamScript(sprite, 'p', 'gandiScene_whenSceneStartsWithParam', null, 'PARAMS', 'v-param');

    const threads = runtime.startHatsWithParams(
        'gandiScene_whenSceneStartsWithParam',
        {parameters: {PARAMS: '{"关卡":"3"}'}},
        null,
        sceneA
    );
    t.equal(threads.length, 1, `${compiled ? '编译器' : '解释器'}：起了一条线程`);
    t.equal(threads[0].isCompiled, compiled, '线程的编译状态与设置一致');
    t.same(threads[0].hatParam, {PARAMS: '{"关卡":"3"}'}, 'hatParam 挂到线程上了');

    step(runtime, 3);
    t.equal(sprite.variables['v-param'].value, '{"关卡":"3"}', '椭圆读到了参数');
    t.equal(vm.getSceneStates().length, 1, '（顺带）状态表还是一条');
};

test('当场景开始，带参数：解释器路径读得到 hatParam', async t => {
    await hatParamCase(t, false);
});

test('当场景开始，带参数：编译器路径读得到 hatParam', async t => {
    await hatParamCase(t, true);
});

test('切换场景会带着参数起「当场景开始，带参数」', async t => {
    const {runtime, ext, scenes, sceneA, sceneB, spriteA} = await makeFixture();
    spriteA.createVariable('v-a', 'gotA', '');
    addHatParamScript(spriteA, 'a', 'gandiScene_whenSceneStartsWithParam', null, 'PARAMS', 'v-a');

    // 脚本请求的切换：一定起 hat
    ext.switchToWithParam({SCENE: sceneB, KEY: '关卡', VALUE: '7'});
    step(runtime, 3);
    ext.switchToWithParam({SCENE: sceneA, KEY: '关卡', VALUE: '7'});
    step(runtime, 5);

    t.equal(scenes.currentId, sceneA, '切回来了');
    t.equal(spriteA.variables['v-a'].value, '{"关卡":"7"}', '参数随切换送到了 hat 的椭圆里');

    // 作品停着的时候在编辑器里切场景不该起任何脚本
    spriteA.variables['v-a'].value = '';
    runtime.stopAll();
    runtime._nonMonitorThreadCount = 0;
    scenes.switchTo(sceneB, {source: 'editor', fireHats: false});
    scenes.switchTo(sceneA, {source: 'editor', fireHats: false});
    step(runtime, 3);
    t.equal(spriteA.variables['v-a'].value, '', '作品停着时编辑器切场景不起脚本');
});

test('后台起一个场景也会发「当场景开始，带参数」（参数为空）', async t => {
    const {runtime, ext, sceneB, spriteA, spriteB} = await makeFixture();
    spriteB.createVariable('v-b', 'gotB', '');
    spriteB.variables['v-b'].value = '';
    addHatParamScript(spriteB, 'b', 'gandiScene_whenSceneStartsWithParam', null, 'PARAMS', 'v-b');

    // 作品得真的在跑：停着的时候起后台场景不该把脚本跑起来
    addForever(spriteA, 'keep');
    runtime.greenFlag();
    step(runtime, 1);
    t.ok(runtime._nonMonitorThreadCount > 0, '作品在跑');

    ext.runScene({SCENE: sceneB});
    step(runtime, 3);
    t.equal(spriteB.variables['v-b'].value, '{}', '后台起来的场景收到一个空参数对象');

    /*
     * 作品停着的时候起后台场景照样跑脚本 —— 「运行场景」这个动词本身就是「把它跑起来」。
     * 从前扩展自己搭桥时这里是不发的（桥看不到 fireHats，只能拿 _nonMonitorThreadCount 猜），
     * 于是同一次 startScene 里不带参数那块 hat 起了、带参数这块没起。触发挪回 SceneManager
     * 之后两块永远同进同出，这一条就是守着那个不变式。
     */
    runtime.stopAll();
    step(runtime, 1);
    spriteB.variables['v-b'].value = '';
    ext.stopScene({SCENE: sceneB});
    ext.runScene({SCENE: sceneB});
    step(runtime, 3);
    t.equal(spriteB.variables['v-b'].value, '{}', '作品停着时「运行场景」照样起 hat（与不带参数那块一致）');

    // fireHats: false 是唯一的关门开关，两块 hat 都不该起
    spriteB.variables['v-b'].value = '';
    runtime.scenes.stopScene(sceneB);
    step(runtime, 1);
    runtime.scenes.startScene(sceneB, {fireHats: false});
    step(runtime, 3);
    t.equal(spriteB.variables['v-b'].value, '', 'fireHats: false 时不起');
});

// ----------------------------------------------------------------------
// 场景消息
// ----------------------------------------------------------------------

const sceneMessageCase = async (t, compiled) => {
    // 关卡二里也放一个同样的脚本：定向发送时它必须收不到
    const {runtime, ext, sceneA, sceneB, spriteA, spriteB} = await makeFixture({compiled});

    spriteA.createVariable('v-a', 'gotA', '');
    spriteB.createVariable('v-b', 'gotB', '');
    // createVariable 的初值是 0；这里要的是「没被写过」看得出来
    spriteA.variables['v-a'].value = '';
    spriteB.variables['v-b'].value = '';
    addHatParamScript(spriteA, 'ma', 'gandiScene_whenSceneMessage',
        {MESSAGE: Object.assign({name: 'MESSAGE'}, textInput(spriteA, 'ma-msg', 'ma-hat', 'go'))},
        'DATA', 'v-a');
    addHatParamScript(spriteB, 'mb', 'gandiScene_whenSceneMessage',
        {MESSAGE: Object.assign({name: 'MESSAGE'}, textInput(spriteB, 'mb-msg', 'mb-hat', 'go'))},
        'DATA', 'v-b');

    // 关卡二在后台跑起来，两边的脚本都在场上
    ext.runScene({SCENE: sceneB});
    step(runtime, 1);

    const utility = utilityFor(runtime, spriteA);
    ext.sendToScene({SCENE: sceneA, MESSAGE: 'go', DATA: 'payloadA'}, utility);
    step(runtime, 3);
    t.equal(spriteA.variables['v-a'].value, 'payloadA', `${compiled ? '编译器' : '解释器'}：本场景收到了消息与数据`);
    t.equal(spriteB.variables['v-b'].value, '', '定向到本场景时，别的场景收不到');

    ext.sendToScene({SCENE: sceneB, MESSAGE: 'go', DATA: 'payloadB'}, utility);
    step(runtime, 3);
    t.equal(spriteB.variables['v-b'].value, 'payloadB', '定向到关卡二时它收到了');

    // 消息名对不上就不跑
    spriteA.variables['v-a'].value = '';
    ext.sendToScene({SCENE: sceneA, MESSAGE: '别的消息', DATA: 'nope'}, utility);
    step(runtime, 3);
    t.equal(spriteA.variables['v-a'].value, '', '消息名对不上的脚本不跑');
    t.equal(ext._dispatchingMessage, null, '派发完把消息名清干净了');
};

test('当收到场景消息：定向发送不串场景（解释器）', async t => {
    await sceneMessageCase(t, false);
});

test('当收到场景消息：定向发送不串场景（编译器）', async t => {
    await sceneMessageCase(t, true);
});

// ----------------------------------------------------------------------
// 进程
// ----------------------------------------------------------------------

test('进程四件套真的改变了 getSceneStates 里的状态', async t => {
    const {vm, runtime, ext, sceneB} = await makeFixture();

    t.equal(stateOf(vm, sceneB).state, 'dormant', '一开始是休眠的');

    ext.runScene({SCENE: sceneB});
    t.equal(stateOf(vm, sceneB).state, 'live', '运行场景 → 在场');
    t.equal(stateOf(vm, sceneB).foreground, false, '而且是后台，画面没换');
    t.equal(ext.sceneIsRunning({SCENE: sceneB}), true, '「正在运行？」为真');

    ext.pauseScene({SCENE: sceneB});
    t.equal(stateOf(vm, sceneB).paused, true, '暂停场景 → paused');
    t.equal(ext.sceneIsRunning({SCENE: sceneB}), false, '暂停之后「正在运行？」为假');

    ext.resumeScene({SCENE: sceneB});
    t.equal(stateOf(vm, sceneB).paused, false, '继续场景 → 不再 paused');

    ext.stopScene({SCENE: sceneB});
    t.equal(stateOf(vm, sceneB).state, 'dormant', '停止场景 → 收回休眠');

    // 显示场景：还没在场的顺手起起来并换前台
    ext.showScene({SCENE: sceneB});
    t.equal(stateOf(vm, sceneB).state, 'live', '显示场景 → 在场');
    t.equal(stateOf(vm, sceneB).foreground, true, '而且成了前台');

    // 接收按键
    t.equal(runtime.scenes.get(sceneB).receivesInput, false, '后台场景默认不收按键');
    ext.showScene({SCENE: runtime.scenes.entryId});
    ext.setSceneInput({SCENE: sceneB, ONOFF: 'on'});
    t.equal(runtime.scenes.get(sceneB).receivesInput, true, '打开之后收按键');
    ext.setSceneInput({SCENE: sceneB, ONOFF: 'off'});
    t.equal(runtime.scenes.get(sceneB).receivesInput, false, '关掉之后不收');
});

test('场景 X 的状态：六种取值都造得出来也读得对', async t => {
    const {runtime, ext, scenes, sceneA, sceneB, spriteB} = await makeFixture();
    const t9n = key => ext.t(key);

    t.equal(ext.sceneState({SCENE: sceneB}), t9n('state.dormant'), '休眠');

    ext.runScene({SCENE: sceneB});
    t.equal(ext.sceneState({SCENE: sceneB}), t9n('state.ready'), '在场但一条线程都没有 → 就绪');

    // 造一条线程出来
    t.ok(spriteB, '关卡二里有角色可以挂脚本');
    addForever(spriteB, 'fb');
    runtime.startHats('event_whenflagclicked', null, spriteB);
    step(runtime, 1);
    t.equal(ext.sceneState({SCENE: sceneB}), t9n('state.running'), '有线程 → 运行中');

    ext.pauseScene({SCENE: sceneB});
    t.equal(ext.sceneState({SCENE: sceneB}), t9n('state.paused'), '暂停 → 已暂停');
    t.ok(ext.sceneThreadCount({SCENE: sceneB}) > 0, '暂停不清线程');

    ext.stopScene({SCENE: sceneB});
    step(runtime, 1);
    ext.unloadScene({SCENE: sceneB});
    t.equal(ext.sceneState({SCENE: sceneB}), t9n('state.unloaded'), '卸载 → 未加载');

    // 「加载中」是一个瞬时态，直接把状态摆出来读一次
    scenes.get(sceneB).state = 'loading';
    t.equal(ext.sceneState({SCENE: sceneB}), t9n('state.loading'), '加载中');
    scenes.get(sceneB).state = 'unloaded';

    t.equal(ext.sceneState({SCENE: '不存在的场景'}), '', '场景不存在时给空串');
    t.equal(ext.sceneState({SCENE: sceneA}), t9n('state.ready'), '前台场景没有线程时也是就绪');
});

test('正在运行的场景数与线程数', async t => {
    const {runtime, ext, sceneB, spriteB} = await makeFixture();

    t.equal(ext.runningSceneCount(), 1, '只有前台在跑');
    ext.runScene({SCENE: sceneB});
    t.equal(ext.runningSceneCount(), 2, '起了后台场景之后是 2');
    ext.pauseScene({SCENE: sceneB});
    t.equal(ext.runningSceneCount(), 1, '暂停的不算在跑');
    ext.resumeScene({SCENE: sceneB});

    addForever(spriteB, 'fb');
    runtime.startHats('event_whenflagclicked', null, spriteB);
    step(runtime, 1);
    t.equal(ext.sceneThreadCount({SCENE: sceneB}), 1, '关卡二一条线程');
    t.equal(ext.sceneThreadCount({SCENE: '不存在'}), 0, '场景不存在时是 0');
});

test('可变参数积木：给几个槽就收到几个 id', async t => {
    const {vm, ext, scenes} = await makeFixture();
    const sceneC = await vm.addScene('关卡三', emptyStageJSON(vm));
    await settle();
    const sceneD = await vm.addScene('关卡四', emptyStageJSON(vm));
    await settle();

    const started = [];
    const real = scenes.startScene.bind(scenes);
    scenes.startScene = id => {
        started.push(id);
        return real(id);
    };
    // 编辑器点 ➕ 加出来的第三个槽就叫 SCENE3；primitive 只从键名反推，不读 mutation
    ext.runScenes({SCENE1: scenes.currentId, SCENE2: sceneC, SCENE3: sceneD});
    scenes.startScene = real;
    t.same(started, [scenes.currentId, sceneC, sceneD], '三个槽 → 三个 id，顺序按槽号');

    // 空槽、重复、不存在的场景都要剔掉，而且 SCENE10 不能排到 SCENE2 前面
    const ids = ext._variadicSceneIds({SCENE1: sceneC, SCENE10: sceneD, SCENE2: sceneC, SCENE3: '', SCENE4: '没有这个'});
    t.same(ids, [sceneC, sceneD], '去重、剔空、按数字排序');

    t.same(ext._variadicSceneIds({}), [], '一个槽都没有时是空数组');
});

// ----------------------------------------------------------------------
// 内存
// ----------------------------------------------------------------------

test('卸载与预加载：与 W3 的 API 对得上', async t => {
    const {vm, runtime, ext, scenes, sceneB} = await makeFixture();

    t.equal(ext.isSceneLoaded({SCENE: sceneB}), true, '一开始是装载着的');
    ext.unloadScene({SCENE: sceneB});
    t.equal(ext.isSceneLoaded({SCENE: sceneB}), false, '卸载之后「已加载？」为假');
    t.equal(stateOf(vm, sceneB).state, 'unloaded', 'states() 也说未加载');

    await ext.preload({SCENE: sceneB});
    await settle();
    t.equal(ext.isSceneLoaded({SCENE: sceneB}), true, '预加载之后又装回来了');
    t.equal(stateOf(vm, sceneB).state, 'dormant', '装回来是休眠态');

    // 前台场景与入口场景卸不掉，而且积木不能把脚本停掉
    t.doesNotThrow(() => ext.unloadScene({SCENE: scenes.currentId}), '卸前台场景不抛异常');
    t.equal(ext.isSceneLoaded({SCENE: scenes.currentId}), true, '前台场景还在');

    // 卸载所有闲置场景
    t.doesNotThrow(() => ext.unloadIdleScenes(), '卸载闲置场景不抛异常');
    t.equal(ext.isSceneLoaded({SCENE: sceneB}), false, '闲着的关卡二被卸掉了');
    t.equal(ext.isSceneLoaded({SCENE: runtime.scenes.entryId}), true, '入口场景不会被卸掉');
});

test('加载场景完成后：C 形积木装好才跑分支', async t => {
    const {runtime, ext, sceneB} = await makeFixture();
    ext.unloadScene({SCENE: sceneB});
    t.equal(ext.isSceneLoaded({SCENE: sceneB}), false, '先卸掉');

    let branches = 0;
    let yields = 0;
    const utility = {
        stackFrame: {},
        yield: () => {
            yields++;
        },
        startBranch: branchNum => {
            branches++;
            t.equal(branchNum, 1, '走的是第一条分支');
        }
    };

    ext.loadSceneThen({SCENE: sceneB}, utility);
    t.equal(branches, 0, '还没装好，不跑分支');
    t.ok(yields > 0, '而是 yield 等下一帧');

    // 装载是异步的：等它落地，再跑一次这块积木
    for (let i = 0; i < 40 && !utility.stackFrame.gandiSceneLoading.done; i++) {
        // eslint-disable-next-line no-await-in-loop
        await settle(10);
    }
    ext.loadSceneThen({SCENE: sceneB}, utility);
    t.equal(branches, 1, '装好之后跑分支');
    t.equal(ext.isSceneLoaded({SCENE: sceneB}), true, '场景确实装回来了');
    t.equal(runtime.scenes.get(sceneB).state, 'dormant', '装回来是休眠态');

    // 场景不存在时不能把脚本永远卡在这块积木上
    const missing = {stackFrame: {}, yield: () => undefined, startBranch: () => undefined};
    ext.loadSceneThen({SCENE: '没有这个场景'}, missing);
    t.equal(missing.stackFrame.gandiSceneLoading.done, true, '场景不存在时立刻放行');
});

test('扩展被重新实例化之后，「当场景开始，带参数」只发一次', async t => {
    /*
     * vm.addScene 到第二个场景时会自动 loadExtensionURL('gandiScene')，而
     * registerExtension 对已经装着的扩展走的是「换掉旧实例」那一支 —— 也就是说
     * 一个 runtime 上会先后存在好几个扩展实例。
     *
     * 触发已经收回 SceneManager，扩展不再往 runtime 上挂监听，所以下面两条监听数
     * 断言现在是「一条都不该有」；留着是防回头又在扩展里搭一条会泄漏的桥。
     * 真正管用的是最后那条 `fired === 2`：管理器每次切换只发一遍。
     */
    const {vm, runtime, sceneA, sceneB, spriteA} = await makeFixture();
    spriteA.createVariable('v-count', 'runs', '');
    spriteA.variables['v-count'].value = '';
    addHatParamScript(spriteA, 'c', 'gandiScene_whenSceneStartsWithParam', null, 'PARAMS', 'v-count');

    const beforeSwitched = runtime.listenerCount('SCENE_SWITCHED');
    const beforeState = runtime.listenerCount('SCENE_STATE_UPDATE');
    // 再装一遍：扩展管理器会 new 一个新实例顶上去
    await vm.extensionManager.loadExtensionURL('gandiScene');
    await settle();
    t.equal(runtime.listenerCount('SCENE_SWITCHED'), beforeSwitched, 'SCENE_SWITCHED 的监听数没有涨');
    t.equal(runtime.listenerCount('SCENE_STATE_UPDATE'), beforeState, 'SCENE_STATE_UPDATE 的监听数没有涨');

    let fired = 0;
    const ext = runtime.ext_gandiScene;
    const real = runtime.startHatsWithParams.bind(runtime);
    runtime.startHatsWithParams = (hat, data, target, sceneId) => {
        if (hat === 'gandiScene_whenSceneStartsWithParam') fired++;
        return real(hat, data, target, sceneId);
    };
    ext.switchToWithParam({SCENE: sceneB, KEY: '关卡', VALUE: '1'});
    step(runtime, 3);
    ext.switchToWithParam({SCENE: sceneA, KEY: '关卡', VALUE: '2'});
    step(runtime, 3);
    runtime.startHatsWithParams = real;

    t.equal(fired, 2, '两次切换 → hat 各发一次，没有重复');
    t.equal(spriteA.variables['v-count'].value, '{"关卡":"2"}', '脚本收到的是最后一次的参数');
});

// ----------------------------------------------------------------------
// 场景管理器还没有的动词
// ----------------------------------------------------------------------

test('场景管理器缺动词时积木只是不做事，不抛异常', async t => {
    const {ext, scenes, sceneB} = await makeFixture();
    const removed = {};
    ['startScene', 'stopScene', 'pauseScene', 'resumeScene', 'showScene', 'unloadScene',
        'unloadIdleScenes', 'isSceneLoaded', 'setSceneReceivesInput'].forEach(verb => {
        removed[verb] = scenes[verb];
        scenes[verb] = undefined;
    });

    t.doesNotThrow(() => {
        ext.runScene({SCENE: sceneB});
        ext.runScenes({SCENE1: sceneB});
        ext.stopScene({SCENE: sceneB});
        ext.pauseScene({SCENE: sceneB});
        ext.resumeScene({SCENE: sceneB});
        ext.showScene({SCENE: sceneB});
        ext.unloadScene({SCENE: sceneB});
        ext.unloadScenes({SCENE1: sceneB});
        ext.unloadIdleScenes();
        ext.setSceneInput({SCENE: sceneB, ONOFF: 'on'});
    }, '缺动词时全部安静地什么都不做');
    t.equal(ext.isSceneLoaded({SCENE: sceneB}), false, '缺 isSceneLoaded 时返回假');

    Object.keys(removed).forEach(verb => {
        scenes[verb] = removed[verb];
    });
});
