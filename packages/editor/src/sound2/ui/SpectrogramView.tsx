/*
 * 频谱形态的主体（设计文档 §6）。
 *
 * 左边一条刻度尺，右边整块频谱图满铺，上面浮着工具面板（`children`，一般就是
 * `<SpectralTools>`）和一个装显示设置的 ⚙ 小岛。
 *
 * 版式按 UI-SPEC：画布铺满 .s2-stage 不套盒子；显示设置（动态范围、窗口大小、
 * 对数/线性、泛音个数）全部收进 ⚙ 弹出层，浮条上不留；**任何一种画不出图的
 * 情况都得说一句话**（空、太短、正在分析），不许留一块黑。
 *
 * 分三层画，每层的理由都不一样：
 *   - **底图**：`drawSpectrogram` 用 `putImageData` 贴设备像素，一屏几十万个点。
 *     它不吃 canvas 的 transform，所以这一层的后备存储必须和传进去的 `view.dpr`
 *     严格一致 —— 这是整个文件里唯一一处不用 `fitCanvas()` 的地方，见 `fitAt`。
 *   - **选区 + 播放头**：矢量，一定要真实 dpr，不然那根 1 像素的线在高分屏上是糊的。
 *     选区拖动、播放头走动都只重画这一层，底图一次都不碰。
 *   - **刻度**：只跟视口和采样率有关，动得最少。
 *
 * 三件必须做对的事：
 *   1. **纵轴同时标 Hz 和音名**。这是频谱能和钢琴卷帘对齐的前提（§6.6 的描图纸
 *      功能全靠它），也是"看得懂"和"只是好看"的分界。
 *   2. **分析是异步的**，结果按 (声音, 窗口大小) 缓存。每次重画都重跑一遍 STFT
 *      是几百毫秒，缩放就废了。动态范围的两个滑块**不重新分析**，只改显示映射。
 *   3. **窗口大小的标签写"时间准 ←→ 频率准"**，不写 N=2048。见 §6.2 那张表：
 *      要选的是一个取舍，不是一个数字。
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {
    BrushStroke, Frame, Spectrogram, SpectralRegion, StftParams, TimeViewport
} from '../model/types';
import {fitCanvas, usePalette} from '../render/palette';
import {
    binAtY, drawSpectrogram, frameAtSeconds, frameAtX, hzAtY, pitchViewportFor,
    secondsAtFrame, xAtFrame, yAtBin, yAtHz
} from '../render/spectrogram';
import type {SpectrogramOpts} from '../render/spectrogram';
import {analyse} from '../workers/spectralClient';
import type {Transport} from '../audio/transport';
import {Btn, Empty, Hint, Row, Slider} from './bits';
import {Icon} from './icons';
import type {SpectralTool} from './SpectralTools';
import type {FrameRange} from './WaveView';
import './css/wave.css';
import {observeSize} from './measure';
import {t as i18nT} from '@/i18n';

/* ======================================================================
 * 对外的类型
 * ==================================================================== */

export interface SpectrogramViewProps {
    /** 要看的声道数据。整合层从 `renderClipsSync(doc)[0]` 拿。 */
    channel: Float32Array | null;
    sampleRate: number;
    /**
     * 分析缓存的键。
     *
     * 同一个键 + 同一个窗口大小只算一次。换声音、或者声音被编辑过了，就换一个
     * 键（声音 id + 一个版本号最省事）—— 不换的话看到的还是旧的那张图。
     */
    sourceKey: string;
    /** 横向视口，单位是**采样**，和 WaveView 共用一份，分屏时两边才对得齐。 */
    view: FrameRange;
    onView: (view: FrameRange) => void;
    /** 播放头，单位是采样。 */
    playhead?: Frame | null;
    /** 双击画布时报出来，单位是采样。 */
    onSeek?: (at: Frame) => void;
    transport?: Transport | null;
    tool: SpectralTool;
    /** 选区，受控 —— SpectralTools 拿它算动作，所以状态得在上面。 */
    region: SpectralRegion | null;
    onRegion: (region: SpectralRegion | null) => void;
    /** STFT 窗口大小，受控：动作要和显示用同一份 params。 */
    size: StftParams['size'];
    onSize: (size: StftParams['size']) => void;
    /** 浮在画布上的东西，一般是 `<SpectralTools>`。 */
    children?: React.ReactNode;
    className?: string;
}

/* ======================================================================
 * 常量
 * ==================================================================== */

/** 左边刻度尺的宽度。 */
const AXIS_W = 60;

/**
 * 频谱那两层的位置和大小。
 *
 * **宽度必须显式给**，不能写成 `left: AXIS_W; right: 0` 让它自己撑：`<canvas>`
 * 是替换元素，绝对定位 + `width: auto` 时用的是**内在宽度**（`canvas.width`），
 * `right` 被当成过约束丢掉。而 `fitAt()` 每帧把 `canvas.width` 设成
 * `clientWidth * ratio` —— 于是元素宽一点 → 后备存储大一点 → 内在宽度大一点 →
 * 又宽一点，2 倍屏上每帧翻一番，几帧之后这一层就顶穿整个面板了。
 */
const CANVAS_BOX: React.CSSProperties = {left: AXIS_W, width: `calc(100% - ${AXIS_W}px)`};

const SIZES: StftParams['size'][] = [1024, 2048, 4096, 8192];

/** 频率轴的下限。再往下是次声，画出来只是一条永远亮的边。 */
const LO_HZ = 20;

const MIN_SPAN = 64;

/** 谐波选择的默认带宽，音分。按比例走，所以高次泛音自动跟着变宽。 */
const HARMONIC_CENTS = 50;

/** 手停下来多久之后补一张按真实 dpr 画的底图。 */
const SHARPEN_MS = 150;

/**
 * 一次只分析视口两侧各留这么多（视口宽度的倍数）。
 *
 * 留一整屏：平移一屏之内不用重新分析，而 0.5 屏的余量在 204 秒的曲子上就是
 * 一百多秒 —— 白算的部分比看得见的还多。
 */
const VIEW_MARGIN = 0.5;

/**
 * 抽稀的目标：**一列设备像素一帧**。
 *
 * `render/spectrogram.ts` 的底图循环第一步是"把这一列盖住的所有帧在频率方向取
 * 最大"，代价正比于 **视口里的帧数 × 频点数**。一列像素盖住的帧多于一帧，多出来
 * 的那些一进屏幕就被 max 掉了 —— 纯粹白算。
 *
 * 原来这里是写死的 4096。用户那块 2560×1440 缩放 150% 的屏上底图有 2262 设备像素
 * 宽，而全览时 4096 这一档给出 3710 帧、每列盖 2.4 帧 —— 一多半是白算的。改成跟
 * 画布走之后同一个视口是 1854 帧，时间归约、Worker 里的 STFT、dB 图占的内存
 * **一起减半**。
 *
 * 档位取 2 的幂（{@link COLUMN_MIN}~{@link COLUMN_MAX}）：拖面板边框会连续改变
 * 画布宽度，不分档的话每拖一像素都可能换一档抽稀，而换档 = 整段重新分析。
 */
const COLUMN_MIN = 512;
const COLUMN_MAX = 8192;

/** 一次送进 Worker 多少帧。分块只为了能报进度、能中途放弃，不为了省总时间。 */
const CHUNK_FRAMES = 1024;

/** 视口停下来多久才重新分析。缩放是连着来的，每一档都算一次就白算九次。 */
const ANALYSE_DELAY_MS = 260;

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** MIDI 音高 → 频率。A4 = 440 Hz = 69。 */
const hzOfMidi = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

/** 频率 → 最近的音名，`C4` `A4` 这种。 */
const nameOfHz = (hz: number): string => {
    const midi = Math.round(69 + (12 * Math.log2(hz / 440)));
    return `${NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;
};

/** Hz 标签：1 kHz 以上换单位，不然一排五位数糊成一片。 */
const hzLabel = (hz: number): string => (
    hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)} k` : `${Math.round(hz)}`
);

/**
 * §6.2 那张表，换算到当前采样率。
 *
 * 表里那几个数是按 44.1 kHz 算的，这里现算 —— 32 kHz 的素材照抄 44.1 的数字就
 * 是骗人。
 */
const tradeoff = (size: StftParams['size'], rate: number): string => {
    const hz = rate / size;
    const ms = (size / rate) * 1000;
    const use = size <= 1024
        ? i18nT('鼓、咔哒声、爆音')
        : (size === 2048 ? i18nT('大部分情况') : (size === 4096 ? i18nT('长音、嗡嗡声') : i18nT('极低频、精细分离')));
    return i18nT('可分辨 {p} Hz、{p2} ms 的差异，适合{use}', {p: hz.toFixed(1), p2: ms.toFixed(0), use});
};

/**
 * 把底图画布调到指定的像素比。
 *
 * 全模块唯一一处不走 `palette.ts` 的 `fitCanvas()`，理由写在这儿：底图是
 * `putImageData` 贴上去的，**不受 transform 影响**，所以画布的后备存储必须和传
 * 给 `drawSpectrogram` 的 `view.dpr` 严格一致。传 1 而画布是 2 倍，那张图只会盖住
 * 左上角四分之一 —— 不是"糊一点"，是画错。
 *
 * 于是手在动的时候整层按 1 倍画、让浏览器把那张图放大（最坏一档 20 ms → 6 ms），
 * 手停下来 150 ms 再按真实 dpr 补一张清楚的。频谱是连续的热力图，放大期间的柔化
 * 几乎看不出来；而选区和播放头是矢量、在另一层、始终真实 dpr，锐的东西一直是锐的。
 */
const fitAt = (
    canvas: HTMLCanvasElement, ratio: number
): {ctx: CanvasRenderingContext2D; width: number; height: number; dpr: number} | null => {
    const width = canvas.clientWidth || 1;
    const height = canvas.clientHeight || 1;
    const w = Math.max(1, Math.floor(width * ratio));
    const h = Math.max(1, Math.floor(height * ratio));
    // 给 canvas.width 赋值会清空画布并重新分配后备存储，只在真的变了的时候写。
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return null;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return {ctx, width, height, dpr: ratio};
};

/* ======================================================================
 * 分析缓存
 * ==================================================================== */

/**
 * 一次分析的结果，连同它在整条声音里的位置。
 *
 * 分析的**不是整条声音**，是视口附近的一段，而且时间方向抽稀过（见
 * `COLUMN_MIN` 上面那段）。所以这里必须带着两个数才能把图和声音对上：
 *
 *   - `origin` —— 第 0 帧对应的**原生 STFT 帧号**；
 *   - `step`   —— 一帧顶多少原生帧。
 *
 * 换算 `原生 = origin + 本地 * step`，只在这个文件里做。往外走的一切
 * （`SpectralRegion` 里的 t0/t1、画笔的 radiusFrames）一律是**原生帧号**，
 * 因为 `SpectralTools` 和外壳是拿 `frameToSample(t, {size})` 换回采样的 ——
 * 那套换算里 hop 恒等于 size/4，容不下抽稀这回事。
 */
interface Slab {
    data: Spectrogram;
    origin: number;
    step: number;
    /** 覆盖的采样范围，判断视口有没有走出去用。 */
    from: Frame;
    to: Frame;
    /**
     * 这张图是给哪条声音、哪一档精度算的（`sourceKey|size`）。
     *
     * 少了它，换一档精度之后"视口还在范围里、抽稀档也一样"就会判成不用重算，
     * 屏幕上留着的是上一档的图 —— 而且是**静默地**留着。
     */
    key: string;
}

/**
 * 按 (声音, 窗口大小, 窗口范围, 抽稀步长) 缓存分析结果。
 *
 * 抽稀之后一段两千帧的图 2 MB，留六张 12 MB —— 来回缩放、换着窗口大小比较是
 * 常事，每次都重跑一遍 STFT 才是真的贵。
 *
 * 缓存里的 `Spectrogram` 一律**当成不可变的**：`drawSpectrogram` 的底图记忆是按
 * 对象身份判定的，原地改 `db` 它看不出来，屏幕上就会留着一张旧图。
 */
const CACHE = new Map<string, Slab>();
const CACHE_MAX = 6;

const remember = (key: string, value: Slab): void => {
    CACHE.delete(key);
    CACHE.set(key, value);
    while (CACHE.size > CACHE_MAX) {
        const oldest = CACHE.keys().next().value;
        if (oldest === undefined) {
            break;
        }
        CACHE.delete(oldest);
    }
};

/** 一段长度为 length 的信号在 STFT 下有多少帧。和 `model/dsp/stft.ts` 的算法一致。 */
const frameCountOf = (length: number, size: number): number =>
    (length > 0 ? Math.ceil((size + length - 1) / (size / 4)) + 1 : 0);

/**
 * 想分析哪一段、抽稀到多细。
 *
 * `from` 一定对齐到 hop 的整数倍 —— 只有这样，切出来那一段自己算的第 f 帧才恰好
 * 等于整条声音的第 `from / hop + f` 帧（两边补的零一样多）。差一个采样，整张图
 * 就会在时间轴上错开半个窗。
 *
 * @param columns 底图有多少设备像素列，**已经取到 2 的幂那一档**（见 COLUMN_MIN）。
 *                抽稀档按它挑：视口里剩下的帧数大约等于列数。
 */
const planFor = (
    length: number, size: StftParams['size'], view: {from: Frame; to: Frame}, columns: number
): {from: Frame; to: Frame; step: number} => {
    const hop = size / 4;
    const span = Math.max(1, view.to - view.from);
    const pad = span * VIEW_MARGIN;
    const from = Math.max(0, Math.floor((view.from - pad) / hop) * hop);
    let to = Math.min(length, Math.ceil((view.to + pad) / hop) * hop);
    // 一直算到末尾时多留一个窗：最后一个采样也要被四个完整的窗盖住，不然图的尾巴
    // 会比声音短半个窗（N=2048 下 23 毫秒），末尾那一下听得见看不见。
    if (to >= length) {
        to = length + size;
    }
    const frames = Math.max(1, Math.ceil((to - from) / hop));
    /*
     * 目标帧数按**视口**算，不是按整个分析窗口算：窗口比视口宽多少倍，目标就放大
     * 多少倍。不这么写的话，同一个 `columns` 在"全览（窗口=视口）"和"放大（窗口=
     * 两倍视口）"两种情况下给出的疏密差一倍。
     */
    const viewFrames = Math.max(1, (view.to - view.from) / hop);
    const target = Math.max(COLUMN_MIN, columns * (frames / viewFrames));
    // 按 2 的幂取档：小幅缩放不该换一档抽稀，换一档就要重新分析。
    let step = 1;
    while (frames / step > target) {
        step *= 2;
    }
    return {from, to: Math.max(from + size, to), step};
};

/**
 * 把一整段窗口分块分析出来，边算边抽稀。
 *
 * 分块**不省总时间**（每块多算 8 帧的重叠，0.4%），它换来的是两件在长音频上
 * 要命的事：能报进度，以及能中途放弃 —— 换一档精度、换一个声音、缩放到别处，
 * 都不该等上一次那三秒钟跑完。
 *
 * 块与块的接缝：第 F 帧要的是采样 [F·hop − size, F·hop)，所以一块要多切两个窗
 * 长出来，再把开头那几帧（落在补零区的）丢掉。少切一个采样，接缝上就是一条竖着
 * 的暗带。
 *
 * @param alive   还要不要继续。每块之间问一次。
 * @param onStep  报进度，0~1。
 * @returns 中途被放弃时返回 null。
 */
const analyseWindow = async (
    channel: Float32Array, sampleRate: number, size: StftParams['size'],
    plan: {from: Frame; to: Frame; step: number}, key: string,
    alive: () => boolean, onStep: (value: number) => void
): Promise<Slab | null> => {
    const hop = size / 4;
    const step = plan.step;
    const first = plan.from / hop;
    const count = Math.max(1, Math.ceil((plan.to - plan.from) / hop));
    const outFrames = Math.ceil(count / step);
    const bins = (size >> 1) + 1;
    const db = new Uint8Array(outFrames * bins);
    // 块的边界必须落在抽稀格的边界上，否则跨块的那一格只取到半格的最大值。
    const chunk = Math.max(step, Math.floor(CHUNK_FRAMES / step) * step);

    let minDb = -90;
    let maxDb = 0;
    for (let a = first; a < first + count; a += chunk) {
        if (!alive()) {
            return null;
        }
        const b = Math.min(first + count, a + chunk);
        const s0 = Math.max(0, (a * hop) - size);
        const s1 = Math.min(channel.length, Math.max(s0 + size, (b - 1) * hop));
        const lead = ((a * hop) - s0) / hop;
        // slice 而不是 subarray：客户端会把它 transfer 给 Worker，掏空的必须是
        // 一份临时拷贝，不能是 Clip 里那份大家共用的采样。
        const part = await analyse(channel.slice(s0, s1), {size, sampleRate});
        if (a === first) {
            minDb = part.minDb;
            maxDb = part.maxDb;
        }
        const last = Math.min(b, a + (part.frames - lead));
        for (let f = a; f < last; f++) {
            const src = (f - a + lead) * bins;
            const out = Math.floor((f - first) / step) * bins;
            if (((f - first) % step) === 0) {
                db.set(part.db.subarray(src, src + bins), out);
            } else {
                for (let k = 0; k < bins; k++) {
                    // 多帧并一格取最大不取平均：平均会把瞬态抹平，而一道咔哒声
                    // 只占一两帧，正是缩略图上要看见的东西。
                    const v = part.db[src + k];
                    if (v > db[out + k]) {
                        db[out + k] = v;
                    }
                }
            }
        }
        onStep(Math.min(1, (b - first) / count));
    }
    if (!alive()) {
        return null;
    }
    return {
        data: {size, sampleRate, frames: outFrames, bins, db, minDb, maxDb},
        origin: first, step, from: plan.from, to: plan.to, key
    };
};

/* ======================================================================
 * 组件
 * ==================================================================== */

type Drag =
    | {kind: 'region'; t: number; bin: number; hz: number}
    | {kind: 'pan'; x: number; from: Frame; to: Frame}
    | {kind: 'lasso'; points: number[]}
    | {kind: 'brush'; stroke: BrushStroke};

/** 指针落在频谱上的位置：STFT 帧号、频点号、频率，以及画布内的 x。 */
interface Spot {
    t: number;
    bin: number;
    hz: number;
    x: number;
}

/**
 * 频谱视图。
 *
 * 受控组件：视口、选区、窗口大小都在外面。显示相关的（动态范围、对数轴、笔刷
 * 大小）留在里面 —— 那些只影响这一块画布长什么样，抬出去只会让外壳更胖。
 */
export const SpectrogramView: React.FC<SpectrogramViewProps> = ({
    channel, sampleRate, sourceKey, view, onView, playhead, onSeek, transport,
    tool, region, onRegion, size, onSize, children, className
}) => {
    const stage = useRef<HTMLDivElement>(null);
    const axisRef = useRef<HTMLCanvasElement>(null);
    const baseRef = useRef<HTMLCanvasElement>(null);
    const overRef = useRef<HTMLCanvasElement>(null);
    const drag = useRef<Drag | null>(null);
    /* 最近一次画图用的参数。命中测试要用同一套换算，不然选区和看到的差一点。 */
    const optsRef = useRef<SpectrogramOpts | null>(null);
    const sharpen = useRef(0);
    /* ⚙ 弹出层的宿主，点到它外面就收起来。 */
    const gearHost = useRef<HTMLDivElement>(null);

    const [slab, setSlab] = useState<Slab | null>(null);
    /** 正在分析吗，进度 0~1；null = 没在分析。 */
    const [progress, setProgress] = useState<number | null>(null);
    const [playing, setPlaying] = useState(false);
    const [box, setBox] = useState({width: 0, height: 0});
    const [logScale, setLogScale] = useState(true);
    const [settings, setSettings] = useState(false);
    const [brush, setBrush] = useState({radius: 14, strength: 1});
    const [harmonics, setHarmonics] = useState(12);
    const [floorDb, setFloorDb] = useState(-90);
    const [ceilDb, setCeilDb] = useState(0);
    /** 底图这一帧按真实 dpr 画吗。手在动的时候是 false。 */
    const [sharp, setSharp] = useState(true);
    const pal = usePalette();

    const hiHz = sampleRate / 2;

    /*
     * 画不出图的三种情况，每一种都要有自己的一句话（UI-SPEC 铁律 2）。
     *
     * 第一版这里只有一块黑：分析没回来、或者声音短得凑不满一个窗，
     * `drawSpectrogram` 就什么都不画，屏幕上只剩凹槽色。
     */
    const noSound = !channel || channel.length === 0;
    const tooShort = !!channel && channel.length > 0 && channel.length < size;
    const data = slab?.data ?? null;
    const ready = slab !== null;
    const busy = progress !== null;

    /**
     * 整条声音一共多少原生 STFT 帧。
     *
     * 「谐波选择」和「频率选择」要报一个"整段时间"的区间，那个区间是给外壳拿去
     * 真的动采样的，所以必须按**整条声音**算，不能用当前这一段分析结果的帧数 ——
     * 分析的只是视口附近一小段。
     */
    const totalFrames = useMemo(
        () => frameCountOf(channel?.length ?? 0, size), [channel, size]
    );

    /* ---- 分析 --------------------------------------------------------- */

    /*
     * 只分析**视口附近**，而且时间方向抽稀到屏幕分得开的粒度。
     *
     * 为什么不一次把整条声音算完（第一版就是那样）：204 秒在 N=2048 下是 17600
     * 帧 × 1025 频点，实测 STFT 3.0 秒、dB 图 18 MB，而且 `drawSpectrogram` 每重
     * 画一次都要把这 1800 万个字节归约一遍 —— 缩放时每帧 62 ms。两样都正比于
     * **整条声音有多长**，跟屏幕上看得见多少毫无关系。
     *
     * 换成"视口 + 一屏余量、抽稀到一列像素一帧"之后，这两个代价都只跟看得见的
     * 那一段有关：放大到十秒就只算十秒。代价是缩放到别处要重新分析，所以下面有
     * 三道闸：视口还在已分析的范围里就不动、抽稀档没变就不动、手停 260 ms 才动。
     */

    /*
     * 底图有多少设备像素列，取到 2 的幂那一档。
     *
     * 用**真实** dpr 而不是手在动时那个 1：手停下来会按真实 dpr 补一张清楚的，
     * 抽稀档要按那张来，否则那一张在时间方向仍然是糊的，"补清楚"就补了个寂寞。
     */
    const columns = useMemo(() => {
        const px = Math.max(1, box.width - AXIS_W) * (window.devicePixelRatio || 1);
        return clamp(Math.pow(2, Math.round(Math.log2(px))), COLUMN_MIN, COLUMN_MAX);
    }, [box.width]);

    const plan = useMemo(
        () => (channel && channel.length >= size
            ? planFor(channel.length, size, view, columns)
            : null),
        // 依赖写成两个数而不是 `view` 那个对象：外面每次渲染换一个内容相同的新对象
        // 是很容易发生的事，而 plan 一换身份下面那个 effect 就会把正在跑的分析掐掉
        // 重来 —— 表现是进度条一直在 0% 附近打转，永远算不完。
        [channel, size, view.from, view.to, columns]
    );

    /* 还是这条声音、这一档精度，视口没走出去、抽稀档也没变，就不用重新分析。 */
    const owner = `${sourceKey}|${size}`;
    const covered = !!(
        slab && plan &&
        slab.key === owner &&
        slab.step === plan.step &&
        slab.from <= view.from && slab.to >= view.to
    );

    useEffect(() => {
        if (!channel || !plan || channel.length < size) {
            setSlab(null);
            setProgress(null);
            return;
        }
        if (covered) {
            return;
        }
        const key = `${owner}|${plan.from}|${plan.to}|${plan.step}`;
        const hit = CACHE.get(key);
        if (hit) {
            setSlab(hit);
            setProgress(null);
            return;
        }
        let dead = false;
        const timer = window.setTimeout(() => {
            setProgress(0);
            void analyseWindow(
                channel, sampleRate, size, plan, owner,
                () => !dead,
                value => {
                    if (!dead) {
                        setProgress(value);
                    }
                }
            ).then(got => {
                if (!got || dead) {
                    return;
                }
                remember(key, got);
                setSlab(got);
            }).catch(() => {
                /* 分析失败就留着上一张图，空状态那句话由 `blank` 负责。 */
            }).finally(() => {
                if (!dead) {
                    setProgress(null);
                }
            });
        }, ANALYSE_DELAY_MS);
        return () => {
            dead = true;
            window.clearTimeout(timer);
        };
        // `plan` 是 useMemo 出来的，视口每动一下就换一个新对象；`covered` 那道闸
        // 挡住了绝大多数，剩下的由上面的 setTimeout 再合并一次。
    }, [channel, owner, size, sampleRate, plan, covered]);

    /*
     * 视口 / 动态范围 / 纵轴一变，先按 1 倍画一张，手停下来再补清楚的。
     *
     * 动态范围的两个滑块走的是 `floorDb`/`ceilDb`，只换一张 256 项的查色表重贴，
     * **不重新分析音频** —— 重跑 STFT 是几百毫秒，重贴一次是几毫秒。
     */
    useEffect(() => {
        setSharp(false);
        window.clearTimeout(sharpen.current);
        sharpen.current = window.setTimeout(() => setSharp(true), SHARPEN_MS);
        return () => window.clearTimeout(sharpen.current);
    }, [view, floorDb, ceilDb, logScale, data, box]);

    /* ---- 尺寸 --------------------------------------------------------- */

    useEffect(() => {
        const el = stage.current;
        if (!el) {
            return;
        }
        // 见 ui/measure.ts：getBoundingClientRect 会把换页动画的 scale 算进去。
        return observeSize(el, next => setBox(prev => (
            Math.abs(prev.width - next.w) < 0.5 && Math.abs(prev.height - next.h) < 0.5
                ? prev
                : {width: next.w, height: next.h}
        )));
        // 分析回来之前画布根本没挂上，不跟着 ready 重跑就永远没人观察它。
    }, [ready]);

    useEffect(() => {
        if (!transport) {
            return;
        }
        return transport.subscribe(state => setPlaying(state.playing));
    }, [transport]);

    /*
     * 点到 ⚙ 浮层外面、或者按 Esc，就收起来。
     *
     * 捕获阶段监听：画布自己吃 pointerdown 并且会 setPointerCapture，冒泡阶段
     * 挂在 window 上的这一份可能永远等不到。
     */
    useEffect(() => {
        if (!settings) {
            return;
        }
        const away = (e: PointerEvent): void => {
            if (!(e.target instanceof Node) || !gearHost.current?.contains(e.target)) {
                setSettings(false);
            }
        };
        const esc = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setSettings(false);
            }
        };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', esc, true);
        return () => {
            window.removeEventListener('pointerdown', away, true);
            window.removeEventListener('keydown', esc, true);
        };
    }, [settings]);

    /* ---- 单位换算 ------------------------------------------------------ */

    /*
     * 外面那份视口的单位是**采样**（和波形视图共用一份），而 `drawSpectrogram`
     * 和 `SpectralRegion` 的单位是 **STFT 帧号**。
     *
     * 换算走 render/spectrogram 导出的那两个函数，不自己写 `sample / hop`：STFT
     * 首尾各补了半个窗的零，第 0 帧的窗中心落在补零区，自己算会整张图偏半个窗。
     */
    const toFrame = useCallback(
        (sample: Frame): number => (data ? frameAtSeconds(sample / sampleRate, data) : 0),
        [data, sampleRate]
    );
    const toSample = useCallback(
        (frame: number): Frame => (data ? secondsAtFrame(frame, data) * sampleRate : 0),
        [data, sampleRate]
    );

    /*
     * 原生 STFT 帧号 ←→ 这一段抽稀过的图里的列号。
     *
     * 分析的是视口附近的一段、时间方向还抽稀过（见 `Slab`），所以画布上的列号和
     * 帧号不是一回事。**这两个函数是整个文件的边界**：`drawSpectrogram` 那一侧
     * 一律用列号，`SpectralRegion` 和外壳那一侧一律用原生帧号。漏掉一处的表现是
     * "圈中的地方和处理掉的地方差一大截"。
     */
    const toLocal = useCallback(
        (frame: number): number => (slab ? (frame - slab.origin) / slab.step : 0),
        [slab]
    );
    const toNative = useCallback(
        (local: number): number => (slab ? slab.origin + (local * slab.step) : 0),
        [slab]
    );

    /**
     * 画一帧要用的全部参数。
     *
     * 纵轴交给 `pitchViewportFor` 拼：对数模式下 `lo`/`hi` 是频率的 log2 值、线性
     * 模式下是频点号，这个规矩只该有一处知道，UI 只管说"我要看 20 Hz 到 16 kHz"。
     */
    const buildOpts = useCallback((
        width: number, height: number, dpr: number
    ): SpectrogramOpts | null => {
        if (!data) {
            return null;
        }
        const time: TimeViewport = {
            from: toLocal(toFrame(view.from)),
            to: toLocal(toFrame(view.to)),
            width, dpr
        };
        return {
            data,
            view: time,
            pitch: pitchViewportFor(LO_HZ, hiHz, height, logScale, data),
            palette: pal,
            logScale,
            // 选区和播放头都在上面那层，真实 dpr 画，这里一律给空。
            region: null,
            playhead: null,
            floorDb,
            ceilDb
        };
    }, [data, view, toFrame, toLocal, logScale, hiHz, floorDb, ceilDb, pal]);

    /* ---- 画：频谱底图 -------------------------------------------------- */

    const paintBase = useCallback(() => {
        const el = baseRef.current;
        if (!el) {
            return;
        }
        const got = fitAt(el, sharp ? (window.devicePixelRatio || 1) : 1);
        if (!got) {
            return;
        }
        const {ctx, width, height, dpr} = got;
        ctx.clearRect(0, 0, width, height);
        const opts = buildOpts(width, height, dpr);
        optsRef.current = opts;
        if (opts) {
            drawSpectrogram(ctx, height, opts);
        }
    }, [buildOpts, sharp]);

    /* ---- 画：纵轴 ----------------------------------------------------- */

    const paintAxis = useCallback(() => {
        const el = axisRef.current;
        if (!el) {
            return;
        }
        const got = fitCanvas(el);
        if (!got) {
            return;
        }
        const {ctx, width, height} = got;
        const p = pal;
        ctx.clearRect(0, 0, width, height);
        const opts = optsRef.current;
        if (!opts) {
            return;
        }

        /*
         * 刻度打在每个八度的 C 上，外加 A4。
         *
         * 不用 100/1k/10k 那种十进制刻度：频谱要和卷帘对齐，人也是按音名找位置
         * 的 —— "那条亮线在 A4 上"比"在 440 Hz 上"有用得多。
         */
        const marks: number[] = [];
        for (let midi = 12; midi <= 132; midi += 12) {
            marks.push(midi);
        }
        marks.push(69);
        marks.sort((a, b) => a - b);

        ctx.font = '10px system-ui, sans-serif';
        ctx.textBaseline = 'middle';
        let lastY = Infinity;
        for (const midi of marks) {
            const hz = hzOfMidi(midi);
            if (hz < LO_HZ || hz > hiHz) {
                continue;
            }
            const y = yAtHz(hz, opts);
            if (y < 8 || y > height - 4 || Math.abs(y - lastY) < 16) {
                continue;
            }
            lastY = y;
            ctx.strokeStyle = p.grid;
            ctx.beginPath();
            ctx.moveTo(width - 5, Math.round(y) + 0.5);
            ctx.lineTo(width, Math.round(y) + 0.5);
            ctx.stroke();
            ctx.fillStyle = p.textDim;
            ctx.textAlign = 'right';
            ctx.fillText(hzLabel(hz), width - 30, y);
            /*
             * 音名压暗一档：先看见频率，再看见它是哪个音。
             *
             * 压暗靠 alpha，不靠换成 `p.line`。发丝线在**浅色主题下几乎是白的**，
             * 实测整列音名直接消失了 —— 而"频谱和钢琴卷帘对得上"全靠这一列
             * （UI-SPEC 说这是"看得懂"和"只是好看"的分界）。
             */
            ctx.globalAlpha = 0.55;
            ctx.textAlign = 'left';
            ctx.fillText(nameOfHz(hz), width - 27, y);
            ctx.globalAlpha = 1;
        }
        ctx.textAlign = 'left';
        ctx.fillStyle = p.textDim;
        ctx.fillText('Hz', 4, 10);
    }, [hiHz, pal]);

    /* ---- 画：选区与播放头 --------------------------------------------- */

    /*
     * 这一层始终真实 dpr。
     *
     * 坐标换算全部借 render/spectrogram 导出的那几个函数，一个都不自己重推 ——
     * 命中测试和画面用的必须是同一套规则，各算各的迟早变成"看得见但点不中"。
     */
    const paintOver = useCallback(() => {
        const el = overRef.current;
        if (!el) {
            return;
        }
        const got = fitCanvas(el);
        if (!got) {
            return;
        }
        const {ctx, width, height} = got;
        const opts = optsRef.current;
        const p = pal;
        ctx.clearRect(0, 0, width, height);

        if (opts && region) {
            // 选区里存的是**原生**帧号，画布上是抽稀过的列号，隔着 toLocal。
            const xOf = (t: number): number => xAtFrame(toLocal(t), opts.view);
            const yOf = (bin: number): number => yAtBin(bin, opts);
            ctx.save();
            ctx.fillStyle = p.selection;
            ctx.strokeStyle = p.accent;
            ctx.lineWidth = 1;
            ctx.setLineDash([4, 3]);
            if (region.type === 'rect') {
                const x0 = xOf(region.t0);
                const x1 = xOf(region.t1);
                const y0 = yOf(region.f1);
                const y1 = yOf(region.f0);
                ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
                ctx.strokeRect(Math.round(x0) + 0.5, Math.round(y0) + 0.5, x1 - x0, y1 - y0);
            } else if (region.type === 'lasso') {
                const poly = region.polygon;
                if (poly.length >= 4) {
                    ctx.beginPath();
                    ctx.moveTo(xOf(poly[0]), yOf(poly[1]));
                    for (let i = 2; i < poly.length; i += 2) {
                        ctx.lineTo(xOf(poly[i]), yOf(poly[i + 1]));
                    }
                    ctx.closePath();
                    ctx.fill();
                    ctx.stroke();
                }
            } else if (region.type === 'harmonic') {
                const x0 = xOf(region.t0);
                const x1 = xOf(region.t1);
                // 带宽按音分走，所以每一条泛音带在对数轴上一样厚 —— 这正是"泛音
                // 越高偏差越大"要的效果。
                const ratio = Math.pow(2, region.widthCents / 1200);
                for (let k = 1; k <= region.count; k++) {
                    const hz = region.hz * k;
                    if (hz > hiHz) {
                        break;
                    }
                    const top = yAtHz(hz * ratio, opts);
                    const bottom = yAtHz(hz / ratio, opts);
                    ctx.fillRect(x0, top, x1 - x0, Math.max(2, bottom - top));
                }
                ctx.strokeRect(Math.round(x0) + 0.5, 0.5, x1 - x0, height - 1);
            } else {
                // 画笔：一笔一笔地把软边圆点铺出来，深浅跟着强度走。
                ctx.setLineDash([]);
                for (const stroke of region.strokes) {
                    ctx.globalAlpha = clamp(stroke.strength, 0.1, 1);
                    for (let i = 0; i < stroke.points.length; i += 2) {
                        const cx = xOf(stroke.points[i]);
                        const cy = yOf(stroke.points[i + 1]);
                        const rx = Math.abs(xOf(stroke.points[i] + stroke.radiusFrames) - cx);
                        ctx.beginPath();
                        ctx.arc(cx, cy, Math.max(3, rx), 0, Math.PI * 2);
                        ctx.fill();
                    }
                }
                ctx.globalAlpha = 1;
            }
            ctx.restore();
        }

        const head = transport && transport.state.playing
            ? transport.state.position * sampleRate
            : playhead ?? null;
        if (head !== null && opts) {
            const x = Math.round(xAtFrame(toLocal(toFrame(head)), opts.view)) + 0.5;
            if (x >= -1 && x <= width + 1) {
                ctx.strokeStyle = p.playhead;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, height);
                ctx.stroke();
            }
        }
    }, [region, playhead, transport, sampleRate, toFrame, toLocal, hiHz, pal]);

    /* ---- 重画的时机 --------------------------------------------------- */

    useEffect(() => {
        const id = requestAnimationFrame(() => {
            paintBase();
            paintAxis();
        });
        return () => cancelAnimationFrame(id);
    }, [paintBase, paintAxis, box]);

    useEffect(() => {
        if (!playing) {
            const id = requestAnimationFrame(paintOver);
            return () => cancelAnimationFrame(id);
        }
        let id = 0;
        const tick = (): void => {
            paintOver();
            id = requestAnimationFrame(tick);
        };
        id = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(id);
    }, [playing, paintOver, box]);

    /* ---- 缩放 --------------------------------------------------------- */

    const clampView = useCallback((from: number, to: number): FrameRange => {
        const total = Math.max(MIN_SPAN, channel?.length ?? MIN_SPAN);
        const span = clamp(to - from, MIN_SPAN, total);
        const start = clamp(from, 0, Math.max(0, total - span));
        return {from: start, to: start + span};
    }, [channel]);

    useEffect(() => {
        const el = stage.current;
        if (!el) {
            return;
        }
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            if (e.altKey) {
                // Alt+滚轮调笔刷力度 —— 滚轮本身归缩放，那个更常用。
                setBrush(b => ({...b, strength: clamp(b.strength - (e.deltaY / 1000), 0.1, 1)}));
                return;
            }
            const rect = el.getBoundingClientRect();
            const x = clamp(e.clientX - rect.left - AXIS_W, 0, Math.max(1, rect.width - AXIS_W));
            const width = Math.max(1, rect.width - AXIS_W);
            // 以鼠标为中心缩放：光标底下的那一列必须原地不动，这是手感的全部。
            const span = view.to - view.from;
            const anchor = view.from + ((x / width) * span);
            const next = span * Math.exp(e.deltaY / 400);
            onView(clampView(anchor - ((x / width) * next), anchor - ((x / width) * next) + next));
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, [view, onView, clampView, ready]);

    /* ---- 指针 --------------------------------------------------------- */

    const at = (e: React.PointerEvent | React.MouseEvent): Spot | null => {
        const opts = optsRef.current;
        const rect = stage.current?.getBoundingClientRect();
        if (!opts || !rect) {
            return null;
        }
        const x = e.clientX - rect.left - AXIS_W;
        const y = e.clientY - rect.top;
        // `frameAtX` 给的是抽稀过的列号，往外一律报**原生**帧号。
        return {t: toNative(frameAtX(x, opts.view)), bin: binAtY(y, opts), hz: hzAtY(y, opts), x};
    };

    const onDown = (e: React.PointerEvent): void => {
        stage.current?.focus();
        const spot = at(e);
        const opts = optsRef.current;
        if (!spot || !opts) {
            return;
        }
        if (e.button === 1) {
            e.preventDefault();
            drag.current = {kind: 'pan', x: spot.x, from: view.from, to: view.to};
            (e.target as Element).setPointerCapture?.(e.pointerId);
            return;
        }
        if (e.button !== 0) {
            return;
        }
        (e.target as Element).setPointerCapture?.(e.pointerId);
        const bins = opts.data.bins;
        // 「整段时间」按整条声音算，不是按当前分析的这一小段算。
        const frames = totalFrames;

        if (tool === 'lasso') {
            drag.current = {kind: 'lasso', points: [spot.t, spot.bin]};
            return;
        }
        if (tool === 'brush') {
            const step = slab?.step ?? 1;
            const perPx = ((opts.view.to - opts.view.from) / Math.max(1, opts.view.width)) * step;
            const stroke: BrushStroke = {
                points: new Float32Array([spot.t, spot.bin]),
                radiusFrames: Math.max(1, brush.radius * perPx),
                /*
                 * 频点方向的半径按当地的疏密现算。
                 *
                 * 纵轴是对数的，同样多的像素在低频只跨一两个频点、在高频跨上百
                 * 个 —— 半径写死成固定频点数，笔刷在屏幕上就是个越往上越扁的
                 * 椭圆。
                 */
                radiusBins: Math.max(1, Math.abs(spot.bin - binAtY(yAtBin(spot.bin, opts) + brush.radius, opts))),
                strength: brush.strength
            };
            drag.current = {kind: 'brush', stroke};
            // 立刻把这一笔放进选区：后面每一次移动都改"最后一笔"，重复涂才累加。
            onRegion({
                type: 'brush',
                strokes: [...(region?.type === 'brush' ? region.strokes : []), stroke]
            });
            return;
        }
        drag.current = {kind: 'region', t: spot.t, bin: spot.bin, hz: spot.hz};
        if (tool === 'harmonic') {
            onRegion({
                type: 'harmonic',
                hz: Math.max(LO_HZ, spot.hz),
                count: harmonics,
                t0: 0,
                t1: frames,
                widthCents: HARMONIC_CENTS
            });
        } else if (tool === 'column') {
            onRegion({type: 'rect', t0: spot.t, t1: spot.t, f0: 0, f1: bins - 1});
        } else if (tool === 'row') {
            onRegion({type: 'rect', t0: 0, t1: frames, f0: spot.bin, f1: spot.bin});
        } else {
            onRegion(null);
        }
    };

    const onMove = (e: React.PointerEvent): void => {
        const d = drag.current;
        if (!d) {
            return;
        }
        const spot = at(e);
        const opts = optsRef.current;
        if (!spot || !opts) {
            return;
        }
        const bins = opts.data.bins;
        const frames = totalFrames;

        if (d.kind === 'pan') {
            const span = d.to - d.from;
            const shift = ((d.x - spot.x) / Math.max(1, opts.view.width)) * span;
            onView(clampView(d.from + shift, d.to + shift));
            return;
        }
        if (d.kind === 'lasso') {
            const last = d.points.length - 2;
            // 攒得太密没意义：逐事件记会出几千个点，算遮罩时全是白花的功夫。
            // 阈值按抽稀档放大 —— 缩到很小时一个像素就跨好几帧，按帧计就等于不设阈值。
            const near = Math.max(0.5, (slab?.step ?? 1) * 0.5);
            if (Math.abs(d.points[last] - spot.t) > near || Math.abs(d.points[last + 1] - spot.bin) > 0.5) {
                d.points.push(spot.t, spot.bin);
                onRegion({type: 'lasso', polygon: new Float32Array(d.points)});
            }
            return;
        }
        if (d.kind === 'brush') {
            const points = new Float32Array(d.stroke.points.length + 2);
            points.set(d.stroke.points);
            points[points.length - 2] = spot.t;
            points[points.length - 1] = spot.bin;
            d.stroke = {...d.stroke, points};
            const before = region?.type === 'brush' ? region.strokes.slice(0, -1) : [];
            onRegion({type: 'brush', strokes: [...before, d.stroke]});
            return;
        }
        if (tool === 'harmonic') {
            const t0 = Math.min(d.t, spot.t);
            const t1 = Math.max(d.t, spot.t);
            // 没横着拖就是"整段时间"：点一下选中一个音的全部泛音是这个工具的卖点。
            // 一像素在缩略档下就是好几帧，所以"没拖"的判据要跟着抽稀档放宽。
            const whole = t1 - t0 < Math.max(1, slab?.step ?? 1);
            onRegion({
                type: 'harmonic',
                hz: Math.max(LO_HZ, d.hz),
                count: harmonics,
                t0: whole ? 0 : t0,
                t1: whole ? frames : t1,
                widthCents: HARMONIC_CENTS
            });
            return;
        }
        if (tool === 'column') {
            onRegion({type: 'rect', t0: Math.min(d.t, spot.t), t1: Math.max(d.t, spot.t), f0: 0, f1: bins - 1});
            return;
        }
        if (tool === 'row') {
            onRegion({
                type: 'rect', t0: 0, t1: frames,
                f0: Math.min(d.bin, spot.bin), f1: Math.max(d.bin, spot.bin)
            });
            return;
        }
        onRegion({
            type: 'rect',
            t0: Math.min(d.t, spot.t),
            t1: Math.max(d.t, spot.t),
            f0: Math.min(d.bin, spot.bin),
            f1: Math.max(d.bin, spot.bin)
        });
    };

    const onUp = (e: React.PointerEvent): void => {
        // 松手就完事：画笔那一笔在按下时就进选区了，这里不用再收尾。
        drag.current = null;
        (e.target as Element).releasePointerCapture?.(e.pointerId);
    };

    const onDouble = (e: React.MouseEvent): void => {
        const spot = at(e);
        onRegion(null);
        if (spot) {
            onSeek?.(toSample(spot.t));
        }
    };

    const onKey = (e: React.KeyboardEvent): void => {
        if (e.key === '[') {
            setBrush(b => ({...b, radius: Math.max(3, b.radius - 2)}));
        } else if (e.key === ']') {
            setBrush(b => ({...b, radius: Math.min(80, b.radius + 2)}));
        } else if (e.key === 'Escape') {
            onRegion(null);
        }
    };

    /* ---- 泛音个数改了，已经选中的那串跟着变 ---------------------------- */

    const setHarmonicCount = (count: number): void => {
        setHarmonics(count);
        if (region?.type === 'harmonic') {
            onRegion({...region, count});
        }
    };

    /** 一个分析窗口有多长，毫秒 —— "太短"那句话要说清楚到底差多少。 */
    const windowMs = (size / Math.max(1, sampleRate)) * 1000;

    /* 画不出图时说哪一句。三种情况的下一步动作都不一样，所以不能合成一句。 */
    const blank = noSound
        ? {
            title: i18nT('这个声音是空的'),
            hint: i18nT('该声音不含任何采样，无法显示频谱。请选择其他声音，或先录制一段。')
        }
        : (tooShort
            ? {
                title: i18nT('声音过短，无法显示频谱'),
                hint: i18nT('单次分析至少需要 {p} 毫秒。请在右上角 ⚙ 中将精度调向「时间准」一档，', {p: windowMs.toFixed(0)})
                    + i18nT('可能有所改善。')
            }
            : {title: i18nT('无法计算频谱'), hint: i18nT('请在右上角 ⚙ 中调整精度后重试。')});

    /*
     * 显示设置。
     *
     * 动态范围、精度、纵轴、泛音个数四样都收在这个 ⚙ 里 —— 它们改的只是这张图长
     * 什么样，不是编辑动作，摆在浮条上就是 UI-SPEC §0 说的"同时露出来的太多"。
     * 声音是空的时候连这个也不给，没什么可设的。
     *
     * 拆成一个变量而不是直接写在 return 里：嵌到第六层之后每行都只剩三十来列能
     * 写字，读的人得横着拼。
     */
    const pop = (
        <div className="s2-overflow s2-sp-pop">
            <div className="s2-pop-title">{i18nT('动态范围')}</div>
            <Row label={i18nT('底噪门限')} value={`${Math.round(floorDb)} dB`}>
                <Slider
                    value={floorDb}
                    min={-120}
                    max={-20}
                    step={1}
                    reset={-90}
                    aria-label={i18nT('底噪门限')}
                    onChange={v => setFloorDb(Math.min(v, ceilDb - 6))}
                />
            </Row>
            <Row label={i18nT('最大值')} value={`${Math.round(ceilDb)} dB`}>
                <Slider
                    value={ceilDb}
                    min={-40}
                    max={12}
                    step={1}
                    reset={0}
                    aria-label={i18nT('最大值')}
                    onChange={v => setCeilDb(Math.max(v, floorDb + 6))}
                />
            </Row>
            <Hint>{i18nT('提高门限可隐藏底噪，便于识别有效信号。')}</Hint>

            <div className="s2-pop-title">{i18nT('精度')}</div>
            <Row label={i18nT('时间准')} value={i18nT('频率准')}>
                <Slider
                    value={SIZES.indexOf(size)}
                    min={0}
                    max={SIZES.length - 1}
                    step={1}
                    reset={1}
                    aria-label={i18nT('分析精度')}
                    onChange={v => onSize(SIZES[clamp(Math.round(v), 0, SIZES.length - 1)])}
                />
            </Row>
            <Hint>{tradeoff(size, sampleRate)}</Hint>

            <div className="s2-pop-title">{i18nT('纵轴')}</div>
            <Row label={i18nT('刻度')}>
                <Btn size="sm" on={logScale} onClick={() => setLogScale(true)}>{i18nT('对数')}</Btn>
                <Btn size="sm" on={!logScale} onClick={() => setLogScale(false)}>{i18nT('线性')}</Btn>
            </Row>
            <Hint>{i18nT('对数纵轴中每个八度等距，与钢琴卷帘对齐；如需查看等间距的谐波，请切换为线性。')}</Hint>

            <div className="s2-pop-title">{i18nT('谐波选择')}</div>
            <Row label={i18nT('泛音个数')} value={String(harmonics)}>
                <Slider
                    value={harmonics}
                    min={4}
                    max={24}
                    step={1}
                    reset={12}
                    aria-label={i18nT('泛音个数')}
                    onChange={v => setHarmonicCount(Math.round(v))}
                />
            </Row>
            <Hint>{i18nT('使用「谐波选择」点击一个音时，同时选中的泛音数量。')}</Hint>
        </div>
    );

    const gearClass = 's2-float is-tools s2-sp-gear';
    const gear = noSound ? null : (
        <div className={settings ? `${gearClass} is-open` : gearClass}>
            <div className="s2-overflow-host" ref={gearHost}>
                <Btn
                    icon="settings"
                    size="sm"
                    on={settings}
                    title={i18nT('显示设置')}
                    onClick={() => setSettings(v => !v)}
                />
                {settings ? pop : null}
            </div>
        </div>
    );

    /* 画布满铺：刻度 / 底图 / 选区+播放头 三层叠在整块 stage 上，没有边框圆角。 */
    const canvases = !ready ? null : (
        <div
            className="s2-sp-stage"
            ref={stage}
            tabIndex={0}
            onKeyDown={onKey}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            onDoubleClick={onDouble}
        >
            <canvas className="s2-sp-axis" ref={axisRef} style={{width: AXIS_W}} />
            <canvas className="s2-sp-canvas" ref={baseRef} style={CANVAS_BOX} />
            <canvas className="s2-sp-canvas s2-sp-over" ref={overRef} style={CANVAS_BOX} />

            {tool === 'brush'
                ? (
                    <div className="s2-badge s2-sp-badge">
                        {i18nT('笔刷')} {Math.round(brush.radius)} {i18nT('· 力度')} {brush.strength.toFixed(1)}
                        <span className="s2-dim">{i18nT(' （[ ] 调整大小 · Alt+滚轮调整力度）')}</span>
                    </div>
                )
                : null}
        </div>
    );

    return (
        <div className={className ? `s2 s2-sp ${className}` : 's2 s2-sp'}>
            {canvases}

            {/*
              * 换了窗口大小、或者缩放到了没分析过的地方，就要重算。
              *
              * 旧图还在，盖一层薄的说一声就好 —— 但**必须报真进度**：204 秒的曲子
              * 分析一次三秒钟，一个不动的"正在分析…"和卡死长得一模一样。分块分析
              * 就是为了这条（见 `analyseWindow`）：每块回来推一次百分比。
              */}
            {busy
                ? (
                    <div className="s2-loading">
                        <Icon name="spectrum" size={16} className="s2-loading-icon" />
                        <span>{i18nT('正在分析这一段的频谱… {p} %', {p: Math.round((progress ?? 0) * 100)})}</span>
                        <div className="s2-sp-bar">
                            <i style={{width: `${Math.round((progress ?? 0) * 100)}%`}} />
                        </div>
                    </div>
                )
                : null}

            {!ready && !busy
                ? (
                    <Empty icon="spectrum">
                        <div className="s2-empty-title">{blank.title}</div>
                        <div className="s2-empty-hint">{blank.hint}</div>
                    </Empty>
                )
                : null}

            {gear}

            {/*
              * 工具面板浮在画布上，但**不放在画布那个 div 里面**。
              *
              * 放里面的话点工具按钮的 pointerdown 会一路冒泡到画布的 onDown 上 ——
              * 表现是"按一下降噪，选区自己没了"。摆成兄弟节点，两边各管各的。
              */}
            {ready ? children : null}
        </div>
    );
};

export default SpectrogramView;
