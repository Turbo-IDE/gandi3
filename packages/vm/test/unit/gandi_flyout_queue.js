const test = require('tap').test;
const fs = require('fs');
const path = require('path');
const Module = require('module');
const makeVM = require('../fixtures/make-test-vm');
const fixture = fs.readFileSync(path.resolve(__dirname, '../fixtures/kinetic-lab.sb3'));

// GUI 桥不依赖 React/DOM；用真实 VM + gandi-blocks/core/events.js 的合并/交付队列验证。
const gui = path.resolve(__dirname, '../../../editor');
const ts = require(path.join(gui, 'node_modules/typescript'));
const filename = path.join(gui, 'src/blocks/flyoutLifecycle.ts');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}
});
const loaded = new Module(filename, module);
loaded._compile(compiled.outputText, filename);
const {installFlyoutLifecycle} = loaded.exports;

const makeBlockly = () => {
    const workspaces = new Map();
    const Blockly = {Events: {}, Workspace: {getById: id => workspaces.get(id)}};
    const global = {Blockly};
    const goog = {global, provide: () => {}, require: () => {}, array: {clone: input => input.slice()}};
    const scheduled = [];
    require('vm').runInNewContext(fs.readFileSync(path.resolve(gui, '../blocks/core/events.js'), 'utf8'), {
        Blockly, goog, setTimeout: fn => scheduled.push(fn)
    });
    const events = Blockly.Events;
    const workspace = id => {
        const listeners = new Set();
        const ws = {id, addChangeListener: listener => listeners.add(listener), removeChangeListener: listener => listeners.delete(listener),
            fireChangeListener: event => { for (const listener of listeners) listener(event); }};
        workspaces.set(id, ws);
        return ws;
    };
    const fire = events.fire;
    events.fire = event => {
        event.isNull = () => false;
        fire(event);
    };
    const flush = () => {
        const batch = events.filter(events.FIRE_QUEUE_, true);
        events.fireNow_();
        scheduled.length = 0;
        return batch;
    };
    return {Events: events, workspace, flush};
};

test('Blockly 入队盖章，跨重开先过滤再合并；多栏与其它工作区互不清队列', async t => {
    const vm = makeVM();
    t.teardown(() => vm.disposeAll());
    await vm.loadProject(fixture);
    const Blockly = makeBlockly();
    const host = Blockly.workspace('palette');
    const flyout = Blockly.workspace('flyout');
    const unrelated = Blockly.workspace('sprite-workspace');
    let cleared = 0;
    const flyoutView = {getWorkspace: () => flyout, recyclingEnabled_: true,
        setRecyclingEnabled: enabled => { flyoutView.recyclingEnabled_ = enabled; },
        clearOldBlocks_: () => { t.equal(Blockly.Events.isEnabled(), false, '工程交接清临时flyout不发变量删除'); cleared++; },
        emptyRecycleBlocks_: () => { cleared++; }};
    host.getFlyout = () => flyoutView;
    let target = vm.editingTarget;
    Blockly.Events.fire({workspaceId: host.id, type: 'var_create', varId: 'initial-variable', varName: '首批变量', varType: ''});
    let unrelatedEvents = 0;
    unrelated.addChangeListener(() => unrelatedEvents++);
    const release = installFlyoutLifecycle(Blockly, vm, host, () => target);
    Blockly.flush();
    t.ok(vm.runtime.getTargetForStage().variables['initial-variable'], '同步 inject 已入队的首批事件正常盖章交付');
    const monitorId = JSON.parse(vm.toJSON()).monitors[0].id;
    const oldEvent = {workspaceId: flyout.id, type: 'change', blockId: monitorId, element: 'checkbox', newValue: true};
    Blockly.Events.fire(oldEvent);
    Blockly.Events.fire({workspaceId: host.id, type: 'var_create', varId: 'old-variable', varName: '旧变量', varType: ''});
    Blockly.Events.fire({workspaceId: unrelated.id, type: 'change', blockId: 'other', element: 'field', newValue: 2});
    await vm.loadProject(fixture);
    t.equal(cleared, 2, '工程加载清旧flyout及复用池');
    t.equal(flyoutView.recyclingEnabled_, true, '工程交接后恢复正常分类切换复用');
    target = vm.editingTarget;
    vm.runtime.flyoutBlocks.createBlock(JSON.parse(JSON.stringify(vm.runtime.monitorBlocks.getBlock(monitorId))));
    const newEvent = {...oldEvent, newValue: false};
    Blockly.Events.fire(newEvent);
    const batch = Blockly.flush();
    t.ok(batch.includes(newEvent), '新事件本身保留，不合并入已失效的旧对象');
    t.notOk(batch.includes(oldEvent));
    t.equal(oldEvent.newValue, true, '旧新事件没有互相修改');
    t.equal(vm.runtime.getMonitorState().get(monitorId).visible, false, '真实新勾选生效');
    t.notOk(vm.runtime.getTargetForStage().variables['old-variable']);
    t.equal(unrelatedEvents, 1, '其它工作区事件不丢失');
    Blockly.Events.fire({...newEvent, newValue: true});
    target = vm.runtime.getTargetForStage();
    t.equal(Blockly.flush().length, 0, '积木栏换了角色，原角色晚到 checkbox 被丢弃');
    target = vm.editingTarget;
    Blockly.Events.fire({...newEvent, newValue: true});
    release();
    t.equal(Blockly.flush().length, 0, '面板销毁后的待交付事件失效');

    const secondHost = Blockly.workspace('second-palette');
    const secondFlyout = Blockly.workspace('second-flyout');
    secondHost.getFlyout = () => ({getWorkspace: () => secondFlyout});
    const releaseSecond = installFlyoutLifecycle(Blockly, vm, secondHost, () => target);
    Blockly.Events.fire({workspaceId: secondHost.id, type: 'var_create', varId: 'new-variable', varName: '新变量', varType: ''});
    Blockly.flush();
    t.equal(vm.runtime.getTargetForStage().variables['new-variable'].name, '新变量', '第二面板共用队列补丁，但正常变量事件保留');
    releaseSecond();
});
