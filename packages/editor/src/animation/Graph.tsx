import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {LuFilm, LuGrid2X2, LuLayers, LuMinus, LuMoveHorizontal, LuPlus, LuScan, LuSearch} from 'react-icons/lu';
import {AnchorPop} from '@/ui/AnchorPop';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {t} from '@/i18n';
import {AssetThumb} from '@/vm/assetThumbs';
import {costumeKey} from '@/vm/tree';
import {EXIT, newId, type Clip, type Graph as GraphData, type Param, type State, type Transition} from './model';
import {clipOfState, uniqueName} from './shared';
import './graph.css';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

/**
 * 状态图：一张无限画布，照 Unity Animator / Godot 状态机 / xyflow 的手感。
 *
 * - 画布：滚轮绕指针缩放（触控板捏合是 ctrl+滚轮），中键、空格 + 左键拖动平移；空白处左键拖是框选。
 *   每张图的视角在这一页活着时记着（模块级的表），第一次打开是「适应全部」。
 * - 建：空白处双击或右键「新建状态」弹出片段搜索，落在那一点。
 * - 连：节点右边那颗圆点拖出去，松在节点上就是一条转移、松在自己身上是自己到自己；松在空白处弹片段搜索，
 *   新建一个状态并连上（Unreal / Blender 那样）。「任意状态」「入口」两颗也能拖：入口拖到哪个状态，哪个就是入口。
 * - 线：直线，箭头在中间；A→B 和 B→A 各往一边让开；同方向几条画几颗箭头；自己到自己是节点顶上一个小圈。
 *   条件不画在线上，选中后底下的转移列表和右栏去改。任意状态的线只在选中它（或它的线）时画，不然满屏都是。
 * - 键：Delete 删、Ctrl+C / V 复制粘贴（落在指针处）、Ctrl+D 副本、Ctrl+A 全选、F 框住选中的（没选就全部）、
 *   F2 改名、Esc 取消。拖节点按网格吸附，按住 Alt 不吸。撤销、重做归动画页外层（register.tsx），这里不接。
 *
 * 改动一律经 `onEdit`（MachineMode 的 changeGraph），一次手势一步撤销。
 */

const W = 168;
const H = 52;
const SNAP = 10;
const MIN_K = 0.25;
const MAX_K = 2.5;
const PILL = {entry: {w: 72, h: 28}, any: {w: 108, h: 28}, exit: {w: 72, h: 28}};
/** 来回两条线各让开多少（图上单位）。 */
const PAIR_GAP = 7;

export type GraphSel = {kind: 'state'; id: string} | {kind: 'transition'; id: string} | {kind: 'any'} | {kind: 'none'};
/** 多选：右栏只编辑 sel（主选中），这里是框选 / Shift 点出来的整批。 */
export interface GraphPick {
    states: string[];
    transitions: string[];
}
export const EMPTY_PICK: GraphPick = {states: [], transitions: []};

type View = {x: number; y: number; k: number};
/** 每张图的视角（键见 viewKey），页关了再开还在。 */
const VIEWS = new Map<string, View>();
/** 状态的剪贴板：跨图、跨角色都能贴。 */
let clipboard: {states: State[]; transitions: Transition[]} | null = null;

/** 连线的起点：状态 id、任意状态（null）、入口。 */
type LinkFrom = {kind: 'state'; id: string} | {kind: 'any'} | {kind: 'entry'};
type Choice = {kind: 'clip'; clip: string} | {kind: 'blend1d'} | {kind: 'blend2d'} | {kind: 'machine'};

const snap = (v: number, on: boolean): number => (on ? Math.round(v / SNAP) * SNAP : Math.round(v));

/** 从 (cx, cy) 往 (px, py) 走，停在半宽 hw、半高 hh 的框外 pad 处。 */
const rim = (cx: number, cy: number, hw: number, hh: number, px: number, py: number, pad = 4): [number, number] => {
    const dx = px - cx;
    const dy = py - cy;
    const s = Math.min((hw + pad) / Math.max(1e-6, Math.abs(dx)), (hh + pad) / Math.max(1e-6, Math.abs(dy)), 1);
    return [cx + (dx * s), cy + (dy * s)];
};

/** 一颗箭头（三角），尖朝 (ux, uy)。 */
const arrowAt = (mx: number, my: number, ux: number, uy: number, size = 5.5): string => {
    const nx = -uy;
    const ny = ux;
    const tipX = mx + (ux * size);
    const tipY = my + (uy * size);
    const bx = mx - (ux * size * 0.8);
    const by = my - (uy * size * 0.8);
    return `M${tipX},${tipY}L${bx + (nx * size * 0.85)},${by + (ny * size * 0.85)}L${bx - (nx * size * 0.85)},${by - (ny * size * 0.85)}Z`;
};

const typingIn = (el: Element | null): boolean =>
    Boolean(el && (el.closest('input, textarea, select, [contenteditable="true"]') || el.closest('[data-editing="true"]')));

/** 新建转移的默认值，同转移列表的「+ 转移」。 */
const newTransition = (from: string | null, to: string, params: Param[]): Transition => {
    const p = params[0];
    return {id: newId('t'), from, to, when: p ? [{param: p.id, op: '=', value: p.type === 'number' ? 0 : true}] : [],
        timing: p ? 'now' : 'end', start: 'begin', interrupt: true};
};

/* ---------------- 片段搜索浮层 ---------------- */

const ClipPop: React.FC<{
    at: {x: number; y: number};
    opener: Element | null;
    clips: Clip[];
    thumb: (clipName: string) => Any;
    title: string;
    onPick: (c: Choice) => void;
    onClose: () => void;
}> = ({at, opener, clips, thumb, title, onPick, onClose}) => {
    const [q, setQ] = useState('');
    const [active, setActive] = useState(0);
    const list = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    // AnchorPop 量好位置之前是 visibility: hidden，autoFocus 落不上：等它摆好再聚焦
    useEffect(() => {
        const id = requestAnimationFrame(() => input.current?.focus({preventScroll: true}));
        return () => cancelAnimationFrame(id);
    }, []);
    const needle = q.trim().toLowerCase();
    const others: Array<{choice: Choice; label: string; icon: React.ReactNode}> = [
        {choice: {kind: 'blend1d'}, label: t('一维混合'), icon: <LuMoveHorizontal size={14} />},
        {choice: {kind: 'blend2d'}, label: t('二维混合'), icon: <LuGrid2X2 size={14} />},
        {choice: {kind: 'machine'}, label: t('子动画机'), icon: <LuLayers size={14} />}
    ];
    const shownClips = clips.filter(c => !needle || c.name.toLowerCase().includes(needle));
    const shownOthers = others.filter(o => !needle || o.label.toLowerCase().includes(needle));
    const items: Choice[] = [...shownClips.map(c => ({kind: 'clip', clip: c.name}) as Choice), ...shownOthers.map(o => o.choice)];
    const cur = Math.min(active, Math.max(0, items.length - 1));
    useEffect(() => {
        list.current?.querySelector('.is-active')?.scrollIntoView({block: 'nearest'});
    }, [cur, needle]);
    const frameCount = (c: Clip): number => Object.values(c.frames).reduce((n, f) => Math.max(n, f.length), 0);
    return (
        <AnchorPop anchor={{left: at.x, top: at.y, right: at.x, bottom: at.y}} opener={opener} label={title}
            className="sg-pop" width={264} onClose={onClose}>
            <div className="sg-pop-search">
                <LuSearch size={13} />
                <input ref={input} value={q} placeholder={t('搜索片段')} spellCheck={false}
                    onChange={e => {
                        setQ(e.target.value);
                        setActive(0);
                    }}
                    onKeyDown={e => {
                        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                            e.preventDefault();
                            const n = items.length || 1;
                            setActive((cur + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
                        } else if (e.key === 'Enter' && items[cur]) {
                            e.preventDefault();
                            onPick(items[cur]);
                        } else if (e.key === 'Escape') {
                            onClose();
                        }
                    }} />
            </div>
            <div className="sg-pop-list" ref={list}>
                {clips.length ? <div className="anchor-pop-title">{t('片段', {_: '动画'})}</div> : null}
                {clips.length === 0 ? <div className="sg-pop-empty">{t('还没有片段')}</div> : null}
                {clips.length > 0 && shownClips.length === 0 ? <div className="sg-pop-empty">{t('没有匹配的片段')}</div> : null}
                {shownClips.map((c, i) => {
                    const costume = thumb(c.name);
                    return (
                        <button type="button" key={c.id} className={`sg-pop-row${cur === i ? ' is-active' : ''}`}
                            onPointerEnter={() => setActive(i)}
                            onClick={() => onPick({kind: 'clip', clip: c.name})}>
                            <span className="sg-pop-thumb">{costume ? <AssetThumb asset={costume.asset} size={64} /> : <LuFilm size={13} />}</span>
                            <span className="sg-pop-name">{c.name}</span>
                            <span className="sg-pop-meta">{t('{n} 帧', {n: frameCount(c)})}</span>
                        </button>
                    );
                })}
                {shownOthers.length ? <div className="anchor-pop-title">{t('其它')}</div> : null}
                {shownOthers.map((o, j) => {
                    const i = shownClips.length + j;
                    return (
                        <button type="button" key={o.choice.kind} className={`sg-pop-row${cur === i ? ' is-active' : ''}`}
                            onPointerEnter={() => setActive(i)}
                            onClick={() => onPick(o.choice)}>
                            <span className={`sg-pop-thumb is-${o.choice.kind === 'machine' ? 'machine' : 'blend'}`}>{o.icon}</span>
                            <span className="sg-pop-name">{o.label}</span>
                        </button>
                    );
                })}
            </div>
        </AnchorPop>
    );
};

/* ---------------- 状态图 ---------------- */

export const Graph: React.FC<{
    target: Any;
    graph: GraphData;
    params: Param[];
    clips: Clip[];
    /** 子动画机里面：画「出口」。 */
    isSub: boolean;
    /** 记视角用：哪只角色、哪个物体、哪一层、哪个子动画机（换图时宿主拿它当 key 重挂）。 */
    viewKey: string;
    firstFrame: (clipName: string) => string | null;
    sel: GraphSel;
    pick: GraphPick;
    /** 这一层此刻在哪个状态（试一试 / 运行中）。 */
    current: string | null;
    /** 当前状态的片段这一遍播到哪（0–1），不知道是 null。 */
    progress: number | null;
    lastEdge: string | null;
    readOnly: boolean;
    onSelect: (s: GraphSel, pick?: GraphPick) => void;
    onEdit: (fn: (g: GraphData) => GraphData, label: string, key?: string) => void;
    /** 双击子动画机：进去。 */
    onOpen: (id: string) => void;
    openMenu: (at: {x: number; y: number}, items: ContextMenuItem[]) => void;
}> = ({target, graph, params, clips, isSub, viewKey, firstFrame, sel, pick, current, progress, lastEdge, readOnly,
    onSelect, onEdit: editRaw, onOpen, openMenu}) => {
    const root = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({w: 0, h: 0});
    const [view, setViewState] = useState<View | null>(() => VIEWS.get(viewKey) ?? null);
    const viewRef = useRef(view);
    viewRef.current = view;
    const setView = (v: View): void => {
        VIEWS.set(viewKey, v);
        viewRef.current = v;
        setViewState(v);
    };
    /** 拖着的那批状态的偏移。松手后 done，等新位置真的到了（graph 换了）再清，不然中间会闪回原位一帧。 */
    const [moving, setMoving] = useState<{ids: string[]; dx: number; dy: number; done?: boolean} | null>(null);
    useLayoutEffect(() => {
        setMoving(m => (m?.done ? null : m));
    }, [graph]);
    const [box, setBox] = useState<{x0: number; y0: number; x1: number; y1: number} | null>(null);
    const [link, setLink] = useState<{from: LinkFrom; x: number; y: number; over: string | null; sticky: boolean} | null>(null);
    const [pop, setPop] = useState<{client: {x: number; y: number}; gx: number; gy: number; from: LinkFrom | null} | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [panning, setPanning] = useState(false);
    const [space, setSpace] = useState(false);
    const [hoverAny, setHoverAny] = useState(false);
    const pointer = useRef<{gx: number; gy: number; inside: boolean}>({gx: 0, gy: 0, inside: false});

    useLayoutEffect(() => {
        const el = root.current;
        if (!el) {
            return undefined;
        }
        const ro = new ResizeObserver(() => setSize({w: el.clientWidth, h: el.clientHeight}));
        ro.observe(el);
        setSize({w: el.clientWidth, h: el.clientHeight});
        return () => ro.disconnect();
    }, []);

    const costumes: Any[] = target?.sprite?.costumes ?? [];
    const byName = useMemo(() => new Map(costumes.map(c => [costumeKey(c), c])), [costumes]);
    const thumbOf = (clipName: string): Any => {
        const full = firstFrame(clipName);
        return full ? byName.get(full) ?? null : null;
    };

    /* ---------- 几何 ---------- */

    const byId = new Map(graph.states.map(s => [s.id, s]));
    const posOf = (s: State): [number, number] =>
        (moving && moving.ids.includes(s.id) ? [s.x + moving.dx, s.y + moving.dy] : [s.x, s.y]);
    const xs = graph.states.map(s => s.x);
    const ys = graph.states.map(s => s.y);
    const minX = xs.length ? Math.min(...xs) : 0;
    const maxX = xs.length ? Math.max(...xs) : 0;
    const minY = ys.length ? Math.min(...ys) : 0;
    const maxY = ys.length ? Math.max(...ys) : 0;
    const entry = byId.get(graph.entry) ?? graph.states[0];
    // 入口放在整张图的左边、和入口状态同一行：放在入口状态紧左边的话，左边有别的状态时会挤进线堆里
    // 三颗的默认位置按状态的范围算（不算拖动中的偏移）；第一次改图时连同改动一起存下来，之后固定不动
    const pins = graph.pins ?? {};
    const entryPos: [number, number] = pins.entry ?? (entry ? [minX - (W / 2) - 86, entry.y] : [0, 0]);
    const anyPos: [number, number] = pins.any ?? [minX - (W / 2) - 60, minY - (H / 2) - 64];
    const exitPos: [number, number] = pins.exit ?? [maxX + (W / 2) + 100, (minY + maxY) / 2];
    const onEdit = (fn: (g: GraphData) => GraphData, label: string, key?: string): void =>
        editRaw(g => fn(g.pins?.entry && g.pins.any && g.pins.exit ? g : {...g, pins: {entry: entryPos, any: anyPos, exit: exitPos, ...g.pins}}), label, key);

    const fitTo = (ids: string[] | null): void => {
        if (size.w === 0) {
            return;
        }
        const list = ids ? graph.states.filter(s => ids.includes(s.id)) : graph.states;
        if (!list.length) {
            return;
        }
        let x0 = Math.min(...list.map(s => s.x)) - (W / 2);
        let x1 = Math.max(...list.map(s => s.x)) + (W / 2);
        let y0 = Math.min(...list.map(s => s.y)) - (H / 2);
        let y1 = Math.max(...list.map(s => s.y)) + (H / 2);
        if (!ids) {
            x0 = Math.min(x0, anyPos[0] - (PILL.any.w / 2), entryPos[0] - (PILL.entry.w / 2));
            y0 = Math.min(y0, anyPos[1] - (PILL.any.h / 2));
            if (isSub) {
                x1 = Math.max(x1, exitPos[0] + (PILL.exit.w / 2));
            }
        }
        const pad = 56;
        const k = Math.max(MIN_K, Math.min(1, (size.w - (pad * 2)) / Math.max(1, x1 - x0), (size.h - (pad * 2)) / Math.max(1, y1 - y0)));
        setView({k, x: (size.w / 2) - (((x0 + x1) / 2) * k), y: (size.h / 2) - (((y0 + y1) / 2) * k)});
    };

    // 第一次打开（这张图没记过视角）：量好尺寸后适应全部
    useLayoutEffect(() => {
        if (!view && size.w > 0) {
            fitTo(null);
        }
    });

    const v: View = view ?? {x: 0, y: 0, k: 1};
    const toGraph = (clientX: number, clientY: number): [number, number] => {
        const r = root.current?.getBoundingClientRect();
        const cv = viewRef.current ?? v;
        return [((clientX - (r?.left ?? 0)) - cv.x) / cv.k, ((clientY - (r?.top ?? 0)) - cv.y) / cv.k];
    };
    const zoomAround = (k: number, sx: number, sy: number): void => {
        const cv = viewRef.current ?? v;
        const nk = Math.max(MIN_K, Math.min(MAX_K, k));
        const gx = (sx - cv.x) / cv.k;
        const gy = (sy - cv.y) / cv.k;
        setView({k: nk, x: sx - (gx * nk), y: sy - (gy * nk)});
    };

    // 滚轮要能 preventDefault：自己挂一个非被动的监听
    useEffect(() => {
        const el = root.current;
        if (!el) {
            return undefined;
        }
        const onWheel = (e: WheelEvent): void => {
            if ((e.target as Element).closest?.('.sg-tools')) {
                return;
            }
            e.preventDefault();
            const cv = viewRef.current;
            if (!cv) {
                return;
            }
            const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
            const r = el.getBoundingClientRect();
            // 触控板捏合是 ctrl+滚轮，一下的量很小，给大一点的系数
            const factor = Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0016));
            zoomAround(cv.k * factor, e.clientX - r.left, e.clientY - r.top);
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /* ---------- 选中 ---------- */

    const pickedStates = new Set(pick.states);
    if (sel.kind === 'state') {
        pickedStates.add(sel.id);
    }
    const pickedTrs = new Set(pick.transitions);
    if (sel.kind === 'transition') {
        pickedTrs.add(sel.id);
    }
    const selectOnly = (s: GraphSel): void => onSelect(s, {
        states: s.kind === 'state' ? [s.id] : [],
        transitions: s.kind === 'transition' ? [s.id] : []
    });
    const selectMany = (states: string[], transitions: string[]): void => {
        let primary: GraphSel = {kind: 'none'};
        if (states.length + transitions.length === 1) {
            primary = states.length ? {kind: 'state', id: states[0]} : {kind: 'transition', id: transitions[0]};
        } else if (sel.kind === 'state' && states.includes(sel.id)) {
            primary = sel;
        } else if (sel.kind === 'transition' && transitions.includes(sel.id)) {
            primary = sel;
        }
        onSelect(primary, {states, transitions});
    };
    const hasPick = pickedStates.size + pickedTrs.size > 0;

    /* ---------- 改动 ---------- */

    const makeState = (c: Choice, gx: number, gy: number, used: string[]): State => {
        const id = newId('s');
        const x = snap(gx, true);
        const y = snap(gy, true);
        const first = clips[0]?.name ?? '';
        if (c.kind === 'clip') {
            return {id, name: uniqueName(c.clip || t('状态'), used), clip: c.clip, x, y};
        }
        if (c.kind === 'machine') {
            const inner: State = {id: newId('s'), name: first || t('状态'), clip: first, x: 300, y: 200};
            return {id, name: uniqueName(t('子动画机'), used), kind: 'machine', clip: first, x, y,
                sub: {entry: inner.id, states: [inner], transitions: []}};
        }
        const nums = params.filter(p => p.type === 'number');
        const bx = nums[0]?.id ?? '';
        const by = nums[1]?.id ?? bx;
        return {id, name: uniqueName(t('混合空间'), used), kind: c.kind, clip: first, x, y,
            blend: {x: bx, ...(c.kind === 'blend2d' ? {y: by} : {}), points: [{x: 0, y: 0, clip: first}]}};
    };

    /** 新建状态（落在 gx, gy），有起点就连上。 */
    const create = (c: Choice, gx: number, gy: number, from: LinkFrom | null): void => {
        const s = makeState(c, gx, gy, graph.states.map(x => x.name));
        const tr = from && from.kind !== 'entry' ? newTransition(from.kind === 'any' ? null : from.id, s.id, params) : null;
        onEdit(g => ({
            ...g,
            states: [...g.states, s],
            transitions: tr ? [...g.transitions, tr] : g.transitions,
            entry: from?.kind === 'entry' ? s.id : g.entry
        }), tr ? t('新建状态并连线') : t('新建状态'));
        if (tr) {
            onSelect({kind: 'transition', id: tr.id}, {states: [], transitions: [tr.id]});
        } else {
            selectOnly({kind: 'state', id: s.id});
        }
    };

    const connect = (from: LinkFrom, to: string): void => {
        if (readOnly) {
            return;
        }
        if (from.kind === 'entry') {
            if (to !== EXIT && to !== graph.entry) {
                onEdit(g => ({...g, entry: to}), t('设为入口'));
                selectOnly({kind: 'state', id: to});
            }
            return;
        }
        const tr = newTransition(from.kind === 'any' ? null : from.id, to, params);
        onEdit(g => ({...g, transitions: [...g.transitions, tr]}), t('新建转移'));
        onSelect({kind: 'transition', id: tr.id}, {states: [], transitions: [tr.id]});
    };

    const removePicked = (): void => {
        if (readOnly || !hasPick) {
            return;
        }
        const ss = new Set(pickedStates);
        const ts = new Set(pickedTrs);
        onEdit(g => {
            let states = g.states.filter(s => !ss.has(s.id));
            if (!states.length) {
                // 一张图至少留一个状态：全选删除时留下入口
                states = [g.states.find(s => s.id === g.entry) ?? g.states[0]];
            }
            const keep = new Set(states.map(s => s.id));
            const transitions = g.transitions.filter(x => !ts.has(x.id) &&
                (x.from === null || keep.has(x.from)) && (x.to === EXIT || keep.has(x.to)));
            return {...g, states, transitions, entry: keep.has(g.entry) ? g.entry : states[0].id};
        }, ss.size ? t('删除状态') : t('删除转移'));
        onSelect({kind: 'none'}, EMPTY_PICK);
    };

    const copyPicked = (): boolean => {
        const states = graph.states.filter(s => pickedStates.has(s.id));
        if (!states.length) {
            return false;
        }
        const ids = new Set(states.map(s => s.id));
        clipboard = {
            states: JSON.parse(JSON.stringify(states)),
            transitions: JSON.parse(JSON.stringify(graph.transitions.filter(x => x.from !== null && ids.has(x.from) &&
                (ids.has(x.to) || x.to === EXIT))))
        };
        return true;
    };

    /** 贴到 (gx, gy)：这批的中心落在那里。 */
    const paste = (gx: number, gy: number): void => {
        if (readOnly || !clipboard?.states.length) {
            return;
        }
        const src = clipboard;
        const cx = src.states.reduce((n, s) => n + s.x, 0) / src.states.length;
        const cy = src.states.reduce((n, s) => n + s.y, 0) / src.states.length;
        const used = graph.states.map(s => s.name);
        const map = new Map<string, string>();
        const states: State[] = src.states.map(s => {
            const id = newId('s');
            map.set(s.id, id);
            // 「蹲2」再贴一份是「蹲3」，不是「蹲22」
            const name = uniqueName(s.name.replace(/\d+$/, '') || s.name, used);
            used.push(name);
            return {...JSON.parse(JSON.stringify(s)), id, name, x: snap(s.x - cx + gx, true), y: snap(s.y - cy + gy, true)};
        });
        const transitions: Transition[] = src.transitions
            .filter(x => x.to !== EXIT || isSub)
            .map(x => ({...JSON.parse(JSON.stringify(x)), id: newId('t'), from: map.get(x.from as string) ?? null,
                to: x.to === EXIT ? EXIT : map.get(x.to) ?? x.to}));
        onEdit(g => ({...g, states: [...g.states, ...states], transitions: [...g.transitions, ...transitions]}), t('粘贴状态'));
        selectMany(states.map(s => s.id), []);
    };

    const pasteAtPointer = (): void => {
        const p = pointer.current;
        if (p.inside) {
            paste(p.gx, p.gy);
        } else {
            const cv = viewRef.current ?? v;
            paste(((size.w / 2) - cv.x) / cv.k, ((size.h / 2) - cv.y) / cv.k);
        }
    };

    const duplicate = (): void => {
        if (readOnly || !copyPicked() || !clipboard) {
            return;
        }
        const cx = clipboard.states.reduce((n, s) => n + s.x, 0) / clipboard.states.length;
        const cy = clipboard.states.reduce((n, s) => n + s.y, 0) / clipboard.states.length;
        paste(cx + 40, cy + 40);
    };

    const reverse = (id: string): void => {
        const tr = graph.transitions.find(x => x.id === id);
        if (readOnly || !tr || tr.from === null || tr.to === EXIT || tr.from === tr.to) {
            return;
        }
        onEdit(g => ({...g, transitions: g.transitions.map(x => (x.id === id ? {...x, from: x.to, to: x.from as string} : x))}), t('反向转移'));
    };

    const commitRename = (id: string, name: string): void => {
        setRenaming(null);
        const s = byId.get(id);
        const next = name.trim();
        if (readOnly || !s || !next || next === s.name) {
            return;
        }
        onEdit(g => ({...g, states: g.states.map(x => (x.id === id ? {...x, name: uniqueName(next, g.states.filter(y => y.id !== id).map(y => y.name))} : x))}),
            t('重命名状态'));
    };

    /* ---------- 指针 ---------- */

    const focusRoot = (): void => {
        if (root.current && !root.current.contains(document.activeElement)) {
            root.current.focus({preventScroll: true});
        }
    };

    const startPan = (e: React.PointerEvent): void => {
        e.preventDefault();
        const sx = e.clientX;
        const sy = e.clientY;
        const start = viewRef.current ?? v;
        setPanning(true);
        const move = (ev: PointerEvent): void => setView({...start, x: start.x + ev.clientX - sx, y: start.y + ev.clientY - sy});
        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            setPanning(false);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
    };

    /** 指针下是哪个能连的目标：状态 id、EXIT，或 null。 */
    const targetAt = (clientX: number, clientY: number, from: LinkFrom): string | null => {
        const el = document.elementFromPoint(clientX, clientY)?.closest('[data-sg-node]') as HTMLElement | null;
        const id = el && root.current?.contains(el) ? el.dataset.sgNode ?? null : null;
        if (!id) {
            return null;
        }
        if (id === EXIT) {
            return from.kind === 'state' && isSub ? EXIT : null;
        }
        if (from.kind === 'entry' && id === graph.entry) {
            return null;
        }
        return byId.has(id) ? id : null;
    };

    const finishLink = (from: LinkFrom, clientX: number, clientY: number): void => {
        setLink(null);
        const over = targetAt(clientX, clientY, from);
        if (over) {
            connect(from, over);
            return;
        }
        const r = root.current?.getBoundingClientRect();
        const inside = r && clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
        const onSomething = (document.elementFromPoint(clientX, clientY) as Element | null)?.closest('[data-sg-node], .sg-pill, .sg-tools');
        if (inside && !onSomething && !readOnly) {
            const [gx, gy] = toGraph(clientX, clientY);
            setPop({client: {x: clientX, y: clientY}, gx, gy, from});
        }
    };

    const startLink = (from: LinkFrom, clientX: number, clientY: number, sticky: boolean): void => {
        if (readOnly) {
            return;
        }
        const [gx, gy] = toGraph(clientX, clientY);
        setLink({from, x: gx, y: gy, over: null, sticky});
        const move = (ev: PointerEvent): void => {
            const [x, y] = toGraph(ev.clientX, ev.clientY);
            setLink(l => (l ? {...l, x, y, over: targetAt(ev.clientX, ev.clientY, from)} : l));
        };
        const stop = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointerdown', down, true);
            window.removeEventListener('keydown', key, true);
        };
        const up = (ev: PointerEvent): void => {
            if (sticky) {
                return;
            }
            stop();
            finishLink(from, ev.clientX, ev.clientY);
        };
        // 菜单里「从这里连线」：线跟着指针走，下一次点哪就连哪
        const down = (ev: PointerEvent): void => {
            if (!sticky) {
                return;
            }
            ev.preventDefault();
            ev.stopPropagation();
            stop();
            if (ev.button === 0) {
                finishLink(from, ev.clientX, ev.clientY);
            } else {
                setLink(null);
            }
        };
        const key = (ev: KeyboardEvent): void => {
            if (ev.key === 'Escape') {
                ev.stopPropagation();
                stop();
                setLink(null);
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointerdown', down, true);
        window.addEventListener('keydown', key, true);
    };

    const onRootDown = (e: React.PointerEvent): void => {
        if ((e.target as Element).closest('.sg-tools, input')) {
            return;
        }
        focusRoot();
        if (e.button === 1 || (e.button === 0 && space)) {
            startPan(e);
            return;
        }
        if (e.button !== 0) {
            return;
        }
        // 能走到这里的左键都落在空白处（节点、线、圆点自己拦了）：框选
        const r = root.current?.getBoundingClientRect();
        if (!r) {
            return;
        }
        const additive = e.shiftKey || e.ctrlKey || e.metaKey;
        const base = additive ? {states: [...pickedStates], transitions: [...pickedTrs]} : EMPTY_PICK;
        const x0 = e.clientX - r.left;
        const y0 = e.clientY - r.top;
        let moved = false;
        const move = (ev: PointerEvent): void => {
            const x1 = ev.clientX - r.left;
            const y1 = ev.clientY - r.top;
            if (!moved && Math.abs(x1 - x0) + Math.abs(y1 - y0) < 4) {
                return;
            }
            moved = true;
            setBox({x0, y0, x1, y1});
        };
        const up = (ev: PointerEvent): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            setBox(null);
            if (!moved) {
                if (!additive) {
                    onSelect({kind: 'none'}, EMPTY_PICK);
                }
                return;
            }
            const cv = viewRef.current ?? v;
            const [ax, ay] = [(Math.min(x0, ev.clientX - r.left) - cv.x) / cv.k, (Math.min(y0, ev.clientY - r.top) - cv.y) / cv.k];
            const [bx, by] = [(Math.max(x0, ev.clientX - r.left) - cv.x) / cv.k, (Math.max(y0, ev.clientY - r.top) - cv.y) / cv.k];
            const hit = graph.states.filter(s => s.x + (W / 2) >= ax && s.x - (W / 2) <= bx && s.y + (H / 2) >= ay && s.y - (H / 2) <= by)
                .map(s => s.id);
            const inBox = new Set(hit);
            const trs = graph.transitions.filter(x => x.from !== null && inBox.has(x.from) && inBox.has(x.to)).map(x => x.id);
            selectMany([...new Set([...base.states, ...hit])], [...new Set([...base.transitions, ...trs])]);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
    };

    const onNodeDown = (e: React.PointerEvent, s: State): void => {
        if (e.button === 1 || (e.button === 0 && space)) {
            return; // 冒泡到画布去平移
        }
        e.stopPropagation();
        if (e.button !== 0 || renaming === s.id) {
            return;
        }
        focusRoot();
        const additive = e.shiftKey || e.ctrlKey || e.metaKey;
        let ids: string[];
        let collapse = false;
        if (additive) {
            if (pickedStates.has(s.id)) {
                selectMany([...pickedStates].filter(x => x !== s.id), [...pickedTrs]);
                return;
            }
            ids = [...pickedStates, s.id];
            onSelect({kind: 'state', id: s.id}, {states: ids, transitions: [...pickedTrs]});
        } else if (pickedStates.has(s.id)) {
            ids = [...pickedStates];
            collapse = ids.length > 1 || pickedTrs.size > 0;
        } else {
            ids = [s.id];
            selectOnly({kind: 'state', id: s.id});
        }
        if (readOnly) {
            return;
        }
        const sx = e.clientX;
        const sy = e.clientY;
        let moved = false;
        let last = {dx: 0, dy: 0};
        const move = (ev: PointerEvent): void => {
            const k = (viewRef.current ?? v).k;
            const rx = (ev.clientX - sx) / k;
            const ry = (ev.clientY - sy) / k;
            if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 4) {
                return;
            }
            moved = true;
            // 吸附按抓着的那个节点算，整批一起平移，相对位置不变
            const on = !ev.altKey;
            last = {dx: snap(s.x + rx, on) - s.x, dy: snap(s.y + ry, on) - s.y};
            setMoving({ids, ...last});
        };
        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            if (moved && (last.dx || last.dy)) {
                setMoving(m => (m ? {...m, done: true} : null));
                // 万一没写进去（只读、被拒），别一直挂着偏移
                setTimeout(() => setMoving(m => (m?.done ? null : m)), 600);
            } else {
                setMoving(null);
            }
            if (moved) {
                if (last.dx || last.dy) {
                    const set = new Set(ids);
                    onEdit(g => ({...g, states: g.states.map(x => (set.has(x.id) ? {...x, x: x.x + last.dx, y: x.y + last.dy} : x))}),
                        t('移动状态'));
                }
            } else if (collapse) {
                selectOnly({kind: 'state', id: s.id});
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
    };

    /** 任意状态、入口两颗：点一下是选中，拖出去是连线。 */
    const onPillDown = (e: React.PointerEvent, from: LinkFrom): void => {
        if (e.button === 1 || (e.button === 0 && space)) {
            return;
        }
        e.stopPropagation();
        if (e.button !== 0) {
            return;
        }
        focusRoot();
        const sx = e.clientX;
        const sy = e.clientY;
        const move = (ev: PointerEvent): void => {
            if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) >= 4) {
                done();
                startLink(from, ev.clientX, ev.clientY, false);
            }
        };
        const up = (): void => {
            done();
            if (from.kind === 'any') {
                onSelect({kind: 'any'}, EMPTY_PICK);
            } else if (entry) {
                selectOnly({kind: 'state', id: entry.id});
            }
        };
        const done = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    const onEdgeDown = (e: React.PointerEvent, ids: string[]): void => {
        if (e.button === 1 || (e.button === 0 && space)) {
            return;
        }
        e.stopPropagation();
        if (e.button !== 0) {
            return;
        }
        focusRoot();
        if (e.shiftKey || e.ctrlKey || e.metaKey) {
            const on = ids.some(id => pickedTrs.has(id));
            const next = on ? [...pickedTrs].filter(x => !ids.includes(x)) : [...pickedTrs, ids[0]];
            selectMany([...pickedStates], next);
            return;
        }
        // 同方向好几条叠在一根线上：再点一下换下一条
        const at = sel.kind === 'transition' ? ids.indexOf(sel.id) : -1;
        selectOnly({kind: 'transition', id: ids[(at + 1) % ids.length]});
    };

    /* ---------- 菜单 ---------- */

    const canvasMenu = (clientX: number, clientY: number): void => {
        const [gx, gy] = toGraph(clientX, clientY);
        openMenu({x: clientX, y: clientY}, [
            {label: t('新建状态'), hint: t('双击'), disabled: readOnly,
                onClick: () => setPop({client: {x: clientX, y: clientY}, gx, gy, from: null})},
            {label: t('新建混合空间'), disabled: readOnly, children: [
                {label: t('一维混合'), onClick: () => create({kind: 'blend1d'}, gx, gy, null)},
                {label: t('二维混合'), onClick: () => create({kind: 'blend2d'}, gx, gy, null)}
            ]},
            {label: t('新建子动画机'), disabled: readOnly, onClick: () => create({kind: 'machine'}, gx, gy, null)},
            {label: t('粘贴'), hint: 'Ctrl+V', disabled: readOnly || !clipboard?.states.length, border: true, onClick: () => paste(gx, gy)},
            {label: t('全选'), hint: 'Ctrl+A', onClick: () => selectMany(graph.states.map(s => s.id), graph.transitions.map(x => x.id))},
            {label: t('适应全部'), hint: 'F', onClick: () => fitTo(null)}
        ]);
    };

    const nodeMenu = (clientX: number, clientY: number, s: State): void => {
        const inPick = pickedStates.has(s.id);
        if (!inPick) {
            selectOnly({kind: 'state', id: s.id});
        }
        const many = inPick && pickedStates.size + pickedTrs.size > 1;
        openMenu({x: clientX, y: clientY}, [
            ...(s.kind === 'machine' ? [{label: t('打开子动画机'), hint: t('双击'), onClick: () => onOpen(s.id)}] : []),
            {label: t('从这里连线'), disabled: readOnly, onClick: () => startLink({kind: 'state', id: s.id}, clientX, clientY, true)},
            {label: t('设为入口'), disabled: readOnly || graph.entry === s.id, onClick: () => onEdit(g => ({...g, entry: s.id}), t('设为入口'))},
            {label: t('重命名'), hint: 'F2', disabled: readOnly, onClick: () => setRenaming(s.id)},
            {label: t('复制'), hint: 'Ctrl+C', border: true, onClick: () => {
                if (!inPick) {
                    clipboard = {states: [JSON.parse(JSON.stringify(s))], transitions: []};
                } else {
                    copyPicked();
                }
            }},
            {label: t('制作副本'), hint: 'Ctrl+D', disabled: readOnly, onClick: () => {
                if (!inPick) {
                    clipboard = {states: [JSON.parse(JSON.stringify(s))], transitions: []};
                    paste(s.x + 40, s.y + 40);
                } else {
                    duplicate();
                }
            }},
            {label: many ? t('删除 {n} 项', {n: pickedStates.size + pickedTrs.size}) : t('删除'), hint: 'Delete', dangerous: true,
                disabled: readOnly || (!many && graph.states.length <= 1),
                onClick: () => {
                    if (inPick) {
                        removePicked();
                    } else {
                        onEdit(g => {
                            const states = g.states.filter(x => x.id !== s.id);
                            return {...g, states, entry: g.entry === s.id ? states[0].id : g.entry,
                                transitions: g.transitions.filter(x => x.from !== s.id && x.to !== s.id)};
                        }, t('删除状态'));
                        onSelect({kind: 'none'}, EMPTY_PICK);
                    }
                }}
        ]);
    };

    const edgeMenu = (clientX: number, clientY: number, id: string): void => {
        const tr = graph.transitions.find(x => x.id === id);
        if (!tr) {
            return;
        }
        selectOnly({kind: 'transition', id});
        openMenu({x: clientX, y: clientY}, [
            {label: t('反向'), disabled: readOnly || tr.from === null || tr.to === EXIT || tr.from === tr.to, onClick: () => reverse(id)},
            {label: t('删除转移'), hint: 'Delete', dangerous: true, disabled: readOnly, onClick: () => {
                onEdit(g => ({...g, transitions: g.transitions.filter(x => x.id !== id)}), t('删除转移'));
                onSelect({kind: 'none'}, EMPTY_PICK);
            }}
        ]);
    };

    /* ---------- 键盘 ---------- */

    // 读最新的闭包（菜单、浮层回调里也会调到）
    const keys = useRef<(e: KeyboardEvent) => boolean>(() => false);
    keys.current = (e: KeyboardEvent): boolean => {
        const ctrl = e.ctrlKey || e.metaKey;
        const k = e.key.toLowerCase();
        if (k === 'delete' || k === 'backspace') {
            if (!hasPick || readOnly) {
                return false;
            }
            removePicked();
            return true;
        }
        if (ctrl && k === 'c') {
            return copyPicked();
        }
        if (ctrl && k === 'v') {
            if (!clipboard?.states.length || readOnly) {
                return false;
            }
            pasteAtPointer();
            return true;
        }
        if (ctrl && k === 'd') {
            duplicate();
            return true;
        }
        if (ctrl && k === 'a') {
            selectMany(graph.states.map(s => s.id), graph.transitions.map(x => x.id));
            return true;
        }
        if (!ctrl && !e.altKey && k === 'f') {
            fitTo(pickedStates.size ? [...pickedStates] : null);
            return true;
        }
        if (k === 'f2' && sel.kind === 'state' && !readOnly) {
            setRenaming(sel.id);
            return true;
        }
        if (k === 'escape') {
            if (!hasPick && sel.kind === 'none') {
                return false;
            }
            onSelect({kind: 'none'}, EMPTY_PICK);
            return true;
        }
        return false;
    };
    /*
     * 键接在画布自己的元素上（动画页容器写了 data-rig-keys="off"，装配的键表进不来）。撤销、重做归 register.tsx 外面
     * 那一层统一接，这里不碰，不然一次按键撤两步。
     */
    const onKeyDown = (e: React.KeyboardEvent): void => {
        if (typingIn(e.target as Element)) {
            return;
        }
        if (e.key === ' ') {
            e.preventDefault();
            setSpace(true);
            return;
        }
        if (keys.current(e.nativeEvent)) {
            e.preventDefault();
            e.stopPropagation();
        }
    };
    useEffect(() => {
        const up = (e: KeyboardEvent): void => {
            if (e.key === ' ') {
                setSpace(false);
            }
        };
        const blur = (): void => setSpace(false);
        window.addEventListener('keyup', up, true);
        window.addEventListener('blur', blur);
        return () => {
            window.removeEventListener('keyup', up, true);
            window.removeEventListener('blur', blur);
        };
    }, []);

    /* ---------- 画 ---------- */

    const showAny = sel.kind === 'any' || hoverAny || link?.from.kind === 'any' ||
        graph.transitions.some(x => x.from === null && pickedTrs.has(x.id));
    const linkFromState = link?.from.kind === 'state' ? link.from.id : null;

    // 同一对 from→to 归成一根线
    type Group = {key: string; from: string | null; to: string; ids: string[]};
    const groups = new Map<string, Group>();
    for (const x of graph.transitions) {
        const key = `${x.from ?? '*'}>${x.to}`;
        const g0 = groups.get(key);
        if (g0) {
            g0.ids.push(x.id);
        } else {
            groups.set(key, {key, from: x.from, to: x.to, ids: [x.id]});
        }
    }

    const rectOf = (id: string): {c: [number, number]; hw: number; hh: number} | null => {
        if (id === EXIT) {
            return isSub ? {c: exitPos, hw: PILL.exit.w / 2, hh: PILL.exit.h / 2} : null;
        }
        const s = byId.get(id);
        return s ? {c: posOf(s), hw: W / 2, hh: H / 2} : null;
    };

    // 缩小时箭头别跟着缩没了：图上尺寸按缩放补回来一些
    const arrowSize = 5.5 * Math.min(1.8, Math.max(1, 1 / v.k));
    const arrows = (ax: number, ay: number, bx: number, by: number, n: number): string => {
        const len = Math.hypot(bx - ax, by - ay) || 1;
        const ux = (bx - ax) / len;
        const uy = (by - ay) / len;
        const mx = (ax + bx) / 2;
        const my = (ay + by) / 2;
        const count = Math.min(3, n);
        let d = '';
        for (let i = 0; i < count; i++) {
            const o = (i - ((count - 1) / 2)) * arrowSize * 1.6;
            d += arrowAt(mx + (ux * o), my + (uy * o), ux, uy, arrowSize);
        }
        return d;
    };

    const edgeClass = (ids: string[], extra: string): string => {
        const on = ids.some(id => pickedTrs.has(id));
        const last = lastEdge !== null && ids.includes(lastEdge);
        return `sg-edge${extra}${on ? ' is-on' : ''}${last ? ' is-last' : ''}`;
    };

    const drawGroup = (gr: Group): React.ReactNode => {
        const dest = rectOf(gr.to);
        if (!dest) {
            return null;
        }
        const hoverProps = {
            onPointerDown: (e: React.PointerEvent) => onEdgeDown(e, gr.ids),
            onContextMenu: (e: React.MouseEvent) => {
                e.preventDefault();
                e.stopPropagation();
                const id = sel.kind === 'transition' && gr.ids.includes(sel.id) ? sel.id : gr.ids[0];
                edgeMenu(e.clientX, e.clientY, id);
            }
        };
        const dimmed = sel.kind === 'state' && gr.from !== sel.id && gr.to !== sel.id ? ' is-dim' : '';
        const out = sel.kind === 'state' && gr.from === sel.id ? ' is-out' : '';
        // 自己到自己：节点右上角一个小圈
        if (gr.from !== null && gr.from === gr.to) {
            const [cx, cy] = dest.c;
            const top = cy - (H / 2);
            const x1 = cx + (W / 2) - 52;
            const x2 = cx + (W / 2) - 20;
            const d = `M${x1},${top}C${x1 - 6},${top - 36} ${x2 + 6},${top - 36} ${x2},${top}`;
            const ax = (x1 + x2) / 2;
            const ay = top - 27;
            return (
                <g key={gr.key} className={edgeClass(gr.ids, `${dimmed}${out} is-self`)} {...hoverProps}>
                    <path className="sg-edge-hit" d={d} />
                    <path className="sg-edge-line" d={d} />
                    <path className="sg-edge-arrow" d={arrows(ax - 1, ay, ax + 1, ay, gr.ids.length)} />
                </g>
            );
        }
        let src: {c: [number, number]; hw: number; hh: number};
        if (gr.from === null) {
            src = {c: anyPos, hw: PILL.any.w / 2, hh: PILL.any.h / 2};
        } else {
            const r = rectOf(gr.from);
            if (!r) {
                return null;
            }
            src = r;
        }
        const [ax0, ay0] = src.c;
        const [bx0, by0] = dest.c;
        const len = Math.hypot(bx0 - ax0, by0 - ay0) || 1;
        const both = gr.from !== null && groups.has(`${gr.to}>${gr.from}`);
        const off = both ? PAIR_GAP : 0;
        const nx = (-(by0 - ay0) / len) * off;
        const ny = ((bx0 - ax0) / len) * off;
        const [ax, ay] = rim(ax0 + nx, ay0 + ny, src.hw, src.hh, bx0 + nx, by0 + ny);
        const [bx, by] = rim(bx0 + nx, by0 + ny, dest.hw, dest.hh, ax0 + nx, ay0 + ny);
        const d = `M${ax},${ay}L${bx},${by}`;
        return (
            <g key={gr.key} className={edgeClass(gr.ids, `${dimmed}${out}${gr.from === null ? ' is-any' : ''}`)} {...hoverProps}>
                <path className="sg-edge-hit" d={d} />
                <path className="sg-edge-line" d={d} />
                <path className="sg-edge-arrow" d={arrows(ax, ay, bx, by, gr.ids.length)} />
            </g>
        );
    };

    const paramName = (id: string | undefined): string => params.find(p => p.id === id)?.name ?? '';
    const subOf = (s: State): string | null => {
        const isBlend = s.kind === 'blend1d' || s.kind === 'blend2d';
        if (s.kind === 'machine') {
            return t('{n} 个状态', {n: s.sub?.states.length ?? 0});
        }
        if (isBlend) {
            const bx = paramName(s.blend?.x);
            const by = paramName(s.blend?.y);
            if (!bx || (s.kind === 'blend2d' && !by)) {
                return t('混合空间');
            }
            return s.kind === 'blend2d' ? t('按 {x}、{y}', {x: bx, y: by}) : t('按 {x}', {x: bx});
        }
        if (s.speedParam) {
            return t('速度随 {p}', {p: paramName(s.speedParam)});
        }
        if (s.clip !== s.name) {
            return s.clip || t('没有片段');
        }
        return null;
    };

    // 连线时的那根活线
    let linkLine: React.ReactNode = null;
    if (link) {
        let from: {c: [number, number]; hw: number; hh: number} | null = null;
        if (link.from.kind === 'state') {
            from = rectOf(link.from.id);
        } else if (link.from.kind === 'any') {
            from = {c: anyPos, hw: PILL.any.w / 2, hh: PILL.any.h / 2};
        } else {
            from = {c: entryPos, hw: PILL.entry.w / 2, hh: PILL.entry.h / 2};
        }
        if (from) {
            const dest = link.over ? rectOf(link.over) : null;
            let end: [number, number] = [link.x, link.y];
            let d: string;
            if (dest && link.over === linkFromState) {
                const [cx, cy] = dest.c;
                const top = cy - (H / 2);
                const x1 = cx + (W / 2) - 52;
                const x2 = cx + (W / 2) - 20;
                d = `M${x1},${top}C${x1 - 6},${top - 36} ${x2 + 6},${top - 36} ${x2},${top}`;
            } else {
                if (dest) {
                    end = rim(dest.c[0], dest.c[1], dest.hw, dest.hh, from.c[0], from.c[1]);
                }
                const [ax, ay] = rim(from.c[0], from.c[1], from.hw, from.hh, end[0], end[1]);
                d = `M${ax},${ay}L${end[0]},${end[1]}`;
                const len = Math.hypot(end[0] - ax, end[1] - ay) || 1;
                d += arrowAt(end[0] - (((end[0] - ax) / len) * 5), end[1] - (((end[1] - ay) / len) * 5), (end[0] - ax) / len, (end[1] - ay) / len);
            }
            linkLine = <path className={`sg-link${link.over ? ' is-ok' : ''}`} d={d} />;
        }
    }

    // 网格：点阵跟着缩放，太密了隔一个画一个
    let step = 20 * v.k;
    while (step < 10) {
        step *= 2;
    }
    const gridStyle: React.CSSProperties = {
        backgroundSize: `${step}px ${step}px, ${step * 5}px ${step * 5}px`,
        backgroundPosition: `${v.x}px ${v.y}px, ${v.x}px ${v.y}px`
    };

    const linkable = (id: string): boolean => {
        if (!link) {
            return false;
        }
        if (id === EXIT) {
            return link.from.kind === 'state' && isSub;
        }
        return !(link.from.kind === 'entry' && id === graph.entry);
    };

    const cls = ['sg', panning ? 'is-panning' : '', space ? 'is-space' : '', link ? 'is-linking' : '', readOnly ? 'is-readonly' : '']
        .filter(Boolean).join(' ');

    return (
        <div className={cls} ref={root} tabIndex={-1} style={gridStyle}
            onKeyDown={onKeyDown}
            onPointerDown={onRootDown}
            onPointerLeave={() => {
                pointer.current.inside = false;
            }}
            onPointerMove={e => {
                const [gx, gy] = toGraph(e.clientX, e.clientY);
                pointer.current = {gx, gy, inside: true};
            }}
            onDoubleClick={e => {
                if (readOnly || (e.target as Element).closest('[data-sg-node], .sg-pill, .sg-tools, .sg-edge')) {
                    return;
                }
                const [gx, gy] = toGraph(e.clientX, e.clientY);
                setPop({client: {x: e.clientX, y: e.clientY}, gx, gy, from: null});
            }}
            onContextMenu={e => {
                e.preventDefault();
                if ((e.target as Element).closest('.sg-tools')) {
                    return;
                }
                canvasMenu(e.clientX, e.clientY);
            }}>
            <div className={`sg-world${v.k < 0.7 ? ' is-far' : ''}`}
                style={{transform: `translate(${v.x}px, ${v.y}px) scale(${v.k})`, ['--sg-k' as string]: v.k}}>
                <svg className="sg-edges" width="1" height="1">
                    {entry ? (
                        <path className="sg-edge is-entry sg-edge-line" d={(() => {
                            const [ax, ay] = rim(entryPos[0], entryPos[1], PILL.entry.w / 2, PILL.entry.h / 2, posOf(entry)[0], posOf(entry)[1]);
                            const [bx, by] = rim(posOf(entry)[0], posOf(entry)[1], W / 2, H / 2, entryPos[0], entryPos[1]);
                            return `M${ax},${ay}L${bx},${by}`;
                        })()} />
                    ) : null}
                    {[...groups.values()].filter(gr => gr.from !== null || showAny).map(drawGroup)}
                    {linkLine}
                </svg>
                <div className={`sg-pill is-entry${link?.from.kind === 'entry' ? ' is-source' : ''}`}
                    style={{left: entryPos[0] - (PILL.entry.w / 2), top: entryPos[1] - (PILL.entry.h / 2), width: PILL.entry.w, height: PILL.entry.h}}
                    title={readOnly ? undefined : t('拖到一个状态上，把它设为入口')}
                    onPointerDown={e => onPillDown(e, {kind: 'entry'})}>
                    <i className="sg-pill-dot" />{t('入口')}
                </div>
                <div className={`sg-pill is-any${sel.kind === 'any' ? ' is-on' : ''}${link?.from.kind === 'any' ? ' is-source' : ''}`}
                    style={{left: anyPos[0] - (PILL.any.w / 2), top: anyPos[1] - (PILL.any.h / 2), width: PILL.any.w, height: PILL.any.h}}
                    title={readOnly ? undefined : t('拖出去连到一个状态：在任何状态下都检查')}
                    onPointerEnter={() => setHoverAny(true)}
                    onPointerLeave={() => setHoverAny(false)}
                    onPointerDown={e => onPillDown(e, {kind: 'any'})}
                    onContextMenu={e => {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelect({kind: 'any'}, EMPTY_PICK);
                        openMenu({x: e.clientX, y: e.clientY}, [
                            {label: t('从这里连线'), disabled: readOnly, onClick: () => startLink({kind: 'any'}, e.clientX, e.clientY, true)}
                        ]);
                    }}>
                    <i className="sg-pill-dot" />{t('任意状态')}
                    {graph.transitions.some(x => x.from === null) ? <em>{graph.transitions.filter(x => x.from === null).length}</em> : null}
                </div>
                {isSub ? (
                    <div className={`sg-pill is-exit${link && linkable(EXIT) ? ' is-target' : ''}${link?.over === EXIT ? ' is-over' : ''}`}
                        data-sg-node={EXIT}
                        style={{left: exitPos[0] - (PILL.exit.w / 2), top: exitPos[1] - (PILL.exit.h / 2), width: PILL.exit.w, height: PILL.exit.h}}
                        onPointerDown={e => {
                            if (e.button === 0 && !space) {
                                e.stopPropagation();
                            }
                        }}>
                        <i className="sg-pill-dot" />{t('出口')}
                    </div>
                ) : null}
                {graph.states.map(s => {
                    const [x, y] = posOf(s);
                    const c = thumbOf(clipOfState(s));
                    const kind = s.kind ?? 'clip';
                    const sub = subOf(s);
                    const live = current === s.id;
                    const classes = ['sg-node', `is-${kind === 'blend1d' || kind === 'blend2d' ? 'blend' : kind}`,
                        pickedStates.has(s.id) ? 'is-on' : '', live ? 'is-live' : '',
                        link && linkable(s.id) ? 'is-target' : '', link?.over === s.id ? 'is-over' : '',
                        linkFromState === s.id ? 'is-source' : '', moving?.ids.includes(s.id) ? 'is-moving' : ''].filter(Boolean).join(' ');
                    return (
                        <div key={s.id} data-sg-node={s.id} className={classes}
                            style={{left: x - (W / 2), top: y - (H / 2), width: W, height: H}}
                            title={s.kind === 'machine' ? t('双击进入子动画机') : undefined}
                            onPointerDown={e => onNodeDown(e, s)}
                            onDoubleClick={e => {
                                e.stopPropagation();
                                if (s.kind === 'machine') {
                                    onOpen(s.id);
                                } else if (!readOnly) {
                                    setRenaming(s.id);
                                }
                            }}
                            onContextMenu={e => {
                                e.preventDefault();
                                e.stopPropagation();
                                nodeMenu(e.clientX, e.clientY, s);
                            }}>
                            <span className="sg-node-thumb">{c ? <AssetThumb asset={c.asset} size={64} /> : <LuFilm size={14} />}</span>
                            <span className="sg-node-text">
                                {renaming === s.id ? (
                                    <input className="sg-node-input" autoFocus defaultValue={s.name}
                                        onFocus={e => e.currentTarget.select()}
                                        onPointerDown={e => e.stopPropagation()}
                                        onBlur={e => commitRename(s.id, e.currentTarget.value)}
                                        onKeyDown={e => {
                                            e.stopPropagation();
                                            if (e.key === 'Enter') {
                                                commitRename(s.id, e.currentTarget.value);
                                            } else if (e.key === 'Escape') {
                                                setRenaming(null);
                                            }
                                        }} />
                                ) : (
                                    <span className="sg-node-name">
                                        {kind === 'machine' ? <LuLayers size={12} /> : null}
                                        {kind === 'blend2d' ? <LuGrid2X2 size={12} /> : null}
                                        {kind === 'blend1d' ? <LuMoveHorizontal size={12} /> : null}
                                        <span>{s.name}</span>
                                    </span>
                                )}
                                {sub ? <span className="sg-node-sub">{sub}</span> : null}
                            </span>
                            {live ? <span className="sg-node-progress" style={{width: `${Math.round((progress ?? 1) * 100)}%`}} /> : null}
                            {readOnly ? null : (
                                <span className="sg-port" title={t('拖出去连线')}
                                    onPointerDown={e => {
                                        if (e.button !== 0 || space) {
                                            return;
                                        }
                                        e.stopPropagation();
                                        focusRoot();
                                        startLink({kind: 'state', id: s.id}, e.clientX, e.clientY, false);
                                    }} />
                            )}
                        </div>
                    );
                })}
            </div>
            {box ? (
                <div className="sg-box" style={{left: Math.min(box.x0, box.x1), top: Math.min(box.y0, box.y1),
                    width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0)}} />
            ) : null}
            {graph.transitions.length === 0 && !readOnly ? (
                <div className="sg-hint">{t('从状态右边的圆点拖出连线 · 双击空白处新建状态')}</div>
            ) : null}
            <div className="sg-tools" onPointerDown={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
                <button type="button" className="sg-tool" title={t('缩小')} onClick={() => zoomAround(v.k / 1.2, size.w / 2, size.h / 2)}><LuMinus size={14} /></button>
                <button type="button" className="sg-tool sg-zoom" title={t('还原到 100%')} onClick={() => zoomAround(1, size.w / 2, size.h / 2)}>
                    {Math.round(v.k * 100)}%
                </button>
                <button type="button" className="sg-tool" title={t('放大')} onClick={() => zoomAround(v.k * 1.2, size.w / 2, size.h / 2)}><LuPlus size={14} /></button>
                <span className="sg-tools-sep" />
                <button type="button" className="sg-tool" title={`${t('适应全部')} (F)`} onClick={() => fitTo(null)}><LuScan size={14} /></button>
            </div>
            {/* 不把画布当 opener：AnchorPop 对 opener 里的点击不关弹层，画布整块都是 opener 时点哪儿都关不掉。焦点自己交回画布 */}
            {pop ? (
                <ClipPop at={pop.client} opener={null} clips={clips} thumb={thumbOf}
                    title={pop.from ? t('新建状态并连线') : t('新建状态')}
                    onClose={() => {
                        setPop(null);
                        focusRoot();
                    }}
                    onPick={c => {
                        const p = pop;
                        setPop(null);
                        create(c, p.gx, p.gy, p.from);
                    }} />
            ) : null}
        </div>
    );
};
