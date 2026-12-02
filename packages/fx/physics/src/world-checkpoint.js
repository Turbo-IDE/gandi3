import {copy, normalizeWorld, LIMITS, normalizeBody} from './config.js';
import {captureCloneReference, resolveCloneReference} from '@gandi-engine/fx-core/src/clone-reference.js';
import {resolveSoftTarget, resolveTargetReference} from './target-reference.js';
import {costumeIs} from '@gandi-engine/fx-core/src/costume-sources.js';
import {copyRuntimeSnapshot} from '@gandi-engine/fx-core/src/snapshot-data.js';
import {PhysicsWorld} from './world.js';
import {validateCoupledPhysicalHandles} from './particle-checkpoint.js';
import {PhysicsScripts} from './script-runtime.js';

const FORMAT = 'gandi.physics.checkpoint';
// 扩展改名（WitCatPhysics → gandiPhysics）之前导出的存档串用的格式名：照样读，再导出就是新的
const LEGACY_FORMAT = 'witcat.physics.checkpoint';
const plain = v => v && typeof v === 'object' && !Array.isArray(v);
const finite = (n, label, min = -1e9, max = 1e9) => {
    if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw Error('运行存档数值无效：' + label);
    return n;
};
const bool = (n, label) => {
    if (typeof n !== 'boolean') throw Error('运行存档开关无效：' + label);
};
const array = (v, label) => {
    if (!Array.isArray(v)) throw Error('运行存档列表无效：' + label);
};
const canonical = v =>
    JSON.stringify(v, (_, value) =>
        plain(value)
            ? Object.fromEntries(
                  Object.keys(value)
                      .sort()
                      .map(k => [k, value[k]])
              )
            : value
    );
function idle(c, w) {
    if (c.disposed || c.loadingConfiguration) throw Error('请等待物理配置加载完成');
    if ([...(w?._softBodies?.entries.values() || [])].some(e => e.nodeHolds?.size)) throw Error('请先结束软体节点拖动');
    if (
        w?.integrating ||
        w?.engine.isLocked() ||
        w?.prewarmTask ||
        c.pending.size ||
        c.commands.queue.some(j => j.world === w)
    )
        throw Error('请在物理步、几何准备、结构命令及预热完成后操作运行存档');
    if ([...c.deferred.records.values()].some(v => v.world === w?.id)) throw Error('请先处理此世界未加载的配置');
    if (
        [...c.particleCoupling.configs.values()].some(v => v.world === w?.id) &&
        c.particleCoupling.host()?.checkpointVersion !== 1
    )
        throw Error('请更新粒子系统以接通运行存档协议');
}
const targetState = (t, id) => ({
    id,
    size: t.size,
    size2d: copy(t.size2d || t._size2d),
    direction: t.direction,
    rotationStyle: t.rotationStyle,
    visible: t.visible,
    costume: t.getCostumes?.()[t.currentCostume]?.name
});
export function captureWorldCheckpoint(c, id = 'default') {
    const w = c.world(id);
    idle(c, w);
    const particles = c.particleCoupling.captureCheckpoint(w),
        simulation = w.snapshot();
    simulation.softBodies = simulation.softBodies.map(s => c.softTargets.savedDefinition(s));
    simulation.targetStates = [];
    const cloneTargets = [];
    for (const e of c.objects.values())
        if (e.world === w && e.transient)
            cloneTargets.push({kind: 'body', id: e.id, reference: captureCloneReference(c.runtime, e.target)});
    for (const soft of simulation.softBodies)
        if (soft.binding?.transient)
            cloneTargets.push({
                kind: 'soft',
                id: soft.config.id,
                reference: captureCloneReference(c.runtime, resolveSoftTarget(c.runtime, soft.binding))
            });
    const bodies = [...w.bodies.values()].map(record => {
        const e = c.objects.get(record.id),
            t = e?.target,
            n = record.native;
        if (t) simulation.targetStates.push(targetState(t, record.id));
        return {
            id: record.id,
            config: c.savedBody(record.config, t),
            initial: c.savedBody(record.initial, t),
            previous: copy(record.previous),
            active: n.isActive(),
            cameraSuspended: !!e?.cameraError,
            awake: n.isAwake(),
            sleepTime: n.m_sleepTime || 0,
            force: [n.m_force.x, n.m_force.y],
            torque: n.m_torque
        };
    });
    for (const body of simulation.bodies) {
        const e = c.objects.get(body.id);
        Object.assign(body, c.savedBody(body, e?.target));
    }
    const points = {},
        pool = w._points?.pool;
    for (let n = 0; n < (pool?.count || 0); n++) {
        const i = pool.alive[n],
            g = w.points.byIndex.get(pool.group[i]);
        if (pool.owner[i] && !g.structure) continue;
        (points[g.id] ||= []).push({
            handle: pool.handle(i),
            node: g.structure ? pool.ownerIndex[i] : -1,
            px: pool.px[i],
            py: pool.py[i],
            age: pool.age[i],
            life: pool.life[i],
            active: !!pool.active[i],
            fixed: !!pool.fixed[i],
            initialDensityPending: !!pool.initialDensityPending[i]
        });
    }
    const bindings = [...c.scripts.bindings.values()]
            .filter(b => b.world === w && c.scripts.alive(b))
            .map(b => c.scripts.status(b)),
        modules = new Set(bindings.map(b => b.moduleId));
    return copyRuntimeSnapshot({
        format: FORMAT,
        // 存档串里的版本号一律叫 v（作者会把这一串存进变量、云变量，以后只加字段）。1 普通，2 带联动粒子，3 带克隆体
        v:
            cloneTargets.length || particles.some(v => v.emitter.target?.original === false)
                ? 3
                : particles.length
                  ? 2
                  : 1,
        build: c.build,
        scope: {
            world: w.id,
            restorable: true,
            particleState: !!particles.length,
            transientTargets: !!cloneTargets.length || particles.some(v => v.emitter.target?.original === false)
        },
        ...(cloneTargets.length || particles.some(v => v.emitter.target?.original === false) ? {cloneTargets} : {}),
        ...(particles.length ? {particles} : {}),
        simulation,
        bodies,
        points,
        softRuntime: [...(w._softBodies?.entries.values() || [])].map(e => ({
            id: e.id,
            suspended: e.suspended || '',
            invalid: e.invalid || '',
            topologyRevision: e.topologyRevision || 0
        })),
        initial: copy(w.initial),
        forces: [...w.forces.values()],
        clock: {
            time: w.time,
            steps: w.steps,
            lastSubstep: w.lastSubstep || w.config.step,
            paused: w.paused,
            remainder: w.clock.remainder,
            droppedTime: w.clock.droppedTime
        },
        scripts: {
            modules: [...c.scripts.modules.values()].filter(m => modules.has(m.module.id)).map(m => m.module),
            bindings
        },
        notes: [
            '仅恢复这个物理世界；恢复后暂停。初始状态与注册配置分别保留。',
            '不恢复 Scratch 线程、事件历史或求解器接触缓存；不是逐位确定性回放。点句柄会更新，恢复结果提供映射。'
        ]
    });
}
function validateTarget(c, reference, world, used, clone = false) {
    const t = clone ? resolveCloneReference(c.runtime, reference) : resolveTargetReference(c.runtime, reference);
    if (used.has(t)) throw Error('运行存档重复绑定角色');
    used.add(t);
    const rigid = c.targets.get(t.id),
        soft = c.softTargets.entries.get(t.id);
    if ((rigid && rigid.world.id !== world) || (soft && soft.world.id !== world))
        throw Error('存档角色正被其他物理世界使用');
    return t;
}
function prepareWorldCheckpoint(c, input) {
    if (typeof input === 'string') {
        if (input.length > 16 * 1024 * 1024) throw Error('运行存档超过 16 MiB');
        input = JSON.parse(input);
    }
    const saved = copyRuntimeSnapshot(input);
    // 版本号原来叫 version：老的存档串照认
    if (saved && saved.v === undefined && saved['version'] !== undefined) {
        saved.v = saved['version'];
        delete saved['version'];
    }
    if (saved?.format === LEGACY_FORMAT) saved.format = FORMAT;
    if (
        saved?.format !== FORMAT ||
        ![1, 2, 3].includes(saved.v) ||
        saved.scope?.restorable !== true ||
        typeof saved.scope.particleState !== 'boolean' ||
        saved.scope.transientTargets !== (saved.v === 3) ||
        (saved.v < 3 && saved.scope.particleState !== (saved.v === 2))
    )
        throw Error('请使用可恢复的物理运行存档；诊断快照不能导入');
    if (saved.v < 3 && saved.particles?.some(v => v.emitter?.target?.original === false))
        throw Error('克隆联动需要 v 3 的运行存档');
    if (!saved.scope.particleState && saved.particles !== undefined) throw Error('粒子状态与存档范围不一致');
    const s = saved.simulation;
    if (
        !plain(s) ||
        !plain(saved.clock) ||
        !plain(saved.points) ||
        !plain(saved.scripts) ||
        (saved.initial !== null && !plain(saved.initial))
    )
        throw Error('运行存档结构无效');
    for (const key of ['bodies', 'joints', 'fields', 'excludedPairs', 'pointGroups', 'softBodies', 'targetStates'])
        array(s[key], key);
    for (const key of ['bodies', 'forces', 'softRuntime']) array(saved[key], key);
    for (const key of ['modules', 'bindings']) array(saved.scripts[key], key);
    const config = normalizeWorld(s.config),
        id = config.id;
    if (saved.scope.world !== id) throw Error('运行存档世界 ID 不一致');
    const old = c.worlds.get(id);
    idle(c, old);
    if (!old && c.worlds.size >= LIMITS.worlds) throw Error('物理世界数量超过预算');
    if (saved.bodies.length !== s.bodies.length || new Set(saved.bodies.map(b => b.id)).size !== saved.bodies.length)
        throw Error('运行存档物体定义不完整或重复');
    const targets = new Map(),
        used = new Set(),
        bodyStates = new Map(saved.bodies.map(b => [b.id, b])),
        cloneBodies = new Map(),
        cloneSoft = new Map();
    if (saved.v === 3) {
        array(saved.cloneTargets, 'cloneTargets');
        if (
            (!saved.cloneTargets.length && !saved.particles?.some(v => v.emitter?.target?.original === false)) ||
            saved.cloneTargets.length > s.bodies.length + s.softBodies.length
        )
            throw Error('克隆存档映射数量无效');
        for (const row of saved.cloneTargets) {
            if (!plain(row) || !['body', 'soft'].includes(row.kind) || typeof row.id !== 'string')
                throw Error('克隆存档映射无效');
            const map = row.kind === 'body' ? cloneBodies : cloneSoft;
            if (map.has(row.id)) throw Error('克隆存档映射重复');
            const t = validateTarget(c, row.reference, id, used, true);
            map.set(row.id, t);
        }
    } else if (saved.cloneTargets !== undefined) throw Error('旧存档不能包含克隆映射');
    for (const body of s.bodies) {
        const state = bodyStates.get(body.id);
        if (
            !state ||
            body.world !== id ||
            state.config?.world !== id ||
            state.initial?.world !== id ||
            state.config.id !== body.id ||
            state.initial.id !== body.id
        )
            throw Error('运行存档物体 ID 或世界不一致');
        const e = c.objects.get(body.id);
        if (e && e.world.id !== id) throw Error('物体 ID 已被其他世界使用');
        const definition = normalizeBody(state.config),
            current = normalizeBody(body);
        normalizeBody(state.initial);
        for (const key of Object.keys(definition))
            if (
                !['x', 'y', 'direction', 'vx', 'vy', 'angularVelocity', 'awake', 'active'].includes(key) &&
                canonical(definition[key]) !== canonical(current[key])
            )
                throw Error('运行姿态与注册配置不一致：' + key);
        if (canonical(state.initial.target) !== canonical(state.config.target))
            throw Error('物体初始定义引用了不同角色');
        if (canonical(body.target) !== canonical(state.config.target)) throw Error('运行姿态与物体定义引用了不同角色');
        if (cloneBodies.has(body.id)) {
            if (body.target) throw Error('克隆物理体不能引用原角色');
            targets.set(body.id, cloneBodies.get(body.id));
        } else if (body.target) targets.set(body.id, validateTarget(c, body.target, id, used));
        for (const k of ['active', 'awake', 'cameraSuspended']) bool(state[k], k);
        finite(state.sleepTime, 'sleepTime', 0);
        array(state.force, 'force');
        if (state.force.length !== 2) throw Error('刚体待施力无效');
        state.force.forEach(v => finite(v, 'force'));
        finite(state.torque, 'torque');
        if (!plain(state.previous)) throw Error('刚体上一姿态缺失');
        for (const [k, v] of Object.entries(state.previous))
            if (k === 'awake' || k === 'active') bool(v, k);
            else finite(v, 'previous');
    }
    const seenTargets = new Set();
    for (const state of s.targetStates) {
        const t = targets.get(state.id);
        if (!t || seenTargets.has(t)) throw Error('运行存档角色显示状态重复或缺失');
        seenTargets.add(t);
        finite(state.size, 'size', 0, 1e6);
        finite(state.direction, 'direction');
        bool(state.visible, 'visible');
        if (!['all around', 'left-right', "don't rotate"].includes(state.rotationStyle))
            throw Error('运行存档旋转模式无效');
        if (state.size2d) {
            array(state.size2d, 'size2d');
            if (state.size2d.length !== 2) throw Error('二维缩放无效');
            state.size2d.forEach(v => finite(v, 'size2d', -1e6, 1e6));
        }
        if (state.costume && !t.getCostumes?.().some(v => costumeIs(v, state.costume)))
            throw Error('存档造型不存在：' + state.costume);
    }
    if (seenTargets.size !== targets.size) throw Error('运行存档缺少角色显示状态');
    for (const soft of s.softBodies)
        if (soft.binding) {
            const t = soft.binding.transient
                ? cloneSoft.get(soft.config.id)
                : resolveSoftTarget(c.runtime, soft.binding);
            if (!t || (soft.binding.transient && soft.binding.targetId !== t.id))
                throw Error('软体克隆缺少有效运行映射');
            if (!soft.binding.transient)
                validateTarget(c, {persistentId: soft.binding.persistentId, name: soft.binding.targetName}, id, used);
            if (
                soft.initialDefinition?.binding &&
                (soft.initialDefinition.binding.transient !== soft.binding.transient ||
                    (soft.binding.transient && soft.initialDefinition.binding.targetId !== t.id))
            )
                throw Error('软体初始定义引用了不同克隆');
            const source = c.cache.source(soft.binding, t);
            if (!source.skin) throw Error('存档软体造型未加载');
        }
    for (const key of cloneBodies.keys()) if (!bodyStates.has(key)) throw Error('克隆映射引用了不存在的刚体');
    for (const key of cloneSoft.keys())
        if (!s.softBodies.some(v => v.config.id === key && v.binding?.transient))
            throw Error('克隆映射引用了不存在的软体');
    for (const k of ['time', 'steps', 'lastSubstep', 'remainder', 'droppedTime']) finite(saved.clock[k], k, 0);
    if (!Number.isSafeInteger(saved.clock.steps) || saved.clock.lastSubstep > 1 || saved.clock.remainder >= config.step)
        throw Error('运行存档时钟无效');
    bool(saved.clock.paused, 'paused');
    if (saved.clock.time !== s.time) throw Error('运行存档时间不一致');
    let candidate,
        scripts,
        particlePlans = [];
    try {
        for (const key of s.excludedPairs) {
            if (typeof key !== 'string') throw Error('排除碰撞对无效');
            const pair = JSON.parse(key);
            if (
                !Array.isArray(pair) ||
                pair.length !== 2 ||
                pair.some(id => !bodyStates.has(id) && id !== '@boundary' && id !== '@world')
            )
                throw Error('排除碰撞对引用了不存在的对象');
        }
        candidate = new PhysicsWorld(config);
        candidate.reset(s);
        if (
            saved.softRuntime.length !== s.softBodies.length ||
            new Set(saved.softRuntime.map(v => v.id)).size !== s.softBodies.length
        )
            throw Error('软体运行状态不完整');
        for (const v of saved.softRuntime) {
            if (
                !candidate._softBodies?.entries.has(v.id) ||
                typeof v.suspended !== 'string' ||
                typeof v.invalid !== 'string'
            )
                throw Error('软体运行状态无效');
            finite(v.topologyRevision, 'topologyRevision', 0);
        }
        if (saved.initial) {
            const initialWorld = new PhysicsWorld(config);
            try {
                initialWorld.reset(saved.initial);
            } finally {
                initialWorld.dispose();
            }
        }
        const counts = new Map();
        for (const g of s.pointGroups) counts.set(g.config.id, g.points.length);
        for (const soft of s.softBodies) counts.set('soft:' + soft.config.id, soft.mesh.nodes.length);
        const handles = new Set();
        for (const [group, rows] of Object.entries(saved.points)) {
            array(rows, 'points');
            if (!counts.has(group) || rows.length !== counts.get(group)) throw Error('运行点状态数量不一致');
            const structure = candidate._points?.groups.get(group)?.structure,
                nodes = new Set();
            for (const p of rows) {
                if (typeof p.handle !== 'string' || handles.has(p.handle)) throw Error('运行点句柄无效或重复');
                handles.add(p.handle);
                for (const k of ['px', 'py', 'age', 'life']) finite(p[k], k, k === 'age' || k === 'life' ? 0 : -1e9);
                for (const k of ['active', 'fixed', 'initialDensityPending']) bool(p[k], k);
                if (structure) {
                    if (!Number.isInteger(p.node) || p.node < 0 || p.node >= rows.length || nodes.has(p.node))
                        throw Error('软体节点映射无效');
                    nodes.add(p.node);
                } else if (p.node !== -1) throw Error('普通物理点不能引用软体节点');
            }
            counts.delete(group);
        }
        if ([...counts.values()].some(n => n)) throw Error('运行存档缺少点状态');
        const forceKeys = new Set();
        for (const f of saved.forces) {
            if (
                !bodyStates.has(f.id) ||
                typeof f.name !== 'string' ||
                !f.name.length ||
                f.name.length > 512 ||
                forceKeys.has(JSON.stringify([f.id, f.name]))
            )
                throw Error('持续力目标、名称无效或重复');
            forceKeys.add(JSON.stringify([f.id, f.name]));
            for (const k of ['x', 'y', 'torque']) finite(f[k], k);
            if (f.remaining !== null) finite(f.remaining, 'remaining', 0);
            if (f.point !== null) {
                array(f.point, 'force point');
                if (f.point.length !== 2) throw Error('力作用点无效');
                f.point.forEach(v => finite(v, 'force point'));
            }
        }
        if (saved.scope.particleState) {
            if (!Array.isArray(saved.particles) || !saved.particles.length) throw Error('联动运行存档缺少粒子状态');
            particlePlans = c.particleCoupling.prepareCheckpoint(saved.particles, candidate);
            validateCoupledPhysicalHandles(saved, particlePlans);
        }
        const facade = {
            world: key => {
                if (key !== id) throw Error('脚本不能越过存档世界');
                return candidate;
            },
            changed() {},
            error(e) {
                throw e;
            },
            objects: new Map()
        };
        scripts = new PhysicsScripts(facade);
        for (const m of saved.scripts.modules) {
            if (scripts.modules.has(m.id)) throw Error('运行脚本模块重复');
            scripts.define(m);
            const other = [...c.scripts.bindings.values()].some(b => b.world.id !== id && b.moduleId === m.id);
            if (other && canonical(c.scripts.modules.get(m.id)?.module) !== canonical(scripts.modules.get(m.id).module))
                throw Error('存档脚本与其他世界共用模块冲突');
        }
        for (const b of saved.scripts.bindings) {
            if (b.world !== id || scripts.bindings.has(b.id) || scripts.find(b.kind, candidate, b.target))
                throw Error('运行脚本绑定重复或跨世界');
            if (c.scripts.bindings.get(b.id)?.world.id !== id && c.scripts.bindings.has(b.id))
                throw Error('脚本绑定 ID 已被其他世界使用');
            scripts.bind(b, {savedId: b.id});
            bool(b.initialized, 'script initialized');
            if (!plain(b.data)) throw Error('运行脚本 data 必须是对象');
            if (b.error !== null && (!plain(b.error) || typeof b.error.message !== 'string'))
                throw Error('运行脚本错误状态无效');
        }
        return {saved, world: id, expectedWorld: old, particlePlans, cloneBodies, cloneSoft};
    } finally {
        scripts?.clear();
        candidate?.dispose();
    }
}
function apply(c, saved, particlePlans = [], cloneBodies = new Map(), cloneSoft = new Map()) {
    const id = saved.scope.world,
        w = c.worlds.get(id) || c.createWorld(saved.simulation.config),
        s = copy(saved.simulation);
    c.particleCoupling.detachCheckpoint(w);
    c.scripts.releaseTarget(w);
    for (const e of [...c.objects.values()]) if (e.world === w) c.removeBody(e.id, false);
    w.initial = s;
    c.resetWorld(id, {checkpointTargets: cloneBodies, checkpointSoftTargets: cloneSoft});
    for (const state of saved.bodies) {
        const record = w.requireBody(state.id);
        record.config = copy(state.config);
        record.initial = copy(state.initial);
        record.previous = copy(state.previous);
        const entry = c.objects.get(state.id);
        record.native.setActive(
            state.cameraSuspended
                ? state.config.active && !(entry?.target?.visible === false && state.config.hiddenMode === 'pause')
                : state.active
        );
        if (entry?.target) c.syncTargetCamera(entry);
        record.native.setAwake(state.awake);
        record.native.m_sleepTime = state.sleepTime;
        record.native.m_force.set(...state.force);
        record.native.m_torque = state.torque;
    }
    const mapping = {},
        pool = w._points?.pool;
    for (const [group, rows] of Object.entries(saved.points)) {
        const g = w.points.require(group),
            indices = [];
        if (!g.structure)
            for (let n = 0; n < pool.count; n++) {
                const i = pool.alive[n];
                if (pool.group[i] === g.index) indices.push(i);
            }
        rows.forEach((row, n) => {
            const i = g.structure ? g.structure.indices[row.node] : indices[n];
            for (const k of ['px', 'py', 'age', 'life', 'active', 'fixed', 'initialDensityPending'])
                pool[k][i] = row[k];
            mapping[row.handle] = pool.handle(i);
        });
    }
    for (const state of saved.softRuntime) {
        const record = w.softBodies.entries.get(state.id);
        w.softBodies.suspend(state.id, state.suspended);
        record.invalid = state.invalid;
        record.topologyRevision = state.topologyRevision;
    }
    for (const soft of s.softBodies) {
        const record = w.softBodies.entries.get(soft.config.id);
        if (record?.bindingError) throw Error(record.bindingError);
    }
    const coupled = c.particleCoupling.restoreCheckpoint(particlePlans, w);
    Object.assign(mapping, coupled.handles);
    for (const m of saved.scripts.modules)
        if (canonical(c.scripts.modules.get(m.id)?.module) !== canonical(m)) c.scripts.define(m);
    for (const value of saved.scripts.bindings) {
        const status = c.scripts.bind(value, {savedId: value.id}),
            b = c.scripts.require(status.id);
        b.initialized = value.initialized;
        b.data = copy(value.data);
        b.error = copy(value.error);
    }
    w.forces.clear();
    for (const f of saved.forces)
        w.setForce(f.id, f.name, f.x, f.y, {seconds: f.remaining, point: copy(f.point), torque: f.torque});
    w.initial = copy(saved.initial);
    w.time = saved.clock.time;
    w.steps = saved.clock.steps;
    w.lastSubstep = saved.clock.lastSubstep;
    w.clock.remainder = saved.clock.remainder;
    w.clock.droppedTime = saved.clock.droppedTime;
    w.paused = true;
    c.lastTime = null;
    c.softTargets.sync(w);
    c.softRenderer.sync();
    c.pointRenderer.sync?.();
    c.changed();
    return {handles: mapping, particleHandles: coupled.particleHandles};
}
export function restoreWorldCheckpoint(c, input) {
    const plan = prepareWorldCheckpoint(c, input),
        old = c.worlds.get(plan.world);
    if (old !== plan.expectedWorld) throw Error('恢复前物理世界已经改变');
    const backup = old && captureWorldCheckpoint(c, plan.world),
        backupPlan = backup && prepareWorldCheckpoint(c, backup),
        modules = new Map(c.scripts.modules),
        particleBackup = c.particleCoupling.checkpointRollback(plan.particlePlans, backupPlan?.particlePlans || []);
    try {
        return {
            ok: true,
            world: plan.world,
            paused: true,
            ...apply(c, plan.saved, plan.particlePlans, plan.cloneBodies, plan.cloneSoft)
        };
    } catch (error) {
        try {
            c.scripts.modules.clear();
            for (const [id, module] of modules) c.scripts.modules.set(id, module);
            const current = c.worlds.get(plan.world);
            if (current) c.particleCoupling.rollbackCheckpointSources(particleBackup, current);
            if (backup) {
                apply(c, backup, backupPlan.particlePlans, backupPlan.cloneBodies, backupPlan.cloneSoft);
                c.world(plan.world).paused = backup.clock.paused;
            } else if (current) c.removeWorld(plan.world);
        } catch (rollback) {
            c.worlds.get(plan.world) && (c.world(plan.world).paused = true);
            throw Error('运行存档恢复失败：' + error.message + '；还原失败，世界已暂停：' + rollback.message);
        }
        throw Error('运行存档恢复失败，已还原原世界：' + error.message);
    }
}

export const checkpointGuide = `\n## 可恢复的世界运行存档\nexportWorldCheckpoint({world}) / worldCheckpointJSON({WORLD}) 导出 format=gandi.physics.checkpoint；普通世界 version=1，包含联动粒子的世界 version=2；包含仍存活克隆的世界 version=3，scope.particleState 单独表示是否含联动粒子。restoreWorldCheckpoint({checkpoint}) / restoreWorldCheckpointJSON({JSON}) 恢复对应世界并暂停，返回旧到新点句柄映射 handles；世界 ID 不能改写，其他世界继续保留。存档保存当前刚体/液体/软体状态、姿态、造型、持续力剩余时间、脚本 data/init/error 和世界时钟；注册配置和初始状态独立保留。恢复前独立求解器验证结构、预算、角色引用及脚本，坏数据不清空当前世界。\n这是模拟状态存档，不是 Scratch 项目存档或精确回放。Scratch 线程、变量、事件历史、求解器接触缓存不恢复；恢复后的接触会重新建立。克隆刚体、软体及绑定克隆的联动粒子可保存，但仅恢复到原 Runtime 中同一个仍存活的克隆实例；不创建或复活 Scratch 克隆，不重启克隆帽子。实例已删除、ID 被复用或页面刷新时导入会在修改前拒绝。临时身份不写入 target.extensionStorage，克隆物理定义仍不进入作品配置。未加载配置、待执行命令或正在预热的世界仍拒绝。运行 JSON 不自动写入项目配置，用户可自行存入变量/文件；诊断 runtimeSnapshotJSON 仍不可恢复。\n`;

export const particleCheckpointGuide = `\n联动存档需要粒子 host.checkpointVersion=1（粒子 BUILD 162 起）。version=2/3 的 particles 保存发射器配置、出生顺序、随机数状态、位置/速度/外观/寿命/转换标记、拖尾、每颗粒子的脚本数据，以及物理组映射；恢复不重新触发 onSpawn。支持独立物理组和多个发射器共享已有液体组；结果 particleHandles 按发射器提供视觉粒子句柄映射，handles 仍是物理点映射。恢复前验证两个引擎的总预算及共用脚本冲突，旧版粒子宿主明确报错。时间倍率是粒子系统共享设置，必须与存档一致，不为单世界恢复而改变其他发射器。绑定角色优先按现有的物理持久标识匹配，否则使用粒子系统在绑定时登记的 checkpointRef；旧存档缺少两种标识时仅接受同一个仍存在的 Runtime 角色，不猜同名新角色。外部角色/相机、其他世界和存档外发射器不回卷；后加的本世界联动关系会移除，视觉发射器本身保留。绑定克隆的存档需要粒子 BUILD 163；仅匹配原 Runtime 的实例身份，不猜同名或复用 ID。接触历史重建，纹理沿用正常资源缓存加载。\n`;
