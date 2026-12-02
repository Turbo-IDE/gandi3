import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
const load = (path, dependencies = {}) => {
    const code = ts.transpileModule(fs.readFileSync(new URL(path, import.meta.url), 'utf8'), {
        compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
    const exports = {};
    new Function('exports', 'require', 'window', code)(exports, name => {
        assert.ok(name in dependencies, `unexpected import ${name}`); return dependencies[name];
    }, {Blockly: {Blocks: {}}});
    return exports;
};
const {RefreshTargets, mergeRefreshHint} = load('../src/codemode/refreshTargets.ts');
const block = (id, parent = null, opcode = 'motion_movesteps') => ({id, parent, opcode, topLevel: !parent, shadow: false, inputs: {}});
const a = block('a'), b = block('b'), child = block('child', 'a');
const target = {id: 't', blocks: {_blocks: {a, b, child}}, codeFiles: {files: [{id: 'p', order: 0}, {id: 'q', order: 1}], assign: {a: 'p', b: 'q'}}};
const route = new RefreshTargets(); route.remember(target);
assert.deepEqual([...route.route(target, ['update', {child: {fields: {}}}]).pages.get('p')], ['a']);
child.parent = 'b';
const moved = route.route(target, ['update', {child: {parent: 'b'}, a: {next: null}, b: {next: 'child'}}]);
assert.deepEqual([...moved.pages.get('p')], ['a']); assert.deepEqual([...moved.pages.get('q')], ['b']);
delete target.blocks._blocks.child;
assert.deepEqual([...route.route(target, ['delete', 'child']).pages.get('q')], ['b']);
assert.equal(route.route(target, ['remote', {changed: [], removed: [], frames: true}]).pages, null);
assert.equal(route.route(target, ['remote', {changed: [], removed: []}]).pages, null);
assert.equal(route.route(target, ['mystery', {}]).pages, null);
target.blocks._blocks.proto = block('proto', null, 'procedures_prototype');
assert.equal(route.route(target, ['add', [target.blocks._blocks.proto]]).procedures, true);
assert.equal(mergeRefreshHint({roots: new Set(['a'])}, {}).roots, undefined);
assert.deepEqual([...mergeRefreshHint({roots: new Set(['a'])}, {roots: new Set(['b'])}).roots], ['a', 'b']);
// Linear ownership indexing tolerates long next/parent chains without recursion.
const long = {id: 'long', blocks: {_blocks: {} }};
for (let i = 0; i < 12000; i++) long.blocks._blocks[String(i)] = block(String(i), i ? String(i - 1) : null);
route.remember(long);
assert.deepEqual([...route.route(long, ['update', {'11999': {fields: {}}}]).pages.get('main-long')], ['0']);

const handlers = new Map();
const on = (name, fn) => {const list = handlers.get(name) ?? []; list.push(fn); handlers.set(name, list);};
const emit = name => {for (const fn of handlers.get(name) ?? []) fn();};
const stage = {variables: {v: {name: 'value', type: '', value: 1}}};
const vm = {on, runtime: {on, getStageForTarget: () => stage, targets: [target]}};
let procedureReads = 0;
const source = load('../src/codemode/source.ts', {
    '@/settings': {onSettingsChanged: () => {}}, '@/vm/engine': {engine: {vm}, targetById: () => target},
    '@/agent/foldedLists': {DEFAULT_FOLD_LIMITS: {}}, '@/dsl/runtimeSchema': {runtimeSchema: () => ({})},
    '@/dsl/segments': {CODE_MODE_PRINT: {}}, '@/dsl/vmPage': {originalTargets: () => [target]},
    '@/agent/vmProject': {sceneMenusOf: () => undefined},
    './sourcePage': load('../src/codemode/sourcePage.ts'),
    '@/dsl/procedureContext': {procedureContext: () => {procedureReads++; return {};}}
});
target.variables = {};
const first = source.sourceOf('t', 'p'); stage.variables.v.value = 9;
const second = source.sourceOf('t', 'p');
assert.equal(second.context.stage[0].value, 9); assert.equal(second.compile.variables, first.compile.variables);
assert.equal(procedureReads, 1);
stage.variables.v.name = 'renamed';
assert.ok(source.sourceOf('t', 'p').compile.variables.stage.renamed);
target.blocks._blocks.local = block('local');
assert.ok(source.sourceOf('t', 'p').compile.procedureBlocks.local);
emit('TARGET_BLOCKS_CHANGED'); source.sourceOf('t', 'p'); assert.equal(procedureReads, 2);
emit('BLOCKSINFO_UPDATE'); source.sourceOf('t', 'p'); assert.equal(procedureReads, 3);
// Watch uses a <=16 ms first-event deadline and keeps remote merges microtask-fast.
const watchCode = fs.readFileSync(new URL('../src/codemode/watch.ts', import.meta.url), 'utf8');
assert.match(watchCode, /const WAIT_MS = 16;/);
assert.match(watchCode, /queueMicrotask\(/);
assert.match(watchCode, /isRestoringCodeMoveSource\(doc.targetId, doc.pageId\)/);
console.log('codemode refresh routing/context cases passed');
