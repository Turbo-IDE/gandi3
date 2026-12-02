const {test} = require('tap');
const makeTestVM = require('../fixtures/make-test-vm');
const dispatch = require('../../src/dispatch/central-dispatch');
const BlockType = require('../../src/extension-support/block-type');
const Sprite = require('../../src/sprites/sprite');

// Exercise the real manager, metadata preparation, primitive registration and VM teardown.
// No renderer, remote extension services, browser or source/profile substitution is required.
const fixture = t => {
    const vm = makeTestVM();
    t.teardown(() => vm.disposeAll());
    return vm;
};
const reporter = (id, value, opcode = 'value', blockType = BlockType.REPORTER) => ({
    getInfo () {
        return {id, name: id, blocks: [{opcode, blockType, text: opcode}]};
    },
    [opcode] () {
        return value;
    }
});
const primitive = (vm, id) => vm.runtime.getOpcodeFunction(`${id}_value`);
const installProfile = (vm, id, onInstance, construct) => {
    const profile = {id, blocks: {}, onInstance};
    if (construct) profile.construct = construct;
    vm.extensionManager.addCompileProfile(profile);
};
const inUse = (vm, id) => {
    const sprite = new Sprite(null, vm.runtime);
    const target = sprite.createClone(undefined, {detached: true});
    target.isStage = true;
    vm.runtime.addTarget(target);
    target.blocks.createBlock({
        id: `${id}-used`, opcode: `${id}_value`, inputs: {}, fields: {},
        next: null, parent: null, topLevel: true, shadow: false
    });
    return target;
};
const settle = () => new Promise(resolve => setImmediate(resolve));

// isConstructor's probe must not invoke the actual constructor, and an unknown
// version's construct hook must fall back to exactly one normal construction.
test('unknown constructor: construct runs before one fallback new; onInstance precedes guard and getInfo', t => {
    const vm = fixture(t);
    const id = 'profileFallback';
    const events = [];
    let constructions = 0;
    let instance;
    let hookCalls = 0;
    class Extension {
        constructor (runtime) {
            constructions++;
            events.push('new');
            t.equal(runtime, vm.runtime, 'normal construction receives owning runtime');
            instance = this;
        }
        getInfo () {
            events.push('getInfo');
            return reporter(id, 'fallback').getInfo();
        }
        value () { return 'fallback'; }
    }
    installProfile(vm, id, (candidate, runtime) => {
        hookCalls++;
        events.push('onInstance');
        t.equal(candidate, instance);
        t.equal(runtime, vm.runtime);
        return () => {};
    }, (Constructor, runtime) => {
        events.push('construct');
        t.equal(Constructor, Extension);
        t.equal(runtime, vm.runtime);
        return undefined;
    });
    t.equal(vm.extensionManager.registerExtension(id, Extension, false, () => events.push('guard')), id);
    t.equal(constructions, 1, 'constructor probe and undefined fallback do not double construct');
    t.equal(hookCalls, 1, 'metadata preparation does not repeat onInstance');
    t.same(events.slice(0, 6), ['guard', 'construct', 'new', 'onInstance', 'guard', 'guard']);
    t.ok(events.indexOf('onInstance') < events.indexOf('getInfo'));
    t.equal(vm.runtime.extensionInstances[id], instance);
    t.equal(primitive(vm, id)(), 'fallback', 'legitimate reporter is actually registered');
    t.ok(vm.extensionManager._profileCleanups instanceof Map);
    t.ok(vm.extensionManager._profileCleanups.has(instance));
    t.end();
});

test('known constructor: profile-created instance is registered without another new', t => {
    const vm = fixture(t);
    const id = 'profileKnown';
    let constructions = 0;
    let created;
    const events = [];
    class Extension {
        constructor (runtime) {
            constructions++;
            t.equal(runtime, vm.runtime);
            events.push('new');
        }
        getInfo () { return reporter(id, 'known').getInfo(); }
        value () { return 'known'; }
    }
    installProfile(vm, id, candidate => {
        events.push('onInstance');
        t.equal(candidate, created);
    }, Constructor => {
        events.push('construct');
        created = new Constructor(vm.runtime);
        return created;
    });
    vm.extensionManager.registerExtension(id, Extension);
    t.equal(constructions, 1);
    t.same(events, ['construct', 'new', 'onInstance']);
    t.equal(vm.runtime.extensionInstances[id], created);
    t.equal(primitive(vm, id)(), 'known');
    t.equal(vm.extensionManager._profileCleanups.size, 0, 'optional non-function cleanup is not stored');
    t.end();
});

test('already-created object bypasses construct and profiles exactly once across refresh', async t => {
    const vm = fixture(t);
    const id = 'profileObject';
    const instance = reporter(id, 'object');
    let constructs = 0;
    let hooks = 0;
    installProfile(vm, id, candidate => {
        hooks++;
        t.equal(candidate, instance);
        return () => {};
    }, () => { constructs++; return undefined; });
    vm.extensionManager.registerExtension(id, instance);
    await vm.extensionManager.refreshBlocks(id);
    await vm.extensionManager.refreshBlocks(id);
    t.equal(constructs, 0);
    t.equal(hooks, 1);
    t.equal(vm.extensionManager._profileCleanups.size, 1);
});

for (const operation of ['clear', 'disposeAll', 'delete']) {
    test(`onInstance disposer runs once on ${operation} and repeated teardown`, t => {
        const vm = fixture(t);
        const id = `profileOnce${operation}`;
        const instance = reporter(id, operation);
        let cleanups = 0;
        installProfile(vm, id, () => () => { cleanups++; });
        vm.extensionManager.registerExtension(id, instance);
        const service = vm.extensionManager._loadedExtensions.get(id);
        t.equal(cleanups, 0);
        if (operation === 'delete') vm.extensionManager.deleteExtensionById(id);
        else vm[operation]();
        t.equal(cleanups, 1);
        t.equal(vm.extensionManager._profileCleanups.size, 0);
        t.notOk(dispatch.services[service], 'owned service removed');
        t.notOk(primitive(vm, id), 'owned primitive removed');
        t.notOk(vm.extensionManager.isExtensionLoaded(id));
        vm.clear();
        vm.disposeAll();
        t.equal(cleanups, 1, 'already-drained cleanup never repeats');
        t.end();
    });
}

test('clear aborts old generation before draining cleanup and empties all cleanup records', t => {
    const vm = fixture(t);
    const manager = vm.extensionManager;
    const context = manager._extensionLoadContext();
    t.teardown(() => context.dispose());
    const initialGeneration = manager._projectGeneration;
    const snapshots = [];
    for (const id of ['profileDrainA', 'profileDrainB']) {
        installProfile(vm, id, () => () => snapshots.push({
            id, generation: manager._projectGeneration, aborted: context.signal.aborted,
            guardCode: (() => { try { context.guard(); } catch (error) { return error.code; } })()
        }));
        manager.registerExtension(id, reporter(id, id));
    }
    vm.clear();
    t.equal(snapshots.length, 2);
    t.ok(snapshots.every(item => item.generation > initialGeneration));
    t.ok(snapshots.every(item => item.aborted));
    t.ok(snapshots.every(item => item.guardCode === 'E_PROJECT_CHANGED'));
    t.equal(manager._profileCleanups.size, 0);
    t.end();
});

test('guard failure immediately after construction cleans candidate before any getInfo', t => {
    const vm = fixture(t);
    const id = 'profileGuard';
    const events = [];
    let instance;
    const error = Object.assign(new Error('stale constructor'), {code: 'E_PROJECT_CHANGED'});
    class Extension {
        constructor () { instance = this; events.push('new'); }
        getInfo () { events.push('getInfo'); return reporter(id, 'no').getInfo(); }
        value () { return 'no'; }
    }
    installProfile(vm, id, () => {
        events.push('onInstance');
        return () => events.push('cleanup');
    });
    t.throws(() => vm.extensionManager.registerExtension(id, Extension, false, () => {
        events.push('guard');
        if (instance) throw error;
    }), {code: 'E_PROJECT_CHANGED'});
    t.same(events, ['guard', 'new', 'onInstance', 'guard', 'cleanup']);
    t.notOk(vm.extensionManager._profileCleanups.has(instance));
    t.notOk(vm.extensionManager.isExtensionLoaded(id));
    t.notOk(primitive(vm, id));
    t.end();
});

test('getInfo throws after onInstance: failed candidate cleanup is drained exactly once', t => {
    const vm = fixture(t);
    const id = 'profileBadInfo';
    const instance = reporter(id, 'no');
    const events = [];
    instance.getInfo = () => { events.push('getInfo'); throw new Error('metadata failure'); };
    installProfile(vm, id, () => {
        events.push('onInstance');
        return () => events.push('cleanup');
    });
    t.throws(() => vm.extensionManager.registerExtension(id, instance), /metadata failure/);
    t.same(events, ['onInstance', 'getInfo', 'cleanup']);
    t.equal(vm.extensionManager._profileCleanups.size, 0);
    vm.clear();
    t.equal(events.filter(event => event === 'cleanup').length, 1);
    t.notOk(vm.extensionManager.isExtensionLoaded(id));
    t.end();
});

for (const rejection of ['opcode', 'type', 'getInfo']) {
    test(`replacement rejected for ${rejection}: incoming cleanup only, previous instance remains live`, t => {
        const vm = fixture(t);
        const id = `profileRejected${rejection}`;
        const old = reporter(id, 'old');
        const incoming = rejection === 'opcode' ? reporter(id, 'incoming', 'other') :
            reporter(id, 'incoming', 'value', rejection === 'type' ? BlockType.COMMAND : BlockType.REPORTER);
        if (rejection === 'getInfo') incoming.getInfo = () => { throw new Error('incoming metadata failed'); };
        const disposed = [];
        installProfile(vm, id, candidate => () => disposed.push(candidate));
        vm.extensionManager.registerExtension(id, old);
        const service = vm.extensionManager._loadedExtensions.get(id);
        inUse(vm, id);
        const expected = rejection === 'opcode' ? {cause: {code: 'OPCODE_NOT_FOUND'}} :
            rejection === 'type' ? {cause: {code: 'BLOCK_TYPE_CHANGED'}} : /incoming metadata failed/;
        t.throws(() => vm.extensionManager.registerExtension(id, incoming, true), expected);
        t.same(disposed, [incoming]);
        t.equal(dispatch.services[service], old);
        t.equal(vm.runtime.extensionInstances[id], old);
        t.equal(primitive(vm, id)(), 'old');
        t.ok(vm.extensionManager._profileCleanups.has(old));
        t.notOk(vm.extensionManager._profileCleanups.has(incoming));
        vm.clear();
        t.same(disposed, [incoming, old], 'later teardown still releases old live instance');
        t.end();
    });
}

test('successful replacement cleans previous once and keeps incoming cleanup until teardown', async t => {
    const vm = fixture(t);
    const id = 'profileReplace';
    const old = reporter(id, 'old');
    const incoming = reporter(id, 'incoming');
    const disposed = [];
    installProfile(vm, id, candidate => () => disposed.push(candidate));
    vm.extensionManager.registerExtension(id, old);
    const service = vm.extensionManager._loadedExtensions.get(id);
    t.equal(vm.extensionManager.registerExtension(id, incoming, true), id);
    t.same(disposed, [old]);
    t.equal(dispatch.services[service], incoming);
    await settle();
    t.equal(primitive(vm, id)(), 'incoming', 'real refresh installs incoming reporter');
    t.equal(vm.runtime.extensionInstances[id], incoming);
    t.notOk(vm.extensionManager._profileCleanups.has(old));
    t.ok(vm.extensionManager._profileCleanups.has(incoming));
    vm.extensionManager.deleteExtensionById(id);
    vm.clear();
    t.same(disposed, [old, incoming]);
});

test('cleanup reentrancy: record removed before nested clear, each instance disposed once', t => {
    const vm = fixture(t);
    const id = 'profileReentrant';
    const otherId = 'profileReentrantOther';
    const instance = reporter(id, 'a');
    const other = reporter(otherId, 'b');
    const disposed = [];
    const observed = [];
    installProfile(vm, id, candidate => () => {
        observed.push(vm.extensionManager._profileCleanups.has(candidate));
        disposed.push(candidate);
        vm.extensionManager.clearLoadedExtensions();
    });
    installProfile(vm, otherId, candidate => () => disposed.push(candidate));
    vm.extensionManager.registerExtension(id, instance);
    vm.extensionManager.registerExtension(otherId, other);
    t.doesNotThrow(() => vm.clear());
    t.same(observed, [false], 'cleanup cannot find and rerun its own record');
    t.same(disposed, [instance, other]);
    t.equal(vm.extensionManager._profileCleanups.size, 0);
    vm.disposeAll();
    t.equal(disposed.length, 2);
    t.end();
});

test('throwing cleanup is contained and does not prevent remaining profiles being drained', t => {
    const vm = fixture(t);
    let first = 0;
    let second = 0;
    installProfile(vm, 'profileThrowA', () => () => { first++; throw new Error('cleanup failure'); });
    installProfile(vm, 'profileThrowB', () => () => { second++; });
    vm.extensionManager.registerExtension('profileThrowA', reporter('profileThrowA', 'a'));
    vm.extensionManager.registerExtension('profileThrowB', reporter('profileThrowB', 'b'));
    t.doesNotThrow(() => vm.clear());
    t.equal(first, 1);
    t.equal(second, 1);
    t.equal(vm.extensionManager._profileCleanups.size, 0);
    vm.disposeAll();
    t.equal(first, 1);
    t.equal(second, 1);
    t.end();
});

test('onInstance throws: registration remains usable and no phantom cleanup record is stored', t => {
    const vm = fixture(t);
    const id = 'profileHookThrow';
    let calls = 0;
    installProfile(vm, id, () => { calls++; throw new Error('profile hook failure'); });
    t.doesNotThrow(() => vm.extensionManager.registerExtension(id, reporter(id, 'usable')));
    t.equal(calls, 1);
    t.equal(primitive(vm, id)(), 'usable');
    t.equal(vm.extensionManager._profileCleanups.size, 0);
    t.doesNotThrow(() => vm.clear());
    t.end();
});

test('replacement cleanup which clears project cannot resurrect the incoming dispatch service', t => {
    const vm = fixture(t);
    const manager = vm.extensionManager;
    const id = 'profileReplaceClear';
    const old = reporter(id, 'old');
    const incoming = reporter(id, 'incoming');
    const disposed = [];
    installProfile(vm, id, candidate => () => {
        disposed.push(candidate);
        if (candidate === old) vm.clear();
    });
    manager.registerExtension(id, old);
    const service = manager._loadedExtensions.get(id);
    const context = manager._extensionLoadContext();
    t.teardown(() => context.dispose());
    t.throws(() => manager.registerExtension(id, incoming, true, context.guard), {code: 'E_PROJECT_CHANGED'});
    t.same(disposed, [old, incoming]);
    t.notOk(dispatch.services[service], 'generation abort must not leave incoming service resurrected');
    t.notOk(manager._ownedExtensionServices.has(service), 'no failed candidate service ownership remains');
    t.equal(manager._profileCleanups.size, 0);
    t.notOk(manager.isExtensionLoaded(id));
    t.notOk(primitive(vm, id));
    t.end();
});

test('metadata failure after dispatch publication removes the failed candidate service', t => {
    const vm = fixture(t);
    const id = 'profileLateInfo';
    const instance = reporter(id, 'candidate');
    const validInfo = instance.getInfo.bind(instance);
    let reads = 0;
    let cleanups = 0;
    instance.getInfo = () => {
        reads++;
        if (reads === 2) throw new Error('second metadata read failed');
        return validInfo();
    };
    installProfile(vm, id, () => () => { cleanups++; });
    t.teardown(() => {
        for (const [name, provider] of Object.entries(dispatch.services)) {
            if (provider === instance) delete dispatch.services[name];
        }
    });
    t.throws(() => vm.extensionManager.registerExtension(id, instance), /second metadata read failed/);
    t.equal(reads, 2, 'uses real first getInfo and subsequent dispatch metadata retrieval');
    t.equal(cleanups, 1);
    t.equal(vm.extensionManager._profileCleanups.size, 0);
    t.same(Object.entries(dispatch.services).filter(([, provider]) => provider === instance), [],
        'failed metadata cannot leave a globally published candidate service');
    t.notOk(vm.extensionManager.isExtensionLoaded(id));
    t.notOk(primitive(vm, id));
    t.end();
});

test('guard rejection after dispatch publication removes the failed candidate service', t => {
    const vm = fixture(t);
    const id = 'profilePublishedGuard';
    const instance = reporter(id, 'candidate');
    let cleanups = 0;
    const error = Object.assign(new Error('guard changed after publication'), {code: 'E_PROJECT_CHANGED'});
    installProfile(vm, id, () => () => { cleanups++; });
    t.teardown(() => {
        for (const [name, provider] of Object.entries(dispatch.services)) {
            if (provider === instance) delete dispatch.services[name];
        }
    });
    t.throws(() => vm.extensionManager.registerExtension(id, instance, false, () => {
        if (Object.values(dispatch.services).includes(instance)) throw error;
    }), {code: 'E_PROJECT_CHANGED'});
    t.equal(cleanups, 1);
    t.equal(vm.extensionManager._profileCleanups.size, 0);
    t.same(Object.entries(dispatch.services).filter(([, provider]) => provider === instance), [],
        'failed guard cannot leave a globally published candidate service');
    t.notOk(vm.extensionManager.isExtensionLoaded(id));
    t.notOk(primitive(vm, id));
    t.end();
});

// Refreshing the very same object must not dispose the object that is still the
// registered live extension. This is distinct from replacing it with a new instance.
test('same-object successful replacement does not dispose its still-live profile', async t => {
    const vm = fixture(t);
    const id = 'profileSameObject';
    const instance = reporter(id, 'same');
    let cleanups = 0;
    let hooks = 0;
    installProfile(vm, id, () => {
        hooks++;
        return () => { cleanups++; };
    });
    vm.extensionManager.registerExtension(id, instance);
    vm.extensionManager.registerExtension(id, instance, true);
    await settle();
    t.equal(cleanups, 0, 'same live instance is not an outgoing replacement');
    t.equal(hooks, 1);
    t.equal(primitive(vm, id)(), 'same');
    t.ok(vm.extensionManager._profileCleanups.has(instance), 'live disposer remains owned');
    vm.clear();
    t.equal(cleanups, 1, 'same live instance is disposed only when finally removed');
});
