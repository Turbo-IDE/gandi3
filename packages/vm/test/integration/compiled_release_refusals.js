/**
 * A release must never be written when it would silently differ from the project:
 *  - a script whose hat opcode is not a hat in this VM (its extension did not load) is not "a loose stack to skip":
 *    the extension is missing, the script would simply vanish from the release;
 *  - a top block that is neither a hat nor a procedure definition is a loose stack, which nothing ever starts: skipping it is right.
 */
const {test} = require('tap');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestStorage = require('../fixtures/make-test-storage');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const stage = {isStage: true, name: 'Stage', id: 'stage', variables: {}, lists: {LST: ['log', []]}, broadcasts: {}, blocks: {}, comments: {},
    currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 0};
const sprite = blocks => ({isStage: false, name: 'Hero', id: 'hero', variables: {}, lists: {}, broadcasts: {}, comments: {}, currentCostume: 0,
    costumes: [], sounds: [], volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false,
    rotationStyle: 'all around', blocks});
const project = (blocks, extra = {}) => ({targets: [stage, sprite(blocks)], monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}, ...extra});
const top = (opcode, next = null) => ({opcode, next, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0});
const log = (parent, text) => ({opcode: 'data_addtolist', next: null, parent, inputs: {ITEM: [1, [10, text]]}, fields: {LIST: ['log', 'LST']}, shadow: false, topLevel: false});

const load = async json => {
    const vm = new VirtualMachine();
    vm.attachStorage(makeTestStorage());
    vm.setCompilerOptions({enabled: true});
    await vm.loadProject(JSON.stringify(json));
    return vm;
};

test('a hat whose extension did not load is refused, not silently dropped', {timeout: 60000}, async t => {
    // 扩展地址取不到（连接被掐断）：loadProject 照常完成，但这个扩展的帽子不是帽子
    const http = require('http');
    const server = http.createServer((req, res) => req.socket.destroy());
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const json = project({
            a: top('gandiPhysics_whenLiquid', 'l'), l: log('a', 'liquid'),
            f: top('event_whenflagclicked', 'fl'), fl: log('f', 'flag')
        }, {extensions: ['gandiPhysics'], extensionURLs: {gandiPhysics: `http://127.0.0.1:${server.address().port}/gandi-physics.js`}});
        const vm = await load(json);
        t.notOk(vm.runtime.getIsHat('gandiPhysics_whenLiquid'), 'precondition: the extension did not load, its hat is not a hat here');
        let message = null;
        try { vm.toCompiledJSON(); } catch (error) { message = error.message; }
        t.ok(message, 'the export is refused');
        t.match(message, /gandiPhysics_whenLiquid/, 'and names the block');
        t.match(message, /extension/i, 'and says the extension is missing');
        vm.quit();
    } finally {
        server.close();
    }
});

test('a loose stack and a procedure definition are still skipped (nothing ever starts them)', {timeout: 60000}, async t => {
    const json = project({
        f: top('event_whenflagclicked', 'fl'), fl: log('f', 'flag'),
        // 一堆没有帽子的积木：什么也不会启动它
        loose: {...top('data_addtolist'), inputs: {ITEM: [1, [10, 'never']]}, fields: {LIST: ['log', 'LST']}}
    });
    const vm = await load(json);
    let program = null;
    t.doesNotThrow(() => { program = JSON.parse(vm.toCompiledJSON()).gandiCompiledProgram; }, 'a loose stack does not block the export');
    t.same(program.targets.find(x => x.id === 'hero').scripts.map(s => s.opcode), ['event_whenflagclicked'], 'only the real hat is in the program');
    vm.quit();
});
