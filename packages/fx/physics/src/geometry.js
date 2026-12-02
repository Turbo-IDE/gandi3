import {LIMITS, radians, UNIT_SCALE} from './config.js';
import earcut from 'earcut';
import polygonClipping from 'polygon-clipping';
import {Vec2, CircleShape, EdgeShape, PolygonShape, ChainShape} from 'planck';

/*
 * 碰撞外形：配置里的形状（方框、圆、胶囊、多边形、造型轮廓）→ 求解器能吃的凸块。
 *
 * 坐标全是舞台单位；planckShape 才换成内部米。凸块上限 8 个顶点：planck 允许 12，
 * 但顶点越多窄相越贵，8 个已经足够贴合。
 */

const MAX_POLYGON_VERTICES = 8;
// planck 会把距离小于 0.5×linearSlop（= 0.25 舞台单位）的顶点焊成一个；我们先按两倍这个距离焊，
// 这样交给它的顶点一定不会再被合并，外形不会被悄悄换成 2 米的方块
const WELD = 0.5;
const MIN_AREA = WELD * WELD;

export const signedArea = loop => {
    let sum = 0;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++)
        sum += loop[j][0] * loop[i][1] - loop[i][0] * loop[j][1];
    return sum / 2;
};
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);

export const inPolygon = (point, loop) => {
    let inside = false;
    const [x, y] = point;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const a = loop[i],
            b = loop[j];
        if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
    }
    return inside;
};

function cleanLoop(points) {
    const out = [];
    for (const p of points) {
        if (!Array.isArray(p) || p.length < 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
            throw Error('碰撞顶点必须是有限坐标');
        const last = out[out.length - 1];
        if (!last || p[0] !== last[0] || p[1] !== last[1]) out.push([p[0], p[1]]);
    }
    if (out.length > 1 && out[0][0] === out.at(-1)[0] && out[0][1] === out.at(-1)[1]) out.pop();
    // 共线点一次扫完：留下的点和前一个留下的点、后一个原始点比较
    for (let changed = true; changed && out.length > 3;) {
        changed = false;
        for (let i = 0; i < out.length && out.length > 3;) {
            const prev = out[(i + out.length - 1) % out.length],
                next = out[(i + 1) % out.length];
            if (Math.abs(cross(prev, out[i], next)) < 1e-10) {
                out.splice(i, 1);
                changed = true;
            } else i++;
        }
    }
    if (out.length < 3 || Math.abs(signedArea(out)) < 1e-8) throw Error('碰撞多边形没有有效面积');
    return out;
}

const segmentDistance = (p, a, b) => {
    const dx = b[0] - a[0],
        dy = b[1] - a[1],
        t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
};

// Douglas–Peucker，用显式栈，长轮廓不会爆调用栈
function simplifyOpen(points, tolerance) {
    const keep = new Uint8Array(points.length);
    keep[0] = keep[points.length - 1] = 1;
    const stack = [[0, points.length - 1]];
    while (stack.length) {
        const [from, to] = stack.pop();
        let max = 0,
            at = -1;
        for (let i = from + 1; i < to; i++) {
            const d = segmentDistance(points[i], points[from], points[to]);
            if (d > max) {
                max = d;
                at = i;
            }
        }
        if (at >= 0 && max > tolerance) {
            keep[at] = 1;
            stack.push([from, at], [at, to]);
        }
    }
    return points.filter((_, i) => keep[i]);
}

function simplifyLoop(points, tolerance = 0) {
    const clean = cleanLoop(points);
    if (!tolerance || clean.length <= 4) return clean;
    const mid = clean.length >> 1;
    const reduced = [
        ...simplifyOpen(clean.slice(0, mid + 1), tolerance).slice(0, -1),
        ...simplifyOpen([...clean.slice(mid), clean[0]], tolerance).slice(0, -1)
    ];
    if (reduced.length < 3 || Math.sign(signedArea(reduced)) !== Math.sign(signedArea(clean))) return clean;
    return reduced;
}

/**
 * 软体网格用的轮廓：先按容差化简，再把挨得比 minEdge 还近的点并掉。逐像素描出来的轮廓
 * 每个台阶都是一个顶点，直接剖分会得到上千个节点。化简坏了（面积没了、自相交）就退回原轮廓。
 */
export function simplifyContour(loop, tolerance, minEdge = 0) {
    try {
        let out = simplifyLoop(loop, tolerance);
        if (minEdge > 0 && out.length > 3) {
            const kept = [out[0]];
            for (const p of out.slice(1)) {
                const last = kept[kept.length - 1];
                if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= minEdge) kept.push(p);
            }
            if (kept.length >= 3 && Math.abs(signedArea(kept)) > Math.abs(signedArea(out)) * 0.5) out = kept;
        }
        return out;
    } catch {
        return loop;
    }
}

export const convexHull = points => {
    const sorted = [...new Map(points.map(p => [p[0] + ',' + p[1], p])).values()].sort(
        (a, b) => a[0] - b[0] || a[1] - b[1]
    );
    if (sorted.length < 3) return sorted;
    const side = values => {
        const out = [];
        for (const p of values) {
            while (out.length >= 2 && cross(out.at(-2), out.at(-1), p) <= 1e-9) out.pop();
            out.push(p);
        }
        return out;
    };
    return [...side(sorted).slice(0, -1), ...side(sorted.slice().reverse()).slice(0, -1)];
};

const intersects = (a, b, c, d) => {
    const ab1 = cross(a, b, c),
        ab2 = cross(a, b, d),
        cd1 = cross(c, d, a),
        cd2 = cross(c, d, b);
    return ab1 * ab2 < -1e-12 && cd1 * cd2 < -1e-12;
};

// 扫描线式的自相交检查：按 x 排序边，只比较 x 区间重叠的边
function assertSimple(loops) {
    const edges = [];
    loops.forEach((loop, l) => {
        for (let i = 0; i < loop.length; i++) {
            const a = loop[i],
                b = loop[(i + 1) % loop.length];
            edges.push({l, i, a, b, n: loop.length, min: Math.min(a[0], b[0]), max: Math.max(a[0], b[0])});
        }
    });
    edges.sort((p, q) => p.min - q.min);
    const active = [];
    for (const e of edges) {
        for (let k = active.length - 1; k >= 0; k--) if (active[k].max < e.min) active.splice(k, 1);
        for (const o of active) {
            if (o.l === e.l) {
                const d = Math.abs(o.i - e.i);
                if (d <= 1 || d === e.n - 1) continue; // 相邻边共用端点
            }
            if (intersects(o.a, o.b, e.a, e.b)) throw Error('碰撞轮廓不能自相交');
        }
        active.push(e);
    }
}

/** 轮廓（外圈 + 孔）→ 三角形，返回顶点表和三角形下标。 */
function triangulate(outer, holes) {
    const loops = [cleanLoop(outer), ...holes.map(cleanLoop)],
        count = loops.reduce((n, p) => n + p.length, 0);
    if (count > LIMITS.vertices) throw Error('碰撞轮廓顶点超过预算，请简化轮廓');
    assertSimple(loops);
    for (const hole of loops.slice(1)) if (!inPolygon(hole[0], loops[0])) throw Error('孔洞必须位于外轮廓内');
    const flat = loops.flat(),
        data = flat.flat(),
        offsets = [];
    let offset = loops[0].length;
    for (const hole of loops.slice(1)) {
        offsets.push(offset);
        offset += hole.length;
    }
    const indices = earcut(data, offsets),
        triangles = [];
    let covered = 0;
    for (let i = 0; i < indices.length; i += 3) {
        const t = [indices[i], indices[i + 1], indices[i + 2]],
            area = signedArea(t.map(k => flat[k]));
        if (Math.abs(area) <= 1e-9) continue;
        if (area < 0) t.reverse(); // 统一成逆时针，合并时才能按边的方向配对
        triangles.push(t);
        covered += Math.abs(area);
    }
    const expected = Math.abs(signedArea(loops[0])) - loops.slice(1).reduce((n, p) => n + Math.abs(signedArea(p)), 0);
    if (expected <= 0 || Math.abs(covered - expected) > Math.max(1e-5, expected * 1e-7))
        throw Error('碰撞轮廓分解失败，未改变已有形状');
    return {points: flat, triangles, loops};
}

export function triangulatePolygon(outer, holes = []) {
    const {points, triangles} = triangulate(outer, holes);
    return triangles.map(t => t.map(k => points[k]));
}

/*
 * Hertel–Mehlhorn：从三角剖分出发，逐条去掉「去掉后两边拼起来仍是凸的」对角线。
 * 结果最多是最优凸分解块数的 4 倍，实际通常只多一两块。先去长对角线，块更匀称。
 */
function mergeConvex(points, triangles) {
    const polygons = triangles.map(t => t.slice()),
        alive = polygons.map(() => true),
        owner = new Map(); // 有向边 "a>b" → 它所在的多边形
    const key = (a, b) => a + '>' + b;
    polygons.forEach((poly, id) => {
        for (let i = 0; i < 3; i++) owner.set(key(poly[i], poly[(i + 1) % 3]), id);
    });
    // 允许拼接处共线：共线点在 weldConvex 的凸包里会被去掉
    const convexAt = (prev, at, next) => cross(points[prev], points[at], points[next]) > -1e-9;
    for (let pass = 0, merged = true; merged && pass < 4; pass++) {
        merged = false;
        const diagonals = [];
        for (const [k, id] of owner) {
            const [a, b] = k.split('>').map(Number);
            if (a < b && owner.has(key(b, a)) && owner.get(key(b, a)) !== id)
                diagonals.push({a, b, length: Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1])});
        }
        diagonals.sort((p, q) => q.length - p.length);
        for (const {a, b} of diagonals) {
            const p = owner.get(key(a, b)),
                q = owner.get(key(b, a));
            if (p === undefined || q === undefined || p === q || !alive[p] || !alive[q]) continue;
            const P = polygons[p],
                Q = polygons[q];
            if (P.length + Q.length - 2 > MAX_POLYGON_VERTICES) continue;
            // P 里是 a→b，Q 里是 b→a。拼成：P 从 b 走到 a，接 Q 从 a 走到 b（去掉重复端点）
            const ia = P.indexOf(a),
                jb = Q.indexOf(b),
                joined = [];
            for (let k = 0; k < P.length; k++) joined.push(P[(ia + 1 + k) % P.length]); // b … a
            for (let k = 1; k < Q.length - 1; k++) joined.push(Q[(jb + 1 + k) % Q.length]);
            const n = joined.length,
                at = v => joined.indexOf(v),
                ok = [a, b].every(v => {
                    const i = at(v);
                    return convexAt(joined[(i + n - 1) % n], v, joined[(i + 1) % n]);
                });
            if (!ok) continue;
            polygons[p] = joined;
            alive[q] = false;
            for (let i = 0; i < n; i++) owner.set(key(joined[i], joined[(i + 1) % n]), p);
            owner.delete(key(a, b));
            owner.delete(key(b, a));
            merged = true;
        }
    }
    return polygons.filter((_, i) => alive[i]).map(poly => poly.map(k => points[k]));
}

/** 凸块能不能原样交给 planck：焊掉过近的顶点，面积太小就丢掉。 */
function weldConvex(vertices) {
    const hull = convexHull(vertices);
    const out = [];
    for (const p of hull) {
        const last = out[out.length - 1];
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= WELD) out.push(p);
    }
    while (out.length > 1 && Math.hypot(out[0][0] - out.at(-1)[0], out[0][1] - out.at(-1)[1]) < WELD) out.pop();
    if (out.length < 3 || Math.abs(signedArea(out)) < MIN_AREA) return null;
    // 焊完仍可能超过上限（凸包拼出来的），按面积贡献最小的点逐个去掉
    while (out.length > MAX_POLYGON_VERTICES) {
        let best = 0,
            loss = Infinity;
        for (let i = 0; i < out.length; i++) {
            const d = Math.abs(cross(out[(i + out.length - 1) % out.length], out[i], out[(i + 1) % out.length]));
            if (d < loss) {
                loss = d;
                best = i;
            }
        }
        out.splice(best, 1);
    }
    return out;
}

/**
 * 一圈轮廓 → 凸块。缩得太小、顶点挤在一起时不报错：焊不出来的块丢掉，全丢光了就退成
 * 整体凸包，凸包也太小就退成一个等面积的圆 —— 小角色总能有个碰撞体。
 */
function decomposePolygon(outer, holes = []) {
    let pieces = [];
    try {
        const {points, triangles} = triangulate(outer, holes);
        pieces = mergeConvex(points, triangles)
            .map(weldConvex)
            .filter(Boolean)
            .map(vertices => ({kind: 'polygon', vertices}));
    } catch (error) {
        // 缩小后共线、重合导致剖分失败时同样走下面的兜底；轮廓本身不合法（自相交、孔在外面）照常报错
        if (!/有效面积|分解失败/.test(error.message)) throw error;
    }
    if (pieces.length > LIMITS.fixtures) pieces = [];
    if (pieces.length) return pieces;
    const all = [outer, ...holes].flat(),
        hull = weldConvex(all);
    if (hull) return [{kind: 'polygon', vertices: hull}];
    const area = Math.abs(signedArea(convexHull(all))),
        cx = all.reduce((s, p) => s + p[0], 0) / all.length,
        cy = all.reduce((s, p) => s + p[1], 0) / all.length;
    return [{kind: 'circle', center: [cx, cy], radius: Math.max(WELD, Math.sqrt(area / Math.PI))}];
}

// Exact pixel boundaries, including holes and disconnected islands. At a
// diagonal corner, turn right to keep touching islands as separate contours.
export function alphaContours({data, width, height}, threshold = 0.1, precision = 0) {
    const limit = threshold * 255,
        W = width + 1;
    // 每个像素一个字节，省掉闭包里的越界判断
    const solid = new Uint8Array((width + 2) * (height + 2)),
        S = width + 2;
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > limit) solid[(y + 1) * S + x + 1] = 1;
    const at = (x, y) => solid[(y + 1) * S + x + 1];
    // 边按起点存：每个格点最多 2 条出边（对角接触时）
    const ex = [],
        ey = [],
        edir = [],
        used = [],
        head = new Map(),
        next = [];
    const add = (x, y, dir) => {
        const id = ex.length,
            k = y * W + x;
        ex.push(x);
        ey.push(y);
        edir.push(dir);
        used.push(0);
        next.push(head.has(k) ? head.get(k) : -1);
        head.set(k, id);
    };
    const DX = [1, 0, -1, 0],
        DY = [0, 1, 0, -1];
    for (let y = 0; y < height; y++)
        for (let x = 0; x < width; x++)
            if (at(x, y)) {
                if (!at(x, y - 1)) add(x, y, 0);
                if (!at(x + 1, y)) add(x + 1, y, 1);
                if (!at(x, y + 1)) add(x + 1, y + 1, 2);
                if (!at(x - 1, y)) add(x, y + 1, 3);
            }
    const priority = [1, 0, 3, 2],
        rank = [0, 0, 0, 0];
    priority.forEach((turn, i) => (rank[turn] = i));
    const loops = [];
    for (let first = 0; first < ex.length; first++) {
        if (used[first]) continue;
        let e = first;
        const points = [];
        while (e >= 0 && !used[e]) {
            used[e] = 1;
            points.push([ex[e], ey[e]]);
            const tx = ex[e] + DX[edir[e]],
                ty = ey[e] + DY[edir[e]];
            if (tx === ex[first] && ty === ey[first]) break;
            let best = -1,
                bestRank = 9;
            for (let o = head.has(ty * W + tx) ? head.get(ty * W + tx) : -1; o >= 0; o = next[o]) {
                if (used[o]) continue;
                const r = rank[(edir[o] - edir[e] + 4) % 4];
                if (r < bestRank) {
                    bestRank = r;
                    best = o;
                }
            }
            e = best;
        }
        if (e < 0) throw Error('造型轮廓没有闭合');
        if (points.length >= 3) loops.push(simplifyLoop(points, precision));
    }
    const groups = loops.filter(l => signedArea(l) > 0).map(outer => ({outer, holes: [], area: signedArea(outer)}));
    // 孔归给包住它的最小外圈；返回顺序保持描边顺序（软体网格按它编号）
    const bySize = groups.slice().sort((a, b) => a.area - b.area);
    for (const hole of loops.filter(l => signedArea(l) < 0)) {
        const parent = bySize.find(g => inPolygon(hole[0], g.outer));
        if (!parent) throw Error('无法匹配造型孔洞');
        parent.holes.push(hole);
    }
    return groups.map(({outer, holes}) => ({outer, holes}));
}

const circleLoop = (rx, ry, n = 24) =>
    Array.from({length: n}, (_, i) => [Math.cos((i / n) * Math.PI * 2) * rx, Math.sin((i / n) * Math.PI * 2) * ry]);

/** 一个形状 → 碰撞块列表（舞台单位，已含形状自身的偏移、角度和物体缩放）。 */
export function shapePieces(shape, body, contours) {
    const sx = body.scaleX,
        sy = body.scaleY,
        a = radians(shape.direction),
        cs = Math.cos(a),
        sn = Math.sin(a);
    if (Math.abs(sx) < 1e-6 || Math.abs(sy) < 1e-6) throw Error('物理碰撞外形不能缩放为零');
    const transform = ([x, y]) => [(shape.x + x * cs - y * sn) * sx, (shape.y + x * sn + y * cs) * sy];
    const uniform = Math.abs(Math.abs(sx) - Math.abs(sy)) < 1e-9;
    const polygon = (outer, holes = []) =>
        decomposePolygon(
            outer.map(transform),
            holes.map(loop => loop.map(transform))
        );
    if (shape.type === 'circle' && uniform)
        return [{kind: 'circle', center: transform([0, 0]), radius: Math.max(WELD, shape.radius * Math.abs(sx))}];
    if (shape.type === 'circle') return polygon(circleLoop(shape.radius, shape.radius));
    if (shape.type === 'edge') {
        if (shape.vertices.length !== 2) throw Error('线段需要两个端点');
        return [{kind: 'edge', vertices: shape.vertices.map(transform)}];
    }
    if (shape.type === 'rectangle') {
        const w = shape.width / 2,
            h = shape.height / 2;
        return polygon([
            [-w, -h],
            [w, -h],
            [w, h],
            [-w, h]
        ]);
    }
    if (shape.type === 'capsule') {
        const radius = Math.min(shape.width, shape.height) / 2,
            length = Math.max(0, Math.max(shape.width, shape.height) / 2 - radius),
            along = shape.width > shape.height ? ([x, y]) => [y, x] : p => p;
        // 等比缩放时用真的圆头：两个圆 + 中间一块方，滚起来是圆的
        if (uniform) {
            const ends = [along([0, length]), along([0, -length])].map(p => ({
                kind: 'circle',
                center: transform(p),
                radius: Math.max(WELD, radius * Math.abs(sx))
            }));
            if (length * Math.abs(sx) < WELD) return [ends[0]];
            // 中间这块比两头的圆窄一点：方块的角要是和圆的最低点齐平，滑过接缝时角会被卡住
            const inset = radius * 0.9;
            const body = decomposePolygon(
                [
                    [-inset, -length],
                    [inset, -length],
                    [inset, length],
                    [-inset, length]
                ].map(p => transform(along(p)))
            );
            return [...body, ...ends];
        }
        const points = [];
        for (let i = 0; i <= 12; i++) {
            const angle = (i / 12) * Math.PI;
            points.push([Math.cos(angle) * radius, length + Math.sin(angle) * radius]);
        }
        for (let i = 0; i <= 12; i++) {
            const angle = Math.PI + (i / 12) * Math.PI;
            points.push([Math.cos(angle) * radius, -length + Math.sin(angle) * radius]);
        }
        return polygon(points.map(along));
    }
    if (shape.type === 'costume') {
        if (!contours) throw Error('造型轮廓尚未准备好');
        return contours.flatMap(({outer, holes}) => polygon(outer, holes));
    }
    return polygon(shape.vertices, shape.holes);
}

const toMeters = p => Vec2(p[0] / UNIT_SCALE, p[1] / UNIT_SCALE);

export const planckShape = piece => {
    if (piece.kind === 'circle') return CircleShape(toMeters(piece.center), piece.radius / UNIT_SCALE);
    if (piece.kind === 'edge') return EdgeShape(...piece.vertices.map(toMeters));
    if (piece.kind === 'chain') return ChainShape(piece.vertices.map(toMeters), true);
    return PolygonShape(piece.vertices.map(toMeters));
};

/**
 * 轮廓 → 链形状用的顶点圈。
 * - 相邻顶点不能比 linearSlop 还近，否则 planck 断言失败；
 * - 几乎共线的顶点去掉：链在每个折角都会按折角的法线挡一下，零点几像素的锯齿也会让
 *   滑过去的物体跳；
 * - 方向统一：外圈逆时针、孔顺时针（实心一侧在边的左手边），链只从外侧挡得平滑。
 * 焊不出三个点的圈（缩得太小）返回 null。
 */
export function chainLoop(loop, hole = false) {
    let out = [];
    for (const p of loop) {
        const last = out[out.length - 1];
        if (!last || Math.hypot(p[0] - last[0], p[1] - last[1]) >= WELD * 2) out.push(p);
    }
    while (out.length > 1 && Math.hypot(out[0][0] - out.at(-1)[0], out[0][1] - out.at(-1)[1]) < WELD * 2) out.pop();
    for (let changed = true; changed && out.length > 3;) {
        changed = false;
        for (let i = 0; i < out.length && out.length > 3;) {
            const a = out[(i + out.length - 1) % out.length],
                b = out[(i + 1) % out.length];
            if (segmentDistance(out[i], a, b) < 0.05) {
                out.splice(i, 1);
                changed = true;
            } else i++;
        }
    }
    if (out.length < 3 || Math.abs(signedArea(out)) < MIN_AREA) return null;
    if (signedArea(out) > 0 === hole) out = out.reverse();
    return out;
}

/**
 * 一组凸块求并集 → 外轮廓（外圈 + 孔）。拼在一起的方块、分解出来的三角形在这里合回
 * 一整圈，接缝消失。只有多边形参与；圆、线段保持原生形状。失败返回 null。
 */
export function outlineOf(pieces) {
    const polygons = pieces.filter(p => p.kind === 'polygon').map(p => [[...p.vertices, p.vertices[0]]]);
    if (polygons.length < 2) return null;
    try {
        const loops = [];
        for (const [outer, ...holes] of polygonClipping.union(...polygons)) {
            const o = chainLoop(outer.slice(0, -1), false);
            if (!o) continue;
            loops.push(o);
            for (const hole of holes) {
                const h = chainLoop(hole.slice(0, -1), true);
                if (h) loops.push(h);
            }
        }
        return loops.length ? loops : null;
    } catch {
        return null;
    }
}
