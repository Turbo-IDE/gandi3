// SPDX-License-Identifier: MIT
/*
 * 多客户端（协作）验收的公共部分：起有头浏览器（每个客户端一个独立 profile）、开页、打开文件面板、
 * 协作双开。代码模式的协作测试（packages/editor/src/codemode/__tests__/collaboration.mjs --browser）用它。
 *
 * 环境变量：
 *   GANDI_URL        开发服务器，默认 http://localhost:5322
 *   COLLAB_URL       协作服务，默认 http://127.0.0.1:1264
 *   CHROME           浏览器可执行文件（不给就和 ../lib.mjs 一样按平台找）
 *   PROBE_TMP        放浏览器 profile 的目录，默认系统临时目录
 *   SHOTS            截图目录，默认 tests/e2e/out/
 */
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import puppeteer from 'puppeteer-core';
import {browserPath} from '../lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const URL0 = process.env.GANDI_URL || 'http://localhost:5322/';
export const COLLAB = process.env.COLLAB_URL || 'http://127.0.0.1:1264';
export const SHOTS = process.env.SHOTS || path.join(here, '..', 'out', 'collab');
const TMP = process.env.PROBE_TMP || path.join(os.tmpdir(), 'gandi-e2e-collab');
fs.mkdirSync(SHOTS, {recursive: true});

let failed = 0;
export const failures = () => failed;
export const check = (name, ok, evidence = '') => {
    if (!ok) failed += 1;
    const text = typeof evidence === 'string' ? evidence : JSON.stringify(evidence);
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${text ? ` :: ${text.slice(0, 300)}` : ''}`);
};

export const until = async (page, fn, arg, ms = 8000) => {
    const end = Date.now() + ms;
    let last;
    while (Date.now() < end) {
        last = await page.evaluate(fn, arg).catch(e => String(e));
        if (last === true) return true;
        await sleep(100);
    }
    return false;
};

let n = 0;
/** 起一个有头 Chrome 并打开编辑器，等引擎起来。 */
export async function launch({name = 'main', width = 1500, height = 950, collab = false, url} = {}) {
    const browser = await puppeteer.launch({
        executablePath: browserPath(),
        headless: false,
        userDataDir: path.join(TMP, `profile-${name}-${process.pid}-${n++}`),
        defaultViewport: {width, height},
        args: [`--window-size=${width + 20},${height + 120}`, '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding', '--disable-background-timer-throttling',
            '--disable-features=CalculateNativeWinOcclusion', '--no-first-run'],
        protocolTimeout: 300000
    });
    const page = (await browser.pages())[0];
    const errors = [];
    page.on('pageerror', e => errors.push(`PAGEERROR ${e.message}`));
    page.on('console', m => {
        if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(`console.error ${m.text().slice(0, 300)}`);
    });
    page.on('dialog', d => d.accept().catch(() => {}));
    /*
     * 探针里 import('/src/…') 拿到的模块实例，要和应用自己用的是同一个：开发服务器给改过的模块的 import 加
     * `?t=` 时间戳，两个地址是两份模块，探针改了半天状态应用看不见。window.__appUrl 按页面已加载的资源名找出应用用的那个地址。
     */
    await page.evaluateOnNewDocument(() => {
        window.__appUrl = p => {
            const hit = performance.getEntriesByType('resource').map(r => r.name).find(n => n.includes(p));
            return hit ? new URL(hit).pathname + new URL(hit).search : p;
        };
    });
    const cdp = await page.createCDPSession();
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', {cacheDisabled: true});
    // 保存作品会触发下载：拒绝掉，别在磁盘上留东西。
    await cdp.send('Browser.setDownloadBehavior', {behavior: 'deny'}).catch(() => {});
    const target = `${url || URL0}?t=${Date.now()}${collab ? `&collab=${encodeURIComponent(COLLAB)}` : ''}`;
    await page.goto(target, {waitUntil: 'domcontentloaded', timeout: 240000});
    await page.waitForFunction(() => window.__engine?.vm?.runtime?.targets?.length > 0 && window.Blockly, {timeout: 240000});
    await sleep(2500);
    return {browser, page, errors, cdp};
}

export const shot = (page, name, opt = {}) =>
    page.screenshot({path: `${SHOTS}${name}.png`, captureBeyondViewport: false, ...opt});

/** 顶栏「文件编辑器」入口：打开面板，并关掉盖在它上面的浮动舞台窗口。 */
export async function openFilesPanel(page) {
    await page.evaluate(() => {
        const names = ['文件编辑器', 'File editor'];
        const e = [...document.querySelectorAll('button, [role=menuitem], div, span')]
            .find(x => x.children.length <= 2 && names.includes(x.textContent.trim()) && !x.closest('.gf, .dock-tab'));
        (e ?? [...document.querySelectorAll('[title]')].find(x => names.includes(x.title)))?.click();
    });
    await sleep(800);
    await page.evaluate(() => document.querySelectorAll('.dock-float .dock-float-btn[title="关闭"]').forEach(b => b.click()));
    await sleep(300);
}

/** 在页面里造一个代码文件，返回 id。 */
export const createFile = (page, name, kind, content, ext) => page.evaluate(async (name, kind, content, ext) => {
    const g = await import('/src/files/gandiFiles.ts');
    return g.createFile(name, kind, content, undefined, ext).id;
}, name, kind, content, ext);

/** 把文件设成当前文件，等编辑器挂好 model，并在页面里记下 `window.__ed`、`window.__flush`。 */
export async function showFile(page, fid) {
    // 文件窗口化之后「打开文件」是跟随窗口的预览（files/followView），不再是全局的 openId
    await page.evaluate(fid => window.__files.openFileInFollower(fid), fid);
    const ok = await until(page, async fid => {
        const m = await import('/src/files/monaco.ts');
        const monaco = await m.loadMonaco();
        const prefix = `/${m.modelPathFor(fid, '').slice(1)}`;
        const ed = monaco.editor.getEditors().find(e => e.getModel()?.uri.path.startsWith(prefix));
        if (!ed) return false;
        window.__ed = ed;
        window.__monaco = monaco;
        if (!ed.__probed) {
            ed.__probed = true;
            window.__flush = [];
            const watch = () => ed.getModel()?.onDidChangeContent(e => { if (e.isFlush) window.__flush.push(String(ed.getPosition())); });
            ed.onDidChangeModel(() => { window.__flush = []; watch(); });
            watch();
        }
        return true;
    }, fid, 20000);
    if (!ok) throw new Error('编辑器没有挂上文件 ' + fid);
}

/** 点进编辑器第 line 行（1 起）靠右的空白处，光标落在该行末尾。 */
export async function clickLine(page, line) {
    // 平滑滚动要几百毫秒：滚到位了再量，不然点在别的行上（或者点在粘性滚动的标题上）。
    await page.evaluate(line => window.__ed.revealLineInCenter(line, 1), line);
    await sleep(500);
    const pt = await page.evaluate(line => {
        const ed = window.__ed;
        const box = ed.getDomNode().getBoundingClientRect();
        const top = ed.getTopForLineNumber(line) - ed.getScrollTop();
        const lh = ed.getOption(window.__monaco.editor.EditorOption.lineHeight);
        return {x: box.x + box.width - 80, y: box.y + top + lh / 2};
    }, line);
    await page.mouse.click(pt.x, pt.y);
}

/** 起两个协作者：A 先建文件再开房间，B 凭邀请进来。 */
export async function collabPair({content = 'line1\nline2\nline3\n', fileName = 'shared', kind = 'JavaScript'} = {}) {
    const A = await launch({name: 'A', collab: true});
    const B = await launch({name: 'B', collab: true});
    const stamp = Date.now() % 100000;
    const signIn = (page, uid) => page.evaluate(async uid => (await import(window.__appUrl('/src/collab/client/api.ts'))).signIn({uid, name: uid}), uid);
    await signIn(A.page, `ua${stamp}`);
    await signIn(B.page, `ub${stamp}`);
    const fid = await createFile(A.page, fileName, kind, content);
    await A.page.evaluate(async () => {
        const api = (await import(window.__appUrl('/src/collab/client/api.ts'))).api;
        const s = await import(window.__appUrl('/src/collab/session.ts'));
        const room = await api.createRoom('typing');
        await s.joinRoom(room.id);
        window.__inv = (await api.createInvite(room.id, 'editor')).token;
    });
    const inv = await A.page.evaluate(() => window.__inv);
    await B.page.evaluate(async inv => {
        const api = (await import(window.__appUrl('/src/collab/client/api.ts'))).api;
        const s = await import(window.__appUrl('/src/collab/session.ts'));
        await s.joinRoom(await api.acceptInvite(inv));
    }, inv);
    const there = await until(B.page, async fid => (await import('/src/files/gandiFiles.ts')).getFileById(fid) !== null, fid, 30000);
    if (!there) throw new Error('B 没收到文件');
    return {A, B, fid};
}
