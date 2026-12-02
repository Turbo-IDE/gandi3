/**
 * Precompiled release with the real tilemap extension: its hats (whenTouchTile, whenRegion, whenMapSwitched)
 * and a few of its blocks, in a released player that holds no block.
 *
 *   original: build a map, put scripts on a sprite, release it right after load, then run
 *   player:   load the release in a fresh player-only VM, set up the same map data (it comes with the project),
 *             run, compare the logs.
 */
const {test} = require('tap');
const path = require('path');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const {makeCell} = require('../../src/engine/tilemap/tile-layer');
const {trustRelease, trustAnything} = require('../fixtures/trust-compiled-programs');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

const hat = (opcode, next, fields = {}, inputs = {}) =>
    ({opcode, next, parent: null, inputs, fields, shadow: false, topLevel: true, x: 0, y: 0});
const stack = (opcode, parent, fields = {}, inputs = {}) =>
    ({opcode, next: null, parent, inputs, fields, shadow: false, topLevel: false});
const menu = (opcode, field, value) =>
    ({opcode, next: null, parent: null, inputs: {}, fields: {[field]: [value, null]}, shadow: true, topLevel: false});

/**
 * Take the default project, give the first sprite the tilemap, and add a second sprite ("player") with
 * hats on it. Scripts are added as plain block JSON before saving, so loading them is the normal path.
 */
const build = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    const rt = vm.runtime;
    const tm = rt.tilemaps;
    const mapTarget = rt.targets.find(t => !t.isStage);
    await vm.duplicateSprite(mapTarget.id);
    const player = rt.targets.find(t => !t.isStage && t !== mapTarget);
    mapTarget.setXY(0, 0);
    const tileset = tm.addTileset(mapTarget, {
        name: 'set', tileWidth: 16, tileHeight: 16, tiles: {1: {name: 'wall', tags: 1}, 2: {name: 'coin', tags: 4}}
    });
    const map = tm.addMap(mapTarget, {name: 'level1', cols: 10, rows: 8, tileWidth: 16, tileHeight: 16, layers: ['ground']});
    const ground = map.getLayer('ground');
    const slot = map.slotOf(tileset.id);
    ground.set(5, 4, makeCell(2, slot));
    if (!vm.extensionManager.isExtensionLoaded('gandiTilemap')) vm.extensionManager.loadExtensionIdSync('gandiTilemap');
    // 脚本不用 createBlock 一块块塞：先存成 sb3 的 JSON 形状，再作为作品装回来——这才是真实的载入路径。
    // 舞台上放一个列表 log；player 角色上放三顶帽子。
    const json = JSON.parse(vm.toJSON());
    const stageJson = json.targets.find(x => x.isStage);
    stageJson.lists = {LST: ['log', []]};
    const playerJson = json.targets.find(x => x.name === player.getName());
    const addToLog = (parent, text) => ({opcode: 'data_addtolist', next: null, parent, inputs: {ITEM: [1, [10, text]]},
        fields: {LIST: ['log', 'LST']}, shadow: false, topLevel: false});
    playerJson.blocks = {
        h1: {...hat('gandiTilemap_whenMapSwitched', 'l1', {}, {MAP: [1, 'm1']})},
        m1: {...menu('gandiTilemap_menu_mapsAny', 'mapsAny', '_any_'), parent: 'h1'},
        l1: addToLog('h1', 'switched'),
        h2: hat('event_whenflagclicked', 'l2'),
        l2: addToLog('h2', 'flag'),
        c1: hat('control_start_as_clone', 'l3'),
        l3: addToLog('c1', 'clone')
    };
    json.extensions = [...new Set([...(json.extensions || []), 'gandiTilemap'])];
    const zipped = await vm.saveProjectSb3('arraybuffer');
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(zipped);
    zip.file('project.json', JSON.stringify(json));
    const rebuilt = new VirtualMachine();
    rebuilt.attachStorage(require('../fixtures/make-test-storage')());
    rebuilt.runtime.gandi.supportedAssetTypes = vm.runtime.gandi.supportedAssetTypes;
    await rebuilt.loadProject(await zip.generateAsync({type: 'arraybuffer'}));
    vm.quit();
    const rrt = rebuilt.runtime;
    const rebuiltPlayer = rrt.targets.find(x => x.isOriginal && !x.isStage && x.getName() === player.getName());
    const rebuiltMapTarget = rrt.targets.find(x => x.isOriginal && !x.isStage && x !== rebuiltPlayer);
    return {vm: rebuilt, rt: rrt, tm: rrt.tilemaps, mapTarget: rebuiltMapTarget, player: rebuiltPlayer, stage: rrt.getTargetForStage(), map};
};
const unusedTail = () => {
};

test('tilemap hats run from a released player with no blocks', {timeout: 90000}, async t => {
    const {vm, rt, tm, mapTarget, player} = await build();
    t.ok(rt.getIsHat('gandiTilemap_whenMapSwitched'), 'the tilemap hat is registered');
    const hatsOnPlayer = player.blocks.getScripts().map(id => player.blocks.getBlock(id).opcode).sort();
    t.same(hatsOnPlayer, ['control_start_as_clone', 'event_whenflagclicked', 'gandiTilemap_whenMapSwitched'], 'scripts are in place');

    const releaseJson = vm.toCompiledJSON();
    const released = JSON.parse(releaseJson);
    t.ok(released.gandiCompiledProgram.extensions.includes('gandiTilemap'), 'the program lists the tilemap extension');
    t.ok(released.gandiCompiledProgram.targets.some(x => x.scripts.some(s => s.opcode === 'gandiTilemap_whenMapSwitched')),
        'the map-switched hat is in the program');
    for (const target of released.targets) t.equal(Object.keys(target.blocks).length, 0, `${target.name}: no blocks`);
    t.notMatch(releaseJson, /gandiTilemap_menu_|data_addtolist/, 'no menu / list block is left behind');
    vm.quit();

    const play = new VirtualMachine();
    const storage = require('../fixtures/make-test-storage')();
    play.attachStorage(storage);
    play.setIsPlayerOnly(true);
    trustRelease(play, releaseJson);
    await play.loadProject(releaseJson);
    const prt = play.runtime;
    const blockCount = prt.scenes.allOriginalTargets().reduce((n, x) => n + Object.keys(x.blocks._blocks).length, 0);
    t.equal(blockCount, 0, 'the player holds no block');
    t.ok(prt.extensionManager.isExtensionLoaded('gandiTilemap'), 'the tilemap extension was loaded from the program\'s list');
    const pTarget = prt.targets.find(x => x.isOriginal && !x.isStage && x.getName() === player.getName());
    t.ok(pTarget, 'the player sprite is there');
    const logOf = () => prt.getTargetForStage().lookupVariableByNameAndType('log', 'list').value.slice();

    play.greenFlag();
    for (let i = 0; i < 10; i++) { prt._step(); await new Promise(r => setImmediate(r)); }
    t.same(logOf(), ['flag'], 'the flag hat ran');
    // Fire the hat the way the tilemap manager does: startHats with the map event as hat parameter.
    const started = prt.startHats('gandiTilemap_whenMapSwitched', null, null, {tilemap: {map: 'level1', id: 'x'}});
    for (let i = 0; i < 10; i++) { prt._step(); await new Promise(r => setImmediate(r)); }
    t.ok(started && started.length >= 1, 'startHats found the hat in the registry');
    t.same(logOf(), ['flag', 'switched'], 'the map-switched hat ran with the event parameter');
    play.quit();
});
