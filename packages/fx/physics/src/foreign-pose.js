// Observe real Box2D operations. Never probe ownership by stepping its world
// or by interpreting a zero velocity / an installed extension as a binding.
export class ForeignPoseControl {
    constructor(controller) {
        this.controller = controller;
        this.runtime = controller.runtime;
        this.hooks = [];
        this.targets = new Set();
        this.generation = 0;
        this.disposed = false;
        this.syncing = false;
        this.instance = null;
        this.queryErrors = new WeakMap();
    }
    hook(object, key, around) {
        const original = object?.[key];
        if (typeof original !== 'function') return;
        if (this.hooks.some(h => h.object === object && h.key === key && object[key] === h.wrapper)) return;
        const own = Object.hasOwn(object, key),
            owner = this,
            wrapper = function (...args) {
                if (owner.disposed || owner.instance !== owner.runtime.ext_box2d) return original.apply(this, args);
                return around.call(this, original, args);
            };
        try {
            object[key] = wrapper;
        } catch {
            return;
        }
        if (object[key] === wrapper) this.hooks.push({object, key, original, own, wrapper});
    }
    unhook() {
        for (const h of this.hooks)
            if (h.object[h.key] === h.wrapper) {
                if (h.own) h.object[h.key] = h.original;
                else delete h.object[h.key];
            }
        this.hooks = [];
    }
    replace(next) {
        const old = this.targets;
        this.targets = next;
        this.generation++;
        for (const target of new Set([...old, ...next]))
            if (old.has(target) !== next.has(target))
                try {
                    this.controller.foreignPoseChanged(target);
                } catch (error) {
                    this.controller.error(error);
                }
    }
    observe(target, present) {
        if (!target || target.isStage || this.targets.has(target) === present) return;
        const next = new Set(this.targets);
        if (present) next.add(target);
        else next.delete(target);
        this.replace(next);
    }
    scan(original, receiver, args) {
        const r = this.runtime,
            get = r.getTargetById;
        if (typeof get !== 'function') return original.apply(receiver, args);
        const found = new Set(),
            own = Object.hasOwn(r, 'getTargetById'),
            owner = this;
        const lookup = function (...values) {
            const target = get.apply(this, values);
            if (target && !target.isStage) found.add(target);
            return target;
        };
        try {
            r.getTargetById = lookup;
        } catch {
            return original.apply(receiver, args);
        }
        if (r.getTargetById !== lookup) return original.apply(receiver, args);
        let complete = false;
        try {
            const result = original.apply(receiver, args);
            complete = true;
            return result;
        } finally {
            if (r.getTargetById === lookup) {
                if (own) r.getTargetById = get;
                else delete r.getTargetById;
            }
            if (!owner.disposed) owner.replace(complete ? found : new Set([...owner.targets, ...found]));
        }
    }
    sync() {
        if (this.disposed || this.syncing) return;
        this.syncing = true;
        try {
            const r = this.runtime,
                box = r.ext_box2d;
            if (box !== this.instance) {
                this.unhook();
                this.instance = box;
                this.replace(new Set());
            }
            if (
                !box ||
                box.runtime !== r ||
                typeof box.setPhysicsFor !== 'function' ||
                typeof box._checkMoved !== 'function'
            )
                return;
            const owner = this;
            this.hook(box, 'setPhysicsFor', function (original, args) {
                const body = original.apply(this, args);
                if (body) owner.observe(args[0], true);
                return body;
            });
            for (const method of ['_checkMoved', '_repositionBodies'])
                this.hook(box, method, function (original, args) {
                    return owner.scan(original, this, args);
                });
            this.hook(box, 'disablePhysics', function (original, args) {
                const result = original.apply(this, args);
                owner.observe(args[1]?.target, false);
                return result;
            });
            this.hook(box, 'reset', function (original, args) {
                const result = original.apply(this, args);
                owner.replace(new Set());
                return result;
            });
            // Runtime primitives are bound before the instance wrappers are
            // installed. Cover that dispatch path as well as direct calls.
            this.hook(r._primitives, 'box2d_disablePhysics', function (original, args) {
                const result = original.apply(this, args);
                owner.observe(args[1]?.target, false);
                return result;
            });
            this.hook(r._primitives, 'box2d_reset', function (original, args) {
                const result = original.apply(this, args);
                owner.replace(new Set());
                return result;
            });
        } finally {
            this.syncing = false;
        }
    }
    reset() {
        this.replace(new Set());
    }
    forget(target) {
        this.observe(target, false);
    }
    conflict(target) {
        this.sync();
        return this.owner(target);
    }
    owner(target) {
        if (!target) return '';
        if (this.instance === this.runtime.ext_box2d && this.targets.has(target)) return 'Box2D';
        // Other extensions may expose a pure ownership query through the
        // runtime-local FX registry. Merely registering does not claim sprites.
        for (const provider of this.controller.registry.getProviders('targetPoseOwner')) {
            if (provider === this.controller || typeof provider.ownsTarget !== 'function') continue;
            try {
                if (provider.ownsTarget(target) === true) return String(provider.poseOwnerName || '其他物理扩展');
                this.queryErrors.delete(provider);
            } catch (error) {
                if (this.queryErrors.get(provider) !== error.message) {
                    this.queryErrors.set(provider, error.message);
                    this.controller.error(Error('读取第三方角色控制状态失败：' + error.message));
                }
            }
        }
        return '';
    }
    error(target) {
        const owner = this.conflict(target);
        return owner
            ? `“${target.getName?.() || target.id}”正由 ${owner} 控制；请先解除该扩展的角色物理，本扩展不会同时更新此角色`
            : '';
    }
    assertAvailable(target) {
        const error = this.error(target);
        if (error) throw Error(error);
    }
    inspect() {
        this.sync();
        return {
            box2dObservedTargets: [...this.targets]
                .filter(t => (this.runtime.targets || []).includes(t))
                .map(t => ({id: t.id, name: t.getName?.() || '', isClone: t.isOriginal === false})),
            generation: this.generation
        };
    }
    dispose() {
        this.disposed = true;
        this.unhook();
        this.targets.clear();
        this.instance = null;
    }
}
