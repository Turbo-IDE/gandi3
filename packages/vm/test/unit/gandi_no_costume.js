const test = require('tap').test;
const path = require('path');
const crypto = require('crypto');
const JSZip = require('@turbowarp/jszip');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const emptyCostume = require('../../src/serialization/empty-costume');

/*
 * 零造型：一张造型都没有的角色（和没有背景的舞台）是合法状态。
 *
 * 范本是 gandi_asset_library.js：无渲染器的 VM，loadProject 一个 sb3。皮肤那一半拿一个记账用的
 * 假渲染器验（谁穿着哪张皮肤），真渲染器的空皮肤在 scratch-render/test/unit/EmptySkinTests.js。
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');
const decoder = new TextDecoder();
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const originals = vm => vm.runtime.scenes.allOriginalTargets();
const spriteNamed = (vm, name) => originals(vm).find(target => target.sprite.name === name);
const stageOf = vm => vm.runtime.getTargetForStage();

const loadDefault = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    return vm;
};

// 把一个角色（或舞台）的造型删光
const deleteAllCostumes = target => {
    while (target.sprite.costumes.length > 0) target.deleteCostume(0);
};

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

// 换了作品以后，上一份作品里的素材字节还得拿得到（纯 JSON 装载时没有 zip）
const stubStorage = (vm, from) => {
    const known = new Map();
    originals(from).forEach(target => {
        target.sprite.costumes.concat(target.sprite.sounds).forEach(item => {
            if (item.asset) known.set(item.asset.assetId, item.asset);
        });
    });
    vm.runtime.storage.load = (assetType, md5) => Promise.resolve(known.get(md5) || null);
};

/**
 * 记账用的假渲染器：只记每个 drawable 穿着哪张皮肤。
 * @param {boolean} withEmptySkin 有没有空皮肤这个接口（别的渲染器没有）
 * @returns {object} 渲染器
 */
const makeRenderer = withEmptySkin => {
    let next = 1;
    const skins = new Map();
    const impl = {
        skins,
        EMPTY: 9000,
        createDrawable: () => next++,
        destroyDrawable: id => {
            skins.delete(id);
        },
        updateDrawableSkinId: (id, skinId) => {
            skins.set(id, skinId);
        },
        getFencedPositionOfDrawable: (id, position) => position,
        getCurrentSkinSize: () => [0, 0],
        draw: () => {}
    };
    if (withEmptySkin) impl.getEmptySkinId = () => impl.EMPTY;
    return new Proxy(impl, {
        get: (target, key) => (key in target ? target[key] : () => {})
    });
};

// ----------------------------------------------------------------------
// 搭脚本
// ----------------------------------------------------------------------

let blockSeq = 0;
const nextId = () => `nc-${++blockSeq}`;

/**
 * 建一块积木。inputs 的值：字符串 / 数字是字面量（配 text / math_number 的 shadow），
 * {menu, field, value} 是下拉菜单的 shadow，{opcode, fields, inputs} 是嵌进去的报告积木。
 * @param {object} target 角色
 * @param {object} spec {opcode, fields, inputs}
 * @param {?string} parent 父积木 id
 * @returns {string} 积木 id
 */
const makeBlock = (target, spec, parent) => {
    const id = nextId();
    const inputs = {};
    Object.keys(spec.inputs || {}).forEach(name => {
        const value = spec.inputs[name];
        let child;
        let shadow = null;
        if (typeof value === 'number') {
            child = shadow = makeBlock(target, {opcode: 'math_number', fields: {NUM: value}, shadow: true}, id);
        } else if (typeof value === 'string') {
            child = shadow = makeBlock(target, {opcode: 'text', fields: {TEXT: value}, shadow: true}, id);
        } else if (value.menu) {
            child = shadow = makeBlock(target,
                {opcode: value.menu, fields: {[value.field]: value.value}, shadow: true}, id);
        } else {
            child = makeBlock(target, value, id);
        }
        inputs[name] = {name, block: child, shadow};
    });
    const fields = {};
    Object.keys(spec.fields || {}).forEach(name => {
        const value = spec.fields[name];
        fields[name] = (value && typeof value === 'object') ?
            Object.assign({name}, value) : {name, value};
    });
    target.blocks.createBlock({
        id,
        opcode: spec.opcode,
        inputs,
        fields,
        next: null,
        parent: parent || null,
        shadow: Boolean(spec.shadow),
        topLevel: false
    });
    return id;
};

/**
 * 「当绿旗被点击」下面挂一串积木。
 * @param {object} target 角色
 * @param {Array<object>} steps 积木
 */
const addFlagScript = (target, steps) => {
    const hat = nextId();
    target.blocks.createBlock({
        id: hat, opcode: 'event_whenflagclicked', inputs: {}, fields: {}, next: null, parent: null,
        shadow: false, topLevel: true
    });
    let previous = hat;
    steps.forEach(spec => {
        const id = makeBlock(target, spec, previous);
        target.blocks.getBlock(previous).next = id;
        previous = id;
    });
    target.blocks.resetCache();
};

const setVar = (target, name, reporter) => {
    const id = `var-${name}`;
    if (!target.variables[id]) target.createVariable(id, name, '');
    return {
        opcode: 'data_setvariableto',
        fields: {VARIABLE: {value: name, id, variableType: ''}},
        inputs: {VALUE: reporter}
    };
};
const valueOf = (target, name) => target.variables[`var-${name}`].value;

const costumeNumberName = which => ({opcode: 'looks_costumenumbername', fields: {NUMBER_NAME: which}});
const backdropNumberName = which => ({opcode: 'looks_backdropnumbername', fields: {NUMBER_NAME: which}});
const sensingOf = (property, object) => ({
    opcode: 'sensing_of',
    fields: {PROPERTY: property},
    inputs: {OBJECT: {menu: 'sensing_of_object_menu', field: 'OBJECT', value: object}}
});
const touching = what => ({
    opcode: 'sensing_touchingobject',
    inputs: {TOUCHINGOBJECTMENU: {menu: 'sensing_touchingobjectmenu', field: 'TOUCHINGOBJECTMENU', value: what}}
});

// 外观 / 运动 / 侦测里和造型沾边的积木各来一块，结果存进变量
const buildScript = sprite => {
    addFlagScript(sprite, [
        setVar(sprite, 'num', costumeNumberName('number')),
        setVar(sprite, 'name', costumeNumberName('name')),
        setVar(sprite, 'bnum', backdropNumberName('number')),
        setVar(sprite, 'bname', backdropNumberName('name')),
        {opcode: 'looks_nextcostume'},
        {opcode: 'looks_switchcostumeto',
            inputs: {COSTUME: {menu: 'looks_costume', field: 'COSTUME', value: 'costume2'}}},
        {opcode: 'looks_switchcostumeto', inputs: {COSTUME: 3}},
        {opcode: 'looks_nextbackdrop'},
        {opcode: 'looks_switchbackdropto',
            inputs: {BACKDROP: {menu: 'looks_backdrops', field: 'BACKDROP', value: 'next backdrop'}}},
        {opcode: 'looks_switchbackdropto',
            inputs: {BACKDROP: {menu: 'looks_backdrops', field: 'BACKDROP', value: 'random backdrop'}}},
        setVar(sprite, 'num2', costumeNumberName('number')),
        setVar(sprite, 'name2', costumeNumberName('name')),
        {opcode: 'looks_setsizeto', inputs: {SIZE: 30}},
        {opcode: 'looks_changesizeby', inputs: {CHANGE: 5}},
        setVar(sprite, 'size', {opcode: 'looks_size'}),
        {opcode: 'motion_gotoxy', inputs: {X: 10, Y: 20}},
        {opcode: 'motion_pointindirection', inputs: {DIRECTION: 0}},
        {opcode: 'motion_movesteps', inputs: {STEPS: 5}},
        {opcode: 'motion_ifonedgebounce'},
        setVar(sprite, 'y', {opcode: 'motion_yposition'}),
        {opcode: 'looks_hide'},
        {opcode: 'looks_show'},
        {opcode: 'looks_say', inputs: {MESSAGE: '你好'}},
        {opcode: 'looks_seteffectto', fields: {EFFECT: 'GHOST'}, inputs: {VALUE: 50}},
        setVar(sprite, 'touchMouse', touching('_mouse_')),
        setVar(sprite, 'touchEdge', touching('_edge_')),
        setVar(sprite, 'touchSprite', touching('别人')),
        setVar(sprite, 'touchColor', {
            opcode: 'sensing_touchingcolor',
            inputs: {COLOR: {menu: 'colour_picker', field: 'COLOUR', value: '#ff0000'}}
        }),
        setVar(sprite, 'distance', {
            opcode: 'sensing_distanceto',
            inputs: {DISTANCETOMENU: {menu: 'sensing_distancetomenu', field: 'DISTANCETOMENU', value: '_mouse_'}}
        }),
        setVar(sprite, 'ofNum', sensingOf('costume #', sprite.sprite.name)),
        setVar(sprite, 'ofName', sensingOf('costume name', sprite.sprite.name)),
        setVar(sprite, 'ofBNum', sensingOf('backdrop #', '_stage_')),
        setVar(sprite, 'ofBName', sensingOf('backdrop name', '_stage_')),
        {opcode: 'control_create_clone_of',
            inputs: {CLONE_OPTION: {menu: 'control_create_clone_of_menu', field: 'CLONE_OPTION', value: '_myself_'}}},
        setVar(sprite, 'done', 1)
    ]);
};

const runFlag = vm => {
    const errors = [];
    const onError = error => errors.push(error);
    vm.runtime.on('RUNTIME_ERROR', onError);
    vm.greenFlag();
    const compiled = vm.runtime.threads.map(thread => Boolean(thread.isCompiled));
    for (let i = 0; i < 10; i++) vm.runtime._step();
    return {errors, compiled};
};

// ----------------------------------------------------------------------
// 删到零、加回来
// ----------------------------------------------------------------------

test('最后一张造型可以删：角色和舞台都能删到零，下标留在 0', async t => {
    const vm = await loadDefault();
    const sprite = spriteNamed(vm, 'Sprite1');
    const stage = stageOf(vm);

    t.equal(sprite.sprite.costumes.length, 2);
    sprite.setCostume(1);
    t.ok(sprite.deleteCostume(1), '删第二张');
    const last = sprite.deleteCostume(0);
    t.ok(last, '最后一张不再被拒绝');
    t.equal(sprite.sprite.costumes.length, 0);
    t.equal(sprite.currentCostume, 0);
    t.equal(sprite.getCurrentCostume(), null);
    t.equal(sprite.deleteCostume(0), null, '已经没有了，再删是越界');

    const backdrop = stage.deleteCostume(0);
    t.ok(backdrop, '舞台最后一张背景也能删');
    t.equal(stage.sprite.costumes.length, 0);
    t.equal(stage.currentCostume, 0);

    // 零造型下换造型是空操作，下标不会变成 NaN / -1
    [1, -1, 5, NaN, Infinity].forEach(index => {
        sprite.setCostume(index);
        t.equal(sprite.currentCostume, 0, `setCostume(${index})`);
    });
    t.equal(sprite.getCostumeIndexByName('costume1'), -1);
    t.equal(sprite.reorderCostume(0, 1), false);
    t.doesNotThrow(() => sprite.renameCostume(0, 'x'));
    t.doesNotThrow(() => sprite.setSize(40));
    t.equal(sprite.size, 40);

    // 加回第一张：下标 0，就是它
    sprite.addCostume(last);
    t.equal(sprite.sprite.costumes.length, 1);
    t.equal(sprite.currentCostume, 0);
    t.equal(sprite.getCurrentCostume(), last);
    t.end();
});

test('vm.deleteCostume：删最后一张返回撤销函数，撤销后造型回来', async t => {
    const vm = await loadDefault();
    const sprite = spriteNamed(vm, 'Sprite1');
    vm.setEditingTarget(sprite.id);
    vm.deleteCostume(1);
    const only = sprite.sprite.costumes[0];
    const restore = vm.deleteCostume(0);
    t.type(restore, 'function');
    t.equal(sprite.sprite.costumes.length, 0);
    t.equal(vm.getCostume(0), null, '零造型下取造型数据不抛');
    // 角色栏拿到的数据：没有当前造型
    const json = sprite.toJSON();
    t.equal(json.costumeCount, 0);
    t.equal(json.currentCostume, 0);
    t.equal(typeof json.costume, 'undefined');
    restore();
    t.equal(sprite.sprite.costumes[0], only);
    t.equal(sprite.currentCostume, 0);
    t.end();
});

test('皮肤：零造型穿空皮肤，克隆体跟着换；加回造型后本体和克隆体都换回来', async t => {
    const vm = await loadDefault();
    const runtime = vm.runtime;
    const renderer = makeRenderer(true);
    runtime.renderer = renderer;
    const sprite = spriteNamed(vm, 'Sprite1');
    const stage = stageOf(vm);
    sprite.sprite.costumes.forEach((costume, index) => {
        costume.skinId = 100 + index;
    });
    stage.sprite.costumes[0].skinId = 200;
    runtime.targets.forEach(target => target.attachToStage());

    t.equal(renderer.skins.get(sprite.drawableID), 100);
    const clone = sprite.makeClone();
    runtime.addTarget(clone);
    clone.setCostume(1);
    t.equal(renderer.skins.get(clone.drawableID), 101);

    const second = sprite.deleteCostume(1);
    const first = sprite.deleteCostume(0);
    t.equal(renderer.skins.get(sprite.drawableID), renderer.EMPTY, '本体穿空皮肤');
    t.equal(renderer.skins.get(clone.drawableID), renderer.EMPTY, '克隆体也换成空皮肤');
    t.equal(clone.currentCostume, 0);

    // 零造型下再克隆：照常，克隆体同样是空皮肤
    const clone2 = sprite.makeClone();
    runtime.addTarget(clone2);
    t.ok(clone2, '零造型的角色能克隆');
    t.equal(renderer.skins.get(clone2.drawableID), renderer.EMPTY);

    // 休眠再唤醒（切场景走的就是这一对）
    sprite.detachFromStage();
    t.doesNotThrow(() => sprite.attachToStage());
    t.equal(renderer.skins.get(sprite.drawableID), renderer.EMPTY);

    stage.deleteCostume(0);
    t.equal(renderer.skins.get(stage.drawableID), renderer.EMPTY, '舞台没有背景也是空皮肤');

    sprite.addCostume(first);
    t.equal(renderer.skins.get(sprite.drawableID), 100, '加回第一张，本体换上它');
    t.equal(renderer.skins.get(clone.drawableID), 100, '克隆体也换上');
    t.equal(renderer.skins.get(clone2.drawableID), 100);
    sprite.addCostume(second);
    t.equal(renderer.skins.get(sprite.drawableID), 100, '再加一张不换当前造型');

    // 造型有了但皮肤还没建好：先穿空皮肤，不把 undefined 交给渲染器
    deleteAllCostumes(sprite);
    sprite.addCostume({name: '还在装', skinId: null});
    t.equal(renderer.skins.get(sprite.drawableID), renderer.EMPTY);
    t.end();
});

test('没有空皮肤接口的渲染器：不抛', async t => {
    const vm = await loadDefault();
    const runtime = vm.runtime;
    const renderer = makeRenderer(false);
    runtime.renderer = renderer;
    const sprite = spriteNamed(vm, 'Sprite1');
    sprite.sprite.costumes.forEach((costume, index) => {
        costume.skinId = 100 + index;
    });
    runtime.targets.forEach(target => target.attachToStage());
    t.doesNotThrow(() => deleteAllCostumes(sprite));
    t.equal(typeof renderer.skins.get(sprite.drawableID), 'undefined');
    t.doesNotThrow(() => sprite.updateAllDrawableProperties());
    t.end();
});

// ----------------------------------------------------------------------
// 积木：解释器与编译器
// ----------------------------------------------------------------------

const EXPECT_EMPTY = {
    num: 0, name: '', bnum: 0, bname: '', num2: 0, name2: '',
    size: 35, y: 25,
    touchMouse: false, touchEdge: false, touchSprite: false, touchColor: false,
    ofNum: 0, ofName: '', ofBNum: 0, ofBName: '',
    done: 1
};

[false, true].forEach(compiled => {
    const mode = compiled ? '编译器' : '解释器';

    test(`积木在零造型下不抛错、返回约定值（${mode}）`, async t => {
        const vm = await loadDefault();
        if (compiled) vm.setCompilerOptions({enabled: true});
        const sprite = spriteNamed(vm, 'Sprite1');
        const stage = stageOf(vm);
        buildScript(sprite);
        const removed = sprite.sprite.costumes.slice();
        deleteAllCostumes(sprite);
        deleteAllCostumes(stage);

        const result = runFlag(vm);
        t.same(result.errors, [], '没有运行时错误');
        t.same(result.compiled, [compiled], `脚本走的是${mode}`);
        Object.keys(EXPECT_EMPTY).forEach(name => {
            t.strictSame(valueOf(sprite, name), EXPECT_EMPTY[name], name);
        });
        t.type(valueOf(sprite, 'distance'), 'number');
        t.equal(sprite.currentCostume, 0);
        t.equal(stage.currentCostume, 0);
        t.equal(sprite.sprite.clones.length, 2, '克隆照常');
        t.equal(sprite.visible, true);
        t.equal(sprite.effects.ghost, 50);

        // 加回造型：同一条脚本（编译产物也是同一份）读到的就是正常的值
        removed.forEach(costume => sprite.addCostume(costume));
        vm.runtime.stopAll();
        const again = runFlag(vm);
        t.same(again.errors, []);
        t.equal(valueOf(sprite, 'num'), 1);
        t.equal(valueOf(sprite, 'name'), 'costume1');
        // 下一个造型 → costume2；换成 costume2；换成第 3 张绕回 costume1
        t.equal(valueOf(sprite, 'num2'), 1);
        t.equal(valueOf(sprite, 'name2'), 'costume1');
        t.equal(valueOf(sprite, 'ofNum'), 1);
        t.equal(valueOf(sprite, 'ofName'), 'costume1');
        t.equal(valueOf(sprite, 'ofBNum'), 0, '舞台还是没有背景');
        t.equal(valueOf(sprite, 'ofBName'), '');
        vm.runtime.stopAll();
        t.end();
    });
});

test('外观积木的小工具：造型信息、数量、当前造型', async t => {
    const vm = await loadDefault();
    const sprite = spriteNamed(vm, 'Sprite1');
    const stage = stageOf(vm);
    const looks = vm.runtime.ext_scratch3_looks;
    deleteAllCostumes(sprite);
    deleteAllCostumes(stage);
    t.equal(looks._costumeNumber(sprite), 0);
    t.equal(looks._costumeName(sprite), '');
    t.equal(looks._costumeInfo(sprite, '_current_', 'name'), '');
    t.equal(looks._costumeInfo(sprite, '_current_', 'width'), 0);
    t.equal(looks._costumeInfo(sprite, 1, 'number'), 0);
    // 编译产物把「当前造型」直接传进来
    t.equal(looks._costumeProperty(sprite.getCostumes()[sprite.currentCostume], 0, 'width'), 0);
    t.equal(looks._costumeProperty(sprite.getCostumes()[sprite.currentCostume], 0, 'name'), '');
    t.equal(looks._costumeCount(sprite, 'costume'), 0);
    t.equal(looks._costumeCount(sprite, 'backdrop'), 0);
    t.same(looks._setCostume(sprite, 'next costume'), []);
    t.same(looks._setBackdrop(stage, 'next backdrop'), [], '没有背景可换，不发帽子');
    t.same(looks._setBackdrop(stage, 2), []);
    t.end();
});

// ----------------------------------------------------------------------
// 占位造型
// ----------------------------------------------------------------------

test('占位造型：字节的 md5 就是写出去的 assetId；只认记号加 md5', t => {
    const desc = emptyCostume.placeholderFileDesc();
    const md5 = crypto.createHash('md5').update(Buffer.from(desc.fileContent))
        .digest('hex');
    t.equal(md5, emptyCostume.PLACEHOLDER_ASSET_ID);
    t.equal(desc.fileName, `${md5}.svg`);

    const placeholder = emptyCostume.placeholderCostumeJSON();
    t.equal(placeholder.name, '__empty__');
    t.same(placeholder.gandi, {placeholder: true});
    t.ok(emptyCostume.isPlaceholderCostume(placeholder));
    t.ok(JSON.stringify(placeholder).includes(emptyCostume.PLACEHOLDER_JSON_MARK));

    // 用户自己的：同名、同图，但没有记号
    const mine = Object.assign({}, placeholder);
    delete mine.gandi;
    t.notOk(emptyCostume.isPlaceholderCostume(mine), '同名同图但没有记号的不算');
    // 别的编辑器里画过了：记号还在，图变了
    t.notOk(emptyCostume.isPlaceholderCostume(Object.assign({}, placeholder, {assetId: 'a'.repeat(32)})),
        '有记号但图不是那张的不算');
    t.notOk(emptyCostume.isPlaceholderCostume(Object.assign({}, placeholder, {gandi: {placeholder: 'true'}})));
    t.notOk(emptyCostume.isPlaceholderCostume(null));

    // 占位造型夹在别的造型中间：丢掉它，当前造型的下标跟着挪
    const real = name => ({name, assetId: 'b'.repeat(32), md5ext: `${'b'.repeat(32)}.svg`, dataFormat: 'svg'});
    const target = {costumes: [real('a'), placeholder, real('b')], currentCostume: 2};
    t.equal(emptyCostume.stripPlaceholderCostumes(target), true);
    t.same(target.costumes.map(costume => costume.name), ['a', 'b']);
    t.equal(target.currentCostume, 1);
    const pointing = {costumes: [real('a'), placeholder], currentCostume: 1};
    emptyCostume.stripPlaceholderCostumes(pointing);
    t.equal(pointing.currentCostume, 0, '原来指着占位那张：退到最后一张');
    const only = {costumes: [placeholder], currentCostume: 0};
    emptyCostume.stripPlaceholderCostumes(only);
    t.same(only.costumes, []);
    t.equal(only.currentCostume, 0);
    const untouched = {costumes: [mine], currentCostume: 0};
    t.equal(emptyCostume.stripPlaceholderCostumes(untouched), false);
    t.equal(untouched.costumes.length, 1);

    // 空数组补占位：只在真有空数组时才解析文本
    const text = '{"targets":[{"costumes":[]}]}';
    t.ok(emptyCostume.isPlaceholderCostume(JSON.parse(emptyCostume.padEmptyCostumesInText(text)).targets[0].costumes[0]));
    const plain = '{"targets":[{"costumes":[{"name":"a"}]}]}';
    t.equal(emptyCostume.padEmptyCostumesInText(plain), plain);
    const buffer = new Uint8Array(4);
    t.equal(emptyCostume.padEmptyCostumesInText(buffer), buffer, '不是文本原样返回');
    t.end();
});

test('存盘：零造型的角色和舞台各写一张占位造型，文件进 zip；读回来还原成零造型，往返稳定', async t => {
    const vm = await loadDefault();
    const sprite = spriteNamed(vm, 'Sprite1');
    const stage = stageOf(vm);
    deleteAllCostumes(sprite);
    deleteAllCostumes(stage);

    const files = vm.saveProjectSb3DontZip();
    const json = JSON.parse(decoder.decode(files['project.json']));
    json.targets.forEach(target => {
        t.equal(target.costumes.length, 1, `${target.name} 写了一张`);
        t.ok(emptyCostume.isPlaceholderCostume(target.costumes[0]));
        t.equal(target.costumes[0].name, '__empty__');
        t.equal(target.costumes[0].md5ext, emptyCostume.PLACEHOLDER_MD5EXT);
        t.equal(target.currentCostume, 0);
    });
    t.ok(files[emptyCostume.PLACEHOLDER_MD5EXT], '占位造型的文件在 zip 里');
    t.equal(decoder.decode(files[emptyCostume.PLACEHOLDER_MD5EXT]), emptyCostume.PLACEHOLDER_SVG);
    // 别的编辑器的校验（scratch-parser 的 schema 要求至少一张造型）过得去
    await t.resolves(vm.validateProject(json));

    const vm2 = makeTestVM();
    await vm2.loadProject(await packProject(vm));
    const sprite2 = spriteNamed(vm2, 'Sprite1');
    const stage2 = stageOf(vm2);
    t.equal(sprite2.sprite.costumes.length, 0, '读回来是零造型');
    t.equal(sprite2.currentCostume, 0);
    t.equal(stage2.sprite.costumes.length, 0);
    t.equal(stage2.currentCostume, 0);
    await settle();
    t.notOk(vm2.runtime.library.list().some(entry => entry.name === '__empty__'), '占位造型不进资源库');

    const again = JSON.parse(vm2.toJSON());
    t.same(again.targets.map(target => target.costumes), json.targets.map(target => target.costumes),
        '再存一次，造型段一模一样');
    t.same(again.targets.map(target => target.currentCostume), [0, 0]);

    // 加回一张再存：占位造型不再出现
    const vm3 = await loadDefault();
    const donor = spriteNamed(vm3, 'Sprite1').sprite.costumes[0];
    sprite2.addCostume(Object.assign({}, donor));
    const third = JSON.parse(vm2.toJSON());
    const spriteJson = third.targets.find(target => !target.isStage);
    t.equal(spriteJson.costumes.length, 1);
    t.notOk(emptyCostume.isPlaceholderCostume(spriteJson.costumes[0]));
    t.end();
});

test('用户自己叫 __empty__ 的造型不会被误删（哪怕图就是那张空 SVG）', async t => {
    const vm = await loadDefault();
    const sprite = spriteNamed(vm, 'Sprite1');
    const stage = stageOf(vm);
    // default.sb3 的背景正好就是那张空 SVG（cd21…），改成同名
    t.equal(stage.sprite.costumes[0].assetId, emptyCostume.PLACEHOLDER_ASSET_ID);
    stage.renameCostume(0, '__empty__');
    sprite.renameCostume(1, '__empty__');
    sprite.setCostume(1);

    const vm2 = makeTestVM();
    await vm2.loadProject(await packProject(vm));
    const stage2 = stageOf(vm2);
    const sprite2 = spriteNamed(vm2, 'Sprite1');
    t.equal(stage2.sprite.costumes.length, 1, '舞台那张还在');
    t.equal(stage2.sprite.costumes[0].name, '__empty__');
    t.same(sprite2.sprite.costumes.map(costume => costume.name), ['costume1', '__empty__']);
    t.equal(sprite2.currentCostume, 1);

    // 别的编辑器另存时把记号丢了：回来就是一张普通的空白造型，留着
    const vm3 = await loadDefault();
    deleteAllCostumes(spriteNamed(vm3, 'Sprite1'));
    const vm4 = makeTestVM();
    await vm4.loadProject(await packProject(vm3, json => {
        json.targets.forEach(target => target.costumes.forEach(costume => delete costume.gandi));
    }));
    const sprite4 = spriteNamed(vm4, 'Sprite1');
    t.equal(sprite4.sprite.costumes.length, 1);
    t.equal(sprite4.sprite.costumes[0].name, '__empty__');
    t.end();
});

test('作品 JSON 里写着空的造型数组：照样能装', async t => {
    const source = await loadDefault();
    const json = JSON.parse(source.toJSON());
    json.targets.find(target => !target.isStage).costumes = [];
    json.targets.find(target => target.isStage).costumes = [];

    const vm = makeTestVM();
    stubStorage(vm, source);
    await vm.loadProject(JSON.stringify(json));
    t.equal(spriteNamed(vm, 'Sprite1').sprite.costumes.length, 0);
    t.equal(stageOf(vm).sprite.costumes.length, 0);

    // 以对象的形式给也一样
    const vm2 = makeTestVM();
    stubStorage(vm2, source);
    await vm2.loadProject(json);
    t.equal(spriteNamed(vm2, 'Sprite1').sprite.costumes.length, 0);
    t.end();
});

// ----------------------------------------------------------------------
// 新建、复制、.sprite3、场景
// ----------------------------------------------------------------------

test('新建零造型的角色；复制它；导出 .sprite3 再导入', async t => {
    const vm = await loadDefault();
    await vm.addSprite(JSON.stringify({
        name: '空角色',
        isStage: false,
        x: 0,
        y: 0,
        visible: true,
        size: 100,
        rotationStyle: 'all around',
        direction: 90,
        draggable: false,
        currentCostume: 0,
        blocks: {},
        variables: {},
        costumes: [],
        sounds: []
    }));
    const empty = spriteNamed(vm, '空角色');
    t.ok(empty, '建出来了');
    t.equal(empty.sprite.costumes.length, 0);
    t.equal(empty.currentCostume, 0);

    await vm.duplicateSprite(empty.id);
    const copy = originals(vm).find(target => target !== empty && target.sprite.name.indexOf('空角色') === 0);
    t.ok(copy, '复制出来了');
    t.equal(copy.sprite.costumes.length, 0);
    t.equal(copy.currentCostume, 0);

    const sprite3 = await vm.exportSprite(empty.id, 'nodebuffer');
    const zip = await JSZip.loadAsync(sprite3);
    const spriteJson = JSON.parse(await zip.file('sprite.json').async('string'));
    t.equal(spriteJson.costumes.length, 1);
    t.ok(emptyCostume.isPlaceholderCostume(spriteJson.costumes[0]), '.sprite3 里是占位造型');
    t.ok(zip.file(emptyCostume.PLACEHOLDER_MD5EXT), '.sprite3 里带着那张图');

    const vm2 = await loadDefault();
    await vm2.addSprite(sprite3);
    const imported = spriteNamed(vm2, '空角色');
    t.ok(imported, '导入了');
    t.equal(imported.sprite.costumes.length, 0, '导入后还是零造型');
    t.equal(imported.currentCostume, 0);

    // 有造型的角色导出时不带占位
    const normal = JSON.parse(vm.toJSON(spriteNamed(vm, 'Sprite1').id));
    t.notOk(normal.costumes.some(emptyCostume.isPlaceholderCostume));
    t.end();
});

test('别的场景里的零造型角色：存盘、回读、卸载再装回都是零造型', async t => {
    const vm = await loadDefault();
    const scenes = vm.runtime.scenes;
    const stageJson = JSON.parse(vm.toJSON()).targets.find(target => target.isStage);
    // 新场景的舞台一张背景都没有
    const id = await vm.addScene('关卡', Object.assign({}, stageJson, {
        variables: {}, lists: {}, broadcasts: {}, costumes: [], currentCostume: 0
    }));
    await settle();
    const dormantStage = scenes.get(id).targets.find(target => target.isStage);
    t.equal(dormantStage.sprite.costumes.length, 0, '场景的舞台没有背景');

    const files = vm.saveProjectSb3DontZip();
    const json = JSON.parse(decoder.decode(files['project.json']));
    const sceneJson = json.scenes.find(scene => scene.id === id);
    t.ok(emptyCostume.isPlaceholderCostume(sceneJson.targets[0].costumes[0]), '场景里写的是占位造型');
    t.ok(files[emptyCostume.PLACEHOLDER_MD5EXT], '文件在 zip 里（只有别的场景用到它）');

    const vm2 = makeTestVM();
    await vm2.loadProject(await packProject(vm));
    await settle();
    const scene2 = vm2.runtime.scenes.get(id);
    t.equal(scene2.targets.find(target => target.isStage).sprite.costumes.length, 0, '回读后还是没有背景');

    // 切过去、切回来：不抛
    t.doesNotThrow(() => vm2.switchScene(id));
    t.equal(vm2.runtime.getTargetForStage().sprite.costumes.length, 0);
    const entry = vm2.runtime.scenes.list().find(scene => scene.id !== id).id;
    t.doesNotThrow(() => vm2.switchScene(entry));

    // 卸载：只剩快照字符串，存盘时那张图照样要带；装回来还是零背景
    vm2.unloadScene(id);
    const unloadedFiles = vm2.saveProjectSb3DontZip();
    t.ok(unloadedFiles[emptyCostume.PLACEHOLDER_MD5EXT], '卸载了的场景用到占位造型，文件照样进 zip');
    await vm2.loadScene(id);
    t.equal(vm2.runtime.scenes.get(id).targets.find(target => target.isStage).sprite.costumes.length, 0);
    t.end();
});

test('扩展的停止回调读零造型角色的当前造型抛错：停止和绿旗照样走完，别的停止回调照样调', async t => {
    const vm = await loadDefault();
    const runtime = vm.runtime;
    const sprite = spriteNamed(vm, 'Sprite1');
    deleteAllCostumes(sprite);
    // 照 CCW「文字」扩展的写法：停止时给每个角色换回当前造型的皮肤
    runtime.on('PROJECT_STOP_ALL', () => {
        runtime.targets.forEach(target => target.getCostumes()[target.currentCostume].skinId);
    });
    let later = 0;
    runtime.on('PROJECT_STOP_ALL', () => {
        later++;
    });
    const clone = sprite.makeClone();
    runtime.addTarget(clone);
    let started = 0;
    runtime.startHats = (original => function (...args) {
        if (args[0] === 'event_whenflagclicked') started++;
        return original.apply(this, args);
    })(runtime.startHats);
    t.doesNotThrow(() => vm.greenFlag(), '绿旗不抛');
    t.equal(later, 1, '排在后面的停止回调也调到了');
    t.notOk(runtime.targets.includes(clone), '克隆体被清掉了');
    t.equal(started, 1, '绿旗的帽子照样启动');
    t.end();
});
