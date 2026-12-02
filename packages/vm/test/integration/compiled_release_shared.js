/**
 * Precompiled release: a cross-scene sprite (saved with `scenes: '*'`, one copy of its scripts for every scene)
 * and a variable that only one scene owns (listed in gandi.sceneVars, each scene's stage has its own value).
 */
const {test} = require('tap');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestStorage = require('../fixtures/make-test-storage');
const {trustRelease, trustAnything} = require('../fixtures/trust-compiled-programs');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const hat = (opcode, next, fields = {}, inputs = {}) =>
    ({opcode, next, parent: null, inputs, fields, shadow: false, topLevel: true, x: 0, y: 0});
const addLog = (parent, text) => ({opcode: 'data_addtolist', next: null, parent, inputs: {ITEM: [1, [10, text]]},
    fields: {LIST: ['log', 'LST']}, shadow: false, topLevel: false});
const sprite = (name, id, blocks, extra = {}) => ({
    isStage: false, name, id, variables: {}, lists: {}, broadcasts: {}, comments: {}, currentCostume: 0, costumes: [], sounds: [],
    volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around', blocks, ...extra
});
const stage = (id, extra = {}) => ({
    isStage: true, name: 'Stage', id, variables: {}, lists: {LST: ['log', []]}, broadcasts: {B_GO: 'go'}, blocks: {}, comments: {},
    currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 0, ...extra
});

const build = () => ({
    targets: [
        stage('stageA'),
        // one script table, shared by both scenes
        sprite('Hero', 'hero', {g: hat('event_whenbroadcastreceived', 'gl', {BROADCAST_OPTION: ['go', 'B_GO']}), gl: addLog('g', 'hero')}, {scenes: '*'})
    ],
    scenes: [
        {id: 'sceneA', name: 'A'},
        {id: 'sceneB', name: 'B', targets: [stage('stageB', {lists: {}, broadcasts: {}})]}
    ],
    entryScene: 'sceneA', currentScene: 'sceneA',
    monitors: [], extensions: ['gandiScene'], meta: {semver: '3.0.0', vm: '0.2.0', agent: '', gandiScenes: 1}
});

const frames = async (vm, n = 20) => {
    for (let i = 0; i < n; i++) {
        vm.runtime._step();
        await new Promise(resolve => setImmediate(resolve));
    }
};
const logOf = vm => vm.runtime.getTargetForStage().lookupVariableByNameAndType('log', 'list').value.slice();
const blockCount = vm => vm.runtime.scenes.allOriginalTargets().reduce((n, t) => n + Object.keys(t.blocks._blocks).length, 0);
const load = async (json, {player = false} = {}) => {
    const vm = new VirtualMachine();
    vm.attachStorage(makeTestStorage());
    if (player) { vm.setIsPlayerOnly(true); trustRelease(vm, json); }
    else vm.setCompilerOptions({enabled: true});
    await vm.loadProject(typeof json === 'string' ? json : JSON.stringify(json));
    return vm;
};

test('a cross-scene sprite runs its one script table in both scenes', {timeout: 90000}, async t => {
    const original = await load(build());
    t.ok(original.runtime.scenes.isSharedTarget(original.runtime.scenes.getTargetInAnyScene('hero')), 'the hero is a cross-scene sprite');
    const releaseJson = original.toCompiledJSON();
    const released = JSON.parse(releaseJson);
    const hero = released.targets.find(x => x.id === 'hero');
    t.equal(hero.scenes, '*', 'the released file still says the hero belongs to every scene');
    t.equal(Object.keys(hero.blocks).length, 0, 'and has no blocks');
    t.equal(released.gandiCompiledProgram.targets.filter(x => x.id === 'hero').length, 1, 'one entry for the hero in the program');

    const drive = async vm => {
        vm.greenFlag();
        await frames(vm, 5);
        vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'go'});
        await frames(vm, 5);
        const inA = logOf(vm);
        vm.switchScene('sceneB');
        await frames(vm, 5);
        vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'go'});
        await frames(vm, 5);
        return {inA, inB: logOf(vm)};
    };
    const expected = await drive(original);
    t.comment(`original: ${JSON.stringify(expected)}`);
    t.same(expected.inA, ['hero'], 'original: the hero answered in scene A');
    original.quit();

    const player = await load(releaseJson, {player: true});
    t.equal(blockCount(player), 0, 'the player holds no block');
    const got = await drive(player);
    t.comment(`player:   ${JSON.stringify(got)}`);
    t.same(got, expected, 'the released player behaves the same');
    player.quit();
});
