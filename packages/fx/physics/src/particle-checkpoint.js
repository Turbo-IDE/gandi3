import {copyRuntimeSnapshot} from '@gandi-engine/fx-core/src/snapshot-data.js';
import {normalizeParticleBinding} from './particle-config.js';

export const fields = ['x', 'y', 'px', 'py', 'vx', 'vy', 'mass', 'radius', 'age', 'life'];
const finite = (v, label, min = -1e9, max = 1e9) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw Error('联动存档数值无效：' + label);
};
const canonical = v =>
    JSON.stringify(v, (_, x) =>
        x && typeof x === 'object' && !Array.isArray(x)
            ? Object.fromEntries(
                  Object.keys(x)
                      .sort()
                      .map(k => [k, x[k]])
              )
            : x
    );
export function captureCoupledParticles(manager, world) {
    const configs = [...manager.configs.values()].filter(v => v.world === world.id);
    if (!configs.length) return [];
    const host = manager.host();
    if (host?.checkpointVersion !== 1) throw Error('请更新粒子系统以接通运行存档协议');
    return configs.map(config => {
        const link = manager.links.get(config.emitter);
        if (!link || link.world !== world || link.emitter.motionOwner !== link) throw Error('粒子物理联动尚未就绪');
        const p = world.points.pool,
            rows = [];
        for (let n = 0; n < p.count; n++) {
            const i = p.alive[n];
            if (p.owner[i] !== link) continue;
            const j = p.ownerIndex[i];
            if (!link.valid(j)) throw Error('粒子物理映射已失效');
            rows.push({
                handle: p.handle(i),
                particle: link.emitter.pool.handle(j),
                values: Object.fromEntries(fields.map(k => [k, p[k][i]])),
                active: !!p.active[i],
                fixed: !!p.fixed[i],
                initialDensityPending: !!p.initialDensityPending[i],
                birthVX: link.birthVX[j],
                birthVY: link.birthVY[j]
            });
        }
        return {
            config,
            emitter: host.captureCheckpoint(link.emitter),
            points: rows,
            lastMatrix: link.lastMatrix && Array.from(link.lastMatrix),
            lastSpace: link.lastSpace,
            error: link.error,
            groupEnabled: link.group.config.enabled,
            initialDensityStatus: link.group.initialDensityStatus || null
        };
    });
}
export function prepareCoupledParticles(manager, input, world) {
    if (!Array.isArray(input) || input.length > 64) throw Error('联动粒子存档列表无效');
    if (!input.length) return [];
    const host = manager.host();
    if (host?.checkpointVersion !== 1) throw Error('请更新粒子系统以接通运行存档协议');
    const included = new Set(input.map(v => v.config?.emitter));
    if (included.size !== input.length) throw Error('联动发射器重复');
    const result = [],
        modules = new Map(),
        physicalHandles = new Set();
    let particleCount = 0,
        newEmitters = 0;
    for (const raw of input) {
        const value = copyRuntimeSnapshot(raw),
            config = normalizeParticleBinding(value.config);
        if (
            config.world !== world.id ||
            config.emitter !== value.emitter?.id ||
            canonical(config) !== canonical(value.config)
        )
            throw Error('联动存档配置或世界不一致');
        const owner = host.controller.emitters.get(config.emitter)?.motionOwner;
        if (owner && owner.world?.id !== world.id) throw Error('发射器已属于其他物理世界');
        const plan = host.prepareCheckpoint(value.emitter, {included});
        particleCount += plan.saved.rows.length;
        if (!plan.existing) newEmitters++;
        if (value.emitter.script) {
            const m = value.emitter.script.module,
                text = canonical(m);
            if (modules.has(m.id) && modules.get(m.id) !== text) throw Error('联动存档脚本模块冲突');
            modules.set(m.id, text);
        }
        const particleIds = new Set(plan.saved.rows.map(p => p.handle)),
            seen = new Set();
        if (!Array.isArray(value.points) || value.points.length > particleIds.size) throw Error('联动物理点数量无效');
        let group;
        if (config.liquid) {
            // 接的是液体的名字（见 particle-config.js）
            group = [...world.points.groups.values()].find(
                g => g.config.mode === 'fluid' && !g.external && g.config.name === config.liquid
            );
            if (!group) throw Error('联动存档中的共享液体无效');
        } else {
            if (world.points.groups.has(config.point.id)) throw Error('联动物理组 ID 冲突');
            group = world.points.createGroup(config.point);
            group.external = {checkpoint: true};
        }
        if (value.lastMatrix !== null) {
            if (!Array.isArray(value.lastMatrix) || value.lastMatrix.length !== 6) throw Error('联动变换矩阵无效');
            value.lastMatrix.forEach(v => finite(v, 'matrix'));
            if (Math.abs(value.lastMatrix[0] * value.lastMatrix[3] - value.lastMatrix[1] * value.lastMatrix[2]) < 1e-10)
                throw Error('联动变换不可逆');
        }
        if (config.liquid && value.groupEnabled !== group.config.enabled) throw Error('共享液体开关与存档不一致');
        if (value.initialDensityStatus !== null) {
            const d = value.initialDensityStatus;
            if (!d || !['ready', 'pending', 'error'].includes(d.state) || typeof d.error !== 'string')
                throw Error('液体初始化状态无效');
            finite(d.iterations, 'density iterations', 0);
            finite(d.compression, 'density compression', 0);
        }
        if (
            !['world', 'screen', 'local'].includes(value.lastSpace) ||
            typeof value.error !== 'string' ||
            typeof value.groupEnabled !== 'boolean'
        )
            throw Error('联动运行状态无效');
        for (const row of value.points) {
            if (
                !particleIds.has(row.particle) ||
                seen.has(row.particle) ||
                typeof row.handle !== 'string' ||
                physicalHandles.has(row.handle)
            )
                throw Error('联动点句柄无效或重复');
            seen.add(row.particle);
            physicalHandles.add(row.handle);
            for (const k of fields)
                finite(
                    row.values?.[k],
                    k,
                    ['mass', 'radius'].includes(k) ? 1e-12 : ['age', 'life'].includes(k) ? 0 : -1e9,
                    k === 'mass' ? 1e6 : k === 'radius' ? 2000 : 1e9
                );
            for (const k of ['active', 'fixed', 'initialDensityPending'])
                if (typeof row[k] !== 'boolean') throw Error('联动物理点开关无效');
            finite(row.birthVX, 'birthVX');
            finite(row.birthVY, 'birthVY');
            world.points.add(group.id, row.values);
        }
        result.push({value, config, host, plan});
    }
    const rest = [...host.controller.emitters.values()]
        .filter(e => !included.has(e.config.id))
        .reduce((n, e) => n + e.pool.count, 0);
    if (rest + particleCount > host.controller.state.maximum || host.controller.emitters.size + newEmitters > 64)
        throw Error('恢复联动存档超过粒子全局预算');
    return result;
}
export function validateCoupledPhysicalHandles(saved, plans) {
    const handles = new Set(Object.values(saved.points).flatMap(rows => rows.map(p => p.handle)));
    for (const plan of plans)
        for (const p of plan.value.points) {
            if (handles.has(p.handle)) throw Error('联动与原生物理点句柄重复');
            handles.add(p.handle);
        }
}
