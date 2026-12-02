const test = require('tap').test;
const {frameTiles, frameRoom, cellPhase} = require('../../src/engine/tilemap/frames');

/*
 * 瓦片动画的帧怎么排（frames.js）：大瓦片按二维排（照 Godot），1×1 的旧数据按帧距线性往后数，结果不变。
 * 图块集 8 列 × 4 行，32 块。
 */

const COLS = 8;
const ROWS = 4;
const COUNT = 32;
const list = (info, index) => frameTiles(info, index, COLS, ROWS, COUNT);

test('大瓦片横排：2×1 的植物每帧往右隔两格', t => {
    t.same(list({span: [2, 1], frames: 4}, 1), [1, 3, 5, 7]);
    t.end();
});

test('多行：2×2 的树每行 3 帧，下一排从两行以下起，不落到自己的下半截上', t => {
    t.same(list({span: [2, 2], frames: 6, animColumns: 3}, 1), [1, 3, 5, 17, 19, 21]);
    t.end();
});

test('竖排、间隔', t => {
    t.same(list({span: [2, 1], frames: 3, animColumns: 1}, 1), [1, 9, 17]);
    t.same(list({span: [2, 1], frames: 2, animGap: [1, 0]}, 1), [1, 4]);
    t.same(list({frames: 3, animGap: [1, 0]}, 1), [1, 3, 5], '1×1 写了间隔也按二维排');
    t.end();
});

test('放不下的帧截掉', t => {
    t.equal(list({span: [2, 2], frames: 99}, 1).length, 8);
    t.equal(frameRoom({span: [2, 1]}, 7, COLS, ROWS, COUNT), 4, '最右边那两列只放得下一帧一行');
    t.equal(frameRoom({span: [2, 1], animColumns: 5}, 1, COLS, ROWS, COUNT), 16, '每行要 5 帧但只放得下 4 帧');
    t.end();
});

test('旧数据：1×1 按帧距线性往后数，和以前一样', t => {
    t.same(list({frames: 3}, 2), [2, 3, 4]);
    t.same(list({frames: 3, step: 7}, 2), [2, 9, 16]);
    t.same(list({frames: 1, span: [2, 1]}, 1), [1], '不动的只有它自己');
    t.same(list(null, 5), [5]);
    t.end();
});

test('错开的相位只看格子坐标', t => {
    t.equal(cellPhase(-5, 7), cellPhase(-5, 7));
    t.not(cellPhase(1, 2), cellPhase(2, 1));
    const seen = new Set();
    for (let c = 0; c < 64; c++) {
        const p = cellPhase(c, 3);
        t.ok(p >= 0 && p < 1);
        seen.add(Math.floor(p * 4));
    }
    t.equal(seen.size, 4, '一行里四种起始帧都有');
    t.end();
});
