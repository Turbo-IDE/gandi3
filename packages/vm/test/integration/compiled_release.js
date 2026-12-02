/**
 * Precompiled release, closed loop on the real VM:
 *   load an ordinary project -> run it -> remember the result
 *   export the compiled project (blocks removed) -> load into a fresh player-only VM -> run it
 *   -> the result must be the same and the player must hold no block at all.
 */
const {test} = require('tap');
const VirtualMachine = require('../../src/virtual-machine');
const makeTestStorage = require('../fixtures/make-test-storage');
const {trustRelease, trustAnything} = require('../fixtures/trust-compiled-programs');

const field = (name, value, id) => ({[name]: id ? [value, id] : [value]});
const number = (id, parent, value) => [id, {opcode: 'math_number', next: null, parent, inputs: {}, fields: {NUM: [String(value), null]}, shadow: true, topLevel: false}];
const text = (id, parent, value) => [id, {opcode: 'text', next: null, parent, inputs: {}, fields: {TEXT: [String(value), null]}, shadow: true, topLevel: false}];

/**
 * Stage: when flag clicked -> set total to 0; repeat 5 { change total by (square of loop) via a custom block };
 *        broadcast "done".
 * Sprite: when I receive "done" -> add "got" to list; create clone of myself; set marker to <double 21>.
 *         when I start as a clone -> change clones by 1.
 *         define double (n) -> report n * 2
 */
const buildProject = () => {
    const blocks = {};
    const add = pairs => pairs.forEach(([id, b]) => { blocks[id] = b; });
    const sprite = {
        isStage: false, name: 'Sprite1', variables: {}, lists: {L: ['log', []]}, broadcasts: {}, comments: {},
        currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 1,
        visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around', blocks
    };
    const stage = {
        isStage: true, name: 'Stage', variables: {V_TOTAL: ['total', 0], V_MARK: ['marker', 0], V_CLONES: ['clones', 0]}, lists: {},
        broadcasts: {B_DONE: 'done'}, blocks: {}, comments: {}, currentCostume: 0, costumes: [], sounds: [], volume: 100, layerOrder: 0
    };
    const sb = stage.blocks;
    const addS = pairs => pairs.forEach(([id, b]) => { sb[id] = b; });
    // ---- stage script: flag -> set total 0 -> repeat 5 { change total by (double (loop)) } -> broadcast done
    addS([
        ['flag', {opcode: 'event_whenflagclicked', next: 'set0', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0}],
        ['set0', {opcode: 'data_setvariableto', next: 'rep', parent: 'flag', inputs: {VALUE: [1, [4, '0']]}, fields: {VARIABLE: ['total', 'V_TOTAL']}, shadow: false, topLevel: false}],
        ['rep', {opcode: 'control_repeat', next: 'bc', parent: 'set0', inputs: {TIMES: [1, [6, '5']], SUBSTACK: [2, 'chg']}, fields: {}, shadow: false, topLevel: false}],
        ['chg', {opcode: 'data_changevariableby', next: null, parent: 'rep', inputs: {VALUE: [3, 'mul', [4, '1']]}, fields: {VARIABLE: ['total', 'V_TOTAL']}, shadow: false, topLevel: false}],
        ['mul', {opcode: 'operator_multiply', next: null, parent: 'chg', inputs: {NUM1: [3, 'cnt', [4, '']], NUM2: [1, [4, '3']]}, fields: {}, shadow: false, topLevel: false}],
        ['cnt', {opcode: 'sensing_timer', next: null, parent: 'mul', inputs: {}, fields: {}, shadow: false, topLevel: false}],
        ['bc', {opcode: 'event_broadcast', next: null, parent: 'rep', inputs: {BROADCAST_INPUT: [1, [11, 'done', 'B_DONE']]}, fields: {}, shadow: false, topLevel: false}]
    ]);
    // 让 total 不依赖计时器：把 sensing_timer 换成常数输入，保证两次运行可比
    sb.mul.inputs.NUM1 = [1, [4, '7']];
    delete sb.cnt;
    // ---- sprite: when I receive done -> add to list -> clone -> set marker to (double 21)
    add([
        ['recv', {opcode: 'event_whenbroadcastreceived', next: 'addl', parent: null, inputs: {}, fields: {BROADCAST_OPTION: ['done', 'B_DONE']}, shadow: false, topLevel: true, x: 0, y: 200}],
        ['addl', {opcode: 'data_addtolist', next: 'clone', parent: 'recv', inputs: {ITEM: [1, [10, 'got']]}, fields: {LIST: ['log', 'L']}, shadow: false, topLevel: false}],
        ['clone', {opcode: 'control_create_clone_of', next: 'setm', parent: 'addl', inputs: {CLONE_OPTION: [1, 'cmenu']}, fields: {}, shadow: false, topLevel: false}],
        ['cmenu', {opcode: 'control_create_clone_of_menu', next: null, parent: 'clone', inputs: {}, fields: {CLONE_OPTION: ['_myself_', null]}, shadow: true, topLevel: false}],
        ['setm', {opcode: 'data_setvariableto', next: null, parent: 'clone', inputs: {VALUE: [3, 'call', [10, '']]}, fields: {VARIABLE: ['marker', 'V_MARK']}, shadow: false, topLevel: false}],
        ['call', {opcode: 'procedures_call', next: null, parent: 'setm', inputs: {A1: [1, [4, '21']]}, fields: {}, shadow: false, topLevel: false,
            mutation: {tagName: 'mutation', children: [], proccode: 'double %s', argumentids: '["A1"]', warp: 'false'}}],
        // clone hat
        ['cloned', {opcode: 'control_start_as_clone', next: 'cc', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 400}],
        ['cc', {opcode: 'data_changevariableby', next: null, parent: 'cloned', inputs: {VALUE: [1, [4, '1']]}, fields: {VARIABLE: ['clones', 'V_CLONES']}, shadow: false, topLevel: false}],
        // define double (n) -> return n * 2
        ['def', {opcode: 'procedures_definition', next: 'ret', parent: null, inputs: {custom_block: [1, 'proto']}, fields: {}, shadow: false, topLevel: true, x: 400, y: 0}],
        ['proto', {opcode: 'procedures_prototype', next: null, parent: 'def', inputs: {A1: [1, 'arg']}, fields: {}, shadow: true, topLevel: false,
            mutation: {tagName: 'mutation', children: [], proccode: 'double %s', argumentids: '["A1"]', argumentnames: '["n"]', argumentdefaults: '[""]', warp: 'false'}}],
        ['arg', {opcode: 'argument_reporter_string_number', next: null, parent: 'proto', inputs: {}, fields: {VALUE: ['n', null]}, shadow: true, topLevel: false}],
        ['ret', {opcode: 'procedures_return', next: null, parent: 'def', inputs: {VALUE: [3, 'times', [10, '']]}, fields: {}, shadow: false, topLevel: false,
            mutation: {tagName: 'mutation', children: [], return: '1'}}],
        ['times', {opcode: 'operator_multiply', next: null, parent: 'ret', inputs: {NUM1: [3, 'argn', [4, '']], NUM2: [1, [4, '2']]}, fields: {}, shadow: false, topLevel: false}],
        ['argn', {opcode: 'argument_reporter_string_number', next: null, parent: 'times', inputs: {}, fields: {VALUE: ['n', null]}, shadow: false, topLevel: false}]
    ]);
    // 返回值的过程要在 mutation 里标明：reporter 型自定义积木
    blocks.proto.mutation.return = '1';
    blocks.call.mutation.return = '1';
    return {targets: [stage, sprite], monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}};
};

const settle = async vm => {
    // 手动推进几帧：不依赖真实时钟，也不起 VM 的定时器
    for (let i = 0; i < 40; i++) {
        vm.runtime._step();
        await new Promise(resolve => setImmediate(resolve));
    }
};

const snapshot = vm => {
    const stage = vm.runtime.getTargetForStage();
    const sprite = vm.runtime.targets.find(t => t.isOriginal && !t.isStage);
    const value = id => {
        const v = stage.variables[id];
        return v ? v.value : undefined;
    };
    const list = sprite.lookupVariableByNameAndType('log', 'list');
    return {
        total: Number(value('V_TOTAL')),
        marker: Number(value('V_MARK')),
        clones: Number(value('V_CLONES')),
        list: list ? list.value.slice() : null,
        cloneCount: vm.runtime.targets.filter(t => !t.isOriginal).length
    };
};

const blockCount = vm => vm.runtime.targets.concat(vm.runtime.scenes ? vm.runtime.scenes.allOriginalTargets() : [])
    .reduce((n, t) => n + Object.keys(t.blocks._blocks).length, 0);

test('a compiled release runs like the original and holds no block', {timeout: 60000}, async t => {
    // ---- original run
    const original = new VirtualMachine();
    original.attachStorage(makeTestStorage());
    original.setCompilerOptions({enabled: true});
    await original.loadProject(JSON.stringify(buildProject()));
    // Release is made right after load, before anything ran -- the same moment the packager does it.
    const releaseJson = original.toCompiledJSON();
    original.greenFlag();
    await settle(original);
    const expected = snapshot(original);
    t.comment(`original result: ${JSON.stringify(expected)}`);
    t.equal(expected.total, 5 * 7 * 3, 'the original project did what the scripts say (5 x (7 * 3))');
    t.same(expected.list, ['got'], 'broadcast reached the sprite');
    t.equal(expected.marker, 42, 'the custom reporter returned 21 * 2');
    t.equal(expected.clones, 1, 'the clone hat ran once');

    // ---- release: compile, strip blocks
    const parsed = JSON.parse(releaseJson);
    t.ok(parsed.gandiCompiledProgram, 'program written into the project');
    for (const target of parsed.targets) {
        t.equal(Object.keys(target.blocks).length, 0, `${target.name}: no blocks in the released file`);
        t.equal(Object.keys(target.comments).length, 0, `${target.name}: no comments in the released file`);
    }
    // 脚本表里只有「帽子的 opcode 和字段」（事件匹配要用），不应出现任何别的积木：
    const mentioned = new Set(releaseJson.match(/\b(?:event|control|data|operator|motion|looks|sensing|procedures|argument)_[a-z_]+/g) || []);
    t.same([...mentioned].sort(), ['control_start_as_clone', 'event_whenbroadcastreceived', 'event_whenflagclicked'],
        'the only block opcodes in the released file are the three hats the registry matches events with');
    original.quit();

    // ---- the player: a fresh VM that only knows the released file
    const player = new VirtualMachine();
    player.attachStorage(makeTestStorage());
    player.setIsPlayerOnly(true);
    trustRelease(player, releaseJson);
    player.runtime.vmRevision = original.runtime.vmRevision;
    await player.loadProject(releaseJson);
    t.equal(blockCount(player), 0, 'the player holds no block at all');
    t.ok(player.runtime._compiledProgramInstalled, 'the program is installed');
    // 在运行之前的初始状态：脚本还没跑，变量是作品存下来的值
    player.greenFlag();
    await settle(player);
    const got = snapshot(player);
    t.comment(`player result: ${JSON.stringify(got)}`);
    t.same(got, expected, 'the released project behaves exactly like the original');
    t.equal(blockCount(player), 0, 'still no block after running (nothing re-created the graph)');
    player.quit();
});

test('an editable VM refuses a compiled release', {timeout: 60000}, async t => {
    const original = new VirtualMachine();
    original.attachStorage(makeTestStorage());
    original.setCompilerOptions({enabled: true});
    await original.loadProject(JSON.stringify(buildProject()));
    const releaseJson = original.toCompiledJSON();
    original.quit();
    const editor = new VirtualMachine();
    editor.attachStorage(makeTestStorage());
    await t.rejects(editor.loadProject(releaseJson), /compiled release/, 'cannot be opened as an editable project');
    editor.quit();
});

test('a program made by another VM build is refused', {timeout: 60000}, async t => {
    const original = new VirtualMachine();
    original.attachStorage(makeTestStorage());
    original.setCompilerOptions({enabled: true});
    await original.loadProject(JSON.stringify(buildProject()));
    const program = JSON.parse(original.toCompiledJSON());
    original.quit();
    t.match(program.gandiCompiledProgram.vmRevision, /^rt-[0-9a-f]{14}$/, 'with no host help the revision is the runtime fingerprint');
    // another build: the program claims a different fingerprint
    program.gandiCompiledProgram.vmRevision = 'rt-00000000000000';
    const player = new VirtualMachine();
    player.attachStorage(makeTestStorage());
    player.setIsPlayerOnly(true);
    trustAnything(player); // this test is about the version check, which comes after trust
    await t.rejects(player.loadProject(JSON.stringify(program)), /another VM build/, 'version mismatch is an error, not a silent mis-run');
    player.quit();
});

test('a host that names the build is believed over the fingerprint', {timeout: 60000}, async t => {
    const original = new VirtualMachine();
    original.attachStorage(makeTestStorage());
    original.setCompilerOptions({enabled: true});
    original.runtime.vmRevision = 'e2062974';
    await original.loadProject(JSON.stringify(buildProject()));
    const releaseJson = original.toCompiledJSON();
    original.quit();
    t.equal(JSON.parse(releaseJson).gandiCompiledProgram.vmRevision, 'e2062974', 'the named revision is written');
    const same = new VirtualMachine();
    same.attachStorage(makeTestStorage());
    same.setIsPlayerOnly(true);
    trustRelease(same, releaseJson);
    same.runtime.vmRevision = 'e2062974';
    await same.loadProject(releaseJson);
    t.ok(same.runtime._compiledProgramInstalled, 'a player with the same name installs it');
    same.quit();
    const other = new VirtualMachine();
    other.attachStorage(makeTestStorage());
    other.setIsPlayerOnly(true);
    trustRelease(other, releaseJson);
    other.runtime.vmRevision = 'ffffffff';
    await t.rejects(other.loadProject(releaseJson), /another VM build/, 'a player with another name refuses it');
    other.quit();
});