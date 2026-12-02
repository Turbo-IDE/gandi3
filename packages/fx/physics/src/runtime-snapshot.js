import {UNIT_SCALE} from './config.js';
import {copyRuntimeSnapshot} from '@gandi-engine/fx-core/src/snapshot-data.js';

// A runtime snapshot is an explicit diagnostic export, separate from the
// configuration persisted with a project. Never expose native solver objects.

export function worldRuntimeSnapshot(c, id = 'default', {includeTransient = false} = {}) {
    if (typeof includeTransient !== 'boolean') throw Error('是否包含临时克隆需要布尔值');
    if (c.disposed) throw Error('物理扩展已卸载');
    const w = c.world(id);
    if (w.integrating || w.engine.isLocked()) throw Error('请在完整物理步结束后导出运行快照');
    const bodyEntries = [...c.objects.values()].filter(e => e.world === w),
        included = bodyEntries.filter(e => includeTransient || !e.transient),
        bodyIds = new Set(included.map(e => e.id)),
        allowBody = id => id === '@world' || id === '@boundary' || bodyIds.has(id);
    const softEntries = [...(w._softBodies?.entries.values() || [])],
        soft = softEntries.filter(e => includeTransient || !e.binding?.transient),
        softGroups = new Set(soft.map(e => e.group)),
        groups = [...(w._points?.groups.values() || [])].filter(g => !g.structure || softGroups.has(g.id)),
        groupIds = new Set(groups.map(g => g.id));
    const joints = [...w.joints.values()].filter(j => allowBody(j.config.a) && allowBody(j.config.b)),
        fields = [...w.fields.entries.values()].filter(f => allowBody(f.config.follow));
    const bodies = included.map(e => {
        const native = e.record.native,
            center = native.getWorldCenter();
        return {
            id: e.id,
            config: e.record.config,
            contours: e.record.contours,
            pose: w.motion(e.id),
            mass: native.getMass(),
            inertia: native.getInertia() * UNIT_SCALE * UNIT_SCALE,
            worldCenter: {
                x: center.x * UNIT_SCALE,
                y: center.y * UNIT_SCALE
            },
            previous: e.record.previous,
            transient: !!e.transient,
            target: e.target
                ? {
                      id: e.target.id,
                      name: e.target.getName?.() || '',
                      original: e.target.isOriginal !== false,
                      costume: e.target.currentCostume,
                      size: e.target.size,
                      size2d: e.target.size2d || e.target._size2d,
                      direction: e.target.direction,
                      rotationStyle: e.target.rotationStyle,
                      visible: e.target.visible
                  }
                : null
        };
    });
    const points = [],
        pointCounts = new Map(),
        pool = w._points?.pool;
    if (pool)
        for (let n = 0; n < pool.count; n++) {
            const i = pool.alive[n],
                group = w.points.byIndex.get(pool.group[i]);
            if (!groupIds.has(group?.id)) continue;
            const owner = pool.owner[i],
                particleIndex = pool.ownerIndex[i];
            const source = group.structure
                ? {kind: 'soft', object: group.structure.id, node: particleIndex + 1}
                : owner
                  ? {
                        kind: 'particle',
                        emitter: owner.config.emitter,
                        particle: owner.emitter.pool.handle(particleIndex)
                    }
                  : {kind: 'native'};
            const row = {
                handle: pool.handle(i),
                group: group.id,
                source,
                active: !!pool.active[i],
                fixed: !!pool.fixed[i],
                initialDensityPending: !!pool.initialDensityPending[i]
            };
            for (const key of ['x', 'y', 'px', 'py', 'vx', 'vy', 'mass', 'radius', 'age', 'life'])
                row[key] = pool[key][i];
            points.push(row);
            pointCounts.set(group.id, (pointCounts.get(group.id) || 0) + 1);
        }
    const bindings = [...c.scripts.bindings.values()].filter(
            b =>
                b.world === w &&
                c.scripts.alive(b) &&
                (b.kind === 'world' ||
                    (b.kind === 'body' && bodyIds.has(b.target)) ||
                    (b.kind === 'liquid' && groupIds.has(b.target)))
        ),
        moduleIds = new Set(bindings.map(b => b.moduleId)),
        bindingIds = new Set(bindings.map(b => b.id));
    const commands = [...c.commands.jobs.values()]
        .filter(j => j.world === w && (!j.owner || bindingIds.has(j.owner.id)))
        .map(j => c.commands.status(j.id));
    const snapshot = {
        format: 'gandi.physics.runtime',
        version: 1,
        build: c.build,
        scope: {world: w.id, includeTransient, restorable: false},
        clock: {
            time: w.time,
            steps: w.steps,
            step: w.config.step,
            lastSubstep: w.lastSubstep,
            paused: w.paused,
            projectStopped: c.stopped,
            controllerPaused: c.paused,
            controllerEnabled: c.state.enabled
        },
        world: w.config,
        bodies,
        joints: joints.map(j => ({config: j.config, state: w.jointState(j.config.id)})),
        fields: fields.map(f => ({config: f.config, contours: f.contours})),
        excludedPairs: [...w.excludedPairs].map(key => JSON.parse(key)).filter(pair => pair.every(allowBody)),
        forces: [...w.forces.values()].filter(f => bodyIds.has(f.id)),
        groups: groups.map(g => ({
            id: g.id,
            config: g.config,
            kind: g.structure ? 'soft' : g.external ? 'particle' : 'native',
            count: pointCounts.get(g.id) || 0,
            initial: g.initial,
            initialDensityStatus: g.initialDensityStatus
        })),
        points,
        softBodies: soft.map(e => {
            const value = w.softBodies.definition(e, true, allowBody);
            delete value.state;
            return {
                ...value,
                handles: Array.from(e.indices, i => pool.handle(i)),
                suspended: !!e.suspended,
                invalid: e.invalid || '',
                topologyRevision: e.topologyRevision
            };
        }),
        scripts: {
            modules: [...c.scripts.modules.values()].filter(m => moduleIds.has(m.module.id)).map(m => m.module),
            bindings: bindings.map(b => c.scripts.status(b))
        },
        coupling: c.particleCoupling
            .bindings()
            .filter(v => v.world === w.id)
            .map(config => ({config, status: c.particleCoupling.status(config.emitter)})),
        commands,
        exclusions: {
            transientBodies: bodyEntries.length - included.length,
            transientSoftBodies: softEntries.length - soft.length,
            joints: w.joints.size - joints.length,
            fields: w.fields.entries.size - fields.length,
            contactHistory: true,
            queuedCommandsAreStatusOnly: true,
            particleAppearanceAndLifecycle: true,
            scratchThreads: true
        },
        notes: [
            '运行现场用于检查与导出，不是可导入的配置或精确回放存档。',
            '点句柄仅属于当前运行实例；联动点坐标属于物理世界，粒子外观与生命周期由粒子系统管理。'
        ]
    };
    return copyRuntimeSnapshot(snapshot);
}

export const runtimeSnapshotGuide = `
## 世界运行快照
exportRuntimeSnapshot({world="default",includeTransient=false}) 导出指定世界的只读现场；积木 runtimeSnapshotJSON({WORLD}) 返回相同格式 JSON，默认排除临时克隆及依赖它们的关节/区域/软体固定引用，exclusions 给出排除信息。显式 includeTransient=true 可检查当前克隆，但不把它们保存进作品。
格式 format="gandi.physics.runtime",version=1。clock 是实际模拟时间/步数和暂停状态；bodies.config 保留注册配置，bodies.pose 是当前姿态/速度；points 含物理世界坐标、历史位置、速度、质量、半径、年龄与来源，source 区分原生点/软体节点/联动发射器。softBodies 保存当前网格、静止网格与节点句柄，节点运行位置以 points 为准；持续力、关节状态、脚本模块/参数/data/init/error、命令状态和粒子联动配置一并导出。
导出不推进物理、不消费事件、不修改初始状态/项目配置，也不保存原生求解器或 DOM。最多 16 MiB、750000 个节点和 32 层，超限明确报错，不悄悄截断。只能在完整物理步之外读取。导出对象是深拷贝，修改它不会改变世界。
这是诊断快照，scope.restorable=false；不能将其传入配置加载，也不承诺精确回放或继续执行。接触历史、Scratch 线程、粒子外观/生命周期和待执行命令重放不在此格式中；命令仅导出状态，点句柄只在当前运行实例有效。exportState() / stateJSON 仍导出持久配置，recordInitial/resetWorld 仍管理初始状态，两者不被运行快照覆盖。
`;
