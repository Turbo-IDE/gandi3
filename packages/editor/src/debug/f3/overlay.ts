/**
 * F3 调试信息的叠加层：铺满舞台的那一层 DOM，和它的取数循环。
 *
 * 不用 React：文字每秒刷新 4 次、指向的取景框每帧跟着角色走，走 React 要整棵比一遍。这里按布局建好
 * 节点，之后只改变了的那几段字。编辑模式那几块弹层（选择器、行设置、外观）在 EditUI.tsx 里，是 React。
 *
 * 追加在画布所在的 `.stage-stack` 末尾（跟 stageOverlays、原来的性能仪表一个路子：末尾追加不跟 React
 * 的 diff 打架）。画布被搬进画中画、全屏，跟着画布走。鼠标穿透，只有编辑模式才接指针。
 *
 * 关着的时候什么都不做：不借帧计量、不订阅、不起定时器。
 */
import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import {onThemeApplied} from '@/themes/apply';
import {onKeymapChanged, readable} from '@/ui/keymap';

/** 键位表改了就加一：快捷键列表跟着重建 */
let keymapRev = 0;
import {frameBudgetMs} from '../budget';
import {pullMeter, samples, startMeter, startPressure, stopMeter, stopPressure, summarize} from './meter';
import {
    fmtMs, makeCtx, readValue, resolve, selfCost, stepOf, targetLabel, threadsOf, type Ctx, type Reader, type Tone
} from './sources';
import {currentPage, layoutDoc, layoutVersion, onLayout, moveRows, removeRows, type Row, type Side} from './layout';
import {pruneExprs} from './expr';
import {effectiveLook, lookVars, onLook, readTheme} from './look';
import {evalPair, evalWhen, parseTemplate, refsIn, tr, type Pair} from './template';
import {onState, setState, state} from './state';
import {chordList} from './keys';
import * as reg from '@/engine/registry';
import {showRowInDataPanel, sourceOfRow} from './dataLink';
import {fromView, isPlainView, toView, viewOfDrawable} from '@/stage/viewProjection';
import './f3.css';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const TICK_MS = 250;
/** 按次取数的曲线画最近多少次（250 毫秒一次，15 秒） */
const HISTORY = 60;
/** 自动列出的私有变量最多几个 */
const AUTO_VARS = 6;

let root: HTMLDivElement | null = null;
let stack: HTMLElement | null = null;
let timer = 0;
let raf = 0;
let builtFor = '';
let compact = 0;
let offs: (() => void)[] = [];

/* ---- 节点表 --------------------------------------------------------------- */

interface PairCell {
    row: Row;
    pair: Pair;
    v: HTMLElement;
    spans: HTMLElement[];
    /** 隐藏判断要看的那一块 */
    blk: HTMLElement;
}

interface TitleCell {
    row: Row;
    blk: HTMLElement;
    text: HTMLElement;
    sub: HTMLElement | null;
    textPairs: Pair[];
    subPairs: Pair[];
    /** 这一节有几行（不含标题） */
    count: number;
    /** 自动列出私有变量的地方 */
    auto: HTMLElement | null;
    /** 编辑模式里空节的那句说明 */
    empty?: HTMLElement;
    autoSig: string;
    autoCells: {read: Reader; v: HTMLElement}[];
}

interface ChartSeries {
    label: string;
    ref: string;
    read: Reader;
    step: ((s: Any) => number) | null;
    values: (number | null)[];
}

let pairs: PairCell[] = [];
let titles: TitleCell[] = [];
let hero: {blk: HTMLElement; big: HTMLElement; unit: HTMLElement; sideMain: HTMLElement; sideUnit: HTMLElement; max: HTMLElement;
    spark: HTMLCanvasElement; seg: HTMLElement[]; legend: HTMLElement[]; slow: HTMLElement; paused: HTMLElement; history: number[]} | null = null;
let aim: {blk: HTMLElement; sub: HTMLElement; kv: HTMLElement; note: HTMLElement; sig: string; cells: {read: Reader; v: HTMLElement}[]} | null = null;
let frameChart: {blk: HTMLElement; canvas: HTMLCanvasElement; chips: HTMLElement[]} | null = null;
let curve: {blk: HTMLElement; canvas: HTMLCanvasElement; chips: HTMLElement[]; series: ChartSeries[]} | null = null;
let ring: {blk: HTMLElement; canvas: HTMLCanvasElement; rows: HTMLElement[]; center: HTMLElement} | null = null;
let fx: HTMLCanvasElement | null = null;
let aimBox: HTMLElement | null = null;
let aimLabel: HTMLElement | null = null;
let keysEl: HTMLElement | null = null;
let toastEl: HTMLElement | null = null;
let moreEl: HTMLElement | null = null;
let menuEl: HTMLElement | null = null;
let colEls: Record<Side, HTMLElement> | null = null;

/** 指向的那个 target（锁定时是锁定的那个） */
let pointed: Any = null;
let lastPick = 0;
let pointer: {x: number; y: number} | null = null;
let pointerDirty = false;

/* ---- 小工具 --------------------------------------------------------------- */

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, parent?: HTMLElement | null, text?: string): HTMLElementTagNameMap[K] => {
    const doc = (parent?.ownerDocument ?? root?.ownerDocument ?? document);
    const node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    if (parent) parent.appendChild(node);
    return node;
};

const setText = (node: HTMLElement, text: string): void => {
    if (node.textContent !== text) node.textContent = text;
};

const setTone = (node: HTMLElement, tone: Tone): void => {
    const want = tone ? `is-${tone}` : '';
    const cur = node.dataset.tone || '';
    if (cur !== want) {
        if (cur) node.classList.remove(cur);
        if (want) node.classList.add(want);
        node.dataset.tone = want;
    }
};

const optsOf = (row: Row): {fmt?: Any; clone?: Any} => ({fmt: row.fmt, clone: row.clone});

/** 画布所在的那块舞台：编辑器里的舞台面板、全屏、画中画都一样，跟着画布走。 */
const findStack = (): HTMLElement | null => {
    const canvas = (engine.vm?.renderer as Any)?.canvas as HTMLCanvasElement | undefined;
    const parent = canvas?.parentElement;
    return parent && parent.classList.contains('stage-stack') && parent.isConnected ? parent : null;
};

/*
 * 尺寸靠 ResizeObserver 记下来，不在每次取数时读 clientWidth：读布局会逼浏览器先把这一帧的样式和布局
 * 算完，叠加层每秒 4 次、指向框每帧一次，加起来就是作品每帧多花的时间。
 */
const sizes = new WeakMap<Element, {w: number; h: number}>();
let sizer: ResizeObserver | null = null;
const watchSize = (node: Element): void => {
    if (!sizer) {
        const win = (node.ownerDocument.defaultView ?? window) as Window & {ResizeObserver?: typeof ResizeObserver};
        const RO = win.ResizeObserver ?? ResizeObserver;
        sizer = new RO(entries => {
            for (const e of entries) {
                const box = e.contentRect;
                sizes.set(e.target, {w: box.width, h: box.height});
            }
            if (entries.some(e => e.target === stack)) kick();
        });
    }
    sizer.observe(node);
};
const sizeOf = (node: Element | null): {w: number; h: number} => {
    if (!node) return {w: 0, h: 0};
    let s = sizes.get(node);
    if (!s) {
        const el2 = node as HTMLElement;
        s = {w: el2.clientWidth, h: el2.clientHeight};
        sizes.set(node, s);
    }
    return s;
};

/** 画布要用的几种颜色和字体，建节点时按外观算一次（不去 getComputedStyle）。 */
let palette = {accent: '#62d0ff', mono: 'monospace', script: '#5b9cf5', draw: '#b9a2ff'};

const prepareCanvas = (canvas: HTMLCanvasElement): {ctx: CanvasRenderingContext2D; w: number; h: number} | null => {
    const {w, h} = sizeOf(canvas);
    if (!w || !h) return null;
    const k = canvas.ownerDocument.defaultView?.devicePixelRatio || 1;
    const pw = Math.round(w * k);
    const ph = Math.round(h * k);
    if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.setTransform(k, 0, 0, k, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return {ctx, w, h};
};

/* ---- 建 ------------------------------------------------------------------- */

interface Block {
    side: Side;
    kind: 'section' | 'hero' | 'aim';
    title: Row | null;
    rows: Row[];
    /** 编辑模式里「底部曲线」那一节 */
    chart?: boolean;
}

/** 一页的行按栏分成一节一节。 */
const blocksOf = (rows: Row[]): Block[] => {
    const out: Block[] = [];
    const open: Record<Side, Block | null> = {l: null, r: null};
    const charts: Record<Side, Block | null> = {l: null, r: null};
    for (const row of rows) {
        if (row.as === 'chart') {
            // 画成底部曲线的行平时不在栏里；编辑模式里单独放一节，免得混进上面那一节
            if (!state.edit) continue;
            if (!charts[row.side]) {
                charts[row.side] = {side: row.side, kind: 'section', title: null, rows: [], chart: true};
            }
            (charts[row.side] as Block).rows.push(row);
            continue;
        }
        if (row.kind === 'hero') {
            out.push({side: row.side, kind: 'hero', title: row, rows: []});
            open[row.side] = null;
        } else if (row.kind === 'aim') {
            const b: Block = {side: row.side, kind: 'aim', title: row, rows: []};
            out.push(b);
            // 「指向」节后面接着写的行（多半是 prop:@pointed:…）归它
            open[row.side] = b;
        } else if (row.kind === 'title') {
            const b: Block = {side: row.side, kind: 'section', title: row, rows: []};
            out.push(b);
            open[row.side] = b;
        } else if (row.kind === 'gap') {
            if (state.edit) {
                const b: Block = {side: row.side, kind: 'section', title: null, rows: [row]};
                out.push(b);
            }
            open[row.side] = null;
        } else {
            let b = open[row.side];
            if (!b) {
                b = {side: row.side, kind: 'section', title: null, rows: []};
                out.push(b);
                open[row.side] = b;
            }
            b.rows.push(row);
        }
    }
    for (const b of [charts.l, charts.r]) {
        if (b) out.push(b);
    }
    return out;
};

/** 一项的数值节点：每段一个 span，之后只改字。 */
const buildValue = (pair: Pair, parent: HTMLElement): {v: HTMLElement; spans: HTMLElement[]} => {
    const v = el('span', 'f3-v', parent);
    const spans: HTMLElement[] = [];
    for (const seg of pair.segs) {
        if (seg.text !== undefined) {
            el('span', 'f3-u', v, tr(seg.text));
        } else {
            spans.push(el('span', 'f3-n', v));
            // 读出来的单位跟在后面
            spans.push(el('span', 'f3-u', v));
        }
    }
    return {v, spans};
};

/** 编辑模式里每行左边的拖动把手、右边的 ×：悬停才露出来（样式表里管）。 */
const handleOf = (row: Row, parent: HTMLElement): void => {
    const h = el('span', 'f3-h', parent, '⠿');
    h.dataset.drag = row.id;
    h.title = t('拖动排序');
    const x = el('span', 'f3-x', parent, '×');
    x.dataset.del = row.id;
    x.title = t('删除');
};

const isSel = (id: string): boolean => state.sel.includes(id);

/** 编辑模式和「逐行」分组：一行一条。 */
const buildLine = (row: Row, blk: HTMLElement, parent: HTMLElement): HTMLElement => {
    const ln = el('div', `f3-ln is-${row.kind}${row.as === 'chart' ? ' is-chart' : ''}`, parent);
    ln.dataset.row = row.id;
    if (state.edit) {
        handleOf(row, ln);
        if (isSel(row.id)) ln.classList.add('is-sel');
        if (row.scope === 'project') ln.classList.add('is-project');
    }
    if (row.kind === 'gap') {
        el('span', 'f3-k', ln, state.edit ? t('空行') : '');
        return ln;
    }
    const list = parseTemplate(row.text, row.refs);
    list.forEach((pair, i) => {
        if (i > 0) el('span', 'f3-sp', ln);
        if (pair.label) el('span', row.kind === 'note' ? 'f3-k is-note' : 'f3-k', ln, tr(pair.label));
        if (pair.segs.length) {
            const {v, spans} = buildValue(pair, ln);
            pairs.push({row, pair, v, spans, blk});
        }
    });
    if (row.as === 'chart' && state.edit) {
        el('span', 'f3-tag', ln, t('底部曲线'));
    }
    return ln;
};

const buildTitle = (row: Row, blk: HTMLElement, parent: HTMLElement, count: number): TitleCell => {
    const ttl = el('div', 'f3-ttl', parent);
    ttl.dataset.row = row.id;
    if (state.edit) {
        handleOf(row, ttl);
        if (isSel(row.id)) ttl.classList.add('is-sel');
    }
    const dot = el('i', 'f3-dot', ttl);
    dot.style.background = row.dot || 'var(--f3-accent)';
    const text = el('span', 'f3-tt', ttl);
    let sub: HTMLElement | null = null;
    if (row.sub) {
        sub = el('span', 'f3-ts', ttl);
    }
    const cell: TitleCell = {
        row, blk, text, sub, count,
        textPairs: parseTemplate(row.text, row.refs),
        subPairs: row.sub ? parseTemplate(row.sub, row.refs) : [],
        auto: null, autoSig: '', autoCells: []
    };
    titles.push(cell);
    return cell;
};

const buildHero = (blk: HTMLElement): void => {
    blk.classList.add('is-hero');
    const top = el('div', 'f3-hero', blk);
    const bigWrap = el('div', 'f3-big', top);
    const big = el('span', '', bigWrap);
    const unit = el('small', '', bigWrap);
    const sideWrap = el('div', 'f3-hside', top);
    const side = el('span', 'f3-v', sideWrap);
    const sideMain = el('span', 'f3-n', side);
    const sideUnit = el('span', 'f3-u', side);
    el('span', 'f3-k', side, `  ${t('最长')} `);
    const max = el('span', 'f3-n', side);
    const spark = el('canvas', 'f3-spark', sideWrap);
    watchSize(spark);
    const paused = el('span', 'f3-paused', top, t('已暂停'));
    const segBar = el('div', 'f3-seg', blk);
    const seg = [el('i', 'is-script', segBar), el('i', 'is-draw', segBar), el('i', 'is-other', segBar)];
    el('b', 'f3-budget', segBar);
    const legendBox = el('div', 'f3-legend', blk);
    const legend = [['is-script', t('脚本')], ['is-draw', t('绘制')], ['is-other', t('其余')]].map(([cls, name]) => {
        const sp = el('span', '', legendBox);
        el('i', cls, sp);
        sp.append(name);
        return el('b', '', sp);
    });
    const over = el('span', 'f3-over', legendBox, t('超预算'));
    const slow = el('b', '', over);
    hero = {blk, big, unit, sideMain, sideUnit, max, spark, seg, legend, slow, paused, history: []};
};

const buildAim = (blk: HTMLElement, row: Row): void => {
    blk.classList.add('is-aimblk');
    const ttl = el('div', 'f3-ttl', blk);
    ttl.dataset.row = row.id;
    if (state.edit) {
        handleOf(row, ttl);
        if (isSel(row.id)) ttl.classList.add('is-sel');
    }
    el('i', 'f3-dot is-aim', ttl);
    el('span', 'f3-tt', ttl, t('指向'));
    const sub = el('span', 'f3-ts', ttl);
    const kv = el('div', 'f3-kv', blk);
    const note = el('div', 'f3-k is-note', blk);
    aim = {blk, sub, kv, note, sig: '', cells: []};
};

const buildBlock = (b: Block, col: HTMLElement): void => {
    const blk = el('div', 'f3-blk', col);
    if (b.kind === 'hero') {
        blk.dataset.row = (b.title as Row).id;
        if (state.edit) {
            handleOf(b.title as Row, blk);
            if (isSel((b.title as Row).id)) blk.classList.add('is-sel');
        }
        buildHero(blk);
        return;
    }
    if (b.kind === 'aim') {
        buildAim(blk, b.title as Row);
        if (b.rows.length) {
            const lines = el('div', 'f3-lines', blk);
            for (const r of b.rows) buildLine(r, blk, lines);
        }
        return;
    }
    if (b.title?.minor) blk.dataset.minor = '1';
    if (b.chart) {
        blk.classList.add('is-chartrows');
        el('div', 'f3-ttl', blk).append(t('底部曲线'));
    }
    const lineMode = state.edit || state.dropping || effectiveLook().group === 'row';
    const titleCell = b.title ? buildTitle(b.title, blk, blk, b.rows.length) : null;
    if (titleCell?.row.vars) blk.dataset.vars = '1';
    if (lineMode) {
        blk.classList.add('is-lines');
        for (const r of b.rows) buildLine(r, blk, blk);
    } else {
        // 按节：同一节的几行共用一张网格，同一列的数字对齐
        const kvRows = b.rows.filter(r => r.kind === 'line');
        const lists = kvRows.map(r => parseTemplate(r.text, r.refs));
        const cols = Math.max(1, Math.min(3, Math.max(1, ...lists.map(l => l.length))));
        const kv = el('div', 'f3-kv', blk);
        kv.style.setProperty('--cols', String(cols));
        kvRows.forEach((row, ri) => {
            const list = lists[ri];
            list.forEach((pair, i) => {
                const k = el('span', 'f3-k', kv, tr(pair.label));
                const {v, spans} = buildValue(pair, kv);
                if (!pair.label) {
                    k.remove();
                    v.style.gridColumn = 'span 2';
                }
                // 一行不满就让最后一项占满，下一行从头起，列才对得齐
                if (i === list.length - 1 && list.length < cols) {
                    v.style.gridColumn = `span ${((cols - list.length) * 2) + 1}`;
                }
                pairs.push({row, pair, v, spans, blk});
            });
        });
        for (const r of b.rows) {
            if (r.kind === 'note') buildLine(r, blk, blk);
        }
    }
    // 「关注」「扩展」空着时编辑模式里写一句（平时整节不显示）
    if (state.edit && titleCell && (titleCell.row.vars || titleCell.row.autoExt) && b.rows.length === 0) {
        titleCell.empty = el('div', 'f3-k is-note is-empty', blk, titleCell.row.vars ? t('没有关注的变量') : t('没有扩展调试项'));
    }
    if (titleCell && (titleCell.row.autoVars || titleCell.row.autoExt)) {
        titleCell.auto = el('div', 'f3-kv is-auto', blk);
        titleCell.auto.style.setProperty('--cols', '2');
    }
};

const buildCharts = (): void => {
    if (!root) return;
    const page = currentPage();
    if (page.frameChart) {
        const blk = el('div', 'f3-bot is-l', root);
        const head = el('div', 'f3-chips', blk);
        el('span', 'f3-k', head, t('帧耗时'));
        el('span', 'f3-fill', head);
        const chips = ['min', 'avg', 'max'].map(name => {
            const c = el('span', 'f3-chip', head, name);
            return el('b', '', c);
        });
        const canvas = el('canvas', 'f3-chart', blk);
        watchSize(canvas);
        frameChart = {blk, canvas, chips};
    }
    const chartRows = page.rows.filter(r => r.as === 'chart');
    if (chartRows.length) {
        const series: ChartSeries[] = [];
        for (const row of chartRows) {
            for (const pair of parseTemplate(row.text, row.refs)) {
                const ref = pair.segs.find(s => s.ref)?.ref;
                if (!ref || series.length >= 3) continue;
                series.push({label: pair.label, ref, read: resolve(ref), step: stepOf(ref), values: []});
            }
        }
        if (series.length) {
            const blk = el('div', 'f3-bot is-r', root);
            const head = el('div', 'f3-chips', blk);
            el('span', 'f3-k', head, series.map(s => s.label || s.ref).join(' · '));
            el('span', 'f3-fill', head);
            const chips = series.map((_, i) => {
                const c = el('span', `f3-chip is-s${i}`, head);
                return el('b', '', c);
            });
            const canvas = el('canvas', 'f3-chart', blk);
            watchSize(canvas);
            curve = {blk, canvas, chips, series};
        }
    }
};

const buildRing = (): void => {
    if (!root || !state.ring) return;
    const blk = el('div', 'f3-ring f3-blk', root);
    const ttl = el('div', 'f3-ttl', blk);
    el('i', 'f3-dot is-perf', ttl);
    el('span', 'f3-tt', ttl, t('耗时分析'));
    el('span', 'f3-ts', ttl, readable('shift+f3'));
    const body = el('div', 'f3-donut', blk);
    const wrap = el('div', 'f3-ringwrap', body);
    const canvas = el('canvas', 'f3-ringc', wrap);
    watchSize(canvas);
    const center = el('div', 'f3-ringtext', wrap);
    const lg = el('div', 'f3-lg', body);
    const rows = [t('脚本'), t('绘制'), t('其余')].map((name, i) => {
        const r = el('div', `f3-lgrow is-${['script', 'draw', 'other'][i]}`, lg);
        el('i', 'f3-sw', r);
        el('span', '', r, name);
        const p = el('span', 'f3-p', r);
        const bar = el('span', 'f3-bar', r);
        el('i', '', bar);
        return p;
    });
    ring = {blk, canvas, rows, center};
};

/**
 * 快捷键列表：叠加层下方正中一块，键位取自键位表（改了键立刻跟着变）。两张底部图之间放不下（舞台窄）
 * 就折成一条「F3 + Q 快捷键」。
 */
const buildKeys = (): void => {
    if (!root || !state.keys) return;
    const list = chordList();
    const {w} = sizeOf(stack);
    const fs = parseFloat(root.style.getPropertyValue('--f3-fs')) || 11.5;
    // 两栏、两张底部图各占一栏宽；中间要放得下两列「键 + 作用」（约 30em）才摊开
    const colPx = (parseFloat(root.style.getPropertyValue('--f3-col')) || 28.7) * fs;
    const roomy = !state.edit && compact === 0 && w - (colPx * 2) > 30 * fs;
    keysEl = el('div', `f3-keys f3-blk${roomy ? '' : ' is-strip'}`, root);
    if (!roomy) {
        const hold = list.find(c => c.label === t('列出组合键'));
        el('span', 'f3-k', keysEl, `${hold ? hold.keys : 'F3 + Q'}  ${t('快捷键')}`);
        return;
    }
    const ttl = el('div', 'f3-ttl', keysEl);
    el('span', 'f3-tt', ttl, t('快捷键'));
    const kv = el('div', 'f3-kv', keysEl);
    kv.style.setProperty('--cols', '2');
    for (const c of list) {
        el('span', 'f3-k is-key', kv, c.keys);
        el('span', 'f3-v is-text', kv, c.label);
    }
};

const signature = (): string => {
    const look = effectiveLook();
    return [layoutVersion(), look.style, look.group, look.hero, state.edit, state.dropping && !state.edit, state.sel.join(','), state.ring, state.keys, compact,
        sizeOf(stack).h >= 340, keymapRev].join('|');
};

const build = (): void => {
    if (!root) return;
    pairs = [];
    titles = [];
    hero = null;
    aim = null;
    frameChart = null;
    curve = null;
    ring = null;
    keysEl = null;
    root.replaceChildren();
    const look = effectiveLook();
    root.dataset.style = look.style;
    root.dataset.group = look.group;
    root.dataset.compact = String(compact);
    root.classList.toggle('is-edit', state.edit);
    const cols = {l: el('div', 'f3-col is-l', root), r: el('div', 'f3-col is-r', root)};
    colEls = cols;
    const page = currentPage();
    pruneExprs(layoutDoc().pages.flatMap(p => p.rows));
    let blocks = blocksOf(page.rows);
    if (!state.edit && !state.dropping && compact >= 1) {
        // 只剩一栏时先放自己关注的：大号读数、「关注」、指向，其余排在后面（放不下从后面收）
        const rank = (b: Block): number => (b.kind === 'hero' ? 0 : b.title?.vars ? 1 : b.kind === 'aim' ? 2 : 3);
        blocks = blocks.map((b, i) => ({b, i})).sort((x, y) => rank(x.b) - rank(y.b) || x.i - y.i).map(x => x.b);
    }
    for (const b of blocks) {
        if (b.kind === 'hero' && look.hero === 'none' && !state.edit && !state.dropping) continue;
        // 舞台窄：只留一栏，右栏只留「指向」，次要的节收起来；再窄只剩大号读数
        if (!state.edit && !state.dropping && compact >= 1) {
            if (b.side === 'r' && b.kind !== 'aim') continue;
            if (b.title?.minor) continue;
            if (compact >= 2 && b.kind !== 'hero') continue;
            buildBlock(b, cols.l);
            continue;
        }
        buildBlock(b, cols[b.side]);
    }
    // 矮的舞台不画底部那两张图：它们占掉一百多像素，上面的节就放不下了
    if (!state.edit && !state.dropping && compact < 2 && sizeOf(stack).h >= 340) buildCharts();
    if (!state.edit && !state.dropping) buildRing();
    buildKeys();
    fx = el('canvas', 'f3-fx', root);
    watchSize(fx);
    aimBox = el('div', 'f3-aimbox', root);
    for (let i = 0; i < 4; i++) el('i', '', aimBox);
    aimLabel = el('span', '', aimBox);
    aimBox.hidden = true;
    moreEl = el('div', 'f3-more', root, t('展开舞台查看全部'));
    moreEl.hidden = compact === 0 || state.dropping || state.edit;
    toastEl = el('div', 'f3-toast', root);
    toastEl.hidden = true;
    if (performance.now() < tipUntil) renderTip();
    builtFor = signature();
    // 用到 CPU 压力才去听
    const usesCpu = pairs.some(p => p.pair.segs.some(s => s.ref === 'cpu'));
    if (usesCpu) startPressure();
    else stopPressure();
};

/* ---- 画 ------------------------------------------------------------------- */

const updatePair = (cell: PairCell, ctx: Ctx): boolean => {
    const ev = evalPair(cell.pair, ctx, optsOf(cell.row));
    // 每个引用建了两个 span：读数和它自己的单位
    ev.vals.forEach((v, i) => {
        setText(cell.spans[i * 2], v.text);
        setText(cell.spans[(i * 2) + 1], v.unit);
    });
    setTone(cell.v, evalWhen(cell.row, ctx) || ev.tone);
    return !ev.empty;
};

const updateTitle = (cell: TitleCell, ctx: Ctx): void => {
    const evalAll = (list: Pair[]): string => list.map(p => {
        const v = p.segs.length ? evalPair(p, ctx, {}).text : '';
        return p.label ? `${tr(p.label)}${v ? ` ${v}` : ''}` : v;
    }).join('  ');
    const text = evalAll(cell.textPairs);
    setText(cell.text, text === '–' ? '' : text);
    if (cell.sub) {
        const sub = evalAll(cell.subPairs).replace(/^–\s*·?\s*|\s*·?\s*–$/g, '');
        setText(cell.sub, sub === '–' ? '' : sub);
    }
    const n = cell.auto ? updateAuto(cell, ctx) : 0;
    if (cell.empty && cell.empty.hidden !== n > 0) cell.empty.hidden = n > 0;
    // 标题读不出来（没有编辑中的角色）、或者这一节一行都没有（「关注」还空着、没装引擎扩展）就整节不显示
    const hidden = !state.edit && ((cell.textPairs.some(p => p.segs.length) && (!text || text === '–')) ||
        (cell.count === 0 && n === 0));
    if (cell.blk.hidden !== !!hidden) cell.blk.hidden = !!hidden;
};

/** 「扩展」那一节：每个引擎扩展注册的调试项一项，写它的说明和每帧耗时。 */
const updateAutoExt = (cell: TitleCell, ctx: Ctx): number => {
    const box = cell.auto as HTMLElement;
    const rows = reg.listDebugRows() as Any[];
    const sig = rows.map(r => r.id).join(',');
    if (sig !== cell.autoSig) {
        cell.autoSig = sig;
        box.replaceChildren();
        cell.autoCells = [];
        box.style.setProperty('--cols', '1');
        box.classList.add('is-ext');
        for (const r of rows) {
            el('span', 'f3-k', box, String(r.label));
            const value = el('span', 'f3-v', box);
            cell.autoCells.push({v: value, read: resolve(`ext:${r.id}`)});
        }
        box.hidden = !rows.length;
    }
    for (const c of cell.autoCells) writeReading(c.v, c.read(ctx, {}));
    return rows.length;
};

/** 「编辑中的角色」那一节：在自己的几行下面列出这个角色的私有变量。 */
const updateAuto = (cell: TitleCell, ctx: Ctx): number => {
    if (cell.row.autoExt) return updateAutoExt(cell, ctx);
    const box = cell.auto as HTMLElement;
    const target = ctx.editing;
    const vars: {id: string; name: string}[] = [];
    let total = 0;
    if (target && !target.isStage && cell.row.autoVars !== false) {
        for (const id in target.variables) {
            const v = target.variables[id];
            if (v.type === 'broadcast_msg') continue;
            total++;
            if (vars.length < AUTO_VARS) vars.push({id, name: String(v.name)});
        }
    }
    const sig = `${target?.id ?? ''}|${vars.map(v => `${v.id}:${v.name}`).join(',')}|${total}`;
    if (sig !== cell.autoSig) {
        cell.autoSig = sig;
        box.replaceChildren();
        cell.autoCells = [];
        for (const v of vars) {
            el('span', 'f3-k', box, v.name);
            const value = el('span', 'f3-v', box);
            const id = v.id;
            cell.autoCells.push({v: value, read: () => {
                const own = target.variables?.[id];
                return own ? readValue(own.value) : null;
            }});
        }
        if (total > vars.length) {
            const more = el('span', 'f3-k is-note', box, t('还有 {n} 个', {n: total - vars.length}));
            more.style.gridColumn = '1 / -1';
        }
        box.hidden = !vars.length;
    }
    for (const c of cell.autoCells) {
        const r = c.read(ctx, {});
        writeReading(c.v, r);
    }
    return vars.length;
};

const writeReading = (node: HTMLElement, r: {text: string; unit?: string; tone?: Tone} | null): void => {
    let main = node.firstChild as HTMLElement | null;
    let unit = main?.nextSibling as HTMLElement | null;
    if (!main) {
        main = el('span', 'f3-n', node);
        unit = el('span', 'f3-u', node);
    }
    setText(main, r ? r.text : '–');
    setText(unit as HTMLElement, r?.unit ? ` ${r.unit}` : '');
    setTone(node, r?.tone || '');
};

const updateAim = (ctx: Ctx): void => {
    if (!aim) return;
    const target = ctx.pointed;
    const show = !!target || state.edit;
    if (aim.blk.hidden === show) aim.blk.hidden = !show;
    aim.blk.classList.toggle('is-locked', !!state.locked);
    if (!target) {
        setText(aim.sub, state.edit ? t('鼠标指着舞台上的角色时显示') : '');
        if (aim.sig) {
            aim.kv.replaceChildren();
            aim.cells = [];
            aim.sig = '';
            setText(aim.note, '');
        }
        return;
    }
    const kind = target.isOriginal ? t('本体') : t('克隆体 #{n}', {n: (target.sprite?.clones || []).indexOf(target)});
    setText(aim.sub, `${targetLabel(target.isOriginal ? target : target.sprite?.clones?.[0] ?? target).replace(/ #\d+$/, '')} · ${kind}${state.locked ? ` · ${t('已锁定')}` : ''}`);
    const vars: {id: string; name: string}[] = [];
    for (const id in target.variables) {
        const v = target.variables[id];
        if (v.type !== 'broadcast_msg' && vars.length < AUTO_VARS) vars.push({id, name: String(v.name)});
    }
    const sig = `${target.id}|${vars.map(v => v.id).join(',')}`;
    if (sig !== aim.sig) {
        aim.sig = sig;
        aim.kv.replaceChildren();
        aim.cells = [];
        aim.kv.style.setProperty('--cols', '2');
        const add = (label: string, read: Reader): void => {
            el('span', 'f3-k', aim!.kv, label);
            const v = el('span', 'f3-v', aim!.kv);
            aim!.cells.push({v, read});
        };
        add(t('位置'), resolve('prop:@pointed:xy'));
        add(t('造型'), resolve('prop:@pointed:costume'));
        add(t('图层'), resolve('prop:@pointed:layer'));
        add(t('大小'), resolve('prop:@pointed:size'));
        for (const v of vars) {
            const id = v.id;
            add(v.name, c => {
                const own = c.pointed?.variables?.[id];
                return own ? readValue(own.value) : null;
            });
        }
    }
    for (const c of aim.cells) writeReading(c.v, c.read(ctx, {}));
    const th = threadsOf(ctx.rt, target);
    setText(aim.note, [t('{n} 个线程', {n: th.count}), ...th.hats].join(' · '));
};

const drawSpark = (canvas: HTMLCanvasElement, values: number[], colour: string): void => {
    const p = prepareCanvas(canvas);
    if (!p || values.length < 2) return;
    const {ctx, w, h} = p;
    const lo = Math.min(...values);
    const hi = Math.max(...values);
    const span = hi - lo || 1;
    ctx.beginPath();
    values.forEach((v, i) => {
        const x = (i / (HISTORY - 1)) * w + (w - ((values.length - 1) / (HISTORY - 1)) * w);
        const y = h - 1 - ((v - lo) / span) * (h - 2);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
    });
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.3;
    ctx.lineJoin = 'round';
    ctx.stroke();
};

const updateHero = (ctx: Ctx): void => {
    if (!hero) return;
    const s = ctx.s;
    const budget = frameBudgetMs();
    const look = effectiveLook();
    const kind = look.hero === 'frame' ? 'frame' : 'fps';
    if (kind === 'fps') {
        setText(hero.big, s.fps === null ? '–' : String(Math.round(s.fps)));
        setText(hero.unit, 'fps');
        setText(hero.sideMain, fmtMs(s.frame));
        setText(hero.sideUnit, ` / ${fmtMs(budget)} ms`);
    } else {
        setText(hero.big, fmtMs(s.frame));
        setText(hero.unit, 'ms');
        setText(hero.sideMain, s.fps === null ? '–' : String(Math.round(s.fps)));
        setText(hero.sideUnit, ' fps');
    }
    setText(hero.max, fmtMs(s.frameMax));
    setTone(hero.max, s.frameMax > budget * 2 ? 'bad' : s.frameMax > budget ? 'warn' : '');
    setTone(hero.big, kind === 'fps' ? (s.fps !== null && s.fps < 24 ? 'bad' : '') : (s.frame > budget ? 'warn' : ''));
    const paused = !ctx.rt.isPaused?.();
    if (hero.paused.hidden !== paused) hero.paused.hidden = paused;
    const v = kind === 'fps' ? s.fps : s.frame;
    if (v !== null) {
        hero.history.push(v);
        if (hero.history.length > HISTORY) hero.history.shift();
    }
    drawSpark(hero.spark, hero.history, palette.accent);
    // 三段耗时条：满格是 1.5 倍预算，预算那条线落在三分之二处
    const full = budget * 1.5;
    let left = 0;
    [s.script, s.draw, s.other].forEach((ms, i) => {
        const w = Math.max(0, Math.min(100 - left, (ms / full) * 100));
        hero!.seg[i].style.width = `${w.toFixed(1)}%`;
        left += w;
    });
    [s.script, s.draw, s.other].forEach((ms, i) => setText(hero!.legend[i], fmtMs(ms)));
    setText(hero.slow, String(s.slow));
    setTone(hero.slow, s.slow > 0 ? 'warn' : '');
};

const TONES = {ok: '#5ee0a8', warn: '#ffc65c', bad: '#ff7b72'};

const drawFrameChart = (): void => {
    if (!frameChart) return;
    const p = prepareCanvas(frameChart.canvas);
    const s = summarize();
    setText(frameChart.chips[0], fmtMs(s.frameMin));
    setText(frameChart.chips[1], fmtMs(s.frame));
    setText(frameChart.chips[2], fmtMs(s.frameMax));
    const budget = frameBudgetMs();
    setTone(frameChart.chips[2], s.frameMax > budget * 2 ? 'bad' : s.frameMax > budget ? 'warn' : '');
    if (!p) return;
    const {ctx, w, h} = p;
    const bar = Math.max(2, w / 80);
    const gap = Math.max(1, bar * 0.5);
    const n = Math.floor(w / (bar + gap));
    const shown = samples.slice(-n);
    const top = budget * 2.2;
    const yOf = (ms: number): number => h - (Math.min(ms, top) / top) * h;
    const x0 = w - (shown.length * (bar + gap));
    // 同色的柱子拼成一条路径一次填：逐根 roundRect 再 fill，八十根柱子一次要好几毫秒
    const paths = {ok: new Path2D(), warn: new Path2D(), bad: new Path2D()};
    shown.forEach((smp, i) => {
        const x = x0 + i * (bar + gap);
        const y = Math.max(0, yOf(smp.total));
        const key = smp.total > budget * 1.5 ? 'bad' : smp.total > budget ? 'warn' : 'ok';
        const path = paths[key] as Any;
        if (path.roundRect) path.roundRect(x, y, bar, h - y, [Math.min(bar / 2, 1.5), Math.min(bar / 2, 1.5), 0, 0]);
        else path.rect(x, y, bar, h - y);
    });
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = TONES.ok;
    ctx.fill(paths.ok);
    ctx.globalAlpha = 1;
    ctx.fillStyle = TONES.warn;
    ctx.fill(paths.warn);
    ctx.fillStyle = TONES.bad;
    ctx.fill(paths.bad);
    ctx.globalAlpha = 1;
    // 预算虚线
    const ly = Math.round(yOf(budget)) + 0.5;
    ctx.strokeStyle = 'rgb(255 255 255 / 40%)';
    ctx.setLineDash([2, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, ly);
    ctx.lineTo(w, ly);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgb(232 236 244 / 55%)';
    ctx.font = `${Math.max(8, h / 6)}px ${palette.mono}`;
    ctx.textAlign = 'right';
    ctx.fillText(fmtMs(budget), w - 2, Math.max(8, ly - 3));
};

const SERIES_COLOURS = ['#ffc65c', '#62d0ff', '#b9a2ff'];

const drawCurve = (ctx0: Ctx): void => {
    if (!curve) return;
    const p = prepareCanvas(curve.canvas);
    const lists: number[][] = curve.series.map((s, i) => {
        let values: number[];
        if (s.step) {
            values = samples.slice(-160).map(s.step);
        } else {
            const r = s.read(ctx0, {});
            const n = r?.num ?? (r ? Number(r.text) : NaN);
            s.values.push(Number.isFinite(n) ? Number(n) : null);
            if (s.values.length > HISTORY) s.values.shift();
            values = s.values.filter((v): v is number => v !== null);
        }
        const last = values.length ? values[values.length - 1] : null;
        setText(curve!.chips[i], last === null ? '–' : (Number.isInteger(last) ? String(last) : last.toFixed(1)));
        return values;
    });
    if (!p) return;
    const {ctx, w, h} = p;
    const all = lists.flat();
    if (!all.length) return;
    const hi = Math.max(...all, 1);
    const yOf = (v: number): number => h - 2 - (v / (hi * 1.1)) * (h - 4);
    lists.forEach((values, si) => {
        if (values.length < 2) return;
        const colour = SERIES_COLOURS[si];
        ctx.beginPath();
        values.forEach((v, i) => {
            const x = (i / (values.length - 1)) * w;
            if (i) ctx.lineTo(x, yOf(v));
            else ctx.moveTo(x, yOf(v));
        });
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1.5;
        ctx.lineJoin = 'round';
        if (si > 0) ctx.setLineDash([3, 2]);
        ctx.stroke();
        ctx.setLineDash([]);
        if (si === 0) {
            ctx.lineTo(w, h);
            ctx.lineTo(0, h);
            ctx.closePath();
            const g = ctx.createLinearGradient(0, 0, 0, h);
            g.addColorStop(0, 'rgb(255 198 92 / 28%)');
            g.addColorStop(1, 'rgb(255 198 92 / 0%)');
            ctx.fillStyle = g;
            ctx.fill();
        }
    });
};

const drawRing = (ctx0: Ctx): void => {
    if (!ring) return;
    const s = ctx0.s;
    const parts = [s.script, s.draw, s.other];
    const sum = parts.reduce((a, b) => a + b, 0);
    parts.forEach((v, i) => {
        const pct = sum > 0 ? Math.round((v / sum) * 100) : 0;
        setText(ring!.rows[i], `${pct}%`);
        const bar = ring!.rows[i].nextElementSibling?.firstElementChild as HTMLElement | null;
        if (bar) bar.style.width = `${pct}%`;
    });
    ring.center.replaceChildren();
    el('b', '', ring.center, fmtMs(s.frame));
    el('span', '', ring.center, t('ms 每步'));
    const p = prepareCanvas(ring.canvas);
    if (!p) return;
    const {ctx, w, h} = p;
    const r = Math.min(w, h) / 2;
    const lw = r * 0.24;
    const rr = r - lw / 2;
    ctx.lineWidth = lw;
    ctx.strokeStyle = 'rgb(255 255 255 / 8%)';
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, rr, 0, Math.PI * 2);
    ctx.stroke();
    if (sum <= 0) return;
    const colours = [palette.script, palette.draw, 'rgb(255 255 255 / 35%)'];
    let a = -Math.PI / 2;
    parts.forEach((v, i) => {
        if (v <= 0) return;
        const da = (v / sum) * Math.PI * 2;
        ctx.strokeStyle = colours[i];
        ctx.beginPath();
        ctx.arc(w / 2, h / 2, rr, a, a + da);
        ctx.stroke();
        a += da;
    });
};

/* ---- 尺寸与收起 ----------------------------------------------------------- */

let lastSize = '';

/** 字号跟舞台走：舞台越宽字越大，有上下限；再乘外观里的字号倍数。 */
const applyLook = (): void => {
    if (!root || !stack) return;
    const look = effectiveLook();
    const theme = readTheme();
    const {w, h} = sizeOf(stack);
    const fs = Math.max(10, Math.min(15, w / 104, h / 40)) * look.size;
    const vars = lookVars(look, theme, fs);
    palette = {accent: vars['--f3-accent'], mono: theme.mono ? `${theme.mono}, monospace` : 'Consolas, monospace', script: '#5b9cf5', draw: '#b9a2ff'};
    for (const [k, v] of Object.entries(vars)) {
        if (root.style.getPropertyValue(k) !== v) root.style.setProperty(k, v);
    }
    // 两栏放不下就只留一栏；一栏都放不下只留大号读数
    const colEm = look.colWidth === 'narrow' ? 22 : look.colWidth === 'wide' ? 34 : 28.7;
    const col = colEm * fs;
    const margin = (look.margin / 11.5) * fs;
    const next = w >= (col * 2) + (margin * 3) ? 0 : w >= col * 0.85 && h >= 180 ? 1 : 2;
    if (next !== compact) {
        compact = next;
    }
};

/** 竖着放不下的节从下往上藏，提示「展开舞台查看全部」。 */
const fitHeight = (): void => {
    if (!root || !stack || !colEls || state.edit || state.dropping) return;
    const {h} = sizeOf(stack);
    const bottom = root.querySelector('.f3-bot') as HTMLElement | null;
    const reserve = bottom && !bottom.hidden ? bottom.offsetHeight + 20 : 12;
    let dropped = false;
    for (const col of Object.values(colEls)) {
        const blocks = Array.from(col.children) as HTMLElement[];
        blocks.forEach(b => b.classList.remove('is-cut'));
        for (let i = blocks.length - 1; i > 0 && col.offsetTop + col.offsetHeight > h - reserve; i--) {
            if (blocks[i].hidden || blocks[i].classList.contains('is-hero')) continue;
            blocks[i].classList.add('is-cut');
            dropped = true;
        }
    }
    if (moreEl) moreEl.hidden = compact === 0 && !dropped;
};

/* ---- 指向 ----------------------------------------------------------------- */

const pickAt = (): void => {
    const rt: Any = engine.vm.runtime;
    const renderer = rt.renderer;
    const canvas = renderer?.canvas as HTMLCanvasElement | undefined;
    if (!renderer || !canvas || !pointer) {
        pointed = state.locked ?? null;
        return;
    }
    const r = canvas.getBoundingClientRect();
    const x = pointer.x - r.left;
    const y = pointer.y - r.top;
    if (x < 0 || y < 0 || x > r.width || y > r.height) {
        pointed = state.locked ?? null;
        return;
    }
    const native: number[] = renderer.getNativeSize?.() ?? [rt.stageWidth || 480, rt.stageHeight || 360];
    if (!isPlainView(viewOfDrawable(renderer, null, native), native)) {
        let hit: Any = null;
        try {
            hit = pickThroughView(rt, renderer, x / r.width, y / r.height, native);
        } catch {
            hit = null;
        }
        pointed = state.locked ?? hit;
        return;
    }
    let id: Any = -1;
    try {
        id = renderer.pick(x, y);
    } catch {
        id = -1;
    }
    const target = typeof id === 'number' && id >= 0 ? rt.getTargetByDrawableId(id) : null;
    const hit = target && !target.isStage ? target : null;
    pointed = state.locked ?? hit;
};

/**
 * 开着相机时指针下最上面那个角色。渲染器的 pick 把画布上的点直接按舞台坐标换算、不看投影矩阵，
 * 相机一挪就点中「原坐标落在那儿」、画面上却在别处的角色，取景框跟着跑到别处。这里每个角色按
 * 它自己的那张投影（固定在屏幕上的角色是另一张）把指针换回舞台坐标，再问那一点的像素。
 */
const pickThroughView = (rt: Any, renderer: Any, u: number, v: number, native: number[]): Any => {
    const list: number[] = renderer._drawList || [];
    const all = renderer._allDrawables || [];
    const pos = new Float32Array(3);
    const tilemap = renderer.tilemap;
    // 和渲染器的 pick 一样：地图层答「看得见的像素」，不答实心不实心
    if (tilemap) tilemap.picking = true;
    try {
        for (let i = list.length - 1; i >= 0; i--) {
            const id = list[i];
            const d = all[id];
            if (!d || !d.getVisible?.() || d.getUniforms?.().u_ghost === 0) continue;
            const target = rt.getTargetByDrawableId(id);
            if (!target || target.isStage) continue;
            const p = fromView(viewOfDrawable(renderer, d, native), u, v);
            if (!p) continue;
            const b = d.getFastBounds();
            if (p[0] < b.left || p[0] > b.right || p[1] < b.bottom || p[1] > b.top) continue;
            d.updateCPURenderAttributes();
            pos[0] = p[0];
            pos[1] = p[1];
            if (d.isTouching(pos)) return target;
        }
    } finally {
        if (tilemap) tilemap.picking = false;
    }
    return null;
};

/** 锁定当前指着的（F3 + L）；已锁定就解锁。 */
export const toggleLock = (): boolean => {
    if (state.locked) {
        setState({locked: null});
        return false;
    }
    if (!pointed) return false;
    setState({locked: pointed});
    return true;
};

/** 给复制文本、编辑界面用：此刻指着谁。 */
export const pointedTarget = (): Any => pointed;

/**
 * 角色的包围盒（舞台坐标）画到叠加层上的哪一块。相机扩展（G-相机等）换的是渲染器的投影矩阵，
 * 固定在屏幕上的角色另有 `customizedProjection`：照渲染器画这个角色时用的那张矩阵换算，框才跟着画面走。
 * 矩阵可能带旋转，四个角都换过去再取外框。
 */
const boundsToStack = (b: Any, drawable: Any, renderer: Any, native: number[], w: number, h: number): [number, number, number, number] => {
    const view = viewOfDrawable(renderer, drawable, native);
    let x1 = Infinity;
    let y1 = Infinity;
    let x2 = -Infinity;
    let y2 = -Infinity;
    for (const [x, y] of [[b.left, b.top], [b.right, b.top], [b.left, b.bottom], [b.right, b.bottom]]) {
        const [u, v] = toView(view, x, y);
        const sx = u * w;
        const sy = v * h;
        if (sx < x1) x1 = sx;
        if (sx > x2) x2 = sx;
        if (sy < y1) y1 = sy;
        if (sy > y2) y2 = sy;
    }
    return [x1, y1, x2, y2];
};

const drawFx = (): void => {
    if (!root || !stack || !fx) return;
    const rt: Any = engine.vm.runtime;
    const renderer = rt.renderer;
    const {w, h} = sizeOf(stack);
    const native: number[] = renderer?.getNativeSize?.() ?? [rt.stageWidth || 480, rt.stageHeight || 360];
    // 指向的取景框
    if (aimBox && aimLabel) {
        const target = pointed && pointed.drawableID !== undefined && rt.targets.includes(pointed) ? pointed : null;
        if (pointed && !target) {
            pointed = null;
            if (state.locked) setState({locked: null});
        }
        let b: Any = null;
        try {
            b = target && target.visible !== false ? renderer.getBounds(target.drawableID) : null;
        } catch {
            b = null;
        }
        if (b && Number.isFinite(b.left)) {
            const [x1, y1, x2, y2] = boundsToStack(b, renderer?._allDrawables?.[target.drawableID], renderer, native, w, h);
            const pad = 4;
            aimBox.style.left = `${Math.round(x1 - pad)}px`;
            aimBox.style.top = `${Math.round(y1 - pad)}px`;
            aimBox.style.width = `${Math.max(10, Math.round(x2 - x1 + pad * 2))}px`;
            aimBox.style.height = `${Math.max(10, Math.round(y2 - y1 + pad * 2))}px`;
            setText(aimLabel, targetLabel(target));
            aimBox.hidden = false;
            aimBox.classList.toggle('is-locked', !!state.locked);
        } else if (!aimBox.hidden) {
            aimBox.hidden = true;
        }
    }
    if (!state.boxes && !state.cloneIds && !state.grid) {
        if (fx.width) {
            fx.width = 0;
            fx.height = 0;
        }
        return;
    }
    const p = prepareCanvas(fx);
    if (!p) return;
    const {ctx} = p;
    const kx = w / native[0];
    const ky = h / native[1];
    if (state.grid) {
        const step = native[0] >= 960 ? 100 : 50;
        ctx.lineWidth = 1;
        ctx.font = `10px ${palette.mono}`;
        ctx.fillStyle = 'rgb(255 255 255 / 70%)';
        for (let x = 0; x <= native[0] / 2; x += step) {
            for (const sx of x === 0 ? [0] : [x, -x]) {
                const px = Math.round((sx + native[0] / 2) * kx) + 0.5;
                ctx.strokeStyle = sx === 0 ? 'rgb(255 255 255 / 55%)' : 'rgb(255 255 255 / 16%)';
                ctx.beginPath();
                ctx.moveTo(px, 0);
                ctx.lineTo(px, h);
                ctx.stroke();
                if (sx !== 0) ctx.fillText(String(sx), px + 2, h / 2 - 3);
            }
        }
        for (let y = 0; y <= native[1] / 2; y += step) {
            for (const sy of y === 0 ? [0] : [y, -y]) {
                const py = Math.round((native[1] / 2 - sy) * ky) + 0.5;
                ctx.strokeStyle = sy === 0 ? 'rgb(255 255 255 / 55%)' : 'rgb(255 255 255 / 16%)';
                ctx.beginPath();
                ctx.moveTo(0, py);
                ctx.lineTo(w, py);
                ctx.stroke();
                if (sy !== 0) ctx.fillText(String(sy), w / 2 + 3, py - 2);
            }
        }
        ctx.fillText('0, 0', w / 2 + 3, h / 2 - 3);
    }
    if (state.boxes || state.cloneIds) {
        const all = renderer?._allDrawables || [];
        ctx.lineWidth = 1;
        ctx.font = `10px ${palette.mono}`;
        ctx.textAlign = 'center';
        let n = 0;
        for (const tg of rt.targets) {
            if (tg.isStage || !tg.visible || n++ > 3000) continue;
            const d = all[tg.drawableID];
            if (!d) continue;
            let b: Any;
            try {
                b = d.getFastBounds();
            } catch {
                continue;
            }
            const [x1, y1, x2, y2] = boundsToStack(b, d, renderer, native, w, h);
            if (state.boxes) {
                ctx.strokeStyle = tg.isOriginal ? 'rgb(255 255 255 / 85%)' : 'rgb(255 198 92 / 75%)';
                ctx.strokeRect(Math.round(x1) + 0.5, Math.round(y1) + 0.5, Math.round(x2 - x1), Math.round(y2 - y1));
            }
            if (state.cloneIds && !tg.isOriginal) {
                const label = `#${(tg.sprite?.clones || []).indexOf(tg)}`;
                const cx = (x1 + x2) / 2;
                const cy = Math.max(10, y1 - 2);
                ctx.fillStyle = 'rgb(0 0 0 / 65%)';
                const tw = ctx.measureText(label).width + 4;
                ctx.fillRect(cx - tw / 2, cy - 9, tw, 11);
                ctx.fillStyle = '#ffd75e';
                ctx.fillText(label, cx, cy);
            }
        }
        ctx.textAlign = 'start';
    }
};

/* ---- 循环 ----------------------------------------------------------------- */

let costWindow: {t: number; ms: number}[] = [];

const noteCost = (ms: number): void => {
    const now = performance.now();
    costWindow.push({t: now, ms});
    while (costWindow.length && costWindow[0].t < now - 1000) costWindow.shift();
    const total = costWindow.reduce((a, b) => a + b.ms, 0);
    const fps = summarize().fps || 0;
    // 摊到每帧：开着叠加层，作品每一帧大约多花这么多主线程时间
    selfCost.ms = fps > 0 ? total / fps : total;
};

const tick = (): void => {
    const t0 = performance.now();
    const where = findStack();
    if (!where) {
        detach();
        return;
    }
    if (!root || stack !== where || root.parentElement !== where) {
        attach(where);
    }
    pullMeter();
    applyLook();
    const sz = sizeOf(stack);
    const size = `${sz.w}x${sz.h}`;
    if (builtFor !== signature()) {
        build();
        lastSize = '';
    }
    root?.classList.toggle('is-dropping', state.dropping);
    const ctx = makeCtx();
    ctx.pointed = pointed;
    for (const cell of pairs) {
        updatePair(cell, ctx);
    }
    for (const cell of titles) {
        updateTitle(cell, ctx);
    }
    updateHero(ctx);
    updateAim(ctx);
    drawFrameChart();
    drawCurve(ctx);
    drawRing(ctx);
    if (size !== lastSize) {
        lastSize = size;
        fitHeight();
    }
    noteCost(performance.now() - t0);
};

const frame = (): void => {
    raf = 0;
    if (!root) return;
    const t0 = performance.now();
    if (pointerDirty && t0 - lastPick > 80) {
        pointerDirty = false;
        lastPick = t0;
        pickAt();
    }
    drawFx();
    noteCost(performance.now() - t0);
    if (needFrame()) schedule();
};

/** 这一帧之后还要不要接着逐帧画：有指着的、开着碰撞框 / 编号 / 网格、鼠标刚动过。都没有就停。 */
const needFrame = (): boolean =>
    pointerDirty || !!pointed || state.boxes || state.cloneIds || state.grid || !!(aimBox && !aimBox.hidden) || !!(fx && fx.width);

const schedule = (): void => {
    if (raf || !root) return;
    const win = root.ownerDocument.defaultView ?? window;
    raf = win.requestAnimationFrame(frame);
};

/* ---- 指针、编辑模式的交互 -------------------------------------------------- */

const onPointerMove = (e: PointerEvent): void => {
    pointer = {x: e.clientX, y: e.clientY};
    pointerDirty = true;
    schedule();
};

const onPointerLeave = (): void => {
    pointer = null;
    pointerDirty = true;
    schedule();
};

let docListening: Document | null = null;

const listenDoc = (doc: Document | null): void => {
    if (docListening === doc) return;
    if (docListening) {
        docListening.removeEventListener('pointermove', onPointerMove, true);
        docListening.documentElement.removeEventListener('pointerleave', onPointerLeave);
    }
    docListening = doc;
    if (doc) {
        doc.addEventListener('pointermove', onPointerMove, true);
        doc.documentElement.addEventListener('pointerleave', onPointerLeave);
    }
};

const hideMenu = (): void => {
    menuEl?.remove();
    menuEl = null;
    // 叠加层换过文档（画中画进出）时旧菜单不在 menuEl 上，按类名一起收掉
    for (const doc of new Set([document, root?.ownerDocument ?? document])) {
        doc.querySelectorAll('.f3-menu').forEach(m => m.remove());
    }
};

const showMenu = (x: number, y: number, items: {label: string; run: () => void}[]): void => {
    hideMenu();
    if (!root) return;
    const doc = root.ownerDocument;
    const menu = doc.createElement('div');
    menu.className = 'f3-menu';
    for (const item of items) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = item.label;
        b.addEventListener('click', () => {
            hideMenu();
            item.run();
        });
        menu.appendChild(b);
    }
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    doc.body.appendChild(menu);
    const off = (ev: Event): void => {
        if (!menu.contains(ev.target as Node)) {
            hideMenu();
            doc.removeEventListener('pointerdown', off, true);
        }
    };
    doc.addEventListener('pointerdown', off, true);
};

/* ---- 落点：拖行、从数据源面板拖进来都用这一套 ---------------------------------- */

let dropLine: HTMLElement | null = null;

/** 编辑模式里右边那块「数据源」面板占了舞台多宽（EditUI 写在根上的 --f3-dock）。 */
const dockPx = (): number => parseFloat(root?.style.getPropertyValue('--f3-dock') || '0') || 0;

export const hideDrop = (): void => {
    dropLine?.remove();
    dropLine = null;
};

/**
 * 指针在 (x, y) 时，松手会落在哪：哪一栏、哪一行前面（null 是那一栏末尾）。顺带画插入线。
 * 指针不在叠加层上（或在数据源面板上）给 null。skip 里的行（正在拖的那几行）不算落点。
 */
export const dropAt = (x: number, y: number, skip: Set<string> = new Set()): {side: Side; before: string | null} | null => {
    if (!root || !colEls) return null;
    const rr = root.getBoundingClientRect();
    const inside = x >= rr.left && x <= rr.right - dockPx() && y >= rr.top && y <= rr.bottom;
    // 落点只认两栏（各自那一块，左右多让一点）：栏中间的空地、舞台外都不能放
    const pad = state.edit ? 16 : 0;
    let side: Side | null = null;
    for (const s of ['l', 'r'] as Side[]) {
        const c = colEls[s].getBoundingClientRect();
        if (inside && x >= c.left - pad && x <= c.right + pad) side = s;
    }
    root.classList.toggle('is-nodrop', inside && !side);
    for (const s of ['l', 'r'] as Side[]) colEls[s].classList.toggle('is-target', s === side);
    if (!side) {
        hideDrop();
        return null;
    }
    const rows = (Array.from(colEls[side].querySelectorAll('[data-row]')) as HTMLElement[])
        .filter(r => !skip.has(r.dataset.row as string));
    let before: HTMLElement | null = null;
    for (const r of rows) {
        const b = r.getBoundingClientRect();
        if (y < b.top + b.height / 2) {
            before = r;
            break;
        }
    }
    const anchor = before ?? rows[rows.length - 1] ?? null;
    if (!dropLine) {
        dropLine = root.ownerDocument.createElement('div');
        dropLine.className = 'f3-drop';
        root.appendChild(dropLine);
    }
    const box = anchor ? anchor.getBoundingClientRect() : colEls[side].getBoundingClientRect();
    dropLine.style.left = `${box.left - rr.left}px`;
    dropLine.style.width = `${Math.max(40, box.width)}px`;
    dropLine.style.top = `${(anchor ? (before ? box.top : box.bottom) : box.top) - rr.top - 1}px`;
    return {side, before: before?.dataset.row ?? null};
};

/** 拖动结束：落点线、栏的高亮、禁止光标一起收掉。 */
export const endDrop = (): void => {
    hideDrop();
    root?.classList.remove('is-nodrop');
    if (colEls) for (const c of Object.values(colEls)) c.classList.remove('is-target');
};

/** 落在哪写成一句话：「右栏 · 系统 之后」。 */
export const describeDrop = (at: {side: Side; before: string | null}): string => {
    const rows = currentPage().rows.filter(r => r.side === at.side);
    const i = at.before ? rows.findIndex(r => r.id === at.before) : rows.length;
    const prev = i > 0 ? rows[i - 1] : null;
    const side = at.side === 'l' ? t('左栏') : t('右栏');
    if (!prev) return t('{side} · 最上面', {side});
    const name = prev.kind === 'title' ? tr(prev.text) : prev.kind === 'hero' ? t('大号读数') : prev.kind === 'aim' ? t('指向') :
        (parseTemplate(prev.text, prev.refs)[0]?.label ? tr(parseTemplate(prev.text, prev.refs)[0].label) : t('上一行'));
    return t('{side} · {name} 之后', {side, name});
};

/** 拖行：选中了几行、拖的是其中一行，就几行一起走。 */
const startRowDrag = (e: PointerEvent, rowId: string): void => {
    if (!root) return;
    e.preventDefault();
    e.stopPropagation();
    const doc = root.ownerDocument;
    const ids = isSel(rowId) ? state.sel.slice() : [rowId];
    const nodes = ids.map(id => root!.querySelector(`[data-row="${id}"]`) as HTMLElement | null).filter(Boolean) as HTMLElement[];
    const skip = new Set(ids);
    let target: {before: string | null; side: Side} | null = null;
    let started = false;
    const move = (ev: PointerEvent): void => {
        if (!started && Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 4) return;
        if (!started) setState({dropping: true});
        started = true;
        for (const n of nodes) n.classList.add('is-drag');
        target = dropAt(ev.clientX, ev.clientY, skip);
    };
    const up = (): void => {
        doc.removeEventListener('pointermove', move, true);
        doc.removeEventListener('pointerup', up, true);
        endDrop();
        setState({dropping: false});
        for (const n of nodes) n.classList.remove('is-drag');
        if (started && target) moveRows(ids, target.before, target.side);
    };
    doc.addEventListener('pointermove', move, true);
    doc.addEventListener('pointerup', up, true);
};

/** 点选：单击选一行，Shift / Ctrl 加选或取消。 */
const selectRow = (id: string | null, add: boolean): void => {
    if (!id) {
        setState({sel: [], selected: null});
        return;
    }
    if (add) {
        const sel = isSel(id) ? state.sel.filter(x => x !== id) : [...state.sel, id];
        setState({sel, selected: sel[sel.length - 1] ?? null, rowClick: state.rowClick + 1});
    } else {
        setState({sel: [id], selected: id, rowClick: state.rowClick + 1});
    }
};

const onRootPointerDown = (e: PointerEvent): void => {
    if (!state.edit || e.button !== 0) return;
    const target = e.target as HTMLElement;
    const del = target.closest('[data-del]') as HTMLElement | null;
    if (del) {
        e.stopPropagation();
        const id = del.dataset.del as string;
        removeRows([id]);
        setState({sel: state.sel.filter(x => x !== id), selected: state.selected === id ? null : state.selected});
        return;
    }
    const handle = target.closest('[data-drag]') as HTMLElement | null;
    if (handle) {
        startRowDrag(e, handle.dataset.drag as string);
        return;
    }
    const row = target.closest('[data-row]') as HTMLElement | null;
    selectRow(row ? row.dataset.row as string : null, e.shiftKey || e.ctrlKey || e.metaKey);
};

const onRootContext = (e: MouseEvent): void => {
    if (!state.edit) return;
    e.preventDefault();
    e.stopPropagation();
    const row = (e.target as HTMLElement).closest('[data-row]') as HTMLElement | null;
    if (!row) return;
    const id = row.dataset.row as string;
    if (!isSel(id)) selectRow(id, false);
    const ids = state.sel.slice();
    const data = currentPage().rows.find(r => r.id === id);
    const items = [{label: ids.length > 1 ? t('删除选中的 {n} 行', {n: ids.length}) : t('删除这一行'), run: () => {
        removeRows(ids);
        setState({sel: [], selected: null});
    }}];
    // 变量、列表、计时器这类行：去数据面板里看它（只在编辑模式的菜单里给，平时叠加层是穿透的）
    if (data && sourceOfRow(data)) {
        items.unshift({label: t('在数据面板中查看'), run: () => {
            showRowInDataPanel(data);
        }});
    }
    showMenu(e.clientX, e.clientY, items);
};

/** 叠加层不接指针时，右键落在某一节上也要能叫出「编辑」：在舞台那层听，按位置认。 */
const onStackContext = (e: MouseEvent): void => {
    if (state.edit || !root) return;
    const blocks = Array.from(root.querySelectorAll('.f3-blk, .f3-bot')) as HTMLElement[];
    const hit = blocks.some(b => {
        if (b.hidden || b.offsetParent === null) return false;
        const r = b.getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    if (!hit) return;
    e.preventDefault();
    e.stopPropagation();
    showMenu(e.clientX, e.clientY, [
        {label: t('编辑调试信息'), run: () => setState({edit: true, panel: null})},
        {label: t('外观'), run: () => setState({edit: true, panel: 'look'})}
    ]);
};

/* ---- 生命周期 ------------------------------------------------------------- */

const attach = (where: HTMLElement): void => {
    detachNode();
    stack = where;
    root = where.ownerDocument.createElement('div');
    root.className = 'f3';
    root.addEventListener('pointerdown', onRootPointerDown);
    root.addEventListener('contextmenu', onRootContext);
    where.addEventListener('contextmenu', onStackContext, true);
    where.appendChild(root);
    watchSize(where);
    builtFor = '';
    listenDoc(where.ownerDocument);
    schedule();
};

const detachNode = (): void => {
    hideMenu();
    sizer?.disconnect();
    sizer = null;
    if (stack) stack.removeEventListener('contextmenu', onStackContext, true);
    if (root) {
        root.remove();
        root = null;
    }
    if (raf) {
        try {
            (stack?.ownerDocument.defaultView ?? window).cancelAnimationFrame(raf);
        } catch {
            // 窗口已经关了
        }
        raf = 0;
    }
    stack = null;
    colEls = null;
    listenDoc(null);
};

const detach = (): void => {
    detachNode();
};

let toastTimer = 0;

/** 在叠加层中间说一句（已复制、已锁定…），一秒半后消失。 */
export const flash = (text: string): void => {
    if (!toastEl) return;
    toastEl.textContent = text;
    toastEl.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
        if (toastEl) toastEl.hidden = true;
    }, 1500);
};

/** 底部一行淡淡的提示，几秒后自己消失（第一次按 F3 时说一声 F3 + Q）。叠加层重建时照样留着。 */
let tipText = '';
let tipUntil = 0;
let tipTimer = 0;
const renderTip = (): void => {
    if (!root || !tipText) return;
    let node = root.querySelector('.f3-tip') as HTMLElement | null;
    if (!node) node = el('div', 'f3-tip', root);
    node.textContent = tipText;
    node.classList.toggle('is-out', performance.now() > tipUntil);
};
export const tip = (text: string, ms = 4500): void => {
    tipText = text;
    tipUntil = performance.now() + ms;
    renderTip();
    window.clearTimeout(tipTimer);
    tipTimer = window.setTimeout(renderTip, ms + 20);
};

export const overlayRoot = (): HTMLDivElement | null => root;

/** 布局、外观、状态一变就马上重画一遍，不等下一次取数。 */
const kick = (): void => {
    if (timer) {
        tick();
        schedule();
    }
};

export const startOverlay = (): void => {
    if (timer) return;
    startMeter();
    costWindow = [];
    timer = window.setInterval(tick, TICK_MS);
    offs = [onLayout(kick), onLook(kick), onThemeApplied(kick), onState(kick), onKeymapChanged(() => {
        keymapRev++;
        kick();
    })];
    tick();
};

export const stopOverlay = (): void => {
    if (!timer) return;
    window.clearInterval(timer);
    timer = 0;
    for (const off of offs) off();
    offs = [];
    stopMeter();
    stopPressure();
    detach();
    pointed = null;
    pointer = null;
    selfCost.ms = 0;
};

/** 一页里所有行用到的引用（复制文本、测试用）。 */
export const refsOfPage = (): string[] => currentPage().rows.flatMap(r => refsIn(r.text, r.refs));
