import {UNIT_SCALE} from './config.js';
import {DynamicTree, AABB, Transform} from 'planck';

const capture = body => {
    const p = body.getWorldCenter(),
        local = body.getLocalCenter();
    return {
        cx: p.x * UNIT_SCALE,
        cy: p.y * UNIT_SCALE,
        angle: body.getAngle(),
        lx: local.x * UNIT_SCALE,
        ly: local.y * UNIT_SCALE
    };
};
const poseAt = (a, b, t) => {
    const angle = a.angle + (b.angle - a.angle) * t,
        co = Math.cos(angle),
        si = Math.sin(angle);
    return {
        x: a.cx + (b.cx - a.cx) * t - co * a.lx + si * a.ly,
        y: a.cy + (b.cy - a.cy) * t - si * a.lx - co * a.ly,
        angle
    };
};

// A separate dynamic tree contains only fixtures that actually moved during
// this solver substep. Its swept bounds include rotational arcs, unlike an
// endpoint-only AABB. No point-by-body full scan is introduced.
export class MovingFixtures {
    constructor(world) {
        this.world = world;
        this.starts = new Map();
        this.motions = new Map();
        this.entries = new Map();
        this.tree = new DynamicTree();
        this.geometry = new WeakMap();
        this.visits = 0;
        this.maximum = 200000;
        this.queryMaximum = 128;
        this.queries = 0;
    }
    capture() {
        this.starts.clear();
        if (!this.world._points?.pool.count) return;
        for (const record of this.world.bodies.values()) {
            const b = record.native;
            if (b.isActive() && b.getType() !== 'static') this.starts.set(b, capture(b));
        }
    }
    shape(fixture, local) {
        let result = this.geometry.get(fixture);
        if (result && result.lx === local.lx && result.ly === local.ly) return result;
        const shape = fixture.getShape(),
            type = shape.getType();
        let vertices,
            extra = 0;
        if (type === 'circle') {
            vertices = [shape.getCenter()];
            extra = shape.getRadius() * UNIT_SCALE;
        } else if (type === 'polygon') vertices = shape.m_vertices;
        else if (type === 'edge') vertices = [shape.m_vertex1, shape.m_vertex2];
        else return null;
        const rotationRadius = Math.max(
            ...vertices.map(v => Math.hypot(v.x * UNIT_SCALE - local.lx, v.y * UNIT_SCALE - local.ly))
        );
        result = {rotationRadius, radius: rotationRadius + extra, lx: local.lx, ly: local.ly};
        this.geometry.set(fixture, result);
        return result;
    }
    begin() {
        this.motions.clear();
        this.visits = this.queries = 0;
        this.exhausted = false;
        const present = new Set();
        for (const [body, start] of this.starts) {
            if (!body.isActive()) continue;
            const end = capture(body);
            if (start.cx === end.cx && start.cy === end.cy && start.angle === end.angle) continue;
            const motion = {start, end};
            this.motions.set(body, motion);
            for (let fixture = body.getFixtureList(); fixture; fixture = fixture.getNext()) {
                const geometry = this.shape(fixture, start);
                if (!geometry) continue;
                let bounds;
                if (start.angle !== end.angle && geometry.rotationRadius > 0) {
                    const r = geometry.radius;
                    bounds = new AABB(
                        {
                            x: (Math.min(start.cx, end.cx) - r) / UNIT_SCALE,
                            y: (Math.min(start.cy, end.cy) - r) / UNIT_SCALE
                        },
                        {
                            x: (Math.max(start.cx, end.cx) + r) / UNIT_SCALE,
                            y: (Math.max(start.cy, end.cy) + r) / UNIT_SCALE
                        }
                    );
                } else {
                    const first = poseAt(start, end, 0),
                        last = poseAt(start, end, 1),
                        a = new AABB(),
                        b = new AABB();
                    fixture.getShape().computeAABB(
                        a,
                        Transform(
                            {
                                x: first.x / UNIT_SCALE,
                                y: first.y / UNIT_SCALE
                            },
                            first.angle
                        ),
                        0
                    );
                    fixture.getShape().computeAABB(
                        b,
                        Transform(
                            {
                                x: last.x / UNIT_SCALE,
                                y: last.y / UNIT_SCALE
                            },
                            last.angle
                        ),
                        0
                    );
                    bounds = new AABB(
                        {x: Math.min(a.lowerBound.x, b.lowerBound.x), y: Math.min(a.lowerBound.y, b.lowerBound.y)},
                        {x: Math.max(a.upperBound.x, b.upperBound.x), y: Math.max(a.upperBound.y, b.upperBound.y)}
                    );
                }
                const old = this.entries.get(fixture);
                if (old !== undefined) this.tree.moveProxy(old, bounds, {x: 0, y: 0});
                else this.entries.set(fixture, this.tree.createProxy(bounds, fixture));
                present.add(fixture);
            }
        }
        for (const [fixture, id] of this.entries)
            if (!present.has(fixture)) {
                this.tree.destroyProxy(id);
                this.entries.delete(fixture);
            }
    }
    query(bounds, visit) {
        this.tree.query(bounds, id => visit(this.tree.getUserData(id)));
    }
    forget(body) {
        this.starts.delete(body);
        this.motions.delete(body);
        for (const [fixture, id] of this.entries)
            if (fixture.getBody() === body) {
                this.tree.destroyProxy(id);
                this.entries.delete(fixture);
            }
    }
    sweep(fixture, x0, y0, x1, y1, radius, staticSweep, distance) {
        const motion = this.motions.get(fixture.getBody());
        if (!motion) return null;
        // 预算用完不再做连续碰撞，交给终点位置的普通投影（极少数点可能擦过薄边），不抛异常
        if (++this.visits > this.maximum) {
            this.exhausted = true;
            return null;
        }
        this.queries++;
        const {start, end} = motion,
            dx = x1 - x0,
            dy = y1 - y0,
            bx = end.cx - start.cx,
            by = end.cy - start.cy,
            da = end.angle - start.angle,
            geometry = this.shape(fixture, start);
        if (!da || !geometry.rotationRadius) {
            const hit = staticSweep(fixture, x0 + bx, y0 + by, x1, y1, radius);
            return (
                hit && {
                    ...hit,
                    x: x0 + bx + (dx - bx) * hit.t,
                    y: y0 + by + (dy - by) * hit.t,
                    separating: (dx - bx) * hit.nx + (dy - by) * hit.ny
                }
            );
        }
        // Signed distance to a rigid shape is Lipschitz with this relative-motion
        // bound. Advancing by gap/bound cannot jump over an intervening contact.
        const speed = Math.hypot(dx - bx, dy - by) + Math.abs(da) * geometry.rotationRadius,
            tolerance = Math.max(1e-7, Math.min(0.001, radius * 0.001));
        let t = 0,
            last = null;
        const contactAt = ({pose, px, py, hit}) => {
            const co = Math.cos(pose.angle),
                si = Math.sin(pose.angle),
                local = {
                    x: ((px - pose.x) * co + (py - pose.y) * si) / UNIT_SCALE,
                    y: (-(px - pose.x) * si + (py - pose.y) * co) / UNIT_SCALE
                },
                normal = {x: hit.nx * co + hit.ny * si, y: -hit.nx * si + hit.ny * co},
                body = fixture.getBody(),
                at = body.getWorldPoint(local),
                n = body.getWorldVector(normal),
                cx = start.cx + bx * t,
                cy = start.cy + by * t;
            return {
                t,
                distance: hit.distance,
                nx: n.x,
                ny: n.y,
                x: at.x * UNIT_SCALE,
                y: at.y * UNIT_SCALE,
                separating: (dx - bx + da * (py - cy)) * hit.nx + (dy - by - da * (px - cx)) * hit.ny
            };
        };
        for (let iteration = 0; iteration < this.queryMaximum; iteration++) {
            if (++this.visits > this.maximum) {
                this.exhausted = true;
                return null;
            }
            const pose = poseAt(start, end, t),
                px = x0 + dx * t,
                py = y0 + dy * t,
                hit = distance(fixture, px, py, pose);
            if (!hit) return null;
            const gap = hit.distance - radius;
            last = {pose, px, py, hit};
            if (gap <= tolerance) return contactAt(last);
            if (!speed || gap > speed * (1 - t) + tolerance) return null;
            const next = t + (gap - tolerance * 0.5) / speed;
            if (next > 1) return null;
            if (next === t) break;
            t = next;
        }
        // 没在迭代上限内收敛（转得极快）：按最后逼近到的位置算接触，保守地挡住，不抛异常
        return last ? contactAt(last) : null;
    }
    clear() {
        this.starts.clear();
        this.motions.clear();
        this.entries.clear();
        this.tree = new DynamicTree();
        this.geometry = new WeakMap();
    }
}
