/**
 * 窄相：两个舞台坐标下的形状碰没碰。
 *
 * 全是教科书写法，只有三处是为了这里的场景特意挑的：
 *
 *   - **没有一次分配。** 这些函数一帧要跑上万次，返回对象、建临时数组、用闭包，
 *     任何一样都会把 GC 拉进帧里。所有中间量都是局部数字。
 *   - **「刚好贴上」算碰到**（一律 `<=`）。像素判定里两个相邻像素不算碰，形状判定
 *     里距离恰好等于半径和的情形没有物理意义上的宽度，选哪边都行 —— 选 `<=` 是因为
 *     作者画两块地板拼起来时，缝隙处希望是连着的。
 *   - **SAT 一分开就返回。** 绝大多数问句的答案是「没碰」，早退是这一层唯一重要的优化。
 *
 * 多边形一律是**凸**的（凹的在 collision-shapes.js 里已经切成三角形了），顶点顺逆
 * 时针都可能（角色左右翻转会把朝向反过来），所以所有判定都不能依赖绕向。
 */

const {CIRCLE, CAPSULE, POLY} = require('./collision-shapes');

/**
 * 点到线段距离的平方。
 * @param {number} px 点 x。
 * @param {number} py 点 y。
 * @param {number} ax 端点 A x。
 * @param {number} ay 端点 A y。
 * @param {number} bx 端点 B x。
 * @param {number} by 端点 B y。
 * @returns {number} 距离的平方。
 */
const pointSegDist2 = (px, py, ax, ay, bx, by) => {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = (dx * dx) + (dy * dy);
    let t = 0;
    if (len2 > 0) {
        t = (((px - ax) * dx) + ((py - ay) * dy)) / len2;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
    }
    const qx = ax + (t * dx) - px;
    const qy = ay + (t * dy) - py;
    return (qx * qx) + (qy * qy);
};

/**
 * 两条线段之间最近距离的平方。
 * @param {number} ax 段一 A x.
 * @param {number} ay 段一 A y.
 * @param {number} bx 段一 B x.
 * @param {number} by 段一 B y.
 * @param {number} cx 段二 C x.
 * @param {number} cy 段二 C y.
 * @param {number} dx2 段二 D x.
 * @param {number} dy2 段二 D y.
 * @returns {number} 距离的平方。
 */
const segSegDist2 = (ax, ay, bx, by, cx, cy, dx2, dy2) => {
    // 相交时距离为 0：先用叉积判一次，省掉四次点-段距离
    const r1x = bx - ax;
    const r1y = by - ay;
    const r2x = dx2 - cx;
    const r2y = dy2 - cy;
    const denom = (r1x * r2y) - (r1y * r2x);
    if (denom !== 0) {
        const ex = cx - ax;
        const ey = cy - ay;
        const t = ((ex * r2y) - (ey * r2x)) / denom;
        const u = ((ex * r1y) - (ey * r1x)) / denom;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
    }
    let best = pointSegDist2(ax, ay, cx, cy, dx2, dy2);
    let d = pointSegDist2(bx, by, cx, cy, dx2, dy2);
    if (d < best) best = d;
    d = pointSegDist2(cx, cy, ax, ay, bx, by);
    if (d < best) best = d;
    d = pointSegDist2(dx2, dy2, ax, ay, bx, by);
    if (d < best) best = d;
    return best;
};

/**
 * 点在凸多边形里（含边上）。绕向未知，靠「所有叉积同号」判。
 * @param {Array<number>} p 扁平顶点表。
 * @param {number} px 点 x。
 * @param {number} py 点 y。
 * @returns {boolean} 在里面。
 */
const pointInConvex = (p, px, py) => {
    const n = p.length;
    let pos = false;
    let neg = false;
    for (let i = 0; i < n; i += 2) {
        const j = (i + 2) % n;
        const z = ((p[j] - p[i]) * (py - p[i + 1])) - ((p[j + 1] - p[i + 1]) * (px - p[i]));
        if (z > 0) pos = true;
        else if (z < 0) neg = true;
        if (pos && neg) return false;
    }
    return true;
};

/**
 * 点到凸多边形边界的最近距离的平方（点在里面时是 0）。
 * @param {Array<number>} p 扁平顶点表。
 * @param {number} px 点 x。
 * @param {number} py 点 y。
 * @returns {number} 距离的平方。
 */
const pointConvexDist2 = (p, px, py) => {
    if (pointInConvex(p, px, py)) return 0;
    const n = p.length;
    let best = Infinity;
    for (let i = 0; i < n; i += 2) {
        const j = (i + 2) % n;
        const d = pointSegDist2(px, py, p[i], p[i + 1], p[j], p[j + 1]);
        if (d < best) best = d;
    }
    return best;
};

/**
 * 两个凸多边形：分离轴，一分开就返回。
 * @param {Array<number>} a 扁平顶点表 A。
 * @param {Array<number>} b 扁平顶点表 B。
 * @returns {boolean} 相交（含刚好贴上）。
 */
const convexConvex = (a, b) => {
    for (let pass = 0; pass < 2; pass++) {
        const p = pass === 0 ? a : b;
        const n = p.length;
        for (let i = 0; i < n; i += 2) {
            const j = (i + 2) % n;
            // 边的法线（不归一化：只比较投影的相对关系）
            const nx = p[i + 1] - p[j + 1];
            const ny = p[j] - p[i];
            if (nx === 0 && ny === 0) continue;
            let minA = Infinity;
            let maxA = -Infinity;
            for (let k = 0; k < a.length; k += 2) {
                const d = (a[k] * nx) + (a[k + 1] * ny);
                if (d < minA) minA = d;
                if (d > maxA) maxA = d;
            }
            let minB = Infinity;
            let maxB = -Infinity;
            for (let k = 0; k < b.length; k += 2) {
                const d = (b[k] * nx) + (b[k + 1] * ny);
                if (d < minB) minB = d;
                if (d > maxB) maxB = d;
            }
            if (maxA < minB || maxB < minA) return false;
        }
    }
    return true;
};

/**
 * 线段（胶囊的轴）到凸多边形的最近距离的平方。
 * @param {Array<number>} p 扁平顶点表。
 * @param {number} ax 端点 A x。
 * @param {number} ay 端点 A y。
 * @param {number} bx 端点 B x。
 * @param {number} by 端点 B y。
 * @returns {number} 距离的平方。
 */
const segConvexDist2 = (p, ax, ay, bx, by) => {
    if (pointInConvex(p, ax, ay) || pointInConvex(p, bx, by)) return 0;
    const n = p.length;
    let best = Infinity;
    for (let i = 0; i < n; i += 2) {
        const j = (i + 2) % n;
        const d = segSegDist2(ax, ay, bx, by, p[i], p[i + 1], p[j], p[j + 1]);
        if (d === 0) return 0;
        if (d < best) best = d;
    }
    return best;
};

/**
 * 两个舞台坐标下的形状碰没碰。
 * @param {object} a 形状 A。
 * @param {object} b 形状 B。
 * @returns {boolean} 碰到了。
 */
const shapesTouch = (a, b) => {
    const ta = a.t;
    const tb = b.t;
    if (ta === CIRCLE) {
        if (tb === CIRCLE) {
            const dx = a.x - b.x;
            const dy = a.y - b.y;
            const r = a.r + b.r;
            return ((dx * dx) + (dy * dy)) <= (r * r);
        }
        if (tb === CAPSULE) {
            const r = a.r + b.r;
            return pointSegDist2(a.x, a.y, b.x0, b.y0, b.x1, b.y1) <= (r * r);
        }
        return pointConvexDist2(b.pts, a.x, a.y) <= (a.r * a.r);
    }
    if (ta === CAPSULE) {
        if (tb === CIRCLE) {
            const r = a.r + b.r;
            return pointSegDist2(b.x, b.y, a.x0, a.y0, a.x1, a.y1) <= (r * r);
        }
        if (tb === CAPSULE) {
            const r = a.r + b.r;
            return segSegDist2(a.x0, a.y0, a.x1, a.y1, b.x0, b.y0, b.x1, b.y1) <= (r * r);
        }
        return segConvexDist2(b.pts, a.x0, a.y0, a.x1, a.y1) <= (a.r * a.r);
    }
    // ta === POLY
    if (tb === CIRCLE) return pointConvexDist2(a.pts, b.x, b.y) <= (b.r * b.r);
    if (tb === CAPSULE) return segConvexDist2(a.pts, b.x0, b.y0, b.x1, b.y1) <= (b.r * b.r);
    return convexConvex(a.pts, b.pts);
};

/**
 * 一个点在形状里（含边上）。`touching mouse-pointer?` 用。
 * @param {object} s 形状。
 * @param {number} px 点 x。
 * @param {number} py 点 y。
 * @returns {boolean} 在里面。
 */
const shapeHasPoint = (s, px, py) => {
    if (s.t === CIRCLE) {
        const dx = px - s.x;
        const dy = py - s.y;
        return ((dx * dx) + (dy * dy)) <= (s.r * s.r);
    }
    if (s.t === CAPSULE) return pointSegDist2(px, py, s.x0, s.y0, s.x1, s.y1) <= (s.r * s.r);
    return pointInConvex(s.pts, px, py);
};

module.exports = {
    shapesTouch,
    shapeHasPoint,
    pointSegDist2,
    segSegDist2,
    pointInConvex,
    pointConvexDist2,
    segConvexDist2,
    convexConvex
};
