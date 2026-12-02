const tap = require('tap');
const makeTestVM = require('../fixtures/make-test-vm');

/*
 * 「将变量设为」那一格存成了数字框（右键从「增加」换过来的老作品）：读进来改回文本框，
 * 值不变；本来就是文本框、或者别的积木的数字框不动。
 */
const project = () => ({
    targets: [{
        isStage: true, name: 'Stage', variables: {v: ['my variable', 0]}, lists: {}, broadcasts: {},
        blocks: {
            set: {opcode: 'data_setvariableto', next: 'change', parent: null, topLevel: true, x: 0, y: 0,
                inputs: {VALUE: [1, [4, '5']]}, fields: {VARIABLE: ['my variable', 'v']}, shadow: false},
            change: {opcode: 'data_changevariableby', next: 'set2', parent: 'set',
                inputs: {VALUE: [1, [4, '1']]}, fields: {VARIABLE: ['my variable', 'v']}, shadow: false},
            set2: {opcode: 'data_setvariableto', next: null, parent: 'change',
                inputs: {VALUE: [1, [10, 'hello']]}, fields: {VARIABLE: ['my variable', 'v']}, shadow: false}
        },
        comments: {}, currentCostume: 0,
        costumes: [{name: 'b', assetId: 'cd21514d0531fdffb22204e0ec5ed84a', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', dataFormat: 'svg', rotationCenterX: 240, rotationCenterY: 180}],
        sounds: [], volume: 100, layerOrder: 0
    }],
    monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

tap.test('将变量设为的数字框读进来变回文本框', async t => {
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project()));
    const blocks = vm.runtime.getTargetForStage().blocks;
    const shadowOf = id => blocks.getBlock(blocks.getBlock(id).inputs.VALUE.shadow);
    const s1 = shadowOf('set');
    t.equal(s1.opcode, 'text');
    t.same(Object.keys(s1.fields), ['TEXT']);
    t.equal(s1.fields.TEXT.value, '5');
    t.equal(shadowOf('change').opcode, 'math_number', '增加那一格不动');
    t.equal(shadowOf('set2').fields.TEXT.value, 'hello', '本来就是文本框的不动');
    const saved = JSON.parse(vm.toJSON()).targets[0].blocks;
    t.same(saved.set.inputs.VALUE, [1, [10, '5']], '存回去是文本');
    vm.runtime.greenFlag();
    t.end();
});
