import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {performance} from 'node:perf_hooks';

// Execute real printer dependencies, without a browser, Worker or build artifact.
const require = createRequire(import.meta.url);
const cache = new Map();
const load = file => {
    if (cache.has(file)) return cache.get(file);
    if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file, 'utf8'));
    const exports = {};
    cache.set(file, exports);
    const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
        compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}
    }).outputText;
    new Function('exports', 'require', code)(exports, name => name.startsWith('.') ?
        load(path.resolve(path.dirname(file), name + (path.extname(name) ? '' : '.ts'))) : require(name));
    return exports;
};
const root = fileURLToPath(new URL('../src/dsl/', import.meta.url));
const {printDslWithRanges: single, printDslSegmentsWithRanges: batch} = load(path.join(root, 'printer.ts'));
const core = load(path.join(root, 'core-schema.json'));
const block = (id, opcode, extra = {}) => ({id, opcode, shadow: false, fields: {}, inputs: {}, ...extra});
const input = (name, id, shadow = null) => ({name, block: id, shadow});
const field = (name, value, id) => ({name, value, ...(id ? {id} : {})});
const note = (id, blockId, text) => ({id, blockId, text, x: 1, y: 2, width: 100, height: 80, minimized: false});
let checks = 0;
const equivalent = (blocks, comments = {}, schema = core, context = {}, requests = []) => {
    const expected = requests.map(({topId, options}) => single(blocks, comments, {}, schema, context, {...options, only: [topId]}));
    const actual = batch(blocks, comments, schema, context, requests);
    assert.deepStrictEqual(actual, expected);
    checks += requests.length;
    return actual;
};
const context = {stage: [{id: 'v', name: 'p', type: '', value: 5}, {id: 'dup', name: 'Math', type: '', value: 7}],
    sprite: [{id: 'v', name: 'ignored', type: '', value: 9}, {id: 'l', name: 'bad name', type: 'list', value: [1, 2, 3]}]};
const graph = {
    a: block('a', 'data_setvariableto', {x: 15, y: 30, inputs: {VALUE: input('VALUE', 'n', 'n')}, fields: {VARIABLE: field('VARIABLE', 'p', 'v')}}),
    n: block('n', 'math_number', {shadow: true, parent: 'a', fields: {NUM: field('NUM', '2')}}),
    b: block('b', 'data_setvariableto', {fields: {VARIABLE: field('VARIABLE', 'Math', 'dup')}}),
    list: block('list', 'data_deletealloflist', {fields: {LIST: field('LIST', 'bad name', 'l')}}),
    p: block('p', 'procedures_prototype', {shadow: true, mutation: {argumentnames: '["p","bad name","p"]'}}),
    missing: block('missing', 'extension_with_underscores_unavailable'),
    shared: block('shared', 'operator_add', {inputs: {NUM1: input('NUM1', 'rep'), NUM2: input('NUM2', 'rep')}}),
    rep: block('rep', 'sensing_timer', {parent: 'shared'}),
    child: block('child', 'motion_movesteps', {topLevel: true}),
    holder: block('holder', 'motion_movesteps', {next: 'child'}),
    orphan: block('orphan', 'motion_movesteps', {parent: 'holder'}),
    shadowRoot: block('shadowRoot', 'text', {shadow: true, fields: {TEXT: field('TEXT', 'x')}})
};
const comments = {a: note('a-note', 'a', 'attached */ hostile \ufdd0'), loose: note('loose', null, 'not emitted'),
    rep: note('rep-note', 'rep', 'reporter note')};
for (const style of ['js', 'blocks']) {
    const requests = Object.keys(graph).concat('absent').map(topId => ({topId, options: {style, anchors: true,
        identifiers: {v: 'preset', dup: 'MathAlias'}, reservedNames: ['p', 'preset2'], foldLists: {maxItems: 1, maxBytes: 2}}}));
    const results = equivalent(graph, comments, core, context, requests);
    assert.ok(results.find(r => r.missing.length));
    assert.ok(results.find(r => r.shared.length));
    assert.equal(results.at(-1).text, '');
}
// Parameter collisions without presets still use full graph preparation.
const collision = equivalent(graph, comments, core, context, [{topId: 'a'}, {topId: 'b'}, {topId: 'list', options: {foldLists: {maxItems: 1, maxBytes: 2}}}]);
assert.equal(collision[0].identifiers.v, 'p2'); assert.equal(collision[1].identifiers.dup, 'Math2');
assert.match(collision[2].declarations[0].text, /3 items/);
// Frame-selected behavior is exactly the old only path: absolute coordinates, no wrapper or loose notes.
const frames = {f: {id: 'f', title: 'frame', blocks: ['a'], x: 10, y: 20, width: 200, height: 100}};
for (const positions of [true, false]) {
    const options = {positions, anchors: true};
    const result = equivalent(graph, comments, core, context, [{topId: 'a', options}, {topId: 'a', options}]);
    assert.deepStrictEqual(result[0], single(graph, comments, frames, core, context, {...options, only: ['a']}));
    assert.notStrictEqual(result[0].identifiers, result[1].identifiers);
    assert.notStrictEqual(result[0].segments, result[1].segments);
}
// Schema namespaces and unselected prototypes must still reserve variable identifiers.
for (const category of ['p', 'Math', 'extension_with_underscores', '\ufdd0schema']) {
    const schema = {...core, custom: {shape: 'command', category, parameters: [], inputs: {}, fields: {}}};
    equivalent(graph, comments, schema, context, [{topId: 'a'}, {topId: 'b', options: {style: 'blocks'}}]);
}
// Hat aliases/reservations and external-first/local-last procedure return types remain root-local.
const hatSchema = {...core, ext_hat: {shape: 'hat', category: 'ext', parameters: ['PARAM'], fields: {},
    inputs: {PARAM: {type: 'string', shadowOpcode: 'ccw_hat_parameter', defaultValue: 'p'}}}};
const hats = {h: block('h', 'ext_hat', {topLevel: true, inputs: {PARAM: input('PARAM', 'oval', 'oval')}, next: 'a'}),
    oval: block('oval', 'ccw_hat_parameter', {parent: 'h', shadow: true, fields: {VALUE: field('VALUE', 'p')}}),
    a: {...graph.a, parent: 'h'}, n: graph.n};
const hatResults = equivalent(hats, {}, hatSchema, context, [{topId: 'h'}, {topId: 'h', options: {reservedNames: ['p']}},
    {topId: 'h', options: {namedExtensions: true}}]);
assert.deepStrictEqual(hatResults[0].aliases, ['p']); assert.deepStrictEqual(hatResults[1].aliases, []);
const procedures = {condition: block('condition', 'control_if', {inputs: {CONDITION: input('CONDITION', 'call')}}),
    call: block('call', 'procedures_call_with_return', {parent: 'condition', mutation: {proccode: 'test'}})};
const externalBoolean = {proto: block('proto', 'procedures_prototype', {mutation: {proccode: 'test', returntype: 'boolean'}})};
const externalString = {proto: block('proto', 'procedures_prototype', {mutation: {proccode: 'test', returntype: 'string'}})};
const procedureRequests = [externalBoolean, externalString, externalBoolean, procedures].map(procedures =>
    ({topId: 'condition', options: {procedures}}));
const procedureResults = equivalent(procedures, {}, core, {}, procedureRequests);
assert.doesNotMatch(procedureResults[0].text, /Boolean\(/); assert.match(procedureResults[1].text, /Boolean\(/);
procedures.local = block('local', 'procedures_prototype', {shadow: true, mutation: {proccode: 'test', returntype: 'boolean'}});
equivalent(procedures, {}, core, {}, procedureRequests);
// Hostile marker retry and exhaustion preserve exact text/maps, including declaration values.
for (const text of ['\ufdd0\ufdd1\ufdd2', Array.from({length: 32}, (_, i) => String.fromCharCode(0xfdd0 + i)).join('')]) {
    const ctx = {stage: [{id: 'v', name: 'p', type: '', value: {nested: text}}]};
    equivalent(graph, {a: note('note', 'a', text)}, core, ctx, [{topId: 'a'}, {topId: 'a', options: {style: 'blocks'}}]);
}
// Too-deep diagnostics are per request, and do not suppress the next healthy root.
const deep = {healthy: {...graph.a, id: 'healthy'}, n: graph.n};
for (let i = 0; i < 190; i++) deep[`d${i}`] = block(`d${i}`, 'control_if', {
    ...(i ? {parent: `d${i - 1}`} : {}), inputs: {SUBSTACK: input('SUBSTACK', i < 189 ? `d${i + 1}` : null)}});
const depthResults = equivalent(deep, {}, core, context, [{topId: 'd0'}, {topId: 'healthy'}]);
assert.equal(depthResults[0].segments[0].problems.tooDeep, true);
assert.ok(depthResults[1].statements.length);
// Zero/one requests use ordinary setup, including its getter read count; no eager batch scan.
let reads = 0;
const getters = {get a() {reads++; return graph.a;}, get n() {reads++; return graph.n;}};
const expectedOne = single(getters, {}, {}, core, context, {only: ['a']});
const expectedReads = reads; reads = 0;
assert.deepStrictEqual(batch(getters, {}, core, context, [{topId: 'a'}]), [expectedOne]);
assert.equal(reads, expectedReads); reads = 0;
assert.deepStrictEqual(batch(getters, {}, core, context, []), []); assert.equal(reads, 0);
// No persistent graph/context cache: edits between calls are immediately reflected.
equivalent(graph, comments, core, context, [{topId: 'a'}, {topId: 'b'}]);
graph.n.fields.NUM.value = '123'; context.stage[0].name = 'changed';
const changed = equivalent(graph, comments, core, context, [{topId: 'a'}, {topId: 'b'}]);
assert.match(changed[0].text, /123/); assert.match(changed[0].text, /changed/);
console.log(`printer segment batch: ${checks} exact PrintResult equivalence checks passed`);

if (process.argv.includes('--bench')) {
    const blocks = {};
    const requests = [];
    // 41 independent scripts, exactly 6185 blocks; same full schema/table in each call.
    for (let r = 0; r < 41; r++) {
        const count = r < 35 ? 151 : 150;
        requests.push({topId: `r${r}_0`, options: {positions: false, namedExtensions: true}});
        for (let i = 0; i < count; i++) blocks[`r${r}_${i}`] = block(`r${r}_${i}`, 'motion_movesteps', {
            parent: i ? `r${r}_${i - 1}` : null, next: i + 1 < count ? `r${r}_${i + 1}` : null});
    }
    assert.equal(Object.keys(blocks).length, 6185);
    const independent = () => requests.map(({topId, options}) => single(blocks, {}, {}, core, {}, {...options, only: [topId]}));
    const batched = () => batch(blocks, {}, core, {}, requests);
    assert.deepStrictEqual(batched(), independent());
    const measure = fn => {const values = []; for (let i = 0; i < 9; i++) {const start = performance.now(); fn(); if (i > 1) values.push(performance.now() - start);} return values.sort((a, b) => a - b)[3];};
    console.log(JSON.stringify({blocks: 6185, roots: 41, independentMedianMs: measure(independent), batchMedianMs: measure(batched),
        pageMedianMs: measure(() => single(blocks, {}, {}, core, {}, {positions: false, namedExtensions: true})), singlehintBudgetMet: false}));
}
