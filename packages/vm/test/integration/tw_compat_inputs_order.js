const {test} = require('tap');
const fs = require('fs');
const path = require('path');
const VirtualMachine = require('../../src/virtual-machine');
const Scratch = require('../../src/extension-support/tw-extension-api-common');

// The compiler writes an extension block's inputs object with its keys in a fixed order, whatever order the
// project lists them in. The block must still see the same values, and inputs with side effects must still be
// evaluated in the block's own order -- including one hidden by a field of the same name.

class OrderExtension {
    constructor (runtime) {
        this.log = [];
        runtime.ext_inputorder = this;
    }
    getInfo () {
        const string = name => ({[name]: {type: Scratch.ArgumentType.STRING, defaultValue: ''}});
        return {
            id: 'inputorder',
            name: 'inputorder',
            blocks: [
                {opcode: 'mark', blockType: Scratch.BlockType.REPORTER, text: 'mark [TAG]', arguments: string('TAG')},
                {opcode: 'rec',
                    blockType: Scratch.BlockType.COMMAND,
                    text: 'rec [Z] [A] [M]',
                    arguments: {...string('Z'), ...string('A'), ...string('M')}},
                {opcode: 'recx', blockType: Scratch.BlockType.COMMAND, text: 'recx [X]', arguments: string('X')}
            ]
        };
    }
    mark (args) {
        this.log.push(`mark ${args.TAG}`);
        return args.TAG;
    }
    rec (args) {
        // Keys with no value are left out: the compiler has always passed one the interpreter does not.
        this.log.push(`rec ${Object.keys(args).filter(k => typeof args[k] !== 'undefined')
            .sort()
            .map(k => `${k}=${args[k]}`)
            .join(' ')}`);
    }
    recx () {
        // Which of a field and an input of the same name wins has always differed between the interpreter
        // and the compiler; what matters here is that the input is evaluated in both.
        this.log.push('recx');
    }
}

const str = v => [1, [10, String(v)]];

const buildBlocks = warp => {
    const blocks = {};
    const mark = (id, tag) => {
        blocks[id] = {opcode: 'inputorder_mark', inputs: {TAG: str(tag)}, fields: {}, shadow: false, topLevel: false,
            next: null, parent: null};
        return [3, id, [10, '']];
    };
    const sequence = [
        // Listed Z, A, M: sorted would be A, M, Z.
        ['r1', 'inputorder_rec', {Z: mark('mz', 'z'), A: mark('ma', 'a'), M: mark('mm', 'm')}, {}],
        // Constants mixed in, one reporter.
        ['r2', 'inputorder_rec', {Z: str('zz'), A: mark('ma2', 'a2'), M: str('mm')}, {}],
        // A field named like an input: the input must still run.
        ['r3', 'inputorder_recx', {X: mark('mx', 'hidden')}, {X: ['fromfield', null]}]
    ];
    for (let i = 0; i < sequence.length; i++) {
        const [id, opcode, inputs, fields] = sequence[i];
        blocks[id] = {
            opcode,
            inputs,
            fields,
            shadow: false,
            topLevel: false,
            parent: i === 0 ? 'def' : sequence[i - 1][0],
            next: i === sequence.length - 1 ? null : sequence[i + 1][0]
        };
    }
    const mutation = {tagName: 'mutation', children: [], proccode: 'run', argumentids: '[]', warp: String(warp)};
    Object.assign(blocks, {
        flag: {opcode: 'event_whenflagclicked', next: 'call', parent: null, inputs: {}, fields: {}, shadow: false,
            topLevel: true, x: 0, y: 0},
        call: {opcode: 'procedures_call', next: null, parent: 'flag', inputs: {}, fields: {}, shadow: false,
            topLevel: false, mutation},
        def: {opcode: 'procedures_definition', next: 'r1', parent: null, inputs: {custom_block: [1, 'proto']},
            fields: {}, shadow: false, topLevel: true, x: 0, y: 300},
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

const run = async (compilerEnabled, warp) => {
    const vm = new VirtualMachine();
    vm.extensionManager.addBuiltinExtension('inputorder', OrderExtension);
    vm.setCompilerOptions({enabled: compilerEnabled});
    await vm.loadProject(fixture);
    await vm.extensionManager.loadExtensionURL('inputorder');
    const target = vm.runtime.targets.find(i => !i.isStage);
    target.blocks._blocks = {};
    target.blocks._scripts = [];
    const blocks = buildBlocks(warp);
    for (const id of Object.keys(blocks)) {
        target.blocks.createBlock(Object.assign({id}, blocks[id], {
            fields: Object.fromEntries(Object.entries(blocks[id].fields).map(([k, v]) => [k, {name: k, value: v[0]}])),
            inputs: Object.fromEntries(Object.entries(blocks[id].inputs).map(([k, v]) => {
                if (k === 'custom_block') return [k, {name: k, block: v[1], shadow: v[1]}];
                if (typeof v[1] === 'string') return [k, {name: k, block: v[1], shadow: null}];
                const shadowId = `${id}_${k}_shadow`;
                target.blocks.createBlock({id: shadowId, opcode: 'text', inputs: {}, shadow: true, topLevel: false,
                    parent: id, next: null, fields: {TEXT: {name: 'TEXT', value: v[1][1]}}});
                return [k, {name: k, block: shadowId, shadow: shadowId}];
            }))
        }));
    }
    vm.greenFlag();
    for (let i = 0; i < 5; i++) vm.runtime._step();
    return vm.runtime.ext_inputorder.log;
};

const EXPECTED = [
    'mark z', 'mark a', 'mark m', 'rec A=a M=m Z=z',
    'mark a2', 'rec A=a2 M=mm Z=zz',
    'mark hidden', 'recx'
];

for (const warp of [true, false]) {
    test(`inputs object order - ${warp ? 'warp' : 'non-warp'}`, async t => {
        const interpreted = await run(false, warp);
        const compiled = await run(true, warp);
        t.same(interpreted, EXPECTED, 'interpreter: evaluation order and values');
        t.same(compiled, EXPECTED, 'compiler: same order and values as the interpreter');
        t.end();
    });
}
