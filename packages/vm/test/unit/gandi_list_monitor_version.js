const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');
const Runtime = require('../../src/engine/runtime');

/*
 * 列表监视器：记录里的值是列表本身（不每步复制），改没改看 listVersion。
 *
 * 原来列表一改就 slice 一份塞进监视器状态，几十万项的列表每帧改一次，主线程全耗在复制上。
 * 这里盯四件事：值是同一个数组（没复制）、列表不变就不广播、脚本 / 编辑器改了版本号就换、
 * 存档里列表监视器的 value 照旧是 []，listVersion 不进存档。
 */

const project = () => ({
    targets: [{
        isStage: true,
        name: 'Stage',
        variables: {v1: ['分数', 0]},
        lists: {L1: ['数据', ['a', 'b', 'c']]},
        broadcasts: {},
        blocks: {
            h: {opcode: 'event_whenflagclicked', next: 'add', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0},
            add: {opcode: 'data_addtolist', next: null, parent: 'h', inputs: {ITEM: [1, [10, 'd']]}, fields: {LIST: ['数据', 'L1']}, shadow: false, topLevel: false}
        },
        comments: {},
        currentCostume: 0,
        costumes: [{name: 'b', dataFormat: 'svg', assetId: 'cd21514d0531fdffb22204e0ec5ed84a', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', rotationCenterX: 240, rotationCenterY: 180}],
        sounds: [],
        volume: 100,
        layerOrder: 0,
        tempo: 60,
        videoTransparency: 50,
        videoState: 'on',
        textToSpeechLanguage: null
    }],
    monitors: [
        {id: 'L1', mode: 'list', opcode: 'data_listcontents', params: {LIST: '数据'}, spriteName: null, value: [], width: 140, height: 220, x: 5, y: 40, visible: true}
    ],
    extensions: [],
    meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

test('列表监视器：不复制列表，改了才换版本号、才广播', async t => {
    const vm = makeTestVM();
    const runtime = vm.runtime;
    await vm.loadProject(project());
    const stage = runtime.getTargetForStage();
    const list = stage.variables.L1;

    let updates = 0;
    runtime.on(Runtime.MONITORS_UPDATE, () => updates++);

    runtime._step();
    const first = runtime.getMonitorState().get('L1');
    t.equal(first.get('value'), list.value, '值是列表本身，没有复制');
    t.ok(first.get('listVersion') > 0, '求过值就有版本号');

    const before = updates;
    runtime._step();
    runtime._step();
    t.equal(updates, before, '列表不变不广播');
    t.equal(runtime.getMonitorState().get('L1'), first, '记录不变');

    // 脚本改列表（编译产物那条路也清 _monitorUpToDate）
    vm.greenFlag();
    for (let i = 0; i < 3; i++) runtime._step();
    const second = runtime.getMonitorState().get('L1');
    t.same(list.value, ['a', 'b', 'c', 'd']);
    t.equal(second.get('value'), list.value, '原地改过之后还是同一个数组');
    t.ok(second.get('listVersion') > first.get('listVersion'), '脚本改过，版本号变了');
    t.ok(updates > before, '改了要广播');

    // 编辑器整张换掉（监视器上编辑、导入）
    vm.setVariableValue(stage.id, 'L1', ['x']);
    runtime._step();
    const third = runtime.getMonitorState().get('L1');
    t.same(third.get('value'), ['x']);
    t.equal(third.get('value'), list.value);

    // 存档格式不变：列表监视器 value 写 []，listVersion 不进存档
    const saved = JSON.parse(vm.toJSON()).monitors.find(m => m.id === 'L1');
    t.same(saved.value, []);
    t.notOk('listVersion' in saved, 'listVersion 不进存档');
    t.equal(saved.mode, 'list');
    t.end();
});

/*
 * 写入版本号（Variable#version）：没开监视器的列表也要每次写入都换号，数据面板只看它判变化。
 * 解释器、编译产物两条路各跑一遍六种写法；整张换掉（setVariableValue、删除全部）也算写入。
 */
const writesProject = () => {
    const B = (opcode, parent, next, inputs = {}, fields = {}) => ({opcode, next, parent, inputs, fields, shadow: false, topLevel: false});
    const L = {LIST: ['数据', 'L1']};
    const blocks = {
        // 广播 i 号 → 做第 i 种写法
        h1: Object.assign(B('event_whenbroadcastreceived', null, 'w1', {}, {BROADCAST_OPTION: ['加', 'b1']}), {topLevel: true, x: 0, y: 0}),
        w1: B('data_addtolist', 'h1', null, {ITEM: [1, [10, 'x']]}, L),
        h2: Object.assign(B('event_whenbroadcastreceived', null, 'w2', {}, {BROADCAST_OPTION: ['替', 'b2']}), {topLevel: true, x: 0, y: 100}),
        w2: B('data_replaceitemoflist', 'h2', null, {INDEX: [1, [7, '1']], ITEM: [1, [10, 'y']]}, L),
        h3: Object.assign(B('event_whenbroadcastreceived', null, 'w3', {}, {BROADCAST_OPTION: ['插', 'b3']}), {topLevel: true, x: 0, y: 200}),
        w3: B('data_insertatlist', 'h3', null, {INDEX: [1, [7, '1']], ITEM: [1, [10, 'z']]}, L),
        h4: Object.assign(B('event_whenbroadcastreceived', null, 'w4', {}, {BROADCAST_OPTION: ['删', 'b4']}), {topLevel: true, x: 0, y: 300}),
        w4: B('data_deleteoflist', 'h4', null, {INDEX: [1, [7, 'last']]}, L),
        h5: Object.assign(B('event_whenbroadcastreceived', null, 'w5', {}, {BROADCAST_OPTION: ['删中间', 'b5']}), {topLevel: true, x: 0, y: 400}),
        w5: B('data_deleteoflist', 'h5', null, {INDEX: [1, [7, '2']]}, L),
        h6: Object.assign(B('event_whenbroadcastreceived', null, 'w6', {}, {BROADCAST_OPTION: ['清空', 'b6']}), {topLevel: true, x: 0, y: 500}),
        w6: B('data_deletealloflist', 'h6', null, {}, L),
        h7: Object.assign(B('event_whenbroadcastreceived', null, 'w7', {}, {BROADCAST_OPTION: ['只读', 'b7']}), {topLevel: true, x: 0, y: 600}),
        w7: B('data_setvariableto', 'h7', null, {VALUE: [3, 'r7', [10, '']]}, {VARIABLE: ['分数', 'v1']}),
        r7: B('data_itemoflist', 'w7', null, {INDEX: [1, [7, '1']]}, L)
    };
    const p = project();
    p.targets[0].blocks = blocks;
    p.targets[0].broadcasts = {b1: '加', b2: '替', b3: '插', b4: '删', b5: '删中间', b6: '清空', b7: '只读'};
    p.targets[0].lists.L1 = ['数据', ['a', 'b', 'c', 'd', 'e']];
    p.monitors = []; // 不开监视器：版本号不能再依赖监视器求值
    return p;
};

for (const compiled of [false, true]) {
    test(`列表写入版本号：每种写法都换号（${compiled ? '编译' : '解释'}）`, async t => {
        const vm = makeTestVM();
        vm.setCompilerOptions({enabled: compiled});
        await vm.loadProject(writesProject());
        const runtime = vm.runtime;
        const stage = runtime.getTargetForStage();
        const list = stage.variables.L1;
        const fire = name => {
            const threads = runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: name});
            for (let i = 0; i < 3; i++) runtime._step();
            return threads;
        };

        let last = list.version;
        t.ok(last > 0, '一开始就有版本号');
        t.equal(list.version, last, '没写过，读几次都是同一个号');

        const expect = [
            ['加', ['a', 'b', 'c', 'd', 'e', 'x']],
            ['替', ['y', 'b', 'c', 'd', 'e', 'x']],
            ['插', ['z', 'y', 'b', 'c', 'd', 'e', 'x']],
            ['删', ['z', 'y', 'b', 'c', 'd', 'e']],
            ['删中间', ['z', 'b', 'c', 'd', 'e']]
        ];
        for (const [name, value] of expect) {
            const threads = fire(name);
            t.ok(threads.length > 0 && threads.every(th => th.isCompiled === compiled), `${name}：走的是${compiled ? '编译产物' : '解释器'}`);
            t.same(list.value, value, `${name}：值对`);
            const v = list.version;
            t.ok(v > last, `${name}：换了新号`);
            last = v;
        }

        fire('只读');
        t.equal(list.version, last, '只读不换号');
        t.equal(stage.variables.v1.value, 'z');

        // 原地改、数组引用不变，也能看出来
        const arr = list.value;
        fire('替');
        t.equal(list.value, arr, '原地改');
        t.ok(list.version > last, '原地改也换号');
        last = list.version;

        fire('清空');
        t.same(list.value, []);
        t.ok(list.version > last, '删除全部换号');
        last = list.version;

        // 编辑器整张换掉 / 原地改后标脏（数据面板、监视器编辑、导入走这两条）
        vm.setVariableValue(stage.id, 'L1', ['p', 'q']);
        t.ok(list.version > last, 'setVariableValue 换号');
        last = list.version;
        list.value.push('r');
        list._monitorUpToDate = false;
        t.ok(list.version > last, '照规矩清标记的外部写入换号');
        t.end();
    });
}

test('列表写入版本号：面板和监视器谁先读都看得见同一次写入', async t => {
    const vm = makeTestVM();
    const runtime = vm.runtime;
    await vm.loadProject(project());
    const stage = runtime.getTargetForStage();
    const list = stage.variables.L1;
    runtime._step();
    const v0 = runtime.getMonitorState().get('L1').get('listVersion');

    vm.setVariableValue(stage.id, 'L1', ['m']);
    const panel = list.version; // 面板先读
    runtime._step(); // 监视器后读
    const v1 = runtime.getMonitorState().get('L1').get('listVersion');
    t.ok(v1 > v0, '监视器看到了新号');
    t.equal(v1, panel, '两边是同一个号');

    // 删除全部（换了一张新数组）也让监视器换号
    list.value = [];
    list._monitorUpToDate = false;
    runtime._step();
    t.ok(runtime.getMonitorState().get('L1').get('listVersion') > v1, '整张换掉也换号');

    // 不同的 Variable 对象不撞号：重开作品后的新列表不会碰巧拿到旧列表的号
    const vm2 = makeTestVM();
    await vm2.loadProject(project());
    t.not(vm2.runtime.getTargetForStage().variables.L1.version, list.version, '新对象是新号');
    // 版本号不进存档
    const saved = JSON.parse(vm.toJSON()).targets[0].lists.L1;
    t.same(saved, ['数据', []], '存档只有名字和值');
    t.end();
});
