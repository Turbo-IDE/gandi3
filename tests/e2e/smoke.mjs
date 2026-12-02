// SPDX-License-Identifier: MIT
/*
 * 冒烟：编辑器能起来，能装一份用了引擎扩展（光照）的真实作品，能跑、能存、存出来的能再装回去，
 * 积木区和舞台都画出来了，页面上没有未捕获的错误。
 *
 * 先起开发服务器（仓库根 pnpm dev），再：
 *   node tests/e2e/smoke.mjs
 * 环境变量见 lib.mjs。
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {launch, boot, loadSb3, sleep, OUT, checker} from './lib.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SAMPLE = path.join(repo, 'examples', 'engine', 'lighting-demo-indoor.sb3');

const {check, finish} = checker();
const {browser, page} = await launch();
try {
    const t0 = Date.now();
    await boot(page);
    check('编辑器启动，VM 装好默认作品', true, `${Date.now() - t0} ms`);

    const blocks = await page.evaluate(() => !!(window.Blockly || window.ScratchBlocks));
    check('积木库加载', blocks);

    const canvas = await page.evaluate(() => {
        const c = document.querySelector('canvas');
        return c ? {w: c.width, h: c.height} : null;
    });
    check('舞台画布存在', canvas && canvas.w > 0 && canvas.h > 0, JSON.stringify(canvas));

    await loadSb3(page, SAMPLE);
    const loaded = await page.evaluate(() => {
        const vm = window.__engine.vm;
        return {
            sprites: vm.runtime.targets.filter(t => t.isOriginal && !t.isStage).length,
            lighting: vm.extensionManager.isExtensionLoaded('gandiLighting')
        };
    });
    check('装入光照示例作品', loaded.sprites > 0, `${loaded.sprites} 个角色`);
    check('光照扩展装上（引擎三件套从 packages/fx 构建）', loaded.lighting);

    await page.evaluate(() => window.__engine.vm.greenFlag());
    await sleep(2000);
    const running = await page.evaluate(() => window.__engine.vm.runtime.threads.length);
    check('绿旗后有线程在跑', running > 0, `${running} 个线程`);
    await page.evaluate(() => window.__engine.vm.stopAll());

    const saved = await page.evaluate(async () => {
        const blob = await window.__engine.vm.saveProjectSb3();
        const buf = await blob.arrayBuffer();
        await window.__engine.loadProject(buf);
        const vm = window.__engine.vm;
        return {bytes: buf.byteLength, sprites: vm.runtime.targets.filter(t => t.isOriginal && !t.isStage).length};
    });
    check('存成 sb3 再装回去', saved.bytes > 0 && saved.sprites === loaded.sprites,
        `${saved.bytes} 字节，${saved.sprites} 个角色`);

    await sleep(1000);
    const shot = path.join(OUT, 'smoke.png');
    await page.screenshot({path: shot});
    check('截图', fs.existsSync(shot), shot);

    const errs = page.errs.filter(e => !/ResizeObserver loop/.test(e));
    check('页面没有未捕获的错误', errs.length === 0, errs.slice(0, 3).join(' | '));
} catch (e) {
    check('跑完全程', false, String(e && e.stack || e).slice(0, 400));
} finally {
    await browser.close();
}
finish();
