import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles} = await build({stdin: {contents: 'export {printDsl} from "./src/dsl/printer"; export {compileDsl} from "./src/dsl/compiler";', resolveDir: process.cwd()}, bundle: true, platform: 'node', format: 'esm', write: false});
const {printDsl, compileDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const spec = {shape: 'command', fields: {X: {}, Y: {}}, inputs: {}, parameters: ['X', 'Y'], category: 'demo', extension: {id: 'demo'}};
const blocks = {b: {id: 'b', opcode: 'demo_move', fields: {X: {name: 'X', value: 'left'}, Y: {name: 'Y', value: 'right'}}, inputs: {}, next: null, parent: null, shadow: false, topLevel: true, x: 0, y: 0}};
const en = {demo_move: spec};
const zh = {demo_move: {...spec, parameters: ['Y', 'X']}};
const printed = printDsl(blocks, false, {}, {}, en, {}, {positions: false, namedExtensions: true});
assert.ok(printed.includes('{ X: "left", Y: "right" }'), printed);
const compiled = compileDsl(printed, {schema: zh, baseBlocks: blocks});
assert.ok(compiled.blocks, JSON.stringify(compiled.diagnostics));
assert.equal(Object.values(compiled.blocks).find(block => block.opcode === 'demo_move').fields.X.value, 'left');
assert.equal(Object.values(compiled.blocks).find(block => block.opcode === 'demo_move').fields.Y.value, 'right');
const legacy = printDsl(blocks, false, {}, {}, en, {}, {positions: false});
assert.ok(legacy.includes('"left", "right"'));
const oddSchema = {demo_move: {...spec, fields: {'x-axis': {}, 'display name': {}}, parameters: ['display name', 'x-axis']}};
const oddBlocks = {b: {...blocks.b, fields: {'x-axis': {name: 'x-axis', value: 'left'}, 'display name': {name: 'display name', value: 'right'}}}};
const oddText = printDsl(oddBlocks, false, {}, {}, oddSchema, {}, {positions: false, namedExtensions: true});
assert.ok(oddText.includes('"x-axis": "left"'), oddText);
assert.ok(compileDsl(oddText, {schema: oddSchema, baseBlocks: oddBlocks}).blocks);
const hatSchema = {demo_move: {...spec, shape: 'hat'}};
const hatText = printDsl(blocks, false, {}, {}, hatSchema, {}, {positions: false, namedExtensions: true});
assert.ok(hatText.includes('}, () => {'), hatText);
assert.ok(compileDsl(hatText, {schema: hatSchema, baseBlocks: blocks}).blocks);
const inputSchema = {demo_move: {...spec, fields: {}, inputs: {X: {type: 'number'}, Y: {type: 'number'}}},
    math_number: {shape: 'shadow', fields: {NUM: {}}, inputs: {}, parameters: ['NUM']}};
const inputBlocks = {b: {...blocks.b, fields: {}, inputs: {X: {name: 'X', block: 'x', shadow: 'x'}, Y: {name: 'Y', block: 'y', shadow: 'y'}}},
    x: {...blocks.b, id: 'x', opcode: 'math_number', parent: 'b', topLevel: false, shadow: true, fields: {NUM: {name: 'NUM', value: '10'}}},
    y: {...blocks.b, id: 'y', opcode: 'math_number', parent: 'b', topLevel: false, shadow: true, fields: {NUM: {name: 'NUM', value: '20'}}}};
const inputText = printDsl(inputBlocks, false, {}, {}, inputSchema, {}, {positions: false, namedExtensions: true});
const inputResult = compileDsl(inputText, {schema: {...inputSchema, demo_move: {...inputSchema.demo_move, parameters: ['Y', 'X']}}, baseBlocks: inputBlocks});
assert.ok(inputResult.blocks, JSON.stringify(inputResult.diagnostics));
assert.equal(inputResult.blocks[inputResult.blocks.b.inputs.X.block].fields.NUM.value, '10');
assert.equal(inputResult.blocks[inputResult.blocks.b.inputs.Y.block].fields.NUM.value, '20');
const dynamicSpec = {...spec, fields: {X: {}, Y: {}}, inputs: {}, variadic: [{compact: true,
    slots: [{name: 'VALUE', kind: 'input', type: 'string'}], min: 0, max: 8, mutation: {count: 'items'}}]};
const dynamicBlocks = {b: {...blocks.b, mutation: {items: '0'}}};
const dynamicText = printDsl(dynamicBlocks, false, {}, {}, {demo_move: dynamicSpec}, {}, {positions: false, namedExtensions: true});
assert.ok(dynamicText.includes('{ X: "left", Y: "right" }'), dynamicText);
const dynamicResult = compileDsl(dynamicText, {schema: {demo_move: {...dynamicSpec, parameters: ['Y', 'X']}}, baseBlocks: dynamicBlocks});
assert.ok(dynamicResult.blocks, JSON.stringify(dynamicResult.diagnostics));
assert.equal(dynamicResult.blocks.b.fields.X.value, 'left');
assert.equal(dynamicResult.blocks.b.fields.Y.value, 'right');
// Reverse the entire visual order, including multiple parameter ovals. Arrows bind
// positionally even in named calls, so the portable form retains every real slot.
const extension = {id: 'demo'};
const oval = {type: 'string', shadowOpcode: 'ccw_hat_parameter', hatParam: true};
const callbacks = {
    looks_say: {shape: 'command', category: 'looks', fields: {}, inputs: {MESSAGE: {type: 'string', shadowOpcode: 'text'}}, parameters: ['MESSAGE']},
    ccw_hat_parameter: {shape: 'reporter', category: 'ccw', fields: {VALUE: {}}, inputs: {}, parameters: ['VALUE']},
    text: {shape: 'shadow', fields: {TEXT: {}}, inputs: {}, parameters: ['TEXT']},
    operator_join: {shape: 'reporter', category: 'operator', fields: {}, inputs: {STRING1: {type: 'string', shadowOpcode: 'text'}, STRING2: {type: 'string', shadowOpcode: 'text'}}, parameters: ['STRING1', 'STRING2']},
    demo_each: {shape: 'command', category: 'demo', extension, fields: {MODE: {}},
        inputs: {A: oval, B: oval, SUBSTACK: {type: 'stack'}}, parameters: ['MODE', 'A', 'B', 'SUBSTACK']},
    demo_pick: {shape: 'reporter', category: 'demo', extension, fields: {MODE: {}},
        inputs: {A: oval, B: oval, EXP: {type: 'string', shadowOpcode: 'text'}},
        parameters: ['MODE', 'A', 'B', 'EXP'], lambda: 'EXP'},
    demo_hat: {shape: 'hat', category: 'demo', extension, fields: {MODE: {}},
        inputs: {A: oval, B: oval}, parameters: ['MODE', 'A', 'B']},
    demo_key: {shape: 'reporter', category: 'demo', extension, fields: {}, inputs: {}, parameters: []},
    demo_value: {shape: 'reporter', category: 'demo', extension, fields: {}, inputs: {}, parameters: []},
    demo_binders: {shape: 'command', category: 'demo', extension, fields: {MODE: {}},
        inputs: {KEY: {type: 'string', binder: true, shadowOpcode: 'demo_key'},
            VALUE: {type: 'string', binder: true, shadowOpcode: 'demo_value'}, SUBSTACK: {type: 'stack'}},
        parameters: ['MODE', 'KEY', 'VALUE', 'SUBSTACK']},
    demo_pairs: {shape: 'command', category: 'demo', extension, fields: {MODE: {}}, inputs: {}, parameters: ['MODE'],
        variadic: [{compact: true, slots: [{name: 'KEY', kind: 'input', type: 'string', shadowOpcode: 'text'},
            {name: 'VALUE', kind: 'input', type: 'string', shadowOpcode: 'text'}], min: 0, max: 8, start: 0, mutation: {count: 'items'}}]},
    demo_dynamicHat: {shape: 'hat', category: 'demo', extension, fields: {MODE: {}}, inputs: {A: oval, B: oval},
        parameters: ['MODE', 'A', 'B'], variadic: [{compact: true, rename: true,
            slots: [{name: 'PARAM', kind: 'input', type: 'string', shadowOpcode: 'ccw_hat_parameter', hatParam: true}],
            min: 0, max: 8, start: 0, mutation: {count: 'items'}}]}
};
const reversed = Object.fromEntries(Object.entries(callbacks).map(([opcode, value]) =>
    [opcode, value.extension ? {...value, parameters: [...value.parameters].reverse()} : value]));
const sources = [
    'demo.each("mode", (a, b) => { looks.say(a); looks.say(b); });',
    'looks.say(demo.pick("mode", (a, b) => operator.join(a, b)));',
    'demo.hat("mode", (a, b) => { looks.say(a); looks.say(b); });',
    'demo.binders("mode", (key, value) => { looks.say(key); looks.say(value); });',
    'demo.pairs("mode", [["first", "one"], ["second", "two"]]);',
    'demo.dynamicHat("mode", (a, b, extra, other) => { looks.say(a); looks.say(b); looks.say(extra); looks.say(other); });'
];
for (const source of sources) {
    const original = compileDsl(source, {schema: callbacks});
    assert.ok(original.blocks, JSON.stringify(original.diagnostics));
    for (const style of ['blocks', 'js']) {
        const text = printDsl(original.blocks, false, {}, {}, callbacks, {}, {positions: false, namedExtensions: true, style});
        const result = compileDsl(text, {schema: reversed, baseBlocks: original.blocks});
        assert.ok(result.blocks, `${text}\n${JSON.stringify(result.diagnostics)}`);
        assert.deepEqual(result.blocks, original.blocks, `${style}: ${text}`);
        assert.match(text, /MODE: "mode"/, text);
        if (/demo\.(each|binders)/.test(source)) assert.match(text, /SUBSTACK: \(\) =>/, text);
        if (/demo\.(hat|dynamicHat)/.test(source)) assert.match(text, /}, \(\) =>/, text);
    }
    const defaultText = printDsl(original.blocks, false, {}, {}, callbacks, {}, {positions: false});
    const explicitDefault = printDsl(original.blocks, false, {}, {}, callbacks, {}, {positions: false, namedExtensions: false});
    assert.equal(defaultText, explicitDefault, 'opt-out preserves default printer');
    const defaultResult = compileDsl(defaultText, {schema: callbacks, baseBlocks: original.blocks});
    assert.ok(defaultResult.blocks, JSON.stringify(defaultResult.diagnostics));
    assert.deepEqual(defaultResult.blocks, original.blocks, 'default round trip retains every block');
}
console.log('namedExtensions: ordinary, callback/lambda/binder, static/dynamic hat and nonempty variadic slots survive reversed schema in both styles; default unchanged');
