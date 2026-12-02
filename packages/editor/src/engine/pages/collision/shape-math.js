/**
 * 碰撞体的几何：点在不在里面、外框多大、怎么画出来。
 *
 * 和运行期 `scratch-vm/src/engine/collision-shapes.js` 是同一套约定（胶囊短边定半径、
 * 角度顺时针为正、多边形顶点相对 dx/dy），覆盖检查才量得准 —— 这里算出来「盖住了」，
 * 跑起来却没碰上，比不做这个检查还糟。
 */

const num = (v, def) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
};

/** 绕原点转 deg 度（顺时针为正，y 向下）。 */
const spin = (x, y, deg) => {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return {x: (x * c) - (y * s), y: (x * s) + (y * c)};
};

/** 胶囊的两端和半径（本地坐标，已含 dx/dy 和 angle）。 */
export const capsuleOf = h => {
    const w = Math.abs(num(h.width, 60));
    const ht = Math.abs(num(h.height, 60));
    const r = Math.min(w, ht) / 2;
    const half = Math.max(0, (Math.max(w, ht) / 2) - r);
    const a = w >= ht ? spin(-half, 0, num(h.angle, 0)) : spin(0, -half, num(h.angle, 0));
    const dx = num(h.dx, 0);
    const dy = num(h.dy, 0);
    return {x0: dx + a.x, y0: dy + a.y, x1: dx - a.x, y1: dy - a.y, r};
};

/**
 * 椭圆的顶点（本地坐标，已含 dx/dy 和 angle）。
 *
 * 和运行期 collision-shapes 的 ellipsePoly 同一套取点方式（顶点数取 4 的倍数，
 * 两个半径落在采样点上），画出来的轮廓就是判定用的那一圈。
 */
export const ellipsePoints = (h, seg) => {
    const rx = Math.abs(num(h.radius, 30));
    const ry = Math.abs(num(h.ry, rx));
    const n = Math.max(12, Math.min(48, Math.ceil((seg || 32) / 4) * 4));
    const rad = (num(h.angle, 0) * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const dx = num(h.dx, 0);
    const dy = num(h.dy, 0);
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
        const th = (i / n) * Math.PI * 2;
        const ax = rx * Math.cos(th);
        const ay = ry * Math.sin(th);
        out[i] = {x: dx + (ax * c) - (ay * s), y: dy + (ax * s) + (ay * c)};
    }
    return out;
};

/** 这一件是不是椭圆（两个半径不一样的圆）。 */
export const isOval = h => h.source === 'circle' &&
    h.ry !== undefined && h.ry !== null &&
    Math.abs(Math.abs(num(h.ry, 0)) - Math.abs(num(h.radius, 30))) > 1e-9;

/** 多边形的顶点（本地坐标，已含 dx/dy）。 */
export const polyOf = h => {
    const dx = num(h.dx, 0);
    const dy = num(h.dy, 0);
    const raw = Array.isArray(h.polygon) ? h.polygon : [];
    return raw.map(p => ({x: dx + num(p[0], 0), y: dy + num(p[1], 0)}));
};

/** 方框的四个角（本地坐标，已含 dx/dy 和 angle）。 */
export const boxOf = h => {
    const dx = num(h.dx, 0);
    const dy = num(h.dy, 0);
    const w = num(h.width, 60) / 2;
    const ht = num(h.height, 60) / 2;
    const deg = num(h.angle, 0);
    return [[-w, -ht], [w, -ht], [w, ht], [-w, ht]].map(([x, y]) => {
        const p = spin(x, y, deg);
        return {x: dx + p.x, y: dy + p.y};
    });
};

/** 点到线段的距离平方。 */
const segDist2 = (px, py, x0, y0, x1, y1) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len2 = (dx * dx) + (dy * dy);
    let t = len2 > 0 ? (((px - x0) * dx) + ((py - y0) * dy)) / len2 : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = x0 + (t * dx) - px;
    const ey = y0 + (t * dy) - py;
    return (ex * ex) + (ey * ey);
};

/** 奇偶规则的点在多边形内（凹的、自相交的也有确定答案）。 */
const inPoly = (pts, x, y) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i];
        const b = pts[j];
        if (((a.y > y) !== (b.y > y)) && (x < (((b.x - a.x) * (y - a.y)) / (b.y - a.y)) + a.x)) {
            inside = !inside;
        }
    }
    return inside;
};

/**
 * 这一点在不在这件碰撞体里（本地坐标）。
 *
 * 「按造型轮廓」那一件在这里当作没有形状 —— 它走的是逐像素那条路，覆盖检查量的是
 * 手画的形状盖住了多少造型，把它算进来会得出「100% 盖住」这种没用的结论。
 */
export const pointIn = (h, x, y) => {
    switch (h.source) {
    case 'circle': {
        const rx = Math.abs(num(h.radius, 30));
        const ry = Math.abs(num(h.ry, rx));
        // 先把点转回椭圆自己的方向，再按「两个半径各归一化」判断
        const p = spin(x - num(h.dx, 0), y - num(h.dy, 0), -num(h.angle, 0));
        if (!(rx > 0) || !(ry > 0)) {
            return false;
        }
        return (((p.x * p.x) / (rx * rx)) + ((p.y * p.y) / (ry * ry))) <= 1;
    }
    case 'capsule': {
        const c = capsuleOf(h);
        return segDist2(x, y, c.x0, c.y0, c.x1, c.y1) <= (c.r * c.r);
    }
    case 'polygon': {
        const pts = polyOf(h);
        return pts.length >= 3 && inPoly(pts, x, y);
    }
    case 'costume':
        return false;
    default: {
        const p = spin(x - num(h.dx, 0), y - num(h.dy, 0), -num(h.angle, 0));
        return Math.abs(p.x) <= (Math.abs(num(h.width, 60)) / 2) && Math.abs(p.y) <= (Math.abs(num(h.height, 60)) / 2);
    }
    }
};

/** 一串点的外框。 */
const boundsOfPoints = pts => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
    }
    return {x0, y0, x1, y1};
};

/** 这件碰撞体的外框（本地坐标）；「按造型轮廓」没有外框。 */
export const bboxOf = h => {
    if (h.source === 'costume') {
        return null;
    }
    if (h.source === 'circle') {
        if (isOval(h)) {
            return boundsOfPoints(ellipsePoints(h, 32));
        }
        const r = num(h.radius, 30);
        return {x0: num(h.dx, 0) - r, y0: num(h.dy, 0) - r, x1: num(h.dx, 0) + r, y1: num(h.dy, 0) + r};
    }
    let pts;
    let pad = 0;
    if (h.source === 'capsule') {
        const c = capsuleOf(h);
        pts = [{x: c.x0, y: c.y0}, {x: c.x1, y: c.y1}];
        pad = c.r;
    } else if (h.source === 'polygon') {
        pts = polyOf(h);
    } else {
        pts = boxOf(h);
    }
    if (!pts.length) {
        return null;
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
    }
    return {x0: x0 - pad, y0: y0 - pad, x1: x1 + pad, y1: y1 + pad};
};

/**
 * 把一件碰撞体填到 2D 上下文里（画布像素坐标）。
 *
 * 胶囊不单独构路径：一条端点圆头的粗线就是跑道形，和运行期的定义一模一样，
 * 自己拼两个半圆反而容易在半径等于半长时画歪。
 */
export const fillShape = (c2d, h, view) => {
    const to = (x, y) => ({x: view.ox + (x * view.scale), y: view.oy + (y * view.scale)});
    if (h.source === 'circle') {
        const c = to(num(h.dx, 0), num(h.dy, 0));
        if (isOval(h)) {
            c2d.save();
            c2d.translate(c.x, c.y);
            c2d.rotate((num(h.angle, 0) * Math.PI) / 180);
            c2d.beginPath();
            c2d.ellipse(0, 0, Math.max(0.5, Math.abs(num(h.radius, 30)) * view.scale),
                Math.max(0.5, Math.abs(num(h.ry, 30)) * view.scale), 0, 0, Math.PI * 2);
            c2d.fill();
            c2d.restore();
            return;
        }
        c2d.beginPath();
        c2d.arc(c.x, c.y, Math.max(0.5, num(h.radius, 30) * view.scale), 0, Math.PI * 2);
        c2d.fill();
        return;
    }
    if (h.source === 'capsule') {
        const c = capsuleOf(h);
        const a = to(c.x0, c.y0);
        const b = to(c.x1, c.y1);
        c2d.save();
        c2d.lineCap = 'round';
        c2d.lineJoin = 'round';
        c2d.lineWidth = Math.max(1, c.r * 2 * view.scale);
        c2d.strokeStyle = c2d.fillStyle;
        c2d.beginPath();
        c2d.moveTo(a.x, a.y);
        c2d.lineTo(b.x, b.y);
        c2d.stroke();
        c2d.restore();
        return;
    }
    const pts = (h.source === 'polygon' ? polyOf(h) : boxOf(h)).map(p => to(p.x, p.y));
    if (pts.length < 3) {
        return;
    }
    c2d.beginPath();
    c2d.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
        c2d.lineTo(pts[i].x, pts[i].y);
    }
    c2d.closePath();
    c2d.fill();
};

/**
 * 新装一件时的初始形状：套住整张造型。
 *
 * 绝大多数角色的第一个碰撞箱就是「整个人」，落在鼠标那一点、60×60 的话，作者第一件事
 * 永远是把它拖到身上再拉大。拖着画的那条路不走这里，那条按拖出来的框算。
 * @param {string} source 形状种类。
 * @param {?{x0: number, y0: number, x1: number, y1: number}} bounds 造型包围盒（本地坐标）。
 * @returns {object} 新一件的初始数据。
 */
export const seedShape = (source, bounds) => {
    const b = bounds && bounds.x1 > bounds.x0 ? bounds : {x0: -30, y0: -30, x1: 30, y1: 30};
    const cx = Math.round((b.x0 + b.x1) / 2);
    const cy = Math.round((b.y0 + b.y1) / 2);
    const w = Math.max(4, Math.round(b.x1 - b.x0));
    const h = Math.max(4, Math.round(b.y1 - b.y0));
    if (source === 'circle') {
        // 圆按短边内切：外接的话一个人形角色一建出来就有快一半是多余的
        return {source, dx: cx, dy: cy, radius: Math.max(2, Math.round(Math.min(w, h) / 2))};
    }
    if (source === 'polygon') {
        const x = Math.round(w / 2);
        const y = Math.round(h / 2);
        return {source, dx: cx, dy: cy, polygon: [[-x, -y], [x, -y], [x, y], [-x, y]]};
    }
    return {source, dx: cx, dy: cy, width: w, height: h};
};
