/**
 * F3 调试信息的性能数据：VM 帧计量（`runtime.meter`，scratch-vm/src/engine/frame-meter.js）的逐步记录。
 *
 * 和原来舞台角上的性能仪表是同一条路：每步只记一行总账，**不开性能探针**。探针的轻量档逐条线程
 * 记账，一万个克隆体时它自己每帧十几毫秒，开着看到的是被拖慢之后的作品。
 *
 * 叠加层关着时不借帧计量（`acquire` 的人数为 0，VM 那边 `_step` 只多几次布尔判断）。
 */
import {engine} from '@/vm/engine';
import {frameBudgetMs} from '../budget';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 文字取最近这么久的平均（毫秒） */
export const WINDOW_MS = 1000;
/** 留多少步：画柱状图、算两秒里的刷新率够用 */
const KEEP = 600;

export interface Sample {
    t0: number;
    total: number;
    script: number;
    draw: number;
    drawn: boolean;
    threads: number;
    targets: number;
    clones: number;
    passes: number;
    batches: number;
}

export interface Summary {
    fps: number | null;
    steps: number | null;
    frame: number;
    frameMin: number;
    frameMax: number;
    script: number;
    draw: number;
    other: number;
    slow: number;
    last: Sample | null;
    passes: number;
    batches: number;
    main: number;
}

export const samples: Sample[] = [];
/** 每次真画到屏幕上的时刻（含补帧时步外的那些），帧率和刷新率数的是它 */
const presents: number[] = [];
let cursor = 0;
let presentCursor = 0;
let release: (() => void) | null = null;

/** 开始记：借帧计量。重复调没关系。 */
export const startMeter = (): void => {
    if (release) {
        return;
    }
    const meter = (engine.vm?.runtime as Any)?.meter;
    if (!meter) {
        return;
    }
    release = meter.acquire();
    cursor = meter.written;
    presentCursor = meter.presentsWritten ?? 0;
    samples.length = 0;
    presents.length = 0;
};

/** 停：把帧计量还回去。 */
export const stopMeter = (): void => {
    if (release) {
        release();
        release = null;
    }
    samples.length = 0;
    presents.length = 0;
};

/** 把上次以后新记的几步收进来。返回收了几步。 */
export const pullMeter = (): number => {
    const meter = (engine.vm?.runtime as Any)?.meter;
    if (!meter || !release) {
        return 0;
    }
    const {rows, count, to, stride} = meter.since(cursor);
    cursor = to;
    for (let i = 0; i < count; i++) {
        const o = i * stride;
        samples.push({
            t0: rows[o], total: rows[o + 1], script: rows[o + 2], draw: rows[o + 3], drawn: rows[o + 4] > 0,
            threads: rows[o + 5], targets: rows[o + 6], clones: rows[o + 7], passes: rows[o + 8], batches: rows[o + 9]
        });
    }
    if (samples.length > KEEP) {
        samples.splice(0, samples.length - KEEP);
    }
    if (typeof meter.presentsSince === 'function') {
        const got = meter.presentsSince(presentCursor);
        presentCursor = got.to;
        for (let i = 0; i < got.times.length; i++) presents.push(got.times[i]);
        if (presents.length > KEEP) presents.splice(0, presents.length - KEEP);
    }
    return count;
};

/**
 * 最近一秒画到屏幕上几次。跨度从第一次到最后一次，k 次之间 k - 1 段，和 steps 同一个算法。
 * VM 没有出图记录（旧版本）时返回 undefined，退回按步数估。
 */
const presentRate = (from: number): number | null | undefined => {
    const meter = (engine.vm?.runtime as Any)?.meter;
    if (!meter || typeof meter.presentsSince !== 'function') return undefined;
    let first = presents.length;
    while (first > 0 && presents[first - 1] >= from) first--;
    const k = presents.length - first;
    if (k === 0) return 0;
    const span = presents[presents.length - 1] - presents[first];
    return span > 0 ? ((k - 1) * 1000) / span : null;
};

let cached: Summary | null = null;
let cachedAt = -1;

/** 最近一秒的汇总；同一次取数里多处要，按收进来的步数缓存。 */
export const summarize = (): Summary => {
    const stamp = samples.length ? samples[samples.length - 1].t0 : 0;
    if (cached && cachedAt === stamp) {
        return cached;
    }
    const last = samples.length ? samples[samples.length - 1] : null;
    const from = performance.now() - WINDOW_MS;
    let first = samples.length;
    while (first > 0 && samples[first - 1].t0 >= from) {
        first--;
    }
    const n = samples.length - first;
    const budget = frameBudgetMs();
    let total = 0;
    let max = 0;
    let min = Infinity;
    let script = 0;
    let draw = 0;
    let drawnCount = 0;
    let slow = 0;
    let passes = 0;
    let batches = 0;
    for (let i = first; i < samples.length; i++) {
        const s = samples[i];
        total += s.total;
        script += s.script;
        passes += s.passes;
        if (s.total > max) max = s.total;
        if (s.total < min) min = s.total;
        if (s.total > budget) slow++;
        if (s.drawn) {
            draw += s.draw;
            drawnCount++;
            batches += s.batches;
        }
    }
    // 跨度从第一步开始到最后一步开始，n 步之间是 n - 1 段
    const span = n > 1 ? samples[samples.length - 1].t0 - samples[first].t0 : 0;
    const steps = span > 0 ? ((n - 1) * 1000) / span : (n ? null : 0);
    const fps = presentRate(from) ?? (steps === null ? null : (n ? steps * (drawnCount / n) : 0));
    const frame = n ? total / n : 0;
    const scriptAvg = n ? script / n : 0;
    // 绘制按「这一步里的绘制」平均摊到每一步，三段加起来才等于每步耗时
    const drawAvg = n ? draw / n : 0;
    cached = {
        fps,
        steps,
        frame,
        frameMin: n ? min : 0,
        frameMax: max,
        script: scriptAvg,
        draw: drawAvg,
        other: Math.max(0, frame - scriptAvg - drawAvg),
        slow,
        last,
        passes: n ? passes / n : 0,
        batches: drawnCount ? batches / drawnCount : 0,
        main: Math.min(100, (total / WINDOW_MS) * 100)
    };
    cachedAt = stamp;
    return cached;
};

const COMMON_REFRESH = [30, 48, 50, 60, 72, 75, 90, 100, 120, 144, 165, 180, 240, 360];

/**
 * 屏幕刷新率：最近两秒里相邻两次刷新回调间隔的中位数。平均值会被偶尔卡住的帧拉低，最短值
 * 又会被回调时刻的抖动带偏（60 Hz 的屏幕量出过 90），中位数两头都不怕。每一帧都没赶上刷新时
 * 量到的是实际的出图间隔，比屏幕的刷新率低，照实显示。
 */
export const refreshHz = (): number | null => {
    const from = performance.now() - 2000;
    const gaps: number[] = [];
    if (typeof (engine.vm?.runtime as Any)?.meter?.presentsSince === 'function') {
        // 相邻两次出图的间隔。补帧时步按定时器走、画面按 rAF 走，只有出图时刻跟着屏幕刷新
        for (let i = 1; i < presents.length; i++) {
            if (presents[i - 1] < from) continue;
            const gap = presents[i] - presents[i - 1];
            if (gap > 2) gaps.push(gap);
        }
    } else {
        // 一次刷新里补跑的几步只有最后一步画：上一步画过，这一步就是新一次刷新的第一步
        let prevStart = -1;
        for (let i = 1; i < samples.length; i++) {
            const s = samples[i];
            if (s.t0 < from || !samples[i - 1].drawn) continue;
            if (prevStart >= 0) {
                const gap = s.t0 - prevStart;
                if (gap > 2) gaps.push(gap);
            }
            prevStart = s.t0;
        }
    }
    if (gaps.length < 5) return null;
    gaps.sort((a, b) => a - b);
    const hz = 1000 / gaps[gaps.length >> 1];
    const common = COMMON_REFRESH.find(r => Math.abs(hz - r) / r < 0.06);
    return common ?? hz;
};

/* ---- CPU 压力（Compute Pressure，Chromium 125 起） ------------------------ */

const PRESSURE_LEVELS = ['nominal', 'fair', 'serious', 'critical'];
let pressure: number | null = null;
let pressureObserver: Any = null;

export const cpuPressure = (): number | null => pressure;

export const startPressure = (): void => {
    const PO = (window as Any).PressureObserver;
    if (!PO || pressureObserver) return;
    try {
        pressureObserver = new PO((records: Any[]) => {
            const last = records[records.length - 1];
            const level = last ? PRESSURE_LEVELS.indexOf(last.state) : -1;
            pressure = level >= 0 ? level : null;
        });
        Promise.resolve(pressureObserver.observe('cpu', {sampleInterval: 1000})).catch(() => {
            // 权限策略不让、或者这台机器报不出来
            pressureObserver = null;
            pressure = null;
        });
    } catch {
        pressureObserver = null;
    }
};

export const stopPressure = (): void => {
    if (pressureObserver) {
        try {
            pressureObserver.disconnect();
        } catch {
            // 无所谓
        }
        pressureObserver = null;
    }
    pressure = null;
};
