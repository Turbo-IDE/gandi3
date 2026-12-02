/*
 * 短时傅里叶变换与它的逆（WOLA）。
 *
 * 频谱编辑的全部操作 —— 涂抹、衰减、修复、降噪、提取 —— 都发生在 stft() 的
 * 输出和 istft() 的输入之间。所以这一对函数的**唯一硬指标**是：中间什么都不改
 * 的时候，`istft(stft(x), x.length)` 必须逐样本等于 x（浮点误差量级）。这一条
 * 不成立，上面所有功能都是在往一块歪掉的地基上砌墙。
 *
 * 怎么保证（设计文档 §6.2）：
 *   - hop 恒为 size/4，**不做成可配的**。Hann 窗只有在 75% 重叠下才满足
 *     Σ w²(n - m·hop) = 1.5 这个常数条件；换个重叠率，加了合成窗之后的重建
 *     就会带上周期性的幅度起伏，而那种起伏听起来正是"金属味"。
 *   - 分析和合成**都**加 Hann 窗（WOLA，不是只在分析端加窗的 OLA）。合成端
 *     加窗是为了让被改动过的那一帧在拼接处平滑过渡；代价是归一化因子从 Σw
 *     变成 Σw²，这个除法在 istft 的最后一步。
 *   - 首尾各补一整个窗长的零，让第一个和最后一个采样也落在四个完整窗的覆盖
 *     范围内 —— 否则边缘的 Σw² 会掉到 1.5 以下，改动过的频谱在头尾会变轻。
 *
 * 归一化用的是**实际累加出来的** Σw² 曲线，不是硬编码的 1.5。多花一条数组的
 * 内存，换来的是即便帧数算错、或者以后真的要支持别的窗，重建也不会悄悄地偏。
 */

import type {StftParams} from '../types';
import {fft, hann, ifft} from './fft';

/** hop = size / HOP_DIVISOR。这个数是常量，见文件头。 */
const HOP_DIVISOR = 4;

/**
 * 归一化时 Σw² 的下限。
 *
 * 正常范围内 Σw² 恒为 1.5，只有补零区之外才会趋近 0。真除到 0 会把那里的
 * 数值噪声放大成爆音，所以钳一下。
 */
const NORM_FLOOR = 1e-6;

/**
 * 一段音频的完整频谱（幅度 + 相位）。
 *
 * `magnitude` 和 `phase` 都是 frames*bins 的**行优先**布局：一帧的所有频点
 * 连续存放，取第 f 帧第 k 个频点是 `data[f * bins + k]`。这样按时间切片是连续
 * 内存，而频谱编辑绝大多数操作都是按时间范围来的。
 *
 * 这是全精度的临时数据，一分钟单声道在 N=2048 下约 42 MB —— 只在当前操作的
 * 时间范围内算，用完就扔。显示用的是 Uint8 的 dB 图（`Spectrogram`），不是它。
 */
export interface Stft {
    frames: number;
    /** = size/2 + 1，含直流和奈奎斯特。 */
    bins: number;
    size: number;
    /** 恒等于 size/4。存在结构里是为了 istft 不必再拿 params。 */
    hop: number;
    /** frames*bins，行优先。非负。 */
    magnitude: Float32Array;
    /** frames*bins，行优先。弧度，范围 (-π, π]。 */
    phase: Float32Array;
}

const hopOf = (size: number): number => size / HOP_DIVISOR;

/**
 * 补零量：首尾各一整个窗长。
 *
 * 取 size 而不是 size/2（librosa 那种"居中"补法）是因为 size/2 只能保证窗**中心**
 * 落在信号头上，前 size/4 个采样的 Σw² 仍然不足 1.5。补满一个窗长，代价是多出
 * 三四帧，换来整段信号上归一化因子完全一致。
 */
const padOf = (size: number): number => size;

/**
 * 分析：逐帧加窗 → FFT → 拆成幅度和相位。
 *
 * @param channel 单声道采样。多声道请逐声道各调一次 —— 频谱编辑本来就是
 *                按声道做的，把它们混在一起会让相位互相污染。
 * @param params  窗口大小和采样率。hop 由 size 定死，params 里没有它。
 * @returns 新分配的 {@link Stft}。channel 不会被改动。
 *
 * 长度为 0 的输入返回一个 frames = 0 的空结果，而不是抛错 —— 调用方经常在
 * 拖选区，选空是常事。
 */
export const stft = (channel: Float32Array, params: StftParams): Stft => {
    const size = params.size;
    const hop = hopOf(size);
    const bins = (size >> 1) + 1;
    const length = channel.length;

    if (length <= 0) {
        return {
            frames: 0, bins, size, hop,
            magnitude: new Float32Array(0),
            phase: new Float32Array(0)
        };
    }

    const pad = padOf(size);
    const frames = frameCount(length, size, hop);

    const magnitude = new Float32Array(frames * bins);
    const phase = new Float32Array(frames * bins);

    const w = hann(size);
    // 每帧复用同一对缓冲：五千帧各分配一次 2048 点的数组，GC 的开销比 FFT 还大。
    const re = new Float32Array(size);
    const im = new Float32Array(size);

    for (let f = 0; f < frames; f++) {
        // 帧在**补零后**坐标系里的起点；减去 pad 才是原始采样的下标。
        const start = (f * hop) - pad;
        for (let n = 0; n < size; n++) {
            const i = start + n;
            re[n] = i >= 0 && i < length ? channel[i] * w[n] : 0;
            im[n] = 0;
        }

        fft(re, im);

        const row = f * bins;
        for (let k = 0; k < bins; k++) {
            const a = re[k];
            const b = im[k];
            magnitude[row + k] = Math.sqrt((a * a) + (b * b));
            phase[row + k] = Math.atan2(b, a);
        }
    }

    return {frames, bins, size, hop, magnitude, phase};
};

/**
 * 合成：幅度 + 相位 → IFFT → 加合成窗 → 重叠相加 → 除以 Σw²。
 *
 * @param data   {@link stft} 的输出，允许被改动过（这正是频谱编辑的用法）。
 * @param length 想要的采样数，通常就是原始 channel 的长度。补零区会被裁掉。
 * @returns 新分配的 Float32Array，长度恰好是 length。
 *
 * 累加器用 Float64：四帧叠加本身不算什么，但被大幅提升过的频点可以让单帧的
 * 量级差出几个数量级，用 Float32 累加会把小的那一份吃掉。
 */
export const istft = (data: Stft, length: number): Float32Array => {
    const out = new Float32Array(Math.max(0, length));
    if (data.frames <= 0 || out.length === 0) {
        return out;
    }

    const {size, hop, bins, frames, magnitude, phase} = data;
    const pad = padOf(size);
    const span = ((frames - 1) * hop) + size;

    const w = hann(size);
    const acc = new Float64Array(span);
    const norm = new Float64Array(span);
    const re = new Float32Array(size);
    const im = new Float32Array(size);

    const nyquist = size >> 1;

    for (let f = 0; f < frames; f++) {
        const row = f * bins;

        // 只存了一半频谱，另一半按厄米对称补回去 —— 少了它 IFFT 出来是复数，
        // 取实部等于把信号的幅度砍掉一半。
        for (let k = 0; k <= nyquist; k++) {
            const m = magnitude[row + k];
            const p = phase[row + k];
            const a = m * Math.cos(p);
            const b = m * Math.sin(p);
            re[k] = a;
            im[k] = b;
            if (k > 0 && k < nyquist) {
                re[size - k] = a;
                im[size - k] = -b;
            }
        }

        ifft(re, im);

        const start = f * hop;
        for (let n = 0; n < size; n++) {
            const wn = w[n];
            acc[start + n] += re[n] * wn;
            norm[start + n] += wn * wn;
        }
    }

    const count = Math.min(out.length, span - pad);
    for (let i = 0; i < count; i++) {
        const p = i + pad;
        out[i] = acc[p] / Math.max(norm[p], NORM_FLOOR);
    }
    return out;
};

/**
 * 一段长度为 length 的信号会切成几帧。
 *
 * 末尾要留够：最后一个采样也得被四个完整的窗盖住，所以帧起点必须能走到
 * 补零坐标系里最后一个采样的位置之后。
 */
const frameCount = (length: number, size: number, hop: number): number => {
    const pad = padOf(size);
    return Math.ceil((pad + length - 1) / hop) + 1;
};

/* ======================================================================
 * 换算
 *
 * 频谱上的一切位置都存成**帧号和频点号**（见 types.ts 的 SpectralRegion）：
 * 窗口大小是可以改的，改了 Hz 和秒的换算就跟着变，而存进 WAV 的操作表不该
 * 因为用户拖了一下"时间准 ←→ 频率准"滑块就全部失效。
 * ==================================================================== */

/**
 * 第 bin 个频点的中心频率。
 *
 * @param bin 频点号，0 是直流，size/2 是奈奎斯特。允许小数（画刻度时会插值）。
 */
export const binToHz = (bin: number, params: StftParams): number =>
    (bin * params.sampleRate) / params.size;

/**
 * 频率落在第几个频点上。
 *
 * @returns 小数频点号，**不取整**，也不钳到 [0, size/2] —— 取不取整由调用方
 *          按用途决定（画线要小数，索引数组要整数）。
 */
export const hzToBin = (hz: number, params: StftParams): number =>
    (hz * params.size) / params.sampleRate;

/**
 * 第 frame 帧对应原始信号的哪个采样。
 *
 * 取的是**窗中心**，不是窗起点：一帧代表的是它中间那一小段时间，画频谱和做
 * 命中测试都该按中心对齐，按起点对齐会让整张图向右偏半个窗。
 *
 * 由于首尾补了零，头几帧的中心是负数（它们盖住的是补零区）。这是对的，调用
 * 方按需要自己钳。
 */
export const frameToSample = (frame: number, params: StftParams): number => {
    const size = params.size;
    return (frame * hopOf(size)) - (size / 2);
};

/**
 * 第 sample 个采样落在第几帧上。{@link frameToSample} 的严格逆函数。
 *
 * @returns 小数帧号，不取整也不钳。
 */
export const sampleToFrame = (sample: number, params: StftParams): number => {
    const size = params.size;
    return (sample + (size / 2)) / hopOf(size);
};
