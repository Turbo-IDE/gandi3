/**
 * Precompiled release with the editor's built-in extensions: the scene extension's hats and blocks
 * (single scene), driven the way the engine drives them. The released player has no block.
 */
const {test} = require('tap');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestStorage = require('../fixtures/make-test-storage');
const {trustRelease, trustAnything} = require('../fixtures/trust-compiled-programs');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const hat = (id, opcode, next, fields = {}, inputs = {}, extra = {}) =>
    ({opcode, next, parent: null, inputs, fields, shadow: false, topLevel: true, x: 0, y: 0, ...extra});
const stack = (opcode, next, parent, fields = {}, inputs = {}, extra = {}) =>
    ({opcode, next, parent, inputs, fields, shadow: false, topLevel: false, ...extra});

/**
 * Sprite scripts:
 *   when scene starts            -> add "started" to list
 *   when I receive "ping"        -> add "ping" to list
 *   when scene receives message  -> (a gandiScene hat) add "msg" to list
 * Stage script:
 *   when flag clicked -> broadcast "ping"
 */
const buildProject = () => {
    const sprite = {
        isStage: false, name: 'Sprite1', variables: {}, lists: {L: ['log', []]}, broadcasts: {}, comments: {},
        currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100,
        direction: 90, draggable: false, rotationStyle: 'all around', blocks: {
            s1: hat('s1', 'gandiScene_whenSceneStarts', 'a1'),
            a1: stack('data_addtolist', null, 's1', {LIST: ['log', 'L']}, {ITEM: [1, [10, 'started']]}),
            r1: hat('r1', 'event_whenbroadcastreceived', 'a2', {BROADCAST_OPTION: ['ping', 'B_PING']}),
            a2: stack('data_addtolist', null, 'r1', {LIST: ['log', 'L']}, {ITEM: [1, [10, 'ping']]})
        }
    };
    const stage = {
        isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {B_PING: 'ping'}, comments: {}, currentCostume: 0,
        costumes: [], sounds: [], volume: 100, layerOrder: 0, blocks: {
            f1: hat('f1', 'event_whenflagclicked', 'b1'),
            b1: stack('event_broadcast', null, 'f1', {}, {BROADCAST_INPUT: [1, [11, 'ping', 'B_PING']]})
        }
    };
    return {targets: [stage, sprite], monitors: [], extensions: ['gandiScene'], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}};
};

const settle = async vm => {
    for (let i = 0; i < 40; i++) {
        vm.runtime._step();
        await new Promise(resolve => setImmediate(resolve));
    }
};
const logOf = vm => vm.runtime.targets.find(t => t.isOriginal && !t.isStage)
    .lookupVariableByNameAndType('log', 'list').value.slice();
const blockCount = vm => vm.runtime.scenes.allOriginalTargets().reduce((n, t) => n + Object.keys(t.blocks._blocks).length, 0);

test('scene-extension hats and Scratch events run from a released player with no blocks', {timeout: 60000}, async t => {
    const original = new VirtualMachine();
    original.attachStorage(makeTestStorage());
    original.setCompilerOptions({enabled: true});
    await original.loadProject(JSON.stringify(buildProject()));
    const releaseJson = original.toCompiledJSON();
    original.greenFlag();
    original.runtime.scenes.restart && 0;
    await settle(original);
    const expected = logOf(original);
    t.comment(`original log: ${JSON.stringify(expected)}`);
    t.ok(expected.includes('ping'), 'original: the broadcast reached the sprite');
    original.quit();

    const player = new VirtualMachine();
    player.attachStorage(makeTestStorage());
    player.setIsPlayerOnly(true);
    trustRelease(player, releaseJson);
    await player.loadProject(releaseJson);
    t.equal(blockCount(player), 0, 'the player holds no block');
    player.greenFlag();
    await settle(player);
    const got = logOf(player);
    t.comment(`player log: ${JSON.stringify(got)}`);
    t.same(got, expected, 'the player ran the same hats in the same order');
    // 场景帽子：由场景管理器通过 runtime.startHats 触发，和 Scratch 事件走同一条路
    const sceneId = player.runtime.scenes.currentId;
    player.runtime.startHats('gandiScene_whenSceneStarts', null, null, null, sceneId);
    await settle(player);
    t.ok(logOf(player).filter(x => x === 'started').length >= 1, 'the scene-started hat started from the registry');
    player.quit();
});
