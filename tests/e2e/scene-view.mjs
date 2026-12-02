// SPDX-License-Identifier: MIT
// 场景画面（画中画）：显示、镜头、按造型裁切、「只看画面 / 可以操作」两种输入、停止后还原。
// 作品 fixtures/two-scenes.sb3（由 fixtures/make-two-scenes.cjs 生成）：
// 主场景 A 白底、屏幕 240×180；关卡二 B 蓝底、英雄 60×60 红块在中心。
//   node tests/e2e/scene-view.mjs
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {launch, boot, sleep, loadSb3, OUT} from './lib.mjs';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'two-scenes.sb3');
const results = [];
const check = (name, ok, detail) => {
    results.push({name, ok: Boolean(ok), detail});
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` :: ${JSON.stringify(detail)}`}`);
};

const {browser, page} = await launch({width: 1400, height: 900});
try {
    await boot(page);
    await loadSb3(page, FIXTURE);

    // 在舞台画布上按舞台坐标读像素：渲染器自己画一帧后 readPixels（画布 preserveDrawingBuffer 不一定开）
    const px = (x, y) => page.evaluate((sx, sy) => {
        const r = window.__engine.vm.runtime.renderer;
        r.dirty = true;
        r.draw();
        const gl = r.gl;
        const cw = gl.canvas.width;
        const ch = gl.canvas.height;
        const [nw, nh] = r.getNativeSize();
        const cx = Math.round((sx + nw / 2) * cw / nw);
        const cy = Math.round((sy + nh / 2) * ch / nh);
        const out = new Uint8Array(4);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.readPixels(cx, cy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
        return Array.from(out.slice(0, 3));
    }, x, y);
    const near = (a, b, tol = 40) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
    const vars = () => page.evaluate(() => {
        const s = window.__engine.vm.runtime.scenes.entryStage();
        const o = {};
        Object.values(s.variables).forEach(v => {
            o[v.name] = v.value;
        });
        return o;
    });
    const broadcast = name => page.evaluate(n => {
        const rt = window.__engine.vm.runtime;
        rt.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: n});
    }, name);
    const state = () => page.evaluate(() => {
        const vm = window.__engine.vm;
        const r = vm.runtime.renderer;
        const hero = vm.runtime.targets.find(t => t.getName && t.getName() === '英雄');
        const screen = vm.runtime.targets.find(t => t.getName && t.getName() === '屏幕');
        return {
            heroDrawable: hero ? hero.drawableID : 'no hero',
            heroOffstage: hero && hero.drawableID !== null ? r.offstageKeyOf(hero.drawableID) : null,
            inMainList: hero && hero.drawableID !== null ? r._drawList.includes(hero.drawableID) : false,
            screenSkin: screen && screen.drawableID !== null ? r._allDrawables[screen.drawableID].skin.constructor.name : null,
            sceneSkins: r._sceneSkins.size,
            offstage: Array.from(r._offstage.keys()),
            views: vm.runtime.scenes.views.debugState()
        };
    });
    // 舞台画布上的一个点（舞台坐标）→ 页面坐标，用真鼠标点
    const pagePoint = (x, y) => page.evaluate((sx, sy) => {
        const canvas = window.__engine.vm.runtime.renderer.gl.canvas;
        const rect = canvas.getBoundingClientRect();
        const [nw, nh] = window.__engine.vm.runtime.renderer.getNativeSize();
        return [rect.left + (sx + nw / 2) * rect.width / nw, rect.top + (nh / 2 - sy) * rect.height / nh];
    }, x, y);

    await page.evaluate(() => window.__engine.vm.greenFlag());
    await sleep(800);
    check('绿旗后 B 在后台跑', (await page.evaluate(() =>
        window.__engine.vm.getSceneStates().find(s => s.id === 'scene-b').state)) === 'live');
    const before = await px(0, 0);
    check('穿之前：屏幕中心是灰色造型', near(before, [136, 136, 136]), before);
    check('穿之前：英雄没有 drawable', (await state()).heroDrawable === null, (await state()).heroDrawable);

    // ---- 只看画面、不裁切
    await broadcast('show_view');
    await sleep(300);
    // 不裁切时画面皮肤的逻辑尺寸是整个舞台（100% = 舞台那么大）：缩到 50%，屏幕就是 240×180
    const setSize = n => page.evaluate(v => {
        window.__engine.vm.runtime.targets.find(t => t.getName && t.getName() === '屏幕').setSize(v);
    }, n);
    await setSize(50);
    await sleep(300);
    let st = await state();
    check('英雄有 drawable、在离屏组 B、不在主绘制表', st.heroDrawable !== null && st.heroOffstage === 'scene-b' && !st.inMainList, st);
    check('屏幕穿着 SceneSkin', /SceneSkin/.test(st.screenSkin), st.screenSkin);
    const center = await px(0, 0);
    const blueArea = await px(80, 60);
    const outside = await px(200, 150);
    check('屏幕中心是 B 的英雄（红）', near(center, [255, 0, 0]), center);
    check('屏幕里英雄外面是 B 的舞台（蓝）', near(blueArea, [0, 0, 255]), blueArea);
    check('屏幕外面是 A 的舞台（白）', near(outside, [255, 255, 255]), outside);
    // 屏幕 240×180 显示 480×360 的舞台 → 缩一半，英雄 60 → 30：x=20 已在英雄外
    const heroEdge = await px(20, 0);
    check('画面按一半大小：英雄只有 30 宽（x=20 已是蓝）', near(heroEdge, [0, 0, 255]), heroEdge);
    await page.screenshot({path: `${OUT}/scene-view-1.png`});

    // ---- 镜头
    await broadcast('cam');
    await sleep(400);
    // 镜头中心 (100, 0) 缩放 2 → 屏幕中心看的是 B 的 (100, 0)（蓝）；B 的 (0,0) 在屏幕的 x = -100/2/2*...
    // 屏幕上 1 单位 = B 的 2/2 = 1 单位：B 的 x = 100 + (sx * 480/2 / 240) = 100 + sx
    const camCenter = await px(0, 0);
    const camHero = await px(-100, 0);
    check('镜头：屏幕中心是 B 的 (100,0)（蓝）', near(camCenter, [0, 0, 255]), camCenter);
    check('镜头：屏幕上 x=-100 是 B 的英雄（红）', near(camHero, [255, 0, 0]), camHero);
    await page.screenshot({path: `${OUT}/scene-view-2-camera.png`});

    // ---- 按造型裁切（圆形造型）
    await page.evaluate(() => {
        const screen = window.__engine.vm.runtime.targets.find(t => t.getName && t.getName() === '屏幕');
        screen.setCostume(1);
        screen.setSize(100);
    });
    await broadcast('show_mask');
    await sleep(500);
    // 镜头保留 (100,0,2)。圆半径 90（造型单位）中心在屏幕中心。角 (110, 80) 在方框内、圆外
    const corner = await px(110, 80);
    // 裁切时皮肤是造型那么大（240×180），画面拉伸铺满：B 的 x = 100 + sx（镜头 100,0,×2）→ sx=-80 是英雄
    const inCircle = await px(-80, 0);
    check('裁切：方框角上（圆外）是 A 的白底', near(corner, [255, 255, 255]), corner);
    check('裁切：圆里照样是画面（英雄红）', near(inCircle, [255, 0, 0]), inCircle);
    st = await state();
    check('裁切：两张 SceneSkin（共用画面 + 自己的裁切）', st.sceneSkins === 2, st.sceneSkins);
    await page.screenshot({path: `${OUT}/scene-view-3-mask.png`});

    // 回到不裁切、默认镜头，后面测输入
    await page.evaluate(() => {
        const vm = window.__engine.vm;
        const screen = vm.runtime.targets.find(t => t.getName && t.getName() === '屏幕');
        vm.runtime.scenes.views.setCamera(screen, 0, 0, 1);
        screen.setCostume(0);
    });
    await broadcast('show_view');
    await sleep(300);
    await setSize(50);
    await sleep(300);

    // ---- 只看画面：点击屏幕中心（英雄所在）→ 屏幕自己的「被点击」，英雄不收
    const v0 = await vars();
    const [cx, cy] = await pagePoint(0, 0);
    await page.mouse.click(cx, cy);
    await sleep(400);
    await page.keyboard.press('Space');
    await sleep(400);
    const v1 = await vars();
    check('只看画面：点击算屏幕的', v1.screenClicks - v0.screenClicks === 1 && v1.heroClicks === v0.heroClicks,
        {screen: v1.screenClicks - v0.screenClicks, hero: v1.heroClicks - v0.heroClicks});
    check('只看画面：空格不进 B 的「当按下空格」', v1.heroKeys === v0.heroKeys, v1.heroKeys - v0.heroKeys);
    check('只看画面：B 的鼠标是 (0,0)', Number(v1.heroMouseX) === 0 && Number(v1.heroMouseY) === 0,
        [v1.heroMouseX, v1.heroMouseY]);

    // ---- 可以操作
    await broadcast('play');
    await sleep(300);
    // 鼠标移到屏幕上 (30, 15) → B 的 (60, 30)
    const [mx, my] = await pagePoint(30, 15);
    await page.mouse.move(mx, my);
    await sleep(400);
    let v2 = await vars();
    check('可以操作：B 的鼠标坐标换算（屏幕 (30,15) → B (60,30)）',
        Math.abs(v2.heroMouseX - 60) <= 2 && Math.abs(v2.heroMouseY - 30) <= 2, [v2.heroMouseX, v2.heroMouseY]);
    check('可以操作：英雄没碰到鼠标（B 的 (60,30) 在红块外）', String(v2.heroTouch) === 'false', v2.heroTouch);
    const [hx, hy] = await pagePoint(5, 5);
    await page.mouse.move(hx, hy);
    await sleep(400);
    v2 = await vars();
    check('可以操作：英雄碰到鼠标（B 的 (10,10)）', String(v2.heroTouch) === 'true', [v2.heroTouch, v2.heroMouseX, v2.heroMouseY]);

    const v3 = await vars();
    await page.mouse.click(cx, cy);
    await sleep(400);
    await page.keyboard.press('Space');
    await sleep(400);
    const v4 = await vars();
    check('可以操作：点击转给 B 的英雄，屏幕自己的不发',
        v4.heroClicks - v3.heroClicks === 1 && v4.screenClicks === v3.screenClicks,
        {hero: v4.heroClicks - v3.heroClicks, screen: v4.screenClicks - v3.screenClicks});
    check('可以操作：空格进 B', v4.heroKeys - v3.heroKeys === 1, v4.heroKeys - v3.heroKeys);
    const [bx, by] = await pagePoint(100, 70);
    await page.mouse.click(bx, by);
    await sleep(400);
    const v5 = await vars();
    check('可以操作：点到画面里的空地 = 点 B 的舞台', v5.stageBClicks - v4.stageBClicks === 1,
        v5.stageBClicks - v4.stageBClicks);
    const [ox, oy] = await pagePoint(200, 150);
    await page.mouse.move(ox, oy);
    await sleep(300);
    const v6 = await vars();
    check('指针离开画面：B 的鼠标停在最后的位置', Math.abs(v6.heroMouseX - 200) <= 2 && Math.abs(v6.heroMouseY - 140) <= 2,
        [v6.heroMouseX, v6.heroMouseY]);

    // ---- 停止：还原
    await page.evaluate(() => window.__engine.vm.stopAll());
    await sleep(500);
    st = await state();
    check('停止：屏幕穿回造型、没有 SceneSkin、离屏组收掉', !/SceneSkin/.test(st.screenSkin) && st.sceneSkins === 0 &&
        st.offstage.length === 0, st);
    const after = await px(0, 0);
    check('停止后屏幕中心又是灰色造型', near(after, [136, 136, 136]), after);

    // ---- 性能：没人用时 draw() 不多画（_sceneSkins 为空）
    check('页面没有报错', page.errs.length === 0, page.errs.slice(0, 3));
} catch (e) {
    console.error('PROBE ERROR', e);
    check('探针跑完', false, String(e && e.stack || e).slice(0, 500));
} finally {
    fs.writeFileSync(`${OUT}/scene-view.json`, JSON.stringify(results, null, 2));
    await browser.close();
    const failed = results.filter(r => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} passed`);
    process.exitCode = failed ? 1 : 0;
}
