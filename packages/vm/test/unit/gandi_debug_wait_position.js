const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');

// 不启动服务器、不依赖渲染器；按帧推进作品时钟，等待回归不需要碰真实计时和网络。
if (typeof global.document === 'undefined') global.document = {hidden: true};

const makeFixture = async (compiled, duration = 0.3, conditionOpcode = 'sensing_mousedown', timedThink = false) => {
    const vm = makeTestVM();
    const block = (opcode, next, parent, inputs = {}, fields = {}) => ({
        opcode, next, parent, inputs, fields, shadow: false, topLevel: parent === null
    });
    const blocks = {
        hat: block('event_whenflagclicked', 'loop', null),
        loop: block('control_forever', null, 'hat', {SUBSTACK: [2, 'think']}),
        think: block(timedThink ? 'looks_thinkforsecs' : 'looks_think', 'until', 'loop', {
            MESSAGE: [1, [10, '嗯……']], SECS: [1, [4, '0']]
        }),
        until: block('control_wait_until', 'wait', 'think', {CONDITION: [2, 'condition']}),
        condition: block(conditionOpcode, null, 'until'),
        wait: block('control_wait', 'after', 'until', {DURATION: [1, [4, String(duration)]]}),
        after: block('looks_think', null, 'wait', {MESSAGE: [1, [10, '等待完成']]})
    };
    await vm.loadProject(JSON.stringify({
        targets: [{
            isStage: true,
            name: 'Stage',
            variables: {},
            lists: {},
            broadcasts: {},
            blocks,
            comments: {},
            costumes: [],
            sounds: [],
            currentCostume: 0,
            volume: 100
        }],
        monitors: [],
        extensions: [],
        meta: {semver: '3.0.0', vm: '0.1.0', agent: 'debug-wait-test'}
    }));
    const runtime = vm.runtime;
    vm.setCompilerOptions({enabled: compiled, warpTimer: true});
    runtime.beginStepClock(100);
    const target = runtime.targets.find(t => t.isStage);
    const thread = runtime._pushThread('hat', target);
    const effects = {after: 0};
    runtime.on('SAY', (sayTarget, type, message) => {
        if (message === '等待完成') {
            effects.after++;
            runtime.ioDevices.mouse._isDown = false;
        }
    });
    const tick = () => {
        if (!runtime.isPaused()) runtime.advanceStepClock();
        runtime._step();
    };
    return {vm, runtime, target, thread, tick, effects};
};

for (const compiled of [false, true]) {
    const mode = compiled ? '编译' : '解释';
    test(`${mode}：循环中等待条件/秒的位置、暂停继续和逐帧推进`, async t => {
        const {vm, runtime, thread, tick, effects} = await makeFixture(compiled);
        t.teardown(() => vm.quit());
        t.equal(!!thread.isCompiled, compiled, '确实走指定执行路径');
        tick();
        t.equal(thread.peekStack(), 'until', '等待条件为假时，不残留前面的 think');
        tick();
        t.equal(thread.peekStack(), 'until', '重复求值后仍指向等待条件');
        runtime.debugger.pauseAll();
        t.equal(runtime.debugger.pausedAt.blockId, 'until', '手动暂停现场也是等待条件');
        tick();
        t.equal(thread.peekStack(), 'until', '暂停时位置不动');
        runtime.debugger.resume();
        tick();
        t.equal(thread.peekStack(), 'until', '继续后条件仍未满足');
        runtime.ioDevices.mouse._isDown = true;
        tick();
        t.equal(thread.peekStack(), 'wait', '条件满足后指向等待秒');
        runtime.debugger.pauseAll();
        t.equal(runtime.debugger.pausedAt.blockId, 'wait', '等待秒暂停现场正确');
        tick();
        t.equal(thread.peekStack(), 'wait', '等待秒暂停时位置不动');
        runtime.debugger.resume();
        tick();
        t.equal(thread.peekStack(), 'wait', '继续时没有重置或跳过等待');
        tick();
        t.equal(thread.peekStack(), 'wait', '等待还未到期');
        tick();
        t.equal(effects.after, 1, '到期才执行后面的 think');
        runtime.ioDevices.mouse._isDown = false;
        tick();
        t.equal(thread.peekStack(), 'until', '下一轮重新定位等待条件');
        t.end();
    });

    test(`${mode}：零秒仍让出一帧并指向等待秒`, async t => {
        const {vm, runtime, thread, tick, effects} = await makeFixture(compiled, 0);
        t.teardown(() => vm.quit());
        runtime.ioDevices.mouse._isDown = true;
        tick();
        t.equal(thread.peekStack(), 'wait', '零秒等待也有正确可观察位置');
        tick();
        t.equal(effects.after, 1, '下一帧才执行后续块');
        t.end();
    });
}

test('解释：等待条件和等待秒的积木单步不回到旧 think', async t => {
    const {vm, runtime, thread, tick} = await makeFixture(false);
    t.teardown(() => vm.quit());
    runtime.debugger.setBreakpoint('think');
    tick();
    t.equal(runtime.debugger.pausedAt.blockId, 'think', '先停在 think 前');
    runtime.debugger.step('into');
    tick();
    t.equal(runtime.debugger.pausedAt.blockId, 'until', '单步进入等待条件');
    runtime.debugger.step('into');
    tick();
    t.equal(thread.peekStack(), 'until', '条件为假，仍在等待条件');
    // 单步在同一个等待块再次求值前会先停住；恢复该单步后再让条件成立。
    runtime.debugger.step('into');
    runtime.ioDevices.mouse._isDown = true;
    tick();
    t.equal(runtime.debugger.pausedAt.blockId, 'wait', '条件满足后单步停在等待秒前');
    runtime.debugger.step('into');
    tick();
    t.equal(thread.peekStack(), 'wait', '等待秒开始后仍指向它');
    runtime.debugger.resume();
    tick();
    tick();
    tick();
    t.equal(thread.peekStack(), 'think', '继续后等待完成，下一轮再次命中 think 断点');
    t.end();
});

// 兼容层报告器会再次改写仿真栈，等待条件必须在每次让出时恢复自己的 id。
for (const compiled of [false, true]) {
    test(`${compiled ? '编译' : '解释'}：兼容层条件报告器不会抢走等待位置`, async t => {
        const {vm, thread, tick} = await makeFixture(compiled, 0.3, 'sensing_userid');
        t.teardown(() => vm.quit());
        tick();
        t.equal(thread.peekStack(), 'until', '等待条件而非条件报告器');
        tick();
        t.equal(thread.peekStack(), 'until', '条件重新求值后仍正确');
        t.end();
    });

    test(`${compiled ? '编译' : '解释'}：思考秒的 Promise 完成后切到两种等待`, async t => {
        const {vm, runtime, thread, tick} = await makeFixture(compiled, 0.3, 'sensing_mousedown', true);
        t.teardown(() => vm.quit());
        tick();
        t.equal(thread.peekStack(), 'think', '思考秒进行中先指向它');
        t.equal(thread.status, 1, '思考秒确实走 Promise 等待');
        await new Promise(resolve => setTimeout(resolve, 10));
        tick();
        t.equal(thread.peekStack(), 'until', 'Promise 完成后不残留思考秒位置');
        runtime.ioDevices.mouse._isDown = true;
        tick();
        t.equal(thread.peekStack(), 'wait', '条件满足后切到等待秒位置');
        t.end();
    });
}
