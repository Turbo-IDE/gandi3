/*
 * 声音列表上那张小波形图。
 *
 * 和 render/peaks.ts 的金字塔是两件事：那个是给**可缩放**的波形编辑器用的，
 * 建一次要扫全量、占原始数据 1/96 的内存，为的是缩放时每帧只读几百个数。
 * 缩略图不缩放，一条声音就一个固定宽度的形状，建完了原始数据就不用了 ——
 * 一百多对 float，扫一遍，存住，完事。
 *
 * 存 min/max 不存 RMS：一段鼓的包络全在极值上，取平均会把它画成一条平直的
 * 细线，十条声音的缩略图长得一模一样，那这张图就白画了。
 */

import type {Seconds} from '../model/types';

/** 一条缩略图的形状。`min`/`max` 等长，第 i 个是第 i 列的上下界。 */
export interface Thumb {
    min: Float32Array;
    max: Float32Array;
    duration: Seconds;
    /** 整段的峰值绝对值，用来把很轻的声音也画得看得见。 */
    peak: number;
}

/**
 * 算一条缩略图。
 *
 * **只扫第 0 声道**。立体声两个声道的包络在缩略图这个尺度上几乎一样，扫两遍
 * 换来的是看不出的差别和一倍的时间 —— 而这是在打开列表的那一刻同步跑的。
 *
 * 全量扫描，不抽样：抽样会漏掉瞬态，一段只有几下敲击的鼓会被抽成一片空白，
 * 那正是最需要在缩略图上看出来的那种声音。一分钟 44.1kHz 是 260 万个 float，
 * 扫一遍两三毫秒，而结果是缓存住的（见 `thumbCache`）。
 *
 * @param buffer 要画的音频
 * @param columns 画多少列；小于 1 时按 1 算
 */
export const thumbPeaks = (buffer: AudioBuffer, columns: number): Thumb => {
    const n = Math.max(1, Math.floor(columns));
    const min = new Float32Array(n);
    const max = new Float32Array(n);
    const data = buffer.numberOfChannels ? buffer.getChannelData(0) : new Float32Array(0);
    const length = data.length;
    let peak = 0;

    for (let i = 0; i < n; i++) {
        const from = Math.floor((i * length) / n);
        const to = Math.max(from + 1, Math.floor(((i + 1) * length) / n));
        let lo = 0;
        let hi = 0;
        for (let k = from; k < to && k < length; k++) {
            const v = data[k];
            if (v < lo) {
                lo = v;
            } else if (v > hi) {
                hi = v;
            }
        }
        min[i] = lo;
        max[i] = hi;
        const m = Math.max(-lo, hi);
        if (m > peak) {
            peak = m;
        }
    }
    return {min, max, duration: buffer.duration, peak};
};

/**
 * 算好的缩略图，按调用方给的键存着。
 *
 * 键该带上"这条声音的哪一版"（资源 id 就够了 —— 改一条声音会换掉它的 asset），
 * 否则渲染完之后列表上还是旧波形。
 */
const cache = new Map<string, Thumb>();

/** 缓存上限。一个角色几十条声音，留 200 条足够，超了从最早的开始扔。 */
const CACHE_MAX = 200;

export const cachedThumb = (key: string, make: () => Thumb | null): Thumb | null => {
    const hit = cache.get(key);
    if (hit) {
        return hit;
    }
    const made = make();
    if (!made) {
        return null;
    }
    if (cache.size >= CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) {
            cache.delete(oldest);
        }
    }
    cache.set(key, made);
    return made;
};

/** 换了角色、或者工程重载时清掉。 */
export const clearThumbCache = (): void => cache.clear();
