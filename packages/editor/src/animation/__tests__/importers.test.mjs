// 动画导入的纯函数：网格、Aseprite 数据、时长换算、摆放和识别。不开浏览器。
// 用法（在 gandi-gui-3.0 里）：node src/animation/__tests__/importers.test.mjs
// importers.ts 后半截要 VM 和浏览器，这里把 @/… 和 ./model 换成空壳，只测前半截。
// 最后一节用 VM 真正的识别规则（scratch-vm 的 detect.js）验：照 planPlacement / costumeNameOf 摆出来的造型，
// 认出来的片段和帧顺序就是导入的那样。
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const gui = path.resolve(here, '../../..');
const require = createRequire(import.meta.url);
const {detectClips} = require(path.resolve(gui, '../vm/src/engine/animation/detect.js'));

const STUB = `
export const t = (s, p) => (p ? s.replace(/\\{(\\w+)\\}/g, (m, k) => (k in p ? String(p[k]) : m)) : s);
export const tm = s => s;
export const engine = {};
export const storeAsset = () => ({});
export const costumeKey = c => c.name;
export const folderFromEngine = s => s.split('//').join('/');
export const notifyTreeChanged = () => {};
export const decodeGif = () => { throw new Error('stub'); };
export const canEdit = () => true;
export const foldersOf = () => [];
export const costumeChange = (_id, _label, run) => run(() => {});
export const docFor = () => null;
export const writeClips = () => [];
`;
const out = await build({
    entryPoints: [path.join(gui, 'src/animation/importers.ts')],
    bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{name: 'stub', setup (b) {
        b.onResolve({filter: /^(@\/|\.\/model$)/}, args => ({path: args.path, namespace: 'stub'}));
        b.onLoad({filter: /.*/, namespace: 'stub'}, () => ({contents: STUB, loader: 'js'}));
    }}]
});
const m = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'));

let passed = 0;
const test = (name, fn) => {
    try {
        fn();
        passed++;
        console.log(`ok    ${name}`);
    } catch (err) {
        console.log(`FAIL  ${name}`);
        throw err;
    }
};

/* ---------------- 时长换算 ---------------- */
test('timingOf：等长帧', () => assert.deepEqual(m.timingOf([100, 100, 100]), {fps: 10, d: [1, 1, 1]}));
test('timingOf：最短帧定帧率，其余按倍数', () => assert.deepEqual(m.timingOf([100, 100, 200]), {fps: 10, d: [1, 1, 2]}));
test('timingOf：除不尽的帧率留两位', () => assert.deepEqual(m.timingOf([120, 240, 360]), {fps: 8.33, d: [1, 2, 3]}));
test('timingOf：拍数取到 0.5', () => assert.deepEqual(m.timingOf([70, 100]), {fps: 14.29, d: [1, 1.5]}));
test('timingOf：比 1/60 秒还短的夹到 60，拍数不小于 0.5', () => assert.deepEqual(m.timingOf([5, 10, 50]), {fps: 60, d: [0.5, 0.5, 3]}));
test('timingOf：比 1 秒还长的夹到 1，拍数按真实时长', () => assert.deepEqual(m.timingOf([2000, 4000]), {fps: 1, d: [2, 4]}));
test('timingOf：坏值当 100ms', () => assert.deepEqual(m.timingOf([0, NaN, 100]), {fps: 10, d: [1, 1, 1]}));
test('timingOf：空', () => assert.deepEqual(m.timingOf([]), {fps: 10, d: []}));

/* ---------------- 精灵图网格 ---------------- */
test('sheetGrid：按行列数', () => {
    const g = m.sheetGrid(128, 64, {by: 'count', cols: 4, rows: 2, frameW: 0, frameH: 0, margin: 0, spacing: 0});
    assert.equal(g.frameW, 32);
    assert.equal(g.frameH, 32);
    assert.equal(g.cells.length, 8);
    assert.deepEqual(g.cells[5], {x: 32, y: 32, w: 32, h: 32});
});
test('sheetGrid：边距和间隔', () => {
    // 2 + 16 + 1 + 16 + 1 + 16 + 1 + 16 + 2 = 71
    const g = m.sheetGrid(71, 20, {by: 'count', cols: 4, rows: 1, frameW: 0, frameH: 0, margin: 2, spacing: 1});
    assert.equal(g.frameW, 16);
    assert.equal(g.frameH, 16);
    assert.deepEqual(g.cells.map(c => c.x), [2, 19, 36, 53]);
    assert.equal(g.cells[0].y, 2);
});
test('sheetGrid：按单帧尺寸，余下的不足一格丢掉', () => {
    const g = m.sheetGrid(100, 50, {by: 'size', cols: 0, rows: 0, frameW: 32, frameH: 32, margin: 0, spacing: 0});
    assert.equal(g.cols, 3);
    assert.equal(g.rows, 1);
    assert.equal(g.cells.length, 3);
});
test('sheetGrid：按单帧尺寸带间隔', () => {
    const g = m.sheetGrid(70, 70, {by: 'size', cols: 0, rows: 0, frameW: 16, frameH: 16, margin: 1, spacing: 2});
    // (68 + 2) / 18 = 3
    assert.equal(g.cols, 3);
    assert.deepEqual(g.cells.slice(0, 3).map(c => c.x), [1, 19, 37]);
});
test('sheetGrid：切不出就是空', () => {
    assert.equal(m.sheetGrid(100, 10, {by: 'count', cols: 200, rows: 1, frameW: 0, frameH: 0, margin: 0, spacing: 0}).cells.length, 0);
    assert.equal(m.sheetGrid(10, 10, {by: 'size', cols: 0, rows: 0, frameW: 32, frameH: 32, margin: 0, spacing: 0}).cells.length, 0);
});
test('sheetClips：整张一个片段，跳过空白格', () => {
    const c = m.sheetClips({cols: 3, rows: 2}, {name: '跑', fps: 12, loop: 'loop', byRow: false, keep: [true, true, true, true, false, false]});
    assert.equal(c.length, 1);
    assert.equal(c[0].name, '跑');
    assert.equal(c[0].fps, 12);
    assert.deepEqual(c[0].frames.map(f => f.src), [0, 1, 2, 3]);
});
test('sheetClips：每行一个，后缀按行号，空行不出片段', () => {
    const c = m.sheetClips({cols: 2, rows: 3}, {name: 'hero', fps: 8, loop: 'pingpong', byRow: true, keep: [true, true, false, false, true, false]});
    assert.deepEqual(c.map(x => x.name), ['hero1', 'hero3']);
    assert.deepEqual(c.map(x => x.frames.map(f => f.src)), [[0, 1], [4]]);
    assert.equal(c[1].loop, 'pingpong');
});

/* ---------------- Aseprite ---------------- */
const aseFrame = (x, duration, extra = {}) => ({
    frame: {x, y: 0, w: 32, h: 32}, rotated: false, trimmed: false,
    spriteSourceSize: {x: 0, y: 0, w: 32, h: 32}, sourceSize: {w: 32, h: 32}, duration, ...extra
});
const META = {
    app: 'https://www.aseprite.org/', image: 'hero.png', format: 'RGBA8888', size: {w: 128, h: 32}, scale: '1',
    frameTags: [
        {name: 'walk', from: 0, to: 2, direction: 'forward', color: '#000000ff'},
        {name: 'back', from: 0, to: 2, direction: 'reverse'},
        {name: 'bob', from: 1, to: 3, direction: 'pingpong'},
        {name: 'jump', from: 2, to: 3, direction: 'forward', repeat: '1'}
    ]
};
const ARRAY = {
    frames: [
        {filename: 'hero 0.aseprite', ...aseFrame(0, 100)},
        {filename: 'hero 1.aseprite', ...aseFrame(32, 100)},
        {filename: 'hero 2.aseprite', ...aseFrame(64, 200)},
        {filename: 'hero 3.aseprite', ...aseFrame(96, 50)}
    ],
    meta: META
};
const HASH = {frames: Object.fromEntries(ARRAY.frames.map(({filename, ...rest}) => [filename, rest])), meta: META};

test('parseAseprite：array 和 hash 读出来一样', () => {
    const a = m.parseAseprite(ARRAY);
    const h = m.parseAseprite(JSON.stringify(HASH));
    assert.equal(a.frames.length, 4);
    assert.deepEqual(h.frames, a.frames);
    assert.equal(a.image, 'hero.png');
    assert.deepEqual(a.tags.map(x => x.name), ['walk', 'back', 'bob', 'jump']);
    assert.deepEqual(a.frames.map(f => f.duration), [100, 100, 200, 50]);
});
test('parseAseprite：hash 的键是数字时按数字顺序', () => {
    const doc = m.parseAseprite({frames: {2: aseFrame(64, 100), 0: aseFrame(0, 100), 1: aseFrame(32, 100)}, meta: {}});
    assert.deepEqual(doc.frames.map(f => f.frame.x), [0, 32, 64]);
});
test('parseAseprite：不是 Aseprite 的 JSON 报错', () => {
    assert.throws(() => m.parseAseprite({foo: 1}), /Aseprite/);
    assert.throws(() => m.parseAseprite({frames: []}), /Aseprite/);
});
test('asepriteClips：每个标签一个片段，方向决定顺序和循环', () => {
    const clips = m.asepriteClips(m.parseAseprite(ARRAY), 'hero');
    const walk = clips.find(c => c.name === 'walk');
    assert.deepEqual(walk.frames.map(f => f.src), [0, 1, 2]);
    assert.equal(walk.loop, 'loop');
    assert.equal(walk.fps, 10);
    assert.deepEqual(walk.frames.map(f => f.d), [1, 1, 2]);
    const back = clips.find(c => c.name === 'back');
    assert.deepEqual(back.frames.map(f => f.src), [2, 1, 0]);
    assert.deepEqual(back.frames.map(f => f.d), [2, 1, 1]);
    assert.equal(back.loop, 'loop');
    const bob = clips.find(c => c.name === 'bob');
    assert.deepEqual(bob.frames.map(f => f.src), [1, 2, 3]);
    assert.equal(bob.loop, 'pingpong');
    // 最短 50ms → 20 帧/秒，100ms = 2 拍，200ms = 4 拍
    assert.equal(bob.fps, 20);
    assert.deepEqual(bob.frames.map(f => f.d), [2, 4, 1]);
    assert.equal(clips.find(c => c.name === 'jump').loop, 'hold');
});
test('asepriteClips：pingpong_reverse 倒序来回；越界的标签夹回范围', () => {
    const doc = m.parseAseprite({...ARRAY, meta: {...META, frameTags: [{name: 'x', from: 1, to: 9, direction: 'pingpong_reverse'}]}});
    const [x] = m.asepriteClips(doc, 'hero');
    assert.deepEqual(x.frames.map(f => f.src), [3, 2, 1]);
    assert.equal(x.loop, 'pingpong');
});
test('asepriteClips：没有标签就整个一个片段', () => {
    const doc = m.parseAseprite({...ARRAY, meta: {...META, frameTags: []}});
    const clips = m.asepriteClips(doc, 'hero');
    assert.equal(clips.length, 1);
    assert.equal(clips[0].name, 'hero');
    assert.deepEqual(clips[0].frames.map(f => f.src), [0, 1, 2, 3]);
    assert.deepEqual(clips[0].frames.map(f => f.d), [2, 2, 4, 1]);
});
test('placeAseFrame：裁过边的放回原画布的位置', () => {
    const f = m.parseAseprite({frames: [{frame: {x: 10, y: 4, w: 20, h: 30}, trimmed: true, rotated: false,
        spriteSourceSize: {x: 6, y: 2, w: 20, h: 30}, sourceSize: {w: 32, h: 40}, duration: 100}]}).frames[0];
    assert.deepEqual(m.placeAseFrame(f), {sx: 10, sy: 4, sw: 20, sh: 30, dx: 6, dy: 2, w: 20, h: 30, rotated: false});
});
test('placeAseFrame：转过的帧在图里占 h × w', () => {
    const f = m.parseAseprite({frames: [{frame: {x: 0, y: 40, w: 20, h: 30}, trimmed: true, rotated: true,
        spriteSourceSize: {x: 1, y: 3, w: 20, h: 30}, sourceSize: {w: 24, h: 36}, duration: 100}]}).frames[0];
    assert.deepEqual(m.placeAseFrame(f), {sx: 0, sy: 40, sw: 30, sh: 20, dx: 1, dy: 3, w: 20, h: 30, rotated: true});
});
test('placeAseFrame：没裁边的忽略 spriteSourceSize', () => {
    const f = m.parseAseprite({frames: [{frame: {x: 5, y: 5, w: 8, h: 8}, trimmed: false, spriteSourceSize: {x: 3, y: 3, w: 8, h: 8},
        sourceSize: {w: 8, h: 8}}]}).frames[0];
    const p = m.placeAseFrame(f);
    assert.equal(p.dx, 0);
    assert.equal(p.dy, 0);
});
test('asepriteCanvas：取各帧原画布的最大宽高', () => {
    const doc = m.parseAseprite({frames: [aseFrame(0, 100), {...aseFrame(32, 100), sourceSize: {w: 40, h: 30}}]});
    assert.deepEqual(m.asepriteCanvas(doc), {w: 40, h: 32});
});

/* ---------------- GIF ---------------- */
test('gifClip：按帧延时，有循环块的循环、没有的停在最后一帧', () => {
    const c = m.gifClip([100, 100, 300], 0, 'fire');
    assert.equal(c.name, 'fire');
    assert.equal(c.fps, 10);
    assert.deepEqual(c.frames.map(f => [f.src, f.d]), [[0, 1], [1, 1], [2, 3]]);
    assert.equal(c.loop, 'loop');
    assert.equal(m.gifClip([100], -1, 'x').loop, 'hold');
    assert.equal(m.gifClip([100], 3, 'x').loop, 'loop');
});

/* ---------------- 名字 ---------------- */
test('cleanName / uniqueName', () => {
    assert.equal(m.cleanName(' a/b  c ', 'x'), 'a-b c');
    assert.equal(m.cleanName('  ', 'x'), 'x');
    assert.equal(m.uniqueName('跑', new Set(['跑', '跑 2'])), '跑 3');
    assert.equal(m.uniqueName('跳', new Set(['跑'])), '跳');
});
test('costumeNameOf：片段名以数字结尾时隔一个 _', () => {
    assert.equal(m.costumeNameOf('跑', 1), '跑1');
    assert.equal(m.costumeNameOf('run2', 3), 'run2_3');
    assert.equal(m.costumeNameOf('跑 2', 1), '跑 2_1');
    // VM 的识别规则（detect.js 的 NUMBERED）认回片段名
    const NUMBERED = /^(.*?)[\s_-]*(\d+)$/;
    for (const clip of ['跑', 'run2', '跑 2', 'a-b', 'hero walk']) {
        for (const n of [1, 2, 12]) {
            const hit = NUMBERED.exec(m.costumeNameOf(clip, n));
            assert.equal(hit[1], clip, `${clip} #${n}`);
            assert.equal(Number(hit[2]), n);
        }
    }
});
test('baseNameOf', () => {
    assert.equal(m.baseNameOf('C:\\a\\hero.sheet.png'), 'hero.sheet');
    assert.equal(m.baseNameOf('sprites/hero.png'), 'hero');
});

/* ---------------- 摆放 ---------------- */
test('planPlacement：没有外观组，每个片段一个文件夹，避开已有的片段和文件夹', () => {
    const p = m.planPlacement({objectFolder: 'hero', variants: [], variant: null, base: null, clips: ['跑', '跳', '飞'],
        existing: [{name: '跑', frames: {'': [1]}}], childFolders: ['飞']});
    assert.deepEqual(p, [
        {name: '跑 2', folder: 'hero/跑 2', key: ''},
        {name: '跳', folder: 'hero/跳', key: ''},
        {name: '飞 2', folder: 'hero/飞 2', key: ''}
    ]);
});
test('planPlacement：默认物体在根下', () => {
    const [p] = m.planPlacement({objectFolder: '', variants: [], variant: null, base: null, clips: ['a/b'], existing: [], childFolders: []});
    assert.deepEqual(p, {name: 'a-b', folder: 'a-b', key: ''});
});
test('planPlacement：导入到外观组，别的组有同名片段可以同名', () => {
    const existing = [{name: '跑', frames: {小: [1]}}, {name: '跳', frames: {小: [1], 大: [2]}}];
    const p = m.planPlacement({objectFolder: '马里奥', variants: ['小', '大'], variant: '大', base: null, clips: ['跑', '跳'], existing,
        childFolders: []});
    assert.deepEqual(p, [
        {name: '跑', folder: '马里奥/大/跑', key: '大'},
        {name: '跳 2', folder: '马里奥/大/跳 2', key: '大'}
    ]);
});
test('planPlacement：有外观组但没选，放物体根下，帧写在第一个外观组那一键', () => {
    const [p] = m.planPlacement({objectFolder: '', variants: ['小', '大'], variant: null, base: null, clips: ['跑'],
        existing: [{name: '跑', frames: {小: [1]}}], childFolders: []});
    assert.deepEqual(p, {name: '跑 2', folder: '跑 2', key: '小'});
});
test('planPlacement：给了目标文件夹，全部放进那一个', () => {
    const p = m.planPlacement({objectFolder: 'hero', variants: [], variant: null, base: 'imp', clips: ['idle', 'run'], existing: [],
        childFolders: []});
    assert.deepEqual(p.map(x => x.folder), ['hero/imp', 'hero/imp']);
});

/* ---------------- 写回 ---------------- */
const auto = (name, frames) => ({id: `auto:${name}`, name, fps: 8, loop: 'loop', frames, events: [], sounds: [], auto: true});
const fr = (...names) => names.map(costume => ({costume, d: 1}));
test('reconcile：按名字识别出来的片段被顶替，帧和设置换成导入的', () => {
    const doc = {clips: [auto('跑', {'': fr('a', 'b')}), auto('站', {'': fr('s')})]};
    const [w] = m.reconcile(doc, [{name: '跑', key: '', fps: 12, loop: 'pingpong', frames: [{costume: 'a', d: 1}, {costume: 'b', d: 2}]}]);
    assert.equal(w.replaces, doc.clips[0]);
    assert.deepEqual(w.frames, {'': [{costume: 'a', d: 1}, {costume: 'b', d: 2}]});
    assert.equal(w.fps, 12);
});
test('reconcile：一个文件夹认成的片段装着几个导入的片段，第一个顶替、其余新建', () => {
    const doc = {clips: [auto('imp', {'': fr('i1', 'i2', 'r1', 'r2')})]};
    const ws = m.reconcile(doc, [
        {name: 'idle', key: '', fps: 8, loop: 'loop', frames: fr('i1', 'i2')},
        {name: 'run', key: '', fps: 8, loop: 'loop', frames: fr('r1', 'r2')}
    ]);
    assert.equal(ws[0].replaces, doc.clips[0]);
    assert.deepEqual(ws[0].frames[''].map(f => f.costume), ['i1', 'i2']);
    assert.equal(ws[1].replaces, null);
});
test('reconcile：补外观组，别的组的帧留着', () => {
    const doc = {clips: [auto('跑', {小: fr('x'), 大: fr('y1', 'y2')})]};
    const [w] = m.reconcile(doc, [{name: '跑', key: '大', fps: 10, loop: 'loop', frames: fr('y1', 'y2')}]);
    assert.equal(w.replaces, doc.clips[0]);
    assert.deepEqual(Object.keys(w.frames).sort(), ['大', '小']);
    assert.deepEqual(w.frames.小, fr('x'));
});
test('reconcile：存档里同名的片段（不是识别出来的）也顶替', () => {
    const own = {id: 'c1', name: '跑', fps: 8, loop: 'loop', frames: {小: fr('x')}, events: [], sounds: [], auto: false};
    const [w] = m.reconcile({clips: [own]}, [{name: '跑', key: '大', fps: 10, loop: 'loop', frames: fr('y1')}]);
    assert.equal(w.replaces, own);
    assert.deepEqual(w.frames, {小: fr('x'), 大: fr('y1')});
});
test('reconcile：识别不出来（有外观组时放在根下）就新建', () => {
    const [w] = m.reconcile({clips: [auto('跑', {小: fr('x')})]}, [{name: '跑 2', key: '小', fps: 10, loop: 'loop', frames: fr('z1')}]);
    assert.equal(w.replaces, null);
    assert.deepEqual(w.frames, {小: fr('z1')});
});

/* ---------------- 和 VM 的识别规则对一遍 ---------------- */
const fullName = (folder, name) => (folder ? `${folder.split('/').join('//')}//${name}` : name);
test('VM 识别：没有外观组时导入的每个片段一个文件夹，认出来名字、帧顺序都对', () => {
    const existing = ['hero//站'];
    const places = m.planPlacement({objectFolder: 'hero', variants: [], variant: null, base: null, clips: ['walk', 'run2'], existing: [],
        childFolders: []});
    const added = [];
    for (const p of places) {
        for (let i = 1; i <= 12; i++) added.push(fullName(p.folder, m.costumeNameOf(p.name, i)));
    }
    const d = detectClips([...existing, ...added], 'hero');
    assert.deepEqual(d.variants, []);
    assert.deepEqual(d.clips.map(c => c.name), ['站', 'walk', 'run2']);
    assert.deepEqual(d.clips.find(c => c.name === 'walk').frames[''], added.slice(0, 12));
    assert.deepEqual(d.clips.find(c => c.name === 'run2').frames[''], added.slice(12));
});
test('VM 识别：导入到外观组「大」，和「小」里的同名片段合成一个', () => {
    const small = ['m//小//跑1', 'm//小//跑2', 'm//小//跳1', 'm//大//跳1'];
    const [p] = m.planPlacement({objectFolder: 'm', variants: ['小', '大'], variant: '大', base: null, clips: ['跑'],
        existing: [{name: '跑', frames: {小: [1, 2]}}, {name: '跳', frames: {小: [1], 大: [1]}}], childFolders: []});
    const added = [1, 2, 3].map(i => fullName(p.folder, m.costumeNameOf(p.name, i)));
    const d = detectClips([...small, ...added], 'm');
    assert.deepEqual(d.variants, ['小', '大']);
    const run = d.clips.find(c => c.name === '跑');
    assert.deepEqual(run.frames.大, added);
    assert.deepEqual(run.frames.小, ['m//小//跑1', 'm//小//跑2']);
});
test('VM 识别：几个单片段文件夹并排不会被当成外观组', () => {
    const places = m.planPlacement({objectFolder: '', variants: [], variant: null, base: null, clips: ['a', 'b', 'c'], existing: [],
        childFolders: []});
    const all = places.flatMap(p => [1, 2].map(i => fullName(p.folder, m.costumeNameOf(p.name, i))));
    const d = detectClips(all, '');
    assert.deepEqual(d.variants, []);
    assert.deepEqual(d.clips.map(c => c.name), ['a', 'b', 'c']);
});

console.log(`\n${passed} passed`);
