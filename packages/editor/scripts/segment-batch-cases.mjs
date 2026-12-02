import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';

// Load real source modules, not browser/build artifacts; compiler is test-only.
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
const {compileDsl} = load(path.join(root, 'compiler.ts'));
const {printPage, fingerprintSegmentOf, hashSegment, prepareSegmentComments} = load(path.join(root, 'segmentPrint.ts'));
const printer = load(path.join(root, 'printer.ts'));
const realBatch = printer.printDslSegmentsWithRanges;
let calls = [];
printer.printDslSegmentsWithRanges = (...args) => {calls.push(args[4]); return realBatch(...args);};
const {fingerprintSegmentsOf} = load(path.join(root, 'segmentBatch.ts'));
const core = load(path.join(root, 'core-schema.json'));
let checks = 0;
const equivalent = (page, printed, requests, options = {}) => {
    const before = JSON.stringify({page, printed, requests, options});
    const expected = requests.map(({topId, previousHash}) => ({topId,
        ...fingerprintSegmentOf(page, printed, topId, previousHash, options)}));
    calls = [];
    const actual = fingerprintSegmentsOf(page, printed, requests, options);
    assert.deepStrictEqual(actual, expected);
    const changed = requests.filter((request, i) => request.previousHash !== expected[i].hash);
    assert.equal(calls.length, changed.length ? 1 : 0);
    if (changed.length) assert.deepStrictEqual(calls[0].map(r => r.topId), changed.map(r => r.topId));
    assert.equal(JSON.stringify({page, printed, requests, options}), before, 'source/options must not mutate');
    checks += requests.length;
    return actual;
};
let serial = 0;
const compiled = compileDsl(`
    const score = sprite.variable("score", 2);
    when.flagclicked(() => { looks.say("hello"); if (score > 0) { looks.say("nested"); } looks.say("last"); });
    when.flagclicked(() => { looks.say("second"); });
    when.flagclicked(() => { looks.say("third"); });
`, {idFactory: () => `test-${++serial}`});
assert.deepStrictEqual(compiled.diagnostics, []);
assert.equal(compiled.roots.length, 3);
const roots = compiled.roots;
const first = roots[0];
const note = (id, blockId, text) => ({id, blockId, text, x: 2, y: 3, width: 120, height: 90, minimized: false});
const page = {blocks: compiled.blocks, comments: {...compiled.comments,
    attached: note('note-a', first, 'first line\nsecond line */ \ufdd0'), loose: note('loose', null, 'loose note')},
    frames: {frame: {id: 'frame', title: 'Test', blocks: [first, roots[2]], x: 10, y: 20, width: 500, height: 300}},
    context: {sprite: compiled.createdVariables}};
for (const style of ['js', 'blocks']) for (const positions of [false, true]) {
    const options = {style, positions, anchors: true, namedExtensions: true};
    const printed = printPage(page, options);
    const requests = [first, roots[1], first, 'absent', roots[2]].map(topId => ({topId}));
    const output = equivalent(page, printed, requests, options);
    assert.ok(output[0].script.text.includes('\n    '), 'framed multiline output');
    assert.ok(output[0].script.map.length > 2, 'actual compiled statement mappings');
    assert.notStrictEqual(output[0].script.identifiers, output[2].script.identifiers);
    assert.notStrictEqual(output[0].script.map, output[2].script.map);
    equivalent(page, printed, requests.toReversed(), {...options, commentIndex: prepareSegmentComments(page.comments)});
    equivalent(page, printed, output.map(({topId, hash}) => ({topId, previousHash: hash})), options);
    equivalent(page, printed, [{topId: first, previousHash: output[0].hash}, {topId: roots[1]},
        {topId: first}, {topId: 'absent', previousHash: 'stale'}], options);
    equivalent(page, printed, [], options);
    equivalent(page, printed, [{topId: first}], options);
}
// Fresh hashes after in-place VM edits; root positions still do not enter hashes.
const printed = printPage(page, {positions: false});
const baseline = roots.map(topId => ({topId, previousHash: hashSegment(page.blocks, topId, page.comments)}));
page.blocks[first].x += 100;
assert.ok(equivalent(page, printed, baseline).every(r => r.script === null));
page.comments.attached.text += '\nchanged';
assert.ok(equivalent(page, printed, baseline, {commentIndex: prepareSegmentComments(page.comments)})[0].script);
const say = Object.values(page.blocks).find(b => b.opcode === 'looks_say');
const literal = page.blocks[say.inputs.MESSAGE.block];
literal.fields.TEXT.value = 'mutated';
assert.match(equivalent(page, printed, baseline)[0].script.text, /mutated/);
// Missing/stale/non-root selections and diagnostics retain singular behavior.
const child = page.blocks[first].next;
equivalent(page, printed, [{topId: child}, {topId: 'absent'}, {topId: roots[1]}, {topId: child}]);
const oldSecond = page.blocks[roots[1]];
delete page.blocks[roots[1]];
assert.equal(equivalent(page, printed, [{topId: roots[1]}])[0].script, null);
page.blocks[roots[1]] = {...oldSecond, opcode: 'notInstalled_command'};
assert.ok(equivalent(page, printed, [{topId: roots[1]}, {topId: first}])[0].script.problems.missing.length);
// Shared graph diagnostics and duplicate output must not leak visited state across roots.
const block = (id, opcode, extra = {}) => ({id, opcode, shadow: false, inputs: {}, fields: {}, ...extra});
const input = id => ({name: 'NUM1', block: id, shadow: null});
const sharedPage = {blocks: {a: block('a', 'operator_add', {inputs: {NUM1: input('shared'), NUM2: input('shared')}}),
    b: block('b', 'operator_add', {inputs: {NUM1: input('shared')}}), shared: block('shared', 'sensing_timer', {parent: 'a'})}};
const sharedPrinted = printPage(sharedPage);
assert.ok(equivalent(sharedPage, sharedPrinted, ['a', 'b', 'a'].map(topId => ({topId})))[0].script.problems.shared.length);
// Hat aliases are allocated with each root's saved prefix, not grouped root order.
const schema = {...core, ext_hat: {shape: 'hat', category: 'ext', parameters: ['PARAM'], fields: {},
    inputs: {PARAM: {type: 'string', shadowOpcode: 'ccw_hat_parameter', defaultValue: 'p'}}}};
const hatPage = {schema, blocks: {}};
for (let i = 0; i < 3; i++) {
    hatPage.blocks[`hat${i}`] = block(`hat${i}`, 'ext_hat', {topLevel: true,
        inputs: {PARAM: {name: 'PARAM', block: `param${i}`, shadow: `param${i}`}}, next: `say${i}`});
    hatPage.blocks[`param${i}`] = block(`param${i}`, 'ccw_hat_parameter', {parent: `hat${i}`, shadow: true,
        fields: {VALUE: {name: 'VALUE', value: 'p'}}});
    hatPage.blocks[`say${i}`] = block(`say${i}`, 'looks_say', {parent: `hat${i}`});
}
const hatPrinted = printPage(hatPage);
assert.ok(hatPrinted.aliases.length);
assert.ok(hatPrinted.segments.filter(s => s.kind === 'script').some(s => s.aliasesBefore > 0));
equivalent(hatPage, hatPrinted, ['hat2', 'hat0', 'hat1', 'hat2', 'newRoot'].map(topId => ({topId})),
    {identifiers: {ignored: 'override'}, reservedNames: ['ignored']});
// Newly introduced roots reserve the whole old alias prefix, just like singular.
hatPage.blocks.newRoot = {...hatPage.blocks.hat0, id: 'newRoot', next: null,
    inputs: {PARAM: {name: 'PARAM', block: 'newParam', shadow: 'newParam'}}};
hatPage.blocks.newParam = {...hatPage.blocks.param0, id: 'newParam', parent: 'newRoot'};
equivalent(hatPage, hatPrinted, ['newRoot', 'hat2', 'newRoot'].map(topId => ({topId})));
// No cross-call context or frame cache; hash deliberately omits these, so force-print.
page.context.sprite[0].name = 'renamed';
page.frames.frame.blocks = [roots[2]];
equivalent(page, printed, [{topId: first}, {topId: roots[2]}, {topId: first}]);
// All-matching batches never enter the printer (including optional context/schema).
const matching = roots.map(topId => ({topId, previousHash: hashSegment(page.blocks, topId, page.comments)}));
equivalent(page, printed, matching);
console.log(`segment fingerprint batch: ${checks} exact singular equivalence checks passed`);
