import React, {forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {leaseStage} from '@/stage/stageLease';
import * as objects from '@/engine/objects';
import {onThemeApplied} from '@/themes/apply';
import {t} from '@/i18n';
import * as m from './data';

/**
 * 「光与粒子」页的画布：真实的舞台（借来的，见 stage/stageLease.ts）铺满整页，上面盖一层手柄。
 *
 * 看到的就是作品里的样子 —— 灯、影子、法线贴图、画面风格、粒子全是渲染器真画出来的。手柄层是盖在
 * 上面的一张 2D 画布：灯、发射器、日月光、角色的外框和挡光形状。
 *
 * 没有工具、没有模式：点就是选，拖就是挪，拖手柄就是调。这一页是谁的（`owner`：角色；场景是 null），
 * 能拖的就是谁的东西 —— 角色那一层只认它自己的，场景那一层里别的角色身上的灯只能选、不能拖。
 *
 * 坐标：舞台坐标 y 向上、原点在中间；视图坐标是这块区域里的 CSS 像素。舞台「适应」是适应两张卡片
 * 之间那一条（`lane`），不是适应整页。
 */

type Any = m.Any;

export interface ViewState {
    /** 1 = 整个舞台刚好装进车道。 */
    zoom: number;
    panX: number;
    panY: number;
}

export const HOME: ViewState = {zoom: 1, panX: 0, panY: 0};

/** 画布四边被卡片、HUD、造型条占掉多少（CSS 像素）。 */
export interface Lane {
    l: number;
    r: number;
    t: number;
    b: number;
}

type Box = {left: number; right: number; top: number; bottom: number};

export interface CanvasHandle {
    /** 镜头对着一个角色（角色小就放大）。 */
    frame: (target: Any) => void;
    /**
     * 镜头对着舞台上的一个框。`within`：同时要装得下的更大的一块（角色连同它的灯照到的范围）——
     * 装不下就退远一点、对着那一整块，装得下就照旧。
     */
    frameBox: (box: Box, within?: Box) => void;
    /** 车道正中对应的舞台坐标（场景里加东西落在这儿）。 */
    centre: () => m.Pt;
}

export interface CanvasProps {
    /** 这一页的主人：角色；场景那一层是 null。 */
    owner: Any | null;
    sel: m.Sel;
    onSelect: (sel: m.Sel) => void;
    /** 双击了别的角色：换到它的页。 */
    onEnter: (spriteId: string) => void;
    onMenu: (at: {x: number; y: number}, hit: m.Sel | null) => void;
    view: ViewState;
    /** `user` 为真是作者自己缩放 / 平移的（之后不再自动对焦）。 */
    onView: (v: ViewState, user?: boolean) => void;
    lane: Lane;
    /** 卡片弹层开着时镜头往右让多少。 */
    shift: number;
    showRanges: boolean;
    showShapes: boolean;
    showGizmos: boolean;
    readOnly: boolean;
    onLost: (lost: boolean) => void;
    /** 舞台重新借回来的次数变了就再借一次。 */
    leaseTick: number;
}

const EMITTER_TINT = '#ff9a4d';
const PAD = 16;
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 6;
/**
 * 绘制缓冲最多这么多个物理像素。
 *
 * 光照是逐像素算的，缓冲的面积翻一倍帧数就掉一截。这一页对着角色时会放大到三倍左右，缓冲要是跟着
 * 放大就是九倍的像素：演示作品（20 盏灯、画质「精细」、1.5 倍屏）实测 580 万像素只有 35 帧，
 * 240 万 56 帧，170 万以内才稳在 60。所以超出这个数的部分不再加缓冲，让浏览器把画布拉开
 * （page.css 里把画布撑满容器），放大看时画面软一点，拖手柄不卡。
 */
const MAX_PIXELS = 1.7e6;

export const clampZoom = (z: number): number => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));

const rad = (deg: number): number => (deg * Math.PI) / 180;
/** Scratch 角度（0 上、顺时针）→ 舞台上的单位向量（y 向上）。 */
const dirVec = (deg: number): m.Pt => ({x: Math.sin(rad(deg)), y: Math.cos(rad(deg))});
/** 舞台上的向量 → Scratch 角度。 */
const vecDir = (x: number, y: number): number => Math.round((Math.atan2(x, y) * 180) / Math.PI);

type Handle =
    | {kind: 'item'; ref: m.ItemRef; mine: boolean}
    | {kind: 'radius'; ref: m.LightRef}
    | {kind: 'tip'; ref: m.LightRef}
    | {kind: 'cone'; ref: m.LightRef}
    | {kind: 'foot'; ref: m.LightRef}
    | {kind: 'edir'; ref: m.EmitterRef}
    | {kind: 'sun'}
    | {kind: 'sprite'; target: Any};

interface Drag {
    handle: Handle | {kind: 'pan'};
    start: m.Pt;
    startView: {x: number; y: number};
    moved: boolean;
    batch: boolean;
    /** 拖灯 / 发射器时抓在它身上哪一点（别让它一抓就跳到鼠标正中）。 */
    grab: m.Pt;
}

const renderer = (): Any => (engine.vm?.runtime as Any)?.renderer ?? null;

/** 视图里这一点下面是哪个角色（本体，不是克隆体；舞台背景不算）。 */
const spriteAt = (canvas: HTMLCanvasElement | null, clientX: number, clientY: number): Any | null => {
    const r = renderer();
    if (!r || !canvas) {
        return null;
    }
    const box = canvas.getBoundingClientRect();
    let id: Any = false;
    try {
        id = r.pick(clientX - box.left, clientY - box.top, 1, 1);
    } catch {
        return null;
    }
    if (typeof id !== 'number' || id < 0) {
        return null;
    }
    const target = ((engine.vm?.runtime as Any)?.targets ?? []).find((x: Any) => x.drawableID === id);
    if (!target || target.isStage) {
        return null;
    }
    return target.isOriginal === false ? (target.sprite?.clones?.[0] ?? target) : target;
};

export const Canvas = forwardRef<CanvasHandle, CanvasProps>((props, handleRef) => {
    const P = useRef(props);
    P.current = props;
    const viewEl = useRef<HTMLDivElement>(null);
    const stageEl = useRef<HTMLDivElement>(null);
    const gizmoEl = useRef<HTMLCanvasElement>(null);
    const [size, setSize] = useState({w: 0, h: 0});
    const [stageSize, setStageSize] = useState({w: engine.stageWidth || 480, h: engine.stageHeight || 360});
    const drag = useRef<Drag | null>(null);
    const hover = useRef<Handle | null>(null);
    const [cursor, setCursor] = useState('default');
    const spaceHeld = useRef(false);
    const accent = useRef('#2d8cff');

    /* ---- 舞台借进来 ---- */
    const [lost, setLostLocal] = useState(false);
    useLayoutEffect(() => {
        const el = stageEl.current;
        if (!el) {
            return undefined;
        }
        setLostLocal(false);
        P.current.onLost(false);
        return leaseStage(el, () => {
            // 被别处借走了（画中画、另一个装配页）：别再去改缓冲的尺寸，等作者点「拿回来」
            setLostLocal(true);
            P.current.onLost(true);
        });
    }, [props.leaseTick]);
    useEffect(() => engine.onStageSizeChanged((w, h) => setStageSize({w, h})), []);

    /* ---- 手柄的颜色跟着主题 ---- */
    useEffect(() => {
        const read = (): void => {
            accent.current = getComputedStyle(document.documentElement).getPropertyValue('--g-accent').trim() || '#2d8cff';
        };
        read();
        return onThemeApplied(read);
    }, []);

    /* ---- 量这块地方多大 ---- */
    useLayoutEffect(() => {
        const el = viewEl.current;
        if (!el) {
            return undefined;
        }
        const measure = (): void => setSize({w: el.clientWidth, h: el.clientHeight});
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    /* ---- 舞台摆在哪、多大 ---- */
    const lane = props.lane;
    const room = {
        x: lane.l, y: lane.t,
        w: Math.max(80, size.w - lane.l - lane.r),
        h: Math.max(80, size.h - lane.t - lane.b)
    };
    const fit = size.w > 0 && size.h > 0 ?
        Math.max(0.05, Math.min((room.w - (PAD * 2)) / stageSize.w, (room.h - (PAD * 2)) / stageSize.h)) : 1;
    const scale = fit * props.view.zoom;
    const shownW = Math.max(1, Math.round(stageSize.w * scale));
    const shownH = Math.max(1, Math.round(stageSize.h * scale));
    const left = Math.round(room.x + ((room.w - shownW) / 2) + props.view.panX + props.shift);
    const top = Math.round(room.y + ((room.h - shownH) / 2) + props.view.panY);
    const geo = useRef({scale, left, top, W: stageSize.w, H: stageSize.h, fit, room});
    geo.current = {scale, left, top, W: stageSize.w, H: stageSize.h, fit, room};

    const dpr = window.devicePixelRatio || 1;
    const k = Math.min(1, Math.sqrt(MAX_PIXELS / (shownW * shownH * dpr * dpr)));
    const bufferW = Math.max(1, Math.round(shownW * k));
    const bufferH = Math.max(1, Math.round(shownH * k));
    useLayoutEffect(() => {
        if (size.w > 0 && !lost) {
            engine.setStageDisplaySize(bufferW, bufferH);
        }
    }, [bufferW, bufferH, size.w, lost, props.leaseTick]);

    const toView = (p: m.Pt): m.Pt => {
        const g = geo.current;
        return {x: g.left + ((p.x + (g.W / 2)) * g.scale), y: g.top + (((g.H / 2) - p.y) * g.scale)};
    };
    const toStagePt = (vx: number, vy: number): m.Pt => {
        const g = geo.current;
        return {x: ((vx - g.left) / g.scale) - (g.W / 2), y: (g.H / 2) - ((vy - g.top) / g.scale)};
    };
    const localPt = (e: {clientX: number; clientY: number}): {x: number; y: number} => {
        const r = viewEl.current?.getBoundingClientRect();
        return {x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0)};
    };
    const stageCanvas = (): HTMLCanvasElement | null => stageEl.current?.querySelector('canvas.stage-canvas') ?? null;

    /* ---- 对焦 ---- */
    const frameBox = (box: Box, within?: Box): void => {
        const g = geo.current;
        let b = box;
        const dim = Math.max(b.right - b.left, b.top - b.bottom, 1);
        // 角色的长边占车道短边的四分之一左右；本来就够大的不放大
        let want = (0.24 * Math.min(g.room.w, g.room.h)) / dim;
        if (within) {
            const all = Math.max(within.right - within.left, within.top - within.bottom, 1);
            const cap = (0.9 * Math.min(g.room.w, g.room.h)) / all;
            if (cap < want) {
                want = cap;
                b = within;
            }
        }
        const zoom = clampZoom(Math.max(1, want / g.fit));
        if (zoom <= 1.05) {
            P.current.onView(HOME);
            return;
        }
        const s = g.fit * zoom;
        const cx = (b.left + b.right) / 2;
        const cy = (b.top + b.bottom) / 2;
        // 不平移时这一点在哪；挪到车道中间偏上
        const vx = g.room.x + ((g.room.w - (g.W * s)) / 2) + ((cx + (g.W / 2)) * s);
        const vy = g.room.y + ((g.room.h - (g.H * s)) / 2) + (((g.H / 2) - cy) * s);
        P.current.onView({zoom, panX: Math.round((g.room.x + (g.room.w / 2)) - vx), panY: Math.round((g.room.y + (g.room.h * 0.47)) - vy)});
    };
    useImperativeHandle(handleRef, () => ({
        frame: (target: Any) => {
            const b = m.boundsOf(target);
            if (b) {
                frameBox(b);
            } else {
                P.current.onView(HOME);
            }
        },
        frameBox,
        centre: () => {
            const g = geo.current;
            // 卡片弹层开着时画面临时往旁边让了一截（shift）：落点按没让之前的算，关掉弹层它正好在中间
            const p = toStagePt(g.room.x + (g.room.w / 2) + P.current.shift, g.room.y + (g.room.h / 2));
            return {x: Math.max(-g.W / 2, Math.min(g.W / 2, p.x)), y: Math.max(-g.H / 2, Math.min(g.H / 2, p.y))};
        }
    }));

    /* ---- 这一页里哪些东西归它管 ---- */
    const mine = (owner: Any | null): boolean => (owner?.id ?? null) === (P.current.owner?.id ?? null);
    /** 画哪些：角色那一层只画它自己的；场景那一层全画（别的角色身上的画淡一点）。 */
    const shown = <T extends {owner: Any | null}>(list: T[]): T[] => (P.current.owner ? list.filter(x => mine(x.owner)) : list);

    /* ---- 日月光的手柄：舞台正中，箭头是光往哪照，越长越低 ---- */
    const sunVisible = (): boolean => {
        const p = P.current;
        if (!m.lightingModel() || !p.showGizmos || p.owner || p.sel.kind !== 'self') {
            return false;
        }
        return Boolean(m.sceneSettings().sun);
    };
    const SUN_UNIT = 46;
    const sunTip = (): m.Pt => {
        const s = m.sceneSettings();
        const c = toView({x: 0, y: 0});
        const len = Math.min(180, Math.max(18, SUN_UNIT / Math.tan(rad(Math.max(5, Number(s.sunElevation) || 35)))));
        const dv = dirVec((Number(s.sunDirection) || 0) + 180);
        return {x: c.x + (dv.x * len), y: c.y - (dv.y * len)};
    };
    const sunFromDrag = (vx: number, vy: number): Record<string, Any> => {
        const c = toView({x: 0, y: 0});
        const dx = vx - c.x;
        const dy = c.y - vy;
        const len = Math.max(18, Math.min(180, Math.hypot(dx, dy)));
        return {
            sunDirection: ((vecDir(dx, dy) + 180 + 540) % 360) - 180,
            sunElevation: Math.round(Math.max(5, Math.min(89, (Math.atan(SUN_UNIT / len) * 180) / Math.PI)))
        };
    };

    /* ---- 命中 ---- */
    const hitTest = (vx: number, vy: number, clientX: number, clientY: number): Handle | null => {
        const p = P.current;
        const near = (a: m.Pt, r = 9): boolean => Math.hypot(a.x - vx, a.y - vy) <= r;
        const g = geo.current;
        if (p.showGizmos) {
            const lights = shown(m.listLights());
            const emitters = shown(m.listEmitters());
            // 选中的那一件的手柄先（只有归这一页管的才有手柄）
            if (p.sel.kind === 'light' && !p.readOnly) {
                const l = lights.find(x => m.sameSel(x.ref, p.sel));
                if (l && mine(l.owner)) {
                    const foot = toView(l.foot);
                    const R = l.radius * g.scale;
                    if (l.d.type === 'spot') {
                        const dv = dirVec(l.direction);
                        if (near({x: foot.x + (dv.x * R), y: foot.y - (dv.y * R)})) {
                            return {kind: 'tip', ref: l.ref};
                        }
                        const half = Math.max(1, Number(l.d.angle) || 50) / 2;
                        const ev = dirVec(l.direction + half);
                        if (near({x: foot.x + (ev.x * R * 0.72), y: foot.y - (ev.y * R * 0.72)})) {
                            return {kind: 'cone', ref: l.ref};
                        }
                    } else if (near({x: foot.x + R, y: foot.y})) {
                        return {kind: 'radius', ref: l.ref};
                    }
                    if (m.viewOf() === 'oblique' && Math.hypot(foot.x - toView(l).x, foot.y - toView(l).y) > 6 && near(foot, 7)) {
                        return {kind: 'foot', ref: l.ref};
                    }
                }
            }
            if (p.sel.kind === 'emitter' && !p.readOnly) {
                const e = emitters.find(x => m.sameSel(x.ref, p.sel));
                if (e && mine(e.owner)) {
                    const c = toView(e);
                    const dv = dirVec(e.direction);
                    if (near({x: c.x + (dv.x * 56), y: c.y - (dv.y * 56)})) {
                        return {kind: 'edir', ref: e.ref};
                    }
                }
            }
            if (sunVisible() && !p.readOnly && near(sunTip(), 10)) {
                return {kind: 'sun'};
            }
            /*
             * 几件叠在一处时点到谁：选中的那一件最先（接着拖的就是它），再是归这一页管的（场景那一层里
             * 自己摆的灯常常就摆在某个角色的灯旁边，不能被那个只能看、不能拖的抢走），最后才是别的角色
             * 身上的。同一档里后画的在上面。
             */
            let best: {ref: m.ItemRef; mine: boolean; rank: number} | null = null;
            const consider = (list: Array<m.PlacedLight | m.PlacedEmitter>): void => {
                for (let i = list.length - 1; i >= 0; i--) {
                    const it = list[i];
                    if (!near(toView(it), 10)) {
                        continue;
                    }
                    const own = mine(it.owner);
                    const rank = m.sameSel(it.ref, p.sel) ? 0 : own ? 1 : 2;
                    if (!best || rank < best.rank) {
                        best = {ref: it.ref, mine: own, rank};
                    }
                }
            };
            consider(emitters);
            consider(lights);
            if (best) {
                const hit = best as {ref: m.ItemRef; mine: boolean};
                return {kind: 'item', ref: hit.ref, mine: hit.mine};
            }
        }
        const sprite = spriteAt(stageCanvas(), clientX, clientY);
        // 角色那一层只认它自己
        if (sprite && (!p.owner || sprite.id === p.owner.id)) {
            return {kind: 'sprite', target: sprite};
        }
        return null;
    };

    /* ---- 画手柄 ---- */
    useEffect(() => {
        let raf = 0;
        const paint = (): void => {
            raf = requestAnimationFrame(paint);
            const cv = gizmoEl.current;
            const host = viewEl.current;
            if (!cv || !host) {
                return;
            }
            const dpr = window.devicePixelRatio || 1;
            const w = host.clientWidth;
            const h = host.clientHeight;
            if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
                cv.width = Math.round(w * dpr);
                cv.height = Math.round(h * dpr);
            }
            const c = cv.getContext('2d');
            if (!c) {
                return;
            }
            c.setTransform(dpr, 0, 0, dpr, 0, 0);
            c.clearRect(0, 0, w, h);
            drawAll(c, accent.current);
        };
        raf = requestAnimationFrame(paint);
        return () => cancelAnimationFrame(raf);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /** 一条线先描一道暗边再描亮线：亮背景、暗背景上都看得清。 */
    const stroke = (c: CanvasRenderingContext2D, path: () => void, colour: string, width = 1.25, dash: number[] = []): void => {
        c.save();
        c.setLineDash(dash);
        c.lineWidth = width + 2;
        c.strokeStyle = 'rgba(0,0,0,0.35)';
        c.beginPath();
        path();
        c.stroke();
        c.lineWidth = width;
        c.strokeStyle = colour;
        c.beginPath();
        path();
        c.stroke();
        c.restore();
    };
    const knob = (c: CanvasRenderingContext2D, at: m.Pt, colour: string, square = false): void => {
        c.save();
        c.fillStyle = '#fff';
        c.strokeStyle = colour;
        c.lineWidth = 2;
        c.beginPath();
        if (square) {
            c.rect(at.x - 4.5, at.y - 4.5, 9, 9);
        } else {
            c.arc(at.x, at.y, 5, 0, Math.PI * 2);
        }
        c.fill();
        c.stroke();
        c.restore();
    };

    const drawAll = (c: CanvasRenderingContext2D, tint: string): void => {
        const p = P.current;
        const g = geo.current;
        const oblique = m.viewOf() === 'oblique';
        const hov = hover.current;
        const isHover = (ref: m.ItemRef): boolean => hov?.kind === 'item' && m.sameSel(hov.ref, ref);

        const boxOf = (target: Any): {a: m.Pt; z: m.Pt} | null => {
            const b = m.boundsOf(target);
            return b ? {a: toView({x: b.left, y: b.top}), z: toView({x: b.right, y: b.bottom})} : null;
        };
        const outline = (target: Any, colour: string, dash: number[]): void => {
            const b = boxOf(target);
            if (b) {
                stroke(c, () => c.rect(b.a.x, b.a.y, b.z.x - b.a.x, b.z.y - b.a.y), colour, 1, dash);
            }
        };
        const shapes = (target: Any, alpha: number): void => {
            const cache = m.lightingHandle()?.lighting?._occluderCache?.get(target);
            for (const pts of cache?.polygons ?? []) {
                if (!pts || pts.length < 6) {
                    continue;
                }
                c.save();
                c.beginPath();
                for (let i = 0; i < pts.length; i += 2) {
                    const v = toView({x: pts[i], y: pts[i + 1]});
                    if (i === 0) {
                        c.moveTo(v.x, v.y);
                    } else {
                        c.lineTo(v.x, v.y);
                    }
                }
                c.closePath();
                c.fillStyle = `rgba(120,200,255,${alpha * 0.28})`;
                c.fill();
                c.strokeStyle = `rgba(120,200,255,${alpha})`;
                c.lineWidth = 1;
                c.setLineDash([4, 3]);
                c.stroke();
                c.restore();
            }
        };

        // 藏着的角色（只有克隆体露面的那种）：画一个虚线框说它在哪
        if (p.owner && p.owner.visible === false) {
            const b = boxOf(p.owner);
            if (b) {
                stroke(c, () => c.rect(b.a.x, b.a.y, b.z.x - b.a.x, b.z.y - b.a.y), 'rgba(255,255,255,0.75)', 1, [5, 4]);
                c.save();
                c.font = '11px sans-serif';
                c.textAlign = 'center';
                c.fillStyle = 'rgba(0,0,0,0.5)';
                c.fillText(t('已隐藏'), ((b.a.x + b.z.x) / 2) + 1, b.z.y + 15);
                c.fillStyle = 'rgba(255,255,255,0.9)';
                c.fillText(t('已隐藏'), (b.a.x + b.z.x) / 2, b.z.y + 14);
                c.restore();
            }
        }
        if (!p.showGizmos) {
            return;
        }
        if (p.showShapes && m.lightingModel()) {
            for (const target of m.sprites()) {
                shapes(target, 0.55);
            }
        }
        // 选中的角色：角色那一层选中它自己，场景那一层点了某个角色
        const picked = p.sel.kind === 'sprite' ? m.spriteById(p.sel.spriteId) : (p.sel.kind === 'self' ? p.owner : null);
        if (picked) {
            outline(picked, tint, []);
            if (!p.showShapes && m.lightingModel()) {
                shapes(picked, 0.9);
            }
        }
        if (hov?.kind === 'sprite' && hov.target.id !== picked?.id) {
            outline(hov.target, 'rgba(255,255,255,0.8)', [4, 3]);
        }

        // 灯
        for (const l of shown(m.listLights())) {
            const selected = m.sameSel(l.ref, p.sel);
            const own = mine(l.owner);
            const src = toView(l);
            const foot = toView(l.foot);
            const R = l.radius * g.scale;
            const colour = String(l.d.color || '#ffffff');
            const on = l.d.on !== false;
            const spot = l.d.type === 'spot';
            const ranged = selected || p.showRanges || isHover(l.ref);
            c.save();
            // 别的角色身上的（场景那一层里）画淡一点：能选，不能拖
            c.globalAlpha = own || selected ? 1 : 0.6;
            if (ranged && on) {
                const tone = selected ? 'rgba(255,255,255,0.9)' : 'rgba(255,255,255,0.45)';
                if (spot) {
                    const half = Math.max(1, Number(l.d.angle) || 50) / 2;
                    // 画布上的角度：0 朝右、顺时针；Scratch 的 d 换过来是 d - 90
                    const a0 = rad(l.direction - half - 90);
                    const a1 = rad(l.direction + half - 90);
                    stroke(c, () => {
                        c.moveTo(foot.x, foot.y);
                        c.arc(foot.x, foot.y, R, a0, a1);
                        c.closePath();
                    }, tone, 1.25, selected ? [] : [5, 4]);
                } else {
                    stroke(c, () => c.arc(foot.x, foot.y, R, 0, Math.PI * 2), tone, 1.25, selected ? [] : [5, 4]);
                }
            }
            if (oblique && Math.hypot(src.x - foot.x, src.y - foot.y) > 2 && (own || selected)) {
                // 斜俯视：灯画在它的高度上，照的是正下方那一点
                stroke(c, () => {
                    c.moveTo(src.x, src.y);
                    c.lineTo(foot.x, foot.y);
                }, 'rgba(255,255,255,0.55)', 1, [2, 3]);
                stroke(c, () => c.ellipse(foot.x, foot.y, 6, 2.6, 0, 0, Math.PI * 2), 'rgba(255,255,255,0.8)', 1);
            }
            // 灯本身：填它的颜色，关着的空心
            const r0 = own ? 6.5 : 5;
            if (selected || isHover(l.ref)) {
                c.beginPath();
                c.arc(src.x, src.y, r0 + 4.5, 0, Math.PI * 2);
                c.fillStyle = selected ? `${tint}55` : 'rgba(255,255,255,0.18)';
                c.fill();
            }
            c.beginPath();
            c.arc(src.x, src.y, r0, 0, Math.PI * 2);
            c.fillStyle = on ? colour : 'rgba(0,0,0,0.35)';
            c.fill();
            c.lineWidth = 2;
            c.strokeStyle = selected ? tint : '#fff';
            c.stroke();
            c.lineWidth = 1;
            c.strokeStyle = 'rgba(0,0,0,0.45)';
            c.beginPath();
            c.arc(src.x, src.y, r0 + 1.5, 0, Math.PI * 2);
            c.stroke();
            if (spot) {
                const dv = dirVec(l.direction);
                stroke(c, () => {
                    c.moveTo(src.x + (dv.x * 9), src.y - (dv.y * 9));
                    c.lineTo(src.x + (dv.x * 16), src.y - (dv.y * 16));
                }, '#fff', 2);
            }
            if (l.owner && selected && !own) {
                // 场景那一层里选中了某个角色身上的灯：一根虚线连到它的主人
                const o = toView({x: l.owner.x, y: l.owner.y});
                stroke(c, () => {
                    c.moveTo(o.x, o.y);
                    c.lineTo(src.x, src.y);
                }, 'rgba(255,255,255,0.6)', 1, [3, 3]);
            }
            c.restore();
            if (selected && on && own && !p.readOnly) {
                if (spot) {
                    const dv = dirVec(l.direction);
                    knob(c, {x: foot.x + (dv.x * R), y: foot.y - (dv.y * R)}, tint);
                    const half = Math.max(1, Number(l.d.angle) || 50) / 2;
                    const ev = dirVec(l.direction + half);
                    knob(c, {x: foot.x + (ev.x * R * 0.72), y: foot.y - (ev.y * R * 0.72)}, tint, true);
                } else {
                    knob(c, {x: foot.x + R, y: foot.y}, tint);
                }
                if (oblique && Math.hypot(src.x - foot.x, src.y - foot.y) > 6) {
                    knob(c, foot, tint, true);
                }
            }
        }

        // 发射器：往哪喷的扇形
        for (const e of shown(m.listEmitters())) {
            const selected = m.sameSel(e.ref, p.sel);
            const own = mine(e.owner);
            const at = toView(e);
            const on = e.d.on !== false;
            const half = Math.min(180, e.spread / 2);
            const a0 = rad(e.direction - half - 90);
            const a1 = rad(e.direction + half - 90);
            const reach = selected ? 56 : 30;
            c.save();
            c.globalAlpha = own || selected ? 1 : 0.6;
            c.beginPath();
            c.moveTo(at.x, at.y);
            c.arc(at.x, at.y, reach, a0, a1);
            c.closePath();
            c.fillStyle = selected ? 'rgba(255,154,77,0.22)' : 'rgba(255,154,77,0.14)';
            c.fill();
            stroke(c, () => {
                c.moveTo(at.x, at.y);
                c.arc(at.x, at.y, reach, a0, a1);
                c.closePath();
            }, selected ? 'rgba(255,190,140,0.95)' : 'rgba(255,190,140,0.55)', 1);
            c.translate(at.x, at.y);
            c.rotate(Math.PI / 4);
            c.fillStyle = on ? EMITTER_TINT : 'rgba(0,0,0,0.35)';
            c.strokeStyle = selected ? tint : '#fff';
            c.lineWidth = 2;
            c.beginPath();
            const half0 = own ? 5 : 4;
            c.rect(-half0, -half0, half0 * 2, half0 * 2);
            c.fill();
            c.stroke();
            c.restore();
            if (selected && own && !p.readOnly) {
                const dv = dirVec(e.direction);
                knob(c, {x: at.x + (dv.x * 56), y: at.y - (dv.y * 56)}, tint);
            }
        }

        // 日月光
        if (sunVisible()) {
            const s = m.sceneSettings();
            const o = toView({x: 0, y: 0});
            const tip = sunTip();
            const tone = String(s.sunColor || '#fff0d2');
            stroke(c, () => c.arc(o.x, o.y, 5, 0, Math.PI * 2), tone, 1.5);
            stroke(c, () => {
                c.moveTo(o.x, o.y);
                c.lineTo(tip.x, tip.y);
            }, tone, 2);
            const ang = Math.atan2(tip.y - o.y, tip.x - o.x);
            stroke(c, () => {
                c.moveTo(tip.x, tip.y);
                c.lineTo(tip.x - (Math.cos(ang - 0.45) * 11), tip.y - (Math.sin(ang - 0.45) * 11));
                c.moveTo(tip.x, tip.y);
                c.lineTo(tip.x - (Math.cos(ang + 0.45) * 11), tip.y - (Math.sin(ang + 0.45) * 11));
            }, tone, 2);
            // 太阳在箭头尾巴那一头
            const back = {x: o.x - (Math.cos(ang) * 22), y: o.y - (Math.sin(ang) * 22)};
            c.save();
            c.fillStyle = tone;
            c.beginPath();
            c.arc(back.x, back.y, 6, 0, Math.PI * 2);
            c.fill();
            for (let i = 0; i < 8; i++) {
                const a = (i / 8) * Math.PI * 2;
                c.beginPath();
                c.moveTo(back.x + (Math.cos(a) * 8.5), back.y + (Math.sin(a) * 8.5));
                c.lineTo(back.x + (Math.cos(a) * 11.5), back.y + (Math.sin(a) * 11.5));
                c.strokeStyle = tone;
                c.lineWidth = 1.5;
                c.stroke();
            }
            c.restore();
            if (!p.readOnly) {
                knob(c, tip, tint);
            }
        }
    };

    /* ---- 指针 ---- */
    const selOf = (h: Handle | null): m.Sel | null => {
        if (!h) {
            return null;
        }
        if (h.kind === 'sprite') {
            return P.current.owner ? {kind: 'self'} : {kind: 'sprite', spriteId: h.target.id};
        }
        if (h.kind === 'sun') {
            return {kind: 'self'};
        }
        return h.ref;
    };

    const onPointerDown = (e: React.PointerEvent): void => {
        const p = P.current;
        const v = localPt(e);
        if (e.button === 1 || (e.button === 0 && spaceHeld.current)) {
            drag.current = {handle: {kind: 'pan'}, start: v, startView: {x: p.view.panX, y: p.view.panY}, moved: false, batch: false, grab: {x: 0, y: 0}};
            (e.target as Element).setPointerCapture(e.pointerId);
            setCursor('grabbing');
            return;
        }
        if (e.button !== 0) {
            return;
        }
        const pt = toStagePt(v.x, v.y);
        const hit = hitTest(v.x, v.y, e.clientX, e.clientY);
        if (!hit) {
            p.onSelect({kind: 'self'});
            return;
        }
        if (hit.kind === 'sprite') {
            p.onSelect(p.owner ? {kind: 'self'} : {kind: 'sprite', spriteId: hit.target.id});
            return;
        }
        (e.target as Element).setPointerCapture(e.pointerId);
        const base = {start: v, startView: {x: p.view.panX, y: p.view.panY}, moved: false, batch: false, grab: {x: 0, y: 0}};
        if (hit.kind === 'item') {
            let ref = hit.ref;
            // Alt 拖：拖出来的是一份副本
            if (e.altKey && hit.mine && !p.readOnly) {
                const copy = m.duplicateItem(ref, t('创建副本'));
                if (copy) {
                    ref = copy;
                }
            }
            p.onSelect(ref);
            if (!hit.mine || p.readOnly) {
                return;
            }
            const placed = ref.kind === 'light' ? m.findLight(ref) : m.findEmitter(ref);
            drag.current = {...base, handle: {kind: 'item', ref, mine: true}, grab: placed ? {x: placed.x - pt.x, y: placed.y - pt.y} : {x: 0, y: 0}};
            return;
        }
        if (hit.kind === 'sun') {
            p.onSelect({kind: 'self'});
        }
        drag.current = {...base, handle: hit};
    };

    const onPointerMove = (e: React.PointerEvent): void => {
        const v = localPt(e);
        const pt = toStagePt(v.x, v.y);
        const d = drag.current;
        const p = P.current;
        if (!d) {
            const handle = hitTest(v.x, v.y, e.clientX, e.clientY);
            hover.current = handle;
            setCursor(spaceHeld.current ? 'grab' :
                !handle || handle.kind === 'sprite' ? 'default' :
                    handle.kind === 'item' ? (handle.mine && !p.readOnly ? 'move' : 'pointer') : 'pointer');
            return;
        }
        if (!d.moved && Math.hypot(v.x - d.start.x, v.y - d.start.y) < 3) {
            return;
        }
        d.moved = true;
        const h = d.handle;
        if (h.kind === 'pan') {
            p.onView({...p.view, panX: d.startView.x + (v.x - d.start.x), panY: d.startView.y + (v.y - d.start.y)}, true);
            return;
        }
        if (!d.batch) {
            objects.beginBatch(h.kind === 'item' ? t('移动') : h.kind === 'sun' ? t('调整日月光') : t('调整'));
            d.batch = true;
        }
        switch (h.kind) {
        case 'item': {
            let at = {x: pt.x + d.grab.x, y: pt.y + d.grab.y};
            if (e.shiftKey) {
                // Shift：只沿横或竖挪
                const s0 = toStagePt(d.start.x, d.start.y);
                const s = {x: s0.x + d.grab.x, y: s0.y + d.grab.y};
                at = Math.abs(at.x - s.x) > Math.abs(at.y - s.y) ? {x: at.x, y: s.y} : {x: s.x, y: at.y};
            }
            m.moveItemTo(h.ref, at);
            break;
        }
        case 'radius': {
            const l = m.findLight(h.ref);
            if (l) {
                const size = l.owner ? Math.abs(Number(l.owner.size) || 100) / 100 : 1;
                m.setItem(h.ref, {radius: Math.max(10, Math.round(Math.hypot(pt.x - l.foot.x, pt.y - l.foot.y) / size))});
            }
            break;
        }
        case 'tip': {
            const l = m.findLight(h.ref);
            if (l) {
                const size = l.owner ? Math.abs(Number(l.owner.size) || 100) / 100 : 1;
                m.setItem(h.ref, {
                    radius: Math.max(10, Math.round(Math.hypot(pt.x - l.foot.x, pt.y - l.foot.y) / size)),
                    direction: m.offsetFor(l.owner, vecDir(pt.x - l.foot.x, pt.y - l.foot.y))
                });
            }
            break;
        }
        case 'cone': {
            const l = m.findLight(h.ref);
            if (l) {
                const at = vecDir(pt.x - l.foot.x, pt.y - l.foot.y);
                const diff = Math.abs(((at - l.direction + 540) % 360) - 180);
                m.setItem(h.ref, {angle: Math.max(1, Math.min(179, Math.round(diff * 2)))});
            }
            break;
        }
        case 'foot': {
            const l = m.findLight(h.ref);
            if (l) {
                const size = l.owner ? Math.abs(Number(l.owner.size) || 100) / 100 : 1;
                m.setItem(h.ref, {height: Math.max(1, Math.round((l.y - pt.y) / size))});
            }
            break;
        }
        case 'edir': {
            const x = m.findEmitter(h.ref);
            if (x) {
                m.setItem(h.ref, {direction: m.emitterDirectionFor(x.owner, x.d, vecDir(pt.x - x.x, pt.y - x.y))});
            }
            break;
        }
        case 'sun':
            m.setScene(sunFromDrag(v.x, v.y));
            break;
        default:
            break;
        }
    };

    const finish = (cancelled = false): void => {
        const d = drag.current;
        drag.current = null;
        if (!d) {
            return;
        }
        if (d.handle.kind === 'pan') {
            setCursor(spaceHeld.current ? 'grab' : 'default');
            return;
        }
        if (d.batch) {
            if (cancelled) {
                objects.cancelBatch();
            } else {
                objects.endBatch();
            }
        }
    };

    /* ---- 滚轮缩放（围着鼠标）、空格拖动 ---- */
    useEffect(() => {
        const el = viewEl.current;
        if (!el) {
            return undefined;
        }
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            const p = P.current;
            const g = geo.current;
            const r = el.getBoundingClientRect();
            const vx = e.clientX - r.left;
            const vy = e.clientY - r.top;
            if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 0.5 && e.deltaMode === 0 && Math.abs(e.deltaX) > 0) {
                // 触控板两指横滑：平移
                p.onView({...p.view, panX: p.view.panX - e.deltaX, panY: p.view.panY - e.deltaY}, true);
                return;
            }
            const kz = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018));
            const zoom = clampZoom(p.view.zoom * kz);
            const real = zoom / p.view.zoom;
            // 鼠标下面那一点不动：舞台是围着车道中心放大的
            const cx = g.room.x + (g.room.w / 2) + p.view.panX + p.shift;
            const cy = g.room.y + (g.room.h / 2) + p.view.panY;
            p.onView({zoom, panX: p.view.panX + ((vx - cx) * (1 - real)), panY: p.view.panY + ((vy - cy) * (1 - real))}, true);
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        const onKey = (e: KeyboardEvent): void => {
            if (e.code !== 'Space' || (e.target as HTMLElement)?.closest?.('input, textarea, [contenteditable="true"]')) {
                return;
            }
            if (!el.matches(':hover')) {
                spaceHeld.current = false;
                return;
            }
            spaceHeld.current = e.type === 'keydown';
            if (e.type === 'keydown') {
                e.preventDefault();
            }
            setCursor(spaceHeld.current ? 'grab' : 'default');
        };
        window.addEventListener('keydown', onKey);
        window.addEventListener('keyup', onKey);
        return () => {
            el.removeEventListener('wheel', onWheel);
            window.removeEventListener('keydown', onKey);
            window.removeEventListener('keyup', onKey);
        };
    }, []);

    return (
        <div className="fx-canvas" ref={viewEl}>
            <div
                className="stage-stack fx-stage"
                ref={stageEl}
                style={{left, top, width: shownW, height: shownH}}
            />
            <canvas
                className="fx-gizmos"
                ref={gizmoEl}
                style={{cursor}}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={() => finish()}
                onPointerCancel={() => finish(true)}
                onPointerLeave={() => {
                    if (!drag.current) {
                        hover.current = null;
                    }
                }}
                onDoubleClick={e => {
                    const p = P.current;
                    const v = localPt(e);
                    const sprite = spriteAt(stageCanvas(), e.clientX, e.clientY);
                    if (sprite && sprite.id !== p.owner?.id) {
                        // 双击别的角色（场景那一层里是任何角色）：换到它的页
                        p.onEnter(sprite.id);
                    } else if (!hitTest(v.x, v.y, e.clientX, e.clientY)) {
                        p.onView(HOME);
                    }
                }}
                onContextMenu={e => {
                    e.preventDefault();
                    const v = localPt(e);
                    const hit = hitTest(v.x, v.y, e.clientX, e.clientY);
                    const s = selOf(hit);
                    if (s) {
                        P.current.onSelect(s);
                    }
                    P.current.onMenu({x: e.clientX, y: e.clientY}, s);
                }}
            />
        </div>
    );
});
Canvas.displayName = 'FxCanvas';
