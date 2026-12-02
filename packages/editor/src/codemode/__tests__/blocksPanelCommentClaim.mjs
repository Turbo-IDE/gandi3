// node src/codemode/__tests__/blocksPanelCommentClaim.mjs
// Extract the actual production listener; use real codeFiles.claim and native VM comments/events.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import ts from 'typescript';
import {build} from 'esbuild';
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const makeTestVM = require('../../../../vm/test/fixtures/make-test-vm.js');
const vm = makeTestVM();
await vm.loadProject(fs.readFileSync(path.resolve(here, '../../../../vm/test/fixtures/default.sb3')));
const target = vm.runtime.getTargetForStage();
const host = globalThis.__commentClaimTest = {vm};
const mocks = {
    '@/vm/engine': 'export const engine = globalThis.__commentClaimTest;',
    '@/i18n': 'export const t = text => text;'
};
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../../files/codeFiles.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, plugins: [{name: 'native-vm-host', setup(b) {
        b.onResolve({filter: /.*/}, a => Object.hasOwn(mocks, a.path) ? {path: a.path, namespace: 'mock'} : undefined);
        b.onLoad({filter: /.*/, namespace: 'mock'}, a => ({contents: mocks[a.path], loader: 'js'}));
    }}]});
const {claim: nativeClaim} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const production = fs.readFileSync(path.resolve(here, '../../panels/BlocksPanel.tsx'), 'utf8');
const start = production.indexOf('listener = (e: Any) => {');
const end = production.indexOf('\n            ws.addChangeListener(listener);', start);
assert.ok(start >= 0 && end > start, 'Find the production listener, not a duplicated test guard');
const listenerSource = ts.transpileModule(`let listener; ${production.slice(start, end)}\nreturn listener;`, {
    compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None}
}).outputText;
const targetInAnyScene = id => vm.runtime.scenes.getTargetInAnyScene(id) ?? vm.runtime.getTargetById(id);
const block = (id, parent = null) => ({id, opcode: 'looks_show', parent, next: null,
    topLevel: !parent, shadow: false, inputs: {}, fields: {}});
let claims, forwarded, mirrorCalls;
const makeListener = (id = target.id, capturedTarget = target) => {
    const deps = {target: capturedTarget, targetId: id, fileRef: {current: 'source'}, targetInAnyScene,
        canEditCollab: () => true, isCodeScriptHeld: () => false, noteWorkspaceEvent: () => {},
        isRestoringCodeMove: () => false, claim: (...args) => {claims.push(args); nativeClaim(...args);},
        selfEdit: {current: 0}, ws: {}, beginViewEdit: () => {}, endViewEdit: () => {},
        engine: host, toVmFrames: null, toVm: e => {forwarded.push(e); vm.blockListenerForTarget(id)(e);},
        mirrorEvent: () => {mirrorCalls++;}, touchesProcedures: () => false, workspace: {current: {}},
        notifySourcesChanged: () => {}, window: {setTimeout: () => assert.fail('Unexpected resync')}};
    return new Function(...Object.keys(deps), listenerSource)(...Object.values(deps));
};
const reset = () => {
    target.blocks._blocks = {}; target.blocks._scripts = []; target.comments = {};
    for (const [id, parent] of [['root', null], ['expr-same-old', 'root'], ['expr-same-if-old', 'root'], ['other', null]]) {
        target.blocks.createBlock(block(id, parent));
    }
    target.createComment('expr-same-old-note', 'expr-same-old', 'restored expression', null, null, 100, 80, false);
    target.createComment('expr-same-if-old-note', 'expr-same-if-old', 'restored other expression', 5, 6, 100, 80, true);
    target.createComment('loose', null, 'loose note', 1, 2, 100, 80, false);
    target.codeFiles = {files: [{id: 'source', path: '', order: 0}, {id: 'other-page', path: 'other', order: 1}],
        assign: {root: 'source', other: 'other-page', loose: 'other-page', 'expr-same-if-old-note': 'other-page'}};
    claims = []; forwarded = []; mirrorCalls = 0;
};
const event = (overrides = {}) => ({type: 'comment_create', commentId: 'expr-same-old-note', blockId: 'expr-same-old',
    text: 'restored expression', xy: {x: 12, y: 34}, width: 100, height: 80, minimized: false, ...overrides});
const run = (e, listener = makeListener()) => {
    listener(e); assert.deepEqual(forwarded, [e], 'Forward the identical event exactly once to the native VM');
    assert.equal(mirrorCalls, 1, 'Keep native peer forwarding');
};
reset();
const restoredAssign = structuredClone(target.codeFiles.assign);
run(event());
assert.equal(claims.length, 0);
assert.deepEqual(target.codeFiles.assign, restoredAssign, 'Deferred visible create must preserve successful native snapshot replay assignments');
assert.equal(target.comments['expr-same-old-note'].x, 12, 'Native 2.0 null-coordinate auto-positioning still runs');
assert.equal(target.comments['expr-same-old-note'].y, 34);
// Establish the original failure using the actual claim implementation.
reset(); nativeClaim(target.id, 'source', ['expr-same-old-note']);
assert.equal(target.codeFiles.assign['expr-same-old-note'], 'source');
assert.equal(Object.hasOwn(target.codeFiles.assign, 'expr-same-if-old-note'), false, 'Original claim prunes another attached-note assignment');
// Ignore appearance / undo / event group / XML metadata: attachment identity alone proves the echo.
reset(); run(event({text: 'different', width: 999, minimized: true, recordUndo: false, isUiEvent: true,
    group: 'not-proof', xml: '<comment blockId="wrong"/>'})); assert.equal(claims.length, 0);
// A stale target captured on mount is not evidence: snapshot the current native target.
reset(); run(event(), makeListener(target.id, {blocks: {_blocks: {}}})); assert.equal(claims.length, 0);
for (const [name, setup, overrides] of [
    ['mismatched event block', () => {}, {blockId: 'expr-same-if-old'}],
    ['new attached comment', () => {}, {commentId: 'new-note'}],
    ['new loose comment', () => {}, {commentId: 'new-loose', blockId: null}],
    ['existing loose comment', () => {}, {commentId: 'loose', blockId: null}],
    ['missing event attachment', () => {}, {blockId: undefined}],
    ['missing native block', () => {delete target.blocks._blocks['expr-same-old'];}, {}],
    ['mismatched native backlink', () => {target.blocks.getBlock('expr-same-old').comment = 'different';}, {}],
    ['missing native backlink', () => {delete target.blocks.getBlock('expr-same-old').comment;}, {}],
    ['mismatched native comment id', () => {target.comments['expr-same-old-note'].id = 'different';}, {}],
    ['mismatched native attachment', () => {target.comments['expr-same-old-note'].blockId = 'other';}, {}],
    ['inherited comment entry', () => {const note = target.comments['expr-same-old-note']; delete target.comments['expr-same-old-note'];
        Object.setPrototypeOf(target.comments, {'expr-same-old-note': note});}, {}]
]) {
    reset(); setup(); run(event(overrides)); assert.equal(claims.length, 1, `${name}: fail closed to normal claim`);
    assert.deepEqual(claims[0], [target.id, 'source', [event(overrides).commentId]]);
}
// Matching IDs elsewhere (including a dormant scene) cannot prove an attachment on this target.
reset();
const stageJson = JSON.parse(vm.toJSON()).targets.find(t => t.isStage);
const foreignId = await vm.addScene('foreign-comment-scene', {...stageJson, blocks: {}, comments: {}, variables: {}, broadcasts: {}});
const foreign = vm.runtime.scenes.getTargetInAnyScene(vm.runtime.scenes.get(foreignId).targets.find(t => t.isStage).id);
foreign.blocks.createBlock(block('expr-same-old'));
foreign.createComment('expr-same-old-note', 'expr-same-old', 'foreign', 1, 2, 100, 80, false);
delete target.comments['expr-same-old-note']; delete target.blocks.getBlock('expr-same-old').comment;
run(event()); assert.equal(claims.length, 1, 'Scene-foreign exact identity must not suppress a genuinely new local note');
assert.equal(target.comments['expr-same-old-note'].blockId, 'expr-same-old');
reset(); run(event({type: 'comment_change', newContents_: {text: 'edit'}})); assert.equal(claims.length, 0);
reset(); run(event({type: 'create', blockId: 'root', ids: ['root'], xml: {outerHTML: '<block type="looks_show" id="root" x="0" y="0"/>'}})); assert.equal(claims.length, 1, 'Script create claim unchanged');
reset(); run(event({type: 'frame_create', frameId: 'new-frame'})); assert.equal(claims.length, 1, 'Frame create claim unchanged');
console.log('PASS BlocksPanel production listener + real codeFiles.claim + native VM: exact attached echo preserves replay assign; mismatch/new/loose/foreign fail closed; forwarding/auto-position retained');
vm.quit();
delete globalThis.__commentClaimTest;
