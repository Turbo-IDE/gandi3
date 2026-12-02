const {test} = require('tap');
const fs = require('fs');
const path = require('path');
const VirtualMachine = require('../../src/virtual-machine');

const fixture = fs.readFileSync(path.join(__dirname, '../fixtures/default.sb3'));

/* 一个空角色；名字带 `#modules/` 前缀就是模块（VM 按创建时的名字认） */
const blankSprite = (name, costume) => JSON.stringify({
    isStage: false,
    name,
    variables: {},
    lists: {},
    broadcasts: {},
    blocks: {},
    comments: {},
    currentCostume: 0,
    costumes: [costume],
    sounds: [],
    volume: 100,
    visible: true,
    x: 0,
    y: 0,
    size: 100,
    direction: 90,
    draggable: false,
    rotationStyle: 'all around'
});

// 面板这一份里舞台也算一个，排第一
const names = vm => vm.runtime.scenes.editingPanelTargets().filter(t => !t.isStage).map(t => t.getName());

test('模块拖到普通角色上面，存盘再打开还在上面', async t => {
    const vm = new VirtualMachine();
    await vm.loadProject(fixture);
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const costume = JSON.parse(JSON.stringify(sprite.getCostumes()[0]));
    delete costume.asset;
    delete costume.skinId;

    await vm.addSprite(blankSprite('#modules/工具', costume));
    await vm.addSprite(blankSprite('角色2', costume));
    const module = vm.runtime.targets.find(target => target.getName() === '#modules/工具');
    t.ok(module && module.isModule, '建出来的是模块');

    // 面板里：角色1、模块、角色2 → 把模块拖到最上面
    const before = names(vm);
    t.same(before, ['Sprite1', '#modules/工具', '角色2'], '拖之前');
    vm.reorderTarget(2, 1);
    t.same(names(vm), ['#modules/工具', 'Sprite1', '角色2'], '拖到最上面');

    const saved = JSON.parse(vm.toJSON());
    t.equal(saved.targets[0].isStage, true, '舞台还是第一个');
    t.same(saved.targets.slice(1).map(target => target.name), ['#modules/工具', 'Sprite1', '角色2'],
        '文件里就是这个顺序');
    // 图层下标要有渲染器才写，见浏览器探针 module-order.mjs

    const again = new VirtualMachine();
    await again.loadProject(JSON.stringify(saved));
    t.same(names(again), ['#modules/工具', 'Sprite1', '角色2'], '重新打开顺序不变');

    // 挪到中间也一样
    vm.reorderTarget(1, 2);
    const middle = JSON.parse(vm.toJSON());
    t.same(middle.targets.slice(1).map(target => target.name), ['Sprite1', '#modules/工具', '角色2'],
        '夹在中间也按原位置写');
    t.end();
});
