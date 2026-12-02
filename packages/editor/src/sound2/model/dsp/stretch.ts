/*
 * 变速不变调：相位声码器（phase vocoder）。
 *
 * 一段借来的鼓 loop 是 128 BPM，工程是 140 —— 直接改播放速率能对上拍子，但整
 * 段会跟着升调，鼓组听起来像换了一套。这个文件解决的就是这件事：**只改长度，
 * 不改音高**。
 *
 * ## 原理，以及为什么不能只是重采样
 *
 * `stft` 把信号切成一帧一帧的幅度和相位。想让它变长，直觉是"帧与帧之间多放
 * 一点距离再拼回去"—— 幅度可以直接插值，但**相位不能**：相邻帧的相位差里编码
 * 着"这个频点的真实频率"，原样搬过去再按新的间距重建，各频点之间的相位关系就
 * 散了，听感是那种著名的"金属味/水下声"。
 *
 * 正确的做法是逐帧累加**校正过的相位推进**：
 *
 *   1. 取相邻两帧的相位差，减掉"这个频点按标称频率在一个 hop 里本该转过的角度"，
 *      余下的就是它偏离标称频率多少（principal argument，绕回 ±π）；
 *   2. 把偏差加回标称频率，得到这个频点**真实的**瞬时频率；
 *   3. 输出帧的相位 = 上一输出帧的相位 + 真实频率 × 输出 hop。
 *
 * 输入 hop 不变、输出 hop 不变，变的是**读取输入的步长**（`ratio` 倍）。所以
 * 这里不需要另写一套 istft：合成端用的还是标准 hop，`istft` 原样能用。
 *
 * ## 相位锁定：为什么不能每个频点各推各的
 *
 * 上面那三步如果对**每个频点独立**做，结果是能量凭空少掉两成 —— 实测一个纯正弦
 * 拉伸 1.0002 倍（几乎没拉），RMS 从 0.354 掉到 0.283。
 *
 * 原因是加窗之后一个正弦的能量并不落在一个频点上，而是摊在主瓣的三四个频点上，
 * 这几个频点的相位之间有固定关系（它们描述的是**同一个**正弦）。各锁各的估计
 * 频率之后，这个关系就散了，重叠相加时它们互相抵消。这就是相位声码器著名的
 * "phasiness"，拉伸比越大越明显（×2 时实测只剩 7%）。
 *
 * 解法是 Laroche & Dolson 那个 identity phase locking：**只有谱峰推进相位**，
 * 峰附近的频点直接跟着峰走，保持它们和峰在原始帧里的相位差。这样主瓣内部的
 * 相位关系原样保留，能量不再互相抵消。
 *
 * ## 代价，说在前面
 *
 * 相位声码器对**瞬态**不友好：鼓的击点会被抹开一点，拉伸比越远越明显。0.8~1.25
 * 之间基本听不出来，超过 1.5 倍就能听见鼓点"发糊"。这是这套算法的固有代价，
 * 不是实现问题 —— 要真正干净的极端拉伸得上瞬态保持那一套，那是另一个量级的
 * 工程。UI 上因此把范围夹在一个"还算干净"的区间里。
 */

import type {StftParams} from '../types';
import {istft, stft} from './stft';

/**
 * 窗口大小。
 *
 * 2048 在 44.1 kHz 下是 46 ms —— 频率分辨率够分开低音的相邻泛音（21 Hz 一格），
 * 时间分辨率又不至于把鼓点抹得太开。这一档是相位声码器的常规选择：更大更"糊"，
 * 更小则低频会互相串。
 */
const SIZE: StftParams['size'] = 2048;

/** 把角度绕回 (−π, π]。相位差必须先绕回来，否则频率偏差会算成几个整周期。 */
const wrap = (x: number): number => {
    const t = (x + Math.PI) % (2 * Math.PI);
    return (t < 0 ? t + (2 * Math.PI) : t) - Math.PI;
};

/**
 * 把一条声道拉伸 `ratio` 倍长度，音高不变。
 *
 * @param channel 单声道采样，不会被改动
 * @param ratio   输出长度 ÷ 输入长度。>1 变长（变慢），<1 变短（变快）
 * @param sampleRate 采样率，只用来构造 STFT 参数
 * @returns 新的一条声道，长度约为 `channel.length * ratio`
 */
export const stretchChannel = (
    channel: Float32Array, ratio: number, sampleRate: number
): Float32Array => {
    if (!(ratio > 0) || Math.abs(ratio - 1) < 1e-4 || channel.length === 0) {
        return channel;
    }
    const params: StftParams = {size: SIZE, sampleRate};
    const src = stft(channel, params);
    if (src.frames === 0) {
        return channel;
    }

    const {bins, hop, frames} = src;
    /* 输出多少帧：按拉伸比放大，至少一帧。 */
    const outFrames = Math.max(1, Math.round(frames * ratio));

    const magnitude = new Float32Array(outFrames * bins);
    const phase = new Float32Array(outFrames * bins);

    /** 每个频点按标称频率在一个 hop 里转过的角度。 */
    const expected = new Float64Array(bins);
    for (let k = 0; k < bins; k++) {
        expected[k] = (2 * Math.PI * hop * k) / SIZE;
    }

    /** 谱峰的频点号，每帧重用同一条数组。 */
    const peakAt = new Int32Array(bins);

    /** 累加出来的输出相位，逐频点各一份。 */
    const acc = new Float64Array(bins);
    for (let k = 0; k < bins; k++) {
        acc[k] = src.phase[k];
    }

    for (let out = 0; out < outFrames; out++) {
        /*
         * 读输入的位置：按拉伸比缩放。取整到帧 —— 幅度在帧间线性插值，相位不插值
         * （插值出来的相位没有意义，真实频率是从**相邻两帧的差**里算的）。
         */
        const pos = out / ratio;
        const f0 = Math.min(frames - 1, Math.floor(pos));
        const f1 = Math.min(frames - 1, f0 + 1);
        const t = pos - f0;

        const a0 = f0 * bins;
        const a1 = f1 * bins;
        const o = out * bins;
        for (let k = 0; k < bins; k++) {
            magnitude[o + k] = (src.magnitude[a0 + k] * (1 - t))
                + (src.magnitude[a1 + k] * t);
        }

        /*
         * 谱峰：比左右各两个频点都高。
         *
         * 要求"两侧各两格"而不是"各一格"，是因为主瓣本身有宽度 —— 只比紧邻的
         * 高会把主瓣肩膀上的小起伏也认成峰，于是又退化成每个频点各锁各的。
         */
        let peaks = 0;
        for (let k = 2; k < bins - 2; k++) {
            const m = magnitude[o + k];
            if (m > magnitude[o + k - 1] && m > magnitude[o + k + 1]
                && m > magnitude[o + k - 2] && m > magnitude[o + k + 2]) {
                peakAt[peaks++] = k;
            }
        }

        if (peaks === 0) {
            /* 一个峰都没有（静音帧）：退回逐频点，反正也没有能量可抵消。 */
            for (let k = 0; k < bins; k++) {
                phase[o + k] = acc[k];
            }
        } else {
            /*
             * 每个频点归属离它最近的那个峰。
             *
             * 用双指针扫一遍，不对每个频点二分 —— 这个循环每输出帧跑一次、
             * 一秒钟有八十多帧，常数因子是要算进去的。
             */
            let p = 0;
            for (let k = 0; k < bins; k++) {
                while (p + 1 < peaks
                    && Math.abs(peakAt[p + 1] - k) <= Math.abs(peakAt[p] - k)) {
                    p++;
                }
                const peak = peakAt[p];
                /*
                 * 峰自己用累加出来的相位；周围的频点**跟着峰走**，保持它们和峰
                 * 在原始帧里的相位差。
                 */
                phase[o + k] = k === peak
                    ? acc[peak]
                    : acc[peak] + (src.phase[a0 + k] - src.phase[a0 + peak]);
            }
            /*
             * 把锁定后的相位写回累加器。
             *
             * 不写回的话，下一帧的推进是从"各锁各的"那份相位继续，锁定只影响
             * 当前这一帧的输出，一帧之后又散了。
             */
            for (let k = 0; k < bins; k++) {
                acc[k] = phase[o + k];
            }
        }

        /* 推进相位，为下一输出帧准备。用 f0→f0+1 这一对的真实频率。 */
        if (out + 1 < outFrames) {
            for (let k = 0; k < bins; k++) {
                const d = wrap(src.phase[a1 + k] - src.phase[a0 + k] - expected[k]);
                /* 真实角速度（每 hop 转过多少）= 标称 + 偏差。 */
                acc[k] += expected[k] + d;
            }
        }
    }

    const outLength = Math.max(1, Math.round(channel.length * ratio));
    return istft({frames: outFrames, bins, size: SIZE, hop, magnitude, phase}, outLength);
};
