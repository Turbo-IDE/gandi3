// SPDX-License-Identifier: MIT
/*
 * 浏览器验收的公用件：用 puppeteer-core 开一个 Chromium 系浏览器，连到正在跑的编辑器开发服务器。
 *
 * 全部从环境变量读，没有写死的本机路径：
 *   GANDI_URL       编辑器地址，默认 http://127.0.0.1:5173/
 *   CHROME          浏览器可执行文件；不给就按平台找常见位置（Chrome、Edge、Chromium）
 *   GANDI_E2E_OUT   截图和结果写到哪，默认 tests/e2e/out/
 *   HEADFUL=1       有界面地跑（看毛玻璃、过渡这类无头模式下不准的东西时用）
 *   CLEAR=1         开跑前清浏览器缓存（改了引擎、重新预打包之后要清，不然跑的是旧文件）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import puppeteer from 'puppeteer-core';

const here = path.dirname(fileURLToPath(import.meta.url));

export const URL = process.env.GANDI_URL || 'http://127.0.0.1:5173/';
export const OUT = path.resolve(process.env.GANDI_E2E_OUT || path.join(here, 'out'));
export const sleep = ms => new Promise(r => setTimeout(r, ms));

const CANDIDATES = {
    win32: [
        'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
        'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
    ],
    darwin: [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ],
    linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
};

export const browserPath = () => {
    if (process.env.CHROME) return process.env.CHROME;
    const found = (CANDIDATES[process.platform] || []).find(p => fs.existsSync(p));
    if (!found) throw new Error('找不到浏览器：用 CHROME=<可执行文件路径> 指定一个 Chromium 系浏览器');
    return found;
};

/** 开浏览器和一个页面。页面上的未捕获错误收在 page.errs 里。 */
export const launch = async ({width = 1600, height = 1000} = {}) => {
    fs.mkdirSync(OUT, {recursive: true});
    const browser = await puppeteer.launch({
        executablePath: browserPath(),
        headless: process.env.HEADFUL ? false : true,
        userDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-e2e-')),
        defaultViewport: {width, height, deviceScaleFactor: 1},
        args: [`--window-size=${width},${height + 40}`, '--no-first-run', '--no-default-browser-check',
            '--autoplay-policy=no-user-gesture-required',
            '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'],
        protocolTimeout: 600000
    });
    const page = (await browser.pages())[0] || await browser.newPage();
    page.on('dialog', d => d.accept());
    const errs = [];
    page.on('pageerror', e => errs.push(String(e.stack || e).slice(0, 800)));
    page.errs = errs;
    // 开发服务器的热更新会在文件落盘时整页重载，跑到一半的 evaluate 就断了：
    // 只在测试页面里把 vite 的 HMR WebSocket 换成一个永远连不上的假货。
    await page.evaluateOnNewDocument(() => {
        const Real = window.WebSocket;
        window.WebSocket = function (url, protocols) {
            const list = [].concat(protocols || []);
            if (list.includes('vite-hmr') || list.includes('vite-ping')) {
                return {readyState: 0, send () {}, close () {}, addEventListener () {}, removeEventListener () {}};
            }
            return new Real(url, protocols);
        };
        Object.assign(window.WebSocket, {CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3});
        window.WebSocket.prototype = Real.prototype;
    });
    if (process.env.CLEAR) {
        const cdp = await page.target().createCDPSession();
        await cdp.send('Network.clearBrowserCache');
    }
    return {browser, page};
};

/** 打开编辑器，等到 VM 装好默认作品。 */
export const boot = async (page, {timeout = 600000} = {}) => {
    for (let tries = 0; tries < 3; tries++) {
        try {
            await page.goto(URL, {waitUntil: 'domcontentloaded', timeout});
            break;
        } catch (e) {
            if (tries === 2) throw e;
        }
    }
    await page.waitForFunction(() => !!(window.__engine && window.__engine.vm && window.__engine.vm.runtime.targets.length),
        {timeout, polling: 200});
    await sleep(1500);
};

/** 装一份本机的 .sb3。 */
export const loadSb3 = async (page, file) => {
    const b64 = fs.readFileSync(file).toString('base64');
    await page.evaluate(async b => {
        const bin = Uint8Array.from(atob(b), c => c.charCodeAt(0));
        await window.__engine.loadProject(bin.buffer);
    }, b64);
    await sleep(1500);
};

/** 一条检查：失败时记下来但不中断，最后统一报。 */
export const checker = () => {
    const results = [];
    const check = (name, ok, detail = '') => {
        results.push({name, ok: !!ok, detail});
        console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `  ${detail}` : ''}`);
    };
    const finish = () => {
        const failed = results.filter(r => !r.ok);
        console.log(`\n${results.length - failed.length}/${results.length} passed`);
        process.exitCode = failed.length ? 1 : 0;
        return results;
    };
    return {check, finish};
};
