const {test} = require('tap');
const makeTestVM = require('../fixtures/make-test-vm');
const {isAsyncMutation} = require('../../src/engine/async-procedure');

/*
 * 自制积木的「异步运行」（src/engine/async-procedure.js）：调用处不等，定义在调用者所在的角色上
 * 另起一条线程跑。解释器和编译器两条路要给出一模一样的结果。
 */

const LOG = ['log', 'lid'];
const V = [12, 'v', 'vid'];
const ME = [12, 'me', 'meid'];
const text = value => [1, [10, String(value)]];

const blk = (opcode, extra) => Object.assign({opcode, next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false}, extra);

const add = (item, next = null) => blk('data_addtolist', {inputs: {ITEM: item}, fields: {LIST: LOG}, next});

const proto = (proccode, ids, names, warp, extra) => blk('procedures_prototype', {
    shadow: true,
    mutation: Object.assign({
        tagName: 'mutation', children: [], proccode,
        argumentids: JSON.stringify(ids), argumentnames: JSON.stringify(names),
        argumentdefaults: JSON.stringify(ids.map(() => '')), warp: String(warp), async: 'true'
    }, extra)
});

const call = (proccode, ids, inputs, next, warp) => blk('procedures_call', {
    inputs, next,
    mutation: {tagName: 'mutation', children: [], proccode, argumentids: JSON.stringify(ids), warp: String(warp), async: 'true'}
});

const buildProject = warp => {
    const b = {
        // 主脚本
        f1: blk('event_whenflagclicked', {topLevel: true, x: 0, y: 0, next: 's0'}),
        s0: blk('data_setvariableto', {inputs: {VALUE: text('orig')}, fields: {VARIABLE: ['me', 'meid']}, next: 's1'}),
        s1: blk('data_setvariableto', {inputs: {VALUE: text('1')}, fields: {VARIABLE: ['v', 'vid']}, next: 'c1'}),
        c1: call('work %s', ['a1'], {a1: [3, V, [10, '']]}, 's2', warp),
        s2: blk('data_setvariableto', {inputs: {VALUE: text('2')}, fields: {VARIABLE: ['v', 'vid']}, next: 'l1'}),
        l1: add(text('after'), 'c2'),
        c2: call('quit', [], {}, 'l2', false),
        l2: add(text('after2'), 'k1'),
        k1: blk('control_create_clone_of', {inputs: {CLONE_OPTION: [1, 'km']}}),
        km: blk('control_create_clone_of_menu', {shadow: true, fields: {CLONE_OPTION: ['_myself_', null]}}),

        // 定义 work (x)：循环两圈，每圈记下 x 和此刻的 v
        d1: blk('procedures_definition', {topLevel: true, x: 0, y: 400, inputs: {custom_block: [1, 'p1']}, next: 'r1'}),
        p1: proto('work %s', ['a1'], ['x'], warp),
        ar1: blk('argument_reporter_string_number', {shadow: true, fields: {VALUE: ['x', null]}}),
        r1: blk('control_repeat', {inputs: {TIMES: [1, [6, '2']], SUBSTACK: [2, 'l3']}}),
        l3: add([3, 'j1', [10, '']]),
        j1: blk('operator_join', {inputs: {STRING1: [3, 'ar2', [10, '']], STRING2: [3, V, [10, '']]}}),
        ar2: blk('argument_reporter_string_number', {fields: {VALUE: ['x', null]}}),

        // 定义 quit：「停止这个脚本」只停这条新线程
        d2: blk('procedures_definition', {topLevel: true, x: 400, y: 0, inputs: {custom_block: [1, 'p2']}, next: 'i1'}),
        p2: proto('quit', [], [], false),
        i1: blk('control_if', {inputs: {CONDITION: [2, 'n1'], SUBSTACK: [2, 'l4']}, next: 'l5'}),
        n1: blk('operator_not'),
        l4: add(text('s'), 'st'),
        st: blk('control_stop', {fields: {STOP_OPTION: ['this script', null]},
            mutation: {tagName: 'mutation', children: [], hasnext: 'false'}}),
        l5: add(text('never')),

        // 克隆体：新线程跑在克隆体身上
        h2: blk('control_start_as_clone', {topLevel: true, x: 400, y: 400, next: 's3'}),
        s3: blk('data_setvariableto', {inputs: {VALUE: text('clone')}, fields: {VARIABLE: ['me', 'meid']}, next: 'c3'}),
        c3: call('who', [], {}, null, false),
        d3: blk('procedures_definition', {topLevel: true, x: 800, y: 0, inputs: {custom_block: [1, 'p3']}, next: 'l6'}),
        p3: proto('who', [], [], false),
        l6: add([3, 'j2', [10, '']]),
        j2: blk('operator_join', {inputs: {STRING1: text('who:'), STRING2: [3, ME, [10, '']]}})
    };
    b.p1.inputs = {a1: [1, 'ar1']};
    // parent 指针
    const link = (child, parent) => {
        b[child].parent = parent;
    };
    [['s0', 'f1'], ['s1', 's0'], ['c1', 's1'], ['s2', 'c1'], ['l1', 's2'], ['c2', 'l1'], ['l2', 'c2'], ['k1', 'l2'], ['km', 'k1'],
        ['p1', 'd1'], ['ar1', 'p1'], ['r1', 'd1'], ['l3', 'r1'], ['j1', 'l3'], ['ar2', 'j1'],
        ['p2', 'd2'], ['i1', 'd2'], ['n1', 'i1'], ['l4', 'i1'], ['st', 'l4'], ['l5', 'i1'],
        ['s3', 'h2'], ['c3', 's3'], ['p3', 'd3'], ['l6', 'd3'], ['j2', 'l6']].forEach(([c, p]) => link(c, p));

    return {
        targets: [
            {isStage: true, name: 'Stage', variables: {vid: ['v', 0]}, lists: {lid: ['log', []]}, broadcasts: {},
                blocks: {}, comments: {}, currentCostume: 0,
                costumes: [{assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'backdrop1', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
                    dataFormat: 'svg', rotationCenterX: 240, rotationCenterY: 180}],
                sounds: [], volume: 100, layerOrder: 0, tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null},
            {isStage: false, name: 'S', variables: {meid: ['me', '']}, lists: {}, broadcasts: {}, blocks: b, comments: {},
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

const logOf = vm => vm.runtime.getTargetForStage().lookupVariableById('lid').value.slice();

const run = async (project, compiled) => {
    const vm = makeTestVM();
    vm.setCompilerOptions({enabled: compiled});
    await vm.loadProject(typeof project === 'string' ? project : JSON.stringify(project));
    // 记下每一条异步线程：起在哪个角色上、栈底是哪块、编没编译、在不在线程表里
    const started = [];
    const original = vm.runtime.startAsyncProcedure;
    vm.runtime.startAsyncProcedure = function (...args) {
        const thread = original.apply(this, args);
        started.push({thread, caller: args[0], listed: this.threads.includes(thread)});
        return thread;
    };
    vm.greenFlag();
    for (let i = 0; i < 10; i++) vm.runtime._step();
    return {vm, log: logOf(vm), started};
};

for (const warp of [false, true]) {
    test(`异步自制积木：调用处不等、参数按调用时的值、克隆体、停止这个脚本（${warp ? 'warp' : '非 warp'}）`, async t => {
        const results = {};
        for (const compiled of [false, true]) {
            const {vm, log, started} = await run(buildProject(warp), compiled);
            const mode = compiled ? '编译' : '解释';
            t.same(started.map(item => item.thread.topBlock), ['d1', 'd2', 'd3'], `${mode}：三次调用各起一条线程，栈底是定义帽子`);
            t.ok(started.every(item => item.listed), '新线程都进了线程表（调试器、线程计数看得到）');
            t.ok(started.every(item => item.thread.target === item.caller.target), '新线程跑在调用者的角色上');
            t.notOk(started[2].thread.target.isOriginal, '克隆体里调用的那条跑在克隆体上');
            t.ok(started.every(item => item.thread.isCompiled === compiled), `${mode}：新线程和调用者走同一条路`);
            t.ok(started.every(item => item.thread.status === 4), '跑完都结束了');
            t.equal(vm.runtime.threads.filter(thread => started.some(item => item.thread === thread)).length, 0, '结束的线程离开了线程表');
            results[compiled] = log;

            t.ok(log.indexOf('after') >= 0 && log.indexOf('after') < log.indexOf('12'), '调用者先走到下一块，定义后跑');
            t.equal(log.filter(item => item === '12').length, 2, '参数是调用那一刻的 1，读到的 v 是之后改成的 2');
            t.ok(log.includes('s') && log.includes('after2'), '「停止这个脚本」不影响调用者');
            t.notOk(log.includes('never'), '「停止这个脚本」停了新线程');
            t.same(log.filter(item => item.startsWith('who:')), ['who:clone'], '克隆体调用：跑在克隆体身上');
        }
        t.same(results[true], results[false], '编译与解释结果一致');
        t.end();
    });
}

test('异步自制积木：存盘往返保留属性，读回来照样异步', async t => {
    const {vm} = await run(buildProject(false), false);
    const json = vm.toJSON();
    const sprite = JSON.parse(json).targets.find(target => !target.isStage);
    t.equal(sprite.blocks.p1.mutation.async, 'true', '原型上的 async 留着');
    t.equal(sprite.blocks.c1.mutation.async, 'true', '调用上的 async 留着');
    for (const compiled of [false, true]) {
        const again = await run(json, compiled);
        t.ok(again.log.indexOf('after') < again.log.indexOf('12'), `${compiled ? '编译' : '解释'}：读回来仍是异步`);
    }
    t.end();
});

test('异步自制积木：去掉属性就是同步（老版本的行为）', async t => {
    const project = buildProject(false);
    for (const id of ['p1', 'c1']) delete project.targets[1].blocks[id].mutation.async;
    for (const compiled of [false, true]) {
        const {log} = await run(project, compiled);
        t.ok(log.indexOf('12') < log.indexOf('after'), `${compiled ? '编译' : '解释'}：同步调用等定义跑完`);
    }
    t.end();
});

test('异步自制积木：C 型积木写了 async 也按同步', async t => {
    const project = buildProject(false);
    const b = project.targets[1].blocks;
    // work 改成 C 型：「work %s %c」，口空着；调用处等它跑完才往下
    b.p1.mutation.proccode = b.c1.mutation.proccode = 'work %s %c';
    b.p1.mutation.argumentids = b.c1.mutation.argumentids = JSON.stringify(['a1', 'a2']);
    b.p1.mutation.argumentnames = JSON.stringify(['x', 'body']);
    b.p1.mutation.argumentdefaults = JSON.stringify(['', '']);
    t.notOk(isAsyncMutation(b.p1.mutation), 'isAsyncMutation 不认 C 型');
    for (const compiled of [false, true]) {
        const {log} = await run(project, compiled);
        const firstWork = log.findIndex(item => /^1\d$/.test(item));
        t.ok(firstWork >= 0 && firstWork < log.indexOf('after'), `${compiled ? '编译' : '解释'}：同步调用等定义跑完`);
    }
    t.end();
});

test('isAsyncMutation：返回值积木不算', t => {
    t.ok(isAsyncMutation({async: 'true'}));
    t.ok(isAsyncMutation({async: 'true', returntype: 'none'}));
    t.notOk(isAsyncMutation({async: 'false'}));
    t.notOk(isAsyncMutation({async: 'true', returntype: 'string'}));
    t.notOk(isAsyncMutation({async: 'true', returntype: 'boolean'}));
    t.notOk(isAsyncMutation({async: 'true', isreporter: 'true'}));
    t.notOk(isAsyncMutation(null));
    t.end();
});
