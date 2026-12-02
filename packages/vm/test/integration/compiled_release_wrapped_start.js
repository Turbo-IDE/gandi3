/**
 * Physics' soft-body support (gandi-engine physics/src/soft-targets.js cloneCreated) swaps runtime.startHats for the
 * length of a clone's initDrawable: "when I start as a clone" calls for that clone are queued, and replayed through the
 * original startHats afterwards. A released project finds its hats through the registry inside startHats, so the
 * wrapper has to keep working with it. This is that wrapper, written the way soft-targets.js writes it (same queue,
 * same replay), applied to a released player that makes clones.
 *
 * It tests the interplay, not soft-targets.js itself (that needs a soft-body world).
 */
const {test} = require('tap');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestStorage = require('../fixtures/make-test-storage');
const {trustRelease, trustAnything} = require('../fixtures/trust-compiled-programs');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const hat = (opcode, next, fields = {}, inputs = {}) =>
    ({opcode, next, parent: null, inputs, fields, shadow: false, topLevel: true, x: 0, y: 0});
const blk = (opcode, next, parent, fields = {}, inputs = {}) => ({opcode, next, parent, inputs, fields, shadow: false, topLevel: false});

const project = () => ({
    targets: [
        {isStage: true, name: 'Stage', id: 'stage', variables: {V: ['clones', 0]}, lists: {}, broadcasts: {}, blocks: {}, comments: {},
            currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 0},
        {isStage: false, name: 'Hero', id: 'hero', variables: {}, lists: {}, broadcasts: {}, comments: {}, currentCostume: 0, costumes: [], sounds: [],
            volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around', blocks: {
                f: hat('event_whenflagclicked', 'c1'),
                c1: blk('control_create_clone_of', 'c2', 'f', {}, {CLONE_OPTION: [1, 'm']}),
                m: {opcode: 'control_create_clone_of_menu', next: null, parent: 'c1', inputs: {}, fields: {CLONE_OPTION: ['_myself_', null]}, shadow: true, topLevel: false},
                c2: blk('control_create_clone_of', null, 'c1', {}, {CLONE_OPTION: [1, 'm2']}),
                m2: {opcode: 'control_create_clone_of_menu', next: null, parent: 'c2', inputs: {}, fields: {CLONE_OPTION: ['_myself_', null]}, shadow: true, topLevel: false},
                s: hat('control_start_as_clone', 'a'),
                a: blk('data_changevariableby', null, 's', {VARIABLE: ['clones', 'V']}, {VALUE: [1, [4, '1']]})
            }}
    ],
    monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

const frames = async (vm, n = 15) => {
    for (let i = 0; i < n; i++) {
        vm.runtime._step();
        await new Promise(resolve => setImmediate(resolve));
    }
};

/**
 * RenderedTarget.makeClone only calls initDrawable when the runtime has a renderer (otherwise it starts the clone hat itself,
 * a different path). A recording stand-in: every method is a no-op, createDrawable hands out ids.
 */
const installRenderer = runtime => {
    let next = 1;
    const impl = {createDrawable: () => next++, destroyDrawable: () => undefined, getCurrentSkinSize: () => [0, 0],
        getFencedPositionOfDrawable: (id, position) => position, draw: () => undefined};
    runtime.renderer = new Proxy(impl, {get: (target, key) => (key in target ? target[key] : () => undefined)});
    runtime.targets.forEach(target => {
        if (target.renderer === null || target.renderer === undefined) target.renderer = runtime.renderer;
    });
};

/** soft-targets.js cloneCreated(): wrap initDrawable; inside it, queue this clone's start-as-clone and replay after. */
const installSoftTargetWrapper = vm => {
    const runtime = vm.runtime;
    const stats = {wrapped: 0, queued: 0, replayed: 0};
    const original = runtime.constructor.prototype; // eslint-disable-line no-unused-vars
    const RenderedTarget = require('../../src/sprites/rendered-target');
    const initDrawable = RenderedTarget.prototype.initDrawable;
    RenderedTarget.prototype.initDrawable = function (...args) {
        if (this.isOriginal !== false) return initDrawable.apply(this, args);
        const target = this;
        const startHats = runtime.startHats;
        const queued = [];
        let active = true;
        const hats = function (...hatArgs) {
            if (active && hatArgs[0] === 'control_start_as_clone' && hatArgs[2] === target) {
                queued.push(hatArgs);
                stats.queued++;
                return [];
            }
            return startHats.apply(this, hatArgs);
        };
        runtime.startHats = hats;
        stats.wrapped++;
        let result;
        try {
            result = initDrawable.apply(this, args);
        } finally {
            active = false;
            if (runtime.startHats === hats) runtime.startHats = startHats;
        }
        for (const hatArgs of queued) {
            runtime.startHats(...hatArgs);
            stats.replayed++;
        }
        return result;
    };
    return {stats, restore: () => { RenderedTarget.prototype.initDrawable = initDrawable; }};
};

test('clone hats still start from the registry when startHats is wrapped the way soft-targets wraps it', {timeout: 60000}, async t => {
    const editor = new VirtualMachine();
    editor.attachStorage(makeTestStorage());
    editor.setCompilerOptions({enabled: true});
    await editor.loadProject(JSON.stringify(project()));
    const releaseJson = editor.toCompiledJSON();
    editor.quit();

    const player = new VirtualMachine();
    player.attachStorage(makeTestStorage());
    player.setIsPlayerOnly(true);
    trustRelease(player, releaseJson);
    await player.loadProject(releaseJson);
    t.equal(player.runtime.scenes.allOriginalTargets().reduce((n, x) => n + Object.keys(x.blocks._blocks).length, 0), 0, 'the player holds no block');
    installRenderer(player.runtime);
    const wrapper = installSoftTargetWrapper(player);
    try {
        player.greenFlag();
        await frames(player);
        const clones = player.runtime.targets.filter(x => !x.isOriginal).length;
        const counted = Number(player.runtime.getTargetForStage().variables.V.value);
        t.equal(clones, 2, 'two clones were made');
        t.equal(wrapper.stats.wrapped, 2, 'the wrapper really was in the way for both clones');
        t.equal(wrapper.stats.queued, 2, 'and queued both start-as-clone calls');
        t.equal(wrapper.stats.replayed, 2, 'and replayed them through the original startHats');
        t.equal(counted, 2, 'so both clones ran their start-as-clone script from the registry');
        t.equal(player.runtime.startHats.name === 'hats', false, 'and startHats was put back afterwards');
    } finally {
        wrapper.restore();
        player.quit();
    }
});
