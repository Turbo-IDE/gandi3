import {UNIT_SCALE} from './config.js';
import {
    softContactTopology,
    triangleContains,
    closestSegment,
    sweepPointEdge,
    segmentPair
} from './soft-contact-geometry.js';
import {sweepPointEdgeRadius} from './swept-radius.js';
import {pointInverseMass} from './point-pool.js';
import {inverseBodyInertia} from './soft-constraints.js';
import {fixtureDistance, pushBody} from './point-collision.js';

const pointBounds = (p, i) => ({
    left: Math.min(p.x[i], p.px[i]) - p.radius[i],
    right: Math.max(p.x[i], p.px[i]) + p.radius[i],
    bottom: Math.min(p.y[i], p.py[i]) - p.radius[i],
    top: Math.max(p.y[i], p.py[i]) + p.radius[i]
});
const weighted = (p, ids, weights, x, y) =>
    ids.reduce((v, i, k) => ({x: v.x + p[x][i] * weights[k], y: v.y + p[y][i] * weights[k]}), {x: 0, y: 0});
const radiusAt = (p, a, b, t) => p.radius[a] * (1 - t) + p.radius[b] * t;
// Solid faces expel an interior birth; their boundary must not turn an escape
// into an inward-facing collision. Ropes and self contacts remain two-sided.
const outwardSweep = (p, indices, edge, hit) => {
    if (!hit || !(edge.interiorNode >= 0)) return true;
    const [a, b] = edge.nodes.map(n => indices[n]),
        k = indices[edge.interiorNode],
        at = i => ({x: p.px[i] + (p.x[i] - p.px[i]) * hit.time, y: p.py[i] + (p.y[i] - p.py[i]) * hit.time}),
        aa = at(a),
        bb = at(b),
        kk = at(k),
        ex = bb.x - aa.x,
        ey = bb.y - aa.y,
        side = ex * (kk.y - aa.y) - ey * (kk.x - aa.x);
    return Math.abs(side) < 1e-12 || (hit.nx * ey - hit.ny * ex) * (side > 0 ? 1 : -1) >= -1e-10;
};
const bodyPoint = (body, local) => {
    const v = body.getWorldPoint(local);
    return {x: v.x * UNIT_SCALE, y: v.y * UNIT_SCALE};
};
const oldPoint = (body, point, start) => {
    if (!start) return point;
    const local = body.getLocalPoint({
            x: point.x / UNIT_SCALE,
            y: point.y / UNIT_SCALE
        }),
        c = Math.cos(start.angle),
        s = Math.sin(start.angle);
    return {
        x: (start.x + local.x * c - local.y * s) * UNIT_SCALE,
        y: (start.y + local.x * s + local.y * c) * UNIT_SCALE
    };
};

// 只在内存里用的接触键（不序列化）：拼字符串，比 JSON.stringify 一个数组便宜得多
const contactKey = (...parts) => parts.join('|');

export class SoftContacts {
    constructor(system) {
        this.system = system;
        this.points = system.points;
        this.world = system.world;
        this.items = [];
        this.keys = new Map();
        this.untanglePoints = new Set();
        this.bodyStarts = new Map();
        this.maximum = 80000;
        this.visits = 0;
        this.maxVisits = 2000000;
        this.stats = {contacts: 0, candidates: 0};
        this.fixtureCache = new WeakMap();
        this.sweepVisit = () => this.visit();
    }
    captureBodies() {
        this.bodyStarts.clear();
        if (!this.system.entries.size) return;
        for (const {native: b} of this.world.bodies.values()) {
            const q = b.getPosition(),
                v = b.getLinearVelocity(),
                c = b.getWorldCenter();
            this.bodyStarts.set(b, {
                x: q.x,
                y: q.y,
                angle: b.getAngle(),
                vx: v.x * UNIT_SCALE,
                vy: v.y * UNIT_SCALE,
                w: b.getAngularVelocity(),
                cx: c.x * UNIT_SCALE,
                cy: c.y * UNIT_SCALE
            });
        }
    }
    begin() {
        this.items.length = 0;
        this.keys.clear();
        this.untanglePoints.clear();
        this.stats = {contacts: 0, candidates: 0};
    }
    forget(e) {
        const ids = new Set(e.indices);
        for (const [key, h] of this.keys)
            if (h.soft === e || h.a.some(i => ids.has(i)) || h.b?.some(i => ids.has(i))) this.keys.delete(key);
        this.items = [...this.keys.values()];
        this.stats.contacts = this.items.length;
    }
    // 预算用完时抛出一个带 budget 标记的错误，只用来跳出层层树查询；project() 接住后
    // 保留已经找到的接触照常求解，不会传到世界那一层
    visit() {
        if (++this.visits > this.maxVisits)
            throw Object.assign(Error('软体表面碰撞候选数量超过求解预算'), {budget: true});
    }
    refit(e) {
        if (e.surface?.mesh !== e.mesh) e.surface = softContactTopology(e.mesh);
        e.surface.edgeTree.refit(this.points.pool, e.indices);
        // 面的树只有「点在不在面里」才问，大多数迭代用不到：要用的时候再更新
        e.surface.faceStale = true;
    }
    enabled(e) {
        return e.config.enabled && !e.suspended;
    }
    contains(e, x, y, excludeNode = -1) {
        let inside = false;
        const p = this.points.pool;
        if (e.surface.faceStale) {
            e.surface.faceTree.refit(p, e.indices);
            e.surface.faceStale = false;
        }
        e.surface.faceTree.query({left: x, right: x, bottom: y, top: y}, face => {
            this.visit();
            if (
                excludeNode >= 0 &&
                face.nodes.some(
                    n =>
                        n === excludeNode ||
                        e.adjacent.has(Math.min(n, excludeNode) * e.indices.length + Math.max(n, excludeNode))
                )
            )
                return;
            if (triangleContains(x, y, ...face.nodes.map(n => e.indices[n]), p)) inside = true;
        });
        return inside;
    }
    allowed(a, b) {
        return a.mask & b.category && b.mask & a.category;
    }
    pointEdge(e, edge, i, forceInside = false, oneSided = false) {
        const p = this.points.pool,
            [a, b] = edge.nodes.map(n => e.indices[n]),
            q = closestSegment(p.x[i], p.y[i], p.x[a], p.y[a], p.x[b], p.y[b]);
        // Projection already retains this contact's side and weights until the
        // next substep. Re-solving its polynomial in every iteration cannot
        // update the retained constraint, and only repeats expensive work.
        const retained = !forceInside && this.keys.get(contactKey('p', i, this.points.require(e.group).index, edge.id));
        if (retained)
            return {
                edge,
                t: retained.bw[1],
                nx: retained.nx,
                ny: retained.ny,
                r: retained.radius,
                distance: q.distance,
                time: retained.time ?? 0
            };
        let sweep = forceInside
            ? null
            : sweepPointEdgeRadius(
                  p.px[i],
                  p.py[i],
                  p.x[i],
                  p.y[i],
                  p.px[a],
                  p.py[a],
                  p.px[b],
                  p.py[b],
                  p.x[a],
                  p.y[a],
                  p.x[b],
                  p.y[b],
                  p.radius[i],
                  p.radius[a],
                  p.radius[b],
                  this.sweepVisit
              ) ||
              sweepPointEdge(
                  p.px[i],
                  p.py[i],
                  p.x[i],
                  p.y[i],
                  p.px[a],
                  p.py[a],
                  p.px[b],
                  p.py[b],
                  p.x[a],
                  p.y[a],
                  p.x[b],
                  p.y[b]
              );
        if (oneSided && !outwardSweep(p, e.indices, edge, sweep)) sweep = null;
        const t = sweep ? sweep.t : q.t,
            r = p.radius[i] + radiusAt(p, a, b, t);
        let nx, ny;
        if (sweep) {
            nx = sweep.nx;
            ny = sweep.ny;
        } else {
            if (!forceInside && q.distance > r + 1e-6) return null;
            if (q.distance > 1e-10) {
                nx = (p.x[i] - q.x) / q.distance;
                ny = (p.y[i] - q.y) / q.distance;
                if (forceInside) {
                    nx = -nx;
                    ny = -ny;
                }
            } else if (a === b) {
                const dx = p.px[i] - p.px[a],
                    dy = p.py[i] - p.py[a],
                    length = Math.hypot(dx, dy);
                nx = length > 1e-10 ? dx / length : 1;
                ny = length > 1e-10 ? dy / length : 0;
            } else {
                const dx = p.x[b] - p.x[a],
                    dy = p.y[b] - p.y[a],
                    l = Math.hypot(dx, dy) || 1;
                nx = -dy / l;
                ny = dx / l;
                const side = (p.px[i] - p.px[a]) * nx + (p.py[i] - p.py[a]) * ny;
                if (side < 0) {
                    nx = -nx;
                    ny = -ny;
                }
            }
        }
        return {edge, t, nx, ny, r, distance: q.distance, time: sweep?.time ?? 2};
    }
    add(key, input) {
        const p = this.points.pool;
        let h = this.keys.get(key);
        if (!h) {
            if (this.items.length >= this.maximum)
                throw Object.assign(Error('软体表面接触数量超过求解预算'), {budget: true});
            h = {normalImpulse: 0, tangentImpulse: 0, ...input};
            this.keys.set(key, h);
            this.items.push(h);
            const a = weighted(p, h.a, h.aw, 'startVX', 'startVY');
            let b;
            if (h.body) {
                const start = this.bodyStarts.get(h.body),
                    q = bodyPoint(h.body, h.local);
                if (start) b = {x: start.vx - start.w * (q.y - start.cy), y: start.vy + start.w * (q.x - start.cx)};
                else {
                    const v = h.body.getLinearVelocityFromWorldPoint({
                        x: q.x / UNIT_SCALE,
                        y: q.y / UNIT_SCALE
                    });
                    b = {x: v.x * UNIT_SCALE, y: v.y * UNIT_SCALE};
                }
            } else b = weighted(p, h.b, h.bw, 'startVX', 'startVY');
            const initial = (a.x - b.x) * h.nx + (a.y - b.y) * h.ny;
            h.desired = initial < -h.threshold ? -h.restitution * initial : 0;
        }
        // A contact retains its separating side for the whole substep, including
        // after projection. Otherwise an edge crossing flips the next iteration.
        const a = weighted(p, h.a, h.aw, 'x', 'y'),
            b = h.body ? bodyPoint(h.body, h.local) : weighted(p, h.b, h.bw, 'x', 'y');
        if (h.sensor) return h;
        const penetration = h.radius - (a.x - b.x) * h.nx - (a.y - b.y) * h.ny;
        if (penetration <= 0) return h;
        const m = this.mass(h, b),
            denom = m.points + m.body + m.inertia * m.cross * m.cross;
        if (denom <= 0) return h;
        const lambda = penetration / denom;
        this.movePoints(h.a, h.aw, h.nx * lambda, h.ny * lambda, true);
        if (h.body) {
            if (m.body)
                pushBody(
                    this.points.pushes,
                    h.body,
                    -h.nx * lambda * m.body,
                    -h.ny * lambda * m.body,
                    -m.inertia * m.cross * lambda,
                    false
                );
        } else this.movePoints(h.b, h.bw, -h.nx * lambda, -h.ny * lambda, true);
        return h;
    }
    mass(h, at) {
        const p = this.points.pool;
        let points = 0;
        for (let k = 0; k < h.a.length; k++) points += pointInverseMass(p, h.a[k]) * h.aw[k] ** 2;
        if (!h.body) {
            for (let k = 0; k < h.b.length; k++) points += pointInverseMass(p, h.b[k]) * h.bw[k] ** 2;
            return {points, body: 0, inertia: 0, cross: 0, crossT: 0};
        }
        const c = h.body.getWorldCenter(),
            rx = at.x - c.x * UNIT_SCALE,
            ry = at.y - c.y * UNIT_SCALE,
            dynamic = h.bidirectional && h.body.getType() === 'dynamic';
        return {
            points,
            body: dynamic ? 1 / h.body.getMass() : 0,
            inertia: dynamic ? inverseBodyInertia(h.body) : 0,
            cross: rx * h.ny - ry * h.nx,
            crossT: rx * h.nx + ry * h.ny
        };
    }
    movePoints(ids, weights, x, y, position) {
        const p = this.points.pool;
        for (let k = 0; k < ids.length; k++) {
            const i = ids[k],
                w = pointInverseMass(p, i) * weights[k];
            if (position) {
                const dx = x * w,
                    dy = y * w;
                p.x[i] += dx;
                p.y[i] += dy;
                p.grainDX[i] += dx;
                p.grainDY[i] += dy;
            } else {
                p.vx[i] += x * w;
                p.vy[i] += y * w;
            }
        }
    }
    pointPass(e) {
        const p = this.points.pool,
            group = this.points.require(e.group),
            tree = e.surface.edgeTree;
        if (!tree.root) return;
        const {left, right, bottom, top} = tree.root;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (!this.points.active(i)) continue;
            // 整个表面都够不着的点：既碰不到边也不可能在面里
            const reach = p.radius[i];
            if (
                Math.min(p.x[i], p.px[i]) - reach > right ||
                Math.max(p.x[i], p.px[i]) + reach < left ||
                Math.min(p.y[i], p.py[i]) - reach > top ||
                Math.max(p.y[i], p.py[i]) + reach < bottom
            )
                continue;
            const other = this.points.byIndex.get(p.group[i]),
                own = other.structure === e;
            if (!this.allowed(group, other) || (own && !e.config.selfCollision)) continue;
            // Soft surfaces remain scene obstacles for scene-only particles.
            // Ordinary particle selfCollision controls grain/grain interactions.
            const node = own ? p.ownerIndex[i] : -1,
                eligible = edge =>
                    node < 0 ||
                    edge.nodes.every(
                        n => n !== node && !e.adjacent.has(Math.min(n, node) * e.indices.length + Math.max(n, node))
                    );
            let first = null;
            tree.query(pointBounds(p, i), edge => {
                this.visit();
                if (!eligible(edge) || this.untanglePoints.has(contactKey('p', i, group.index, edge.id))) return;
                const hit = this.pointEdge(e, edge, i, false, !own);
                if (
                    hit &&
                    (!first || hit.time < first.time || (hit.time === first.time && hit.distance < first.distance))
                )
                    first = hit;
            });
            // Filled triangles exclude interior points even when every vertex
            // is far away. Holes have no triangles and remain traversable.
            if (!own && (!first || first.time === 2) && this.contains(e, p.x[i], p.y[i]))
                first = tree.nearest(p.x[i], p.y[i], edge => {
                    this.visit();
                    return this.pointEdge(e, edge, i, true);
                });
            if (!first) continue;
            const {edge, t, nx, ny, r} = first,
                b = edge.nodes.map(n => e.indices[n]);
            this.add(contactKey('p', i, group.index, edge.id), {
                a: [i],
                aw: [1],
                b,
                bw: [1 - t, t],
                nx,
                ny,
                radius: r,
                restitution: Math.max(e.config.restitution, other.config.restitution),
                friction: Math.sqrt(e.config.friction * other.config.friction),
                threshold: Math.max(e.config.restitutionThreshold, other.config.restitutionThreshold),
                soft: e,
                point: i,
                time: first.time
            });
        }
    }
    edgePass(a, b) {
        const p = this.points.pool,
            same = a === b;
        if (same && !a.config.selfCollision) return;
        if (!this.allowed(this.points.require(a.group), this.points.require(b.group))) return;
        for (const ea of a.surface.edges)
            b.surface.edgeTree.query(ea, eb => {
                this.visit();
                if (
                    same &&
                    (eb.id <= ea.id ||
                        ea.nodes.some(i =>
                            eb.nodes.some(
                                j => i === j || a.adjacent.has(Math.min(i, j) * a.indices.length + Math.max(i, j))
                            )
                        ))
                )
                    return;
                const [i, j] = ea.nodes.map(n => a.indices[n]),
                    [k, l] = eb.nodes.map(n => b.indices[n]);
                const q = segmentPair(p.x[i], p.y[i], p.x[j], p.y[j], p.x[k], p.y[k], p.x[l], p.y[l]);
                // Endpoint contacts are already handled by pointPass; this path
                // resolves crossings whose four vertices can all be far apart.
                if (q.t <= 1e-6 || q.t >= 1 - 1e-6 || q.u <= 1e-6 || q.u >= 1 - 1e-6) return;
                const r = radiusAt(p, i, j, q.t) + radiusAt(p, k, l, q.u);
                if (q.distance > r + 1e-6) return;
                let nx, ny;
                if (q.distance > 1e-10) {
                    nx = (q.x - q.qx) / q.distance;
                    ny = (q.y - q.qy) / q.distance;
                } else {
                    const old = segmentPair(p.px[i], p.py[i], p.px[j], p.py[j], p.px[k], p.py[k], p.px[l], p.py[l]);
                    // A mesh may be loaded with two non-adjacent boundary edges
                    // already crossing. A contact at the intersection itself cannot
                    // untangle two long line segments: translating that one point
                    // leaves their interiors crossed. Move the nearest endpoint to
                    // its mate's side of the opposite edge instead. Running
                    // crossings keep the historical separating side below.
                    if (old.distance <= 1e-10) {
                        const ga = this.points.require(a.group).index,
                            gb = this.points.require(b.group).index,
                            pointKeys = [
                                contactKey('p', i, gb, eb.id),
                                contactKey('p', j, gb, eb.id),
                                contactKey('p', k, ga, ea.id),
                                contactKey('p', l, ga, ea.id)
                            ];
                        for (const key of pointKeys) {
                            this.untanglePoints.add(key);
                            const h = this.keys.get(key);
                            if (h) {
                                this.keys.delete(key);
                                const at = this.items.indexOf(h);
                                if (at >= 0) this.items.splice(at, 1);
                            }
                        }
                        const hit = this.crossingExit(p, i, j, k, l, r);
                        this.add(contactKey('e', a.id, ea.id, b.id, eb.id), {
                            ...hit,
                            restitution: Math.max(a.config.restitution, b.config.restitution),
                            friction: Math.sqrt(a.config.friction * b.config.friction),
                            threshold: Math.max(a.config.restitutionThreshold, b.config.restitutionThreshold),
                            soft: a
                        });
                        return;
                    }
                    if (old.distance > 1e-10) {
                        nx = (old.x - old.qx) / old.distance;
                        ny = (old.y - old.qy) / old.distance;
                    } else {
                        const dx = p.x[l] - p.x[k],
                            dy = p.y[l] - p.y[k],
                            length = Math.hypot(dx, dy) || 1;
                        nx = -dy / length;
                        ny = dx / length;
                    }
                }
                this.add(contactKey('e', a.id, ea.id, b.id, eb.id), {
                    a: [i, j],
                    aw: [1 - q.t, q.t],
                    b: [k, l],
                    bw: [1 - q.u, q.u],
                    nx,
                    ny,
                    radius: r,
                    restitution: Math.max(a.config.restitution, b.config.restitution),
                    friction: Math.sqrt(a.config.friction * b.config.friction),
                    threshold: Math.max(a.config.restitutionThreshold, b.config.restitutionThreshold),
                    soft: a
                });
            });
    }
    crossingExit(p, i, j, k, l, radius) {
        const center = (a, b) => ({x: (p.x[a] + p.x[b]) / 2, y: (p.y[a] + p.y[b]) / 2}),
            ca = center(i, j),
            cb = center(k, l);
        const interval = (a, b, nx, ny) => {
            const pa = p.x[a] * nx + p.y[a] * ny,
                pb = p.x[b] * nx + p.y[b] * ny;
            return {
                min: Math.min(pa - p.radius[a], pb - p.radius[b]),
                max: Math.max(pa + p.radius[a], pb + p.radius[b])
            };
        };
        const candidate = (dx, dy) => {
            const length = Math.hypot(dx, dy);
            if (length < 1e-10) return null;
            let nx = -dy / length,
                ny = dx / length,
                aa = interval(i, j, nx, ny),
                bb = interval(k, l, nx, ny),
                positive = bb.max - aa.min,
                negative = aa.max - bb.min;
            if (negative < positive) {
                nx = -nx;
                ny = -ny;
                aa = interval(i, j, nx, ny);
                bb = interval(k, l, nx, ny);
                positive = bb.max - aa.min;
            }
            const separation = (ca.x - cb.x) * nx + (ca.y - cb.y) * ny;
            return {
                a: [i, j],
                aw: [0.5, 0.5],
                b: [k, l],
                bw: [0.5, 0.5],
                nx,
                ny,
                radius: separation + positive,
                correction: positive
            };
        };
        const choices = [candidate(p.x[j] - p.x[i], p.y[j] - p.y[i]), candidate(p.x[l] - p.x[k], p.y[l] - p.y[k])]
            .filter(v => v && v.correction > 0)
            .sort((a, b) => a.correction - b.correction);
        if (!choices.length) return {a: [i, j], aw: [0.5, 0.5], b: [k, l], bw: [0.5, 0.5], nx: 1, ny: 0, radius};
        const {correction, ...best} = choices[0];
        return best;
    }
    fixtureGeometry(fixture) {
        const body = fixture.getBody(),
            shape = fixture.getShape(),
            start = this.bodyStarts.get(body);
        let vertices,
            radius = 0,
            localVertices;
        if (shape.getType() === 'circle') {
            localVertices = [shape.getCenter()];
            vertices = [bodyPoint(body, shape.getCenter())];
            radius = shape.getRadius() * UNIT_SCALE;
        } else if (shape.getType() === 'polygon') {
            localVertices = shape.m_vertices.slice();
            vertices = localVertices.map(v => bodyPoint(body, v));
        } else if (shape.getType() === 'edge') {
            localVertices = [shape.m_vertex1, shape.m_vertex2];
            vertices = localVertices.map(v => bodyPoint(body, v));
        } else return null;
        const previous = vertices.map(v => oldPoint(body, v, start)),
            pose = body.getPosition(),
            geo = {
                vertices,
                previous,
                radius,
                localVertices,
                startPose: start || {x: pose.x, y: pose.y, angle: body.getAngle()},
                currentPose: pose,
                currentAngle: body.getAngle(),
                left: Math.min(...[...vertices, ...previous].map(v => v.x)) - radius,
                right: Math.max(...[...vertices, ...previous].map(v => v.x)) + radius,
                bottom: Math.min(...[...vertices, ...previous].map(v => v.y)) - radius,
                top: Math.max(...[...vertices, ...previous].map(v => v.y)) + radius
            };
        if (start && start.angle !== body.getAngle()) {
            // A rotating tip can leave both endpoint AABBs. Use the actual
            // mass-centre path and local radius, including offset circles.
            const center = body.getWorldCenter(),
                local = body.getLocalCenter(),
                reach =
                    Math.max(...localVertices.map(v => Math.hypot(v.x - local.x, v.y - local.y))) * UNIT_SCALE + radius;
            geo.left = Math.min(start.cx, center.x * UNIT_SCALE) - reach;
            geo.right = Math.max(start.cx, center.x * UNIT_SCALE) + reach;
            geo.bottom = Math.min(start.cy, center.y * UNIT_SCALE) - reach;
            geo.top = Math.max(start.cy, center.y * UNIT_SCALE) + reach;
        }
        return geo;
    }
    fixtureEdge(e, edge, fixture, geo) {
        const p = this.points.pool,
            [a, b] = edge.nodes.map(n => e.indices[n]),
            ax = p.x[a],
            ay = p.y[a],
            bx = p.x[b],
            by = p.y[b];
        let best = null;
        const consider = t => {
            const x = ax + (bx - ax) * t,
                y = ay + (by - ay) * t,
                hit = fixtureDistance(fixture, x, y);
            if (hit && (!best || hit.distance < best.distance)) best = {...hit, t, x, y};
        };
        for (const v of geo.vertices) consider(closestSegment(v.x, v.y, ax, ay, bx, by).t);
        if (geo.vertices.length > 1) {
            let low = 1,
                high = 0;
            for (let k = 0; k < geo.vertices.length - (geo.vertices.length === 2 ? 1 : 0); k++) {
                const c = geo.vertices[k],
                    d = geo.vertices[(k + 1) % geo.vertices.length],
                    q = segmentPair(ax, ay, bx, by, c.x, c.y, d.x, d.y);
                consider(q.t);
                if (q.distance < 1e-8) {
                    low = Math.min(low, q.t);
                    high = Math.max(high, q.t);
                }
            }
            if (low <= high) consider((low + high) / 2);
            consider(0);
            consider(1);
        }
        let sweep = null;
        // 顶点这一子步走的线段够不着这条边扫过的范围，不用解方程（这一段是这个函数里最贵的）
        const reach = geo.radius + Math.max(p.radius[a], p.radius[b]),
            edgeLeft = Math.min(ax, bx, p.px[a], p.px[b]) - reach,
            edgeRight = Math.max(ax, bx, p.px[a], p.px[b]) + reach,
            edgeBottom = Math.min(ay, by, p.py[a], p.py[b]) - reach,
            edgeTop = Math.max(ay, by, p.py[a], p.py[b]) + reach;
        for (let k = 0; k < geo.vertices.length; k++) {
            const v = geo.vertices[k],
                v0 = geo.previous[k];
            if (
                Math.min(v.x, v0.x) > edgeRight ||
                Math.max(v.x, v0.x) < edgeLeft ||
                Math.min(v.y, v0.y) > edgeTop ||
                Math.max(v.y, v0.y) < edgeBottom
            )
                continue;
            const hit =
                    sweepPointEdgeRadius(
                        v0.x,
                        v0.y,
                        v.x,
                        v.y,
                        p.px[a],
                        p.py[a],
                        p.px[b],
                        p.py[b],
                        ax,
                        ay,
                        bx,
                        by,
                        geo.radius,
                        p.radius[a],
                        p.radius[b],
                        this.sweepVisit
                    ) || sweepPointEdge(v0.x, v0.y, v.x, v.y, p.px[a], p.py[a], p.px[b], p.py[b], ax, ay, bx, by);
            if (hit && outwardSweep(p, e.indices, edge, hit) && (!sweep || hit.time < sweep.time)) sweep = {...hit, v};
        }
        const angularDelta = geo.currentAngle - geo.startPose.angle;
        if (geo.localVertices.length > 1 && Math.abs(angularDelta) > 1e-5) {
            const maxArc = Math.max(...geo.localVertices.map(v => Math.hypot(v.x, v.y))) * UNIT_SCALE;
            const steps = Math.max(
                2,
                Math.min(64, Math.ceil((Math.abs(angularDelta) * maxArc) / Math.max(radiusAt(p, a, b, 0), 1)))
            );
            const pointAt = (index, t) => {
                const local = geo.localVertices[index],
                    angle = geo.startPose.angle + angularDelta * t,
                    c = Math.cos(angle),
                    s = Math.sin(angle),
                    x = geo.startPose.x + (geo.currentPose.x - geo.startPose.x) * t + c * local.x - s * local.y,
                    y = geo.startPose.y + (geo.currentPose.y - geo.startPose.y) * t + s * local.x + c * local.y;
                return {x: x * UNIT_SCALE, y: y * UNIT_SCALE};
            };
            for (let k = 0; k < geo.localVertices.length; k++)
                for (let segment = 0; segment < steps; segment++) {
                    const u0 = segment / steps,
                        u1 = (segment + 1) / steps,
                        v0 = pointAt(k, u0),
                        v1 = pointAt(k, u1);
                    const ea0x = p.px[a] + (p.x[a] - p.px[a]) * u0,
                        ea0y = p.py[a] + (p.y[a] - p.py[a]) * u0,
                        eb0x = p.px[b] + (p.x[b] - p.px[b]) * u0,
                        eb0y = p.py[b] + (p.y[b] - p.py[b]) * u0;
                    const ea1x = p.px[a] + (p.x[a] - p.px[a]) * u1,
                        ea1y = p.py[a] + (p.y[a] - p.py[a]) * u1,
                        eb1x = p.px[b] + (p.x[b] - p.px[b]) * u1,
                        eb1y = p.py[b] + (p.y[b] - p.py[b]) * u1;
                    const hit = sweepPointEdge(v0.x, v0.y, v1.x, v1.y, ea0x, ea0y, eb0x, eb0y, ea1x, ea1y, eb1x, eb1y);
                    if (hit) {
                        const time = u0 + hit.time * (u1 - u0),
                            position = pointAt(k, time);
                        if (!sweep || time < sweep.time) sweep = {...hit, time, v: position};
                    }
                }
        }
        if (sweep) {
            const t = sweep.t,
                nx = -sweep.nx,
                ny = -sweep.ny,
                x = ax + (bx - ax) * t,
                y = ay + (by - ay) * t;
            best = {
                t,
                nx,
                ny,
                x,
                y,
                allowEndpoint: true,
                distance: (x - sweep.v.x) * nx + (y - sweep.v.y) * ny - geo.radius,
                at: {x: sweep.v.x + nx * geo.radius, y: sweep.v.y + ny * geo.radius}
            };
        }
        if (!best || best.distance > radiusAt(p, a, b, best.t) + 1e-6) return null;
        return best;
    }
    /**
     * 这一子步软体可能碰到的刚体形状。region 是所有软体表面的范围：离得远的形状（大地图里绝大多数
     * 地形、敌人）直接跳过，不然每个子步都要把整个世界的形状过一遍。
     */
    prepareFixtures(region = null) {
        this.fixtures = [];
        const records = [...this.world.bodies.values()];
        if (this.world.boundaryBody) {
            const fixtures = [];
            for (let f = this.world.boundaryBody.getFixtureList(); f; f = f.getNext()) fixtures.push(f);
            records.push({id: '@boundary', native: this.world.boundaryBody, fixtures});
        }
        for (const record of records) {
            const b = record.native;
            if (!b.isActive()) continue;
            const at = b.getPosition(),
                angle = b.getAngle(),
                old = this.bodyStarts.get(b);
            for (const fixture of record.fixtures) {
                let cached = this.fixtureCache.get(fixture);
                if (
                    !cached ||
                    cached.x !== at.x ||
                    cached.y !== at.y ||
                    cached.angle !== angle ||
                    cached.ox !== old?.x ||
                    cached.oy !== old?.y ||
                    cached.oa !== old?.angle
                ) {
                    cached = {
                        x: at.x,
                        y: at.y,
                        angle,
                        ox: old?.x,
                        oy: old?.y,
                        oa: old?.angle,
                        geo: this.fixtureGeometry(fixture)
                    };
                    this.fixtureCache.set(fixture, cached);
                }
                const g = cached.geo;
                if (!g) continue;
                if (
                    region &&
                    (g.left > region.right || g.right < region.left || g.bottom > region.top || g.top < region.bottom)
                )
                    continue;
                this.fixtures.push({record, fixture, geo: g});
            }
        }
    }
    rigidPass(e) {
        const p = this.points.pool,
            group = this.points.require(e.group),
            bounds = e.surface.edgeTree.root;
        if (!bounds) return;
        for (const {record, fixture, geo} of this.fixtures) {
            const body = record.native;
            if (
                bounds.left > geo.right ||
                bounds.right < geo.left ||
                bounds.bottom > geo.top ||
                bounds.top < geo.bottom
            )
                continue;
            this.visit();
            if (!(fixture.getFilterCategoryBits() & group.mask) || !(fixture.getFilterMaskBits() & group.category))
                continue;
            if (group.config.collideBodies === 'dynamic' && body.getType() !== 'dynamic') continue;
            let count = 0;
            // 单向平台：和点一样只挡从上面落下来的边。表面接触按最近的面给法线，边落得快、越过
            // 薄平台的一半厚度时最近的是底面，不挡的话会被往下推穿平台，网格卡在平台两侧被拉长、弹飞
            const q = body.getTransform().q,
                oneWay = record.config?.oneWay ? {x: -q.s, y: q.c} : null;
            const apply = (edge, hit) => {
                if (edge.nodes.some(n => e.ignoresBody(n, record.id))) return;
                const [a, b] = edge.nodes.map(n => e.indices[n]),
                    t = hit.t;
                if (oneWay) {
                    if (hit.nx * oneWay.x + hit.ny * oneWay.y < 0.5) return;
                    const rising = (p.startVX[a] + p.startVX[b]) * oneWay.x + (p.startVY[a] + p.startVY[b]) * oneWay.y;
                    if (rising > 10) return;
                }
                // Node/fixture contacts retain their existing event and pin
                // behaviour; do not apply the same constraint twice.
                if (!hit.allowEndpoint && (t <= 1e-6 || t >= 1 - 1e-6)) return;
                const at = hit.at || {x: hit.x - hit.nx * hit.distance, y: hit.y - hit.ny * hit.distance};
                this.add(contactKey('r', group.index, edge.id, record.id, record.fixtures.indexOf(fixture)), {
                    a: [a, b],
                    aw: [1 - t, t],
                    body,
                    local: body.getLocalPoint({
                        x: at.x / UNIT_SCALE,
                        y: at.y / UNIT_SCALE
                    }),
                    fixture,
                    sensor: fixture.isSensor(),
                    nx: hit.nx,
                    ny: hit.ny,
                    radius: radiusAt(p, a, b, t),
                    restitution: Math.max(e.config.restitution, fixture.getRestitution()),
                    friction: Math.sqrt(e.config.friction * fixture.getFriction()),
                    threshold: e.config.restitutionThreshold,
                    bidirectional: e.config.bidirectional,
                    soft: e
                });
                count++;
            };
            e.surface.edgeTree.query(geo, edge => {
                this.visit();
                // 树的节点是放宽过的。这条边这一子步扫过的范围（带半径）够不着形状就不用细算，细算一次要几十微秒
                const a = e.indices[edge.nodes[0]],
                    b = e.indices[edge.nodes[1]],
                    reach = Math.max(p.radius[a], p.radius[b]);
                if (
                    Math.min(p.x[a], p.px[a], p.x[b], p.px[b]) - reach > geo.right ||
                    Math.max(p.x[a], p.px[a], p.x[b], p.px[b]) + reach < geo.left ||
                    Math.min(p.y[a], p.py[a], p.y[b], p.py[b]) - reach > geo.top ||
                    Math.max(p.y[a], p.py[a], p.y[b], p.py[b]) + reach < geo.bottom
                )
                    return;
                const hit = this.fixtureEdge(e, edge, fixture, geo);
                if (hit) apply(edge, hit);
            });
            // A small rigid fixture may start fully inside a large face.
            if (!count && !oneWay) {
                const x = geo.vertices.reduce((s, v) => s + v.x, 0) / geo.vertices.length,
                    y = geo.vertices.reduce((s, v) => s + v.y, 0) / geo.vertices.length;
                if (!this.contains(e, x, y)) continue;
                const near = e.surface.edgeTree.nearest(x, y, edge => {
                    this.visit();
                    const [a, b] = edge.nodes.map(n => e.indices[n]);
                    return {...closestSegment(x, y, p.x[a], p.y[a], p.x[b], p.y[b]), edge};
                });
                if (!near || near.distance < 1e-10) continue;
                const nx = (x - near.x) / near.distance,
                    ny = (y - near.y) / near.distance;
                let support = geo.vertices[0];
                for (const v of geo.vertices) if (v.x * nx + v.y * ny > support.x * nx + support.y * ny) support = v;
                apply(near.edge, {
                    ...near,
                    nx,
                    ny,
                    allowEndpoint: true,
                    distance: -near.distance - geo.radius,
                    at: {x: support.x + nx * geo.radius, y: support.y + ny * geo.radius}
                });
            }
        }
    }
    project() {
        this.visits = 0;
        const entries = [...this.system.entries.values()].filter(e => this.enabled(e));
        if (!entries.length) return;
        for (const e of entries) this.refit(e);
        let region = null;
        for (const e of entries) {
            const r = e.surface.edgeTree.root;
            if (!r) continue;
            region = region
                ? {
                      left: Math.min(region.left, r.left),
                      right: Math.max(region.right, r.right),
                      bottom: Math.min(region.bottom, r.bottom),
                      top: Math.max(region.top, r.top)
                  }
                : {left: r.left, right: r.right, bottom: r.bottom, top: r.top};
        }
        if (region) {
            const pad = 20;
            region = {
                left: region.left - pad,
                right: region.right + pad,
                bottom: region.bottom - pad,
                top: region.top + pad
            };
        }
        this.prepareFixtures(region);
        this.stats.truncated = false;
        try {
            for (let n = 0; n < entries.length; n++) {
                const e = entries[n];
                this.pointPass(e);
                for (let k = n; k < entries.length; k++) this.edgePass(e, entries[k]);
                this.rigidPass(e);
            }
        } catch (error) {
            if (!error.budget) throw error;
            this.stats.truncated = true;
        }
        // Reapply retained crossings even if a later projection moved their
        // points just outside the broad-phase bounds.
        for (const [key, h] of this.keys) this.add(key, h);
        this.stats.contacts = this.items.length;
        this.stats.candidates += this.visits;
    }
    solveVelocity(iterations) {
        const p = this.points.pool;
        for (let it = 0; it < iterations; it++)
            for (const h of this.items) {
                if (h.sensor) continue;
                const at = h.body ? bodyPoint(h.body, h.local) : weighted(p, h.b, h.bw, 'x', 'y'),
                    m = this.mass(h, at),
                    denom = m.points + m.body + m.inertia * m.cross * m.cross;
                if (denom <= 0) continue;
                const relative = () => {
                    const a = weighted(p, h.a, h.aw, 'vx', 'vy');
                    let b;
                    if (h.body) {
                        const v = h.body.getLinearVelocityFromWorldPoint({
                            x: at.x / UNIT_SCALE,
                            y: at.y / UNIT_SCALE
                        });
                        b = {
                            x: v.x * UNIT_SCALE,
                            y: v.y * UNIT_SCALE
                        };
                    } else b = weighted(p, h.b, h.bw, 'vx', 'vy');
                    return {x: a.x - b.x, y: a.y - b.y};
                };
                const apply = (x, y) => {
                    this.movePoints(h.a, h.aw, x, y, false);
                    if (h.body) {
                        if (m.body)
                            h.body.applyLinearImpulse(
                                {
                                    x: -x / UNIT_SCALE,
                                    y: -y / UNIT_SCALE
                                },
                                {
                                    x: at.x / UNIT_SCALE,
                                    y: at.y / UNIT_SCALE
                                },
                                true
                            );
                    } else this.movePoints(h.b, h.bw, -x, -y, false);
                };
                let v = relative();
                const next = Math.max(0, h.normalImpulse + (h.desired - v.x * h.nx - v.y * h.ny) / denom),
                    change = next - h.normalImpulse;
                h.normalImpulse = next;
                apply(change * h.nx, change * h.ny);
                v = relative();
                const tangentMass = m.points + m.body + m.inertia * m.crossT * m.crossT,
                    limit = h.friction * next,
                    nextT = Math.max(
                        -limit,
                        Math.min(limit, h.tangentImpulse - (-v.x * h.ny + v.y * h.nx) / tangentMass)
                    ),
                    dt = nextT - h.tangentImpulse;
                h.tangentImpulse = nextT;
                apply(-dt * h.ny, dt * h.nx);
            }
    }
    appendBodyEvents(contacts) {
        for (const h of this.items)
            if (h.fixture) {
                const at = bodyPoint(h.body, h.local);
                for (let k = 0; k < h.a.length; k++) {
                    if (h.aw[k] < 1e-8) continue;
                    const i = h.a[k];
                    let list = contacts.get(i);
                    if (!list) contacts.set(i, (list = []));
                    list.push({
                        fixture: h.fixture,
                        sensor: h.sensor,
                        nx: h.nx,
                        ny: h.ny,
                        x: at.x,
                        y: at.y,
                        impulse: h.normalImpulse * h.aw[k]
                    });
                }
            }
    }
    dispose() {
        this.begin();
        this.bodyStarts.clear();
        this.fixtures = [];
        this.fixtureCache = new WeakMap();
    }
}
