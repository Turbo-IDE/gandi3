/*
 * 瓦片的碰撞形状。
 *
 * 带「实心」标志的瓦片默认整格都是实心；图块集上可以给它换一个形状。形状都在格子内的
 * 0–1 坐标里说，y 向下：
 *   方块 BOX    [x0, y0, x1, y1]
 *   地面 FLOOR  (l, r)：实心在一条线下面，线的左端离格子底 l、右端离格子底 r
 *   顶面 CEIL   (l, r)：实心在一条线上面，线的左端离格子顶 l、右端离格子顶 r
 *   多边形 POLY 作者自己画的凸多边形，顶点存在瓦片的 `poly` 上：[x, y, x, y, …]
 *
 * 存档里存名字（`tiles[i].shape`），给渲染器的是编号 —— 编号和 scratch-render 的
 * tilemap/TileAtlas.js 是约定，改了两边都要改。
 */

const BOX = 0;
const FLOOR = 1;
const CEIL = 2;
const POLY = 3;

/** 名字 → [编号, 种类, a, b, c, d]。编号 0 留给「没有单独的形状」（实心就是整格）。 */
const TABLE = {
    'full': [1, BOX, 0, 0, 1, 1],
    'half-b': [2, BOX, 0, 0.5, 1, 1],
    'half-t': [3, BOX, 0, 0, 1, 0.5],
    'half-l': [4, BOX, 0, 0, 0.5, 1],
    'half-r': [5, BOX, 0.5, 0, 1, 1],
    // 45°：往右上、往左上
    'slope-r': [6, FLOOR, 0, 1],
    'slope-l': [7, FLOOR, 1, 0],
    // 缓坡，两格一组：低的一半、高的一半
    'slope-r-low': [8, FLOOR, 0, 0.5],
    'slope-r-high': [9, FLOOR, 0.5, 1],
    'slope-l-high': [10, FLOOR, 1, 0.5],
    'slope-l-low': [11, FLOOR, 0.5, 0],
    // 倒过来的 45°（天花板）
    'ceil-r': [12, CEIL, 0, 1],
    'ceil-l': [13, CEIL, 1, 0],
    // 自己画的多边形：顶点不在这张表里，在瓦片上
    'poly': [14, POLY]
};

const NAMES = Object.keys(TABLE);
const BY_CODE = [];
for (const name of NAMES) BY_CODE[TABLE[name][0]] = name;

/**
 * @param {?string} name 形状名。
 * @returns {number} 编号；不认识是 0。
 */
const codeOf = name => (name && TABLE[name] ? TABLE[name][0] : 0);

/**
 * @param {number} code 编号。
 * @returns {?string} 形状名。
 */
const nameOf = code => BY_CODE[code] || null;

/**
 * 把一串点整理成能用的凸多边形：收进 0–1、取凸包、顺时针（y 向下）。少于三个点、面积是 0 的不要。
 * @param {Array<number>} flat [x, y, x, y, …]。
 * @returns {?Array<number>} 整理好的；不成形是 null。
 */
const hullOf = flat => {
    if (!Array.isArray(flat) || flat.length < 6) return null;
    const points = [];
    for (let i = 0; i + 1 < flat.length && points.length < 32; i += 2) {
        const x = Math.max(0, Math.min(1, Number(flat[i]) || 0));
        const y = Math.max(0, Math.min(1, Number(flat[i + 1]) || 0));
        points.push([x, y]);
    }
    points.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    const cross = (o, a, b) => ((a[0] - o[0]) * (b[1] - o[1])) - ((a[1] - o[1]) * (b[0] - o[0]));
    const lower = [];
    for (const p of points) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
        lower.push(p);
    }
    const upper = [];
    for (let i = points.length - 1; i >= 0; i--) {
        const p = points[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
        upper.push(p);
    }
    lower.pop();
    upper.pop();
    // 这样绕出来在 y 向下的坐标里正好是顺时针
    const hull = lower.concat(upper);
    if (hull.length < 3) return null;
    const out = [];
    for (const p of hull) out.push(Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000);
    return out;
};

/** 翻过的多边形留着：同一块瓦片、同一种翻法只算一次。 */
const __flipped = new WeakMap();

const flipPoly = (poly, flip) => {
    if (!flip) return poly;
    let cache = __flipped.get(poly);
    if (!cache) {
        cache = [];
        __flipped.set(poly, cache);
    }
    if (cache[flip]) return cache[flip];
    const out = [];
    for (let i = 0; i < poly.length; i += 2) {
        let x = poly[i];
        let y = poly[i + 1];
        if (flip & 1) x = 1 - x;
        if (flip & 2) y = 1 - y;
        if (flip & 4) {
            const t = x;
            x = y;
            y = t;
        }
        out.push(x, y);
    }
    // 翻一次、转置一次都会把绕向反过来：奇数次就倒着排回顺时针
    const turns = (flip & 1) + ((flip >> 1) & 1) + ((flip >> 2) & 1);
    if (turns & 1) {
        const reversed = [];
        for (let i = out.length - 2; i >= 0; i -= 2) reversed.push(out[i], out[i + 1]);
        cache[flip] = reversed;
    } else {
        cache[flip] = out;
    }
    return cache[flip];
};

/**
 * 多边形在一条横带（或竖带）里占的范围。
 * @param {Array<number>} points [x, y, …]。
 * @param {number} axis 0：给定 y 的范围，求 x 的范围；1：给定 x 的范围，求 y 的范围。
 * @param {number} from 带的一头。
 * @param {number} to 带的另一头。
 * @param {Array<number>} out 写到这里：[最小, 最大]。
 * @returns {boolean} 带里有没有这个多边形。
 */
const bandOf = (points, axis, from, to, out) => {
    let lo = Infinity;
    let hi = -Infinity;
    const n = points.length;
    for (let i = 0; i < n; i += 2) {
        const j = (i + 2) % n;
        // u 是定范围的那个坐标，v 是要求范围的那个
        const u0 = points[i + (axis ? 0 : 1)];
        const v0 = points[i + (axis ? 1 : 0)];
        const u1 = points[j + (axis ? 0 : 1)];
        const v1 = points[j + (axis ? 1 : 0)];
        if (u0 >= from && u0 <= to) {
            if (v0 < lo) lo = v0;
            if (v0 > hi) hi = v0;
        }
        // 这条边穿过带的两条边线的地方
        if (u0 !== u1) {
            for (let k = 0; k < 2; k++) {
                const u = k ? to : from;
                if ((u > u0 && u < u1) || (u > u1 && u < u0)) {
                    const v = v0 + ((v1 - v0) * (u - u0) / (u1 - u0));
                    if (v < lo) lo = v;
                    if (v > hi) hi = v;
                }
            }
        }
    }
    if (lo === Infinity) return false;
    out[0] = lo;
    out[1] = hi;
    return true;
};

/**
 * 按格子的翻转位把形状翻过去。结果写进 out：{kind, a, b, c, d}。
 * 转置（转 90°）时方块照转；斜面转不成斜面，按整格算。
 * @param {number} code 编号，0 当整格。
 * @param {number} flip 翻转位：1 水平、2 垂直、4 转置。
 * @param {object} out 写到这里。
 * @param {?Array<number>} [poly] 自己画的多边形的顶点（编号是 poly 那一种时要给）。
 * @returns {object} out。
 */
const resolve = (code, flip, out, poly) => {
    const row = TABLE[BY_CODE[code]] || TABLE.full;
    if (row[1] === POLY && poly && poly.length >= 6) {
        out.kind = POLY;
        out.points = flipPoly(poly, flip & 7);
        // 外接框：粗筛用
        let x0 = 1;
        let y0 = 1;
        let x1 = 0;
        let y1 = 0;
        for (let i = 0; i < out.points.length; i += 2) {
            if (out.points[i] < x0) x0 = out.points[i];
            if (out.points[i] > x1) x1 = out.points[i];
            if (out.points[i + 1] < y0) y0 = out.points[i + 1];
            if (out.points[i + 1] > y1) y1 = out.points[i + 1];
        }
        out.a = x0;
        out.b = y0;
        out.c = x1;
        out.d = y1;
        return out;
    }
    let kind = row[1] === POLY ? BOX : row[1];
    if (row[1] === POLY) {
        // 说是多边形却没有顶点：当整格
        out.kind = BOX;
        out.a = 0;
        out.b = 0;
        out.c = 1;
        out.d = 1;
        out.points = null;
        return out;
    }
    out.points = null;
    let a = row[2];
    let b = row[3];
    let c = row[4];
    let d = row[5];
    if (kind === BOX) {
        // 画的时候是「先转置、再翻转」去原图上取像素；把原图上的形状摆到格子里是反过来：先翻转、再转置
        if (flip & 1) {
            const t = 1 - a;
            a = 1 - c;
            c = t;
        }
        if (flip & 2) {
            const t = 1 - b;
            b = 1 - d;
            d = t;
        }
        if (flip & 4) {
            let t = a;
            a = b;
            b = t;
            t = c;
            c = d;
            d = t;
        }
    } else if (flip & 4) {
        kind = BOX;
        a = 0;
        b = 0;
        c = 1;
        d = 1;
    } else {
        if (flip & 1) {
            const t = a;
            a = b;
            b = t;
        }
        if (flip & 2) kind = kind === FLOOR ? CEIL : FLOOR;
    }
    out.kind = kind;
    out.a = a;
    out.b = b;
    out.c = c;
    out.d = d;
    return out;
};

/**
 * 形状里有没有这一点（已经翻好的形状）。
 * @param {object} shape resolve 的结果。
 * @param {number} fx 格子内 x，0–1。
 * @param {number} fy 格子内 y，0–1，向下。
 * @returns {boolean} 在不在实心的那一半里。
 */
const contains = (shape, fx, fy) => {
    if (shape.kind === POLY) {
        const p = shape.points;
        for (let i = 0; i < p.length; i += 2) {
            const j = (i + 2) % p.length;
            // 顺时针绕（y 向下）：里面的点在每条边的右手边
            if (((p[j] - p[i]) * (fy - p[i + 1])) - ((p[j + 1] - p[i + 1]) * (fx - p[i])) < 0) return false;
        }
        return true;
    }
    if (shape.kind === BOX) return fx >= shape.a && fx <= shape.c && fy >= shape.b && fy <= shape.d;
    const h = shape.a + ((shape.b - shape.a) * fx);
    return shape.kind === FLOOR ? fy >= 1 - h : fy <= h;
};

module.exports = {BOX, FLOOR, CEIL, POLY, TABLE, NAMES, codeOf, nameOf, resolve, contains, hullOf, bandOf};
