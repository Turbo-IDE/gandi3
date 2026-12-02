const test = require('tap').test;
const fs = require('fs');
const path = require('path');
const makeVM = require('../fixtures/make-test-vm');
const Blocks = require('../../src/engine/blocks');
const Runtime = require('../../src/engine/runtime');
const Scratch3Data = require('../../src/blocks/scratch3_data');

const fixture = fs.readFileSync(path.resolve(__dirname, '../fixtures/kinetic-lab.sb3'));
const checkbox = (id, value) => ({type: 'change', blockId: id, element: 'checkbox', newValue: value});
const variableEvent = (id, name) => ({type: 'var_create', varId: id, varName: name, varType: '', isLocal: false});
const addReporter = (vm, id, variableId, name) => {
    const block = {id, opcode: 'data_variable', fields: {VARIABLE: {name: 'VARIABLE', id: variableId, value: name}},
        inputs: {}, next: null, parent: null, topLevel: true, shadow: false};
    vm.runtime.flyoutBlocks.createBlock(JSON.parse(JSON.stringify(block)));
    vm.runtime.monitorBlocks.createBlock(JSON.parse(JSON.stringify(block)));
};

test('真实 kinetic-lab SB3 连续重开，晚到事件不能改变新工程', async t => {
    const vm = makeVM();
    t.teardown(() => vm.disposeAll());
    await vm.loadProject(fixture);
    const savedMonitors = JSON.parse(vm.toJSON()).monitors;
    t.equal(savedMonitors.length, 3);
    t.ok(savedMonitors.every(monitor => monitor.visible && monitor.x === 0 && monitor.y === 0), '遮挡位置是原 SB3 保存状态，不擅自隐藏');
    for (let round = 0; round < 3; round++) {
        const old = vm.captureFlyoutEventContext();
        const monitorId = savedMonitors[0].id;
        vm.runtime.flyoutBlocks.createBlock(JSON.parse(JSON.stringify(vm.runtime.monitorBlocks.getBlock(monitorId))));
        let duringLoad = false;
        vm.once('PROJECT_LOADING', () => {
            duringLoad = true;
            t.equal(vm.captureFlyoutEventContext(), null, '卸载开始前已无编辑上下文');
            t.doesNotThrow(() => vm.flyoutBlockListener(checkbox(monitorId, false), old));
            t.doesNotThrow(() => vm.monitorBlockListener(checkbox(monitorId, false), old));
            vm.flyoutBlockListener(variableEvent('stale-variable', '旧工程变量'), old);
        });
        await vm.loadProject(fixture);
        t.ok(duringLoad);
        t.equal(vm.isFlyoutEventContextCurrent(old), false, '相同 SB3/target id 仍是不同生命周期');
        const before = vm.toJSON();
        vm.flyoutBlockListener(checkbox(monitorId, false), old);
        vm.monitorBlockListener(checkbox(monitorId, false), old);
        vm.flyoutBlockListener(variableEvent('stale-variable', '旧工程变量'), old);
        vm.flyoutBlockListener({type: 'var_rename', varId: monitorId, newName: '旧事件改名'}, old);
        vm.flyoutBlockListener({type: 'var_delete', varId: monitorId}, old);
        vm.flyoutBlockListener({type: 'create', blockId: 'stale-block', xml: {outerHTML: '<block id="stale-block" type="motion_xposition"/>'}}, old);
        t.equal(vm.toJSON(), before, '晚到 change/create/var_create 对新工程零写入');
        t.notOk(vm.runtime.flyoutBlocks.getBlock('stale-block'));
        t.notOk(vm.runtime.getTargetForStage().variables['stale-variable']);
        t.same(JSON.parse(vm.toJSON()).monitors, savedMonitors, 'monitor 保存读回未变');
        const current = vm.captureFlyoutEventContext();
        vm.runtime.flyoutBlocks.createBlock(JSON.parse(JSON.stringify(vm.runtime.monitorBlocks.getBlock(monitorId))));
        vm.flyoutBlockListener(checkbox(monitorId, false), current);
        vm.monitorBlockListener(checkbox(monitorId, false), current);
        t.equal(vm.runtime.getMonitorState().get(monitorId).visible, false, '正常取消勾选有效');
        vm.monitorBlockListener(checkbox(monitorId, true), current);
        t.equal(vm.runtime.getMonitorState().get(monitorId).visible, true, '正常勾选有效');
        new Scratch3Data(vm.runtime).hideVariable({VARIABLE: {id: monitorId}});
        t.equal(vm.runtime.getMonitorState().get(monitorId).visible, false, '脚本 hide variable 未被生命周期过滤');
        new Scratch3Data(vm.runtime).showVariable({VARIABLE: {id: monitorId}});
        t.equal(vm.runtime.getMonitorState().get(monitorId).visible, true, '脚本 show variable 未被生命周期过滤');
    }
});

test('无舞台的 checkbox 在 flag/clone/monitor 状态写入前返回', t => {
    const runtime = new Runtime();
    const blocks = new Blocks(runtime);
    const block = {id: 'orphan', opcode: 'data_variable', fields: {VARIABLE: {id: 'v', value: '变量'}}, inputs: {}, topLevel: true};
    blocks.createBlock(block);
    const before = JSON.stringify(block);
    t.doesNotThrow(() => blocks.changeBlock({id: 'orphan', element: 'checkbox', value: true}));
    t.equal(JSON.stringify(block), before);
    t.equal(runtime.getMonitorState().size, 0);
    t.doesNotThrow(() => blocks.blocklyListen(null, 'flyout'));
    t.end();
});

test('编辑休眠场景/钉住角色保留归属，前台或执行上下文不能劫持事件', async t => {
    const vm = makeVM();
    t.teardown(() => vm.disposeAll());
    await vm.loadProject(fixture);
    const scenes = vm.runtime.scenes;
    const sceneA = scenes.currentId;
    const sprite = vm.editingTarget;
    const stageA = vm.runtime.getStageForTarget(sprite);
    const stageJSON = Object.assign({}, JSON.parse(vm.toJSON()).targets[0], {variables: {}, lists: {}, broadcasts: {}, blocks: {}, costumes: [], sounds: []});
    vm.runtime.storage.load = () => Promise.resolve(null);
    const sceneB = await vm.addScene('第二场景', stageJSON);
    scenes.switchTo(sceneB, {source: 'script', fireHats: false});
    t.equal(scenes.get(sceneA).state, 'dormant');
    t.equal(vm.editingTarget, sprite);
    const stageB = scenes.stageOfScene(scenes.get(sceneB));
    const dormantContext = vm.captureFlyoutEventContext(sprite.id);
    t.equal(dormantContext.stage, stageA);
    vm.runtime.withSceneContext(scenes.get(sceneB), () => {
        const captured = vm.captureFlyoutEventContext(sprite.id);
        t.equal(captured.stage, stageA, '编辑事件不读取运行中的 sceneCtx');
        vm.flyoutBlockListener(variableEvent('scene-created', '场景变量'), captured);
    });
    t.ok(stageA.variables['scene-created']);
    t.equal(stageB.variables['scene-created'], stageA.variables['scene-created'], '正常全局变量仍跨场景共享');
    const localId = Object.keys(sprite.variables)[0];
    addReporter(vm, 'local-monitor', localId, sprite.variables[localId].name);
    vm.setEditingScene(sceneB);
    vm.monitorBlockListener(checkbox('local-monitor', true), dormantContext);
    t.equal(vm.runtime.getMonitorState().get('local-monitor').targetId, sprite.id, '钉住休眠角色的监视器归属正确');
    t.equal(vm.runtime.getMonitorState().get('local-monitor').spriteName, sprite.getName());
    const rename = vm.captureFlyoutEventContext(sprite.id);
    vm.flyoutBlockListener({type: 'change', element: 'field', name: 'VARIABLE', blockId: 'local-monitor', newValue: localId}, rename);
    t.equal(vm.runtime.flyoutBlocks.getBlock('local-monitor').fields.VARIABLE.id, localId, '休眠角色字段修改不回落到当前角色');
    vm.setSpriteScenes(sprite.id, '*');
    const sharedContext = vm.captureFlyoutEventContext(sprite.id);
    t.equal(sharedContext.stage, stageB, '跨场景角色以编辑场景定域');
    vm.setEditingScene(sceneA);
    t.notOk(vm.isFlyoutEventContextCurrent(sharedContext), '跨场景角色切编辑场景后旧上下文失效');
    vm.setSpriteScenes(sprite.id, [sceneA]);
    vm.setEditingScene(sceneB);
    vm.setEntryScene(sceneB);
    vm.unloadScene(sceneA);
    t.notOk(vm.isFlyoutEventContextCurrent(dormantContext), '卸载不是休眠，旧对象必须失效');
    const before = vm.toJSON();
    vm.monitorBlockListener(checkbox('local-monitor', false), dormantContext);
    vm.flyoutBlockListener(variableEvent('after-unload', '不该创建'), dormantContext);
    t.equal(vm.toJSON(), before);
});

test('正常变量创建/改名/删除与 disposeAll 失效', async t => {
    const vm = makeVM();
    await vm.loadProject(fixture);
    const context = vm.captureFlyoutEventContext();
    const id = 'normal-variable';
    vm.flyoutBlockListener(variableEvent(id, '正常变量'), context);
    t.equal(context.stage.variables[id].name, '正常变量');
    vm.flyoutBlockListener({type: 'var_rename', varId: id, newName: '改名变量'}, context);
    t.equal(context.stage.variables[id].name, '改名变量');
    vm.flyoutBlockListener({type: 'var_delete', varId: id}, context);
    t.notOk(context.stage.variables[id]);
    vm.disposeAll();
    t.notOk(vm.isFlyoutEventContextCurrent(context));
    t.doesNotThrow(() => vm.flyoutBlockListener(variableEvent(id, '卸载后'), context));
});
