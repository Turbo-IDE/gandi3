/**
 * 表达式行：任何带返回值的积木（报告积木、布尔积木、有返回值的自制积木）拖进 F3，按一定频率求值显示。
 *
 * 怎么求值：照 VM 监视器的路子（runtime.monitorBlocks + 一条线程），但**不进作品**：
 * - 积木存在这一行自己身上（`row.expr.blocks`，VM 的积木对象，连输入里填好的参数一起），随布局存，
 *   不写进任何角色的 blocks —— 不进存档、不出现在工作区；
 * - 每一行一个私有的 Blocks 容器（不走 createBlock：那会发 PROJECT_CHANGED，作品会被标成「改过」）；
 * - 每次求值新建一条线程，同步走一遍 `sequencer.stepThread`，**不放进 runtime.threads**：作品停着也能算，
 *   不会留下悬挂的线程，也不会被当成作品在跑；
 * - 一帧之内没走完（会让出的积木：异步扩展报告器这类）就算超时，这一行显示「—」，线程直接丢掉；
 * - 求值时把断点暂时摘掉（自制积木里有断点也不能把作品停住），并放在目标角色所在场景的上下文里跑；
 * - 单次求值超过 50 毫秒就停掉这一行（写「耗时过长，已停止求值」），免得一块慢积木拖住作品。
 *
 * 只在叠加层开着、这一行在当前页上时才算（读数据走 sources 的 `expr:<id>`）。
 */
import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import {currentPage, type Row} from './layout';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface RowExpr {
    id: string;
    /** VM 的积木对象（拖动结束时 VM 给的那一份，连影子积木） */
    blocks: Any[];
    /** 顶上那块的 id */
    top: string;
    /** 积木的文字，行标签和设置里显示 */
    label: string;
    /** 对谁求值：角色名、'@stage'、'@editing'、'@pointed' */
    target: string;
    /** 六边形的布尔积木：结果写「是 / 否」 */
    bool?: boolean;
    /** 每秒几次，默认 4 */
    rate?: 1 | 2 | 4;
    /** 只在作品暂停时求值（自制积木、扩展积木可能有副作用） */
    pausedOnly?: boolean;
    /** 拖进来时判断出可能有副作用 */
    effect?: boolean;
}

const CORE = /^(motion|looks|sound|event|control|sensing|operator|data|argument)_/;

/** 这块积木求值时可能改东西（自制积木、扩展积木）。 */
export const mayHaveEffects = (blocks: Any[]): boolean =>
    blocks.some(b => b && !b.shadow && (b.opcode === 'procedures_call' || b.opcode === 'procedures_call_with_return' || !CORE.test(String(b.opcode))));

interface Cache {
    at: number;
    value: Any;
    state: 'ok' | 'timeout' | 'error' | 'slow' | 'none' | 'waiting';
    ms: number;
}

const caches = new Map<string, Cache>();
const containers = new Map<string, {sig: string; blocks: Any}>();
/** 最近一秒里所有表达式行求值花的时间（性能那一行看得到） */
export const exprCost = {ms: 0, count: 0};
const costWindow: {t: number; ms: number}[] = [];

let ThreadClass: Any = null;
const threadClass = (): Any => {
    if (!ThreadClass) {
        try {
            ThreadClass = (engine.vm as Any).exports?.i_will_not_ask_for_help_when_these_break?.().Thread ?? null;
        } catch {
            ThreadClass = null;
        }
    }
    return ThreadClass;
};

const containerOf = (expr: RowExpr): Any => {
    const sig = `${expr.top}:${expr.blocks.length}:${JSON.stringify(expr.blocks).length}`;
    const have = containers.get(expr.id);
    if (have && have.sig === sig) return have.blocks;
    const rt: Any = engine.vm.runtime;
    const Blocks = rt.monitorBlocks?.constructor;
    if (!Blocks) return null;
    const box = new Blocks(rt, true);
    for (const raw of expr.blocks) {
        const b = JSON.parse(JSON.stringify(raw));
        if (b.id === expr.top) {
            b.parent = null;
            b.topLevel = true;
            b.next = null;
        }
        box._blocks[b.id] = b;
    }
    if (box._scripts && !box._scripts.includes(expr.top)) box._scripts.push(expr.top);
    // 自制积木的定义和身体在角色自己的积木里：执行时按积木 id 找，找不到就去求值对象那里找
    box.getBlock = function (this: Any, id: string): Any {
        return this._blocks[id] ?? this._f3Target?.blocks?.getBlock?.(id);
    };
    box.resetCache?.();
    containers.set(expr.id, {sig, blocks: box});
    return box;
};

const targetOf = (expr: RowExpr, pointed: Any): Any => {
    const rt: Any = engine.vm.runtime;
    if (expr.target === '@editing') return engine.vm.editingTarget;
    if (expr.target === '@pointed') return pointed;
    if (expr.target === '@stage') return rt.getTargetForStage?.();
    return rt.getSpriteTargetByName?.(expr.target) ?? null;
};

const STATUS_DONE = 4;

/** 求一次值。返回结果和状态；不会抛。 */
const runOnce = (expr: RowExpr, target: Any): {value: Any; state: Cache['state']} => {
    const rt: Any = engine.vm.runtime;
    const Thread = threadClass();
    const box = containerOf(expr);
    if (!Thread || !box || !box.getBlock(expr.top)) return {value: null, state: 'error'};
    if (box._f3Target !== target || expr.blocks.some(b => String(b.opcode).startsWith('procedures_'))) {
        // 换了求值对象、或者借了角色自己的积木（自制积木可能刚被改过）：执行缓存作废
        box._f3Target = target;
        box.resetCache?.();
    }
    const thread = new Thread(expr.top);
    thread.target = target;
    thread.blockContainer = box;
    thread.initStack(expr.top);
    const seq = rt.sequencer;
    const prevActive = seq.activeThread;
    const dbg = rt.debugger;
    const armed = dbg ? dbg.armed : false;
    if (dbg) dbg.armed = false;
    seq.activeThread = thread;
    try {
        const run = (): void => seq.stepThread(thread);
        const scene = rt.scenes?.sceneOf?.(target);
        if (scene && rt.withSceneContext) rt.withSceneContext(scene, run);
        else run();
    } catch {
        return {value: null, state: 'error'};
    } finally {
        seq.activeThread = prevActive;
        if (dbg) dbg.armed = armed;
        // 线程不在 runtime.threads 里；标成已结束，晚到的 Promise 回来也不会再推它
        thread.isKilled = true;
    }
    if (thread.status !== STATUS_DONE && thread.stack.length > 0) return {value: null, state: 'timeout'};
    return {value: thread.justReported, state: 'ok'};
};

const noteCost = (ms: number): void => {
    const now = performance.now();
    costWindow.push({t: now, ms});
    while (costWindow.length && costWindow[0].t < now - 1000) costWindow.shift();
    exprCost.ms = costWindow.reduce((a, b) => a + b.ms, 0);
    exprCost.count = costWindow.length;
};

/** 这一行此刻的值（按它的频率缓存）。 */
export const evaluate = (expr: RowExpr, pointed: Any): Cache => {
    const rt: Any = engine.vm.runtime;
    const now = performance.now();
    const cache = caches.get(expr.id);
    const rate = expr.rate ?? 4;
    if (cache && (cache.state === 'slow' || now - cache.at < (1000 / rate) - 20)) return cache;
    if (expr.pausedOnly && !rt.isPaused?.()) {
        const next: Cache = {at: now, value: cache?.value ?? null, state: cache && cache.state === 'ok' ? 'ok' : 'waiting', ms: 0};
        caches.set(expr.id, next);
        return next;
    }
    const target = targetOf(expr, pointed);
    if (!target) {
        const next: Cache = {at: now, value: null, state: 'none', ms: 0};
        caches.set(expr.id, next);
        return next;
    }
    const t0 = performance.now();
    const r = runOnce(expr, target);
    const ms = performance.now() - t0;
    noteCost(ms);
    const next: Cache = {at: now, value: r.value, state: ms > 50 ? 'slow' : r.state, ms};
    caches.set(expr.id, next);
    return next;
};

/** 按 id 找这一行的表达式（当前页上的）。 */
export const exprById = (id: string): RowExpr | null => {
    for (const row of currentPage().rows) {
        if (row.expr && row.expr.id === id) return row.expr as RowExpr;
    }
    return null;
};

/** 结果写成一项读数。 */
export const readingOf = (expr: RowExpr, c: Cache): {text: string; unit?: string; tone?: 'str' | 'warn' | ''; num?: number | null} => {
    switch (c.state) {
    case 'timeout': return {text: '—', unit: t('超时'), tone: 'warn'};
    case 'error': return {text: '—', unit: t('出错'), tone: 'warn'};
    case 'slow': return {text: '—', unit: t('耗时过长，已停止求值'), tone: 'warn'};
    case 'none': return {text: '—', unit: t('没有可求值的角色')};
    case 'waiting': return {text: '—', unit: t('暂停时求值')};
    default: break;
    }
    const v = c.value;
    if (expr.bool || typeof v === 'boolean') {
        const yes = v === true || v === 'true';
        return {text: yes ? t('是') : t('否'), num: yes ? 1 : 0};
    }
    if (typeof v === 'number') return {text: String(Number(v.toPrecision(10))), num: v};
    const s = String(v ?? '');
    if (s.trim() !== '' && Number.isFinite(Number(s))) return {text: s, num: Number(s)};
    return {text: s.length > 40 ? `"${s.slice(0, 39)}…"` : `"${s}"`, tone: 'str'};
};

/** 行被删了、作品换了：把用不着的容器和缓存扔掉。 */
export const pruneExprs = (rows: Row[]): void => {
    const live = new Set(rows.filter(r => r.expr).map(r => (r.expr as RowExpr).id));
    for (const id of [...containers.keys()]) if (!live.has(id)) containers.delete(id);
    for (const id of [...caches.keys()]) if (!live.has(id)) caches.delete(id);
};

/** 设置改了（目标、频率）：下一次马上重算。 */
export const invalidateExpr = (id: string): void => {
    caches.delete(id);
};
