import {Doc, GradientFill, NodeId, findNode, isGradient, localBounds, matrixTo} from '../model/doc';
import {Mat, Rect, Vec, apply, invert, vec} from '../model/geom';
import {Theme} from './render';
import {Viewport, toDocument, toScreen} from './viewport';

/**
 * 画布上的渐变控制器。
 *
 * 和选择框、缩放把手一样**画在屏幕空间**：一条渐变轴在 10% 和 800% 下都得是同样
 * 粗的一条线、同样大的一颗把手，缩放画布时它不该跟着变胖。所以这里先把几何换算
 * 到屏幕坐标再画，不给画布套任何变换。
 *
 * 渐变的坐标存的是「包围盒的 0..1」，但**角度和半径是文档单位里的**（画的时候也
 * 是这么用的，见 gradient.ts），所以中间必须经过一次文档局部空间，不能直接在
 * 0..1 里转角度 —— 在一个长条形状上那样转出来的椭圆是歪的。
 */

/** 哪一个把手。mid:N 是第 N 个色标和它下一个之间的那颗力度点。 */
export type GradKey = 'from' | 'to' | 'line' | 'centre' | 'rx' | 'ry' | 'spin' | string;

export interface GradientTarget {
    id: NodeId;
    /** 第几层填充。 */
    layer: number;
    /** 在描边上还是在填充上。 */
    on?: 'fill' | 'stroke';
}

export interface GradientRig {
    fill: GradientFill;
    /** 图形自己的包围盒，渐变坐标的参照。 */
    box: Rect;
    /** 图形局部坐标 -> 文档坐标。 */
    matrix: Mat;
    /** 把手：屏幕坐标。顺序就是命中测试的优先顺序。 */
    handles: {key: GradKey; at: Vec; kind: 'end' | 'mid' | 'centre' | 'spin'}[];
    /** 轴线：屏幕坐标的折线，画在把手底下。 */
    lines: Vec[][];
    /** 等色线示意：菱形 / 椭圆的那一圈。 */
    ring: Vec[] | null;
}

const TWO_PI = Math.PI * 2;

/** 把手半径（屏幕像素）。够大到好抓，又不至于盖住底下的画。 */
const END_R = 6;
const MID_R = 3.5;

/** 旋转把手离半径把手多远，屏幕像素。 */
const SPIN_GAP = 18;

const rot = (v: Vec, angle: number): Vec => ({
    x: (v.x * Math.cos(angle)) - (v.y * Math.sin(angle)),
    y: (v.x * Math.sin(angle)) + (v.y * Math.cos(angle))
});

/** 这一层填充的渐变，取不到就是 null。 */
export const gradientOf = (doc: Doc, target: GradientTarget | null): GradientFill | null => {
    if (!target) {
        return null;
    }
    const node = findNode(doc, target.id);
    if (!node || (node.kind !== 'path' && node.kind !== 'text')) {
        return null;
    }
    const fill = target.on === 'stroke'
        ? node.strokes[target.layer]?.fill
        : node.fills[target.layer];
    return isGradient(fill) && fill.on !== false ? fill : null;
};

/** 每个色标到下一个色标之间，50% 落在整条渐变的哪个位置上。 */
const midPositions = (fill: GradientFill): {index: number; at: number}[] => {
    const out: {index: number; at: number}[] = [];
    for (let i = 0; i < fill.stops.length - 1; i++) {
        const a = fill.stops[i];
        const b = fill.stops[i + 1];
        if (b.at - a.at < 0.02) {
            // 两个色标挨得太近，中点画出来也是一坨，抓不住。
            continue;
        }
        out.push({index: i, at: a.at + ((b.at - a.at) * (a.bias ?? 0.5))});
    }
    return out;
};

/**
 * 控制器的全套几何。
 *
 * 一次算好，画和命中测试共用 —— 分开算过一次，结果是把手画在一处、点在另一处。
 */
export const gradientRig = (
    doc: Doc, view: Viewport, target: GradientTarget | null
): GradientRig | null => {
    const fill = gradientOf(doc, target);
    if (!fill || !target) {
        return null;
    }
    const node = findNode(doc, target.id);
    const box = node ? localBounds(node) : null;
    if (!box || box.width <= 0 || box.height <= 0) {
        return null;
    }
    const matrix = matrixTo(doc, target.id);
    /** 包围盒的 0..1 -> 屏幕。 */
    const S = (u: Vec): Vec => toScreen(view, apply(matrix, vec(
        box.x + (u.x * box.width),
        box.y + (u.y * box.height)
    )));
    /** 文档局部的一个向量（相对中心）加到 0..1 坐标上。 */
    const fromCentre = (centre: Vec, d: Vec): Vec => vec(
        centre.x + (d.x / box.width),
        centre.y + (d.y / box.height)
    );

    const handles: GradientRig['handles'] = [];
    const lines: Vec[][] = [];
    let ring: Vec[] | null = null;

    if (fill.kind === 'linear') {
        const from = S(fill.from);
        const to = S(fill.to);
        lines.push([from, to]);
        handles.push({key: 'from', at: from, kind: 'end'});
        handles.push({key: 'to', at: to, kind: 'end'});
        for (const mid of midPositions(fill)) {
            handles.push({
                key: `mid:${mid.index}`,
                at: S(vec(
                    fill.from.x + ((fill.to.x - fill.from.x) * mid.at),
                    fill.from.y + ((fill.to.y - fill.from.y) * mid.at)
                )),
                kind: 'mid'
            });
        }
        return {fill, box, matrix, handles, lines, ring};
    }

    const angle = fill.angle ?? 0;
    const rx = Math.abs(fill.radius.x) * box.width;
    const ry = Math.abs(fill.radius.y) * box.height;
    const centre = S(fill.centre);
    const axisX = S(fromCentre(fill.centre, rot(vec(rx, 0), angle)));
    const axisY = S(fromCentre(fill.centre, rot(vec(0, ry), angle)));

    lines.push([centre, axisX]);
    lines.push([centre, axisY]);

    /* 等色线的示意圈：径向是椭圆，菱形是菱形，角度渐变是那一圈。 */
    const ringPoints: Vec[] = [];
    if (fill.kind === 'diamond') {
        for (const d of [vec(rx, 0), vec(0, ry), vec(-rx, 0), vec(0, -ry)]) {
            ringPoints.push(S(fromCentre(fill.centre, rot(d, angle))));
        }
    } else {
        for (let i = 0; i < 48; i++) {
            const a = (i / 48) * TWO_PI;
            ringPoints.push(S(fromCentre(
                fill.centre, rot(vec(rx * Math.cos(a), ry * Math.sin(a)), angle)
            )));
        }
    }
    ring = ringPoints;

    handles.push({key: 'centre', at: centre, kind: 'centre'});
    handles.push({key: 'rx', at: axisX, kind: 'end'});
    handles.push({key: 'ry', at: axisY, kind: 'end'});

    // 旋转把手顺着长半径再往外站一截，永远不会压在半径把手上。
    const dx = axisX.x - centre.x;
    const dy = axisX.y - centre.y;
    const len = Math.hypot(dx, dy) || 1;
    handles.push({
        key: 'spin',
        at: vec(axisX.x + ((dx / len) * SPIN_GAP), axisX.y + ((dy / len) * SPIN_GAP)),
        kind: 'spin'
    });
    lines.push([axisX, handles[handles.length - 1].at]);

    for (const mid of midPositions(fill)) {
        const at = fill.kind === 'angular'
            // 角度渐变的进度是绕一圈的角度，中点也就落在那一圈上。
            ? fromCentre(fill.centre, rot(vec(
                rx * Math.cos(mid.at * TWO_PI), ry * Math.sin(mid.at * TWO_PI)
            ), angle))
            : fromCentre(fill.centre, rot(vec(rx * mid.at, 0), angle));
        handles.push({key: `mid:${mid.index}`, at: S(at), kind: 'mid'});
    }

    return {fill, box, matrix, handles, lines, ring};
};

/* 画 ---------------------------------------------------------------------- */

const circle = (
    ctx: CanvasRenderingContext2D, at: Vec, r: number, fill: string, edge: string
): void => {
    ctx.beginPath();
    ctx.arc(at.x, at.y, r, 0, TWO_PI);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = edge;
    ctx.stroke();
};

export const drawGradientRig = (
    ctx: CanvasRenderingContext2D, rig: GradientRig, theme: Theme
): void => {
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    if (rig.ring && rig.ring.length > 2) {
        ctx.beginPath();
        rig.ring.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.closePath();
        ctx.setLineDash([4, 4]);
        ctx.lineWidth = 1;
        ctx.strokeStyle = theme.handleEdge;
        ctx.globalAlpha = 0.55;
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
    }

    /*
     * 轴线画两遍：先一条粗的半透明深色，再压一条细的亮色。
     *
     * 渐变的把手常常正落在它自己画出来的颜色上（亮底上的亮线），一条线怎么调都
     * 会在某个颜色上看不见；深浅各一条无论底下是什么都分得出来。
     */
    for (const line of rig.lines) {
        ctx.beginPath();
        line.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.lineWidth = 3;
        ctx.strokeStyle = 'rgba(0,0,0,0.35)';
        ctx.stroke();
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = theme.handle;
        ctx.stroke();
    }

    for (const handle of rig.handles) {
        if (handle.kind === 'mid') {
            circle(ctx, handle.at, MID_R, theme.handle, theme.handleEdge);
        } else if (handle.kind === 'spin') {
            circle(ctx, handle.at, END_R - 1.5, theme.handleEdge, theme.handle);
        } else if (handle.kind === 'centre') {
            circle(ctx, handle.at, END_R, theme.handle, theme.handleEdge);
            circle(ctx, handle.at, 1.6, theme.handleEdge, theme.handleEdge);
        } else {
            circle(ctx, handle.at, END_R, theme.handle, theme.handleEdge);
        }
    }
    ctx.restore();
};

/* 命中测试与拖动 ------------------------------------------------------------ */

/** 抓得住的范围，屏幕像素。比画出来的略大一圈。 */
const GRAB = 9;

export const gradientHandleAt = (rig: GradientRig, at: Vec): GradKey | null => {
    let best: {key: GradKey; d: number} | null = null;
    for (const handle of rig.handles) {
        const d = Math.hypot(handle.at.x - at.x, handle.at.y - at.y);
        const reach = handle.kind === 'mid' ? GRAB - 2 : GRAB;
        if (d <= reach && (!best || d < best.d)) {
            best = {key: handle.key, d};
        }
    }
    if (best) {
        return best.key;
    }
    // 线性渐变的轴线本身也能抓：拖它是整条渐变一起搬。
    if (rig.fill.kind === 'linear' && rig.lines[0]) {
        const [a, b] = rig.lines[0];
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len2 = (vx * vx) + (vy * vy);
        if (len2 > 1) {
            const t = Math.min(1, Math.max(0,
                (((at.x - a.x) * vx) + ((at.y - a.y) * vy)) / len2));
            const d = Math.hypot(a.x + (vx * t) - at.x, a.y + (vy * t) - at.y);
            if (d <= 5) {
                return 'line';
            }
        }
    }
    return null;
};

export const gradientCursor = (key: GradKey): string => {
    if (key === 'line') {
        return 'move';
    }
    if (key === 'spin') {
        return 'grab';
    }
    return 'pointer';
};

/** 屏幕点换成「包围盒的 0..1」。 */
export const gradientPoint = (rig: GradientRig, screen: Vec, view: Viewport): Vec | null => {
    const back = invert(rig.matrix);
    if (!back) {
        return null;
    }
    const local = apply(back, toDocument(view, screen));
    return vec(
        (local.x - rig.box.x) / rig.box.width,
        (local.y - rig.box.y) / rig.box.height
    );
};

/** Shift 时把方向卡到 15 度一格上，长度留着。 */
const snapAngle = (d: Vec): Vec => {
    const step = Math.PI / 12;
    const angle = Math.round(Math.atan2(d.y, d.x) / step) * step;
    const len = Math.hypot(d.x, d.y);
    return vec(Math.cos(angle) * len, Math.sin(angle) * len);
};

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/**
 * 拖一颗把手拖出来的新填充。
 *
 * `unit` 是指针此刻在包围盒 0..1 里的位置，`start` 是按下时的位置 —— 拖轴线那
 * 一下要的是位移，别的要的是绝对位置。
 */
export const dragGradient = (
    fill: GradientFill, box: Rect, key: GradKey, unit: Vec, start: Vec, shift: boolean
): GradientFill => {
    /** 0..1 的一个向量换成文档局部的向量（半径和角度都在那边量）。 */
    const toLocal = (d: Vec): Vec => vec(d.x * box.width, d.y * box.height);

    if (fill.kind === 'linear') {
        if (key === 'line') {
            const dx = unit.x - start.x;
            const dy = unit.y - start.y;
            return {
                ...fill,
                from: vec(fill.from.x + dx, fill.from.y + dy),
                to: vec(fill.to.x + dx, fill.to.y + dy)
            };
        }
        if (key === 'from' || key === 'to') {
            const anchor = key === 'from' ? fill.to : fill.from;
            let moved = unit;
            if (shift) {
                const d = snapAngle(toLocal(vec(unit.x - anchor.x, unit.y - anchor.y)));
                moved = vec(anchor.x + (d.x / box.width), anchor.y + (d.y / box.height));
            }
            return key === 'from' ? {...fill, from: moved} : {...fill, to: moved};
        }
    }

    if (fill.kind !== 'linear') {
        const angle = fill.angle ?? 0;
        if (key === 'centre') {
            return {...fill, centre: unit};
        }
        const d = toLocal(vec(unit.x - fill.centre.x, unit.y - fill.centre.y));
        const len = Math.hypot(d.x, d.y);
        if (key === 'rx') {
            const turned = shift
                ? Math.round(Math.atan2(d.y, d.x) / (Math.PI / 12)) * (Math.PI / 12)
                : Math.atan2(d.y, d.x);
            return {
                ...fill,
                angle: turned,
                radius: vec(Math.max(len / box.width, 1e-4), fill.radius.y)
            };
        }
        if (key === 'ry') {
            // 只改短半径，方向留给 rx / spin 管 —— 两个把手都能转，转出来的角度
            // 会互相打架，谁最后动谁说了算，拖着拖着就转飞了。
            return {...fill, radius: vec(fill.radius.x, Math.max(len / box.height, 1e-4))};
        }
        if (key === 'spin') {
            const turned = shift
                ? Math.round(Math.atan2(d.y, d.x) / (Math.PI / 12)) * (Math.PI / 12)
                : Math.atan2(d.y, d.x);
            return {...fill, angle: turned};
        }
        if (typeof key === 'string' && key.startsWith('mid:')) {
            const i = Number(key.slice(4));
            const a = fill.stops[i];
            const b = fill.stops[i + 1];
            if (!a || !b || b.at - a.at < 1e-6) {
                return fill;
            }
            const local = rot(d, -angle);
            const t = fill.kind === 'angular'
                ? (((Math.atan2(local.y / Math.max(fill.radius.y * box.height, 1e-6),
                    local.x / Math.max(fill.radius.x * box.width, 1e-6)) / TWO_PI) % 1) + 1) % 1
                : local.x / Math.max(Math.abs(fill.radius.x) * box.width, 1e-6);
            const bias = clamp((t - a.at) / (b.at - a.at), 0.05, 0.95);
            return {
                ...fill,
                stops: fill.stops.map((s, j) => (j === i ? {...s, bias} : s))
            };
        }
        return fill;
    }

    if (typeof key === 'string' && key.startsWith('mid:')) {
        const i = Number(key.slice(4));
        const a = fill.stops[i];
        const b = fill.stops[i + 1];
        if (!a || !b || b.at - a.at < 1e-6) {
            return fill;
        }
        const axis = toLocal(vec(fill.to.x - fill.from.x, fill.to.y - fill.from.y));
        const len2 = (axis.x * axis.x) + (axis.y * axis.y);
        if (len2 < 1e-9) {
            return fill;
        }
        const p = toLocal(vec(unit.x - fill.from.x, unit.y - fill.from.y));
        const t = ((p.x * axis.x) + (p.y * axis.y)) / len2;
        const bias = clamp((t - a.at) / (b.at - a.at), 0.05, 0.95);
        return {...fill, stops: fill.stops.map((s, j) => (j === i ? {...s, bias} : s))};
    }

    return fill;
};
