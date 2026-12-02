/* A synchronous commit boundary: defer observable notifications, never hold a global context across awaits. */
const guardedCommit = (vm, guard, mutate, id) => {
    if (!guard) return mutate();
    guard();
    const restorers = [];
    const events = [];
    const defer = (owner, name) => {
        if (!owner || typeof owner[name] !== 'function') return;
        const original = owner[name];
        const own = Object.prototype.hasOwnProperty.call(owner, name);
        owner[name] = function (...args) { events.push(() => original.apply(this, args)); return name === 'emit' ? true : undefined; };
        restorers.push(() => { if (own) owner[name] = original; else delete owner[name]; });
    };
    const targets = vm.runtime.scenes?.allOriginalTargets?.() || vm.runtime.targets || [];
    const owners = new Set([vm, vm.runtime, vm.runtime.library, ...targets, ...targets.flatMap(t => [t.blocks, t.frames, t.sprite])]);
    for (const owner of owners) defer(owner, 'emit');
    defer(vm.runtime, 'onTargetMoved');
    for (const target of targets) { defer(target, '_collisionMoved'); defer(target, 'onTargetMoved'); }
    let value;
    let failure;
    let committed = false;
    try {
        value = mutate();
        if (value && typeof value.then === 'function') throw new Error('guardedCommit must be synchronous');
        guard.committed(typeof id === 'function' ? id(value) : id);
        committed = true;
    } catch (error) { failure = error; }
    finally { for (const restore of restorers.reverse()) restore(); }
    if (committed) {
        for (const publish of events) {
            try { publish(); } catch (error) { failure ||= error; }
        }
    }
    if (failure) throw failure;
    return value;
};
module.exports = guardedCommit;
