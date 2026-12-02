const cross = (ax, ay, bx, by) => ax * by - ay * bx;
const clamp01 = t => Math.max(0, Math.min(1, t));
export function closestSegment(x, y, ax, ay, bx, by) {
    const dx = bx - ax,
        dy = by - ay,
        t = clamp01(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1));
    const qx = ax + t * dx,
        qy = ay + t * dy;
    return {t, x: qx, y: qy, distance: Math.hypot(x - qx, y - qy)};
}
export function segmentPair(ax, ay, bx, by, cx, cy, dx, dy) {
    const ux = bx - ax,
        uy = by - ay,
        vx = dx - cx,
        vy = dy - cy,
        det = cross(ux, uy, vx, vy);
    if (Math.abs(det) > 1e-12) {
        const t = cross(cx - ax, cy - ay, vx, vy) / det,
            u = cross(cx - ax, cy - ay, ux, uy) / det;
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1)
            return {t, u, x: ax + t * ux, y: ay + t * uy, qx: ax + t * ux, qy: ay + t * uy, distance: 0};
    }
    let best;
    for (const [x, y, t] of [
        [ax, ay, 0],
        [bx, by, 1]
    ]) {
        const q = closestSegment(x, y, cx, cy, dx, dy);
        if (!best || q.distance < best.distance) best = {t, u: q.t, x, y, qx: q.x, qy: q.y, distance: q.distance};
    }
    for (const [x, y, u] of [
        [cx, cy, 0],
        [dx, dy, 1]
    ]) {
        const q = closestSegment(x, y, ax, ay, bx, by);
        if (q.distance < best.distance) best = {t: q.t, u, x: q.x, y: q.y, qx: x, qy: y, distance: q.distance};
    }
    return best;
}

// Exact centre crossing for a point and a linearly moving edge. Quadratic
// orientation roots catch an edge passing over a stationary point as well.
// Finite thickness is resolved by the contact constraint after the crossing.
export function sweepPointEdge(x0, y0, x1, y1, ax0, ay0, bx0, by0, ax1, ay1, bx1, by1) {
    const ux = bx0 - ax0,
        uy = by0 - ay0,
        du = bx1 - ax1 - ux,
        dv = by1 - ay1 - uy,
        qx = x0 - ax0,
        qy = y0 - ay0,
        dx = x1 - ax1 - qx,
        dy = y1 - ay1 - qy,
        a = cross(du, dv, dx, dy),
        b = cross(du, dv, qx, qy) + cross(ux, uy, dx, dy),
        c = cross(ux, uy, qx, qy),
        roots = [];
    if (Math.abs(a) < 1e-12) {
        if (Math.abs(b) > 1e-12) roots.push(-c / b);
    } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
            const s = Math.sqrt(disc),
                q = -0.5 * (b + (b < 0 ? -s : s));
            if (q) {
                roots.push(q / a, c / q);
            } else roots.push(-b / (2 * a));
        }
    }
    roots.sort((a, b) => a - b);
    for (const time of roots) {
        if (time < 1e-8 || time > 1 + 1e-10) continue;
        const ex = ux + du * time,
            ey = uy + dv * time,
            length = Math.hypot(ex, ey);
        if (length < 1e-10) continue;
        const px = qx + dx * time,
            py = qy + dy * time,
            t = (px * ex + py * ey) / (length * length);
        if (t < -1e-8 || t > 1 + 1e-8) continue;
        const before = Math.max(0, time - 1e-6),
            side = a * before * before + b * before + c;
        if (Math.abs(side) < 1e-14) continue;
        const sign = side > 0 ? 1 : -1;
        return {time, t: clamp01(t), nx: (-ey / length) * sign, ny: (ex / length) * sign};
    }
    return null;
}

export function triangleContains(x, y, a, b, c, p, old = false) {
    const xx = old ? p.px : p.x,
        yy = old ? p.py : p.y,
        ab = cross(xx[b] - xx[a], yy[b] - yy[a], x - xx[a], y - yy[a]),
        bc = cross(xx[c] - xx[b], yy[c] - yy[b], x - xx[b], y - yy[b]),
        ca = cross(xx[a] - xx[c], yy[a] - yy[c], x - xx[c], y - yy[c]);
    const area = cross(xx[b] - xx[a], yy[b] - yy[a], xx[c] - xx[a], yy[c] - yy[a]);
    return Math.abs(area) > 1e-10 && (area > 0 ? Math.min(ab, bc, ca) >= -1e-8 : Math.max(ab, bc, ca) <= 1e-8);
}

const overlaps = (a, b) => a.left <= b.right && a.right >= b.left && a.bottom <= b.top && a.top >= b.bottom;
const distance2 = (b, x, y) => Math.max(b.left - x, 0, x - b.right) ** 2 + Math.max(b.bottom - y, 0, y - b.top) ** 2;
// A refitted tree bounds long edges without inserting them into thousands of
// grid cells. Topology is built once; positions and swept bounds are refitted.
class SoftContactTree {
    constructor(items, nodes) {
        this.items = items;
        const build = ids => {
            if (!ids.length) return null;
            if (ids.length === 1) return {item: items[ids[0]]};
            const centers = ids.map(id => {
                const list = items[id].nodes;
                return {
                    id,
                    x: list.reduce((v, i) => v + nodes[i].x, 0) / list.length,
                    y: list.reduce((v, i) => v + nodes[i].y, 0) / list.length
                };
            });
            const axis =
                Math.max(...centers.map(c => c.x)) - Math.min(...centers.map(c => c.x)) >=
                Math.max(...centers.map(c => c.y)) - Math.min(...centers.map(c => c.y))
                    ? 'x'
                    : 'y';
            centers.sort((a, b) => a[axis] - b[axis]);
            const mid = centers.length >> 1;
            return {a: build(centers.slice(0, mid).map(c => c.id)), b: build(centers.slice(mid).map(c => c.id))};
        };
        this.root = build(items.map((_, i) => i));
    }
    // 每轮迭代都要按节点当前位置重算包围盒：按后序排好的节点表线性扫一遍，不递归、不分配对象
    refit(p, indices) {
        if (!this.order) {
            this.order = [];
            const walk = node => {
                if (!node) return;
                if (!node.item) {
                    walk(node.a);
                    walk(node.b);
                }
                this.order.push(node);
            };
            walk(this.root);
        }
        const x = p.x,
            y = p.y,
            px = p.px,
            py = p.py,
            radius = p.radius;
        for (const node of this.order) {
            if (node.item) {
                let left = Infinity,
                    right = -Infinity,
                    bottom = Infinity,
                    top = -Infinity;
                for (const n of node.item.nodes) {
                    const i = indices[n],
                        r = radius[i],
                        x0 = x[i] < px[i] ? x[i] : px[i],
                        x1 = x[i] > px[i] ? x[i] : px[i],
                        y0 = y[i] < py[i] ? y[i] : py[i],
                        y1 = y[i] > py[i] ? y[i] : py[i];
                    if (x0 - r < left) left = x0 - r;
                    if (x1 + r > right) right = x1 + r;
                    if (y0 - r < bottom) bottom = y0 - r;
                    if (y1 + r > top) top = y1 + r;
                }
                node.left = node.item.left = left;
                node.right = node.item.right = right;
                node.bottom = node.item.bottom = bottom;
                node.top = node.item.top = top;
            } else {
                const {a, b} = node;
                node.left = a.left < b.left ? a.left : b.left;
                node.right = a.right > b.right ? a.right : b.right;
                node.bottom = a.bottom < b.bottom ? a.bottom : b.bottom;
                node.top = a.top > b.top ? a.top : b.top;
            }
        }
    }
    query(bounds, callback) {
        const visit = node => {
            if (!node || !overlaps(node, bounds)) return;
            if (node.item) callback(node.item);
            else {
                visit(node.a);
                visit(node.b);
            }
        };
        visit(this.root);
    }
    nearest(x, y, evaluate) {
        let best = null,
            d = Infinity;
        const visit = node => {
            if (!node || distance2(node, x, y) > d * d) return;
            if (node.item) {
                const v = evaluate(node.item);
                if (v && v.distance < d) {
                    best = v;
                    d = v.distance;
                }
            } else {
                const first = distance2(node.a, x, y) <= distance2(node.b, x, y) ? node.a : node.b;
                visit(first);
                visit(first === node.a ? node.b : node.a);
            }
        };
        visit(this.root);
        return best;
    }
}

export function softContactTopology(mesh) {
    const counts = new Map(),
        interior = new Map();
    for (const [a, b, c] of mesh.triangles)
        for (const [i, j, k] of [
            [a, b, c],
            [b, c, a],
            [c, a, b]
        ]) {
            const key = Math.min(i, j) + ':' + Math.max(i, j);
            counts.set(key, (counts.get(key) || 0) + 1);
            interior.set(key, k);
        }
    const edges = mesh.edges
        .filter(([a, b]) => (counts.get(a + ':' + b) || 0) < 2)
        .map((nodes, id) => ({nodes, id, interiorNode: interior.get(nodes[0] + ':' + nodes[1]) ?? -1}));
    const connected = new Set(mesh.edges.flat());
    for (let n = 0; n < mesh.nodes.length; n++) if (!connected.has(n)) edges.push({nodes: [n, n], id: edges.length});
    return {
        mesh,
        edges,
        edgeTree: new SoftContactTree(edges, mesh.nodes),
        faceTree: new SoftContactTree(
            mesh.triangles.map((nodes, id) => ({nodes, id})),
            mesh.nodes
        )
    };
}
