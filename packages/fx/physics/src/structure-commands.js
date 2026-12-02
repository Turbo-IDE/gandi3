import {scriptJSON} from '@gandi-engine/fx-core/src/script/script-language.js';
import {STRUCTURE_OPERATIONS, prepareStructureOperation} from './structure-operations.js';

export class PhysicsCommands {
    constructor(controller) {
        this.controller = controller;
        this.jobs = new Map();
        this.queue = [];
        this.serial = 0;
        this.generation = globalThis.crypto.randomUUID();
        this.flushing = false;
    }
    reserve(world, request, owner = null) {
        const input = scriptJSON(request);
        if (!input || Array.isArray(input) || !STRUCTURE_OPERATIONS.includes(input.op)) throw Error('未知物理结构命令');
        for (const key of Object.keys(input))
            if (!['op', 'id', 'config', 'mesh', 'pins'].includes(key)) throw Error('未知命令字段：' + key);
        const [kind, action] = input.op.split('.');
        let id = input.id ?? input.config?.id;
        if ((input.mesh !== undefined || input.pins !== undefined) && (kind !== 'soft' || action !== 'create'))
            throw Error('只有创建软体命令接受 mesh/pins');
        if (['remove', 'clear'].includes(action) && input.config && Object.keys(input.config).length)
            throw Error('删除或清空命令不接受配置参数');
        if (action === 'create' && !id) id = 'object:' + globalThis.crypto.randomUUID();
        if (typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 96)
            throw Error('结构命令需要有效对象 ID');
        if (input.id && input.config?.id && input.id !== input.config.id) throw Error('命令对象 ID 不一致');
        if (owner && owner.kind !== 'world' && (owner.kind !== kind || owner.target !== id || action === 'create'))
            throw Error('此脚本只能改变自身对象；场景创建与其他对象操作请绑定世界脚本');
        return {
            id: `command:${this.generation}:${++this.serial}`,
            world,
            owner,
            epoch: owner?.eventEpoch,
            request: {...input, id},
            state: 'queued',
            error: null,
            result: null,
            plan: null
        };
    }
    submit(job) {
        if (this.queue.length >= 256) throw Error('最多 256 个待执行结构命令');
        this.jobs.set(job.id, job);
        this.queue.push(job);
        return job.id;
    }
    enqueue(world, request, owner = null) {
        return this.submit(this.reserve(this.controller.world(world), request, owner));
    }
    valid(job) {
        return (
            !this.controller.disposed &&
            this.controller.worlds.get(job.world.id) === job.world &&
            (!job.owner ||
                (this.controller.scripts.bindings.get(job.owner.id) === job.owner &&
                    job.owner.eventEpoch === job.epoch &&
                    job.owner.enabled &&
                    !job.owner.error))
        );
    }
    finish(job, state, error = null, result = null) {
        job.state = state;
        job.error = error;
        job.result = result;
        job.plan = null;
        this.queue = this.queue.filter(j => j !== job);
        if (state === 'failed') {
            if (job.owner) job.owner.error = {hook: 'command', message: error, line: 1, column: 1};
            else this.controller.error(Error(error));
        }
        for (const [id, old] of this.jobs) {
            if (this.jobs.size <= 512) break;
            if (!['queued', 'preparing', 'ready'].includes(old.state)) this.jobs.delete(id);
        }
    }
    flush(selected = null) {
        if (this.flushing || this.controller.disposed) return;
        this.flushing = true;
        const started = performance.now(),
            waiting = new Set();
        let count = 0;
        try {
            for (const job of [...this.queue]) {
                if ((selected && job.world !== selected) || waiting.has(job.world)) continue;
                if (count >= 32 || (count > 0 && performance.now() - started >= 4)) break;
                count++;
                if (!this.valid(job)) {
                    this.finish(job, 'cancelled', '目标、脚本或世界已改变');
                    continue;
                }
                if (job.world.engine.isLocked()) {
                    waiting.add(job.world);
                    continue;
                }
                try {
                    if (job.state === 'queued') {
                        const plan = prepareStructureOperation(this.controller, job.world, job.request);
                        job.state = 'preparing';
                        if (plan?.then) {
                            plan.then(
                                value => {
                                    if (job.state !== 'preparing') return;
                                    if (!this.valid(job)) {
                                        this.finish(job, 'cancelled', '目标已改变');
                                        return;
                                    }
                                    job.plan = value;
                                    job.state = 'ready';
                                    this.controller.requestDraw();
                                },
                                error => {
                                    if (job.state === 'preparing')
                                        this.finish(job, this.valid(job) ? 'failed' : 'cancelled', error.message);
                                }
                            );
                        } else {
                            job.plan = plan;
                            job.state = 'ready';
                        }
                    }
                    if (job.state !== 'ready') {
                        waiting.add(job.world);
                        continue;
                    }
                    if (!this.valid(job)) {
                        this.finish(job, 'cancelled', '目标已改变');
                        continue;
                    }
                    job.plan.guard?.();
                    const result = job.plan.apply();
                    if (result?.then) throw Error('结构提交必须同步');
                    this.finish(job, 'applied', null, result);
                } catch (error) {
                    this.finish(job, 'failed', error.message);
                }
            }
        } finally {
            this.flushing = false;
        }
    }
    status(id, owner = null) {
        const j = this.jobs.get(id);
        if (!j) return {id, state: 'expired', error: '命令不存在或记录已过期'};
        if (owner && j.owner !== owner) throw Error('脚本不能查询其他绑定的命令');
        return {
            id: j.id,
            state: j.state,
            world: j.world.id,
            op: j.request.op,
            target: j.request.id,
            error: j.error,
            result: j.result && {...j.result}
        };
    }
    inspect() {
        return {
            pending: this.queue.length,
            operations: [...STRUCTURE_OPERATIONS],
            jobs: [...this.jobs.keys()].map(id => this.status(id))
        };
    }
    cancel(id) {
        const job = this.jobs.get(id);
        if (!job || !this.queue.includes(job)) return false;
        this.finish(job, 'cancelled', '命令已取消');
        return true;
    }
    cancelWorld(world) {
        for (const j of [...this.queue]) if (j.world === world) this.finish(j, 'cancelled', '世界已停止或重置');
    }
    clear() {
        for (const j of [...this.queue]) this.finish(j, 'cancelled', '物理配置已重新加载或扩展已卸载');
        this.jobs.clear();
        this.queue = [];
    }
    capture(world) {
        return this.queue.filter(j => j.world === world).map(j => j.id);
    }
    restore(world, saved) {
        const keep = new Set(saved || []);
        for (const j of [...this.queue])
            if (j.world === world && !keep.has(j.id)) {
                this.queue = this.queue.filter(v => v !== j);
                this.jobs.delete(j.id);
            }
    }
}
