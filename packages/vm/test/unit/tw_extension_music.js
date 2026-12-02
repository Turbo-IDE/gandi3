const test = require('tap').test;
const Music = require('../../src/extensions/scratch3_music/index.js');
const Runtime = require('../../src/engine/runtime.js');

test('_isConcurrencyLimited', t => {
    const rt = new Runtime();
    const blocks = new Music(rt);

    // 原版超过 CONCURRENCY_LIMIT 的音符直接不发声，这条限制已经去掉
    t.equal(blocks._isConcurrencyLimited(), false, '一开始不限');

    blocks._concurrencyCounter = Music.CONCURRENCY_LIMIT;
    t.equal(blocks._isConcurrencyLimited(), false, '到上限也不限');

    blocks._concurrencyCounter = Music.CONCURRENCY_LIMIT + 1;
    t.equal(blocks._isConcurrencyLimited(), false, '超过上限仍然不限 —— 和弦琶音不会丢音');

    t.end();
});
