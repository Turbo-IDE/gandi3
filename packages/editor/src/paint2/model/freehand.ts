import {Vec, vec} from './geom';
import {Anchor, PathData} from './path';

/**
 * 把徒手拖出来的一串点变成一条路径。
 *
 * 指针每几毫秒报一个位置，一笔下来几百个点，直接每个点存一个锚点的话，路径
 * 又重又没法编辑 —— 拖动其中一个点，看到的是一条几乎没变化的线。所以先按容
 * 差抽稀，再给留下来的点算切线，得到一条节点稀疏、形状照旧的曲线。
 *
 * 抽稀用 Ramer–Douglas–Peucker：它保留的是「偏离最大」的那些点，也就是转折
 * 处，而按固定间隔取点会把尖角削平。
 */

/** 点到线段的距离的平方，抽稀里只比大小，开方是白费的。 */
const distanceSquared = (p: Vec, a: Vec, b: Vec): number => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = (dx * dx) + (dy * dy);
    if (length < 1e-12) {
        const ux = p.x - a.x;
        const uy = p.y - a.y;
        return (ux * ux) + (uy * uy);
    }
    let t = (((p.x - a.x) * dx) + ((p.y - a.y) * dy)) / length;
    t = Math.max(0, Math.min(1, t));
    const qx = a.x + (t * dx);
    const qy = a.y + (t * dy);
    return ((p.x - qx) * (p.x - qx)) + ((p.y - qy) * (p.y - qy));
};

export const simplify = (points: Vec[], tolerance: number): Vec[] => {
    if (points.length < 3) {
        return points.slice();
    }
    const limit = tolerance * tolerance;
    const keep = new Array<boolean>(points.length).fill(false);
    keep[0] = true;
    keep[points.length - 1] = true;

    // 显式的栈，免得一笔很长的时候把递归撑爆。
    const stack: [number, number][] = [[0, points.length - 1]];
    while (stack.length) {
        const [from, to] = stack.pop() as [number, number];
        let worst = -1;
        let at = -1;
        for (let i = from + 1; i < to; i++) {
            const d = distanceSquared(points[i], points[from], points[to]);
            if (d > worst) {
                worst = d;
                at = i;
            }
        }
        if (worst > limit && at > 0) {
            keep[at] = true;
            stack.push([from, at], [at, to]);
        }
    }
    return points.filter((_, i) => keep[i]);
};

/**
 * 给一串点配上手柄。
 *
 * 用的是 Catmull–Rom 那套切线：一个点的切线取前后两点的连线方向，长度是这段
 * 距离的六分之一 —— 这个比例正好让转成三次贝塞尔之后曲线穿过原来的每个点。
 */
export const smoothThrough = (points: Vec[], closed = false): Anchor[] => {
    const n = points.length;
    return points.map((at, i) => {
        const before = points[i === 0 ? (closed ? n - 1 : 0) : i - 1];
        const after = points[i === n - 1 ? (closed ? 0 : n - 1) : i + 1];
        const tx = (after.x - before.x) / 6;
        const ty = (after.y - before.y) / 6;
        const anchor: Anchor = {
            at,
            in: vec(-tx, -ty),
            out: vec(tx, ty),
            join: 'smooth'
        };
        return anchor;
    });
};

/**
 * 一笔徒手线。
 *
 * `tolerance` 是文档单位下的容差，调用方按缩放换算 —— 画布放大到 800% 的时候
 * 手抖一个屏幕像素只是文档里的八分之一，不该被当成一个转折点保留下来。
 */
export const freehandPath = (
    points: Vec[], tolerance: number, closed = false
): PathData => {
    const thinned = simplify(points, tolerance);
    if (thinned.length < 2) {
        return {subPaths: []};
    }
    return {subPaths: [{anchors: smoothThrough(thinned, closed), closed}]};
};
