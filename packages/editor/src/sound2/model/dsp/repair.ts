/*
 * 频谱修复：把被选中的那块"洞"用时间上的左右邻帧补回去。
 *
 * 这是频谱编辑的招牌功能（设计文档 §6.2）。衰减 / 静音只乘幅度就完事了，修复不行 ——
 * 挖掉一块再原样重叠相加，洞的位置会留下一段听得出来的空白。要让它听不出来，幅度得
 * 从洞两侧插值补上，相位得接着洞左边最后一帧继续往前推。
 *
 * **相位为什么不能插值**：相位是绕圈的角度，两帧之间差多少取决于这个频点的频率，
 * 对角度做线性插值会得到一段频率错乱的信号（听起来像"咕"的一声）。正确做法是按理论
 * 推进量 `2π·k·hop/size` 每帧累加 —— 那正是一个频率恰好落在第 k 个频点上的正弦波，
 * 一帧之内相位该走的量。
 *
 * 这个文件只管"怎么填"，"填哪里"（遮罩）由 model/spectral.ts 算好交进来。
 */

import type {Stft} from './stft';

/** 2π，相位换算到处要用。 */
const TWO_PI = Math.PI * 2;

/**
 * 一张遮罩上非零内容的外接矩形（闭区间，单位是帧号和频点号）。
 *
 * 遮罩本身是 frames*bins 的大数组，但一次操作通常只碰到其中很小一块。带着这个矩形
 * 走，修复和羽化就都只在这一块里循环，不用扫全图。
 *
 * 定义在这里而不是 spectral.ts，是为了让依赖方向只有一条：spectral → repair。
 */
export interface MaskBounds {
    t0: number;
    t1: number;
    b0: number;
    b1: number;
}

/** 空矩形：t0 > t1 表示"什么都没选中"。 */
export const emptyBounds = (): MaskBounds => ({t0: 1, t1: 0, b0: 1, b1: 0});

/** 矩形是不是空的。空矩形上的任何循环都会自然地一次都不执行，但早退更省事。 */
export const isEmptyBounds = (b: MaskBounds): boolean => b.t0 > b.t1 || b.b0 > b.b1;

/**
 * 把一块区域并进外接矩形。
 *
 * 传进来的边界必须已经 clamp 到网格内 —— 这里不做范围检查，因为每个遮罩生成器
 * 本来就要 clamp 一次，做两遍只是浪费。
 */
export const includeBounds = (
    b: MaskBounds, t0: number, t1: number, b0: number, b1: number
): void => {
    if (t0 > t1 || b0 > b1) {
        return;
    }
    if (isEmptyBounds(b)) {
        b.t0 = t0;
        b.t1 = t1;
        b.b0 = b0;
        b.b1 = b1;
        return;
    }
    if (t0 < b.t0) {
        b.t0 = t0;
    }
    if (t1 > b.t1) {
        b.t1 = t1;
    }
    if (b0 < b.b0) {
        b.b0 = b0;
    }
    if (b1 > b.b1) {
        b.b1 = b1;
    }
};

/**
 * 修复遮罩覆盖的区域，**原地改** `data`。
 *
 * 逐频点扫过去，遮罩连续非零的一段就是一个"洞"：
 *   - 幅度从洞左右两侧的邻帧线性插值（跨过整个洞，不是逐帧向内填），再按遮罩值
 *     和原幅度混合 —— 羽化边缘上遮罩不到 1，那里应该是"改一点点"而不是全换掉。
 *   - 相位从洞左边最后一帧接着推进；洞顶到了信号开头就反过来从右边倒推。
 *
 * @param data   STFT 数据，magnitude 和 phase 都会被改。
 * @param mask   frames*bins 的 0~1 遮罩，行优先，和 data 同尺寸。
 * @param bounds 遮罩非零内容的外接矩形，只在这块里干活。
 */
export const repairRegion = (data: Stft, mask: Float32Array, bounds: MaskBounds): void => {
    if (isEmptyBounds(bounds)) {
        return;
    }
    const bins = data.bins;
    // 一帧之内，第 k 个频点的相位该走多少：2π·k·hop/size。
    const advanceBase = (TWO_PI * data.hop) / data.size;
    for (let bin = bounds.b0; bin <= bounds.b1; bin++) {
        const advance = advanceBase * bin;
        let t = bounds.t0;
        while (t <= bounds.t1) {
            if (mask[(t * bins) + bin] <= 0) {
                t++;
                continue;
            }
            // 这一段连续非零就是一个洞。遮罩在 bounds 外面必然是 0，所以洞不会
            // 越过 bounds 的边 —— 除非它本来就顶到了信号的头或尾。
            let end = t;
            while (end + 1 <= bounds.t1 && mask[((end + 1) * bins) + bin] > 0) {
                end++;
            }
            fillHole(data, mask, bin, t, end, advance);
            t = end + 1;
        }
    }
};

/**
 * 填一个洞：[from, to] 这几帧，第 bin 个频点。
 *
 * 两侧的锚点取洞外面紧邻的那一帧。只有一侧有（洞顶到了信号边界）就用那一侧的值当
 * 常数；两侧都没有（整条频点都被选中）就填成静音 —— 没有任何可以参考的内容，硬编
 * 一个值只会凭空造出一个音。
 */
const fillHole = (
    data: Stft, mask: Float32Array, bin: number, from: number, to: number, advance: number
): void => {
    const {frames, bins, magnitude, phase} = data;
    const left = from - 1;
    const right = to + 1;
    const hasLeft = left >= 0;
    const hasRight = right < frames;
    const magLeft = hasLeft
        ? magnitude[(left * bins) + bin]
        : (hasRight ? magnitude[(right * bins) + bin] : 0);
    const magRight = hasRight ? magnitude[(right * bins) + bin] : magLeft;
    const span = right - left;

    for (let t = from; t <= to; t++) {
        const i = (t * bins) + bin;
        const m = mask[i] > 1 ? 1 : mask[i];
        const a = span > 0 ? (t - left) / span : 0.5;
        const target = magLeft + ((magRight - magLeft) * a);
        magnitude[i] = (magnitude[i] * (1 - m)) + (target * m);

        // 相位不做混合：角度的加权平均没有意义（179° 和 -179° 平均出来是 0°）。
        // 洞的中心换成推进出来的相位，羽化边缘保留原相位，交界处靠幅度已经压得很
        // 低了，听不出接缝。
        if (m >= 0.5) {
            if (hasLeft) {
                phase[i] = wrapPhase(phase[(left * bins) + bin] + (advance * (t - left)));
            } else if (hasRight) {
                phase[i] = wrapPhase(phase[(right * bins) + bin] - (advance * (right - t)));
            }
        }
    }
};

/**
 * 把相位折回 (-π, π]。
 *
 * 数学上不折也一样（sin/cos 是周期的），但洞长一点累加值就会涨到几千弧度，
 * float32 在那个量级上精度只剩几度，折一下这个误差就没了。
 */
const wrapPhase = (p: number): number => p - (TWO_PI * Math.round(p / TWO_PI));
