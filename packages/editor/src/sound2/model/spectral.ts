/*
 * 频谱操作：区域 → 遮罩 → 改幅度。
 *
 * 频谱编辑在数据上其实只有两步（设计文档 §6.2、§6.4）：先把用户画的那一块变成一张
 * frames*bins 的 0~1 遮罩，再拿遮罩去乘 STFT 的幅度。整个模块的成败在两件事上：
 *
 * 1. **相位分三档**。衰减 / 静音 / 增益**一个字节都不动相位** —— 只改幅度、原样重叠
 *    相加，重建是零伪影的，这是 90% 的用例。只有修复（要凭空造内容）才需要推相位，
 *    那部分在 dsp/repair.ts。
 * 2. **羽化默认 3，不是 0**。硬边缘的遮罩等于给信号乘一个矩形窗，频域上那是一个
 *    sinc，听起来就是"叮"的金属味。羽化就是把这个矩形窗磨圆。
 *
 * 这里全部是纯计算，不碰 DOM 也不碰 AudioContext —— 它整个跑在 Worker 里。
 */

import type {BrushStroke, SpectralOp, SpectralRegion, StftParams} from './types';
import type {Stft} from './dsp/stft';
import {hzToBin} from './dsp/stft';
import type {MaskBounds} from './dsp/repair';
import {emptyBounds, includeBounds, isEmptyBounds, repairRegion} from './dsp/repair';

/** dB → 幅度倍率的指数底：10^(db/20) = e^(db * LN10/20)。exp 比 pow 快，逐格算值得。 */
const DB_TO_EXP = Math.LN10 / 20;

/** 没写 amountDb 时的衰减量。工具浮条上的默认位置就是这里（设计文档 §6.4）。 */
const DEFAULT_ATTENUATE_DB = -18;

/** 没写 amountDb 时的提升量。提升给小一点，+6 dB 已经很明显了。 */
const DEFAULT_GAIN_DB = 6;

/* ======================================================================
 * 遮罩
 * ==================================================================== */

/** 遮罩 + 它的外接矩形。外接矩形不对外，但内部每一步都靠它省循环。 */
interface Mask {
    data: Float32Array;
    bounds: MaskBounds;
}

/**
 * 把一块选区变成 frames*bins 的 0~1 遮罩，行优先（一帧的所有频点连续）。
 *
 * 四种选区各有各的算法，但出来的东西是同一个：0 = 完全不动，1 = 完全生效，中间是
 * 羽化过渡。所有动作都只认这张遮罩，所以加一种新选区不用动任何动作的代码。
 *
 * @param region  选区。单位是**帧号和频点号**，不是秒和赫兹（谐波选择除外，它存 Hz）。
 * @param frames  帧数。
 * @param bins    每帧频点数，= size/2+1。
 * @param params  STFT 参数，谐波选择要用它把 Hz 换成频点。
 * @param feather 羽化半径，单位是帧 / 频点。**给 0 会出金属味伪影**，默认给 3。
 */
export const regionMask = (
    region: SpectralRegion, frames: number, bins: number,
    params: StftParams, feather: number
): Float32Array => buildMask(region, frames, bins, params, feather).data;

/** 内部版：连外接矩形一起给出来。 */
const buildMask = (
    region: SpectralRegion, frames: number, bins: number,
    params: StftParams, feather: number
): Mask => {
    const data = new Float32Array(frames * bins);
    const bounds = emptyBounds();
    if (frames <= 0 || bins <= 0) {
        return {data, bounds};
    }

    switch (region.type) {
        case 'rect':
            rectMask(data, frames, bins, region, bounds);
            break;
        case 'lasso':
            lassoMask(data, frames, bins, region.polygon, bounds);
            break;
        case 'brush':
            brushMask(data, frames, bins, region.strokes, bounds);
            break;
        case 'harmonic':
            harmonicMask(data, frames, bins, region, params, bounds);
            break;
    }

    const radius = Math.round(feather);
    if (radius > 0 && !isEmptyBounds(bounds)) {
        // 先把矩形撑开，模糊才有地方往外渗；顺序反了羽化会被自己的边界切掉。
        includeBounds(
            bounds,
            clampInt(bounds.t0 - radius, 0, frames - 1),
            clampInt(bounds.t1 + radius, 0, frames - 1),
            clampInt(bounds.b0 - radius, 0, bins - 1),
            clampInt(bounds.b1 + radius, 0, bins - 1)
        );
        featherMask(data, bins, bounds, radius);
    }
    return {data, bounds};
};

/** 矩形选区：框内全 1。t0/t1、f0/f1 允许反着给（用户从右下往左上拉）。 */
const rectMask = (
    data: Float32Array, frames: number, bins: number,
    region: Extract<SpectralRegion, {type: 'rect'}>, bounds: MaskBounds
): void => {
    const t0 = Math.round(Math.min(region.t0, region.t1));
    const t1 = Math.round(Math.max(region.t0, region.t1));
    const b0 = Math.round(Math.min(region.f0, region.f1));
    const b1 = Math.round(Math.max(region.f0, region.f1));
    if (t1 < 0 || t0 > frames - 1 || b1 < 0 || b0 > bins - 1) {
        return;
    }
    const ct0 = clampInt(t0, 0, frames - 1);
    const ct1 = clampInt(t1, 0, frames - 1);
    const cb0 = clampInt(b0, 0, bins - 1);
    const cb1 = clampInt(b1, 0, bins - 1);
    for (let t = ct0; t <= ct1; t++) {
        data.fill(1, (t * bins) + cb0, (t * bins) + cb1 + 1);
    }
    includeBounds(bounds, ct0, ct1, cb0, cb1);
};

/**
 * 套索：多边形内全 1，射线法判内外。
 *
 * 只在多边形的外接矩形里逐格测试 —— 套索通常只圈住整张图的百分之几，扫全图会把
 * 一次几十毫秒的操作变成几秒。
 */
const lassoMask = (
    data: Float32Array, frames: number, bins: number,
    polygon: Float32Array, bounds: MaskBounds
): void => {
    const n = polygon.length >> 1;
    if (n < 3) {
        return;
    }
    let minT = Infinity;
    let maxT = -Infinity;
    let minB = Infinity;
    let maxB = -Infinity;
    for (let i = 0; i < n; i++) {
        const x = polygon[i * 2];
        const y = polygon[(i * 2) + 1];
        minT = Math.min(minT, x);
        maxT = Math.max(maxT, x);
        minB = Math.min(minB, y);
        maxB = Math.max(maxB, y);
    }
    if (maxT < 0 || minT > frames - 1 || maxB < 0 || minB > bins - 1) {
        return;
    }
    const t0 = clampInt(Math.floor(minT), 0, frames - 1);
    const t1 = clampInt(Math.ceil(maxT), 0, frames - 1);
    const b0 = clampInt(Math.floor(minB), 0, bins - 1);
    const b1 = clampInt(Math.ceil(maxB), 0, bins - 1);

    let touched = false;
    for (let t = t0; t <= t1; t++) {
        const row = t * bins;
        for (let bin = b0; bin <= b1; bin++) {
            if (pointInPolygon(t, bin, polygon, n)) {
                data[row + bin] = 1;
                touched = true;
            }
        }
    }
    if (touched) {
        includeBounds(bounds, t0, t1, b0, b1);
    }
};

/** 射线法。顶点正好落在测试点的水平线上时靠 `>` 的严格性避免重复计数。 */
const pointInPolygon = (px: number, py: number, poly: Float32Array, n: number): boolean => {
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = poly[i * 2];
        const yi = poly[(i * 2) + 1];
        const xj = poly[j * 2];
        const yj = poly[(j * 2) + 1];
        if ((yi > py) !== (yj > py) &&
            px < (((xj - xi) * (py - yi)) / (yj - yi)) + xi) {
            inside = !inside;
        }
    }
    return inside;
};

/**
 * 画笔：每一笔沿路径盖一串软边圆。
 *
 * 一笔之内取 max，笔与笔之间累加后 clamp。分开处理是有原因的：路径上相邻的采样点
 * 必然互相重叠，一笔之内累加的话，指针走得慢的地方（拐弯、停顿）会莫名其妙比别处
 * 黑一大截；而 types.ts 又说了重复涂抹要加深 —— 那是笔与笔之间的事。
 */
const brushMask = (
    data: Float32Array, frames: number, bins: number,
    strokes: BrushStroke[], bounds: MaskBounds
): void => {
    for (const stroke of strokes) {
        stampStroke(data, frames, bins, stroke, bounds);
    }
};

const stampStroke = (
    data: Float32Array, frames: number, bins: number,
    stroke: BrushStroke, bounds: MaskBounds
): void => {
    const pts = stroke.points;
    const n = pts.length >> 1;
    if (n === 0) {
        return;
    }
    // 半径给 0 的话一笔什么都盖不到，兜个底：半格。
    const rf = Math.max(0.5, stroke.radiusFrames);
    const rb = Math.max(0.5, stroke.radiusBins);
    const strength = Math.max(0, Math.min(1, stroke.strength));
    if (strength <= 0) {
        return;
    }

    let minT = Infinity;
    let maxT = -Infinity;
    let minB = Infinity;
    let maxB = -Infinity;
    for (let i = 0; i < n; i++) {
        minT = Math.min(minT, pts[i * 2]);
        maxT = Math.max(maxT, pts[i * 2]);
        minB = Math.min(minB, pts[(i * 2) + 1]);
        maxB = Math.max(maxB, pts[(i * 2) + 1]);
    }
    if (maxT + rf < 0 || minT - rf > frames - 1 || maxB + rb < 0 || minB - rb > bins - 1) {
        return;
    }
    const t0 = clampInt(Math.floor(minT - rf), 0, frames - 1);
    const t1 = clampInt(Math.ceil(maxT + rf), 0, frames - 1);
    const b0 = clampInt(Math.floor(minB - rb), 0, bins - 1);
    const b1 = clampInt(Math.ceil(maxB + rb), 0, bins - 1);
    const w = b1 - b0 + 1;
    const local = new Float32Array((t1 - t0 + 1) * w);

    for (let i = 0; i < n; i++) {
        const x = pts[i * 2];
        const y = pts[(i * 2) + 1];
        stampDisc(local, w, t0, t1, b0, b1, x, y, rf, rb, strength);
        if (i + 1 >= n) {
            break;
        }
        // 指针事件会跳点，两点之间按半个半径的步长补上，否则快速拖动会画成一串珠子。
        const nx = pts[(i + 1) * 2];
        const ny = pts[((i + 1) * 2) + 1];
        const dist = Math.hypot((nx - x) / rf, (ny - y) / rb);
        const steps = Math.ceil(dist * 2);
        for (let s = 1; s < steps; s++) {
            const a = s / steps;
            stampDisc(
                local, w, t0, t1, b0, b1,
                x + ((nx - x) * a), y + ((ny - y) * a), rf, rb, strength
            );
        }
    }

    for (let t = t0; t <= t1; t++) {
        const row = t * bins;
        const lrow = (t - t0) * w;
        for (let bin = b0; bin <= b1; bin++) {
            const v = local[lrow + (bin - b0)];
            if (v > 0) {
                const sum = data[row + bin] + v;
                data[row + bin] = sum > 1 ? 1 : sum;
            }
        }
    }
    includeBounds(bounds, t0, t1, b0, b1);
};

/** 盖一个软边椭圆（时间和频率两个方向半径不同），中心最浓、边缘归零。 */
const stampDisc = (
    local: Float32Array, w: number,
    t0: number, t1: number, b0: number, b1: number,
    cx: number, cy: number, rf: number, rb: number, strength: number
): void => {
    const lo = clampInt(Math.floor(cx - rf), t0, t1);
    const hi = clampInt(Math.ceil(cx + rf), t0, t1);
    const blo = clampInt(Math.floor(cy - rb), b0, b1);
    const bhi = clampInt(Math.ceil(cy + rb), b0, b1);
    for (let t = lo; t <= hi; t++) {
        const dt = (t - cx) / rf;
        const lrow = (t - t0) * w;
        for (let bin = blo; bin <= bhi; bin++) {
            const db = (bin - cy) / rb;
            const d2 = (dt * dt) + (db * db);
            if (d2 >= 1) {
                continue;
            }
            // smoothstep 而不是线性：两端导数为 0，笔画边缘不会留下一圈能看见的折线。
            const f = 1 - Math.sqrt(d2);
            const v = strength * f * f * (3 - (2 * f));
            const idx = lrow + (bin - b0);
            if (v > local[idx]) {
                local[idx] = v;
            }
        }
    }
};

/**
 * 谐波选择：基频和它的前 count 个泛音，各占 ±widthCents 音分。
 *
 * **带宽按音分不按 Hz**：真实乐器的泛音从来不是严格的整数倍（弦有劲度、管有端修
 * 正），偏差是按比例走的，所以第 12 个泛音的绝对偏差是基频的十几倍。用固定 Hz 的
 * 带宽，高次泛音必然选不中 —— 而那正是"这一个音消失得干不干净"的关键。
 */
const harmonicMask = (
    data: Float32Array, frames: number, bins: number,
    region: Extract<SpectralRegion, {type: 'harmonic'}>, params: StftParams, bounds: MaskBounds
): void => {
    const t0 = clampInt(Math.round(Math.min(region.t0, region.t1)), 0, frames - 1);
    const t1 = clampInt(Math.round(Math.max(region.t0, region.t1)), 0, frames - 1);
    if (region.hz <= 0 || Math.max(region.t0, region.t1) < 0 ||
        Math.min(region.t0, region.t1) > frames - 1) {
        return;
    }
    const nyquist = params.sampleRate / 2;
    const ratio = Math.pow(2, Math.abs(region.widthCents) / 1200);
    // count 是"泛音个数"，基频自己另算一份，所以是 count+1 条。
    const partials = Math.max(0, Math.floor(region.count)) + 1;

    for (let n = 1; n <= partials; n++) {
        const hz = region.hz * n;
        if (hz >= nyquist) {
            break;
        }
        const b0 = clampInt(Math.floor(hzToBin(hz / ratio, params)), 0, bins - 1);
        const b1 = clampInt(Math.ceil(hzToBin(hz * ratio, params)), 0, bins - 1);
        for (let t = t0; t <= t1; t++) {
            data.fill(1, (t * bins) + b0, (t * bins) + b1 + 1);
        }
        includeBounds(bounds, t0, t1, b0, b1);
    }
};

/**
 * 羽化：对遮罩做可分离的高斯模糊，半径 = feather。
 *
 * 可分离（先沿频点、再沿帧）是必须的：二维核在 r=5 时是 121 次乘法，拆成两次一维
 * 只要 22 次。频点方向先做，因为那个方向的内存是连续的。
 */
const featherMask = (
    data: Float32Array, bins: number, b: MaskBounds, radius: number
): void => {
    const kernel = gaussKernel(radius);
    const w = b.b1 - b.b0 + 1;
    const h = b.t1 - b.t0 + 1;
    const tmp = new Float32Array(w * h);

    for (let t = b.t0; t <= b.t1; t++) {
        const row = t * bins;
        const lrow = (t - b.t0) * w;
        for (let bin = b.b0; bin <= b.b1; bin++) {
            let acc = 0;
            for (let k = -radius; k <= radius; k++) {
                const s = bin + k;
                if (s >= 0 && s < bins) {
                    acc += kernel[k + radius] * data[row + s];
                }
            }
            tmp[lrow + (bin - b.b0)] = acc;
        }
    }
    // 沿帧方向。矩形外面的遮罩必然是 0（上面已经把矩形撑开过 radius 了），所以
    // 落在 tmp 之外的抽头直接当 0，不用回头读 data。
    for (let t = b.t0; t <= b.t1; t++) {
        const row = t * bins;
        for (let bin = b.b0; bin <= b.b1; bin++) {
            let acc = 0;
            for (let k = -radius; k <= radius; k++) {
                const s = t + k;
                if (s >= b.t0 && s <= b.t1) {
                    acc += kernel[k + radius] * tmp[((s - b.t0) * w) + (bin - b.b0)];
                }
            }
            data[row + bin] = acc;
        }
    }
};

/** 归一化的一维高斯核，σ = radius/2（核截到 ±2σ，尾巴丢掉的能量可以忽略）。 */
const gaussKernel = (radius: number): Float32Array => {
    const sigma = Math.max(0.5, radius / 2);
    const k = new Float32Array((radius * 2) + 1);
    let sum = 0;
    for (let i = -radius; i <= radius; i++) {
        const v = Math.exp(-(i * i) / (2 * sigma * sigma));
        k[i + radius] = v;
        sum += v;
    }
    for (let i = 0; i < k.length; i++) {
        k[i] /= sum;
    }
    return k;
};

const clampInt = (v: number, lo: number, hi: number): number =>
    (v < lo ? lo : (v > hi ? hi : v)) | 0;

/* ======================================================================
 * 动作
 * ==================================================================== */

/**
 * 按操作表原地改 `data`。
 *
 * 操作按顺序叠加（后一条看到的是前一条改完的结果），因为操作表是非破坏的：文档里
 * 存的就是这张表，每次重放都从原始音频重新走一遍（设计文档 D3）。
 *
 * **`extract` 在这里只做减法** —— 被提取出去的那份内容已经是声音列表里的另一个资源
 * 了，重放操作表时本体只需要剩下的部分。要拿那份内容本身，用 `extractOp`。
 *
 * @param data   STFT 数据，magnitude（以及 repair 时的 phase）会被改。
 * @param ops    操作表。
 * @param params STFT 参数，谐波选区要用。
 */
export const applyOps = (data: Stft, ops: SpectralOp[], params: StftParams): void => {
    for (const op of ops) {
        const mask = buildMask(op.region, data.frames, data.bins, params, op.feather);
        if (isEmptyBounds(mask.bounds)) {
            continue;
        }
        switch (op.action) {
            case 'attenuate':
                scaleMagnitude(data, mask, op.amountDb ?? DEFAULT_ATTENUATE_DB);
                break;
            case 'gain':
                scaleMagnitude(data, mask, op.amountDb ?? DEFAULT_GAIN_DB);
                break;
            case 'silence':
            case 'extract':
                cutMagnitude(data, mask);
                break;
            case 'repair':
                repairRegion(data, mask.data, mask.bounds);
                break;
        }
    }
};

/**
 * 取出被选中的那部分，返回一个新的 Stft；**同时从 `data` 里把它减掉**。
 *
 * 这就是"提取为新声音"（设计文档 §6.4）：手动版的人声伴奏分离。返回的那份相位是
 * 原样照抄的 —— 幅度分家、相位共用，两份加起来才等于原信号。
 *
 * 减法已经在这里做完了，**同一条 op 不要再交给 `applyOps`**，那会减两遍。
 *
 * @param data   STFT 数据，会被原地改（减掉被选中的部分）。
 * @param op     操作，只看它的 region 和 feather，action 忽略。
 * @param params STFT 参数。
 * @returns 被选中的那部分，尺寸和 `data` 一样，没选中的地方幅度为 0。
 */
export const extractOp = (data: Stft, op: SpectralOp, params: StftParams): Stft => {
    const mask = buildMask(op.region, data.frames, data.bins, params, op.feather);
    const magnitude = new Float32Array(data.magnitude.length);
    // 相位整份照抄：没选中的地方幅度是 0，相位是什么都不影响重建，但 istft 要读它。
    const phase = new Float32Array(data.phase);
    const bins = data.bins;

    if (!isEmptyBounds(mask.bounds)) {
        for (let t = mask.bounds.t0; t <= mask.bounds.t1; t++) {
            const row = t * bins;
            for (let bin = mask.bounds.b0; bin <= mask.bounds.b1; bin++) {
                const i = row + bin;
                const m = mask.data[i] > 1 ? 1 : mask.data[i];
                if (m <= 0) {
                    continue;
                }
                magnitude[i] = data.magnitude[i] * m;
                data.magnitude[i] *= 1 - m;
            }
        }
    }
    return {
        frames: data.frames, bins: data.bins, size: data.size, hop: data.hop,
        magnitude, phase
    };
};

/**
 * 幅度乘一个 dB 量，遮罩值当"生效多少"。
 *
 * 在 **dB 上**插值而不是在倍率上：羽化边缘听起来才是均匀过渡的，人耳对响度是对数
 * 感知的。相位一个字节都不动 —— 这条路径的重建是零伪影的。
 */
const scaleMagnitude = (data: Stft, mask: Mask, db: number): void => {
    const bins = data.bins;
    const mag = data.magnitude;
    for (let t = mask.bounds.t0; t <= mask.bounds.t1; t++) {
        const row = t * bins;
        for (let bin = mask.bounds.b0; bin <= mask.bounds.b1; bin++) {
            const i = row + bin;
            const m = mask.data[i] > 1 ? 1 : mask.data[i];
            if (m > 0) {
                mag[i] *= Math.exp(m * db * DB_TO_EXP);
            }
        }
    }
};

/** 幅度按遮罩挖掉（静音 / 提取的减法）。同样不动相位。 */
const cutMagnitude = (data: Stft, mask: Mask): void => {
    const bins = data.bins;
    const mag = data.magnitude;
    for (let t = mask.bounds.t0; t <= mask.bounds.t1; t++) {
        const row = t * bins;
        for (let bin = mask.bounds.b0; bin <= mask.bounds.b1; bin++) {
            const i = row + bin;
            const m = mask.data[i] > 1 ? 1 : mask.data[i];
            if (m > 0) {
                mag[i] *= 1 - m;
            }
        }
    }
};
