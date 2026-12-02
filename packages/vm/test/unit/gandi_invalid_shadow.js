const test = require('tap').test;
const sb3 = require('../../src/serialization/sb3');

const project = () => ({
    a: {opcode: 'data_setvariableto', next: null, parent: null, topLevel: true, shadow: false, fields: {}, inputs: {
        // 被盖住的影子指向一块普通积木：它同时插在 b 里。
        VALUE: [3, 'b', 'c']
    }},
    b: {opcode: 'operator_add', next: null, parent: 'a', topLevel: false, shadow: false, fields: {}, inputs: {
        NUM1: [3, 'c', [4, '']],
        // 被盖住的影子指向不存在的块。
        NUM2: [3, 'c2', 'gone']
    }},
    c: {opcode: 'motion_xposition', next: null, parent: 'b', topLevel: false, shadow: false, fields: {}, inputs: {}},
    c2: {opcode: 'motion_yposition', next: null, parent: 'b', topLevel: false, shadow: false, fields: {}, inputs: {}}
});

test('读入时摘掉不是影子块的「被盖住的影子」', t => {
    const blocks = sb3.deserializeBlocks(project());
    t.equal(blocks.a.inputs.VALUE.block, 'b');
    t.equal(blocks.a.inputs.VALUE.shadow, null);
    t.equal(blocks.b.inputs.NUM2.block, 'c2');
    t.equal(blocks.b.inputs.NUM2.shadow, null);
    t.end();
});

test('真的影子块留着', t => {
    const blocks = sb3.deserializeBlocks(project());
    const {block, shadow} = blocks.b.inputs.NUM1;
    t.equal(block, 'c');
    t.ok(shadow);
    t.equal(blocks[shadow].shadow, true);
    t.end();
});
