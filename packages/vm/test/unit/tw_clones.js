const Runtime = require('../../src/engine/runtime');
const Sprite = require('../../src/sprites/sprite');

const {test} = require('tap');

test('clone counter', t => {
    const rt = new Runtime();
    const sprite = new Sprite(null, rt);
    const original = sprite.createClone();
    t.equal(rt._cloneCounter, 0);
    const clone = original.makeClone();
    t.equal(rt._cloneCounter, 1);
    clone.dispose();
    t.equal(rt._cloneCounter, 0);
    original.dispose();
    t.equal(rt._cloneCounter, 0);
    t.end();
});

test('扩展写 _cloneCounter 不会把计数改歪', t => {
    const rt = new Runtime();
    const sprite = new Sprite(null, rt);
    const original = sprite.createClone();
    const a = original.makeClone();
    original.makeClone();
    // 「更多侦测」在停止后的 setTimeout 里就是这么写的，晚于新一轮克隆体建好时会把计数清成 0
    rt._cloneCounter = 0;
    t.equal(rt._cloneCounter, 2, '写入被忽略，读到的还是场上的克隆体数');
    a.dispose();
    t.equal(rt._cloneCounter, 1, '之后照常增减');
    t.end();
});
