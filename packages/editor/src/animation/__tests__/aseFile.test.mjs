// 直接读 .aseprite 文件（aseFile.ts 的解析部分）。不开浏览器：文件按格式说明手拼。
// 用法（在 gandi-gui-3.0 里）：node src/animation/__tests__/aseFile.test.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {deflateSync} from 'node:zlib';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const gui = path.resolve(here, '../../..');
const STUB = `export const t = (s, p) => (p ? s.replace(/\\{(\\w+)\\}/g, (m, k) => (k in p ? String(p[k]) : m)) : s);`;
const out = await build({
    entryPoints: [path.join(gui, 'src/animation/aseFile.ts')],
    bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent',
    plugins: [{name: 'stub', setup (b) {
        b.onResolve({filter: /^@\//}, args => ({path: args.path, namespace: 'stub'}));
        b.onLoad({filter: /.*/, namespace: 'stub'}, () => ({contents: STUB, loader: 'js'}));
    }}]
});
const m = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'));

/* ---------------- 拼文件 ---------------- */
const le = (n, v) => {
    const b = Buffer.alloc(n);
    if (n === 1) b.writeUInt8(v & 0xff);
    else if (n === 2) b.writeUInt16LE(v & 0xffff);
    else b.writeUInt32LE(v >>> 0);
    return b;
};
const s16 = v => {
    const b = Buffer.alloc(2);
    b.writeInt16LE(v);
    return b;
};
const str = s => {
    const u = Buffer.from(s, 'utf8');
    return Buffer.concat([le(2, u.length), u]);
};
const chunk = (type, body) => Buffer.concat([le(4, body.length + 6), le(2, type), body]);
const layer = ({name, flags = 3, type = 0, level = 0, blend = 0, opacity = 255}) =>
    chunk(0x2004, Buffer.concat([le(2, flags), le(2, type), le(2, level), le(2, 0), le(2, 0), le(2, blend), le(1, opacity),
        Buffer.alloc(3), str(name)]));
const celHead = (layerIdx, x, y, opacity, type, z = 0) =>
    Buffer.concat([le(2, layerIdx), s16(x), s16(y), le(1, opacity), le(2, type), s16(z), Buffer.alloc(5)]);
const celRaw = (l, x, y, w, h, px, opacity = 255, z = 0) =>
    chunk(0x2005, Buffer.concat([celHead(l, x, y, opacity, 0, z), le(2, w), le(2, h), Buffer.from(px)]));
const celZip = (l, x, y, w, h, px, opacity = 255) =>
    chunk(0x2005, Buffer.concat([celHead(l, x, y, opacity, 2), le(2, w), le(2, h), deflateSync(Buffer.from(px))]));
const celLink = (l, frameIdx) => chunk(0x2005, Buffer.concat([celHead(l, 0, 0, 255, 1), le(2, frameIdx)]));
const tags = list => chunk(0x2018, Buffer.concat([le(2, list.length), Buffer.alloc(8), ...list.map(tag =>
    Buffer.concat([le(2, tag.from), le(2, tag.to), le(1, tag.dir), le(2, tag.repeat ?? 0), Buffer.alloc(6), Buffer.alloc(3),
        Buffer.alloc(1), str(tag.name)]))]));
const palette = colors => chunk(0x2019, Buffer.concat([le(4, colors.length), le(4, 0), le(4, colors.length - 1), Buffer.alloc(8),
    ...colors.map(c => Buffer.concat([le(2, 0), Buffer.from(c)]))]));
const frame = (duration, chunks) => {
    const body = Buffer.concat(chunks);
    return Buffer.concat([le(4, body.length + 16), le(2, 0xF1FA), le(2, chunks.length), le(2, duration), Buffer.alloc(2),
        le(4, chunks.length), body]);
};
const file = ({w, h, depth = 32, transparent = 0, flags = 1, frames}) => {
    const body = Buffer.concat(frames);
    const head = Buffer.concat([le(4, 128 + body.length), le(2, 0xA5E0), le(2, frames.length), le(2, w), le(2, h), le(2, depth),
        le(4, flags), le(2, 100), le(4, 0), le(4, 0), le(1, transparent), Buffer.alloc(3), le(2, 0), le(1, 1), le(1, 1),
        s16(0), s16(0), le(2, 16), le(2, 16), Buffer.alloc(84)]);
    assert.equal(head.length, 128);
    return new Uint8Array(Buffer.concat([head, body]));
};

let passed = 0;
const test = async (name, fn) => {
    try {
        await fn();
        passed++;
        console.log(`ok    ${name}`);
    } catch (err) {
        console.log(`FAIL  ${name}`);
        throw err;
    }
};

const RED = [255, 0, 0, 255];
const BLUE = [0, 0, 255, 255];

await test('32 位：帧、时长、图层、压缩 / 未压缩 / 链接格、标签', async () => {
    const bytes = file({w: 4, h: 3, frames: [
        frame(100, [layer({name: '底'}), layer({name: '顶', opacity: 128}), celZip(0, 0, 0, 2, 1, [...RED, ...RED]),
            celRaw(1, 1, 1, 1, 1, BLUE),
            tags([{name: '跑', from: 0, to: 1, dir: 2}, {name: '停', from: 2, to: 2, dir: 0, repeat: 1}])]),
        frame(150, [celLink(0, 0)]),
        frame(80, [])
    ]});
    const f = await m.parseAseFile(bytes);
    assert.equal(f.width, 4);
    assert.equal(f.height, 3);
    assert.deepEqual(f.frames.map(x => x.duration), [100, 150, 80]);
    assert.deepEqual(f.layers.map(l => [l.name, l.visible]), [['底', true], ['顶', true]]);
    assert.ok(Math.abs(f.layers[1].opacity - (128 / 255)) < 1e-9);
    assert.deepEqual(f.frames[0].cels.map(c => [c.layer, c.x, c.y, c.w, c.h]), [[0, 0, 0, 2, 1], [1, 1, 1, 1, 1]]);
    assert.deepEqual([...f.frames[0].cels[0].rgba], [...RED, ...RED]);
    assert.deepEqual([...f.frames[1].cels[0].rgba], [...RED, ...RED], '链接格照抄第 1 帧');
    assert.equal(f.frames[2].cels.length, 0);
    assert.deepEqual(f.tags, [
        {name: '跑', from: 0, to: 1, direction: 'pingpong', repeat: 0},
        {name: '停', from: 2, to: 2, direction: 'forward', repeat: 1}
    ]);
});

await test('隐藏的组把里面的层一起藏起来；组的不透明度乘下去；参考层不画', async () => {
    const bytes = file({w: 2, h: 2, flags: 3, frames: [frame(100, [
        layer({name: 'g', type: 1, flags: 2}), layer({name: 'a', level: 1}),
        layer({name: 'h', type: 1, opacity: 51}), layer({name: 'b', level: 1}),
        layer({name: 'ref', flags: 3 | 64})
    ])]});
    const f = await m.parseAseFile(bytes);
    assert.deepEqual(f.layers.map(l => l.visible), [false, false, true, true, false]);
    assert.ok(Math.abs(f.layers[3].opacity - 0.2) < 1e-9);
});

await test('文件头没说组的不透明度有效时，组上存的 0 不算数', async () => {
    const bytes = file({w: 2, h: 2, flags: 1, frames: [frame(100, [layer({name: 'g', type: 1, opacity: 0}), layer({name: 'a', level: 1})])]});
    const f = await m.parseAseFile(bytes);
    assert.equal(f.layers[1].opacity, 1);
});

await test('8 位索引：透明色号透明，背景层不透明', async () => {
    const bytes = file({w: 2, h: 1, depth: 8, transparent: 0, frames: [frame(100, [
        palette([[0, 0, 0, 255], [10, 20, 30, 255]]),
        layer({name: '背景', flags: 3 | 8}), layer({name: '前'}),
        celRaw(0, 0, 0, 2, 1, [0, 1]), celRaw(1, 0, 0, 2, 1, [0, 1])
    ])]});
    const f = await m.parseAseFile(bytes);
    assert.deepEqual([...f.frames[0].cels[0].rgba], [0, 0, 0, 255, 10, 20, 30, 255]);
    assert.deepEqual([...f.frames[0].cels[1].rgba], [0, 0, 0, 0, 10, 20, 30, 255]);
});

await test('16 位灰度', async () => {
    const bytes = file({w: 1, h: 1, depth: 16, frames: [frame(100, [layer({name: 'a'}), celRaw(0, 0, 0, 1, 1, [200, 128])])]});
    const f = await m.parseAseFile(bytes);
    assert.deepEqual([...f.frames[0].cels[0].rgba], [200, 200, 200, 128]);
});

await test('z 索引改叠放顺序', async () => {
    const bytes = file({w: 1, h: 1, frames: [frame(100, [layer({name: 'a'}), layer({name: 'b'}),
        celRaw(0, 0, 0, 1, 1, RED, 255, 2), celRaw(1, 0, 0, 1, 1, RED, 255, 0)])]});
    const f = await m.parseAseFile(bytes);
    assert.deepEqual(f.frames[0].cels.map(c => c.layer), [1, 0]);
});

await test('不是 Aseprite 文件就报错', async () => {
    await assert.rejects(() => m.parseAseFile(new Uint8Array(200)), /不是 Aseprite/);
    await assert.rejects(() => m.parseAseFile(new Uint8Array(10)), /不是 Aseprite/);
});

await test('aseDocOf：排成近似方形的精灵图，每帧整张画布', async () => {
    const bytes = file({w: 8, h: 8, frames: Array.from({length: 5}, () => frame(120, []))});
    const doc = m.aseDocOf(await m.parseAseFile(bytes), 'hero.aseprite');
    assert.deepEqual(m.aseSheetLayout(5, 8, 8), {cols: 3, rows: 2});
    assert.deepEqual(doc.frames.map(f => [f.frame.x, f.frame.y]), [[0, 0], [8, 0], [16, 0], [0, 8], [8, 8]]);
    assert.equal(doc.frames[4].duration, 120);
    assert.equal(doc.image, 'hero.aseprite');
});

await test('aseSheetLayout：宽不超过 16384', () => {
    const l = m.aseSheetLayout(1000, 300, 1);
    assert.ok(l.cols * 300 <= 16384);
    assert.ok(l.cols * l.rows >= 1000);
});

console.log(`\n${passed} passed`);
