const {test} = require('tap');
const fs = require('fs');
const path = require('path');
const VirtualMachine = require('../../src/virtual-machine');
const sb3 = require('../../src/serialization/sb3');
const JSGenerator = require('../../src/compiler/jsgen');
const Scratch = require('../../src/extension-support/tw-extension-api-common');
const ExtensionCompile = require('../../src/compiler/extension-compile');

// The `compile` field an extension may put on a block (src/compiler/extension-compile.js).

class TestExtension {
    constructor (runtime) {
        this.store = {};
        this.log = [];
        this.calls = {};
        runtime.ext_capi = this;
    }
    getInfo () {
        const num = name => ({[name]: {type: Scratch.ArgumentType.NUMBER, defaultValue: 0}});
        const str = name => ({[name]: {type: Scratch.ArgumentType.STRING, defaultValue: ''}});
        return {
            id: 'capi',
            name: 'capi',
            blocks: [
                // template, pure, number
                {opcode: 'hyp',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'hyp [A] [B]',
                    arguments: {...num('A'), ...num('B')},
                    compile: {returns: 'number', pure: true, js: 'Math.hypot($A, $B)'}},
                // template using an argument twice (hoisted into a local), string
                {opcode: 'twice',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'twice [S]',
                    arguments: str('S'),
                    compile: {returns: 'string', js: '$S + $S'}},
                // command template touching the instance and the target
                {opcode: 'setv',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'setv [K] [V]',
                    arguments: {...str('K'), ...str('V')},
                    compile: {js: '$$.store[$K] = $V + "@" + $target.getName()'}},
                {opcode: 'getv',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'getv [K]',
                    arguments: str('K'),
                    compile: {returns: 'string', js: '($$.store[$K] || "")'}},
                // declared only: sync + returns, still a normal function call
                {opcode: 'sinc',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'sinc [A]',
                    arguments: num('A'),
                    compile: {sync: true, returns: 'number'}},
                // declared sync but lies
                {opcode: 'badsync', blockType: Scratch.BlockType.REPORTER, text: 'badsync', compile: 'sync'},
                // loop template
                {opcode: 'rep',
                    blockType: Scratch.BlockType.LOOP,
                    text: 'rep [N]',
                    arguments: num('N'),
                    compile: {js: 'for (let i = 0; i < $N; i++) { $SUBSTACK $YIELD }'}},
                // conditional template with two branches
                {opcode: 'ifpos',
                    blockType: Scratch.BlockType.CONDITIONAL,
                    text: 'ifpos [C]',
                    branchCount: 2,
                    arguments: num('C'),
                    compile: {js: 'if ($C > 0) { $SUBSTACK } else { $SUBSTACK2 }'}},
                // function form
                {opcode: 'left',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'left [S] [N]',
                    arguments: {...str('S'), ...num('N')},
                    compile: {returns: 'string',
                        js: ({S, N}, c) => {
                            const n = c.constant('N');
                            return n === undefined ? `${S}.slice(0, ${N})` : `${S}.slice(0, ${n})`;
                        }}},
                // bad template: rejected at registration, block keeps working through its function
                {opcode: 'badtpl',
                    blockType: Scratch.BlockType.REPORTER,
                    text: 'badtpl [A]',
                    arguments: num('A'),
                    compile: {returns: 'number', js: '$NOPE + 1'}},
                // no compile field; a profile supplies one
                {opcode: 'plainlen', blockType: Scratch.BlockType.REPORTER, text: 'plainlen [S]', arguments: str('S')},
                {opcode: 'logval', blockType: Scratch.BlockType.COMMAND, text: 'log [V]', arguments: str('V')}
            ]
        };
    }
    _count (name) {
        this.calls[name] = (this.calls[name] || 0) + 1;
    }
    hyp (args) {
        this._count('hyp');
        return Math.hypot(+args.A, +args.B);
    }
    twice (args) {
        this._count('twice');
        return `${args.S}${args.S}`;
    }
    setv (args, util) {
        this._count('setv');
        this.store[args.K] = `${args.V}@${util.target.getName()}`;
    }
    getv (args) {
        this._count('getv');
        return this.store[args.K] || '';
    }
    sinc (args) {
        this._count('sinc');
        return +args.A * 2;
    }
    badsync () {
        this._count('badsync');
        return Promise.resolve(42);
    }
    rep (args, util) {
        this._count('rep');
        if (util.stackFrame.i === undefined) util.stackFrame.i = 0;
        if (util.stackFrame.i < +args.N) {
            util.stackFrame.i++;
            util.startBranch(1, true);
        }
    }
    ifpos (args, util) {
        this._count('ifpos');
        util.startBranch(+args.C > 0 ? 1 : 2, false);
    }
    left (args) {
        this._count('left');
        return String(args.S).slice(0, +args.N);
    }
    badtpl (args) {
        this._count('badtpl');
        return +args.A + 1;
    }
    plainlen (args) {
        this._count('plainlen');
        return String(args.S).length;
    }
    logval (args) {
        this._count('logval');
        this.log.push(String(args.V));
    }
}

const num = v => [1, [4, String(v)]];
const str = v => [1, [10, String(v)]];
const variable = name => [3, [12, name, `var_${name}`], [4, '0']];

/**
 * flag -> call main (warp) ; main: the given commands in order.
 * Reporters are wrapped as `log (reporter)` so that every value ends up in the extension's log.
 * @param {boolean} warp warp procedure
 * @returns {object} blocks
 */
const buildBlocks = warp => {
    const blocks = {};
    let n = 0;
    const reporter = (opcode, inputs) => {
        const id = `r${n++}`;
        blocks[id] = {opcode, inputs, fields: {}, shadow: false, topLevel: false, next: null, parent: null};
        return [3, id, [10, '']];
    };
    const logOf = input => ['capi_logval', {V: input}];
    const sequence = [
        logOf(reporter('capi_hyp', {A: num(3), B: num(4)})),
        ['data_setvariableto', {VALUE: num(6)}, {VARIABLE: ['x', 'var_x']}],
        logOf(reporter('capi_hyp', {A: variable('x'), B: num(8)})),
        logOf(reporter('capi_twice', {S: reporter('capi_twice', {S: str('ab')})})),
        ['capi_setv', {K: str('k'), V: str('v')}],
        logOf(reporter('capi_getv', {K: str('k')})),
        logOf(reporter('capi_sinc', {A: num(21)})),
        logOf(reporter('capi_badsync', {})),
        ['capi_rep', {N: num(3), SUBSTACK: [2, 'body1']}],
        ['capi_ifpos', {C: num(1), SUBSTACK: [2, 'yes1'], SUBSTACK2: [2, 'no1']}],
        ['capi_ifpos', {C: num(-1), SUBSTACK: [2, 'yes2'], SUBSTACK2: [2, 'no2']}],
        logOf(reporter('capi_left', {S: str('hello'), N: num(2)})),
        logOf(reporter('capi_left', {S: str('hello'), N: variable('x')})),
        logOf(reporter('capi_badtpl', {A: num(1)})),
        logOf(reporter('capi_plainlen', {S: str('four')})),
        logOf(str('end'))
    ];
    const ids = [];
    for (let i = 0; i < sequence.length; i++) {
        const [opcode, inputs, fields] = sequence[i];
        const id = `s${i}`;
        ids.push(id);
        blocks[id] = {opcode,
            inputs,
            fields: fields || {},
            shadow: false,
            topLevel: false,
            parent: i === 0 ? 'def' : `s${i - 1}`,
            next: i === sequence.length - 1 ? null : `s${i + 1}`};
    }
    const leaf = (id, v, parent) => {
        blocks[id] = {opcode: 'capi_logval', inputs: {V: str(v)}, fields: {}, shadow: false, topLevel: false, parent, next: null};
    };
    leaf('body1', 'body', 's8');
    leaf('yes1', 'yes1', 's9');
    leaf('no1', 'no1', 's9');
    leaf('yes2', 'yes2', 's10');
    leaf('no2', 'no2', 's10');
    const mutation = {tagName: 'mutation', children: [], proccode: 'main', argumentids: '[]', warp: String(warp)};
    Object.assign(blocks, {
        flag: {opcode: 'event_whenflagclicked', next: 'call', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0},
        call: {opcode: 'procedures_call', next: null, parent: 'flag', inputs: {}, fields: {}, shadow: false, topLevel: false, mutation},
        def: {opcode: 'procedures_definition', next: 's0', parent: null, inputs: {custom_block: [1, 'proto']}, fields: {}, shadow: false, topLevel: true, x: 0, y: 300},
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

// badsync lies about being sync: the interpreter waits for its promise (42), the compiler cannot and
// substitutes "" (and warns once), which is the documented behaviour for a broken declaration.
const expectedLog = compiled => ['5', '10', 'abababab', 'v@Sprite1', '42', compiled ? '' : '42',
    'body', 'body', 'body', 'yes1', 'no2', 'he', 'hello', '2', '4', 'end'];

const fixture = fs.readFileSync(path.join(__dirname, '../fixtures/default.sb3'));

for (const compilerEnabled of [false, true]) {
    for (const warp of [true, false]) {
        const name = `${compilerEnabled ? 'compiled' : 'interpreted'}, ${warp ? 'warp' : 'non-warp'}`;
        test(`extension compile field - ${name}`, async t => {
            const vm = new VirtualMachine();
            vm.extensionManager.addCompileProfile({id: 'capi', blocks: {plainlen: {returns: 'number', js: '$S.length'}}});
            vm.extensionManager.addBuiltinExtension('capi', TestExtension);
            vm.setCompilerOptions({enabled: compilerEnabled});
            vm.runtime.on('COMPILE_ERROR', (target, error) => t.fail(`Compile error: ${error}`));
            const generated = [];
            JSGenerator.testingApparatus = {report: (gen, factory) => generated.push(factory)};

            await vm.loadProject(fixture);
            await vm.extensionManager.loadExtensionURL('capi');
            const extension = vm.runtime.ext_capi;

            const target = vm.runtime.targets.find(i => !i.isStage);
            target.blocks._blocks = {};
            target.blocks._scripts = [];
            target.createVariable('var_x', 'x', '');
            const blocks = buildBlocks(warp);
            sb3.deserializeBlocks(blocks);
            for (const id of Object.keys(blocks)) target.blocks.createBlock(blocks[id]);

            vm.greenFlag();
            let steps = 0;
            while (vm.runtime.threads.length > 0 && steps < 200) {
                vm.runtime._step();
                steps++;
                await new Promise(resolve => setImmediate(resolve));
            }
            JSGenerator.testingApparatus = null;
            t.ok(steps < 200, 'script finished');
            t.same(extension.log, expectedLog(compilerEnabled), 'log');

            if (compilerEnabled) {
                const source = generated.join('\n');
                t.equal(extension.calls.hyp, undefined, 'template block never calls the function');
                t.equal(extension.calls.twice, undefined, 'template block never calls the function');
                t.equal(extension.calls.rep, undefined, 'loop template never calls the function');
                t.equal(extension.calls.ifpos, undefined, 'conditional template never calls the function');
                t.equal(extension.calls.plainlen, undefined, 'profile template never calls the function');
                t.equal(extension.calls.sinc, 1, 'declared-only block is still called');
                t.equal(extension.calls.badtpl, 1, 'rejected template falls back to the function');
                t.notOk(source.includes('Math.hypot(3, 4)') || source.includes('Math.hypot((3), (4))'), 'pure template with constants is folded');
                t.ok(/Math\.hypot\(/.test(source), 'pure template with a variable is emitted');
                t.ok(/"hello"\.slice\(0, 2\)|\("hello"\)\.slice\(0, 2\)/.test(source), 'function form saw the constant');
                // The only bare yield in this project can come from the loop template's $YIELD.
                const loopYields = /\byield;/.test(source);
                t.equal(loopYields, !warp, warp ? 'loop template does not yield in a warp script' : 'loop template yields once per iteration');
            } else {
                t.equal(extension.calls.hyp, 2, 'interpreter calls the function');
            }
            t.end();
        });
    }
}

test('compile field validation', t => {
    const BlockType = Scratch.BlockType;
    const base = {opcode: 'x', blockType: BlockType.REPORTER, arguments: {A: {type: 'number'}}};
    t.equal(ExtensionCompile.normalize(Object.assign({}, base), 'e'), null, 'no field');
    t.same(ExtensionCompile.normalize(Object.assign({}, base, {compile: 'sync'}), 'e').sync, true, 'sync shorthand');
    t.equal(ExtensionCompile.normalize(Object.assign({}, base, {compile: {returns: 'object'}}), 'e'), null, 'bad returns');
    t.equal(ExtensionCompile.normalize(Object.assign({}, base, {compile: {js: '$B'}}), 'e'), null, 'unknown placeholder');
    t.equal(ExtensionCompile.normalize(Object.assign({}, base, {compile: {js: '$A +'}}), 'e'), null, 'syntax error');
    t.equal(ExtensionCompile.normalize(Object.assign({}, base, {compile: {js: '$SUBSTACK'}}), 'e'), null, 'substack outside a branch block');
    const ok = ExtensionCompile.normalize(Object.assign({}, base, {compile: {js: '$A * 2', returns: 'number'}}), 'e');
    t.ok(ok && ok.sync && ok.js === '$A * 2' && ok.args.A === 'number', 'template accepted and implies sync');
    const branch = ExtensionCompile.normalize({opcode: 'l', blockType: BlockType.LOOP, arguments: {}, compile: {js: 'while (1) { $SUBSTACK $YIELD }'}}, 'e');
    t.ok(branch && branch.branching && !branch.sync, 'loop template');
    t.end();
});
