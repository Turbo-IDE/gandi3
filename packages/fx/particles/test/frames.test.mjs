// 序列帧的计时和存档整理（frames.js）。跑法：node packages/particles/test/frames.test.mjs
import assert from 'node:assert/strict';
import {register} from 'node:module';

register('./hooks.mjs', import.meta.url);
const {frameClock, frameCountOf, normalizeFrames, packLayout, sequenceOf, totalBeats} = await import('../src/frames.js');
const {normalizeEmitter, validateConfig} = await import('../src/config.js');

let passed = 0;
const test = (name, fn) => {
    fn();
    passed++;
    console.log(`ok ${passed} - ${name}`);
};

/** 加逐帧时长之前 renderer.js 的算法，原样抄下来对照。 */
const legacy = (look, frames) => (age, life, start) => {
    if (frames <= 1) {
        return 0;
    }
    const f = look.frameMode === 'life' ? Math.min(frames - 1e-3, age / life * frames) + start : (start + age * look.fps);
    const wrapped = f % frames;
    return look.frameBlend ? wrapped : Math.floor(wrapped);
};

test('旧作品：没有 frames 字段时配置和以前一样，图集照旧', () => {
    const c = normalizeEmitter({appearance: {source: 'costume:a', columns: 4, rows: 2, fps: 10, frameMode: 'life'}});
    assert.deepEqual(c.appearance.frames, []);
    assert.equal(c.appearance.frameMode, 'life');
    assert.equal(sequenceOf(c.appearance), null);
    assert.equal(frameCountOf(c.appearance), 8);
});

test('认不得的播放方式退回循环', () => {
    assert.equal(normalizeEmitter({appearance: {frameMode: 'bounce'}}).appearance.frameMode, 'fps');
    for (const m of ['fps', 'once', 'pingpong', 'life']) {
        assert.equal(normalizeEmitter({appearance: {frameMode: m}}).appearance.frameMode, m);
    }
});

test('frames 整理：坏项丢掉、拍数夹住、字符串当一拍、最多 64 帧', () => {
    assert.deepEqual(normalizeFrames([{source: 'a', d: 2}, 'b', null, {d: 3}, {source: '', d: 1}, {source: 'c', d: -5}, {source: 'd', d: 'x'}, {source: 'e', d: 1e9}]),
        [{source: 'a', d: 2}, {source: 'b', d: 1}, {source: 'c', d: 0.05}, {source: 'd', d: 1}, {source: 'e', d: 100}]);
    assert.equal(normalizeFrames(Array.from({length: 80}, (_, i) => `f${i}`)).length, 64);
    assert.deepEqual(normalizeFrames('nope'), []);
});

test('一帧不算序列帧，两帧起算；帧数优先于图集格数', () => {
    assert.equal(sequenceOf({frames: [{source: 'a', d: 1}]}), null);
    assert.equal(frameCountOf({frames: [{source: 'a', d: 1}], columns: 3, rows: 1}), 3);
    assert.equal(frameCountOf({frames: [{source: 'a', d: 1}, {source: 'b', d: 1}], columns: 3, rows: 2}), 2);
});

test('校验：frames 是已知字段，形状不对报错', () => {
    const ok = validateConfig(JSON.stringify({emitters: [{appearance: {frames: [{source: 'a', d: 1}, 'b']}}]}));
    assert.equal(ok.ok, true, JSON.stringify(ok.errors));
    const bad = validateConfig(JSON.stringify({emitters: [{appearance: {frames: [{d: 1}]}}]}));
    assert.equal(bad.ok, false);
});

test('匀速（全是 1 拍、图集）：循环和按寿命和旧算法逐点一致', () => {
    for (const frameMode of ['fps', 'life']) {
        for (const frameBlend of [false, true]) {
            const look = {frameMode, frameBlend, fps: 7, columns: 3, rows: 2, frames: []};
            const a = frameClock(look), b = legacy(look, 6);
            for (let age = 0; age < 3; age += 0.037) {
                for (const start of [0, 2, 5]) {
                    assert.ok(Math.abs(a(age, 1.7, start) - b(age, 1.7, start)) < 1e-9, `${frameMode} ${frameBlend} ${age} ${start}`);
                }
            }
        }
    }
    // 全是 1 拍的多张造型也走同一条
    const seq = {frameMode: 'fps', fps: 4, frames: ['a', 'b', 'c'].map(source => ({source, d: 1}))};
    assert.equal(frameClock(seq)(0.8, 1, 0), 0.8 * 4 % 3 | 0);
});

test('逐帧时长：每帧按自己的拍数停留', () => {
    // 10 帧/秒：第一帧 0.1 秒，第二帧 0.3 秒，第三帧 0.1 秒，一遍 0.5 秒
    const look = {frameMode: 'fps', fps: 10, frames: [{source: 'a', d: 1}, {source: 'b', d: 3}, {source: 'c', d: 1}]};
    const at = frameClock(look);
    const seq = [0, 0.05, 0.11, 0.2, 0.39, 0.41, 0.49, 0.51, 0.65].map(age => at(age, 9, 0));
    assert.deepEqual(seq, [0, 0, 1, 1, 1, 2, 2, 0, 1]);
    assert.equal(totalBeats(look), 5);
    // 起始帧 2 = 从第 4 拍开始
    assert.equal(at(0, 9, 2), 2);
    assert.equal(at(0.11, 9, 2), 0);
});

test('播一次：播完停在最后一帧', () => {
    const at = frameClock({frameMode: 'once', fps: 10, frames: [{source: 'a', d: 1}, {source: 'b', d: 2}, {source: 'c', d: 1}]});
    assert.deepEqual([0, 0.15, 0.31, 0.39, 0.4, 5, 100].map(a => at(a, 1, 0)), [0, 1, 2, 2, 2, 2, 2]);
    const uniform = frameClock({frameMode: 'once', fps: 2, columns: 4, rows: 1, frames: []});
    assert.deepEqual([0, 0.6, 1.2, 1.9, 2, 30].map(a => uniform(a, 1, 0)), [0, 1, 2, 3, 3, 3]);
});

test('来回：两头那一帧只停一次，回程不混合', () => {
    const at = frameClock({frameMode: 'pingpong', fps: 1, frameBlend: true, columns: 4, rows: 1, frames: []});
    // 0 1 2 3 2 1 | 0 1 …
    const seq = [0.5, 1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5].map(a => at(a, 1, 0));
    assert.deepEqual(seq.map(Math.floor), [0, 1, 2, 3, 2, 1, 0, 1]);
    assert.ok(seq[0] > 0 && seq[0] < 1, '去程带小数');
    assert.equal(seq[4], 2, '回程是整数');
});

test('按寿命：总时长铺满一生，拍数当相对时长', () => {
    const at = frameClock({frameMode: 'life', fps: 99, frames: [{source: 'a', d: 1}, {source: 'b', d: 3}]});
    // 一生 2 秒：前 1/4 是第一帧
    assert.deepEqual([0, 0.49, 0.51, 1.5, 1.99, 2, 5].map(a => at(a, 2, 0)), [0, 0, 1, 1, 1, 1, 1]);
});

test('帧间混合 + 逐帧时长：小数是这一帧走过了几成', () => {
    const at = frameClock({frameMode: 'fps', fps: 10, frameBlend: true, frames: [{source: 'a', d: 2}, {source: 'b', d: 2}]});
    assert.ok(Math.abs(at(0.1, 1, 0) - 0.5) < 1e-9);
    assert.ok(Math.abs(at(0.3, 1, 0) - 1.5) < 1e-9);
});

test('fps 为 0：停在起始帧', () => {
    const at = frameClock({frameMode: 'fps', fps: 0, frames: [{source: 'a', d: 1}, {source: 'b', d: 1}, {source: 'c', d: 1}]});
    assert.equal(at(10, 1, 2), 2);
});

test('拼图集：一排放不下就换行，有空格时把第一帧补在最后一帧后面', () => {
    assert.deepEqual(packLayout(6, 32), {columns: 6, rows: 1, wrapCell: -1});
    assert.deepEqual(packLayout(20, 256), {columns: 16, rows: 2, wrapCell: 20});
    assert.deepEqual(packLayout(16, 512), {columns: 8, rows: 2, wrapCell: -1});
    const l = packLayout(64, 256);
    assert.ok(l.columns * 256 <= 4096 && l.rows * 256 <= 4096 && l.columns * l.rows >= 64);
});

const {normalizeEffect} = await import('../src/effect-doc.js');

test('效果文档往返：frames 和新的播放方式原样留着；老文档读进来没有序列帧', () => {
    const frames = [{source: 'costume:a', d: 1}, {source: 'costume:b', d: 2.5}];
    const doc = normalizeEffect({v: 2, id: 'fx', name: 'fx', layers: [{id: 'main', appearance: {source: 'costume:a', frames, frameMode: 'once', fps: 8}}]});
    const look = doc.layers[0].appearance;
    assert.deepEqual(look.frames, frames);
    assert.equal(look.frameMode, 'once');
    const again = normalizeEffect(JSON.parse(JSON.stringify(doc)));
    assert.deepEqual(again.layers[0].appearance.frames, frames);
    const old = normalizeEffect({v: 2, id: 'fx', name: 'fx', layers: [{id: 'main', appearance: {source: 'costume:a', columns: 4}}]});
    assert.deepEqual(old.layers[0].appearance.frames, []);
    assert.equal(old.layers[0].appearance.columns, 4);
});

console.log(`\n${passed} passed`);
