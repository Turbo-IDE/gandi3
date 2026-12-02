/*
 * 降噪与去嗡嗡 —— 藏在一个按钮后面的两个"一键"功能（设计文档 §6.5）。
 *
 * 两个都是频域上的乘法，**都不动相位**：只改幅度、原样重叠相加，重建是零伪影的。
 * 这也是为什么这两件事放在频谱里做，而不是设计一串 biquad —— 陷波滤波器要设计
 * Q、要担心相位失真、要一级一级串起来；在频域上就是把几个频点乘小一点，直观得多，
 * 也可控得多。
 *
 * 谱减法唯一的坑是"水下咕噜声"（musical noise）：全减干净之后，残余的孤立频点会在
 * 帧与帧之间闪烁，听起来像在水里说话。所以有个谱底限 floor，**默认 0.05、别给拉到
 * 0** —— 留一点点底噪比拉到全干净好听得多。这是"默认值救人"的典型。
 */

import type {DenoiseSettings, Frame, NoiseProfile, StftParams} from '../types';
import {binToHz, frameToSample, hzToBin, istft, stft} from './stft';

/** 去嗡嗡用多宽的陷波，单位是频点。Hann 窗下一个纯音的主瓣就有 4 个频点宽，
 *  ±2 是"刚好能把它整个吃掉"的最小值，再宽就开始啃到音乐本身的低频了。 */
const NOTCH_BINS = 2;

/**
 * 从一段"只有噪声"的采样里学出每个频点的平均幅度。
 *
 * 通常框录音开头的那一小段静音（设计文档 §6.5 第 1 步）。取平均而不是取最大：噪声
 * 是随机的，用最大值会把偶发的一次尖峰当成常态，减出来一个洞。
 *
 * @param channel 整条声道，只读。
 * @param params  STFT 参数。**学习和应用要用同一个 size**，否则频点对不上（对不上时
 *                denoise() 会按频率插值救一下，但精度不如一致）。
 * @param from    采样区间起点（含）。
 * @param to      采样区间终点（不含）。可以反着给。
 * @returns 长度为 size/2+1 的轮廓。区间空的时候返回全 0 的轮廓，用它降噪等于什么都
 *          不做 —— 比抛异常好，UI 上表现为"学了个寂寞"。
 */
export const learnNoise = (
    channel: Float32Array, params: StftParams, from: Frame, to: Frame
): NoiseProfile => {
    const bins = (params.size / 2) + 1;
    const magnitude = new Float32Array(bins);
    const lo = Math.max(0, Math.min(from, to) | 0);
    const hi = Math.min(channel.length, Math.max(from, to) | 0);
    if (hi <= lo) {
        return {size: params.size, sampleRate: params.sampleRate, magnitude};
    }

    // 前后各多切一个窗长再做 STFT：直接切 [lo, hi) 的话，stft 会给它首尾补零，
    // 边上那几帧的窗有一半落在零上，算出来的幅度偏低，学出来的噪声就比真的小一截。
    // 多切一段，边缘帧的窗里就是真音频了。
    const padStart = Math.max(0, lo - params.size);
    const padEnd = Math.min(channel.length, hi + params.size);
    const data = stft(channel.subarray(padStart, padEnd), params);

    // frameToSample 给的是**窗中心**，而且开头几帧是负数（stft 首尾各补了一整个
    // 窗长的零）—— 所以这里只挑窗中心真的落在选区里的帧，不能拿帧号直接当下标。
    let used = 0;
    for (let t = 0; t < data.frames; t++) {
        const centre = padStart + frameToSample(t, params);
        if (centre < lo || centre >= hi) {
            continue;
        }
        const row = t * data.bins;
        for (let k = 0; k < bins; k++) {
            magnitude[k] += data.magnitude[row + k];
        }
        used++;
    }

    if (used === 0) {
        // 选区比一个 hop 还短，一个窗中心都没落进去。退而求其次：取整段的平均，
        // 总比返回全 0 强 —— 用户框的那一小段确实是噪声。
        for (let t = 0; t < data.frames; t++) {
            const row = t * data.bins;
            for (let k = 0; k < bins; k++) {
                magnitude[k] += data.magnitude[row + k];
            }
        }
        used = data.frames;
    }
    if (used > 0) {
        for (let k = 0; k < bins; k++) {
            magnitude[k] /= used;
        }
    }
    return {size: params.size, sampleRate: params.sampleRate, magnitude};
};

/**
 * 谱减法降噪：`|Y[k]| = max(|X[k]| - alpha*N[k], floor*|X[k]|)`，相位不动。
 *
 * @param channel  整条声道，只读。
 * @param params   STFT 参数。
 * @param settings 噪声轮廓 + 力度 alpha（1~3）+ 保留度 floor（0.01~0.2，默认 0.05）。
 * @returns 新的一条声道，长度和输入一致。
 */
export const denoise = (
    channel: Float32Array, params: StftParams, settings: DenoiseSettings
): Float32Array => {
    const data = stft(channel, params);
    const noise = matchProfile(settings.profile, params, data.bins);
    const alpha = Math.max(0, settings.alpha);
    const floor = Math.max(0, Math.min(1, settings.floor));
    const mag = data.magnitude;

    for (let t = 0; t < data.frames; t++) {
        const row = t * data.bins;
        for (let k = 0; k < data.bins; k++) {
            const i = row + k;
            const kept = mag[i] * floor;
            const subtracted = mag[i] - (alpha * noise[k]);
            mag[i] = subtracted > kept ? subtracted : kept;
        }
    }
    return istft(data, channel.length);
};

/**
 * 去嗡嗡：在 base Hz 及其谐波上打一串窄陷波。
 *
 * 市电噪声（中国 50 Hz、北美 60 Hz）是全世界录音最常见的问题，而且它是**一串**
 * 谐波不是一个音 —— 只把 50 Hz 削掉，剩下的 100、150、200 Hz 照样嗡。
 *
 * 用 size=8192 是特意的：44.1 kHz 下一个频点才 5.4 Hz，陷波才能窄到不啃低音。
 * 换成默认的 2048（21.5 Hz 一个频点）打下去，50 Hz 附近整个低频区都会被掏空。
 *
 * @param channel    整条声道，只读。
 * @param sampleRate 采样率。
 * @param base       50 或 60。
 * @param harmonics  一共打几个陷波，**含基频那一个**（给 8 就是 50~400 Hz）。
 * @returns 新的一条声道，长度和输入一致。
 */
export const removeHum = (
    channel: Float32Array, sampleRate: number, base: 50 | 60, harmonics: number
): Float32Array => {
    const params: StftParams = {size: 8192, sampleRate};
    const data = stft(channel, params);
    const nyquist = sampleRate / 2;
    // 每个频点的衰减系数只跟频点号有关，先算一张表，再乘到每一帧上。
    const gain = new Float32Array(data.bins).fill(1);

    for (let n = 1; n <= harmonics; n++) {
        const hz = base * n;
        if (hz >= nyquist) {
            break;
        }
        const centre = hzToBin(hz, params);
        const lo = Math.max(0, Math.ceil(centre - NOTCH_BINS));
        const hi = Math.min(data.bins - 1, Math.floor(centre + NOTCH_BINS));
        for (let k = lo; k <= hi; k++) {
            // 升余弦：中心全灭、边缘不动。方形陷波会在时域上拖出一条尾巴（吉布斯），
            // 表现为每个嗡嗡声的位置多出一声"叮"。
            const d = Math.abs(k - centre) / NOTCH_BINS;
            const g = 0.5 - (0.5 * Math.cos(Math.PI * d));
            if (g < gain[k]) {
                gain[k] = g;
            }
        }
    }

    const mag = data.magnitude;
    for (let t = 0; t < data.frames; t++) {
        const row = t * data.bins;
        for (let k = 0; k < data.bins; k++) {
            mag[row + k] *= gain[k];
        }
    }
    return istft(data, channel.length);
};

/**
 * 把噪声轮廓对齐到当前的频点划分上。
 *
 * 学习和应用之间用户可能动过窗口大小滑块。频点数对得上就直接用，对不上就按**频率**
 * 线性插值搬过去 —— 这是补救，不是等价：不同窗长下同一个噪声的幅度本来就不同，插
 * 值只保证形状还在。UI 上改了窗口大小应该提示重新学习一次。
 */
const matchProfile = (
    profile: NoiseProfile, params: StftParams, bins: number
): Float32Array => {
    if (profile.size === params.size && profile.sampleRate === params.sampleRate &&
        profile.magnitude.length >= bins) {
        return profile.magnitude;
    }
    const src = profile.magnitude;
    const srcParams: StftParams = {size: profile.size, sampleRate: profile.sampleRate};
    const out = new Float32Array(bins);
    for (let k = 0; k < bins; k++) {
        const pos = hzToBin(binToHz(k, params), srcParams);
        if (pos <= 0) {
            out[k] = src[0] ?? 0;
        } else if (pos >= src.length - 1) {
            out[k] = src[src.length - 1] ?? 0;
        } else {
            const i = Math.floor(pos);
            const a = pos - i;
            out[k] = (src[i] * (1 - a)) + (src[i + 1] * a);
        }
    }
    return out;
};
