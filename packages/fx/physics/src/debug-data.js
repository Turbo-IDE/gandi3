import {UNIT_SCALE} from './config.js';
export const DEBUG_LIMITS = {markers: 2048, visits: 8192};
export const bodyDebugState = body =>
    !body.isActive()
        ? 'inactive'
        : body.getType() === 'static'
          ? 'static'
          : body.getType() === 'kinematic'
            ? 'kinematic'
            : body.isAwake()
              ? 'awake'
              : 'sleeping';
export const DEBUG_COLORS = {
    awake: '#ffbd73',
    sleeping: '#79adff',
    inactive: '#858994',
    static: '#aeb3bf',
    kinematic: '#cba0ff',
    rigid: '#ffe18a',
    point: '#6de0c5',
    soft: '#f493c5'
};
export const DEBUG_TYPES = [
    ['shapes', '碰撞形状'],
    ['contacts', '接触法线'],
    ['velocity', '速度'],
    ['centers', '质量中心'],
    ['joints', '关节'],
    ['mesh', '软体网格'],
    ['neighbors', '液体邻域'],
    ['sleep', '睡眠状态']
];
export const debugDefaults = () => Object.fromEntries(DEBUG_TYPES.map(([key]) => [key, false]));
function* fixtureRecords(world) {
    yield* world.bodies.values();
    if (world.boundaryBody) {
        const fixtures = [];
        for (let f = world.boundaryBody.getFixtureList(); f; f = f.getNext()) fixtures.push(f);
        yield {native: world.boundaryBody, fixtures};
    }
}

// Read only, bounded traversal of the solver's existing contact stores.
// No stepping, contact synchronization or GPU readback. Optional liquid
// neighborhoods use a separate bounded index rather than the solver grid.
export function collectPhysicsDebug(world, options, limits = DEBUG_LIMITS) {
    const result = {
        centers: [],
        contacts: [],
        paths: [],
        velocities: [],
        neighborhoods: [],
        visits: 0,
        markers: 0,
        limited: false,
        world: world.id,
        time: world.time
    };
    const visit = () => {
        if (result.visits >= limits.visits) {
            result.limited = true;
            return false;
        }
        result.visits++;
        return true;
    };
    const add = (list, item) => {
        if (result.markers >= limits.markers) {
            result.limited = true;
            return false;
        }
        list.push(item);
        result.markers++;
        return true;
    };
    const contact = (x, y, nx, ny, kind) =>
        Number.isFinite(x + y + nx + ny) && Math.hypot(nx, ny) > 1e-8
            ? add(result.contacts, {x, y, nx, ny, kind})
            : true;
    if (options.shapes)
        for (const record of fixtureRecords(world))
            for (const fixture of record.fixtures) {
                if (!visit()) return result;
                const body = record.native,
                    shape = fixture.getShape(),
                    type = shape.getType(),
                    transform = v => {
                        const p = body.getWorldPoint(v);
                        return [p.x * UNIT_SCALE, p.y * UNIT_SCALE];
                    };
                let points;
                if (type === 'circle') {
                    const p = shape.getCenter(),
                        r = shape.getRadius();
                    points = Array.from({length: 32}, (_, i) =>
                        transform({
                            x: p.x + r * Math.cos((i * Math.PI) / 16),
                            y: p.y + r * Math.sin((i * Math.PI) / 16)
                        })
                    );
                } else if (type === 'polygon') {
                    // 合并了外轮廓的地形只画外轮廓（刚体真正撞的那一圈），里面的体积块不画
                    if (fixture.getUserData()?.volume) continue;
                    points = shape.m_vertices.map(transform);
                } else if (type === 'edge') points = [shape.m_vertex1, shape.m_vertex2].map(transform);
                else if (type === 'chain') points = shape.m_vertices.map(transform);
                else continue;
                if (!add(result.paths, {points, closed: type !== 'edge', kind: 'rigid', sensor: fixture.isSensor()}))
                    return result;
            }
    if (options.centers || options.sleep || options.velocity)
        for (const record of world.bodies.values()) {
            if (!visit()) return result;
            const body = record.native,
                p = body.getWorldCenter();
            if (
                (options.centers || options.sleep) &&
                !add(result.centers, {
                    id: record.id,
                    x: p.x * UNIT_SCALE,
                    y: p.y * UNIT_SCALE,
                    state: bodyDebugState(body)
                })
            )
                return result;
            if (options.velocity && body.isActive()) {
                const v = body.getLinearVelocity();
                if (
                    !add(result.velocities, {
                        x: p.x * UNIT_SCALE,
                        y: p.y * UNIT_SCALE,
                        vx: v.x * UNIT_SCALE,
                        vy: v.y * UNIT_SCALE,
                        kind: 'rigid'
                    })
                )
                    return result;
            }
        }
    const system = world._points,
        pp = system?.pool;
    if (options.velocity && pp)
        for (let n = 0; n < pp.count; n++) {
            if (!visit()) return result;
            const i = pp.alive[n];
            if (
                system.active(i) &&
                !add(result.velocities, {
                    x: pp.x[i],
                    y: pp.y[i],
                    vx: pp.vx[i],
                    vy: pp.vy[i],
                    kind: system.byIndex.get(pp.group[i]).structure ? 'soft' : 'point'
                })
            )
                return result;
        }
    if (options.joints)
        for (const joint of world.joints.values()) {
            if (!visit()) return result;
            const a = joint.native.getAnchorA(),
                b = joint.native.getAnchorB();
            if (
                !add(result.paths, {
                    points: [
                        [a.x * UNIT_SCALE, a.y * UNIT_SCALE],
                        [b.x * UNIT_SCALE, b.y * UNIT_SCALE]
                    ],
                    kind: 'joint'
                })
            )
                return result;
        }
    if (options.mesh && pp)
        for (const soft of world._softBodies?.entries.values() || []) {
            if (!soft.config.enabled || soft.suspended) continue;
            for (const edge of soft.edges) {
                if (!visit()) return result;
                const a = soft.indices[edge.a],
                    b = soft.indices[edge.b];
                if (
                    !add(result.paths, {
                        points: [
                            [pp.x[a], pp.y[a]],
                            [pp.x[b], pp.y[b]]
                        ],
                        kind: 'soft'
                    })
                )
                    return result;
            }
        }
    if (options.neighbors && pp) {
        // Own, bounded read-only index. Do not rebuild or query the solver's
        // mutable grid, which would alter its diagnostics and search state.
        const grids = new Map();
        for (let n = 0; n < pp.count; n++) {
            if (!visit()) return result;
            const i = pp.alive[n],
                g = system.byIndex.get(pp.group[i]);
            if (!system.active(i) || g.config.mode !== 'fluid') continue;
            let grid = grids.get(g.index);
            if (!grid) grids.set(g.index, (grid = {h: g.h, points: [], cells: new Map()}));
            grid.points.push(i);
            const key = Math.floor(pp.x[i] / g.h) + ',' + Math.floor(pp.y[i] / g.h);
            let list = grid.cells.get(key);
            if (!list) grid.cells.set(key, (list = []));
            list.push(i);
        }
        for (const grid of grids.values())
            for (const i of grid.points) {
                if (!add(result.neighborhoods, {x: pp.x[i], y: pp.y[i], radius: grid.h, point: pp.handle(i)}))
                    return result;
                const x = Math.floor(pp.x[i] / grid.h),
                    y = Math.floor(pp.y[i] / grid.h);
                for (let yy = y - 1; yy <= y + 1; yy++)
                    for (let xx = x - 1; xx <= x + 1; xx++) {
                        if (!visit()) return result;
                        for (const j of grid.cells.get(xx + ',' + yy) || []) {
                            if (!visit()) return result;
                            if (j <= i || Math.hypot(pp.x[j] - pp.x[i], pp.y[j] - pp.y[i]) >= grid.h) continue;
                            if (
                                !add(result.paths, {
                                    points: [
                                        [pp.x[i], pp.y[i]],
                                        [pp.x[j], pp.y[j]]
                                    ],
                                    kind: 'neighbor',
                                    pair: [pp.handle(i), pp.handle(j)]
                                })
                            )
                                return result;
                        }
                    }
            }
    }
    if (!options.contacts) return result;
    for (let c = world.engine.getContactList(); c; c = c.getNext()) {
        if (!visit()) return result;
        if (!c.isTouching() || !c.isEnabled() || c.getFixtureA().isSensor() || c.getFixtureB().isSensor()) continue;
        const count = c.getManifold().pointCount;
        if (!count) continue;
        const m = c.getWorldManifold(null);
        for (let i = 0; i < count; i++) {
            // A manual teleport can precede broad-phase refresh. Do not draw
            // the old contact across newly separated bodies.
            if (m.separations?.[i] > 0.01) continue;
            if (!contact(m.points[i].x * UNIT_SCALE, m.points[i].y * UNIT_SCALE, m.normal.x, m.normal.y, 'rigid'))
                return result;
        }
    }
    const points = world._points,
        pool = points?.pool;
    for (const row of points?.contactTracker.previous.values() || []) {
        if (!visit()) return result;
        const h = row.hit,
            i = pool.index(row.point);
        if (i < 0 || !points.active(i) || h.sensor || h.kind === 'soft') continue;
        if (h.kind === 'point' && pool.index(h.otherPoint) < 0) continue;
        if (h.kind === 'body' && !world.bodies.has(h.body) && h.body !== '@boundary') continue;
        if (h.kind === 'point' && row.point > h.otherPoint) continue; // symmetric per-particle reports
        if (!contact(h.x, h.y, h.normalX, h.normalY, 'point')) return result;
    }
    for (const h of world._softBodies?.contacts.items || []) {
        if (!visit()) return result;
        if (
            h.sensor ||
            world._softBodies.entries.get(h.soft.id) !== h.soft ||
            !h.soft.config.enabled ||
            h.soft.suspended
        )
            continue;
        let x = 0,
            y = 0;
        if (h.body) {
            if (!h.body.isActive()) continue;
            const q = h.body.getWorldPoint(h.local);
            x = q.x * UNIT_SCALE;
            y = q.y * UNIT_SCALE;
        } else {
            const ids = h.b || h.a,
                weights = h.bw || h.aw;
            if (!ids?.length) continue;
            let alive = true;
            for (let k = 0; k < ids.length; k++) {
                const i = ids[k];
                if (pool.slot[i] < 0) {
                    alive = false;
                    break;
                }
                x += pool.x[i] * weights[k];
                y += pool.y[i] * weights[k];
            }
            if (!alive) continue;
        }
        if (!contact(x, y, h.nx, h.ny, 'soft')) return result;
    }
    return result;
}

export function drawPhysicsDebug(ctx, data, options, screen, ratio = 1) {
    const colors = {...DEBUG_COLORS, joint: '#ba9bff', neighbor: '#59bfff'};
    const path = (points, closed) => {
        ctx.beginPath();
        points.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](...screen(...p)));
        if (closed) ctx.closePath();
        ctx.stroke();
    };
    const arrow = (x, y, dx, dy, length) => {
        if (length < 1e-8) return;
        const endX = x + dx * length,
            endY = y + dy * length;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(endX, endY);
        ctx.lineTo(endX - dx * 6 * ratio - dy * 3 * ratio, endY - dy * 6 * ratio + dx * 3 * ratio);
        ctx.moveTo(endX, endY);
        ctx.lineTo(endX - dx * 6 * ratio + dy * 3 * ratio, endY - dy * 6 * ratio - dx * 3 * ratio);
        ctx.stroke();
    };
    ctx.save();
    try {
        ctx.setLineDash([]);
        ctx.lineWidth = 1.5 * ratio;
        ctx.font = `${11 * ratio}px sans-serif`;
        for (const n of data.neighborhoods || []) {
            ctx.strokeStyle = '#59bfff';
            ctx.globalAlpha = 0.2;
            path(
                Array.from({length: 32}, (_, i) => [
                    n.x + n.radius * Math.cos((i * Math.PI) / 16),
                    n.y + n.radius * Math.sin((i * Math.PI) / 16)
                ]),
                true
            );
        }
        for (const p of data.paths || []) {
            ctx.strokeStyle = colors[p.kind];
            ctx.globalAlpha = p.kind === 'neighbor' ? 0.4 : 1;
            ctx.setLineDash(p.sensor ? [4 * ratio, 4 * ratio] : []);
            path(p.points, p.closed);
        }
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
        for (const b of data.centers) {
            const [x, y] = screen(b.x, b.y);
            ctx.strokeStyle = ctx.fillStyle = options.sleep ? DEBUG_COLORS[b.state] : '#f8f8ff';
            if (options.centers) {
                ctx.beginPath();
                ctx.arc(x, y, 5 * ratio, 0, Math.PI * 2);
                ctx.moveTo(x - 8 * ratio, y);
                ctx.lineTo(x + 8 * ratio, y);
                ctx.moveTo(x, y - 8 * ratio);
                ctx.lineTo(x, y + 8 * ratio);
                ctx.stroke();
            }
            if (options.sleep) {
                ctx.beginPath();
                ctx.arc(x, y, 2.5 * ratio, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillText(
                    {sleeping: '休眠', inactive: '停用', static: '固定', kinematic: '驱动', awake: '活动'}[b.state],
                    x + 10 * ratio,
                    y - 9 * ratio
                );
            }
        }
        for (const p of data.contacts) {
            const [x, y] = screen(p.x, p.y),
                q = screen(p.x + p.nx, p.y + p.ny),
                length = Math.hypot(q[0] - x, q[1] - y);
            if (length < 1e-8) continue;
            ctx.strokeStyle = ctx.fillStyle = colors[p.kind];
            ctx.beginPath();
            ctx.arc(x, y, 2 * ratio, 0, Math.PI * 2);
            ctx.fill();
            arrow(x, y, (q[0] - x) / length, (q[1] - y) / length, 22 * ratio);
        }
        for (const v of data.velocities || []) {
            const [x, y] = screen(v.x, v.y),
                q = screen(v.x + v.vx * 0.2, v.y + v.vy * 0.2),
                length = Math.hypot(q[0] - x, q[1] - y);
            if (length < 1e-8) continue;
            ctx.strokeStyle = colors[v.kind];
            arrow(x, y, (q[0] - x) / length, (q[1] - y) / length, Math.min(length, 120 * ratio));
        }
        if (data.limited) {
            ctx.fillStyle = '#ffd186';
            ctx.fillText('物理调试已达显示预算，请缩小调试范围或关闭部分标记', 12 * ratio, 22 * ratio);
        }
    } finally {
        ctx.restore();
    }
}
