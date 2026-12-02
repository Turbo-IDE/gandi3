/*
 * 钢琴卷帘 —— **片段编辑器**（ARRANGE-SPEC §2.2、设计文档 §7.1）。
 *
 * 这一版的作用域从"一整条轨道"收窄到**一个片段**（`Region`）：横轴的 0 就是片段
 * 的开头，`Note.start` 也是相对片段开头的（ARRANGE-SPEC 铁律 1）。左右两侧画出
 * 相邻片段的影子，顶上一条返回编曲台的路径。
 *
 * 这个文件只管**手势和排版**：谁被点到了、拖到哪儿去了、画布怎么叠。
 * 一切坐标换算和命中测试都调 `render/pianoroll.ts`，一切乐谱改动都调
 * `model/score.ts` 的纯函数 —— 这两条是硬的。UI 自己再算一遍坐标，就是
 * 两份迟早会走散的代码；UI 自己改音符数组，撤销栈就接不住。
 *
 * 画布叠了四层，按"多久变一次"分的：
 *
 *   网格   视口不动就不重画（底色、音阶高亮、描图纸、小节线、片段外压暗）
 *   音符   每次编辑重画；拖动期间画的是预览，不是乐谱
 *   编辑   只有框选框
 *   播放头 每帧都重画，但只有它
 *
 * 分这一刀的全部理由是：**播放头每帧都动，音符和描图纸每帧都不动**。合成
 * 一层的话，播放时每帧都要连描图纸一起重描一遍。
 *
 * ── 手感三条（ARRANGE-SPEC §3，这一版重写的地方）───────────────────────
 *
 * 1. **点一下 = 一个量化格长度的音符，位置就是点的那一格。**
 *    上一版是"按下就进拖长度模式"：按下时长度给 `grid`，可只要指针动一像素，
 *    `onMove` 就把长度换成 `snap(指针) - start`；同一格里这个差是 0，被
 *    `Math.max(minLength, …)` 兜成 `grid/4`。于是一次普通的点击（真实鼠标点击
 *    总会带一两像素的抖动）看起来就是"先出现一长条、然后又变短"，落下来的还
 *    是个四分之一格的碎音符。这一版加了 {@link DRAG_THRESHOLD_PX}：没越过阈值
 *    就**一个字都不改**，长度稳稳是一格。
 * 2. **位置用按下那一刻的坐标，而且是"点中的那一格"**（{@link snapFloor}），
 *    不是最近的格线。`snapBeat` 是四舍五入的，点在格子右半边时音符会跳到下一
 *    格去 —— 那就是用户说的"有时候位置还不一样"。四舍五入对**拖动的位移**是
 *    对的（那是相对量），对**放置的落点**是错的。
 * 3. **一次手势 = 一步撤销。** 拖动期间只改本地的 `drag` 状态、画预览，松手才
 *    调一次 `onScore`。批量操作（删、粘贴、复制、方向键）同样各只调一次。
 */

import {createPortal} from 'react-dom';
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {
    AutomationKind, AutomationPoint, Beats, Midi, Note, PitchViewport, Region, Score,
    Spectrogram, TimeViewport, Track
} from '../model/types';
import {barsInRange, beatsToSeconds, secondsToBeats, tempoSegments} from '../model/time';
import {fitCanvas, usePalette} from '../render/palette';
import type {PianoRollOpts} from '../render/pianoroll';
import {beatAtX, drawPianoRoll, noteAt, pitchAtY, pitchValueAtY, xAtBeat, yAtPitch} from '../render/pianoroll';
import {dragsOn, registerSurface, reportDrag, surfaceMoved} from '@/collab/surfaces';
import {useLiveCollab} from '@/collab/useLive';
import {keyAt, noteName, snapToScale} from '../model/scale';
import {drumKitFor, drumName} from '../model/drums';
import {quantize, snapBeat} from '../model/quantize';
import {glueNotes, humanizeNotes, legatoNotes, sliceNotes, splitNotes} from '../model/notes';
import {
    MIN_NOTE_LENGTH, addNote, addNotes, findRegion, flattenTrack, moveNotes, newId,
    regionRepeat, removeNotes, resizeNotes, setRegionAutomation, setRegionNotes, setVelocity
} from '../model/score';
import AutomationLane, {PLAY_KINDS} from './AutomationLane';
import {previewNote} from '../audio/transport';
import type {Transport as TransportHandle} from '../audio/transport';
import {useLivePlayhead} from './playhead';
import {createGlide, following, followSpan, pageSpan} from './follow';
import {keepSize, observeSize} from './measure';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {Btn, Empty, Group, HScroll, Hint, Row, Select, Sep, Slider, noBrowserMenu} from './bits';
import {Icon, type IconName} from './icons';
import './css/roll.css';
import {t as i18nT} from '@/i18n';

/* ======================================================================
 * 对外的形状
 * ==================================================================== */

/** 手上拿的工具。力度是独立一档，因为它把"纵向拖"整个换了含义。 */
export type RollTool = 'draw' | 'select' | 'velocity';

/** [跟着音阶] 的三档（设计文档 §7.5）。 */
export type ScaleFollow = 'off' | 'on' | 'lock';

export interface PianoRollProps {
    score: Score;
    /**
     * 正在编辑的片段所在的轨道。
     *
     * 只用来兜底：片段 id 在整份乐谱里唯一，本组件优先用 `findRegion` 去找，
     * 因为编曲台里片段可以跨轨拖，外面手上那个 trackId 随时可能已经过期。
     */
    trackId: string;
    /** 正在编辑的**片段**。找不到就画空状态。 */
    regionId: string;
    /**
     * 一切改动都从这里出去；本组件不持有乐谱。
     *
     * **一次手势只调一次**（ARRANGE-SPEC §3.4）：拖动 20 个音符发一次，
     * 撤销就是一步。
     */
    onScore: (score: Score) => void;
    /**
     * 协作：这条声音在协作里叫什么（声音条目 id）。给了才显示协作者的指针、实时拖动；
     * 两个人开着同一条声音的同一个片段才互相看得见。
     */
    collabKey?: string | null;
    /** 返回编曲台。不给就不画那条返回路径。 */
    onBack?: () => void;
    /** 选中的音符 id。受控 —— 检查器和别的视图要看同一份选区。 */
    selected: Set<string>;
    onSelected: (ids: Set<string>) => void;
    /**
     * 播放头，单位拍，**绝对时间**（整条轨道的时间线上第几拍）。
     *
     * 这里收绝对值而不是片段内的相对值，是因为走带根本不知道有片段这回事，
     * 换算成"片段内第几拍"（还要把 `repeat` 折回来）只有本组件算得对。
     * 静止时用这个值；在放的时候以 `transport` 为准。
     */
    playhead: Beats;
    /**
     * 走带本体。给了就自己按帧取播放头，不等外面把位置塞进来。
     *
     * 位置从外壳的 state 往下传的话，播放时整棵组件树每帧重渲染一次（见
     * `ui/playhead.ts`）；这里自己订阅，重渲染就只剩卷帘一个。
     */
    transport?: TransportHandle | null;
    /** 点标尺跳转。参数是**绝对**拍，和 `playhead` 同一个坐标系。 */
    onSeek: (beat: Beats) => void;
    /**
     * 量化格，单位拍。0 = 自由，不吸附。
     *
     * 只读：改它的那个下拉在走带条上（和 BPM、拍号、调号一组）。卷帘上再放一个
     * 就是两条工具栏各有一份同样的东西。
     */
    grid: Beats;
    scaleFollow: ScaleFollow;
    onScaleFollow: (mode: ScaleFollow) => void;
    /** 可以当描图纸的声音资源（设计文档 §6.6）。 */
    backgrounds?: {id: string; name: string}[];
    backgroundId?: string | null;
    onBackgroundId?: (id: string | null) => void;
    /** 上面那个 id 对应的频谱。分析是异步的，由外壳算好递进来。 */
    background?: Spectrogram | null;
    /**
     * 把卷帘的工具挂到哪儿去。
     *
     * 外壳给的是走带条上那条槽位的 DOM 节点，工具整块 portal 过去，界面上就只有
     * 一条栏。不给就照旧浮在画布左上角（单独挂着测的时候）。
     *
     * 走 portal 而不是把工具搬到外壳去写：缩放、描图纸、影子这些状态全在卷帘
     * 内部，搬出去要把七八个 state 一起搬，portal 一行都不用动。
     */
    toolsHost?: HTMLElement | null;
}

/* 卷帘的音域：标准 88 键。再往外没有出厂乐器发得出声。 */
const PITCH_LO = 21;
const PITCH_HI = 108;

/**
 * 这条轨的音域和行名。
 *
 * 旋律轨是 88 键 + 音名；鼓轨是这套鼓的键号范围 + 鼓件名。**同一个卷帘两种行**
 * ——不是两个编辑器：框选、复制粘贴、Alt 拖复制、右键删这些手势在鼓上一样要能用，
 * 分成两个组件就意味着两套操作习惯，而用户不会记得自己现在在哪张脸上。
 */
interface RowScale {
    lo: Midi;
    hi: Midi;
    /** 行名。返回空串就不写。 */
    name: (pitch: Midi) => string;
    /** 是不是钢琴键（黑白键那一列）。鼓轨是平的一列。 */
    piano: boolean;
}

/*
 * 纵向缩放的上下限。
 *
 * 这两个数是 hi 和 lo 的**差**，不是可见行数 —— PitchViewport 的 lo/hi 是
 * 闭区间，行数是差加一。拿行数当差用的话，拉到最远时 lo 会掉到 21 以下。
 */
const ROWS_MIN = 12;
const ROWS_MAX = PITCH_HI - PITCH_LO;

/*
 * 空片段打开时的落点：纵向 C3–C6（UI-SPEC §6）。
 *
 * MIDI 的八度编号是 `Math.floor(p / 12) - 1`（跟 model/scale.ts 的 noteName
 * 一致），所以 C3 = 48、C6 = 84。横向不用默认值了 —— 片段自己有长度，进来就
 * 该正好看见这一段。
 */
const DEFAULT_LO = 48;
const DEFAULT_HI = 84;

/** 有音符时，框住它们之后上下再各留这么多个半音。 */
const PITCH_MARGIN = 2;

/*
 * 一行最高多少像素。
 *
 * `rowHeight` 是"画布高度 ÷ 行数"，所以行数少的时候不会留白，只会把每一行
 * 撑得老高 —— 两个音的轨道能撑出 75px 一行，音符看着像色块不像音符。超过这
 * 个高度就把音域**对称撑开**，多露几个八度出来，比撑高有用得多。
 *
 * 28px 是 UI-SPEC §2 里最大的那档控件高度，比它再高就不像"一行"了。
 */
const ROW_MAX_PX = 28;

/*
 * 行矮到这个高度以下就不写音名了。
 *
 * 11px 的字塞进 8px 高的一行只会露出半截，那比不写更难看 —— 铁律 3 说文字
 * 永远不许被截断，放不下就不放。
 */
const KEY_LABEL_MIN_PX = 13;

/**
 * 按下之后指针走了这么多像素，才算"用户是想拖"，不算"用户点了一下"。
 *
 * 这是 ARRANGE-SPEC §3.1 那条 bug 的正解。四像素是各家 DAW/绘图软件的通用值：
 * 再小挡不住真实鼠标点击自带的抖动，再大就要"拖一截才有反应"。
 */
const DRAG_THRESHOLD_PX = 4;

/*
 * 片段之外还给多少视野。
 *
 * 相邻片段的影子画在 `0 ~ region.length` 之外，一点余量都不留的话它们永远在
 * 屏幕外，"接不接得上"就无从判断。取片段长度的四分之一：四小节的片段两边各
 * 露一小节。
 */
const SPAN_PAD = 0.25;

/* 草稿音符的临时 id。它只活在拖动过程里，不进乐谱。 */
const DRAFT = '__draft__';

/* 黑键的音级。 */
const BLACK = [1, 3, 6, 8, 10];
const isBlack = (pitch: Midi): boolean => BLACK.includes(((pitch % 12) + 12) % 12);

/**
 * 剪贴板。
 *
 * 模块级而不是 state：切到别的片段再粘回来是常见动作，跟着组件卸载一起丢掉
 * 就没意义了。也不走系统剪贴板 —— 那是异步的、要权限、还会被别的应用写脏，
 * 而这里只需要"在这个编辑器里剪切粘贴"。
 *
 * 里面的 `start` 已经归一化到 0（选区最左边那个音符为原点），粘贴时加上落点
 * 即可，音高原样保留（ARRANGE-SPEC §3.3）。
 */
let clipboard: Note[] = [];

/** 描图纸透明度的默认值，和 render/pianoroll.ts 的 BACKGROUND_ALPHA 对齐。 */
const BACKGROUND_ALPHA = 0.35;

/* 空片段的兜底：外面还没给片段时画个空的，省得每处都判空。 */
const NO_NOTES: Note[] = [];
const NO_SELECTION: Set<string> = new Set();
const NO_GROUPS: Note[][] = [];

/* ======================================================================
 * 手势状态
 * ==================================================================== */

interface DrawDrag {
    kind: 'draw';
    pitch: Midi;
    start: Beats;
    length: Beats;
    velocity: number;
    /** 按下那一刻的画布横坐标。阈值是拿它量的，不是拿上一帧量的。 */
    downX: number;
    /** 越过阈值了没有。没越过就一直是"一格长"，这是手感的关键。 */
    sizing: boolean;
}

interface MoveDrag {
    kind: 'move';
    ids: string[];
    /** Alt+拖：原地留一份，拖走的是复制品（ARRANGE-SPEC §3.3）。 */
    copy: boolean;
    fromBeat: Beats;
    fromPitch: Midi;
    dBeats: Beats;
    dPitch: number;
    /** 上一次试听的音高，音高没变就不要重复出声。 */
    heard: Midi;
    /** 真的动过没有 —— 没动过的话这一下算"点选"。 */
    moved: boolean;
}

interface SizeDrag {
    kind: 'resize';
    ids: string[];
    fromBeat: Beats;
    dLength: Beats;
}

interface VelDrag {
    kind: 'velocity';
    ids: string[];
    fromY: number;
    base: number;
    value: number;
}

interface Marquee {
    kind: 'marquee';
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    /** 按住 Shift 是并进去，不是换掉。 */
    add: boolean;
    /** 有没有真的拉出一个框。没拉出来就是"点了一下空白"。 */
    moved: boolean;
}

type Drag = DrawDrag | MoveDrag | SizeDrag | VelDrag | Marquee | null;

/**
 * 框住了哪些音符。
 *
 * 拖动中的预览和松手时写进选区的都从这里出 —— 两处各算各的，迟早会有一个贴边的
 * 音符拖的时候亮着、松手却没选上。
 */
const marqueeHits = (
    notes: Note[], d: Marquee, view: TimeViewport, pitchView: PitchViewport
): string[] => {
    const x0 = Math.min(d.x0, d.x1);
    const x1 = Math.max(d.x0, d.x1);
    const y0 = Math.min(d.y0, d.y1);
    const y1 = Math.max(d.y0, d.y1);
    const out: string[] = [];
    for (const note of notes) {
        const nx0 = xAtBeat(note.start, view);
        const nx1 = xAtBeat(note.start + note.length, view);
        // 一行的高度是 yAtPitch(p) - yAtPitch(p+1)，不是"高度除以音高数" ——
        // 后者会因为取整和音符行差半个像素，框选就会漏掉贴边的音符。
        const ny0 = yAtPitch(note.pitch + 1, pitchView);
        const ny1 = yAtPitch(note.pitch, pitchView);
        if (nx1 >= x0 && nx0 <= x1 && ny1 >= y0 && ny0 <= y1) {
            out.push(note.id);
        }
    }
    return out;
};

/* ======================================================================
 * 小工具
 * ==================================================================== */

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/**
 * 抹掉浮点尾巴。
 *
 * 和 `model/quantize.ts` 里的那个是同一件事、同一个理由：1/3 的格子会算出
 * 0.30000000000000004，它本身无害，但会被写进音符、被导出成 MIDI、被拿去比
 * 相等，一路传染。那边的没导出，这边的两个吸附函数要用，就地再写一次。
 */
const tidy = (beats: Beats): Beats => Math.round(beats * 1e6) / 1e6;

/**
 * 往**左**吸：这一拍落在哪一格里。
 *
 * 放置新音符用它，不用 `snapBeat`（四舍五入）。点在一格的右半边时，四舍五入
 * 会把音符放到**下一格**去 —— 用户点的是这一格，看到的音符在旁边，这就是
 * "有时候位置还不一样"。所有正经 DAW 在这里都是取整到"点中的那一格"。
 *
 * 加 1e-6 的容差是为了让正好落在格线上的点算作"这一格的开头"，而不是被浮点
 * 误差挤到前一格。
 */
const snapFloor = (beat: Beats, grid: Beats): Beats =>
    (grid > 0 ? tidy(Math.floor((beat / grid) + 1e-6) * grid) : beat);

/** 往**右**吸：拖长度时用，拖进哪一格就要含住那一格。 */
const snapCeil = (beat: Beats, grid: Beats): Beats =>
    (grid > 0 ? tidy(Math.ceil((beat / grid) - 1e-6) * grid) : beat);

/**
 * 把拖动中的改动画出来，但不写进乐谱。
 *
 * 拖到一半就往上报，撤销栈里会攒下几十步"移动了 0.02 拍"。所以拖动期间只
 * 造一份预览的音符数组喂给绘制，松手才提交一次。
 */
const previewNotes = (notes: Note[], drag: Drag, minLength: Beats): Note[] => {
    if (!drag) {
        return notes;
    }
    if (drag.kind === 'draw') {
        return notes.concat({
            id: DRAFT,
            start: drag.start,
            length: Math.max(minLength, drag.length),
            pitch: drag.pitch,
            velocity: drag.velocity
        });
    }
    if (drag.kind === 'move') {
        const want = new Set(drag.ids);
        // 增量在手势里就按整组夹过了，这里直接加，预览和提交才会长得一样。
        const shift = (n: Note): Note => ({
            ...n,
            start: n.start + drag.dBeats,
            pitch: n.pitch + drag.dPitch
        });
        if (!drag.copy) {
            return notes.map(n => (want.has(n.id) ? shift(n) : n));
        }
        // 复制：原地那份留着，拖走的是副本。副本的 id 只活到松手为止。
        return notes.concat(
            notes.filter(n => want.has(n.id)).map(n => ({...shift(n), id: `${DRAFT}${n.id}`}))
        );
    }
    if (drag.kind === 'resize') {
        const want = new Set(drag.ids);
        return notes.map(n => (want.has(n.id)
            ? {...n, length: Math.max(minLength, n.length + drag.dLength)}
            : n));
    }
    if (drag.kind === 'velocity') {
        const want = new Set(drag.ids);
        return notes.map(n => (want.has(n.id) ? {...n, velocity: drag.value} : n));
    }
    return notes;
};

/**
 * 把一个整组的位移夹进合法范围。
 *
 * `moveNotes` 的夹取是**逐音符**的，多选拖到左边界会把音符全挤到 0 拍上、
 * 松手才发现和弦被拍扁了。所以位移在这里就按整组算好：能走多远由最靠边的
 * 那个音符说了算。
 *
 * 只夹左边（片段开头）和音域两头。**右边不夹** —— 超出 `region.length` 的音符
 * 是合法状态（数据留着、不发声），把片段拖长它们就回来了。
 */
const clampDelta = (
    notes: Note[], ids: string[], dBeats: Beats, dPitch: number, rows: {lo: Midi; hi: Midi}
): {dBeats: Beats; dPitch: number} => {
    const want = new Set(ids);
    let minStart = Infinity;
    let minPitch = Infinity;
    let maxPitch = -Infinity;
    for (const n of notes) {
        if (!want.has(n.id)) {
            continue;
        }
        minStart = Math.min(minStart, n.start);
        minPitch = Math.min(minPitch, n.pitch);
        maxPitch = Math.max(maxPitch, n.pitch);
    }
    if (!Number.isFinite(minStart)) {
        return {dBeats: 0, dPitch: 0};
    }
    return {
        dBeats: Math.max(dBeats, -minStart),
        dPitch: clamp(dPitch, rows.lo - minPitch, rows.hi - maxPitch)
    };
};

/** 选区的时间跨度：最右边的结束减最左边的开头。空选区是 0。 */
const spanOf = (notes: Note[]): Beats => {
    let from = Infinity;
    let to = -Infinity;
    for (const n of notes) {
        from = Math.min(from, n.start);
        to = Math.max(to, n.start + n.length);
    }
    return Number.isFinite(from) ? to - from : 0;
};

/**
 * 照着描图纸量一个音符该有多长（设计文档 §6.6）。
 *
 * 沿着这个音高对应的频点往后扫，能量掉到峰值一半以下就算这条亮线断了。
 * 这不是扒谱 —— 判断"这里有没有音"的仍然是人，工具只负责把长度量准。
 *
 * `at` 是**片段内**的相对拍，`regionAt` 把它加回绝对时间 —— 描图纸是整首曲子
 * 的频谱，横轴是绝对秒。
 */
const traceLength = (
    bg: Spectrogram, score: Score, regionAt: Beats,
    pitch: Midi, at: Beats, fallback: Beats
): Beats => {
    const hz = 440 * Math.pow(2, (pitch - 69) / 12);
    const bin = Math.round(hz / (bg.sampleRate / bg.size));
    if (bin < 1 || bin >= bg.bins) {
        return fallback;
    }
    // hop 恒为 size/4（STFT 的地基条款），所以一帧就是这么多秒。
    const segments = tempoSegments(score);
    const perFrame = (bg.size / 4) / bg.sampleRate;
    const absolute = regionAt + at;
    const f0 = clamp(
        Math.round(beatsToSeconds(segments, absolute) / perFrame), 0, bg.frames - 1
    );
    const peak = bg.db[(f0 * bg.bins) + bin];
    if (peak < 8) {
        return fallback;
    }
    let f = f0;
    while (f + 1 < bg.frames && bg.db[((f + 1) * bg.bins) + bin] > peak * 0.5) {
        f++;
    }
    const end = secondsToBeats(segments, (f + 1) * perFrame) - regionAt;
    return Math.max(fallback, end - at);
};

/** 片段显示成什么名字。没起名就跟着轨道名 + 序号（types.ts 里说好的默认）。 */
const regionLabel = (track: Track | null, region: Region | null, index: number): string => {
    if (!region) {
        return '';
    }
    return region.name || `${track?.name ?? i18nT('片段', {_: '编曲'})} ${index + 1}`;
};

/* ======================================================================
 * 组件
 * ==================================================================== */

/**
 * 钢琴卷帘（片段编辑器）。
 *
 * 受控组件：乐谱、选区、播放头、量化格都由外面拿着，这里只发改动。这样
 * 五线谱、简谱、鼓机看到的是同一份选区，切视图不会"选丢了"。
 */
const PianoRoll: React.FC<PianoRollProps> = ({
    score, trackId, regionId, onScore, collabKey, onBack, selected, onSelected,
    playhead: idleHead, transport, onSeek,
    grid, scaleFollow, onScaleFollow,
    backgrounds, backgroundId, onBackgroundId, background, toolsHost
}) => {
    const root = useRef<HTMLDivElement>(null);
    const host = useRef<HTMLDivElement>(null);
    /** 键盘/鼓件那一列。滚轮要挂在它身上，不然停在键盘上滚不动。 */
    const keysRef = useRef<HTMLDivElement>(null);
    const gridRef = useRef<HTMLCanvasElement>(null);
    const noteRef = useRef<HTMLCanvasElement>(null);
    const editRef = useRef<HTMLCanvasElement>(null);
    const headRef = useRef<HTMLCanvasElement>(null);
    const rulerRef = useRef<HTMLCanvasElement>(null);

    const tools = useRef<HTMLDivElement>(null);

    const [size, setSize] = useState({w: 0, h: 0});
    const [span, setSpan] = useState({from: 0, to: 16});
    /* 跟随要读当前的可见范围，但不能把它变成那段逻辑的依赖，不然每翻一页都重建。 */
    const spanRef = useRef(span);
    spanRef.current = span;
    const [rows, setRows] = useState({lo: DEFAULT_LO, hi: DEFAULT_HI});
    const rowsRef = useRef(rows);
    rowsRef.current = rows;
    const [tool, setTool] = useState<RollTool>('draw');
    const [ghost, setGhost] = useState(true);
    const [shadow, setShadow] = useState(true);
    const [bgAlpha, setBgAlpha] = useState(BACKGROUND_ALPHA);
    const [drag, setDrag] = useState<Drag>(null);
    /* ⚙ 那个弹出层开着没有。不常用的控件全在里面。 */
    const [pop, setPop] = useState(false);
    const pal = usePalette();

    /*
     * 片段按 id 找，不按 trackId 里的下标找。
     *
     * 片段 id 在整份乐谱里唯一（score.ts 的 `findRegion` 就是为这个存在的），
     * 而编曲台里片段可以跨轨拖 —— 外面手上那个 trackId 随时可能已经过期。
     */
    const ref = useMemo(() => findRegion(score, regionId), [score, regionId]);
    const track = useMemo<Track | null>(
        () => ref?.track ?? score.tracks.find(t => t.id === trackId) ?? null,
        [ref, score.tracks, trackId]
    );
    const region = ref?.region ?? null;
    const notes = region?.notes ?? NO_NOTES;

    /*
     * 演奏曲线那条槽默认**收着**。
     *
     * 大多数片段一条曲线都没有，默认展开就是每次进来都少一截卷帘。标题栏一直
     * 在，哪一档有东西那一档的名字上带个点，所以收着也看得见"这里有弯音"。
     */
    const [autoOpen, setAutoOpen] = useState(false);
    /** 右键菜单。音符上的右键是"擦掉"，这个只开在空白和标尺上 —— 见下面的注释。 */
    const [ctx, setCtx] = useState<ContextMenuState | null>(null);
    /**
     * 刚刚那一下右键擦掉了音符。
     *
     * `contextmenu` 是在 `pointerdown` **之后**才派发的，那时候被擦掉的音符已经
     * 不在 `notes` 里了 —— 光靠"这个位置上有没有音符"去判断，会变成"擦掉一个
     * 音符的同时还弹出一张空白菜单"。所以擦的时候插一面旗，菜单那边看见就让开。
     */
    const erased = useRef(false);

    /** 曲线改动。一次手势一次（AutomationLane 抬手才发），撤销就是一步。 */
    const onAutomation = useCallback((kind: AutomationKind, points: AutomationPoint[]) => {
        if (!region) {
            return;
        }
        onScore(setRegionAutomation(score, region.id, kind, points));
    }, [score, region, onScore]);

    /*
     * 这条轨用哪一套行。鼓轨换的只是"行怎么叫、有几行"，别的一切照旧。
     */
    const drumKit = useMemo(() => drumKitFor(track?.instrument), [track]);
    const scale = useMemo<RowScale>(() => (drumKit
        ? {
            lo: drumKit.lo,
            hi: drumKit.hi,
            name: (p: Midi) => drumName(drumKit, p),
            piano: false
        }
        : {lo: PITCH_LO, hi: PITCH_HI, name: (p: Midi) => noteName(p), piano: true}
    ), [drumKit]);

    const regionAt = region?.at ?? 0;
    const regionLength = region?.length ?? 0;
    /* 片段可以有自己的颜色，没有就跟着轨道走（types.ts 的 `Region.colour`）。 */
    const colour = region?.colour ?? track?.colour ?? 0;

    /* 一个量化格有多长。自由格时"一格"当一拍算，和以前一样。 */
    const cell = grid > 0 ? grid : 1;
    /*
     * 音符最短能有多短。
     *
     * 有量化格时就是**一格** —— 上一版这里是 `grid / 4`，正是"点一下变成四分
     * 之一格的碎音符"的兜底值。自由格时才退到 `MIN_NOTE_LENGTH`。
     */
    const minLength = grid > 0 ? grid : MIN_NOTE_LENGTH;

    /* ---- 视口。宽高来自实测，from/to 和 lo/hi 是状态。 ---- */

    const view = useMemo<TimeViewport>(() => ({
        from: span.from,
        to: span.to,
        width: size.w,
        dpr: window.devicePixelRatio || 1
    }), [span, size.w]);

    const pitchView = useMemo<PitchViewport>(() => ({
        lo: rows.lo,
        hi: rows.hi,
        height: size.h
    }), [rows, size.h]);

    /**
     * 横向视口的边界。
     *
     * 片段编辑器的横轴就是这个片段（ARRANGE-SPEC §2.2），但两边要留一点余量，
     * 不然相邻片段的影子永远看不见。
     */
    const limit = useMemo(() => {
        const len = Math.max(1, regionLength);
        const pad = len * SPAN_PAD;
        return {len, pad, max: (len + (pad * 2)) * 2};
    }, [regionLength]);

    const fitSpan = useCallback((from: Beats, length: Beats) => {
        const width = clamp(length, 0.5, limit.max);
        const right = Math.max(-limit.pad, (limit.len + limit.pad) - width);
        const start = clamp(from, -limit.pad, right);
        return {from: start, to: start + width};
    }, [limit]);

    /*
     * 翻页滑过去（follow.ts 的 createGlide），跟编曲台一样。每一步都过一遍 fitSpan，
     * 滑到片段尽头就停在那儿，不会滑出可看的范围。
     */
    const fitRef = useRef(fitSpan);
    fitRef.current = fitSpan;
    const glide = useMemo(() => createGlide(s => {
        const fitted = fitRef.current(s.from, s.to - s.from);
        setSpan(fitted);
        return fitted;
    }, () => spanRef.current), []);
    useEffect(() => glide.cancel, [glide]);

    /* ---- 播放头：绝对拍 → 片段内的相对拍 ---- */

    /* 在放的时候按帧现取，没在放就用外面那份静止位置。两者都是绝对拍。 */
    /* 绝对拍 → 片段内的相对拍。播放中的位置不进 state（见下面 useLivePlayhead）。 */

    /**
     * 播放头画在哪。
     *
     * `repeat` 是**播放时展开**的，所以走带跑到第三圈时，片段编辑器里那根线
     * 应该回到片段开头再走一遍 —— 取模就是这件事。跑出片段范围之外时不取模，
     * 让它自然滑出画面，比钉在边上诚实。
     */
    const localOf = useCallback((abs: Beats): Beats => {
        if (!region || region.length <= 0) {
            return abs - regionAt;
        }
        const local = abs - region.at;
        const total = region.length * regionRepeat(region);
        return local >= 0 && local < total ? local % region.length : local;
    }, [region, regionAt]);
    /** 静止时的播放头（跳转、停下）。播放中每帧的位置走 useLivePlayhead，不重渲染。 */
    const head = useMemo(() => localOf(idleHead), [localOf, idleHead]);
    /** 用户动作发生那一刻的播放头：播放中现取，停着就是静止那份。 */
    const headNow = (): Beats => (transport?.state.playing ? localOf(transport.state.position) : head);
    /* 播放头那根线和标尺上的小三角。DOM 元素，用 transform 挪，见 placeHead。 */
    const headLineRef = useRef<HTMLDivElement>(null);
    const headMarkRef = useRef<HTMLDivElement>(null);
    /** 上一次写进 DOM 的像素位置；看不见时是 NaN。 */
    const placed = useRef<number>(NaN);
    const liveView = useRef(view);
    liveView.current = view;
    /**
     * 把播放头挪到片段内的某一拍。
     *
     * 写的是两个 DOM 元素的 transform（自己一个合成层），不碰画布也不碰 state。
     * 以前是每帧 setState 一次让整个卷帘重渲染，再把播放头那层画布和标尺画布
     * （带小节号文字）整面重画 —— 前台看着播就卡，就是它。
     */
    const placeHead = useCallback((local: Beats): void => {
        const v = liveView.current;
        const x = Math.round(xAtBeat(local, v));
        const shown = x >= -6 && x <= v.width + 6;
        // 同一个像素位置不重复写：缩得很远时播放头几帧才挪一像素，每帧写一样的
        // 值也会触发一轮样式重算。
        const key = shown ? x : NaN;
        if (Object.is(key, placed.current)) {
            return;
        }
        placed.current = key;
        const at = `translate3d(${x}px, 0, 0)`;
        const line = headLineRef.current;
        if (line) {
            line.style.transform = at;
            line.style.visibility = shown ? '' : 'hidden';
        }
        const mark = headMarkRef.current;
        if (mark) {
            mark.style.transform = at;
            mark.style.visibility = shown ? '' : 'hidden';
        }
    }, []);
    useLivePlayhead(transport, idleHead, (abs, playing) => {
        const local = localOf(abs);
        placeHead(local);
        // 跟随：走到可见范围右边一成就翻一页。绝大多数帧 followSpan 返回 null。
        if (playing && following() && !glide.busy) {
            const next = followSpan(spanRef.current, local);
            if (next) {
                glide.to(spanRef.current, next);
            }
        }
    });
    /* 视图变了（翻页、缩放、换片段）静止的播放头也要挪到新位置。 */
    useEffect(() => {
        if (!transport?.state.playing) {
            placeHead(head);
        }
    }, [head, view, placeHead, transport]);

    /*
     * 跟随播放头：走到可见范围右边一成就翻一页。
     *
     * 和编曲台同一套规矩（`ui/follow.ts`），只是这里的横轴是**片段内的相对
     * 拍** —— `head` 已经取过模了，和 `span` 是同一套坐标。
     *
     * 这里只管**静止**的播放头：点标尺跳转到画面外，画面跟过去。播放中的
     * 跟随在 useLivePlayhead 的帧回调里，不经过 state。
     */
    useEffect(() => {
        if (!following()) {
            return;
        }
        const next = followSpan(spanRef.current, head);
        if (next) {
            setSpan(fitSpan(next.from, next.to - next.from));
        }
    }, [head, fitSpan]);

    /* ---- 画什么。拖动期间画的是预览，不是乐谱。 ---- */

    /*
     * 协作（REQ-PRE-1 / DND-3）：别人的指针画在这个片段上，别人拖着的音符按他的拖动实时挪。
     *
     * 画面坐标用"拍 / 音高"（片段内的拍），两边缩放、滚动不同也指着同一个音符。
     * 拖动时把手势本身（拖了哪些音符、偏移多少拍 / 多少半音）发出去，别人那边拿同一个
     * previewNotes 画 —— 所以预览和松手后的结果长得一样。
     */
    const surfaceKey = collabKey && regionId ? `roll:${collabKey}/${regionId}` : null;
    const liveRev = useLiveCollab(surfaceKey);
    const viewRef = useRef({view, pitchView});
    viewRef.current = {view, pitchView};
    useEffect(() => {
        const el = host.current;
        if (!surfaceKey || !el) {
            return undefined;
        }
        return registerSurface({
            key: surfaceKey,
            host: el,
            toDoc: (cx, cy) => {
                const box = el.getBoundingClientRect();
                const {view: v, pitchView: pv} = viewRef.current;
                return {x: beatAtX(cx - box.left, v), y: pitchValueAtY(cy - box.top, pv)};
            },
            toClient: p => {
                const box = el.getBoundingClientRect();
                const {view: v, pitchView: pv} = viewRef.current;
                return {x: box.left + xAtBeat(p.x, v), y: box.top + yAtPitch(p.y, pv)};
            },
            // 跟随：横向那一段拍、纵向那一段音高原样同步（滚动条的位置就是它们）
            getViewState: () => ({span: spanRef.current, rows: rowsRef.current}),
            setViewState: state => {
                const s = state as {span?: {from: number; to: number}; rows?: {lo: number; hi: number}} | null;
                if (s?.span && (s.span.from !== spanRef.current.from || s.span.to !== spanRef.current.to)) {
                    setSpan(s.span);
                }
                if (s?.rows && (s.rows.lo !== rowsRef.current.lo || s.rows.hi !== rowsRef.current.hi)) {
                    setRows(s.rows);
                }
            }
        });
    }, [surfaceKey]);
    useEffect(() => {
        surfaceMoved();
    }, [view, pitchView]);
    useEffect(() => {
        if (!surfaceKey) {
            return undefined;
        }
        // 只发会改音符的那几种，框选不发
        const live = drag && drag.kind !== 'marquee' ? drag : null;
        reportDrag(live ? {key: surfaceKey, kind: 'notes', data: live} : null);
        return undefined;
    }, [drag, surfaceKey]);
    useEffect(() => () => reportDrag(null), []);

    const drawnNotes = useMemo<Note[]>(() => {
        let out = previewNotes(notes, drag, minLength);
        if (surfaceKey) {
            for (const {data} of dragsOn<Drag>(surfaceKey, 'notes')) {
                out = previewNotes(out, data, minLength);
            }
        }
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [notes, drag, minLength, surfaceKey, liveRev]);
    useEffect(() => {
        // 探针读画出来的音符（含别人拖动中的预览）。SoundEditor 每次渲染都换一个 __sound2，挂在旁边
        (window as unknown as {__rollNotes?: unknown}).__rollNotes = drawnNotes;
    }, [drawnNotes]
    );

    /**
     * 同一轨里相邻片段的影子（ARRANGE-SPEC §2.2）。
     *
     * `repeat` 在这里展开成一圈一组，因为影子要如实反映"播出来会是什么样"。
     * 只展开落在本片段附近的那几圈：一段四小节的鼓循环 64 遍，全展开就是 64
     * 组几百个音符，而屏幕上根本放不下。
     */
    const shadows = useMemo<Note[][]>(() => {
        if (!shadow || !track || !region) {
            return NO_GROUPS;
        }
        const near = Math.max(limit.len, 1) * 2;
        const out: Note[][] = [];
        for (const other of track.regions) {
            if (other.id === region.id || other.length <= 0) {
                continue;
            }
            const rounds = regionRepeat(other);
            for (let k = 0; k < rounds; k++) {
                const shift = (other.at + (k * other.length)) - region.at;
                if (shift > near || shift + other.length < -near) {
                    continue;
                }
                out.push(other.notes.map(n => ({...n, start: n.start + shift})));
            }
        }
        return out;
    }, [shadow, track, region, limit.len]);

    /**
     * 别的轨道的影子。
     *
     * 走 `flattenTrack` 拿绝对时间再减 `region.at` —— 不许自己写
     * `region.at + note.start`（ARRANGE-SPEC 铁律 1），那样会漏掉别的轨道的
     * `repeat` 展开和 `length` 裁剪，影子和实际听到的就对不上了。
     */
    const ghosts = useMemo<Note[][]>(() => {
        if (!ghost || !region) {
            return NO_GROUPS;
        }
        const near = Math.max(limit.len, 1) * 2;
        const out: Note[][] = [];
        for (const other of score.tracks) {
            if (other.id === track?.id) {
                continue;
            }
            const moved: Note[] = [];
            for (const n of flattenTrack(other)) {
                const start = n.start - region.at;
                if (start > near || start + n.length < -near) {
                    continue;
                }
                moved.push({...n, start});
            }
            if (moved.length) {
                out.push(moved);
            }
        }
        return out;
    }, [ghost, score.tracks, track, region, limit.len]);

    /*
     * 网格层：底色、音阶高亮、描图纸、小节线、片段外压暗。
     *
     * 它只认调号/拍号/变速和视口 —— 拖一个音符的整个过程里 `score` 一动不动
     * （提交只发生在松手那一下），所以这一层在拖动期间**一帧都不重画**，
     * 描图纸那笔开销就不用每帧再付一次了。
     */
    const gridOpts = useMemo<PianoRollOpts | null>(() => {
        if (size.w < 1 || size.h < 1) {
            return null;
        }
        return {
            score,
            notes: NO_NOTES,
            colour,
            regionAt,
            regionLength,
            view,
            pitch: pitchView,
            palette: pal,
            selected: NO_SELECTION,
            background: background ?? null,
            backgroundAlpha: bgAlpha,
            scaleHighlight: scaleFollow !== 'off',
            playhead: null,
            grid,
            layer: 'grid'
        };
    }, [score, colour, regionAt, regionLength, view, pitchView, background, bgAlpha, grid,
        scaleFollow, size.w, size.h, pal]);

    /**
     * 框选拖到一半时画成"已选中"的那些音符。
     *
     * 只是画给人看的：真正的选区松手才写（`onUp`），拖的过程中不碰 `onSelected`，
     * 也就不会惊动听着选区的面板和协作光标。框没变大到多框住一个音符时返回同一个
     * Set，音符层就不跟着指针每动一下重画一遍。
     */
    const marqueeShown = useRef<Set<string> | null>(null);
    const shownSelected = useMemo<Set<string>>(() => {
        if (!drag || drag.kind !== 'marquee' || !drag.moved) {
            marqueeShown.current = null;
            return selected;
        }
        const next = drag.add ? new Set(selected) : new Set<string>();
        for (const id of marqueeHits(notes, drag, view, pitchView)) {
            next.add(id);
        }
        const last = marqueeShown.current;
        if (last && last.size === next.size && [...next].every(id => last.has(id))) {
            return last;
        }
        marqueeShown.current = next;
        return next;
    }, [drag, selected, notes, view, pitchView]);

    /* 音符层：影子 + 音符。透明叠在网格层上，播放头仍然不在这儿。 */
    const noteOpts = useMemo<PianoRollOpts | null>(() => {
        if (!region || size.w < 1 || size.h < 1) {
            return null;
        }
        return {
            score,
            notes: drawnNotes,
            colour,
            regionAt,
            regionLength,
            view,
            pitch: pitchView,
            palette: pal,
            selected: shownSelected,
            shadows,
            ghosts,
            background: null,
            scaleHighlight: scaleFollow !== 'off',
            // 播放头不在这一层 —— 它动的时候这一层一笔都不该重画。
            playhead: null,
            layer: 'notes'
        };
    }, [score, region, drawnNotes, colour, regionAt, regionLength, view, pitchView,
        shownSelected, shadows, ghosts, scaleFollow, size.w, size.h, pal]);

    /* ---- 量一下自己有多大 ---- */

    useEffect(() => {
        const el = host.current;
        if (!el) {
            return;
        }
        // 走 `observeSize` 而不是 getBoundingClientRect：后者量的是**视觉**尺寸，
        // 换页动画那 260 毫秒里带着 scale(0.985)，量到的会缩水 1.5% 而且不会自己
        // 纠正（见 ui/measure.ts）。
        return observeSize(el, next => setSize(keepSize(next)));
    }, []);

    /* ---- 默认视口：打开时正好看见这个片段 ---- */

    /*
     * 已经为哪个片段对过焦了。
     *
     * **一个片段只对一次焦，进来那一次。** 每次 `score` 变都重算是不行的：用户
     * 滚到片段尾巴去画音符，一落笔视口就被抢回正中间，等于滚动失效。
     *
     * 上一版这里还带了「空片段第一次有音符时再对一次」，结果是**在空片段里画下
     * 第一个音符的那一刻整个视口跳一次** —— 你点的是这一格，音符出现在别的地方。
     * 那个分支本来想照顾"音符晚一步才到"，但乐谱是同步传进来的，从来没晚过。
     */
    const fitted = useRef('');

    useEffect(() => {
        // 画布还没量出来就先不对焦：这时候撑不撑得满一行是算不出来的，而且
        // 一旦记了标记，等尺寸到位就再也不会重算了。
        if (!region || size.h < 1) {
            return;
        }
        if (fitted.current === regionId) {
            return;
        }
        fitted.current = regionId;

        // 横向永远是"整个片段"：这就是片段编辑器的定义（ARRANGE-SPEC §2.2）。
        setSpan(fitSpan(0, Math.max(1, region.length)));

        if (!region.notes.length) {
            /*
             * 空片段的落点。
             *
             * 旋律轨是 C3–C6：人声和旋律基本都在这三个八度里。鼓轨是这套鼓的
             * 常用段（GM 是 35~51 的底鼓/军鼓/踩镲/嗵鼓）—— 整套 47 件一屏铺
             * 不下，而且下面那二十几件一年也用不到一次。
             */
            setRows(drumKit ? {...drumKit.focus} : {lo: DEFAULT_LO, hi: DEFAULT_HI});
            return;
        }

        /*
         * 有音符就框住全部音符。
         *
         * 第一版打开永远是 C3–C6，可乐曲的音符常常在更低的地方 —— 于是就成了
         * 用户看到的"音符全挤在画面下三分之一，上面大片空黑"。
         */
        let lo = Infinity;
        let hi = -Infinity;
        for (const n of region.notes) {
            lo = Math.min(lo, n.pitch);
            hi = Math.max(hi, n.pitch);
        }

        /*
         * 纵向：上下各留 2 个半音，然后把窗口**对称撑开**到能填满画布。
         *
         * 撑开有两个下限：一个是 `ROWS_MIN`（音域本身太窄），一个是
         * `size.h / ROW_MAX_PX`（音域够窄、画布够高，行会被撑得老高）。取两者
         * 里大的那个 —— 只保 ROWS_MIN 的话，一个只有两个音的片段打开就是几行
         * 巨大的色块，上下还各空着一片。
         */
        let a = clamp(Math.floor(lo) - PITCH_MARGIN, scale.lo, scale.hi);
        let b = clamp(Math.ceil(hi) + PITCH_MARGIN, scale.lo, scale.hi);
        const want = clamp(
            Math.max(ROWS_MIN, Math.ceil(size.h / ROW_MAX_PX) - 1),
            ROWS_MIN,
            ROWS_MAX
        );
        if (b - a < want) {
            // 以音符的中心为轴撑开，撑到音域边界就把余量让给另一头，别让
            // 低音区的片段被顶到画布顶上去。
            const middle = (a + b) / 2;
            a = Math.round(middle - (want / 2));
            if (a < scale.lo) {
                a = scale.lo;
            }
            if (a + want > scale.hi) {
                a = scale.hi - want;
            }
            b = a + want;
        }
        if (b - a > ROWS_MAX) {
            b = a + ROWS_MAX;
        }
        setRows({lo: a, hi: b});
        // size.h 在依赖里，但 `fitted` 挡着 —— 只有"还没对过焦"的那一次才会
        // 真的跑，改窗口大小不会把用户滚走的视口抢回来。
    }, [region, regionId, fitSpan, size.h]);

    /* ---- 网格层：视口不变就不重画 ---- */

    useEffect(() => {
        const canvas = gridRef.current;
        if (!canvas || !gridOpts) {
            return;
        }
        const id = requestAnimationFrame(() => {
            const fit = fitCanvas(canvas);
            if (!fit) {
                return;
            }
            drawPianoRoll(fit.ctx, gridOpts);
        });
        return () => cancelAnimationFrame(id);
    }, [gridOpts]);

    /* ---- 音符层：透明，每次编辑重画 ---- */

    useEffect(() => {
        const canvas = noteRef.current;
        if (!canvas || !noteOpts) {
            return;
        }
        const id = requestAnimationFrame(() => {
            const fit = fitCanvas(canvas);
            if (!fit) {
                return;
            }
            // 这一层不铺底色，所以必须自己擦干净，不然上一帧的音符会留着。
            fit.ctx.clearRect(0, 0, fit.width, fit.height);
            drawPianoRoll(fit.ctx, noteOpts);
        });
        return () => cancelAnimationFrame(id);
    }, [noteOpts]);

    /* ---- 编辑层：只画框选框。别的反馈都走预览音符。 ---- */

    useEffect(() => {
        const canvas = editRef.current;
        if (!canvas) {
            return;
        }
        const id = requestAnimationFrame(() => {
            const fit = fitCanvas(canvas);
            if (!fit) {
                return;
            }
            fit.ctx.clearRect(0, 0, fit.width, fit.height);
            if (!drag || drag.kind !== 'marquee') {
                return;
            }
            const p = pal;
            const x = Math.min(drag.x0, drag.x1);
            const y = Math.min(drag.y0, drag.y1);
            const w = Math.abs(drag.x1 - drag.x0);
            const h = Math.abs(drag.y1 - drag.y0);
            fit.ctx.fillStyle = p.selection;
            fit.ctx.fillRect(x, y, w, h);
            fit.ctx.strokeStyle = p.accent;
            fit.ctx.lineWidth = 1;
            // 半像素偏移，不然 1px 的线在整数坐标上会糊成 2px。
            fit.ctx.strokeRect(x + 0.5, y + 0.5, w, h);
        });
        return () => cancelAnimationFrame(id);
    }, [drag, pal]);

    /* ---- 播放头层：循环区 + 那一根线。每帧只有它重画。 ---- */

    useEffect(() => {
        const canvas = headRef.current;
        if (!canvas || size.w < 1) {
            return;
        }
        const id = requestAnimationFrame(() => {
            const fit = fitCanvas(canvas);
            if (!fit) {
                return;
            }
            const {ctx, width, height} = fit;
            ctx.clearRect(0, 0, width, height);
            const p = pal;
            if (score.loop) {
                // 循环区存的是绝对拍，画布是片段内的相对拍。
                const a = xAtBeat(score.loop.from - regionAt, view);
                const b = xAtBeat(score.loop.to - regionAt, view);
                ctx.fillStyle = p.selection;
                ctx.globalAlpha = 0.35;
                ctx.fillRect(a, 0, b - a, height);
                ctx.globalAlpha = 1;
            }
        });
        return () => cancelAnimationFrame(id);
    }, [regionAt, view, score.loop, size.w, size.h, pal]);

    /* ---- 小节标尺 ---- */

    useEffect(() => {
        const canvas = rulerRef.current;
        if (!canvas || size.w < 1) {
            return;
        }
        const id = requestAnimationFrame(() => {
            const fit = fitCanvas(canvas);
            if (!fit) {
                return;
            }
            const {ctx, width, height} = fit;
            const p = pal;
            ctx.clearRect(0, 0, width, height);
            if (score.loop) {
                const a = xAtBeat(score.loop.from - regionAt, view);
                const b = xAtBeat(score.loop.to - regionAt, view);
                ctx.fillStyle = p.selection;
                ctx.fillRect(a, 0, b - a, height);
            }
            ctx.font = '11px system-ui, sans-serif';
            ctx.textBaseline = 'middle';
            // 小节号是全曲的，所以查询用绝对拍、落笔前减掉 regionAt。片段没有
            // 自己的小节号 —— 用户在编曲台上看到的是第几小节，这里就得是第几
            // 小节，不能从 1 重新数。
            for (const bar of barsInRange(score.meter, regionAt + span.from, regionAt + span.to)) {
                const x = Math.round(xAtBeat(bar.beats - regionAt, view)) + 0.5;
                ctx.strokeStyle = p.bar;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(x, height * 0.45);
                ctx.lineTo(x, height);
                ctx.stroke();
                ctx.fillStyle = p.text;
                ctx.fillText(String(bar.bar + 1), x + 4, height * 0.42);
            }
        });
        return () => cancelAnimationFrame(id);
    }, [score.meter, score.loop, span, view, regionAt, size.w, pal]);

    /* ---- 吸附 ---- */

    /** 拖动的**位移**用四舍五入：那是相对量，往两边都该就近对齐。 */
    const snap = useCallback((beat: Beats): Beats => snapBeat(beat, grid), [grid]);

    const snapPitch = useCallback((pitch: number, at: Beats): Midi => {
        const semitone = clamp(Math.round(pitch), scale.lo, scale.hi);
        /*
         * 鼓轨没有"调"这回事：那一列数字是鼓件编号不是音高，把它往音阶上吸
         * 只会让你点军鼓落到击掌上。
         */
        if (!scale.piano) {
            return semitone;
        }
        // 锁档才动音高；开档只是把调外音画暗，还允许点。
        return scaleFollow === 'lock'
            ? snapToScale(semitone, keyAt(score, regionAt + at))
            : semitone;
    }, [scaleFollow, score, regionAt, scale]);

    /* ---- 试听：画音符时立刻出声，这是手感的关键 ---- */

    const hear = useCallback((pitch: Midi, velocity = 96): void => {
        if (track) {
            previewNote(track.instrument, pitch, velocity);
        }
    }, [track]);

    /* ---- 所有改动的唯一出口 ---- */

    /**
     * 把一份改完的乐谱收拾干净再交出去。
     *
     * 两条规矩，写在这一个地方而不是每个编辑点各写一遍 —— 画、拖、缩放、粘贴、
     * 复制、插和弦有十几个落点，漏一个就是"大部分时候不会重叠"。
     *
     * 1. **音符不许探出片段**。片段外面本来就是压暗的、不发声的，能往那儿放东西
     *    只会让人以为写进去的东西丢了。越界的截短，整个在外面的直接不要。
     * 2. **同一个音高上不许重叠**。重叠的两个音在卷帘上是一个盖着另一个，看不
     *    出有两个，但导出的 MIDI 里是两个 note-on 一个 note-off，声音是错的。
     *    按开始时间排，前一个撞上后一个就截到后一个的起点；截到比一格还短就
     *    整个不要。
     *
     * `keep` 是这一手刚动过的那些音符：起点撞在一起时它们赢，被压的那个让路。
     * 不这么定的话"把一个音拖到另一个上面"会随机决定谁活下来。
     */
    const tidy = useCallback((next: Score, keep?: Iterable<string>): Score => {
        const ref = findRegion(next, regionId);
        if (!ref) {
            return next;
        }
        const limit = ref.region.length;
        const won = new Set(keep ?? []);

        const clamped: Note[] = [];
        for (const n of ref.region.notes) {
            const start = Math.max(0, n.start);
            if (start >= limit - 1e-6) {
                continue;                       // 整个在片段外面
            }
            const length = Math.min(n.length, limit - start);
            if (length < MIN_NOTE_LENGTH - 1e-6) {
                continue;
            }
            clamped.push({...n, start, length});
        }

        /* 按音高分组，组内按起点排，逐个截掉和后面那个的重叠部分。 */
        const byPitch = new Map<number, Note[]>();
        for (const n of clamped) {
            const row = byPitch.get(n.pitch);
            if (row) {
                row.push(n);
            } else {
                byPitch.set(n.pitch, [n]);
            }
        }
        const out: Note[] = [];
        for (const row of byPitch.values()) {
            row.sort((a, b) => (
                a.start - b.start
                // 起点一样时刚动过的排后面：后面那个是完整活下来的那个。
                || Number(won.has(a.id)) - Number(won.has(b.id))
            ));
            for (let i = 0; i < row.length; i++) {
                const n = row[i];
                const after = row[i + 1];
                const end = after ? Math.min(n.start + n.length, after.start) : n.start + n.length;
                const length = end - n.start;
                if (length < MIN_NOTE_LENGTH - 1e-6) {
                    continue;                   // 被完全盖住了
                }
                out.push(length === n.length ? n : {...n, length});
            }
        }
        out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
        return setRegionNotes(next, regionId, out);
    }, [regionId]);

    /** 写乐谱一律走这儿。`onScore` 直接调是绕过上面那两条规矩的唯一办法。 */
    const commit = useCallback((next: Score, keep?: Iterable<string>): void => {
        onScore(tidy(next, keep));
    }, [onScore, tidy]);

    /* ---- 键盘刮奏：按住往下捋，滑过哪个键哪个键响 ---- */

    /** 正在响的那个键，只为了把它高亮出来。没按着就是 -1。 */
    const [sounding, setSounding] = useState(-1);
    const keysDrag = useRef(false);

    /**
     * 指针在键盘列上的位置 → 键号。
     *
     * 用 `pitchAtY` 而不是给每个键挂事件：按下之后指针被这一层捕获，子元素收不
     * 到 `pointerenter`，一路捋过去只会响第一个 —— 那正是要修的毛病。
     */
    const keyAtEvent = (e: React.PointerEvent): Midi | null => {
        const box = (e.currentTarget as Element).getBoundingClientRect();
        const pitch = Math.round(pitchAtY(e.clientY - box.top, pitchView));
        return pitch >= 0 && pitch <= 127 ? pitch : null;
    };

    const onKeysDown = (e: React.PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        keysDrag.current = true;
        const pitch = keyAtEvent(e);
        if (pitch !== null) {
            setSounding(pitch);
            hear(pitch);
        }
    };

    const onKeysMove = (e: React.PointerEvent): void => {
        if (!keysDrag.current) {
            return;
        }
        const pitch = keyAtEvent(e);
        // 只在**换了一个键**的时候才发声，不然一帧一个音会糊成一片噪音。
        if (pitch !== null && pitch !== sounding) {
            setSounding(pitch);
            hear(pitch);
        }
    };

    const onKeysUp = (e: React.PointerEvent): void => {
        keysDrag.current = false;
        setSounding(-1);
        if ((e.currentTarget as Element).hasPointerCapture?.(e.pointerId)) {
            (e.currentTarget as Element).releasePointerCapture(e.pointerId);
        }
    };

    /* ---- 命中测试都走 render/pianoroll.ts ---- */

    const local = (e: {clientX: number; clientY: number}): {x: number; y: number} => {
        const box = host.current?.getBoundingClientRect();
        return {x: e.clientX - (box?.left ?? 0), y: e.clientY - (box?.top ?? 0)};
    };

    /**
     * 鼠标此刻在卷帘上的哪儿，离开卷帘是 null。粘贴要用它，见 {@link paste}。
     *
     * ref 不是 state：这是每次鼠标移动都会写的东西，进 state 就是每移一像素
     * 把整块卷帘重画一遍。
     */
    const pointer = useRef<{x: number; y: number} | null>(null);

    /**
     * 双击音符 = 删掉。
     *
     * 必须走 `dblclick`，不能在 `pointerdown` 里数 `e.detail` —— 指针事件的
     * `detail` 在 Chrome 里恒为 0（点击计数只有 mouse 事件才填），那样写不报错，
     * 只是永远不触发。
     *
     * 排在两次 `pointerdown` 之后，那两次要么是"选中"、要么是一个零位移的拖动，
     * 都没有改乐谱，所以这里直接删是安全的。
     */
    const onDoubleClick = (e: React.MouseEvent): void => {
        if (!region || !noteOpts || e.button !== 0) {
            return;
        }
        const {x, y} = local(e);
        const hit = noteAt(x, y, noteOpts);
        if (!hit) {
            return;
        }
        setDrag(null);
        commit(removeNotes(score, regionId, [hit.note.id]));
        onSelected(new Set());
    };

    /* ---- 按下 ---- */

    const onDown = (e: React.PointerEvent): void => {
        if (!region || !noteOpts) {
            return;
        }
        /*
         * 右键也收：这就是"不用切工具就能框选"的那个办法（ARRANGE-SPEC §3.2）。
         * 用户不知道有"选择工具"这回事，右键拖和 Shift+拖是两条都不用学的路。
         */
        if (e.button !== 0 && e.button !== 2) {
            return;
        }
        root.current?.focus();
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        const {x, y} = local(e);
        const hit = noteAt(x, y, noteOpts);

        /*
         * 右键。
         *
         * **压在音符上就是删掉它**（选中了一片就删一片）—— 这是最顺手的删除方式，
         * 不用先选中再够到 Delete 键。压在空白上才是框选，那条路是"不用切工具
         * 就能框选"的入口，两个都要留。
         */
        if (e.button === 2) {
            if (hit) {
                const doomed = selected.has(hit.note.id) ? [...selected] : [hit.note.id];
                commit(removeNotes(score, regionId, doomed));
                onSelected(new Set());
                erased.current = true;
                return;
            }
            setDrag({kind: 'marquee', x0: x, y0: y, x1: x, y1: y, add: e.shiftKey, moved: false});
            return;
        }

        /* Alt+点空白：照着描图纸的亮线画一个音符（设计文档 §6.6）。 */
        if (!hit && e.altKey && background) {
            const at = Math.max(0, snapFloor(beatAtX(x, view), grid));
            const pitch = snapPitch(pitchAtY(y, pitchView), at);
            const length = traceLength(background, score, regionAt, pitch, at, cell);
            commit(addNote(score, regionId, {start: at, length, pitch, velocity: 96}));
            hear(pitch);
            return;
        }

        if (hit) {
            const already = selected.has(hit.note.id);
            /* Ctrl+点是加减选；Alt+拖是复制（ARRANGE-SPEC §3.3）。 */
            const ids = already ? [...selected] : [hit.note.id];
            if (!already && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
                onSelected(new Set([hit.note.id]));
            }

            if (tool === 'velocity') {
                setDrag({
                    kind: 'velocity', ids, fromY: y,
                    base: hit.note.velocity, value: hit.note.velocity
                });
                return;
            }
            if (hit.edge === 'right') {
                setDrag({kind: 'resize', ids, fromBeat: beatAtX(x, view), dLength: 0});
                return;
            }
            setDrag({
                kind: 'move',
                ids,
                copy: e.altKey,
                fromBeat: beatAtX(x, view),
                fromPitch: pitchAtY(y, pitchView),
                dBeats: 0,
                dPitch: 0,
                heard: hit.note.pitch,
                moved: false
            });
            hear(hit.note.pitch, hit.note.velocity);
            return;
        }

        /*
         * 空白处。
         *
         * Ctrl 和 Shift 都能框选、都是加选 —— 点在音符上时判断加减选用的就是
         * 这三个键（见上面那个 `already` 分支），空白处只认 Shift 是漏的。
         */
        const add = e.shiftKey || e.ctrlKey || e.metaKey;
        if (tool === 'select' || add) {
            setDrag({kind: 'marquee', x0: x, y0: y, x1: x, y1: y, add, moved: false});
            return;
        }
        if (tool === 'velocity') {
            onSelected(new Set());
            return;
        }

        /*
         * 画音符。**这里就是那条 bug 的落点**（ARRANGE-SPEC §3.1）。
         *
         * 三件事一次做对：位置取**按下那一刻**的 x；吸附往**左**取（点中的那
         * 一格，不是最近的格线）；长度直接给**一格**，而且在越过阈值之前
         * `onMove` 一个字都不会改它。
         */
        const at = Math.max(0, snapFloor(beatAtX(x, view), grid));
        /*
         * 片段外面画不了。
         *
         * 那一片是压暗的、不发声的，`tidy` 事后也会把越界的音符扔掉 —— 让它先画
         * 出来再消失是最糟的一种：用户看见东西没了，但不知道为什么。想写更长就
         * 回编曲台把片段拉长。
         */
        if (at >= region.length - 1e-6) {
            onSelected(new Set());
            return;
        }
        const pitch = snapPitch(pitchAtY(y, pitchView), at);
        setDrag({
            kind: 'draw', pitch, start: at,
            // 一格；片段结尾那一格放不下整格时就顶到边界。
            length: Math.min(cell, region.length - at),
            velocity: 96, downX: x, sizing: false
        });
        onSelected(new Set());
        hear(pitch);
    };

    /* ---- 拖 ---- */

    const onMove = (e: React.PointerEvent): void => {
        pointer.current = local(e);
        if (!drag) {
            return;
        }
        const {x, y} = local(e);
        if (drag.kind === 'marquee') {
            const moved = drag.moved ||
                Math.abs(x - drag.x0) >= DRAG_THRESHOLD_PX ||
                Math.abs(y - drag.y0) >= DRAG_THRESHOLD_PX;
            setDrag({...drag, x1: x, y1: y, moved});
            return;
        }
        if (drag.kind === 'draw') {
            /*
             * 阈值之内什么都不做 —— 不是"改成一样的值"，是**一次 setDrag 都不
             * 发**。这样点一下的整个过程里，预览音符从出现到提交都是同一个一格
             * 长的音符，不会有任何一帧长短不一。
             */
            if (!drag.sizing && Math.abs(x - drag.downX) < DRAG_THRESHOLD_PX) {
                return;
            }
            const end = snapCeil(beatAtX(x, view), grid);
            const length = Math.max(minLength, end - drag.start);
            if (drag.sizing && length === drag.length) {
                return;
            }
            setDrag({...drag, sizing: true, length});
            return;
        }
        if (drag.kind === 'resize') {
            const d = snap(beatAtX(x, view) - drag.fromBeat);
            setDrag({...drag, dLength: d});
            return;
        }
        if (drag.kind === 'velocity') {
            // 一屏 160 像素走满 1~127，往上是更响。
            const value = clamp(Math.round(drag.base + ((drag.fromY - y) * (127 / 160))), 1, 127);
            setDrag({...drag, value});
            return;
        }
        const wantBeats = snap(beatAtX(x, view) - drag.fromBeat);
        const at = drag.fromBeat + wantBeats;
        const wantPitch = snapPitch(pitchAtY(y, pitchView), at) - Math.round(drag.fromPitch);
        const {dBeats, dPitch} = clampDelta(notes, drag.ids, wantBeats, wantPitch, scale);
        const moved = drag.moved || dBeats !== 0 || dPitch !== 0;
        let heard = drag.heard;
        if (dPitch !== drag.dPitch) {
            const first = notes.find(n => n.id === drag.ids[0]);
            if (first && first.pitch + dPitch !== drag.heard) {
                heard = first.pitch + dPitch;
                hear(heard, first.velocity);
            }
        }
        setDrag({...drag, dBeats, dPitch, moved, heard});
    };

    /* ---- 松手：这里才写乐谱，一次手势一次 ---- */

    const onUp = (e: React.PointerEvent): void => {
        if ((e.currentTarget as Element).hasPointerCapture?.(e.pointerId)) {
            (e.currentTarget as Element).releasePointerCapture(e.pointerId);
        }
        const d = drag;
        setDrag(null);
        if (!d || !region) {
            return;
        }

        if (d.kind === 'draw') {
            commit(addNote(score, regionId, {
                start: d.start,
                length: Math.max(minLength, d.length),
                pitch: d.pitch,
                velocity: d.velocity
            }));
            return;
        }

        if (d.kind === 'marquee') {
            if (!d.moved) {
                // 只是点了一下空白：Shift 是"什么都不改"，否则清空选区。
                if (!d.add) {
                    onSelected(new Set());
                }
                return;
            }
            const next = d.add ? new Set(selected) : new Set<string>();
            for (const id of marqueeHits(notes, d, view, pitchView)) {
                next.add(id);
            }
            onSelected(next);
            return;
        }

        if (d.kind === 'resize') {
            if (d.dLength !== 0) {
                commit(resizeNotes(score, regionId, d.ids, d.dLength), d.ids);
            }
            return;
        }

        if (d.kind === 'velocity') {
            if (d.value !== d.base) {
                commit(setVelocity(score, regionId, d.ids, d.value), d.ids);
            }
            return;
        }

        /* 移动 / 复制。 */
        if (!d.moved) {
            // 没动过：这一下是点选。Ctrl 是加减选，不然是换掉。
            const next = new Set(selected);
            if (e.ctrlKey || e.metaKey) {
                for (const id of d.ids) {
                    if (next.has(id)) {
                        next.delete(id);
                    } else {
                        next.add(id);
                    }
                }
                onSelected(next);
            }
            return;
        }
        if (d.copy) {
            const want = new Set(d.ids);
            // id 在这边先发好：addNotes 会按 start 重排，靠"取末尾几个"认副本
            // 是错的，而复制完要立刻选中副本（接着拖第二份是常见动作）。
            const copies = notes.filter(n => want.has(n.id)).map(n => ({
                id: newId(),
                start: n.start + d.dBeats,
                length: n.length,
                pitch: n.pitch + d.dPitch,
                velocity: n.velocity
            }));
            if (!copies.length) {
                return;
            }
            commit(addNotes(score, regionId, copies));
            onSelected(new Set(copies.map(n => n.id)));
            return;
        }
        commit(moveNotes(score, regionId, d.ids, d.dBeats, d.dPitch), d.ids);
    };

    /* ---- 滚轮：纵向滚动 / Ctrl 横向缩放 / Shift 横向滚动 ---- */

    useEffect(() => {
        const el = host.current;
        if (!el) {
            return;
        }
        /*
         * 键盘列也收滚轮。
         *
         * 它和网格是并排的两列、高度完全一样，鼠标停在键盘上滚不动只会让人以为
         * 卷帘卡住了 —— 那一列看起来就是同一块内容的一部分。缩放用的横向坐标仍
         * 然按**网格**算（键盘列上没有"第几拍"这回事）。
         */
        const keysEl = keysRef.current;
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            const box = el.getBoundingClientRect();
            if (e.ctrlKey || e.metaKey) {
                setSpan(prev => {
                    const width = box.width || 1;
                    const at = prev.from +
                        (((e.clientX - box.left) / width) * (prev.to - prev.from));
                    const length = prev.to - prev.from;
                    const next = length * Math.exp(e.deltaY / 400);
                    const k = clamp(next, 0.5, limit.max) / length;
                    return fitSpan(at - ((at - prev.from) * k), next);
                });
                return;
            }
            if (e.shiftKey) {
                setSpan(prev => {
                    const step = ((prev.to - prev.from) * (e.deltaY || e.deltaX)) / 800;
                    return fitSpan(prev.from + step, prev.to - prev.from);
                });
                return;
            }
            setRows(prev => {
                const count = prev.hi - prev.lo;
                const step = Math.round(e.deltaY / 24) || Math.sign(e.deltaY);
                const lo = clamp(prev.lo - step, scale.lo, scale.hi - count);
                return {lo, hi: lo + count};
            });
        };
        // 非 passive：缩放的时候不能顺手把页面也滚了。
        el.addEventListener('wheel', onWheel, {passive: false});
        keysEl?.addEventListener('wheel', onWheel, {passive: false});
        return () => {
            el.removeEventListener('wheel', onWheel);
            keysEl?.removeEventListener('wheel', onWheel);
        };
    }, [fitSpan, limit.max]);

    /* ======================================================================
     * 批量操作（ARRANGE-SPEC §3.3）
     *
     * 每一个都**只调一次 onScore**，所以每一个都是一步撤销。
     * ==================================================================== */

    /** 当前选中的那些音符对象，按 start 有序（`region.notes` 本来就有序）。 */
    const picked = useMemo(
        () => notes.filter(n => selected.has(n.id)),
        [notes, selected]
    );

    /** 复制到剪贴板：`start` 归一化到选区最左边，音高原样。 */
    const copySelection = useCallback((): boolean => {
        if (!picked.length) {
            return false;
        }
        let base = Infinity;
        for (const n of picked) {
            base = Math.min(base, n.start);
        }
        clipboard = picked.map(n => ({...n, start: n.start - base}));
        return true;
    }, [picked]);

    /**
     * 粘贴。
     *
     * **鼠标在卷帘上就贴到鼠标那儿（横向和音高都跟着走），不在就贴到播放头、
     * 音高保持原样。**
     *
     * 多数 DAW 只认播放头（Ableton、Logic、Cubase 都是），但那是假定你一直在
     * 用键盘走带。手已经在卷帘上了还要先把播放头挪过去，是白绕一圈 —— "我指着
     * 这儿，贴这儿"才是直觉。手不在卷帘上时（从菜单点的粘贴）退回播放头这条
     * 老路，所以任何时候按下去都有反应。
     *
     * 音高按整块的**最低音**对齐到鼠标那一行：一段和弦、一条旋律，用户瞄准的
     * 就是它落在哪个键上，最低音是唯一不需要心算的锚点。
     *
     * `spot` 三档：
     *
     * - 不给 —— 跟鼠标走，鼠标不在卷帘上就退回播放头。键盘 Ctrl+V 走这条。
     * - `null` —— 强制播放头、音高原样。Ctrl+Shift+V 走这条。
     * - 给了坐标 —— 就贴在那儿。右键菜单走这条：菜单一弹出来鼠标就离开画布了，
     *   `pointer` 已经清空，必须把右键那一刻的位置带过来。
     *
     * 落点用**片段内**的位置，负数（播放头还没走到这个片段）就当 0 —— 粘到
     * 片段外面去，音符是不发声的，那看起来就是"粘贴没反应"。
     */
    const paste = useCallback((spot?: {at: Beats; pitch: Midi} | null): void => {
        if (!region || !clipboard.length) {
            return;
        }
        const p = spot === undefined
            ? (pointer.current
                ? {
                    at: beatAtX(pointer.current.x, view),
                    pitch: Math.round(pitchAtY(pointer.current.y, pitchView))
                }
                : null)
            : spot;
        let at: Beats;
        let dPitch = 0;
        if (p) {
            at = Math.max(0, snapBeat(p.at, grid));
            let low = Infinity;
            for (const n of clipboard) {
                low = Math.min(low, n.pitch);
            }
            dPitch = p.pitch - low;
        } else {
            at = Math.max(0, headNow());
        }
        const made = clipboard.map(n => ({
            id: newId(),
            start: at + n.start,
            length: n.length,
            pitch: Math.min(127, Math.max(0, n.pitch + dPitch)),
            velocity: n.velocity
        }));
        commit(addNotes(score, regionId, made));
        onSelected(new Set(made.map(n => n.id)));
    }, [region, head, view, grid, pitchView, score, regionId, onScore, onSelected]);

    /** 原地复制一份，往后挪一个选区长度（Ctrl+D）。 */
    const duplicate = useCallback((): void => {
        if (!picked.length) {
            return;
        }
        const shift = Math.max(minLength, spanOf(picked));
        const made = picked.map(n => ({
            id: newId(),
            start: n.start + shift,
            length: n.length,
            pitch: n.pitch,
            velocity: n.velocity
        }));
        commit(addNotes(score, regionId, made));
        onSelected(new Set(made.map(n => n.id)));
    }, [picked, minLength, score, regionId, onScore, onSelected]);

    /* ======================================================================
     * 右键菜单
     *
     * **音符上的右键仍然是"擦掉"**，不弹菜单。
     *
     * 那是这个卷帘上最常做的一件事，也是当初专门要来的手感（按住右键扫过去
     * 一片就没了）。把它换成菜单，每删一个音符要多两次点击 —— 为了"统一"把
     * 一个已经好用的手势弄慢，是把规矩摆在体验前面。
     *
     * 所以菜单开在**空白处**和**标尺**上：那两处原本右键什么都不做。
     * ==================================================================== */

    const icon = (name: IconName): React.ReactNode => <Icon name={name} size={14} />;

    /** 卷帘空白处：这个片段能做什么。 */
    const blankMenu = (beat: Beats, pitch: Midi): ContextMenuItem[] => [
        {
            label: i18nT('在这里放一个音符'),
            icon: icon('pencil'),
            hint: i18nT('双击'),
            disabled: !region || beat < 0 || beat >= regionLength,
            onClick: () => {
                if (!region) {
                    return;
                }
                const at = Math.max(0, snapFloor(beat, grid));
                const made: Note = {
                    id: newId(), start: at, length: minLength,
                    pitch: clamp(Math.round(pitch), scale.lo, scale.hi), velocity: 100
                };
                commit(addNote(score, regionId, made));
                onSelected(new Set([made.id]));
            }
        },
        {
            label: i18nT('粘贴到这里'),
            icon: icon('paste'),
            hint: 'Ctrl+V',
            border: true,
            disabled: !clipboard.length,
            onClick: () => paste({at: beat, pitch: clamp(Math.round(pitch), scale.lo, scale.hi)})
        },
        {
            label: i18nT('选中全部音符'),
            icon: icon('select'),
            hint: 'Ctrl+A',
            disabled: !notes.length,
            onClick: () => onSelected(new Set(notes.map(n => n.id)))
        },
        {
            label: i18nT('取消选择'),
            icon: icon('close'),
            disabled: !selected.size,
            onClick: () => onSelected(NO_SELECTION)
        },
        {
            label: i18nT('缩放到整个片段'),
            icon: icon('crop'),
            border: true,
            disabled: !region,
            onClick: () => region && fitSpan(0, regionLength)
        },
        {
            label: scaleFollow === 'off' ? i18nT('打开跟着音阶') : i18nT('关掉跟着音阶'),
            icon: icon('magnet'),
            onClick: () => onScaleFollow(scaleFollow === 'off' ? 'on' : 'off')
        },
        {
            label: i18nT('在播放头处分割'),
            icon: icon('cut'),
            hint: 'Ctrl+E',
            border: true,
            disabled: !selected.size,
            onClick: applySplit
        },
        {
            label: i18nT('合并挨着的音符'),
            icon: icon('merge'),
            hint: 'Ctrl+G',
            disabled: !selected.size,
            onClick: applyGlue
        },
        {
            label: i18nT('连接（延长至下一个音）'),
            icon: icon('envelope'),
            hint: 'Ctrl+L',
            disabled: !selected.size,
            onClick: applyLegato
        },
        {
            label: i18nT('加点人味'),
            icon: icon('dice'),
            hint: 'Ctrl+H',
            disabled: !selected.size,
            onClick: applyHumanize
        },
        {
            label: selected.size ? i18nT('删除选中的 {size} 个音符', {size: selected.size}) : i18nT('删除选中的音符'),
            icon: icon('trash'),
            hint: 'Delete',
            border: true,
            dangerous: true,
            disabled: !selected.size,
            onClick: () => {
                commit(removeNotes(score, regionId, selected));
                onSelected(NO_SELECTION);
            }
        }
    ];

    /** 标尺：循环区和播放头。 */
    const rulerMenu = (beat: Beats): ContextMenuItem[] => {
        // 标尺上的拍是**片段内**的，而循环区记的是整条轨道的绝对拍。
        const at = regionAt + Math.max(0, snapFloor(beat, grid));
        const loop = score.loop;
        return [
            {
                label: i18nT('从这里播放'),
                icon: icon('play'),
                onClick: () => onSeek(at)
            },
            {
                label: i18nT('循环区从这里开始'),
                icon: icon('loop'),
                border: true,
                onClick: () => onScore({
                    ...score,
                    loop: {from: at, to: Math.max(at + 1, loop?.to ?? (at + 4))}
                })
            },
            {
                label: i18nT('循环区到这里结束'),
                icon: icon('loop'),
                disabled: !loop || at <= loop.from,
                onClick: () => loop && onScore({...score, loop: {from: loop.from, to: at}})
            },
            {
                label: i18nT('循环整个片段'),
                icon: icon('loop'),
                disabled: !region,
                onClick: () => onScore({
                    ...score,
                    loop: {from: regionAt, to: regionAt + regionLength}
                })
            },
            {
                label: i18nT('清除循环区'),
                icon: icon('close'),
                border: true,
                disabled: !loop,
                onClick: () => onScore({...score, loop: null})
            }
        ];
    };

    /* ---- 键盘。挂在容器上，输入框里按方向键不该动音符。 ---- */

    const onKeyDown = (e: React.KeyboardEvent): void => {
        const active = document.activeElement;
        if (active instanceof HTMLInputElement
            || active instanceof HTMLTextAreaElement
            || active instanceof HTMLSelectElement) {
            return;
        }
        if (!region) {
            return;
        }
        const ids = [...selected];
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

        /* 先处理不需要选区的那几个。 */
        if (mod) {
            switch (key) {
            case 'a':
                e.preventDefault();
                onSelected(new Set(notes.map(n => n.id)));
                return;
            case 'v':
                e.preventDefault();
                /* Ctrl+Shift+V = 贴回播放头、音高原样。 */
                paste(e.shiftKey ? null : undefined);
                return;
            case 'c':
                e.preventDefault();
                copySelection();
                return;
            case 'x':
                e.preventDefault();
                // 复制成功才删，剪贴板是空的时候按 Ctrl+X 不该把音符吃掉。
                if (copySelection()) {
                    commit(removeNotes(score, regionId, ids));
                    onSelected(new Set());
                }
                return;
            case 'd':
                e.preventDefault();
                duplicate();
                return;
            /*
             * 音符工具的快捷键。
             *
             * E / G 跟 Cubase、Logic 的 split / glue 一致；L 是 legato，H 是
             * humanize —— 这四个在别的编曲软件里也大多是这几个字母，肌肉记忆
             * 能带过来。全都要按住 Ctrl，因为不带修饰键的字母在这个卷帘上还
             * 空着，留给以后的工具切换。
             */
            case 'e':
                e.preventDefault();
                applySplit();
                return;
            case 'g':
                e.preventDefault();
                applyGlue();
                return;
            case 'l':
                e.preventDefault();
                applyLegato();
                return;
            case 'h':
                e.preventDefault();
                applyHumanize();
                return;
            default:
                return;
            }
        }

        if (key === 'Escape') {
            onSelected(new Set());
            return;
        }
        /*
         * 数字键切工具，和 FL、Ableton 一样。
         *
         * 这三个工具本来只能用鼠标去点工具栏，而切工具是编辑时最频繁的动作之一。
         * 顺序跟着工具栏的排布走，不另编一套号。
         */
        if (key === '1' || key === '2' || key === '3') {
            e.preventDefault();
            setTool((['draw', 'select', 'velocity'] as const)[Number(key) - 1]);
            return;
        }
        if (!ids.length) {
            return;
        }

        const step = grid > 0 ? grid : 0.25;
        // 键盘挪动和拖动一样要按整组夹，不然一串音符会在边界上叠成一坨。
        const nudge = (dBeats: Beats, dPitch: number): void => {
            const d = clampDelta(notes, ids, dBeats, dPitch, scale);
            if (d.dBeats !== 0 || d.dPitch !== 0) {
                commit(moveNotes(score, regionId, ids, d.dBeats, d.dPitch), ids);
            }
        };
        switch (key) {
        case 'ArrowUp':
            e.preventDefault();
            nudge(0, e.shiftKey ? 12 : 1);
            break;
        case 'ArrowDown':
            e.preventDefault();
            nudge(0, e.shiftKey ? -12 : -1);
            break;
        case 'ArrowLeft':
            e.preventDefault();
            nudge(-step, 0);
            break;
        case 'ArrowRight':
            e.preventDefault();
            nudge(step, 0);
            break;
        case 'Delete':
        case 'Backspace':
            e.preventDefault();
            commit(removeNotes(score, regionId, ids));
            onSelected(new Set());
            break;
        default:
            break;
        }
    };

    /* ---- 标尺：点着跳转，拖出循环区 ---- */

    const rulerDrag = useRef<{from: Beats; moved: boolean} | null>(null);

    const onRulerDown = (e: React.PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        const box = (e.currentTarget as Element).getBoundingClientRect();
        rulerDrag.current = {from: snap(beatAtX(e.clientX - box.left, view)), moved: false};
    };

    const onRulerMove = (e: React.PointerEvent): void => {
        const d = rulerDrag.current;
        if (!d) {
            return;
        }
        const box = (e.currentTarget as Element).getBoundingClientRect();
        const at = snap(beatAtX(e.clientX - box.left, view));
        if (!d.moved && Math.abs(at - d.from) < 1e-6) {
            return;
        }
        d.moved = true;
        // 循环区是全曲的，存绝对拍。
        onScore({...score, loop: {
            from: regionAt + Math.min(d.from, at),
            to: regionAt + Math.max(d.from, at)
        }});
    };

    const onRulerUp = (e: React.PointerEvent): void => {
        const d = rulerDrag.current;
        rulerDrag.current = null;
        if ((e.currentTarget as Element).hasPointerCapture?.(e.pointerId)) {
            (e.currentTarget as Element).releasePointerCapture(e.pointerId);
        }
        if (d && !d.moved) {
            onSeek(Math.max(0, regionAt + d.from));
        }
    };

    /* ---- 钢琴键。用 DOM 而不是画布：颜色要跟着主题走，而且点得准。 ---- */

    /*
     * 白键和黑键分成两组返回，**白键先进 DOM**。
     *
     * 黑键是压在白键上面的一根短条（宽度 62%），靠 z-index 盖住 —— 后进 DOM
     * 的那一组才在上面。第一版把两种键混在一个列表里按音高顺序渲染，黑键的
     * 上下缘被相邻白键的分隔线切开，看着就是一排等宽的灰条。
     */
    const keys = useMemo(() => {
        const white: {pitch: Midi; top: number; height: number; label: string}[] = [];
        const black: {pitch: Midi; top: number; height: number}[] = [];
        if (size.h < 1) {
            return {white, black};
        }
        for (let p = rows.lo; p <= rows.hi; p++) {
            // 行高由 render 的换算给，不自己拿高度除音高数 —— 差半像素就露馅。
            const top = yAtPitch(p + 1, pitchView);
            const height = Math.max(1, yAtPitch(p, pitchView) - top);
            /*
             * 鼓轨没有黑白键：那一列数字是鼓件编号，35 号和 36 号之间不存在
             * "半音"。全部当白键排成平的一列，名字直接写鼓件名。
             */
            if (!scale.piano) {
                white.push({
                    pitch: p,
                    top,
                    height,
                    label: height >= KEY_LABEL_MIN_PX ? scale.name(p) : ''
                });
                continue;
            }
            if (isBlack(p)) {
                black.push({pitch: p, top, height});
            } else {
                white.push({
                    pitch: p,
                    top,
                    height,
                    /*
                     * 行够高就每一行都写音名，不是只写 C。
                     *
                     * 上一版怕"一堵字墙"只标了 C，结果找一个音要从最近的 C 往上
                     * 数格子。Medly 那类编曲器每行都标，因为写谱时你想的是"这是
                     * 个 A"而不是"这是 C 往上第九格"。行矮到写不下才退回只标 C。
                     */
                    label: height >= KEY_LABEL_MIN_PX
                        ? noteName(p)
                        : (p % 12 === 0 && height >= KEY_LABEL_MIN_PX / 2 ? noteName(p) : '')
                });
            }
        }
        return {white, black};
    }, [rows, pitchView, size.h, scale]);

    /* ---- 工具栏 ---- */

    const applyQuantize = (): void => {
        if (!region || selected.size === 0 || grid <= 0) {
            return;
        }
        const want = new Set(selected);
        // 只量化选中的那些，没选中的原样留在数组里 —— quantize 对没挪动的音符
        // 返回的是原对象，所以整片段换过去也不会白白作废按片段的缓存。
        const next = quantize(notes.filter(n => want.has(n.id)), grid);
        const moved = new Map(next.map(n => [n.id, n]));
        commit(setRegionNotes(score, regionId, notes.map(n => moved.get(n.id) ?? n)));
    };

    /* ---- 音符工具：切分 / 粘合 / 连奏 / 人性化 ---- */

    /**
     * 人性化抖多少。
     *
     * 0.04 拍在 120 BPM 下是 20 毫秒 —— 真人弹奏的偏差就在这个量级，再大就
     * 不是"有人味"而是"没弹准"。力度 ±12 在 0~127 上是听得出强弱但不会把
     * 一个音顶到炸的幅度。
     */
    const HUMANIZE = {time: 0.04, velocity: 12};

    /**
     * 把新的一整份音符换进片段，并把选择跟过去。
     *
     * 选择必须跟着走，不然切分完选中的还是"切之前那一个"，紧接着的一次拖动
     * 会落在半个音符上；粘合完更糟，选中的一半 id 已经不存在了。
     *
     * 规则：原来选中的还活着就继续选中，**外加所有新冒出来的**（切分的后半段
     * 就是这么被选上的）。
     */
    const applyNotes = (next: Note[], keep: Set<string>): void => {
        const before = new Set(notes.map(n => n.id));
        const sel = new Set<string>();
        for (const n of next) {
            if (keep.has(n.id) || !before.has(n.id)) {
                sel.add(n.id);
            }
        }
        commit(setRegionNotes(score, regionId, next));
        onSelected(sel.size ? sel : NO_SELECTION);
    };

    /** 在播放头处把选中的音符切成两段。播放头不压着任何一个音就什么都不会发生。 */
    const applySplit = (): void => {
        if (!region || selected.size === 0) {
            return;
        }
        const want = new Set(selected);
        applyNotes(splitNotes(notes, headNow(), want), want);
    };

    /** 按量化格把选中的音符切碎：一个全音符 → 八个八分。 */
    const applySlice = (): void => {
        if (!region || selected.size === 0 || grid <= 0) {
            return;
        }
        const want = new Set(selected);
        applyNotes(sliceNotes(notes, grid, want), want);
    };

    /** 同一音高上首尾相接的并成一个。 */
    const applyGlue = (): void => {
        if (!region || selected.size === 0) {
            return;
        }
        const want = new Set(selected);
        applyNotes(glueNotes(notes, want), want);
    };

    /** 每个音拉长到下一个音开始的地方，中间不留缝。 */
    const applyLegato = (): void => {
        if (!region || selected.size === 0) {
            return;
        }
        const want = new Set(selected);
        applyNotes(legatoNotes(notes, want), want);
    };

    /** 给起始时间和力度加一点随机偏差，听起来不像电脑打的。 */
    const applyHumanize = (): void => {
        if (!region || selected.size === 0) {
            return;
        }
        const want = new Set(selected);
        applyNotes(humanizeNotes(notes, HUMANIZE, want), want);
    };

    const zoom = (k: number): void => {
        setSpan(prev => fitSpan(prev.from, (prev.to - prev.from) * k));
    };

    const zoomRows = (k: number): void => {
        setRows(prev => {
            const count = clamp(Math.round((prev.hi - prev.lo) * k), ROWS_MIN, ROWS_MAX);
            const middle = (prev.lo + prev.hi) / 2;
            const lo = clamp(Math.round(middle - (count / 2)), scale.lo, scale.hi - count);
            return {lo, hi: lo + count};
        });
    };

    /*
     * 点弹出层外面就收起来。
     *
     * 挂在 document 的捕获阶段：卷帘的 pointerdown 会 setPointerCapture，冒泡
     * 阶段再收就晚了 —— 那一下已经在画布上画出一个音符了。
     */
    useEffect(() => {
        if (!pop) {
            return;
        }
        const onDoc = (e: PointerEvent): void => {
            if (!tools.current?.contains(e.target as Node)) {
                setPop(false);
            }
        };
        document.addEventListener('pointerdown', onDoc, true);
        return () => document.removeEventListener('pointerdown', onDoc, true);
    }, [pop]);

    const label = regionLabel(track, region, ref?.index ?? 0);

    /*
     * 工具栏做成一块，好整块搬走。
     *
     * 外壳把走带条上那条槽位递进来时用 `createPortal` 挪过去 —— 只挪 DOM，
     * 组件还在这棵树里，缩放 / 描图纸 / 影子那七八个 state 一个都不用动。
     */
    /*
     * 外面给了 `toolsHost`（外壳把走带条上那条槽位递进来）就整块搬进走带条，
     * 画布上不再多一条浮动栏 —— 上一版两条上下并排，「量化」还各有一个，
     * 看着就是两条栏在干同一件事。
     *
     * 「量化」现在只在走带条上有一份：它是整首曲子的设置，和 BPM、拍号、调号
     * 是同一类东西，本来就该待在一起。
     */
    const toolbar = (
        <div
            className={toolsHost
                ? 's2-tb-tools-in'
                : (pop ? 's2-float is-tools is-open' : 's2-float is-tools')}
            ref={tools}
        >
            <Group>
                <Btn
                    icon="pencil" size="sm" on={tool === 'draw'} title={i18nT('画音符')}
                    onClick={() => setTool('draw')}
                />
                <Btn
                    icon="select" size="sm" on={tool === 'select'}
                    title={i18nT('框选（也可右键拖动，或按住 Shift 拖动）')}
                    onClick={() => setTool('select')}
                />
                <Btn
                    icon="volume" size="sm" on={tool === 'velocity'}
                    title={i18nT('力度：在音符上纵向拖')}
                    onClick={() => setTool('velocity')}
                />
            </Group>
    
            <Sep />

            {/*
              * 「跟着音阶」只对旋律轨有意义 —— 鼓没有调。所以不是灰掉，是直接
              * 不画：一排永远点不动的按钮比没有更让人困惑。
              *
              * 这里以前还有一块对称的「节奏型」：鼓轨时冒出**八个流派按钮**
              *（摇滚 放克 华尔兹 进行曲 波萨诺瓦 嘻哈 雷鬼 迪斯科）铺满半条
              * 工具栏。删掉了 —— 它是拿"对称"凑出来的功能：写鼓的人要的是自己
              * 敲的那个节奏，一键铺满一段别人的八小节循环，接下来每一步都是在
              * 把它改回去。占掉的工具栏宽度比它的用处大得多。
              */}
            {drumKit ? null : (
                <>
                    <span className="s2-roll-tag">{i18nT('跟着音阶')}</span>
                    <Group>
                        <Btn
                            size="sm" on={scaleFollow === 'off'}
                            title={i18nT('不管音阶')}
                            onClick={() => onScaleFollow('off')}
                        >
                            {i18nT('关')}
                        </Btn>
                        <Btn
                            size="sm" on={scaleFollow === 'on'}
                            title={i18nT('标出调内音，仍可绘制调外音')}
                            onClick={() => onScaleFollow('on')}
                        >
                            {i18nT('开')}
                        </Btn>
                        <Btn
                            size="sm" on={scaleFollow === 'lock'}
                            title={i18nT('绘制的音符自动对齐到调内')}
                            onClick={() => onScaleFollow('lock')}
                        >
                            {i18nT('锁')}
                        </Btn>
                    </Group>
                </>
            )}

            <Sep />

            {/* 前后翻一屏（反馈 #365），跟编曲台浮条上那两颗一样。 */}
            <Group>
                <Btn
                    icon="chevron-left" size="sm" title={i18nT('上一屏')}
                    onClick={() => glide.to(spanRef.current, pageSpan(spanRef.current, -1))}
                />
                <Btn
                    icon="chevron" size="sm" title={i18nT('下一屏')}
                    onClick={() => glide.to(spanRef.current, pageSpan(spanRef.current, 1))}
                />
            </Group>

            <Sep />
    
            <div className="s2-roll-pop-host">
                <Btn
                    icon="settings" size="sm" on={pop} title={i18nT('更多')}
                    aria-expanded={pop}
                    onClick={() => setPop(v => !v)}
                />
                {pop ? (
                    <div className="s2-roll-pop">
                        <Row label={i18nT('缩放')}>
                            <Group>
                                <Btn
                                    size="sm" title={i18nT('横向拉窄')}
                                    onClick={() => zoom(0.7)}
                                >
                                    {'⟨'}
                                </Btn>
                                <Btn
                                    size="sm" title={i18nT('横向拉宽')}
                                    onClick={() => zoom(1.4)}
                                >
                                    {'⟩'}
                                </Btn>
                            </Group>
                            <Group>
                                <Btn
                                    size="sm" title={i18nT('音高拉高')}
                                    onClick={() => zoomRows(0.75)}
                                >
                                    {'＋'}
                                </Btn>
                                <Btn
                                    size="sm" title={i18nT('音高压扁')}
                                    onClick={() => zoomRows(1.33)}
                                >
                                    {'－'}
                                </Btn>
                            </Group>
                        </Row>
    
                        <div className="s2-roll-pop-sep" />
    
                        {/*
                          * 批量操作的说明书。
                          *
                          * 框选和这一串快捷键都是"不切工具就能用"的手势，可它们本身
                          * 一个入口都没有 —— 用户根本不知道有"选择工具"这回事
                          * （ARRANGE-SPEC §3.2）。写在这里而不是塞 tooltip：铁律 3
                          * 说放不下就换行，弹出层 252px 宽、`white-space: normal`，
                          * 这几行会老老实实折行，一个字都不会被截断。
                          */}
                        <Hint>{i18nT('框选：在空白处按住 Ctrl 或 Shift 拖动，或使用右键拖动')}</Hint>
                        <Hint>
                            {i18nT('Ctrl+C / X / V 复制、剪切、粘贴（粘贴到鼠标处，')}
                            {i18nT('Ctrl+Shift+V 粘贴到播放头）· ')}
                            {i18nT('Ctrl+D 复制 · Ctrl+A 全选 · Delete 删除 · ')}
                            {i18nT('方向键移动（Shift+↑↓ 移动一个八度）· 按住 Alt 拖动 = 复制拖动 · ')}
                            {i18nT('1 / 2 / 3 切换上面三个工具 · ')}
                            {i18nT('Ctrl+E 分割 · Ctrl+G 合并 · Ctrl+L 连接 · Ctrl+H 人性化')}
                        </Hint>
    
                        <div className="s2-roll-pop-sep" />
    
                        <Row label={i18nT('对齐')}>
                            <Btn
                                icon="magnet" size="sm"
                                disabled={selected.size === 0 || grid <= 0}
                                onClick={applyQuantize}
                            >
                                {i18nT('对齐选中的音符')}
                            </Btn>
                        </Row>

                        {/*
                          * 音符工具。全部只作用于**选中的音符** —— 没选中的时候
                          * 整排是灰的，而不是"默认对全部生效"：这几个动作里有
                          * 三个会改音符的数量或时值，手一抖对整段生效是很难看出
                          * 发生了什么的那种改动。
                          *
                          * 文案是**动词短句**不是名词：「拉长到下一个音」比
                          * 「连奏」多两个字，但不用先知道"连奏"是什么。
                          */}
                        <Row label={i18nT('音符')}>
                            <Group>
                                <Btn
                                    icon="cut" size="sm"
                                    disabled={selected.size === 0}
                                    title={i18nT('在播放头处分割')}
                                    onClick={applySplit}
                                >
                                    {i18nT('切开')}
                                </Btn>
                                <Btn
                                    icon="grid" size="sm"
                                    disabled={selected.size === 0 || grid <= 0}
                                    title={i18nT('按量化格切分：一个全音符 → 八个八分音符')}
                                    onClick={applySlice}
                                >
                                    {i18nT('切碎')}
                                </Btn>
                                <Btn
                                    icon="merge" size="sm"
                                    disabled={selected.size === 0}
                                    title={i18nT('将同一音高上相邻的音符合并为一个')}
                                    onClick={applyGlue}
                                >
                                    {i18nT('合并')}
                                </Btn>
                            </Group>
                        </Row>
                        <Row label={i18nT('演奏')}>
                            <Group>
                                <Btn
                                    icon="envelope" size="sm"
                                    disabled={selected.size === 0}
                                    title={i18nT('将每个音延长至下一个音开始处，不留间隙')}
                                    onClick={applyLegato}
                                >
                                    {i18nT('连起来')}
                                </Btn>
                                <Btn
                                    icon="dice" size="sm"
                                    disabled={selected.size === 0}
                                    title={i18nT('为时间和力度加入少量随机偏差，使演奏更自然')}
                                    onClick={applyHumanize}
                                >
                                    {i18nT('加点人味')}
                                </Btn>
                            </Group>
                        </Row>
                        <Row label={i18nT('循环区')}>
                            <Btn
                                size="sm" disabled={!score.loop}
                                title={i18nT('在标尺上横向拖动可重新选定一段')}
                                onClick={() => onScore({...score, loop: null})}
                            >
                                {i18nT('清除')}
                            </Btn>
                        </Row>
                        <Row label={i18nT('相邻片段')}>
                            <Btn
                                icon="notes" size="sm" on={shadow}
                                title={i18nT('本轨道中前后片段的虚影，只读')}
                                onClick={() => setShadow(v => !v)}
                            >
                                {shadow ? i18nT('显示影子') : i18nT('不显示')}
                            </Btn>
                        </Row>
                        <Row label={i18nT('其他轨')}>
                            <Btn
                                icon="notes" size="sm" on={ghost}
                                onClick={() => setGhost(v => !v)}
                            >
                                {ghost ? i18nT('显示影子') : i18nT('不显示')}
                            </Btn>
                        </Row>

                        {backgrounds && backgrounds.length > 0 ? (
                            <>
                                <div className="s2-roll-pop-sep" />
                                <Row label={i18nT('描图纸')}>
                                    <Select
                                        value={backgroundId ?? ''}
                                        options={[
                                            {value: '', label: i18nT('无')},
                                            ...backgrounds.map(b => ({
                                                value: b.id, label: b.name
                                            }))
                                        ]}
                                        onChange={v => onBackgroundId?.(
                                            v === '' ? null : v
                                        )}
                                        className="is-sm"
                                        aria-label={i18nT('频谱描图纸')}
                                    />
                                </Row>
                                {background ? (
                                    <Row
                                        label={i18nT('浓淡')}
                                        value={`${Math.round(bgAlpha * 100)} %`}
                                    >
                                        <Slider
                                            value={bgAlpha}
                                            min={0.05}
                                            max={0.8}
                                            step={0.01}
                                            reset={BACKGROUND_ALPHA}
                                            aria-label={i18nT('描图纸浓淡')}
                                            onChange={setBgAlpha}
                                        />
                                    </Row>
                                ) : null}
                            </>
                        ) : null}
                    </div>
                ) : null}
            </div>
        </div>
    );

    return (
        <div
            className={`s2 s2-roll${scale.piano ? '' : ' is-flat-keys'}`}
            ref={root}
            tabIndex={0}
            onKeyDown={onKeyDown}
            onContextMenu={noBrowserMenu}
        >
            {/*
              * 返回编曲台的路径（ARRANGE-SPEC §2.2）。
              *
              * 贴边的一条，不是浮岛 —— UI-SPEC §5：只有浮岛有阴影，贴边的固定
              * 面板是平的、发丝线分隔。它必须一直在：片段编辑器是编曲台的下一
              * 级，没有回去的路就成了"进得去出不来"。
              */}
            {onBack ? (
                <div className="s2-roll-crumb">
                    {/* 图标不是字符 `←`：字符的基线和字重跟着字体走，
                        和外层那条返回路径（`.s2-crumb-back`）对不上。 */}
                    <button
                        type="button"
                        className="s2-roll-crumb-back"
                        title={i18nT('返回编曲台')}
                        onClick={onBack}
                    >
                        <Icon name="back" size={13} />
                        {i18nT('编曲台')}
                    </button>
                    <span className="s2-roll-crumb-sep">{'/'}</span>
                    <span className="s2-roll-crumb-name">{label}</span>
                </div>
            ) : null}

            <div className="s2-roll-body">
                {/*
                  * 键盘列：白键先铺一层，黑键再压上去。
                  *
                  * 两组分开渲染是为了让黑键整条完整地盖在白键上（UI-SPEC §6）——
                  * 白键之间那道发丝线不该把黑键切成两截。
                  */}
                <div className="s2-roll-keys">
                    <div className="s2-roll-keys-head" />
                    {/*
                      * 高度直接用量画布量到的那个 `size.h` —— 键盘和网格必须是
                      * 同一个高度基准。让 flex 各算各的，标尺高了一像素键盘就
                      * 整列偏一像素，而且偏了没人看得出是谁干的。
                      */}
                    {/*
                      * 键盘。按下去之后滑过哪个键哪个键响（刮奏），不是只响按下
                      * 的第一个 —— 试音阶的时候你会按住往下捋，一个一个点太慢。
                      *
                      * 键都是绝对定位、黑键压在白键上，所以按坐标反查比给每个键
                      * 挂 `pointerenter` 更靠谱：`setPointerCapture` 之后事件全被
                      * 这一层收走，子元素根本收不到 enter。
                      */}
                    <div
                        className={`s2-roll-keys-list${scale.piano ? '' : ' is-flat'}`}
                        ref={keysRef}
                        style={{height: size.h}}
                        onPointerDown={onKeysDown}
                        onPointerMove={onKeysMove}
                        onPointerUp={onKeysUp}
                        onPointerCancel={onKeysUp}
                    >
                        {keys.white.map(k => (
                            <div
                                key={k.pitch}
                                className={`s2-roll-key${sounding === k.pitch ? ' is-on' : ''}`}
                                style={{top: k.top, height: k.height}}
                            >
                                {k.label ? (
                                    <span className="s2-roll-key-name">{k.label}</span>
                                ) : null}
                            </div>
                        ))}
                        {keys.black.map(k => (
                            <div
                                key={k.pitch}
                                className={`s2-roll-key is-black${sounding === k.pitch ? ' is-on' : ''}`}
                                style={{top: k.top, height: k.height}}
                            />
                        ))}
                    </div>
                </div>

                <div className="s2-roll-main">
                    <canvas
                        className="s2-canvas s2-roll-ruler"
                        ref={rulerRef}
                        onPointerDown={onRulerDown}
                        onPointerMove={onRulerMove}
                        onPointerUp={onRulerUp}
                        onPointerCancel={onRulerUp}
                        onDoubleClick={() => onScore({...score, loop: null})}
                        onContextMenu={e => {
                            e.preventDefault();
                            const box = e.currentTarget.getBoundingClientRect();
                            setCtx({
                                x: e.clientX,
                                y: e.clientY,
                                items: rulerMenu(beatAtX(e.clientX - box.left, view))
                            });
                        }}
                    />
                    <div
                        className="s2-playhead-mark"
                        ref={headMarkRef}
                        style={{borderTopColor: pal.playhead}}
                    />
                    <div
                        className="s2-roll-grid"
                        ref={host}
                        data-tool={tool}
                        onPointerDown={onDown}
                        onPointerMove={onMove}
                        onPointerUp={onUp}
                        onPointerCancel={onUp}
                        onPointerLeave={() => {
                            pointer.current = null;
                        }}
                        onDoubleClick={onDoubleClick}
                        onContextMenu={e => {
                            e.preventDefault();
                            const box = e.currentTarget.getBoundingClientRect();
                            const x = e.clientX - box.left;
                            const y = e.clientY - box.top;
                            /*
                             * 落在音符上的右键是"擦掉"（`onDown` 已经擦过了），
                             * 不再弹菜单 —— 见 `blankMenu` 上面那段。
                             */
                            if (erased.current || (noteOpts && noteAt(x, y, noteOpts))) {
                                erased.current = false;
                                return;
                            }
                            setCtx({
                                x: e.clientX,
                                y: e.clientY,
                                items: blankMenu(beatAtX(x, view), pitchAtY(y, pitchView))
                            });
                        }}
                    >
                        <canvas className="s2-canvas s2-roll-layer" ref={gridRef} />
                        <canvas className="s2-canvas s2-roll-layer" ref={noteRef} />
                        <canvas className="s2-canvas s2-roll-layer" ref={editRef} />
                        <canvas className="s2-canvas s2-roll-layer" ref={headRef} />
                        <div className="s2-playhead" ref={headLineRef} style={{background: pal.playhead}} />
                        {/* 空状态用共用的 Empty，别自己再写一个（UI-SPEC §7）。 */}
                        {region ? null : (
                            <div className="s2-roll-blank">
                                <Empty icon="notes">
                                    {i18nT('此片段已不存在。请返回编曲台双击一个片段，或新建片段。')}
                                </Empty>
                            </div>
                        )}
                    </div>

                    {toolsHost ? createPortal(toolbar, toolsHost) : toolbar}

                    {ctx ? <ContextMenu menu={ctx} onClose={() => setCtx(null)} /> : null}
                </div>
            </div>

            {/*
              * 演奏曲线（弯音、揉弦、表情、触后）。
              *
              * **在 `.s2-roll-body` 外面**，不在 `.s2-roll-main` 里面。
              *
              * 放在 main 里的时候它把网格顶高了自己那么多，而左边的键盘列还是
              * 贴着最底边 —— 那一版里"键盘和网格从同一条底边往上长"这个前提被
              * 打破了，整列键盘就比网格低了一条槽的高度。实测偏 28px，正好是这
              * 条槽收起时那根标题栏。
              *
              * 挪到外面之后 body 里还是只有键盘列和网格两个，前提重新成立；
              * 这条槽自己带一个和键盘列等宽的左侧留白，所以曲线的横坐标仍然和
              * 网格严丝合缝。
              */}
            {/*
              * 横向滚动条。尺子就是 `fitSpan` 允许滚到的那一段（片段本身加两头的
              * 留白），所以拖到头正好是滚轮能推到的头，两条路对得上。
              */}
            <div className="s2-roll-under">
                <div className="s2-roll-under-gutter" />
                <HScroll
                    className="s2-hscroll-grow"
                    from={span.from}
                    to={span.to}
                    min={-limit.pad}
                    max={limit.len + limit.pad}
                    onPan={at => setSpan(prev => fitSpan(at, prev.to - prev.from))}
                />
            </div>

            <div className="s2-roll-under">
                <div className="s2-roll-under-gutter" />
                <AutomationLane
                    view={view}
                    kinds={PLAY_KINDS}
                    curves={region?.automation}
                    length={region?.length ?? 0}
                    empty={region ? undefined : i18nT('没有片段')}
                    open={autoOpen}
                    onOpen={setAutoOpen}
                    onChange={(spec, points) => onAutomation(spec.kind, points)}
                />
            </div>
        </div>
    );
};

export default PianoRoll;
