// 单个纯映射/导航合约测试：不启动浏览器、VM、Monaco worker 或探针录制。
// node src/codemode/__tests__/debugMapping.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const targets = new Map();
const notices = [];
globalThis.__codeDebugTest = {targets, notices};
globalThis.getComputedStyle = () => ({visibility: 'visible'});
const mocks = {
    '@/vm/engine': 'export const engine = {vm: {runtime: {getTargetById: id => globalThis.__codeDebugTest.targets.get(id)}}}; export const targetById = id => globalThis.__codeDebugTest.targets.get(id);',
    '@/i18n': 'export const t = text => text;',
    '@/ui/toast': 'export const toast = {info: text => globalThis.__codeDebugTest.notices.push(text)};'
};
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../navigation.ts')], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'mapping-only', setup(builder) {
        builder.onResolve({filter: /.*/}, args => Object.hasOwn(mocks, args.path) ? {path: args.path, namespace: 'mock'} : undefined);
        builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: mocks[args.path], loader: 'js'}));
    }}]});
const api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const {syncedCodeLocations, breakpointAtLine, registerCodeNavigation, requestCodeNavigation, codePageOfBlock,
    originalCodeTargetId, hasVisibleCodeNavigation} = api;
let text = 'header\n    say(random(1, 2));\n    move(10);\n';
const offsetAt = ({lineNumber, column}) => text.split('\n').slice(0, lineNumber - 1).reduce((n, line) => n + line.length + 1, 0) + column - 1;
const positionAt = offset => {
    const before = text.slice(0, offset).split('\n');
    return {lineNumber: before.length, column: before.at(-1).length + 1};
};
const model = {isDisposed: () => false, getOffsetAt: offsetAt, getPositionAt: positionAt,
    getValueInRange: range => text.slice(offsetAt({lineNumber: range.startLineNumber, column: range.startColumn}),
        offsetAt({lineNumber: range.endLineNumber, column: range.endColumn}))};
const segment = {key: 'script:say', kind: 'script', topId: 'say', state: 'synced', text: 'say(random(1, 2));\n    move(10);',
    range: {startLineNumber: 2, startColumn: 5, endLineNumber: 3, endColumn: 14},
    map: [{id: 'say', start: 0, end: 18, kind: 'statement'}, {id: 'random', start: 4, end: 16, kind: 'expression'},
        {id: 'move', start: 23, end: 32, kind: 'statement'}, {id: 'bad', start: 0, end: 200, kind: 'statement'}]};
// 精确范围长度按原始文本，包括非 1 的段起始列。
segment.text = model.getValueInRange(segment.range);
segment.map[0].end = segment.text.indexOf('\n');
segment.map[2].start = segment.text.indexOf('move');
segment.map[2].end = segment.text.length;
let refreshes = 0;
const doc = {targetId: 'sprite', pageId: 'p1', model, segments: [segment], stale: false, broken: null,
    stateOf: s => s.state, rangeOf: s => s.range, refresh: () => {refreshes++;}};
let map = syncedCodeLocations(doc);
assert.deepEqual(map.get('say').range, {startLineNumber: 2, startColumn: 5, endLineNumber: 2, endColumn: 23});
assert.deepEqual(map.get('move').range, {startLineNumber: 3, startColumn: 5, endLineNumber: 3, endColumn: 14});
assert.equal(map.has('bad'), false);
assert.equal(breakpointAtLine(map, 2), 'say');
assert.equal(breakpointAtLine(map, 3), 'move');
assert.equal(breakpointAtLine(map, 1), null);
map.set('another', {blockId: 'another', kind: 'statement', range: map.get('say').range});
assert.equal(breakpointAtLine(map, 2), null);
for (const state of ['dirty', 'error', 'conflict', 'readonly']) {
    segment.state = state;
    assert.equal(syncedCodeLocations(doc).size, 0, `reject ${state} old map`);
}
segment.state = 'synced';
doc.stale = true;
assert.equal(syncedCodeLocations(doc).size, 0);
doc.stale = false;
segment.map.push({id: 'say', start: 1, end: 5, kind: 'statement'});
assert.equal(syncedCodeLocations(doc).has('say'), false, 'ambiguous id must not pick either occurrence');
segment.map.pop();
text = 'new\n' + text;
segment.range = {...segment.range, startLineNumber: 3, endLineNumber: 4};
assert.equal(syncedCodeLocations(doc).get('say').range.startLineNumber, 3, 'tracked segment position, not original page offset');
const target = {id: 'sprite', isOriginal: true, blocks: {_blocks: {say: {id: 'say'}, move: {id: 'move', parent: 'say'},
    loopA: {id: 'loopA', parent: 'loopB'}, loopB: {id: 'loopB', parent: 'loopA'}}},
    codeFiles: {files: [{id: 'p1', order: 0}, {id: 'p2', order: 1}], assign: {say: 'p1'}}};
target.sprite = {clones: [target]};
targets.set('sprite', target);
targets.set('clone', {id: 'clone', isOriginal: false, sprite: target.sprite});
assert.equal(originalCodeTargetId('clone'), 'sprite');
assert.equal(originalCodeTargetId('missing'), null);
assert.equal(codePageOfBlock('sprite', 'move'), 'p1');
assert.equal(codePageOfBlock('sprite', 'loopA'), null);
let subscriptions = 0;
const makeEditor = (ownModel, focused = false) => {
    const handlers = {};
    return {handlers, selections: [], focused, getModel: () => ownModel,
        getDomNode: () => ({isConnected: true, closest: () => null, getBoundingClientRect: () => ({width: 200, height: 200})}),
        hasWidgetFocus() { return this.focused; }, focus() {}, setSelection(range) { this.selections.push(range); },
        revealRangeInCenterIfOutsideViewport() {},
        onDidFocusEditorWidget(fn) {subscriptions++; handlers.focus = fn; return {dispose() {subscriptions--;}};},
        onMouseDown(fn) {subscriptions++; handlers.mouse = fn; return {dispose() {subscriptions--;}};}};
};
const first = makeEditor(model, true);
const second = makeEditor(model);
const hidden = makeEditor(model, true);
const otherDoc = {...doc, pageId: 'p2'};
const other = makeEditor(model, true);
let secondVisible = true;
const disposes = [registerCodeNavigation(first, doc, () => true), registerCodeNavigation(second, doc, () => secondVisible),
    registerCodeNavigation(hidden, doc, () => false), registerCodeNavigation(other, otherDoc, () => true)];
assert.equal(hasVisibleCodeNavigation('sprite', 'p1'), true);
assert.equal(requestCodeNavigation({targetId: 'sprite', blockId: 'move', pageId: 'p2'}).kind, 'exact', 'actual page beats stale requested page');
assert.equal(first.selections.length, 1);
assert.equal(second.selections.length + hidden.selections.length + other.selections.length, 0, 'only one matching visible editor jumps');
first.focused = false;
second.handlers.mouse();
requestCodeNavigation({targetId: 'sprite', blockId: 'say'});
assert.equal(second.selections.length, 1, 'most recently used matching visible editor wins');
segment.state = 'dirty';
const fallback = requestCodeNavigation({targetId: 'sprite', blockId: 'say'});
assert.equal(fallback.kind, 'fallback');
assert.equal(fallback.reason, 'unapplied');
assert.equal(second.selections.length, 1, 'fallback must not select the old map');
assert.equal(notices.length, 1);
segment.state = 'synced';
secondVisible = false;
requestCodeNavigation({targetId: 'sprite', blockId: 'say'});
assert.equal(first.selections.length, 2);
assert.equal(requestCodeNavigation({targetId: 'missing', blockId: 'say'}).kind, 'unavailable');
assert.ok(refreshes >= 4);
for (const dispose of disposes) {dispose(); dispose();}
assert.equal(subscriptions, 0, 'dispose removes all editor listeners and is idempotent');
assert.equal(hasVisibleCodeNavigation('sprite'), false);
console.log('code debug mapping/navigation: PASS (offsets, moved segments, dirty/error/conflict/readonly/stale rejection, invalid/ambiguous ranges, gutter, clone+page identity, one visible editor, explicit fallback, disposal)');
