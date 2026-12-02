const test = require('tap').test;

const Runtime = require('../../src/engine/runtime');
const Scratch3PenBlocks = require('../../src/extensions/scratch3_pen/index');

test('_clampPenSize', t => {
    const rt = new Runtime();
    const pen = new Scratch3PenBlocks(rt);

    // 原版把粗细卡在 1–1200，这条限制已经去掉：只要求不是负数
    t.equal(pen._clampPenSize(-1), 0);
    t.equal(pen._clampPenSize(0), 0);
    t.equal(pen._clampPenSize(0.25), 0.25, '细到 0.25 也画得出来');
    t.equal(pen._clampPenSize(1), 1);
    t.equal(pen._clampPenSize(10), 10);
    t.equal(pen._clampPenSize(1000), 1000);
    t.equal(pen._clampPenSize(1200), 1200);
    t.equal(pen._clampPenSize(1201), 1201, '超过 1200 不再被压回去');

    t.end();
});
