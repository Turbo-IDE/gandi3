/* node scripts/minimap-bounds-cases.mjs：只跑小地图几何，不加载 VM 或大作品。 */
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = await mkdtemp(path.join(os.tmpdir(), 'minimap-bounds-'));
const out = path.join(dir, 'bounds.mjs');
let cases = 0;
const check = (name, run) => {
    run();
    cases += 1;
    console.log(`通过：${name}`);
};
try {
    await build({
        stdin: {
            contents: "export * from './landmarkBox'; export * from './geometry'; export * from './raster';",
            resolveDir: path.join(root, 'src/blocks/minimap'),
            loader: 'ts'
        },
        bundle: true,
        format: 'esm',
        platform: 'node',
        outfile: out,
        logLevel: 'warning'
    });
    const {landmarkBox, boxOf, unionOf, worldOf, fitInto, worldAt, centreWithin, reachOf, rasterMarker, rasterBox} =
        await import(pathToFileURL(out).href);
    const valid = landmarkBox({x: 100, y: 200}, 120, 56, false);
    check('普通积木保留未缩放坐标和尺寸', () => {
        assert.deepEqual(valid, {left: 100, top: 200, right: 220, bottom: 256, width: 120, height: 56});
    });
    check('RTL 边界从右端向左延伸', () => {
        assert.deepEqual(landmarkBox({x: 100, y: 200}, 120, 56, true),
            {left: -20, top: 200, right: 100, bottom: 256, width: 120, height: 56});
    });
    check('NaN 和正负无穷的坐标均被排除', () => {
        for (const bad of [NaN, Infinity, -Infinity]) {
            assert.equal(landmarkBox({x: bad, y: 0}, 120, 56, false), null);
            assert.equal(landmarkBox({x: 0, y: bad}, 120, 56, false), null);
        }
    });
    check('非有限和非正尺寸均被排除', () => {
        for (const bad of [NaN, Infinity, -Infinity, 0, -1]) {
            assert.equal(landmarkBox({x: 0, y: 0}, bad, 56, false), null);
            assert.equal(landmarkBox({x: 0, y: 0}, 120, bad, false), null);
        }
        assert.equal(landmarkBox(null, 120, 56, false), null);
    });
    check('有限输入加减后溢出的边界均被排除', () => {
        assert.equal(landmarkBox({x: Number.MAX_VALUE, y: 0}, Number.MAX_VALUE, 56, false), null);
        assert.equal(landmarkBox({x: -Number.MAX_VALUE, y: 0}, Number.MAX_VALUE, 56, true), null);
        assert.equal(landmarkBox({x: 0, y: Number.MAX_VALUE}, 120, Number.MAX_VALUE, false), null);
    });
    check('合法远处脚本不按阈值剪掉', () => {
        const distant = landmarkBox({x: 1e7, y: -1e6}, 120, 56, false);
        assert.equal(distant.left, 1e7);
        assert.equal(unionOf(valid, distant).right, 1e7 + 120);
    });
    check('异常积木不污染正常内容取景、投影和点击目标', () => {
        const content = unionOf(valid, landmarkBox({x: Infinity, y: 0}, 120, 56, false));
        const view = boxOf({left: 0, top: 0, width: 800, height: 600});
        const world = worldOf(content, view);
        const fit = fitInto(world, 240, 240, 6);
        const target = centreWithin(reachOf(content), view, worldAt(world, fit, 220, 120));
        assert.deepEqual(content, valid);
        assert.ok(Object.values(world).every(Number.isFinite));
        assert.ok(Object.values(fit).every(Number.isFinite));
        assert.deepEqual(target, {x: 160, y: 228});
    });
    check('7716 块远距数据的像素标记不裁掉首尾，不改变内容边界', () => {
        const marks = Array.from({length: 7716}, (_, i) => boxOf({left:(i % 100) * 100000, top:Math.floor(i / 100) * 80, width:120, height:56}));
        const content = marks.reduce((a, b) => unionOf(a, b), null);
        const scale = 756 / Math.max(content.width, content.height);
        const raster = rasterBox(content, scale, 2.1);
        for (const mark of marks) {
            const pixel = rasterMarker(mark, raster, scale, 2.1);
            assert.ok(pixel.width >= 2.1 && pixel.height >= 2.1);
            assert.ok(pixel.left >= 0 && pixel.top >= 0);
            assert.ok(pixel.left + pixel.width <= raster.width * scale + 1e-6);
            assert.ok(pixel.top + pixel.height <= raster.height * scale + 1e-6);
        }
        assert.equal(content.right, 9900120);
        assert.equal(content.bottom, 6216);
    });
    check('正常尺寸积木的像素标记保持精确位置和尺寸', () => {
        const box = boxOf({left:-200, top:-300, width:800, height:600});
        assert.deepEqual(rasterMarker(valid, box, 0.5, 2), {left:150, top:250, width:60, height:28});
    });
    check('极远有限坐标按真实跨度完整投影，不被最小缩放比例裁剪', () => {
        for (const span of [1e9, 1e12, 1e15]) {
            const box = boxOf({left:-span / 2, top:-100, width:span, height:500});
            const fit = fitInto(box, 360, 360, 6);
            assert.ok(fit.scale > 0 && fit.scale < 1e-6);
            assert.ok(fit.x >= 6 - 1e-9);
            assert.ok(fit.x + box.width * fit.scale <= 354 + 1e-9);
            const back = worldAt(box, fit, fit.x + box.width * fit.scale * 0.9, fit.y + box.height * fit.scale * 0.5);
            assert.ok(Math.abs(back.x - span * 0.4) <= span * 1e-12);
            assert.ok(Math.abs(back.y - 150) < 1, '反投影精度在地图像素尺度内');
        }
    });
    console.log(`小地图边界回归：${cases} 组全部通过`);
} finally {
    await rm(dir, {recursive: true, force: true});
}
