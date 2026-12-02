const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const sb3 = require('../../src/serialization/sb3');

const IDS = ['gandiLighting', 'gandiParticles', 'gandiPhysics'];
const clone = value => JSON.parse(JSON.stringify(value));
const rig = value => ({'gandi3.engine': value});
const newVM = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    // Never reach the network for JSON-only fixtures.
    const known = new Map();
    for (const target of vm.runtime.targets) {
        for (const item of [...target.sprite.costumes, ...target.sprite.sounds]) {
            if (item.asset) known.set(item.asset.assetId, item.asset);
        }
    }
    vm.runtime.storage.load = (type, id) => Promise.resolve(known.get(id) || null);
    return vm;
};
const minimalInfo = id => ({
    getInfo: () => ({id, name: `${id} fixture`, blocks: [{opcode: 'probe', blockType: 'reporter', text: 'probe'}]}),
    probe: () => 42
});
// Observe the existing installTargets orchestration without downloading browser-only engines.
// Register through the real manager/runtime so loaded state, category and primitives are tested.
const observeLoader = (vm, expected, events) => {
    let approved = false;
    vm.extensionManager.needsGandiExtensionServices = () => false;
    vm.extensionManager.loadExtensionURL = async (id, replace, options) => {
        events.push(`load:${id}`);
        if (vm.extensionManager.isBuiltinExtension(id)) return vm.extensionManager.loadExtensionIdSync(id);
        if (!approved) throw new Error('loader ran before confirmation');
        options.guard?.();
        if (!expected.includes(id)) throw new Error(`unexpected dependency ${id}`);
        vm.extensionManager.registerExtension(id, minimalInfo(id), false, options.guard);
        return [id];
    };
    return {confirmExtensionsCallBack: async entries => {
        events.push('approval');
        approved = true;
        testAssertions(entries.map(entry => entry.id).sort(), expected.slice().sort());
    }};
};
const testAssertions = (actual, expected) => require('assert').deepStrictEqual(actual, expected);
const metadataReady = async vm => {
    // dispatch registration is promise based, independently from isExtensionLoaded.
    await new Promise(resolve => setImmediate(resolve));
};

const suite = async () => {
    await test('stage assembly roundtrip: disabled data still infers engines with zero opcodes', async t => {
        const vm = await newVM();
        const stage = vm.runtime.getTargetForStage();
        stage.extensionStorage = rig({v: 1, scene: {
            physicsWorld: {enabled: false, gravity: 0}, lighting: {on: false, intensity: 0},
            particles: {on: false, max: 0}
        }});
        const saved = JSON.parse(vm.toJSON());
        t.same(saved.extensions.slice().sort(), IDS, 'serializer writes all configured native IDs');
        saved.extensions.push('https://untrusted.invalid/arbitrary.js', 'UnknownEngine');
        const parsed = await sb3.deserialize(clone(saved), vm.runtime, null, false);
        t.same([...parsed.extensions.extensionIDs].sort(), IDS, 'deserializer ignores arbitrary extensions entries');
        t.same(parsed.targets.find(target => target.isStage).extensionStorage, stage.extensionStorage,
            'inactive configuration is preserved');
        vm.quit();
    });

    await test('objects and real per-costume rows are symmetric and empty/malformed sections do not imply engines', async t => {
        const vm = await newVM();
        const sprite = vm.runtime.targets.find(target => !target.isStage);
        const sections = [
            {objects: {'': {data: {physics: {enabled: false}, material: {receive: 0}},
                items: {emitter: [{id: 'off', enabled: false}]}}}},
            {costumes: {'costume one': {items: {
                hull: [{id: 'body', enabled: false}], light: [{id: 'light', intensity: 0}],
                emitter: [{id: 'particle', enabled: false}]
            }}}}
        ];
        for (const section of sections) {
            sprite.extensionStorage = rig({v: 1, ...section});
            const saved = JSON.parse(vm.toJSON());
            t.same(saved.extensions.slice().sort(), IDS, 'serialize real objects/costumes');
            const parsed = await sb3.deserialize(clone(saved), vm.runtime, null, false);
            t.same([...parsed.extensions.extensionIDs].sort(), IDS, 'reopen same known dependencies');
        }
        sprite.extensionStorage = rig({v: 1, scene: {physicsWorld: false, lighting: 'x', particles: []},
            objects: {'': {data: {physics: 0, material: true}, items: {hull: [], light: [], emitter: []}}},
            costumes: {'one': {items: {hull: 'not a list', light: {}, emitter: null}}}});
        const empty = JSON.parse(vm.toJSON());
        t.same(empty.extensions, [], 'malformed/empty values add nothing');
        const parsed = await sb3.deserialize(clone(empty), vm.runtime, null, false);
        t.same([...parsed.extensions.extensionIDs], [], 'empty reopen likewise adds nothing');
        vm.quit();
    });

    await test('saved assembly-only project uses ordinary approval then publishes loaded/category/primitives', async t => {
        const vm = await newVM();
        const sprite = vm.runtime.targets.find(target => !target.isStage);
        sprite.extensionStorage = rig({v: 1, costumes: {'造型1': {items: {
            hull: [{source: 'box'}], light: [{intensity: 0}], emitter: [{asset: 'rain', enabled: false}]
        }}}});
        const zipped = await vm.saveProjectSb3('nodebuffer');
        const events = [];
        const options = observeLoader(vm, IDS, events);
        await vm.loadProject(zipped, null, options);
        await metadataReady(vm);
        t.equal(events[0], 'approval', 'consent precedes loads');
        t.same(events.slice(1).sort(), IDS.map(id => `load:${id}`), 'all and only known engines loaded');
        for (const id of IDS) {
            t.ok(vm.extensionManager.isExtensionLoaded(id), `${id} loaded metadata`);
            t.ok(vm.runtime._blockInfo.some(info => info.id === id), `${id} category registered`);
            t.equal(typeof vm.runtime._primitives[`${id}_probe`], 'function', `${id} primitive registered`);
        }
        t.equal(Object.keys(vm.runtime.targets.find(target => !target.isStage).blocks._blocks).length, 0,
            'no opcode was used to force registration');
        vm.quit();
    });

    await test('dormant scene assembly dependencies reach installTargets before deferred targets parse', async t => {
        const vm = await newVM();
        const saved = JSON.parse(vm.toJSON());
        const dormant = clone(saved.targets);
        dormant.forEach(target => { target.id = `dormant-${target.id}`; });
        dormant.find(target => !target.isStage).extensionStorage = rig({v: 1, costumes: {'only': {
            items: {emitter: [{id: 'inactive', enabled: false}]}
        }}});
        saved.scenes = [{id: 'entry', name: 'Entry'}, {id: 'dormant', name: 'Dormant', targets: dormant}];
        saved.entryScene = 'entry'; saved.currentScene = 'entry';
        saved.extensions = ['UnknownEngine'];
        const parsed = await sb3.deserialize(clone(saved), vm.runtime, null, false);
        t.same([...parsed.extensions.extensionIDs], ['gandiParticles'], 'early dormant storage-only dependency');
        const events = [];
        const options = observeLoader(vm, ['gandiParticles'], events);
        vm.extensionManager.injectExtension('gandiScene', require('../../src/extensions/gandi_scene'));
        saved.projectVersion = 3;
        await vm.deserializeProject(saved, null, null, options);
        await metadataReady(vm);
        t.ok(events.includes('load:gandiParticles'), 'loaded before dormant scene parse');
        t.ok(vm.runtime.scenes.allOriginalTargets().some(target => target.extensionStorage['gandi3.engine']),
            'deferred targets retained their assembly');
        vm.quit();
    });

    await test('dependency inference cannot bypass declined approval or existing generation guard', async t => {
        const vm = await newVM();
        const saved = JSON.parse(vm.toJSON());
        saved.targets[0].extensionStorage = rig({v: 1, scene: {physicsWorld: {enabled: false}}});
        saved.projectVersion = 3;
        let loads = 0;
        vm.extensionManager.needsGandiExtensionServices = () => false;
        vm.extensionManager.loadExtensionURL = async () => { loads++; };
        await t.rejects(vm.deserializeProject(clone(saved), null, null, {
            confirmExtensionsCallBack: async () => { throw new Error('approval declined'); }
        }), /approval declined/);
        t.equal(loads, 0, 'declined approval runs no loader');
        const stopped = Object.assign(new Error('generation changed'), {code: 'E_PROJECT_CHANGED'});
        await t.rejects(sb3.deserialize(clone(saved), vm.runtime, null, false, {
            guard: () => { throw stopped; }
        }), {code: 'E_PROJECT_CHANGED'}, 'existing entry guard remains before dependency scan');
        t.equal(loads, 0, 'guard rejection runs no loader');
        let guardCalls = 0;
        await t.rejects(sb3.deserialize(clone(saved), vm.runtime, null, false, {
            detached: true,
            guard: () => { if (++guardCalls > 1) throw stopped; }
        }), {code: 'E_PROJECT_CHANGED'}, 'generation change during async preparation still rejects');
        t.equal(loads, 0, 'late guard rejection runs no loader');
        vm.quit();
    });

    await test('single-sprite and deferred scene parsers infer stored costume-only dependencies', async t => {
        const vm = await newVM();
        const source = JSON.parse(vm.toJSON()).targets.find(target => !target.isStage);
        source.extensionStorage = rig({v: 1, costumes: {'only': {items: {emitter: [{id: 'off', enabled: false}]}}}});
        const spriteImport = await sb3.deserialize(clone(source), vm.runtime, null, true, {detached: true});
        t.same([...spriteImport.extensions.extensionIDs], ['gandiParticles'], 'single sprite import inference');
        const accumulator = {extensionIDs: new Set(), extensionURLs: new Map()};
        const deferred = await sb3.deserializeSceneTargets([source], vm.runtime, null, accumulator);
        t.same([...accumulator.extensionIDs], ['gandiParticles'], 'direct deferred parser inference');
        t.same(deferred.targets[0].extensionStorage, source.extensionStorage, 'costume storage retained');
        vm.quit();
    });

    await test('nonbuiltin declared URLs retain ordinary consent and resolution precedence', async t => {
        const vm = await newVM();
        const saved = JSON.parse(vm.toJSON());
        saved.targets[0].extensionStorage = rig({v: 1, scene: {physicsWorld: {enabled: false}}});
        const url = 'https://example.invalid/authorized-fixture.js';
        saved.extensionURLs = {gandiPhysics: url};
        saved.extensions = ['Untrusted'];
        saved.projectVersion = 3;
        const events = [];
        vm.extensionManager.needsGandiExtensionServices = () => false;
        vm.extensionManager.loadExtensionURL = async resolved => {
            events.push(resolved);
            t.equal(events[0], 'approved', 'ordinary confirmation still precedes URL resolution');
        };
        await vm.deserializeProject(saved, null, null, {confirmExtensionsCallBack: async entries => {
            t.same(entries, [{id: 'gandiPhysics', url}], 'existing explicit URL goes through consent');
            events.push('approved');
        }});
        t.same(events, ['approved', url], 'inference does not rewrite loader precedence');
        vm.quit();
    });

    await test('builtin resolution still precedes declared URL; unused arbitrary URLs are ignored', async t => {
        const vm = await newVM();
        const saved = JSON.parse(vm.toJSON());
        saved.targets[0].extensionStorage = rig({v: 1, scene: {physicsWorld: {enabled: false}}});
        saved.extensions = ['Untrusted', 'https://untrusted.invalid/a.js'];
        saved.extensionURLs = {gandiPhysics: 'https://untrusted.invalid/replacement.js',
            Untrusted: 'https://untrusted.invalid/unused.js'};
        vm.extensionManager.injectExtension('gandiPhysics', class {
            getInfo () { return minimalInfo('gandiPhysics').getInfo(); }
            probe () { return 42; }
        });
        let confirms = 0; let network = 0;
        vm.extensionManager.loadExternalExtensionToLibrary = async () => { network++; throw new Error('unexpected'); };
        saved.projectVersion = 3;
        await vm.deserializeProject(saved, null, null, {confirmExtensionsCallBack: async () => { confirms++; }});
        await metadataReady(vm);
        t.equal(network, 0, 'ordinary builtin wins over forged URL and unused URLs never load');
        t.equal(confirms, 0, 'builtin keeps existing no-third-party-confirm policy');
        t.ok(vm.extensionManager.isExtensionLoaded('gandiPhysics'), 'native ID resolved');
        t.notOk(vm.extensionManager.isExtensionLoaded('Untrusted'), 'arbitrary listed ID ignored');
        vm.quit();
    });
};
suite().catch(error => { console.error(error); process.exitCode = 1; });
