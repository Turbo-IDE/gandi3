import {
    Cubic, Rect, Vec, cubicBounds, cubicNearest, distance, rectGrow, rectUnion, vec
} from './geom';

/**
 * A path, stored as anchors rather than as commands.
 *
 * SVG's `d` is a list of instructions, which is convenient to draw and awful
 * to edit: the handle you drag belongs to two commands at once, and half the
 * work of a node editor is keeping them agreeing. So a path here is a list of
 * *points*, each carrying the handle either side of it, which is what the user
 * actually manipulates and what every vector editor's node tool operates on.
 * Commands are generated on the way out.
 *
 * `in` and `out` are offsets from the anchor, not absolute positions. That way
 * moving an anchor moves its handles with it for free, which is the common
 * case, and mirroring a handle is a negation rather than a reflection about a
 * point.
 */

export interface Anchor {
    at: Vec;
    /** Control point arriving at this anchor, relative to it. */
    in: Vec;
    /** Control point leaving this anchor, relative to it. */
    out: Vec;
    /**
     * Whether the two handles are locked into a straight line.
     *
     * 'sharp' is a corner: the handles are independent. 'smooth' keeps them
     * opposite and equal. 'tangent' keeps them opposite but lets the lengths
     * differ, which is what Illustrator does when you alt-drag one side.
     */
    join?: 'sharp' | 'smooth' | 'tangent';
    /** Local circle radius override: undefined inherits, zero keeps this corner sharp. */
    cornerRadius?: number;
}

export interface SubPath {
    anchors: Anchor[];
    closed: boolean;
}

export interface PathData {
    subPaths: SubPath[];
}

export const anchor = (at: Vec, inHandle?: Vec, outHandle?: Vec): Anchor => ({
    at,
    in: inHandle ?? vec(0, 0),
    out: outHandle ?? vec(0, 0),
    join: inHandle || outHandle ? 'smooth' : 'sharp'
});

export const emptyPath = (): PathData => ({subPaths: []});

/** The cubic between two consecutive anchors. */
export const segment = (from: Anchor, to: Anchor): Cubic => ({
    p0: from.at,
    c0: vec(from.at.x + from.out.x, from.at.y + from.out.y),
    c1: vec(to.at.x + to.in.x, to.at.y + to.in.y),
    p1: to.at
});

/** Every cubic in a sub-path, closing segment included when it is closed. */
export function* segments(sub: SubPath): Generator<{cubic: Cubic; index: number}> {
    const n = sub.anchors.length;
    for (let i = 0; i + 1 < n; i++) {
        yield {cubic: segment(sub.anchors[i], sub.anchors[i + 1]), index: i};
    }
    if (sub.closed && n > 1) {
        yield {cubic: segment(sub.anchors[n - 1], sub.anchors[0]), index: n - 1};
    }
}

/**
 * The path's bounds, optionally allowing for a stroke.
 *
 * The stroke allowance is half the width all round, which is right for a butt
 * cap on a straight run and slightly generous on a sharp corner -- a mitre can
 * reach further than half the width. Generous is the safe direction: a
 * selection box a little too big is untidy, one a little too small clips.
 */
export const pathBounds = (path: PathData, strokeWidth = 0): Rect | null => {
    let box: Rect | null = null;
    for (const sub of path.subPaths) {
        if (sub.anchors.length === 1) {
            const p = sub.anchors[0].at;
            box = rectUnion(box, {x: p.x, y: p.y, width: 0, height: 0});
            continue;
        }
        for (const {cubic} of segments(sub)) {
            box = rectUnion(box, cubicBounds(cubic));
        }
    }
    if (box && strokeWidth > 0) {
        box = rectGrow(box, strokeWidth / 2);
    }
    return box;
};

/** Lay a path into a canvas or Path2D. */
export const tracePath = (path: PathData, ctx: CanvasRenderingContext2D | Path2D): void => {
    for (const sub of path.subPaths) {
        const {anchors} = sub;
        if (anchors.length === 0) {
            continue;
        }
        ctx.moveTo(anchors[0].at.x, anchors[0].at.y);
        for (let i = 0; i + 1 < anchors.length; i++) {
            const a = anchors[i];
            const b = anchors[i + 1];
            ctx.bezierCurveTo(
                a.at.x + a.out.x, a.at.y + a.out.y,
                b.at.x + b.in.x, b.at.y + b.in.y,
                b.at.x, b.at.y
            );
        }
        if (sub.closed && anchors.length > 1) {
            const a = anchors[anchors.length - 1];
            const b = anchors[0];
            ctx.bezierCurveTo(
                a.at.x + a.out.x, a.at.y + a.out.y,
                b.at.x + b.in.x, b.at.y + b.in.y,
                b.at.x, b.at.y
            );
            ctx.closePath();
        }
    }
};

/**
 * The nearest point on the path to `p`, or null past `within`.
 *
 * What the node tool uses to decide whether a click landed on the outline, and
 * where on it -- inserting a point needs the sub-path, the segment and the t.
 */
export const nearestOnPath = (
    path: PathData, p: Vec, within: number
): {sub: number; index: number; t: number; at: Vec; distance: number} | null => {
    let best: {sub: number; index: number; t: number; at: Vec; distance: number} | null = null;
    for (let s = 0; s < path.subPaths.length; s++) {
        for (const {cubic, index} of segments(path.subPaths[s])) {
            const near = cubicNearest(cubic, p);
            if (near.distance <= within && (!best || near.distance < best.distance)) {
                best = {
                    sub: s,
                    index,
                    t: near.t,
                    at: {
                        x: cubic.p0.x, y: cubic.p0.y
                    },
                    distance: near.distance
                };
                // Recompute the actual point rather than the start.
                const u = 1 - near.t;
                const t = near.t;
                best.at = vec(
                    (u * u * u * cubic.p0.x) + (3 * u * u * t * cubic.c0.x) +
                        (3 * u * t * t * cubic.c1.x) + (t * t * t * cubic.p1.x),
                    (u * u * u * cubic.p0.y) + (3 * u * u * t * cubic.c0.y) +
                        (3 * u * t * t * cubic.c1.y) + (t * t * t * cubic.p1.y)
                );
            }
        }
    }
    return best;
};

/** The anchor nearest `p`, for grabbing a point with the node tool. */
export const nearestAnchor = (
    path: PathData, p: Vec, within: number
): {sub: number; index: number; distance: number} | null => {
    let best: {sub: number; index: number; distance: number} | null = null;
    for (let s = 0; s < path.subPaths.length; s++) {
        const {anchors} = path.subPaths[s];
        for (let i = 0; i < anchors.length; i++) {
            const d = distance(anchors[i].at, p);
            if (d <= within && (!best || d < best.distance)) {
                best = {sub: s, index: i, distance: d};
            }
        }
    }
    return best;
};

/* Making the common shapes ----------------------------------------------- */

/** How far a control point reaches to approximate a quarter circle. */
const KAPPA = 0.5522847498307936;

export const rectanglePath = (x: number, y: number, w: number, h: number): PathData => ({
    subPaths: [{
        anchors: [
            anchor(vec(x, y)),
            anchor(vec(x + w, y)),
            anchor(vec(x + w, y + h)),
            anchor(vec(x, y + h))
        ],
        closed: true
    }]
});

export const ellipsePath = (cx: number, cy: number, rx: number, ry: number): PathData => {
    const ox = rx * KAPPA;
    const oy = ry * KAPPA;
    return {
        subPaths: [{
            anchors: [
                {at: vec(cx, cy - ry), in: vec(ox, 0), out: vec(-ox, 0), join: 'smooth'},
                {at: vec(cx - rx, cy), in: vec(0, -oy), out: vec(0, oy), join: 'smooth'},
                {at: vec(cx, cy + ry), in: vec(-ox, 0), out: vec(ox, 0), join: 'smooth'},
                {at: vec(cx + rx, cy), in: vec(0, oy), out: vec(0, -oy), join: 'smooth'}
            ],
            closed: true
        }]
    };
};

/**
 * 正多边形，装在一个椭圆里。
 *
 * 从正上方起画，跟所有设计工具一致 —— 一个六边形默认是尖朝上还是平朝上，是会
 * 被记住的细节，改了就不像了。
 */
export const polygonPath = (
    cx: number, cy: number, rx: number, ry: number, sides: number
): PathData => {
    const count = Math.max(3, Math.round(sides));
    const anchors: Anchor[] = [];
    for (let i = 0; i < count; i++) {
        const angle = (-Math.PI / 2) + ((i / count) * Math.PI * 2);
        anchors.push(anchor(vec(cx + (Math.cos(angle) * rx), cy + (Math.sin(angle) * ry))));
    }
    return {subPaths: [{anchors, closed: true}]};
};

/**
 * 星形。
 *
 * `inner` 是内圈相对外圈的比例。0.382 是黄金分割的平方，画出来是最常见的那种
 * 五角星 —— 比例再大星角就钝，再小就细得像针。
 */
export const starPath = (
    cx: number, cy: number, rx: number, ry: number,
    points: number, inner = 0.382
): PathData => {
    const count = Math.max(3, Math.round(points));
    const anchors: Anchor[] = [];
    for (let i = 0; i < count * 2; i++) {
        const angle = (-Math.PI / 2) + ((i / (count * 2)) * Math.PI * 2);
        const scale = i % 2 === 0 ? 1 : inner;
        anchors.push(anchor(vec(
            cx + (Math.cos(angle) * rx * scale),
            cy + (Math.sin(angle) * ry * scale)
        )));
    }
    return {subPaths: [{anchors, closed: true}]};
};

export const linePath = (from: Vec, to: Vec): PathData => ({
    subPaths: [{anchors: [anchor(from), anchor(to)], closed: false}]
});

/* Corner rounding --------------------------------------------------------- */

/** Resolve an override before the legacy per-subpath array (last entry repeats). */
export const effectiveCornerRadius = (
    path: PathData, legacyRadius: number | number[] | undefined, sub: number, index: number
): number => {
    const here = path.subPaths[sub]?.anchors[index];
    if (!here) return 0;
    const inherited = Array.isArray(legacyRadius)
        ? (legacyRadius[index] ?? legacyRadius[legacyRadius.length - 1] ?? 0)
        : (legacyRadius ?? 0);
    const radius = here.cornerRadius ?? inherited;
    return Number.isFinite(radius) && radius > 0 ? radius : 0;
};

/** Exact tangent-circle construction; the displayed path uses cubic approximations. */
export interface CornerFillet {
    requestedRadius: number;
    radius: number;
    setback: number;
    start: Vec;
    end: Vec;
    center: Vec;
    /** Signed radians in path coordinates (positive is clockwise on a Y-down canvas). */
    sweep: number;
}

const finitePoint = (p: Vec): boolean => Number.isFinite(p.x) && Number.isFinite(p.y);
const zeroHandle = (p: Vec): boolean => p.x === 0 && p.y === 0;

/**
 * Fillet two straight incident edges, never consuming more than half of either.
 * A positive extra setback limit can only tighten that conservative budget.
 * Curves (including handles belonging to neighbours) and degenerate corners
 * are deliberately left alone rather than reshaped by trimming their chords.
 */
export const filletCorner = (
    before: Anchor, here: Anchor, after: Anchor, requestedRadius: number,
    maximumSetback = Infinity
): CornerFillet | null => {
    if (!Number.isFinite(requestedRadius) || requestedRadius <= 0 ||
        !(maximumSetback > 0) ||
        !finitePoint(before.at) || !finitePoint(here.at) || !finitePoint(after.at) ||
        !zeroHandle(before.out) || !zeroHandle(here.in) ||
        !zeroHandle(here.out) || !zeroHandle(after.in)) return null;

    const toBefore = vec(before.at.x - here.at.x, before.at.y - here.at.y);
    const toAfter = vec(after.at.x - here.at.x, after.at.y - here.at.y);
    const lenBefore = Math.hypot(toBefore.x, toBefore.y);
    const lenAfter = Math.hypot(toAfter.x, toAfter.y);
    if (!Number.isFinite(lenBefore) || !Number.isFinite(lenAfter) ||
        lenBefore < 1e-9 || lenAfter < 1e-9) return null;
    const u = vec(toBefore.x / lenBefore, toBefore.y / lenBefore);
    const v = vec(toAfter.x / lenAfter, toAfter.y / lenAfter);
    const cross = (u.x * v.y) - (u.y * v.x);
    const dot = Math.max(-1, Math.min(1, (u.x * v.x) + (u.y * v.y)));
    const theta = Math.atan2(Math.abs(cross), dot);
    if (theta < 1e-7 || Math.PI - theta < 1e-7) return null;

    // Radius is NOT the edge setback except at 90 degrees: d = r / tan(theta/2).
    const tanHalf = Math.tan(theta / 2);
    const setback = Math.min(requestedRadius / tanHalf, lenBefore / 2, lenAfter / 2, maximumSetback);
    const radius = Math.min(requestedRadius, setback * tanHalf);
    const start = vec(here.at.x + (u.x * setback), here.at.y + (u.y * setback));
    const end = vec(here.at.x + (v.x * setback), here.at.y + (v.y * setback));
    const direction = -Math.sign(cross); // traversal turns from -u toward v
    // Start + signed left normal of incoming tangent avoids a near-straight bisector division.
    const center = vec(start.x + (direction * u.y * radius), start.y - (direction * u.x * radius));
    if (!(radius > 0) || !Number.isFinite(radius) || !finitePoint(start) ||
        !finitePoint(end) || !finitePoint(center)) return null;
    return {requestedRadius, radius, setback, start, end, center, sweep: direction * (Math.PI - theta)};
};

/**
 * Circular arc cubics with <=45-degree sweeps: maximum relative radial error
 * <4.3e-6 (apart from coordinate roundoff), tighter than a single 90-degree arc.
 * Generated anchors intentionally have no authoring cornerRadius override.
 */
const filletAnchors = (fillet: CornerFillet): Anchor[] => {
    const {start, end, center, radius, sweep} = fillet;
    const count = Math.ceil(Math.abs(sweep) / (Math.PI / 4));
    const step = sweep / count;
    const reach = (4 / 3) * radius * Math.tan(Math.abs(step) / 4);
    const direction = Math.sign(sweep);
    const startAngle = Math.atan2(start.y - center.y, start.x - center.x);
    const anchors: Anchor[] = [];
    for (let i = 0; i <= count; i++) {
        const angle = startAngle + (step * i);
        const normal = vec(Math.cos(angle), Math.sin(angle));
        const tangent = vec(-direction * normal.y * reach, direction * normal.x * reach);
        anchors.push({
            at: i === 0 ? start : i === count ? end :
                vec(center.x + (normal.x * radius), center.y + (normal.y * radius)),
            in: i === 0 ? vec(0, 0) : vec(-tangent.x, -tangent.y),
            out: i === count ? vec(0, 0) : tangent,
            join: 'tangent'
        });
    }
    return anchors;
};

/**
 * 平滑圆角（Figma 的 corner smoothing）：圆弧两头各换一段三次贝塞尔，曲率从直边的 0
 * 慢慢涨到圆弧的 1/R，不在切点上突变 —— iOS 图标那种角。
 *
 * 照 Figma 公开的推导（Daniel Furse, "Desperately seeking squircles"）：平滑度 s 时圆弧只剩
 * 原来转角的 (1 - s)，两头各让出 s/2 给过渡曲线；过渡曲线从直边上离角 p = (1 + s)·q 的地方
 * 起（q 是纯圆角在边上切进去的长度），前两个控制点都在直边上（a = 2b），第三个是圆弧切线和
 * 直边的交点。原文只推了 90°，这里按转角 φ 一般化：直角时和原文逐项相同。
 *
 * p 受相邻边长度限制（各占一半，和圆角同一份预算）：放不下时照 Figma 的「保留平滑」，
 * 圆弧和第三个控制点不动，把 a、b 压进剩下的长度里（b 至少留六分之一，曲线才不折）。
 */
const smoothAnchors = (
    before: Anchor, here: Anchor, after: Anchor, fillet: CornerFillet, smoothing: number
): Anchor[] | null => {
    const toBefore = vec(before.at.x - here.at.x, before.at.y - here.at.y);
    const toAfter = vec(after.at.x - here.at.x, after.at.y - here.at.y);
    const lenBefore = Math.hypot(toBefore.x, toBefore.y);
    const lenAfter = Math.hypot(toAfter.x, toAfter.y);
    const budget = Math.min(lenBefore / 2, lenAfter / 2);
    const phi = Math.abs(fillet.sweep);
    if (!(budget > 0) || !(phi > 1e-7) || phi > Math.PI - 1e-7) return null;
    // 本地坐标：角在原点，进来的边沿 +x 走向原点，转向 +y 那一侧；出去的边是 (cos φ, sin φ)。
    const ex = vec(-toBefore.x / lenBefore, -toBefore.y / lenBefore);
    const v = vec(toAfter.x / lenAfter, toAfter.y / lenAfter);
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);
    const ey = vec((v.x - (cosPhi * ex.x)) / sinPhi, (v.y - (cosPhi * ex.y)) / sinPhi);
    const world = (p: Vec): Vec => vec(here.at.x + (p.x * ex.x) + (p.y * ey.x), here.at.y + (p.x * ex.y) + (p.y * ey.y));
    const linear = (p: Vec): Vec => vec((p.x * ex.x) + (p.y * ey.x), (p.x * ex.y) + (p.y * ey.y));
    // 关于角平分线的镜像：前半个角翻过去就是后半个。
    const mirror = (p: Vec): Vec => vec((-p.x * cosPhi) - (p.y * sinPhi), (-p.x * sinPhi) + (p.y * cosPhi));

    const s = Math.max(0, Math.min(1, smoothing));
    const q = fillet.setback;
    const R = fillet.radius;
    const alpha = (phi * s) / 2;
    const toC2 = q - (R * Math.tan(alpha / 2));
    let p = (1 + s) * q;
    let b = (p - toC2) / 3;
    let a = 2 * b;
    if (p > budget) {
        const room = budget - toC2;
        b = Math.min(b, room - (room / 6));
        a = room - b;
        p = budget;
    }
    if (!(a >= 0) || !(b >= 0)) return null;

    const centre = vec(-q, R);
    const onArc = (angle: number): Vec => vec(centre.x + (R * Math.sin(angle)), centre.y - (R * Math.cos(angle)));
    const p1 = vec(-p, 0);
    const c1 = vec(-p + a, 0);
    const c2 = vec(-toC2, 0);
    const start = onArc(alpha);

    const local: {at: Vec; in: Vec; out: Vec}[] = [{at: p1, in: vec(0, 0), out: vec(a, 0)}];
    const sweep = phi - (2 * alpha);
    const toC2FromStart = vec(c2.x - start.x, c2.y - start.y);
    if (sweep < 1e-7) {
        const back = mirror(toC2FromStart);
        local.push({at: start, in: toC2FromStart, out: back});
    } else {
        const count = Math.ceil(sweep / (Math.PI / 4));
        const step = sweep / count;
        const reach = (4 / 3) * R * Math.tan(step / 4);
        for (let i = 0; i <= count; i++) {
            const angle = alpha + (step * i);
            const tangent = vec(Math.cos(angle) * reach, Math.sin(angle) * reach);
            local.push({
                at: i === count ? mirror(start) : onArc(angle),
                in: i === 0 ? toC2FromStart : vec(-tangent.x, -tangent.y),
                out: i === count ? mirror(toC2FromStart) : tangent
            });
        }
    }
    const endC1 = mirror(c1);
    const endP1 = mirror(p1);
    local.push({at: endP1, in: vec(endC1.x - endP1.x, endC1.y - endP1.y), out: vec(0, 0)});

    const anchors = local.map((k): Anchor => ({
        at: world(k.at), in: linear(k.in), out: linear(k.out), join: 'tangent'
    }));
    return anchors.every(k => finitePoint(k.at) && finitePoint(k.in) && finitePoint(k.out)) ? anchors : null;
};

/**
 * Non-destructively evaluate local circle radii. Requested radii remain on the
 * source; half-edge clamping affects only evaluated geometry. A local signed
 * turn handles convex and concave corners without depending on path winding.
 *
 * `smoothing`（0–1）不为 0 时圆角换成平滑圆角（见 smoothAnchors）；0 时和以前逐点相同。
 */
export const roundCorners = (
    path: PathData, radius: number | number[], smoothing = 0
): PathData => {
    const subPaths = path.subPaths.map((sub, s) => {
        const {anchors} = sub;
        const n = anchors.length;
        if (n < 3) return sub;
        const out: Anchor[] = [];
        let rounded = false;
        for (let i = 0; i < n; i++) {
            const here = anchors[i];
            const isEnd = !sub.closed && (i === 0 || i === n - 1);
            const r = effectiveCornerRadius(path, radius, s, i);
            const fillet = isEnd || r <= 0 ? null :
                filletCorner(anchors[(i - 1 + n) % n], here, anchors[(i + 1) % n], r);
            const smooth = fillet && smoothing > 0 ? smoothAnchors(
                anchors[(i - 1 + n) % n], here, anchors[(i + 1) % n], fillet, smoothing) : null;
            if (fillet) {
                out.push(...(smooth ?? filletAnchors(fillet)));
                rounded = true;
            } else {
                out.push(here);
            }
        }
        return rounded ? {...sub, anchors: out} : sub;
    });
    return subPaths.every((s, i) => s === path.subPaths[i]) ? path : {subPaths};
};

/** Evaluate overrides even when the inherited radius is absent or zero. */
export const drawnPath = (
    path: PathData, radius?: number | number[], smoothing?: number
): PathData => roundCorners(path, radius ?? 0, smoothing ?? 0);
