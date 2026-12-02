const {test} = require('tap');
const makeTestVM = require('../fixtures/make-test-vm');

/*
 * 自制积木「每次读取时重新计算」的参数（反馈 #342）：原型 argumentoptions 里那一项写 {"type": "lazy"}。
 * 调用时不先求值，定义里每读一次参数就在调用处重新算一遍放进来的那块积木。
 * 解释器和编译器两条路要给出一模一样的结果。
 */

const LOG = ['log', 'lid'];
const I = [12, 'i', 'iid'];
const text = value => [1, [10, String(value)]];
const num = value => [1, [4, String(value)]];

const blk = (opcode, extra) => Object.assign({opcode, next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false}, extra);
const add = (item, next = null) => blk('data_addtolist', {inputs: {ITEM: item}, fields: {LIST: LOG}, next});
const setI = (value, next = null) => blk('data_setvariableto', {inputs: {VALUE: value}, fields: {VARIABLE: ['i', 'iid']}, next});
const changeI = (by, next = null) => blk('data_changevariableby', {inputs: {VALUE: num(by)}, fields: {VARIABLE: ['i', 'iid']}, next});

const mutationOf = (proccode, ids, extra) => Object.assign({
    tagName: 'mutation', children: [], proccode, argumentids: JSON.stringify(ids), warp: 'false'
}, extra);

const proto = (proccode, ids, names, options, extra) => blk('procedures_prototype', {
    shadow: true,
    mutation: mutationOf(proccode, ids, Object.assign({
        argumentnames: JSON.stringify(names),
        argumentdefaults: JSON.stringify(ids.map(() => '')),
        argumentoptions: JSON.stringify(options)
    }, extra))
});
const call = (proccode, ids, inputs, next = null) => blk('procedures_call', {inputs, next, mutation: mutationOf(proccode, ids)});
const callR = (proccode, ids, inputs, returntype) => blk('procedures_call_with_return', {
    inputs, mutation: mutationOf(proccode, ids, {returntype, isreporter: 'true'})
});
const argB = name => blk('argument_reporter_boolean', {fields: {VALUE: [name, null]}});
const argS = name => blk('argument_reporter_string_number', {fields: {VALUE: [name, null]}});
const lt = (a, b) => blk('operator_lt', {inputs: {OPERAND1: a, OPERAND2: b}});

const LAZY = {type: 'lazy'};

/**
 * 一份作品：积木表里的 parent 指针按 inputs / next 补齐。
 * @param {object} b 积木表。
 * @returns {object} 作品 JSON。
 */
const project = b => {
    for (const id of Object.keys(b)) {
        const block = b[id];
        if (block.next) b[block.next].parent = id;
        for (const input of Object.values(block.inputs)) {
            for (const ref of input.slice(1)) {
                if (typeof ref === 'string' && b[ref]) b[ref].parent = id;
            }
        }
    }
    return {
        targets: [
            {isStage: true, name: 'Stage', variables: {iid: ['i', 0]}, lists: {lid: ['log', []]}, broadcasts: {},
                blocks: {}, comments: {}, currentCostume: 0,
                costumes: [{assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'backdrop1', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
                    dataFormat: 'svg', rotationCenterX: 240, rotationCenterY: 180}],
                sounds: [], volume: 100, layerOrder: 0, tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null},
            {isStage: false, name: 'S', variables: {}, lists: {}, broadcasts: {}, blocks: b, comments: {},
                currentCostume: 0,
                costumes: [{assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'c1', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
                    dataFormat: 'svg', rotationCenterX: 0, rotationCenterY: 0}],
                sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90,
                draggable: false, rotationStyle: 'all around'}
        ],
        monitors: [],
        extensions: [],
        meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
    };
};

/**
 * 「当 ⟨条件⟩ 重复 { 身体 }」：定义里是「重复执行直到 <不成立 条件>」包着「执行 身体」（录屏里那块积木）。
 * @param {object} b 积木表，往里加定义。
 * @param {boolean} warp 定义开不开「运行时不刷新屏幕」。
 * @param {Array} options 两个参数的 argumentoptions。
 */
const defineWhile = (b, warp = false, options = [LAZY, null]) => {
    b.wd = blk('procedures_definition', {topLevel: true, x: 0, y: 600, inputs: {custom_block: [1, 'wp']}, next: 'wr'});
    b.wp = proto('while %b %c', ['wc', 'wb'], ['cond', 'body'], options, {warp: String(warp)});
    b.wr = blk('control_repeat_until', {inputs: {CONDITION: [2, 'wn'], SUBSTACK: [2, 'wx']}});
    b.wn = blk('operator_not', {inputs: {OPERAND: [2, 'wa']}});
    b.wa = argB('cond');
    b.wx = blk('procedures_run_branch', {fields: {VALUE: ['body', null]}});
};

const logOf = vm => vm.runtime.getTargetForStage().lookupVariableById('lid').value.map(String);

const run = async (json, compiled, steps = 60) => {
    const vm = makeTestVM();
    vm.setCompilerOptions({enabled: compiled});
    vm.runtime._primitives.operator_testredraw = (args, util) => util.runtime.requestRedraw();
    await vm.loadProject(typeof json === 'string' ? json : JSON.stringify(json));
    vm.greenFlag();
    for (let i = 0; i < steps; i++) vm.runtime._step();
    return {vm, log: logOf(vm)};
};

const both = async (t, build, check, steps) => {
    const results = {};
    for (const compiled of [false, true]) {
        const {vm, log} = await run(build(), compiled, steps);
        await check(log, compiled ? '编译' : '解释', vm);
        results[compiled] = log;
    }
    t.same(results[true], results[false], '编译与解释结果一致');
};

/* 主脚本：i = 0；当 <(i) < 5> 重复 { i 加 1；记下 i }；记下 done */
const whileProject = (warp, options, builtin = false) => {
    const b = {
        f: blk('event_whenflagclicked', {topLevel: true, x: 0, y: 0, next: 's0'}),
        s0: setI(text(0), 'c1'),
        c1: builtin ?
            blk('control_repeat_until', {inputs: {CONDITION: [2, 'n1'], SUBSTACK: [2, 'b1']}, next: 'done'}) :
            call('while %b %c', ['wc', 'wb'], {wc: [2, 'lt1'], SUBSTACKwb: [2, 'b1']}, 'done'),
        n1: blk('operator_not', {inputs: {OPERAND: [2, 'lt1']}}),
        lt1: lt([3, I, [10, '']], text(5)),
        b1: changeI(1, 'b2'),
        b2: add([3, I, [10, '']], 'b3'),
        // 要求重画：一帧只走一圈（不然没有渲染器时一帧里会连走好几轮）
        b3: blk('operator_testredraw'),
        done: add(text('done'))
    };
    if (!builtin) delete b.n1;
    defineWhile(b, warp, options);
    return project(b);
};

for (const warp of [false, true]) {
    test(`While 封装：条件每圈重新算，变成不成立就停（${warp ? 'warp' : '非 warp'}）`, async t => {
        await both(t, () => whileProject(warp), log => {
            t.same(log, ['1', '2', '3', '4', '5', 'done']);
        });
        t.end();
    });
}

test('没开这个选项：参数调用时求值一次，条件变了也不停（旧行为）', async t => {
    for (const compiled of [false, true]) {
        const {log} = await run(whileProject(false, [null, null]), compiled, 30);
        t.ok(log.length > 10 && !log.includes('done'), `${compiled ? '编译' : '解释'}：一直转下去`);
    }
    t.end();
});

test('非 warp 时每圈只让出一次（读条件不多停一帧）', async t => {
    for (const compiled of [false, true]) {
        // 和内置的「重复执行直到」比：同样几帧走到同一圈
        for (const steps of [1, 2, 3]) {
            const mine = await run(whileProject(false), compiled, steps);
            const builtin = await run(whileProject(false, undefined, true), compiled, steps);
            t.same(mine.log, builtin.log, `${compiled ? '编译' : '解释'}：${steps} 帧后 ${builtin.log.join(',')}`);
            t.equal(mine.log.length, steps, '每帧一圈');
        }
    }
    t.end();
});

test('warp 定义一帧跑完', async t => {
    for (const compiled of [false, true]) {
        const {log} = await run(whileProject(true), compiled, 1);
        t.same(log, ['1', '2', '3', '4', '5', 'done'], compiled ? '编译' : '解释');
    }
    t.end();
});

test('字面量、空格子：直接按值', async t => {
    await both(t, () => {
        const b = {
            f: blk('event_whenflagclicked', {topLevel: true, x: 0, y: 0, next: 's0'}),
            s0: setI(text(7), 'c1'),
            // 字面量 abc；第二格空着（调用上没这一格）
            c1: call('twice %s %s', ['ta', 'tb'], {ta: text('abc')}, 'c2'),
            // 放的是变量：读两次，中间 i 加了 1
            c2: call('twice %s %s', ['ta', 'tb'], {ta: [3, I, [10, '']], tb: [3, 'j1', [10, '']]}),
            j1: blk('operator_join', {inputs: {STRING1: text('x'), STRING2: [3, I, [10, '']]}}),
            td: blk('procedures_definition', {topLevel: true, x: 0, y: 600, inputs: {custom_block: [1, 'tp']}, next: 't1'}),
            tp: proto('twice %s %s', ['ta', 'tb'], ['a', 'b'], [LAZY, LAZY]),
            t1: add([3, 'ra1', [10, '']], 't2'),
            ra1: argS('a'),
            t2: add([3, 'rb1', [10, '']], 't3'),
            rb1: argS('b'),
            t3: changeI(1, 't4'),
            t4: add([3, 'ra2', [10, '']], 't5'),
            ra2: argS('a'),
            t5: add([3, 'rb2', [10, '']]),
            rb2: argS('b')
        };
        return project(b);
    }, log => {
        t.same(log, ['abc', '', 'abc', '', '8', 'x8', '9', 'x9']);
    });
    t.end();
});

/*
 * 嵌套：外层 wrap (n) 是普通参数，里面调 while <(i) < (n)> —— 条件里的 n 是调用处（wrap）的参数。
 * 再一层：wrap2 ⟨c⟩ 自己的 c 也是重新计算的，原样交给 while（参数积木本身就是那块积木），
 * 另一次包一层「不成立 不成立」交下去。
 */
test('嵌套：参数里引用外层的参数、外层的重新计算参数原样往里传', async t => {
    await both(t, () => {
        const b = {
            f: blk('event_whenflagclicked', {topLevel: true, x: 0, y: 0, next: 's0'}),
            s0: setI(text(0), 'c1'),
            c1: call('wrap %s', ['na'], {na: text(3)}, 'm1'),
            m1: add(text('|'), 's1'),
            s1: setI(text(0), 'c2'),
            c2: call('wrap2 %b', ['ca'], {ca: [2, 'lt2']}, 'm2'),
            lt2: lt([3, I, [10, '']], text(2)),
            m2: add(text('|')),

            // wrap (n)：while <(i) < (n)> { i 加 1；记下 i }
            nd: blk('procedures_definition', {topLevel: true, x: 300, y: 0, inputs: {custom_block: [1, 'np']}, next: 'n1'}),
            np: proto('wrap %s', ['na'], ['n'], [null]),
            n1: call('while %b %c', ['wc', 'wb'], {wc: [2, 'nlt'], SUBSTACKwb: [2, 'nb1']}),
            nlt: lt([3, I, [10, '']], [3, 'nr', [10, '']]),
            nr: argS('n'),
            nb1: changeI(1, 'nb2'),
            nb2: add([3, I, [10, '']]),

            // wrap2 ⟨c⟩（c 重新计算）：while <c> {i 加 1；记 a+i}；i = 0；while <not <not c>> {i 加 1；记 b+i}
            ed: blk('procedures_definition', {topLevel: true, x: 300, y: 300, inputs: {custom_block: [1, 'ep']}, next: 'e1'}),
            ep: proto('wrap2 %b', ['ca'], ['c'], [LAZY]),
            e1: call('while %b %c', ['wc', 'wb'], {wc: [2, 'ec'], SUBSTACKwb: [2, 'eb1']}, 'e2'),
            ec: argB('c'),
            eb1: changeI(1, 'eb2'),
            eb2: add([3, 'ej1', [10, '']]),
            ej1: blk('operator_join', {inputs: {STRING1: text('a'), STRING2: [3, I, [10, '']]}}),
            e2: setI(text(0), 'e3'),
            e3: call('while %b %c', ['wc', 'wb'], {wc: [2, 'en1'], SUBSTACKwb: [2, 'fb1']}),
            en1: blk('operator_not', {inputs: {OPERAND: [2, 'en2']}}),
            en2: blk('operator_not', {inputs: {OPERAND: [2, 'ec2']}}),
            ec2: argB('c'),
            fb1: changeI(1, 'fb2'),
            fb2: add([3, 'ej2', [10, '']]),
            ej2: blk('operator_join', {inputs: {STRING1: text('b'), STRING2: [3, I, [10, '']]}})
        };
        defineWhile(b);
        return project(b);
    }, log => {
        t.same(log, ['1', '2', '3', '|', 'a1', 'a2', 'b1', 'b2', '|']);
    });
    t.end();
});

/*
 * 递归：count ⟨c⟩：如果 <c> 那么 { 记下 i；i 加 1；count ⟨c⟩ }。参数一路原样往下传，每一层读到的
 * 都是最外面那次调用处的 <(i) < 4>。
 */
test('递归：重新计算的参数一层层往下传', async t => {
    await both(t, () => {
        const b = {
            f: blk('event_whenflagclicked', {topLevel: true, x: 0, y: 0, next: 's0'}),
            s0: setI(text(0), 'c1'),
            c1: call('count %b', ['ka'], {ka: [2, 'lt1']}, 'done'),
            lt1: lt([3, I, [10, '']], text(4)),
            done: add(text('done')),
            kd: blk('procedures_definition', {topLevel: true, x: 300, y: 0, inputs: {custom_block: [1, 'kp']}, next: 'k1'}),
            kp: proto('count %b', ['ka'], ['c'], [LAZY]),
            k1: blk('control_if', {inputs: {CONDITION: [2, 'kc'], SUBSTACK: [2, 'k2']}}),
            kc: argB('c'),
            k2: add([3, I, [10, '']], 'k3'),
            k3: changeI(1, 'k4'),
            k4: call('count %b', ['ka'], {ka: [2, 'kc2']}),
            kc2: argB('c')
        };
        return project(b);
    }, log => {
        t.same(log, ['0', '1', '2', '3', 'done']);
    });
    t.end();
});

/* 条件里放一块带返回值的自制积木（它自己有参数、有副作用）：每读一次调一次 */
test('带返回值的自制积木放进重新计算的参数', async t => {
    await both(t, () => {
        const b = {
            f: blk('event_whenflagclicked', {topLevel: true, x: 0, y: 0, next: 's0'}),
            s0: setI(text(0), 'c1'),
            c1: call('while %b %c', ['wc', 'wb'], {wc: [2, 'r1']}, 'done'),
            r1: callR('below %s', ['ba'], {ba: text(3)}, 'boolean'),
            done: add(text('done')),
            // below (n)：记下 ?；i 加 1；返回 <(i) < (n) + 1>
            bd: blk('procedures_definition', {topLevel: true, x: 300, y: 0, inputs: {custom_block: [1, 'bp']}, next: 'b1'}),
            bp: proto('below %s', ['ba'], ['n'], [null], {returntype: 'boolean', isreporter: 'true'}),
            b1: add(text('?'), 'b2'),
            b2: changeI(1, 'b3'),
            b3: blk('procedures_return', {inputs: {RETURN: [3, 'blt', [10, '']]}}),
            blt: lt([3, I, [10, '']], [3, 'bn', [10, '']]),
            bn: argS('n')
        };
        defineWhile(b);
        return project(b);
    }, log => {
        // i = 1, 2 成立，3 不成立：调了三次
        t.same(log, ['?', '?', '?', 'done']);
    });
    t.end();
});

/* 会让出的积木（返回 Promise 的积木）放进参数：等它的值，然后接着算 */
test('返回 Promise 的积木放进重新计算的参数', async t => {
    const build = () => {
        const b = {
            f: blk('event_whenflagclicked', {topLevel: true, x: 0, y: 0, next: 's0'}),
            s0: setI(text(0), 'c1'),
            c1: call('while %b %c', ['wc', 'wb'], {wc: [2, 'pa'], SUBSTACKwb: [2, 'b1']}, 'done'),
            pa: blk('operator_testasyncbelow', {inputs: {N: text(3)}}),
            b1: changeI(1, 'b2'),
            b2: add([3, I, [10, '']]),
            done: add(text('done'))
        };
        defineWhile(b);
        return project(b);
    };
    const results = {};
    for (const compiled of [false, true]) {
        const vm = makeTestVM();
        vm.setCompilerOptions({enabled: compiled});
        vm.runtime._primitives.operator_testasyncbelow = (args, util) => {
            const value = util.target.runtime.getTargetForStage().lookupVariableById('iid').value;
            return Promise.resolve(Number(value) < Number(args.N));
        };
        await vm.loadProject(JSON.stringify(build()));
        vm.greenFlag();
        for (let i = 0; i < 40; i++) {
            vm.runtime._step();
            await Promise.resolve();
            await Promise.resolve();
        }
        results[compiled] = logOf(vm);
        t.same(results[compiled], ['1', '2', '3', 'done'], compiled ? '编译' : '解释');
    }
    t.end();
});

test('存盘往返保留 argumentoptions，读回来照样重新计算', async t => {
    const {vm} = await run(whileProject(false), false, 1);
    const parsed = JSON.parse(vm.toJSON());
    parsed.targets[0].lists.lid[1] = [];
    const json = JSON.stringify(parsed);
    const sprite = JSON.parse(json).targets.find(target => !target.isStage);
    t.same(JSON.parse(sprite.blocks.wp.mutation.argumentoptions), [LAZY, null]);
    for (const compiled of [false, true]) {
        const again = await run(json, compiled);
        t.same(again.log, ['1', '2', '3', '4', '5', 'done'], compiled ? '编译' : '解释');
    }
    t.end();
});
