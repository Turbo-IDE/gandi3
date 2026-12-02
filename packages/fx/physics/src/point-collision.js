import {UNIT_SCALE} from './config.js';
import {AABB} from 'planck';
import {pointInverseMass} from './point-pool.js';

const closest = (x, y, a, b) => {
    const dx = b.x - a.x,
        dy = b.y - a.y,
        t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    return [a.x + t * dx, a.y + t * dy];
};

// Earliest intersection with a circle, using closest approach rather than a
// subtractive quadratic discriminant. Inputs are relative to its centre.
const circleTime = (x, y, dx, dy, r, speed2) => {
    if (!speed2) return Infinity;
    const mid = -(x * dx + y * dy) / speed2,
        px = x + dx * mid,
        py = y + dy * mid,
        remaining = r * r - px * px - py * py;
    if (remaining < 0) return Infinity;
    const t = mid - Math.sqrt(remaining / speed2);
    return t >= 0 && t <= 1 ? t : Infinity;
};
// Static capsule fast path: two cap circles and two parallel side lines. No
// polynomial arrays or per-edge contact records in this hot fixture query.
const capsuleTime = (x, y, dx, dy, ax, ay, bx, by, r, speed2) => {
    const ex = bx - ax,
        ey = by - ay,
        length2 = ex * ex + ey * ey;
    let best = circleTime(x - ax, y - ay, dx, dy, r, speed2);
    if (!length2) return best;
    best = Math.min(best, circleTime(x - bx, y - by, dx, dy, r, speed2));
    const length = Math.sqrt(length2),
        height = ((x - ax) * -ey + (y - ay) * ex) / length,
        rate = (dx * -ey + dy * ex) / length;
    if (rate) {
        const side = rate < 0 ? 1 : -1,
            t = (side * r - height) / rate;
        if (t >= 0 && t <= 1 && t < best) {
            const along = ((x + dx * t - ax) * ex + (y + dy * t - ay) * ey) / length2;
            if (along >= 0 && along <= 1) best = t;
        }
    }
    return best;
};

// Sweep the full circle against analytic edge capsules/circle fixtures.
// Fixed-count distance samples can miss a narrow grazing corridor, while
// their cost grows with travel/radius. Static edge roots have bounded work
// per fixture vertex. As before, this query evaluates the fixture at its
// current pose; it does not claim continuous rotating-fixture trajectories.
function sweepFixtureDistance(fixture, x0, y0, x1, y1, radius) {
    const start = fixtureDistance(fixture, x0, y0);
    if (!start) return null;
    if (start.distance <= radius + 1e-7) return {t: 0, ...start};
    const body = fixture.getBody(),
        shape = fixture.getShape(),
        type = shape.getType(),
        from = body.getLocalPoint({
            x: x0 / UNIT_SCALE,
            y: y0 / UNIT_SCALE
        }),
        to = body.getLocalPoint({
            x: x1 / UNIT_SCALE,
            y: y1 / UNIT_SCALE
        });
    const ax = from.x * UNIT_SCALE,
        ay = from.y * UNIT_SCALE,
        dx = (to.x - from.x) * UNIT_SCALE,
        dy = (to.y - from.y) * UNIT_SCALE,
        speed2 = dx * dx + dy * dy;
    let best = Infinity;
    const edge = (a, b, fixtureRadius = 0) => {
        const x = a.x * UNIT_SCALE,
            y = a.y * UNIT_SCALE,
            z = b.x * UNIT_SCALE,
            w = b.y * UNIT_SCALE;
        best = Math.min(best, capsuleTime(ax, ay, dx, dy, x, y, z, w, radius + fixtureRadius, speed2));
    };
    if (type === 'circle') {
        const center = shape.getCenter();
        edge(center, center, shape.getRadius() * UNIT_SCALE);
    } else if (type === 'edge') edge(shape.m_vertex1, shape.m_vertex2);
    else if (type === 'polygon') {
        const vertices = shape.m_vertices;
        for (let i = 0; i < vertices.length; i++) edge(vertices[i], vertices[(i + 1) % vertices.length]);
    }
    if (!Number.isFinite(best)) return null;
    const hit = fixtureDistance(fixture, x0 + (x1 - x0) * best, y0 + (y1 - y0) * best);
    return hit ? {t: best, ...hit} : null;
}

// Signed distance in the shape's local coordinates, outward unit normal.
// Planck's public shape data is in internal meters; callers use stage units.
// reference：点在这一子步开始时的位置。线段两面都是「外面」，点被压过线以后单看当前位置
// 会以为自己在另一侧、继续往外推；有了起点就知道它是穿过去了，按穿透量推回来
export function fixtureDistance(fixture, x, y, pose = null, reference = null) {
    const b = fixture.getBody(),
        co = pose ? Math.cos(pose.angle) : 0,
        si = pose ? Math.sin(pose.angle) : 0;
    let q = pose
            ? {
                  x: ((x - pose.x) * co + (y - pose.y) * si) / UNIT_SCALE,
                  y: (-(x - pose.x) * si + (y - pose.y) * co) / UNIT_SCALE
              }
            : null,
        s = fixture.getShape(),
        type = s.getType(),
        // 这个函数一步要调上万次：不走 getLocalPoint / getWorldVector，它们每次都建对象
        xf = pose ? null : b.getTransform();
    if (!pose) {
        const rx = x / UNIT_SCALE - xf.p.x,
            ry = y / UNIT_SCALE - xf.p.y;
        q = {x: xf.q.c * rx + xf.q.s * ry, y: -xf.q.s * rx + xf.q.c * ry};
    }
    let distance, nx, ny;
    if (type === 'circle') {
        const center = s.getCenter(),
            dx = q.x - center.x,
            dy = q.y - center.y,
            d = Math.hypot(dx, dy);
        distance = d - s.getRadius();
        nx = d ? dx / d : 1;
        ny = d ? dy / d : 0;
    } else if (type === 'polygon') {
        const vertices = s.m_vertices,
            normals = s.m_normals;
        let inside = true,
            max = -Infinity,
            edge = 0,
            best = Infinity,
            bx = 0,
            by = 0;
        for (let i = 0; i < vertices.length; i++) {
            const a = vertices[i],
                normal = normals[i],
                signed = normal.x * (q.x - a.x) + normal.y * (q.y - a.y);
            if (signed > 0) inside = false;
            if (signed > max) {
                max = signed;
                edge = i;
            }
            const z = vertices[(i + 1) % vertices.length],
                ex = z.x - a.x,
                ey = z.y - a.y,
                u = Math.max(0, Math.min(1, ((q.x - a.x) * ex + (q.y - a.y) * ey) / (ex * ex + ey * ey || 1))),
                dx = q.x - a.x - u * ex,
                dy = q.y - a.y - u * ey,
                d = dx * dx + dy * dy;
            if (d < best) {
                best = d;
                bx = dx;
                by = dy;
            }
        }
        if (inside) {
            distance = max;
            nx = normals[edge].x;
            ny = normals[edge].y;
        } else {
            distance = Math.sqrt(best);
            nx = distance ? bx / distance : normals[edge].x;
            ny = distance ? by / distance : normals[edge].y;
        }
    } else if (type === 'edge') {
        const a = s.m_vertex1,
            z = s.m_vertex2,
            [x, y] = closest(q.x, q.y, a, z),
            dx = q.x - x,
            dy = q.y - y,
            d = Math.hypot(dx, dy),
            length = Math.hypot(z.x - a.x, z.y - a.y);
        distance = d;
        nx = d ? dx / d : (z.y - a.y) / length;
        ny = d ? dy / d : -(z.x - a.x) / length;
        if (reference && length) {
            const r = pose
                    ? {
                          x: ((reference.x - pose.x) * co + (reference.y - pose.y) * si) / UNIT_SCALE,
                          y: (-(reference.x - pose.x) * si + (reference.y - pose.y) * co) / UNIT_SCALE
                      }
                    : b.getLocalPoint({x: reference.x / UNIT_SCALE, y: reference.y / UNIT_SCALE}),
                ex = (z.x - a.x) / length,
                ey = (z.y - a.y) / length,
                before = ex * (r.y - a.y) - ey * (r.x - a.x),
                now = ex * (q.y - a.y) - ey * (q.x - a.x),
                along = (q.x - a.x) * ex + (q.y - a.y) * ey;
            if (before * now < 0 && along >= 0 && along <= length) {
                const side = before > 0 ? 1 : -1;
                distance = -Math.abs(now);
                nx = -ey * side;
                ny = ex * side;
            }
        }
    } else return null;
    return pose
        ? {distance: distance * UNIT_SCALE, nx: co * nx - si * ny, ny: si * nx + co * ny}
        : {distance: distance * UNIT_SCALE, nx: xf.q.c * nx - xf.q.s * ny, ny: xf.q.s * nx + xf.q.c * ny};
}

/** 刚体的中心惯量倒数，换成舞台单位（质量单位 × 舞台单位²）。锁定旋转时是 0。 */
export const bodyInverseInertia = body => (body.m_invI || 0) / (UNIT_SCALE * UNIT_SCALE);

/**
 * 点周围可能碰到的 fixture：扫掠框再放宽 margin。每个子步查一次，这一子步的几轮迭代都用它，
 * 不必每轮每个点都去树里查。
 */
export function collectCandidates(world, p, i, margin, moving, out, dynamicOnly = false) {
    const r = p.radius[i] + margin,
        bounds = new AABB(
            {x: (Math.min(p.x[i], p.px[i]) - r) / UNIT_SCALE, y: (Math.min(p.y[i], p.py[i]) - r) / UNIT_SCALE},
            {x: (Math.max(p.x[i], p.px[i]) + r) / UNIT_SCALE, y: (Math.max(p.y[i], p.py[i]) + r) / UNIT_SCALE}
        ),
        start = out.length;
    const add = fixture => {
        if (fixture.getUserData()?.chain) return true; // 链形状只管刚体；点撞的是它里面的体积块
        if (dynamicOnly && fixture.getBody().getType() !== 'dynamic') return true;
        for (let k = start; k < out.length; k++) if (out[k] === fixture) return true;
        out.push(fixture);
        return true;
    };
    world.engine.queryAABB(bounds, add);
    if (moving?.entries.size) moving.query(bounds, add);
    return out.length - start;
}

/*
 * 双向作用时刚体被点推开的位移。每个点推完先记在这里（刚体的「虚拟位姿」），后面的点
 * 按虚拟位姿算碰撞 —— 效果和逐点立刻挪刚体一样（Gauss–Seidel），但一轮迭代只在末尾
 * setTransform 一次（原来每个点一次，还要重算一遍 fixture 的包围盒）。
 * velocity 为假：只挪位置、不折算成速度（软体表面接触的约定，速度由它自己的速度级求解给）。
 */
export function pushBody(pushes, b, dx, dy, da, velocity = true) {
    let acc = pushes.get(b);
    if (!acc) pushes.set(b, (acc = {dx: 0, dy: 0, da: 0, qx: 0, qy: 0, qa: 0}));
    if (velocity) {
        acc.dx += dx;
        acc.dy += dy;
        acc.da += da;
    } else {
        acc.qx += dx;
        acc.qy += dy;
        acc.qa += da;
    }
}
/** 世界坐标的点 → 刚体「还没挪」时对应的位置（撤掉虚拟位姿的位移和转动）。 */
function unmoved(b, acc, x, y) {
    const c = b.getWorldCenter(),
        cx = c.x * UNIT_SCALE,
        cy = c.y * UNIT_SCALE,
        rx = x - cx - acc.dx - acc.qx,
        ry = y - cy - acc.dy - acc.qy,
        a = -(acc.da + acc.qa),
        co = Math.cos(a),
        si = Math.sin(a);
    return [cx + rx * co - ry * si, cy + rx * si + ry * co];
}
export function flushBodyPushes(pushes, dt) {
    for (const [b, acc] of pushes) {
        const {dx, dy, da} = acc,
            px = dx + acc.qx,
            py = dy + acc.qy,
            center = b.getWorldCenter(),
            angle = b.getAngle() + da + acc.qa,
            local = b.getLocalCenter(),
            cx = center.x + px / UNIT_SCALE,
            cy = center.y + py / UNIT_SCALE;
        b.setTransform(
            {
                x: cx - local.x * Math.cos(angle) + local.y * Math.sin(angle),
                y: cy - local.x * Math.sin(angle) - local.y * Math.cos(angle)
            },
            angle
        );
        const v = b.getLinearVelocity();
        b.setLinearVelocity({x: v.x + dx / UNIT_SCALE / dt, y: v.y + dy / UNIT_SCALE / dt});
        b.setAngularVelocity(b.getAngularVelocity() + da / dt);
        b.setAwake(true);
    }
    pushes.clear();
}

export function projectPoint(world, p, i, config, dt, bodyStarts = new Map(), moving = null, options = null) {
    const radius = p.radius[i],
        contacts = [],
        pushes = options?.pushes || null;
    const seen = !options?.candidates && moving?.entries.size ? new Set() : null,
        visit = fixture => {
            if (seen) {
                if (seen.has(fixture)) return true;
                seen.add(fixture);
            }
            const data = fixture.getUserData();
            if (data?.chain) return true;
            if (p.owner?.[i]?.ignoresBody?.(p.ownerIndex[i], data?.bodyId)) return true;
            if (!(fixture.getFilterCategoryBits() & config.mask) || !(fixture.getFilterMaskBits() & config.category))
                return true;
            const b = fixture.getBody();
            if (!b.isActive()) return true;
            const acc = pushes?.get(b);
            // 这一子步走过的线段（带半径）碰不到形状的包围盒：既不会相交也不会穿过，不用算距离。
            // 这一轮被推过、会动的刚体包围盒对不上，照旧算
            if (!acc && !moving?.motions.has(b)) {
                const box = fixture.getAABB(0),
                    reach = (radius + 0.01) / UNIT_SCALE,
                    x0 = p.x[i] / UNIT_SCALE,
                    y0 = p.y[i] / UNIT_SCALE,
                    x1 = p.px[i] / UNIT_SCALE,
                    y1 = p.py[i] / UNIT_SCALE;
                if (
                    Math.min(x0, x1) - reach > box.upperBound.x ||
                    Math.max(x0, x1) + reach < box.lowerBound.x ||
                    Math.min(y0, y1) - reach > box.upperBound.y ||
                    Math.max(y0, y1) + reach < box.lowerBound.y
                )
                    return true;
            }
            let hit;
            if (acc) {
                // 这轮迭代里刚体已经被前面的点推过：在它推过之后的位置上算距离
                const [qx, qy] = unmoved(b, acc, p.x[i], p.y[i]);
                hit = fixtureDistance(fixture, qx, qy);
                if (hit) {
                    const a = acc.da + acc.qa,
                        co = Math.cos(a),
                        si = Math.sin(a),
                        nx = hit.nx * co - hit.ny * si;
                    hit.ny = hit.nx * si + hit.ny * co;
                    hit.nx = nx;
                }
            } else hit = fixtureDistance(fixture, p.x[i], p.y[i], null, {x: p.px[i], y: p.py[i]});
            if (!hit) return true;
            // 单向平台：只挡从上面落下来的点
            const oneWay = world.bodies.get(data?.bodyId)?.config.oneWay;
            if (oneWay) {
                const q = b.getTransform().q,
                    upX = -q.s,
                    upY = q.c;
                if (hit.nx * upX + hit.ny * upY < 0.5 || (p.x[i] - p.px[i]) * upX + (p.y[i] - p.py[i]) * upY > 0)
                    return true;
            }
            if (!bodyStarts.has(b)) {
                const v = b.getLinearVelocity(),
                    center = b.getWorldCenter();
                bodyStarts.set(b, {
                    vx: v.x * UNIT_SCALE,
                    vy: v.y * UNIT_SCALE,
                    w: b.getAngularVelocity(),
                    x: center.x * UNIT_SCALE,
                    y: center.y * UNIT_SCALE
                });
            }
            // Sweep the point center to prevent thin-wall tunnelling. The radial
            // contact projection then resolves the finite collision radius.
            const hasMotion = moving?.motions.has(b);
            if (hit.distance > radius + 1e-6 || hasMotion) {
                // Fluid groups already run their own density/constraint projection
                // and use the established ray path for container walls. Keep that
                // ordering intact while applying the finite-radius sweep to scene
                // and granular points.
                let sweep = hasMotion
                    ? moving.sweep(
                          fixture,
                          p.px[i],
                          p.py[i],
                          p.x[i],
                          p.y[i],
                          radius,
                          sweepFixtureDistance,
                          fixtureDistance
                      )
                    : config.mode === 'fluid'
                      ? null
                      : sweepFixtureDistance(fixture, p.px[i], p.py[i], p.x[i], p.y[i], radius);
                // A separated relative trajectory must not fall back to a ray
                // through the fixture's final pose: that would select its rear
                // face after a leading-face projection in an earlier iteration.
                if (hasMotion && !sweep && hit.distance > radius + 1e-6) return true;
                // An ordinary endpoint contact on the same separating side is
                // already resolved by the established mass/pressure projection.
                // Use swept stabilization only for tunnelling or side reversal;
                // do not perturb settled liquid contacts with a second constraint.
                if (hasMotion && sweep && hit.distance <= radius + 1e-6 && hit.nx * sweep.nx + hit.ny * sweep.ny >= 0)
                    sweep = null;
                if (
                    sweep?.t === 0 &&
                    (sweep.separating ?? (p.x[i] - p.px[i]) * sweep.nx + (p.y[i] - p.py[i]) * sweep.ny) >= 0 &&
                    !fixture.isSensor()
                ) {
                    if (hit.distance > radius + 1e-6) return true;
                    sweep = null;
                }
                if (sweep) {
                    const t = sweep.t;
                    if (fixture.isSensor()) {
                        contacts.push({
                            fixture,
                            sensor: true,
                            nx: sweep.nx,
                            ny: sweep.ny,
                            normalImpulse: 0,
                            x: p.px[i] + (p.x[i] - p.px[i]) * t,
                            y: p.py[i] + (p.y[i] - p.py[i]) * t
                        });
                        return true;
                    }
                    const dx = p.x[i] - p.px[i],
                        dy = p.y[i] - p.py[i];
                    // Sweeping the full radius locates the sphere CENTER, unlike
                    // rayCast below which locates a point on the fixture surface.
                    // A t=0 contact being left must not rewind or launch the point.
                    const correction = Math.max(0, radius - sweep.distance) + 0.01;
                    if (hasMotion) {
                        // Retain the first separating side, but resolve position
                        // through both inverse masses below. Fixed nodes must not
                        // be teleported along with a moving fixture.
                        const depth = Math.max(
                                0,
                                (sweep.x - p.x[i]) * sweep.nx + (sweep.y - p.y[i]) * sweep.ny + correction
                            ),
                            x = sweep.x - sweep.nx * radius,
                            y = sweep.y - sweep.ny * radius;
                        hit = {
                            distance: radius - depth,
                            nx: sweep.nx,
                            ny: sweep.ny,
                            x,
                            y,
                            local: b.getLocalPoint({
                                x: x / UNIT_SCALE,
                                y: y / UNIT_SCALE
                            })
                        };
                    } else {
                        p.x[i] = p.px[i] + dx * t + sweep.nx * correction;
                        p.y[i] = p.py[i] + dy * t + sweep.ny * correction;
                        hit = {distance: radius, nx: sweep.nx, ny: sweep.ny};
                    }
                } else if (hit.distance > radius + 1e-6) {
                    const output = {},
                        input = {
                            p1: {
                                x: p.px[i] / UNIT_SCALE,
                                y: p.py[i] / UNIT_SCALE
                            },
                            p2: {
                                x: p.x[i] / UNIT_SCALE,
                                y: p.y[i] / UNIT_SCALE
                            },
                            maxFraction: 1
                        };
                    if (!fixture.rayCast(output, input, 0)) return true;
                    if (fixture.isSensor()) {
                        contacts.push({
                            fixture,
                            sensor: true,
                            nx: output.normal.x,
                            ny: output.normal.y,
                            normalImpulse: 0,
                            x: p.px[i] + (p.x[i] - p.px[i]) * output.fraction,
                            y: p.py[i] + (p.y[i] - p.py[i]) * output.fraction
                        });
                        return true;
                    }
                    p.x[i] = p.px[i] + (p.x[i] - p.px[i]) * output.fraction + output.normal.x * (radius + 0.01);
                    p.y[i] = p.py[i] + (p.y[i] - p.py[i]) * output.fraction + output.normal.y * (radius + 0.01);
                    hit = {distance: radius, nx: output.normal.x, ny: output.normal.y};
                }
            }
            if (fixture.isSensor()) {
                contacts.push({
                    fixture,
                    sensor: true,
                    nx: hit.nx,
                    ny: hit.ny,
                    normalImpulse: 0,
                    x: p.x[i] - hit.nx * hit.distance,
                    y: p.y[i] - hit.ny * hit.distance
                });
                return true;
            }
            const initialBody = bodyStarts.get(b),
                initialX = (hit.x ?? p.x[i] - hit.nx * radius) - initialBody.x,
                initialY = (hit.y ?? p.y[i] - hit.ny * radius) - initialBody.y;
            const initial =
                (p.startVX[i] - initialBody.vx + initialBody.w * initialY) * hit.nx +
                (p.startVY[i] - initialBody.vy - initialBody.w * initialX) * hit.ny;
            const penetration = Math.max(0, radius - hit.distance),
                wp = pointInverseMass(p, i),
                dynamic = config.bidirectional && b.getType() === 'dynamic',
                center = b.getWorldCenter();
            const rx = (hit.x ?? p.x[i]) - center.x * UNIT_SCALE - (acc ? acc.dx + acc.qx : 0),
                ry = (hit.y ?? p.y[i]) - center.y * UNIT_SCALE - (acc ? acc.dy + acc.qy : 0),
                cross = rx * hit.ny - ry * hit.nx;
            const wb = dynamic ? 1 / b.getMass() : 0,
                wi = dynamic ? bodyInverseInertia(b) : 0;
            const effective = wp + wb + wi * cross * cross;
            if (effective <= 0) {
                contacts.push({
                    fixture,
                    nx: hit.nx,
                    ny: hit.ny,
                    normalImpulse: 0,
                    wp,
                    wb,
                    wi,
                    cross,
                    initial,
                    local: hit.local
                });
                return true;
            }
            const lambda = penetration / effective;
            // 这一子步的相对运动最多造成 closing 这么深的穿透，超出的部分是子步开始前就有的
            // （脚本把刚体直接挪进了点里）：只推开，不换算成速度。否则挪 4 像素的穿透在
            // 1/240 秒里推开，两边都拿到近千的速度被弹飞。液体靠这份速度产生浮力，不动它
            const closing = Math.max(0, -initial) * dt + 0.05,
                stale = config.mode === 'fluid' || penetration <= closing ? 0 : 1 - closing / penetration;
            p.x[i] += hit.nx * lambda * wp;
            p.y[i] += hit.ny * lambda * wp;
            if (stale) {
                p.grainDX[i] += hit.nx * lambda * wp * stale;
                p.grainDY[i] += hit.ny * lambda * wp * stale;
            }
            if (dynamic && lambda > 0) {
                const own = pushes || new Map(),
                    k = lambda * (1 - stale),
                    q = lambda * stale;
                pushBody(own, b, -hit.nx * k * wb, -hit.ny * k * wb, -cross * k * wi);
                if (q) pushBody(own, b, -hit.nx * q * wb, -hit.ny * q * wb, -cross * q * wi, false);
                if (!pushes) flushBodyPushes(own, dt);
            }
            contacts.push({
                fixture,
                nx: hit.nx,
                ny: hit.ny,
                normalImpulse: lambda / dt,
                wp,
                wb,
                wi,
                cross,
                initial,
                local: hit.local
            });
            return true;
        };
    if (options?.candidates) {
        const {candidates, from, count} = options;
        for (let k = from; k < from + count; k++) visit(candidates[k]);
        return contacts;
    }
    const x = p.x[i],
        y = p.y[i],
        bounds = new AABB(
            {x: (Math.min(x, p.px[i]) - radius) / UNIT_SCALE, y: (Math.min(y, p.py[i]) - radius) / UNIT_SCALE},
            {x: (Math.max(x, p.px[i]) + radius) / UNIT_SCALE, y: (Math.max(y, p.py[i]) + radius) / UNIT_SCALE}
        );
    world.engine.queryAABB(bounds, visit);
    if (seen) moving.query(bounds, visit);
    return contacts;
}

export function pointContactVelocity(p, i, contacts, c, dt) {
    for (const hit of contacts) {
        if (hit.sensor) continue;
        const b = hit.fixture.getBody(),
            at = hit.local
                ? b.getWorldPoint(hit.local)
                : {
                      x: (p.x[i] - hit.nx * p.radius[i]) / UNIT_SCALE,
                      y: (p.y[i] - hit.ny * p.radius[i]) / UNIT_SCALE
                  },
            bv = b.getLinearVelocityFromWorldPoint(at),
            vx = p.vx[i] - bv.x * UNIT_SCALE,
            vy = p.vy[i] - bv.y * UNIT_SCALE;
        if (hit.local) {
            hit.x = at.x * UNIT_SCALE;
            hit.y = at.y * UNIT_SCALE;
        }
        const center = b.getWorldCenter(),
            rx = (at.x - center.x) * UNIT_SCALE,
            ry = (at.y - center.y) * UNIT_SCALE,
            cross = rx * hit.ny - ry * hit.nx,
            crossT = rx * hit.nx + ry * hit.ny;
        const vn = vx * hit.nx + vy * hit.ny,
            initial = hit.initial,
            effective = hit.wp + hit.wb + hit.wi * cross * cross,
            tangentMass = hit.wp + hit.wb + hit.wi * crossT * crossT;
        if (effective <= 0 || tangentMass <= 0) {
            hit.impulse = 0;
            continue;
        }
        const restitution = Math.max(c.restitution, hit.fixture.getRestitution()),
            mu = Math.sqrt(c.friction * hit.fixture.getFriction());
        const desired = initial < -(c.restitutionThreshold ?? 0) ? -restitution * initial : 0,
            j = Math.max(0, (desired - vn) / effective),
            tangent = -vx * hit.ny + vy * hit.nx;
        const friction = Math.max(
            -mu * (j + hit.normalImpulse),
            Math.min(mu * (j + hit.normalImpulse), -tangent / tangentMass)
        );
        const ix = hit.nx * j - hit.ny * friction,
            iy = hit.ny * j + hit.nx * friction;
        p.vx[i] += ix * hit.wp;
        p.vy[i] += iy * hit.wp;
        hit.impulse = j + hit.normalImpulse;
        if (hit.wb) b.applyLinearImpulse({x: -ix / UNIT_SCALE, y: -iy / UNIT_SCALE}, at, true);
    }
}
