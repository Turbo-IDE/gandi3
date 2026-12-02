import {Cubic, Mat, Vec, apply, cubicAt, cubicBounds, cubicSplit, vec} from './geom';
import {Anchor, PathData, SubPath, segments} from './path';

/**
 * 形状的加减交叉 —— **保留曲线**的那一套。
 *
 * 老实现（boolean.ts）先把曲线拍成折线再做布尔，代价是结果里一条曲线都不剩：
 * 矩形减个圆出来上百个控制点，节点工具根本没法用。这里换成在曲线上直接做：
 *
 *   1. 求出两组路径之间所有真实交点（曲线对曲线，递归包围盒剪枝）；
 *   2. 在交点处**按参数切开原曲线**，切出来的每一段仍然是三次贝塞尔；
 *   3. 每段取中点判定在里/在外，选中要留的；
 *   4. 首尾相接串成环。
 *
 * 于是结果的节点数 = 原始节点数 + 交点数。矩形减圆是 5 个节点、一条真正的圆弧，
 * 而不是 300 个点拼出来的多边形。
 *
 * 判定「在里在外」仍然借助折线（windingOf），但那只用来回答一个布尔问题，不进入
 * 输出几何，所以精度只影响分类不影响形状。
 */

/**
 * 界面上那四个按钮。
 *
 * `exclude`（排除）不走这里：两个形状按奇偶填充规则叠在一起本来就等于异或，
 * 不需要算任何交点，曲线原样保留就行 —— 见 commands 的 booleanOp。
 */
export type BooleanOp = 'union' | 'subtract' | 'intersect' | 'exclude';

/** 真正要算交点的那三项。 */
export type CurveOp = Exclude<BooleanOp, 'exclude'>;

/** 一段带来源信息的曲线。 */
export interface Seg {
    cubic: Cubic;
    /** 属于哪一条子路径（用来在切开后还原原始手柄）。 */
    ring: number;
}

const EPS = 1e-9;

const near = (a: Vec, b: Vec, eps: number): boolean =>
    Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

/* ---- 交点 ---------------------------------------------------------------- */

/** 控制点离弦都不到四分之一个容差：当成一条直线看也差不出来。 */
const flat = (c: Cubic, tol: number): boolean => {
    const dx = c.p1.x - c.p0.x;
    const dy = c.p1.y - c.p0.y;
    const length = Math.hypot(dx, dy);
    if (length <= EPS) {
        return false;
    }
    const off = (p: Vec): number => Math.abs(((p.x - c.p0.x) * dy) - ((p.y - c.p0.y) * dx)) / length;
    return off(c.c0) <= tol / 4 && off(c.c1) <= tol / 4;
};

/**
 * 两条弦相不相交，两头各放宽半个容差（曲线离弦最多四分之一个，两条加起来）。
 *
 * 平行时：贴得比半个容差还近就算相交（那是重合，交给二分照旧处理），否则不交。
 */
const chordsMeet = (a: Cubic, b: Cubic, tol: number): boolean => {
    const rx = a.p1.x - a.p0.x;
    const ry = a.p1.y - a.p0.y;
    const sx = b.p1.x - b.p0.x;
    const sy = b.p1.y - b.p0.y;
    const la = Math.hypot(rx, ry);
    const lb = Math.hypot(sx, sy);
    const slack = tol / 2;
    const denominator = (rx * sy) - (ry * sx);
    if (Math.abs(denominator) <= 1e-12 * la * lb) {
        return Math.abs(((b.p0.x - a.p0.x) * ry) - ((b.p0.y - a.p0.y) * rx)) / la <= slack;
    }
    const s = (((b.p0.x - a.p0.x) * sy) - ((b.p0.y - a.p0.y) * sx)) / denominator;
    const v = (((b.p0.x - a.p0.x) * ry) - ((b.p0.y - a.p0.y) * rx)) / denominator;
    return s * la >= -slack && (s - 1) * la <= slack && v * lb >= -slack && (v - 1) * lb <= slack;
};

const boxesApart = (a: Cubic, b: Cubic, pad: number): boolean => {
    const ra = cubicBounds(a);
    const rb = cubicBounds(b);
    return ra.x - pad > rb.x + rb.width || rb.x - pad > ra.x + ra.width ||
        ra.y - pad > rb.y + rb.height || rb.y - pad > ra.y + ra.height;
};

/**
 * 两条三次曲线的交点，返回各自的参数 t。
 *
 * 递归二分：包围盒不相交就剪掉，都够平了就当线段求交。比解九次方程好写得多，
 * 而且没有数值稳定性问题 —— 每一步都只是取中点。
 */
const curveMeet = (
    a: Cubic, b: Cubic, tol: number
): {t: number; u: number}[] => {
    const out: {t: number; u: number}[] = [];
    const walk = (
        ca: Cubic, t0: number, t1: number,
        cb: Cubic, u0: number, u1: number, depth: number
    ): void => {
        if (boxesApart(ca, cb, tol)) {
            return;
        }
        /*
         * 两块都已经平得像直线、弦却不相交：这里是擦肩而过（相切、贴着走），不是
         * 穿过去，剪掉。
         *
         * 不剪的话，两条曲线在一小段距离里都贴在容差以内（圆贴着矩形的边、两个圆外切，
         * 吸附之后很常见），这一段里每一对子块的包围盒都互相压着，二分会把整片铺满，
         * 一次运算卡上一两秒。相切而不穿过的地方本来也不用切：两侧的里外是一样的。
         */
        if (flat(ca, tol) && flat(cb, tol) && !chordsMeet(ca, cb, tol)) {
            return;
        }
        /*
         * 收敛判据看的是**参数区间**，不是弦有多平。
         *
         * 一开始写的是「两边都够平就用弦求交，再把弦上的比例线性映回参数」——
         * 那个映射是错的：子曲线内部的参数分布不是线性的。矩形的边是一条控制点
         * 退化的三次曲线（c0=p0、c1=p1），x(t) = 300(1-t)²(1+2t)，t=0.4333 处
         * x 是 179.8 而不是线性假设下的 170。于是切出来的点和对面那条边上的同一个
         * 交点差出近十个单位，串环时接不上，凡是有曲线参与的布尔全返回空。
         *
         * 现在只做二分：区间窄到坐标变化小于容差就取区间中点。参数是二分本身收敛
         * 出来的，不经过任何线性假设。
         */
        const spanA = Math.hypot(ca.p1.x - ca.p0.x, ca.p1.y - ca.p0.y);
        const spanB = Math.hypot(cb.p1.x - cb.p0.x, cb.p1.y - cb.p0.y);
        const tiny = tol * 0.05;
        if ((spanA <= tiny && spanB <= tiny) || depth >= 50) {
            out.push({t: (t0 + t1) / 2, u: (u0 + u1) / 2});
            return;
        }
        /*
         * 已经够短的那条不再切，只切另一条。
         *
         * 两条边共用一个端点时（一个尖角正好压在圆的顶点上，吸附之后常见），端点
         * 附近两条都贴在一起，退化直边那条在端点处走得极慢、早早就够短了，每层还
         * 跟着对面一起一分为二，子块对数按四倍涨，一对边就要算两百毫秒。
         */
        const tm = (t0 + t1) / 2;
        const um = (u0 + u1) / 2;
        const halvesA = spanA > tiny ? cubicSplit(ca, 0.5) : null;
        const halvesB = spanB > tiny ? cubicSplit(cb, 0.5) : null;
        const partsA: [Cubic, number, number][] = halvesA
            ? [[halvesA[0], t0, tm], [halvesA[1], tm, t1]]
            : [[ca, t0, t1]];
        const partsB: [Cubic, number, number][] = halvesB
            ? [[halvesB[0], u0, um], [halvesB[1], um, u1]]
            : [[cb, u0, u1]];
        for (const [pa, ta, tb] of partsA) {
            for (const [pb, ua, ub] of partsB) {
                walk(pa, ta, tb, pb, ua, ub, depth + 1);
            }
        }
    };
    walk(a, 0, 1, b, 0, 1, 0);
    /*
     * 一个交点会被二分解出一小簇，要合成一个。
     *
     * 二分是从四个子块分别递归下去的，同一个交点往往落在相邻几个块的边界上，于是
     * 解出好几个彼此差几个单位的结果。不合并的话，一条边会在这几个位置被连切几刀，
     * 切出一串长度近乎为零的碎片 —— 串环时它们把链引进死胡同，整个运算返回空。
     *
     * 按 a 上的坐标聚类，每簇取参数的中位数（不是第一个：簇是对称分布在真值两侧的）。
     * 贴近端点的吸到端点上：端点是两条边共有的精确值，用算出来的近似值去切会让接头
     * 对不上。
     */
    const snap = (v: number): number =>
        (v < 1e-4 ? 0 : v > 1 - 1e-4 ? 1 : v);
    const sorted = out
        .map(h => ({t: snap(h.t), u: snap(h.u)}))
        .sort((x, y) => x.t - y.t);
    const merged: {t: number; u: number}[] = [];
    let group: {t: number; u: number}[] = [];
    const flush = (): void => {
        if (!group.length) {
            return;
        }
        const mid = group[Math.floor(group.length / 2)];
        // 簇里只要有人落在端点上，整簇就是那个端点。
        const atEnd = group.find(g => g.t === 0 || g.t === 1 || g.u === 0 || g.u === 1);
        merged.push(atEnd ?? mid);
        group = [];
    };
    for (const hit of sorted) {
        if (!group.length) {
            group.push(hit);
            continue;
        }
        const last = group[group.length - 1];
        const pa = cubicAt(a, hit.t);
        const pb = cubicAt(a, last.t);
        if (Math.hypot(pa.x - pb.x, pa.y - pb.y) <= tol * 20) {
            group.push(hit);
        } else {
            flush();
            group.push(hit);
        }
    }
    flush();
    return merged;
};

/* ---- 共线的直段 ---------------------------------------------------------- */

/** 点在 c 的弦上投到哪（0 是起点、1 是终点）。 */
const along = (c: Cubic, p: Vec): number => {
    const dx = c.p1.x - c.p0.x;
    const dy = c.p1.y - c.p0.y;
    return (((p.x - c.p0.x) * dx) + ((p.y - c.p0.y) * dy)) / ((dx * dx) + (dy * dy));
};

/** 点到 c 的弦所在直线的距离。 */
const offChord = (c: Cubic, p: Vec): number => {
    const dx = c.p1.x - c.p0.x;
    const dy = c.p1.y - c.p0.y;
    return Math.abs(((p.x - c.p0.x) * dy) - ((p.y - c.p0.y) * dx)) / Math.hypot(dx, dy);
};

/**
 * 一段是不是直的，而且顺着弦单调地走（矩形、多边形的边，以及它们被切开的部分）。
 *
 * 单调是为了下面能按弦上的位置反查参数：两个控制点在弦上的投影依次排在两端之间，
 * 曲线就不会在弦上折返。
 */
const straight = (c: Cubic, tol: number): boolean => {
    if (Math.hypot(c.p1.x - c.p0.x, c.p1.y - c.p0.y) <= tol) {
        return false;
    }
    const s0 = along(c, c.c0);
    const s1 = along(c, c.c1);
    return offChord(c, c.c0) <= tol * 0.01 && offChord(c, c.c1) <= tol * 0.01 &&
        s0 >= -EPS && s0 <= s1 + EPS && s1 <= 1 + EPS;
};

/**
 * 直段上弦位置 s 处的参数。
 *
 * 不能直接拿 s 当参数：控制点退化的直边（c0 = p0、c1 = p1）走的是 3t² − 2t³，
 * 弦的中点在 t = 0.5，四分之一处却在 t ≈ 0.33。straight 保证了单调，二分即可。
 */
const paramAt = (c: Cubic, s: number): number => {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 48; i++) {
        const mid = (lo + hi) / 2;
        if (along(c, cubicAt(c, mid)) < s) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    return (lo + hi) / 2;
};

/**
 * 两条直段贴在同一条线上、有一截重叠时，各自该在哪里切。
 *
 * 这种情况不能交给 curveMeet：共线就是处处相交，二分会沿着重叠的那一截解出一长
 * 串交点，合并之后只剩一刀 —— 重叠的两头只切到一头，两边切出来的段对不齐，里外
 * 判定跟着乱，结果缺块或多块。那一长串还要一路递归到底，一次运算能卡十几秒。所以
 * 直接把对方的两个端点投到自己身上切，重叠的两头都切在精确的位置上。
 *
 * 差不到一个容差也算贴着：那么窄的缝在结果里本来就分不出来。
 *
 * 返回 null 表示不是这种情况（不共线，或者共线但只碰到一个点），照常求交点（lineMeet）。
 */
const collinearCuts = (
    a: Cubic, b: Cubic, tol: number
): {ts: number[]; us: number[]} | null => {
    if (offChord(a, b.p0) > tol || offChord(a, b.p1) > tol ||
        offChord(b, a.p0) > tol || offChord(b, a.p1) > tol) {
        return null;
    }
    const s0 = along(a, b.p0);
    const s1 = along(a, b.p1);
    const overlap = Math.min(1, Math.max(s0, s1)) - Math.max(0, Math.min(s0, s1));
    if (overlap * Math.hypot(a.p1.x - a.p0.x, a.p1.y - a.p0.y) <= tol) {
        return null;
    }
    // 端点附近的不切：那一刀切出来的是一截没有长度的碎屑。
    const inside = (c: Cubic, s: number): boolean => {
        const reach = tol / Math.hypot(c.p1.x - c.p0.x, c.p1.y - c.p0.y);
        return s > reach && s < 1 - reach;
    };
    return {
        ts: [s0, s1].filter(s => inside(a, s)).map(s => paramAt(a, s)),
        us: [along(b, a.p0), along(b, a.p1)].filter(s => inside(b, s)).map(s => paramAt(b, s))
    };
};

/**
 * 两条不共线的直段的交点，直接解出来。
 *
 * 交给 curveMeet 也能算，但交点正好落在某一段端点上时（一个顶点吸附在另一条边
 * 上，贴齐之后到处都是）会非常慢：退化直边在端点附近参数走得极慢，二分在那一小
 * 块里一路细分到底，一个交点要几百毫秒，两个贴边的矩形求并要两秒。
 *
 * 离端点不到半个容差的算落在端点上，不在那里切出一截没有长度的碎屑 —— 跟
 * curveMeet 把贴近端点的解吸到端点上是同一个意思。
 */
const lineMeet = (a: Cubic, b: Cubic, tol: number): {t: number; u: number}[] => {
    const rx = a.p1.x - a.p0.x;
    const ry = a.p1.y - a.p0.y;
    const sx = b.p1.x - b.p0.x;
    const sy = b.p1.y - b.p0.y;
    const la = Math.hypot(rx, ry);
    const lb = Math.hypot(sx, sy);
    const denominator = (rx * sy) - (ry * sx);
    // 平行：共线重叠的已经由 collinearCuts 接走，剩下的不相交或只碰一个端点，都不用切。
    if (Math.abs(denominator) <= 1e-9 * la * lb) {
        return [];
    }
    const s = (((b.p0.x - a.p0.x) * sy) - ((b.p0.y - a.p0.y) * sx)) / denominator;
    const v = (((b.p0.x - a.p0.x) * ry) - ((b.p0.y - a.p0.y) * rx)) / denominator;
    if (s * la < -tol || (s - 1) * la > tol || v * lb < -tol || (v - 1) * lb > tol) {
        return [];
    }
    const at = (c: Cubic, f: number, length: number): number => {
        if (f * length <= tol / 2) {
            return 0;
        }
        if ((1 - f) * length <= tol / 2) {
            return 1;
        }
        return paramAt(c, f);
    };
    return [{t: at(a, s, la), u: at(b, v, lb)}];
};

/** 两段是同一条曲线（顺着或倒着）：处处重合，没有要切的地方。 */
const sameCurve = (a: Cubic, b: Cubic, tol: number): boolean =>
    (near(a.p0, b.p0, tol) && near(a.c0, b.c0, tol) && near(a.c1, b.c1, tol) && near(a.p1, b.p1, tol)) ||
    (near(a.p0, b.p1, tol) && near(a.c0, b.c1, tol) && near(a.c1, b.c0, tol) && near(a.p1, b.p0, tol));

/* ---- 路径 -> 段 ---------------------------------------------------------- */

/** 把一条路径变成一串曲线段（闭合处理，布尔只对面积说话）。 */
export const pathSegments = (path: PathData, matrix: Mat): Seg[][] => {
    const rings: Seg[][] = [];
    for (const sub of path.subPaths) {
        if (sub.anchors.length < 2) {
            continue;
        }
        const segs: Seg[] = [];
        for (const {cubic} of segments({...sub, closed: true})) {
            segs.push({
                cubic: {
                    p0: apply(matrix, cubic.p0),
                    c0: apply(matrix, cubic.c0),
                    c1: apply(matrix, cubic.c1),
                    p1: apply(matrix, cubic.p1)
                },
                ring: rings.length
            });
        }
        if (segs.length) {
            rings.push(segs);
        }
    }
    return rings;
};

/**
 * 在所有交点处把两组段各自切开。
 *
 * 切完之后每一小段要么整段在对方里面、要么整段在外面 —— 这是分类那一步成立的
 * 前提，和折线版是同一个道理，只是这里切的是曲线。
 */
const splitAll = (a: Seg[][], b: Seg[][], tol: number): {a: Seg[][]; b: Seg[][]} => {
    // 每条段上要切的参数
    const cutsA = new Map<Cubic, number[]>();
    const cutsB = new Map<Cubic, number[]>();
    const add = (m: Map<Cubic, number[]>, k: Cubic, t: number): void => {
        if (t <= EPS || t >= 1 - EPS) {
            return;
        }
        const list = m.get(k);
        if (list) {
            list.push(t);
        } else {
            m.set(k, [t]);
        }
    };
    const lineA = new Set(a.flat().filter(s => straight(s.cubic, tol)).map(s => s.cubic));
    const lineB = new Set(b.flat().filter(s => straight(s.cubic, tol)).map(s => s.cubic));
    for (const ringA of a) {
        for (const sa of ringA) {
            for (const ringB of b) {
                for (const sb of ringB) {
                    /*
                     * 直段对直段不走二分：共线重叠的精确切两头（collinearCuts），不共线
                     * 的直接解交点（lineMeet）。同一条曲线（两个一样的圆）处处重合，
                     * 二分会在整条上铺满交点、一跑几十秒，而它根本不用切。
                     */
                    const bothLines = lineA.has(sa.cubic) && lineB.has(sb.cubic);
                    const lined = bothLines ? collinearCuts(sa.cubic, sb.cubic, tol) : null;
                    if (lined) {
                        lined.ts.forEach(t => add(cutsA, sa.cubic, t));
                        lined.us.forEach(u => add(cutsB, sb.cubic, u));
                        continue;
                    }
                    if (!bothLines && sameCurve(sa.cubic, sb.cubic, tol)) {
                        continue;
                    }
                    const hits = bothLines
                        ? lineMeet(sa.cubic, sb.cubic, tol)
                        : curveMeet(sa.cubic, sb.cubic, tol);
                    for (const hit of hits) {
                        add(cutsA, sa.cubic, hit.t);
                        add(cutsB, sb.cubic, hit.u);
                    }
                }
            }
        }
    }
    /*
     * 直段切开之后，每一截的控制点收回到自己的两端。
     *
     * 从中间切开的一截，控制点落在弦上却不在端点上 —— 形状还是直线，可在路径里
     * 就成了「带手柄的点」，tidy 不敢合，两个矩形求并出来十个点。收回端点之后，
     * 切口两侧共线的点才能被合掉。
     */
    const line = (c: Cubic): Cubic => ({p0: c.p0, c0: c.p0, c1: c.p1, p1: c.p1});
    const cut = (rings: Seg[][], cuts: Map<Cubic, number[]>, lines: Set<Cubic>): Seg[][] =>
        rings.map((ring, ri) => {
            const out: Seg[] = [];
            for (const seg of ring) {
                const piece = (c: Cubic): Cubic => (lines.has(seg.cubic) ? line(c) : c);
                const ts = (cuts.get(seg.cubic) ?? [])
                    .slice()
                    .sort((x, y) => x - y)
                    .filter((t, i, arr) => i === 0 || t - arr[i - 1] > 1e-7);
                let rest = seg.cubic;
                let base = 0;
                for (const t of ts) {
                    // 已经切掉 base 之后，剩下那段里的局部参数
                    const local = (t - base) / (1 - base);
                    if (local <= EPS || local >= 1 - EPS) {
                        continue;
                    }
                    const [head, tail] = cubicSplit(rest, local);
                    out.push({cubic: piece(head), ring: ri});
                    rest = tail;
                    base = t;
                }
                out.push({cubic: rest === seg.cubic ? rest : piece(rest), ring: ri});
            }
            return out;
        });
    return {a: cut(a, cutsA, lineA), b: cut(b, cutsB, lineB)};
};

/* ---- 里外判定 ------------------------------------------------------------ */

/**
 * 判定用的折线。
 *
 * 只服务于「这个点在不在形状里」这一个布尔问题，不进入输出几何 —— 所以拍得糙一点
 * 也只影响分类，不会像老实现那样把折线本身当成结果。
 */
const ringPolyline = (ring: Seg[], tol: number): Vec[] => {
    const pts: Vec[] = [];
    for (const seg of ring) {
        const {p0, c0, c1, p1} = seg.cubic;
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        const len = Math.hypot(dx, dy) || 1;
        const off = (p: Vec): number =>
            Math.abs(((p.x - p0.x) * dy) - ((p.y - p0.y) * dx)) / len;
        const bend = Math.max(off(c0), off(c1));
        const steps = bend <= tol
            ? 1
            : Math.max(1, Math.min(24, Math.ceil(Math.sqrt((3 * bend) / (4 * tol)))));
        for (let i = 0; i < steps; i++) {
            pts.push(cubicAt(seg.cubic, i / steps));
        }
    }
    return pts;
};

const windingOf = (poly: Vec[], p: Vec): number => {
    let w = 0;
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const cr = ((b.x - a.x) * (p.y - a.y)) - ((p.x - a.x) * (b.y - a.y));
        if (a.y <= p.y) {
            if (b.y > p.y && cr > 0) {
                w++;
            }
        } else if (b.y <= p.y && cr < 0) {
            w--;
        }
    }
    return w;
};

const insideAll = (polys: Vec[][], p: Vec): boolean =>
    polys.reduce((sum, poly) => sum + windingOf(poly, p), 0) !== 0;

/* ---- 串联 ---------------------------------------------------------------- */

/**
 * 把留下来的段首尾相接串成环。
 *
 * 配对不能靠「坐标量化成字符串再比相等」：同一个交点在两条边上是分别算出来的，
 * 差在最后几位，一旦落在量化格子的边界两侧，两个本该相同的键就差 1，整条链就断了
 * —— 一个 300 单位的图、格子 0.075，`round(300/0.075)` 这种量级下这事必然发生。
 *
 * 所以格子只当**粗筛**（把候选缩小到邻近的九个格），真正的判定是量距离。
 */
const chain = (segs: Seg[], join: number): Seg[][] => {
    /*
     * 格子边长就是「多远算同一个点」。
     *
     * 这个数必须和求交的精度相称：交点是递归二分算出来的，两条边上各自算一遍，
     * 结果能差到容差那个量级。格子取得比它小（比如 tol/4），邻近九格根本覆盖
     * 不到对面那个点，链就断在每一个交点上 —— 症状是「有曲线交点的运算全返回空，
     * 而纯直线的正常」，因为直线的交点是解析解，误差在 1e-12。
     */
    /*
     * 接头能差多远还算「接上了」。
     *
     * 同一个交点在两条边上是各自二分出来的，坐标差可以到几分之一个单位 —— 实测一个
     * 300 宽的图上差 0.1~0.5。半径卡在容差本身的话，这些位置就接不上，链断在那里，
     * 整个运算返回空（一万次位置扫描里有六处，用户报的「稍微挪一点就好了」正是撞上
     * 了这个）。
     *
     * 放宽到容差的十倍：仍然远小于任何真实的形状特征（那是包围盒的百分之一），不会
     * 把两个本来分开的端点误接起来，而数值误差绰绰有余地被吸收掉。
     */
    const reach = Math.max(join, 1e-6) * 10;
    /*
     * 格子边长取 reach，找的时候只看邻近九格：reach 以内的起点一定落在这九格里，最后
     * 按真实距离挑最近的，结果跟格子多细无关。以前格子边长是容差本身，reach 放宽到十倍
     * 之后每找一次要扫 21 × 21 个格子、拼 441 个字符串键 —— 结果段多的时候（同色的地方
     * 涂得越多越多），光这一步就几十毫秒，画笔的色块每一笔抬手都卡一下。
     */
    const cell = reach;
    const key = (x: number, y: number): string => `${x},${y}`;
    const bucket = new Map<string, Seg[]>();
    const put = (s: Seg): void => {
        const k = key(Math.round(s.cubic.p0.x / cell), Math.round(s.cubic.p0.y / cell));
        const list = bucket.get(k);
        if (list) {
            list.push(s);
        } else {
            bucket.set(k, [s]);
        }
    };
    for (const s of segs) {
        put(s);
    }
    const used = new Set<Seg>();
    /** 从 p 出发、还没用过的一段；邻近九格里找最近的那个起点。 */
    const nextFrom = (p: Vec): Seg | null => {
        const cx = Math.round(p.x / cell);
        const cy = Math.round(p.y / cell);
        // 扫到 reach 那么远，格子边长是 cell，所以要这么多圈。
        const span = Math.ceil(reach / cell);
        let best: Seg | null = null;
        let bestD = Infinity;
        for (let dx = -span; dx <= span; dx++) {
            for (let dy = -span; dy <= span; dy++) {
                for (const s of bucket.get(key(cx + dx, cy + dy)) ?? []) {
                    if (used.has(s)) {
                        continue;
                    }
                    const d = Math.hypot(s.cubic.p0.x - p.x, s.cubic.p0.y - p.y);
                    if (d <= reach && d < bestD) {
                        best = s;
                        bestD = d;
                    }
                }
            }
        }
        return best;
    };

    const rings: Seg[][] = [];
    for (const start of segs) {
        if (used.has(start)) {
            continue;
        }
        const ring: Seg[] = [start];
        used.add(start);
        let cur = start;
        let closed = false;
        for (let step = 0; step < segs.length + 1; step++) {
            const next = nextFrom(cur.cubic.p1);
            /*
             * 回到起点才算闭合，但有两个前提：至少走了两段，而且眼前没有一段接得
             * 更近的。
             *
             * 接头的容差是十倍 tol，而交点附近常会切出比这还短的一小截 —— 它自己
             * 的两头就在容差以内，只看距离的话，拿它起头的那条链第一步就「闭合」了，
             * 这一截被当成碎屑扔掉，整个环从那里断开，结果整块消失。
             */
            const home = Math.hypot(cur.cubic.p1.x - start.cubic.p0.x, cur.cubic.p1.y - start.cubic.p0.y);
            if (ring.length >= 2 && home <= reach &&
                (!next || home <= Math.hypot(next.cubic.p0.x - cur.cubic.p1.x, next.cubic.p0.y - cur.cubic.p1.y))) {
                closed = true;
                break;
            }
            if (!next) {
                break;
            }
            used.add(next);
            ring.push(next);
            cur = next;
        }
        // 没闭合的链条是分类边界上的碎屑，留着会画出一条乱线。
        if (closed && ring.length >= 2) {
            rings.push(ring);
        }
    }
    return rings;
};

/** 反向一条曲线。 */
const flip = (c: Cubic): Cubic => ({p0: c.p1, c0: c.c1, c1: c.c0, p1: c.p0});

/** 整圈掉头：段的顺序倒过来，每段自己也掉头。 */
const flipRing = (ring: Seg[]): Seg[] =>
    [...ring].reverse().map(s => ({...s, cubic: flip(s.cubic)}));

/**
 * 把一组圈的绕向统一。
 *
 * 串联靠的是「上一段的终点等于下一段的起点」，而两个绕向相反的形状在同一个交点
 * 处，一个是终点、另一个**也是**终点 —— 接不上，结果整个是空的。用户画的圆和
 * 矩形恰好一逆一顺（画圆的工具和画矩形的工具生成方向本来就不同），所以「减去」
 * 会让两个形状一起消失。
 *
 * 规则按嵌套层数定：被偶数个圈包着的是外圈，走正向；奇数个的是洞，走反向。这样
 * 一个甜甜圈进来还是甜甜圈。（老的折线实现里有同样一步，见 boolean.ts 的
 * normalise —— 换成曲线时漏掉了。）
 */
const normalise = (rings: Seg[][], tol: number): Seg[][] => {
    const polys = rings.map(ring => ringPolyline(ring, tol));
    return rings.map((ring, i) => {
        let depth = 0;
        for (let j = 0; j < rings.length; j++) {
            if (j !== i && windingOf(polys[j], ring[0].cubic.p0) !== 0) {
                depth++;
            }
        }
        const want = depth % 2 === 0 ? 1 : -1;
        return Math.sign(ringArea(ring)) === want ? ring : flipRing(ring);
    });
};

/**
 * 圈的有向面积，用来判绕向。
 *
 * 按段的弦算而不是按曲线积分：只要符号对就够了，而弦和曲线的绕向永远一致。
 * 但一个圆只有四段，光靠四条弦算出来的是内接正方形 —— 面积偏小，符号仍然对，
 * 所以够用；真要精确面积得走 ringPolyline。
 */
const ringArea = (ring: Seg[]): number => {
    let sum = 0;
    for (const s of ring) {
        const {p0, c0, c1, p1} = s.cubic;
        // 把两个控制点也算进去，退化的弦（首尾重合的整段圆弧）才不会得零。
        for (const [u, v] of [[p0, c0], [c0, c1], [c1, p1]] as const) {
            sum += (u.x * v.y) - (v.x * u.y);
        }
    }
    return sum / 2;
};

/**
 * 一圈曲线段变回子路径。
 *
 * 相邻两段共用一个锚点：前一段的 p1 就是后一段的 p0，手柄分别取两边的 c1 和 c0。
 * 这样切出来的圆弧仍是圆弧，节点上还带着正确的手柄 —— 这正是「结果可编辑」和
 * 「一堆折点」的区别。
 */
const ringToSubPath = (ring: Seg[], tol: number): SubPath => {
    const anchors: Anchor[] = [];
    for (let i = 0; i < ring.length; i++) {
        const cur = ring[i].cubic;
        const prev = ring[(i - 1 + ring.length) % ring.length].cubic;
        const at = cur.p0;
        const inH = vec(prev.c1.x - at.x, prev.c1.y - at.y);
        const outH = vec(cur.c0.x - at.x, cur.c0.y - at.y);
        // 手柄共线（且方向相反）就是平滑点，否则是角点。
        const cross = (inH.x * outH.y) - (inH.y * outH.x);
        const dot = (inH.x * outH.x) + (inH.y * outH.y);
        const smooth = Math.abs(cross) < tol * tol && dot < 0 &&
            Math.hypot(inH.x, inH.y) > EPS && Math.hypot(outH.x, outH.y) > EPS;
        anchors.push({at, in: inH, out: outH, join: smooth ? 'smooth' : 'sharp'});
    }
    return {anchors, closed: true};
};

/**
 * 把连成一条直线、且手柄为零的多余锚点合掉。
 *
 * 曲线版本本来就不会产生大量共线点（只在交点处切），但一个矩形的边被切开之后
 * 会多出中间那个点，去掉更干净。带手柄的点一律留着 —— 那是曲线，不是冗余。
 */
const tidy = (sub: SubPath, tol: number): SubPath => {
    const zero = (v: Vec): boolean => Math.hypot(v.x, v.y) <= EPS;
    const off = (from: Vec, to: Vec, p: Vec): number => {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const len = Math.hypot(dx, dy);
        return len < EPS
            ? Infinity
            : Math.abs(((p.x - from.x) * dy) - ((p.y - from.y) * dx)) / len;
    };
    /*
     * 一个点能不能去掉，要跟「上一个留下的点」比，而且这一路上去掉的点都得贴在
     * 最后连起来的那条线上。
     *
     * 每个点只跟原来的左右邻居比的话，两个相邻的点可以各自「看着共线」而一起被
     * 去掉，偏差叠起来 —— 一个吸附后只差零点一的顶点旁边，边被斜着连过去，切掉一
     * 块几百平方的三角形。
     */
    const n = sub.anchors.length;
    /*
     * 从最不可能被去掉的那个点起头：带手柄的，或者离两邻连线最远的那个。
     *
     * 环是首尾相接的，起头那个点的「上一个」是末尾那个、末尾那个的「下一个」又
     * 是起头那个 —— 两个都还没定去留，互相拿对方作参照，一个吸附在一起的尖角
     * 两个点就会一起被判成「共线」而被削平。起头的点一定留下，这个圈才不会咬到
     * 自己。
     */
    let first = 0;
    let most = -1;
    for (let i = 0; i < n; i++) {
        const a = sub.anchors[i];
        const bend = zero(a.in) && zero(a.out)
            ? off(sub.anchors[(i - 1 + n) % n].at, sub.anchors[(i + 1) % n].at, a.at)
            : Infinity;
        if (bend > most) {
            most = bend;
            first = i;
        }
    }
    const list = [...sub.anchors.slice(first), ...sub.anchors.slice(0, first)];
    const keep: Anchor[] = [list[0]];
    let dropped: Anchor[] = [];
    for (let i = 1; i < n; i++) {
        const a = list[i];
        const before = keep[keep.length - 1];
        const after = list[(i + 1) % n];
        const removable = zero(a.in) && zero(a.out) && zero(before.out) && zero(after.in) &&
            [...dropped, a].every(p => off(before.at, after.at, p.at) <= tol);
        if (removable) {
            dropped.push(a);
        } else {
            keep.push(a);
            dropped = [];
        }
    }
    return keep.length >= 3 ? {...sub, anchors: keep} : sub;
};

/* ---- 主入口 -------------------------------------------------------------- */

/**
 * 两条路径的布尔运算，结果保留曲线。
 *
 * `tol` 是几何容差（求交、判平、判重合都用它），按图形大小给，通常是包围盒的
 * 千分之一。
 */
export const combineCurves = (
    left: Seg[][], right: Seg[][], op: CurveOp, tol: number
): PathData => {
    // 先统一绕向，否则一逆一顺的两个形状根本串不起来；见 normalise。
    const na = normalise(left, tol);
    const nb = normalise(right, tol);
    const {a, b} = splitAll(na, nb, tol);
    const polyA = na.map(ring => ringPolyline(ring, tol));
    const polyB = nb.map(ring => ringPolyline(ring, tol));

    /*
     * 两边重合的那一段要认出来，单独处置。
     *
     * 中点落在对方边界上时，「在里面」既不真也不假 —— 环绕数在边界上本来就没有
     * 定义。两边的段于是都被判成「在外面」而双双留下，结果是同一条边画了两遍：
     * 自己减自己得到的不是空，而是原形；两个一样的形状求并得到十四个节点。
     *
     * 重合的段在对面有一个「双胞胎」：两头和中点都对得上的那一段。重合的两截会在
     * 同样的位置被切开（直边重叠的两头见 collinearCuts，一样的曲线见 sameCurve），
     * 切完是一对一的。只是离得近不算重合：一条边以很小的角度穿过另一条边时，交点
     * 附近切出的一小截整段都贴着对方，可它是真的边界，得照常判里外。
     *
     * 重合段只由 a 提供（要留的话），b 的一律跳过。留不留看两段的走向 —— 两组圈都
     * 统一过绕向（normalise），形状永远在边的左手边：
     *
     * - 同向：两个形状叠在同一侧。并集、交集的边界都有这一段，留；减法要的是「a
     *   里不属于 b 的部分」，重合处正是被减掉的，不留。
     * - 反向：两个形状背靠背，各在一侧。并集里两侧都有东西，交集里两侧都没有，这
     *   一段都不是边界，不留；减法里 a 那一侧整个留着，是边界，留。
     *
     * 以前不分走向，重合的一律按同向处理。背靠背的那一段于是在交集里被留了下来，
     * 成了一根把两块结果连在一起的线 —— 串环时两块串成一团，只剩一块：两个六边形
     * 环吸附着放、求交，就是这样只出来一块的。
     */
    const twinIn = (seg: Seg, rings: Seg[][]): 1 | -1 | 0 => {
        const c = seg.cubic;
        const mid = cubicAt(c, 0.5);
        for (const ring of rings) {
            for (const other of ring) {
                const o = other.cubic;
                const same = near(c.p0, o.p0, tol * 4) && near(c.p1, o.p1, tol * 4);
                const reversed = !same && near(c.p0, o.p1, tol * 4) && near(c.p1, o.p0, tol * 4);
                if (same || reversed) {
                    const across = cubicAt(o, 0.5);
                    if (Math.hypot(across.x - mid.x, across.y - mid.y) <= tol * 2) {
                        return same ? 1 : -1;
                    }
                }
            }
        }
        return 0;
    };

    const keep: Seg[] = [];
    for (const ring of a) {
        for (const seg of ring) {
            const twin = twinIn(seg, b);
            if (twin) {
                if (twin > 0 ? op !== 'subtract' : op === 'subtract') {
                    keep.push(seg);
                }
                continue;
            }
            const within = insideAll(polyB, cubicAt(seg.cubic, 0.5));
            if (op === 'intersect' ? within : !within) {
                keep.push(seg);
            }
        }
    }
    for (const ring of b) {
        for (const seg of ring) {
            // 重合的那一份要留的话已经由 a 提供了，这里一律跳过。
            if (twinIn(seg, a)) {
                continue;
            }
            const within = insideAll(polyA, cubicAt(seg.cubic, 0.5));
            if (op === 'union') {
                if (!within) {
                    keep.push(seg);
                }
            } else if (op === 'intersect') {
                if (within) {
                    keep.push(seg);
                }
            } else if (within) {
                // 减法：被挖掉那块的边界要反着走，才是个洞。
                keep.push({...seg, cubic: flip(seg.cubic)});
            }
        }
    }

    // 接头容差跟着求交精度走，不能更小；见 chain。
    const rings = chain(keep, tol);
    /* eslint-enable */
    /*
     * 没有面积的圈不要，但不按点数判：两个圆交出来的那片「透镜」只有两个锚点、两
     * 段弧，是个正经的形状 —— 以前要求至少三个点，这种交集整个返回空。
     */
    const subPaths = rings
        .filter(ring => Math.abs(ringArea(ring)) > tol * tol)
        .map(ring => tidy(ringToSubPath(ring, tol), tol / 2))
        .filter(sub => sub.anchors.length >= 2);
    return {subPaths};
};

/**
 * 一条路径被一块区域盖住的部分剪掉，留下区域外面的几截。
 *
 * 橡皮擦线条用：线条没有面积，不能像填色的图形那样「减去」一块，只能沿着橡皮的边把线
 * 剪断、扔掉橡皮底下那几截。开口的子路径剪完还是开口的；闭合的剪开之后变成几段开口的
 * 线，首尾两截都留着的话接成一段。一刀没剪到的子路径原样留着。
 *
 * 求交和分类用的是布尔运算那一套（直段解析求交、共线的精确切两头、中点判里外），所以
 * 跟橡皮擦填色图形得到的边是对得上的。
 * @param path 要剪的路径。
 * @param region 剪掉的区域，跟 path 同一个坐标系。
 * @param tol 几何容差，通常是包围盒的千分之一。
 * @returns 剩下的部分；全被盖住就是空的。
 */
export const cutByRegion = (path: PathData, region: PathData, tol: number): PathData => {
    const identity = {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0};
    const rings = normalise(pathSegments(region, identity), tol);
    const polys = rings.map(ring => ringPolyline(ring, tol));
    const lines = new Set(rings.flat().filter(s => straight(s.cubic, tol)).map(s => s.cubic));
    const out: SubPath[] = [];
    const toSubPath = (run: Cubic[]): SubPath => {
        const anchors: Anchor[] = run.map((c, i) => {
            const at = c.p0;
            const inH = i === 0 ? vec(0, 0) : vec(run[i - 1].c1.x - at.x, run[i - 1].c1.y - at.y);
            const outH = vec(c.c0.x - at.x, c.c0.y - at.y);
            // 手柄共线、方向相反的是原来曲线中间的平滑点，别当成折点。
            const smooth = Math.abs((inH.x * outH.y) - (inH.y * outH.x)) < tol * tol &&
                ((inH.x * outH.x) + (inH.y * outH.y)) < 0 &&
                Math.hypot(inH.x, inH.y) > EPS && Math.hypot(outH.x, outH.y) > EPS;
            return {at, in: inH, out: outH, join: smooth ? 'smooth' : 'sharp'};
        });
        const last = run[run.length - 1];
        anchors.push({at: last.p1, in: vec(last.c1.x - last.p1.x, last.c1.y - last.p1.y), out: vec(0, 0), join: 'sharp'});
        return {anchors, closed: false};
    };
    for (const sub of path.subPaths) {
        const pieces: {cubic: Cubic; keep: boolean}[] = [];
        for (const {cubic} of segments(sub)) {
            const isLine = straight(cubic, tol);
            const ts: number[] = [];
            for (const ring of rings) {
                for (const r of ring) {
                    const both = isLine && lines.has(r.cubic);
                    const lined = both ? collinearCuts(cubic, r.cubic, tol) : null;
                    if (lined) {
                        ts.push(...lined.ts);
                        continue;
                    }
                    for (const hit of both ? lineMeet(cubic, r.cubic, tol) : curveMeet(cubic, r.cubic, tol)) {
                        ts.push(hit.t);
                    }
                }
            }
            const cuts = ts.filter(t => t > EPS && t < 1 - EPS).sort((x, y) => x - y)
                .filter((t, i, arr) => i === 0 || t - arr[i - 1] > 1e-7);
            let rest = cubic;
            let base = 0;
            for (const t of cuts) {
                const local = (t - base) / (1 - base);
                if (local <= EPS || local >= 1 - EPS) {
                    continue;
                }
                const [head, tail] = cubicSplit(rest, local);
                pieces.push({cubic: head, keep: !insideAll(polys, cubicAt(head, 0.5))});
                rest = tail;
                base = t;
            }
            pieces.push({cubic: rest, keep: !insideAll(polys, cubicAt(rest, 0.5))});
        }
        if (!pieces.length) {
            continue;
        }
        if (pieces.every(p => p.keep)) {
            out.push(sub);
            continue;
        }
        // 连续留着的几截串成一段；闭合的首尾两截都留着就接起来。
        const runs: Cubic[][] = [];
        let run: Cubic[] = [];
        for (const piece of pieces) {
            if (piece.keep) {
                run.push(piece.cubic);
            } else if (run.length) {
                runs.push(run);
                run = [];
            }
        }
        if (run.length) {
            if (sub.closed && pieces[0].keep && runs.length) {
                runs[0] = [...run, ...runs[0]];
            } else {
                runs.push(run);
            }
        }
        for (const r of runs) {
            out.push(toSubPath(r));
        }
    }
    return {subPaths: out};
};

/**
 * 一组曲线段还原成路径，不做任何布尔。
 *
 * 路径查找器要拿「还没被切过的原形」当中间结果参与下一轮，所以需要这一步。
 */
export const segsToPath = (rings: Seg[][], tol = 1e-6): PathData => ({
    subPaths: rings
        .filter(ring => ring.length > 0)
        .map(ring => ringToSubPath(ring, tol))
});
