import {Vec, vec, distance, cubicAt} from './geom';
import {Anchor, PathData, SubPath, segments} from './path';

/**
 * 路径变形运算:圆角、简化、偏移、轮廓化描边。
 *
 * 这些都是"给一条路径,还一条新路径"的纯函数,给菜单/面板里"路径特效"那组用。
 * 偏移和轮廓化需要处理曲线,做法是先把曲线采成折线再算 —— 精度够用,而且避开了
 * 贝塞尔求交这种又难又慢的事;圆角和简化直接在锚点上做。
 */

/* 局部向量小工具(geom 只给了 vec/distance)。 */
const sub2 = (a: Vec, b: Vec): Vec => vec(a.x - b.x, a.y - b.y);
const add2 = (a: Vec, b: Vec): Vec => vec(a.x + b.x, a.y + b.y);
const scale2 = (a: Vec, k: number): Vec => vec(a.x * k, a.y * k);
const len2 = (a: Vec): number => Math.hypot(a.x, a.y);
const norm2 = (a: Vec): Vec => {
    const l = len2(a);
    return l < 1e-9 ? vec(0, 0) : vec(a.x / l, a.y / l);
};
/** 左手法线(逆时针 90°)。 */
const perp2 = (a: Vec): Vec => vec(-a.y, a.x);
const dot2 = (a: Vec, b: Vec): number => (a.x * b.x) + (a.y * b.y);
const cross2 = (a: Vec, b: Vec): number => (a.x * b.y) - (a.y * b.x);

const KAPPA = 0.5522847498; // 三次贝塞尔逼近四分之一圆的手柄比例

/* ---- 采样:把子路径拍成折线点 ------------------------------------------- */

/** 一条子路径采成折线;闭合的话首尾相接。 */
export const flattenSub = (sub: SubPath, tolerance = 1): Vec[] => {
    if (sub.anchors.length === 0) {
        return [];
    }
    if (sub.anchors.length === 1) {
        return [sub.anchors[0].at];
    }
    const pts: Vec[] = [sub.anchors[0].at];
    for (const {cubic} of segments(sub)) {
        // 按弦长估步数:控制点跨度越大分得越细。
        const rough = distance(cubic.p0, cubic.c0) + distance(cubic.c0, cubic.c1) +
            distance(cubic.c1, cubic.p1);
        const steps = Math.max(1, Math.min(96, Math.ceil(rough / Math.max(tolerance, 0.5) / 6)));
        for (let i = 1; i <= steps; i++) {
            pts.push(cubicAt(cubic, i / steps));
        }
    }
    // 闭合:最后一个采样点就是起点,去重。
    if (sub.closed && pts.length > 1 &&
        distance(pts[0], pts[pts.length - 1]) < 1e-6) {
        pts.pop();
    }
    return pts;
};

const polyToSub = (pts: Vec[], closed: boolean): SubPath => ({
    anchors: pts.map(p => ({at: p, in: vec(0, 0), out: vec(0, 0), join: 'sharp' as const})),
    closed
});

/* ---- 圆角 --------------------------------------------------------------- */

/**
 * 把尖角磨圆。
 *
 * 只处理"两条直边相交"的尖角(前后都是直段);带曲线手柄的锚点原样保留 —— 那已
 * 经是圆的了。做法:沿两条边各退回一段,退回点之间用一条三次贝塞尔逼近圆弧。
 */
export const roundCorners = (path: PathData, radius: number): PathData => {
    if (radius <= 0) {
        return path;
    }
    return {
        subPaths: path.subPaths.map(subPath => {
            const {anchors, closed} = subPath;
            const n = anchors.length;
            if (n < 3) {
                return subPath;
            }
            const out: Anchor[] = [];
            for (let i = 0; i < n; i++) {
                const a = anchors[i];
                const isEnd = !closed && (i === 0 || i === n - 1);
                const straight = len2(a.in) < 1e-6 && len2(a.out) < 1e-6;
                if (isEnd || !straight) {
                    out.push(a);
                    continue;
                }
                const prev = anchors[(i - 1 + n) % n];
                const next = anchors[(i + 1) % n];
                const inDir = norm2(sub2(a.at, prev.at));   // 指向本角
                const outDir = norm2(sub2(next.at, a.at));  // 离开本角
                const backLen = distance(a.at, prev.at) / 2;
                const fwdLen = distance(next.at, a.at) / 2;
                const cut = Math.min(radius, backLen, fwdLen);
                if (cut < 0.01) {
                    out.push(a);
                    continue;
                }
                const p1 = sub2(a.at, scale2(inDir, cut));   // 边上退回点(进)
                const p2 = add2(a.at, scale2(outDir, cut));  // 边上退回点(出)
                const h = cut * KAPPA;
                out.push({at: p1, in: vec(0, 0), out: scale2(inDir, h), join: 'tangent'});
                out.push({at: p2, in: scale2(outDir, -h), out: vec(0, 0), join: 'tangent'});
            }
            return {anchors: out, closed};
        })
    };
};

/* ---- 简化(Ramer–Douglas–Peucker) ------------------------------------- */

const rdp = (pts: Vec[], tol: number): Vec[] => {
    if (pts.length < 3) {
        return pts;
    }
    const a = pts[0];
    const b = pts[pts.length - 1];
    const ab = sub2(b, a);
    const abLen = len2(ab);
    let far = 0;
    let idx = -1;
    for (let i = 1; i < pts.length - 1; i++) {
        const d = abLen < 1e-9
            ? distance(pts[i], a)
            : Math.abs(cross2(ab, sub2(pts[i], a))) / abLen;
        if (d > far) {
            far = d;
            idx = i;
        }
    }
    if (far <= tol || idx < 0) {
        return [a, b];
    }
    const left = rdp(pts.slice(0, idx + 1), tol);
    const right = rdp(pts.slice(idx), tol);
    return [...left.slice(0, -1), ...right];
};

/**
 * 减少锚点。曲线先采样再抽稀,结果是直段(尖角);容差越大越省点。
 *
 * 抽完比原来还多的子路径就维持原样。曲线本来就比折线省点 —— 一段弧两个锚点
 * 就够了,展开成百多个点再抽稀,回来可能是十几个直段锚点:点变多了,弧度还
 * 丢了。叫「简化」的东西不该把路径变得更繁。
 */
export const simplifyPath = (path: PathData, tolerance: number): PathData => {
    const subPaths = path.subPaths.map(subPath => {
        const pts = flattenSub(subPath, Math.max(0.5, tolerance / 4));
        if (pts.length < 3) {
            return subPath;
        }
        const kept = subPath.closed
            // 闭合:首尾各当端点跑一遍,别把闭合处磨平。
            ? (() => {
                const half = Math.floor(pts.length / 2);
                const a = rdp([...pts.slice(0, half + 1)], tolerance);
                const b = rdp([...pts.slice(half), pts[0]], tolerance);
                return [...a.slice(0, -1), ...b.slice(0, -1)];
            })()
            : rdp(pts, tolerance);
        return kept.length >= subPath.anchors.length
            ? subPath
            : polyToSub(kept, subPath.closed);
    });
    // 一个子路径都没动的话就还回原来那个:调用方靠引用判断有没有变化,
    // 无谓的新对象会白记一步撤销。
    return subPaths.every((s, i) => s === path.subPaths[i]) ? path : {subPaths};
};

/* ---- 偏移路径 ----------------------------------------------------------- */

/**
 * 折线按顶点角平分线偏移 distance。
 *
 * 闭合形状:正的 distance 一律"向外"(离形心更远)、负的向内 —— 不管点是顺时针
 * 还是逆时针绕,靠形心定向,省得判绕向。开放折线没有内外,就用左法线。
 */
const offsetPoly = (pts: Vec[], closed: boolean, dist: number): Vec[] => {
    const n = pts.length;
    if (n < 2) {
        return pts;
    }
    let cx = 0;
    let cy = 0;
    if (closed) {
        for (const p of pts) {
            cx += p.x;
            cy += p.y;
        }
        cx /= n;
        cy /= n;
    }
    const out: Vec[] = [];
    for (let i = 0; i < n; i++) {
        const prev = pts[(i - 1 + n) % n];
        const cur = pts[i];
        const next = pts[(i + 1) % n];
        const hasPrev = closed || i > 0;
        const hasNext = closed || i < n - 1;
        const nIn = hasPrev ? perp2(norm2(sub2(cur, prev))) : null;
        const nOut = hasNext ? perp2(norm2(sub2(next, cur))) : null;
        let normal: Vec;
        if (nIn && nOut) {
            const bis = norm2(add2(nIn, nOut));
            const cosHalf = Math.max(0.2, Math.abs(dot2(bis, nIn))); // 限幅,尖角别飞
            normal = scale2(bis, 1 / cosHalf);
        } else {
            normal = (nIn ?? nOut ?? vec(0, 0));
        }
        if (closed) {
            // 让法线指向离形心更远的一侧,正 distance 就一律向外。
            const away = vec(cur.x - cx, cur.y - cy);
            if (dot2(normal, away) < 0) {
                normal = scale2(normal, -1);
            }
        }
        out.push(add2(cur, scale2(normal, dist)));
    }
    return out;
};

/** 路径整体等距偏移(正向外/负向内)。曲线先采样。 */
export const offsetPath = (path: PathData, dist: number): PathData => ({
    subPaths: path.subPaths.map(subPath => {
        const pts = flattenSub(subPath, 0.75);
        return polyToSub(offsetPoly(pts, subPath.closed, dist), subPath.closed);
    })
});

/* ---- 重采样(给粗糙化/锯齿铺等距点) ---------------------------------- */

/** 沿折线按 spacing 均匀取点。闭合的话绕一圈回到起点(不含重复的收尾点)。 */
const resample = (pts: Vec[], spacing: number, closed: boolean): Vec[] => {
    const path = closed && pts.length > 1 ? [...pts, pts[0]] : pts;
    if (path.length < 2) {
        return pts;
    }
    const cum = [0];
    for (let i = 1; i < path.length; i++) {
        cum.push(cum[i - 1] + distance(path[i - 1], path[i]));
    }
    const total = cum[cum.length - 1];
    if (total < 1e-9) {
        return pts;
    }
    const count = Math.max(closed ? 3 : 1, Math.round(total / Math.max(1, spacing)));
    const step = total / count;
    const out: Vec[] = [path[0]];
    let seg = 1;
    for (let k = 1; k < count; k++) {
        const target = k * step;
        while (seg < path.length - 1 && cum[seg] < target) {
            seg++;
        }
        const segLen = cum[seg] - cum[seg - 1];
        const t = segLen < 1e-9 ? 0 : (target - cum[seg - 1]) / segLen;
        out.push(add2(path[seg - 1], scale2(sub2(path[seg], path[seg - 1]), t)));
    }
    if (!closed) {
        out.push(path[path.length - 1]);
    }
    return out;
};

/** 每个点的局部法线(前后段法线的平均;端点用相邻段)。 */
const vertexNormals = (pts: Vec[], closed: boolean): Vec[] => {
    const n = pts.length;
    return pts.map((cur, i) => {
        const prev = pts[(i - 1 + n) % n];
        const next = pts[(i + 1) % n];
        const nIn = (closed || i > 0) ? perp2(norm2(sub2(cur, prev))) : null;
        const nOut = (closed || i < n - 1) ? perp2(norm2(sub2(next, cur))) : null;
        if (nIn && nOut) {
            return norm2(add2(nIn, nOut));
        }
        return nIn ?? nOut ?? vec(0, 0);
    });
};

/* ---- 粗糙化 ------------------------------------------------------------- */

/**
 * 把路径抖乱。先按 detail 间距重采样,再让每个点沿随机方向挪最多 size。
 *
 * random 是一次性的:结果直接写进文档,撤销靠恢复旧文档,不会重跑,所以用
 * Math.random 没问题。端点(开放路径首尾)不动,免得断开。
 */
export const roughen = (path: PathData, size: number, detail: number): PathData => ({
    subPaths: path.subPaths.map(subPath => {
        const pts = resample(flattenSub(subPath, 0.75), Math.max(2, detail), subPath.closed);
        const out = pts.map((p, i) => {
            if (!subPath.closed && (i === 0 || i === pts.length - 1)) {
                return p;
            }
            const ang = Math.random() * Math.PI * 2;
            const r = Math.random() * size;
            return vec(p.x + (Math.cos(ang) * r), p.y + (Math.sin(ang) * r));
        });
        return polyToSub(out, subPath.closed);
    })
});

/* ---- 锯齿 --------------------------------------------------------------- */

/**
 * 沿路径来回摆 size 高的齿。按 detail 间距重采样后,每个点沿法线交替 ±size;
 * smooth=true 给锚点加切线手柄变成波浪,false 是尖齿。
 */
export const zigzag = (
    path: PathData, size: number, detail: number, smooth: boolean
): PathData => ({
    subPaths: path.subPaths.map(subPath => {
        const pts = resample(flattenSub(subPath, 0.75), Math.max(2, detail), subPath.closed);
        const normals = vertexNormals(pts, subPath.closed);
        const moved = pts.map((p, i) => {
            const sign = i % 2 === 0 ? 1 : -1;
            if (!subPath.closed && (i === 0 || i === pts.length - 1)) {
                return p;
            }
            return add2(p, scale2(normals[i], size * sign));
        });
        if (!smooth) {
            return polyToSub(moved, subPath.closed);
        }
        // 平滑:每个点的切线取前后点连线方向,手柄长取相邻间距的三分之一。
        const m = moved.length;
        const anchors: Anchor[] = moved.map((p, i) => {
            const prev = moved[(i - 1 + m) % m];
            const next = moved[(i + 1) % m];
            const tan = norm2(sub2(next, prev));
            const h = distance(prev, next) / 4;
            return {at: p, in: scale2(tan, -h), out: scale2(tan, h), join: 'smooth'};
        });
        return {anchors, closed: subPath.closed};
    })
});

/* ---- 锥化 / 可变宽度描边 ------------------------------------------------ */

/**
 * 把一条开放路径描成宽度会变的「带子」,做书法/画笔那种两头细中间粗的效果。
 *
 * 沿路径等距取点,每个点的宽度按弧长比例定:bell=true 是中间最粗两头收尖(叶子
 * 形),否则从 startW 线性过到 endW。左右各按半宽沿法线偏移,首尾接起来围成闭合
 * 形。闭合子路径没有「两头」,按普通等宽轮廓处理。
 */
export const taperOutline = (
    path: PathData, startW: number, endW: number, bell: boolean
): PathData => {
    const subs: SubPath[] = [];
    for (const subPath of path.subPaths) {
        const pts = resample(flattenSub(subPath, 0.75), 2, subPath.closed);
        if (pts.length < 2) {
            continue;
        }
        if (subPath.closed) {
            const half = Math.max(startW, endW) / 2;
            subs.push(polyToSub(offsetPoly(pts, true, half), true));
            subs.push(polyToSub(offsetPoly(pts, true, -half).reverse(), true));
            continue;
        }
        const normals = vertexNormals(pts, false);
        const n = pts.length;
        const widthAt = (i: number): number => {
            const f = i / (n - 1);
            const w = bell ? Math.sin(Math.PI * f) * Math.max(startW, endW) : startW + ((endW - startW) * f);
            return w / 2;
        };
        const left: Vec[] = [];
        const right: Vec[] = [];
        for (let i = 0; i < n; i++) {
            const half = widthAt(i);
            left.push(add2(pts[i], scale2(normals[i], half)));
            right.push(add2(pts[i], scale2(normals[i], -half)));
        }
        subs.push(polyToSub([...left, ...right.reverse()], true));
    }
    return {subPaths: subs};
};

/* ---- 轮廓化描边 --------------------------------------------------------- */

export type Cap = 'butt' | 'round' | 'square';
export type Join = 'miter' | 'round' | 'bevel';

/**
 * 把一条描边变成填充形状。
 *
 * 闭合路径:外圈(+w/2)+ 内圈(−w/2,反向)组成一个带洞的复合形状(evenodd)。
 * 开放路径:左偏移 + 右偏移首尾用端点样式接起来,围成一条闭合"带子"。
 *
 * 曲线先采成折线;端点/连接样式先做最常用的(butt/square 直角、round 半圆)。
 */
export const outlineStroke = (
    path: PathData, width: number, cap: Cap = 'butt'
): PathData => {
    const half = width / 2;
    if (half <= 0) {
        return path;
    }
    const subs: SubPath[] = [];
    for (const subPath of path.subPaths) {
        const pts = flattenSub(subPath, 0.75);
        if (pts.length < 2) {
            continue;
        }
        if (subPath.closed) {
            const outer = offsetPoly(pts, true, half);
            const inner = offsetPoly(pts, true, -half).reverse();
            subs.push(polyToSub(outer, true));
            subs.push(polyToSub(inner, true));
        } else {
            const left = offsetPoly(pts, false, half);
            const right = offsetPoly(pts, false, -half).reverse();
            let ring = [...left];
            if (cap === 'square') {
                const dEnd = norm2(sub2(pts[pts.length - 1], pts[pts.length - 2]));
                ring.push(add2(left[left.length - 1], scale2(dEnd, half)));
                ring.push(add2(right[0], scale2(dEnd, half)));
            }
            ring = [...ring, ...right];
            if (cap === 'square') {
                const dStart = norm2(sub2(pts[0], pts[1]));
                ring.push(add2(right[right.length - 1], scale2(dStart, half)));
                ring.push(add2(left[0], scale2(dStart, half)));
            }
            subs.push(polyToSub(ring, true));
        }
    }
    return {subPaths: subs};
};
