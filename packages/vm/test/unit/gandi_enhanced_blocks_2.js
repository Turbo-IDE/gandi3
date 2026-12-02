/*
 * 原版增强第二批（反馈 #597 #600 #561）：数学、点到点、列表计数、「当 ⟨⟩ 时」、舞台尺寸。
 * 同一个作品分别用解释器和编译器跑，结果逐项比预期；编译产物里新积木一块都不许落进兼容层；
 * 存档再读回来积木不丢。
 */
const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');
const jsexecute = require('../../src/compiler/jsexecute');

const generated = [];
const realScopedEval = jsexecute.scopedEval;
jsexecute.scopedEval = source => {
    generated.push(source);
    return realScopedEval(source);
};

let counter = 0;
const makeBuilder = () => {
    const blocks = {};
    const id = () => `b${counter++}`;
    const prim = value => (typeof value === 'number' ? [1, [4, String(value)]] : [1, [10, String(value)]]);
    const block = (opcode, inputs = {}, fields = {}) => {
        const key = id();
        const b = {opcode, next: null, parent: null, inputs: {}, fields, shadow: false, topLevel: false};
        for (const [name, value] of Object.entries(inputs)) {
            if (typeof value === 'string' && blocks[value]) {
                b.inputs[name] = [3, value, [10, '']];
                blocks[value].parent = key;
            } else {
                b.inputs[name] = prim(value);
            }
        }
        blocks[key] = b;
        return key;
    };
    const stack = (...ids) => {
        for (let i = 0; i < ids.length - 1; i++) {
            blocks[ids[i]].next = ids[i + 1];
            blocks[ids[i + 1]].parent = ids[i];
        }
        return ids[0];
    };
    const top = (key, y) => {
        Object.assign(blocks[key], {topLevel: true, x: 0, y});
        return key;
    };
    return {blocks, block, stack, top};
};

const OUT = ['out', 'L_out'];
const SRC = ['src', 'L_src'];
const V = ['v', 'V_v'];
const HITS = ['hits', 'V_hits'];

/** 每一项：[说明, 积木, 预期（转成字符串比）]。 */
const build = () => {
    const B = makeBuilder();
    const {block, stack, top} = B;
    const cases = [];
    const add = (label, reporter, expected) => cases.push([label, reporter, expected]);
    const sign = n => block('operator_sign', {NUM: n});
    const clamp = (n, a, b) => block('operator_clamp', {NUM: n, MIN: a, MAX: b});
    const map = (n, a, b, c, d) => block('operator_maprange', {NUM: n, FROM_LOW: a, FROM_HIGH: b, TO_LOW: c, TO_HIGH: d});
    const log = (n, base) => block('operator_log', {NUM: n, BASE: base});
    const root = (n, x) => block('operator_nthroot', {N: n, NUM: x});
    const dir = (a, b, c, d) => block('motion_directionbetween', {X1: a, Y1: b, X2: c, Y2: d});
    const dist = (a, b, c, d) => block('motion_distancebetween', {X1: a, Y1: b, X2: c, Y2: d});
    const count = item => block('data_itemcountinlist', {ITEM: item}, {LIST: SRC});

    add('取符号 7', sign(7), '1');
    add('取符号 0', sign(0), '0');
    add('取符号 -5', sign(-5), '-1');
    add('取符号 -0', sign('-0'), '0');
    add('取符号 文字', sign('abc'), '0');
    add('限制 999 到 0~100', clamp(999, 0, 100), '100');
    add('限制 -5 到 0~100', clamp(-5, 0, 100), '0');
    add('限制 两头反着写', clamp(150, 100, 0), '100');
    add('限制 在范围里', clamp(50, 100, 0), '50');
    add('映射 15 0~100 → 0~1', map(15, 0, 100, 0, 1), '0.15');
    add('映射 不夹在目标范围里', map(150, 0, 100, 0, 10), '15');
    add('映射 反向目标范围', map(25, 0, 100, 100, 0), '75');
    add('映射 原范围两头相同', map(5, 2, 2, 3, 9), '3');
    add('log 8 以 2 为底', log(8, 2), '3');
    add('log 1000 以 10 为底', log(1000, 10), '3');
    add('log 27 以 3 为底', log(27, 3), '3');
    add('log 81 以 3 为底', log(81, 3), '4');
    add('log 2 以 4 为底', log(2, 4), '0.5');
    add('log 0', log(0, 10), '-Infinity');
    add('log 负数', log(-1, 10), 'NaN');
    add('2 次方根 16', root(2, 16), '4');
    add('3 次方根 27', root(3, 27), '3');
    add('3 次方根 -8', root(3, -8), '-2');
    add('5 次方根 -32', root(5, -32), '-2');
    add('4 次方根 81', root(4, 81), '3');
    add('4 次方根 -16', root(4, -16), 'NaN');
    add('0 次方根', root(0, 5), 'NaN');
    add('2 次方根 2', root(2, 2), String(Math.SQRT2));
    add('π', block('operator_pi'), String(Math.PI));
    add('e', block('operator_e'), String(Math.E));
    add('方向 向上', dir(0, 0, 0, 10), '0');
    add('方向 向右', dir(0, 0, 10, 0), '90');
    add('方向 向下', dir(0, 0, 0, -10), '180');
    add('方向 向左', dir(0, 0, -10, 0), '-90');
    add('方向 左下', dir(0, 0, -1, -1), '-135');
    add('方向 两点重合', dir(3, 3, 3, 3), '90');
    add('方向 斜', dir(1, 1, 4, 5), String(90 - (Math.atan2(4, 3) * 180 / Math.PI)));
    add('距离 3-4-5', dist(0, 0, 3, 4), '5');
    add('距离 两点重合', dist(2, 2, 2, 2), '0');
    add('数量 a（不分大小写）', count('a'), '2');
    add('数量 1（数和字一样）', count(1), '3');
    add('数量 没有', count('c'), '0');
    add('舞台宽度', block('sensing_stagewidth'), '480');
    add('舞台高度', block('sensing_stageheight'), '360');

    const outs = cases.map(([, reporter]) => block('data_addtolist', {ITEM: reporter}, {LIST: OUT}));
    top(stack(block('event_whenflagclicked'), ...outs), 0);

    // 当 <v > 5> 时：测试从外面拨 v（见 edgeHits），由假变真才起一次
    const gt = block('operator_gt', {OPERAND1: block('data_variable', {}, {VARIABLE: V}), OPERAND2: 5});
    const hat = block('event_whentrue', {CONDITION: gt});
    // 布尔输入没有影子：[2, id]
    B.blocks[hat].inputs.CONDITION = [2, gt];
    top(stack(hat, block('data_changevariableby', {VALUE: 1}, {VARIABLE: HITS})), 2000);

    // 空着的「当 ⟨⟩ 时」不起，也不报错
    top(block('event_whentrue'), 4000);
    return {blocks: B.blocks, cases};
};

const project = blocks => ({
    targets: [{
        isStage: true,
        name: 'Stage',
        variables: {V_v: ['v', 0], V_hits: ['hits', 0]},
        lists: {L_out: ['out', []], L_src: ['src', ['a', 'A', '1', 1, 'b', '1.0']]},
        broadcasts: {},
        blocks,
        comments: {},
        currentCostume: 0,
        costumes: [{assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'b', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', dataFormat: 'svg', rotationCenterX: 240, rotationCenterY: 180}],
        sounds: [],
        volume: 100,
        layerOrder: 0,
        tempo: 60,
        videoTransparency: 50,
        videoState: 'on',
        textToSpeechLanguage: null
    }],
    monitors: [],
    extensions: [],
    meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

const run = async (json, compiled, steps = 80) => {
    const vm = makeTestVM();
    vm.setCompilerOptions({enabled: compiled});
    await vm.loadProject(typeof json === 'string' ? json : JSON.stringify(json));
    vm.start();
    vm.greenFlag();
    for (let i = 0; i < steps; i++) vm.runtime._step();
    const stage = vm.runtime.getTargetForStage();
    return {vm, out: stage.lists ? null : null, stage};
};

const NEW = /"(operator_sign|operator_clamp|operator_maprange|operator_log|operator_nthroot|operator_pi|operator_e|motion_directionbetween|motion_distancebetween|data_itemcountinlist|event_whentrue|sensing_stagewidth|sensing_stageheight)"/;

const {blocks, cases} = build();

for (const compiled of [false, true]) {
    const mode = compiled ? '编译' : '解释';
    test(`${mode}：每块积木的结果`, async t => {
        generated.length = 0;
        const {vm, stage} = await run(project(blocks), compiled);
        const out = stage.lookupVariableById('L_out').value.map(String);
        t.equal(out.length, cases.length, '条数');
        cases.forEach(([label, , expected], i) => t.equal(out[i], expected, label));
        // 当 ⟨⟩ 时：拨 v，每拨一下走几帧
        const v = stage.lookupVariableById('V_v');
        const hits = () => String(stage.lookupVariableById('V_hits').value);
        const frames = n => {
            for (let i = 0; i < n; i++) vm.runtime._step();
        };
        t.equal(hits(), '0', '当 ⟨⟩ 时：条件一直为假不起');
        v.value = 10;
        frames(3);
        t.equal(hits(), '1', '当 ⟨⟩ 时：由假变真起一次');
        frames(5);
        t.equal(hits(), '1', '当 ⟨⟩ 时：一直为真不重起');
        v.value = 0;
        frames(2);
        v.value = 7;
        frames(3);
        t.equal(hits(), '2', '当 ⟨⟩ 时：再次由假变真再起一次');
        if (compiled) {
            const hits = generated.join('\n').split('\n')
                .filter(line => line.includes('executeInCompatibilityLayer') && NEW.test(line));
            t.same(hits, [], '新积木不落进兼容层');
        }
        vm.quit();
    });
}

test('舞台尺寸跟着设置变', async t => {
    for (const compiled of [false, true]) {
        const vm = makeTestVM();
        vm.setCompilerOptions({enabled: compiled});
        await vm.loadProject(JSON.stringify(project(blocks)));
        vm.runtime.setStageSize(640, 360);
        vm.start();
        vm.greenFlag();
        for (let i = 0; i < 5; i++) vm.runtime._step();
        const out = vm.runtime.getTargetForStage().lookupVariableById('L_out').value.map(String);
        const w = cases.findIndex(([label]) => label === '舞台宽度');
        t.equal(out[w], '640', `${compiled ? '编译' : '解释'}：宽度`);
        t.equal(out[w + 1], '360', `${compiled ? '编译' : '解释'}：高度`);
        vm.quit();
    }
});

test('存档再读回来，积木和输入都在', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project(blocks)));
    const saved = vm.toJSON();
    const again = makeTestVM();
    await again.loadProject(saved);
    const opcodes = new Set(Object.values(again.runtime.getTargetForStage().blocks._blocks).map(b => b.opcode));
    for (const opcode of NEW.source.slice(2, -2).split('|')) {
        t.ok(opcodes.has(opcode), opcode);
    }
    const map = Object.values(again.runtime.getTargetForStage().blocks._blocks).find(b => b.opcode === 'operator_maprange');
    t.same(Object.keys(map.inputs).sort(), ['FROM_HIGH', 'FROM_LOW', 'NUM', 'TO_HIGH', 'TO_LOW']);
    const json = JSON.parse(saved);
    t.ok(Object.values(json.targets[0].blocks).some(b => b.opcode === 'sensing_stagewidth'));
    vm.quit();
    again.quit();
});

test('监视器 id', t => {
    const vm = makeTestVM();
    const monitored = vm.runtime.monitorBlockInfo;
    t.equal(monitored.sensing_stagewidth.getId(), 'stagewidth');
    t.equal(monitored.sensing_stageheight.getId(), 'stageheight');
    vm.quit();
    t.end();
});
