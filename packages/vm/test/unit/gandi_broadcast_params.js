const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');

const prim = (value) => [1, [10, String(value)]];

/*
 * 舞台上一个发送脚本、一个接收脚本：把收到的两颗椭圆写进变量。
 * 接收脚本的椭圆故意改了名（甲、乙），证明是按位置对应而不是按名字。
 */
const project = ({opcode = 'event_broadcast', args = ['苹果', 7], paramNames = ['甲', '乙'], extraSend = null} = {}) => {
    const blocks = {
        flag: {opcode: 'event_whenflagclicked', next: 'send', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0},
        send: {
            opcode,
            next: extraSend ? 'send2' : (opcode === 'event_broadcastandwait' ? 'after' : null),
            parent: 'flag',
            inputs: {BROADCAST_INPUT: [1, [11, 'm', 'msgid']]},
            fields: {},
            shadow: false,
            topLevel: false
        },
        hat: {
            opcode: 'event_whenbroadcastreceived',
            next: 'setA',
            parent: null,
            inputs: {},
            fields: {BROADCAST_OPTION: ['m', 'msgid']},
            shadow: false,
            topLevel: true,
            x: 0,
            y: 200
        },
        setA: {opcode: 'data_setvariableto', next: 'setB', parent: 'hat', inputs: {VALUE: [3, 'readA', [10, '']]}, fields: {VARIABLE: ['a', 'varA']}, shadow: false, topLevel: false},
        readA: {opcode: 'ccw_hat_parameter', next: null, parent: 'setA', inputs: {}, fields: {VALUE: [paramNames[0] || '甲', null]}, shadow: false, topLevel: false},
        setB: {opcode: 'data_setvariableto', next: null, parent: 'setA', inputs: {VALUE: [3, 'readB', [10, '']]}, fields: {VARIABLE: ['b', 'varB']}, shadow: false, topLevel: false}
    };
    blocks.readB = {opcode: 'ccw_hat_parameter', next: null, parent: 'setB', inputs: {}, fields: {VALUE: [paramNames[1] || '乙', null]}, shadow: false, topLevel: false};
    if (args.length) {
        blocks.send.mutation = {tagName: 'mutation', children: [], items: String(args.length), prefix: 'ARG'};
        args.forEach((value, i) => {
            blocks.send.inputs[`ARG${i + 1}`] = prim(value);
        });
    }
    if (paramNames.length) {
        blocks.hat.mutation = {tagName: 'mutation', children: [], items: String(paramNames.length), prefix: 'PARAM'};
        paramNames.forEach((name, i) => {
            const id = `oval${i + 1}`;
            blocks[id] = {opcode: 'ccw_hat_parameter', next: null, parent: 'hat', inputs: {}, fields: {VALUE: [name, null]}, shadow: true, topLevel: false};
            blocks.hat.inputs[`PARAM${i + 1}`] = [1, id];
        });
    }
    if (opcode === 'event_broadcastandwait') {
        blocks.after = {opcode: 'data_setvariableto', next: null, parent: 'send', inputs: {VALUE: [3, 'readAfter', [10, '']]}, fields: {VARIABLE: ['c', 'varC']}, shadow: false, topLevel: false};
        blocks.readAfter = {opcode: 'data_variable', next: null, parent: 'after', inputs: {}, fields: {VARIABLE: ['a', 'varA']}, shadow: false, topLevel: false};
    }
    return {
        targets: [{
            isStage: true,
            name: 'Stage',
            variables: {varA: ['a', 0], varB: ['b', 0], varC: ['c', 0]},
            lists: {},
            broadcasts: {msgid: 'm'},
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

const run = async (json, compiled) => {
    const vm = makeTestVM();
    vm.setCompilerOptions({enabled: compiled});
    await vm.loadProject(JSON.stringify(json));
    vm.greenFlag();
    for (let i = 0; i < 8; i++) vm.runtime._step();
    const stage = vm.runtime.getTargetForStage();
    return {vm, a: stage.variables.varA.value, b: stage.variables.varB.value, c: stage.variables.varC.value};
};

for (const compiled of [false, true]) {
    const mode = compiled ? '编译' : '解释';

    test(`${mode}：按位置绑到椭圆名字上`, async t => {
        const {a, b} = await run(project(), compiled);
        t.equal(String(a), '苹果');
        t.equal(String(b), '7');
    });

    test(`${mode}：广播并等待也带得过去，并且等接收脚本跑完`, async t => {
        const {a, b, c} = await run(project({opcode: 'event_broadcastandwait'}), compiled);
        t.equal(String(a), '苹果');
        t.equal(String(b), '7');
        t.equal(String(c), '苹果');
    });

    test(`${mode}：参数比椭圆少，多的椭圆读到空`, async t => {
        const {a, b} = await run(project({args: ['苹果']}), compiled);
        t.equal(String(a), '苹果');
        t.equal(String(b), '');
    });

    test(`${mode}：参数比椭圆多，多的丢掉`, async t => {
        const {a, b} = await run(project({args: [1, 2, 3]}), compiled);
        t.equal(String(a), '1');
        t.equal(String(b), '2');
    });

    test(`${mode}：不带参数的广播，椭圆读到空`, async t => {
        const {a, b} = await run(project({args: []}), compiled);
        t.equal(String(a), '');
        t.equal(String(b), '');
    });

    test(`${mode}：接收方没有椭圆也照常启动`, async t => {
        const {a} = await run(project({paramNames: []}), compiled);
        t.equal(String(a), '');
    });

    test(`${mode}：名字叫 hasOwnProperty 的椭圆不会让脚本抛错`, async t => {
        const {a, b} = await run(project({paramNames: ['hasOwnProperty', '乙']}), compiled);
        t.equal(String(a), '苹果');
        t.equal(String(b), '7');
    });
}

test('重启接收脚本时，不带参数的这次不留上一次的值', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project()));
    const runtime = vm.runtime;
    const stage = runtime.getTargetForStage();
    const first = runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'm'}, null, ['x', 'y']);
    t.same(first[0].hatParam, {甲: 'x', 乙: 'y'});
    const again = runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'm'});
    t.equal(again.length, 1);
    t.notOk(again[0].hatParam, '不带参数就没有 hatParam');
    t.ok(stage);
});

test('存档往返：mutation、参数、椭圆都还在，不带参数的积木不长 mutation', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project()));
    const saved = JSON.parse(vm.toJSON()).targets[0].blocks;
    const send = Object.values(saved).find(b => b.opcode === 'event_broadcast');
    const hat = Object.values(saved).find(b => b.opcode === 'event_whenbroadcastreceived');
    t.equal(send.mutation.items, '2');
    t.ok(send.inputs.ARG1 && send.inputs.ARG2);
    t.equal(hat.mutation.items, '2');
    t.ok(hat.inputs.PARAM1 && hat.inputs.PARAM2);

    const plain = makeTestVM();
    await plain.loadProject(JSON.stringify(project({args: [], paramNames: []})));
    const blocks = JSON.parse(plain.toJSON()).targets[0].blocks;
    t.notOk(Object.values(blocks).find(b => b.opcode === 'event_broadcast').mutation);
    t.notOk(Object.values(blocks).find(b => b.opcode === 'event_whenbroadcastreceived').mutation);
});

test('收掉的参数（items 变小）不再算数', async t => {
    const json = project();
    json.targets[0].blocks.send.mutation.items = '1';
    const {a, b} = await run(json, true);
    t.equal(String(a), '苹果');
    t.equal(String(b), '');
    const off = await run(json, false);
    t.equal(String(off.a), '苹果');
    t.equal(String(off.b), '');
});

test('编译模式不进兼容层：摘掉解释器的实现照样跑', async t => {
    for (const opcode of ['event_broadcast', 'event_broadcastandwait']) {
        const vm = makeTestVM();
        vm.setCompilerOptions({enabled: true});
        await vm.loadProject(JSON.stringify(project({opcode})));
        delete vm.runtime._primitives[opcode];
        vm.greenFlag();
        for (let i = 0; i < 8; i++) vm.runtime._step();
        t.equal(String(vm.runtime.getTargetForStage().variables.varA.value), '苹果', opcode);
    }
});
