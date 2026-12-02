import {fitSoftPose} from './soft-transform.js';
import {copy, UNIT_SCALE} from './config.js';
import {pointInverseMass} from './point-pool.js';

const finite = (v, label, low = -1e7, high = 1e7) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < low || v > high) throw Error('软体节点参数无效：' + label);
    return v;
};
const keys = new Set(['x', 'y', 'vx', 'vy', 'mass', 'radius']);
export class SoftNodes {
    constructor(controller) {
        this.controller = controller;
    }
    valid(e) {
        const c = this.controller;
        if (
            c.disposed ||
            c.worlds.get(e.world.id) !== e.world ||
            e.world._softBodies?.entries.get(e.record.id) !== e.record
        )
            throw Error('软体节点操作已取消，对象或网格已改变');
        e.world.softBodies.preflight();
        return e;
    }
    indices(e, selection = 'all') {
        this.valid(e);
        const r = e.record,
            p = e.world.points.pool;
        if (selection === 'all') return Array.from(r.indices.keys());
        if (!Array.isArray(selection) || selection.length > r.indices.length) throw Error('节点选择需要编号或句柄数组');
        const result = selection.map(value => {
            if (typeof value === 'string') {
                const i = p.index(value);
                if (i < 0 || p.owner[i] !== r) throw Error('节点句柄已失效或属于另一个软体');
                return p.ownerIndex[i];
            }
            if (!Number.isInteger(value) || value < 1 || value > r.indices.length)
                throw Error('节点编号应为 1 到节点数量之间的整数');
            return value - 1;
        });
        return [...new Set(result)];
    }
    /**
     * 选节点。能当场选的（矩形、圆、编号）同步返回：钉节点这种事隔一帧就晚了，绳子已经往下掉，
     * 接着钉另一头会选空。只有按造型轮廓选才返回 Promise。
     */
    select(e, selector = 'all', target) {
        this.valid(e);
        if (typeof selector === 'string' && selector !== 'all') {
            try {
                selector = JSON.parse(selector);
            } catch {
                throw Error('节点区域需要 all、编号数组或区域 JSON');
            }
        }
        if (selector === 'all' || Array.isArray(selector)) return this.indices(e, selector);
        if (!selector || typeof selector !== 'object' || Array.isArray(selector)) throw Error('节点区域无效');
        if (selector.type === 'nodes') {
            if (Object.keys(selector).some(k => !['type', 'nodes'].includes(k))) throw Error('未知节点选择参数');
            return this.indices(e, selector.nodes);
        }
        let contains;
        if (selector.type === 'field') {
            if (
                Object.keys(selector).some(k => !['type', 'id', 'world'].includes(k)) ||
                (selector.world !== undefined && selector.world !== e.world.id)
            )
                throw Error('作用区域必须属于软体所在的世界');
            const fields = e.world.fields,
                field = fields.require(String(selector.id)),
                transform = fields.transform(field);
            if (!transform) throw Error('作用区域没有有效的绑定对象');
            contains = (x, y) =>
                field.shapes.some(s =>
                    s.testPoint(transform, {
                        x: x / UNIT_SCALE,
                        y: y / UNIT_SCALE
                    })
                );
        } else {
            if (!['rectangle', 'circle', 'polygon', 'costume', 'capsule'].includes(selector.type))
                throw Error('不支持此节点区域类型');
            const allowed = new Set([
                'type',
                'x',
                'y',
                'width',
                'height',
                'radius',
                'direction',
                'source',
                'threshold',
                'precision',
                'vertices',
                'holes'
            ]);
            for (const key of Object.keys(selector)) if (!allowed.has(key)) throw Error('未知节点区域参数：' + key);
            for (const key of ['x', 'y', 'direction']) if (selector[key] !== undefined) finite(selector[key], key);
            for (const [key, min, max] of [
                ['width', 0.01, 1e5],
                ['height', 0.01, 1e5],
                ['radius', 0.005, 5e4],
                ['threshold', 0, 1],
                ['precision', 0, 20]
            ])
                if (selector[key] !== undefined) finite(selector[key], key, min, max);
            for (const loop of [selector.vertices, ...(selector.holes || [])].filter(Boolean)) {
                if (!Array.isArray(loop) || loop.length < 3 || loop.some(v => !Array.isArray(v) || v.length !== 2))
                    throw Error('节点区域多边形无效');
                for (const v of loop) for (const n of v) finite(n, '区域顶点');
            }
            const region = this.controller.pointGroups.region(selector, target || e.target);
            if (region?.then)
                return region.then(r => {
                    this.valid(e);
                    return this.inside(e, r.contains);
                });
            contains = region.contains;
        }
        return this.inside(e, contains);
    }
    inside(e, contains) {
        const p = e.world.points.pool;
        return [...e.record.indices.keys()].filter(n => contains(p.x[e.record.indices[n]], p.y[e.record.indices[n]]));
    }
    snapshot(e, nodes) {
        this.valid(e);
        const p = e.world.points.pool,
            r = e.record,
            pins = new Map(r.pins.map(pin => [pin.node, pin]));
        return nodes.map(n => {
            const i = r.indices[n],
                pin = pins.get(n);
            return {
                node: n + 1,
                handle: p.handle(i),
                x: p.x[i],
                y: p.y[i],
                vx: p.vx[i],
                vy: p.vy[i],
                mass: p.mass[i],
                radius: p.radius[i],
                fixed: !!p.fixed[i],
                pinBody: pin?.body || '',
                pin: pin ? {node: n, body: pin.body, x: pin.x, y: pin.y} : null
            };
        });
    }
    editingInitial(e) {
        const c = this.controller;
        return c.stopped || c.paused || e.world.paused;
    }
    beforeEdit(e) {
        this.valid(e);
        if (!this.editingInitial(e) && !e.record.initialDefinition)
            e.record.initialDefinition = e.world.softBodies.definition(e.record, false);
    }
    touch(e) {
        e.world.softBodies.contacts.forget(e.record);
        e.world.points.revision++;
        e.world.points.positionRevision++;
        e.world.softBodies.revision++;
        this.controller.requestDraw();
    }
    tear(e, pairs) {
        this.valid(e);
        if (!Array.isArray(pairs)) throw Error('撕裂需要节点对数组');
        const cuts = pairs.map(pair => {
            if (!Array.isArray(pair) || pair.length !== 2) throw Error('每条撕裂连接需要两个节点');
            const indices = this.indices(e, pair);
            if (indices.length !== 2) throw Error('不能撕裂同一个节点');
            return indices;
        });
        const event = e.world.softBodies.tear(e.record.id, cuts);
        if (event) {
            this.controller.requestDraw();
            this.controller.changed();
        }
        return event;
    }
    connections(e, offset = 0, limit = 128) {
        this.valid(e);
        if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 512)
            throw Error('连接查询页大小需要 1 到 512 的整数');
        const r = e.record,
            p = e.world.points.pool,
            faces = new Map(),
            key = (a, b) => Math.min(a, b) + ':' + Math.max(a, b),
            seams = new Set((r.mesh.seams || []).map(pair => key(...pair)));
        for (const t of r.mesh.triangles)
            for (const [a, b] of [
                [t[0], t[1]],
                [t[1], t[2]],
                [t[2], t[0]]
            ])
                faces.set(key(a, b), (faces.get(key(a, b)) || 0) + 1);
        return {
            total: r.mesh.edges.length,
            offset,
            edges: r.mesh.edges.slice(offset, offset + limit).map(([a, b]) => {
                const i = r.indices[a],
                    j = r.indices[b],
                    rest = Math.hypot(r.restNodes[a].x - r.restNodes[b].x, r.restNodes[a].y - r.restNodes[b].y);
                return {
                    nodes: [a + 1, b + 1],
                    handles: [p.handle(i), p.handle(j)],
                    strain: Math.hypot(p.x[i] - p.x[j], p.y[i] - p.y[j]) / rest,
                    tearable: faces.get(key(a, b)) !== 1 && !seams.has(key(a, b)),
                    seam: seams.has(key(a, b))
                };
            }),
            truncated: offset + limit < r.mesh.edges.length
        };
    }
    commit(e) {
        this.valid(e);
        const c = this.controller;
        if (e.target) {
            const rotate = !e.target.rotationStyle || e.target.rotationStyle === 'all around';
            c.softTargets.write(e, fitSoftPose(e.world.softBodies, e.record, e.localRest, e.lastPose, rotate));
        }
        if (this.editingInitial(e)) {
            if (e.target) c.softTargets.recordInitial(e);
            else {
                e.record.initial = e.world.softBodies.states(e.record);
                e.record.initialDefinition = null;
            }
        }
        c.changed();
    }
    patch(e, nodes, input, {commit = true} = {}) {
        this.valid(e);
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !keys.has(k)))
            throw Error('节点属性仅支持 x、y、vx、vy、mass、radius');
        const patch = copy(input);
        for (const [k, v] of Object.entries(patch))
            finite(
                v,
                k,
                k === 'mass' ? 1e-6 : k === 'radius' ? 0.001 : -1e7,
                k === 'mass' ? 1e6 : k === 'radius' ? 2000 : 1e7
            );
        if (!nodes.length || !Object.keys(patch).length) return 0;
        const p = e.world.points.pool;
        if (('vx' in patch || 'vy' in patch) && nodes.some(n => p.fixed[e.record.indices[n]]))
            throw Error('请先解除固定再设置节点速度');
        this.beforeEdit(e);
        const pins = new Map(e.record.pins.map(pin => [pin.node, pin]));
        for (const n of nodes) {
            const i = e.record.indices[n];
            for (const [k, v] of Object.entries(patch)) p[k][i] = v;
            if ('x' in patch || 'y' in patch) this.relocate(e, n, p.x[i], p.y[i], pins);
            p.startVX[i] = p.vx[i];
            p.startVY[i] = p.vy[i];
        }
        this.touch(e);
        if (commit) this.commit(e);
        return nodes.length;
    }
    relocate(e, n, x, y, pins) {
        const r = e.record,
            p = e.world.points.pool,
            i = r.indices[n];
        p.x[i] = p.px[i] = x;
        p.y[i] = p.py[i] = y;
        p.grainDX[i] = p.grainDY[i] = p.dx[i] = p.dy[i] = 0;
        const pin = pins ? pins.get(n) : r.pins.find(pin => pin.node === n);
        if (pin) {
            const local =
                pin.body === '@world'
                    ? {x: x / UNIT_SCALE, y: y / UNIT_SCALE}
                    : pin.record.native.getLocalPoint({
                          x: x / UNIT_SCALE,
                          y: y / UNIT_SCALE
                      });
            pin.x = local.x * UNIT_SCALE;
            pin.y = local.y * UNIT_SCALE;
        }
        const held = r.nodeHolds?.get(n);
        if (held) {
            held.x = x;
            held.y = y;
        }
    }
    move(e, nodes, dx, dy, {initial, commit = true} = {}) {
        this.valid(e);
        finite(dx, '移动 X');
        finite(dy, '移动 Y');
        if (!nodes.length) return 0;
        const p = e.world.points.pool;
        const positions = nodes.map((n, k) => {
            const i = e.record.indices[n],
                x = (initial ? initial[k].x : p.x[i]) + dx,
                y = (initial ? initial[k].y : p.y[i]) + dy;
            finite(x, '节点 X');
            finite(y, '节点 Y');
            return {n, x, y};
        });
        this.beforeEdit(e);
        const pins = new Map(e.record.pins.map(pin => [pin.node, pin]));
        for (const v of positions) this.relocate(e, v.n, v.x, v.y, pins);
        this.touch(e);
        if (commit) this.commit(e);
        return nodes.length;
    }
    pin(e, nodes, body = '@world') {
        this.valid(e);
        const record = body === '@world' ? null : e.world.requireBody(body),
            p = e.world.points.pool,
            selected = new Set(nodes),
            pins = e.record.pins.filter(pin => !selected.has(pin.node)).map(({record, ...pin}) => pin);
        if (!nodes.length) return 0;
        for (const n of nodes) {
            const i = e.record.indices[n],
                point = {
                    x: p.x[i] / UNIT_SCALE,
                    y: p.y[i] / UNIT_SCALE
                },
                q = record ? record.native.getLocalPoint(point) : point;
            pins.push({
                node: n,
                body,
                x: q.x * UNIT_SCALE,
                y: q.y * UNIT_SCALE
            });
        }
        this.beforeEdit(e);
        e.world.softBodies.setPins(e.record.id, pins);
        for (const n of nodes) {
            const i = e.record.indices[n];
            if (p.fixed[i]) p.vx[i] = p.vy[i] = p.startVX[i] = p.startVY[i] = 0;
        }
        this.touch(e);
        this.commit(e);
        return nodes.length;
    }
    unpin(e, nodes) {
        this.valid(e);
        const selected = new Set(nodes),
            pins = e.record.pins.filter(pin => !selected.has(pin.node)),
            count = e.record.pins.length - pins.length;
        if (!count) return 0;
        this.beforeEdit(e);
        e.world.softBodies.setPins(e.record.id, pins);
        this.touch(e);
        this.commit(e);
        return count;
    }
    impulse(e, nodes, x, y) {
        this.valid(e);
        finite(x, '冲量 X');
        finite(y, '冲量 Y');
        const p = e.world.points.pool,
            free = nodes.filter(n => pointInverseMass(p, e.record.indices[n]) > 0),
            mass = free.reduce((v, n) => v + p.mass[e.record.indices[n]], 0);
        if (nodes.length && !mass) throw Error('选中节点全部固定，无法施加冲量');
        if (!mass) return 0;
        const vx = x / mass,
            vy = y / mass;
        for (const n of free) {
            const i = e.record.indices[n];
            finite(p.vx[i] + vx, '节点 X 速度');
            finite(p.vy[i] + vy, '节点 Y 速度');
        }
        this.beforeEdit(e);
        for (const n of free) {
            const i = e.record.indices[n];
            p.vx[i] += vx;
            p.vy[i] += vy;
            p.startVX[i] = p.vx[i];
            p.startVY[i] = p.vy[i];
        }
        this.touch(e);
        this.commit(e);
        return free.length;
    }
    hold(e, nodes) {
        this.valid(e);
        const initial = this.snapshot(e, nodes),
            r = e.record,
            selected = new Set(nodes),
            anchors = new Map(r.pins.filter(pin => selected.has(pin.node)).map(pin => [pin.node, pin.record]));
        r.nodeHolds ||= new Map();
        for (let k = 0; k < nodes.length; k++) r.nodeHolds.set(nodes[k], {...initial[k], node: nodes[k]});
        e.world.softBodies.refreshFixed(r);
        return {entry: e, nodes, initial, anchors};
    }
    release(drag, cancel = false) {
        const {entry: e, nodes, initial} = drag;
        if (e.world._softBodies?.entries.get(e.record.id) !== e.record) return;
        if (cancel) {
            const p = e.world.points.pool,
                selected = new Set(nodes);
            e.record.pins = e.record.pins.filter(pin => !selected.has(pin.node));
            for (let k = 0; k < nodes.length; k++) {
                const n = nodes[k],
                    state = initial[k],
                    i = e.record.indices[n];
                this.relocate(e, n, state.x, state.y);
                p.vx[i] = state.vx;
                p.vy[i] = state.vy;
                if (
                    state.pin &&
                    (state.pin.body === '@world' || e.world.bodies.get(state.pin.body) === drag.anchors.get(n))
                )
                    e.record.pins.push({
                        ...state.pin,
                        record: state.pin.body === '@world' ? null : e.world.bodies.get(state.pin.body)
                    });
            }
        }
        for (const n of nodes) e.record.nodeHolds?.delete(n);
        e.world.softBodies.refreshFixed(e.record);
        this.touch(e);
        if (drag.moved !== false) this.commit(e);
    }
}
