const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');

/*
 * 「匹配 (值)」（原版增强，反馈 #601）：一块积木装下所有分支，`items` 是「当等于」的条数，
 * 第 i 条的值在 CASE / CASE2…、口在 SUBSTACK / SUBSTACK3…，「其他情况」是 SUBSTACK2。
 * 每个用例同一个作品分别用解释器和编译器跑。
 */

const text = value => [1, [10, String(value)]];

let serial = 0;
const id = () => `b${serial++}`;

/**
 * 舞台上一条脚本：绿旗 → (setup) → 匹配 VALUE { 每条 case 把 out 设成它的标签 } → after。
 * @param {object} options 见下。
 * @returns {object} project.json。
 */
const project = ({value = 'b', cases = ['a', 'b', 'c'], items, defaultMark = 'D', loop = false, breakIn = null, stale = false} = {}) => {
    const blocks = {};
    const add = (opcode, extra = {}) => {
        const key = id();
        blocks[key] = Object.assign({opcode, next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false}, extra);
        return key;
    };
    const appendOut = (mark, parent) => {
        // out = join(out, mark)
        const setter = add('data_setvariableto', {parent, fields: {VARIABLE: ['out', 'varOut']}});
        const joiner = add('operator_join', {parent: setter});
        const reader = add('data_variable', {parent: joiner, fields: {VARIABLE: ['out', 'varOut']}});
        blocks[joiner].inputs = {STRING1: [3, reader, [10, '']], STRING2: text(mark)};
        blocks[setter].inputs = {VALUE: [3, joiner, [10, '']]};
        return setter;
    };
    const flag = add('event_whenflagclicked', {topLevel: true, x: 0, y: 0});
    const sw = add('control_switch', {parent: flag});
    const count = items === undefined ? cases.length : items;
    if (count > 1) blocks[sw].mutation = {tagName: 'mutation', children: [], items: String(count), prefix: 'CASE,SUBSTACK+1'};
    blocks[sw].inputs.VALUE = text(value);
    cases.forEach((caseValue, index) => {
        const i = index + 1;
        blocks[sw].inputs[i === 1 ? 'CASE' : `CASE${i}`] = text(caseValue);
        const body = appendOut(`#${i}`, sw);
        if (breakIn === i) {
            const brk = add('control_break', {parent: body});
            blocks[body].next = brk;
        }
        blocks[sw].inputs[i === 1 ? 'SUBSTACK' : `SUBSTACK${i + 1}`] = [2, body];
    });
    if (stale) {
        // items 说只有一条，CASE2 / SUBSTACK3 是 ➖ 收掉之后没清干净的残留
        blocks[sw].mutation = undefined;
    }
    if (defaultMark !== null) blocks[sw].inputs.SUBSTACK2 = [2, appendOut(defaultMark, sw)];
    const after = appendOut('!', null);
    if (loop) {
        // 重复执行 3 次 { 匹配 }，匹配后面接 after
        const repeat = add('control_repeat', {parent: flag, inputs: {TIMES: [1, [6, '3']], SUBSTACK: [2, sw]}});
        blocks[sw].parent = repeat;
        blocks[flag].next = repeat;
        blocks[repeat].next = after;
        blocks[after].parent = repeat;
    } else {
        blocks[flag].next = sw;
        blocks[sw].next = after;
        blocks[after].parent = sw;
    }
    return {
        targets: [{
            isStage: true,
            name: 'Stage',
            variables: {varOut: ['out', '']},
            lists: {},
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
    };
};

const run = async (json, compiled, {dropPrimitive = false} = {}) => {
    const vm = makeTestVM();
    vm.setCompilerOptions({enabled: compiled});
    await vm.loadProject(JSON.stringify(json));
    if (dropPrimitive) delete vm.runtime._primitives.control_switch;
    vm.greenFlag();
    for (let i = 0; i < 10; i++) vm.runtime._step();
    return {vm, out: String(vm.runtime.getTargetForStage().variables.varOut.value)};
};

for (const compiled of [false, true]) {
    const mode = compiled ? '编译' : '解释';

    test(`${mode}：命中第二条，只执行这一条，不往下贯穿`, async t => {
        t.equal((await run(project(), compiled)).out, '#2!');
    });

    test(`${mode}：命中第一条`, async t => {
        t.equal((await run(project({value: 'a'}), compiled)).out, '#1!');
    });

    test(`${mode}：一条都不等，进其他情况`, async t => {
        t.equal((await run(project({value: 'zz'}), compiled)).out, 'D!');
    });

    test(`${mode}：其他情况是空的，一条都不等就什么都不做`, async t => {
        t.equal((await run(project({value: 'zz', defaultMark: null}), compiled)).out, '!');
    });

    test(`${mode}：比较和「=」一样：不分大小写`, async t => {
        t.equal((await run(project({value: 'B'}), compiled)).out, '#2!');
    });

    test(`${mode}：比较和「=」一样：像数字的按数字比`, async t => {
        t.equal((await run(project({value: '1.0', cases: ['x', '1', '01']}), compiled)).out, '#2!');
        t.equal((await run(project({value: ' 2 ', cases: ['x', '2.00']}), compiled)).out, '#2!');
    });

    test(`${mode}：几条的值一样时只进最上面那条`, async t => {
        t.equal((await run(project({value: 'b', cases: ['b', 'b']}), compiled)).out, '#1!');
    });

    test(`${mode}：没有 mutation 就是一条，多出来的残留格子不算`, async t => {
        t.equal((await run(project({value: 'b', stale: true}), compiled)).out, 'D!');
        t.equal((await run(project({value: 'a', stale: true}), compiled)).out, '#1!');
    });

    test(`${mode}：items 比格子少，多出来的不算`, async t => {
        t.equal((await run(project({value: 'c', items: 2}), compiled)).out, 'D!');
    });

    test(`${mode}：分支里的「跳出循环」跳出包住匹配的循环`, async t => {
        t.equal((await run(project({value: 'b', loop: true, breakIn: 2}), compiled)).out, '#2!');
        t.equal((await run(project({value: 'b', loop: true}), compiled)).out, '#2#2#2!');
    });
}

test('编译模式不进兼容层：摘掉解释器的实现照样跑', async t => {
    t.equal((await run(project(), true, {dropPrimitive: true})).out, '#2!');
});

test('存档往返：mutation 和每条的值、口都还在；一条的不写 mutation', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project()));
    const saved = Object.values(JSON.parse(vm.toJSON()).targets[0].blocks);
    const sw = saved.find(b => b.opcode === 'control_switch');
    t.equal(sw.mutation.items, '3');
    t.equal(sw.mutation.prefix, 'CASE,SUBSTACK+1');
    for (const name of ['VALUE', 'CASE', 'CASE2', 'CASE3', 'SUBSTACK', 'SUBSTACK2', 'SUBSTACK3', 'SUBSTACK4']) {
        t.ok(sw.inputs[name], name);
    }

    const single = makeTestVM();
    await single.loadProject(JSON.stringify(project({cases: ['a']})));
    const one = Object.values(JSON.parse(single.toJSON()).targets[0].blocks).find(b => b.opcode === 'control_switch');
    t.notOk(one.mutation);
});

test('➖ 收掉的格子：改 mutation 之后 VM 把多出来的 input 清掉，「其他情况」留着', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project()));
    const blocks = vm.runtime.getTargetForStage().blocks;
    const sw = Object.values(blocks._blocks).find(b => b.opcode === 'control_switch');
    blocks.blocklyListen({
        type: 'change',
        blockId: sw.id,
        element: 'mutation',
        oldValue: '',
        newValue: '<mutation items="1" prefix="CASE,SUBSTACK+1"></mutation>'
    });
    t.notOk(sw.inputs.CASE2, 'CASE2 清掉了');
    t.notOk(sw.inputs.SUBSTACK3, 'SUBSTACK3 清掉了');
    t.ok(sw.inputs.CASE, 'CASE 还在');
    t.ok(sw.inputs.SUBSTACK2, '其他情况还在');
});
