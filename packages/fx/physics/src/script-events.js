const hookOf = event =>
    event.type === 'begin'
        ? 'onContactBegin'
        : event.type === 'end'
          ? 'onContactEnd'
          : event.type === 'jointBreak'
            ? 'onJointBreak'
            : event.type === 'pointContact'
              ? event.phase === 'begin'
                  ? 'onContactBegin'
                  : 'onContactEnd'
              : null;
export class PhysicsScriptEvents {
    constructor(scripts) {
        this.scripts = scripts;
        this.pending = new Map();
        this.dropped = new Map();
    }
    matches(b, w, e) {
        if (b.kind === 'world') return true;
        if (b.kind === 'body')
            return (
                (e.a === b.target || e.b === b.target || e.object === b.target) && w.bodies.get(b.target) === b.subject
            );
        return (
            e.type === 'pointContact' && b.target === e.group && w._points?.groups.get(e.group)?.index === e.groupIndex
        );
    }
    queue(world, event) {
        const hook = hookOf(event),
            s = this.scripts;
        if (!hook || !s.bindings.size) return;
        const recipients = [];
        for (const b of s.bindings.values())
            if (
                b.world === world &&
                b.enabled &&
                !b.error &&
                s.alive(b) &&
                this.matches(b, world, event) &&
                s.modules.get(b.moduleId)?.program.hooks.includes(hook)
            )
                recipients.push({binding: b, epoch: b.eventEpoch});
        if (!recipients.length) return;
        const list = this.pending.get(world) || [];
        if (list.length >= 2048) {
            this.dropped.set(world, (this.dropped.get(world) || 0) + 1);
            return;
        }
        list.push({event, hook, recipients});
        this.pending.set(world, list);
    }
    view(b, e) {
        const value = {
            ...e,
            kind: e.type === 'pointContact' ? 'pointGroup' : e.type === 'jointBreak' ? 'joint' : 'body'
        };
        if (b.kind === 'body') {
            value.self = b.target;
            value.other = e.type === 'pointContact' ? e.group : e.a === b.target ? e.b : e.a;
            if (e.b === b.target) {
                value.nx = -(e.nx || 0);
                value.ny = -(e.ny || 0);
                value.shapeSelf = e.shapeB;
                value.shapeOther = e.shapeA;
            } else {
                value.shapeSelf = e.shapeA;
                value.shapeOther = e.shapeB;
            }
        } else if (b.kind === 'liquid') {
            value.self = b.target;
            value.other = e.object;
        }
        return value;
    }
    dispatch(world, dt) {
        const list = this.pending.get(world) || [];
        this.pending.delete(world);
        for (const {event, hook, recipients} of list)
            for (const {binding: b, epoch} of recipients) {
                if (
                    this.scripts.bindings.get(b.id) !== b ||
                    b.world !== world ||
                    !b.initialized ||
                    b.eventEpoch !== epoch
                )
                    continue;
                this.scripts.run(b, hook, dt, this.view(b, event));
            }
    }
    capture(world) {
        return {pending: (this.pending.get(world) || []).slice(), dropped: this.dropped.get(world) || 0};
    }
    restore(world, saved) {
        if (saved?.pending.length) this.pending.set(world, saved.pending);
        else this.pending.delete(world);
        if (saved?.dropped) this.dropped.set(world, saved.dropped);
        else this.dropped.delete(world);
    }
    reset(world) {
        this.pending.delete(world);
        this.dropped.delete(world);
    }
    clear() {
        this.pending.clear();
        this.dropped.clear();
    }
    inspect() {
        return [...new Set([...this.pending.keys(), ...this.dropped.keys()])].map(world => ({
            world: world.id,
            pending: this.pending.get(world)?.length || 0,
            dropped: this.dropped.get(world) || 0
        }));
    }
}
