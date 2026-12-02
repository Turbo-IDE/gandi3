/**
 * Precompiled release: the other kinds of hats.
 *  - edge-activated (polled every frame by Runtime._step through startHats(opcode)): "when timer > 0"
 *  - keyboard (startHats with a field to match, compared uppercased): "when space key pressed"
 *  - broadcast whose name differs in case from the message sent
 * Each is run in the original and in a released player holding no block; the logs must agree.
 */
const {test} = require('tap');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestStorage = require('../fixtures/make-test-storage');
const {trustRelease, trustAnything} = require('../fixtures/trust-compiled-programs');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const hat = (opcode, next, fields = {}, inputs = {}) =>
    ({opcode, next, parent: null, inputs, fields, shadow: false, topLevel: true, x: 0, y: 0});
const stack = (opcode, parent, fields = {}, inputs = {}) =>
    ({opcode, next: null, parent, inputs, fields, shadow: false, topLevel: false});
const addToLog = (id, parent, text) => stack('data_addtolist', parent, {LIST: ['log', 'L']}, {ITEM: [1, [10, text]]});

const buildProject = () => {
    const sprite = {
        isStage: false, name: 'Sprite1', variables: {}, lists: {L: ['log', []]}, broadcasts: {}, comments: {},
        currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100,
        direction: 90, draggable: false, rotationStyle: 'all around', blocks: {
            g1: hat('event_whengreaterthan', 'g2', {WHENGREATERTHANMENU: ['TIMER', null]}, {VALUE: [1, [4, '0']]}),
            g2: addToLog('g2', 'g1', 'edge'),
            k1: hat('event_whenkeypressed', 'k2', {KEY_OPTION: ['space', null]}),
            k2: addToLog('k2', 'k1', 'space'),
            k3: hat('event_whenkeypressed', 'k4', {KEY_OPTION: ['a', null]}),
            k4: addToLog('k4', 'k3', 'a'),
            b1: hat('event_whenbroadcastreceived', 'b2', {BROADCAST_OPTION: ['Hello World', 'B_HELLO']}),
            b2: addToLog('b2', 'b1', 'hello')
        }
    };
    const stage = {
        isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {B_HELLO: 'Hello World'}, comments: {}, currentCostume: 0,
        costumes: [], sounds: [], volume: 100, layerOrder: 0, blocks: {}
    };
    return {targets: [stage, sprite], monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}};
};

const frames = async (vm, n = 30) => {
    for (let i = 0; i < n; i++) {
        vm.runtime._step();
        await new Promise(resolve => setImmediate(resolve));
    }
};
const logOf = vm => vm.runtime.targets.find(t => t.isOriginal && !t.isStage)
    .lookupVariableByNameAndType('log', 'list').value.slice();

const drive = async vm => {
    vm.greenFlag();
    await frames(vm);
    vm.runtime.startHats('event_whenkeypressed', {KEY_OPTION: 'space'});
    await frames(vm, 5);
    // 小写的 b 不是任何帽子绑定的键
    vm.runtime.startHats('event_whenkeypressed', {KEY_OPTION: 'b'});
    await frames(vm, 5);
    // 广播名大小写不同：Scratch 比较时统一大写
    vm.runtime.startHats('event_whenbroadcastreceived', {BROADCAST_OPTION: 'hello world'});
    await frames(vm, 5);
    return logOf(vm);
};

test('edge, keyboard and case-insensitive broadcast hats behave the same in a released player', {timeout: 60000}, async t => {
    const original = new VirtualMachine();
    original.attachStorage(makeTestStorage());
    original.setCompilerOptions({enabled: true});
    await original.loadProject(JSON.stringify(buildProject()));
    const releaseJson = original.toCompiledJSON();
    const expected = await drive(original);
    t.comment(`original: ${JSON.stringify(expected)}`);
    t.same([...new Set(expected)].sort(), ['edge', 'hello', 'space'], 'original: edge, space and hello fired; a / b did not');
    t.equal(expected.filter(x => x === 'edge').length, 1, 'original: the edge hat fired once, on the rising edge');
    original.quit();

    const player = new VirtualMachine();
    player.attachStorage(makeTestStorage());
    player.setIsPlayerOnly(true);
    trustRelease(player, releaseJson);
    await player.loadProject(releaseJson);
    const got = await drive(player);
    t.comment(`player:   ${JSON.stringify(got)}`);
    t.same(got, expected, 'the released player produced the same log');
    player.quit();
});
