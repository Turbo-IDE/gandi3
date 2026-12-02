/*
 * 自动循环点、去静音、零交叉 —— "一键做乐器"的另外两个自动（设计文档 §9.2 ②③）。
 *
 * 采样器要能"拉长音"：按住键不放，播放头到了 end 就跳回 start。跳得好不好听
 * 全看这一对点选得对不对，三件事缺一不可：
 *   - 两端都落在**同向**零交叉上，否则接缝处波形有一个跳变 = 一声"啪"；
 *   - 长度尽量是基频周期的整数倍，否则跳回去以后相位对不上，音色会一颤一颤；
 *   - 两端邻域的波形要像（归一化互相关高），否则泛音结构对不上，接缝听得出来。
 * 前两条是"必要不充分"，光靠它们能挑出一大堆点；真正排序靠第三条，所以打分
 * 函数以互相关为主、周期对齐做加权。
 *
 * 找不到像样的（互相关低于 0.7）就返回 null。钢琴、拨弦这类带衰减的声音本来就
 * 不该循环 —— 强行循环出来的是"嗡"的一声电子音，用自然衰减好听得多。
 *
 * 纯函数，不依赖 DOM 也不依赖 AudioContext。
 */

import type {Db, Frame} from '../types';
import {detectPitch} from './pitchDetect';

/* 循环区最少要有这么多个周期。太短的循环听起来就是一个稳定的嗡声，采样本身的
 * 抖动和呼吸感全没了 —— 那还不如直接用合成器。 */
const MIN_PERIODS = 8;

/* 循环区最短时长，兜住高音（周期短，8 个周期可能不到 5 ms）。 */
const MIN_LOOP_SECONDS = 0.05;

/* 低于这个相似度就认为"没有可循环的稳态段"。0.7 是经验值：0.6 会把明显带衰减
 * 的钢琴也判成可循环，0.8 又会漏掉一部分有颤音的人声。 */
const MIN_CORRELATION = 0.7;

/* 整段衰减快过这个速率就直接判定"不该循环"。归一化互相关只看波形形状、不看
 * 音量，钢琴衰减一秒掉二三十分贝，接缝处两边形状还是很像，光靠互相关拦不住它。
 * 8 dB/s 大约是"人声换气式的自然减弱"和"拨弦衰减"之间的分界。 */
const MAX_DECAY_DB_PER_SEC = 8;

/* 终点候选个数。终点都取在末尾附近，多试几个是为了躲开偶然的杂音。 */
const MAX_END_CANDIDATES = 24;

/* 交叉淡化：默认 30 ms，夹在 10~50 ms 之间，且不超过循环区的 1/4。 */
const XFADE_SECONDS = 0.03;
const MIN_XFADE_SECONDS = 0.01;
const MAX_XFADE_SECONDS = 0.05;

/* 去静音默认阈值，设计文档 §9.2 ② 写死的 -40 dB。 */
const DEFAULT_TRIM_DB = -40;

/* 起点往前退这么多，把起音留住 —— 起音是一个声音"是什么乐器"的主要线索，
 * 切掉之后小号听起来像风琴。 */
const ATTACK_GUARD_SECONDS = 0.005;

const clamp = (v: number, lo: number, hi: number): number =>
    v < lo ? lo : (v > hi ? hi : v);

/** 两个相邻采样之间有没有跨过零。0 归到非负一侧，保证判定是二值的、不会漏。 */
const crossed = (a: number, b: number): boolean => (a < 0) !== (b < 0);

/**
 * 从 `near` 往 `direction` 找最近的**上升**零交叉（负 → 非负），返回第一个
 * 非负采样的下标；没找到返回 -1。
 *
 * 循环两端必须同向，只认上升沿就够了：同一个波形里上升沿彼此的相位是一致的，
 * 混着用上升和下降会让接缝差半个周期。
 */
const findRising = (channel: Float32Array, near: Frame, direction: -1 | 1): Frame => {
    const last = channel.length - 1;
    if (direction > 0) {
        for (let i = clamp(near, 0, last); i < last; i++) {
            if (channel[i] < 0 && channel[i + 1] >= 0) {
                return i + 1;
            }
        }
    } else {
        for (let i = clamp(near, 1, last); i > 0; i--) {
            if (channel[i - 1] < 0 && channel[i] >= 0) {
                return i;
            }
        }
    }
    return -1;
};

/** 离 `near` 最近的上升零交叉，左右都找，超过 `maxDist` 就放弃（返回 -1）。 */
const nearestRising = (channel: Float32Array, near: Frame, maxDist: number): Frame => {
    const back = findRising(channel, near, -1);
    const fwd = findRising(channel, near, 1);
    const dBack = back < 0 ? Infinity : near - back;
    const dFwd = fwd < 0 ? Infinity : fwd - near;
    if (dBack <= dFwd) {
        return dBack <= maxDist ? back : -1;
    }
    return dFwd <= maxDist ? fwd : -1;
};

/**
 * 两点邻域的相似度 = 归一化互相关 × 幅度匹配度，窗口跨接缝两侧各取 `half`
 * 个采样，返回 -1~1。
 *
 * 为什么两侧都要：循环播放时"end 之前"接的是"start 之后"，只比接缝前半边会漏掉
 * 跳回去之后波形对不对得上这一半信息。调用方保证 a、b 各留够 half 的余量。
 */
const correlate = (channel: Float32Array, a: Frame, b: Frame, half: number): number => {
    let sab = 0;
    let saa = 0;
    let sbb = 0;
    for (let k = -half; k < half; k++) {
        const x = channel[a + k];
        const y = channel[b + k];
        sab += x * y;
        saa += x * x;
        sbb += y * y;
    }
    const denom = Math.sqrt(saa * sbb);
    if (denom <= 1e-12) {
        return 0;
    }
    // 音量匹配度单独乘进去：互相关是归一化的，两边差 10 dB 也照样接近 1，但
    // 接缝上一跳就是一次"喘气"。取两边能量比的开方 = 幅度比。
    const amp = Math.sqrt(saa < sbb ? saa / sbb : sbb / saa);
    return (sab / denom) * amp;
};

/** 一段采样的 RMS，用来判断整体是不是在快速衰减。 */
const rms = (channel: Float32Array, from: Frame, to: Frame): number => {
    let sum = 0;
    for (let i = from; i < to; i++) {
        sum += channel[i] * channel[i];
    }
    return to > from ? Math.sqrt(sum / (to - from)) : 0;
};

/**
 * 去掉前后静音。
 *
 * 从两头各扫到第一个绝对值超过阈值的采样；起点再往前退 5 ms 把起音留住。
 *
 * @param channel 单声道采样。
 * @param thresholdDb 判定为"有声音"的电平，默认 -40 dB（满刻度为 0 dB）。
 * @returns `[start, end)` 半开区间，单位是采样。整段都在阈值以下时**原样返回
 *   `[0, length)`** 而不是空区间 —— 一段很轻的录音不该被这一步整个吞掉，
 *   要不要当成静音由上层判断。
 */
export const trimSilence = (
    channel: Float32Array, thresholdDb: Db = DEFAULT_TRIM_DB
): {start: Frame; end: Frame} => {
    const len = channel.length;
    const threshold = Math.pow(10, thresholdDb / 20);

    let first = -1;
    for (let i = 0; i < len; i++) {
        if (Math.abs(channel[i]) > threshold) {
            first = i;
            break;
        }
    }
    if (first < 0) {
        return {start: 0, end: len};
    }

    let last = first;
    for (let i = len - 1; i > first; i--) {
        if (Math.abs(channel[i]) > threshold) {
            last = i;
            break;
        }
    }

    // 起音守卫用固定毫秒数而不是固定采样数：44.1 kHz 和 48 kHz 下听感要一样。
    // 这里拿不到 sampleRate，按 48 kHz 折算 —— 宁可多留一点点静音，也不要切进起音。
    const guard = Math.round(48000 * ATTACK_GUARD_SECONDS);
    return {start: Math.max(0, first - guard), end: Math.min(len, last + 1)};
};

/**
 * 从 `near` 往 `direction` 找最近的零交叉。
 *
 * @param channel 单声道采样。
 * @param near 从哪个采样开始找（会被夹进合法范围）。
 * @param direction -1 往前，1 往后。
 * @returns 交叉处两个采样里绝对值较小的那个的下标 —— 从那里切，残留的直流跳变
 *   最小。整个方向上都没有符号变化时返回该方向的端点（0 或 length-1），保证
 *   返回值永远是一个可用的下标。
 */
export const findZeroCrossing = (
    channel: Float32Array, near: Frame, direction: -1 | 1
): Frame => {
    const last = channel.length - 1;
    if (last < 1) {
        return 0;
    }
    const pick = (i: Frame): Frame =>
        (Math.abs(channel[i]) <= Math.abs(channel[i + 1]) ? i : i + 1);

    if (direction > 0) {
        for (let i = clamp(near, 0, last); i < last; i++) {
            if (channel[i] === 0) {
                return i;
            }
            if (crossed(channel[i], channel[i + 1])) {
                return pick(i);
            }
        }
        return last;
    }
    for (let i = clamp(near, 0, last); i > 0; i--) {
        if (channel[i] === 0) {
            return i;
        }
        if (crossed(channel[i - 1], channel[i])) {
            return pick(i - 1);
        }
    }
    return 0;
};

/**
 * 在采样的后 2/3 里找一对循环点。
 *
 * 打分 = 邻域相似度 ×（0.7 + 0.3 × 周期对齐度）：相似度是主项，周期对齐做
 * 加权而不是硬约束 —— 真实录音的基频总在微微漂移，硬卡整数倍会一个候选都剩不下。
 * 两端一律落在上升零交叉上。
 *
 * @param channel 单声道采样。
 * @param sampleRate 采样率，Hz。
 * @param hintHz 已知基频（比如面板上用户改过的那个根音）。不给就自己调
 *   `detectPitch`；测不出基频直接返回 null，因为没有周期就无从谈相位连续。
 * @returns `{start, end, xfade}`，单位都是采样，`[start, end)` 半开；`xfade` 是
 *   交叉淡化长度（10~50 ms，且不超过循环区的 1/4，也不超过 start 之前可用的
 *   采样数，因为淡化要读 start 之前那一段）。找不到够像的一对（最佳相似度低于
 *   0.7），或者整段衰减快过 8 dB/s，返回 `null` —— 那是带衰减的声音，本来就
 *   该用自然衰减。
 */
export const findLoop = (
    channel: Float32Array, sampleRate: number, hintHz?: number
): {start: Frame; end: Frame; xfade: Frame} | null => {
    if (!(sampleRate > 0) || channel.length < sampleRate * 0.1) {
        return null;
    }

    const trimmed = trimSilence(channel);
    const body = trimmed.end - trimmed.start;
    if (body < sampleRate * 0.1) {
        return null;
    }

    let hz = hintHz && hintHz > 0 ? hintHz : 0;
    if (hz === 0) {
        const pitch = detectPitch(channel.subarray(trimmed.start, trimmed.end), sampleRate);
        if (!pitch) {
            return null;
        }
        hz = pitch.hz;
    }

    const period = sampleRate / hz;
    const minLoop = Math.max(MIN_PERIODS * period, MIN_LOOP_SECONDS * sampleRate);
    // 互相关窗口取一个周期（前后各半），并据此给两端留出余量。
    const half = Math.max(16, Math.round(period / 2));
    const guard = half + 1;

    // 后 2/3：前 1/3 还在起音和音色变化里，那里找到的"最像"到了持续段就不像了。
    const regionStart = trimmed.start + Math.floor(body / 3);
    const regionEnd = trimmed.end;
    const regionLength = regionEnd - regionStart;
    if (regionLength < minLoop + 2 * guard) {
        return null;
    }

    // 整体衰减太快就直接放弃：钢琴、拨弦这类声音循环起来是"嗡"的一声电子音，
    // 自然衰减好听得多（设计文档 §9.2 ③ 最后一段）。
    const third = Math.floor(regionLength / 3);
    const head = rms(channel, regionStart, regionStart + third);
    const tail = rms(channel, regionEnd - third, regionEnd);
    if (head > 0 && tail > 0) {
        const dropDb = 20 * Math.log10(head / tail);
        // 两段的重心相距 2/3 个区间，折成秒才好和"每秒掉几分贝"比。
        const seconds = ((2 / 3) * regionLength) / sampleRate;
        if (seconds > 0 && dropDb / seconds > MAX_DECAY_DB_PER_SEC) {
            return null;
        }
    }

    let best: {start: Frame; end: Frame; similarity: number; score: number} | null = null;

    let cursor = regionEnd - guard;
    for (let tries = 0; tries < MAX_END_CANDIDATES; tries++) {
        const end = findRising(channel, cursor, -1);
        if (end < 0 || end - minLoop < regionStart + guard) {
            break;
        }
        cursor = end - 1;

        // 候选起点：end 往前退整数个周期，再吸附到最近的上升零交叉上。
        const maxMultiple = Math.floor((end - regionStart - guard) / period);
        const minMultiple = Math.max(MIN_PERIODS, Math.ceil(minLoop / period));
        for (let m = minMultiple; m <= maxMultiple; m++) {
            const ideal = end - Math.round(m * period);
            const start = nearestRising(channel, ideal, period / 2);
            if (start < regionStart + guard || end - start < minLoop) {
                continue;
            }
            const similarity = correlate(channel, start, end, half);
            if (similarity <= 0) {
                continue;
            }
            // 周期对齐度：实际长度离最近的整数倍有多远，0.5 个周期 = 完全对不上。
            const phase = (end - start) / period;
            const align = 1 - 2 * Math.abs(phase - Math.round(phase));
            const score = similarity * (0.7 + 0.3 * align);
            if (!best || score > best.score) {
                best = {start, end, similarity, score};
            }
        }
    }

    if (!best || best.similarity < MIN_CORRELATION) {
        return null;
    }

    let xfade = Math.round(sampleRate * XFADE_SECONDS);
    xfade = clamp(
        xfade,
        Math.round(sampleRate * MIN_XFADE_SECONDS),
        Math.round(sampleRate * MAX_XFADE_SECONDS)
    );
    // 淡化窗口要读 start 之前的采样（跳回去的时候拿它和 end 之前那段对着淡），
    // 所以既受循环区长度限制，也受 start 前面还剩多少采样限制。
    xfade = Math.min(xfade, Math.floor((best.end - best.start) / 4), best.start - trimmed.start);
    return {start: best.start, end: best.end, xfade: Math.max(0, xfade)};
};
