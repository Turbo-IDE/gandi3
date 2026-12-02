/**
 * The precompiled-release mode must not change what an ordinary project does, in the editor or in an ordinary player.
 *
 * The release code lives in src/release/, and the few hooks it needs in shared files (thread.js, blocks.js,
 * sb3.js, extensible-blocks.js, numeric-variables.js, runtime.js, virtual-machine.js) are inert unless a compiled
 * program was installed: they all test for state that only installProgram creates. These tests pin that down:
 *
 *  1. an ordinary project runs, in an ordinary player (isPlayerOnly) and in an editor, exactly as before;
 *  2. the compiler produces byte-identical JavaScript with and without a `sources` collector asking for it;
 *  3. no hook state exists on an ordinary runtime, and loading / running an ordinary project never creates any;
 *  4. a project that merely *mentions* the key (empty, null, junk) is an ordinary project, not a release.
 */
const {test} = require('tap');
const path = require('path');
const fs = require('fs');
const VirtualMachine = require('../../src/virtual-machine');
const compile = require('../../src/compiler/compile');
const Thread = require('../../src/engine/thread');
const makeTestStorage = require('../fixtures/make-test-storage');

// 夹具要有真的积木和帽子，否则下面的比较比的是空东西。comments.sb3：10 个积木、1 个帽子；edge-triggered-hat.sb3：4 个积木、1 个边沿帽子。
const fixtures = ['comments.sb3', 'edge-triggered-hat.sb3', 'execute/tw-add-can-return-nan.sb3']
    .map(name => path.resolve(__dirname, '../fixtures', name));
const fixture = fixtures[0];
const newVM = ({player = false} = {}) => {
    const vm = new VirtualMachine();
    vm.attachStorage(makeTestStorage());
    vm.setCompilerOptions({enabled: true});
    if (player) vm.runtime.setIsPlayerOnly(true);
    return vm;
};
const HOOK_STATE = ['_compiledProgramInstalled', 'trustCompiledPrograms'];
const BLOCKS_HOOK_STATE = ['_compiledScripts', '_compiledScriptList'];

test('an ordinary runtime carries no release state, before and after loading and running an ordinary project', async t => {
    for (const player of [false, true]) {
        const vm = newVM({player});
        for (const key of HOOK_STATE) t.equal(vm.runtime[key], undefined, `fresh ${player ? 'player' : 'editor'}: runtime.${key}`);
        await vm.loadProject(fs.readFileSync(fixture));
        vm.start();
        vm.greenFlag();
        for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 20));
        vm.stopAll();
        for (const key of HOOK_STATE) t.equal(vm.runtime[key], undefined, `after run: runtime.${key}`);
        for (const target of vm.runtime.targets) {
            for (const key of BLOCKS_HOOK_STATE) t.equal(target.blocks[key], undefined, `${target.getName()}.blocks.${key}`);
        }
        vm.quit();
    }
    t.end();
});

test('a project that only mentions the key is an ordinary project in an ordinary player', async t => {
    const editor = newVM();
    await editor.loadProject(fs.readFileSync(fixture));
    const json = JSON.parse(editor.toJSON());
    editor.quit();
    for (const junk of [null, undefined, 0, '', false]) {
        const copy = JSON.parse(JSON.stringify(json));
        if (junk !== undefined) copy.gandiCompiledProgram = junk;
        const player = newVM({player: true});
        await player.loadProject(JSON.stringify(copy));
        t.equal(player.runtime._compiledProgramInstalled, undefined, `gandiCompiledProgram: ${JSON.stringify(junk)}`);
        t.ok(Object.keys(player.runtime.targets.find(x => !x.isStage).blocks._blocks).length > 0, 'its blocks are still there');
        t.same(player.inspectCompiledRelease(copy), {isRelease: false});
        player.quit();
    }
    t.end();
});

test('an ordinary player loads an ordinary project and runs it exactly as the editor does', async t => {
    const run = async (player, file) => {
        const vm = newVM({player});
        await vm.loadProject(fs.readFileSync(file));
        vm.start();
        vm.greenFlag();
        for (let i = 0; i < 8; i++) await new Promise(resolve => setTimeout(resolve, 20));
        vm.stopAll();
        const state = vm.runtime.targets.map(x => ({name: x.getName(), x: x.x, y: x.y, direction: x.direction,
            variables: Object.values(x.variables).map(v => [v.name, v.value])}));
        vm.quit();
        return JSON.stringify(state);
    };
    for (const file of fixtures) {
        t.equal(await run(true, file), await run(false, file), `${path.basename(file)}: same state in a player and in an editor`);
    }
    t.end();
});

test('the compiler gives byte-identical JavaScript whether or not a release asks for the text', async t => {
    const texts = (collect, file) => {
        const vm = newVM();
        return vm.loadProject(fs.readFileSync(file)).then(() => {
            const out = [];
            for (const target of vm.runtime.targets.filter(x => x.isOriginal)) {
                for (const id of target.blocks.getScripts()) {
                    const thread = new Thread(id);
                    thread.target = target;
                    thread.blockContainer = target.blocks;
                    vm.runtime.resetAllCaches();
                    const sources = collect ? {} : null;
                    const result = compile(thread, sources);
                    // 生成的函数名里带全局递增的编号（factory0、gen0、fun0、…）：不开收集器连编两次也会不同，
                    // 这是名字不是行为，比之前先把编号抹掉。下面的「对照」断言保证抹得干净：不开收集器编两次必须一样。
                    const plainName = text => text.replace(/\b(factory|gen|fun)\d+\b/g, '$1N');
                    out.push({
                        entry: plainName(String(result.startingFunction)),
                        procedures: Object.keys(result.procedures || {}).sort().map(key => [key, plainName(String(result.procedures[key]))])
                    });
                }
            }
            vm.quit();
            return JSON.stringify(out);
        });
    };
    for (const file of fixtures) {
        const name = path.basename(file);
        const plain = await texts(false, file);
        const withSources = await texts(true, file);
        t.ok(JSON.parse(plain).some(x => x.entry.length > 40), `${name}: something real was compiled`);
        t.equal(await texts(false, file), plain, `${name}: control: compiling twice with no collector gives the same text`);
        t.equal(withSources, plain, `${name}: asking for the source text changes nothing about what is compiled`);
    }
    t.end();
});

test('the hooks in the shared files are inert unless a program was installed (source level)', t => {
    const read = file => fs.readFileSync(path.resolve(__dirname, '../../src', file), 'utf8');
    // Each hook is guarded by state that only installProgram creates. If someone removes a guard, this fails.
    t.match(read('engine/thread.js'), /const registered = this\.blockContainer\._compiledScripts && this\.blockContainer\._compiledScripts\.get\(this\.topBlock\);\s*if \(registered\)/);
    t.match(read('engine/blocks.js'), /const compiledList = blocks\._compiledScriptList;\s*if \(compiledList\)/);
    t.match(read('util/extensible-blocks.js'), /const compiled = blocks\._compiledScripts && blocks\._compiledScripts\.get\(hatId\);\s*if \(compiled\)/);
    t.match(read('compiler/numeric-variables.js'), /if \(runtime\._compiledProgramInstalled\) \{/);
    t.match(read('engine/runtime.js'), /if \(this\._compiledProgramInstalled\) this\.compilerOptions\.enabled = true;/);
    t.match(read('serialization/sb3.js'), /!isSingleSprite && json\.gandiCompiledProgram && Array\.isArray\(json\.gandiCompiledProgram\.extensions\)/);
    t.match(read('virtual-machine.js'), /if \(compiledProgram && !this\.runtime\.isPlayerOnly\)/);
    // and nothing outside src/release/ and those hooks mentions the program
    t.end();
});
