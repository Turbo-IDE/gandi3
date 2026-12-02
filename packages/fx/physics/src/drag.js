// 作品运行时在舞台上用鼠标拖物理物体。舞台（gandi-gui stage/stageInput.ts）开始拖角色之前先问
// runtime.stageDragHandlers，这里接手的话舞台就不再按角色拖：刚体挂一个拖拽关节，软体和绳拉住
// 按下处附近的节点。都是按物理拖的，会撞开别的东西，松手后保留速度，可以甩出去。
import {AABB, MouseJoint} from 'planck';
import {UNIT_SCALE} from './config.js';
import {pointInverseMass} from './point-pool.js';

// 软体/绳：按下处离最近节点多远以内算抓住（舞台单位），和一次抓住的节点范围
const REACH = 12;
const GRIP = 14;
// 拖着的节点一个子步最多挪这么远：鼠标甩得再快，节点也是一段段追过去，不会一下被拽穿平台、墙，
// 把网格扯成横跨两边的一团
const MAX_STEP = 10;

class BodyDrag {
    constructor(world, record, x, y) {
        const b = record.native;
        this.world = world;
        this.record = record;
        const g = Math.hypot(world.config.gravityX, world.config.gravityY) / UNIT_SCALE || 9.8;
        this.joint = world.engine.createJoint(
            new MouseJoint(
                {maxForce: b.getMass() * Math.max(g, 9.8) * 60, frequencyHz: 5, dampingRatio: 0.7},
                world.ground,
                b,
                {x: x / UNIT_SCALE, y: y / UNIT_SCALE}
            )
        );
        b.setAwake(true);
    }
    alive() {
        return !this.world.disposed && this.world.bodies.get(this.record.id) === this.record && this.joint;
    }
    move(x, y) {
        if (!this.alive()) return;
        this.joint.setTarget({x: x / UNIT_SCALE, y: y / UNIT_SCALE});
        this.record.native.setAwake(true);
    }
    end() {
        if (this.alive()) this.world.engine.destroyJoint(this.joint);
        this.joint = null;
    }
}

class NodeDrag {
    constructor(world, record, grip, x, y) {
        this.world = world;
        this.record = record;
        this.grip = grip; // [{node, dx, dy, weight}]
        this.x = x;
        this.y = y;
        this.system = world.points;
        this.system.drags.add(this);
    }
    alive() {
        return !this.world.disposed && this.world._softBodies?.entries.get(this.record.id) === this.record;
    }
    move(x, y) {
        this.x = x;
        this.y = y;
    }
    // 每轮点迭代拉一次：整个子步合起来把抓住的节点拉到鼠标处的大约一半，边拉边被网格拖住才有弹性
    solve(p, iterations) {
        if (!this.alive()) return this.end();
        const k = 1 - Math.pow(0.5, 1 / iterations),
            limit = MAX_STEP / iterations;
        for (const {node, dx, dy, weight} of this.grip) {
            const i = this.record.indices[node];
            if (i === undefined || !p.active[i] || !pointInverseMass(p, i)) continue;
            let mx = (this.x + dx - p.x[i]) * k * weight,
                my = (this.y + dy - p.y[i]) * k * weight;
            const d = Math.hypot(mx, my);
            if (d > limit) {
                mx *= limit / d;
                my *= limit / d;
            }
            p.x[i] += mx;
            p.y[i] += my;
        }
    }
    end() {
        this.system.drags.delete(this);
    }
}

const inside = (p, record, x, y) => {
    for (const [a, b, c] of record.mesh.triangles) {
        const [ia, ib, ic] = [record.indices[a], record.indices[b], record.indices[c]];
        const d1 = (x - p.x[ib]) * (p.y[ia] - p.y[ib]) - (p.x[ia] - p.x[ib]) * (y - p.y[ib]),
            d2 = (x - p.x[ic]) * (p.y[ib] - p.y[ic]) - (p.x[ib] - p.x[ic]) * (y - p.y[ic]),
            d3 = (x - p.x[ia]) * (p.y[ic] - p.y[ia]) - (p.x[ic] - p.x[ia]) * (y - p.y[ia]);
        if (!((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0))) return true;
    }
    return false;
};

export class StageDrag {
    constructor(controller) {
        this.controller = controller;
        this.session = null;
        this.handler = input => this.begin(input);
        const runtime = controller.runtime;
        if (runtime) (runtime.stageDragHandlers ||= new Set()).add(this.handler);
    }
    /** 舞台问：这里按下去要不要由物理来拖。x、y 是舞台坐标；editor 是编辑器里（不是全屏/发布）。 */
    begin({x, y, editor}) {
        const c = this.controller;
        if (c.disposed || !c.running || !Number.isFinite(x) || !Number.isFinite(y)) return null;
        this.cancel();
        for (const world of c.worlds.values()) {
            const mode = world.config.mouseDrag;
            if (!world.config.enabled || mode === 'off' || (mode === 'editor' && !editor)) continue;
            const drag = this.grabBody(world, x, y) || this.grabNodes(world, x, y);
            if (drag) {
                const session = {
                    move: (mx, my) => Number.isFinite(mx) && Number.isFinite(my) && drag.move(mx, my),
                    end: () => {
                        drag.end();
                        if (this.session === session) this.session = null;
                    },
                    drag
                };
                return (this.session = session);
            }
        }
        return null;
    }
    grabBody(world, x, y) {
        const point = {x: x / UNIT_SCALE, y: y / UNIT_SCALE},
            r = 0.5 / UNIT_SCALE;
        let found = null;
        world.engine.queryAABB(
            new AABB({x: point.x - r, y: point.y - r}, {x: point.x + r, y: point.y + r}),
            fixture => {
                const data = fixture.getUserData(),
                    b = fixture.getBody();
                if (fixture.isSensor() || data?.chain || b.getType() !== 'dynamic' || !fixture.testPoint(point))
                    return true;
                const record = world.bodies.get(data?.bodyId);
                if (!record || record.native !== b) return true;
                found = record;
                return false;
            }
        );
        return found && new BodyDrag(world, found, x, y);
    }
    grabNodes(world, x, y) {
        const soft = world._softBodies;
        if (!soft?.entries.size) return null;
        const p = world.points.pool;
        let best = null;
        for (const record of soft.entries.values()) {
            if (!record.config.enabled) continue;
            let nearest = -1,
                distance = Infinity;
            record.indices.forEach((i, n) => {
                const d = Math.hypot(p.x[i] - x, p.y[i] - y);
                if (d < distance) {
                    distance = d;
                    nearest = n;
                }
            });
            if (nearest < 0) continue;
            if (
                distance > REACH + p.radius[record.indices[nearest]] &&
                !(record.mesh.triangles.length && inside(p, record, x, y))
            )
                continue;
            if (!best || distance < best.distance) best = {record, nearest, distance};
        }
        if (!best) return null;
        const {record, nearest} = best,
            grip = [];
        record.indices.forEach((i, n) => {
            const dx = p.x[i] - x,
                dy = p.y[i] - y,
                d = Math.hypot(dx, dy);
            if (n === nearest || d <= GRIP)
                grip.push({node: n, dx, dy, weight: n === nearest ? 1 : Math.max(0.3, 1 - d / GRIP)});
        });
        return new NodeDrag(world, record, grip, x, y);
    }
    cancel() {
        this.session?.end();
        this.session = null;
    }
    dispose() {
        this.cancel();
        this.controller.runtime?.stageDragHandlers?.delete(this.handler);
    }
}
