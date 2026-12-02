import {validateParticlePatch, normalizeParticleBinding, particleProperties} from './particle-config.js';
import {copy} from './config.js';
import {captureCoupledParticles, prepareCoupledParticles, fields} from './particle-checkpoint.js';

const inverse = (m, x, y, vector = false) => {
    const det = m[0] * m[3] - m[1] * m[2];
    if (!vector) {
        x -= m[4];
        y -= m[5];
    }
    return [(m[3] * x - m[2] * y) / det, (-m[1] * x + m[0] * y) / det];
};
const transform = (m, x, y, vector = false) => [
    m[0] * x + m[2] * y + (vector ? 0 : m[4]),
    m[1] * x + m[3] * y + (vector ? 0 : m[5])
];

/**
 * 作者起了名字的那种液体（积木「灌满 [水]」灌出来的）。同名的有好几份就是第一份；
 * 发射器自己的那组点（external）和不是液体的点组不算。
 */
export const liquidNamed = (world, name) => {
    for (const group of world?._points?.groups.values() || [])
        if (group.config.mode === 'fluid' && !group.external && group.config.name === name) return group;
    return null;
};

class ParticleLink {
    constructor(manager, config, host, emitter, world) {
        if (emitter.motionOwner) throw Error('发射器已接入另一个物理世界');
        if (config.liquid && host.sharedLiquidVersion !== 1) throw Error('请更新粒子系统以支持接入已有液体');
        Object.assign(this, {manager, config, host, emitter, world});
        this.error = '';
        this.length = 0;
        this.count = 0;
        this.lastMatrix = null;
        this.lastSpace = emitter.config.space;
        this.contactEvents = [];
        this.ensureGroup();
        host.claim(emitter, this);
    }
    ensureGroup() {
        const system = this.world.points;
        if (this.config.liquid) {
            // 接的是液体的名字，每次现找：那种液体被删了重灌、绿旗后重建，都是新的一组，自己接回去
            const current = liquidNamed(this.world, this.config.liquid);
            // 还没灌出来（或者刚被删了）：不算出错，等着
            if (!current) throw Object.assign(Error(`还没有名为「${this.config.liquid}」的液体`), {waiting: true});
            // updateGroup 会换掉组对象（组号不变），所以比组号，不比对象
            if (this.group && this.group.index !== current.index) {
                this.group.members.delete(this);
                this.count = 0;
                this.indices?.fill(-1);
                this.lastMatrix = null;
            }
            this.group = current;
            current.members.add(this);
            return current;
        }
        const id = this.config.point.id,
            current = system.groups.get(id);
        if (current && current.external !== this) throw Error('发射器的物理点组 ID 已被占用');
        if (!current) {
            this.count = 0;
            this.indices?.fill(-1);
            this.group = system.createGroup({...this.config.point, name: this.emitter.config.name});
            this.group.external = this;
            this.lastMatrix = null;
        } else this.group = current;
        this.group.members.add(this);
        return this.group;
    }
    active() {
        return (
            !this.error &&
            this.host.active(this.emitter) &&
            // 组对象会被 updateGroup 换掉，按组号取现在的那一个；液体被删了这里就是空的
            (!this.config.liquid || !!this.world.points.groupAt[this.group?.index]?.config.enabled)
        );
    }
    prewarm(seconds) {
        return this.manager.controller.prewarmWorld(this.world.id, seconds);
    }
    cancelPrewarm() {
        return this.manager.controller.cancelPrewarmWorld(this.world.id);
    }
    resize() {
        const length = this.emitter.pool.x.length;
        if (length <= this.length) return;
        for (const key of [
            'indices',
            'generations',
            'particleGenerations',
            'x',
            'y',
            'vx',
            'vy',
            'birthVX',
            'birthVY'
        ]) {
            const next =
                key === 'indices'
                    ? new Int32Array(length).fill(-1)
                    : key.includes('eneration')
                      ? new Uint32Array(length)
                      : new Float64Array(length);
            if (this[key]) next.set(this[key]);
            this[key] = next;
        }
        this.length = length;
    }
    valid(i) {
        const j = this.indices?.[i],
            p = this.world.points.pool;
        return (
            j >= 0 &&
            p.slot[j] >= 0 &&
            p.generation[j] === this.generations[i] &&
            p.owner[j] === this &&
            p.group[j] === this.group.index &&
            this.particleGenerations[i] === this.emitter.pool.generation[i]
        );
    }
    removeParticle(i, generation) {
        if (this.particleGenerations?.[i] !== generation) return;
        if (!this.world.disposed && this.valid(i)) this.world.points.removeIndex(this.indices[i], {notifyOwner: false});
        this.indices[i] = -1;
    }
    pointRemoved(index, physicalIndex, generation, notify, reason) {
        if (this.indices?.[index] !== physicalIndex || this.generations[index] !== generation) return;
        this.indices[index] = -1;
        this.count = Math.max(0, this.count - 1);
        const p = this.emitter.pool;
        if (notify && p.slot[index] >= 0 && p.generation[index] === this.particleGenerations[index])
            this.emitter.removeParticle(p.slot[index], reason);
    }
    groupRemoved() {
        // 接的那种液体被删了：这条连接拆掉，挂接留着 —— 同名的液体再灌出来就接回去
        if (!this.released) this.release(!this.config.liquid);
    }
    groupCleared() {
        if (this.released) return;
        this.cancelPrewarm();
        this.emitter.clear();
        this.count = 0;
        this.indices?.fill(-1);
        this.error = '';
    }
    removeUnmapped(region) {
        if (this.released) return 0;
        const e = this.emitter,
            p = e.pool,
            m = this.host.matrix(e);
        let count = 0;
        for (let n = p.count - 1; n >= 0; n--) {
            const i = p.alive[n];
            if (this.valid(i)) continue;
            const [x, y] = transform(m, p.x[i], p.y[i]);
            if (region.contains(x, y)) {
                e.removeParticle(n, 'physics');
                count++;
            }
        }
        return count;
    }
    cache(i) {
        const p = this.emitter.pool;
        for (const key of ['x', 'y', 'vx', 'vy']) this[key][i] = p[key][i];
    }
    synchronize() {
        const e = this.emitter,
            p = e.pool,
            c = this.config,
            host = this.host,
            system = this.world.points;
        this.ensureGroup();
        this.resize();
        if (host.space(e) !== this.world.config.space) throw Error('发射器与物理世界的场景/屏幕坐标模式必须一致');
        const m = host.matrix(e),
            old = this.lastMatrix || m,
            changed = m.some((v, i) => v !== old[i]),
            reframe = e.config.space !== this.lastSpace;
        if (!m.every(Number.isFinite) || Math.abs(m[0] * m[3] - m[1] * m[2]) < 1e-10)
            throw Error('发射器坐标变换不可逆');
        const q = system.pool;
        let needed = 0;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (!e.transferPending(i) && !this.valid(i)) needed++;
        }
        if (needed > q.freeCount || this.group.count + needed > this.group.config.maximum)
            throw Error('发射器的物理点数量超过预算');
        const active = host.active(e);
        if (!c.liquid) this.group.config.enabled = active;
        let changedActive = false;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (e.transferPending(i) && !this.valid(i)) continue;
            const fresh = !this.valid(i);
            let j = this.indices[i];
            if (fresh) {
                const [x, y] = transform(m, p.x[i], p.y[i]),
                    [vx, vy] = transform(m, p.vx[i], p.vy[i], true);
                const handle = system.add(this.group.id, {x, y, vx, vy, life: 0}, {owner: this, index: i});
                j = q.index(handle);
                this.indices[i] = j;
                this.generations[i] = q.generation[j];
                this.particleGenerations[i] = p.generation[i];
                this.count++;
                this.birthVX[i] = p.vx[i];
                this.birthVY[i] = p.vy[i];
                if (c.speedCurve === 'birth' && !p.physicalVelocity[i]) {
                    const o = Math.min(255, Math.floor((p.age[i] / p.life[i]) * 255)) * 8;
                    q.vx[j] *= e.lut[o + 2];
                    q.vy[j] *= e.lut[o + 2];
                    [p.vx[i], p.vy[i]] = inverse(m, q.vx[j], q.vy[j], true);
                }
                p.physicalVelocity[i] = 1;
            } else if (reframe) {
                // Changing local/world storage must not reinterpret existing
                // physical coordinates as a new birth position.
                [p.x[i], p.y[i]] = inverse(m, q.x[j], q.y[j]);
                [p.vx[i], p.vy[i]] = inverse(m, q.vx[j], q.vy[j], true);
                this.cache(i);
            } else {
                if (changed) {
                    for (const [x, y, vector] of [
                        ['x', 'y', false],
                        ['px', 'py', false],
                        ['vx', 'vy', true]
                    ]) {
                        const local = inverse(old, q[x][j], q[y][j], vector);
                        [q[x][j], q[y][j]] = transform(m, ...local, vector);
                    }
                }
                // Scripts write particle buffers. Apply their changes at a
                // solver boundary, including history for a teleport.
                if (p.x[i] !== this.x[i] || p.y[i] !== this.y[i]) {
                    [q.x[j], q.y[j]] = transform(m, p.x[i], p.y[i]);
                    q.px[j] = q.x[j];
                    q.py[j] = q.y[j];
                }
                if (p.vx[i] !== this.vx[i] || p.vy[i] !== this.vy[i])
                    [q.vx[j], q.vy[j]] = transform(m, p.vx[i], p.vy[i], true);
            }
            const o = Math.min(255, Math.floor((p.age[i] / p.life[i]) * 255)) * 8;
            if (c.speedCurve === 'drive') {
                const factor = e.lut[o + 2];
                [q.vx[j], q.vy[j]] = transform(m, this.birthVX[i] * factor, this.birthVY[i] * factor, true);
                [p.vx[i], p.vy[i]] = inverse(m, q.vx[j], q.vy[j], true);
            }
            q.radius[j] =
                !c.liquid && c.radiusMode === 'size'
                    ? Math.max(0.01, Math.min(1000, Math.abs(p.size[i] * e.lut[o]) * c.radiusScale))
                    : this.group.config.radius;
            if (q.active[j] !== Number(active)) {
                q.active[j] = Number(active);
                changedActive = true;
            }
            p.rotationPolicy[i] = c.rotationCurve === 'birth' ? 1 : c.rotationCurve === 'none' ? 2 : 0;
            p.rotationOffset[i] = e.lut[3];
            this.cache(i);
        }
        if (changed || reframe || changedActive) {
            system.revision++;
            system.positionRevision++;
        }
        this.lastMatrix = m;
        this.lastSpace = e.config.space;
        this.error = '';
    }
    readPoint(i) {
        if (!this.lastMatrix || !this.valid(i)) return;
        const p = this.emitter.pool,
            q = this.world.points.pool,
            m = this.lastMatrix,
            j = this.indices[i];
        [p.x[i], p.y[i]] = inverse(m, q.x[j], q.y[j]);
        [p.vx[i], p.vy[i]] = inverse(m, q.vx[j], q.vy[j], true);
        this.cache(i);
        this.emitter.revision++;
    }
    read() {
        if (!this.lastMatrix) return;
        const p = this.emitter.pool,
            q = this.world.points.pool,
            m = this.lastMatrix;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (!this.valid(i)) continue;
            const j = this.indices[i];
            [p.x[i], p.y[i]] = inverse(m, q.x[j], q.y[j]);
            [p.vx[i], p.vy[i]] = inverse(m, q.vx[j], q.vy[j], true);
            this.cache(i);
        }
        this.emitter.revision++;
    }
    fail(error) {
        const message = String(error?.message || error);
        if (message !== this.error) this.manager.controller.error(error);
        this.error = message;
        if (this.group && !this.config.liquid) this.group.config.enabled = false;
        const system = this.world.points,
            p = this.emitter.pool;
        let changed = false;
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (this.valid(i) && system.pool.active[this.indices[i]]) {
                system.pool.active[this.indices[i]] = 0;
                changed = true;
            }
        }
        if (changed) {
            system.revision++;
            system.positionRevision++;
        }
    }
    release(removeConfiguration = false) {
        if (this.released) return;
        this.released = true;
        this.contactEvents = [];
        this.cancelPrewarm();
        this.emitter.prewarmRequest = null;
        if (this.emitter.motionOwner === this) {
            // Particle buffers already contain the last solver result and may
            // contain newer script commands. Do not overwrite those on exit.
            if (this.config.exitVelocity === 'clear') {
                this.emitter.pool.vx.fill(0);
                this.emitter.pool.vy.fill(0);
            }
            this.host.release(this.emitter, this);
        }
        this.group?.members.delete(this);
        if (!this.world.disposed) {
            const system = this.world.points,
                p = system.pool;
            for (let n = p.count - 1; n >= 0; n--) {
                const i = p.alive[n];
                if (p.owner[i] === this) system.removeIndex(i, {notifyOwner: false});
            }
            if (system.groups.get(this.group?.id)?.external === this) system.removeGroup(this.group.id);
        }
        if (this.manager.links.get(this.config.emitter) === this) this.manager.links.delete(this.config.emitter);
        if (removeConfiguration) {
            this.manager.configs.delete(this.config.emitter);
            this.manager.pendingErrors.delete(this.config.emitter);
            // 挂接不进存档：只刷新界面，不把作品标成「已修改」
            this.manager.controller.touched();
        }
    }
    inspect() {
        const initialDensity = this.world.points.groups.get(this.group?.id)?.initialDensityStatus,
            error = this.error || initialDensity?.error || '';
        return {
            initialDensity,
            initialState: initialDensity?.state || 'ready',
            initialCompression: initialDensity?.compression || 0,
            emitter: this.config.emitter,
            world: this.world.id,
            mode: this.config.mode,
            liquid: this.config.liquid,
            points: this.count,
            prewarming: !!this.world.prewarmTask,
            prewarmProgress: this.world.prewarmStatus().prewarmProgress,
            state: error
                ? 'error'
                : this.world.prewarmTask
                  ? 'prewarming'
                  : this.active()
                    ? this.world.paused ||
                      !this.world.config.enabled ||
                      this.manager.controller.stopped ||
                      this.manager.controller.paused ||
                      !this.manager.controller.state.enabled
                        ? 'paused'
                        : 'linked'
                    : 'paused',
            error,
            contactEventsAvailable: this.host.contactVersion === 1,
            lifecycleTimeScale: this.host.controller.state.timeScale,
            worldTimeScale: this.world.config.timeScale
        };
    }
}

export class ParticleCoupling {
    constructor(controller) {
        this.controller = controller;
        this.configs = new Map();
        this.links = new Map();
        this.frames = new Map();
        this.pendingErrors = new Map();
        // Bindings owned by the particle system (asset emitters, clones): never saved, never mark the project changed.
        this.transient = new Map();
        this.syncing = false;
    }
    host() {
        const host = this.controller.registry.getCapability('particles')?.physics;
        return host?.version === 1 ? host : null;
    }
    /**
     * 粒子系统把一个发射器接进物理世界（效果里「物理」一节开着时它自己来调）。
     *
     * 这是唯一的入口：接不接物理是粒子效果自己的设置，物理这边不出积木、不存档、也不把作品标成
     * 「已修改」。真正的连接在下一步物理时才建，所以每只克隆体调一次也不贵。同样的 spec 再调一次
     * 什么都不做；spec 变了就换掉原来那条连接。
     *
     * spec：`{world = 'default', mode, liquid, radiusMode, radiusScale, speedCurve, rotationCurve,
     * exitVelocity, point: {...}}`，字段表见 properties()。`liquid` 是液体的**名字**（积木
     * 「灌满 [水]」里起的那个）：那种液体还没灌出来就等着，灌出来自动接上；被删了重灌也会接回去。
     */
    attach(emitter, spec = {}) {
        const id = String(emitter),
            key = JSON.stringify(spec),
            entry = this.transient.get(id);
        if (entry?.key === key && this.configs.get(id) === entry.config) return entry.config;
        const {world = 'default', ...options} = spec;
        validateParticlePatch(options);
        const config = normalizeParticleBinding({...options, emitter: id, world: String(world)}),
            link = this.links.get(id);
        if (link) {
            const exit = link.config.exitVelocity;
            link.config.exitVelocity = 'preserve';
            link.release();
            link.config.exitVelocity = exit;
        }
        this.configs.set(id, config);
        this.transient.set(id, {key, config});
        this.pendingErrors.delete(id);
        return config;
    }
    /** Field descriptors (key, label, type, default, range) for building a settings panel. */
    properties() {
        return copy(particleProperties);
    }
    detach(emitter) {
        const id = String(emitter);
        if (!this.transient.delete(id)) return false;
        this.links.get(id)?.release();
        this.configs.delete(id);
        this.pendingErrors.delete(id);
        return true;
    }
    /** 现在挂着的每一份配置（检查、导出运行现场用）。 */
    bindings() {
        return [...this.configs.values()].map(copy);
    }
    status(emitter) {
        const id = String(emitter),
            config = this.configs.get(id);
        return (
            this.links.get(id)?.inspect() || {
                emitter: id,
                world: config?.world,
                mode: config?.mode || 'none',
                liquid: config?.liquid || '',
                points: 0,
                state: config
                    ? this.host()
                        ? this.pendingErrors.has(id)
                            ? 'error'
                            : 'waiting'
                        : 'particles-unavailable'
                    : 'unlinked',
                error: this.pendingErrors.get(id) || ''
            }
        );
    }
    /** 换了作品、世界重建了一批：连接全拆，粒子系统挂着的那些照原样重新接。 */
    reload() {
        this.releaseAll();
        this.configs.clear();
        this.pendingErrors.clear();
        for (const [id, entry] of this.transient) this.configs.set(id, entry.config);
        this.sync();
    }
    sync() {
        if (this.syncing || this.controller.disposed) return;
        this.syncing = true;
        try {
            const host = this.host();
            for (const [id, link] of this.links)
                if (
                    link.host !== host ||
                    host?.controller.emitters.get(id) !== link.emitter ||
                    this.controller.worlds.get(link.world.id) !== link.world ||
                    !this.configs.has(id)
                )
                    link.release();
            if (!host) return;
            for (const [id, config] of this.configs) {
                if (this.links.has(id)) continue;
                const emitter = host.controller.emitters.get(id),
                    world = this.controller.worlds.get(config.world);
                if (!emitter || !world) continue;
                try {
                    const link = new ParticleLink(this, config, host, emitter, world);
                    this.links.set(id, link);
                    link.synchronize();
                    this.pendingErrors.delete(id);
                    if (link.pendingPrewarm) host.controller.prewarm(id, link.pendingPrewarm, {automatic: true});
                } catch (error) {
                    const link = this.links.get(id);
                    if (error.waiting) {
                        // 要接的液体还没有：每帧来看一眼，有了就接上
                        link?.release();
                        this.pendingErrors.delete(id);
                    } else if (link) link.fail(error);
                    else if (this.pendingErrors.get(id) !== error.message) {
                        this.pendingErrors.set(id, error.message);
                        this.controller.error(error);
                    }
                }
            }
        } finally {
            this.syncing = false;
        }
    }
    /** 一条连接同步出了岔子：要接的液体没了就拆掉等它回来，别的才算出错。 */
    failed(link, error) {
        if (error.waiting) link.release();
        else link.fail(error);
    }
    beginStep(world, dt) {
        this.sync();
        const links = [...this.links.values()].filter(link => link.world === world);
        this.frames.set(world, links);
        const hosts = new Set(links.map(link => link.host));
        for (const host of hosts)
            host.begin(
                links.filter(link => link.host === host),
                dt
            );
        this.beforeIntegrate(world);
    }
    beforeIntegrate(world) {
        for (const link of this.frames.get(world) || [])
            if (link.emitter.motionOwner === link) {
                try {
                    link.synchronize();
                } catch (error) {
                    this.failed(link, error);
                }
            }
    }
    afterIntegrate(world, dt) {
        const links = (this.frames.get(world) || []).filter(link => link.emitter.motionOwner === link && !link.error);
        for (const link of links) link.read();
        for (const host of new Set(links.map(link => link.host)))
            host.contacts?.(
                links.filter(link => link.host === host),
                dt
            );
        for (const link of this.frames.get(world) || []) link.contactEvents = [];
        for (const host of new Set(links.map(link => link.host)))
            host.finish(
                links.filter(link => link.host === host),
                dt
            );
        this.beforeIntegrate(world);
    }
    endStep(world) {
        for (const link of this.frames.get(world) || [])
            if (link.emitter.motionOwner === link) {
                try {
                    link.host.controller.updatePose(link.emitter);
                    link.synchronize();
                } catch (error) {
                    this.failed(link, error);
                }
            }
        this.frames.delete(world);
    }
    reset(world) {
        const links = [...this.links.values()].filter(link => link.world === world);
        for (const link of links) link.host.controller.cancelPrewarm(link.emitter);
        for (const link of links) {
            const e = link.emitter,
                c = link.host.controller;
            e.reset();
            c.updatePose(e);
            if (e.config.enabled) {
                e.spawn(e.config.burst, c.available(), e.pose, e.config.template === 'ring');
                if (e.config.prewarm) c.prewarm(e.config.id, e.config.prewarm, {automatic: true});
            }
        }
    }
    releaseWorld(world) {
        for (const link of [...this.links.values()]) if (link.world === world) link.release(true);
        for (const [id, config] of this.configs)
            if (config.world === world.id) {
                this.configs.delete(id);
                this.pendingErrors.delete(id);
            }
        // Particle-owned bindings wait for a world with the same name instead of being dropped.
        for (const [id, entry] of this.transient)
            if (entry.config.world === world.id) this.configs.set(id, entry.config);
    }
    releaseAll() {
        for (const link of [...this.links.values()]) link.release();
        this.frames.clear();
    }
    captureCheckpoint(world) {
        return captureCoupledParticles(this, world);
    }
    prepareCheckpoint(saved, world) {
        return prepareCoupledParticles(this, saved, world);
    }
    detachCheckpoint(world) {
        for (const link of [...this.links.values()])
            if (link.world === world) {
                const policy = link.config.exitVelocity;
                link.config.exitVelocity = 'preserve';
                try {
                    link.release(true);
                } finally {
                    link.config.exitVelocity = policy;
                }
            }
        for (const [id, config] of this.configs)
            if (config.world === world.id) {
                this.configs.delete(id);
                this.pendingErrors.delete(id);
            }
        this.frames.delete(world);
    }
    checkpointRollback(plans, backupPlans) {
        const all = [...plans, ...backupPlans];
        if (!all.length) return null;
        const host = all[0].host,
            ids = new Set(all.map(p => p.config.emitter)),
            saved = [],
            absent = [];
        for (const id of ids) {
            const e = host.controller.emitters.get(id);
            if (e) saved.push(host.captureCheckpoint(e));
            else absent.push(id);
        }
        return {
            host,
            ids,
            plans: saved.map(v => host.prepareCheckpoint(v, {included: ids})),
            absent,
            modules: {...host.controller.state.modules},
            cache: new Map(host.controller.scripts.cache)
        };
    }
    rollbackCheckpointSources(backup, world) {
        if (!backup) return;
        this.detachCheckpoint(world);
        const c = backup.host.controller;
        for (const id of backup.absent) if (c.emitters.has(id)) c.remove(id);
        for (const plan of backup.plans) {
            const e = c.emitters.get(plan.saved.id);
            e?.pool.clear();
            e?.script?.reset();
        }
        c.state.modules = {...backup.modules};
        c.scripts.cache = new Map(backup.cache);
        for (const plan of backup.plans) backup.host.restoreCheckpoint(plan);
    }
    restoreCheckpoint(plans, world) {
        const handles = {},
            particleHandles = {};
        for (const {value, config, host, plan} of plans) {
            const restored = host.restoreCheckpoint(plan),
                emitter = restored.emitter,
                link = new ParticleLink(this, copy(config), host, emitter, world);
            this.configs.set(config.emitter, link.config);
            this.links.set(config.emitter, link);
            const entry = this.transient.get(config.emitter);
            if (entry) entry.config = link.config;
            link.resize();
            link.lastMatrix = value.lastMatrix && value.lastMatrix.slice();
            link.lastSpace = value.lastSpace;
            link.error = value.error;
            link.group.config.enabled = value.groupEnabled;
            const p = world.points.pool;
            for (const row of value.points) {
                const particle = restored.handles[row.particle],
                    i = Number(particle.split(':')[0]),
                    handle = world.points.add(link.group.id, row.values, {owner: link, index: i}),
                    j = p.index(handle);
                for (const key of fields) p[key][j] = row.values[key];
                for (const key of ['active', 'fixed', 'initialDensityPending']) p[key][j] = row[key];
                link.indices[i] = j;
                link.generations[i] = p.generation[j];
                link.particleGenerations[i] = emitter.pool.generation[i];
                link.birthVX[i] = row.birthVX;
                link.birthVY[i] = row.birthVY;
                link.cache(i);
                link.count++;
                handles[row.handle] = handle;
            }
            particleHandles[config.emitter] = restored.handles;
        }
        const system = world.points,
            p = system.pool,
            pending = new Set();
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (p.initialDensityPending[i]) pending.add(p.group[i]);
        }
        for (const {value, config} of plans) {
            const group = this.links.get(config.emitter).group;
            if (!pending.has(group.index)) system.initialDensity.remove(group);
            if (value.initialDensityStatus) group.initialDensityStatus = copy(value.initialDensityStatus);
        }
        return {handles, particleHandles};
    }
    inspect() {
        return [...this.configs.keys()].map(id => this.status(id));
    }
}
