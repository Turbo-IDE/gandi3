import {bool, normalizeShape, name as config_name, number, copy, merge, maskBits, UNIT_SCALE} from './config.js';
import {shapePieces, planckShape} from './geometry.js';
import {Transform, AABB, testOverlap, Rot} from 'planck';

const kinds = ['force', 'attract', 'repel', 'vortex', 'damping'];
const fieldTargetKeys = ['affectRigid', 'affectSoft', 'affectGranular', 'affectFluid'];
export function normalizeField(v = {}) {
    if (v.kind !== undefined && !kinds.includes(v.kind)) throw Error('未知作用场类型');
    const targets = {};
    for (const key of fieldTargetKeys) {
        if (v[key] !== undefined && ![true, false, 'true', 'false', 1, 0, '1', '0'].includes(v[key]))
            throw Error('作用区域对象开关无效：' + key);
        targets[key] = bool(v[key], true);
    }
    const shape = normalizeShape(v.shape || {type: 'circle', radius: 100});
    if (shape.type === 'edge') throw Error('作用区域需要有面积的形状');
    return {
        id: config_name(v.id, 'field'),
        name: config_name(v.name, v.id || '作用区域'),
        enabled: bool(v.enabled, true),
        ...targets,
        kind: v.kind || 'force',
        shape,
        x: number(v.x, 0),
        y: number(v.y, 0),
        direction: number(v.direction, 90),
        follow: String(v.follow || '@world'),
        layers: copy(v.layers ?? 'all'),
        forceX: number(v.forceX, 100),
        forceY: number(v.forceY, 0),
        strength: number(v.strength, 100, 0, 1e9),
        falloff: number(v.falloff, 0, 0, 8),
        range: number(v.range, 100, 0.001, 1e6),
        damping: number(v.damping, 1, 0, 100)
    };
}
export class FieldSystem {
    constructor(world) {
        this.world = world;
        this.entries = new Map();
    }
    create(input, contours = {}) {
        const c = normalizeField(input);
        if (this.entries.has(c.id)) throw Error('作用区域 ID 已存在');
        if (this.entries.size >= 256) throw Error('作用区域数量超过预算');
        const entry = this.prepare(c, contours);
        this.entries.set(c.id, entry);
        return entry;
    }
    prepare(c, contours) {
        if (c.follow !== '@world') this.world.requireBody(c.follow);
        const pieces = shapePieces(c.shape, {scaleX: 1, scaleY: 1}, contours[c.shape.id]);
        if (!pieces.length) throw Error('作用区域为空');
        return {id: c.id, config: c, contours, pieces, shapes: pieces.map(planckShape)};
    }
    update(id, patch, contours) {
        const old = this.require(id),
            c = normalizeField(merge(old.config, patch));
        if (c.id !== id) throw Error('不能修改现有作用区域 ID');
        const entry = this.prepare(c, contours || old.contours);
        if (old.runtime) entry.runtime = true;
        if (old.authored) entry.authored = old.authored;
        this.entries.set(id, entry);
        return entry;
    }
    require(id) {
        const e = this.entries.get(id);
        if (!e) throw Error('找不到作用区域');
        return e;
    }
    remove(id) {
        return this.entries.delete(id);
    }
    transform(entry) {
        const c = entry.config,
            p = {x: c.x / UNIT_SCALE, y: c.y / UNIT_SCALE},
            parent = c.follow === '@world' ? null : this.world.bodies.get(c.follow)?.native;
        if (c.follow !== '@world' && !parent) return null;
        return new Transform(
            parent ? parent.getWorldPoint(p) : p,
            ((90 - c.direction) * Math.PI) / 180 + (parent?.getAngle() || 0)
        );
    }
    query(id) {
        const e = this.require(id),
            transform = this.transform(e),
            found = new Set(),
            mask = maskBits(e.config.layers);
        if (!transform) return [];
        for (const region of e.shapes) {
            const box = new AABB();
            region.computeAABB(box, transform, 0);
            this.world.engine.queryAABB(box, fixture => {
                const data = fixture.getUserData(),
                    body = this.world.bodies.get(data?.bodyId);
                if (!body || data.chain || !(fixture.getFilterCategoryBits() & mask)) return true;
                if (found.has(body.id)) return true;
                const shape = fixture.getShape();
                for (let i = 0; i < shape.getChildCount(); i++)
                    if (testOverlap(region, 0, shape, i, transform, fixture.getBody().getTransform())) {
                        found.add(body.id);
                        break;
                    }
                return true;
            });
        }
        return [...found];
    }
    contains(id, x, y) {
        const e = this.require(id),
            transform = this.transform(e);
        return (
            !!transform &&
            e.shapes.some(s =>
                s.testPoint(transform, {
                    x: x / UNIT_SCALE,
                    y: y / UNIT_SCALE
                })
            )
        );
    }
    acceleration(id, x, y, vx, vy, mass = 1) {
        const e = this.require(id),
            c = e.config,
            t = this.transform(e);
        if (!t || !c.enabled) return [0, 0];
        const dx = x - t.p.x * UNIT_SCALE,
            dy = y - t.p.y * UNIT_SCALE,
            d = Math.hypot(dx, dy),
            falloff = Math.pow(Math.max(0, 1 - d / c.range), c.falloff);
        if (c.kind === 'force') {
            const v = Rot.mulVec2(t.q, {x: c.forceX, y: c.forceY});
            return [v.x / mass, v.y / mass];
        }
        if (c.kind === 'damping') return [-vx * c.damping, -vy * c.damping];
        if (d < 1e-9) return [0, 0];
        const force = (c.strength * falloff) / (d * mass),
            sign = c.kind === 'attract' ? -1 : 1;
        return c.kind === 'vortex' ? [-dy * force, dx * force] : [dx * force * sign, dy * force * sign];
    }
    apply(dt) {
        for (const e of this.entries.values()) {
            if (!e.config.enabled || !e.config.affectRigid) continue;
            for (const id of this.query(e.id)) {
                const b = this.world.requireBody(id).native;
                if (b.getType() !== 'dynamic' || !b.isActive()) continue;
                const center = b.getWorldCenter(),
                    v = b.getLinearVelocity(),
                    mass = b.getMass();
                if (e.config.kind === 'damping') {
                    const scale = Math.expm1(-e.config.damping * dt) * mass;
                    b.applyLinearImpulse({x: v.x * scale, y: v.y * scale}, center, true);
                } else {
                    const [ax, ay] = this.acceleration(
                        e.id,
                        center.x * UNIT_SCALE,
                        center.y * UNIT_SCALE,
                        v.x * UNIT_SCALE,
                        v.y * UNIT_SCALE,
                        mass
                    );
                    b.applyForce(
                        {
                            x: (ax * mass) / UNIT_SCALE,
                            y: (ay * mass) / UNIT_SCALE
                        },
                        center,
                        true
                    );
                }
            }
        }
    }
    // authored：只要运行前就有的区域，用运行前的配置（运行时建的、改的不进初始状态）
    snapshot({authored = false} = {}) {
        return [...this.entries.values()]
            .filter(e => !authored || !e.runtime)
            .map(e => ({...copy((authored && e.authored) || e.config), contours: copy(e.contours)}));
    }
    clear() {
        this.entries.clear();
    }
}
