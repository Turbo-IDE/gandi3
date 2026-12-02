/*
 * 拉伸过的音频，按 (声音, 比例) 缓存。
 *
 * 相位声码器（`model/dsp/stretch.ts`）是**离线**的：一段四秒的立体声要跑两次
 * STFT + ISTFT，几十毫秒。这个开销放进走带的调度循环里就是一次卡顿，所以
 * 算一次存下来。
 *
 * ## 为什么缓存在这里而不在 model 里
 *
 * 缓存的单位是 `AudioBuffer`，那是 Web Audio 的东西；而且它要跟着上下文走
 * （离线渲染有自己的 OfflineAudioContext，两边的 AudioBuffer 不通用）。
 * `model/` 不认识这些，它只提供纯数组进纯数组出的那个算法。
 */

import {stretchChannel} from '../model/dsp/stretch';

/**
 * 拉伸比夹在这个范围里。
 *
 * 相位声码器对瞬态不友好，拉得越远鼓点越糊。0.5~2 是"还能用"的边界，再远的话
 * 用户听到的会是一段糊掉的东西，而他多半会以为是我们做坏了，而不是他拉过头了。
 */
const MIN_RATIO = 0.5;
const MAX_RATIO = 2;

/** 比例量化到这个精度再进缓存。拖滑块时不会每动一像素就重算一份。 */
const STEP = 0.01;

/**
 * 缓存。
 *
 * 键里带**采样率**：同一段音频在 44.1k 的实时上下文和 48k 的离线上下文里是两份
 * 不同的 buffer，混用会变调。
 */
const cache = new Map<string, AudioBuffer>();

/** 缓存上限。一段四秒立体声约 1.4 MB，64 份不到 100 MB。 */
const MAX_ENTRIES = 64;

const keyOf = (soundId: string, ratio: number, sampleRate: number): string =>
    `${soundId}|${ratio.toFixed(3)}|${sampleRate}`;

/** 把速度倍率折成"长度要变成几倍"。速度 2 倍 = 长度一半。 */
export const stretchRatioOf = (rate: number): number =>
    Math.min(MAX_RATIO, Math.max(MIN_RATIO, 1 / Math.max(0.01, rate)));

/**
 * 取一份按 `rate` 变速、但音高不变的音频。
 *
 * **同步**：算好之前不返回。调用方要么提前预热（改滑块时），要么接受第一次
 * 播放前的一次停顿。返回 null 表示不需要拉伸（比例约等于 1）。
 *
 * @param soundId 缓存用的身份。同一段音频在工程里只有一个 id。
 */
export const stretchedBuffer = (
    soundId: string, source: AudioBuffer, rate: number, ac: BaseAudioContext
): AudioBuffer | null => {
    const ratio = stretchRatioOf(rate);
    const q = Math.round(ratio / STEP) * STEP;
    if (Math.abs(q - 1) < STEP / 2) {
        return null;
    }
    const key = keyOf(soundId, q, source.sampleRate);
    const hit = cache.get(key);
    if (hit) {
        return hit;
    }

    const length = Math.max(1, Math.round(source.length * q));
    const out = ac.createBuffer(source.numberOfChannels, length, source.sampleRate);
    for (let c = 0; c < source.numberOfChannels; c++) {
        const stretched = stretchChannel(source.getChannelData(c), q, source.sampleRate);
        const dst = out.getChannelData(c);
        dst.set(stretched.subarray(0, Math.min(dst.length, stretched.length)));
    }

    if (cache.size >= MAX_ENTRIES) {
        /* 最老的那条先走。Map 的迭代顺序就是插入顺序，够用了。 */
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) {
            cache.delete(oldest);
        }
    }
    cache.set(key, out);
    return out;
};

/** 清掉缓存。换工程、或者某段音频被改过之后调。 */
export const clearStretchCache = (): void => {
    cache.clear();
};
