const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Variable = require('../../src/engine/variable');
const NumericVariables = require('../../src/compiler/numeric-variables');

/*
 * A script compiled while a variable was in a number slot reads it as `slot.v`. When that variable's
 * instance has left slot mode since (`_slot` is null) and the script is instantiated again -- a new
 * thread of a cached compile result -- the slot lookup used to find null, and every run threw
 * "Cannot read properties of null (reading 'v')". Uncaught, that stopped the whole step before the
 * stage was drawn: the picture froze while the rest of the project ran on.
 */

const DEFAULT_SB3 = path.resolve(__dirname, '../fixtures/default.sb3');

/**
 * Give a sprite `set [n] to ((n) + (1))` and a variable `n` holding 0.
 * @param {object} target The sprite.
 * @returns {string} The script's top block id.
 */
const addCounter = target => {
    target.createVariable('counter-n', 'n', Variable.SCALAR_TYPE);
    target.variables['counter-n'].value = 0;
    target.blocks.createBlock({
        id: 'counter-read', opcode: 'data_variable', inputs: {},
        fields: {VARIABLE: {name: 'n', id: 'counter-n', variableType: ''}},
        next: null, parent: 'counter-add', shadow: false, topLevel: false
    });
    target.blocks.createBlock({
        id: 'counter-one', opcode: 'math_number', inputs: {},
        fields: {NUM: {name: 'NUM', value: '1'}},
        next: null, parent: 'counter-add', shadow: true, topLevel: false
    });
    target.blocks.createBlock({
        id: 'counter-add', opcode: 'operator_add',
        inputs: {
            NUM1: {name: 'NUM1', block: 'counter-read', shadow: null},
            NUM2: {name: 'NUM2', block: 'counter-one', shadow: 'counter-one'}
        },
        fields: {}, next: null, parent: 'counter-set', shadow: false, topLevel: false
    });
    target.blocks.createBlock({
        id: 'counter-set', opcode: 'data_setvariableto',
        inputs: {VALUE: {name: 'VALUE', block: 'counter-add', shadow: null}},
        fields: {VARIABLE: {name: 'n', id: 'counter-n', variableType: ''}},
        next: null, parent: null, shadow: false, topLevel: true, x: 0, y: 0
    });
    return 'counter-set';
};

const runOnce = (vm, target, topBlock) => {
    vm.runtime._pushThread(topBlock, target);
    for (let i = 0; i < 10 && vm.runtime.threads.length > 0; i++) vm.runtime._step();
};

test('compiled for a slot, run after the instance left slot mode: reads the value, does not throw', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    vm.setCompilerOptions({enabled: true});
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const top = addCounter(sprite);
    const variable = sprite.variables['counter-n'];

    runOnce(vm, sprite, top);
    t.equal(variable.value, 1, 'first run counts');
    t.ok(variable._slot, 'precondition: the compiler moved n into a number slot');

    // What an analysis run triggered by another container does: this instance leaves slot mode,
    // while the compile result cached for this sprite still reads the slot.
    NumericVariables.demote(variable);
    t.equal(variable._slot, null, 'precondition: the instance has no slot now');
    vm.runtime.invalidateCompiledInstances();

    t.doesNotThrow(() => runOnce(vm, sprite, top), 'a new thread of the cached result does not throw');
    t.equal(variable.value, 2, 'and reads and writes the plain value');
    t.doesNotThrow(() => runOnce(vm, sprite, top), 'again');
    t.equal(variable.value, 3, 'still counting');

    vm.setCompilerOptions({enabled: false});
    vm.runtime.dispose();
    t.end();
});

test('a string written into a slotted variable from outside: later threads see the string', async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(DEFAULT_SB3));
    vm.setCompilerOptions({enabled: true});
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const top = addCounter(sprite);
    const variable = sprite.variables['counter-n'];

    runOnce(vm, sprite, top);
    runOnce(vm, sprite, top);
    t.equal(variable.value, 2, 'counts to 2 in slot mode');

    // An extension writing a string, as Dolly Pro's clone presets do.
    variable.value = '10';
    t.ok(variable._slot, 'a canonical number string stays in the slot');
    variable.value = 'abc';
    t.equal(variable._slot, null, 'a real string takes the instance out of slot mode');

    t.doesNotThrow(() => runOnce(vm, sprite, top), 'the next thread does not throw');
    t.equal(variable.value, 1, 'and computes from the string ("abc" + 1 is 1), not from a stale slot');

    vm.setCompilerOptions({enabled: false});
    vm.runtime.dispose();
    t.end();
});
