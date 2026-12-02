const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');
const Runtime = require('../../src/engine/runtime');
const {Map} = require('immutable');
const MonitorRecord = require('../../src/engine/monitor-record');

// 暂停的时候作品不走，但编辑器里的改动（角色显示 / 隐藏、勾选变量监视器）要马上生效，
// 不能等继续之后才出来（反馈 #382）。
test('暂停时角色栏和监视器的改动照样发给编辑器', t => {
    const vm = makeTestVM();
    const runtime = vm.runtime;
    vm.setPaused(true);

    let targetsUpdates = 0;
    const monitorStates = [];
    runtime.on(Runtime.TARGETS_UPDATE, () => targetsUpdates++);
    runtime.on(Runtime.MONITORS_UPDATE, state => monitorStates.push(state));

    runtime.requestTargetsUpdate({isOriginal: true});
    runtime.requestAddMonitor(MonitorRecord({id: 'v1', visible: true}));
    runtime._step();
    t.equal(targetsUpdates, 1);
    t.equal(monitorStates.length, 1);
    t.equal(monitorStates[0].get('v1').get('visible'), true);

    runtime.requestUpdateMonitor(Map({id: 'v1', visible: false}));
    runtime._step();
    t.equal(monitorStates.length, 2);
    t.equal(monitorStates[1].get('v1').get('visible'), false);

    // 没有新改动就不再发
    runtime._step();
    t.equal(targetsUpdates, 1);
    t.equal(monitorStates.length, 2);
    t.end();
});
