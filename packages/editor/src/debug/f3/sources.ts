/**
 * F3 调试信息的数据源：一张表，每一项有 id、名字、取值函数。叠加层只按自己正在显示的那几项去取，
 * 别的一概不算。
 *
 * 写进行模板的引用（`{…}` 里的东西）有几种：
 *
 *     fps / frame / clones …          内置的一项（下面 SOURCES 的 id）
 *     var:<角色名>:<变量 id>           变量或列表；角色名为空是舞台（全局）
 *     prop:<谁>:<属性>                 角色属性；谁 = @editing（编辑中的角色）/ @pointed（指向的）/ 角色名
 *     ext:<id>                        引擎扩展注册的调试项（engine/registry 的 listDebugRows）
 *     其余                            按名字找：内置项的名字、再按变量名找
 *
 * 角色按名字记而不是按 id：作品重新打开时 target 的 id 是新发的，名字和变量 id 才跟着作品走。
 */
import {engine} from '@/vm/engine';
import {t, tm} from '@/i18n';
import {displayName} from '@/vm/displayName';
import * as reg from '@/engine/registry';
import {frameBudgetMs} from '../budget';
import {describeBlock} from '../session';
import {cpuPressure, refreshHz, summarize, type Sample, type Summary} from './meter';
import {evaluate, exprById, exprCost, readingOf} from './expr';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type Tone = 'ok' | 'warn' | 'bad' | 'aim' | 'str' | '';

export interface Reading {
    text: string;
    /** 跟在数后面、淡一号的那截 */
    unit?: string;
    tone?: Tone;
    /** 画曲线、比大小用的数；给不出就不画 */
    num?: number | null;
}

export type SourceGroup = 'perf' | 'system' | 'run' | 'sprite' | 'var' | 'ext' | 'other';

/** 一行对它的数据的取法（行设置里的「数字」「克隆体的私有变量」）。 */
export interface ReadOpts {
    fmt?: NumberFormat;
    clone?: CloneMode;
}

export type NumberFormat = 'raw' | 'int' | 'fixed2' | 'group';
export type CloneMode = 'original' | 'stats' | 'pointed';

export interface Ctx {
    s: Summary;
    rt: Any;
    /** 指向的那个 target（可能是克隆体），没有是 null */
    pointed: Any;
    editing: Any;
}

interface SourceDef {
    id: string;
    name: string;
    group: SourceGroup;
    note?: string;
    /** 能按步画曲线的：从帧计量的一步里取 */
    step?: (s: Sample) => number;
    read: (ctx: Ctx, opts: ReadOpts) => Reading | null;
}

/* ---- 小工具 --------------------------------------------------------------- */

const MINUS = '−';

/** 负号用真减号：等宽字体里连字符比数字短一截，坐标一正一负对不齐。 */
export const signed = (s: string): string => (s.startsWith('-') ? MINUS + s.slice(1) : s);

export const fmtMs = (ms: number): string => (ms >= 100 ? ms.toFixed(0) : ms.toFixed(1));

export const fmtNum = (v: number, fmt: NumberFormat = 'raw'): string => {
    if (!Number.isFinite(v)) {
        return String(v);
    }
    switch (fmt) {
    case 'int': return signed(String(Math.round(v)));
    case 'fixed2': return signed(v.toFixed(2));
    case 'group': return signed(Math.round(v).toLocaleString('en-US'));
    default: {
        // 原样：别让 0.1 + 0.2 那种尾巴把一行撑开
        const s = Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(10)));
        return signed(s);
    }
    }
};

const short = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const num = (n: number | null | undefined, unit?: string, tone?: Tone): Reading | null =>
    (n === null || n === undefined || !Number.isFinite(n) ? null : {text: fmtNum(Math.round(n)), unit, tone, num: n});

const mb = (bytes: number | null): Reading | null => {
    if (bytes === null || !Number.isFinite(bytes)) return null;
    const m = bytes / 1048576;
    // 小于 1 MB 写 KB，免得一律是 0
    if (m < 1) return {text: (bytes / 1024).toFixed(0), unit: 'KB', num: m};
    return {text: m < 10 ? m.toFixed(1) : m.toFixed(0), unit: 'MB', num: m};
};

const xy = (x: number, y: number): string => `${signed(x.toFixed(1))}, ${signed(y.toFixed(1))}`;

/** 一个变量的值写成一项：数、字串（带引号）、列表（项数和最后一项）。 */
export const readValue = (value: Any, fmt?: NumberFormat): Reading => {
    if (Array.isArray(value)) {
        const last = value.length ? String(value[value.length - 1]) : '';
        return {text: t('{n} 项', {n: value.length}), unit: value.length ? `「${short(last, 14)}」` : '', num: value.length};
    }
    if (typeof value === 'number') {
        return {text: fmtNum(value, fmt), num: value};
    }
    if (typeof value === 'boolean') {
        return {text: value ? 'true' : 'false'};
    }
    const s = String(value ?? '');
    // 存成字串的数（大多数变量都是这样）照数显示
    if (s.trim() !== '' && Number.isFinite(Number(s))) {
        const n = Number(s);
        return {text: fmt && fmt !== 'raw' ? fmtNum(n, fmt) : signed(s), num: n};
    }
    return {text: `"${short(s, 40)}"`, tone: 'str'};
};

/* ---- 系统信息：一次算好，不跟着帧变 ---------------------------------------- */

let systemInfo: {browser: string; os: string; gpu: string; webgl: string} | null = null;

const sysInfo = (): {browser: string; os: string; gpu: string; webgl: string} => {
    if (systemInfo) {
        return systemInfo;
    }
    const nav = navigator as Any;
    const ua = String(nav.userAgent || '');
    let browser = '';
    const brands: Any[] = nav.userAgentData?.brands || [];
    const brand = brands.find(b => /Chrome|Edge|Opera|Brave/i.test(b.brand) && !/Not/i.test(b.brand)) ||
        brands.find(b => !/Not|Chromium/i.test(b.brand));
    if (brand) {
        browser = `${String(brand.brand).replace('Google ', '').replace('Microsoft ', '')} ${brand.version}`;
    } else {
        const m = ua.match(/(Edg|Firefox|Chrome|Version)\/(\d+)/);
        if (m) {
            browser = `${m[1] === 'Edg' ? 'Edge' : m[1] === 'Version' ? 'Safari' : m[1]} ${m[2]}`;
        }
    }
    const platform = String(nav.userAgentData?.platform || nav.platform || '');
    const os = /win/i.test(platform) ? 'Windows' : /mac/i.test(platform) ? 'macOS' : /android/i.test(ua) ? 'Android' :
        /iphone|ipad/i.test(ua) ? 'iOS' : /linux/i.test(platform) ? 'Linux' : platform;
    let gpu = '';
    let webgl = '';
    try {
        const gl = engine.vm?.renderer?.gl as WebGLRenderingContext | WebGL2RenderingContext | undefined;
        if (gl) {
            webgl = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext ? 'WebGL 2' : 'WebGL 1';
            const ext = gl.getExtension('WEBGL_debug_renderer_info');
            if (ext) {
                const raw = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
                // 「ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x…) Direct3D11 vs_5_0 ps_5_0, D3D11)」只留卡名
                const m = raw.match(/ANGLE \([^,]*,\s*([^,(]+?)(?:\s*\(0x[0-9A-Fa-f]+\))?\s*(?:Direct3D|OpenGL|Vulkan|Metal|,)/);
                gpu = m ? `${m[1].trim()} · ANGLE` : raw;
            }
        }
    } catch {
        // 拿不到就不显示
    }
    systemInfo = {browser, os, gpu, webgl};
    return systemInfo;
};

/* ---- 素材：跟作品走，一秒算一次 ------------------------------------------- */

let assetsAt = 0;
let assetsCache = {bytes: 0, costumes: 0, sounds: 0};

const assetBytes = (asset: Any): number => {
    const d = asset && asset.data;
    return d ? (d.byteLength || d.length || 0) : 0;
};

const assetsInfo = (rt: Any): {bytes: number; costumes: number; sounds: number} => {
    const now = performance.now();
    if (now - assetsAt < 1000) {
        return assetsCache;
    }
    assetsAt = now;
    const seen = new Set<string>();
    let bytes = 0;
    let costumes = 0;
    let sounds = 0;
    for (const tg of rt.targets) {
        if (!tg.isOriginal || !tg.sprite) continue;
        for (const c of tg.sprite.costumes || []) {
            costumes++;
            const key = c.md5 || c.assetId;
            if (key && !seen.has(key)) {
                seen.add(key);
                bytes += assetBytes(c.asset);
            }
        }
        for (const s of tg.sprite.sounds || []) {
            sounds++;
            const key = s.md5 || s.assetId;
            if (key && !seen.has(key)) {
                seen.add(key);
                bytes += assetBytes(s.asset);
            }
        }
    }
    assetsCache = {bytes, costumes, sounds};
    return assetsCache;
};

/* ---- 场景：一秒问一次 ----------------------------------------------------- */

let sceneAt = 0;
let sceneCache = '';

const sceneName = (): string => {
    const now = performance.now();
    if (now - sceneAt < 1000) {
        return sceneCache;
    }
    sceneAt = now;
    try {
        const list = (engine.vm as Any).getScenes?.();
        sceneCache = Array.isArray(list) && list.length > 1 ? String(list.find((s: Any) => s.isCurrent)?.name ?? '') : '';
    } catch {
        sceneCache = '';
    }
    return sceneCache;
};

/* ---- 线程 ----------------------------------------------------------------- */

/** 等待中的线程：在等下一帧、等 Promise、让出的。 */
const waitingThreads = (rt: Any): number => {
    let n = 0;
    for (const th of rt.threads) {
        if (th.status !== 0 && th.status !== 4) n++;
    }
    return n;
};

const monitorThreads = (rt: Any): number => {
    let n = 0;
    for (const th of rt.threads) {
        if (th.updateMonitor) n++;
    }
    return n;
};

/** 一个 target 正在跑的线程：几条，各是哪顶帽子起的头。 */
export const threadsOf = (rt: Any, target: Any): {count: number; hats: string[]} => {
    let count = 0;
    const hats: string[] = [];
    for (const th of rt.threads) {
        if (th.target !== target || th.updateMonitor || th.status === 4) continue;
        count++;
        if (hats.length < 3) {
            try {
                const block = th.blockContainer?.getBlock?.(th.topBlock);
                const text = block ? describeBlock(block, th.blockContainer) : '';
                if (text && !hats.includes(text)) hats.push(text);
            } catch {
                // 积木正被删
            }
        }
    }
    return {count, hats};
};

/* ---- 内置的那些 ----------------------------------------------------------- */

const PRESSURE_TEXT = [tm('空闲'), tm('正常'), tm('偏高'), tm('紧张')];

const heap = (): {used: number; limit: number} | null => {
    const mem = (performance as Any).memory;
    return mem && typeof mem.usedJSHeapSize === 'number' ? {used: mem.usedJSHeapSize, limit: mem.jsHeapSizeLimit} : null;
};

/** 叠加层自己每秒花在取数和画上的时间，由 overlay 写进来。 */
export const selfCost = {ms: 0};

const lastOr = (s: Summary, pick: (x: Sample) => number): number | null => (s.last ? pick(s.last) : null);

const SOURCES: SourceDef[] = [
    /* 性能：原来性能仪表的 15 项都在这里 */
    {id: 'fps', name: tm('帧率'), group: 'perf', note: tm('每秒实际绘制到屏幕的帧数'),
        read: ({s}) => (s.fps === null ? null : {text: String(Math.round(s.fps)), unit: 'fps', num: s.fps, tone: s.fps < 24 ? 'bad' : ''})},
    {id: 'frame', name: tm('每步耗时'), group: 'perf', note: tm('每步平均耗时（毫秒），斜杠后为每帧预算'), step: x => x.total,
        read: ({s}) => ({text: fmtMs(s.frame), unit: `/ ${fmtMs(frameBudgetMs())} ms`, num: s.frame, tone: s.frame > frameBudgetMs() ? 'warn' : ''})},
    {id: 'breakdown', name: tm('耗时分段'), group: 'perf', note: tm('每步耗时中脚本、绘制、其余三段的平均值'),
        read: ({s}) => ({text: `${fmtMs(s.script)} · ${fmtMs(s.draw)} · ${fmtMs(s.other)}`, unit: 'ms', num: s.frame})},
    {id: 'script', name: tm('脚本耗时'), group: 'perf', step: x => x.script,
        read: ({s}) => ({text: fmtMs(s.script), unit: 'ms', num: s.script})},
    {id: 'draw', name: tm('绘制耗时'), group: 'perf', step: x => (x.drawn ? x.draw : 0),
        read: ({s}) => ({text: fmtMs(s.draw), unit: 'ms', num: s.draw})},
    {id: 'other', name: tm('其余耗时'), group: 'perf',
        read: ({s}) => ({text: fmtMs(s.other), unit: 'ms', num: s.other})},
    {id: 'frameMax', name: tm('最长一步'), group: 'perf', note: tm('最近一秒内最慢的一步，用于判断卡顿'),
        read: ({s}) => ({text: fmtMs(s.frameMax), unit: 'ms', num: s.frameMax, tone: s.frameMax > frameBudgetMs() * 2 ? 'bad' : s.frameMax > frameBudgetMs() ? 'warn' : ''})},
    {id: 'frameMin', name: tm('最短一步'), group: 'perf',
        read: ({s}) => ({text: fmtMs(s.frameMin), unit: 'ms', num: s.frameMin})},
    {id: 'slow', name: tm('超预算'), group: 'perf', note: tm('最近一秒内超出每帧预算的步数'),
        read: ({s}) => ({text: String(s.slow), num: s.slow, tone: s.slow > 0 ? 'warn' : ''})},
    {id: 'steps', name: tm('逻辑步数'), group: 'perf', note: tm('每秒执行的脚本步数；高于帧率表示单次刷新内补充执行了多步'),
        read: ({s}) => num(s.steps, t('步/秒'))},
    {id: 'main', name: tm('主线程占用'), group: 'perf', note: tm('最近一秒内作品（脚本与绘制）占用页面主线程的时间比例'),
        read: ({s}) => ({text: String(Math.round(s.main)), unit: '%', num: s.main, tone: s.main >= 90 ? 'bad' : s.main >= 70 ? 'warn' : ''})},
    {id: 'threads', name: tm('线程'), group: 'perf', note: tm('运行中的脚本数'), step: x => x.threads,
        read: ({s}) => num(lastOr(s, x => x.threads))},
    {id: 'waiting', name: tm('等待中的线程'), group: 'perf', note: tm('在等下一帧、等待异步结果或让出的线程'),
        read: ({rt}) => num(waitingThreads(rt))},
    {id: 'monitorThreads', name: tm('监视器线程'), group: 'perf',
        read: ({rt}) => num(monitorThreads(rt))},
    {id: 'clones', name: tm('克隆体'), group: 'perf', note: tm('在场的克隆体数'), step: x => x.clones,
        read: ({s, rt}) => {
            const n = lastOr(s, x => x.clones) ?? (rt._cloneCounter || 0);
            const limit = rt.runtimeOptions?.maxClones;
            return {text: String(n), num: n, tone: limit > 0 && n >= limit * 0.9 ? 'warn' : ''};
        }},
    {id: 'cloneLimit', name: tm('克隆体上限'), group: 'perf',
        read: ({rt}) => num(rt.runtimeOptions?.maxClones)},
    {id: 'targets', name: tm('角色'), group: 'perf', note: tm('在场的角色数，不含克隆体和舞台'),
        read: ({s, rt}) => num(s.last ? Math.max(0, s.last.targets - s.last.clones - 1) :
            rt.targets.filter((x: Any) => x.isOriginal && !x.isStage).length)},
    {id: 'passes', name: tm('每步轮数'), group: 'perf', note: tm('每步中脚本的执行轮数：开启加速模式或没有角色移动时会有多轮'), step: x => x.passes,
        read: ({s}) => (s.last ? {text: s.passes.toFixed(1), num: s.passes} : null)},
    {id: 'batches', name: tm('合批'), group: 'perf', note: tm('每次绘制合成的批数'), step: x => x.batches,
        read: ({s}) => num(s.batches)},
    {id: 'refresh', name: tm('屏幕刷新'), group: 'perf', note: tm('屏幕每秒刷新次数，即帧率上限'),
        read: () => num(refreshHz(), 'Hz')},
    {id: 'exprCost', name: tm('表达式求值'), group: 'perf', note: tm('最近一秒里所有表达式行求值花的时间'),
        read: () => ({text: exprCost.ms.toFixed(2), unit: t('ms/秒'), num: exprCost.ms})},
    {id: 'self', name: tm('调试信息'), group: 'perf', note: tm('叠加层自身摊到每一帧的主线程耗时'),
        read: () => ({text: selfCost.ms.toFixed(2), unit: 'ms', num: selfCost.ms})},

    /* 系统 */
    {id: 'heap', name: tm('JS 堆'), group: 'system', note: tm('JavaScript 堆占用；仅 Chromium 内核浏览器可提供'),
        read: () => {
            const h = heap();
            return h ? {text: (h.used / 1048576).toFixed(0), unit: 'MB', num: h.used / 1048576,
                tone: h.used > h.limit * 0.8 ? 'bad' : ''} : null;
        }},
    {id: 'cpu', name: tm('CPU 压力'), group: 'system', note: tm('整机 CPU 负载；仅 Chromium 内核浏览器可提供'),
        read: () => {
            const p = cpuPressure();
            return p === null ? null : {text: t(PRESSURE_TEXT[p] || '–'), num: p, tone: p >= 3 ? 'bad' : p >= 2 ? 'warn' : 'ok'};
        }},
    {id: 'assets', name: tm('素材'), group: 'system', note: tm('作品中造型与声音文件的总大小'),
        read: ({rt}) => mb(assetsInfo(rt).bytes)},
    {id: 'costumes', name: tm('造型数'), group: 'system', read: ({rt}) => num(assetsInfo(rt).costumes)},
    {id: 'sounds', name: tm('声音数'), group: 'system', read: ({rt}) => num(assetsInfo(rt).sounds)},
    {id: 'texture', name: tm('纹理'), group: 'system', note: tm('渲染器为矢量造型生成的纹理占用（估算）'),
        read: ({rt}) => {
            const bytes = rt.renderer?.textureBudget?.bytes;
            return typeof bytes === 'number' ? mb(bytes) : null;
        }},
    {id: 'browser', name: tm('浏览器'), group: 'system', read: () => (sysInfo().browser ? {text: sysInfo().browser} : null)},
    {id: 'os', name: tm('系统'), group: 'system', read: () => (sysInfo().os ? {text: sysInfo().os} : null)},
    {id: 'gpu', name: 'GPU', group: 'system', read: () => (sysInfo().gpu ? {text: sysInfo().gpu} : null)},
    {id: 'webgl', name: 'WebGL', group: 'system', read: () => (sysInfo().webgl ? {text: sysInfo().webgl} : null)},
    {id: 'screen', name: tm('屏幕'), group: 'system',
        read: () => ({text: `${screen.width}×${screen.height}`, unit: `@${(window.devicePixelRatio || 1).toFixed(2).replace(/\.?0+$/, '')}x`})},
    {id: 'stageSize', name: tm('舞台'), group: 'system',
        read: ({rt}) => ({text: `${rt.stageWidth || 480}×${rt.stageHeight || 360}`})},
    {id: 'buffer', name: tm('绘制缓冲'), group: 'system',
        read: ({rt}) => {
            const gl = rt.renderer?.gl;
            return gl ? {text: `${gl.drawingBufferWidth}×${gl.drawingBufferHeight}`} : null;
        }},
    {id: 'quality', name: tm('画质'), group: 'system',
        read: ({rt}) => (rt.renderer ? {text: rt.renderer.useHighQualityRender ? t('高') : t('标准')} : null)},

    /* 运行 */
    {id: 'scene', name: tm('场景'), group: 'run', read: () => (sceneName() ? {text: sceneName()} : null)},
    {id: 'sprites', name: tm('角色数'), group: 'run',
        read: ({rt}) => num(rt.targets.filter((x: Any) => x.isOriginal && !x.isStage).length)},
    {id: 'mouse', name: tm('鼠标'), group: 'run',
        read: ({rt}) => {
            const m = rt.ioDevices?.mouse;
            return m ? {text: `${signed(String(Math.round(m.getScratchX())))}, ${signed(String(Math.round(m.getScratchY())))}`} : null;
        }},
    {id: 'keys', name: tm('按键'), group: 'run',
        read: ({rt}) => {
            const keys: string[] = rt.ioDevices?.keyboard?._keysPressed || [];
            return {text: keys.length ? short(keys.join(' '), 24) : '–'};
        }},
    {id: 'timer', name: tm('计时器'), group: 'run',
        read: ({rt}) => {
            const c = rt.ioDevices?.clock;
            return c ? {text: c.projectTimer().toFixed(1), unit: 's'} : null;
        }},
    {id: 'answer', name: tm('回答'), group: 'run',
        read: ({rt}) => {
            const a = rt.ext_scratch3_sensing?._answer;
            return {text: a ? `"${short(String(a), 24)}"` : '–', tone: a ? 'str' : ''};
        }},
    {id: 'running', name: tm('运行状态'), group: 'run',
        read: ({rt}) => ({text: rt.isPaused?.() ? t('已暂停') : rt._nonMonitorThreadCount > 0 ? t('运行中') : t('已停止'),
            tone: rt.isPaused?.() ? 'warn' : ''})}
];

const BY_ID = new Map(SOURCES.map(s => [s.id, s]));

/** 角色属性：prop:<谁>:<属性> */
export const PROPS: {id: string; name: string}[] = [
    {id: 'name', name: tm('名字')},
    {id: 'xy', name: tm('位置')},
    {id: 'x', name: 'x'},
    {id: 'y', name: 'y'},
    {id: 'direction', name: tm('方向')},
    {id: 'costume', name: tm('造型')},
    {id: 'size', name: tm('大小')},
    {id: 'layer', name: tm('图层')},
    {id: 'visible', name: tm('显示')},
    {id: 'ghost', name: tm('虚像')},
    {id: 'say', name: tm('说的话')},
    {id: 'threads', name: tm('线程')},
    {id: 'clones', name: tm('克隆体')}
];

/** 克隆体在本体那份 clones 里排第几（本体是 0）。 */
export const cloneNumber = (target: Any): number => {
    const list: Any[] = target?.sprite?.clones || [];
    return target?.isOriginal ? 0 : list.indexOf(target);
};

export const targetLabel = (target: Any): string => {
    if (!target) return '';
    const name = target.isStage ? t('舞台') : displayName(target.sprite?.name ?? target.getName?.() ?? '', true);
    return target.isOriginal ? name : `${name} #${cloneNumber(target)}`;
};

const readProp = (target: Any, prop: string, rt: Any): Reading | null => {
    if (!target) return null;
    switch (prop) {
    case 'name': return {text: targetLabel(target)};
    case 'xy': return {text: xy(target.x, target.y)};
    case 'x': return {text: signed(target.x.toFixed(1)), num: target.x};
    case 'y': return {text: signed(target.y.toFixed(1)), num: target.y};
    case 'direction': return {text: `${signed(String(Math.round(target.direction)))}°`, num: target.direction};
    case 'costume': {
        const list: Any[] = target.sprite?.costumes || [];
        const c = list[target.currentCostume];
        return {text: c ? short(displayName(c.name), 14) : '–', unit: `${target.currentCostume + 1} / ${list.length}`, num: target.currentCostume + 1};
    }
    case 'size': return {text: `${Math.round(target.size)}%`, num: target.size};
    case 'layer': {
        const order = rt.renderer?.getDrawableOrder?.(target.drawableID);
        return typeof order === 'number' ? {text: String(order), num: order} : null;
    }
    case 'visible': return {text: target.visible ? t('是') : t('否')};
    case 'ghost': return {text: `${Math.round(target.effects?.ghost || 0)}`, num: target.effects?.ghost || 0};
    case 'say': {
        const bubble = target.getCustomState?.('Scratch.looks');
        return {text: bubble && bubble.text ? `"${short(String(bubble.text), 24)}"` : '–', tone: bubble && bubble.text ? 'str' : ''};
    }
    case 'threads': return num(threadsOf(rt, target).count);
    case 'clones': return num(Math.max(0, (target.sprite?.clones?.length || 1) - 1));
    default: return null;
    }
};

/* ---- 变量 ----------------------------------------------------------------- */

const ownerTarget = (rt: Any, owner: string): Any => {
    if (!owner) {
        return rt.getTargetForStage?.() ?? null;
    }
    return rt.getSpriteTargetByName?.(owner) ?? null;
};

/** 变量引用：var:<角色名>:<变量 id> */
export const varRef = (owner: string, id: string): string => `var:${owner}:${id}`;

const parseVar = (ref: string): {owner: string; id: string} | null => {
    const m = ref.match(/^var:([^]*):([^:]+)$/);
    return m ? {owner: m[1], id: m[2]} : null;
};

const statsText = (values: number[], fmt?: NumberFormat): string => {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (const v of values) {
        if (v < min) min = v;
        if (v > max) max = v;
        sum += v;
    }
    const avg = sum / values.length;
    const f = fmt && fmt !== 'raw' ? fmt : 'int';
    return `${fmtNum(min, f)} · ${fmtNum(avg, f)} · ${fmtNum(max, f)}`;
};

const readVar = (ctx: Ctx, owner: string, id: string, opts: ReadOpts): Reading | null => {
    const target = ownerTarget(ctx.rt, owner);
    const v = target?.variables?.[id];
    if (!v) {
        return {text: '–'};
    }
    const clones: Any[] = target.sprite?.clones || [];
    const mode = opts.clone || 'stats';
    if (!target.isStage && clones.length > 1 && mode !== 'original') {
        if (mode === 'pointed') {
            const p = ctx.pointed;
            if (p && p.sprite === target.sprite) {
                const own = p.variables?.[id];
                return own ? readValue(own.value, opts.fmt) : {text: '–'};
            }
            return readValue(v.value, opts.fmt);
        }
        // 最小 / 平均 / 最大：只算克隆体（本体常是不动的那个模板），列表按项数算
        const nums: number[] = [];
        for (let i = 1; i < clones.length; i++) {
            const own = clones[i].variables?.[id];
            if (!own) continue;
            const n = Array.isArray(own.value) ? own.value.length : Number(own.value);
            if (Number.isFinite(n)) nums.push(n);
        }
        if (nums.length) {
            return {text: statsText(nums, opts.fmt), unit: t('{n} 个克隆体', {n: nums.length})};
        }
    }
    return readValue(v.value, opts.fmt);
};

/** 这个引用指的变量现在叫什么（改过名的也跟得上）；不是变量返回 null。 */
export const varNameOf = (ref: string): string | null => {
    const p = parseVar(ref);
    if (!p) return null;
    const target = ownerTarget(engine.vm.runtime, p.owner);
    const v = target?.variables?.[p.id];
    return v ? String(v.name) : null;
};

/** 按名字找变量：舞台的、编辑中角色的、再挨个找本体。 */
const findVarByName = (rt: Any, name: string): string | null => {
    const stage = rt.getTargetForStage?.();
    const look = (tg: Any): string | null => {
        if (!tg) return null;
        for (const id in tg.variables) {
            const v = tg.variables[id];
            if (v.name === name && v.type !== 'broadcast_msg') return id;
        }
        return null;
    };
    const g = look(stage);
    if (g) return varRef('', g);
    const editing = engine.vm.editingTarget;
    if (editing && !editing.isStage) {
        const own = look(editing);
        if (own) return varRef(editing.sprite.name, own);
    }
    for (const tg of rt.targets) {
        if (!tg.isOriginal || tg.isStage) continue;
        const own = look(tg);
        if (own) return varRef(tg.sprite.name, own);
    }
    return null;
};

/* ---- 解析引用 ------------------------------------------------------------- */

export type Reader = (ctx: Ctx, opts: ReadOpts) => Reading | null;

const extRow = (id: string): Any => reg.listDebugRows().find((r: Any) => r.id === id || r.def?.id === id);

const extReader = (id: string): Reader => () => {
    const row = extRow(id);
    if (!row) return null;
    try {
        const def = row.def ?? row;
        const s = def.sample();
        return {text: s.note ? String(s.note) : '', unit: s.ms ? `${fmtMs(s.ms)} ms` : '', num: s.ms};
    } catch {
        return null;
    }
};

const nameCache = new Map<string, string>();

/**
 * 一个引用怎么读。按名字的引用每次都重新找（变量可能后来才建）。
 * @param ref 模板里 `{}` 中的文字
 */
export const resolve = (ref: string): Reader => {
    const r = ref.trim();
    const def = BY_ID.get(r);
    if (def) {
        return def.read;
    }
    if (r.startsWith('var:')) {
        const p = parseVar(r);
        return p ? (ctx, opts) => readVar(ctx, p.owner, p.id, opts) : () => null;
    }
    if (r.startsWith('prop:')) {
        const m = r.match(/^prop:([^]*):([a-z]+)$/i);
        if (!m) return () => null;
        const [, who, prop] = m;
        return ctx => {
            const target = who === '@editing' ? ctx.editing : who === '@pointed' ? ctx.pointed :
                ctx.rt.getSpriteTargetByName?.(who);
            return readProp(target, prop, ctx.rt);
        };
    }
    if (r.startsWith('ext:')) {
        return extReader(r.slice(4));
    }
    if (r.startsWith('expr:')) {
        const id = r.slice(5);
        return ctx => {
            const e = exprById(id);
            return e ? readingOf(e, evaluate(e, ctx.pointed)) : null;
        };
    }
    // 按名字：内置项的（当前语言的）名字，否则当变量名
    const byName = SOURCES.find(s => t(s.name) === r || s.name === r);
    if (byName) {
        return byName.read;
    }
    return (ctx, opts) => {
        let found = nameCache.get(r);
        if (!found || !parseVar(found) || !varNameOf(found)) {
            found = findVarByName(ctx.rt, r) ?? '';
            nameCache.set(r, found);
        }
        const p = found ? parseVar(found) : null;
        return p ? readVar(ctx, p.owner, p.id, opts) : null;
    };
};

/** 能按步画曲线的引用：给出从一步里取数的函数。 */
export const stepOf = (ref: string): ((s: Sample) => number) | null => BY_ID.get(ref.trim())?.step ?? null;

export const makeCtx = (): Ctx => {
    const rt: Any = engine.vm.runtime;
    return {s: summarize(), rt, pointed: null, editing: engine.vm.editingTarget};
};

/** 引用在界面上叫什么（选择器、复制文本里用）。 */
export const labelOfRef = (ref: string): string => {
    const def = BY_ID.get(ref);
    if (def) return t(def.name);
    const name = varNameOf(ref);
    if (name !== null) return name;
    if (ref.startsWith('prop:')) {
        const prop = ref.split(':')[2];
        const p = PROPS.find(x => x.id === prop);
        return p ? t(p.name) : prop;
    }
    if (ref.startsWith('ext:')) {
        const row = extRow(ref.slice(4));
        return row ? String((row.def ?? row).label) : ref.slice(4);
    }
    return ref;
};

/* ---- 给选择器列一张能加的表 ------------------------------------------------ */

export interface Choice {
    /** 这一项的数据引用（判断「已经在这一页上」、勾掉时找行用） */
    ref: string;
    /** 插进模板的那一行 */
    template: string;
    refs?: Record<string, string>;
    label: string;
    detail: string;
    group: 'var' | 'sprite' | 'perf' | 'system' | 'other';
    colour?: string;
    clone?: boolean;
}

export const listChoices = (): Choice[] => {
    const rt: Any = engine.vm.runtime;
    const out: Choice[] = [];
    const ctx = makeCtx();
    const addVars = (tg: Any, owner: string): void => {
        for (const id in tg.variables) {
            const v = tg.variables[id];
            if (v.type === 'broadcast_msg') continue;
            const list = v.type === 'list';
            const ref = varRef(owner, id);
            // 全局的写名字，角色私有的写「角色名.变量名」：两个角色各有一个「生命」时分得清
            const label = owner ? `${displayName(owner, true)}.${v.name}` : String(v.name);
            const clones = !tg.isStage && (tg.sprite?.clones?.length || 0) > 1;
            const value = readVar(ctx, owner, id, {});
            out.push({
                ref,
                template: `${label} {${label}}`,
                refs: {[label]: ref},
                label: list ? t('{name}（列表）', {name: label}) : v.isCloud ? t('{name}（云变量）', {name: label}) : label,
                detail: value ? `${value.text}${value.unit ? ` ${value.unit}` : ''}` : '',
                group: 'var',
                colour: list ? 'var(--g-cat-data-lists, #ff661a)' : 'var(--g-cat-data, #ff8c1a)',
                clone: clones
            });
        }
    };
    const stage = rt.getTargetForStage?.();
    if (stage) addVars(stage, '');
    for (const tg of rt.targets) {
        if (tg.isOriginal && !tg.isStage) addVars(tg, tg.sprite.name);
    }
    for (const who of ['@editing', '@pointed']) {
        const whoText = who === '@editing' ? t('编辑中的角色') : t('指向的角色');
        for (const p of PROPS) {
            const ref = `prop:${who}:${p.id}`;
            const reading = readProp(who === '@editing' ? ctx.editing : null, p.id, rt);
            out.push({ref, template: `${t(p.name)} {${ref}}`, label: `${whoText} › ${t(p.name)}`,
                detail: reading ? reading.text : '', group: 'sprite'});
        }
    }
    for (const s of SOURCES) {
        if (s.group === 'perf' || s.group === 'system' || s.group === 'run') {
            const reading = s.read(ctx, {});
            out.push({
                ref: s.id,
                template: `${t(s.name)} {${s.id}}`,
                label: t(s.name),
                detail: reading ? `${reading.text}${reading.unit ? ` ${reading.unit}` : ''}` : '',
                group: s.group === 'run' ? 'other' : s.group
            });
        }
    }
    for (const row of reg.listDebugRows() as Any[]) {
        const def = row.def ?? row;
        out.push({ref: `ext:${def.id}`, template: `${def.label} {ext:${def.id}}`, label: String(def.label), detail: t('扩展'), group: 'other'});
    }
    return out;
};

/** 内置项的说明（选择器的提示里用）。 */
export const noteOf = (id: string): string => {
    const def = BY_ID.get(id);
    return def?.note ? t(def.note) : '';
};
