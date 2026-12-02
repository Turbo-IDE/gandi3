/*
 * 卷帘下面那条演奏曲线。
 *
 * 弯音、揉弦、表情、触后各一条，同一时刻只画一条（下拉切）。横轴和上面的卷帘
 * 共用同一个 `TimeViewport`，所以曲线上的一个点和它对应的音符**永远是对齐的**
 * —— 各画各的、各存各的缩放，是"看着对齐、放出来不对"的来源。
 *
 * ## 为什么是画笔不是打点
 *
 * MIDI 里的弯音是每几毫秒一个值的稠密序列（一段滑音上百个点），一个一个点着
 * 加是没法用的。所以主要手势是**按住拖 = 画**：扫过哪一段就重写哪一段，抬手
 * 一次提交（撤销就是一步）。右键拖是橡皮，把扫过的那段抹回静止值。
 *
 * 画出来的点按 `DRAW_STEP` 抽稀，不是每个 mousemove 存一个 —— 一次拖动能出几百
 * 个事件，全存下来曲线会又胖又抖。
 *
 * ## 画笔之外
 *
 * 只有画笔的话，一条锯齿（四拍一个尖）要徒手画四遍，画歪了只能整段重画。所以
 * 点和段也能直接操作：点一下加一个点、按住点拖动它、右键点删它；Ctrl 拖选出一段，
 * 段可以整体拖着走（横向挪时间、纵向抬高压低）、复制、剪切、粘贴、删除。剪贴板
 * 是模块级的，六档之间、卷帘和编曲台之间都能互相贴 —— 揉弦画好的一段颤动贴到触后
 * 上是常见的用法。
 *
 * 数据是**片段相对**的（和音符一样，ARRANGE-SPEC 铁律 1），所以这里的拍数直接
 * 就是 `Region.automation` 里的 at，不用换算。
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {
    Automation, AutomationKind, AutomationPoint, Beats, Effect, EffectParamSpec, MeterChange,
    Palette, TimeViewport
} from '../model/types';
import {barToBeats, beatsToBar} from '../model/time';
import {EFFECT_SPECS, effectRef} from '../audio/effects';
import {MIX_KEY, effectParamMap} from '../audio/automation';
import {automationAt, automationRest} from '../model/score';
import {fitCanvas, usePalette} from '../render/palette';
import {beatAtX, xAtBeat} from '../render/pianoroll';
import {t as i18nT, tm} from '@/i18n';

export interface AutomationLaneProps {
    /** 和上面那块画布同一个横向视口。 */
    view: TimeViewport;
    /**
     * 这条槽里能选哪几档曲线。
     *
     * 卷帘给的是演奏那几档（弯音、揉弦、音量、表情、触后、声像，`PLAY_KINDS`）；
     * 编曲台给的是这条轨上**所有能排的效果参数**，每个参数一档。两边同一个组件、
     * 同一套手势，差别只在这张表和数据挂在哪。
     */
    kinds: LaneKind[];
    /** 现有的曲线。空/不给就是一条空槽。 */
    curves?: Automation[];
    /** 这条槽有多长（拍）。超出这里的部分画一层暗色 —— 那儿的点不发声。 */
    length: Beats;
    /** 没有可编辑的对象时显示的一句话。不给就正常画。 */
    empty?: string;
    /**
     * 拍号表。给了就在槽里画小节线。
     *
     * 不给也能用（卷帘那条就不给：它的横轴是**片段相对**的，小节线要额外知道
     * 片段落在第几拍才对得齐）。给了之后这条槽读起来就是上面那块画布的延续，
     * 而不是一个孤立的深色方框 —— 一条曲线"落在第几小节"是看它的第一件事。
     */
    meter?: MeterChange[];
    /**
     * 标题栏最左边那个名字。
     *
     * 卷帘不用给：它的档位按钮本身就说清楚了这条槽是干嘛的。编曲台必须给 ——
     * 那条轨还没有效果时一个档位都列不出来，不写名字的话标题栏上就只剩一个
     * 光秃秃的三角。
     */
    title?: string;
    /** 一次手势一次，抬手才发 —— 撤销栈里是一步。 */
    onChange: (kind: LaneKind, points: AutomationPoint[]) => void;
    /** 收起来的时候只留一条标题栏。 */
    open: boolean;
    onOpen: (open: boolean) => void;
    /**
     * 这条槽一共占了多高（标题栏 + 画布），变了就说一声。
     *
     * 高度现在是拖出来的，外面不能再照着常量算 —— 编曲台要靠它把右下角那排浮动
     * 按钮抬到槽上面去。
     */
    onHeight?: (px: number) => void;
}

/**
 * 下拉里的一档。
 *
 * `target` 只有效果参数用得上 —— 同一条轨上可以有两个滤波，`kind` 都是
 * `'effect'`，靠它区分。`id` 是这一档在下拉里的唯一键。
 */
export interface LaneKind {
    id: string;
    kind: AutomationKind;
    label: string;
    /** 值域。弯音是双向的，别的从 0 起。 */
    lo: number;
    hi: number;
    /** 值 → 给人看的文字。 */
    format: (v: number, curve?: Automation) => string;
    /** `kind === 'effect'` 时指向哪个效果参数，见 `Automation.target`。 */
    target?: string;
}

/**
 * 编曲台那条槽里能选的全部档位。
 *
 * 顺序是**先音量声像、再效果参数**，因为前两个是任何一条轨打开就能用的、
 * 也是实际最常画的两条 —— 每个 DAW 的自动化第一档都是音量。上一版这里只列
 * 效果参数，结果新建的工程（只有一个默认混响，而混响的房间大小要重算整条
 * 脉冲响应、排不了曲线）打开是一句"没有能排曲线的参数"，等于什么都没有。
 *
 * 「干湿」是每个有干湿比的效果都自带的一档，不在 `EffectSpec.params` 里 ——
 * 混响能画的其实只有它（"副歌把混响推上去"），漏了它混响就一档都没有。
 *
 * 旁通的效果也列出来：曲线是数据、旁通是开关，把画好的曲线从下拉里藏掉只会
 * 让人以为它丢了。真旁通时曲线排不上去，那是 `scheduleMixCurves` 静音跳过的事。
 *
 * 名字写成「均衡 · 低音」而不是「lowGain」：面板上从来不出现参数的内部键名。
 */
export const mixKinds = (effects: Effect[]): LaneKind[] => {
    const out: LaneKind[] = [
        {
            id: 'volume', kind: 'volume', label: i18nT('音量'), lo: 0, hi: 1,
            format: v => `${Math.round(v * 100)}%`
        },
        {
            id: 'pan', kind: 'pan', label: i18nT('声像'), lo: 0, hi: 1,
            format: v => {
                const off = Math.round((v - 0.5) * 200);
                return off === 0 ? i18nT('居中') : (off < 0 ? i18nT('左 {p}', {p: -off}) : i18nT('右 {off}', {off}));
            }
        }
    ];
    effects.forEach((e, i) => {
        const spec = EFFECT_SPECS.find(s => s.kind === e.kind);
        if (!spec) {
            return;
        }
        const ref = effectRef(e, i);
        const add = (key: string, label: string, p: EffectParamSpec): void => {
            const toValue = effectParamMap(p);
            out.push({
                id: `${ref}.${key}`,
                kind: 'effect',
                target: `${ref}.${key}`,
                label: `${i18nT(spec.label)} · ${i18nT(label)}`,
                lo: 0,
                hi: 1,
                /* 读数说真实值和单位，不说 0~1 —— 存的是归一化，看的是频率和分贝。 */
                format: v => {
                    const real = toValue(v);
                    const digits = Math.abs(real) >= 100 ? 0 : (Math.abs(real) >= 10 ? 1 : 2);
                    return `${real.toFixed(digits)}${p.unit ? ` ${p.unit}` : ''}`;
                }
            });
        };
        if (spec.hasMix) {
            add(MIX_KEY, i18nT('干湿'), {
                key: MIX_KEY, label: i18nT('干湿'), min: 0, max: 100, step: 1, default: 25, unit: '%'
            });
        }
        for (const p of spec.params) {
            if (p.automatable) {
                add(p.key, p.label, p);
            }
        }
    });
    return out;
};

/** 演奏那几档。卷帘用的就是这张表。 */
export const PLAY_KINDS: LaneKind[] = [
    {
        id: 'bend', kind: 'bend', label: tm('弯音'), lo: -1, hi: 1,
        format: (v, curve) => {
            const semis = v * (curve?.bendRange ?? 2);
            return i18nT('{p}{p2} 半音', {p: semis >= 0 ? '+' : '', p2: semis.toFixed(2)});
        }
    },
    {id: 'modulation', kind: 'modulation', label: tm('揉弦'), lo: 0, hi: 1, format: v => `${Math.round(v * 100)}%`},
    {
        /*
         * 音量包络（CC7）。写曲子的人画的是这一条 —— 界面上就叫「音量」，
         * 别的编曲软件里那条音量自动化线是同一个东西。
         */
        id: 'volume', kind: 'volume', label: tm('音量'), lo: 0, hi: 1,
        format: v => `${Math.round(v * 100)}%`
    },
    {
        /*
         * 表情（CC11）。和音量**相乘**，不是同一件事：MIDI 里 CC7 是推子、
         * CC11 是演奏时的起伏，管风琴和弦乐的谱子靠它做渐强渐弱。
         */
        id: 'expression', kind: 'expression', label: tm('表情'), lo: 0, hi: 1,
        format: v => `${Math.round(v * 100)}%`
    },
    {id: 'pressure', kind: 'pressure', label: tm('触后'), lo: 0, hi: 1, format: v => `${Math.round(v * 100)}%`},
    {
        /*
         * 声像。0 全左、0.5 居中、1 全右 —— 和 MIDI 的 CC10 一一对应。
         *
         * 读数写成「左 40」「右 65」而不是百分比：调音台上没人说"声像 30%"，
         * 说的是"往左推一点"。和检查器里那个静态推子用的是同一套说法。
         */
        id: 'pan', kind: 'pan', label: tm('声像'), lo: 0, hi: 1,
        format: v => {
            const off = Math.round((v - 0.5) * 200);
            return off === 0 ? i18nT('居中') : (off < 0 ? i18nT('左 {p}', {p: -off}) : i18nT('右 {off}', {off}));
        }
    }
];

/** 一档都没有时用的占位档。只为让坐标换算有个值域，界面上看不到它。 */
const FALLBACK_KIND: LaneKind = {
    id: '', kind: 'expression', label: '', lo: 0, hi: 1, format: () => '—'
};

/** 标题栏多高（CSS 像素）。和 roll.css 里 `.s2-auto-bar` 的 height 是同一个数。 */
const BAR_HEIGHT = 28;

/** 展开时这条槽默认多高（CSS 像素）。可以拖，见 `LANE_MIN` / `LANE_MAX`。 */
const LANE_HEIGHT = 96;

/**
 * 拖高度的上下限。
 *
 * 下限 56：再矮的话 0 和满值之间只剩五十几像素，画一条 20% 和一条 25% 的线在
 * 屏幕上是同一条，这条槽就只能看不能画了。
 * 上限 420：再高就把上面的卷帘挤没了 —— 曲线是给音符配的，不该反客为主。
 */
const LANE_MIN = 56;
const LANE_MAX = 420;

/** 拖过的高度记在这儿，下次打开还是它。 */
const HEIGHT_KEY = 'gandi3.s2.laneHeight';

const readHeight = (): number => {
    try {
        const n = Number(window.localStorage.getItem(HEIGHT_KEY));
        return Number.isFinite(n) && n >= LANE_MIN && n <= LANE_MAX ? n : LANE_HEIGHT;
    } catch {
        return LANE_HEIGHT;
    }
};

/**
 * 吸附的档位，单位拍。0 = 不吸附。
 *
 * 画曲线本来是徒手活，但「从第 3 小节开始推上去」这种事徒手是做不准的 —— 起点
 * 差半拍，放出来就是差半拍。默认 1/8 拍：够细，又能让起点落在听得出来的位置上。
 * 按住 Alt 临时不吸附（DAW 的老规矩）。
 */
const SNAPS: Array<{beats: Beats; label: string}> = [
    {beats: 0, label: tm('关')},
    {beats: 1, label: '1/4'},
    {beats: 1 / 2, label: '1/8'},
    {beats: 1 / 4, label: '1/16'},
    {beats: 1 / 8, label: '1/32'}
];

/**
 * 纵向吸附成几档。
 *
 * 20 档 = 5% 一格，音量画 50% 和 75% 都能一次到位；再细就又变回徒手了。另外在
 * 静止值（音量的满、声像的正中、弯音的 0）附近直接吸到静止值：那是唯一一个
 * 「必须精确」的值 —— 差一点点的声像就是偏的。
 */
const VALUE_STEPS = 20;
const REST_GRAB = 0.04;

/**
 * 画的时候多久落一个点，单位拍。
 *
 * 1/16 拍在 120 BPM 下是 31 毫秒，比手的抖动细、比 MIDI 文件里常见的弯音密度
 * 粗一点。再密就是在存鼠标的噪声。
 */
const DRAW_STEP: Beats = 1 / 16;

/** 曲线上的点画多大。 */
const DOT_R = 2.5;

/** 一屏最多画多少条小节线。缩到很远时不至于跑一个几万次的循环。 */
const MAX_BARS = 256;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** 段选择，单位拍，lo <= hi。 */
interface Range {
    lo: Beats;
    hi: Beats;
}

/**
 * 剪贴板：一段曲线，`at` 归零到段的开头，`span` 是段有多长。
 *
 * 模块级，不走系统剪贴板 —— 和卷帘的音符剪贴板一个道理（同步、不要权限）。
 * 各档共用：值都是归一化的，贴到值域不同的档上按目标档夹一下就行。
 */
let clipboard: {points: AutomationPoint[]; span: Beats} | null = null;

/** 指针离一个点多近算按在它上面（CSS 像素）。 */
const GRAB_PX = 7;

/** 画笔之外的手势。 */
type Gesture =
    /** 拖一个已有的点。`index` 是它在原曲线里的下标。 */
    | {kind: 'point'; index: number; at: Beats; value: number}
    /** Ctrl 拖：选一段。 */
    | {kind: 'select'; from: Beats; to: Beats}
    /** 拖着选中的一段走。 */
    | {kind: 'moveSel'; start: {at: Beats; value: number}; dAt: Beats; dValue: number};

/** 一次拖动的状态。 */
interface Draw {
    /** 右键是橡皮。 */
    erase: boolean;
    /**
     * 按下的那一点。
     *
     * 按住 Shift 时整段就是从这儿到当前指针的一条直线 —— 渐强、渐弱、推子扫上去
     * 这些都是直线，徒手画出来的直线永远是抖的。
     */
    from: {at: Beats; value: number};
    /** 扫过的那一段，用来决定要替换掉哪些老点。 */
    lo: Beats;
    hi: Beats;
    /** 画出来的新点，按 at 升序。 */
    drawn: AutomationPoint[];
}

const AutomationLane: React.FC<AutomationLaneProps> = ({
    view, kinds, curves, length, empty, title, meter, onChange, open, onOpen, onHeight
}) => {
    const [pick, setPick] = useState<string>('');
    /*
     * 选中的那一档。挑不到就退回第一档 —— 换轨、换效果之后 `kinds` 整张表都会
     * 变，上一次选的那个 id 可能已经不存在了。
     */
    /*
     * 一档都没有时给一个中性的占位。
     *
     * `kinds` 可以是空的（编曲台上那条轨还没加效果），而下面的坐标换算、读数
     * 都要读 `spec.lo/hi/format`。让它是 undefined 的话，随便哪天有人把那几处
     * 短路去掉就是一次崩溃 —— 兜底一个比到处写 `spec?.` 干净。
     */
    const spec = kinds.find(k => k.id === pick) ?? kinds[0] ?? FALLBACK_KIND;

    const host = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const [draw, setDraw] = useState<Draw | null>(null);
    const [gesture, setGesture] = useState<Gesture | null>(null);
    const [hover, setHover] = useState<{at: Beats; value: number} | null>(null);
    /** 指针悬在哪个点上（原曲线里的下标），用来高亮和换光标。 */
    const [hoverIdx, setHoverIdx] = useState<number>(-1);
    /** 选中的一段。 */
    const [sel, setSel] = useState<Range | null>(null);
    /** 最后一次点下的位置：没有选段时粘贴贴在这儿。 */
    const [mark, setMark] = useState<Beats | null>(null);
    /** 剪贴板是模块变量，改了它按钮不会自己变，用这个数刷新。 */
    const [, setClipRev] = useState(0);
    /** 换档时选段作废 —— 它指的是另一条线上的东西。 */
    useEffect(() => {
        setSel(null);
    }, [spec.id]);
    /** 这条槽现在多高。拖上边那条把手改它，记在 localStorage 里。 */
    const [laneH, setLaneH] = useState(readHeight);
    /** 吸附档位在 SNAPS 里的下标。 */
    const [snapAt, setSnapAt] = useState(2);
    const snap = SNAPS[snapAt] ?? SNAPS[0];

    const curve = useMemo(
        () => (spec
            ? curves?.find(a => a.kind === spec.kind && (a.target ?? undefined) === spec.target)
            : undefined),
        [curves, spec]
    );

    /**
     * 哪几档上有东西，用来给下拉里的名字加个点。
     *
     * 键和 `LaneKind.id` 对不上没关系 —— 这里存的是"kind|target"，查的时候
     * 现拼一次，比让调用方保证 id 就是这个格式可靠。
     */
    const filled = useMemo(() => {
        const set = new Set<string>();
        for (const a of curves ?? []) {
            if (a.points.length) {
                set.add(`${a.kind}|${a.target ?? ''}`);
            }
        }
        return set;
    }, [curves]);

    /* ---------------- 坐标 ---------------- */

    const height = open ? laneH : 0;

    const yOf = useCallback((value: number): number => {
        const t = (value - spec.lo) / (spec.hi - spec.lo);
        return height - (t * height);
    }, [spec, height]);

    const valueAtY = useCallback((y: number): number => {
        const t = height > 0 ? 1 - (y / height) : 0;
        return clamp(spec.lo + (t * (spec.hi - spec.lo)), spec.lo, spec.hi);
    }, [spec, height]);

    /* ---------------- 画 ---------------- */

    /**
     * 拖动过程中要显示的曲线。
     *
     * 拖的时候不改乐谱 —— 每 move 一次就发一份新乐谱，整棵树会跟着重渲染，
     * 而且撤销栈里会堆出几百步。这里在本地把"老点扣掉扫过的那段 + 新画的点"
     * 拼出来，抬手才真的提交。
     */
    const shown = useMemo<AutomationPoint[]>(() => {
        const base = curve?.points ?? [];
        if (draw) {
            const kept = base.filter(p => p.at < draw.lo || p.at > draw.hi);
            return [...kept, ...draw.drawn].sort((a, b) => a.at - b.at);
        }
        if (gesture?.kind === 'point') {
            // 拖到别的点正上方就顶掉那个点，别留两个同拍的。
            const self = base[gesture.index];
            const moved = base
                .filter(p => p === self || p.at !== gesture.at)
                .map(p => (p === self ? {at: gesture.at, value: gesture.value} : p));
            return moved.sort((a, b) => a.at - b.at);
        }
        if (gesture?.kind === 'moveSel' && sel) {
            const lo = sel.lo + gesture.dAt;
            const hi = sel.hi + gesture.dAt;
            const picked = base
                .filter(p => p.at >= sel.lo && p.at <= sel.hi)
                .map(p => ({
                    at: p.at + gesture.dAt,
                    value: clamp(p.value + gesture.dValue, spec.lo, spec.hi)
                }));
            // 原位置和落点上的老点都让开，不然挪过去的那段会和底下的叠成毛刺。
            const kept = base.filter(p => (p.at < sel.lo || p.at > sel.hi) && (p.at < lo || p.at > hi));
            return [...kept, ...picked].sort((a, b) => a.at - b.at);
        }
        return base;
    }, [curve, draw, gesture, sel, spec]);

    /** 拖段的过程中选段跟着走，画出来才不会一段线跑出框外。 */
    const shownSel = useMemo<Range | null>(() => {
        if (gesture?.kind === 'select') {
            const lo = Math.min(gesture.from, gesture.to);
            const hi = Math.max(gesture.from, gesture.to);
            return lo < hi ? {lo, hi} : null;
        }
        if (gesture?.kind === 'moveSel' && sel) {
            return {lo: sel.lo + gesture.dAt, hi: sel.hi + gesture.dAt};
        }
        return sel;
    }, [gesture, sel]);

    const p: Palette = usePalette();

    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas || !open) {
            return;
        }
        const fit = fitCanvas(canvas);
        if (!fit) {
            return;
        }
        const {ctx} = fit;
        ctx.clearRect(0, 0, view.width, height);

        /*
         * 小节线。和上面那块画布同一个 `view`，所以逐像素对齐。
         *
         * 先画格子再画别的：这条槽在没有曲线的时候原本是一整块纯色，除了"压暗"
         * 那条硬边什么都没有 —— 看着像渲染坏了。有了格子它才是一条时间轴。
         */
        if (meter) {
            const from = Math.max(0, view.from);
            const first = beatsToBar(meter, from).bar;
            ctx.lineWidth = 1;
            for (let bar = first; bar < first + MAX_BARS; bar++) {
                const at = barToBeats(meter, bar);
                if (at > view.to) {
                    break;
                }
                const x = Math.round(xAtBeat(at, view)) + 0.5;
                if (x < 0 || x > view.width) {
                    continue;
                }
                ctx.strokeStyle = p.bar;
                ctx.beginPath();
                ctx.moveTo(x, 0);
                ctx.lineTo(x, height);
                ctx.stroke();
            }
        }

        // 底：静止值那条线（弯音是正中，别的在底边）。
        const rest = automationRest(spec.kind);
        ctx.strokeStyle = p.grid;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, Math.round(yOf(rest)) + 0.5);
        ctx.lineTo(view.width, Math.round(yOf(rest)) + 0.5);
        ctx.stroke();

        if (empty) {
            return;
        }

        /*
         * 有效范围之外压暗：那里画了也不会响（`flattenAutomation` 会裁掉）。
         *
         * **很淡**（0.14，原来是 0.5）加一条竖线标出边界。半透明压一半的做法在
         * 一个空槽里看起来就是"整块面板一半实心一半空"，那是最早那版被吐槽的
         * 样子 —— 它想说的只是"这边以后才有用"，不该抢走整块画布的注意力。
         */
        const x0 = xAtBeat(0, view);
        const x1 = xAtBeat(length, view);
        ctx.fillStyle = p.bg;
        ctx.globalAlpha = 0.14;
        if (x0 > 0) {
            ctx.fillRect(0, 0, x0, height);
        }
        if (x1 < view.width) {
            ctx.fillRect(x1, 0, view.width - x1, height);
        }
        ctx.globalAlpha = 1;
        if (x1 > 0 && x1 < view.width) {
            ctx.strokeStyle = p.lineStrong;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(x1) + 0.5, 0);
            ctx.lineTo(Math.round(x1) + 0.5, height);
            ctx.stroke();
        }

        // 选中的一段：一层淡淡的底，两边各一条竖线。
        if (shownSel) {
            const sx0 = xAtBeat(shownSel.lo, view);
            const sx1 = xAtBeat(shownSel.hi, view);
            ctx.fillStyle = p.accent;
            ctx.globalAlpha = 0.12;
            ctx.fillRect(sx0, 0, sx1 - sx0, height);
            ctx.globalAlpha = 0.6;
            ctx.strokeStyle = p.accent;
            ctx.lineWidth = 1;
            for (const sx of [sx0, sx1]) {
                ctx.beginPath();
                ctx.moveTo(Math.round(sx) + 0.5, 0);
                ctx.lineTo(Math.round(sx) + 0.5, height);
                ctx.stroke();
            }
            ctx.globalAlpha = 1;
        } else if (mark !== null) {
            // 粘贴会落在这儿：一条细虚线。
            const mx = Math.round(xAtBeat(mark, view)) + 0.5;
            ctx.strokeStyle = p.lineStrong;
            ctx.lineWidth = 1;
            ctx.setLineDash([3, 3]);
            ctx.beginPath();
            ctx.moveTo(mx, 0);
            ctx.lineTo(mx, height);
            ctx.stroke();
            ctx.setLineDash([]);
        }

        if (!shown.length) {
            return;
        }

        /*
         * 曲线本身：先填一块到静止线的面，再描一条线。
         *
         * 只描线的话，一条在正中附近小幅抖动的弯音看不出方向；填了面之后
         * "往上推"和"往下拉"一眼能分。
         */
        const path = new Path2D();
        const first = shown[0];
        path.moveTo(xAtBeat(first.at, view), yOf(first.value));
        for (const point of shown) {
            path.lineTo(xAtBeat(point.at, view), yOf(point.value));
        }

        const area = new Path2D(path);
        const last = shown[shown.length - 1];
        area.lineTo(xAtBeat(last.at, view), yOf(rest));
        area.lineTo(xAtBeat(first.at, view), yOf(rest));
        area.closePath();
        ctx.fillStyle = p.accent;
        ctx.globalAlpha = 0.18;
        ctx.fill(area);
        ctx.globalAlpha = 1;

        ctx.strokeStyle = p.accent;
        ctx.lineWidth = 1.5;
        ctx.lineJoin = 'round';
        ctx.stroke(path);

        /*
         * 点只在稀疏的时候画。
         *
         * 一段导进来的弯音有几百个点，全画成圆点就是一条毛毛虫，还看不出线在哪。
         * 屏幕上平均间距不到 6 像素就只留线。
         */
        if (shown.length < 2 || (view.width / shown.length) > 6) {
            ctx.fillStyle = p.accent;
            for (const point of shown) {
                ctx.beginPath();
                ctx.arc(xAtBeat(point.at, view), yOf(point.value), DOT_R, 0, Math.PI * 2);
                ctx.fill();
            }
        }

        // 悬停 / 正在拖的那个点画大一圈，让人知道按下去拖的是它而不是在画。
        const active = gesture?.kind === 'point'
            ? {at: gesture.at, value: gesture.value}
            : (hoverIdx >= 0 ? curve?.points[hoverIdx] : undefined);
        if (active) {
            ctx.fillStyle = p.bg;
            ctx.strokeStyle = p.accent;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(xAtBeat(active.at, view), yOf(active.value), DOT_R + 2, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        }
    }, [view, height, open, shown, shownSel, mark, gesture, hoverIdx, curve, spec, length, empty, meter, yOf, p]);

    /* ---------------- 吸附 ---------------- */

    /**
     * 把指针落点吸到格子上。
     *
     * 横向吸到选中的拍格，纵向吸到 `VALUE_STEPS` 等分，并且在静止值附近直接吸到
     * 静止值。按住 Alt 全部不吸 —— 徒手画一段颤音时不该跟格子较劲。
     */
    const snapPoint = useCallback((
        at: Beats, value: number, free: boolean
    ): {at: Beats; value: number} => {
        if (free) {
            return {at, value};
        }
        const span = spec.hi - spec.lo;
        const rest = automationRest(spec.kind);
        let v = value;
        if (span > 0) {
            if (Math.abs(v - rest) <= span * REST_GRAB) {
                v = rest;
            } else {
                const step = span / VALUE_STEPS;
                v = clamp(Math.round(v / step) * step, spec.lo, spec.hi);
            }
        }
        const a = snap.beats > 0 ? Math.round(at / snap.beats) * snap.beats : at;
        return {at: Math.max(0, a), value: v};
    }, [spec, snap]);

    /* ---------------- 手势 ---------------- */

    const pointAt = useCallback((e: React.PointerEvent): {at: Beats; value: number} | null => {
        const box = canvasRef.current?.getBoundingClientRect();
        if (!box) {
            return null;
        }
        return snapPoint(
            Math.max(0, beatAtX(e.clientX - box.left, view)),
            valueAtY(e.clientY - box.top),
            e.altKey
        );
    }, [view, valueAtY, snapPoint]);

    /** 指针按在哪个已有的点上；没有就是 -1。按屏幕距离算，跟缩放无关。 */
    const pointNear = useCallback((e: React.PointerEvent): number => {
        const box = canvasRef.current?.getBoundingClientRect();
        const points = curve?.points;
        if (!box || !points?.length) {
            return -1;
        }
        const x = e.clientX - box.left;
        const y = e.clientY - box.top;
        let best = -1;
        let bestD = GRAB_PX * GRAB_PX;
        for (let i = 0; i < points.length; i++) {
            const dx = xAtBeat(points[i].at, view) - x;
            const dy = yOf(points[i].value) - y;
            const d = (dx * dx) + (dy * dy);
            if (d <= bestD) {
                bestD = d;
                best = i;
            }
        }
        return best;
    }, [curve, view, yOf]);

    /** 提交一份新的点表，排好序。 */
    const commit = useCallback((points: AutomationPoint[]) => {
        onChange(spec, [...points].sort((a, b) => a.at - b.at));
    }, [onChange, spec]);

    const onDown = useCallback((e: React.PointerEvent) => {
        if (empty || e.button > 2) {
            return;
        }
        const hit = pointAt(e);
        if (!hit) {
            return;
        }
        e.preventDefault();
        (e.currentTarget as HTMLElement).focus();
        (e.target as HTMLElement).setPointerCapture(e.pointerId);
        const base = curve?.points ?? [];
        const near = pointNear(e);

        if (e.button === 2) {
            // 右键点在一个点上：只删这一个；别处按住拖是橡皮。
            setSel(null);
            if (near >= 0) {
                commit(base.filter((_, i) => i !== near));
                return;
            }
            setDraw({erase: true, from: hit, lo: hit.at, hi: hit.at, drawn: []});
            return;
        }
        if (e.ctrlKey || e.metaKey) {
            setSel(null);
            setGesture({kind: 'select', from: hit.at, to: hit.at});
            return;
        }
        if (sel && hit.at >= sel.lo && hit.at <= sel.hi) {
            setGesture({kind: 'moveSel', start: hit, dAt: 0, dValue: 0});
            return;
        }
        setSel(null);
        setMark(hit.at);
        if (near >= 0) {
            setGesture({kind: 'point', index: near, at: base[near].at, value: base[near].value});
            return;
        }
        setDraw({
            erase: false,
            from: hit,
            lo: hit.at,
            hi: hit.at,
            drawn: [{at: hit.at, value: hit.value}]
        });
    }, [empty, pointAt, pointNear, curve, sel, commit]);

    const onMove = useCallback((e: React.PointerEvent) => {
        const hit = pointAt(e);
        if (!hit) {
            return;
        }
        setHover(hit);
        if (!draw && !gesture) {
            setHoverIdx(pointNear(e));
        }
        setGesture(prev => {
            if (!prev) {
                return prev;
            }
            if (prev.kind === 'point') {
                return {...prev, at: hit.at, value: hit.value};
            }
            if (prev.kind === 'select') {
                return {...prev, to: hit.at};
            }
            // 横向挪的量也按格吸，段的起点才能落在拍上；纵向是抬高压低。
            return {...prev, dAt: hit.at - prev.start.at, dValue: hit.value - prev.start.value};
        });
        setDraw(prev => {
            if (!prev) {
                return prev;
            }
            const lo = Math.min(prev.lo, hit.at);
            const hi = Math.max(prev.hi, hit.at);
            if (prev.erase) {
                return {...prev, lo, hi};
            }
            if (e.shiftKey) {
                /*
                 * 直线：整段重算，而不是在徒手画出来的那串上接着画。
                 *
                 * 松开 Shift 再拖就回到徒手，画过的那条直线还在 —— 因为每一步都是
                 * 从按下那一点重算的，不是累加出来的。
                 */
                const a = prev.from;
                const span = hit.at - a.at;
                const steps = Math.max(1, Math.round(Math.abs(span) / DRAW_STEP));
                const line: AutomationPoint[] = [];
                for (let i = 0; i <= steps; i++) {
                    const t = i / steps;
                    line.push({
                        at: a.at + (span * t),
                        value: a.value + ((hit.value - a.value) * t)
                    });
                }
                line.sort((p, q) => p.at - q.at);
                return {...prev, lo, hi, drawn: line};
            }
            const drawn = prev.drawn.filter(p => Math.abs(p.at - hit.at) > DRAW_STEP);
            drawn.push({at: hit.at, value: hit.value});
            drawn.sort((a, b) => a.at - b.at);
            return {...prev, erase: false, lo, hi, drawn};
        });
    }, [pointAt, pointNear, draw, gesture]);

    const onUp = useCallback(() => {
        if (gesture) {
            const g = gesture;
            setGesture(null);
            if (g.kind === 'select') {
                setSel(shownSel);
                return;
            }
            if (g.kind === 'moveSel') {
                if (g.dAt !== 0 || g.dValue !== 0) {
                    commit(shown);
                    setSel(shownSel);
                }
                return;
            }
            commit(shown);
            return;
        }
        if (!draw) {
            return;
        }
        /*
         * 橡皮擦完剩一个点是没有意义的：一条只有一个点的曲线在 `automationAt`
         * 眼里就是一个恒定值，会一直压着整轨。`setRegionAutomation` 收到空数组
         * 会把这一档整个删掉。
         */
        const next = draw.erase && shown.length < 2 ? [] : shown;
        // 提交**不能**写在 `setDraw` 的更新函数里：那个函数是在 React 渲染
        // 期间跑的，在里面调外面的 setState 会触发"渲染一个组件时更新了另一个
        // 组件"的告警，而且更新时机没有保证。
        setDraw(null);
        onChange(spec, next);
    }, [draw, gesture, shown, shownSel, spec, onChange, commit]);

    const clear = useCallback(() => onChange(spec, []), [spec, onChange]);

    /* ---------------- 段：复制 / 剪切 / 粘贴 / 删除 ---------------- */

    const copySel = useCallback((): boolean => {
        if (!sel) {
            return false;
        }
        const points = (curve?.points ?? [])
            .filter(p => p.at >= sel.lo && p.at <= sel.hi)
            .map(p => ({at: p.at - sel.lo, value: p.value}));
        if (!points.length) {
            return false;
        }
        clipboard = {points, span: sel.hi - sel.lo};
        setClipRev(n => n + 1);
        return true;
    }, [sel, curve]);

    const deleteSel = useCallback(() => {
        if (!sel) {
            return;
        }
        commit((curve?.points ?? []).filter(p => p.at < sel.lo || p.at > sel.hi));
        setSel(null);
    }, [sel, curve, commit]);

    const cutSel = useCallback(() => {
        // 复制成功才删。
        if (copySel()) {
            deleteSel();
        }
    }, [copySel, deleteSel]);

    /**
     * 粘贴：有选段贴在段头，没有就贴在最后点下的位置，再没有就贴在开头。
     *
     * 落点上原来的点让开。贴完选段放到**贴进来的那段之后**：连着按 Ctrl+V 就一段
     * 接一段往后铺，锯齿、颤音这种重复的东西不用画第二遍。
     */
    const paste = useCallback(() => {
        if (!clipboard || empty) {
            return;
        }
        const at = sel ? sel.lo : (mark ?? 0);
        const clip = clipboard;
        const hi = at + clip.span;
        const kept = (curve?.points ?? []).filter(p => p.at < at || p.at > hi);
        const added = clip.points.map(p => ({at: at + p.at, value: clamp(p.value, spec.lo, spec.hi)}));
        commit([...kept, ...added]);
        setSel({lo: hi, hi: hi + clip.span});
        setMark(hi);
    }, [empty, sel, mark, curve, spec, commit]);

    const selectAll = useCallback(() => {
        const points = curve?.points ?? [];
        if (points.length) {
            setSel({lo: points[0].at, hi: points[points.length - 1].at});
        }
    }, [curve]);

    const onKeyDown = useCallback((e: React.KeyboardEvent) => {
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        let done = true;
        if (mod && key === 'c') {
            copySel();
        } else if (mod && key === 'x') {
            cutSel();
        } else if (mod && key === 'v') {
            paste();
        } else if (mod && key === 'a') {
            selectAll();
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
            deleteSel();
        } else if (e.key === 'Escape') {
            setSel(null);
            setMark(null);
        } else {
            done = false;
        }
        if (done) {
            // 卷帘自己也收 Ctrl+C / Delete：落在曲线槽里的按键不该同时把音符复制走。
            e.preventDefault();
            e.stopPropagation();
        }
    }, [copySel, cutSel, paste, selectAll, deleteSel]);

    /* ---------------- 拖高度 ---------------- */

    /**
     * 拖上边那条把手改这条槽的高度。
     *
     * 往上拖是变高（槽是贴在底边的），所以位移要取反。指针捕获在把手上，拖出槽外
     * 也不会断 —— 这条槽本来就矮，一拖就出界。
     */
    const onGripDown = useCallback((e: React.PointerEvent) => {
        e.preventDefault();
        const el = e.currentTarget as HTMLElement;
        el.setPointerCapture(e.pointerId);
        const y0 = e.clientY;
        const h0 = laneH;
        const move = (ev: PointerEvent): void => {
            setLaneH(clamp(h0 + (y0 - ev.clientY), LANE_MIN, LANE_MAX));
        };
        const up = (): void => {
            el.releasePointerCapture(e.pointerId);
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            el.removeEventListener('pointercancel', up);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
    }, [laneH]);

    /* 拖完才写，拖的过程中不去碰 localStorage。 */
    useEffect(() => {
        try {
            window.localStorage.setItem(HEIGHT_KEY, String(Math.round(laneH)));
        } catch {
            // 记不住而已，这一次还是能用。
        }
    }, [laneH]);

    /* 槽多高外面也要知道：编曲台靠它把右下角那排浮动按钮抬上去。 */
    useEffect(() => {
        onHeight?.(open ? BAR_HEIGHT + laneH : BAR_HEIGHT);
    }, [onHeight, open, laneH]);

    /* ---------------- 界面 ---------------- */

    const readout = hover
        ? spec.format(hover.value, curve)
        : (shown.length ? spec.format(automationAt({kind: spec.kind, points: shown}, 0), curve) : '—');

    return (
        <div className={`s2-auto${open ? '' : ' is-closed'}`} ref={host}>
            {open ? (
                <div
                    className="s2-auto-grip"
                    title={i18nT('拖动调整高度，双击复位')}
                    onPointerDown={onGripDown}
                    onDoubleClick={() => setLaneH(LANE_HEIGHT)}
                />
            ) : null}
            <div className="s2-auto-bar">
                <button
                    type="button"
                    className="s2-auto-toggle"
                    title={open ? i18nT('收起演奏曲线') : i18nT('展开演奏曲线')}
                    onClick={() => onOpen(!open)}
                >
                    {open ? '▾' : '▸'}
                </button>
                {title ? <span className="s2-auto-title">{title}</span> : null}
                <div className="s2-auto-kinds">
                    {kinds.map(k => (
                        <button
                            key={k.id}
                            type="button"
                            className={`s2-auto-kind${k.id === spec?.id ? ' is-on' : ''}`}
                            title={i18nT(k.label)}
                            onClick={() => {
                                setPick(k.id);
                                onOpen(true);
                            }}
                        >
                            {i18nT(k.label)}
                            {filled.has(`${k.kind}|${k.target ?? ''}`)
                                ? <i className="s2-auto-dot" /> : null}
                        </button>
                    ))}
                </div>
                {open ? (
                    <>
                        <button
                            type="button"
                            className={`s2-auto-snap${snap.beats ? ' is-on' : ''}`}
                            title={i18nT('吸附：绘制的点对齐到此拍格，纵向以 5% 为一档；\n按住 Alt 可临时关闭吸附')}
                            onClick={() => setSnapAt((snapAt + 1) % SNAPS.length)}
                        >
                            {i18nT('吸附 ')}{i18nT(snap.label)}
                        </button>
                        <span className="s2-auto-read">{readout}</span>
                        <button
                            type="button"
                            className="s2-auto-clear"
                            title={i18nT('复制选中的一段（Ctrl+C）。按住 Ctrl 拖动可选择一段')}
                            disabled={!sel}
                            onClick={copySel}
                        >
                            {i18nT('复制')}
                        </button>
                        <button
                            type="button"
                            className="s2-auto-clear"
                            title={i18nT('粘贴（Ctrl+V）：有选段时贴到段首，否则贴到最后点击的位置')}
                            disabled={!clipboard || Boolean(empty)}
                            onClick={paste}
                        >
                            {i18nT('粘贴')}
                        </button>
                        <button
                            type="button"
                            className="s2-auto-clear"
                            title={i18nT('删掉选中的一段（Delete）')}
                            disabled={!sel}
                            onClick={deleteSel}
                        >
                            {i18nT('删除')}
                        </button>
                        <button
                            type="button"
                            className="s2-auto-clear"
                            title={i18nT('清除此条曲线')}
                            disabled={!shown.length}
                            onClick={clear}
                        >
                            {i18nT('清空')}
                        </button>
                    </>
                ) : null}
            </div>
            {open ? (
                <div
                    className={`s2-auto-grid${hoverIdx >= 0 || gesture?.kind === 'point' ? ' is-on-point' : ''}${
                        sel && hover && !gesture && hover.at >= sel.lo && hover.at <= sel.hi ? ' is-on-sel' : ''}`}
                    style={{height: laneH}}
                    tabIndex={0}
                    onPointerDown={onDown}
                    onPointerMove={onMove}
                    onPointerUp={onUp}
                    onPointerCancel={onUp}
                    onPointerLeave={() => {
                        setHover(null);
                        setHoverIdx(-1);
                    }}
                    onKeyDown={onKeyDown}
                    onContextMenu={e => e.preventDefault()}
                >
                    <canvas className="s2-canvas" ref={canvasRef} />
                    {/*
                      * 空槽要说清楚它能干什么。
                      *
                      * 这块地方本来一个入口都没有：没有曲线时它是一片纯色，用户
                      * 不会想到"按住拖就能画"。写在画布上而不是塞 tooltip ——
                      * tooltip 要先猜到该往哪儿悬停。
                      */}
                    {empty || !shown.length ? (
                        <div className="s2-auto-blank">
                            {empty ?? i18nT('拖动 = 绘制曲线　Shift 拖动 = 直线　单击 = 添加点　Ctrl 拖动 = 选择一段　右键 = 擦除')}
                        </div>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
};

export default AutomationLane;
