import {SoftContacts} from './soft-contacts.js';
import {
    normalizeSoftConfig,
    validateSoftMesh,
    normalizeSoftPins,
    SOFT_LIMITS,
    softPointConfig,
    ropeMesh,
    gridMesh
} from './soft-config.js';
import {normalizeSoftBinding, serializeSoftBinding} from './soft-binding.js';
import {sameSoftTarget} from './target-reference.js';
import {softConstraints, tearMesh, edgeKey} from './soft-tear.js';
import {solveStretch, solveArea, solveBend, solveBodyPin} from './soft-constraints.js';
import {copy, merge, UNIT_SCALE} from './config.js';

const nodeState = (node, defaults) => {
    if (!node || typeof node !== 'object' || node.x === undefined || node.y === undefined)
        throw Error('软体节点状态无效');
    const out = {};
    for (const k of ['x', 'y', 'vx', 'vy', 'mass', 'radius']) {
        const value = node[k] ?? defaults[k] ?? 0;
        if (
            typeof value !== 'number' ||
            !Number.isFinite(value) ||
            Math.abs(value) > 1e9 ||
            (k === 'radius' && value > 2000) ||
            (k === 'mass' && value > 1e6) ||
            (['mass', 'radius'].includes(k) && value <= 0)
        )
            throw Error('软体节点状态无效：' + k);
        out[k] = value;
    }
    return out;
};

export class SoftSystem {
    constructor(world) {
        this.world = world;
        this.points = world.points;
        this.points.structures = this;
        this.entries = new Map();
        this.revision = 0;
        this.constraints = 0;
        this.contacts = new SoftContacts(this);
    }
    prepare(input, nested = false) {
        const config = normalizeSoftConfig(input.config || input),
            mesh = validateSoftMesh(input.mesh),
            pins = normalizeSoftPins(input.pins || [], mesh.nodes);
        if (config.kind === 'rope') {
            if (mesh.triangles.length) throw Error('软绳网格不能包含三角形面');
            const degree = new Uint16Array(mesh.nodes.length);
            for (const [a, b] of mesh.edges) {
                degree[a]++;
                degree[b]++;
            }
            if (degree.some(n => n > 2)) throw Error('软绳网格不能包含分叉节点');
        }
        const states = key => {
            if (input[key] !== undefined && (!Array.isArray(input[key]) || input[key].length !== mesh.nodes.length))
                throw Error('软体快照节点数量不匹配');
            return (input[key] || mesh.nodes).map(node => nodeState(node, {mass: config.mass, radius: config.radius}));
        };
        const restNodes =
            input.restNodes === undefined ? mesh.nodes : validateSoftMesh({...mesh, nodes: input.restNodes}).nodes;
        if (restNodes.length !== mesh.nodes.length) throw Error('软体静止形状节点数量不匹配');
        const binding = normalizeSoftBinding(input.binding);
        let initialDefinition = null;
        if (input.initialDefinition) {
            if (nested) throw Error('软体初始定义不能递归嵌套');
            const v = this.prepare(input.initialDefinition, true);
            if (v.config.id !== config.id) throw Error('软体初始定义 ID 不匹配');
            if (Boolean(v.binding) !== Boolean(binding) || (v.binding && !sameSoftTarget(v.binding, binding)))
                throw Error('软体初始定义引用了不同角色');
            initialDefinition = {config: v.config, mesh: v.mesh, pins: v.pins, initial: v.initial, binding: v.binding};
        }
        return {
            config,
            mesh,
            restNodes,
            binding,
            initialDefinition,
            pins,
            initial: states('initial'),
            state: input.state ? states('state') : states('initial')
        };
    }
    validateSaved(saved, otherPoints = 0, bodyIds = null, otherGroups = []) {
        if (!Array.isArray(saved) || saved.length > SOFT_LIMITS.bodies) throw Error('软体数量超过预算');
        const result = saved.map(v => this.prepare(v));
        if (new Set(result.map(v => v.config.id)).size !== result.length) throw Error('软体 ID 重复');
        if (result.reduce((n, v) => n + v.mesh.nodes.length, otherPoints) > this.points.pool.maximum)
            throw Error('软体与液体总节点数量超过预算');
        if (
            result.reduce((n, v) => n + v.mesh.edges.length + v.mesh.bends.length + v.mesh.triangles.length, 0) >
            SOFT_LIMITS.constraints
        )
            throw Error('软体约束数量超过预算');
        if (result.length + otherGroups.length > 128) throw Error('软体与液体组总数超过预算');
        for (const v of result) {
            if (bodyIds?.has(v.config.id) || otherGroups.includes('soft:' + v.config.id))
                throw Error('软体 ID 与已保存对象冲突');
            if (bodyIds)
                for (const pin of v.pins)
                    if (pin.body !== '@world' && !bodyIds.has(pin.body)) throw Error('保存的软体固定对象不存在');
        }
        return result;
    }
    create(input) {
        const v = this.prepare(input),
            c = v.config,
            p = this.points.pool;
        if (this.entries.has(c.id) || this.world.bodies.has(c.id) || this.points.groups.has('soft:' + c.id))
            throw Error('软体 ID 已存在');
        const count = v.mesh.edges.length + v.mesh.triangles.length + v.mesh.bends.length;
        if (
            this.entries.size >= SOFT_LIMITS.bodies ||
            v.mesh.nodes.length > p.freeCount ||
            this.constraints + count > SOFT_LIMITS.constraints
        )
            throw Error('软体节点或约束数量超过预算');
        for (const pin of v.pins) if (pin.body !== '@world') this.world.requireBody(pin.body);
        const record = {
            id: c.id,
            config: c,
            mesh: v.mesh,
            restNodes: v.restNodes,
            binding: v.binding,
            initialDefinition: v.initialDefinition,
            topologyRevision: 0,
            initial: v.initial,
            indices: new Int32Array(v.mesh.nodes.length).fill(-1),
            generations: new Uint32Array(v.mesh.nodes.length),
            pins: [],
            edges: [],
            areas: [],
            bends: [],
            adjacent: new Set(),
            count,
            releasing: false,
            invalid: false
        };
        record.excludePair = (a, b) =>
            !record.config.selfCollision ||
            record.adjacent.has(Math.min(a, b) * record.indices.length + Math.max(a, b));
        record.ignoresBody = (node, id) => record.pins.some(pin => pin.node === node && pin.body === id);
        record.pointRemoved = () => {
            if (!record.releasing) this.remove(record.id);
        };
        record.groupCleared = record.groupRemoved = () => {
            if (!record.releasing) this.remove(record.id);
        };
        const group = this.points.createGroup(softPointConfig(c));
        record.group = group.id;
        group.structure = record;
        group.members.add(record);
        try {
            for (let n = 0; n < v.state.length; n++) {
                const handle = this.points.add(group.id, v.state[n], {owner: record, index: n}),
                    i = p.index(handle);
                record.indices[n] = i;
                record.generations[n] = p.generation[i];
            }
            Object.assign(record, softConstraints(v.mesh, v.restNodes, c));
            record.pins = v.pins.map(pin => ({
                ...pin,
                record: pin.body === '@world' ? null : this.world.requireBody(pin.body)
            }));
            this.entries.set(c.id, record);
            this.constraints += count;
            this.revision++;
            this.refreshFixed(record);
            return record;
        } catch (error) {
            record.releasing = true;
            this.points.removeGroup(group.id);
            throw error;
        }
    }
    rope(config, geometry) {
        return this.create({...config, kind: 'rope', mesh: ropeMesh(geometry)});
    }
    grid(config, geometry) {
        return this.create({...config, mesh: gridMesh(geometry)});
    }
    require(id) {
        const e = this.entries.get(id);
        if (!e) throw Error('软体不存在');
        return e;
    }
    remove(id, {notify = true} = {}) {
        const e = this.entries.get(id);
        if (!e) return false;
        e.releasing = true;
        this.contacts.forget(e);
        this.entries.delete(id);
        this.constraints -= e.count;
        if (this.points.groups.has(e.group)) this.points.removeGroup(e.group);
        this.revision++;
        if (notify) this.world.onSoftRemoved?.(e);
        return true;
    }
    replace(id, input, {preserveInitial = false} = {}) {
        const old = this.require(id),
            v = this.prepare(input);
        if (v.config.id !== id) throw Error('不能修改软体 ID');
        if (
            v.mesh.nodes.length > this.points.pool.freeCount + old.indices.length ||
            this.constraints - old.count + v.mesh.edges.length + v.mesh.triangles.length + v.mesh.bends.length >
                SOFT_LIMITS.constraints
        )
            throw Error('软体重建超过节点或约束预算');
        for (const pin of v.pins) if (pin.body !== '@world') this.world.requireBody(pin.body);
        const initial = preserveInitial ? this.definition(old, false) : v.initialDefinition,
            backup = this.definition(old, true);
        this.remove(id, {notify: false});
        try {
            const next = this.create({...v, initialDefinition: initial});
            next.topologyRevision = old.topologyRevision + 1;
            if (old.runtime) next.runtime = true;
            if (old.authored) next.authored = old.authored;
            return next;
        } catch (error) {
            error.restoredRecord = this.create(backup);
            throw error;
        }
    }
    suspend(id, reason) {
        const e = this.require(id);
        e.suspended = reason || '';
        this.points.require(e.group).config.enabled = e.config.enabled && !e.suspended;
    }
    clear() {
        for (const id of [...this.entries.keys()]) this.remove(id);
    }
    detachBody(id) {
        for (const e of this.entries.values()) {
            if (e.initialDefinition) e.initialDefinition.pins = e.initialDefinition.pins.filter(p => p.body !== id);
            if (e.pins.some(p => p.body === id)) {
                e.pins = e.pins.filter(p => p.body !== id);
                this.refreshFixed(e);
                this.revision++;
            }
        }
    }
    setPins(id, pins) {
        const e = this.require(id),
            next = normalizeSoftPins(pins, this.states(e), this.world).map(pin => ({
                ...pin,
                record: pin.body === '@world' ? null : this.world.requireBody(pin.body)
            }));
        e.pins = next;
        this.refreshFixed(e);
        this.revision++;
    }
    refreshFixed(e) {
        const p = this.points.pool;
        for (const i of e.indices) if (i >= 0) p.fixed[i] = 0;
        for (const pin of e.pins) {
            const i = e.indices[pin.node];
            if (
                i >= 0 &&
                (pin.body === '@world' ||
                    pin.record.native.getType() !== 'dynamic' ||
                    !pin.record.native.isActive() ||
                    !e.config.bidirectional)
            )
                p.fixed[i] = 1;
        }
        for (const n of e.nodeHolds?.keys() || []) p.fixed[e.indices[n]] = 1;
    }
    // 节点句柄失效（点被别处删掉了）的软体没法再解：删掉它并报一次错，其他软体、刚体照常跑
    preflight() {
        const p = this.points.pool;
        for (const e of [...this.entries.values()])
            if (e.invalid || e.indices.some((i, n) => p.slot[i] < 0 || p.generation[i] !== e.generations[n])) {
                this.world.report?.(Error('软体节点句柄已失效，请删除或重建软体：' + e.config.name));
                this.remove(e.id);
            }
    }
    beginStep() {
        this.preflight();
        this.contacts.begin();
        const p = this.points.pool;
        for (const e of this.entries.values()) {
            this.refreshFixed(e);
            for (const list of [e.edges, e.areas, e.bends]) for (const c of list) c.lambda = 0;
            if (!e.config.enabled || e.suspended) continue;
            for (const pin of e.pins) {
                const i = e.indices[pin.node];
                if (!p.fixed[i]) continue;
                if (pin.body === '@world') {
                    p.x[i] = pin.x;
                    p.y[i] = pin.y;
                    p.vx[i] = p.vy[i] = 0;
                } else {
                    const b = pin.record.native,
                        at = b.getWorldPoint({
                            x: pin.x / UNIT_SCALE,
                            y: pin.y / UNIT_SCALE
                        }),
                        v = b.getLinearVelocityFromWorldPoint(at);
                    p.x[i] = at.x * UNIT_SCALE;
                    p.y[i] = at.y * UNIT_SCALE;
                    p.vx[i] = b.isActive() ? v.x * UNIT_SCALE : 0;
                    p.vy[i] = b.isActive() ? v.y * UNIT_SCALE : 0;
                }
                p.startVX[i] = p.vx[i];
                p.startVY[i] = p.vy[i];
            }
            for (const [n, held] of e.nodeHolds || []) {
                const i = e.indices[n];
                p.x[i] = held.x;
                p.y[i] = held.y;
                p.vx[i] = p.startVX[i] = held.vx;
                p.vy[i] = p.startVY[i] = held.vy;
            }
        }
    }
    solve(dt) {
        const p = this.points.pool;
        for (const e of this.entries.values()) {
            if (!e.config.enabled || e.suspended) continue;
            const ids = e.indices;
            for (const c of e.edges) solveStretch(p, ids[c.a], ids[c.b], c, dt);
            if (e.config.preserveArea) for (const c of e.areas) solveArea(p, ids[c.a], ids[c.b], ids[c.c], c, dt);
            for (const c of e.bends) solveBend(p, ids[c.a], ids[c.b], ids[c.c], c, dt);
            if (e.config.kind === 'rope' && e.pins.length) this.solveTethers(e, p);
            for (const pin of e.pins)
                if (pin.body !== '@world' && !p.fixed[ids[pin.node]])
                    solveBodyPin(p, ids[pin.node], pin, dt, e.config.bidirectional, this.points.pushes);
            if ((e.config.shapeStiffness > 0 || e.config.kind === 'soft') && e.config.kind !== 'rope')
                this.solveShape(e, p);
        }
    }
    /**
     * 系绳：钉住的绳子，每个节点离钉点的直线距离不超过沿绳子量过去的静止长度。只靠相邻两节的拉伸约束，
     * 人站在吊桥上时（人比绳节点重几十倍）迭代收敛不过来，绳子被拉长，钉点旁边能塌下去近 20 像素，
     * 走到桥头就被岸挡住。这条约束单向、每轮 O(节点数)，直接把拉长量收回去。
     * 只沿不可伸长的边（柔度 0）走：有意做成有弹性的绳子照旧能拉长；撕断以后走不到的节点也就不受约束。
     */
    solveTethers(e, p) {
        const ids = e.indices;
        let cache = e.tetherCache;
        const key = e.pins.map(pin => pin.node).join(',');
        if (!cache || cache.edges !== e.edges || cache.count !== e.edges.length || cache.key !== key) {
            const n = ids.length,
                next = Array.from({length: n}, () => []);
            for (const c of e.edges)
                if (!c.compliance) {
                    next[c.a].push([c.b, c.rest]);
                    next[c.b].push([c.a, c.rest]);
                }
            const tethers = [];
            for (const pin of e.pins) {
                // 沿绳子从钉点往外量：绳子是一条链，按边走一遍就是每个节点的弧长
                const along = new Float64Array(n).fill(-1),
                    queue = [pin.node];
                along[pin.node] = 0;
                while (queue.length) {
                    const a = queue.shift();
                    for (const [b, rest] of next[a])
                        if (along[b] < 0) {
                            along[b] = along[a] + rest;
                            queue.push(b);
                        }
                }
                const nodes = [],
                    lengths = [];
                for (let k = 0; k < n; k++)
                    if (k !== pin.node && along[k] > 0) {
                        nodes.push(k);
                        lengths.push(along[k]);
                    }
                tethers.push({node: pin.node, nodes, lengths});
            }
            cache = e.tetherCache = {edges: e.edges, count: e.edges.length, key, tethers};
        }
        for (const t of cache.tethers) {
            const anchor = ids[t.node];
            // 钉在会被推动的刚体上（双向）时钉点自己也在动，不拿它当死锚
            if (!p.fixed[anchor]) continue;
            const ax = p.x[anchor],
                ay = p.y[anchor];
            for (let k = 0; k < t.nodes.length; k++) {
                const i = ids[t.nodes[k]];
                if (p.fixed[i]) continue;
                const dx = p.x[i] - ax,
                    dy = p.y[i] - ay,
                    d2 = dx * dx + dy * dy,
                    max = t.lengths[k];
                if (d2 <= max * max) continue;
                const s = max / Math.sqrt(d2);
                p.x[i] = ax + dx * s;
                p.y[i] = ay + dy * s;
            }
        }
    }
    /** 网格按边连通分成几块（撕裂后会分开），每块各自做形状匹配。按网格缓存。 */
    shapeGroups(e) {
        if (e.shapeCache?.mesh === e.mesh && e.shapeCache.count === e.indices.length) return e.shapeCache.groups;
        const n = e.indices.length,
            parent = Int32Array.from({length: n}, (_, i) => i);
        const find = i => {
            while (parent[i] !== i) i = parent[i] = parent[parent[i]];
            return i;
        };
        for (const c of e.edges) {
            const a = find(c.a),
                b = find(c.b);
            if (a !== b) parent[a] = b;
        }
        const byRoot = new Map();
        for (let i = 0; i < n; i++) {
            const root = find(i);
            if (!byRoot.has(root)) byRoot.set(root, []);
            byRoot.get(root).push(i);
        }
        const groups = [...byRoot.values()].filter(g => g.length >= 3);
        e.shapeCache = {mesh: e.mesh, count: n, groups};
        return groups;
    }
    /*
     * 形状匹配（Müller 2005）：求一个旋转 + 平移，让静止形状最贴近当前节点；再把每个节点往
     * 它在这个姿态下该在的位置拉一截。边长、面积这些局部约束管不住整张网折叠、塌成一团，
     * 这一步给整块网格一个「想回到原来样子」的力，压扁了会弹回来，允许整体转动。
     */
    /**
     * 网格乱了没有：有三角形翻面，或者有边被拉到静止长度的两倍半以上。被鼠标甩、被挤穿时会这样，
     * 这时边长、面积约束各自满足不了、互相打架，网格停在一团乱麻里抖。每个子步算一次。
     */
    tangled(e, p) {
        const step = this.points.steps;
        if (e.tangleStep === step) return e.tangle;
        e.tangleStep = step;
        const ids = e.indices,
            rest = e.restNodes;
        let tangle = false;
        for (const [a, b, c] of e.mesh.triangles) {
            const r =
                    (rest[b].x - rest[a].x) * (rest[c].y - rest[a].y) -
                    (rest[b].y - rest[a].y) * (rest[c].x - rest[a].x),
                ia = ids[a],
                ib = ids[b],
                ic = ids[c],
                q = (p.x[ib] - p.x[ia]) * (p.y[ic] - p.y[ia]) - (p.y[ib] - p.y[ia]) * (p.x[ic] - p.x[ia]);
            if (r * q < 0) {
                tangle = true;
                break;
            }
        }
        if (!tangle)
            for (const c of e.edges) {
                const dx = p.x[ids[c.a]] - p.x[ids[c.b]],
                    dy = p.y[ids[c.a]] - p.y[ids[c.b]];
                if (dx * dx + dy * dy > 6.25 * c.rest * c.rest) {
                    tangle = true;
                    break;
                }
            }
        return (e.tangle = tangle);
    }
    solveShape(e, p) {
        const ids = e.indices,
            rest = e.restNodes,
            // 配置的强度是「每步」拉回多少，换算成每轮迭代的量。弹性软体乱成一团时临时加到每步一半，
            // 几步之内按原形状理顺，不再停在乱麻里
            stiffness =
                e.config.kind === 'soft' && this.tangled(e, p)
                    ? Math.max(e.config.shapeStiffness, 0.5)
                    : e.config.shapeStiffness,
            k = 1 - Math.pow(1 - stiffness, 1 / Math.max(1, e.config.iterations));
        if (!(k > 0)) return;
        for (const group of this.shapeGroups(e)) {
            let mass = 0,
                cx = 0,
                cy = 0,
                qx = 0,
                qy = 0;
            for (const n of group) {
                const i = ids[n],
                    w = p.mass[i];
                mass += w;
                cx += w * p.x[i];
                cy += w * p.y[i];
                qx += w * rest[n].x;
                qy += w * rest[n].y;
            }
            if (!(mass > 0)) continue;
            cx /= mass;
            cy /= mass;
            qx /= mass;
            qy /= mass;
            let a00 = 0,
                a01 = 0,
                a10 = 0,
                a11 = 0;
            for (const n of group) {
                const i = ids[n],
                    w = p.mass[i],
                    dx = p.x[i] - cx,
                    dy = p.y[i] - cy,
                    rx = rest[n].x - qx,
                    ry = rest[n].y - qy;
                a00 += w * dx * rx;
                a01 += w * dx * ry;
                a10 += w * dy * rx;
                a11 += w * dy * ry;
            }
            // 二维的极分解：最优旋转角直接由 A 的反对称部分和迹给出
            const angle = Math.atan2(a10 - a01, a00 + a11),
                co = Math.cos(angle),
                si = Math.sin(angle);
            for (const n of group) {
                const i = ids[n];
                if (p.fixed[i]) continue;
                const rx = rest[n].x - qx,
                    ry = rest[n].y - qy;
                p.x[i] += k * (cx + co * rx - si * ry - p.x[i]);
                p.y[i] += k * (cy + si * rx + co * ry - p.y[i]);
            }
        }
    }
    planTear(id, cuts) {
        const e = this.require(id);
        this.preflight();
        if (e.nodeHolds?.size) throw Error('节点拖动结束后才能撕裂');
        const plan = tearMesh(e.mesh, cuts);
        if (!plan) return null;
        const p = this.points.pool,
            added = plan.sources.length - e.indices.length;
        if (added > p.freeCount) throw Error('撕裂新增节点超过世界物理点预算');
        plan.restNodes = plan.sources.map((source, n) => {
            const node = copy(e.restNodes[source]);
            if (node.mass !== undefined) node.mass *= plan.fractions[n];
            return node;
        });
        plan.initial = plan.sources.map((source, n) => ({
            ...e.initial[source],
            mass: e.initial[source].mass * plan.fractions[n]
        }));
        plan.mesh.nodes.forEach((node, n) => {
            node.mass = (e.mesh.nodes[plan.sources[n]].mass ?? e.config.mass) * plan.fractions[n];
        });
        validateSoftMesh(plan.mesh);
        validateSoftMesh({...plan.mesh, nodes: plan.restNodes});
        for (let n = 0; n < plan.sources.length; n++)
            if (p.mass[e.indices[plan.sources[n]]] * plan.fractions[n] < 1e-6 || plan.initial[n].mass < 1e-6)
                throw Error('撕裂后的节点质量低于最小值');
        plan.constraints = softConstraints(plan.mesh, plan.restNodes, e.config);
        if (this.constraints - e.count + plan.constraints.count > SOFT_LIMITS.constraints)
            throw Error('撕裂超过世界约束预算');
        return {
            ...plan,
            record: e,
            oldMesh: e.mesh,
            initialDefinition: e.initialDefinition || this.definition(e, false)
        };
    }
    commitTear(plan, {automatic = false, time = this.world.time, emit = true} = {}) {
        if (!plan) return null;
        const e = plan.record,
            p = this.points.pool;
        if (this.entries.get(e.id) !== e || e.mesh !== plan.oldMesh) throw Error('撕裂已取消，原网格已改变');
        const oldCount = e.indices.length,
            indices = new Int32Array(plan.sources.length),
            generations = new Uint32Array(plan.sources.length),
            allocated = [];
        indices.set(e.indices);
        generations.set(e.generations);
        const oldRevision = this.points.revision,
            oldPosition = this.points.positionRevision;
        try {
            for (let n = oldCount; n < indices.length; n++) {
                const source = e.indices[plan.sources[n]],
                    handle = this.points.add(
                        e.group,
                        {
                            x: p.x[source],
                            y: p.y[source],
                            vx: p.vx[source],
                            vy: p.vy[source],
                            mass: p.mass[source] * plan.fractions[n],
                            radius: p.radius[source]
                        },
                        {owner: e, index: n}
                    ),
                    i = p.index(handle);
                allocated.push(i);
                indices[n] = i;
                generations[n] = p.generation[i];
                for (const key of ['px', 'py', 'startVX', 'startVY', 'grainDX', 'grainDY', 'dx', 'dy', 'active'])
                    p[key][i] = p[key][source];
            }
        } catch (error) {
            // Release only new slots. Never invoke the structure's pointRemoved
            // callback, which intentionally deletes a damaged whole structure.
            const group = this.points.require(e.group);
            for (const i of allocated) {
                p.removeIndex(i);
                group.count--;
            }
            this.points.revision = oldRevision;
            this.points.positionRevision = oldPosition;
            throw error;
        }
        const cuts = plan.cuts.map(([a, b]) =>
            Object.freeze({
                a: a + 1,
                b: b + 1,
                handleA: p.handle(e.indices[a]),
                handleB: p.handle(e.indices[b]),
                x: (p.x[e.indices[a]] + p.x[e.indices[b]]) / 2,
                y: (p.y[e.indices[a]] + p.y[e.indices[b]]) / 2
            })
        );
        for (let n = 0; n < oldCount; n++) p.mass[indices[n]] *= plan.fractions[n];
        this.constraints += plan.constraints.count - e.count;
        Object.assign(e, plan.constraints, {
            mesh: plan.mesh,
            restNodes: plan.restNodes,
            initial: plan.initial,
            initialDefinition: plan.initialDefinition,
            indices,
            generations,
            topologyRevision: e.topologyRevision + 1,
            tearError: ''
        });
        // The local rest coordinates are shared only with this binding; they
        // never modify the source costume or another clone's local mesh.
        if (e.localRest)
            e.localRest.splice(0, e.localRest.length, ...plan.sources.map(source => copy(e.localRest[source])));
        this.contacts.forget(e);
        this.refreshFixed(e);
        this.points.revision++;
        this.points.positionRevision++;
        this.revision++;
        const event = {
            type: 'softTear',
            world: this.world.id,
            soft: e.id,
            time,
            automatic,
            cuts: Object.freeze(cuts),
            edges: cuts.length,
            addedNodes: allocated.length
        };
        if (emit) this.world.events.push(event);
        return event;
    }
    tear(id, cuts) {
        return this.commitTear(this.planTear(id, cuts));
    }
    detectTears() {
        const plans = [],
            p = this.points.pool;
        for (const e of this.entries.values())
            if (e.config.enabled && !e.suspended && e.config.tearEnabled && !e.nodeHolds?.size) {
                if (e.tearSurface?.mesh !== e.mesh) {
                    const counts = new Map();
                    for (const t of e.mesh.triangles)
                        for (const [a, b] of [
                            [t[0], t[1]],
                            [t[1], t[2]],
                            [t[2], t[0]]
                        ]) {
                            const key = edgeKey(a, b);
                            counts.set(key, (counts.get(key) || 0) + 1);
                        }
                    e.tearSurface = {mesh: e.mesh, counts};
                }
                const surface = e.tearSurface.counts;
                const cuts = e.edges
                    .filter(
                        c =>
                            surface.get(edgeKey(c.a, c.b)) !== 1 &&
                            Math.hypot(
                                p.x[e.indices[c.a]] - p.x[e.indices[c.b]],
                                p.y[e.indices[c.a]] - p.y[e.indices[c.b]]
                            ) >
                                c.rest * e.config.tearThreshold
                    )
                    .map(c => [c.a, c.b]);
                if (cuts.length) {
                    // 撕不了（预算、网格限制）这一步就不撕，记下原因，软体照常模拟
                    try {
                        const plan = this.planTear(e.id, cuts);
                        if (plan) plans.push(plan);
                    } catch (error) {
                        e.tearError = error.message;
                    }
                }
            }
        // 整体超预算时按顺序收下放得下的那些，其余留到之后的步
        const accepted = [];
        let nodes = 0,
            constraints = this.constraints;
        for (const plan of plans) {
            const addNodes = plan.sources.length - plan.record.indices.length,
                addConstraints = plan.constraints.count - plan.record.count;
            if (nodes + addNodes > p.freeCount || constraints + addConstraints > SOFT_LIMITS.constraints) {
                plan.record.tearError = '本步撕裂超过世界节点或约束预算';
                continue;
            }
            nodes += addNodes;
            constraints += addConstraints;
            accepted.push(plan);
        }
        return accepted;
    }
    startTears(plans, dt) {
        const transactions = [],
            p = this.points.pool;
        try {
            for (const plan of plans) {
                const e = plan.record,
                    fields = [
                        'mesh',
                        'restNodes',
                        'initial',
                        'initialDefinition',
                        'indices',
                        'generations',
                        'topologyRevision',
                        'tearError',
                        'edges',
                        'areas',
                        'bends',
                        'adjacent',
                        'count'
                    ];
                const backup = Object.fromEntries(fields.map(key => [key, e[key]])),
                    mass = Array.from(e.indices, i => p.mass[i]),
                    localRest = e.localRest && copy(e.localRest),
                    revision = this.revision,
                    pointRevision = this.points.revision,
                    positionRevision = this.points.positionRevision;
                const event = this.commitTear(plan, {automatic: true, time: this.world.time + dt, emit: false});
                transactions.push({
                    record: e,
                    backup,
                    mass,
                    localRest,
                    revision,
                    pointRevision,
                    positionRevision,
                    event
                });
            }
            return transactions;
        } catch (error) {
            this.rollbackTears(transactions);
            throw error;
        }
    }
    rollbackTears(transactions) {
        const p = this.points.pool;
        for (const transaction of [...transactions].reverse()) {
            const {record: e, backup, mass, localRest} = transaction,
                group = this.points.require(e.group);
            for (let n = backup.indices.length; n < e.indices.length; n++) {
                p.removeIndex(e.indices[n]);
                group.count--;
            }
            this.constraints += backup.count - e.count;
            Object.assign(e, backup);
            for (let n = 0; n < e.indices.length; n++) p.mass[e.indices[n]] = mass[n];
            if (localRest) e.localRest.splice(0, e.localRest.length, ...localRest);
            this.contacts.forget(e);
            this.refreshFixed(e);
            this.revision = transaction.revision;
            this.points.revision = transaction.pointRevision;
            this.points.positionRevision = transaction.positionRevision;
        }
    }
    update(id, patch) {
        const e = this.require(id),
            next = normalizeSoftConfig(merge(e.config, patch));
        if (next.id !== id) throw Error('不能修改软体 ID');
        const previous = softPointConfig(e.config),
            pointNext = softPointConfig(next),
            changed = Object.fromEntries(
                Object.entries(pointNext).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(previous[k]))
            );
        this.points.updateGroup(e.group, changed);
        e.config = next;
        if (e.suspended) this.points.require(e.group).config.enabled = false;
        for (const c of e.edges) c.compliance = next.stretchCompliance;
        for (const c of e.bends) c.compliance = next.bendCompliance;
        for (const c of e.areas) c.compliance = next.areaCompliance;
        for (const k of ['mass', 'radius'])
            if (Object.hasOwn(patch, k))
                for (const node of [...e.initial, ...(e.initialDefinition?.initial || [])]) node[k] = next[k];
        this.refreshFixed(e);
        this.revision++;
        return e;
    }
    states(e) {
        const p = this.points.pool;
        return [...e.indices].map(i => ({
            x: p.x[i],
            y: p.y[i],
            vx: p.vx[i],
            vy: p.vy[i],
            mass: p.mass[i],
            radius: p.radius[i]
        }));
    }
    definition(e, runtime = false, includeBody = () => true) {
        const base =
            !runtime && e.initialDefinition
                ? copy(e.initialDefinition)
                : {
                      mesh: copy(e.mesh),
                      initial: copy(e.initial),
                      pins: e.pins.map(({record, ...pin}) => ({...pin})),
                      binding: serializeSoftBinding(e.binding, runtime)
                  };
        base.config = copy((!runtime && e.authored) || e.config);
        base.pins = base.pins.filter(p => p.body === '@world' || includeBody(p.body));
        if (base.binding) base.binding = serializeSoftBinding(base.binding, runtime);
        if (!base.binding) delete base.binding;
        if (runtime) {
            base.state = this.states(e);
            base.restNodes = copy(e.restNodes);
            if (e.initialDefinition) {
                base.initialDefinition = copy(e.initialDefinition);
                base.initialDefinition.pins = base.initialDefinition.pins.filter(
                    p => p.body === '@world' || includeBody(p.body)
                );
            }
        }
        return base;
    }
    serialize({
        runtime = false,
        includeBody = () => true,
        includeSoft = e => runtime || (!e.binding?.transient && !e.runtime)
    } = {}) {
        return [...this.entries.values()].filter(includeSoft).map(e => this.definition(e, runtime, includeBody));
    }
    restore(saved) {
        const count = [...this.entries.values()].reduce((n, e) => n + e.indices.length, 0),
            groups = [...this.points.groups.values()].filter(g => !g.structure).map(g => g.id);
        const staged = this.validateSaved(
            saved,
            Math.max(0, this.points.pool.count - count),
            new Set(this.world.bodies.keys()),
            groups
        );
        this.clear();
        for (const v of staged) this.create(v);
    }
    inspect() {
        return {
            bodies: this.entries.size,
            constraints: this.constraints,
            revision: this.revision,
            surfaceContacts: {...this.contacts.stats},
            objects: [...this.entries.values()].map(e => ({
                id: e.id,
                name: e.config.name,
                kind: e.config.kind,
                nodes: e.indices.length,
                triangles: e.areas.length,
                edges: e.edges.length,
                bends: e.bends.length,
                pins: e.pins.length,
                invalid: e.invalid
            }))
        };
    }
    dispose() {
        this.clear();
        this.contacts.dispose();
        if (this.points.structures === this) this.points.structures = null;
    }
}
