import {Mat, Vec, apply, cubicAt, vec} from './geom';
import {Anchor, PathData, SubPath, segments} from './path';

/**
 * 形状的加减交叉。
 *
 * 做法是先把曲线拍成折线，再在折线上做布尔 —— 直接在贝塞尔之间求交要解高次
 * 方程，而且交点处还得把曲线切开重新拟合，代价和出错的机会都大得多。拍成折线
 * 之后一切都是线段和线段的事，剩下的只是分类和串联。
 *
 * 代价是结果没有曲线了。这是这类实现的通病，也是这里明确接受的：拍的时候按容
 * 差细分，肉眼看不出直线段，而拿到结果之后还可以用节点工具接着改。
 *
 * 唯一的例外是「排除」：两个形状按奇偶填充规则叠在一起，本来就等于异或，不需
 * 要算任何交点，所以那一条走的是另一条更好的路 —— 曲线原样保留。
 */

export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude';

/** 一圈闭合的折线。 */
type Ring = Vec[];

/**
 * 把一条三次曲线按容差拆成折线。
 *
 * 段数按控制多边形的长度估，长的多拆几段 —— 固定段数会让小曲线过度细分、大
 * 曲线出现折角。
 */
const flattenCubic = (
    out: Vec[], p0: Vec, c0: Vec, c1: Vec, p1: Vec, tolerance: number
): void => {
    /*
     * 直的就别拆了。
     *
     * 矩形的每条边也是一段三次曲线，只是手柄长度为零。不认出来的话，一条 100
     * 单位长的直边会被拆成上百个点，合并两个矩形出来五百多个节点 —— 结果是对
     * 的，但没人能编辑。
     */
    const straight = offLine(p0, p1, c0) <= tolerance && offLine(p0, p1, c1) <= tolerance;
    const rough = Math.hypot(c0.x - p0.x, c0.y - p0.y) +
        Math.hypot(c1.x - c0.x, c1.y - c0.y) +
        Math.hypot(p1.x - c1.x, p1.y - c1.y);
    const steps = straight
        ? 1
        : Math.max(1, Math.min(96, Math.ceil(rough / Math.max(tolerance, 1e-6))));
    for (let i = 1; i <= steps; i++) {
        out.push(cubicAt({p0, c0, c1, p1}, i / steps));
    }
};

/** 一条路径在某个变换下的闭合折线圈。开口的子路径按闭合处理，布尔只对面积说话。 */
export const flattenPath = (
    path: PathData, matrix: Mat, tolerance: number
): Ring[] => {
    const rings: Ring[] = [];
    for (const sub of path.subPaths) {
        if (sub.anchors.length < 2) {
            continue;
        }
        const points: Vec[] = [apply(matrix, sub.anchors[0].at)];
        for (const {cubic} of segments({...sub, closed: true})) {
            flattenCubic(
                points,
                apply(matrix, cubic.p0), apply(matrix, cubic.c0),
                apply(matrix, cubic.c1), apply(matrix, cubic.p1),
                tolerance
            );
        }
        // 首尾重合的那一个点去掉，环靠索引回绕闭合。
        while (points.length > 1 && near(points[0], points[points.length - 1], 1e-9)) {
            points.pop();
        }
        if (points.length >= 3) {
            rings.push(points);
        }
    }
    return rings;
};

/** 点到直线 ab 的距离；ab 退化成一点时就是到那个点的距离。 */
const offLine = (a: Vec, b: Vec, p: Vec): number => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-12) {
        return Math.hypot(p.x - a.x, p.y - a.y);
    }
    return Math.abs(((p.x - a.x) * dy) - ((p.y - a.y) * dx)) / length;
};

const near = (a: Vec, b: Vec, eps: number): boolean =>
    Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

/**
 * 点在不在这组圈里，按非零环绕数算。
 *
 * 用环绕数而不是奇偶：一个甜甜圈是外圈加一个反向的内圈，奇偶规则下把两圈都当
 * 独立边界，会把洞和实心搞反。
 */
const windingOf = (ring: Ring, p: Vec): number => {
    let winding = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        if (a.y <= p.y) {
            if (b.y > p.y && cross(a, b, p) > 0) {
                winding++;
            }
        } else if (b.y <= p.y && cross(a, b, p) < 0) {
            winding--;
        }
    }
    return winding;
};

const inside = (rings: Ring[], p: Vec): boolean =>
    rings.reduce((sum, ring) => sum + windingOf(ring, p), 0) !== 0;

const cross = (a: Vec, b: Vec, p: Vec): number =>
    ((b.x - a.x) * (p.y - a.y)) - ((p.x - a.x) * (b.y - a.y));

/** 两条线段的交点参数，没有真正相交就是空。 */
const meet = (
    a0: Vec, a1: Vec, b0: Vec, b1: Vec
): {t: number; u: number} | null => {
    const rx = a1.x - a0.x;
    const ry = a1.y - a0.y;
    const sx = b1.x - b0.x;
    const sy = b1.y - b0.y;
    const denominator = (rx * sy) - (ry * sx);
    if (Math.abs(denominator) < 1e-12) {
        // 平行或共线：共线重叠的处理留给分类那一步，这里不切。
        return null;
    }
    const t = (((b0.x - a0.x) * sy) - ((b0.y - a0.y) * sx)) / denominator;
    const u = (((b0.x - a0.x) * ry) - ((b0.y - a0.y) * rx)) / denominator;
    if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) {
        return null;
    }
    return {t, u};
};

/** 一条被切开之后的有向小段。 */
interface Piece {
    from: Vec;
    to: Vec;
}

/**
 * 把一组圈按另一组圈的边界切开。
 *
 * 切完之后每一小段要么整段在里面、要么整段在外面，中点测一次就能定性 —— 这
 * 是整个算法成立的前提。
 */
const cutBy = (rings: Ring[], others: Ring[]): Piece[] => {
    const pieces: Piece[] = [];
    for (const ring of rings) {
        for (let i = 0; i < ring.length; i++) {
            const a0 = ring[i];
            const a1 = ring[(i + 1) % ring.length];
            const ts: number[] = [];
            for (const other of others) {
                for (let j = 0; j < other.length; j++) {
                    const hit = meet(a0, a1, other[j], other[(j + 1) % other.length]);
                    if (hit) {
                        ts.push(Math.min(1, Math.max(0, hit.t)));
                    }
                }
            }
            ts.push(0, 1);
            ts.sort((x, y) => x - y);
            for (let k = 0; k + 1 < ts.length; k++) {
                if (ts[k + 1] - ts[k] < 1e-9) {
                    continue;
                }
                pieces.push({
                    from: lerp(a0, a1, ts[k]),
                    to: lerp(a0, a1, ts[k + 1])
                });
            }
        }
    }
    return pieces;
};

const lerp = (a: Vec, b: Vec, t: number): Vec =>
    vec(a.x + ((b.x - a.x) * t), a.y + ((b.y - a.y) * t));

const midpoint = (piece: Piece): Vec =>
    vec((piece.from.x + piece.to.x) / 2, (piece.from.y + piece.to.y) / 2);

/**
 * 把一堆首尾相接的小段串成闭合的圈。
 *
 * 端点先量化到一个网格上再配对：切出来的两段在同一个交点处的坐标是分别算出来
 * 的，差在最后几位，直接比相等永远配不上。
 */
const chain = (pieces: Piece[], grid: number): Ring[] => {
    const key = (p: Vec): string =>
        `${Math.round(p.x / grid)},${Math.round(p.y / grid)}`;

    const outgoing = new Map<string, Piece[]>();
    for (const piece of pieces) {
        if (near(piece.from, piece.to, grid / 2)) {
            continue;
        }
        const at = key(piece.from);
        const list = outgoing.get(at);
        if (list) {
            list.push(piece);
        } else {
            outgoing.set(at, [piece]);
        }
    }

    const rings: Ring[] = [];
    const used = new Set<Piece>();
    for (const start of pieces) {
        if (used.has(start)) {
            continue;
        }
        const ring: Vec[] = [start.from];
        let current = start;
        used.add(current);
        // 上限防死循环：段数就是最长可能的圈长。
        for (let step = 0; step < pieces.length + 1; step++) {
            ring.push(current.to);
            if (key(current.to) === key(start.from)) {
                break;
            }
            const next = (outgoing.get(key(current.to)) ?? []).find(p => !used.has(p));
            if (!next) {
                break;
            }
            used.add(next);
            current = next;
        }
        if (ring.length >= 4 && key(ring[ring.length - 1]) === key(ring[0])) {
            ring.pop();
            rings.push(ring);
        }
    }
    return rings;
};

/** 圈的有向面积，用来判方向。 */
export const ringArea = (ring: Ring): number => {
    let sum = 0;
    for (let i = 0; i < ring.length; i++) {
        const a = ring[i];
        const b = ring[(i + 1) % ring.length];
        sum += (a.x * b.y) - (b.x * a.y);
    }
    return sum / 2;
};

const reversed = (piece: Piece): Piece => ({from: piece.to, to: piece.from});

/**
 * 两组圈的布尔运算，结果还是一组圈。
 *
 * `exclude` 不走这里 —— 见文件开头。
 */
/**
 * 把一组圈的绕向统一。
 *
 * 这一步不做的话，两个方向相反的形状根本串不起来：串联靠的是「上一段的终点等
 * 于下一段的起点」，而一顺一逆的两条边界在同一个交点处，一个是终点另一个也是
 * 终点。一个圆和一个矩形恰好就是相反的绕向，于是相交出来是空的。
 *
 * 规则是按嵌套层数定：在本组里被偶数个圈包着的是外圈，走正向；奇数个的是洞，
 * 走反向。这样一个甜甜圈进来还是甜甜圈。
 */
const normalise = (rings: Ring[]): Ring[] => rings.map((ring, i) => {
    let depth = 0;
    for (let j = 0; j < rings.length; j++) {
        if (j !== i && windingOf(rings[j], ring[0]) !== 0) {
            depth++;
        }
    }
    const want = depth % 2 === 0 ? 1 : -1;
    return Math.sign(ringArea(ring)) === want ? ring : [...ring].reverse();
});

export const combineRings = (
    left: Ring[], right: Ring[], op: Exclude<BooleanOp, 'exclude'>, grid: number
): Ring[] => {
    const a = normalise(left);
    const b = normalise(right);
    const fromA = cutBy(a, b);
    const fromB = cutBy(b, a);
    const keep: Piece[] = [];

    for (const piece of fromA) {
        const within = inside(b, midpoint(piece));
        if (op === 'union' ? !within : op === 'intersect' ? within : !within) {
            keep.push(piece);
        }
    }
    for (const piece of fromB) {
        const within = inside(a, midpoint(piece));
        if (op === 'union') {
            if (!within) {
                keep.push(piece);
            }
        } else if (op === 'intersect') {
            if (within) {
                keep.push(piece);
            }
        } else if (within) {
            // 减法：被挖掉的那一块，边界要反过来走才是个洞。
            keep.push(reversed(piece));
        }
    }
    return chain(keep, grid).map(ring => dropCollinear(ring, grid / 2));
};

/**
 * 把一圈里连成直线的点合掉。
 *
 * 切开、分类、再串起来之后，一条原本笔直的边上留着一串共线的点：交点是真的要
 * 留，但它两侧那些只是细分产物的点没有意义。留着它们，结果虽然对，但用节点工
 * 具去改的时候要一个一个躲开。
 */
export const dropCollinear = (ring: Ring, tolerance: number): Ring => {
    if (ring.length < 4) {
        return ring;
    }
    const out: Vec[] = [];
    for (let i = 0; i < ring.length; i++) {
        const before = out.length ? out[out.length - 1] : ring[(i - 1 + ring.length) % ring.length];
        const after = ring[(i + 1) % ring.length];
        if (offLine(before, after, ring[i]) > tolerance) {
            out.push(ring[i]);
        }
    }
    // 全共线说明这圈退化成一条线，没有面积，扔掉。
    return out.length >= 3 ? out : ring;
};

/** 一圈折线变回路径的一个子路径，全是角点。 */
const ringToSubPath = (ring: Ring): SubPath => ({
    anchors: ring.map((at): Anchor => ({
        at,
        in: vec(0, 0),
        out: vec(0, 0),
        join: 'sharp'
    })),
    closed: true
});

export const ringsToPath = (rings: Ring[]): PathData => ({
    subPaths: rings.map(ringToSubPath)
});
