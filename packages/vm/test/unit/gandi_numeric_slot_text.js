const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');

/*
 * 编译器把「全作品只写数字」的变量放进数字槽（compiler/numeric-variables.js）。进槽那一下原来用
 * Cast.toNumber 换算存着的值：一个从没被积木写过、存着字符串 'NaN' 的变量作品一跑就变成数字 0，
 * 存档也写回 0；'Infinity' 变成数字，'12' 变成 12。只读不该改变量存的值，存档写回的也不能变，
 * 而且槽里的 0 让编译产物和解释器比大小的结果都不一样（'NaN' > 1 在 Scratch 里按字符串比，为真）。
 */

const VALUES = ['NaN', 'Infinity', '-Infinity', '-0', '1e400', '1e+21', '0x10', ' 5', '5.0', '12', '-3.5', 'abc', ''];

const costume = {name: 'b', dataFormat: 'svg', assetId: 'cd21514d0531fdffb22204e0ec5ed84a', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', rotationCenterX: 0, rotationCenterY: 0};
const B = (opcode, parent, next, inputs = {}, fields = {}) => ({opcode, next, parent, inputs, fields, shadow: false, topLevel: false});

const project = () => {
    const variables = {};
    VALUES.forEach((v, i) => {
        variables[`v${i}`] = [`var${i}`, v];
    });
    variables.out = ['结果', 0];
    variables.n = ['计数', '7'];
    const blocks = {
        // 只读：结果 = (var0 > 1)，再读一遍其余每个变量（当数字用）
        h: Object.assign(B('event_whenflagclicked', null, 's'), {topLevel: true, x: 0, y: 0}),
        s: B('data_setvariableto', 'h', 'c', {VALUE: [3, 'gt', [10, '']]}, {VARIABLE: ['结果', 'out']}),
        gt: B('operator_gt', 's', null, {OPERAND1: [3, [12, 'var0', 'v0'], [10, '']], OPERAND2: [1, [10, '1']]}),
        // 计数 只被写数字，进槽
        c: B('data_changevariableby', 'h', null, {VALUE: [1, [4, '1']]}, {VARIABLE: ['计数', 'n']})
    };
    let prev = 'c';
    VALUES.forEach((v, i) => {
        if (i === 0) return;
        const id = `r${i}`;
        blocks[prev].next = id;
        blocks[id] = B('looks_say', prev, null, {MESSAGE: [3, `a${i}`, [10, '']]});
        blocks[`a${i}`] = B('operator_add', id, null, {NUM1: [3, [12, `var${i}`, `v${i}`], [4, '']], NUM2: [1, [4, '0']]});
        prev = id;
    });
    return {
        targets: [{
            isStage: true, name: 'Stage', variables, lists: {}, broadcasts: {}, blocks: {}, comments: {}, currentCostume: 0,
            costumes: [costume], sounds: [], volume: 100, layerOrder: 0, tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null
        }, {
            isStage: false, name: 'S', variables: {}, lists: {}, broadcasts: {}, blocks, comments: {}, currentCostume: 0,
            costumes: [costume], sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around'
        }],
        monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
    };
};

const run = async compiled => {
    const vm = makeTestVM();
    vm.setCompilerOptions({enabled: compiled});
    await vm.loadProject(project());
    vm.greenFlag();
    for (let i = 0; i < 3; i++) vm.runtime._step();
    return vm;
};

for (const compiled of [false, true]) {
    test(`只读不改写变量的值，存档写回原样（${compiled ? '编译' : '解释'}）`, async t => {
        const vm = await run(compiled);
        const stage = vm.runtime.getTargetForStage();
        VALUES.forEach((v, i) => {
            t.equal(stage.variables[`v${i}`].value, v, `${JSON.stringify(v)} 跑完还是原来那串字`);
        });
        const saved = JSON.parse(vm.toJSON()).targets[0].variables;
        VALUES.forEach((v, i) => {
            t.equal(saved[`v${i}`][1], v, `${JSON.stringify(v)} 存档原样`);
        });
        t.equal(stage.variables.out.value, true, "'NaN' > 1 按字符串比，为真（与解释器一致）");
        t.equal(stage.variables.n.value, 8, '被写过的变量照常是新值');
        t.end();
    });
}

test('数字槽：规范数字串照样进槽，没被写过就交回原文', async t => {
    const vm = await run(true);
    const stage = vm.runtime.getTargetForStage();
    const twelve = stage.variables[`v${VALUES.indexOf('12')}`];
    t.ok(twelve._slot, "'12' 仍然进槽（优化没丢）");
    t.equal(twelve.value, '12', '读到的还是字符串');
    const nan = stage.variables[`v${VALUES.indexOf('NaN')}`];
    t.notOk(nan._slot, "'NaN' 不进槽");
    t.notOk(stage.variables[`v${VALUES.indexOf('Infinity')}`]._slot, "'Infinity' 不进槽");
    const n = stage.variables.n;
    t.ok(n._slot, '计数进槽');

    // 经取值器写：数字串记下原文，数字就是数字
    twelve.value = '30';
    t.equal(twelve.value, '30');
    twelve.value = 31;
    t.equal(twelve.value, 31);
    twelve.value = '12';
    t.equal(twelve.value, '12');
    // 槽里被编译产物写成别的数，就读到数
    twelve._slot.v = 5;
    t.equal(twelve.value, 5);
    // 写进不是规范数字的串：出槽，原样存
    twelve.value = 'NaN';
    t.notOk(twelve._slot, "写进 'NaN' 出槽");
    t.equal(twelve.value, 'NaN');
    t.end();
});
