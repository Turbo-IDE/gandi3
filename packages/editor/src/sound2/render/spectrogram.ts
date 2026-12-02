/*
 * 频谱图绘制（设计文档 §6.3）。
 *
 * 这个文件干两件事：
 *   1. 把 `Spectrogram` 那张 Uint8 的 dB 图贴到 canvas 上，一次 `putImageData`；
 *   2. 导出纵轴/横轴的换算函数，给 UI 做刻度和命中测试 —— UI 不要自己再算一遍，
 *      两份坐标换算迟早会走散。
 *
 * 三条不显然的取舍：
 *
 * **逐像素填 ImageData，不逐点 fillRect。** 一屏 1200×400 CSS 像素在 dpr 2 下是
 * 192 万个点，逐点 fillRect 光是 canvas 状态切换就是几百毫秒。
 *
 * **多帧/多频点落进一个像素时取最大值，不取平均。** 平均会把瞬态抹平：一个咔哒
 * 声只占一两帧，跟旁边几十帧一平均就没了，而频谱编辑要看的恰恰是那道竖条。
 *
 * **纵轴默认对数，一个八度等距。** 这样频谱的纵轴和钢琴卷帘的半音纵轴天然对齐，
 * 设计文档 §6.6 的"描图纸"全靠这一条（见 {@link midiPitchViewport}）。
 */

import {binToHz, frameToSample, hzToBin, sampleToFrame} from '../model/dsp/stft';
import type {
    BrushStroke, Midi, Palette, PitchViewport, SpectralRegion, Spectrogram, StftParams,
    TimeViewport
} from '../model/types';

/**
 * 画一屏频谱要的全部东西。
 *
 * - `view.from`/`view.to` 的单位是 **STFT 帧号**（不是秒，也不是采样号）——
 *   `SpectralRegion` 的 `t0`/`t1` 就是帧号，两边用同一套单位才不用到处换算。窗口
 *   大小一改，帧号的物理含义跟着变，这是对的：数据和视口是一起变的。
 *   要在时间刻度上写秒，用 {@link secondsAtFrame} / {@link frameAtSeconds}，别自己
 *   拿 `frame * hop / sampleRate` 算 —— STFT 首尾补了零，第 0 帧的窗中心是负的。
 * - `pitch` 的单位取决于 `logScale`：对数模式下 `lo`/`hi` 是**频率的 log2 值**
 *   （log2(20 Hz) ≈ 4.32，log2(20 kHz) ≈ 14.29），线性模式下是**频点号**。
 *   两种模式下都是"底部 = lo，顶部 = hi"。
 * - `floorDb`/`ceilDb` 是设计文档 §6.3 那两个动态范围滑块。它们只改**显示**的
 *   映射，不需要重新分析音频 —— 拖滑块时重跑一遍 STFT 是几百毫秒，而重贴一次
 *   图是几毫秒。不给就用 `data.minDb`/`data.maxDb`（即原样显示）。
 */
export interface SpectrogramOpts {
    data: Spectrogram;
    view: TimeViewport;
    pitch: PitchViewport;
    palette: Palette;
    logScale: boolean;
    region?: SpectralRegion | null;
    /** 播放头位置，单位同 `view`（帧号）。 */
    playhead?: number | null;
    /** 显示用的底噪门限，dB。默认 `data.minDb`。 */
    floorDb?: number;
    /** 显示用的上限，dB。默认 `data.maxDb`。 */
    ceilDb?: number;
}

/* 对数轴在 bin 0（直流）上是 -∞。钳到一个极小的正频点号，换算就处处有定义了；
 * 代价是 bin < MIN_BIN 的往返不成立，而那个区间在屏幕上根本不存在。 */
const MIN_BIN = 1e-6;

/* ======================================================================
 * 坐标换算
 *
 * 全部是纯函数，UI 做命中测试直接用。四个方向都给，因为画刻度要"频率 → y"，
 * 而点击要"y → 频率"，UI 自己求逆一定会跟这里的钳位规则不一致。
 * ==================================================================== */

/**
 * 帧号 → CSS 像素 x。
 *
 * @param frame 帧号，允许小数和越界（越界返回画布外的 x，调用方自己钳）。
 */
export const xAtFrame = (frame: number, view: TimeViewport): number => {
    const span = view.to - view.from;
    return span === 0 ? 0 : ((frame - view.from) / span) * view.width;
};

/** CSS 像素 x → 帧号。{@link xAtFrame} 的逆函数，返回小数，不取整不钳位。 */
export const frameAtX = (x: number, view: TimeViewport): number =>
    view.from + ((x / (view.width || 1)) * (view.to - view.from));

/**
 * 帧号 → 秒。时间刻度上写 `0:03` 用它。
 *
 * 走 `frameToSample`（窗中心，不是窗起点）再除采样率。**开头几帧会算出负数秒**：
 * STFT 首尾各补了半个窗的零，第 0 帧的窗中心落在补零区。画刻度时从 0 秒起画就行，
 * 不要把负的那一小段当成 bug 去"修正"，那会让整张图向右偏半个窗。
 */
export const secondsAtFrame = (frame: number, data: Spectrogram): number =>
    frameToSample(frame, paramsOf(data)) / data.sampleRate;

/** 秒 → 帧号。{@link secondsAtFrame} 的逆函数，返回小数，不取整不钳位。 */
export const frameAtSeconds = (seconds: number, data: Spectrogram): number =>
    sampleToFrame(seconds * data.sampleRate, paramsOf(data));

/**
 * 频点号 → CSS 像素 y（0 在顶部）。
 *
 * 对数模式下 bin 0 没有位置（log2(0) = -∞），会被钳到 {@link MIN_BIN}，得到一个
 * 很大的 y —— 也就是"在屏幕下方很远的地方"，画出来自然看不见，这是想要的。
 */
export const yAtBin = (bin: number, o: SpectrogramOpts): number => {
    const {lo, hi, height} = o.pitch;
    const span = hi - lo;
    return span === 0 ? 0 : ((hi - axisOf(bin, o)) / span) * height;
};

/** CSS 像素 y → 频点号。{@link yAtBin} 的逆函数，返回小数，不取整不钳位。 */
export const binAtY = (y: number, o: SpectrogramOpts): number => {
    const {lo, hi, height} = o.pitch;
    return binOfAxis(hi - ((y / (height || 1)) * (hi - lo)), o);
};

/** 频率 → CSS 像素 y。画 Hz 刻度和音名刻度用。 */
export const yAtHz = (hz: number, o: SpectrogramOpts): number =>
    yAtBin(hzToBin(hz, paramsOf(o.data)), o);

/** CSS 像素 y → 频率。鼠标停在哪个频率上、谐波选择点了哪个基频，都用它。 */
export const hzAtY = (y: number, o: SpectrogramOpts): number =>
    binToHz(binAtY(y, o), paramsOf(o.data));

/**
 * 用一段频率范围拼一个 `PitchViewport`。
 *
 * UI 想的是"我要看 20 Hz 到 16 kHz"，而不是"lo = 4.32"。缩放、平移都在这里换算
 * 成轴坐标，UI 不用关心当前是对数还是线性。
 *
 * @param loHz 底部频率，必须 > 0（对数轴上 0 Hz 无意义）。
 * @param hiHz 顶部频率。
 */
export const pitchViewportFor = (
    loHz: number, hiHz: number, height: number, logScale: boolean, data: Spectrogram
): PitchViewport => {
    const params = paramsOf(data);
    const lo = Math.max(1e-6, loHz);
    const hi = Math.max(lo * 1.000001, hiHz);
    return logScale
        ? {lo: Math.log2(lo), hi: Math.log2(hi), height}
        : {lo: hzToBin(lo, params), hi: hzToBin(hi, params), height};
};

/**
 * 用一段 MIDI 音高范围拼一个**对数**频谱视口。
 *
 * 这是设计文档 §6.6 "频谱当描图纸"的关键：卷帘的纵轴是半音等距，对数频谱的纵轴
 * 是八度等距，两者只差一个线性变换。卷帘那边把自己的 `PitchViewport`（单位是
 * MIDI）过一遍这个函数，再把结果交给 {@link drawSpectrogram}，两张图就逐像素对齐。
 *
 * 只对 `logScale: true` 有意义 —— 线性频率轴和半音轴对不齐，这是数学决定的。
 */
export const midiPitchViewport = (lo: Midi, hi: Midi, height: number): PitchViewport => ({
    lo: LOG2_A4 + ((lo - 69) / 12),
    hi: LOG2_A4 + ((hi - 69) / 12),
    height
});

/* MIDI 69 = A4 = 440 Hz，一个半音是 1/12 个八度。 */
const LOG2_A4 = Math.log2(440);

const paramsOf = (data: Spectrogram): StftParams => ({
    size: data.size,
    sampleRate: data.sampleRate
});

/** 频点号 → 轴坐标（对数模式是 log2(Hz)，线性模式就是频点号本身）。 */
const axisOf = (bin: number, o: SpectrogramOpts): number =>
    (o.logScale ? Math.log2(binToHz(Math.max(bin, MIN_BIN), paramsOf(o.data))) : bin);

/** 轴坐标 → 频点号。 */
const binOfAxis = (axis: number, o: SpectrogramOpts): number =>
    (o.logScale ? hzToBin(Math.pow(2, axis), paramsOf(o.data)) : axis);

/* ======================================================================
 * 主绘制
 * ==================================================================== */

/**
 * 画一屏频谱。
 *
 * 调用方负责先用 `palette.ts` 的 `fitCanvas()` 把画布调好 —— 这里假定 `ctx` 已经
 * `setTransform(dpr, 0, 0, dpr, 0, 0)` 成 CSS 像素坐标，并且 `view.dpr` 跟那个
 * dpr 一致。**`putImageData` 不受 transform 影响**，所以底图那一层全程按设备像素
 * 算，叠在上面的选区和播放头才用 CSS 像素 —— 这是这个文件里最容易搞错的地方。
 *
 * 底图有一层"上次那张图"的缓存：视口、纵轴、数据、色阶、动态范围全没变时直接重贴，
 * 不重算。播放头走一格、选区拖一下都走这条路（实测 0.15 ms/帧）。**判定数据用的是
 * 对象身份**，所以频谱改了要给一个新的 `Spectrogram`，不要原地改 `db`。
 *
 * @param height 画布的 CSS 像素高度。`o.pitch.height` 应当等于它；不等时以这个
 *               参数为准（否则命中测试和画面会错位）。
 */
export const drawSpectrogram = (
    ctx: CanvasRenderingContext2D, height: number, o: SpectrogramOpts
): void => {
    const width = o.view.width;
    if (width <= 0 || height <= 0) {
        return;
    }
    // 保证内部所有换算跟实际画布同一个高度。相等时不复制，省掉每帧两个对象。
    const opts = o.pitch.height === height ? o : {...o, pitch: {...o.pitch, height}};
    const dpr = o.view.dpr > 0 ? o.view.dpr : 1;

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, width, height);
    ctx.clip();

    // 底色先铺满：数据盖不到的地方（视口越过奈奎斯特、越过音频末尾）露出来的就是它。
    ctx.fillStyle = opts.palette.bg;
    ctx.fillRect(0, 0, width, height);

    if (opts.data.frames > 0 && opts.data.bins > 0) {
        paint(ctx, height, opts, dpr);
    }
    if (opts.region) {
        drawRegion(ctx, opts, opts.region);
    }
    if (opts.playhead !== null && opts.playhead !== undefined) {
        drawPlayhead(ctx, height, opts, opts.playhead, dpr);
    }
    ctx.restore();
};

/* ======================================================================
 * 底图
 * ==================================================================== */

/** 一个像素在某个方向上盖住的整数范围。空范围用 start = -1 表示。 */
interface Ranges {
    /** 交错存 [start0, end0, start1, end1, ...]：内层循环一次取两个数，同一条缓存行。 */
    span: Int32Array;
    /** 第一个/最后一个非空像素。全空时 first = -1。 */
    first: number;
    last: number;
}

/**
 * 把 [0, count) 个设备像素各自盖住的整数区间算出来。
 *
 * 一次算好，内层循环里就不用反复做除法和 log。像素 i 盖住的是边界 i 和 i+1 之间
 * 的那一段，取 ceil(min)..floor(max)；一个像素不足一个单位时（放大到底）退化成
 * 取最近的那一个，也就是最近邻放大。
 */
const rangesOf = (
    count: number, at: (edge: number) => number, limit: number
): Ranges => {
    const span = new Int32Array(count * 2);
    let first = -1;
    let last = -1;
    let prev = at(0);
    for (let i = 0; i < count; i++) {
        const next = at(i + 1);
        const a = prev < next ? prev : next;
        const b = prev < next ? next : prev;
        prev = next;
        let s = Math.ceil(a);
        let e = Math.floor(b);
        if (s > e) {
            s = e = Math.round((a + b) / 2);
        }
        if (s < 0) {
            s = 0;
        }
        if (e > limit - 1) {
            e = limit - 1;
        }
        if (s > e) {
            span[i * 2] = -1;
            span[(i * 2) + 1] = -1;
            continue;
        }
        span[i * 2] = s;
        span[(i * 2) + 1] = e;
        if (first < 0) {
            first = i;
        }
        last = i;
    }
    return {span, first, last};
};

/* 复用的中间数组。每帧新建一个几百 KB 的 ImageData 会把 GC 喂饱，而频谱是要跟着
 * 拖动实时重画的。 */
let imgCache: ImageData | null = null;
let rowScratch = new Uint8Array(0);
const lut32 = new Uint32Array(256);

/* ======================================================================
 * 行归约图
 * ==================================================================== */

/**
 * 一张 (帧 × **屏幕行**) 的图，从 (帧 × 频点) 在频率方向归约来的，帧优先存放。
 *
 * 为什么值得先算一遍存起来：纵轴（20 Hz ~ 奈奎斯特、对数、画布多高）在一次缩放
 * 或拖动里**一动不动**，而"每一帧在第 j 行上有多亮"只跟纵轴有关。原来的画法是每
 * 重画一次、每一列都把 1025 个频点重新压成一列屏幕行，一屏就是一百多万次；压出来
 * 的结果下一帧还得再压一遍。
 *
 * 存成"帧优先"是为了让重画时那一步（在时间方向取最大）**顺着内存走**：一列像素
 * 盖住的几帧在这里是连续的几段。
 *
 * 实测（2560×1392 @ dpr 1.5，全览）：频率归约 14.4 ms/帧 → 0，时间归约 3.4 → 4.6，
 * 建一次 12~18 ms 而一次手势要画几十帧。
 */
const rowImages = new WeakMap<Spectrogram, Map<string, Uint8Array>>();

/**
 * 每份频谱最多留几张行归约图。
 *
 * 2 张：手在动的时候底图按 1 倍画、手停下来按真实 dpr 补一张，行数是两个值，来回
 * 切。留 1 张就是每次切都重建，留更多则是在囤没人看的分辨率。
 */
const ROW_IMAGE_MAX = 2;

/**
 * 拿这份频谱在当前纵轴下的行归约图，没有就现建一张。
 *
 * `sig` 必须囊括**所有**影响 bin → 行映射的东西（画布高度、dpr、纵轴上下界、
 * 对数还是线性）。少一项就会拿着上一个纵轴的图去画，而且是静默地错。
 * 动态范围那两个滑块**不在里面**：它们只改色阶查找表，不改这张图。
 */
const rowImageFor = (
    data: Spectrogram, rows: Ranges, imgH: number, sig: string
): Uint8Array => {
    let per = rowImages.get(data);
    if (!per) {
        per = new Map();
        rowImages.set(data, per);
    }
    const hit = per.get(sig);
    if (hit) {
        return hit;
    }
    const out = new Uint8Array(data.frames * imgH);
    const db = data.db;
    const bins = data.bins;
    const span = rows.span;
    const base = rows.first * 2;
    for (let f = 0; f < data.frames; f++) {
        const src = f * bins;
        const dst = f * imgH;
        for (let j = 0; j < imgH; j++) {
            const b0 = span[base + (j * 2)];
            if (b0 < 0) {
                out[dst + j] = 0;
                continue;
            }
            const b1 = span[base + (j * 2) + 1];
            let m = db[src + b0];
            // 对数轴下大半的行只盖住一个频点（低频区一个频点要占好几行），
            // 那种行直接取值，省掉一次循环的进出。
            if (b1 !== b0) {
                for (let b = b0 + 1; b <= b1; b++) {
                    const v = db[src + b];
                    if (v > m) {
                        m = v;
                    }
                }
            }
            out[dst + j] = m;
        }
    }
    if (per.size >= ROW_IMAGE_MAX) {
        const oldest = per.keys().next().value;
        if (oldest !== undefined) {
            per.delete(oldest);
        }
    }
    per.set(sig, out);
    return out;
};

/* 上一次贴出去的那张图。视口和数据都没变时（比如只是播放头在走、只是选区在拖），
 * 整张底图逐像素都会算出一模一样的结果 —— 直接再贴一次。失效条件就是 signature
 * 里列出的那几项，多一项都不能少：数据、视口、纵轴、色阶、动态范围。
 *
 * 数据是按**对象身份**判定的：原地改 `data.db` 的内容而不换 `Spectrogram` 对象，
 * 这里看不出来。频谱操作本来就该产出一份新的分析结果，别原地改。 */
let memoSig = '';
let memoImg: ImageData | null = null;
let memoX = 0;
let memoY = 0;

const paint = (
    ctx: CanvasRenderingContext2D, height: number, o: SpectrogramOpts, dpr: number
): void => {
    const data = o.data;
    const w = Math.max(1, Math.round(o.view.width * dpr));
    const h = Math.max(1, Math.round(height * dpr));

    const cols = rangesOf(w, edge => frameAtX(edge / dpr, o.view), data.frames);
    const rows = rangesOf(h, edge => binAtY(edge / dpr, o), data.bins);
    if (cols.first < 0 || rows.first < 0) {
        return;
    }
    const imgW = (cols.last - cols.first) + 1;
    const imgH = (rows.last - rows.first) + 1;

    const sig = signature(o, w, h, imgW, imgH);
    if (sig === memoSig && memoImg && memoImg.width === imgW && memoImg.height === imgH) {
        ctx.putImageData(memoImg, memoX, memoY);
        return;
    }

    if (!imgCache || imgCache.width !== imgW || imgCache.height !== imgH) {
        imgCache = ctx.createImageData(imgW, imgH);
    }
    const img = imgCache;
    const px = new Uint32Array(img.data.buffer);
    if (rowScratch.length < imgH) {
        rowScratch = new Uint8Array(imgH);
    }
    const rowVal = rowScratch;
    fillLut(o);

    // 频率方向那一步已经在行归约图里做完了（见 rowImageFor），这里只剩时间方向。
    const rowImg = rowImageFor(data, rows, imgH, rowSignature(o, h, imgH, rows.first));
    const cspan = cols.span;
    // 一列一列地画，每列两步：在时间方向把盖住的几行取最大，再查色阶写进图。
    //
    // 试过把画布横切成 32 行一条的带（想让写回落在 L2 里），实测反而从 24 ms 涨到
    // 34 ms：写回是省了 1.4 ms，但第一步要为每一条带重扫一遍 db，而每条带在一帧里
    // 只取几十个字节，缓存行全是浪费的。也试过把前两步融成一个循环省掉中转数组
    // （38 ms）和用 fill 批量写同值列（13 ms 的写回）。**按列分块攒够 64 列再一行
    // 一行刷出去也试过**（想让 px 那边连续写）：写回从 8.2 ms 涨到 12.8 ms —— 省下
    // 的 cache miss 抵不过多出来的那一遍拷贝。留着这几个数，免得下一个人再走一遍。
    let prevFrom = -2;
    let prevTo = -2;
    for (let i = 0; i < imgW; i++) {
        const col = (cols.first + i) * 2;
        const f0 = cspan[col];
        const f1 = cspan[col + 1];
        if (f0 < 0) {
            continue;
        }
        // 放大到一帧占好几列时，相邻列的帧范围是同一个，归约结果直接接着用。
        if (f0 !== prevFrom || f1 !== prevTo) {
            prevFrom = f0;
            prevTo = f1;
            const base = f0 * imgH;
            for (let j = 0; j < imgH; j++) {
                rowVal[j] = rowImg[base + j];
            }
            // 多帧落进一列时取最大值不取平均：平均会把瞬态抹平，而一道咔哒声只占
            // 一两帧，正是要看的东西。
            for (let f = f0 + 1; f <= f1; f++) {
                const off = f * imgH;
                for (let j = 0; j < imgH; j++) {
                    const v = rowImg[off + j];
                    if (v > rowVal[j]) {
                        rowVal[j] = v;
                    }
                }
            }
        }
        for (let j = 0; j < imgH; j++) {
            px[(j * imgW) + i] = lut32[rowVal[j]];
        }
    }

    ctx.putImageData(img, cols.first, rows.first);
    memoSig = sig;
    memoImg = img;
    memoX = cols.first;
    memoY = rows.first;
};

/* 给对象编个号，好塞进 memo 的 signature 里。用 WeakMap 是因为频谱和色阶都可能
 * 很大，缓存不该把它们钉在内存里。 */
let idSeq = 0;
const ids = new WeakMap<object, number>();
const idOf = (obj: object): number => {
    let id = ids.get(obj);
    if (id === undefined) {
        id = ++idSeq;
        ids.set(obj, id);
    }
    return id;
};

const signature = (o: SpectrogramOpts, w: number, h: number, iw: number, ih: number): string => {
    const v = o.view;
    const p = o.pitch;
    return `${idOf(o.data)}|${idOf(o.palette.spectral)}|${w},${h},${iw},${ih}` +
        `|${v.from},${v.to}|${p.lo},${p.hi}|${o.logScale ? 1 : 0}` +
        `|${o.floorDb ?? o.data.minDb},${o.ceilDb ?? o.data.maxDb}`;
};

/**
 * 行归约图的失效条件：**只有纵轴**。
 *
 * 横向的一切（视口平移缩放、画布多宽）都不在里面 —— 那张图存的是"每一帧在第 j 行
 * 上有多亮"，跟横轴无关，拖动和缩放时可以一直用。动态范围那两个滑块也不在里面：
 * 它们只改色阶查找表。
 */
const rowSignature = (o: SpectrogramOpts, h: number, imgH: number, first: number): string =>
    `${h},${imgH},${first}|${o.pitch.lo},${o.pitch.hi}|${o.logScale ? 1 : 0}`;

/* 色阶按原生字节序展开成 32 位一格，写像素时一次一个字 —— 比一次写四个字节少
 * 四分之三的存储指令。用同一块 buffer 上的两个视图来转换，字节序自然是对的。 */
const ramps = new WeakMap<Uint8ClampedArray, Uint32Array>();
const rampWords = (spectral: Uint8ClampedArray): Uint32Array => {
    let words = ramps.get(spectral);
    if (!words) {
        const buffer = new ArrayBuffer(1024);
        new Uint8ClampedArray(buffer).set(spectral.subarray(0, 1024));
        words = new Uint32Array(buffer);
        ramps.set(spectral, words);
    }
    return words;
};

/**
 * 把"字节值 → 颜色"这张 256 格的表建好，动态范围两个滑块也一起折进去。
 *
 * 折进查找表而不是逐像素算，是因为它只有 256 格 —— 逐像素做一次减法一次除法，
 * 那是 200 万次。
 */
const fillLut = (o: SpectrogramOpts): void => {
    const words = rampWords(o.palette.spectral);
    const minDb = o.data.minDb;
    const maxDb = o.data.maxDb;
    const floor = o.floorDb ?? minDb;
    const ceil = o.ceilDb ?? maxDb;
    const span = ceil - floor;
    if (span === 0 || (floor === minDb && ceil === maxDb)) {
        lut32.set(words);
        return;
    }
    const step = (maxDb - minDb) / 255;
    for (let v = 0; v < 256; v++) {
        const db = minDb + (v * step);
        let k = Math.round(((db - floor) / span) * 255);
        if (k < 0) {
            k = 0;
        } else if (k > 255) {
            k = 255;
        }
        lut32[v] = words[k];
    }
};

/* ======================================================================
 * 选区与播放头
 *
 * 这一层用 CSS 像素坐标（ctx 的 transform 已经是 dpr），跟底图那层不一样。
 * ==================================================================== */

const drawRegion = (
    ctx: CanvasRenderingContext2D, o: SpectrogramOpts, region: SpectralRegion
): void => {
    ctx.save();
    ctx.fillStyle = o.palette.selection;
    ctx.strokeStyle = o.palette.accent;
    ctx.lineWidth = 1;
    switch (region.type) {
    case 'rect':
        boxPath(ctx, o, region.t0, region.t1, region.f0, region.f1);
        ctx.fill();
        ctx.stroke();
        break;
    case 'lasso':
        lassoPath(ctx, o, region.polygon);
        ctx.fill();
        ctx.stroke();
        break;
    case 'brush':
        drawBrush(ctx, o, region.strokes);
        break;
    case 'harmonic':
        drawHarmonic(ctx, o, region);
        break;
    }
    ctx.restore();
};

/** 一块 (帧, 频点) 矩形的路径。频点大的在上，所以 y 是反的。 */
const boxPath = (
    ctx: CanvasRenderingContext2D, o: SpectrogramOpts,
    t0: number, t1: number, f0: number, f1: number
): void => {
    const x0 = xAtFrame(Math.min(t0, t1), o.view);
    const x1 = xAtFrame(Math.max(t0, t1), o.view);
    const yTop = yAtBin(Math.max(f0, f1), o);
    const yBottom = yAtBin(Math.min(f0, f1), o);
    ctx.beginPath();
    ctx.rect(x0, yTop, Math.max(1, x1 - x0), Math.max(1, yBottom - yTop));
};

const lassoPath = (
    ctx: CanvasRenderingContext2D, o: SpectrogramOpts, polygon: Float32Array
): void => {
    ctx.beginPath();
    for (let i = 0; i + 1 < polygon.length; i += 2) {
        const x = xAtFrame(polygon[i], o.view);
        const y = yAtBin(polygon[i + 1], o);
        if (i === 0) {
            ctx.moveTo(x, y);
        } else {
            ctx.lineTo(x, y);
        }
    }
    ctx.closePath();
};

/**
 * 画笔遮罩：一笔一个透明度，沿着轨迹盖一串椭圆。
 *
 * 纵向半径要按位置现算 —— 对数轴上"上下各 n 个频点"在高频区是几个像素，在低频
 * 区能有几十个像素，用一个固定像素半径画出来的圈跟实际遮罩对不上。
 */
const drawBrush = (
    ctx: CanvasRenderingContext2D, o: SpectrogramOpts, strokes: BrushStroke[]
): void => {
    const rx = Math.abs(xAtFrame(1, o.view) - xAtFrame(0, o.view));
    for (const stroke of strokes) {
        ctx.globalAlpha = Math.max(0.05, Math.min(1, stroke.strength));
        for (let i = 0; i + 1 < stroke.points.length; i += 2) {
            const frame = stroke.points[i];
            const bin = stroke.points[i + 1];
            const top = yAtBin(bin + stroke.radiusBins, o);
            const bottom = yAtBin(Math.max(0, bin - stroke.radiusBins), o);
            const cy = (top + bottom) / 2;
            ctx.beginPath();
            ctx.ellipse(
                xAtFrame(frame, o.view), cy,
                Math.max(1, rx * stroke.radiusFrames), Math.max(1, (bottom - top) / 2),
                0, 0, Math.PI * 2
            );
            ctx.fill();
        }
    }
    ctx.globalAlpha = 1;
};

/**
 * 谐波选择：基频和它的前 count 个泛音，各画一条横条。
 *
 * 带宽按**音分**走而不是固定 Hz，所以每一条的高度在对数轴上是一样的、在线性轴上
 * 越往上越宽 —— 这跟设计文档 §6.4 里"泛音越高偏差越大"是同一件事。
 */
const drawHarmonic = (
    ctx: CanvasRenderingContext2D, o: SpectrogramOpts,
    region: {hz: number; count: number; t0: number; t1: number; widthCents: number}
): void => {
    const x0 = xAtFrame(Math.min(region.t0, region.t1), o.view);
    const x1 = xAtFrame(Math.max(region.t0, region.t1), o.view);
    const width = Math.max(1, x1 - x0);
    const spread = Math.pow(2, region.widthCents / 1200);
    const nyquist = o.data.sampleRate / 2;
    for (let k = 1; k <= Math.max(1, region.count); k++) {
        const hz = region.hz * k;
        if (hz >= nyquist) {
            break;
        }
        const yTop = yAtHz(hz * spread, o);
        const yBottom = yAtHz(hz / spread, o);
        ctx.beginPath();
        ctx.rect(x0, yTop, width, Math.max(1, yBottom - yTop));
        ctx.fill();
        ctx.stroke();
    }
};

/**
 * 播放头。
 *
 * x 对齐到设备像素的中线上，不然一条 1 像素的线在 dpr 2 下会摊成两条半亮的。
 */
const drawPlayhead = (
    ctx: CanvasRenderingContext2D, height: number, o: SpectrogramOpts,
    playhead: number, dpr: number
): void => {
    const x = (Math.round(xAtFrame(playhead, o.view) * dpr) + 0.5) / dpr;
    ctx.save();
    ctx.strokeStyle = o.palette.playhead;
    ctx.lineWidth = 1 / dpr;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
    ctx.restore();
};
