const {test} = require('tap');
const fs = require('fs');
const path = require('path');
const VirtualMachine = require('../../src/virtual-machine');
const sb3 = require('../../src/serialization/sb3');
const Scratch = require('../../src/extension-support/tw-extension-api-common');
const Cast = require('../../src/util/cast');

// The compiler calls extension blocks synchronously first and only enters the compatibility
// layer's generator when a block returns a promise, yields, or stops the thread. This script
// runs the interesting cases in one custom block and checks that the interpreter and the
// compiler observe the same sequence of events.

class TestExtension {
    constructor (runtime) {
        this.log = [];
        this.calls = {};
        this.lazyframeExecutions = 0;
        runtime.ext_fastpath = this;
    }
    getInfo () {
        const number = name => ({[name]: {type: Scratch.ArgumentType.NUMBER, defaultValue: 0}});
        return {
            id: 'fastpath',
            name: 'fastpath',
            blocks: [
                {opcode: 'sadd', blockType: Scratch.BlockType.REPORTER, text: 'sadd [A] [B]', arguments: {...number('A'), ...number('B')}},
                {opcode: 'padd', blockType: Scratch.BlockType.REPORTER, text: 'padd [A] [B]', arguments: {...number('A'), ...number('B')}},
                {opcode: 'waitn', blockType: Scratch.BlockType.COMMAND, text: 'waitn [N]', arguments: number('N')},
                {opcode: 'tick', blockType: Scratch.BlockType.COMMAND, text: 'tick'},
                {opcode: 'lazyframe', blockType: Scratch.BlockType.COMMAND, text: 'lazyframe'},
                {opcode: 'loop3', blockType: Scratch.BlockType.LOOP, text: 'loop3'},
                {opcode: 'logval',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'log [MSG] [V]',
                    arguments: {
                        MSG: {type: Scratch.ArgumentType.STRING, defaultValue: ''},
                        V: {type: Scratch.ArgumentType.STRING, defaultValue: ''}
                    }},
                {opcode: 'stopme', blockType: Scratch.BlockType.COMMAND, text: 'stopme'}
            ]
        };
    }
    _count (name) {
        this.calls[name] = (this.calls[name] || 0) + 1;
    }
    sadd (args) {
        this._count('sadd');
        return Cast.toNumber(args.A) + Cast.toNumber(args.B);
    }
    padd (args) {
        this._count('padd');
        return Promise.resolve(Cast.toNumber(args.A) + Cast.toNumber(args.B));
    }
    waitn (args, util) {
        this._count('waitn');
        const frame = util.stackFrame;
        if (frame.left === undefined) {
            frame.left = Cast.toNumber(args.N);
            this.log.push(`waitn start ${frame.left}`);
        }
        if (frame.left > 0) {
            frame.left--;
            util.yield();
            return;
        }
        this.log.push('waitn done');
    }
    tick (args, util) {
        this._count('tick');
        if (!util.stackFrame.ticked) {
            util.stackFrame.ticked = true;
            util.yieldTick();
            return;
        }
        this.log.push('tick done');
    }
    lazyframe (args, util) {
        // The first execution never reads util.stackFrame; the frame created by the second
        // execution must still be there for the third.
        this._count('lazyframe');
        this.lazyframeExecutions++;
        if (this.lazyframeExecutions === 1) {
            util.yield();
            return;
        }
        if (this.lazyframeExecutions === 2) {
            util.stackFrame.x = 42;
            util.yield();
            return;
        }
        this.log.push(`lazyframe x=${util.stackFrame.x}`);
    }
    loop3 (args, util) {
        this._count('loop3');
        if (util.stackFrame.i === undefined) util.stackFrame.i = 0;
        if (util.stackFrame.i < 3) {
            util.stackFrame.i++;
            util.startBranch(1, true);
        }
    }
    logval (args) {
        this._count('logval');
        this.log.push(`${args.MSG}=${args.V}`);
    }
    stopme (args, util) {
        this._count('stopme');
        util.stopThisScript();
    }
}

const EXPECTED_LOG = [
    'v=6', 'w=6', 'm=32',
    'waitn start 2', 'waitn done', 'waitn start 1', 'waitn done',
    'tick done',
    'lazyframe x=42',
    'loop=body', 'loop=body', 'loop=body',
    'after=loop'
];
const EXPECTED_CALLS = {sadd: 3, logval: 7, padd: 4, waitn: 5, tick: 2, lazyframe: 3, loop3: 4, stopme: 1};

const num = v => [1, [4, String(v)]];
const str = v => [1, [10, String(v)]];
const variable = name => [3, [12, name, `var_${name}`], [4, '0']];

const buildBlocks = warp => {
    const blocks = {};
    const reporter = (id, opcode, inputs) => {
        blocks[id] = {opcode, inputs, fields: {}, shadow: false, topLevel: false, next: null, parent: null};
        return [3, id, [4, '0']];
    };
    const sequence = [
        ['s1', 'data_setvariableto', {VALUE: reporter('sa1', 'fastpath_sadd', {A: reporter('sa2', 'fastpath_sadd', {A: num(1), B: num(2)}), B: num(3)})}, {VARIABLE: ['v', 'var_v']}],
        ['g1', 'fastpath_logval', {MSG: str('v'), V: variable('v')}],
        ['s2', 'data_setvariableto', {VALUE: reporter('pa1', 'fastpath_padd', {A: reporter('pa2', 'fastpath_padd', {A: num(1), B: num(2)}), B: num(3)})}, {VARIABLE: ['w', 'var_w']}],
        ['g2', 'fastpath_logval', {MSG: str('w'), V: variable('w')}],
        ['s3', 'data_setvariableto', {VALUE: reporter('mx1', 'fastpath_padd', {
            A: reporter('mx2', 'fastpath_sadd', {A: num(10), B: num(20)}),
            B: reporter('mx3', 'fastpath_padd', {A: num(1), B: num(1)})
        })}, {VARIABLE: ['m', 'var_m']}],
        ['g3', 'fastpath_logval', {MSG: str('m'), V: variable('m')}],
        ['w1', 'fastpath_waitn', {N: num(2)}],
        ['w2', 'fastpath_waitn', {N: num(1)}],
        ['t1', 'fastpath_tick', {}],
        ['l1', 'fastpath_lazyframe', {}],
        ['lp', 'fastpath_loop3', {SUBSTACK: [2, 'lb']}],
        ['a1', 'fastpath_logval', {MSG: str('after'), V: str('loop')}],
        ['st', 'fastpath_stopme', {}],
        ['a2', 'fastpath_logval', {MSG: str('should'), V: str('not run')}]
    ];
    for (let i = 0; i < sequence.length; i++) {
        const [id, opcode, inputs, fields] = sequence[i];
        blocks[id] = {
            opcode,
            inputs,
            fields: fields || {},
            shadow: false,
            topLevel: false,
            parent: i === 0 ? 'def' : sequence[i - 1][0],
            next: i === sequence.length - 1 ? null : sequence[i + 1][0]
        };
    }
    blocks.lb = {opcode: 'fastpath_logval', inputs: {MSG: str('loop'), V: str('body')}, fields: {}, shadow: false, topLevel: false, parent: 'lp', next: null};
    const mutation = {tagName: 'mutation', children: [], proccode: 'run', argumentids: '[]', warp: String(warp)};
    Object.assign(blocks, {
        flag: {opcode: 'event_whenflagclicked', next: 'call', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0},
        call: {opcode: 'procedures_call', next: null, parent: 'flag', inputs: {}, fields: {}, shadow: false, topLevel: false, mutation},
        def: {opcode: 'procedures_definition', next: 's1', parent: null, inputs: {custom_block: [1, 'proto']}, fields: {}, shadow: false, topLevel: true, x: 0, y: 300},
        proto: {opcode: 'procedures_prototype',
            next: null,
            parent: 'def',
            inputs: {},
            fields: {},
            shadow: true,
            topLevel: false,
            mutation: Object.assign({argumentnames: '[]', argumentdefaults: '[]'}, mutation)}
    });
    return blocks;
};

const fixture = fs.readFileSync(path.join(__dirname, '../fixtures/default.sb3'));

for (const compilerEnabled of [false, true]) {
    for (const warp of [true, false]) {
        const name = `${compilerEnabled ? 'compiled' : 'interpreted'}, ${warp ? 'warp' : 'non-warp'}`;
        test(`compatibility layer fast path - ${name}`, async t => {
            const vm = new VirtualMachine();
            vm.extensionManager.addBuiltinExtension('fastpath', TestExtension);
            vm.setCompilerOptions({enabled: compilerEnabled});
            vm.runtime.on('COMPILE_ERROR', () => t.fail('Compile error'));

            await vm.loadProject(fixture);
            await vm.extensionManager.loadExtensionURL('fastpath');
            const extension = vm.runtime.ext_fastpath;
            t.ok(extension && vm.runtime.getOpcodeFunction('fastpath_sadd'), 'extension registered');

            const target = vm.runtime.targets.find(i => !i.isStage);
            target.blocks._blocks = {};
            target.blocks._scripts = [];
            for (const variableName of ['v', 'w', 'm']) {
                target.createVariable(`var_${variableName}`, variableName, '');
            }
            const blocks = buildBlocks(warp);
            sb3.deserializeBlocks(blocks);
            for (const id of Object.keys(blocks)) {
                target.blocks.createBlock(blocks[id]);
            }

            vm.greenFlag();
            t.equal(vm.runtime.threads.length, 1, 'one thread started');
            t.equal(vm.runtime.threads[0].isCompiled, compilerEnabled, 'thread compiled as requested');
            let steps = 0;
            while (vm.runtime.threads.length > 0 && steps < 200) {
                vm.runtime._step();
                steps++;
                // let promise handlers run between ticks
                await new Promise(resolve => setImmediate(resolve));
            }
            t.ok(steps < 200, 'script finished');
            t.same(extension.log, EXPECTED_LOG, 'log');
            t.same(extension.calls, EXPECTED_CALLS, 'call counts');
            t.end();
        });
    }
}
