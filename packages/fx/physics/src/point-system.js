import {number, name as config_name, bool, copy, LIMITS, maskBits, merge, UNIT_SCALE} from './config.js';
import {PhysicsPointPool, PointGrid, NeighborTable, MAX_NEIGHBORS, pointInverseMass} from './point-pool.js';
import {GrainContacts} from './point-grain-contacts.js';
import {PointContacts} from './point-contacts.js';
import {InitialDensity} from './point-initial-density.js';
import {MovingFixtures} from './moving-fixtures.js';
import {projectPoint, pointContactVelocity, collectCandidates, flushBodyPushes} from './point-collision.js';

export const SMOOTHING = 2.2; // 核半径 = 间距 × 2.2

/**
 * 按间距 spacing 排成方阵的点，用核函数算出来的密度。拿它当参考密度，按间距铺满的
 * 液体一出生就处在静止密度上，不会先被「压缩」再弹开，初始化也不用迭代。
 */
export function latticeDensity(spacing, mass) {
    const h = spacing * SMOOTHING,
        reach = Math.ceil(SMOOTHING);
    let sum = 0;
    for (let i = -reach; i <= reach; i++)
        for (let j = -reach; j <= reach; j++) {
            const r2 = (i * i + j * j) * spacing * spacing;
            if (r2 < h * h) {
                const q = 1 - r2 / (h * h);
                sum += q * q * q;
            }
        }
    return (mass * 4 * sum) / (Math.PI * h * h);
}

const pointValues = point => {
    if (!point || typeof point !== 'object' || Array.isArray(point)) throw Error('物理点数据必须是对象');
    if (point.initialDensityPending !== undefined && typeof point.initialDensityPending !== 'boolean')
        throw Error('物理点初始化状态无效');
    for (const key of ['x', 'y', 'vx', 'vy', 'mass', 'radius', 'age', 'life'])
        if (point[key] !== undefined) {
            const value = point[key];
            if (
                !Number.isFinite(value) ||
                (['mass', 'radius'].includes(key) && value <= 0) ||
                (['age', 'life'].includes(key) && value < 0)
            )
                throw Error('物理点参数无效：' + key);
        }
    return point;
};
export function normalizePointGroup(v = {}) {
    for (const key of [
        'spacing',
        'mass',
        'radius',
        'density',
        'viscosity',
        'surfaceTension',
        'compliance',
        'immersionResolution',
        'immersionIterations',
        'gravityScale',
        'damping',
        'restitution',
        'restitutionThreshold',
        'friction',
        'layer',
        'maximum',
        'iterations',
        'life',
        'initialDensityIterations',
        'initialDensityTolerance'
    ])
        if (v[key] !== undefined && (v[key] === '' || !Number.isFinite(Number(v[key]))))
            throw Error('物理点参数需要有限数值：' + key);
    for (const [section, keys] of [
        ['appearance', ['alpha', 'radius', 'smoothness', 'resolution', 'textureScale']],
        ['lighting', ['transmission', 'glow', 'layer']]
    ])
        for (const key of keys)
            if (
                v[section]?.[key] !== undefined &&
                (v[section][key] === '' || !Number.isFinite(Number(v[section][key])))
            )
                throw Error('液体参数需要有限数值：' + section + '.' + key);
    if (v.mode !== undefined && !['scene', 'granular', 'fluid'].includes(v.mode)) throw Error('未知物理点模式');
    if (v.collideBodies !== undefined && !['all', 'dynamic'].includes(v.collideBodies)) throw Error('未知碰撞对象');
    if (v.collisionScope !== undefined && !['group', 'layers'].includes(v.collisionScope))
        throw Error('未知粒子碰撞范围');
    if (v.initialDensityMode !== undefined && !['relax', 'pressure'].includes(v.initialDensityMode))
        throw Error('未知初始密度处理方式');
    if (
        v.initialDensityIterations !== undefined &&
        (!Number.isInteger(Number(v.initialDensityIterations)) ||
            Number(v.initialDensityIterations) < 1 ||
            Number(v.initialDensityIterations) > 128)
    )
        throw Error('初始化迭代次数需要 1 到 128 的整数');
    if (
        v.initialDensityTolerance !== undefined &&
        (Number(v.initialDensityTolerance) < 1e-6 || Number(v.initialDensityTolerance) > 0.1)
    )
        throw Error('初始化压缩容差需要在 0.000001 到 0.1 之间');
    if (v.appearance?.mode !== undefined && !['points', 'surface'].includes(v.appearance.mode))
        throw Error('未知液体显示模式');
    if (v.appearance?.color !== undefined && !/^#[\da-f]{6}$/i.test(v.appearance.color))
        throw Error('液体颜色必须为 #RRGGBB');
    const spacing = number(v.spacing, 8, 0.1, 1000),
        // 默认一个点代表 spacing² 面积、密度 1 的物质（和刚体「按密度」的 1 同一把尺）：
        // 刚体密度小于 1 浮起来，大于 1 沉下去
        mass = number(v.mass, (spacing * spacing) / (UNIT_SCALE * UNIT_SCALE), 1e-6, 1e6);
    return {
        id: config_name(v.id, 'points'),
        name: config_name(v.name, v.id || '物理点组'),
        mode: v.mode || 'granular',
        enabled: bool(v.enabled, true),
        spacing,
        mass,
        radius: number(v.radius, spacing * 0.35, 0.01, 1000),
        density: number(v.density, latticeDensity(spacing, mass), 1e-12, 1e6),
        viscosity: number(v.viscosity, 0.1, 0, 1),
        surfaceTension: number(v.surfaceTension, 0, 0, 1e4),
        compliance: number(v.compliance, 1e-8, 0, 1),
        initialDensityMode: v.initialDensityMode || 'relax',
        initialDensityIterations: Math.round(number(v.initialDensityIterations, 32, 1, 128)),
        initialDensityTolerance: number(v.initialDensityTolerance, 0.001, 1e-6, 0.1),
        immersionResolution: Math.round(number(v.immersionResolution, 24, 8, 64)),
        immersionIterations: Math.round(number(v.immersionIterations, 80, 8, 240)),
        gravityScale: number(v.gravityScale, 1, -100, 100),
        damping: number(v.damping, 0, 0, 100),
        restitution: number(v.restitution, 0.1, 0, 1),
        restitutionThreshold: number(v.restitutionThreshold, 10, 0, 1e6),
        friction: number(v.friction, 0.2, 0, 10),
        layer: Math.round(number(v.layer, 1, 1, 16)),
        collidesWith: copy(v.collidesWith ?? 'all'),
        bidirectional: bool(v.bidirectional, true),
        selfCollision: bool(v.selfCollision, true),
        collisionScope: v.collisionScope || 'layers',
        collideBodies: v.collideBodies || 'all',
        maximum: Math.round(number(v.maximum, 2000, 1, LIMITS.points)),
        iterations: Math.round(number(v.iterations, 4, 1, 16)),
        life: number(v.life, 0, 0, 3600),
        appearance: {
            mode: v.appearance?.mode ?? (v.mode === 'fluid' ? 'surface' : 'points'),
            color: /^#[\da-f]{6}$/i.test(v.appearance?.color) ? v.appearance.color : '#4b9cf5',
            alpha: number(v.appearance?.alpha, 0.85, 0, 1),
            // 比点间距大一些：水动起来点会散开，半径等于间距的话水面下全是一个个的圆，中间有缝
            radius: number(v.appearance?.radius, v.mode === 'fluid' ? spacing * 1.4 : spacing, 0.01, 2000),
            smoothness: number(v.appearance?.smoothness, 0.08, 0.001, 0.4),
            resolution: number(v.appearance?.resolution, 1, 0.25, 2),
            texture: String(v.appearance?.texture || ''),
            textureScale: number(v.appearance?.textureScale, 64, 0.01, 1e5)
        },
        lighting: {
            receive: bool(v.lighting?.receive, true),
            occlude: bool(v.lighting?.occlude),
            transmission: number(v.lighting?.transmission, 100, 0, 100),
            glow: number(v.lighting?.glow, 0, 0, 20),
            layer: Math.round(number(v.lighting?.layer, 1, 1, 16)),
            affectsLayers: copy(v.lighting?.affectsLayers ?? 'all')
        }
    };
}
const STILL_SPEED = 15; // 不是液体的点，瞬时速度超过它（舞台单位/秒）就不算停了
export class PhysicsPointSystem {
    constructor(world, maximum = LIMITS.points) {
        this.world = world;
        this.pool = new PhysicsPointPool(maximum);
        this.grid = new PointGrid(maximum);
        this.neighborTable = new NeighborTable(maximum);
        this.grainContacts = new GrainContacts();
        // 舞台上正被鼠标拖着的软体/绳节点（drag.js）
        this.drags = new Set();
        this.contactTracker = new PointContacts(this);
        this.initialDensity = new InitialDensity(this);
        this.movingFixtures = new MovingFixtures(world);
        this.groups = new Map();
        this.byIndex = new Map();
        // 热循环里按组号查组：数组比 Map.get 快，组号从 1 往上递增
        this.groupAt = [];
        this.serial = 0;
        this.lastMs = 0;
        this.steps = 0;
        this.revision = 0;
        this.positionRevision = 0;
        this.error = '';
        // 每子步复用的缓冲
        this.pairs = new Int32Array(1024);
        this.pairCount = 0;
        this.candidates = [];
        this.candidateFrom = new Int32Array(maximum);
        this.candidateCount = new Int32Array(maximum);
        this.contacts = new Map();
        this.pushes = new Map();
        this.stats = {neighborsTruncated: 0, pairsTruncated: 0};
        // 整组休眠的液体：组号 → {group, count, bounds, contacts, gx, gy}
        this.sleepingGroups = new Map();
        this.sleepTail = [];
    }
    prepare(input, index) {
        const c = normalizePointGroup(input),
            h = c.spacing * SMOOTHING,
            mask = maskBits(c.collidesWith),
            category = 1 << (c.layer - 1);
        return {
            id: c.id,
            index,
            config: c,
            mask,
            category,
            // projectPoint 读的碰撞参数，预先拼好，别每个点每轮都展开一次 config
            collision: {...c, mask, category},
            h,
            h2: h * h,
            kernelFactor: 4 / (Math.PI * h * h),
            gradientFactor: -30 / (Math.PI * h * h * h),
            densityGradientFactor: -24 / (Math.PI * h * h * h * h),
            count: 0,
            nativeCount: 0,
            members: new Set(),
            initial: []
        };
    }
    register(e) {
        this.groups.set(e.id, e);
        this.byIndex.set(e.index, e);
        this.groupAt[e.index] = e;
    }
    createGroup(input) {
        const e = this.prepare(input, ++this.serial);
        if (this.groups.has(e.id)) throw Error('物理点组 ID 已存在');
        if (this.groups.size >= 128) throw Error('物理点组数量超过预算');
        this.register(e);
        return e;
    }
    require(id) {
        const e = this.groups.get(id);
        if (!e) throw Error('找不到物理点组');
        return e;
    }
    updateGroup(id, patch) {
        const old = this.require(id),
            e = this.prepare(merge(old.config, patch), old.index);
        if (e.id !== id) throw Error('不能修改现有物理点组 ID');
        if (e.config.maximum < Math.max(old.count, old.initial.length)) throw Error('数量上限低于现有或初始物理点数量');
        e.count = old.count;
        const pointPatch = Object.fromEntries(
            ['mass', 'radius', 'life'].filter(key => Object.hasOwn(patch, key)).map(key => [key, e.config[key]])
        );
        e.initial = Object.keys(pointPatch).length
            ? old.initial.map(point => ({...point, ...pointPatch}))
            : old.initial;
        for (const key of [
            'external',
            'structure',
            'nativeCount',
            'members',
            'initialDensityStatus',
            'runtime',
            'authored'
        ])
            if (old[key] !== undefined) e[key] = old[key];
        this.register(e);
        const p = this.pool;
        if (e.config.mode !== 'fluid' || e.config.initialDensityMode === 'pressure') this.initialDensity.remove(e);
        else if (Object.hasOwn(patch, 'initialDensityMode') || e.config.mode !== old.config.mode)
            this.initialDensity.mark(e, true);
        const entries = Object.entries(pointPatch);
        if (entries.length)
            for (let n = 0; n < p.count; n++) {
                const i = p.alive[n];
                if (p.group[i] === e.index) for (const [key, value] of entries) p[key][i] = value;
            }
        this.revision++;
        return e;
    }
    add(id, point = {}, provenance = null) {
        const e = this.require(id);
        if (e.count >= e.config.maximum) throw Error('物理点组数量超过预算');
        pointValues(point);
        const handle = this.pool.add(e.index, {
                mass: e.config.mass,
                radius: e.config.radius,
                life: e.config.life,
                ...point
            }),
            i = this.pool.index(handle);
        if (provenance) {
            this.pool.owner[i] = provenance.owner;
            this.pool.ownerIndex[i] = provenance.index;
        } else e.nativeCount++;
        e.count++;
        if (
            point.initialDensityPending !== false &&
            e.config.mode === 'fluid' &&
            e.config.initialDensityMode === 'relax'
        ) {
            this.pool.initialDensityPending[i] = 1;
            this.initialDensity.mark(e);
        }
        this.revision++;
        this.positionRevision++;
        return handle;
    }
    remove(handle, options) {
        const i = this.pool.index(handle);
        return i < 0 ? false : this.removeIndex(i, options);
    }
    removeIndex(i, {notifyOwner = true, reason = 'physics'} = {}) {
        const p = this.pool;
        if (p.slot[i] < 0) return false;
        const e = this.groupAt[p.group[i]],
            owner = p.owner[i],
            index = p.ownerIndex[i],
            generation = p.generation[i];
        e.count--;
        if (!owner) e.nativeCount--;
        p.removeIndex(i);
        this.revision++;
        this.positionRevision++;
        owner?.pointRemoved(index, i, generation, notifyOwner, reason);
        return true;
    }
    clear(id, options) {
        const e = this.require(id),
            p = this.pool;
        for (let n = p.count - 1; n >= 0; n--) {
            const i = p.alive[n];
            if (p.group[i] === e.index) this.removeIndex(i, options);
        }
        this.initialDensity.remove(e);
        for (const owner of [...e.members]) owner.groupCleared?.();
        this.revision++;
        this.positionRevision++;
    }
    removeGroup(id) {
        const e = this.require(id);
        this.clear(id);
        this.initialDensity.remove(e);
        this.groups.delete(id);
        this.byIndex.delete(e.index);
        delete this.groupAt[e.index];
        for (const owner of [...e.members]) owner.groupRemoved?.();
        e.members.clear();
    }
    active(i) {
        return Boolean(this.pool.active[i] && this.groupAt[this.pool.group[i]]?.config.enabled);
    }
    state(handle) {
        const p = this.pool,
            i = p.index(handle);
        if (i < 0) return null;
        return {
            id: handle,
            group: this.groupAt[p.group[i]].id,
            x: p.x[i],
            y: p.y[i],
            vx: p.vx[i],
            vy: p.vy[i],
            mass: p.mass[i],
            radius: p.radius[i],
            density: p.density[i]
        };
    }
    teleport(handle, x, y, {vx, vy} = {}) {
        const p = this.pool,
            i = p.index(handle);
        if (i < 0) throw Error('物理点句柄已失效');
        if (![x, y].every(Number.isFinite)) throw Error('物理点坐标无效');
        p.x[i] = p.px[i] = x;
        p.y[i] = p.py[i] = y;
        if (Number.isFinite(vx)) p.vx[i] = vx;
        if (Number.isFinite(vy)) p.vy[i] = vy;
        this.sleepingGroups.delete(p.group[i]);
        this.revision++;
        this.positionRevision++;
    }
    // Compactly supported 2D poly6 density and spiky gradient kernels.
    kernel(r2, h) {
        if (r2 >= h * h) return 0;
        const q = 1 - r2 / (h * h);
        return (4 / (Math.PI * h * h)) * q * q * q;
    }
    gradient(dx, dy, h) {
        const r = Math.hypot(dx, dy);
        if (r < 1e-9 || r >= h) return [0, 0];
        const q = 1 - r / h,
            f = ((-30 / (Math.PI * h * h * h)) * q * q) / r;
        return [dx * f, dy * f];
    }
    /** 逐点查邻居（给初始化、查询这类不在热循环里的地方用）；网格要先 build。 */
    neighbors(i, callback) {
        const p = this.pool,
            e = this.groupAt[p.group[i]];
        this.grid.each(p.x[i], p.y[i], e.h, j => {
            if (p.active[j] && p.group[j] === p.group[i]) callback(j);
        });
    }
    isFluid(i, selected = null) {
        const p = this.pool,
            e = this.groupAt[p.group[i]];
        return !!(
            p.active[i] &&
            e?.config.enabled &&
            e.config.mode === 'fluid' &&
            (!selected || selected.has(e.index))
        );
    }
    /** 用当前位置建网格和液体邻居表。 */
    /** 用当前位置建网格、液体点清单和液体邻居表。 */
    buildNeighbors(cell, selected = null) {
        const p = this.pool;
        this.grid.build(p, cell);
        const fluid = this.fluid || (this.fluid = new Int32Array(p.maximum));
        let count = 0;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (this.isFluid(i, selected)) fluid[count++] = i;
        }
        this.fluidCount = count;
        const wanted = this.wanted || (this.wanted = new Uint8Array(p.maximum));
        wanted.fill(0);
        for (let k = 0; k < count; k++) wanted[fluid[k]] = 1;
        this.neighborTable.build(
            p,
            this.grid,
            i => wanted[i] === 1,
            i => this.groupAt[p.group[i]].h
        );
        this.stats.neighborsTruncated = this.neighborTable.truncated;
    }
    /**
     * 液体密度约束（PBF）一轮：先算每个点的 λ，再按 λ 算位移，最后一起挪（Jacobi）。
     * `targets` 给出生整理用：每个点自己的目标密度，梯度用约束的精确导数。
     * `rebuild` 为真时先按当前位置重建邻居表（外部单独调用时）；步进里邻居表每子步建一次。
     */
    densityPass(dt, selected = null, targets = null, rebuild = true, iteration = -1) {
        const p = this.pool,
            groupAt = this.groupAt;
        if (rebuild) {
            let cell = 1;
            for (const g of this.groups.values()) cell = Math.max(cell, g.h);
            this.buildNeighbors(cell, selected);
        }
        // 每组只跑自己的迭代轮数：同一世界里的软体要 8 轮时，液体不必陪着跑满
        let fluid = this.fluid,
            fluidCount = this.fluidCount;
        if (iteration >= 0) {
            const active = this.activeFluid || (this.activeFluid = new Int32Array(fluid.length));
            let n = 0;
            for (let k = 0; k < fluidCount; k++)
                if (groupAt[p.group[fluid[k]]].config.iterations > iteration) active[n++] = fluid[k];
            fluid = active;
            fluidCount = n;
        }
        const {count, list} = this.neighborTable,
            x = p.x,
            y = p.y,
            mass = p.mass,
            lambda = p.lambda,
            dxs = p.dx,
            dys = p.dy,
            // 第一遍算出的点间距离留给第二遍（两遍之间位置不变），省一次开方
            distance = this.distance || (this.distance = new Float64Array(list.length)),
            invDt2 = 1 / (dt * dt);
        for (let k = 0; k < fluidCount; k++) {
            const i = fluid[k],
                e = groupAt[p.group[i]],
                h = e.h,
                h2 = e.h2,
                kernelFactor = e.kernelFactor,
                density = targets ? targets[i] : e.config.density,
                base = i * MAX_NEIGHBORS,
                end = base + count[i],
                xi = x[i],
                yi = y[i];
            let rho = 0,
                gx = 0,
                gy = 0,
                denom = 0;
            for (let m = base; m < end; m++) {
                const j = list[m],
                    dx = xi - x[j],
                    dy = yi - y[j],
                    r2 = dx * dx + dy * dy;
                if (r2 >= h2) {
                    distance[m] = -1;
                    continue;
                }
                const q = 1 - r2 / h2;
                rho += mass[j] * (kernelFactor * q * q * q);
                if (i === j || r2 < 1e-18) {
                    distance[m] = -1;
                    continue;
                }
                let f;
                if (targets) {
                    f = e.densityGradientFactor * q * q;
                    distance[m] = 0;
                } else {
                    const r = Math.sqrt(r2),
                        v = 1 - r / h;
                    distance[m] = r;
                    f = (e.gradientFactor * v * v) / r;
                }
                const mj = mass[j] / density,
                    a = dx * f * mj,
                    b = dy * f * mj;
                gx += a;
                gy += b;
                denom += (a * a + b * b) / mass[j];
            }
            denom += (gx * gx + gy * gy) / mass[i];
            p.density[i] = rho;
            lambda[i] =
                -Math.max(0, rho / density - 1) / (denom + (selected ? 0 : e.config.compliance * invDt2) + 1e-12);
        }
        for (let k = 0; k < fluidCount; k++) {
            const i = fluid[k],
                e = groupAt[p.group[i]],
                h = e.h,
                h2 = e.h2,
                base = i * MAX_NEIGHBORS,
                end = base + count[i],
                xi = x[i],
                yi = y[i],
                li = lambda[i],
                mi = mass[i];
            let sx = 0,
                sy = 0;
            for (let m = base; m < end; m++) {
                const r = distance[m];
                if (r < 0) continue;
                const j = list[m],
                    rx = xi - x[j],
                    ry = yi - y[j];
                let f, scale;
                if (targets) {
                    const q = 1 - (rx * rx + ry * ry) / h2;
                    f = e.densityGradientFactor * q * q;
                    scale = (li * mass[j]) / (targets[i] * mi) + lambda[j] / targets[j];
                } else {
                    const q = 1 - r / h;
                    f = (e.gradientFactor * q * q) / r;
                    scale = (li * mass[j] + lambda[j] * mi) / (e.config.density * mi);
                }
                sx += rx * f * scale;
                sy += ry * f * scale;
            }
            // A limited correction is explicit solver stabilization, independent
            // of render quality; subsequent iterations handle the remainder.
            const length = Math.hypot(sx, sy),
                limit = h * 0.2,
                s = length > limit ? limit / length : 1;
            dxs[i] = sx * s;
            dys[i] = sy * s;
        }
        for (let k = 0; k < fluidCount; k++) {
            const i = fluid[k];
            x[i] += dxs[i];
            y[i] += dys[i];
        }
    }
    /** 颗粒候选对：子步开始时按「半径和 + 余量」找一次，迭代里只核对这些对。 */
    collectPairs(margin) {
        const p = this.pool,
            groupAt = this.groupAt,
            grid = this.grid,
            {start, items, cellX, cellY, mask, inverse} = grid;
        let count = 0;
        const eligible = e =>
            e && e.config.enabled && e.config.selfCollision && e.config.mode !== 'scene' && !e.structure;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n],
                a = groupAt[p.group[i]];
            if (!p.active[i] || !eligible(a)) continue;
            const reach = p.radius[i] + this.maximumRadius + margin,
                x0 = Math.floor((p.x[i] - reach) * inverse),
                x1 = Math.floor((p.x[i] + reach) * inverse),
                y0 = Math.floor((p.y[i] - reach) * inverse),
                y1 = Math.floor((p.y[i] + reach) * inverse);
            for (let cy = y0; cy <= y1; cy++)
                for (let cx = x0; cx <= x1; cx++) {
                    const h = (Math.imul(cx, 0x9e3779b1) ^ Math.imul(cy, 0x85ebca77)) & mask;
                    for (let k = start[h], end = start[h + 1]; k < end; k++) {
                        const j = items[k];
                        if (j <= i || cellX[j] !== cx || cellY[j] !== cy || !p.active[j]) continue;
                        const b = groupAt[p.group[j]];
                        if (
                            !eligible(b) ||
                            (a === b && a.config.mode === 'fluid') ||
                            (a !== b && (a.config.collisionScope === 'group' || b.config.collisionScope === 'group')) ||
                            !(a.mask & b.category) ||
                            !(b.mask & a.category)
                        )
                            continue;
                        if (
                            p.owner[i] &&
                            p.owner[i] === p.owner[j] &&
                            p.owner[i].excludePair?.(p.ownerIndex[i], p.ownerIndex[j])
                        )
                            continue;
                        const dx = p.x[i] - p.x[j],
                            dy = p.y[i] - p.y[j],
                            limit = p.radius[i] + p.radius[j] + margin;
                        if (dx * dx + dy * dy > limit * limit) continue;
                        if (count * 2 + 2 > this.pairs.length) {
                            if (this.pairs.length >= p.maximum * 32) {
                                this.stats.pairsTruncated++;
                                continue;
                            }
                            const grown = new Int32Array(this.pairs.length * 2);
                            grown.set(this.pairs);
                            this.pairs = grown;
                        }
                        this.pairs[count * 2] = i;
                        this.pairs[count * 2 + 1] = j;
                        count++;
                    }
                }
        }
        this.pairCount = count;
    }
    grainPass() {
        const p = this.pool,
            groupAt = this.groupAt,
            pairs = this.pairs;
        for (let k = 0; k < this.pairCount; k++) {
            const i = pairs[k * 2],
                j = pairs[k * 2 + 1];
            const dx = p.x[i] - p.x[j],
                dy = p.y[i] - p.y[j],
                radius = p.radius[i] + p.radius[j];
            if (dx * dx + dy * dy > (radius + 1e-6) * (radius + 1e-6)) continue;
            const d = Math.sqrt(dx * dx + dy * dy),
                nx = d < 1e-9 ? 1 : dx / d,
                ny = d < 1e-9 ? 0 : dy / d,
                wa = pointInverseMass(p, i),
                wb = pointInverseMass(p, j);
            if (!this.grainContacts.record(p, i, j, nx, ny, groupAt[p.group[i]].config, groupAt[p.group[j]].config))
                continue;
            if (wa + wb <= 0) continue;
            const lambda = Math.max(0, radius - d) / (wa + wb),
                ax = nx * lambda * wa,
                ay = ny * lambda * wa,
                bx = nx * lambda * wb,
                by = ny * lambda * wb;
            p.x[i] += ax;
            p.y[i] += ay;
            p.x[j] -= bx;
            p.y[j] -= by;
            p.grainDX[i] += ax;
            p.grainDY[i] += ay;
            p.grainDX[j] -= bx;
            p.grainDY[j] -= by;
        }
    }
    viscosityPass(dt) {
        const p = this.pool,
            groupAt = this.groupAt,
            {count, list} = this.neighborTable;
        p.dx.fill(0);
        p.dy.fill(0);
        for (let k = 0; k < this.fluidCount; k++) {
            const i = this.fluid[k],
                e = groupAt[p.group[i]],
                c = e.config,
                base = i * MAX_NEIGHBORS,
                end = base + count[i];
            for (let k = base; k < end; k++) {
                const j = list[k];
                if (j <= i) continue;
                const dx = p.x[j] - p.x[i],
                    dy = p.y[j] - p.y[i],
                    d2 = dx * dx + dy * dy;
                if (d2 >= e.h2) continue;
                // XSPH 粘度：两点速度差按比例互相拉近。比例只依赖「单点体积」m/ρ0，质量和参考密度
                // 同比例放大缩小时手感不变；单点质量为 1 时和原来的写法数值相同
                const q = 1 - d2 / e.h2,
                    w = e.kernelFactor * q * q * q,
                    reduced = (p.mass[i] * p.mass[j]) / (p.mass[i] + p.mass[j]),
                    volume = (2 * reduced) / c.density,
                    mix = reduced * Math.min(0.5, c.viscosity * w * volume);
                let ix = (p.vx[j] - p.vx[i]) * mix,
                    iy = (p.vy[j] - p.vy[i]) * mix;
                if (c.surfaceTension && d2 > 1e-9) {
                    // 冲量按「体积 × 质量」给：改质量和参考密度（同比例）时手感不变
                    const d = Math.sqrt(d2),
                        t = ((c.surfaceTension * dt * w * 2 * reduced * 2 * reduced) / c.density) * (d / e.h);
                    ix += (dx / d) * t;
                    iy += (dy / d) * t;
                }
                p.dx[i] += ix / p.mass[i];
                p.dy[i] += iy / p.mass[i];
                p.dx[j] -= ix / p.mass[j];
                p.dy[j] -= iy / p.mass[j];
            }
        }
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            p.vx[i] += p.dx[i];
            p.vy[i] += p.dy[i];
        }
    }
    /**
     * 一子步。整组睡着的液体（见 noteStillness）这一步不参与：醒着的点排到 alive 前面，只算前面这段，
     * 算完再把睡着的接回去。旁边的绳桥被踩得一直晃，池子里的水也不用陪着算。
     */
    step(dt) {
        const sleeping = this.sleepingGroups,
            tail = this.sleepTail;
        tail.length = 0;
        if (sleeping.size) this.wakeGroups(dt);
        if (!sleeping.size) return this.stepAwake(dt);
        const p = this.pool;
        let n = 0;
        for (let k = 0; k < p.count; k++) {
            const i = p.alive[k];
            if (sleeping.has(p.group[i])) tail.push(i);
            else {
                p.alive[n] = i;
                p.slot[i] = n++;
            }
        }
        p.count = n;
        try {
            return this.stepAwake(dt);
        } finally {
            // 这一步里新加的点占的是 alive[n..] 的位置，睡着的点接在最后
            for (const i of tail) {
                p.slot[i] = p.count;
                p.alive[p.count++] = i;
            }
        }
    }
    /** 睡着的组：点数变了、参数改了、有刚体或别的点靠过来，就醒。 */
    wakeGroups(dt) {
        const sleeping = this.sleepingGroups,
            p = this.pool,
            world = this.world;
        for (const [index, r] of sleeping) {
            const e = this.groupAt[index];
            if (
                this.drags.size ||
                !e ||
                e !== r.group ||
                e.count !== r.count ||
                this.initialDensity.pending.has(index) ||
                world.gravity().x !== r.gx ||
                world.gravity().y !== r.gy
            ) {
                sleeping.delete(index);
                this.lastWake = {group: r.group.id, by: 'change'};
            }
        }
        if (!sleeping.size) return;
        // reach(r)：对方离这组多近就算碰得到。bounds 已经含了这组点的半径
        const near = (left, right, bottom, top, reach, by) => {
            for (const [index, r] of sleeping) {
                const b = r.bounds,
                    pad = reach(r);
                if (right >= b.left - pad && left <= b.right + pad && top >= b.bottom - pad && bottom <= b.top + pad) {
                    sleeping.delete(index);
                    this.lastWake = {group: r.group.id, by};
                }
            }
        };
        for (const record of world.bodies.values()) {
            const body = record.native;
            if (body.getType() === 'static' || !body.isActive() || !body.isAwake()) continue;
            // 刚体和水只有接触：贴上来才算，外加这一子步最多走的 |v|·dt（留两步余量）。不用固定的大边距，
            // 不然站在池边、桥上的角色会一直把水吵醒
            const v = body.getLinearVelocity(),
                travel = 2 + Math.hypot(v.x, v.y) * UNIT_SCALE * dt * 2,
                reach = () => travel;
            for (const f of record.fixtures) {
                const box = f.getAABB(0);
                near(
                    box.lowerBound.x * UNIT_SCALE,
                    box.upperBound.x * UNIT_SCALE,
                    box.lowerBound.y * UNIT_SCALE,
                    box.upperBound.y * UNIT_SCALE,
                    reach,
                    'body:' + record.id
                );
                if (!sleeping.size) return;
            }
        }
        for (let k = 0; k < p.count && sleeping.size; k++) {
            const i = p.alive[k];
            if (!p.active[i] || sleeping.has(p.group[i])) continue;
            // 别组的液体点进了核半径就会互相推；绳节点、颗粒只在两个点的半径相加以内才碰得到
            const e = this.groupAt[p.group[i]],
                travel = 2 + Math.hypot(p.vx[i], p.vy[i]) * dt * 2,
                fluid = e.config.mode === 'fluid',
                radius = p.radius[i];
            near(
                p.x[i],
                p.x[i],
                p.y[i],
                p.y[i],
                r => (fluid ? Math.max(r.group.h, e.h) : radius) + travel,
                'points:' + e.id
            );
        }
    }
    stepAwake(dt) {
        if (!Number.isFinite(dt) || dt <= 0 || dt > 0.1) throw Error('物理点步长无效');
        this.initialDensity.prepare(dt);
        this.movingFixtures.begin();
        this.structures?.beginStep(dt);
        const start = performance.now(),
            p = this.pool,
            world = this.world,
            groupAt = this.groupAt,
            contacts = this.contacts,
            bodyStarts = new Map();
        contacts.clear();
        let iterations = 1,
            fluidCell = 0;
        this.maximumRadius = 0;
        this.grainContacts.reset();
        this.stats.pairsTruncated = 0;
        // 每组这一步受哪些作用区域影响，先挑出来，别每个点都把全部区域过一遍
        const fieldsOf = new Map();
        for (const e of this.groups.values()) {
            iterations = Math.max(iterations, e.config.iterations);
            if (e.config.mode === 'fluid') fluidCell = Math.max(fluidCell, e.h);
            const key = e.structure ? 'affectSoft' : e.config.mode === 'fluid' ? 'affectFluid' : 'affectGranular',
                list = [];
            for (const field of world.fields.entries.values())
                if (field.config.enabled && field.config[key] && maskBits(field.config.layers) & e.category)
                    list.push(field);
            fieldsOf.set(e.index, list);
        }
        const gx = world.gravity().x,
            gy = world.gravity().y;
        for (let n = p.count - 1; n >= 0; n--) {
            const i = p.alive[n],
                e = groupAt[p.group[i]],
                c = e.config;
            if (p.radius[i] > this.maximumRadius) this.maximumRadius = p.radius[i];
            p.px[i] = p.x[i];
            p.py[i] = p.y[i];
            p.grainDX[i] = p.grainDY[i] = 0;
            if (!p.active[i] || !c.enabled || p.fixed[i]) continue;
            if (!p.owner[i]) {
                p.age[i] += dt;
                if (p.life[i] > 0 && p.age[i] >= p.life[i]) {
                    this.removeIndex(i);
                    continue;
                }
            }
            p.vx[i] += gx * c.gravityScale * dt;
            p.vy[i] += gy * c.gravityScale * dt;
            for (const field of fieldsOf.get(e.index)) {
                if (!world.fields.contains(field.id, p.x[i], p.y[i])) continue;
                if (field.config.kind === 'damping') {
                    const scale = Math.exp(-field.config.damping * dt);
                    p.vx[i] *= scale;
                    p.vy[i] *= scale;
                } else {
                    const [ax, ay] = world.fields.acceleration(field.id, p.x[i], p.y[i], p.vx[i], p.vy[i], p.mass[i]);
                    p.vx[i] += ax * dt;
                    p.vy[i] += ay * dt;
                }
            }
            if (c.damping) {
                const damping = Math.exp(-c.damping * dt);
                p.vx[i] *= damping;
                p.vy[i] *= damping;
            }
            p.startVX[i] = p.vx[i];
            p.startVY[i] = p.vy[i];
            p.x[i] += p.vx[i] * dt;
            p.y[i] += p.vy[i] * dt;
        }
        let tearTransactions = [];
        try {
            tearTransactions = this.structures?.startTears(this.structures.detectTears(), dt) || [];
            // 一张网格同时服务液体邻居和颗粒候选对：格子取两者需要的较大值
            const margin = Math.max(0.5 * this.maximumRadius, 0.01),
                cell = Math.max(fluidCell, 2 * this.maximumRadius + margin, 1);
            this.buildNeighbors(cell);
            this.collectPairs(margin);
            // 每个点这一子步可能碰到的 fixture：迭代里点最多再挪 0.2h × 迭代数
            const candidates = this.candidates;
            candidates.length = 0;
            for (let n = 0; n < p.count; n++) {
                const i = p.alive[n];
                this.candidateFrom[i] = candidates.length;
                this.candidateCount[i] = 0;
                if (!p.active[i]) continue;
                const e = groupAt[p.group[i]];
                if (!e.config.enabled) continue;
                const drift = e.config.mode === 'fluid' ? 0.2 * e.h * iterations : p.radius[i];
                this.candidateCount[i] = collectCandidates(
                    world,
                    p,
                    i,
                    drift,
                    this.movingFixtures,
                    candidates,
                    e.config.collideBodies === 'dynamic'
                );
            }
            const options = {candidates, from: 0, count: 0, pushes: this.pushes};
            for (let iteration = 0; iteration < iterations; iteration++) {
                for (const drag of this.drags) drag.solve(p, iterations);
                this.structures?.solve(dt);
                this.densityPass(dt, null, null, false, iteration);
                this.grainPass();
                for (let n = 0; n < p.count; n++) {
                    const i = p.alive[n];
                    if (!this.candidateCount[i] || !p.active[i]) continue;
                    const e = groupAt[p.group[i]];
                    // 这一组的迭代轮数用完了：它的点这一轮不再挪动，也就不必再投影
                    if (!e.config.enabled || e.config.iterations <= iteration) continue;
                    options.from = this.candidateFrom[i];
                    options.count = this.candidateCount[i];
                    const hits = projectPoint(world, p, i, e.collision, dt, bodyStarts, this.movingFixtures, options);
                    if (hits.length) {
                        const list = contacts.get(i);
                        if (list) list.push(...hits);
                        else contacts.set(i, hits);
                    }
                }
                this.structures?.contacts.project();
                // 这一轮所有点、钉住的节点、软体表面对刚体的推量合在一起写回一次
                flushBodyPushes(this.pushes, dt);
            }
            for (let n = 0; n < p.count; n++) {
                const i = p.alive[n];
                if (!this.active(i) || p.fixed[i]) continue;
                p.vx[i] = (p.x[i] - p.px[i] - p.grainDX[i]) / dt;
                p.vy[i] = (p.y[i] - p.py[i] - p.grainDY[i]) / dt;
            }
            this.viscosityPass(dt);
            this.grainContacts.solve(p, iterations);
            for (const [i, hits] of contacts) pointContactVelocity(p, i, hits, groupAt[p.group[i]].config, dt);
            this.structures?.contacts.solveVelocity(iterations);
            this.structures?.contacts.appendBodyEvents(contacts);
            // 睡着的水还泡在池子里：接触照旧报，脚本读到的「碰到了」不会因为休眠断掉
            for (const r of this.sleepingGroups.values()) for (const [i, hits] of r.contacts) contacts.set(i, hits);
            this.contactTracker.update(contacts, this.grainContacts, dt, this.structures?.contacts.items);
            for (const transaction of tearTransactions) world.events.push(transaction.event);
            this.steps++;
            this.revision++;
            this.positionRevision++;
            this.error = '';
            this.noteStillness();
        } catch (error) {
            this.pushes.clear();
            this.structures?.rollbackTears(tearTransactions);
            for (let n = 0; n < p.count; n++) {
                const i = p.alive[n];
                p.x[i] = p.px[i];
                p.y[i] = p.py[i];
            }
            this.error = error.message;
            throw error;
        } finally {
            this.lastMs = performance.now() - start;
        }
    }
    /**
     * 休眠：所有点连续半秒几乎不动（静止的水池、挂着的绳桥、堆好的沙），而且附近没有会动的物体，
     * 就整个跳过这一子步。有东西靠近、加减了点就醒。大地图里的水和绳子多数时候都是静止的装饰。
     */
    asleep() {
        if ((this.stillSteps || 0) < 30) return false;
        const wake = () => {
            this.stillSteps = 0;
            this.stillSnapshot = null;
            return false;
        };
        // 脚本加减了点、挪了节点、改了钉子（这些都会动 revision）
        if (
            this.pool.count !== this.sleepCount ||
            this.revision !== this.sleepRevision ||
            (this.world._softBodies?.revision ?? 0) !== this.sleepSoftRevision
        )
            return wake();
        const b = this.sleepBounds;
        for (const r of this.world.bodies.values()) {
            const body = r.native;
            if (body.getType() === 'static' || !body.isActive() || !body.isAwake()) continue;
            for (const f of r.fixtures) {
                const box = f.getAABB(0);
                if (
                    box.upperBound.x * UNIT_SCALE >= b.left &&
                    box.lowerBound.x * UNIT_SCALE <= b.right &&
                    box.upperBound.y * UNIT_SCALE >= b.bottom &&
                    box.lowerBound.y * UNIT_SCALE <= b.top
                )
                    return wake();
            }
        }
        return true;
    }
    /**
     * 一步算完：记下点有没有停下来。看的是位置有没有真的挪动，不看瞬时速度：静止的液体每个子步都被
     * 重力往下拉一点、又被密度约束推回来，速度一直在十几像素每秒上下抖，位置却在原地。
     * 每 30 步拍一张位置快照，和上一张比，95% 的点挪动不到 2 像素就算静止。
     */
    noteStillness() {
        const p = this.pool;
        if (this.drags.size) {
            this.stillSteps = 0;
            this.stillSnapshot = null;
            return;
        }
        this.stillTick = (this.stillTick || 0) + 1;
        if (this.stillTick % 30 !== 0) {
            if (this.stillSteps) this.stillSteps++;
            return;
        }
        const snap = this.stillSnapshot,
            next = new Map(),
            perGroup = new Map();
        let moved = 0,
            compared = 0,
            left = Infinity,
            right = -Infinity,
            bottom = Infinity,
            top = -Infinity;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (!p.active[i]) continue;
            next.set(i, [p.x[i], p.y[i]]);
            if (p.x[i] < left) left = p.x[i];
            if (p.x[i] > right) right = p.x[i];
            if (p.y[i] < bottom) bottom = p.y[i];
            if (p.y[i] > top) top = p.y[i];
            let g = perGroup.get(p.group[i]);
            if (!g) {
                g = {
                    n: 0,
                    moved: 0,
                    compared: 0,
                    left: Infinity,
                    right: -Infinity,
                    bottom: Infinity,
                    top: -Infinity,
                    radius: 0
                };
                perGroup.set(p.group[i], g);
            }
            g.n++;
            if (p.x[i] < g.left) g.left = p.x[i];
            if (p.x[i] > g.right) g.right = p.x[i];
            if (p.y[i] < g.bottom) g.bottom = p.y[i];
            if (p.y[i] > g.top) g.top = p.y[i];
            if (p.radius[i] > g.radius) g.radius = p.radius[i];
            const old = snap?.get(i);
            if (!old) continue;
            compared++;
            g.compared++;
            // 只比两次快照的位置会被晃动骗过去：果冻正好晃一个来回时位置几乎一样，它就在半空里冻住了。
            // 液体的压力解算让瞬时速度一直有点抖，不看速度
            const wobbling =
                this.groupAt[p.group[i]]?.config.mode !== 'fluid' && p.vx[i] ** 2 + p.vy[i] ** 2 > STILL_SPEED ** 2;
            if (wobbling || (p.x[i] - old[0]) ** 2 + (p.y[i] - old[1]) ** 2 > 4) {
                moved++;
                g.moved++;
            }
        }
        this.stillSnapshot = next;
        if (snap) this.sleepStillGroups(perGroup);
        if (!snap || compared < next.size * 0.9 || moved > compared * 0.05) {
            this.stillSteps = 0;
            return;
        }
        if (!this.stillSteps) {
            const pad = 30;
            this.sleepBounds = {left: left - pad, right: right + pad, bottom: bottom - pad, top: top + pad};
            // 这一步里睡着的组不在 p.count 里，记整池的数
            this.sleepCount = p.count + this.sleepTail.length;
            this.sleepRevision = this.revision;
            this.sleepSoftRevision = this.world._softBodies?.revision ?? 0;
        }
        this.stillSteps = 30;
    }
    /**
     * 整个系统没停、但某一组液体已经停了：让这一组单独睡。只管纯液体（没有寿命、不属于软体绳子），
     * 别的组的点、刚体靠过来就醒（wakeGroups）。
     */
    sleepStillGroups(perGroup) {
        const p = this.pool,
            world = this.world;
        for (const [index, g] of perGroup) {
            const e = this.groupAt[index];
            if (
                !e ||
                e.config.mode !== 'fluid' ||
                e.structure ||
                e.external ||
                e.config.life > 0 ||
                e.nativeCount !== e.count ||
                this.initialDensity.pending.has(index) ||
                g.n !== e.count ||
                g.compared < g.n * 0.9 ||
                g.moved > g.compared * 0.05
            )
                continue;
            const contacts = new Map();
            for (const [i, hits] of this.contacts) if (p.group[i] === index) contacts.set(i, hits);
            for (let n = 0; n < p.count; n++) {
                const i = p.alive[n];
                if (p.group[i] !== index) continue;
                // 插值从这一刻起不再挪
                p.px[i] = p.x[i];
                p.py[i] = p.y[i];
            }
            this.sleepingGroups.set(index, {
                group: e,
                count: e.count,
                bounds: {
                    left: g.left - g.radius,
                    right: g.right + g.radius,
                    bottom: g.bottom - g.radius,
                    top: g.top + g.radius
                },
                contacts,
                gx: world.gravity().x,
                gy: world.gravity().y
            });
        }
    }
    emptyStep(dt) {
        if (this.movingFixtures.entries.size || this.movingFixtures.starts.size) this.movingFixtures.clear();
        this.grainContacts.reset();
        this.contactTracker.update(null, null, dt);
    }
    inspect() {
        return {
            contacts: this.contactTracker.inspect(),
            initialDensity: this.initialDensity.inspect(),
            movingFixtures: {
                active: this.movingFixtures.entries.size,
                queries: this.movingFixtures.queries,
                visits: this.movingFixtures.visits,
                budget: this.movingFixtures.maximum
            },
            points: this.pool.count,
            sleepingGroups: [...this.sleepingGroups.values()].map(r => r.group.id),
            lastWake: this.lastWake || null,
            groups: [...this.groups.values()].map(e => ({id: e.id, mode: e.config.mode, count: e.count})),
            steps: this.steps,
            simulationMs: this.lastMs,
            grainContacts: this.grainContacts.count,
            grainContactsDropped: this.grainContacts.dropped,
            maximumGrainImpulse: this.grainContacts.maximumImpulse,
            neighborsTruncated: this.stats.neighborsTruncated,
            pairsTruncated: this.stats.pairsTruncated,
            error: this.error
        };
    }
    groupPoints(id, {includeExternal = true, initialization = false} = {}) {
        const e = this.require(id),
            p = this.pool,
            result = [];
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (p.group[i] === e.index && (includeExternal || !p.owner[i]))
                result.push({
                    x: p.x[i],
                    y: p.y[i],
                    vx: p.vx[i],
                    vy: p.vy[i],
                    mass: p.mass[i],
                    radius: p.radius[i],
                    age: p.age[i],
                    life: p.life[i],
                    ...(initialization ? {initialDensityPending: !!p.initialDensityPending[i]} : {})
                });
        }
        return result;
    }
    recordInitial(id) {
        const e = this.require(id);
        e.initial = this.groupPoints(id, {includeExternal: false});
    }
    // runtime：跑到这一刻的样子（存档、检查点）；否则是作者定下的初始状态（存作品、绿旗重置）
    serialize({runtime = false} = {}) {
        return [...this.groups.values()]
            .filter(e => !e.external && !e.structure && (runtime || !e.runtime))
            .map(e => ({
                config: copy((!runtime && e.authored) || e.config),
                points: runtime
                    ? this.groupPoints(e.id, {includeExternal: false, initialization: true})
                    : copy(e.initial),
                ...(runtime
                    ? {initial: copy(e.initial), initialDensityPending: this.initialDensity.pending.has(e.index)}
                    : {})
            }));
    }
    validateSaved(saved) {
        // Validate all counts and values before destroying the existing pool.
        if (!Array.isArray(saved) || saved.length > 128) throw Error('保存的物理点组数据无效或超过预算');
        for (const g of saved) if (!g || !Array.isArray(g.points) || !g.config) throw Error('保存的物理点组数据无效');
        for (const g of saved)
            if (g.initialDensityPending !== undefined && typeof g.initialDensityPending !== 'boolean')
                throw Error('保存的液体初始化状态无效');
        if (saved.reduce((n, g) => n + g.points.length, 0) > this.pool.maximum) throw Error('保存的物理点数量超过预算');
        const staged = saved.map(g => ({
            config: normalizePointGroup(g.config),
            points: copy(g.points),
            initial: copy(g.initial ?? g.points),
            initialDensityPending: g.initialDensityPending ?? !Object.hasOwn(g, 'initial')
        }));
        if (new Set(staged.map(g => g.config.id)).size !== staged.length) throw Error('物理点组 ID 重复');
        for (const g of staged) {
            if (!Array.isArray(g.initial)) throw Error('物理点初始状态无效');
            if (g.points.length > g.config.maximum || g.initial.length > g.config.maximum)
                throw Error('保存的物理点数据超过预算');
            g.points.forEach(pointValues);
            g.initial.forEach(pointValues);
        }
        return staged;
    }
    restore(saved) {
        const staged = this.validateSaved(saved);
        this.movingFixtures.clear();
        this.structures?.clear();
        this.pool.clear();
        this.sleepingGroups.clear();
        this.grainContacts.clear();
        this.contactTracker.clear();
        this.initialDensity.clear();
        this.groups.clear();
        this.byIndex.clear();
        this.groupAt = [];
        for (const g of staged) {
            const e = this.createGroup(g.config);
            e.initial = g.initial;
            for (const point of g.points) this.add(e.id, point);
            if (g.initialDensityPending === false) {
                this.initialDensity.remove(e);
                e.initialDensityStatus = {state: 'ready', iterations: 0, compression: 0, error: ''};
            }
        }
        this.revision++;
        this.positionRevision++;
    }
    dispose() {
        this.movingFixtures.clear();
        this.grainContacts.clear();
        this.contactTracker.clear();
        this.initialDensity.clear();
        this.pool.clear();
        this.groups.clear();
        this.byIndex.clear();
        this.groupAt = [];
        this.grid.clear();
    }
}
