import {parameterValue, allowedParameterKey} from '@gandi-engine/fx-core/src/script/script-parameters.js';
import {normalizeModule} from '@gandi-engine/fx-core/src/script/script-model.js';
import {
    compileScript,
    scriptView,
    scriptFunction,
    scriptReadonly
} from '@gandi-engine/fx-core/src/script/script-language.js';
import {PhysicsScriptEvents} from './script-events.js';
import {copy, UNIT_SCALE} from './config.js';

const PHYSICS_SCRIPT_HOOKS = [
    'onInit',
    'onBeforeStep',
    'onAfterStep',
    'onContactBegin',
    'onContactEnd',
    'onJointBreak'
];
const scalar = (v, min = -1e6, max = 1e6) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw Error('脚本数值超出范围');
    return v;
};
const plain = v => v && typeof v === 'object' && !Array.isArray(v);
const paramsFor = (module, input = {}) => {
    if (!plain(input)) throw Error('脚本参数必须是对象');
    const out = {};
    for (const [key, v] of Object.entries(input)) {
        const d = module.parameters.find(d => d.key === key);
        if (!d) throw Error('代码未声明参数：' + key);
        if (d.type === 'number') scalar(v, d.min ?? -1e6, d.max ?? 1e6);
        else if (d.type === 'boolean' && typeof v !== 'boolean') throw Error('参数必须是布尔值：' + key);
        else if (d.type !== 'number' && d.type !== 'boolean' && typeof v !== 'string')
            throw Error('参数必须是文本：' + key);
        out[key] = parameterValue(d, v);
    }
    return out;
};
export const compilePhysicsModule = input => {
    const module = normalizeModule(input);
    if (module.parameters.some(p => p.type === 'emitter'))
        throw Error('物理脚本参数请使用 number/boolean/string/color');
    const program = compileScript(module.code, {hooks: PHYSICS_SCRIPT_HOOKS});
    return {module, program};
};

export class PhysicsScripts {
    constructor(controller) {
        this.controller = controller;
        this.modules = new Map();
        this.bindings = new Map();
        this.budgets = new WeakMap();
        this.events = new PhysicsScriptEvents(this);
    }
    define(input) {
        const next = compilePhysicsModule(input),
            id = next.module.id;
        if (!this.modules.has(id) && this.modules.size >= 32) throw Error('最多 32 个物理脚本模块');
        const changes = [];
        for (const b of this.bindings.values())
            if (b.moduleId === id) {
                const kept = Object.fromEntries(
                    Object.entries(b.params).filter(([key]) => next.module.parameters.some(d => d.key === key))
                );
                changes.push([b, paramsFor(next.module, kept)]);
            }
        this.modules.set(id, next);
        for (const [b, params] of changes) {
            this.releaseForces(b);
            b.params = params;
            b.initialized = false;
            b.error = null;
            b.eventEpoch++;
        }
        this.controller.changed();
        return {module: copy(next.module), hooks: [...next.program.hooks]};
    }
    remove(id) {
        if (!this.modules.delete(id)) return false;
        for (const [key, b] of this.bindings)
            if (b.moduleId === id) {
                this.releaseForces(b);
                this.bindings.delete(key);
            }
        this.controller.changed();
        return true;
    }
    subject(kind, world, target) {
        if (kind === 'world') return world;
        if (kind === 'body') return world.requireBody(target);
        if (kind === 'liquid') {
            const group = world.points.require(target);
            if (group.config.mode !== 'fluid' || group.external) throw Error('请绑定独立液体组');
            return group;
        }
        throw Error('未知脚本绑定类型');
    }
    find(kind, world, target) {
        for (const b of this.bindings.values())
            if (b.kind === kind && b.world === world && b.target === target) return b;
        return null;
    }
    cloneDefinition(parent) {
        const b = this.find('body', parent.world, parent.id);
        if (!b || b.subject !== parent.record) return null;
        if (this.bindings.size >= 256) throw Error('继承克隆脚本超过 256 个绑定预算');
        return {kind: 'body', world: parent.world.id, moduleId: b.moduleId, params: copy(b.params), enabled: b.enabled};
    }
    moveBody(from, record, to, next) {
        const b = this.find('body', from, record.id);
        if (!b || b.subject !== record) return;
        this.releaseForces(b);
        b.world = to;
        b.subject = next;
        b.eventEpoch++;
    }
    bind({kind = 'world', world = 'default', target = '', moduleId, params = {}, enabled = true}, {savedId} = {}) {
        const w = this.controller.world(world),
            entry = this.modules.get(moduleId);
        if (!entry) throw Error('脚本模块不存在');
        if (typeof enabled !== 'boolean') throw Error('脚本开关必须为布尔值');
        const subject = this.subject(kind, w, target);
        target = kind === 'world' ? '' : String(target);
        const previous = this.find(kind, w, target),
            id = savedId ?? previous?.id ?? JSON.stringify([kind, w.id, target]);
        if (typeof id !== 'string' || !id.length || id.length > 512) throw Error('脚本绑定 ID 无效');
        if (this.bindings.has(id) && this.bindings.get(id) !== previous) throw Error('脚本绑定 ID 已被其他对象使用');
        if (!previous && this.bindings.size >= 256) throw Error('最多 256 个物理脚本绑定');
        const b = {
            id,
            kind,
            world: w,
            target,
            moduleId,
            params: paramsFor(entry.module, params),
            enabled,
            subject,
            initialized: false,
            data: {},
            error: null,
            eventEpoch: 0
        };
        if (previous) {
            this.releaseForces(previous);
            this.bindings.delete(previous.id);
        }
        this.bindings.set(id, b);
        this.controller.changed();
        return this.status(b);
    }
    require(id) {
        const b = this.bindings.get(id);
        if (!b) throw Error('脚本绑定不存在');
        return b;
    }
    releaseForces(b) {
        const prefix = `script:${b.id}:`;
        for (const [key, f] of b.world.forces) if (f.name.startsWith(prefix)) b.world.forces.delete(key);
    }
    unbind(id) {
        const b = this.bindings.get(id);
        if (b) this.releaseForces(b);
        const result = this.bindings.delete(id);
        if (result) this.controller.changed();
        return result;
    }
    setParameter(id, key, value) {
        const b = this.require(id),
            m = this.modules.get(b.moduleId).module;
        b.params = paramsFor(m, {...b.params, [key]: value});
        this.controller.changed();
        return b.params[key];
    }
    setEnabled(id, value) {
        if (typeof value !== 'boolean') throw Error('脚本开关必须为布尔值');
        const b = this.require(id);
        b.enabled = value;
        if (value) b.error = null;
        else {
            this.releaseForces(b);
            b.eventEpoch++;
        }
        this.controller.changed();
    }
    releaseTarget(world, kind, target) {
        for (const [id, b] of this.bindings)
            if (b.world === world && (!kind || (b.kind === kind && b.target === target))) {
                this.releaseForces(b);
                this.bindings.delete(id);
            }
        if (!kind) this.events.reset(world);
    }
    alive(b) {
        try {
            const current = this.subject(b.kind, b.world, b.target);
            return (
                this.controller.worlds.get(b.world.id) === b.world &&
                (b.kind === 'liquid' ? current.members === b.subject?.members : current === b.subject)
            );
        } catch {
            return false;
        }
    }
    status(b) {
        const alive = this.alive(b),
            module = this.modules.get(b.moduleId)?.module;
        return {
            id: b.id,
            kind: b.kind,
            world: b.world.id,
            target: b.target,
            moduleId: b.moduleId,
            name: module?.name || b.moduleId,
            enabled: b.enabled,
            initialized: b.initialized,
            state: !alive ? 'missing-target' : !b.enabled ? 'disabled' : b.error ? 'error' : 'ready',
            error: b.error && {...b.error},
            params: copy(b.params),
            parameters: copy(module?.parameters || []),
            data: copy(b.data)
        };
    }
    inspect() {
        return {
            modules: [...this.modules.values()].map(e => ({
                id: e.module.id,
                name: e.module.name,
                parameters: copy(e.module.parameters),
                hooks: [...e.program.hooks]
            })),
            bindings: [...this.bindings.values()].map(b => this.status(b)),
            events: this.events.inspect()
        };
    }
    serialize() {
        return {
            modules: [...this.modules.values()].map(e => copy(e.module)),
            bindings: [...this.bindings.values()]
                .filter(b => this.alive(b) && (b.kind !== 'body' || !this.controller.objects.get(b.target)?.transient))
                .map(b => ({
                    id: b.id,
                    kind: b.kind,
                    world: b.world.id,
                    target: b.target,
                    moduleId: b.moduleId,
                    params: copy(b.params),
                    enabled: b.enabled
                }))
        };
    }
    clear() {
        for (const b of this.bindings.values()) this.releaseForces(b);
        this.modules.clear();
        this.bindings.clear();
        this.budgets = new WeakMap();
        this.events.clear();
    }
    load(saved = {}, {onResult} = {}) {
        this.clear();
        if (
            !plain(saved) ||
            !Array.isArray(saved.modules ?? []) ||
            !Array.isArray(saved.bindings ?? []) ||
            (saved.modules?.length || 0) > 32 ||
            (saved.bindings?.length || 0) > 256
        )
            throw Error('物理脚本配置无效或超过预算');
        for (const m of saved.modules || [])
            try {
                this.define(m);
                onResult?.('scriptModules', m);
            } catch (error) {
                onResult?.('scriptModules', m, error);
                this.controller.error(error);
            }
        for (const b of saved.bindings || [])
            try {
                this.bind(b, {savedId: b.id});
                onResult?.('scriptBindings', b);
            } catch (error) {
                onResult?.('scriptBindings', b, error);
                this.controller.error(error);
            }
    }
    reset(world) {
        this.events.reset(world);
        for (const b of this.bindings.values())
            if (b.world === world) {
                this.releaseForces(b);
                b.initialized = false;
                b.data = {};
                b.error = null;
                b.eventEpoch++;
                try {
                    b.subject = this.subject(b.kind, world, b.target);
                } catch {
                    b.subject = null;
                }
            }
    }
    captureStep(world) {
        return {
            bindings: [...this.bindings.values()]
                .filter(b => b.world === world)
                .map(b => [b, {initialized: b.initialized, data: copy(b.data)}]),
            events: this.events.capture(world),
            commands: this.controller.commands.capture(world)
        };
    }
    restoreStep(world, saved) {
        for (const [b, s] of saved?.bindings || []) {
            b.initialized = s.initialized;
            b.data = s.data;
        }
        this.events.restore(world, saved?.events);
        this.controller.commands.restore(world, saved?.commands);
    }
    beginStep(world) {
        this.budgets.set(world, {left: 1000000});
    }
    beforeIntegrate(world, dt) {
        for (const b of this.bindings.values())
            if (b.world === world) {
                if (!b.initialized && this.run(b, 'onInit', dt)) b.initialized = true;
                this.run(b, 'onBeforeStep', dt);
            }
    }
    afterIntegrate(world, dt) {
        for (const b of this.bindings.values()) if (b.world === world) this.run(b, 'onAfterStep', dt);
    }
    afterEvents(world, dt) {
        this.events.dispatch(world, dt);
    }
    run(b, hook, dt, event) {
        if (!b.enabled || b.error || !this.alive(b)) return false;
        if (
            (b.kind === 'body' && !b.subject.native.isActive()) ||
            (b.kind === 'liquid' && !b.world.points.require(b.target).config.enabled)
        )
            return false;
        const {module, program} = this.modules.get(b.moduleId);
        if (!program.hooks.includes(hook)) return true;
        const data = copy(b.data),
            commands = [],
            world = b.world,
            budget = this.budgets.get(world) || {left: 1000000};
        const append = fn => {
            if (commands.length >= 256) throw Error('脚本操作超过单回调预算');
            commands.push(fn);
        };
        const ownData = scriptView(
            key => {
                if (!allowedParameterKey(key)) throw Error('脚本数据字段名无效');
                return Object.hasOwn(data, key) ? data[key] : 0;
            },
            (key, value) => {
                if (!allowedParameterKey(key) || (!Object.hasOwn(data, key) && Object.keys(data).length >= 32))
                    throw Error('脚本数据字段无效或超过 32 项');
                if (typeof value === 'number') scalar(value);
                else if (
                    value !== null &&
                    typeof value !== 'boolean' &&
                    (typeof value !== 'string' || value.length > 512)
                )
                    throw Error('脚本数据仅支持数值、布尔值、空值及最多 512 字文本');
                data[key] = value;
                return value;
            }
        );
        const bodies = new Map(),
            liquids = new Map(),
            points = new Map();
        const bodyView = id => {
            id = String(id);
            if (b.kind === 'body' && id !== b.target) throw Error('刚体脚本只能修改绑定对象');
            if (b.kind === 'liquid') throw Error('液体脚本不能直接修改刚体');
            if (bodies.has(id)) return bodies.get(id);
            const record = world.requireBody(id),
                pose = {...world.motion(id), mass: record.native.getMass(), id, name: record.config.name};
            if (!pose.active) throw Error('脚本对象当前未启用或相机模式不匹配');
            const methods = {
                impulse: scriptFunction((x, y) => {
                    scalar(x);
                    scalar(y);
                    append(() => world.impulse(id, x, y));
                    return true;
                }),
                force: scriptFunction((x, y, seconds = dt) => {
                    scalar(x);
                    scalar(y);
                    scalar(seconds, 0, 20);
                    const key = `script:${b.id}:${hook}:${commands.length}`;
                    append(() => world.setForce(id, key, x, y, {seconds}));
                    return true;
                })
            };
            const view = scriptView(
                key => (Object.hasOwn(methods, key) ? methods[key] : Object.hasOwn(pose, key) ? pose[key] : undefined),
                (key, v) => {
                    if (!['x', 'y', 'direction', 'vx', 'vy', 'angularVelocity'].includes(key))
                        throw Error('只读刚体属性：' + key);
                    scalar(v);
                    pose[key] = v;
                    if (['x', 'y', 'direction'].includes(key)) {
                        const {x, y, direction} = pose;
                        append(() => world.teleport(id, x, y, direction));
                    } else if (key === 'angularVelocity')
                        append(() => record.native.setAngularVelocity((-v * Math.PI) / 180));
                    else {
                        const {vx, vy} = pose;
                        append(() => {
                            record.native.setLinearVelocity({
                                x: vx / UNIT_SCALE,
                                y: vy / UNIT_SCALE
                            });
                            record.native.setAwake(true);
                        });
                    }
                    return v;
                }
            );
            bodies.set(id, view);
            return view;
        };
        const liquidView = id => {
            id = String(id);
            if (b.kind === 'body' || (b.kind === 'liquid' && id !== b.target)) throw Error('脚本不能访问此液体组');
            if (liquids.has(id)) return liquids.get(id);
            const group = world.points.require(id);
            if (group.config.mode !== 'fluid' || group.structure) throw Error('需要液体组');
            const view = scriptReadonly({
                id,
                name: group.config.name,
                count: group.count,
                handles: scriptFunction((offset = 0, limit = 64) => {
                    scalar(offset, 0, 10000);
                    scalar(limit, 1, 64);
                    if (!Number.isInteger(offset) || !Number.isInteger(limit)) throw Error('分页参数需要整数');
                    const p = world.points.pool,
                        result = [];
                    let at = 0;
                    for (let n = 0; n < p.count; n++) {
                        if (--budget.left < 0) throw Error('脚本超过执行指令预算');
                        const i = p.alive[n];
                        if (p.group[i] !== group.index) continue;
                        if (at++ < offset) continue;
                        result.push(p.handle(i));
                        if (result.length === limit) break;
                    }
                    return scriptReadonly(result);
                }),
                point: scriptFunction(handle => {
                    if (typeof handle !== 'string') throw Error('需要物理点句柄');
                    const p = world.points.pool,
                        i = p.index(handle);
                    if (i < 0 || p.group[i] !== group.index || !p.active[i] || p.fixed[i])
                        throw Error('物理点已失效或不可编辑');
                    if (points.has(handle)) return points.get(handle);
                    const values = {
                        id: handle,
                        x: p.x[i],
                        y: p.y[i],
                        vx: p.vx[i],
                        vy: p.vy[i],
                        mass: p.mass[i],
                        radius: p.radius[i]
                    };
                    const point = scriptView(
                        key => (Object.hasOwn(values, key) ? values[key] : undefined),
                        (key, v) => {
                            if (!['x', 'y', 'vx', 'vy'].includes(key)) throw Error('只读物理点属性：' + key);
                            scalar(v);
                            values[key] = v;
                            append(() => {
                                const old = p[key][i];
                                p[key][i] = v;
                                if (key === 'x') p.px[i] += v - old;
                                if (key === 'y') p.py[i] += v - old;
                                world.points.revision++;
                                world.points.positionRevision++;
                                p.owner[i]?.readPoint?.(p.ownerIndex[i]);
                            });
                            return v;
                        }
                    );
                    points.set(handle, point);
                    return point;
                })
            });
            liquids.set(id, view);
            return view;
        };
        try {
            const params = scriptReadonly(
                Object.fromEntries(module.parameters.map(d => [d.key, b.params[d.key] ?? d.default]))
            );
            const subject =
                b.kind === 'body'
                    ? bodyView(b.target)
                    : b.kind === 'liquid'
                      ? liquidView(b.target)
                      : scriptReadonly({
                            id: world.id,
                            time: world.time,
                            gravityX: world.config.gravityX,
                            gravityY: world.config.gravityY,
                            space: world.config.space
                        });
            const snapshot = event ? scriptReadonly(event) : undefined;
            const staged = new Map(),
                command = scriptFunction(request => {
                    if (staged.size >= 32) throw Error('每回调最多 32 个结构命令');
                    const job = this.controller.commands.reserve(world, request, b);
                    staged.set(job.id, job);
                    append(() => this.controller.commands.submit(job));
                    return job.id;
                }),
                commandStatus = scriptFunction(id => {
                    if (typeof id !== 'string') throw Error('需要命令 ID');
                    const pending = staged.get(id),
                        status = pending
                            ? {id, state: 'staged', world: world.id, op: pending.request.op, target: pending.request.id}
                            : this.controller.commands.status(id, b);
                    if (status.result) scriptReadonly(status.result);
                    return scriptReadonly(status);
                });
            const ctx = scriptReadonly({
                dt,
                time: world.time,
                params,
                data: ownData,
                body: scriptFunction(bodyView),
                liquid: scriptFunction(liquidView),
                event: snapshot,
                command,
                commandStatus
            });
            program.execute(hook, [subject, ctx, snapshot], budget);
            try {
                for (const apply of commands) apply();
            } catch (error) {
                error.physicsScriptCommit = true;
                throw error;
            }
            b.data = data;
            return true;
        } catch (error) {
            // 这一步的总预算用完不算脚本出错，下一步照常跑
            if (error?.budgetExhausted) return false;
            b.error = {message: error.message, line: error.line || 1, column: error.column || 1, hook};
            if (error.physicsScriptCommit) throw error;
            return false;
        }
    }
}
