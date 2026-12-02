/*
 * 编曲台（ARRANGE-SPEC §2.1）—— 这一版的主视图。
 *
 * "轨道 × 片段"：一轨一行 56px，左边是轨道头（名字、GM 乐器、M/S），右边是一块块
 * 片段。**片段是编曲的基本单位**，双击才进片段编辑器改里面的音符 —— 参照物是
 * Medly / Ableton 那类软件，不是"一条从头到尾的音符流"。
 *
 * 这个文件只管**手势和版式**：画什么、点中了谁，全部走 `render/arrange.ts` 的
 * `drawArrange` / `regionAt` / `beatAtX`。UI 自己再算一遍坐标换算的话，两份换算
 * 迟早走散，表现是"点不中片段"这种最难查的 bug（卷帘那边同一条纪律）。
 *
 * 片段级的编辑一律走 `model/score.ts` 的纯函数（`addRegion` / `moveRegions` /
 * `resizeRegion` / `splitRegion` / …）。那边的函数**按片段 id 找东西，不收
 * trackId** —— 片段可以跨轨拖，UI 手上存的 trackId 随时可能已经过期。这里也就
 * 跟着只存 id。一次手势只发**一次** `onScore`，所以拖二十块片段是一步撤销，
 * 不是二十步（ARRANGE-SPEC §3.4 那条对片段同样成立）。
 *
 * 性能（这个项目在这上面栽过三次）：
 *   - 三层画布：网格 + 轨道底色一层、片段块一层、播放头/框选框一层。播放头动
 *     的时候前两层一笔都不重画。
 *   - 前两层 `fitCanvas(canvas, 1)` —— 它们是大面积填充，代价正比于设备像素数，
 *     用户那块 2560×1440 缩放 150% 的屏上真实 dpr 是 2.25 倍的填充量。最上面
 *     那层是细线，用真实 dpr。
 *   - 拖动期间**不写乐谱**，只算一份预览 Score 喂给画布；松手才提交。
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {
    MIN_REGION_LENGTH, addRegion, addTrack, duplicateRegion, duplicateTrack, moveRegions,
    addAudioRegion, hasPatch, instrumentOf, newId, pasteTrack, regionRepeat, removeRegions, removeTrack,
    resizeRegion,
    setRegionAudio, setRegionColour, setRegionInstrument,
    addMarker, markerSpan, markersOf, removeMarker, scoreLength, setRegionName, setRegionRepeat,
    setTrackAutomation, splitRegion, updateMarker, updateTrack
} from '../model/score';
import {barToBeats, beatsPerBar, beatsToBar, meterAt, beatSpanToSeconds, tempoSegments} from '../model/time';
import {
    ROW_HEIGHT, beatAtX, drawArrange, drawArrangeOverlay, drawArrangeRuler,
    regionAt, regionSpan, regionsInRect, rowAtY, xAtBeat
} from '../render/arrange';
import {fitCanvas, trackColour, usePalette} from '../render/palette';
import {dragsOn, registerSurface, reportDrag, surfaceMoved} from '@/collab/surfaces';
import {useLiveCollab} from '@/collab/useLive';
import {cachedThumb, thumbPeaks} from '../render/thumb';
import {audioBufferOf} from '../audio/graph';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {toast} from '@/ui/toast';
import {Btn, Empty, Group, HScroll, Sep, noBrowserMenu} from './bits';
import {Icon, type IconName} from './icons';
import {createGlide, following, followSpan, pageSpan} from './follow';
import AudioBrowser, {DRAG_AUDIO} from './AudioBrowser';
import AudioClipPanel from './AudioClipPanel';
import Mixer from './Mixer';
import AutomationLane, {mixKinds} from './AutomationLane';
import {keepSize, observeSize} from './measure';
import {
    InstrumentPicker, instrumentBankName, instrumentIcon, instrumentName, missingVariant
} from './TrackList';
import './css/arrange.css';

import type {ArrangeOpts} from '../render/arrange';
import type {Transport} from '../audio/transport';
import type {Beats, Instrument, Region, Score, TimeViewport, Track} from '../model/types';
import {t as i18nT} from '@/i18n';

export interface ArrangeViewProps {
    /**
     * 从桌面拖了音频文件进来。
     *
     * 由外壳负责"把文件加进工程再放到轨道上"—— 那要认 VM，编曲台不认识它。
     */
    onDropAudio?: (files: File[], trackId: string, at: number) => void;
    /**
     * 能放到轨道上的音频，从工程的声音列表来。
     *
     * 由外壳算好递进来（`soundId` + 名字 + 秒数），**编曲台不认识 VM** ——
     * 它只知道"有这么几段音频可以放"。空数组或者不给就是菜单里那一条置灰。
     */
    audioChoices?: {soundId: string; name: string; seconds: number}[];

    score: Score;
    /** 一切改动从这里出去。一次手势只发一次。 */
    onScore: (score: Score) => void;
    /** 协作：这条声音在协作里的条目 id；给了才显示协作者的指针和实时拖动。 */
    collabKey?: string | null;
    /** 当前轨道：那一行底色亮一档，粘贴也落在它上面。 */
    selectedTrackId: string | null;
    onSelectTrack: (trackId: string) => void;
    /** 播放头，拍。没在放的时候用这个值。 */
    playhead: Beats;
    onSeek: (beat: Beats) => void;
    /** 双击片段 —— 外壳据此切到片段编辑器。 */
    onOpenRegion: (trackId: string, regionId: string) => void;
    /** 在放的时候按帧取实时位置；不给就一直用 `playhead`。 */
    transport?: Transport | null;
    /** 量化格，拍。0 或不给 = 横向吸附到小节。 */
    grid?: Beats;
    /** [编辑音色]：由外壳切到音色形态。轨道头上右键走这条。 */
    onEditInstrument?: (trackId: string) => void;
    /**
     * 底部被编曲台自己的东西占掉了多高（像素）。
     *
     * 外壳右下角那排浮动按钮（存回、导出）据此往上挪 —— 不然混音曲线槽一展开，
     * 它们就正好压在槽的右半边上，那块地方既画不了曲线、按钮自己也贴着一条
     * 深色条带，两头都难看。
     *
     * 由编曲台报而不是外壳猜：只有它知道槽展开了没有、有多高。
     */
    onBottomInset?: (px: number) => void;
    /** 打开乐器工坊。递给乐器选择器 —— 入口在那儿，因为那是"想要一件乐器"的时刻。 */
    onMakeInstrument?: () => void;
    /** 用乐器库里的一件：先把采样落进作品，再返回能塞进轨道的那份。 */
    resolveLibrary?: (id: string) => Promise<Instrument | null>;
}

/* ======================================================================
 * 参数
 * ==================================================================== */

/** 视口最短/最长多少拍。和卷帘同一对数，两边缩放到头的手感才一致。 */
const SPAN_MIN = 1;
const SPAN_MAX = 512;

/** 打开时先看前几小节。 */
const DEFAULT_BARS = 8;

/**
 * 混音曲线槽收起时占多高。
 *
 * 展开后的高度是拖出来的，由槽自己报上来（`onHeight`）—— 所以这里只剩收起时
 * 那一条标题栏的高度，当作还没收到回报之前的起始值。
 */
const LANE_BAR_PX = 28;

/** 纵向滚动条滑块的最小高度。再短就抓不住了 —— 六十轨的工程按比例只有几像素。 */
const VBAR_MIN_PX = 28;

/** 重复最多拉到几遍。再多就是手滑，不是意图。 */
const REPEAT_MAX = 512;

/** 指针走过这么多像素才算"在拖"，之前都算点击。 */
const DRAG_SLOP_PX = 3;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** 拖进来的是文件，不是编曲台内部那些拖动。 */
const isFileDrag = (e: React.DragEvent): boolean =>
    [...(e.dataTransfer?.types ?? [])].includes('Files');

/** 从素材浮窗里拖出来的一段已有音频。 */
const isAudioDrag = (e: React.DragEvent): boolean =>
    [...(e.dataTransfer?.types ?? [])].includes(DRAG_AUDIO);

const EMPTY: ReadonlySet<string> = new Set<string>();

/* ======================================================================
 * 手势状态
 * ==================================================================== */

interface MoveDrag {
    kind: 'move';
    /** 一起动的那些片段。只存 id：跨轨拖之后 trackId 就过期了。 */
    ids: string[];
    /** 抓住的那一块原来在第几拍。吸附以它为准 —— 多选时按抓住的那块对齐。 */
    anchorAt: Beats;
    fromBeat: Beats;
    fromRow: number;
    dBeats: Beats;
    dRow: number;
    moved: boolean;
    /** 按住 Alt 拖 = 留下原件、拖出一份副本。卷帘里的音符早就是这个手势。 */
    copy: boolean;
}

interface SizeDrag {
    /** `'resize'` 改长度，`'repeat'` 改重复次数（Alt + 拖右边缘）。 */
    kind: 'resize' | 'repeat';
    regionId: string;
    at: Beats;
    length: Beats;
    fromBeat: Beats;
    /** resize 时是新的长度，repeat 时是新的遍数。 */
    value: number;
}

interface Marquee {
    kind: 'marquee';
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    add: boolean;
}

type Drag = MoveDrag | SizeDrag | Marquee | null;

/** 剪贴板里的一块：相对第一块的行偏移和拍偏移，粘贴时按这两个数摆开。 */
interface Clipped {
    rowOffset: number;
    offset: Beats;
    region: Region;
}

/**
 * 「复制轨道」拷下来的那一条。
 *
 * 放在模块上而不是组件里：换一个声音编曲台会整个重挂，放在组件里的话"从这首
 * 曲子拷一条轨到那首"就做不到。乐谱是不可变的，存引用就是那一刻的快照。
 */
let trackClip: Track | null = null;

/** 片段在乐谱里的位置。查一次建一张表，键盘和菜单都用它。 */
interface Placed {
    track: Track;
    row: number;
    region: Region;
}

/* ======================================================================
 * 预览
 * ==================================================================== */

const byAt = (a: Region, b: Region): number => a.at - b.at;

/**
 * 把正在进行的拖动画出来，但**不动乐谱**。
 *
 * 拖动期间提交乐谱会让撤销栈里堆满中间状态，而且每一帧都要重建整棵 Score；
 * 这里只造一份给画布看的副本，松手时才调 `model/score.ts` 提交一次。
 *
 * 没动过的轨道和片段**保持原对象** —— `render/arrange.ts` 的缩略图缓存挂在
 * `region.notes` 这个数组上，换了对象就等于每帧重算缩略图。
 */
const previewScore = (score: Score, drag: Drag, index: Map<string, Placed>): Score => {
    if (!drag || drag.kind === 'marquee') {
        return score;
    }
    if (drag.kind === 'move') {
        if (!drag.moved || (drag.dBeats === 0 && drag.dRow === 0)) {
            return score;
        }
        const moving = new Set(drag.ids);
        const tracks = score.tracks.map(t => (
            t.regions.some(r => moving.has(r.id))
                ? {...t, regions: t.regions.filter(r => !moving.has(r.id))}
                : t
        ));
        for (const id of drag.ids) {
            const at = index.get(id);
            if (!at) {
                continue;
            }
            const to = clamp(at.row + drag.dRow, 0, score.tracks.length - 1);
            const moved = {...at.region, at: Math.max(0, at.region.at + drag.dBeats)};
            tracks[to] = {...tracks[to], regions: [...tracks[to].regions, moved].sort(byAt)};
        }
        return {...score, tracks};
    }
    const hit = index.get(drag.regionId);
    if (!hit) {
        return score;
    }
    const next: Region = drag.kind === 'resize'
        ? {...hit.region, length: drag.value}
        : {...hit.region, repeat: drag.value};
    const tracks = score.tracks.map(t => (
        t.id === hit.track.id
            ? {...t, regions: t.regions.map(r => (r.id === next.id ? next : r))}
            : t
    ));
    return {...score, tracks};
};


/* ======================================================================
 * 右键菜单
 * ==================================================================== */

interface MenuState {
    regionId: string;
    x: number;
    y: number;
}

const MarkerRenameDialog: React.FC<{
    value: string;
    onCancel: () => void;
    onSubmit: (value: string) => void;
}> = ({value, onCancel, onSubmit}) => {
    const [name, setName] = useState(value);
    const submit = (): void => onSubmit(name);
    return (
        <div className="s2-arr-dialog-backdrop" onMouseDown={onCancel}>
            <div
                className="s2-arr-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="s2-arr-marker-dialog-title"
                onMouseDown={e => e.stopPropagation()}
            >
                <div id="s2-arr-marker-dialog-title" className="s2-arr-dialog-title">
                    {i18nT('标记名字')}
                </div>
                <input
                    className="s2-input s2-arr-dialog-input"
                    autoFocus
                    value={name}
                    aria-label={i18nT('标记名字')}
                    onChange={e => setName(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            e.stopPropagation();
                            submit();
                        } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            onCancel();
                        }
                    }}
                />
                <div className="s2-arr-dialog-actions">
                    <Btn size="sm" onClick={onCancel}>{i18nT('取消')}</Btn>
                    <Btn size="sm" variant="primary" onClick={submit}>{i18nT('确定')}</Btn>
                </div>
            </div>
        </div>
    );
};

/**
 * 片段的右键菜单：复制 / 分割 / 改名 / 换音色 / 改颜色 / 删除。
 *
 * 固定定位挂在指针上，不塞进那一行里 —— 编曲台横竖两个方向都会滚，跟着滚出去
 * 就成了半截。改名直接在菜单里给一个输入框，不弹 `window.prompt`：那玩意会卡住
 * 整个页面，而且长得跟这套界面完全不搭。
 */
const RegionMenu: React.FC<{
    at: MenuState;
    name: string;
    colours: string[];
    canSplit: boolean;
    /**
     * 这一段现在用的音色名，以及它是不是片段自己指定的。
     *
     * 放音频的片段给 null —— 音频没有"用什么音色演奏"这回事，那两条菜单项
     * 对它一点意义都没有。
     */
    instrument: {name: string; own: boolean} | null;
    onClose: () => void;
    onDuplicate: () => void;
    onSplit: () => void;
    onRename: (name: string) => void;
    onColour: (colour: number) => void;
    onInstrument: () => void;
    onFollowTrack: () => void;
    /** 这一块是音频片段：开裁剪/淡入淡出面板。不是就不给。 */
    onAudio?: () => void;
    onDelete: () => void;
}> = ({
    at, name, colours, canSplit, instrument, onClose, onDuplicate, onSplit, onRename,
    onColour, onInstrument, onFollowTrack, onAudio, onDelete
}) => {
    const ref = useRef<HTMLDivElement>(null);
    const [renaming, setRenaming] = useState(false);

    useEffect(() => {
        const away = (e: MouseEvent): void => {
            if (!ref.current?.contains(e.target as Node)) {
                onClose();
            }
        };
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        // 捕获阶段：不然点在画布上会先在那里起一次手势再关菜单。
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', key);
        return () => {
            window.removeEventListener('pointerdown', away, true);
            window.removeEventListener('keydown', key);
        };
    }, [onClose]);

    return (
        <div className="s2-arr-menu" ref={ref} style={{left: at.x, top: at.y}}>
            {renaming ? (
                <input
                    className="s2-input s2-arr-menu-input"
                    autoFocus
                    defaultValue={name}
                    aria-label={i18nT('片段名')}
                    onPointerDown={e => e.stopPropagation()}
                    onBlur={e => {
                        onRename(e.target.value.trim());
                        onClose();
                    }}
                    onKeyDown={e => {
                        // 编曲台吃 Delete 和方向键，别让它们穿过去动了片段。
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                            (e.target as HTMLInputElement).blur();
                        }
                        if (e.key === 'Escape') {
                            setRenaming(false);
                            onClose();
                        }
                    }}
                />
            ) : (
                <>
                    <Btn
                        icon="copy" size="sm" className="s2-arr-menu-item"
                        onClick={() => {
                            onDuplicate();
                            onClose();
                        }}
                    >
                        {i18nT('创建副本')}
                    </Btn>
                    <Btn
                        icon="cut" size="sm" className="s2-arr-menu-item"
                        disabled={!canSplit}
                        title={canSplit ? i18nT('在播放头处分割为两段') : i18nT('播放头不在这个片段里')}
                        onClick={() => {
                            onSplit();
                            onClose();
                        }}
                    >
                        {i18nT('在播放头处分割')}
                    </Btn>
                    <Btn
                        icon="pencil" size="sm" className="s2-arr-menu-item"
                        onClick={() => setRenaming(true)}
                    >
                        {i18nT('改名')}
                    </Btn>
                    {/*
                      * 这一段的音色。
                      *
                      * 片段可以不跟轨道走（`Region.instrument`）—— MIDI 曲中换
                      * 乐器就是这么落进来的，手动也用得上："副歌这四小节换成
                      * 弦乐"不必为它单开一条轨。
                      *
                      * 按钮上写着**现在实际响的是什么**，而不是"换音色"三个字：
                      * 用户点开右键菜单多半是想确认这一段是什么，而不是先改。
                      */}
                    {onAudio ? (
                        <Btn
                            icon="wave" size="sm" className="s2-arr-menu-item"
                            onClick={() => {
                                onAudio();
                                onClose();
                            }}
                        >
                            {i18nT('裁剪 / 淡入淡出…')}
                        </Btn>
                    ) : null}
                    {instrument ? (
                        <Btn
                            icon="piano" size="sm" className="s2-arr-menu-item"
                            title={instrument.own
                                ? i18nT('这一段单独指定了音色')
                                : i18nT('沿用轨道音色')}
                            onClick={() => {
                                onInstrument();
                                onClose();
                            }}
                        >
                            {i18nT('音色：{name}', {name: instrument.name})}
                        </Btn>
                    ) : null}
                    {instrument?.own ? (
                        <Btn
                            icon="back" size="sm" className="s2-arr-menu-item"
                            onClick={() => {
                                onFollowTrack();
                                onClose();
                            }}
                        >
                            {i18nT('改回跟着轨道')}
                        </Btn>
                    ) : null}
                    <div className="s2-arr-swatches">
                        {colours.map((colour, i) => (
                            <Btn
                                key={colour}
                                size="sm"
                                className="s2-arr-swatch"
                                style={{background: colour}}
                                title={i18nT('颜色 {p}', {p: i + 1})}
                                onClick={() => {
                                    onColour(i);
                                    onClose();
                                }}
                            />
                        ))}
                    </div>
                    <Btn
                        icon="trash" size="sm" variant="danger" className="s2-arr-menu-item"
                        onClick={() => {
                            onDelete();
                            onClose();
                        }}
                    >
                        {i18nT('删除片段')}
                    </Btn>
                </>
            )}
        </div>
    );
};

/* ======================================================================
 * 编曲台
 * ==================================================================== */

/**
 * 编曲台。
 *
 * 受控：乐谱、当前轨道、播放头都由外面拿着，这里只发改动。片段的选区是本地
 * 状态 —— 它只在这一个视图里有意义，进片段编辑器之后那边选的是音符。
 */
const ArrangeView: React.FC<ArrangeViewProps> = ({
    score, onScore, collabKey, selectedTrackId, onSelectTrack, playhead: idleHead, onSeek,
    onOpenRegion, transport, grid = 0, onEditInstrument, audioChoices, onDropAudio,
    onBottomInset,
    onMakeInstrument,
    resolveLibrary
}) => {
    /**
     * 播放头在第几拍。
     *
     * **ref 不是 state**：它每帧都变，进 state 就是每帧重渲染整个编曲台。
     * 画布那边直接读它（`paint`），而右键菜单、快捷键、粘贴落点这些是**用户
     * 动作发生时**才读一次 —— 它们本来就不需要每帧一个新值。
     */
    const headRef = useRef(idleHead);
    if (!transport?.state.playing) {
        headRef.current = idleHead;
    }
    /** 事件里读位置一律走它。留一个短名字，免得几十处都写 `headRef.current`。 */
    const playhead = headRef.current;
    const root = useRef<HTMLDivElement>(null);
    const host = useRef<HTMLDivElement>(null);
    const gridRef = useRef<HTMLCanvasElement>(null);
    const blockRef = useRef<HTMLCanvasElement>(null);
    const overRef = useRef<HTMLCanvasElement>(null);
    const rulerRef = useRef<HTMLCanvasElement>(null);
    /* 播放头那根线和标尺上的小三角。DOM 元素，用 transform 挪，见 placeHead。 */
    const headLineRef = useRef<HTMLDivElement>(null);
    const headMarkRef = useRef<HTMLDivElement>(null);
    /** 上一次写进 DOM 的像素位置；看不见时是 NaN。 */
    const placed = useRef<number>(NaN);
    const clipboard = useRef<{entries: Clipped[]; at: Beats; row: number}>({
        entries: [], at: 0, row: 0
    });

    const [size, setSize] = useState({w: 0, h: 0});
    const [span, setSpan] = useState({from: 0, to: 16});
    /* 跟随要在 rAF 回调里读当前的可见范围，那个回调不跟着 span 重建。 */
    const spanRef = useRef(span);
    spanRef.current = span;
    /* 翻页滑过去而不是跳过去（follow.ts 的 createGlide）；跟随和浮条上的前后翻页共用一份。 */
    const glide = useMemo(() => createGlide(setSpan, () => spanRef.current), []);
    useEffect(() => glide.cancel, [glide]);
    const [scrollY, setScrollY] = useState(0);
    const [selected, setSelected] = useState<ReadonlySet<string>>(EMPTY);
    const [drag, setDrag] = useState<Drag>(null);
    const [menu, setMenu] = useState<MenuState | null>(null);
    /** 正在给哪个片段挑音色。位置跟着右键菜单原来的位置走。 */
    const [regionPicker, setRegionPicker] = useState<MenuState | null>(null);
    /** 拖着文件悬在第几轨上。画一圈高亮，告诉用户会落在哪。 */
    const [dropRow, setDropRow] = useState<number | null>(null);
    /**
     * 上一张右键菜单开在视口的哪个位置。
     *
     * 二级菜单（挑音频那个）要贴着它开。用 ref 不用 state：它只在开菜单那一刻
     * 被读一次，进 state 会让整个编曲台多渲染一遍。
     */
    const menuAt = useRef({x: 0, y: 0});
    /**
     * 鼠标此刻在画布上的哪儿，离开画布是 null。
     *
     * 粘贴要用它 —— 见 `pasteTarget`。用 ref 不用 state，理由和 `hover` 一样：
     * 这是每次鼠标移动都会写的东西，进 state 就是每次移动重渲染整个编曲台。
     */
    const pointer = useRef<{x: number; y: number} | null>(null);
    /** 素材浮窗开着没有。 */
    const [browsing, setBrowsing] = useState(false);
    /** 混音台抽屉开着没有。 */
    const [mixing, setMixing] = useState(false);
    /** 底下那条混音曲线槽展开着没有。 */
    const [autoOpen, setAutoOpen] = useState(false);
    /*
     * 槽占了多高，报给外壳，让它把右下角那排浮动按钮抬上去。
     *
     * 这个数由槽自己报（`AutomationLane` 的 onHeight）：它的高度是用户拖出来的，
     * 外面再照常量算一遍就会对不上 —— 拖高之后按钮会被压在槽底下。
     */
    const [laneH, setLaneH] = useState(LANE_BAR_PX);
    useEffect(() => {
        onBottomInset?.(laneH);
        return () => onBottomInset?.(0);
    }, [laneH, onBottomInset]);
    /** 正在编哪一块音频片段。位置是视口坐标（面板是固定定位的）。 */
    const [clipPanel, setClipPanel] = useState<MenuState | null>(null);
    /*
     * 片段的菜单（`menu`）是自己画的一张卡：它带改名输入框和一排配色，那是
     * 通用菜单装不下的。轨道头和空白处用的是全站共用的那个（`ctx`），
     * 两者不重叠：右键落在片段上开前者，落在别处开后者。
     */
    const [ctx, setCtx] = useState<ContextMenuState | null>(null);
    const [markerRename, setMarkerRename] = useState<{id: string; name: string} | null>(null);
    /** 正在就地改名的轨道 id。和声音库那边的文件夹改名是同一种手势。 */
    const [renaming, setRenaming] = useState<string | null>(null);
    const [picker, setPicker] = useState<{trackId: string; x: number; y: number} | null>(null);

    const pal = usePalette();
    const tracks = score.tracks;
    const contentH = tracks.length * ROW_HEIGHT;

    const view = useMemo<TimeViewport>(() => ({
        from: span.from,
        to: span.to,
        width: size.w,
        dpr: window.devicePixelRatio || 1
    }), [span, size.w]);

    /* 片段 id 全局唯一，但"它在第几轨"还是要查 —— 建一张表，别每次线性找。 */
    const index = useMemo(() => {
        const map = new Map<string, Placed>();
        tracks.forEach((track, row) => {
            for (const region of track.regions) {
                map.set(region.id, {track, row, region});
            }
        });
        return map;
    }, [tracks]);

    /*
     * 协作：别人的指针画在编曲台上，别人拖着的片段按他的拖动实时挪（和钢琴卷帘一样，
     * 发的是手势本身，这边拿同一个 previewScore 画）。画面坐标是"拍 / 第几轨（小数）"。
     */
    const surfaceKey = collabKey ? `arrange:${collabKey}` : null;
    const liveRev = useLiveCollab(surfaceKey);
    const geo = useRef({view, scrollY});
    geo.current = {view, scrollY};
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
                const g = geo.current;
                return {x: beatAtX(cx - box.left, g.view), y: (cy - box.top + g.scrollY) / ROW_HEIGHT};
            },
            toClient: p => {
                const box = el.getBoundingClientRect();
                const g = geo.current;
                return {x: box.left + xAtBeat(p.x, g.view), y: box.top + p.y * ROW_HEIGHT - g.scrollY};
            },
            // 跟随：横向那一段拍、纵向滚动原样同步
            getViewState: () => ({span: spanRef.current, scrollY: geo.current.scrollY}),
            setViewState: state => {
                const s = state as {span?: {from: number; to: number}; scrollY?: number} | null;
                if (s?.span && (s.span.from !== spanRef.current.from || s.span.to !== spanRef.current.to)) {
                    setSpan(s.span);
                }
                if (typeof s?.scrollY === 'number' && s.scrollY !== geo.current.scrollY) {
                    setScrollY(s.scrollY);
                }
            }
        });
    }, [surfaceKey]);
    useEffect(() => {
        surfaceMoved();
    }, [view, scrollY]);
    useEffect(() => {
        if (surfaceKey) {
            const live = drag && drag.kind !== 'marquee' ? drag : null;
            reportDrag(live ? {key: surfaceKey, kind: 'regions', data: live} : null);
        }
    }, [drag, surfaceKey]);
    useEffect(() => () => reportDrag(null), []);

    /* 拖动期间画的是预览，不是乐谱。 */
    const drawnScore = useMemo(() => {
        let out = previewScore(score, drag, index);
        if (surfaceKey) {
            for (const {data} of dragsOn<Drag>(surfaceKey, 'regions')) {
                out = previewScore(out, data, index);
            }
        }
        return out;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [score, drag, index, surfaceKey, liveRev]);

    /*
     * 片段块上写什么音色。
     *
     * 渲染器是纯画布代码，认不了 GM 表和音色库里的变体名，所以由这里算好递进去。
     * 走 `index`（片段 id → {轨道, 片段}）而不是遍历乐谱：一屏几百个块，每块
     * 现找一遍是 O(n²)。
     */
    const instrumentLabel = useCallback((region: Region): string => {
        // 放音频的片段没有"用什么音色演奏"这回事，块上只写它自己的名字。
        if (region.audio) {
            return '';
        }
        const hit = index.get(region.id);
        return hit ? instrumentName(instrumentOf(hit.track, region)) : '';
    }, [index]);

    /**
     * 音频片段的波形峰值。
     *
     * 走 `cachedThumb` 缓存：一屏几十个块、缩放一次全部重画，每次重算峰值要
     * 扫几百万个采样。键带上宽度 —— 换个缩放就是另一份数据。
     */
    const audioPeaks = useCallback((region: Region, columns: number) => {
        const spec = region.audio;
        if (!spec) {
            return null;
        }
        /*
         * 算多少列。
         *
         * 封顶是为了不白算：一块几千像素宽的片段，每一列都去扫一遍采样是几百万
         * 次比较，而人眼在那个密度上分不出两千列和五千列。画的时候按比例取样
         * 铺满整块（见 `drawWave`），所以封顶不会让后半截变平。
         *
         * 也不按块宽当键：缩放一次就换一份缓存，一段长音频会攒出几十份。
         * 固定档位（512 / 2048）让缩放来回切时能命中同一份。
         */
        const width = Math.round(columns) > 900 ? 2048 : 512;
        const thumb = cachedThumb(`${spec.soundId}:${width}`, () => {
            const buffer = audioBufferOf(spec.soundId);
            return buffer ? thumbPeaks(buffer, width) : null;
        });
        if (!thumb) {
            return null;
        }
        /* thumbPeaks 给的是每列的上下包络，块上只要一个绝对幅度。 */
        const out = new Float32Array(thumb.max.length);
        const scale = thumb.peak > 0 ? 1 / thumb.peak : 1;
        for (let i = 0; i < out.length; i++) {
            out[i] = Math.max(Math.abs(thumb.max[i]), Math.abs(thumb.min[i])) * scale;
        }
        return out;
    }, []);

    /**
     * 音频片段的淡入淡出，折算成占片段的比例。
     *
     * 片段的秒数要过变速表算，所以在这里算好再递给渲染器 —— 那边只画画。
     */
    const audioFade = useCallback((region: Region) => {
        const spec = region.audio;
        if (!spec) {
            return null;
        }
        const span = beatSpanToSeconds(tempoSegments(score), region.at, region.length);
        if (span <= 0) {
            return null;
        }
        // 和播放那边同一条规矩：各自最多占一半，否则两条斜坡会交叉。
        const half = span / 2;
        const fin = Math.min(Math.max(spec.fadeIn ?? 0, 0), half);
        const fout = Math.min(Math.max(spec.fadeOut ?? 0, 0), half);
        const gain = Math.max(0, Math.min(1, spec.gain ?? 1));
        if (!fin && !fout && gain === 1) {
            return null;
        }
        return {inAt: fin / span, outAt: 1 - (fout / span), gain};
    }, [score]);

    /** 这个片段点名要的变体当前库里没有 —— 圆点画成警示色。 */
    const instrumentFallback = useCallback((region: Region): boolean => {
        if (region.audio) {
            return false;
        }
        const hit = index.get(region.id);
        return !!hit && missingVariant(instrumentOf(hit.track, region)) !== null;
    }, [index]);

    const base = useMemo<Omit<ArrangeOpts, 'score' | 'selected' | 'layer'>>(() => ({
        view,
        palette: pal,
        height: size.h,
        scrollY,
        rowHeight: ROW_HEIGHT,
        selectedTrackId,
        instrumentLabel,
        instrumentFallback,
        audioPeaks,
        audioFade
    }), [view, pal, size.h, scrollY, selectedTrackId, instrumentLabel, instrumentFallback,
        audioPeaks, audioFade]);

    /* 命中测试永远按**真实**乐谱算，不按预览 —— 预览是给眼睛看的。 */
    const hitOpts = useMemo<ArrangeOpts>(
        () => ({...base, score, selected: EMPTY}),
        [base, score]
    );

    const gridOpts = useMemo<ArrangeOpts>(
        () => ({...base, score, selected: EMPTY, layer: 'grid'}),
        [base, score]
    );

    /**
     * 框选拖到一半时画成"已选中"的那些片段，和钢琴卷帘一个规矩：只是画给人看的，
     * 真正的选区松手才写（`onUp`）。框住的没变就返回同一个 Set，片段层不跟着指针
     * 每动一下重画一遍。
     */
    const marqueeShown = useRef<ReadonlySet<string> | null>(null);
    const shownSelected = useMemo<ReadonlySet<string>>(() => {
        if (!drag || drag.kind !== 'marquee') {
            marqueeShown.current = null;
            return selected;
        }
        const next = new Set(drag.add ? selected : []);
        for (const ref of regionsInRect(drag.x0, drag.y0, drag.x1, drag.y1, hitOpts)) {
            next.add(ref.regionId);
        }
        const last = marqueeShown.current;
        if (last && last.size === next.size && [...next].every(id => last.has(id))) {
            return last;
        }
        marqueeShown.current = next;
        return next;
    }, [drag, selected, hitOpts]);

    const blockOpts = useMemo<ArrangeOpts>(
        () => ({...base, score: drawnScore, selected: shownSelected, layer: 'regions'}),
        [base, drawnScore, shownSelected]
    );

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

    /* 删掉轨道之后不该还停在一片空白上。 */
    useEffect(() => {
        setScrollY(prev => clamp(prev, 0, Math.max(0, contentH - size.h)));
    }, [contentH, size.h]);

    /* 打开时先看前 8 小节。只做一次，之后用户滚到哪就是哪。 */
    const fitted = useRef(false);
    useEffect(() => {
        if (fitted.current || size.w < 1) {
            return;
        }
        fitted.current = true;
        setSpan({from: 0, to: Math.max(1, barToBeats(score.meter, DEFAULT_BARS))});
    }, [score.meter, size.w]);

    /* ---- 三层画布 ---- */

    /*
     * 网格层。只跟视口、轨道数、当前轨有关 —— 拖片段的整个过程里它一帧都不重画。
     * `fitCanvas(canvas, 1)`：这一层是大面积填充，dpr 1.5 的屏上真实 dpr 是
     * 2.25 倍的填充量，而网格是几条线和几块纯色，多出来的像素换不到任何可读性。
     */
    useEffect(() => {
        const canvas = gridRef.current;
        if (!canvas || size.w < 1 || size.h < 1) {
            return;
        }
        const id = requestAnimationFrame(() => {
            const fit = fitCanvas(canvas, 1);
            if (fit) {
                drawArrange(fit.ctx, gridOpts);
            }
        });
        return () => cancelAnimationFrame(id);
    }, [gridOpts, size.w, size.h]);

    /* 片段层：透明叠在网格上，自己擦干净。同样按 dpr 1 —— 片段块是最大的一块填充。 */
    useEffect(() => {
        const canvas = blockRef.current;
        if (!canvas || size.w < 1 || size.h < 1) {
            return;
        }
        const id = requestAnimationFrame(() => {
            const fit = fitCanvas(canvas, 1);
            if (!fit) {
                return;
            }
            fit.ctx.clearRect(0, 0, fit.width, fit.height);
            drawArrange(fit.ctx, blockOpts);
        });
        return () => cancelAnimationFrame(id);
    }, [blockOpts, size.w, size.h]);

    /*
     * 播放头 + 循环区 + 框选框，以及小节标尺。
     *
     * **播放时这两张画布由一个 rAF 直接重画，一次 React 渲染都不发生。**
     *
     * 上一版是 `usePlayhead` 每帧 setState，于是整个编曲台每帧重渲染一次 ——
     * 包括十六个轨道头和它们各自的两根滑块 —— 只为了把一条 1px 的竖线往右挪
     * 一点。实测 16 轨时播放掉到 29 fps、最差一帧 171 ms。
     *
     * 位置从 `headRef` 现读（走带每帧写它），别的入参放在 `optsRef` 里，由下面
     * 那个 effect 在**真的变了**的时候更新。这样画一帧的成本就只剩两次 canvas
     * 绘制，和 React 完全脱钩。
     */
    const optsRef = useRef({view, pal, score, size, drag});
    optsRef.current = {view, pal, score, size, drag};

    const paint = useCallback((): void => {
        const {view: v, pal: p, score: sc, size: sz, drag: dg} = optsRef.current;
        if (sz.w < 1) {
            return;
        }
        const over = overRef.current;
        if (over) {
            const fit = fitCanvas(over);
            if (fit) {
                drawArrangeOverlay(fit.ctx, {
                    view: v,
                    palette: p,
                    height: sz.h,
                    playhead: null,
                    loop: sc.loop,
                    marquee: dg && dg.kind === 'marquee' ? dg : null
                });
            }
        }
        const ruler = rulerRef.current;
        if (ruler) {
            const fit = fitCanvas(ruler);
            if (fit) {
                drawArrangeRuler(fit.ctx, {
                    score: sc, view: v, palette: p, height: fit.height, playhead: null
                });
            }
        }
    }, []);

    /* 没在播的时候：状态一变就重画一次。 */
    useEffect(() => {
        const id = requestAnimationFrame(paint);
        return () => cancelAnimationFrame(id);
    }, [paint, view, pal, size.h, size.w, score, drag]);
    /**
     * 把播放头挪到某一拍。
     *
     * 写的是两个 DOM 元素的 transform（自己一个合成层），不碰画布也不碰 state：
     * 以前播放头画在覆盖画布上，每帧整面重画一块视口大小的画布再上传，前台
     * 看着播就一顿一顿的，后台不画反而顺 —— 用户报的就是这个。
     */
    const placeHead = useCallback((beat: Beats): void => {
        const v = optsRef.current.view;
        const x = Math.round(xAtBeat(beat, v));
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
    /* 没在播的时候：跳转了、翻页缩放了，静止的播放头也要挪。 */
    useEffect(() => {
        if (!transport?.state.playing) {
            placeHead(idleHead);
        }
    }, [idleHead, view, size.w, placeHead, transport]);

    /* 在播的时候：自己开一个 rAF 一直画，不碰 state。 */
    useEffect(() => {
        if (!transport) {
            return undefined;
        }
        let raf = 0;
        let running = false;
        const tick = (): void => {
            headRef.current = transport.state.position;
            placeHead(headRef.current);
            /*
             * 跟随：播放头走到右边一成的地方就翻一页。
             *
             * 每帧问一次，但 `followSpan` 绝大多数帧返回 null —— 真正的
             * `setSpan` 每屏只发生一次，所以这不是"每帧一次 setState"。
             * 开关现读（`following()`）而不是当依赖：这个 effect 只跟着
             * `transport` 建一次订阅，不想为一个开关重建。
             */
            if (following() && !glide.busy) {
                const next = followSpan(spanRef.current, headRef.current);
                if (next) {
                    glide.to(spanRef.current, next);
                }
            }
            raf = requestAnimationFrame(tick);
        };
        const off = transport.subscribe(state => {
            if (state.playing === running) {
                return;
            }
            running = state.playing;
            if (running) {
                raf = requestAnimationFrame(tick);
            } else {
                cancelAnimationFrame(raf);
                raf = 0;
                /* 停下时把位置对齐到走带的静止值。 */
                headRef.current = transport.state.position;
                placeHead(headRef.current);
            }
        });
        return () => {
            off();
            cancelAnimationFrame(raf);
        };
    }, [transport, placeHead, glide]);

    /* ---- 吸附 ---- */

    /**
     * 吸附到量化格；没设量化格就吸附到小节。
     *
     * 从**所在小节的开头**起算而不是从零起算：拍号中途变了的话，从零起算的格子
     * 会和小节线错开，拖出来的片段就永远对不上小节。
     */
    /** 当前这一轨。混音曲线槽画的就是它。 */
    const currentTrack = useMemo(
        () => tracks.find(t => t.id === selectedTrackId) ?? null,
        [tracks, selectedTrackId]
    );
    /** 这一轨能排曲线的全部档位：音量、声像，加上效果上那些。 */
    const laneKinds = useMemo(
        () => (currentTrack ? mixKinds(currentTrack.effects) : []),
        [currentTrack]
    );
    /*
     * 只剩一种空法了：还没选中任何轨道。
     *
     * 音量和声像是每条轨都有的，所以"这条轨没有能排的东西"这种情况不存在了 ——
     * 上一版会在新建的工程上撞见它（只有一个默认混响，而混响排不了曲线），
     * 打开槽看到的是一句"没有能排曲线的参数"，看起来就像功能没做。
     */
    const mixEmpty = currentTrack ? undefined : i18nT('先选一条轨道');

    const snap = useCallback((beat: Beats): Beats => {
        const b = Math.max(0, beat);
        const {bar} = beatsToBar(score.meter, b);
        const start = barToBeats(score.meter, bar);
        const unit = grid > 0 ? grid : beatsPerBar(meterAt(score.meter, bar));
        if (unit <= 0) {
            return b;
        }
        return Math.max(0, start + (Math.round((b - start) / unit) * unit));
    }, [score.meter, grid]);

    /** 某一拍所在的那一小节有多长。双击空白建的就是这么长的一个片段。 */
    const barLength = useCallback((beat: Beats): Beats => {
        const {bar} = beatsToBar(score.meter, Math.max(0, beat));
        return beatsPerBar(meterAt(score.meter, bar));
    }, [score.meter]);

    /* ---- 命中测试都走 render/arrange.ts ---- */

    const local = (e: React.PointerEvent | React.MouseEvent): {x: number; y: number} => {
        const box = host.current?.getBoundingClientRect();
        return {x: e.clientX - (box?.left ?? 0), y: e.clientY - (box?.top ?? 0)};
    };

    /**
     * 鼠标停在片段上时把全名挂到 `title` 上。
     *
     * 画布上的名字放不下就一个字都不写（UI-SPEC 铁律 3：不许截断），全名得有个
     * 地方看得到。直接改 DOM 属性而不是走 state —— 这是每次鼠标移动都会跑的路径，
     * 走 state 就是每次移动重渲染一遍整个编曲台。
     */
    const hover = (x: number, y: number): void => {
        const el = host.current;
        if (!el) {
            return;
        }
        const hit = regionAt(x, y, hitOpts);
        const title = hit ? `${hit.region.name ?? i18nT('片段', {_: '编曲'})} · ${hit.track.name}` : '';
        if (el.title !== title) {
            el.title = title;
        }
    };

    /* ---- 按下 ---- */

    const onDown = (e: React.PointerEvent): void => {
        if (e.button !== 0 || size.w < 1) {
            return;
        }
        root.current?.focus();
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        const {x, y} = local(e);
        const hit = regionAt(x, y, hitOpts);

        if (hit) {
            onSelectTrack(hit.track.id);
            const already = selected.has(hit.region.id);
            const additive = e.ctrlKey || e.metaKey || e.shiftKey;
            let ids: string[];
            if (already) {
                ids = [...selected];
            } else if (additive) {
                ids = [...selected, hit.region.id];
                setSelected(new Set(ids));
            } else {
                ids = [hit.region.id];
                setSelected(new Set(ids));
            }

            if (hit.edge === 'right') {
                setDrag({
                    // Alt 拖右边缘 = 拉出循环（Ableton 的手感），否则改长度。
                    kind: e.altKey ? 'repeat' : 'resize',
                    regionId: hit.region.id,
                    at: hit.region.at,
                    length: hit.region.length,
                    fromBeat: beatAtX(x, view),
                    value: e.altKey ? regionRepeat(hit.region) : hit.region.length
                });
                return;
            }
            setDrag({
                kind: 'move',
                ids,
                anchorAt: hit.region.at,
                fromBeat: beatAtX(x, view),
                fromRow: hit.trackIndex,
                dBeats: 0,
                dRow: 0,
                moved: false,
                copy: e.altKey
            });
            return;
        }

        /*
         * 空白处按下就是框选。编曲台没有"画笔"，所以不用先切工具。
         *
         * Shift 和 Ctrl 都是**加选**：两派习惯都认，和点在片段上时那个
         * `additive` 是同一套判断，不该一个认三个键、另一个只认 Shift。
         */
        const add = e.shiftKey || e.ctrlKey || e.metaKey;
        setDrag({kind: 'marquee', x0: x, y0: y, x1: x, y1: y, add});
        if (!add) {
            setSelected(EMPTY);
        }
    };

    /* ---- 双击：片段进编辑器，空白建一个一小节的空片段 ---- */

    /*
     * 走 `dblclick` 而不是 `pointerdown` 里数 `e.detail`。
     *
     * **Chrome 的 pointerdown 事件 `detail` 恒为 0** —— 点击计数只在 mouse 事件上
     * 有。实机试过：按 detail 判断的话双击空白永远建不出片段，而且不报任何错。
     *
     * 双击之前那两下 pointerdown/up 照样会走一遍手势：点在片段上就是选中它，点在
     * 空白上是一个零尺寸的框选。两者都不改乐谱，而 `dblclick` 排在它们后面，所以
     * 这里设的选区是最后生效的那一个。
     */
    /* ======================================================================
     * 右键菜单（轨道头 / 空白处）
     *
     * 片段自己那张菜单在 `RegionMenu`，那是一张带改名框和配色条的卡，通用菜单
     * 装不下。这两份走全站共用的 `ui/ContextMenu`，规矩和声音库那边一样：
     * 第一项是最常做的、不适用的置灰不删掉、有快捷键写右边、删除永远在最后。
     * ==================================================================== */

    const icon = (name: IconName): React.ReactNode => <Icon name={name} size={14} />;

    /**
     * 「放一段音频…」那一条。
     *
     * 轨道菜单和空白菜单都要它。点开的是**素材浮窗**，不是二级菜单 ——
     * 上一版那个二级菜单是一列光秃秃的名字，看不出哪个是哪个，落点也只能是
     * 播放头。浮窗里每行画着波形，拖到画布上哪儿就落哪儿。
     */
    const audioItem = (trackId: string | null, label: string): ContextMenuItem => ({
        label,
        icon: icon('wave'),
        disabled: !trackId,
        onClick: () => setBrowsing(true)
    });

    /**
     * 「粘贴轨道」那一条。轨道菜单里是粘在那条轨下面，轨道头下面的空地上是接在最后。
     * 没拷过轨道时置灰不删掉。
     */
    const pasteTrackItem = (afterId: string | null): ContextMenuItem => ({
        label: i18nT('粘贴轨道'),
        icon: icon('paste'),
        disabled: !trackClip,
        onClick: () => {
            if (!trackClip) {
                return;
            }
            const made = pasteTrack(score, trackClip, afterId);
            onScore(made.score);
            onSelectTrack(made.trackId);
        }
    });

    /** 轨道头下面那片空地的菜单。「新建轨道」和底下那个「加轨道」按钮是同一个动作。 */
    const headsBlankMenu = (): ContextMenuItem[] => [
        {
            label: i18nT('新建轨道'),
            icon: icon('plus'),
            onClick: () => {
                const next = addTrack(score);
                onScore(next);
                onSelectTrack(next.tracks[next.tracks.length - 1].id);
            }
        },
        pasteTrackItem(null)
    ];

    /**
     * 一条轨道的菜单。
     *
     * 「换乐器」和「编辑音色」是两件事，上一版把它们并成了一条：菜单写着
     * 「换乐器…」，点下去却跳去音色面板 —— 而那个面板对 GM 和出厂乐器根本
     * 没有参数可给，于是这一条看上去就是坏的。现在换乐器开选择器（和点轨道头
     * 上那个乐器名一样），编辑音色只在这条轨真有旋钮可转时才出现。
     */
    const trackMenu = (track: Track, at: {x: number; y: number}): ContextMenuItem[] => [
        {
            label: i18nT('换乐器…'),
            icon: icon('knob'),
            onClick: () => setPicker({trackId: track.id, x: at.x, y: at.y})
        },
        ...(onEditInstrument && hasPatch(track.instrument) ? [{
            label: i18nT('编辑音色…'),
            icon: icon('knob'),
            onClick: () => onEditInstrument(track.id)
        }] : []),
        {...audioItem(track.id, i18nT('放一段音频…')), border: true},
        {
            label: i18nT('重命名'),
            icon: icon('pencil'),
            border: true,
            onClick: () => setRenaming(track.id)
        },
        {
            label: track.mute ? i18nT('取消静音') : i18nT('静音'),
            icon: icon('mute'),
            hint: 'M',
            onClick: () => onScore(updateTrack(score, track.id, {mute: !track.mute}))
        },
        {
            label: track.solo ? i18nT('取消独奏') : i18nT('独奏'),
            icon: icon('solo'),
            hint: 'S',
            onClick: () => onScore(updateTrack(score, track.id, {solo: !track.solo}))
        },
        {
            label: i18nT('复制轨道'),
            icon: icon('copy'),
            border: true,
            onClick: () => {
                trackClip = track;
            }
        },
        pasteTrackItem(track.id),
        {
            /*
             * 原来叫「复制这条轨」。菜单里有了进剪贴板的「复制轨道」之后，两条
             * 都叫复制就分不清哪条是哪条：原地多出一份的全编辑器都叫「创建副本」，
             * 前面的「在下面」照着下一条「在下面加…」的说法。
             */
            label: i18nT('在下面创建副本'),
            icon: icon('copy'),
            onClick: () => onScore(duplicateTrack(score, track.id))
        },
        {
            label: i18nT('在下面加一条空轨'),
            icon: icon('plus'),
            onClick: () => onScore(addTrack(score))
        },
        {
            label: track.regions.length
                ? i18nT('删除这条轨和它的 {length} 个片段', {length: track.regions.length})
                : i18nT('删除这条轨'),
            icon: icon('trash'),
            border: true,
            dangerous: true,
            // 一首曲子至少得有一条轨，删光了连"往哪儿写"都没有了。
            disabled: score.tracks.length <= 1,
            onClick: () => onScore(removeTrack(score, track.id))
        }
    ];

    /**
     * 标尺上的菜单。
     *
     * `markerId` 是右键压中的那个标记（没压中就是 null），`at` 是右键的位置。
     * 压中和没压中给的是两套条目 —— 一套是"对这个标记做什么"，另一套是
     * "在这儿放一个"。
     */
    const rulerMenu = (markerId: string | null, at: Beats): ContextMenuItem[] => {
        const mark = markerId
            ? markersOf(score).find(m => m.id === markerId)
            : undefined;
        if (!mark) {
            return [
                {
                    label: i18nT('在这里加标记'),
                    icon: icon('marker'),
                    hint: 'M',
                    onClick: () => onScore(addMarker(score, at))
                },
                {
                    label: i18nT('清除循环区'),
                    icon: icon('loop'),
                    border: true,
                    disabled: !score.loop,
                    onClick: () => onScore({...score, loop: null})
                }
            ];
        }
        return [
            {
                label: i18nT('循环这一段'),
                icon: icon('loop'),
                hint: i18nT('双击'),
                onClick: () => {
                    const span = markerSpan(score, mark.id);
                    if (span) {
                        onScore({...score, loop: span});
                    }
                }
            },
            {
                label: i18nT('重命名…'),
                icon: icon('pencil'),
                onClick: () => setMarkerRename({id: mark.id, name: mark.name})
            },
            {
                label: i18nT('删掉这个标记'),
                icon: icon('trash'),
                border: true,
                dangerous: true,
                onClick: () => onScore(removeMarker(score, mark.id))
            }
        ];
    };

    /** 空白处的菜单。`x`/`y` 是画布内坐标，用来算"在这儿"是第几拍第几轨。 */
    const blankMenu = (x: number, y: number): ContextMenuItem[] => {
        const track = tracks[rowAtY(y, hitOpts)];
        const {bar} = beatsToBar(score.meter, Math.max(0, beatAtX(x, view)));
        const at = barToBeats(score.meter, bar);
        return [
            {
                label: track ? i18nT('在第 {p} 小节新建片段', {p: bar + 1}) : i18nT('在这里新建片段'),
                icon: icon('plus'),
                hint: i18nT('双击'),
                // 右键落在所有轨道下面的空地时没有"这一轨"可言。
                disabled: !track,
                onClick: () => {
                    if (!track) {
                        return;
                    }
                    const id = newId('r');
                    onSelectTrack(track.id);
                    onScore(addRegion(score, track.id, {
                        id, at, length: barLength(at), notes: [],
                        name: i18nT('片段 {p}', {p: track.regions.length + 1})
                    }));
                    setSelected(new Set([id]));
                }
            },
            {
                /*
                 * 落点用右键那一刻的坐标，不用 `pointer` —— 菜单一弹出来鼠标就
                 * 离开画布了，那时 `pointer` 已经是 null，会退回播放头。
                 */
                label: i18nT('粘贴到这里'),
                icon: icon('paste'),
                hint: 'Ctrl+V',
                border: true,
                disabled: !clipboard.current.entries.length,
                onClick: () => paste(
                    clipboard.current.entries,
                    snap(beatAtX(x, view)),
                    rowAtY(y, hitOpts)
                )
            },
            audioItem(track?.id ?? null, i18nT('打开音频素材…')),
            {
                label: i18nT('加一条轨道'),
                icon: icon('plus'),
                border: true,
                onClick: () => onScore(addTrack(score))
            },
            {
                label: i18nT('选中全部片段'),
                icon: icon('select'),
                hint: 'Ctrl+A',
                disabled: !tracks.some(t => t.regions.length),
                onClick: () => setSelected(new Set(
                    tracks.flatMap(t => t.regions.map(r => r.id))
                ))
            },
            {
                label: i18nT('清除循环区'),
                icon: icon('loop'),
                border: true,
                disabled: !score.loop,
                onClick: () => onScore({...score, loop: null})
            },
            {
                label: selected.size ? i18nT('删除选中的 {size} 个片段', {size: selected.size}) : i18nT('删除选中的片段'),
                icon: icon('trash'),
                border: true,
                dangerous: true,
                disabled: !selected.size,
                onClick: () => {
                    onScore(removeRegions(score, selected));
                    setSelected(EMPTY);
                }
            }
        ];
    };

    const onDoubleClick = (e: React.MouseEvent): void => {
        const {x, y} = local(e);
        const hit = regionAt(x, y, hitOpts);
        if (hit) {
            onSelectTrack(hit.track.id);
            /*
             * 音频片段开的是**音频面板**，不是卷帘。
             *
             * 上一版一视同仁去开卷帘 —— 而音频片段一个音符都没有，进去是一片
             * 空白。裁剪、增益、淡入淡出才是这种片段该编的东西。
             */
            if (hit.region.audio) {
                setClipPanel({
                    regionId: hit.region.id,
                    x: e.clientX,
                    y: e.clientY
                });
                return;
            }
            onOpenRegion(hit.track.id, hit.region.id);
            return;
        }
        const track = tracks[rowAtY(y, hitOpts)];
        if (!track) {
            return;
        }
        // 新片段落在**光标所在的那一小节**上，不是光标那一点：一块贴着小节线的
        // 片段才是编曲的起点，差半拍的片段之后每一步都要修。
        const {bar} = beatsToBar(score.meter, Math.max(0, beatAtX(x, view)));
        const at = barToBeats(score.meter, bar);
        const id = newId('r');
        onSelectTrack(track.id);
        onScore(addRegion(score, track.id, {
            id, at, length: barLength(at), notes: [], name: i18nT('片段 {p}', {p: track.regions.length + 1})
        }));
        setSelected(new Set([id]));
    };

    /* ---- 拖 ---- */

    const onMove = (e: React.PointerEvent): void => {
        const {x, y} = local(e);
        pointer.current = {x, y};
        if (!drag) {
            hover(x, y);
            return;
        }
        if (drag.kind === 'marquee') {
            setDrag({...drag, x1: x, y1: y});
            return;
        }
        if (drag.kind === 'move') {
            /* 横向按抓住的那块吸附，纵向整组一起换轨。 */
            const wantBeats = snap(drag.anchorAt + (beatAtX(x, view) - drag.fromBeat)) - drag.anchorAt;
            const wantRow = rowAtY(y, hitOpts) - drag.fromRow;
            let minAt = Infinity;
            let minRow = Infinity;
            let maxRow = -Infinity;
            for (const id of drag.ids) {
                const at = index.get(id);
                if (!at) {
                    continue;
                }
                minAt = Math.min(minAt, at.region.at);
                minRow = Math.min(minRow, at.row);
                maxRow = Math.max(maxRow, at.row);
            }
            /*
             * 整组一起夹，不逐个夹：一批片段拖到左边界时逐个夹会把它们叠成一坨，
             * 而那是不可撤销级别的难看。`moveRegions` 那边也是整组夹，两处的规则
             * 必须一致，不然预览和提交结果对不上。
             */
            const dBeats = minAt === Infinity ? 0 : Math.max(wantBeats, -minAt);
            const dRow = minRow === Infinity
                ? 0
                : clamp(wantRow, -minRow, (tracks.length - 1) - maxRow);
            const moved = drag.moved
                || Math.abs(beatAtX(x, view) - drag.fromBeat) * pxPerBeat(view) > DRAG_SLOP_PX
                || dRow !== 0;
            if (dBeats !== drag.dBeats || dRow !== drag.dRow || moved !== drag.moved) {
                setDrag({...drag, dBeats, dRow, moved});
            }
            return;
        }
        if (drag.kind === 'resize') {
            // 吸附的是**右边缘的落点**，不是位移 —— 拖到哪一格就是哪一格。
            const end = snap(drag.at + drag.length + (beatAtX(x, view) - drag.fromBeat));
            const value = Math.max(MIN_REGION_LENGTH, end - drag.at);
            if (value !== drag.value) {
                setDrag({...drag, value});
            }
            return;
        }
        // 拉出 n 遍：右边缘落在第几遍上就是几遍，四舍五入到整遍。
        const reach = beatAtX(x, view) - drag.at;
        const value = clamp(
            Math.round(reach / Math.max(MIN_REGION_LENGTH, drag.length)), 1, REPEAT_MAX
        );
        if (value !== drag.value) {
            setDrag({...drag, value});
        }
    };

    /* ---- 松手：这里才写乐谱 ---- */

    const onUp = (e: React.PointerEvent): void => {
        if ((e.currentTarget as Element).hasPointerCapture?.(e.pointerId)) {
            (e.currentTarget as Element).releasePointerCapture(e.pointerId);
        }
        const d = drag;
        setDrag(null);
        if (!d) {
            return;
        }

        if (d.kind === 'marquee') {
            const found = regionsInRect(d.x0, d.y0, d.x1, d.y1, hitOpts);
            const next = new Set(d.add ? selected : []);
            for (const ref of found) {
                next.add(ref.regionId);
            }
            setSelected(next);
            return;
        }

        if (d.kind === 'move') {
            if (d.moved && (d.dBeats !== 0 || d.dRow !== 0)) {
                if (d.copy) {
                    /*
                     * Alt 拖：原件留着，落点上放一份副本，选中的变成副本。
                     *
                     * 走 `paste` 而不是自己拼一遍 —— 整组夹、轨道不够时补轨、
                     * 重新发 id 这些它都做过了，两条路各写一份迟早会走散。
                     */
                    const {entries, at, row} = cut();
                    paste(entries, at + d.dBeats, row + d.dRow);
                } else {
                    onScore(moveRegions(score, d.ids, d.dBeats, d.dRow));
                }
            }
            return;
        }

        const hit = index.get(d.regionId);
        if (!hit) {
            return;
        }
        if (d.kind === 'resize') {
            if (d.value !== hit.region.length) {
                onScore(resizeRegion(score, d.regionId, d.value));
            }
            return;
        }
        if (d.value !== regionRepeat(hit.region)) {
            onScore(setRegionRepeat(score, d.regionId, d.value));
        }
    };

    /* ---- 滚轮：纵向滚动 / Ctrl 横向缩放 / Shift 横向平移 ---- */

    const headsClip = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const el = host.current;
        if (!el) {
            return;
        }
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            const box = el.getBoundingClientRect();
            if (e.ctrlKey || e.metaKey) {
                setSpan(prev => {
                    const width = box.width || 1;
                    const at = prev.from + (((e.clientX - box.left) / width) * (prev.to - prev.from));
                    const length = prev.to - prev.from;
                    const want = clamp(length * Math.exp(e.deltaY / 400), SPAN_MIN, SPAN_MAX);
                    const k = want / length;
                    const from = Math.max(0, at - ((at - prev.from) * k));
                    return {from, to: from + want};
                });
                return;
            }
            if (e.shiftKey) {
                setSpan(prev => {
                    const step = ((prev.to - prev.from) * (e.deltaY || e.deltaX)) / 800;
                    const from = Math.max(0, prev.from + step);
                    return {from, to: from + (prev.to - prev.from)};
                });
                return;
            }
            setScrollY(prev => clamp(prev + e.deltaY, 0, Math.max(0, contentH - box.height)));
        };
        // 非 passive：缩放的时候不能顺手把外面的页面也滚了。
        el.addEventListener('wheel', onWheel, {passive: false});
        /*
         * **轨道头那一列也要能滚。**
         *
         * 它和画布是同一份 `scrollY`（列表整体 `translateY`），但滚轮原来只绑在
         * 画布上 —— 鼠标停在左边那列名字上滚，什么都不动。二十条轨时那一列占了
         * 半屏，用户十有八九就是在那儿滚的。
         */
        const heads = headsClip.current;
        heads?.addEventListener('wheel', onWheel, {passive: false});
        return () => {
            el.removeEventListener('wheel', onWheel);
            heads?.removeEventListener('wheel', onWheel);
        };
    }, [contentH]);

    /* ---- 批量操作 ---- */

    const removeSelected = useCallback((): void => {
        if (!selected.size) {
            return;
        }
        onScore(removeRegions(score, selected));
        setSelected(EMPTY);
    }, [score, selected, onScore]);

    /**
     * 把选区收进剪贴板。存的是片段对象本身 —— 乐谱是不可变的，拿着不会被改。
     *
     * 连**原来在哪**（左上角那一块的拍数和行号）一起返回：Ctrl+Shift+V 是"粘回
     * 原位"，没有这个坐标就贴不回去。
     */
    const cut = useCallback((): {entries: Clipped[]; at: Beats; row: number} => {
        let at = Infinity;
        let row = Infinity;
        const picked: Placed[] = [];
        for (const id of selected) {
            const hit = index.get(id);
            if (!hit) {
                continue;
            }
            picked.push(hit);
            at = Math.min(at, hit.region.at);
            row = Math.min(row, hit.row);
        }
        if (!picked.length) {
            return {entries: [], at: 0, row: 0};
        }
        return {
            entries: picked.map(p => ({
                rowOffset: p.row - row,
                offset: p.region.at - at,
                region: p.region
            })),
            at,
            row
        };
    }, [selected, index]);

    /**
     * 粘贴落在哪儿。
     *
     * **鼠标在编曲台上就落到鼠标那儿，不在就落到播放头。**
     *
     * 主流 DAW 的多数派其实是播放头（Ableton、Logic、Cubase、Studio One 都是），
     * 但那是因为它们默认你一直在用键盘走带。实际用起来，"我指着这儿，贴这儿"
     * 才是直觉 —— 图形编辑器、节点编辑器、FL 的播放列表都是这么干的。
     *
     * 两条规则合起来没有歧义：手在画布上就听手的，手不在（从菜单点的粘贴、
     * 或者鼠标停在轨道头上）就退回播放头这条老路，不会出现"按了没反应"。
     *
     * 横向吸附到网格，纵向落到鼠标压着的那一行。整组按**左上角那一块**对齐，
     * 和拖动、和 `paste` 里的整组夹是同一个规矩。
     */
    const pasteTarget = useCallback((): {at: Beats; row: number} => {
        const p = pointer.current;
        if (p) {
            return {at: snap(beatAtX(p.x, view)), row: rowAtY(p.y, hitOpts)};
        }
        const row = tracks.findIndex(t => t.id === selectedTrackId);
        return {at: snap(playhead), row: row < 0 ? 0 : row};
    }, [snap, view, hitOpts, tracks, selectedTrackId, playhead]);

    /**
     * 贴一批片段进来。
     *
     * `notes` 交给 `addRegion` 去拷 —— 它自己会重排一份新数组，这里再深拷贝一遍
     * 是白做工。
     *
     * **纵向是整组夹，不是逐个夹**，和 `moveRegions` 一个规矩。上一版每个片段
     * 各自 `clamp(rowBase + rowOffset, 0, tracks.length - 1)`：跨了四条轨的一组
     * 贴到第三轨上时，第 3、4、5 行全被压成最后一行 —— 三块片段落在同一条轨上
     * 叠成一坨。用户报的"复制粘贴之后有的跑到同一个轨道上、而且还重叠"就是这个。
     *
     * 装不下就**先补几条轨**再贴，不丢东西。补轨道是会被看见的改动，所以说一声。
     */
    const paste = useCallback((entries: Clipped[], atBeat: Beats, rowBase: number): void => {
        if (!entries.length) {
            return;
        }
        let next = score;
        let list = tracks;

        // 这一组一共占几行。行与行的相对关系必须原样留着。
        const span = entries.reduce((m, e) => Math.max(m, e.rowOffset), 0);
        if (list.length <= span) {
            const need = (span + 1) - list.length;
            for (let i = 0; i < need; i++) {
                next = addTrack(next);
            }
            list = next.tracks;
            toast.info(`轨道不够放，加了 ${need} 条`);
        }
        // 整组往上顶到刚好装得下为止。
        const base = clamp(rowBase, 0, Math.max(0, list.length - 1 - span));

        const ids: string[] = [];
        for (const entry of entries) {
            const track = list[base + entry.rowOffset];
            if (!track) {
                continue;
            }
            const id = newId('r');
            ids.push(id);
            next = addRegion(next, track.id, {
                ...entry.region,
                id,
                at: Math.max(0, atBeat + entry.offset)
            });
        }
        if (!ids.length) {
            return;
        }
        onScore(next);
        setSelected(new Set(ids));
    }, [score, tracks, onScore]);

    /* ---- 键盘 ---- */

    const onKeyDown = (e: React.KeyboardEvent): void => {
        const active = document.activeElement;
        if (active instanceof HTMLInputElement
            || active instanceof HTMLTextAreaElement
            || active instanceof HTMLSelectElement) {
            return;
        }
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();

        if (mod && key === 'a') {
            e.preventDefault();
            setSelected(new Set(index.keys()));
            return;
        }
        /*
         * Ctrl+L：把循环区设成选区，没选东西就清掉循环区。
         *
         * Ableton 是 Ctrl+L，Logic 是 U，两边都是"照着选中的东西划循环"。这是
         * 编曲时最高频的一个动作 —— 想反复听副歌，先框住它再按一下，比拖标尺
         * 准得多。清循环区本来只在右键菜单里有，顺手接在同一个键上。
         */
        if (mod && key === 'l') {
            e.preventDefault();
            let from = Infinity;
            let to = -Infinity;
            for (const id of selected) {
                const hit = index.get(id);
                if (!hit) {
                    continue;
                }
                from = Math.min(from, hit.region.at);
                to = Math.max(to, hit.region.at + regionSpan(hit.region));
            }
            onScore({...score, loop: from === Infinity ? null : {from, to}});
            return;
        }
        /*
         * M：在播放头处放一个标记。
         *
         * 不带修饰键 —— 编曲时一只手在鼠标上，另一只手按的是单键。Ableton 的
         * 定位标记也是这么放的。
         */
        if (!mod && key === 'm') {
            e.preventDefault();
            onScore(addMarker(score, snap(playhead)));
            return;
        }
        /*
         * Home / End 跳到头尾。走带和选区无关，所以排在"没选中就返回"那道门前面。
         *
         * End 落在**最后一块片段的结尾**而不是时间轴尽头 —— 时间轴是无限长的，
         * 跳到"尽头"没有意义，用户要的是"曲子放完的地方"。
         */
        if (e.key === 'Home' || e.key === 'End') {
            e.preventDefault();
            if (e.key === 'Home') {
                onSeek(0);
            } else {
                let end = 0;
                for (const t of tracks) {
                    for (const r of t.regions) {
                        end = Math.max(end, r.at + regionSpan(r));
                    }
                }
                onSeek(end);
            }
            return;
        }
        if (mod && key === 'v') {
            e.preventDefault();
            const clip = clipboard.current;
            /* Ctrl+Shift+V 粘回原位；不按 Shift 就落到鼠标（或播放头）那儿。 */
            const to = e.shiftKey ? {at: clip.at, row: clip.row} : pasteTarget();
            paste(clip.entries, to.at, to.row);
            return;
        }
        if (!selected.size) {
            return;
        }
        if (mod && (key === 'c' || key === 'x')) {
            e.preventDefault();
            clipboard.current = cut();
            if (key === 'x') {
                removeSelected();
            }
            return;
        }
        if (mod && key === 'd') {
            /* 原地复制一份，往后挪一整个选区的长度 —— 接着往后铺是常见动作。 */
            e.preventDefault();
            const {entries} = cut();
            let from = Infinity;
            let to = -Infinity;
            let row = Infinity;
            for (const id of selected) {
                const hit = index.get(id);
                if (!hit) {
                    continue;
                }
                from = Math.min(from, hit.region.at);
                to = Math.max(to, hit.region.at + regionSpan(hit.region));
                row = Math.min(row, hit.row);
            }
            if (from === Infinity) {
                return;
            }
            paste(entries, to, row);
            return;
        }

        switch (e.key) {
        case 'Delete':
        case 'Backspace':
            e.preventDefault();
            removeSelected();
            break;
        case 'Escape':
            setSelected(EMPTY);
            break;
        case 'ArrowLeft':
        case 'ArrowRight': {
            e.preventDefault();
            const step = (grid > 0 ? grid : barLength(playhead)) * (e.key === 'ArrowLeft' ? -1 : 1);
            // 夹值交给 moveRegions：它按整组夹，和拖动走的是同一条规则。
            onScore(moveRegions(score, selected, step));
            break;
        }
        case 'ArrowUp':
        case 'ArrowDown':
            e.preventDefault();
            onScore(moveRegions(score, selected, 0, e.key === 'ArrowUp' ? -1 : 1));
            break;
        default:
            break;
        }
    };

    /* ---- 标尺：点着跳转，横拖出循环区 ---- */

    const rulerDrag = useRef<
        {from: Beats; moved: boolean; markerId: string | null} | null
    >(null);

    /**
     * 标尺上某个 x 处压着哪个标记。
     *
     * 命中范围只往**右**算：旗子是从标记位置往右画的，往左找会让人在旗子左边
     * 一段空白上按下时莫名其妙抓到它。宽度按名字长度估，和画的时候一个算法。
     */
    const markerAt = useCallback((x: number): string | null => {
        for (const mark of markersOf(score)) {
            const mx = xAtBeat(mark.at, view);
            /* 6px/字 是那个小字号的粗估；宁可小一点，误抓比抓不到烦人。 */
            const width = (mark.name.length * 6) + 10;
            if (x >= mx && x <= mx + width) {
                return mark.id;
            }
        }
        return null;
    }, [score, view]);

    const onRulerDown = (e: React.PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        const box = (e.currentTarget as Element).getBoundingClientRect();
        const x = e.clientX - box.left;
        /*
         * 压在旗子上就是拖这个标记，压在别处才是画循环区。
         *
         * 两条手势共用标尺，谁优先要有个说法：**旗子是用户自己放上去的东西，
         * 它赢**。空白到处都是，想画循环区往旁边挪一点就行。
         */
        const hit = markerAt(x);
        rulerDrag.current = {
            from: snap(beatAtX(x, view)),
            moved: false,
            markerId: hit
        };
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
        if (d.markerId) {
            onScore(updateMarker(score, d.markerId, {at: Math.max(0, at)}));
            return;
        }
        onScore({...score, loop: {from: Math.min(d.from, at), to: Math.max(d.from, at)}});
    };

    const onRulerUp = (e: React.PointerEvent): void => {
        const d = rulerDrag.current;
        rulerDrag.current = null;
        if ((e.currentTarget as Element).hasPointerCapture?.(e.pointerId)) {
            (e.currentTarget as Element).releasePointerCapture(e.pointerId);
        }
        if (d && !d.moved) {
            /* 点旗子 = 跳到那一段的开头；点空白 = 跳到点的地方。 */
            const mark = d.markerId
                ? markersOf(score).find(m => m.id === d.markerId)
                : undefined;
            onSeek(Math.max(0, mark ? mark.at : d.from));
        }
    };

    /* ---- 轨道头 ---- */

    const addOne = (): void => {
        const next = addTrack(score);
        onScore(next);
        onSelectTrack(next.tracks[next.tracks.length - 1].id);
    };

    /*
     * 轨道头用 useMemo 包住：播放时 `usePlayhead` 会让这个组件按帧重渲染，没有
     * 这一层的话每一帧都要把整列轨道头重新 diff 一遍，只为了移动一条竖线。
     */
    const anySolo = tracks.some(t => t.solo);
    const heads = useMemo(() => tracks.map((track, row) => {
        const classes = ['s2-arr-head'];
        if (track.id === selectedTrackId) {
            classes.push('is-on');
        }
        if (track.mute || (anySolo && !track.solo)) {
            classes.push('is-dim');
        }
        const label = track.name || i18nT('轨道 {p}', {p: row + 1});
        return (
            <div
                key={track.id}
                className={classes.join(' ')}
                style={{height: ROW_HEIGHT}}
                onPointerDown={() => onSelectTrack(track.id)}
                onContextMenu={e => {
                    /*
                     * 上一版右键轨道头**直接跳去改乐器**，没有任何菜单 ——
                     * 右键做一件不可预期的事比什么都不做更糟：用户不敢右键了。
                     */
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectTrack(track.id);
                    menuAt.current = {x: e.clientX, y: e.clientY};
                    setCtx({
                        x: e.clientX, y: e.clientY,
                        items: trackMenu(track, {x: e.clientX, y: e.clientY})
                    });
                }}
            >
                <span
                    className="s2-arr-head-colour"
                    style={{background: trackColour(pal, track.colour)}}
                />
                <div className="s2-arr-head-stack">
                    <div className="s2-arr-head-line">
                        {/*
                          * 轨号。
                          *
                          * 不是装饰：一首曲子里「Piano A」和「Piano B」这种成对
                          * 的名字很常见，光看名字要一个个读完；轨号是一眼能定位的
                          * 那个东西，也是和键盘操作（第 3 轨静音）对得上的说法。
                          */}
                        <span className="s2-arr-head-no">{row + 1}</span>
                        {renaming === track.id ? (
                            <input
                                className="s2-input s2-arr-head-rename"
                                defaultValue={track.name}
                                autoFocus
                                onPointerDown={e => e.stopPropagation()}
                                onBlur={e => {
                                    setRenaming(null);
                                    const next = e.target.value.trim();
                                    if (next && next !== track.name) {
                                        onScore(updateTrack(score, track.id, {name: next}));
                                    }
                                }}
                                onKeyDown={e => {
                                    if (e.key === 'Enter') {
                                        (e.target as HTMLInputElement).blur();
                                    } else if (e.key === 'Escape') {
                                        setRenaming(null);
                                    }
                                }}
                            />
                        ) : (
                            <span
                                className="s2-arr-head-name"
                                title={i18nT('{label}（双击重命名）', {label})}
                                onDoubleClick={e => {
                                    e.stopPropagation();
                                    setRenaming(track.id);
                                }}
                            >{label}</span>
                        )}
                        <Btn
                            size="sm" className="s2-arr-flag" on={track.mute} variant="danger"
                            title={i18nT('静音')}
                            onClick={e => {
                                e.stopPropagation();
                                onScore(updateTrack(score, track.id, {mute: !track.mute}));
                            }}
                        >
                            {'M'}
                        </Btn>
                        <Btn
                            size="sm" className="s2-arr-flag" on={track.solo} title={i18nT('独奏')}
                            onClick={e => {
                                e.stopPropagation();
                                onScore(updateTrack(score, track.id, {solo: !track.solo}));
                            }}
                        >
                            {'S'}
                        </Btn>
                    </div>
                    {/* 第二行：乐器 + 音量，一左一右。 */}
                    <div className="s2-arr-head-line is-second">
                    {/* 乐器名直接写出来，点一下换 —— 这一版的重点就是"这轨用什么音色"。 */}
                    <button
                        type="button"
                        className="s2-arr-head-inst"
                        title={i18nT('{p}（点击更换乐器）', {p: instrumentName(track.instrument)})}
                        onPointerDown={e => e.stopPropagation()}
                        onClick={e => {
                            e.stopPropagation();
                            const box = (e.currentTarget as Element).getBoundingClientRect();
                            setPicker({trackId: track.id, x: box.left, y: box.bottom + 4});
                        }}
                    >
                        <Icon name={instrumentIcon(track.instrument)} size={12} />
                        <span className="s2-arr-head-inst-name">
                            {instrumentName(track.instrument)}
                        </span>
                        {/*
                          * 钉了别的音色库的轨道要看得出来。
                          *
                          * 不写库名 —— 那一行只有一百多像素，库名一进来乐器名就没
                          * 地方了。一个点足够回答"这轨和别的轨不是一个库"，具体是
                          * 哪个库点开选择器就在最上面。
                          */}
                        {track.instrument.type === 'gm' && track.instrument.bank ? (
                            <span
                                className="s2-arr-head-inst-pin"
                                title={instrumentBankName(track.instrument)}
                                aria-hidden="true"
                            />
                        ) : null}
                        {/*
                          * 这条轨点名要的变体当前库里没有，正在用标准音色顶着。
                          *
                          * 不是错误 —— 声音照样出得来，只是不是文件本来要的那个。
                          * 传一个带它的音色库进来就自己对了，所以提示里要说这条路。
                          */}
                        {missingVariant(track.instrument) !== null ? (
                            <span
                                className="s2-arr-head-inst-alt"
                                title={i18nT('文件指定的变体为 {p}，', {p: missingVariant(track.instrument)})
                                    + i18nT('当前音色库中没有，正在使用标准音色。')
                                    + i18nT('更换为包含该变体的音色库（可自行上传）即可还原原有音色。')}
                            >{'*'}</span>
                        ) : null}
                    </button>

                    {/*
                      * 音量条。
                      *
                      * **只内嵌音量，不内嵌声像。**
                      *
                      * 十次调轨道里有九次调的是音量；声像是"摆位置"，摆一次就
                      * 不动了。中间有一版把两条都塞进这 236px 宽的一行，结果是
                      * 乐器名被挤没、声像那条一半跑到列外面去 —— 两条都拖不准。
                      *
                      * 声像现在在**混音台**上：那儿有整条通道条的宽度，还带
                      * 「左 40 / 居中」的读数；要随时间变的还有编曲台底下那条
                      * 混音曲线槽。
                      *
                      * 原生 range：拖动手感、键盘、触摸全是浏览器给的，自己写一个
                      * 只会少几样。
                      */}
                    <input
                        type="range"
                        className="s2-arr-head-vol"
                        min={0}
                        max={1}
                        step={0.01}
                        value={track.volume}
                        title={i18nT('音量 {p}%', {p: Math.round(track.volume * 100)})}
                        onPointerDown={e => e.stopPropagation()}
                        onChange={e => onScore(updateTrack(score, track.id, {
                            volume: Number(e.target.value)
                        }))}
                    />
                    </div>
                </div>
            </div>
        );
    }), [tracks, anySolo, selectedTrackId, pal, score, onScore, onSelectTrack, onEditInstrument,
        renaming]);

    const menuHit = menu ? index.get(menu.regionId) : undefined;
    const pickerHit = regionPicker ? index.get(regionPicker.regionId) : undefined;
    const clipHit = clipPanel ? index.get(clipPanel.regionId) : undefined;

    /** 一段音频本身有多长。拿不到（还没解码）就给 0，面板会把上限收成 0。 */
    const audioDuration = (soundId: string): number =>
        audioBufferOf(soundId)?.duration ?? 0;
    const canSplit = !!menuHit
        && playhead > menuHit.region.at + MIN_REGION_LENGTH
        && playhead < (menuHit.region.at + menuHit.region.length) - MIN_REGION_LENGTH;
    const noRegions = tracks.length > 0 && tracks.every(t => t.regions.length === 0);

    /* 一条轨道都没有：一句话 + 一个主按钮（UI-SPEC 铁律 2）。 */
    if (!tracks.length) {
        return (
            <div className="s2 s2-arr">
                <Empty
                    icon="notes"
                    action={<Btn icon="plus" variant="primary" onClick={addOne}>{i18nT('加轨道')}</Btn>}
                >
                    {i18nT('暂无轨道。请添加轨道，然后在右侧空白处双击放置第一个片段。')}
                </Empty>
            </div>
        );
    }

    return (
        <div
            className="s2 s2-arr" ref={root} tabIndex={0} onKeyDown={onKeyDown}
            onContextMenu={noBrowserMenu}
        >
            <div className="s2-arr-body">
                {/* 左边一列轨道头。它和右边的片段区共用同一个 scrollY，不各滚各的。 */}
                <div
                    className="s2-arr-heads"
                    onContextMenu={e => {
                        // 轨道头自己的菜单在上面已经 stopPropagation 了，到这儿的都是空地
                        // （最后一条轨下面、标尺旁那一小块、底栏）。原来这里漏出浏览器菜单。
                        e.preventDefault();
                        menuAt.current = {x: e.clientX, y: e.clientY};
                        setCtx({x: e.clientX, y: e.clientY, items: headsBlankMenu()});
                    }}
                >
                    <div className="s2-arr-heads-top" />
                    <div className="s2-arr-heads-clip" ref={headsClip}>
                        <div
                            className="s2-arr-heads-list"
                            style={{transform: `translateY(${-scrollY}px)`}}
                        >
                            {heads}
                        </div>
                    </div>
                    {/*
                      * 「加轨道」钉在这一列的底下，**不在那个被平移的列表里**。
                      *
                      * 原来它排在最后一条轨后面、跟着列表一起 `translateY` ——
                      * 二十条轨时它就被推到屏幕外面去了，而"再加一条"恰恰是轨道
                      * 多的时候还要用的东西。
                      */}
                    <div className="s2-arr-heads-foot">
                        <Btn icon="plus" size="sm" onClick={addOne}>{i18nT('加轨道')}</Btn>
                    </div>
                </div>

                <div className="s2-arr-main">
                    <canvas
                        className="s2-canvas s2-arr-ruler"
                        ref={rulerRef}
                        onPointerDown={onRulerDown}
                        onPointerMove={onRulerMove}
                        onPointerUp={onRulerUp}
                        onPointerCancel={onRulerUp}
                        onDoubleClick={e => {
                            /*
                             * 双击旗子 = 循环这一段（到下一个标记为止）；双击
                             * 空白 = 清掉循环区。
                             *
                             * 前者是标记最值钱的用法：反复听副歌，不用手动去
                             * 标尺上比划一个区间。
                             */
                            const box = e.currentTarget.getBoundingClientRect();
                            const id = markerAt(e.clientX - box.left);
                            const span = id ? markerSpan(score, id) : null;
                            onScore({...score, loop: span});
                        }}
                        onContextMenu={e => {
                            e.preventDefault();
                            const box = e.currentTarget.getBoundingClientRect();
                            const x = e.clientX - box.left;
                            const id = markerAt(x);
                            const at = snap(beatAtX(x, view));
                            menuAt.current = {x: e.clientX, y: e.clientY};
                            setCtx({x: e.clientX, y: e.clientY, items: rulerMenu(id, at)});
                        }}
                    />
                    <div
                        className="s2-playhead-mark"
                        ref={headMarkRef}
                        style={{borderTopColor: pal.playhead}}
                    />
                    <div
                        className={`s2-arr-grid${dropRow !== null ? ' is-drop' : ''}`}
                        ref={host}
                        /*
                         * 从桌面拖一个音频文件进来，就在落点那条轨上放一块。
                         *
                         * 这是**主要入口** —— 右键菜单里那条藏得太深，用户报的
                         * "没看见相关 UI"就是它。别的编曲软件也是拖进去的。
                         */
                        onDragOver={e => {
                            if (!isAudioDrag(e) && !(onDropAudio && isFileDrag(e))) {
                                return;
                            }
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'copy';
                            const {x: _x, y} = local(e);
                            const row = rowAtY(y, hitOpts);
                            setDropRow(row >= 0 && row < tracks.length ? row : null);
                        }}
                        onDragLeave={() => setDropRow(null)}
                        onDrop={e => {
                            setDropRow(null);
                            const inner = e.dataTransfer?.getData(DRAG_AUDIO);
                            const files = [...(e.dataTransfer?.files ?? [])];
                            if (!inner && !files.length) {
                                return;
                            }
                            e.preventDefault();
                            const {x, y} = local(e);
                            const track = tracks[rowAtY(y, hitOpts)];
                            if (!track) {
                                return;
                            }
                            // 落到小节线上：拖进来的东西十有八九要对齐。
                            const {bar} = beatsToBar(score.meter, Math.max(0, beatAtX(x, view)));
                            const at = barToBeats(score.meter, bar);
                            if (inner) {
                                // 从素材浮窗里拖出来的：工程里已经有这段音频了。
                                const choice = audioChoices?.find(c => c.soundId === inner);
                                if (choice) {
                                    onSelectTrack(track.id);
                                    onScore(addAudioRegion(score, track.id, at, {
                                        soundId: choice.soundId,
                                        name: choice.name,
                                        offset: 0,
                                        gain: 1,
                                        fadeIn: 0,
                                        fadeOut: 0
                                    }, choice.seconds));
                                }
                                return;
                            }
                            onDropAudio?.(files, track.id, at);
                        }}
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
                            const {x, y} = local(e);
                            const hit = regionAt(x, y, hitOpts);
                            if (!hit) {
                                // 空白处也有菜单：上一版在这里直接 return，右键
                                // 编曲台的空地什么都不会发生。
                                menuAt.current = {x: e.clientX, y: e.clientY};
                                setCtx({
                                    x: e.clientX,
                                    y: e.clientY,
                                    items: blankMenu(x, y)
                                });
                                return;
                            }
                            onSelectTrack(hit.track.id);
                            if (!selected.has(hit.region.id)) {
                                setSelected(new Set([hit.region.id]));
                            }
                            setMenu({regionId: hit.region.id, x: e.clientX, y: e.clientY});
                        }}
                    >
                        <canvas className="s2-canvas s2-arr-layer" ref={gridRef} />
                        <canvas className="s2-canvas s2-arr-layer" ref={blockRef} />
                        <canvas className="s2-canvas s2-arr-layer" ref={overRef} />
                        <div className="s2-playhead" ref={headLineRef} style={{background: pal.playhead}} />
                        {/* 有轨道但一块片段都没有：告诉人下一步干嘛（UI-SPEC 铁律 2）。 */}
                        {noRegions ? (
                            <div className="s2-arr-blank">
                                <Empty icon="notes">
                                    {i18nT('双击空白处新建片段，双击片段编辑音符。')}
                                </Empty>
                            </div>
                        ) : null}

                        {/*
                          * 缩放。别的都有手势（滚轮缩放、标尺拖循环区），就不往这儿堆了。
                          *
                          * `stopPropagation` 是必须的：按在浮条上的指针事件**不许
                          * 冒泡到画布**。画布的 `onPointerDown` 会 `setPointerCapture`
                          * —— 指针一旦被画布捕获，浏览器就把随后的 `click` 派发给
                          * **捕获的那个元素**而不是按钮，整条工具栏会全部失灵（按下去
                          * 有按钮的按下态，但什么都不发生）。
                          *
                          * 浮条原来是画布的兄弟节点，事件根本到不了画布；把它挪进
                          * 画布里（为了不压住下面那条曲线槽）之后就必须自己挡一道。
                          */}
                        <div
                            className={`s2-float is-arr-tools${mixing ? ' is-away' : ''}`}
                            onPointerDown={e => e.stopPropagation()}
                        >
                            {/*
                              * 前后翻一屏（反馈 #365）。触屏上没有滚轮，底下那条滚动条又细，
                              * 这两颗是最直接的「往后看看」。滑过去，和跟随翻页一个样子。
                              */}
                            <Group>
                                <Btn
                                    size="sm" icon="chevron-left" title={i18nT('上一屏')}
                                    disabled={span.from <= 1e-6}
                                    onClick={() => glide.to(spanRef.current, pageSpan(spanRef.current, -1))}
                                />
                                <Btn
                                    size="sm" icon="chevron" title={i18nT('下一屏')}
                                    onClick={() => glide.to(spanRef.current, pageSpan(spanRef.current, 1))}
                                />
                            </Group>
                            <Sep />
                            <Group>
                                <Btn
                                    size="sm" title={i18nT('横向拉窄')}
                                    onClick={() => setSpan(prev => ({
                                        from: prev.from,
                                        to: prev.from + clamp(
                                            (prev.to - prev.from) * 0.7, SPAN_MIN, SPAN_MAX
                                        )
                                    }))}
                                >
                                    {'⟨'}
                                </Btn>
                                <Btn
                                    size="sm" title={i18nT('横向拉宽')}
                                    onClick={() => setSpan(prev => ({
                                        from: prev.from,
                                        to: prev.from + clamp(
                                            (prev.to - prev.from) * 1.4, SPAN_MIN, SPAN_MAX
                                        )
                                    }))}
                                >
                                    {'⟩'}
                                </Btn>
                            </Group>
                            <Sep />
                            {/*
                              * 放音频。
                              *
                              * 这是那条功能的**可见入口** —— 只放在右键菜单里的话
                              * 等于没有（用户报的"没看见相关 UI"）。放在浮条上，
                              * 和缩放并排：它是"往画布上加东西"，和双击空白新建
                              * 片段是一类操作。
                              */}
                            <Btn
                                icon="wave"
                                size="sm"
                                on={browsing}
                                title={i18nT('音频素材：拖到轨道上')}
                                onClick={() => setBrowsing(v => !v)}
                            >
                                {i18nT('音频')}
                            </Btn>
                            {/*
                              * 混音台。挨着"音频"放：这两个都是"开一块面板"，
                              * 和左边那几个改视图缩放的不是一类。
                              */}
                            <Btn
                                icon="volume"
                                size="sm"
                                on={mixing}
                                title={i18nT('混音台：推子、声像、电平')}
                                onClick={() => setMixing(v => !v)}
                            >
                                {i18nT('混音')}
                            </Btn>
                            <Sep />
                            <span className="s2-arr-tag">
                                {selected.size ? i18nT('选中 {size} 块', {size: selected.size}) : i18nT('双击空白新建片段')}
                            </span>
                        </div>

                        {/*
                          * 纵向滚动条。
                          *
                          * 这一版之前**纵向滚动完全没有可见的东西** —— 列表是整体
                          * `translateY`，不是原生 `overflow: auto`，所以浏览器不会
                          * 给滚动条。轨道一多，看不出下面还有、也没得拖，只能试着
                          * 滚滚轮。
                          *
                          * 装到画布里而不是外面：它要贴着片段区的右边，而不是贴着
                          * 底下那条曲线槽的右边。
                          */}
                        {contentH > size.h ? (
                            <div
                                className="s2-arr-vbar"
                                onPointerDown={e => {
                                    e.stopPropagation();
                                    const bar = e.currentTarget.getBoundingClientRect();
                                    const max = Math.max(0, contentH - size.h);
                                    const thumb = Math.max(
                                        VBAR_MIN_PX, (size.h / contentH) * bar.height
                                    );
                                    const span = Math.max(1, bar.height - thumb);
                                    /** 抓住的那一点在滑块里的位置，拖的时候保持不变。 */
                                    const grab = (e.clientY - bar.top)
                                        - ((scrollY / max) * span);
                                    /* 按在轨道空白处：直接跳过去，滑块中心对准指针。 */
                                    const off = grab < 0 || grab > thumb ? thumb / 2 : grab;
                                    const to = (y: number): void => {
                                        const at = clamp((y - bar.top - off) / span, 0, 1);
                                        setScrollY(at * max);
                                    };
                                    to(e.clientY);
                                    e.currentTarget.setPointerCapture(e.pointerId);
                                    const move = (ev: PointerEvent): void => to(ev.clientY);
                                    const up = (): void => {
                                        window.removeEventListener('pointermove', move);
                                        window.removeEventListener('pointerup', up);
                                    };
                                    window.addEventListener('pointermove', move);
                                    window.addEventListener('pointerup', up);
                                }}
                            >
                                <div
                                    className="s2-arr-vbar-thumb"
                                    style={{
                                        height: `${Math.max(
                                            VBAR_MIN_PX, (size.h / contentH) * size.h
                                        )}px`,
                                        transform: `translateY(${
                                            (scrollY / Math.max(1, contentH - size.h))
                                            * Math.max(0, size.h - Math.max(
                                                VBAR_MIN_PX, (size.h / contentH) * size.h
                                            ))
                                        }px)`
                                    }}
                                />
                            </div>
                        ) : null}
                    </div>

                    {/*
                      * 横向滚动条。看的是"全曲的哪一段"，所以尺子铺到乐谱末尾；
                      * 已经推到末尾之外时按现在看到的右边算，免得滑块顶死在边上。
                      */}
                    <HScroll
                        from={span.from}
                        to={span.to}
                        min={0}
                        max={Math.max(scoreLength(score), span.to)}
                        onPan={at => setSpan(prev => {
                            const from = Math.max(0, at);
                            return {from, to: from + (prev.to - prev.from)};
                        })}
                    />

                    {/*
                      * 混音曲线槽：当前这一轨的效果参数随时间怎么变。
                      *
                      * 和卷帘下面那条是**同一个组件**，横轴共用同一个 `view` ——
                      * 曲线上的一个点和它上方那一拍永远对得齐。区别只在数据：
                      * 那条画的是片段里的演奏曲线，这条画的是轨道上的混音动作
                      * （`Track.automation`，绝对拍）。
                      *
                      * 只画**选中那一轨**的。十几条轨各自展开一条槽，屏幕上就没有
                      * 编曲台了；而混音时本来就是盯着一条轨调。
                      */}
                    <AutomationLane
                        onHeight={setLaneH}
                        view={view}
                        title={currentTrack ? i18nT('混音 · {name}', {name: currentTrack.name}) : i18nT('混音')}
                        meter={score.meter}
                        kinds={laneKinds}
                        curves={currentTrack?.automation}
                        length={scoreLength(score)}
                        empty={mixEmpty}
                        open={autoOpen}
                        onOpen={setAutoOpen}
                        onChange={(spec, points) => {
                            if (currentTrack) {
                                onScore(setTrackAutomation(
                                    score, currentTrack.id, spec.kind, spec.target, points
                                ));
                            }
                        }}
                    />

                    {/*
                      * 混音台。
                      *
                      * 和素材浮窗一样挂在画布里 —— 它是编曲台的东西，跟着编曲台
                      * 一起出现和消失。位置贴底边，理由见 Mixer.tsx 顶上的说明。
                      */}
                    {mixing ? (
                        <Mixer
                            score={score}
                            onScore={onScore}
                            selectedTrackId={selectedTrackId}
                            onSelectTrack={onSelectTrack}
                            transport={transport}
                            onClose={() => setMixing(false)}
                        />
                    ) : null}

                    {/*
                      * 音频素材浮窗。
                      *
                      * 挂在画布里而不是页面上：它是编曲台的东西，跟着编曲台一起
                      * 出现和消失，也跟着它的坐标系走。
                      */}
                    {browsing ? (
                        <AudioBrowser
                            items={audioChoices ?? []}
                            onUpload={files => onDropAudio?.(
                                files,
                                (tracks.find(t => t.id === selectedTrackId) ?? tracks[0])?.id ?? '',
                                barToBeats(
                                    score.meter,
                                    beatsToBar(score.meter, Math.max(0, playhead)).bar
                                )
                            )}
                            onPlace={choice => {
                                const track = tracks.find(t => t.id === selectedTrackId)
                                    ?? tracks[0];
                                if (!track) {
                                    return;
                                }
                                const at = barToBeats(
                                    score.meter,
                                    beatsToBar(score.meter, Math.max(0, playhead)).bar
                                );
                                onSelectTrack(track.id);
                                onScore(addAudioRegion(score, track.id, at, {
                                    soundId: choice.soundId,
                                    name: choice.name,
                                    offset: 0,
                                    gain: 1,
                                    fadeIn: 0,
                                    fadeOut: 0
                                }, choice.seconds));
                            }}
                            onClose={() => setBrowsing(false)}
                        />
                    ) : null}

                </div>
            </div>

            {/*
              * 给片段挑音色，用的是轨道头上那个同一个选择器 —— 两处各写一个的话
              * 迟早会走散成两套乐器分类。
              */}
            {regionPicker && pickerHit ? (
                <InstrumentPicker
                    at={{x: regionPicker.x, y: regionPicker.y}}
                    onMakeInstrument={onMakeInstrument}
                    resolveLibrary={resolveLibrary}
                    value={instrumentOf(pickerHit.track, pickerHit.region)}
                    onChange={inst =>
                        onScore(setRegionInstrument(score, regionPicker.regionId, inst))}
                    onClose={() => setRegionPicker(null)}
                />
            ) : null}

            {/*
              * 音频片段的裁剪 / 淡入淡出面板。
              *
              * 片段的秒数由**它自己的拍数**换算 —— 淡入淡出的上限得是"这一块
              * 实际响多久"，而不是音频本身多长：一段三分钟的音频被裁成一小节，
              * 淡出最多也就一小节的一半。
              */}
            {clipPanel && clipHit?.region.audio ? (
                <AudioClipPanel
                    at={{x: clipPanel.x, y: clipPanel.y}}
                    audio={clipHit.region.audio}
                    duration={audioDuration(clipHit.region.audio.soundId)}
                    span={beatSpanToSeconds(
                        tempoSegments(score), clipHit.region.at, clipHit.region.length)}
                    onChange={patch =>
                        onScore(setRegionAudio(score, clipPanel.regionId, patch))}
                    onClose={() => setClipPanel(null)}
                />
            ) : null}

            {menu && menuHit ? (
                <RegionMenu
                    at={menu}
                    name={menuHit.region.name ?? ''}
                    colours={pal.track}
                    canSplit={canSplit}
                    instrument={menuHit.region.audio
                        ? null
                        : {
                            name: instrumentName(
                                instrumentOf(menuHit.track, menuHit.region)),
                            own: !!menuHit.region.instrument
                        }}
                    onClose={() => setMenu(null)}
                    onDuplicate={() => onScore(duplicateRegion(score, menu.regionId))}
                    onSplit={() => onScore(splitRegion(score, menu.regionId, playhead))}
                    onRename={name => onScore(setRegionName(score, menu.regionId, name))}
                    onColour={colour => onScore(setRegionColour(score, menu.regionId, colour))}
                    onInstrument={() => setRegionPicker({
                        regionId: menu.regionId, x: menu.x, y: menu.y
                    })}
                    onFollowTrack={() =>
                        onScore(setRegionInstrument(score, menu.regionId, null))}
                    onAudio={menuHit.region.audio
                        ? () => setClipPanel({regionId: menu.regionId, x: menu.x, y: menu.y})
                        : undefined}
                    onDelete={() => {
                        onScore(removeRegions(score, [menu.regionId]));
                        setSelected(EMPTY);
                    }}
                />
            ) : null}

            {picker ? (
                <InstrumentPicker
                    at={picker}
                    onMakeInstrument={onMakeInstrument}
                    resolveLibrary={resolveLibrary}
                    value={tracks.find(t => t.id === picker.trackId)?.instrument
                        ?? {type: 'gm', program: 0}}
                    onChange={instrument => onScore(
                        updateTrack(score, picker.trackId, {instrument})
                    )}
                    onClose={() => setPicker(null)}
                />
            ) : null}

            {ctx ? <ContextMenu menu={ctx} onClose={() => setCtx(null)} /> : null}
            {markerRename ? (
                <MarkerRenameDialog
                    value={markerRename.name}
                    onCancel={() => setMarkerRename(null)}
                    onSubmit={name => {
                        const trimmed = name.trim();
                        if (trimmed) {
                            onScore(updateMarker(score, markerRename.id, {name: trimmed}));
                        }
                        setMarkerRename(null);
                    }}
                />
            ) : null}
        </div>
    );
};

/** 一拍多少像素。判断"拖动了没有"要用像素，不能用拍 —— 缩放一变阈值就变了。 */
const pxPerBeat = (view: TimeViewport): number => {
    const span = view.to - view.from;
    return span > 0 ? view.width / span : 0;
};

export default ArrangeView;
