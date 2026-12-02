/**
 * Precompiled release: a variable that only one scene owns (version-2 `gandi.sceneVars`): the same id is a different
 * Variable on each scene's stage, with its own value. Scripts in each scene read and write "their" one.
 * Variables the compiler keeps in unboxed number slots are recorded by id in the program, so this checks that a
 * scene variable with the same id on two stages still works as two variables after release.
 */
const {test} = require('tap');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestStorage = require('../fixtures/make-test-storage');
const {trustRelease, trustAnything} = require('../fixtures/trust-compiled-programs');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const hat = (opcode, next, fields = {}, inputs = {}) =>
    ({opcode, next, parent: null, inputs, fields, shadow: false, topLevel: true, x: 0, y: 0});
const stack = (opcode, next, parent, fields, inputs) => ({opcode, next, parent, inputs, fields, shadow: false, topLevel: false});
const sprite = (name, id, blocks) => ({
    isStage: false, name, id, variables: {}, lists: {}, broadcasts: {}, comments: {}, currentCostume: 0, costumes: [], sounds: [],
    volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around', blocks
});
const stage = (id, variables) => ({
    isStage: true, name: 'Stage', id, variables, lists: {}, broadcasts: {B_GO: 'go'}, blocks: {}, comments: {},
    currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 0
});

// "score" is private to each scene: scene A starts at 10, scene B at 100. Each scene's sprite adds 5 when it hears "go".
const addFive = id => ({
    g: hat('event_whenbroadcastreceived', 'c', {BROADCAST_OPTION: ['go', 'B_GO']}),
    c: stack('data_changevariableby', null, 'g', {VARIABLE: ['score', 'SCORE']}, {VALUE: [1, [4, '5']]})
});
const build = () => ({
    targets: [stage('stageA', {SCORE: ['score', 10]}), sprite('P', 'pA', addFive('A'))],
    scenes: [
        {id: 'sceneA', name: 'A'},
        {id: 'sceneB', name: 'B', targets: [stage('stageB', {SCORE: ['score', 100]}), sprite('P', 'pB', addFive('B'))]}
    ],
    entryScene: 'sceneA', currentScene: 'sceneA',
    gandi: {sceneVars: {version: 2, ids: ['SCORE']}},
    monitors: [], extensions: ['gandiScene'], meta: {semver: '3.0.0', vm: '0.2.0', agent: '', gandiScenes: 1}
});

const frames = async (vm, n = 20) => {
    for (let i = 0; i < n; i++) {
        vm.runtime._step();
        await new Promise(resolve => setImmediate(resolve));
    }
};
const scoreIn = (vm, sceneId) => {
    const stageOf = vm.runtime.scenes.get(sceneId).targets
        ? vm.runtime.scenes.get(sceneId).targets.find(x => x.isStage) : vm.runtime.getTargetForStage();
    return Number(stageOf.variables.SCORE.value);
};
const blockCount = vm => vm.runtime.scenes.allOriginalTargets().reduce((n, x) => n + Object.keys(x.blocks._blocks).length, 0);
const load = async (json, {player = false} = {}) => {
    const vm = new VirtualMachine();
    vm.attachStorage(makeTestStorage());
    if (player) { vm.setIsPlayerOnly(true); trustRelease(vm, json); }
    else vm.setCompilerOptions({enabled: true});
    await vm.loadProject(typeof json === 'string' ? json : JSON.stringify(json));
    return vm;
};
const drive = async vm => {
    vm.greenFlag();
    await frames(vm, 3);
    vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'go'});
    await frames(vm, 5);
    const afterA = scoreIn(vm, 'sceneA');
    vm.switchScene('sceneB');
    await frames(vm, 3);
    vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'go'});
    await frames(vm, 5);
    return {afterA, a: scoreIn(vm, 'sceneA'), b: scoreIn(vm, 'sceneB')};
};

test('a scene-private variable stays two variables after release', {timeout: 90000}, async t => {
    const original = await load(build());
    t.ok(original.runtime.scenes.sceneVarIds.has('SCORE'), 'SCORE is a scene variable');
    const releaseJson = original.toCompiledJSON();
    const released = JSON.parse(releaseJson);
    t.same(released.gandi.sceneVars.ids, ['SCORE'], 'the released file still lists it as a scene variable');
    const expected = await drive(original);
    t.comment(`original: ${JSON.stringify(expected)}`);
    t.equal(expected.afterA, 15, 'original: scene A added 5 to its own score');
    t.equal(expected.a, 15, 'original: A kept its value');
    t.equal(expected.b, 105, 'original: scene B added 5 to ITS score (100 -> 105), not to A\'s');
    original.quit();

    const player = await load(releaseJson, {player: true});
    t.equal(blockCount(player), 0, 'the player holds no block');
    const got = await drive(player);
    t.comment(`player:   ${JSON.stringify(got)}`);
    t.same(got, expected, 'the released player kept the two scores apart and moved them the same way');
    player.quit();
});
