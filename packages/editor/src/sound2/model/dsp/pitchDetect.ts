/*
 * 基频检测（YIN）—— 采样器"一键做乐器"的第一步（设计文档 §9.2 ①）。
 *
 * 录一声"啊"之后，得先知道它是什么音，采样器才能算出 playbackRate 把它铺到
 * 整个键盘上。测不准 = 弹出来整体走音，所以这里用 YIN 而不是过零率或者朴素
 * 自相关：自相关的峰值天生偏向低频，八度错误是家常便饭；YIN 的累积均值归一化
 * 就是专门治这个的。
 *
 * 测不出来（噪声、鼓、和弦、太短太安静）返回 null —— 上层据此退回"当成打击乐，
 * 按 C4 铺满键盘"，并给用户一句提示。**宁可返回 null，也不要返回一个瞎猜的
 * 音高**：铺错了的键盘比没铺更难解释。
 *
 * 纯函数，不依赖 DOM 也不依赖 AudioContext —— Worker 里也要能跑。
 */

import type {Midi, Unit} from '../types';

/** detectPitch 的结果。confidence 是 0~1，YIN 谷底越深越接近 1。 */
export interface PitchResult {
    hz: number;
    midi: Midi;
    confidence: Unit;
}

/* 搜索范围：乐器基频基本都落在这里面。往下放宽会开始把低频隆隆声当成基频，
 * 往上放宽则会开始锁到泛音上。 */
const MIN_HZ = 50;
const MAX_HZ = 2000;

/* YIN 论文里的绝对阈值，建议 0.1~0.15。取 0.12：0.1 对带一点气声的人声偏严
 * （经常掉进"找不到谷"的分支），0.15 又容易把第一个浅谷当成基频。 */
const THRESHOLD = 0.12;

/* 低于这个可信度就当作没测出来。0.35 大约对应 d'(τ) = 0.65，那种谷已经浅到
 * 波形只是"有点周期性"，铺键盘会明显走音。 */
const MIN_CONFIDENCE = 0.35;

/* 找不到低于阈值的谷时只能退而取全局最小值，此时可信度打对折 —— 值本身可能
 * 还不算太差，但"没有一个谷够深"这件事本身就说明信号周期性不强。 */
const FALLBACK_PENALTY = 0.5;

/* 整段的峰值 RMS 低于这个就是静音（≈ -80 dB）。 */
const SILENCE_RMS = 1e-4;

/* 分析窗数量。取多段做共识，单段被起音/换气/噪声干扰的概率比整体低得多。 */
const MAX_WINDOWS = 5;

/* 只有能量不低于峰值这个比例的窗口才参与，避免把尾巴上的衰减段算进来。 */
const ENERGY_FLOOR = 0.3;

/* 共识分组的容差：5% 约等于 85 音分，比半音窄，够把八度错误分到两组里。 */
const CONSENSUS_TOLERANCE = 0.05;

const clamp = (v: number, lo: number, hi: number): number =>
    v < lo ? lo : (v > hi ? hi : v);

/**
 * 一个窗口上的 YIN。
 *
 * `w` 是差值函数的积分长度，`tauMax` 是最大周期；调用方必须保证
 * `offset + w + tauMax <= channel.length`，这里不再检查（内层循环是热点）。
 */
const yinWindow = (
    channel: Float32Array, offset: number, w: number,
    tauMin: number, tauMax: number, sampleRate: number
): {hz: number; confidence: Unit} | null => {
    // ① 差值函数 d(τ) = Σ (x[j] - x[j+τ])²
    const d = new Float64Array(tauMax + 1);
    for (let tau = 1; tau <= tauMax; tau++) {
        let sum = 0;
        const shifted = offset + tau;
        for (let j = 0; j < w; j++) {
            const diff = channel[offset + j] - channel[shifted + j];
            sum += diff * diff;
        }
        d[tau] = sum;
    }

    // ② 累积均值归一化。d'(0) 定义为 1，否则 τ→0 时 d 也→0，最深的"谷"永远在 0。
    const cmnd = new Float64Array(tauMax + 1);
    cmnd[0] = 1;
    let running = 0;
    for (let tau = 1; tau <= tauMax; tau++) {
        running += d[tau];
        cmnd[tau] = running > 0 ? (d[tau] * tau) / running : 1;
    }

    // ③ 第一个低于阈值的**局部**谷。找到之后还要继续往下走到谷底 —— 阈值只是
    //    "进入谷区"的信号，谷底往往在再后面几个 τ，直接用第一个点会偏高一点点。
    let tau = -1;
    for (let t = tauMin; t <= tauMax; t++) {
        if (cmnd[t] < THRESHOLD) {
            let bottom = t;
            while (bottom + 1 <= tauMax && cmnd[bottom + 1] < cmnd[bottom]) {
                bottom++;
            }
            tau = bottom;
            break;
        }
    }

    let penalty = 1;
    if (tau < 0) {
        // 没有够深的谷：取全局最小值凑合，可信度打折让上层自己决定信不信。
        let bestValue = Infinity;
        for (let t = tauMin; t <= tauMax; t++) {
            if (cmnd[t] < bestValue) {
                bestValue = cmnd[t];
                tau = t;
            }
        }
        penalty = FALLBACK_PENALTY;
    }
    if (tau < tauMin) {
        return null;
    }

    // ④ 抛物线插值。τ 是整数采样，44.1 kHz 下 A4 的周期只有 100 个采样，差一个
    //    采样就是 10 音分；插值之后误差能压到千分之几。
    let refined = tau;
    let minValue = cmnd[tau];
    if (tau > 0 && tau < tauMax) {
        const a = cmnd[tau - 1];
        const b = cmnd[tau];
        const c = cmnd[tau + 1];
        const denom = a + c - 2 * b;
        if (denom > 0) {
            const shift = clamp((0.5 * (a - c)) / denom, -1, 1);
            refined = tau + shift;
            minValue = b - 0.25 * (a - c) * shift;
        }
    }

    // ⑤ ⑥ 换算与可信度。
    const hz = sampleRate / refined;
    if (hz < MIN_HZ || hz > MAX_HZ || !isFinite(hz)) {
        return null;
    }
    return {hz, confidence: clamp(1 - minValue, 0, 1) * penalty};
};

/**
 * 挑几段来分析。
 *
 * 不从开头取：起音段音高不稳（弦还在被拨、嘴还在成形），YIN 在那里经常锁到
 * 泛音上。从能量最大的那一窗开始往后取，往后不够了再往前补。
 */
const pickWindows = (channel: Float32Array, winSize: number): number[] => {
    const hop = winSize >> 1;
    const blocks = Math.floor(channel.length / hop);
    const count = blocks - 1;
    if (count < 1) {
        return [];
    }

    // 按 hop 分块累加平方和，一个窗口正好是相邻两块 —— 比前缀和省内存：五分钟
    // 的录音前缀和要 100 MB 的 Float64，这里只要几千个数。
    const block = new Float64Array(blocks);
    for (let b = 0; b < blocks; b++) {
        let sum = 0;
        const from = b * hop;
        for (let i = from; i < from + hop; i++) {
            sum += channel[i] * channel[i];
        }
        block[b] = sum;
    }
    const energyAt = (index: number): number => block[index] + block[index + 1];

    let peak = 0;
    let peakEnergy = -1;
    for (let i = 0; i < count; i++) {
        const e = energyAt(i);
        if (e > peakEnergy) {
            peakEnergy = e;
            peak = i;
        }
    }
    if (Math.sqrt(peakEnergy / winSize) < SILENCE_RMS) {
        return [];
    }

    const floor = peakEnergy * ENERGY_FLOOR;
    const picked: number[] = [];
    for (let i = peak; i < count && picked.length < MAX_WINDOWS; i++) {
        if (energyAt(i) < floor) {
            break;
        }
        picked.push(i * hop);
    }
    for (let i = peak - 1; i >= 0 && picked.length < MAX_WINDOWS; i--) {
        if (energyAt(i) < floor) {
            break;
        }
        picked.push(i * hop);
    }
    return picked;
};

/**
 * 测一段单声道采样的基频。
 *
 * 用 YIN：差值函数 → 累积均值归一化 → 第一个低于 0.12 的谷 → 抛物线插值。
 * 搜索范围 50~2000 Hz，分析窗 2048 或 4096 个采样，从能量最大的那一段起取
 * 最多 5 个窗做共识（先按频率取中位数，再在中位数 ±5% 内加权平均），这样单窗
 * 偶发的八度错误不会污染结果。
 *
 * @param channel 单声道采样。多声道请自己取一条或先混单，这里不做混音。
 * @param sampleRate 采样率，Hz。
 * @returns `{hz, midi, confidence}`；信号太短（不足 2048 个采样）、太安静、
 *   或者可信度不到 0.35 时返回 `null` —— 那就是"没有明确音高"，上层应当
 *   退回打击乐处理，而不是拿一个默认值继续。
 */
export const detectPitch = (
    channel: Float32Array, sampleRate: number
): PitchResult | null => {
    if (!(sampleRate > 0) || channel.length < 2048) {
        return null;
    }

    // 窗越长低频越准（50 Hz 在 44.1 kHz 下一个周期就有 882 个采样），但窗内必须
    // 音高恒定，所以到 4096 为止（约 93 ms）。
    const winSize = channel.length >= 4096 ? 4096 : 2048;
    // 积分长度取窗的一半，另一半留给最大的 τ —— 这是 YIN 的标准布置。
    const w = winSize >> 1;
    const tauMin = Math.max(2, Math.floor(sampleRate / MAX_HZ));
    const tauMax = Math.min(w - 1, Math.ceil(sampleRate / MIN_HZ));
    if (tauMax <= tauMin) {
        return null;
    }

    const found: {hz: number; confidence: Unit}[] = [];
    for (const offset of pickWindows(channel, winSize)) {
        const one = yinWindow(channel, offset, w, tauMin, tauMax, sampleRate);
        if (one && one.confidence >= MIN_CONFIDENCE) {
            found.push(one);
        }
    }
    if (found.length === 0) {
        return null;
    }

    // 中位数抗八度错误：偶发的"高一倍/低一倍"是离群点，中位数不受它影响，
    // 而平均值会被拽到两者之间——那是一个根本不存在的音高。
    const sorted = found.slice().sort((a, b) => a.hz - b.hz);
    const median = sorted[sorted.length >> 1].hz;

    let weight = 0;
    let sum = 0;
    let confidence = 0;
    for (const one of found) {
        if (Math.abs(one.hz - median) / median <= CONSENSUS_TOLERANCE) {
            sum += one.hz * one.confidence;
            weight += one.confidence;
            confidence = Math.max(confidence, one.confidence);
        }
    }
    const hz = weight > 0 ? sum / weight : median;
    if (confidence < MIN_CONFIDENCE) {
        return null;
    }

    return {hz, midi: 69 + 12 * Math.log2(hz / 440), confidence};
};
