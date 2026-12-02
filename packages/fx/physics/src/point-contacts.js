// Contact transitions are committed after the solve. Scratch receives one
// transition per rigid object/group; particle scripts receive stable point IDs.
export class PointContacts {
    constructor(system) {
        this.system = system;
        this.previous = new Map();
        this.groups = new Map();
        this.maximum = 80000;
        this.error = '';
    }
    clear() {
        this.previous.clear();
        this.groups.clear();
        this.error = '';
    }
    update(bodyContacts, grains, dt, softContacts) {
        const s = this.system,
            p = s.pool,
            w = s.world,
            next = new Map(),
            groups = new Map(),
            time = w.time + dt;
        const add = (i, other, hit) => {
            if (p.slot[i] < 0 || !s.active(i)) return;
            const group = s.byIndex.get(p.group[i]),
                point = p.handle(i),
                key = point + '|' + other,
                old = next.get(key);
            if (old) {
                old.hit.impulse += hit.impulse;
                if (old.hit.sensor && !hit.sensor) old.hit = {...old.hit, ...hit, impulse: old.hit.impulse};
                return;
            }
            if (next.size >= this.maximum) throw Error('物理点接触事件超过预算，本步事件未提交');
            const owner = p.owner[i],
                index = p.ownerIndex[i],
                generation = owner?.emitter?.pool.generation[index];
            next.set(key, {
                point,
                index,
                owner,
                generation,
                groupIndex: group.index,
                group: group.id,
                groupName: group.external?.emitter.config.name || group.config.name,
                hit: {...hit, world: w.id, space: w.config.space, time}
            });
        };
        try {
            for (const [i, hits] of bodyContacts || [])
                for (const hit of hits) {
                    const data = hit.fixture.getUserData();
                    if (!data?.bodyId) continue;
                    add(i, 'body:' + data.bodyId, {
                        kind: 'body',
                        body: data.bodyId,
                        shape: data.shapeId,
                        colliderId: data.bodyId,
                        sensor: !!hit.sensor,
                        x: hit.x ?? p.x[i] - hit.nx * p.radius[i],
                        y: hit.y ?? p.y[i] - hit.ny * p.radius[i],
                        normalX: hit.nx,
                        normalY: hit.ny,
                        impulse: hit.impulse ?? hit.normalImpulse ?? 0
                    });
                }
            for (let k = 0; k < (grains?.count || 0); k++) {
                const h = grains.items[k];
                for (const [i, j, sign] of [
                    [h.i, h.j, 1],
                    [h.j, h.i, -1]
                ]) {
                    const otherGroup = s.byIndex.get(p.group[j]);
                    if (!otherGroup) continue;
                    add(i, 'point:' + p.handle(j), {
                        kind: 'point',
                        otherPoint: p.handle(j),
                        otherGroup: otherGroup.id,
                        colliderId: otherGroup.id,
                        sensor: false,
                        x: p.x[i] - h.nx * sign * p.radius[i],
                        y: p.y[i] - h.ny * sign * p.radius[i],
                        normalX: h.nx * sign,
                        normalY: h.ny * sign,
                        impulse: h.normalImpulse
                    });
                }
            }
            for (const h of softContacts || [])
                if (h.point !== undefined) {
                    const i = h.point,
                        soft = h.soft,
                        x = h.b.reduce((v, j, k) => v + p.x[j] * h.bw[k], 0),
                        y = h.b.reduce((v, j, k) => v + p.y[j] * h.bw[k], 0);
                    add(i, 'soft:' + s.require(soft.group).index, {
                        kind: 'soft',
                        otherSoft: soft.id,
                        otherGroup: soft.group,
                        colliderId: soft.id,
                        sensor: false,
                        x,
                        y,
                        normalX: h.nx,
                        normalY: h.ny,
                        impulse: h.normalImpulse
                    });
                }
            for (const contact of next.values())
                if (contact.hit.kind === 'body') {
                    const key = contact.hit.body + '\u0000' + contact.groupIndex;
                    let group = groups.get(key);
                    if (!group) {
                        group = {
                            type: 'pointContact',
                            object: contact.hit.body,
                            group: contact.group,
                            groupIndex: contact.groupIndex,
                            groupName: contact.groupName,
                            world: w.id,
                            count: 0,
                            impulse: 0,
                            x: 0,
                            y: 0,
                            sensor: true,
                            time
                        };
                        groups.set(key, group);
                    }
                    group.count++;
                    group.impulse += contact.hit.impulse;
                    group.x += contact.hit.x;
                    group.y += contact.hit.y;
                    group.sensor &&= contact.hit.sensor;
                }
            for (const group of groups.values()) {
                group.x /= group.count;
                group.y /= group.count;
            }
            const events = [];
            for (const [key, group] of groups) if (!this.groups.has(key)) events.push({...group, phase: 'begin'});
            for (const [key, group] of this.groups)
                if (!groups.has(key))
                    events.push({...group, phase: 'end', count: 0, previousCount: group.count, impulse: 0, time});
            if (events.length > w.events.capacity - w.events.count)
                throw Error('物理点接触事件超过队列预算，本步事件未提交');
            for (const [key, contact] of next) if (!this.previous.has(key)) this.emit(contact, 'begin');
            for (const [key, contact] of this.previous) if (!next.has(key)) this.emit(contact, 'end', time);
            for (const event of events) w.events.push(event);
            this.previous = next;
            this.groups = groups;
            this.error = '';
            return true;
        } catch (error) {
            if (this.error !== error.message) w.pointError?.(error);
            this.error = error.message;
            return false;
        }
    }
    /**
     * 这一下碰到的是哪个角色（克隆体就是那一只）；碰到的不是角色（地形、边界、别的点）是 null。
     * 粒子那边靠它决定「当粒子 [通知]」的帽子起在谁身上、「这颗粒子的 [碰到的角色]」读谁的名字。
     */
    targetOf(owner, hit) {
        const controller = owner.manager?.controller;
        if (!controller) return null;
        if (hit.kind === 'body') return controller.objects.get(hit.body)?.target ?? null;
        if (hit.kind === 'soft') {
            // 变成软体的角色：按软体找回它
            for (const e of controller.softTargets.entries.values())
                if (e.world === this.system.world && e.record?.id === hit.otherSoft) return e.target ?? null;
        }
        return null;
    }
    emit(contact, phase, time = contact.hit.time) {
        const {owner, index, generation, hit} = contact;
        if (
            owner?.contactEvents &&
            !owner.released &&
            owner.emitter.pool.slot[index] >= 0 &&
            owner.emitter.pool.generation[index] === generation
        ) {
            const record = {
                ...hit,
                // 和物理帽子里「碰到的 [法线 x]」同名的两项；normalX / normalY 是原来的名字，照旧留着
                nx: hit.normalX,
                ny: hit.normalY,
                phase,
                time,
                ...(phase === 'end' ? {impulse: 0} : {})
            };
            /*
             * 角色本身挂成不可枚举的属性：这条记录会被展开、转 JSON、深拷贝进运行存档，角色对象
             * （一路连着整个运行时）不能跟着进去。要用的地方直接读 `hit.target`。
             */
            Object.defineProperty(record, 'target', {value: this.targetOf(owner, hit), enumerable: false});
            owner.contactEvents.push({index, generation, hit: record});
        }
    }
    inspect() {
        return {pairs: this.previous.size, groups: this.groups.size, error: this.error};
    }
}
