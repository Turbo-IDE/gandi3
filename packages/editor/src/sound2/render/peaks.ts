/*
 * 波形的多分辨率峰值缓存（mipmap）—— 设计文档 §11 的第一优先级。
 *
 * 现在那版编辑器的 `draw()` 每重画一次就扫一遍全部采样：一分钟 44.1kHz 是 260
 * 万个，缩放时每帧扫一遍，长音频上直接卡死。这里换成金字塔：**构建时**扫一遍
 * 原始数据算出每 256 个采样的 min/max，之后每级从上一级四合一，画的时候按"每
 * 列要多少采样"挑一级读，读的元素个数只跟**列数**有关，跟音频多长无关。
 *
 * 为什么存 min/max 而不是存平均或 RMS：波形图要显示的是包络的**极值**，一列
 * 像素代表几千个采样时，平均值会把一段方波画成一条细线 —— 削顶和爆音就全看
 * 不见了。金字塔逐级取极值，最高级读出来的范围一定 ⊇ 真实范围，只会画粗，
 * 不会漏掉尖峰。
 *
 * 这个文件不碰 DOM，也不认识 canvas —— 它只管数。画在 waveform.ts。
 */

import type {Frame, PeakCache} from '../model/types';

/**
 * 第 0 级每组多少采样。
 *
 * 256 是"内存"和"最细能画多细"的折中：一组 2 个 float，内存正好是原始数据的
 * 1/128；而屏幕上一列像素少于 256 个采样时（大约是放大到看得清单个周期），
 * 已经走回读原始采样的路径了，那时候要读的采样本来就没几个。
 */
const BASE = 256;

/** 每往上一级并掉多少组。4 让相邻两级的差距不超过 4 倍，每列最多读 5 组。 */
const RATIO = 4;

/** 最高一级留多少组就不再往上并了。几百组的全表扫描是微秒级，够用了。 */
const TOP = 512;

/** 金字塔的一级。每声道一条 Float32Array，交错存 [min0,max0,min1,max1,...]。 */
interface Level {
    /** 这一级每组覆盖多少采样。 */
    step: number;
    /** 组数。 */
    buckets: number;
    data: Float32Array[];
}

/**
 * 建一份峰值缓存。
 *
 * `channels` 每声道一条采样（就是 `AudioBuffer.getChannelData` 那几条），
 * **不拷贝**：返回的缓存会一直引用它们，用来在放到最大时回读原始采样。所以
 * 调用方不要原地改这些数组 —— 编辑一律产生新的 Float32Array（见 types.ts 的
 * `Clip.source`），改完重新 `buildPeaks` 一次。
 *
 * 代价是 O(n) 扫一遍，内存约为原始数据的 1/96（第 0 级 1/128，往上每级再
 * 1/4，级数收敛到 4/3 倍）。
 */
export const buildPeaks = (channels: Float32Array[], sampleRate: number): PeakCache => {
    const count = channels.length;
    const length = count ? channels[0].length : 0;
    const levels = build(channels, length);

    return {
        length,
        sampleRate,
        channels: count,
        read: (
            channel: number, from: Frame, to: Frame, columns: number, out: Float32Array
        ): void => {
            read(channels, levels, length, channel, from, to, columns, out);
        }
    };
};

/* ======================================================================
 * 构建
 * ==================================================================== */

const build = (channels: Float32Array[], length: number): Level[] => {
    if (!channels.length || length <= 0) {
        return [];
    }
    const buckets = Math.ceil(length / BASE);
    const levels: Level[] = [{
        step: BASE,
        buckets,
        // 整个金字塔只在这里碰一次原始数据，往上每级都从上一级降采样：
        // 总代价 n·(1 + 1/256 + …) ≈ n，而不是每级都从头扫一遍。
        data: channels.map(ch => baseLevel(ch, length))
    }];
    while (levels[levels.length - 1].buckets > TOP) {
        levels.push(reduce(levels[levels.length - 1], channels.length));
    }
    return levels;
};

const baseLevel = (ch: Float32Array, length: number): Float32Array => {
    const end = Math.min(length, ch.length);
    const buckets = Math.ceil(length / BASE);
    const out = new Float32Array(buckets * 2);
    for (let b = 0; b < buckets; b++) {
        const from = b * BASE;
        const to = Math.min(end, from + BASE);
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = from; i < to; i++) {
            const v = ch[i];
            if (v < lo) {
                lo = v;
            }
            if (v > hi) {
                hi = v;
            }
        }
        // 空组（末尾对不齐）或者整组都是 NaN：给 0，别把 Infinity 画出去。
        if (!(lo <= hi)) {
            lo = 0;
            hi = 0;
        }
        out[b * 2] = lo;
        out[(b * 2) + 1] = hi;
    }
    return out;
};

const reduce = (prev: Level, count: number): Level => {
    const buckets = Math.ceil(prev.buckets / RATIO);
    const data: Float32Array[] = [];
    for (let c = 0; c < count; c++) {
        const src = prev.data[c];
        const out = new Float32Array(buckets * 2);
        for (let b = 0; b < buckets; b++) {
            const from = b * RATIO;
            const to = Math.min(prev.buckets, from + RATIO);
            let lo = Infinity;
            let hi = -Infinity;
            for (let i = from; i < to; i++) {
                const l = src[i * 2];
                const h = src[(i * 2) + 1];
                if (l < lo) {
                    lo = l;
                }
                if (h > hi) {
                    hi = h;
                }
            }
            if (!(lo <= hi)) {
                lo = 0;
                hi = 0;
            }
            out[b * 2] = lo;
            out[(b * 2) + 1] = hi;
        }
        data.push(out);
    }
    return {step: prev.step * RATIO, buckets, data};
};

/* ======================================================================
 * 读取
 * ==================================================================== */

const read = (
    raw: Float32Array[], levels: Level[], length: number,
    channel: number, from: Frame, to: Frame, columns: number, out: Float32Array
): void => {
    if (columns <= 0) {
        return;
    }
    const span = to - from;
    if (!(span > 0) || channel < 0 || channel >= raw.length) {
        out.fill(0, 0, columns * 2);
        return;
    }
    const per = span / columns;
    const level = pick(levels, per);
    if (!level) {
        readRaw(raw[channel], length, from, per, columns, out);
        return;
    }

    const src = level.data[channel];
    const step = level.step;
    for (let c = 0; c < columns; c++) {
        const a = from + (c * per);
        // 两头都往外取整：这一列要覆盖的组一个都不能少，宁可多读一组也不能
        // 漏掉一个尖峰 —— 漏掉的表现是波形"闪"，缩放时极值忽有忽无。
        let b0 = Math.floor(a / step);
        let b1 = Math.ceil((a + per) / step);
        if (b1 <= b0) {
            b1 = b0 + 1;
        }
        if (b0 < 0) {
            b0 = 0;
        }
        if (b1 > level.buckets) {
            b1 = level.buckets;
        }
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = b0; i < b1; i++) {
            const l = src[i * 2];
            const h = src[(i * 2) + 1];
            if (l < lo) {
                lo = l;
            }
            if (h > hi) {
                hi = h;
            }
        }
        if (!(lo <= hi)) {
            lo = 0;
            hi = 0;
        }
        out[c * 2] = lo;
        out[(c * 2) + 1] = hi;
    }
};

/**
 * 挑"每组采样数不超过每列采样数"的最高一级。
 *
 * 不超过是硬要求：挑了更粗的一级，一组就跨了好几列，相邻列会读到同一组、画出
 * 一段假的平顶。级数是个位数，顺着走就行，不值得二分。
 */
const pick = (levels: Level[], per: number): Level | null => {
    let found: Level | null = null;
    for (const level of levels) {
        if (level.step <= per) {
            found = level;
        } else {
            break;
        }
    }
    return found;
};

/**
 * 每列的采样数比第 0 级还少时的退路：直接读原始采样。
 *
 * 这条路径看着像"又扫全部采样"，其实不是 —— 走到这里说明整个区间不到
 * columns·256 个采样（一屏一千多列也就三十来万，还是一整屏的上限），
 * 而且这时候用户就是想看清单个采样，只能读原始的。
 */
const readRaw = (
    ch: Float32Array, length: number, from: Frame, per: number, columns: number, out: Float32Array
): void => {
    const end = Math.min(length, ch.length);
    for (let c = 0; c < columns; c++) {
        const a = from + (c * per);
        let i0 = Math.floor(a);
        // 放大到一个采样占好几列时 per < 1，两头取整会得到空区间，至少读一个。
        let i1 = Math.max(i0 + 1, Math.ceil(a + per));
        if (i0 < 0) {
            i0 = 0;
        }
        if (i1 > end) {
            i1 = end;
        }
        let lo = Infinity;
        let hi = -Infinity;
        for (let i = i0; i < i1; i++) {
            const v = ch[i];
            if (v < lo) {
                lo = v;
            }
            if (v > hi) {
                hi = v;
            }
        }
        // 视口越过了音频两端：那几列是空的，画成静音而不是画成上一列的残留。
        if (!(lo <= hi)) {
            lo = 0;
            hi = 0;
        }
        out[c * 2] = lo;
        out[(c * 2) + 1] = hi;
    }
};
