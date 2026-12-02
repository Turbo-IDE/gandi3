// node src/codemode/__tests__/moveTransaction.mjs — pure memory, no VM or DOM.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
const here = path.dirname(fileURLToPath(import.meta.url));
const host = globalThis.__moveTest = {allowed: true, target: null};
const mocks = {
    '@/vm/engine': 'export const engine = undefined; export const targetById = id => globalThis.__moveTest.targets?.get(id) ?? (id === "sprite" ? globalThis.__moveTest.target : null);',
    './collaboration': 'export const canApplyCode = () => globalThis.__moveTest.allowed;',
    './source': 'export const declarationSignature = () => "declarations";'
};
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../moveTransaction.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [{name: 'memory-host', setup(b) {
        b.onResolve({filter: /.*/}, a => Object.hasOwn(mocks, a.path) ? {path: a.path, namespace: 'mock'} : undefined);
        b.onLoad({filter: /.*/, namespace: 'mock'}, a => ({contents: mocks[a.path], loader: 'js'}));
    }}]});
const {captureMove, commitMove, cancelMove, restoreMoveSource, isRestoringCodeMove, isRestoringCodeMoveSource, registerMoveBackend, planStatementMove, planExpressionMove} = await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const block = (id, parent = null, next = null) => ({id, opcode: 'looks_show', parent, next,
    topLevel: !parent, shadow: false, fields: {}, inputs: {}});
const clone = value => structuredClone(value);
let ws, dragged, doc, before, text, undo, published, failure;
const reset = () => {
    host.allowed = true;
    before = {blocks: {hat: block('hat', null, 'move'), move: block('move', 'hat', 'tail'), tail: block('tail', 'move'),
        other: block('other', null, 'old'), old: block('old', 'other')}, scripts: ['hat', 'other'],
        comments: {note: {id: 'note', blockId: 'move', text: 'keep', width: 100}}, frames: {}, assign: {hat: 'source', other: 'dest'}};
    host.target = {blocks: {_blocks: clone(before.blocks), _scripts: before.scripts.slice()}, comments: clone(before.comments),
        frames: {_frames: {}}, codeFiles: {assign: {...before.assign}}};
    ws = {documentId: 'sprite', __collabPage: 'source', viewId: 'sprite/source', options: {}, getBlockById: id => id === 'move' ? dragged : null};
    dragged = {id: 'move', workspace: ws, getParent: () => ({id: 'hat'})};
    text = 'destination'; published = 0; undo = null; failure = null;
    doc = {targetId: 'sprite', pageId: 'dest', broken: null, status: () => ({phase: 'synced'}), model: {
        isDisposed: () => false, getValue: () => text, getVersionId: () => 1}};
};
const state = () => JSON.stringify(host.target);
// Only the EXACT queued unplug coordinates may restore originally absent keys.
reset();
let restoreToken = captureMove(dragged);
host.target.blocks._blocks.move.x = 12; host.target.blocks._blocks.move.y = 34;
assert.equal(restoreMoveSource(restoreToken, dragged, {x: 12, y: 34}), true);
assert.equal(Object.hasOwn(host.target.blocks._blocks.move, 'x'), false);
assert.equal(Object.hasOwn(host.target.blocks._blocks.move, 'y'), false);
cancelMove(restoreToken);
reset(); restoreToken = captureMove(dragged);
host.target.blocks._blocks.move.x = 13; host.target.blocks._blocks.move.y = 34;
assert.equal(restoreMoveSource(restoreToken, dragged, {x: 12, y: 34}), false);
assert.equal(host.target.blocks._blocks.move.x, 13);
cancelMove(restoreToken);
reset(); restoreToken = captureMove(dragged);
host.target.blocks._blocks.move.x = 12; host.target.blocks._blocks.move.y = 34;
host.target.codeFiles.assign.other = 'remote';
assert.equal(restoreMoveSource(restoreToken, dragged, {x: 12, y: 34}), false);
assert.equal(host.target.blocks._blocks.move.x, 12);
cancelMove(restoreToken);

const insertion = {start: 0, end: 0, text: 'show();'};
const install = () => registerMoveBackend(doc, {prepare(request) {
    assert.equal(Object.isFrozen(request.expected.blocks.move), true);
    const saved = clone(host.target), oldText = text;
    const next = planStatementMove(request.expected, 'move', {parentId: 'other', pageId: 'dest'});
    const set = snapshot => {
        host.target.blocks._blocks = clone(snapshot.blocks); host.target.blocks._scripts = snapshot.scripts.slice();
        host.target.comments = clone(snapshot.comments); host.target.frames._frames = clone(snapshot.frames); host.target.codeFiles.assign = {...snapshot.assign};
    };
    return {stage() {set(next); text = request.insertion.text + text; if (failure === 'stage') throw Error('stage injected');},
        verify() {if (failure === 'verify') return 'verify injected'; return null;},
        rollback() {host.target = saved; text = oldText;}, publish() {
            published++; const newText = text;
            undo = {undo() {set(request.expected); text = oldText;}, redo() {set(next); text = newText;}};
        }};
}});
reset(); let original = state(); let token = captureMove(dragged);
assert.ok(token);
assert.equal(isRestoringCodeMove('sprite', token.sourcePageId, token.blockId), true);
assert.equal(isRestoringCodeMoveSource('sprite', token.sourcePageId), true);
assert.equal(isRestoringCodeMoveSource('other', token.sourcePageId), false);
assert.equal(commitMove(token, doc, insertion).error, 'move-atomic-backend-unavailable');
assert.equal(isRestoringCodeMoveSource('sprite', token.sourcePageId), false);
assert.equal(state(), original); assert.equal(text, 'destination');
assert.equal(commitMove(token, doc, insertion).error, 'move-token-invalid');
reset(); token = captureMove(dragged); host.target.blocks._blocks.move.parent = null;
assert.equal(commitMove(token, doc, insertion).error, 'move-source-not-restored-or-changed');
reset(); token = captureMove(dragged); host.allowed = false;
assert.equal(commitMove(token, doc, insertion).error, 'move-locked');
reset(); token = captureMove(dragged); dragged.getParent = () => null;
assert.equal(commitMove(token, doc, insertion).error, 'move-workspace-not-restored');
reset(); token = captureMove(dragged); doc.targetId = 'other';
assert.equal(commitMove(token, doc, insertion).error, 'move-atomic-backend-unavailable');
// Cross-target dispatch is permitted only through an explicitly registered backend.
reset(); token = captureMove(dragged); doc.targetId = 'other'; host.targets = new Map([['sprite', host.target], ['other', {}]]);
let crossStaged = false;
registerMoveBackend(doc, {prepare() {return {stage() {crossStaged = true;}, verify() {return null;}, rollback() {}, publish() {}};}});
assert.deepEqual(commitMove(token, doc, insertion), {ok: true}); assert.equal(crossStaged, true);
delete host.targets;
for (const point of ['stage', 'verify']) {
    reset(); original = state(); token = captureMove(dragged); install(); failure = point;
    assert.equal(commitMove(token, doc, insertion).ok, false);
    assert.equal(state(), original, `VM rollback after ${point}`); assert.equal(text, 'destination'); assert.equal(published, 0);
}
reset(); original = state(); token = captureMove(dragged); install();
assert.deepEqual(commitMove(token, doc, insertion), {ok: true});
assert.equal(published, 1); assert.equal(host.target.blocks._blocks.hat.next, null);
assert.equal(host.target.blocks._blocks.other.next, 'move'); assert.equal(host.target.blocks._blocks.tail.next, 'old');
assert.equal(host.target.blocks._blocks.old.parent, 'tail'); assert.equal(host.target.comments.note.text, 'keep');
assert.deepEqual(Object.keys(host.target.blocks._blocks).sort(), Object.keys(before.blocks).sort());
const after = state(); undo.undo(); assert.equal(state(), original); assert.equal(text, 'destination');
undo.redo(); assert.equal(state(), after); assert.equal(text, 'show();destination');
reset(); token = captureMove(dragged); cancelMove(token); assert.equal(commitMove(token, doc, insertion).error, 'move-token-invalid');
assert.throws(() => planStatementMove(before, 'move', {parentId: 'tail', pageId: 'dest'}), /own-subtree/);
const top = planStatementMove(before, 'move', {parentId: null, pageId: 'dest'});
assert.equal(top.assign.move, 'dest'); assert.equal(top.blocks.move.topLevel, true); assert.ok(top.scripts.includes('move'));
assert.equal(before.blocks.hat.next, 'move', 'Planner is pure');
reset(); install(); token = captureMove(dragged);
assert.equal(commitMove(token, doc, {start: -1, end: 0, text: 'x'}).error, 'move-insertion-invalid');
reset(); token = captureMove(dragged); let staged = false;
registerMoveBackend(doc, {prepare() {host.allowed = false; return {stage() {staged = true;}, verify() {return null;}, rollback() {}, publish() {}};}});
assert.equal(commitMove(token, doc, insertion).error, 'move-changed-during-prepare'); assert.equal(staged, false);
reset(); token = captureMove(dragged); ws.__collabPage = 'changed';
assert.equal(commitMove(token, doc, insertion).error, 'move-source-not-restored-or-changed');
const shared = clone(before); shared.blocks.old.next = 'tail';
assert.throws(() => planStatementMove(shared, 'move', {parentId: 'other', pageId: 'dest'}), /shared-or-invalid-parent/);
const socket = (name, active = null, fallback = null) => ({name, block: active, shadow: fallback});
const spec = (shape, inputs = {}) => ({shape, inputs, fields: {}});
const schema = {value: spec('reporter'), truth: spec('boolean'), literal: spec('shadow'),
    owner: spec('command', {A: {type: 'string'}, B: {type: 'number'}, FLAG: {type: 'boolean', required: false}})};
const expressionFixture = () => {
    const blocks = {src: {...block('src'), opcode: 'owner'}, dst: {...block('dst'), opcode: 'owner'},
        value: {...block('value', 'src'), opcode: 'value'},
        srcShadow: {...block('srcShadow', 'src'), opcode: 'literal', shadow: true, fields: {TEXT: {name: 'TEXT', value: 'hidden original'}}},
        dstShadow: {...block('dstShadow', 'dst'), opcode: 'literal', shadow: true},
        unrelated: {...block('unrelated'), fields: {VARIABLE: {name: 'VARIABLE', id: 'variable-identity', value: 'name'}}}};
    blocks.src.inputs.A = socket('A', 'value', 'srcShadow');
    blocks.dst.inputs.B = socket('B', 'dstShadow', 'dstShadow');
    return {blocks, comments: {note: {id: 'note', blockId: 'value', text: 'moving comment'}, loose: {id: 'loose', blockId: null, text: 'stay'}},
        frames: {frame: {id: 'frame', blocks: ['src', 'unrelated']}}, scripts: ['src', 'dst', 'unrelated'], assign: {src: 'source', dst: 'dest', unrelated: 'third'}};
};
const dest = {parentId: 'dst', input: 'B', pageId: 'dest'};
let fixture = expressionFixture(), untouched = clone(fixture);
let plan = planExpressionMove(fixture, 'value', dest, {schema});
assert.deepEqual(fixture, untouched, 'Pure full-target planning');
assert.deepEqual(plan.before, untouched);
assert.equal(plan.after.blocks.src.inputs.A.block, 'srcShadow');
assert.deepEqual(plan.after.blocks.srcShadow, fixture.blocks.srcShadow, 'Hidden fallback ID and value preserved');
assert.deepEqual(plan.after.blocks.dstShadow, fixture.blocks.dstShadow, 'Active destination fallback now hidden, same identity');
assert.equal(plan.after.blocks.dst.inputs.B.shadow, 'dstShadow');
assert.equal(plan.after.blocks.value.parent, 'dst');
assert.deepEqual(plan.after.comments, fixture.comments);
assert.deepEqual(plan.after.blocks.unrelated, fixture.blocks.unrelated);
assert.deepEqual(plan.after.assign, fixture.assign, 'Unrelated pages untouched');
// Real replacement deletes exactly its full tree and attached comments, retains fallback.
fixture = expressionFixture();
fixture.blocks.old = {...block('old', 'dst'), opcode: 'value', inputs: {X: socket('X', 'child', 'hidden')}};
fixture.blocks.child = {...block('child', 'old'), opcode: 'value'};
fixture.blocks.hidden = {...block('hidden', 'old'), opcode: 'literal', shadow: true};
fixture.blocks.dst.inputs.B.block = 'old';
fixture.comments.oldNote = {id: 'oldNote', blockId: 'old', text: 'restore on undo'};
fixture.comments.childNote = {id: 'childNote', blockId: 'hidden', text: 'hidden comment'};
plan = planExpressionMove(fixture, 'value', dest, {schema});
assert.deepEqual(plan.removedBlockIds.sort(), ['child', 'hidden', 'old']);
assert.deepEqual(plan.removedCommentIds.sort(), ['childNote', 'oldNote']);
assert.ok(!plan.after.blocks.old && !plan.after.comments.oldNote);
assert.deepEqual(plan.before, fixture, 'Undo retains displaced real tree, hidden shadows and comments');
assert.deepEqual(plan.after.blocks.dstShadow, fixture.blocks.dstShadow);
const refusal = (change, reason, opts = {schema}, target = dest) => {
    const data = expressionFixture(); change(data);
    const saved = clone(data);
    assert.throws(() => planExpressionMove(data, 'value', target, opts), reason);
    assert.deepEqual(data, saved, 'Refusal is pure');
};
refusal(data => {data.blocks.src.inputs.A.shadow = null; delete data.blocks.srcShadow;}, /not-nullable/);
fixture = expressionFixture(); fixture.blocks.src.inputs.A.shadow = null; delete fixture.blocks.srcShadow;
plan = planExpressionMove(fixture, 'value', dest, {schema: {...schema, owner: spec('command', {...schema.owner.inputs, A: {type: 'string', required: false}})}});
assert.equal(plan.after.blocks.src.inputs.A.block, null);
refusal(data => {data.blocks.dst.inputs.FLAG = socket('FLAG');}, /shape-incompatible/, {schema}, {...dest, input: 'FLAG'});
fixture = expressionFixture(); fixture.blocks.value.opcode = 'truth'; fixture.blocks.dst.inputs.FLAG = socket('FLAG');
assert.equal(planExpressionMove(fixture, 'value', {...dest, input: 'FLAG'}, {schema}).after.blocks.dst.inputs.FLAG.block, 'value');
refusal(data => {data.blocks.value.shadow = true;}, /root-invalid/);
refusal(data => {data.blocks.src.inputs.A.shadow = 'value'; delete data.blocks.srcShadow;}, /invalid-parent|shadow/);
refusal(data => {data.blocks.dst.inputs.B.block = 'missing';}, /dangling-reference/);
refusal(data => {data.blocks.dst.inputs.EXTRA = socket('EXTRA', 'value');}, /shared-or-invalid-parent/);
refusal(data => {data.blocks.value.inputs.X = socket('X', 'src'); data.blocks.src.parent = 'value'; data.blocks.src.topLevel = false;}, /cycle/);
refusal(data => {data.blocks.value.inputs.X = socket('X', 'dst'); data.blocks.dst.parent = 'value'; data.blocks.dst.topLevel = false; data.scripts = data.scripts.filter(id => id !== 'dst');}, /own-subtree/);
refusal(data => {data.blocks.value.opcode = 'unknown';}, /schema-missing/);
refusal(data => {delete data.blocks.dst.inputs.B.shadow;}, /input-data-invalid/);
refusal(data => {delete data.blocks.value.inputs;}, /block-data-invalid/);
refusal(data => {data.blocks.src.opcode = 'procedures_prototype';}, /schema-missing|binder/);
refusal(() => {}, /binder/, {schema: {...schema, owner: spec('command', {...schema.owner.inputs, A: {type: 'string', binder: true}})}});
refusal(() => {}, /same-socket/, {schema}, {parentId: 'src', input: 'A', pageId: 'source'});
// Same owner, different input must restore old fallback without clobbering it.
fixture = expressionFixture(); fixture.blocks.src.inputs.B = socket('B');
plan = planExpressionMove(fixture, 'value', {parentId: 'src', input: 'B', pageId: 'source'}, {schema});
assert.equal(plan.after.blocks.src.inputs.A.block, 'srcShadow'); assert.equal(plan.after.blocks.src.inputs.B.block, 'value');
// Replacement is an ancestor of source: deleting it would delete the source's fallback.
fixture = expressionFixture(); fixture.blocks.dst.inputs.B.block = 'src'; fixture.blocks.src.parent = 'dst'; fixture.blocks.src.topLevel = false;
fixture.scripts = fixture.scripts.filter(id => id !== 'src');
assert.throws(() => planExpressionMove(fixture, 'value', dest, {schema}), /overlapping/);
// Known root reporters are permitted and cease to be script/frame/assignment roots.
fixture = expressionFixture(); fixture.blocks.src.inputs.A.block = 'srcShadow'; fixture.blocks.value.parent = null; fixture.blocks.value.topLevel = true;
fixture.scripts.push('value'); fixture.assign.value = 'source'; fixture.frames.frame.blocks.push('value');
plan = planExpressionMove(fixture, 'value', dest, {schema});
assert.equal(plan.source.parentId, null); assert.ok(!plan.after.scripts.includes('value')); assert.ok(!('value' in plan.after.assign));
assert.ok(!plan.after.frames.frame.blocks.includes('value'));
// Actual custom return mutation overrides generic procedures schema shape.
fixture.blocks.value.opcode = 'procedures_call_with_return'; fixture.blocks.value.mutation = {returntype: 'boolean'};
fixture.blocks.dst.inputs.FLAG = socket('FLAG');
assert.equal(planExpressionMove(fixture, 'value', {...dest, input: 'FLAG'}, {schema}).after.blocks.value.mutation.returntype, 'boolean');
fixture.blocks.value.mutation.returntype = 'string';
assert.throws(() => planExpressionMove(fixture, 'value', {...dest, input: 'FLAG'}, {schema}), /shape-incompatible/);
// Dynamic typed input is schema-driven, never inferred from a name like FLAG.
fixture = expressionFixture(); fixture.blocks.dst.opcode = 'dynamic'; fixture.blocks.dst.mutation = {items: '1', argtypes: 'b'};
fixture.blocks.dst.inputs = {ARG1: socket('ARG1', 'dstShadow', 'dstShadow')};
const dynamicSchema = {...schema, dynamic: {...spec('command'), variadic: [{slots: [{name: 'ARG', kind: 'input', type: 'string', typed: true}],
    min: 1, max: 8, start: 1, types: ['s', 'b'], mutation: {count: 'items'}}]}};
assert.throws(() => planExpressionMove(fixture, 'value', {...dest, input: 'ARG1'}, {schema: dynamicSchema}), /shape-incompatible/);
fixture.blocks.value.opcode = 'truth';
assert.throws(() => planExpressionMove(fixture, 'value', {...dest, input: 'ARG1'}, {schema: dynamicSchema}), /fallback-shape-incompatible/);
fixture.blocks.dstShadow.opcode = 'truth';
assert.ok(planExpressionMove(fixture, 'value', {...dest, input: 'ARG1'}, {schema: dynamicSchema}).after);
fixture.blocks.dst.mutation.items = 'Infinity';
assert.throws(() => planExpressionMove(fixture, 'value', {...dest, input: 'ARG1'}, {schema: dynamicSchema}), /dynamic-mutation-invalid/);
fixture.blocks.dst.mutation.items = '9';
assert.throws(() => planExpressionMove(fixture, 'value', {...dest, input: 'ARG1'}, {schema: dynamicSchema}), /dynamic-shape-invalid/);
// Explicit mutation-dependent proof can refuse rather than guess.
assert.throws(() => planExpressionMove(fixture, 'value', {...dest, input: 'ARG1'}, {schema: dynamicSchema,
    resolveInput: () => 'move-procedure-signature-missing'}), /signature-missing/);
// Long expression trees use bounded iterative traversals, never recursive DFS.
fixture = expressionFixture();
let last = 'value';
for (let i = 0; i < 12000; i++) {
    const id = `deep${i}`;
    fixture.blocks[id] = {...block(id, last), opcode: 'value'};
    fixture.blocks[last].inputs.X = socket('X', id); last = id;
}
plan = planExpressionMove(fixture, 'value', dest, {schema});
assert.equal(Object.keys(plan.after.blocks).length, Object.keys(fixture.blocks).length);
assert.equal(plan.after.blocks.deep11999.parent, 'deep11998');
// Production authority uses the actual source VM and native target classes, offline.
const require = createRequire(import.meta.url);
const makeTestVM = require('../../../../vm/test/fixtures/make-test-vm.js');
const Sprite = require('../../../../vm/src/sprites/sprite.js');
const RenderedTarget = require('../../../../vm/src/sprites/rendered-target.js');
const vm = makeTestVM();
const native = new RenderedTarget(new Sprite(null, vm.runtime), vm.runtime);
native.isOriginal = true; native.id = 'sprite';
reset();
native.blocks._blocks = clone(before.blocks); native.blocks._scripts = before.scripts.slice();
native.comments = clone(before.comments); native.codeFiles = {files: [{id: 'source'}, {id: 'dest'}], assign: {...before.assign}};
host.target = native; host.vm = vm;
const productionMocks = {...mocks, '@/vm/engine': 'export const engine = {get vm() {return globalThis.__moveTest.vm;}}; export const targetById = id => globalThis.__moveTest.targets?.get(id) ?? (id === "sprite" ? globalThis.__moveTest.target : null);'};
const productionBundle = await build({entryPoints: [path.resolve(here, '../moveTransaction.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [{name: 'source-vm-host', setup(b) {
        b.onResolve({filter: /.*/}, a => Object.hasOwn(productionMocks, a.path) ? {path: a.path, namespace: 'mock'} : undefined);
        b.onLoad({filter: /.*/, namespace: 'mock'}, a => ({contents: productionMocks[a.path], loader: 'js'}));
    }}]});
const production = await import(`data:text/javascript;base64,${Buffer.from(productionBundle.outputFiles[0].contents).toString('base64')}`);
const nativeState = () => JSON.stringify({blocks: native.blocks._blocks, scripts: native.blocks._scripts,
    comments: native.comments, frames: native.frames._frames, assign: native.codeFiles.assign});
const backendSpy = change => {
    const calls = {prepare: 0, stage: 0, rollback: 0, publish: 0};
    production.registerMoveBackend(doc, {prepare() {
        calls.prepare++; change?.();
        return {stage() {calls.stage++;}, verify() {return null;}, rollback() {calls.rollback++;}, publish() {calls.publish++;}};
    }});
    return calls;
};
// loadProject uses Math.random(), not an integer counter, for this generation.
vm._projectProcessingUniqueId = 0.375;
let fractionalToken = production.captureMove(dragged);
assert.ok(fractionalToken, 'A real finite fractional project generation authorizes capture');
assert.equal(production.restoreMoveSource(fractionalToken, dragged), true);
production.cancelMove(fractionalToken);
for (const badGeneration of [undefined, NaN, Infinity, -Infinity, '0.375']) {
    vm._projectProcessingUniqueId = badGeneration;
    assert.equal(production.captureMove(dragged), null, 'Missing/nonfinite/nonnumber generations refuse');
}
vm._projectProcessingUniqueId = 0.375;
// Same VM/runtime/target identities and byte-identical graph do not authorize a new project.
let nativeToken = production.captureMove(dragged); assert.ok(nativeToken);
let calls = backendSpy(); let unchanged = nativeState();
vm._projectProcessingUniqueId++;
assert.equal(production.restoreMoveSource(nativeToken, dragged), false);
assert.equal(production.commitMove(nativeToken, doc, insertion).error, 'move-source-not-restored-or-changed');
assert.equal(nativeState(), unchanged); assert.deepEqual(calls, {prepare: 0, stage: 0, rollback: 0, publish: 0});
nativeToken = production.captureMove(dragged); assert.ok(nativeToken);
native.blocks._blocks.move.x = 12; native.blocks._blocks.move.y = 34; unchanged = nativeState();
vm._projectProcessingUniqueId++;
assert.equal(production.restoreMoveSource(nativeToken, dragged, {x: 12, y: 34}), false);
assert.equal(nativeState(), unchanged, 'Stale restore never removes fabricated coordinates in the new project');
production.cancelMove(nativeToken); delete native.blocks._blocks.move.x; delete native.blocks._blocks.move.y;
for (const change of [() => {vm._projectProcessingUniqueId++;}, () => {host.vm = {runtime: vm.runtime, _projectProcessingUniqueId: vm._projectProcessingUniqueId};},
    () => {vm.runtime = {};}, () => {host.target = {...native};}, () => {ws.documentId = 'changed';},
    () => {ws.__collabPage = 'changed';}, () => {native.isOriginal = false;}]) {
    const runtime = vm.runtime;
    nativeToken = production.captureMove(dragged); assert.ok(nativeToken);
    unchanged = nativeState(); calls = backendSpy(change);
    assert.equal(production.commitMove(nativeToken, doc, insertion).error, 'move-changed-during-prepare');
    assert.equal(nativeState(), unchanged); assert.equal(calls.stage, 0); assert.equal(calls.publish, 0);
    host.vm = vm; vm.runtime = runtime; host.target = native; native.isOriginal = true;
    ws.documentId = 'sprite'; ws.__collabPage = 'source';
}
// Destination replacement/context invalidation during prepare must also precede stage.
const destinationTarget = new RenderedTarget(new Sprite(null, vm.runtime), vm.runtime);
destinationTarget.isOriginal = true; destinationTarget.id = 'destination';
doc.targetId = 'destination'; host.targets = new Map([['sprite', native], ['destination', destinationTarget]]);
for (const change of [() => host.targets.set('destination', {...destinationTarget}), () => {destinationTarget.runtime = {};},
    () => {destinationTarget.isOriginal = false;}, () => {doc.targetId = 'sprite';}, () => host.targets.delete('destination')]) {
    nativeToken = production.captureMove(dragged); assert.ok(nativeToken); unchanged = nativeState(); calls = backendSpy(change);
    assert.equal(production.commitMove(nativeToken, doc, insertion).error, 'move-changed-during-prepare');
    assert.equal(nativeState(), unchanged); assert.equal(calls.stage, 0); assert.equal(calls.publish, 0);
    host.targets.set('destination', destinationTarget); destinationTarget.runtime = vm.runtime; destinationTarget.isOriginal = true; doc.targetId = 'destination';
}
// Explicit offline absence remains compatible; a present production engine cannot skip evidence.
for (const change of [() => {host.vm = null;}, () => {host.vm = {runtime: vm.runtime};},
    () => {native.runtime = null;}, () => {native.isOriginal = false;}]) {
    change(); assert.equal(production.captureMove(dragged), null);
    host.vm = vm; native.runtime = vm.runtime; native.isOriginal = true;
}
// Fresh production evidence still permits trusted synchronous backend dispatch.
nativeToken = production.captureMove(dragged); calls = backendSpy();
assert.deepEqual(production.commitMove(nativeToken, doc, insertion), {ok: true}); assert.equal(calls.stage, 1); assert.equal(calls.publish, 1);
vm.runtime.dispose();
console.log('moveTransaction: source VM generation/context/identity refusal guards + existing transaction tests + pure expression shadows, nullable proofs, shapes, custom returns, dynamic slots, replacement undo, identities and corrupt graph refusals passed');
