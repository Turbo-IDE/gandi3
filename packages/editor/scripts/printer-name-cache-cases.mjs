// Actual-source old/new oracle. No browser, build artifacts, persistent memo or timing threshold.
// Usage: node scripts/printer-name-cache-cases.mjs [approved-corpus.sb3]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const src = fileURLToPath(new URL('../src/', import.meta.url));
const printerFile = path.join(src, 'dsl/printer.ts');
const candidateSource = fs.readFileSync(printerFile, 'utf8');
// Undo ONLY this candidate, retaining unrelated current printer edits in both arms.
const memo = /    \/\/ Cache only primitive strings for this print; untyped callers retain the\n[\s\S]*?    };\n(?=    \/\/ 查表安全)/;
assert.ok(memo.test(candidateSource), 'Expected request-local name memo');
const originalSource = candidateSource.replace(memo, '')
    .replaceAll('validateName', 'validName')
    .replace('names: string[], validator = validName', 'names: string[]')
    .replace('names: string[], validator = validName', 'names: string[]')
    .replace('validator(name)', 'validName(name)')
    .replace('names, validator)', 'names)')
    .replaceAll(', validName)', ')');
assert.ok(!originalSource.includes('validator'));
function arm(source) {
    const cache = new Map();
    function load(file) {
        if (cache.has(file)) return cache.get(file);
        if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file, 'utf8'));
        const exports = {}; cache.set(file, exports);
        const code = ts.transpileModule(file === printerFile ? source : fs.readFileSync(file, 'utf8'), {
            compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true}
        }).outputText;
        new Function('exports', 'require', code)(exports, name => name.startsWith('.') ?
            load(path.resolve(path.dirname(file), name + (path.extname(name) ? '' : '.ts'))) : require(name));
        return exports;
    }
    return {printer: load(printerFile), segment: load(path.join(src, 'dsl/segmentPrint.ts')),
        batch: load(path.join(src, 'dsl/segmentBatch.ts')), load};
}
const old = arm(originalSource), candidate = arm(candidateSource);
const core = old.load(path.join(src, 'dsl/core-schema.json'));
assert.equal(Object.keys(core).length, 247, 'Use full bundled core schema');
const vmRequire = createRequire(new URL('../../vm/package.json', import.meta.url));
const casesOnly = process.argv.includes('--cases-only');
const corpus = process.argv.slice(2).find(arg => !arg.startsWith('--'));
if (!corpus) throw new Error('usage: node scripts/printer-name-cache-cases.mjs <corpus.sb3> [--cases-only]');
const zip = await vmRequire('jszip').loadAsync(fs.readFileSync(corpus));
const project = JSON.parse(await zip.file('project.json').async('string'));
const {deserializeBlocks} = vmRequire('./src/serialization/sb3');
const targets = project.targets.map((item, i) => ({...item, id: item.id ?? `t${i}`, isOriginal: true,
    blocks: {_blocks: deserializeBlocks(item.blocks)}, frames: {_frames: item.frames ?? {}},
    variables: Object.fromEntries([...Object.entries(item.variables ?? {}).map(([id, v]) => [id, {name: v[0], value: v[1], type: ''}]),
        ...Object.entries(item.lists ?? {}).map(([id, v]) => [id, {name: v[0], value: v[1], type: 'list'}]),
        ...Object.entries(item.broadcasts ?? {}).map(([id, name]) => [id, {name, type: 'broadcast_msg'}])])}));
const target = targets.find(t => t.name === 'DATA' && Object.keys(t.blocks._blocks).length === 6185);
assert.ok(target, 'Expected approved DATA/6185 corpus');
const external = old.load(path.join(src, 'dsl/procedureContext.ts')).procedureContext({blocks: {_blocks: {}}}, targets.filter(t => t !== target));
const state = old.load(path.join(src, 'codemode/sourcePage.ts')).sourcePage(target, target.codeFiles?.files?.[0]?.id ?? `main-${target.id}`, external);
const declared = owner => Object.entries(owner.variables).map(([id, value]) => ({id, ...value}));
const page = {blocks: state.blocks, comments: state.comments, frames: state.frames, schema: core,
    context: {stage: declared(targets.find(t => t.isStage)), sprite: declared(target)}};
const roots = old.load(path.join(src, 'dsl/blocks.ts')).scriptRoots(page.blocks);
assert.equal(roots.length, 41); assert.equal(Object.keys(page.blocks).length, 6185);
const options = {...old.segment.CODE_MODE_PRINT,
    foldLists: old.load(path.join(src, 'agent/foldedLists.ts')).DEFAULT_FOLD_LIMITS, procedures: state.procedureBlocks};
const ranges = (a, p, o) => a.printer.printDslWithRanges(p.blocks, p.comments ?? {}, p.frames ?? {}, p.schema ?? core, p.context ?? {}, o);
const run = a => {
    const start = performance.now();
    const result = ranges(a, page, options);
    const rangesMs = performance.now() - start;
    const pageStart = performance.now();
    const printed = a.segment.printPage(page, options);
    const pageMs = performance.now() - pageStart;
    const fingerprintStart = performance.now();
    const fingerprints = a.batch.fingerprintSegmentsOf(page, printed, roots.map(topId => ({topId})), options);
    return {result, printed, fingerprints, ms: {ranges: rangesMs, page: pageMs,
        fullFingerprints: performance.now() - fingerprintStart, total: performance.now() - start}};
};
// One cold invocation pair, before any print oracle/warmup; module transpilation excluded.
const coldOld = casesOnly ? null : run(old), coldCandidate = casesOnly ? null : run(candidate);
const exact = (actual, expected) => {assert.deepStrictEqual(actual, expected); assert.deepStrictEqual(Reflect.ownKeys(actual), Reflect.ownKeys(expected));};
if (!casesOnly) {
    for (const key of ['result', 'printed', 'fingerprints']) exact(coldCandidate[key], coldOld[key]);
    assert.equal(coldCandidate.result.statements.length, 784);
}
const warm = {old: [], candidate: []};
for (let i = 0; !casesOnly && i < 10; i++) for (const [name, a] of i % 2 ? [['candidate', candidate], ['old', old]] : [['old', old], ['candidate', candidate]]) warm[name].push(run(a).ms);
let checks = 3;
const compare = (p, o = {}) => {
    exact(ranges(candidate, p, o), ranges(old, p, o));
    const before = old.segment.printPage(p, o), after = candidate.segment.printPage(p, o); exact(after, before);
    const ids = old.load(path.join(src, 'dsl/blocks.ts')).scriptRoots(p.blocks);
    const requests = ids.concat(ids[0] ?? 'absent', 'absent').map(topId => ({topId}));
    exact(candidate.batch.fingerprintSegmentsOf(p, after, requests, o), old.batch.fingerprintSegmentsOf(p, before, requests, o));
    const selected = requests.map(({topId}) => ({topId, options: {...o, identifiers: after.identifiers, reservedNames: ['重复', 'Math']}}));
    exact(candidate.printer.printDslSegmentsWithRanges(p.blocks, p.comments ?? {}, p.schema ?? core, p.context ?? {}, selected),
        old.printer.printDslSegmentsWithRanges(p.blocks, p.comments ?? {}, p.schema ?? core, p.context ?? {}, selected));
    checks += 4;
};
const block = (id, opcode, extra = {}) => ({id, opcode, shadow: false, inputs: {}, fields: {}, ...extra});
const names = ['ok', 'bad name', '中文', 'const', 'await', 'Math', '_', 'arg', 'arg12', 'ok', '中文', '__proto__', 'constructor', '$valid', ''];
const custom = {blocks: Object.create(null), context: {sprite: []}, schema: core};
for (let i = 0; i < names.length; i++) {
    const id = i === names.length - 1 ? '__proto__' : i === names.length - 2 ? 'constructor' : `variable-${i}`;
    custom.context.sprite.push({id, name: names[i], type: '', value: i});
    custom.blocks[`root${i}`] = block(`root${i}`, 'data_setvariableto', {topLevel: true, fields: {VARIABLE: {name: 'VARIABLE', value: names[i], id}}});
}
custom.blocks.definition = block('definition', 'procedures_definition', {topLevel: true,
    inputs: {custom_block: {name: 'custom_block', block: 'proto', shadow: 'proto'}}});
custom.blocks.proto = block('proto', 'procedures_prototype', {parent: 'definition', shadow: true,
    mutation: {argumentnames: JSON.stringify(names), argumentids: JSON.stringify(names.map((_, i) => `a${i}`)), proccode: names.map(() => '%s').join(' ')}});
for (const style of ['js', 'blocks']) compare(custom, {style, anchors: true, reservedNames: ['ok', '中文'], identifiers: {'variable-0': 'preset', 'variable-1': 'preset2'}});
compare(custom); custom.context.sprite[0].name = 'changed'; compare(custom);
// Untyped primitive/boxed/stateful coercion and accessor traces, independently recreated per arm.
const observe = (a, valueFactory) => {
    const trace = []; const name = valueFactory(trace);
    const variable = {id: 'v', type: '', value: 1, get name() {trace.push('get name'); return name;}};
    const b = {root: block('root', 'data_setvariableto', {fields: {VARIABLE: {name: 'VARIABLE', id: 'v', value: 'ignored'}}})};
    try {return {result: ranges(a, {blocks: b, context: {sprite: [variable]}}, {}), trace};}
    catch (error) {return {error: {name: error.name, message: error.message}, trace};}
};
for (const factory of [() => 42, () => null, () => undefined, () => true, () => 1n, () => Symbol('x'),
    () => new String('中文'), trace => ({toString() {trace.push('coerce'); return trace.filter(x => x === 'coerce').length % 2 ? 'ok' : 'const';}})]) {
    exact(observe(candidate, factory), observe(old, factory)); checks++;
}
const getterTrace = a => {
    const trace = [], blocks = {get root() {trace.push('root'); return custom.blocks.root0;},
        get proto() {trace.push('proto'); return custom.blocks.proto;}};
    const result = a.printer.printDslSegmentsWithRanges(blocks, {}, core, custom.context, [{topId: 'root0'}, {topId: 'root0'}]);
    return {result, trace};
};
exact(getterTrace(candidate), getterTrace(old)); checks++;
if (casesOnly) {
    compare(page, options);
    console.log(`name cache untimed oracle: ${checks} exact comparison groups passed`);
    process.exit(0);
}
const median = values => {const sorted = [...values].sort((a, b) => a - b); return (sorted[4] + sorted[5]) / 2;};
const medians = Object.fromEntries(['old', 'candidate'].map(name => [name,
    Object.fromEntries(['ranges', 'page', 'fullFingerprints', 'total'].map(phase => [phase, median(warm[name].map(row => row[phase]))]))]));
console.log(JSON.stringify({node: process.version, blocks: 6185, roots: 41, coreOpcodes: 247, exactChecks: checks,
    cold: {old: coldOld.ms, candidate: coldCandidate.ms}, warmAlternatingSamples: warm, warmMediansMs: medians,
    candidateToOldTotalRatio: medians.candidate.total / medians.old.total,
    limitations: 'One actual-source Node cold pair and ten alternating warm samples per arm, transpilation excluded. Whole real ranges/page/full-fingerprint costs, not browser latency or isolated memo savings. No threshold claim; full schema, maps, identifiers, own keys and fingerprints compared.'}, null, 2));
