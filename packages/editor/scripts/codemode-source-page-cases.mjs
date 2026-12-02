import assert from 'node:assert/strict';
import fs from 'node:fs';
import {performance} from 'node:perf_hooks';
import ts from 'typescript';
import {createRequire} from 'node:module';
const JSZip = createRequire(new URL('../../vm/package.json', import.meta.url))('jszip');

const read = path => fs.readFileSync(new URL(path, import.meta.url), 'utf8');
const transpile = code => ts.transpileModule(code, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const vmCode = read('../src/agent/vmProject.ts');
// Independent oracle: exact unmodified production functions, not candidate selectors.
const oracleCode = vmCode.slice(vmCode.indexOf('const pagesOf ='), vmCode.indexOf('\n/**', vmCode.indexOf('const pagesOf ='))) + '\n' +
    vmCode.slice(vmCode.indexOf('export const pageState ='), vmCode.indexOf('\n/*', vmCode.indexOf('export const pageState =')));
const oracleExports = {};
new Function('exports', transpile(oracleCode))(oracleExports);
const oracle = oracleExports.pageState;
const helperExports = {};
new Function('exports', transpile(read('../src/codemode/sourcePage.ts')))(helperExports);
const candidate = helperExports.sourcePage;
const external = Object.fromEntries([['collision', {id: 'external'}], ['e', {id: 'e'}]]);
const compare = (target, pageId) => {
    const expected = oracle(target, pageId), actual = candidate(target, pageId, external);
    const procedureBlocks = {...external, ...target.blocks._blocks};
    for (const name of ['blocks', 'comments', 'frames']) {
        assert.deepEqual(Reflect.ownKeys(actual[name]), Reflect.ownKeys(expected[name]));
        for (const key of Reflect.ownKeys(expected[name])) assert.equal(actual[name][key], expected[name][key]);
    }
    assert.deepEqual(actual.roots, expected.roots);
    assert.deepEqual(Reflect.ownKeys(actual.procedureBlocks), Reflect.ownKeys(procedureBlocks));
    for (const key of Reflect.ownKeys(procedureBlocks)) assert.equal(actual.procedureBlocks[key], procedureBlocks[key]);
};
let seed = 173;
const random = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n);
for (let trial = 0; trial < 1500; trial++) {
    const all = trial % 5 ? {} : Object.create(null);
    const target = {id: 'target', blocks: {_blocks: all}, comments: {}, frames: {_frames: {}}};
    const ids = ['collision', '0', '17', 'constructor', '__proto__', 'toString', 'hasOwnProperty', ...Array.from({length: 20}, (_, i) => `b${i}`)];
    const ref = () => random(5) ? ids[random(ids.length)] : null;
    for (const key of ids) Object.defineProperty(all, key, {enumerable: true, configurable: true, writable: true,
        value: {id: random(4) ? key : ids[random(ids.length)], topLevel: !!random(2), shadow: !random(4), next: ref(),
            inputs: {A: {block: ref(), shadow: ref()}, B: {block: ref(), shadow: ref()}}}});
    Object.defineProperty(all, 'hidden', {value: {id: 'hidden', topLevel: true}});
    all[Symbol('enumerable')] = {id: 'symbol'};
    const assign = trial % 3 ? {} : Object.create(null);
    const values = ['p', 'q', 'deleted', '', null, undefined];
    for (const id of ids) if (random(2)) Object.defineProperty(assign, id,
        {value: values[random(values.length)], enumerable: true, writable: true, configurable: true});
    for (let n = 0; n < 8; n++) {
        target.comments[`c${n}`] = {id: ref(), blockId: ref()};
        target.frames._frames[ids[n]] = {id: `mismatch${n}`, blocks: [ref(), ref(), ref()]};
    }
    if (trial % 4) target.codeFiles = {files: [{id: 'q', order: 2}, {id: 'p', order: -1}, {id: 'tie', order: -1}], assign};
    else if (trial % 8) target.codeFiles = {files: [], assign};
    for (const pageId of ['p', 'q', 'deleted', '', 'missing', 'main-target']) compare(target, pageId);
    // Calls always fresh after in-place edits/replacements and assignment changes.
    all.fresh = {id: 'fresh', topLevel: true, inputs: {}};
    if (target.codeFiles?.files.length) target.codeFiles.assign.fresh = 'q';
    compare(target, 'q');
}
for (const stored of [false, true]) {
    const inherited = {id: 'inherited', topLevel: true, inputs: {}};
    const target = {id: 'empty', blocks: {_blocks: Object.create({inherited})}, comments: {}, frames: {_frames: {}}};
    if (stored) target.codeFiles = {files: [{id: 'p', order: 0}], assign: {}};
    compare(target, stored ? 'p' : 'main-empty');
}
{
    const target = {id: 'frames', blocks: {_blocks: {root: {id: 'root', topLevel: true, inputs: {}}}}, comments: {},
        codeFiles: {files: [{id: 'p', order: 0}, {id: 'q', order: 1}], assign: {frame: 'deleted', missing: 'q', root: 'p'}},
        frames: {_frames: {frame: {id: 'different', blocks: ['root']}, member: {blocks: ['missing', 'root']}}}};
    compare(target, 'deleted'); compare(target, 'q'); compare(target, 'p');
    assert.equal(candidate(target, 'deleted', external).frames.frame, target.frames._frames.frame);
    assert.equal(candidate(target, 'q', external).frames.member, target.frames._frames.member);
    assert.deepEqual(candidate(target, 'p', external).frames, {});
}
console.log('sourcePage parity: 10500 randomized reads + no-own-properties and explicit stale-frame adversaries passed (refs/order/keys/id mismatches/cycles/shadows/legacy/prototypes/symbols/freshness)');

const corpus = process.argv[2];
if (!corpus) throw new Error('usage: node scripts/codemode-source-page-cases.mjs <corpus.sb3>');
const zip = await JSZip.loadAsync(fs.readFileSync(corpus));
const project = JSON.parse(await zip.file('project.json').async('string'));
const {deserializeBlocks} = createRequire(new URL('../../vm/package.json', import.meta.url))('./src/serialization/sb3');
const procedureExports = {};
new Function('exports', transpile(read('../src/dsl/procedureContext.ts')))(procedureExports);
const targets = project.targets.map((item, i) => ({...item, id: item.id ?? `t${i}`, isOriginal: true,
    blocks: {_blocks: deserializeBlocks(item.blocks)},
    variables: Object.fromEntries([...Object.entries(item.variables ?? {}).map(([id, value]) => [id, {name: value[0], value: value[1], type: ''}]),
        ...Object.entries(item.lists ?? {}).map(([id, value]) => [id, {name: value[0], value: value[1], type: 'list'}]),
        ...Object.entries(item.broadcasts ?? {}).map(([id, name]) => [id, {name, type: 'broadcast_msg'}])]),
    frames: {_frames: item.frames ?? {}}}));
console.log('corpus', corpus, targets.map(t => ({name: t.name, blocks: Object.keys(t.blocks._blocks).length, codeFiles: !!t.codeFiles})));
function sourceHarness(original) {
    const engine = {vm: {on() {}, runtime: {targets, getTargetForStage: () => targets[0], getStageForTarget: () => targets[0]}}};
    let sourceCode = read('../src/codemode/source.ts');
    if (original) sourceCode = sourceCode.replace("import {sourcePage} from './sourcePage';", '').replace("import {sceneMenusOf} from '@/agent/vmProject';", "import {pageState, sceneMenusOf} from '@/agent/vmProject';").replace('sourcePage(target, pageId, external)', 'pageState(target, pageId)').replace('procedureBlocks: state.procedureBlocks', 'procedureBlocks: {...external, ...(target as Any).blocks?._blocks}');
    const exports = {};
    const dependencies = {'@/settings': {onSettingsChanged() {}}, '@/vm/engine': {engine, targetById: id => targets.find(t => t.id === id)},
        '@/dsl/runtimeSchema': {runtimeSchema: () => ({})}, '@/dsl/vmPage': {originalTargets: () => targets},
        '@/agent/vmProject': {pageState: oracle, sceneMenusOf: () => undefined}, './sourcePage': {sourcePage: candidate},
        '@/dsl/procedureContext': procedureExports};
    new Function('exports', 'require', 'window', transpile(sourceCode))(exports, name => dependencies[name] ?? {}, {Blockly: {Blocks: {}}});
    return exports;
}
const baseline = sourceHarness(true), optimized = sourceHarness(false);
const tasks = targets.map(target => [target, target.codeFiles?.files?.[0]?.id ?? `main-${target.id}`]);
for (const [target, pageId] of tasks) {
    compare(target, pageId);
    assert.deepEqual(optimized.sourceOf(target.id, pageId), baseline.sourceOf(target.id, pageId));
}
const median = values => values.sort((a,b) => a-b)[values.length >> 1];
function benchPair(target, pageId, mode) {
    for (let i = 0; i < 10; i++) {baseline.sourceOf(target.id, pageId); optimized.sourceOf(target.id, pageId);}
    const samples = [[], []];
    for (let i = 0; i < 35; i++) for (const index of i % 2 ? [1, 0] : [0, 1]) {
        const api = index ? optimized : baseline;
        if (mode === 'procedure-invalidated') api.invalidateSourceContext('procedures');
        const start = performance.now();
        api.sourceOf(target.id, pageId);
        if (mode === 'two-source-calls') api.sourceOf(target.id, pageId);
        samples[index].push(performance.now() - start);
    }
    return {mode, baselineMs: median(samples[0]), candidateMs: median(samples[1])};
}
const largest = tasks.sort((a,b) => Object.keys(b[0].blocks._blocks).length-Object.keys(a[0].blocks._blocks).length);
for (const [target, pageId] of largest.slice(0, 6)) console.log(JSON.stringify({name: target.name,
    blocks: Object.keys(target.blocks._blocks).length, ...benchPair(target, pageId, 'warm-full-source')}));
for (const mode of ['two-source-calls', 'procedure-invalidated']) console.log(JSON.stringify({name: largest[0][0].name,
    ...benchPair(largest[0][0], largest[0][1], mode)}));
console.log('Full sourceOf corpus parity passed. Actual VM block deserializer, procedureContext and sourceOf executed; only schema/settings/engine/scene-menu dependencies mocked identically.');
