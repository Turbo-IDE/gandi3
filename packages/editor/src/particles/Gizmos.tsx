import React, {useRef, useState} from 'react';
import type {ParticleEmitter} from './store';
import {t} from '@/i18n';

/**
 * 预览画布上的手柄：直接在画面里摆发射器、拉方向、开散布、改形状、拖重力。
 *
 * 坐标：粒子用舞台坐标（y 向上）；这一层是 CSS 像素（y 向下）。view 说画面中心在舞台的
 * 哪一点、一个舞台单位多少 CSS 像素。方向和引擎一样：0° 朝上、顺时针（Scratch 的方向）。
 *
 * 拖动中每动一下就改一次（onEdit 带着同一个 key，撤销里合成一步），预览跟着变。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface GizmoView {
    /** 画面 CSS 尺寸 */
    w: number;
    h: number;
    /** 一个舞台单位几 CSS 像素 */
    zoom: number;
    /** 画面中心的舞台坐标 */
    cx: number;
    cy: number;
    /** 舞台尺寸（画一个舞台框） */
    stageW: number;
    stageH: number;
}

export type GizmoTool = 'select' | 'place' | 'path';

/** 方向箭头的长度 = 最大速度 × 这么多秒：箭头尖大约是一颗粒子半秒后飞到的地方 */
const ARROW_SECONDS = 0.5;
/** 重力箭头：1 单位/秒² 画多长 */
const GRAVITY_SCALE = 0.25;
const TINT = '#ff9a4d';
const GRAVITY_TINT = '#5ec8ff';

type Handle = 'move' | 'dir' | 'spreadL' | 'spreadR' | 'w' | 'h' | 'gravity' | `pt${number}` | `force:${string}`;
const FORCE_TINT = '#6fd38a';

const rad = (deg: number): number => (deg * Math.PI) / 180;
const deg = (r: number): number => (r * 180) / Math.PI;
const wrap = (a: number): number => ((a % 360) + 540) % 360 - 180;
const round = (v: number, step = 1): number => Math.round(v / step) * step;

export const Gizmos: React.FC<{
    view: GizmoView;
    emitters: ParticleEmitter[];
    hidden: string[];
    selectedId: string;
    rootId: string;
    tool: GizmoTool;
    readOnly: boolean;
    onSelect: (id: string) => void;
    /** patch 是字段路径 → 值；key 相同的连续改动撤销时合成一步 */
    onEdit: (id: string, patch: Record<string, unknown>, key: string) => void;
    /** 放置工具在画布上点了一下（舞台坐标） */
    onPlace: (x: number, y: number) => void;
    /** 路径工具在画布上点了一下（舞台坐标）：加一个路径点 */
    onPathPoint?: (x: number, y: number) => void;
    /** 在空白处拖：平移画面（CSS 像素） */
    onPan: (dx: number, dy: number) => void;
    onActivity: () => void;
    /** 右键：点在哪（舞台坐标）、点在哪个发射器上（没有是 null） */
    onContext?: (at: {x: number; y: number}, emitterId: string | null, client: {x: number; y: number}) => void;
    /**
     * 名字写在谁旁边。selected（默认）：选中的那个；others：没选中的那几个 —— 选中的在层列表里亮着，
     * 画布上不用再写一遍，要认的是另外几个圆环各是谁。鼠标停上去时两种都写。
     */
    labels?: 'selected' | 'others';
}> = ({view, emitters, hidden, selectedId, rootId, tool, readOnly, onSelect, onEdit, onPlace, onPathPoint, onPan, onActivity, onContext, labels = 'selected'}) => {
    const svg = useRef<SVGSVGElement>(null);
    const drag = useRef<{handle: Handle | 'pan'; id: string; last: {x: number; y: number}; start: Any} | null>(null);
    const [hover, setHover] = useState<string | null>(null);
    const [active, setActive] = useState<Handle | null>(null);
    const {w, h, zoom, cx, cy} = view;

    const toCss = (x: number, y: number): [number, number] => [w / 2 + (x - cx) * zoom, h / 2 - (y - cy) * zoom];
    const toStage = (e: {clientX: number; clientY: number}): {x: number; y: number} => {
        const r = svg.current!.getBoundingClientRect();
        return {x: (e.clientX - r.left - w / 2) / zoom + cx, y: -(e.clientY - r.top - h / 2) / zoom + cy};
    };

    /** 舞台坐标里的方向单位向量：0° 朝上、顺时针 */
    const dirVec = (d: number): [number, number] => [Math.sin(rad(d)), Math.cos(rad(d))];
    /** 发射器本地坐标（x 向右、y 向上）→ 舞台坐标，跟着发射器角度顺时针转（和 spawn 一样） */
    const local = (e: Any, lx: number, ly: number): [number, number] => {
        const a = rad(e.angle || 0), cs = Math.cos(a), sn = Math.sin(a);
        return [e.x + lx * cs + ly * sn, e.y - lx * sn + ly * cs];
    };

    const begin = (ev: React.PointerEvent, handle: Handle, id: string): void => {
        ev.stopPropagation();
        ev.preventDefault();
        onActivity();
        onSelect(id);
        if (readOnly) {
            return;
        }
        const e = emitters.find(x => x.id === id);
        const p = toStage(ev);
        drag.current = {handle, id, last: {x: ev.clientX, y: ev.clientY}, start: {e: JSON.parse(JSON.stringify(e)), grab: p}};
        setActive(handle);
        (ev.currentTarget as Element).setPointerCapture?.(ev.pointerId);
    };

    const move = (ev: React.PointerEvent): void => {
        const d = drag.current;
        if (!d) {
            return;
        }
        onActivity();
        if (d.handle === 'pan') {
            onPan(ev.clientX - d.last.x, ev.clientY - d.last.y);
            d.last = {x: ev.clientX, y: ev.clientY};
            return;
        }
        const e = d.start.e as Any, p = toStage(ev), key = `${d.id}:gizmo:${d.handle}`;
        const vx = p.x - e.x, vy = p.y - e.y;
        const angle = e.angle || 0;
        switch (d.handle) {
        case 'move': {
            const step = ev.shiftKey ? 10 : 1;
            onEdit(d.id, {x: round(e.x + p.x - d.start.grab.x, step), y: round(e.y + p.y - d.start.grab.y, step)}, key);
            break;
        }
        case 'dir': {
            // 箭头方向 = 发射方向（减去发射器自己的角度）；长度 = 最大速度 × 半秒。Shift 只改方向，吸 15°
            let dir = wrap(deg(Math.atan2(vx, vy)) - angle);
            dir = ev.shiftKey ? round(dir, 15) : round(dir);
            const patch: Record<string, unknown> = {direction: dir};
            if (!ev.shiftKey) {
                const max = Math.max(0, Math.hypot(vx, vy) / ARROW_SECONDS);
                const [a, b] = e.speed as [number, number];
                const scale = b > 0 ? max / b : 1;
                patch.speed = b > 0 ? [round(a * scale), round(max)] : [round(max), round(max)];
            }
            onEdit(d.id, patch, key);
            break;
        }
        case 'spreadL':
        case 'spreadR': {
            const at = deg(Math.atan2(vx, vy)) - angle;
            const spread = Math.min(360, Math.max(0, round(Math.abs(wrap(at - e.direction)) * 2)));
            onEdit(d.id, {spread}, key);
            break;
        }
        case 'w':
        case 'h': {
            // 投到发射器本地的 x / y 轴上
            const a = rad(angle), cs = Math.cos(a), sn = Math.sin(a);
            const lx = vx * cs - vy * sn, ly = vx * sn + vy * cs;
            if (d.handle === 'w') {
                onEdit(d.id, {'shape.width': Math.max(0, round(Math.abs(lx) * 2))}, key);
            } else {
                onEdit(d.id, {'shape.height': Math.max(0, round(Math.abs(ly) * 2))}, key);
            }
            break;
        }
        case 'gravity':
            onEdit(d.id, {'motion.gravityX': round(vx / GRAVITY_SCALE), 'motion.gravityY': round(vy / GRAVITY_SCALE)}, key);
            break;
        default: {
            // 路径点、力的中心：换算到发射器本地坐标（跟着发射器转）
            const a = rad(angle), cs = Math.cos(a), sn = Math.sin(a);
            const lx = round(vx * cs - vy * sn), ly = round(vx * sn + vy * cs);
            if (d.handle.startsWith('pt')) {
                const k = Number(d.handle.slice(2));
                const pts = ((e.shape?.points ?? []) as [number, number][]).map((q, i) => (i === k ? [lx, ly] : q));
                onEdit(d.id, {'shape.points': pts}, key);
            } else if (d.handle.startsWith('force:')) {
                const fid = d.handle.slice(6);
                onEdit(d.id, {forces: ((e.forces ?? []) as Any[]).map(f => (f.id === fid ? {...f, x: lx, y: ly} : f))}, key);
            }
        }
        }
    };

    const end = (ev: React.PointerEvent): void => {
        if (drag.current) {
            (ev.currentTarget as Element).releasePointerCapture?.(ev.pointerId);
        }
        drag.current = null;
        setActive(null);
    };

    /* ---- 画 ---- */
    const [sx0, sy0] = toCss(-view.stageW / 2, view.stageH / 2);
    const selected = emitters.find(e => e.id === selectedId) as Any;
    const parts: React.ReactNode[] = [];

    if (selected && !hidden.includes(selected.id)) {
        const e = selected, [px, py] = toCss(e.x, e.y), angle = e.angle || 0;
        const shape = e.shape || {};
        // 发射形状
        const corner = (lx: number, ly: number): string => toCss(...local(e, lx, ly)).map(v => v.toFixed(1)).join(',');
        if (shape.type === 'line') {
            parts.push(<polyline key="shape" className="pe-gz-shape" points={`${corner(-shape.width / 2, 0)} ${corner(shape.width / 2, 0)}`} />);
        } else if (shape.type === 'rectangle') {
            parts.push(<polygon key="shape" className="pe-gz-shape" points={[
                corner(-shape.width / 2, -shape.height / 2), corner(shape.width / 2, -shape.height / 2),
                corner(shape.width / 2, shape.height / 2), corner(-shape.width / 2, shape.height / 2)
            ].join(' ')} />);
        } else if (shape.type === 'arc') {
            const a0 = shape.arcStart ?? 0, a1 = a0 + (shape.arc ?? 90), steps = Math.max(2, Math.ceil(Math.abs(a1 - a0) / 6));
            const pts = [];
            for (let k = 0; k <= steps; k++) {
                const a = rad(a0 + (a1 - a0) * k / steps);
                pts.push(corner(Math.sin(a) * shape.width / 2, Math.cos(a) * shape.height / 2));
            }
            parts.push(<polyline key="shape" className="pe-gz-shape" points={(shape.edge ? pts : [corner(0, 0), ...pts, corner(0, 0)]).join(' ')} />);
        } else if (shape.type === 'image' || shape.type === 'text') {
            const hw = shape.width / 2, hh = shape.type === 'text' ? shape.width / 6 : shape.width / 2;
            parts.push(<polygon key="shape" className="pe-gz-shape is-dashed" points={[corner(-hw, -hh), corner(hw, -hh), corner(hw, hh), corner(-hw, hh)].join(' ')} />);
        } else if (shape.type === 'path') {
            const pts = (shape.points ?? []) as [number, number][];
            if (pts.length > 1) {
                parts.push(<polyline key="shape" className="pe-gz-shape is-path" points={[...pts, ...(shape.closed ? [pts[0]] : [])].map(([x, y]) => corner(x, y)).join(' ')} />);
            }
        } else if (shape.type === 'circle' || shape.type === 'ring') {
            parts.push(<ellipse key="shape" className={`pe-gz-shape${shape.type === 'ring' ? ' is-ring' : ''}`} cx={px} cy={py}
                rx={Math.max(0.5, shape.width / 2 * zoom)} ry={Math.max(0.5, shape.height / 2 * zoom)} transform={`rotate(${angle} ${px} ${py})`} />);
        }
        // 散布扇形
        const effective = e.direction + angle;
        // 箭头 = 粒子实际飞多远（寿命比半秒短就按寿命）；至少这么长：速度小的时候几个手柄不至于挤成一团
        const len = Math.max(56, (e.speed?.[1] ?? 0) * Math.min(ARROW_SECONDS, e.life?.[1] ?? ARROW_SECONDS) * zoom);
        const spread = Math.min(360, e.spread ?? 0);
        const edge = (side: number): [number, number] => {
            const [dx, dy] = dirVec(effective + side * spread / 2);
            return [px + dx * len * 0.8, py - dy * len * 0.8];
        };
        // 散布大（≥180°）的只画一圈虚线，不铺底色：四散的效果（爆炸）扇形铺满画布，整个预览被染成橙色
        const wide = spread >= 180 ? ' is-wide' : '';
        if (spread > 0 && spread < 360) {
            const [lx, ly] = edge(-1), [rx, ry] = edge(1);
            parts.push(<path key="wedge" className={`pe-gz-wedge${wide}`}
                d={`M${px} ${py} L${lx} ${ly} A${len * 0.8} ${len * 0.8} 0 ${spread > 180 ? 1 : 0} 1 ${rx} ${ry} Z`} />);
        } else if (spread >= 360) {
            parts.push(<circle key="wedge" className="pe-gz-wedge is-wide" cx={px} cy={py} r={len * 0.8} />);
        }
        // 方向箭头：四面八方（360°）的没有方向可言，只留箭头尖那个手柄（拖它改速度）
        const [dx, dy] = dirVec(effective);
        const tx = px + dx * len, ty = py - dy * len;
        if (spread < 360) {
            parts.push(<line key="dir" className="pe-gz-arrow" x1={px} y1={py} x2={tx} y2={ty} markerEnd="url(#pe-gz-head)" />);
        }
        // 重力箭头（没有重力时是一截短短的虚线，照样能拖出来）
        const g = e.motion || {};
        const gx = (g.gravityX || 0) * GRAVITY_SCALE * zoom, gy = (g.gravityY || 0) * GRAVITY_SCALE * zoom;
        const hasG = Math.hypot(gx, gy) >= 12;
        const [hx, hy] = hasG ? [px + gx, py - gy] : [px + 26, py + 26];
        parts.push(<line key="g" className={`pe-gz-gravity${hasG ? '' : ' is-zero'}`} x1={px} y1={py} x2={hx} y2={hy} markerEnd={hasG ? 'url(#pe-gz-head-g)' : undefined} />);

        if (!readOnly) {
            const handle = (id: Handle, x: number, y: number, cls: string, title: string): void => {
                parts.push(
                    <circle key={`h-${id}`} className={`pe-gz-handle ${cls}${active === id ? ' is-on' : ''}`} cx={x} cy={y} r={6}
                        onPointerDown={ev => begin(ev, id, e.id)}>
                        <title>{title}</title>
                    </circle>
                );
            };
            handle('dir', tx, ty, 'is-dir', t('拖动调整方向和速度（按住 Shift 仅调整方向）'));
            if (spread > 0 && spread < 360) {
                handle('spreadL', ...edge(-1), 'is-spread', t('拖动调整扩散角'));
                handle('spreadR', ...edge(1), 'is-spread', t('拖动调整扩散角'));
            }
            if (shape.type && shape.type !== 'point') {
                handle('w', ...toCss(...local(e, shape.width / 2, 0)), 'is-shape', shape.type === 'line' ? t('拖动调整长度') : t('拖动调整宽度'));
                if (shape.type !== 'line') {
                    handle('h', ...toCss(...local(e, 0, shape.height / 2)), 'is-shape', t('拖动调整高度'));
                }
            }
            handle('gravity', hx, hy, 'is-gravity', t('拖动调整重力'));
            // 路径点的手柄只在「画路径」时出现：平时几十个点会把效果盖住
            if (shape.type === 'path' && tool === 'path') {
                ((shape.points ?? []) as [number, number][]).forEach(([x, y], k) => handle(`pt${k}`, ...toCss(...local(e, x, y)), 'is-shape', t('拖动调整路径点')));
            }
        }
        // 有中心的力（漩涡、吸引到一点、区域阻力）：一个十字，能拖
        for (const f of ((e.forces ?? []) as Any[])) {
            if (!['vortex', 'attract', 'drag'].includes(f.type) || (f.type === 'attract' && f.target !== 'point')) {
                continue;
            }
            const [fx, fy] = toCss(...local(e, f.x || 0, f.y || 0));
            if (f.radius > 0) {
                parts.push(<circle key={`fr-${f.id}`} className="pe-gz-force-range" cx={fx} cy={fy} r={f.radius * zoom} />);
            }
            parts.push(
                <g key={`f-${f.id}`} className={`pe-gz-force${active === `force:${f.id}` ? ' is-on' : ''}`}
                    onPointerDown={readOnly ? undefined : ev => begin(ev, `force:${f.id}`, e.id)}>
                    <circle cx={fx} cy={fy} r={9} />
                    <path d={`M${fx - 6} ${fy}H${fx + 6}M${fx} ${fy - 6}V${fy + 6}`} stroke={FORCE_TINT} />
                    <title>{t('拖动调整力场中心')}</title>
                </g>
            );
        }
    }

    return (
        <svg
            ref={svg}
            className={`pe-gizmo${tool === 'place' || tool === 'path' ? ' is-place' : ''}`}
            width={w}
            height={h}
            onPointerDown={ev => {
                onActivity();
                if (ev.button !== 0 && ev.button !== 1) {
                    return;
                }
                if (tool === 'place' && ev.button === 0 && !readOnly) {
                    const p = toStage(ev);
                    onPlace(round(p.x), round(p.y));
                    return;
                }
                if (tool === 'path' && ev.button === 0 && !readOnly) {
                    const p = toStage(ev);
                    onPathPoint?.(p.x, p.y);
                    return;
                }
                drag.current = {handle: 'pan', id: '', last: {x: ev.clientX, y: ev.clientY}, start: null};
                (ev.currentTarget as Element).setPointerCapture?.(ev.pointerId);
            }}
            onContextMenu={ev => {
                ev.preventDefault();
                const hit = (ev.target as Element).closest('[data-emitter]')?.getAttribute('data-emitter') ?? null;
                if (hit) {
                    onSelect(hit);
                }
                const p = toStage(ev);
                onContext?.({x: round(p.x), y: round(p.y)}, hit, {x: ev.clientX, y: ev.clientY});
            }}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
        >
            <defs>
                <marker id="pe-gz-head" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0 0 L10 5 L0 10 z" fill={TINT} />
                </marker>
                <marker id="pe-gz-head-g" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                    <path d="M0 0 L10 5 L0 10 z" fill={GRAVITY_TINT} />
                </marker>
            </defs>
            {/* 舞台框：画面里这么大一块就是舞台，粒子和它的比例就是运行时的比例 */}
            <rect className="pe-gz-stage" x={sx0} y={sy0} width={view.stageW * zoom} height={view.stageH * zoom} />
            {parts}
            {/* 选中的画在最后（最上面）：几个发射器叠在同一点时，拖起来的就是选中的那个 */}
            {emitters.filter(e => !hidden.includes(e.id)).sort((a, b) => Number(a.id === selectedId) - Number(b.id === selectedId)).map(e => {
                const [x, y] = toCss(e.x as number, e.y as number);
                const sel = e.id === selectedId;
                return (
                    <g key={e.id} data-emitter={e.id} className={`pe-gz-emitter${sel ? ' is-sel' : ''}${e.id === rootId ? ' is-root' : ''}`}
                        onPointerDown={ev => begin(ev, 'move', e.id)}
                        onPointerEnter={() => setHover(e.id)}
                        onPointerLeave={() => setHover(null)}>
                        {/* 空心圈：发射点正是粒子最密的地方，实心圆点会把小特效（爆炸、尾焰）整个盖住 */}
                        <circle cx={x} cy={y} r={sel ? 8 : 6} />
                        {sel ? <circle className="pe-gz-emitter-dot" cx={x} cy={y} r={1.5} /> : null}
                        {(labels === 'others' ? !sel : sel) || hover === e.id ? <text x={x + 12} y={y - 10}>{e.name}</text> : null}
                        <title>{t('拖动调整位置')}</title>
                    </g>
                );
            })}
        </svg>
    );
};

export default Gizmos;
