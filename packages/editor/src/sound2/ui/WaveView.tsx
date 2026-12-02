/*
 * 波形形态的主体。
 *
 * 这个文件只做三件事：把 render/waveform 画出来的东西铺到屏幕上、把指针和键盘
 * 翻译成"选区 / 视口 / 包络 / 标记"这些纯数据、以及把编辑按钮的意图报出去。
 * 它**不改文档** —— 剪切粘贴那些要动采样的活儿走 `onAction`，由外壳配合
 * `model/clip.ts` 和撤销栈去做。
 *
 * 版式按 UI-SPEC 来（第一版被否掉的就是这块）：
 *   - **画布满铺**：三层画布直接铺满 .s2-stage，没有边框没有圆角盒子；
 *   - **工具浮在画布上**：常用的四个（剪切/复制/粘贴/删除）加工具选择留在
 *     .s2-float.is-tools 上，其余六个收进 ⋯ 弹出层 —— 十个编辑按钮平铺一排
 *     就是第一版"杂乱无章"的来源；
 *   - **空文档不许画一块黑**：没有采样时给一句话，不是一整屏静音。
 *
 * 三层画布叠着（设计文档 §5、契约 §3 的"播放头单独一层"）：
 *   ruler  —— 时间标尺和标记点旗子；
 *   base   —— 波形，重画贵，只在文档/视口变了时画；
 *   over   —— 播放头和选区，播放时每帧重画，绝不碰下面两层。
 * 播放头动一下就重画整条波形是这类编辑器最典型的卡法。
 *
 * **选区在 over 层，不在 base 层。** 它跟着鼠标每帧都在变，画在 base 上就等于
 * 拖一次选区把整条波形重描几十遍。实测 2560×1440 缩放 150% 的屏上，那是每帧
 * 633 ms（见下面 BASE_MAX_DPR）；挪到 over 层之后拖选区一笔波形都不用重画。
 *
 * 代价是选区那层浅色蒙版盖在波形**上面**而不是底下 —— 半透明，看起来几乎一样。
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import type {Envelope, Frame, SampleDoc, Seconds} from '../model/types';
import {fitCanvas, usePalette} from '../render/palette';
import {buildPeaks} from '../render/peaks';
import {ENVELOPE_DOT_R, drawWaveform, frameAtX, gainAtY, xAtFrame, yAtGain} from '../render/waveform';
import {registerSurface, surfaceMoved} from '@/collab/surfaces';
import {docLength, renderClipsSync} from '../model/clip';
import {findZeroCrossing} from '../model/dsp/loopFinder';
import type {Transport} from '../audio/transport';
import {Btn, Empty, Group, Hint, Sep} from './bits';
import {observeSize} from './measure';
import {Icon, type IconName} from './icons';
import './css/wave.css';
import {t as i18nT, tm} from '@/i18n';

/* ======================================================================
 * 对外的类型
 * ==================================================================== */

/** 一段采样区间。选区和横向视口都是它，单位一律是采样序号。 */
export interface FrameRange {
    from: Frame;
    to: Frame;
}

/** 时间标尺上的一个标记点。 */
export interface WaveMarker {
    at: Frame;
    label: string;
}

/**
 * 一次编辑意图。
 *
 * 组件只负责"什么时候该发生什么"，真正动采样的是外壳 —— 它拿得到
 * `model/clip.ts` 和 `History`，能把一次动作包成可撤销的 `Command`。
 */
export type WaveAction =
    | 'cut'         /* 剪切：删掉选区并放进剪贴板 */
    | 'copy'
    | 'paste'       /* 在选区起点插入 */
    | 'paste-mix'   /* Shift+粘贴：叠加而不是插入（设计文档 §5.1） */
    | 'delete'
    | 'trim'        /* 裁剪：只留选区 */
    | 'silence'
    | 'fade-in'
    | 'fade-out'
    | 'reverse'
    | 'normalize'
    /* 一键效果，算法在 model/dsp/effects.ts */
    | 'echo'
    | 'reverb'
    | 'faster'
    | 'slower'
    | 'robot'
    | 'louder'
    | 'softer'
    | 'telephone';

/**
 * 效果面板上的一格。
 *
 * 每一格都有**一句人话**（`hint`），不是只有名字 —— 这是这个产品和专业软件
 * 最大的区别（设计文档 §2.5 那条硬规矩）：一个十岁的人看见"机器人"能猜到
 * 大概，但"电话音"和"混响"猜不到。
 */
interface EffectItem {
    action: WaveAction;
    icon: IconName;
    label: string;
    hint: string;
}

const EFFECTS: EffectItem[] = [
    {action: 'echo', icon: 'loop', label: tm('回声'), hint: tm('模拟山谷回声，声音依次重复')},
    {action: 'reverb', icon: 'spectrum', label: tm('混响'), hint: tm('模拟大房间，声音带有余韵')},
    {action: 'faster', icon: 'play', label: tm('更快'), hint: tm('加快播放，音调随之升高')},
    {action: 'slower', icon: 'pause', label: tm('更慢'), hint: tm('减慢播放，音调随之降低')},
    {action: 'robot', icon: 'knob', label: tm('机器人'), hint: tm('金属质感的电子音，无法辨认原音高')},
    {action: 'telephone', icon: 'mic', label: tm('电话音'), hint: tm('削减高频和低频，类似电话听筒的音色')},
    {action: 'louder', icon: 'volume', label: tm('更响'), hint: tm('整体提高音量，达到上限时自动限制')},
    {action: 'softer', icon: 'mute', label: tm('更轻'), hint: tm('整体降低音量')}
];

export interface WaveViewProps {
    /** 当前波形文档。峰值缓存跟着它重建。 */
    doc: SampleDoc;
    /**
     * 摆平后的采样，外面已经算过的话传进来。
     *
     * 外壳自己也要一份（频谱和播放都用），不传的话同一份文档要摆平两遍 ——
     * 204 秒立体声上一次编辑就多付 116 ms 和 72 MB。
     * **传进来的是只读的共享引用，一个数都不许写。**
     */
    channels?: Float32Array[] | null;
    /** 选区，受控。null = 没选，编辑按钮按"整段"理解。 */
    selection: FrameRange | null;
    onSelection: (selection: FrameRange | null) => void;
    /** 横向视口，受控 —— 和频谱视图共用一份，分屏时两边才对得齐。 */
    view: FrameRange;
    onView: (view: FrameRange) => void;
    /** 播放头，采样。走带在跑的时候以走带为准，这个值只在停着的时候用。 */
    playhead?: Frame | null;
    /** 点标尺、或者拖动播放头时报出来。 */
    onSeek?: (at: Frame) => void;
    /** 走带。给了就用空格控制播放、`L` 循环选区；不给就只画外面传进来的播放头。 */
    transport?: Transport | null;
    /** 一次编辑意图。第二个参数是当时的选区，null 表示"对整段"。 */
    onAction: (action: WaveAction, selection: FrameRange | null) => void;
    /** 剪贴板里有东西吗 —— 决定粘贴按钮灰不灰。 */
    canPaste?: boolean;
    /** 增益包络（对应 `Clip.gain` 是折线的那种）。不给就没有包络模式。 */
    envelope?: Envelope | null;
    /**
     * 把这一页的工具挂到哪儿去。
     *
     * 给了就整块 portal 到走带条上那条槽位里 —— 界面上**只有一条工具栏**，
     * 而它的右半边跟着"现在在哪一页"变：编曲台是速度拍号调号，卷帘是画笔和
     * 音阶，波形是剪切淡入，频谱是选区工具。上一版这几套工具各自浮在画布左上
     * 角，于是**每一页都有两条栏**，而顶上那条不管在哪一页都长得一模一样。
     *
     * 不给就照旧浮在画布上（单独挂着测的时候）。卷帘走的是同一套。
     */
    toolsHost?: HTMLElement | null;
    onEnvelope?: (envelope: Envelope) => void;
    markers?: WaveMarker[];
    onMarkers?: (markers: WaveMarker[]) => void;
    className?: string;
    /**
     * 协作里的画面 key（这条声音）。给了就把波形登记成一个画面：别人的指针、评论图钉都按「第几个采样、
     * 高度的几成」钉住，两边缩放不同也指着波形的同一处。
     */
    surfaceKey?: string | null;
}

/* ======================================================================
 * 常量
 * ==================================================================== */

/** 标尺高度。CSS 里不写死，由这里通过内联样式下发，免得两处对不上。 */
const RULER_H = 26;

/**
 * 波形那一层的位置和大小。
 *
 * **高度必须显式给**，不能写成 `top: RULER_H; bottom: 0` 让它自己撑：`<canvas>`
 * 是替换元素，绝对定位 + `height: auto` 时用的是**内在高度**（`canvas.height`），
 * `bottom` 被当成过约束丢掉。而 `fitCanvas()` 每帧把 `canvas.height` 设成
 * `clientHeight * dpr` —— 于是元素高一点 → 后备存储大一点 → 内在高度大一点 →
 * 又高一点，2 倍屏上每帧翻一番，几帧之后这一层就顶穿整个面板了。
 */
const BASE_BOX: React.CSSProperties = {top: RULER_H, height: `calc(100% - ${RULER_H}px)`};

/** 视口最窄多少采样。再窄下去一个像素不到一个采样，波形就成锯齿了。 */
const MIN_SPAN = 64;

/**
 * 波形那一层的后备存储最多按几倍算。
 *
 * 这一层是一屏一千多条紧挨着的竖线，缩到全览时几乎**盖满整块画布** —— 代价全在
 * 光栅化的填充量上，跟 JS 没关系。用户的外接屏（2560×1440 缩放 150%，
 * devicePixelRatio 1.5）上实测：
 *
 *   | 波形层 dpr | 拖 25 次选区 | 帧间隔 p90 | 掉帧 |
 *   |---|---|---|---|
 *   | 1.5（2352×1867） | 15.1 s | 633 ms | 23/25 |
 *   | 1  （1568×1245） | 1.3 s  | 16.8 ms | 0 |
 *
 * 两边的 JS 都是 1 ms 上下一帧，CSS 尺寸一模一样，只差后备存储的像素数 ——
 * 2.25 倍的像素换来 37 倍的耗时，是一道悬崖不是一条斜坡。也正因为是**填充量**
 * 而不是画布大小：同一块屏上钢琴卷帘的四层 2268×1834 画布一帧都不掉，因为它画的
 * 是细线和几十个小方块。
 *
 * 1 倍画一屏密集竖线肉眼几乎看不出差别（相邻列本来就只差一个像素，实测截图对比
 * 基本认不出来），而播放头、选区边界那种一像素的线在 over 层，仍然是真实 dpr。
 */
const BASE_MAX_DPR = 1;

/**
 * 命中一个包络节点算多少像素。
 *
 * 圆点半径由 render/waveform 定（画的人说了算），这里只往外放宽一点 —— 手上
 * 的鼠标没有那么准，正好等于半径的话十次里有三次抓不住。
 */
const NODE_HIT = ENVELOPE_DOT_R + 5;

/* 标尺刻度的候选间隔，单位秒。够密就够密，不做通用的"找漂亮数字"算法。 */
const NICE_STEPS = [
    0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5,
    1, 2, 5, 10, 15, 30, 60, 120, 300, 600
];

/* ======================================================================
 * 小工具
 * ==================================================================== */

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const niceStep = (want: number): number => {
    for (const s of NICE_STEPS) {
        if (s >= want) {
            return s;
        }
    }
    return NICE_STEPS[NICE_STEPS.length - 1];
};

/**
 * 标尺上一格的文字，`0:01.5` 这种。
 *
 * 小数位跟着刻度间隔走：一格 1 秒还写三位小数，一排 `0:01.000` 只是噪音。
 */
const formatTick = (seconds: Seconds, step: number): string => {
    const total = Math.max(0, seconds);
    const min = Math.floor(total / 60);
    const rest = total - (min * 60);
    const digits = step >= 1 ? 0 : (step >= 0.1 ? 1 : (step >= 0.01 ? 2 : 3));
    const text = rest.toFixed(digits);
    return `${min}:${rest < 10 ? '0' : ''}${text}`;
};

/** 选区读数用的短时间，`1.234 秒`。 */
const formatSpan = (seconds: Seconds): string => i18nT('{p} 秒', {p: seconds.toFixed(3)});

/** 正规化一段区间：谁在前谁在后不该由拖动方向决定。 */
const order = (a: Frame, b: Frame): FrameRange => (a <= b ? {from: a, to: b} : {from: b, to: a});

/* ======================================================================
 * 组件
 * ==================================================================== */

type Drag =
    | {kind: 'select'; anchor: Frame}
    | {kind: 'pan'; x: number; from: Frame; to: Frame}
    | {kind: 'scrub'}
    | {kind: 'node'; index: number};

/**
 * 波形编辑器。
 *
 * 受控组件：选区、视口、包络、标记点全部由外面拿着，这里只报变化 —— 频谱视图
 * 要跟它共享同一个视口，状态放在这里面两边就同步不了。
 */
export const WaveView: React.FC<WaveViewProps> = ({
    doc, channels: given, selection, onSelection, view, onView, playhead, onSeek, transport,
    onAction, canPaste, envelope, onEnvelope, markers, onMarkers, className, toolsHost, surfaceKey
}) => {
    const stage = useRef<HTMLDivElement>(null);
    const rulerRef = useRef<HTMLCanvasElement>(null);
    const baseRef = useRef<HTMLCanvasElement>(null);
    const overRef = useRef<HTMLCanvasElement>(null);
    const drag = useRef<Drag | null>(null);
    const space = useRef(false);
    /* ⋯ 弹出层的宿主，点到它外面就收起来。 */
    const moreHost = useRef<HTMLDivElement>(null);
    /* 效果面板的宿主，同上。 */
    const fxHost = useRef<HTMLDivElement>(null);

    const [mode, setMode] = useState<'select' | 'envelope'>('select');
    /** 效果面板开着没有。它比 ⋯ 大得多，所以自己一个状态。 */
    const [fx, setFx] = useState(false);
    const [looping, setLooping] = useState(false);
    const [playing, setPlaying] = useState(false);
    const [more, setMore] = useState(false);
    const [box, setBox] = useState({width: 0, height: 0});
    const pal = usePalette();

    /*
     * 峰值缓存跟着文档整体重建。
     *
     * 一次重建要扫一遍全部采样，几十毫秒；但它只在文档真的变了的时候发生，而
     * 拖选、缩放、播放这些高频操作一次都不碰它 —— 那才是要省的地方。
     */
    /*
     * 摆平后的采样。
     *
     * **外面算过就用外面那份**：外壳自己也要一份（频谱、播放都要），两边各算一遍
     * 的话，一次编辑就是两次全量摆平 —— 204 秒立体声上实测每次 116 ms + 72 MB，
     * 一次删除选区光这一项就是 232 ms 的主线程长任务。
     */
    const channels = useMemo(
        () => given ?? renderClipsSync(doc),
        [given, doc]
    );
    const peaks = useMemo(() => buildPeaks(channels, doc.sampleRate), [channels, doc.sampleRate]);
    const length = useMemo(() => docLength(doc), [doc]);
    const total = Math.max(1, length);
    const rate = doc.sampleRate;

    /*
     * 一个采样都没有的文档不画画布，画一句话。
     *
     * 第一版这里是一整块纯黑：`drawWaveform` 拿到长度为 0 的峰值缓存什么都不画，
     * 屏幕上就只剩凹槽色 —— 看着像坏了（UI-SPEC §7、铁律 2）。
     */
    const isEmpty = length < 1 || channels.length === 0;

    const waveH = Math.max(1, box.height - RULER_H);

    /* ---- 视口 --------------------------------------------------------- */

    const clampView = useCallback((from: number, to: number): FrameRange => {
        const span = clamp(to - from, MIN_SPAN, total);
        const start = clamp(from, 0, Math.max(0, total - span));
        return {from: start, to: start + span};
    }, [total]);

    /* ---- 播放头 ------------------------------------------------------- */

    /**
     * 现在播放头在哪（采样）。
     *
     * 走带在跑的时候从 `ctx.currentTime` 反推的位置最准，外面传进来的那个是上
     * 一次 React 渲染时的值，播放中永远慢一帧。
     */
    const headAt = useCallback((): Frame | null => {
        if (transport && transport.state.playing) {
            return transport.state.position * rate;
        }
        return playhead ?? null;
    }, [transport, playhead, rate]);

    useEffect(() => {
        if (!transport) {
            return;
        }
        return transport.subscribe(state => setPlaying(state.playing));
    }, [transport]);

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
        // isEmpty 变了画布才刚挂上，不重跑一次就永远没人观察它。
    }, [isEmpty]);

    /* ---- 画：标尺 ----------------------------------------------------- */

    const paintRuler = useCallback(() => {
        const el = rulerRef.current;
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

        const span = (view.to - view.from) / rate;
        // 一格至少 78 像素，密到读不出来的刻度不如不画。
        const step = niceStep((span * 78) / Math.max(1, width));
        const minor = step / 5;
        const first = Math.floor((view.from / rate) / minor) * minor;

        ctx.font = '10px system-ui, sans-serif';
        ctx.textBaseline = 'alphabetic';
        for (let t = first; t <= (view.to / rate) + minor; t += minor) {
            const x = Math.round(xAtFrame(t * rate, {from: view.from, to: view.to, width, dpr: got.dpr})) + 0.5;
            if (x < -40 || x > width + 40) {
                continue;
            }
            // 浮点累加会让 12 * 0.05 差那么一点点，判断整不整格要留余量。
            const isMajor = Math.abs((t / step) - Math.round(t / step)) < 1e-6;
            ctx.strokeStyle = isMajor ? p.lineStrong : p.grid;
            ctx.beginPath();
            ctx.moveTo(x, isMajor ? height - 9 : height - 4);
            ctx.lineTo(x, height);
            ctx.stroke();
            if (isMajor) {
                ctx.fillStyle = p.textDim;
                ctx.fillText(formatTick(t, step), x + 4, height - 12);
            }
        }

        // 底边一道发丝线，把标尺和波形分开。
        ctx.strokeStyle = p.line;
        ctx.beginPath();
        ctx.moveTo(0, height - 0.5);
        ctx.lineTo(width, height - 0.5);
        ctx.stroke();

        for (const marker of markers ?? []) {
            const x = Math.round(xAtFrame(marker.at, {from: view.from, to: view.to, width, dpr: got.dpr})) + 0.5;
            if (x < 0 || x > width) {
                continue;
            }
            ctx.fillStyle = p.accent;
            ctx.beginPath();
            ctx.moveTo(x, 3);
            ctx.lineTo(x + 9, 6.5);
            ctx.lineTo(x, 10);
            ctx.closePath();
            ctx.fill();
            ctx.fillRect(x - 0.5, 3, 1, height - 3);
            if (marker.label) {
                ctx.fillStyle = p.textDim;
                ctx.fillText(marker.label, x + 12, 10);
            }
        }
    }, [view, rate, markers, pal]);

    /* ---- 画：波形 ----------------------------------------------------- */

    const paintBase = useCallback(() => {
        const el = baseRef.current;
        if (!el) {
            return;
        }
        // 这一层按 1 倍画，理由见 BASE_MAX_DPR。
        const got = fitCanvas(el, BASE_MAX_DPR);
        if (!got) {
            return;
        }
        const {ctx, width, height, dpr} = got;
        ctx.clearRect(0, 0, width, height);
        drawWaveform(ctx, height, {
            peaks,
            view: {from: view.from, to: view.to, width, dpr},
            palette: pal,
            // 选区和播放头都在上面那层，这里给 null —— 否则拖一次选区、播放一次
            // 就得重画整条波形。
            selection: null,
            playhead: null,
            // 包络的曲线和圆点交给它画。这一层重画的时机是"文档/视口/选区变了"，
            // 包络也正好属于这一档；而命中测试用的是它导出的 yAtGain/gainAtY，
            // 两边同一套换算，不会出现"看得见但点不中"。
            envelope: envelope ?? undefined,
            markers
        });
    }, [peaks, view, markers, envelope, pal]);

    /* ---- 画：选区与播放头 ---------------------------------------------- */

    /*
     * 这一层是真实 dpr：它上面全是一像素的线，糊了就看得出来。
     * 也正因为如此，它上面**只能有线**，一块满铺的填充画在这里就把 BASE_MAX_DPR
     * 省下来的填充量原样加回去了 —— 选区那块蒙版是例外，它只盖住拖出来的那一段。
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
        const {ctx, width, height, dpr} = got;
        const p = pal;
        const port = {from: view.from, to: view.to, width, dpr};
        ctx.clearRect(0, 0, width, height);

        // 选区：蒙版加两条边界线。从标尺底下开始，跟波形那一层对齐。
        if (selection && selection.to > selection.from) {
            const a = clamp(xAtFrame(Math.min(selection.from, selection.to), port), 0, width);
            const b = clamp(xAtFrame(Math.max(selection.from, selection.to), port), 0, width);
            if (b > a) {
                ctx.fillStyle = p.selection;
                ctx.fillRect(a, RULER_H, b - a, height - RULER_H);
                ctx.strokeStyle = p.accent;
                ctx.lineWidth = 1;
                ctx.beginPath();
                for (const x of [a, b]) {
                    // 两条边界各自贴到像素中心，拖选时才不会一条实一条虚。
                    const at = Math.round(x) + 0.5;
                    ctx.moveTo(at, RULER_H);
                    ctx.lineTo(at, height);
                }
                ctx.stroke();
            }
        }

        const head = headAt();
        if (head !== null) {
            const x = Math.round(xAtFrame(head, port)) + 0.5;
            if (x >= -1 && x <= width + 1) {
                ctx.strokeStyle = p.playhead;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, height);
                ctx.stroke();
                // 标尺上一个小三角，告诉人这根线是可以抓的。
                ctx.fillStyle = p.playhead;
                ctx.beginPath();
                ctx.moveTo(x - 5, 0);
                ctx.lineTo(x + 5, 0);
                ctx.lineTo(x, 7);
                ctx.closePath();
                ctx.fill();
            }
        }
    }, [view, headAt, selection, pal]);

    /* ---- 重画的时机 --------------------------------------------------- */

    useEffect(() => {
        const id = requestAnimationFrame(paintRuler);
        return () => cancelAnimationFrame(id);
    }, [paintRuler, box]);

    useEffect(() => {
        const id = requestAnimationFrame(paintBase);
        return () => cancelAnimationFrame(id);
    }, [paintBase, box]);

    useEffect(() => {
        if (!playing) {
            const id = requestAnimationFrame(paintOver);
            return () => cancelAnimationFrame(id);
        }
        let id = 0;
        const tick = (): void => {
            // 循环播放选区：走带本身只认乐谱的 loop，波形这边自己在边界拉回去。
            if (looping && selection && transport) {
                const at = transport.state.position * rate;
                if (at >= selection.to || at < selection.from - 1) {
                    transport.play(selection.from / rate);
                }
            }
            paintOver();
            id = requestAnimationFrame(tick);
        };
        id = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(id);
    }, [playing, paintOver, box, looping, selection, transport, rate]);

    /* ---- 缩放与平移 --------------------------------------------------- */

    useEffect(() => {
        const el = stage.current;
        if (!el) {
            return;
        }
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            const rect = el.getBoundingClientRect();
            const x = e.clientX - rect.left;
            const width = Math.max(1, rect.width);
            if (e.shiftKey) {
                const along = e.deltaX !== 0 ? e.deltaX : e.deltaY;
                const span = view.to - view.from;
                onView(clampView(view.from + ((along / width) * span), view.to + ((along / width) * span)));
                return;
            }
            /*
             * 以鼠标为中心缩放：光标底下的那个采样必须原地不动。
             *
             * 这是缩放手感的全部 —— 换成以视口中心缩放，人要一边滚一边追着自
             * 己想看的地方跑。
             */
            const span = view.to - view.from;
            const anchor = view.from + ((x / width) * span);
            const next = clamp(span * Math.exp(e.deltaY / 400), MIN_SPAN, total);
            onView(clampView(anchor - ((x / width) * next), anchor - ((x / width) * next) + next));
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, [view, onView, clampView, total, isEmpty]);

    /* ---- ⋯ 弹出层 ------------------------------------------------------ */

    /*
     * 点到浮层外面、或者按 Esc，就收起来。
     *
     * 捕获阶段监听：画布自己吃 pointerdown 并且会 setPointerCapture，冒泡阶段
     * 挂在 window 上的这一份可能永远等不到。
     */
    useEffect(() => {
        if (!more) {
            return;
        }
        const away = (e: PointerEvent): void => {
            if (!(e.target instanceof Node) || !moreHost.current?.contains(e.target)) {
                setMore(false);
            }
        };
        const esc = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setMore(false);
            }
        };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', esc, true);
        return () => {
            window.removeEventListener('pointerdown', away, true);
            window.removeEventListener('keydown', esc, true);
        };
    }, [more]);

    /* 效果面板同上。两个各自一份，免得开着一个又开另一个时互相把对方关掉。 */
    useEffect(() => {
        if (!fx) {
            return undefined;
        }
        const away = (e: PointerEvent): void => {
            if (!(e.target instanceof Node) || !fxHost.current?.contains(e.target)) {
                setFx(false);
            }
        };
        const esc = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setFx(false);
            }
        };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', esc, true);
        return () => {
            window.removeEventListener('pointerdown', away, true);
            window.removeEventListener('keydown', esc, true);
        };
    }, [fx]);

    useEffect(() => {
        const down = (e: KeyboardEvent): void => {
            if (e.code === 'Space' && !e.repeat) {
                space.current = true;
            }
        };
        const up = (e: KeyboardEvent): void => {
            if (e.code === 'Space') {
                space.current = false;
            }
        };
        window.addEventListener('keydown', down);
        window.addEventListener('keyup', up);
        return () => {
            window.removeEventListener('keydown', down);
            window.removeEventListener('keyup', up);
        };
    }, []);

    /* ---- 指针 --------------------------------------------------------- */

    const local = (e: React.PointerEvent | React.MouseEvent): {x: number; y: number; width: number} => {
        const rect = stage.current?.getBoundingClientRect();
        return {
            x: e.clientX - (rect?.left ?? 0),
            y: e.clientY - (rect?.top ?? 0),
            width: Math.max(1, rect?.width ?? 1)
        };
    };

    const frameOf = (x: number, width: number): Frame =>
        clamp(frameAtX(x, {from: view.from, to: view.to, width, dpr: 1}), 0, total);

    /**
     * Alt 拖动把端点吸到零交叉点上。
     *
     * 剪掉的两头不在零上就是一个阶跃，听起来是"啪"的一声。吸附让不知道这件事
     * 的人也踩不到。空文档（没有声道）时原样返回。
     */
    const snap = (at: Frame, on: boolean): Frame => (
        on && channels[0] ? findZeroCrossing(channels[0], Math.round(at), 1) : at
    );

    /**
     * 离哪个包络节点最近，超过 NODE_HIT 像素就算没点中。
     *
     * 横向按 `peaks.length` 折算，不用 `docLength` —— drawWaveform 画圆点时用的
     * 就是它，差一个采样都会让圆点和命中范围错开。
     */
    const nodeAt = (x: number, y: number, width: number): number => {
        const points = envelope?.points ?? [];
        const span = Math.max(1, peaks.length);
        let best = -1;
        let bestD = NODE_HIT;
        for (let i = 0; i < points.length; i++) {
            const px = xAtFrame(points[i].t * span, {from: view.from, to: view.to, width, dpr: 1});
            const py = RULER_H + yAtGain(points[i].v, waveH);
            const d = Math.hypot(px - x, py - y);
            if (d < bestD) {
                bestD = d;
                best = i;
            }
        }
        return best;
    };

    const setPoints = (points: {t: number; v: number}[]): void => {
        onEnvelope?.({points: [...points].sort((a, b) => a.t - b.t)});
    };

    const onDown = (e: React.PointerEvent): void => {
        stage.current?.focus();
        const {x, y, width} = local(e);
        const at = frameOf(x, width);

        if (e.button === 1 || space.current) {
            e.preventDefault();
            drag.current = {kind: 'pan', x, from: view.from, to: view.to};
            (e.target as Element).setPointerCapture?.(e.pointerId);
            return;
        }
        if (e.button !== 0) {
            return;
        }
        (e.target as Element).setPointerCapture?.(e.pointerId);

        if (y < RULER_H) {
            drag.current = {kind: 'scrub'};
            onSeek?.(at);
            return;
        }
        if (mode === 'envelope') {
            const hit = nodeAt(x, y, width);
            if (hit >= 0) {
                drag.current = {kind: 'node', index: hit};
                return;
            }
            // 包络模式下空白处是平移 —— 这里没有"拖出一个选区"的意思。
            drag.current = {kind: 'pan', x, from: view.from, to: view.to};
            return;
        }

        const snapped = snap(at, e.altKey);
        if (e.shiftKey && selection) {
            // Shift 是"从另一头扩展"，所以锚点取离鼠标远的那一端。
            const anchor = Math.abs(at - selection.from) > Math.abs(at - selection.to)
                ? selection.from
                : selection.to;
            drag.current = {kind: 'select', anchor};
            onSelection(order(anchor, snapped));
            return;
        }
        drag.current = {kind: 'select', anchor: snapped};
        onSelection(null);
    };

    const onMove = (e: React.PointerEvent): void => {
        const d = drag.current;
        if (!d) {
            return;
        }
        const {x, y, width} = local(e);
        if (d.kind === 'pan') {
            const span = d.to - d.from;
            const shift = ((d.x - x) / width) * span;
            onView(clampView(d.from + shift, d.to + shift));
            return;
        }
        if (d.kind === 'scrub') {
            onSeek?.(frameOf(x, width));
            return;
        }
        if (d.kind === 'node') {
            const points = [...(envelope?.points ?? [])];
            const pt = points[d.index];
            if (!pt) {
                return;
            }
            points[d.index] = {
                t: clamp(frameOf(x, width) / Math.max(1, peaks.length), 0, 1),
                v: gainAtY(y - RULER_H, waveH)
            };
            // 拖动中不排序：排序会换掉索引，手上的点会突然跳给别人。
            onEnvelope?.({points});
            return;
        }
        const range = order(d.anchor, snap(frameOf(x, width), e.altKey));
        onSelection(range.to - range.from < 2 ? null : range);
    };

    const onUp = (e: React.PointerEvent): void => {
        const d = drag.current;
        drag.current = null;
        (e.target as Element).releasePointerCapture?.(e.pointerId);
        if (d?.kind === 'node') {
            setPoints(envelope?.points ?? []);
        }
    };

    const onDouble = (e: React.MouseEvent): void => {
        const {x, y, width} = local(e);
        if (y < RULER_H) {
            return;
        }
        if (mode === 'envelope') {
            const hit = nodeAt(x, y, width);
            const points = [...(envelope?.points ?? [])];
            if (hit >= 0) {
                points.splice(hit, 1);
            } else {
                points.push({
                    t: clamp(frameOf(x, width) / Math.max(1, peaks.length), 0, 1),
                    v: gainAtY(y - RULER_H, waveH)
                });
            }
            setPoints(points);
            return;
        }
        onSelection({from: 0, to: total});
    };

    const onMenu = (e: React.MouseEvent): void => {
        if (mode !== 'envelope') {
            return;
        }
        e.preventDefault();
        const {x, y, width} = local(e);
        const hit = nodeAt(x, y, width);
        if (hit >= 0) {
            const points = [...(envelope?.points ?? [])];
            points.splice(hit, 1);
            setPoints(points);
        }
    };

    /* ---- 键盘 --------------------------------------------------------- */

    const togglePlay = useCallback(() => {
        if (!transport) {
            return;
        }
        if (transport.state.playing) {
            transport.stop();
            return;
        }
        const from = selection ? selection.from : (headAt() ?? 0);
        transport.play(from / rate);
    }, [transport, selection, headAt, rate]);

    const addMarker = useCallback(() => {
        if (!onMarkers) {
            return;
        }
        const at = Math.round(headAt() ?? selection?.from ?? view.from);
        const list = [...(markers ?? []), {at, label: i18nT('标记 {p}', {p: (markers?.length ?? 0) + 1})}];
        list.sort((a, b) => a.at - b.at);
        onMarkers(list);
    }, [onMarkers, markers, headAt, selection, view.from]);

    const onKey = (e: React.KeyboardEvent): void => {
        const key = e.key.toLowerCase();
        if (e.code === 'Space') {
            e.preventDefault();
            togglePlay();
            return;
        }
        if (e.ctrlKey || e.metaKey) {
            const map: Record<string, WaveAction> = {x: 'cut', c: 'copy', v: e.shiftKey ? 'paste-mix' : 'paste'};
            const action = map[key];
            if (action) {
                e.preventDefault();
                onAction(action, selection);
            }
            return;
        }
        if (key === 'l') {
            setLooping(v => !v);
        } else if (key === 'm') {
            addMarker();
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            onAction('delete', selection);
        } else if (e.key === 'Escape') {
            onSelection(null);
        }
    };

    /* ---- 按钮 --------------------------------------------------------- */

    const has = selection !== null && selection.to > selection.from;
    const act = (action: WaveAction) => () => onAction(action, selection);
    /* 弹出层里按一下就收起来 —— 菜单开着挡住的正是刚改过的那段波形。 */
    const pick = (action: WaveAction) => () => {
        setMore(false);
        onAction(action, selection);
    };

    /*
     * 贴着底边的那块读数。
     *
     * 没有选区时也说一句 —— 一屏之内一个字都没有，人不知道自己该干什么，这是
     * 第一版最挨骂的地方。
     */
    const tick = (frame: Frame): string => formatTick(frame / rate, 0.01);
    const badge = has
        ? (
            <>
                {`${tick(selection.from)} – ${tick(selection.to)}`}
                <span className="s2-dim">
                    {i18nT(' 共 {p}', {p: formatSpan((selection.to - selection.from) / rate)})}
                </span>
            </>
        )
        : i18nT('总长 {p} · 拖动选取区域，双击全选', {p: formatSpan(total / rate)});

    /*
     * ⋯ 弹出层：剩下那六个编辑动作，加上循环和打标记。
     *
     * 拆成一个变量而不是直接写在 return 里：嵌到第五层之后每行只剩四十来列能写
     * 字，一句中文提示要断成三行，读的人得横着拼。
     */
    const overflow = (
        <div className="s2-overflow s2-wave-more">
            <div className="s2-pop-title">{i18nT('选中的这段')}</div>
            <Btn icon="crop" size="sm" disabled={!has} onClick={pick('trim')}>{i18nT('裁剪')}</Btn>
            <Btn icon="mute" size="sm" disabled={!has} onClick={pick('silence')}>{i18nT('静音')}</Btn>
            <Btn icon="fade-in" size="sm" disabled={!has} onClick={pick('fade-in')}>{i18nT('淡入')}</Btn>
            <Btn icon="fade-out" size="sm" disabled={!has} onClick={pick('fade-out')}>{i18nT('淡出')}</Btn>

            <div className="s2-pop-title">{i18nT('整段')}</div>
            <Btn icon="reverse" size="sm" onClick={pick('reverse')}>{i18nT('反向播放')}</Btn>
            <Btn icon="normalize" size="sm" onClick={pick('normalize')}>{i18nT('标准化音量')}</Btn>
            <Hint>{i18nT('标准化将音量提升至刚好不削波。已选中区域时，这两项仅作用于选区。')}</Hint>

            <div className="s2-pop-title">{i18nT('播放与标记')}</div>
            <Btn
                icon="loop"
                size="sm"
                on={looping}
                disabled={!transport}
                onClick={() => setLooping(v => !v)}
            >{i18nT('循环播放选区')}</Btn>
            <Btn
                icon="plus"
                size="sm"
                disabled={!onMarkers}
                onClick={() => {
                    setMore(false);
                    addMarker();
                }}
            >{i18nT('在播放头处添加标记')}</Btn>
            <Hint>
                {i18nT('空格 播放 · L 循环选区 · M 添加标记 · 按住 Alt 拖动时，选区两端会吸附到零点，剪切后不会产生爆音。')}
            </Hint>
        </div>
    );

    if (isEmpty) {
        return (
            <div className={className ? `s2 s2-wave ${className}` : 's2 s2-wave'}>
                <Empty icon="wave">
                    <div className="s2-empty-title">{i18nT('这个声音是空的')}</div>
                    <div className="s2-empty-hint">
                        {i18nT('该声音不含任何采样。请从左侧列表选择其他声音，或录制新的声音。')}
                    </div>
                </Empty>
            </div>
        );
    }

    /*
     * 这一页的工具。
     *
     * 只留工具选择和最常用的四个编辑键，其余进 ⋯ —— 一排十个按钮谁也认不出
     * 哪个是哪个（UI-SPEC §0：默认可见的可点控件不超过 12 个）。
     *
     * 给了 `toolsHost` 就整块搬到走带条上，界面上只留一条工具栏；没给才浮在
     * 画布左上角（单独挂着测的时候）。JSX 注释不能写在一个表达式变量的开头，
     * 所以这段说明留在外面。
     */
    const tools = (
        <div
            className={toolsHost
                ? 's2-tools'
                : (more ? 's2-float is-tools is-open' : 's2-float is-tools')}
        >
            <Group>
                <Btn
                    icon="select"
                    size="sm"
                    on={mode === 'select'}
                    title={i18nT('选择：拖动选取区域')}
                    onClick={() => setMode('select')}
                />
                <Btn
                    icon="envelope"
                    size="sm"
                    on={mode === 'envelope'}
                    title={i18nT('音量包络：画一条音量曲线')}
                    disabled={!onEnvelope}
                    onClick={() => setMode('envelope')}
                />
            </Group>
            <Sep />
            <Btn icon="cut" size="sm" title={i18nT('剪切')} disabled={!has} onClick={act('cut')} />
            <Btn icon="copy" size="sm" title={i18nT('复制')} disabled={!has} onClick={act('copy')} />
            <Btn
                icon="paste"
                size="sm"
                title={i18nT('粘贴（按住 Shift 是混音粘贴）')}
                disabled={!canPaste}
                onClick={act('paste')}
            />
            <Btn icon="trash" size="sm" title={i18nT('删除')} disabled={!has} onClick={act('delete')} />
            <Sep />
            {/*
              * 效果。
              *
              * 单独一个按钮而不是塞进 ⋯：这是这一页上**最想被人发现**的东西
              *（"我能给它加个回声吗"），而 ⋯ 是"我知道有个功能但忘了在哪"。
              * 两者的用途正好相反。
              */}
            <div className="s2-overflow-host" ref={fxHost}>
                <Btn
                    icon="envelope"
                    size="sm"
                    on={fx}
                    title={i18nT('为声音添加效果')}
                    onClick={() => setFx(v => !v)}
                >{i18nT('效果')}</Btn>
                {fx ? (
                    <div className="s2-fx-panel">
                        <div className="s2-pop-title">
                            {has ? i18nT('对选中区域') : i18nT('对整段声音')}
                        </div>
                        <div className="s2-fx-grid">
                            {EFFECTS.map(item => (
                                <button
                                    key={item.action}
                                    type="button"
                                    className="s2-fx-cell"
                                    title={i18nT(item.hint)}
                                    onClick={() => {
                                        setFx(false);
                                        onAction(item.action, selection);
                                    }}
                                >
                                    <Icon name={item.icon} size={16} />
                                    <span className="s2-fx-label">{i18nT(item.label)}</span>
                                    <span className="s2-fx-hint">{i18nT(item.hint)}</span>
                                </button>
                            ))}
                        </div>
                        <Hint>{i18nT('如不满意，可撤销（Ctrl+Z）。效果可叠加。')}</Hint>
                    </div>
                ) : null}
            </div>
            <Sep />
            <div className="s2-overflow-host" ref={moreHost}>
                <Btn
                    size="sm"
                    className="s2-more"
                    on={more}
                    title={i18nT('更多编辑')}
                    onClick={() => setMore(v => !v)}
                >⋯</Btn>
                {more ? overflow : null}
            </div>
        </div>
    );

    /*
     * 协作画面：文档坐标 x = 第几个采样、y = 波形区高度的几成（0 顶、1 底）。视口变了告诉指针层重画。
     */
    const surfaceGeo = useRef({view, box, onView, clampView});
    surfaceGeo.current = {view, box, onView, clampView};
    useEffect(() => {
        const el = stage.current;
        if (!surfaceKey || !el) {
            return undefined;
        }
        return registerSurface({
            key: surfaceKey,
            host: el,
            panTo: x => {
                const g = surfaceGeo.current;
                const half = (g.view.to - g.view.from) / 2;
                g.onView(g.clampView(x - half, x + half));
            },
            getViewState: () => ({...surfaceGeo.current.view}),
            setViewState: value => {
                const v = value as Partial<FrameRange> | null;
                if (v && typeof v.from === 'number' && typeof v.to === 'number' &&
                    Number.isFinite(v.from) && Number.isFinite(v.to) && v.to > v.from) {
                    const g = surfaceGeo.current;
                    g.onView(g.clampView(v.from, v.to));
                }
            },
            toDoc: (cx, cy) => {
                const r = el.getBoundingClientRect();
                const g = surfaceGeo.current;
                const y = cy - r.top - RULER_H;
                const h = Math.max(1, r.height - RULER_H);
                if (cx < r.left || cx > r.right || y < 0 || y > h) {
                    return null;
                }
                return {x: frameAtX(cx - r.left, {from: g.view.from, to: g.view.to, width: r.width, dpr: 1}), y: y / h};
            },
            toClient: p => {
                const r = el.getBoundingClientRect();
                const g = surfaceGeo.current;
                const h = Math.max(1, r.height - RULER_H);
                return {x: r.left + xAtFrame(p.x, {from: g.view.from, to: g.view.to, width: r.width, dpr: 1}), y: r.top + RULER_H + p.y * h};
            }
        });
    }, [surfaceKey]);
    useEffect(() => {
        surfaceMoved();
    }, [view.from, view.to, box.width, box.height]);

    return (
        <div className={className ? `s2 s2-wave ${className}` : 's2 s2-wave'}>
            <div
                className="s2-wave-stage"
                ref={stage}
                tabIndex={0}
                onKeyDown={onKey}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                onDoubleClick={onDouble}
                onContextMenu={onMenu}
            >
                <canvas className="s2-wave-layer s2-wave-ruler" ref={rulerRef} style={{height: RULER_H}} />
                <canvas className="s2-wave-layer s2-wave-base" ref={baseRef} style={BASE_BOX} />
                <canvas className="s2-wave-layer s2-wave-over" ref={overRef} />

                <div className="s2-badge s2-wave-badge">{badge}</div>
            </div>

            {mode === 'envelope'
                ? <div className="s2-wave-note">{i18nT('双击加点 · 拖动改音量 · 右键删点')}</div>
                : null}

            {toolsHost ? createPortal(tools, toolsHost) : tools}
        </div>
    );
};

export default WaveView;
