/**
 * 每一项「最近在不在变」：面板挂着时每个节拍（100ms）把名单里所有项读一遍，记下上次变化的时刻、
 * 最近 10 秒里看到的变化次数和数字的走势。
 *
 * 只是采样：一帧里改了好几次、或者 100ms 里改了又改回去，这里看到的是一次或零次。所以界面上只说
 * 「上次变化」和走势，不说「每秒写几次」——要精确到哪一块积木写的，看检查器里的改动记录（changelog.ts）。
 *
 * 几百个变量一拍不到 0.1ms；列表只比数组引用、长度和监视器版本号，不逐项比。
 */
import type {Entry, Structure} from '../model';
import {listToken, sensorValue, variableOf, isNumeric, toNumber} from '../source';
import {onTick, TICK_MS} from '../tick';

/** 走势记多少拍：10 秒。 */
export const SERIES_LEN = Math.round(10000 / TICK_MS);
/** 多久以内算「正在变化」。 */
export const LIVE_MS = 3000;

export interface Activity {
    /** 上次看到变化的时刻（performance.now），没变过是 0。 */
    changedAt: number;
    /** 最近 10 秒每一拍有没有变（环形，和 series 同一个下标）。 */
    hits: Uint8Array;
    /** 最近 10 秒每一拍的数值（不是数字记 NaN）。 */
    series: Float64Array;
    /** 下一拍写在哪一格。 */
    head: number;
    /** 记了几拍（不到 SERIES_LEN 时走势只画这么长）。 */
    filled: number;
    /** 上一拍的样子：标量是值本身，列表是一串 token。 */
    last: unknown;
}

const table = new Map<string, Activity>();
let structure: Structure | null = null;
let stop: (() => void) | null = null;
let users = 0;
/** 每拍加一：行组件按它判断要不要重画走势。 */
let beat = 0;

const sample = (e: Entry): {mark: unknown; num: number} => {
    if (e.kind === 'sensor') {
        const v = sensorValue(e.varId as 'timer');
        return {mark: v, num: isNumeric(v) ? toNumber(v) : NaN};
    }
    const variable = variableOf(e);
    if (!variable) {
        return {mark: undefined, num: NaN};
    }
    if (e.kind === 'list') {
        const list = Array.isArray(variable.value) ? variable.value : [];
        return {mark: `${list.length}#${listToken(variable)}`, num: list.length};
    }
    const v = variable.value;
    return {mark: v, num: isNumeric(v) ? toNumber(v) : NaN};
};

const step = (): void => {
    if (!structure) {
        return;
    }
    beat++;
    const now = performance.now();
    for (const [key, e] of structure.byKey) {
        const {mark, num} = sample(e);
        let a = table.get(key);
        if (!a) {
            a = {
                changedAt: 0, hits: new Uint8Array(SERIES_LEN), series: new Float64Array(SERIES_LEN).fill(NaN),
                head: 0, filled: 0, last: mark
            };
            table.set(key, a);
        }
        const changed = a.filled > 0 && !Object.is(mark, a.last);
        if (changed) {
            a.changedAt = now;
        }
        a.last = mark;
        a.hits[a.head] = changed ? 1 : 0;
        a.series[a.head] = num;
        a.head = (a.head + 1) % SERIES_LEN;
        a.filled = Math.min(SERIES_LEN, a.filled + 1);
    }
};

/** 面板挂上时调；返回的函数在卸下时调。名单变了再调 `trackStructure`。 */
export const startActivity = (s: Structure): (() => void) => {
    structure = s;
    users++;
    if (!stop) {
        stop = onTick(step);
        step();
    }
    return () => {
        users--;
        if (users === 0) {
            stop?.();
            stop = null;
            table.clear();
        }
    };
};

export const trackStructure = (s: Structure): void => {
    structure = s;
    for (const key of [...table.keys()]) {
        if (!s.byKey.has(key)) {
            table.delete(key);
        }
    }
};

export const activityOf = (key: string): Activity | undefined => table.get(key);

export const activityBeat = (): number => beat;

export const isLive = (key: string, now = performance.now()): boolean => {
    const a = table.get(key);
    return !!a && a.changedAt > 0 && now - a.changedAt < LIVE_MS;
};

/** 最近 10 秒看到几次变化。 */
export const hitsOf = (a: Activity): number => {
    let n = 0;
    for (let i = 0; i < SERIES_LEN; i++) {
        n += a.hits[i];
    }
    return n;
};
