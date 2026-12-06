/**
 * Precompiled release with the engine extensions (lighting / particles / physics / camera), loaded exactly as the player
 * loads them: the built bundle from gandi-engine/dist, by URL. Their hats are driven the way the extensions drive them
 * (startHats with a hat parameter, or edge-activated polling), in the original and in a released player with no blocks.
 *
 * Needs the engine bundles built (pnpm --filter @gandi3/fx build);
 * the test is skipped, loudly, when they are not there.
 */
const {test} = require('tap');
const fs = require('fs');
const http = require('http');
const path = require('path');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestStorage = require('../fixtures/make-test-storage');
const {trustRelease, trustAnything} = require('../fixtures/trust-compiled-programs');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const DIST = path.resolve(__dirname, '../../../fx/dist');
const bundles = ['lighting', 'particles', 'physics', 'kamera'].map(name => path.join(DIST, `gandi-${name}.js`));
const missing = bundles.filter(file => !fs.existsSync(file));

const hat = (opcode, next, fields = {}, inputs = {}) =>
    ({opcode, next, parent: null, inputs, fields, shadow: false, topLevel: true, x: 0, y: 0});
const log = (parent, text) => ({opcode: 'data_addtolist', next: null, parent, inputs: {ITEM: [1, [10, text]]},
    fields: {LIST: ['log', 'LST']}, shadow: false, topLevel: false});
const menu = (opcode, field, value) => ({opcode, next: null, parent: null, inputs: {}, fields: {[field]: [value, null]}, shadow: true, topLevel: false});

const URLS = {
    gandiLighting: 'gandi-lighting.js',
    gandiParticles: 'gandi-particles.js',
    gandiPhysics: 'gandi-physics.js',
    GandiKamera: 'gandi-kamera.js'
};

/**
 * One sprite with:
 *   gandiParticles_whenNotify [EVENT=boom]      -> "notify"
 *   gandiPhysics_whenHit [EVENT=touch OTHER=any] -> "hit"
 *   gandiPhysics_whenLiquid [EVENT=enter NAME=any] -> "liquid"
 *   gandiLighting_whenBrightness [OP above, VALUE 50] -> "bright"   (edge-activated, polled every frame)
 */
const buildProject = (urlBase, liquid = '_any_') => {
    // 真实形状：没有 acceptReporters 的菜单（hitEvents / liquidPhases / compare）是积木自己的字段；
    // 可以接积木的菜单（who / liquidAny / notifies 之类）是输入，里面挂一个影子菜单块，值在那块的字段里（字段名 = 菜单名）。
    const blocks = {
        n1: hat('gandiParticles_whenNotify', 'nl', {}, {EVENT: [1, 'nm']}),
        nm: {...menu('gandiParticles_menu_notifies', 'notifies', 'boom'), parent: 'n1'},
        nl: log('n1', 'notify'),
        h1: hat('gandiPhysics_whenHit', 'hl', {EVENT: ['touch', null]}, {OTHER: [1, 'hm']}),
        hm: {...menu('gandiPhysics_menu_who', 'who', '_any_'), parent: 'h1'},
        hl: log('h1', 'hit'),
        q1: hat('gandiPhysics_whenLiquid', 'ql', {EVENT: ['enter', null]}, {NAME: [1, 'qm']}),
        qm: {...menu('gandiPhysics_menu_liquidAny', 'liquidAny', liquid), parent: 'q1'},
        ql: {...log('q1', 'liquid'), next: 'k1'},
        k1: {opcode: 'GandiKamera_stopTween', next: null, parent: 'ql', inputs: {}, fields: {},
            shadow: false, topLevel: false},
        b1: hat('gandiLighting_whenBrightness', 'bl', {OP: ['above', null]}, {VALUE: [1, [4, '50']]}),
        bl: log('b1', 'bright')
    };
    return {
        targets: [
            {isStage: true, name: 'Stage', id: 'stage', variables: {}, lists: {LST: ['log', []]}, broadcasts: {}, blocks: {}, comments: {},
                currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 0},
            {isStage: false, name: 'Hero', id: 'hero', variables: {}, lists: {}, broadcasts: {}, comments: {}, currentCostume: 0, costumes: [], sounds: [],
                volume: 100, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around', blocks}
        ],
        monitors: [],
        extensions: Object.keys(URLS),
        extensionURLs: Object.fromEntries(Object.entries(URLS).map(([id, file]) => [id, `${urlBase}/${file}`])),
        meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
    };
};

const frames = async (vm, n = 12) => {
    for (let i = 0; i < n; i++) {
        vm.runtime._step();
        await new Promise(resolve => setImmediate(resolve));
    }
};
const logOf = vm => vm.runtime.getTargetForStage().lookupVariableByNameAndType('log', 'list').value.slice();
const blockCount = vm => vm.runtime.scenes.allOriginalTargets().reduce((n, t) => n + Object.keys(t.blocks._blocks).length, 0);

const serve = () => new Promise(resolve => {
    const server = http.createServer((req, res) => {
        try {
            const body = fs.readFileSync(path.join(DIST, new URL(req.url, 'http://x').pathname));
            res.writeHead(200, {'content-type': 'application/javascript', connection: 'close'}).end(body);
        } catch (e) { res.writeHead(404).end(); }
    });
    server.keepAliveTimeout = 0;
    server.listen(0, '127.0.0.1', () => resolve(server));
});

const load = async (json, {player = false} = {}) => {
    const vm = new VirtualMachine();
    vm.attachStorage(makeTestStorage());
    vm.runtime.setMaxListeners(50);
    if (player) { vm.setIsPlayerOnly(true); trustRelease(vm, json); }
    else vm.setCompilerOptions({enabled: true});
    await vm.loadProject(typeof json === 'string' ? json : JSON.stringify(json));
    // loadProject resolves even when an extension script could not be fetched; make that a clear failure here.
    const wanted = Object.keys(URLS);
    for (let i = 0; i < 100 && !wanted.every(id => vm.extensionManager.isExtensionLoaded(id)); i++) {
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    const notLoaded = wanted.filter(id => !vm.extensionManager.isExtensionLoaded(id));
    if (notLoaded.length) throw new Error(`extensions did not load: ${notLoaded.join(', ')}`);
    return vm;
};

/** Drive each hat the way its extension does. Returns the log, in order. */
const drive = async vm => {
    const rt = vm.runtime;
    // particles: the controller notifies with the event as a hat parameter
    rt.startHats('gandiParticles_whenNotify', null, null, {particles: {name: 'boom', x: 1}});
    await frames(vm, 4);
    // physics: dispatch() (gandi-engine physics/blocks.js) fires startHats(opcode, fields, target, {physics: payload}).
    // whenHit 的字段为 null（匹配靠积木函数自己读 payload），whenLiquid 带 EVENT 字段。
    const hero = rt.targets.find(x => x.isOriginal && !x.isStage);
    rt.startHats('gandiPhysics_whenHit', null, hero, {physics: Object.freeze({type: 'character', kind: 'touch', other: 'x', otherName: 'Wall'})});
    await frames(vm, 4);
    rt.startHats('gandiPhysics_whenLiquid', {EVENT: 'enter'}, hero, {physics: Object.freeze({type: 'liquid', phase: 'enter', liquidName: 'Water'})});
    await frames(vm, 4);
    // 同一个帽子，事件种类不匹配（一次「离开」），积木函数返回 false，不应该留下记录
    rt.startHats('gandiPhysics_whenHit', null, hero, {physics: Object.freeze({type: 'character', kind: 'head', other: 'x', otherName: 'Wall'})});
    await frames(vm, 4);
    // lighting: edge-activated, polled by Runtime._step every frame
    await frames(vm, 6);
    return logOf(vm);
};

test('engine extension hats run from a released player with no blocks', {timeout: 120000, skip: missing.length ? `engine bundles not built: ${missing.map(f => path.basename(f)).join(', ')}` : false}, async t => {
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        const original = await load(buildProject(base));
        for (const id of Object.keys(URLS)) t.ok(original.extensionManager.isExtensionLoaded(id), `original: ${id} loaded`);
        t.ok(original.runtime.getIsHat('gandiPhysics_whenLiquid'), 'the physics hats are registered');
        const releaseJson = original.toCompiledJSON();
        const released = JSON.parse(releaseJson);
        t.same(released.gandiCompiledProgram.extensions.sort(), ['GandiKamera', 'gandiLighting', 'gandiParticles', 'gandiPhysics'], 'the program lists the engine extensions');
        t.same(Object.keys(released.extensionURLs).sort(), Object.keys(URLS).sort(), 'and the file keeps the URLs to load them from');
        for (const target of released.targets) t.equal(Object.keys(target.blocks).length, 0, `${target.name}: no blocks`);
        const hats = released.gandiCompiledProgram.targets.find(x => x.id === 'hero').scripts.map(s => s.opcode).sort();
        t.same(hats, ['gandiLighting_whenBrightness', 'gandiParticles_whenNotify', 'gandiPhysics_whenHit', 'gandiPhysics_whenLiquid'],
            'all four hats are in the program');
        const whenLiquid = released.gandiCompiledProgram.targets.find(x => x.id === 'hero').scripts.find(s => s.opcode === 'gandiPhysics_whenLiquid');
        t.ok(whenLiquid.fields.NAME || whenLiquid.fields.EVENT, 'the liquid hat keeps the fields its extension reads (NAME / EVENT)');
        const expected = await drive(original);
        t.comment(`original: ${JSON.stringify(expected)}`);
        t.ok(expected.includes('notify') && expected.includes('hit') && expected.includes('liquid'), 'original: notify, hit and liquid hats fired');
        t.equal(expected.filter(x => x === 'hit').length, 1, 'original: the hit hat fired once (the head-butt did not match "touch")');
        original.quit();

        const player = await load(releaseJson, {player: true});
        t.equal(blockCount(player), 0, 'the player holds no block');
        for (const id of Object.keys(URLS)) t.ok(player.extensionManager.isExtensionLoaded(id), `player: ${id} loaded from the file's URL`);
        const got = await drive(player);
        t.comment(`player:   ${JSON.stringify(got)}`);
        t.same(got, expected, 'the released player fired the same hats, the same number of times');
        t.equal(blockCount(player), 0, 'still no block');
        player.quit();
    } finally {
        server.close();
    }
});

/** The physics extension keeps a controller; its LiquidEvents answers "which liquids does this sprite's hat watch". */
const watchedLiquids = async vm => {
    // 扩展实例登记在 runtime.extensionInstances[id]（extension-manager.js _prepareExtensionInfo）。
    // 装载是异步的：等实例和它的控制器真的就绪，再问，不靠运气。
    let events = null;
    for (let i = 0; i < 100 && !events; i++) {
        const ext = vm.runtime.extensionInstances && vm.runtime.extensionInstances.gandiPhysics;
        events = ext && ext.controller && ext.controller.liquidEvents;
        if (!events) await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!events) throw new Error('the physics extension never became ready');
    const hero = vm.runtime.targets.find(x => x.isOriginal && !x.isStage);
    return events.selections(hero).slice().sort();
};

test('the liquid watch list is the same in the editor (block graph) and in a released player (program)', {timeout: 120000, skip: missing.length ? 'engine bundles not built' : false}, async t => {
    const server = await serve();
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
        for (const choice of ['_any_', 'Water', 'Lava']) {
            const original = await load(buildProject(base, choice));
            const fromBlocks = await watchedLiquids(original);
            const releaseJson = original.toCompiledJSON();
            original.quit();
            const player = await load(releaseJson, {player: true});
            const fromProgram = await watchedLiquids(player);
            t.equal(blockCount(player), 0, `${choice}: the player holds no block`);
            // 积木图版本给原样的名字；程序版本也必须给出同一个名字（不是笼统的「任意」，那样具名液体的帽子会对所有液体起反应）
            t.same(fromProgram, fromBlocks, `${choice}: editor ${JSON.stringify(fromBlocks)} == released ${JSON.stringify(fromProgram)}`);
            player.quit();
        }
    } finally {
        server.close();
    }
});
