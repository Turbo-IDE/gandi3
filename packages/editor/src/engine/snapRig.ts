import {snapPoint, type Guide, type SnapTargets} from '@/paint2/model/snap';
import type {Rect as GRect} from '@/paint2/model/geom';
import type {GandiObject, Point, RigToolContext} from './types';
import type {RigTool} from './registry';
import {currentCostume} from './objects';

/**
 * 装配画布上的吸附：拖一件的时候贴到别的件、挂点、旋转中心、碰撞体的边、造型的边和网格上。
 *
 *     // pointerdown 时算一次，整趟拖动复用
 *     const targets = buildSnapTargets(obj, tools, ctxs, docBounds, {skip: ['tool:light:l1'], bounds});
 *     // 每步 pointermove
 *     const {pt, guides} = snapLocal(targets, raw, 6 / gscale, {grid: gridOn ? step : 0, axisLock: shift ? {from: start} : null});
 *
 * 复用造型编辑器那套 `snapPoint`（paint2/model/snap.ts）：候选是一堆矩形，边、中线都算；
 * 网格是没别的可吸时的落脚点；返回还要挪多少和该画哪几条线。这里只负责把装配里的东西
 * 摆成它认的形状 —— 坐标全是物体本地坐标（原点旋转中心、y 向下），阈值调用方按屏幕
 * 像素换算（6 / gscale）。
 *
 * 开关：复用 paint2 的 `useSnapping()`（canvasPrefs，localStorage `paint2.snap`），和造型
 * 编辑器同一个键；Alt 按住临时关（调用方传 tol 0 即可）。
 */

export interface Rect {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

export interface BuildOptions {
    /** 正在拖的那几件的作用域 id（`tool:<toolId>:<itemId>`）：不跟自己对齐。 */
    skip?: readonly string[];
    /** 正在拖的挂点 id：同样不算。 */
    skipAnchors?: readonly string[];
    /** gizmo done() 给的每个作用域的包围盒（碰撞体的边靠它）。 */
    bounds?: ReadonlyMap<string, Rect> | null;
    /** 看的是哪一帧（挂点位置按帧取）；不给就按当前造型。 */
    costume?: string;
}

const zero = (p: Point): GRect => ({x: p.x, y: p.y, width: 0, height: 0});
const box = (r: Rect): GRect => ({x: r.x0, y: r.y0, width: r.x1 - r.x0, height: r.y1 - r.y0});
const real = (r: Rect): boolean => r.x1 > r.x0 && r.y1 > r.y0;

/** 作用域 id，和 RigEditor 画手柄时 `g.scope()` 用的一致。 */
export const scopeId = (toolId: string, itemId: string): string => `tool:${toolId}:${itemId}`;

/**
 * 收吸附候选。
 *
 * - boxes：其它件的位置（挂点 + dx/dy，零尺寸）、件的包围盒（给了 bounds 才有）、造型包围盒
 * - siblings：挂点与旋转中心 (0,0)，都是零尺寸；等距分布只看这些
 * - gridOrigin：(0,0)
 *
 * `ctxs` 按工具 id 分组（RigEditor 的 ctxsOf 给的那种），一列的那种每件一条。
 */
export const buildSnapTargets = (
    obj: GandiObject,
    tools: readonly RigTool[],
    ctxs: ReadonlyMap<string, readonly RigToolContext[]>,
    docBoundsLocal: Rect | null,
    opts: BuildOptions = {}
): SnapTargets => {
    const skip = new Set(opts.skip ?? []);
    const skipAnchors = new Set(opts.skipAnchors ?? []);
    const boxes: GRect[] = [];
    const siblings: GRect[] = [];

    for (const tool of tools) {
        for (const ctx of ctxs.get(tool.id) ?? []) {
            if (!ctx.item) {
                continue;
            }
            const sid = scopeId(tool.id, ctx.item.id);
            if (skip.has(sid)) {
                continue;
            }
            const d = ctx.data ?? {};
            if (typeof d.dx === 'number' || typeof d.dy === 'number') {
                boxes.push(zero({x: ctx.anchor.x + Number(d.dx ?? 0), y: ctx.anchor.y + Number(d.dy ?? 0)}));
            }
            const b = opts.bounds?.get(sid);
            if (b && real(b)) {
                boxes.push(box(b));
            }
        }
    }
    const costume = opts.costume ?? currentCostume(obj.spriteId) ?? '';
    for (const a of obj.anchors) {
        if (skipAnchors.has(a.id)) {
            continue;
        }
        const p = obj.anchor(a.id, costume);
        if (p) {
            const r = zero(p);
            boxes.push(r);
            siblings.push(r);
        }
    }
    const origin = zero({x: 0, y: 0});
    boxes.push(origin);
    siblings.push(origin);
    if (docBoundsLocal && real(docBoundsLocal)) {
        boxes.push(box(docBoundsLocal));
    }
    return {boxes, siblings, gridOrigin: {x: 0, y: 0}};
};

export interface SnapLocalOptions {
    /** 网格格距（本地单位）；0 / 不给 = 不吸网格。 */
    grid?: number;
    /**
     * 轴锁（Shift）：给拖动起点，|dx| ≥ |dy| 就只沿 x 走（y 钉在起点），否则只沿 y 走；
     * 被钉住的那一轴不吸附也不画线。
     */
    axisLock?: {from: Point} | null;
    /** 网格弱线两头各伸出多少（本地单位），默认 0。 */
    reach?: number;
}

export interface SnapResult {
    pt: Point;
    guides: Guide[];
    /** 轴锁生效时钉住的是哪一轴。 */
    locked?: 'x' | 'y';
}

/**
 * 一个点的吸附。返回吸完的点和该画的线；没吸到就是原点、空线。
 *
 * `tolLocal` ≤ 0 表示关着（开关关了或按着 Alt 时传 0，不用另开分支），轴锁照样生效。
 */
export const snapLocal = (
    targets: SnapTargets, pt: Point, tolLocal: number, opts: SnapLocalOptions = {}
): SnapResult => {
    let p: Point = {x: pt.x, y: pt.y};
    let locked: 'x' | 'y' | undefined;
    if (opts.axisLock) {
        const {from} = opts.axisLock;
        if (Math.abs(p.x - from.x) >= Math.abs(p.y - from.y)) {
            locked = 'y';
            p = {x: p.x, y: from.y};
        } else {
            locked = 'x';
            p = {x: from.x, y: p.y};
        }
    }
    if (!(tolLocal > 0)) {
        return {pt: p, guides: [], locked};
    }
    const r = snapPoint(targets, p, tolLocal, {grid: opts.grid ?? 0, reach: opts.reach ?? 0});
    let out: Point = {x: r.at.x, y: r.at.y};
    let guides = r.guides;
    if (locked === 'y') {
        out = {x: out.x, y: p.y};
        guides = guides.filter(g => g.x !== undefined);
    } else if (locked === 'x') {
        out = {x: p.x, y: out.y};
        guides = guides.filter(g => g.y !== undefined);
    }
    return {pt: out, guides, locked};
};

/** 一条参考线在本地坐标里的两个端点（画 `<line>` 用）。 */
export const guideSegment = (g: Guide): {x1: number; y1: number; x2: number; y2: number} =>
    (g.x !== undefined
        ? {x1: g.x, y1: g.from, x2: g.x, y2: g.to}
        : {x1: g.from, y1: g.y ?? 0, x2: g.to, y2: g.y ?? 0});
