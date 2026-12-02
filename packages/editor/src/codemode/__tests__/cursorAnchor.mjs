import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles} = await build({entryPoints: ['src/codemode/cursorAnchor.ts'], bundle: true, platform: 'node', format: 'esm', write: false});
const {attachCursorAnchor} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const signal = () => {
    const listeners = new Set();
    return {listen(fn) {listeners.add(fn); return {dispose: () => listeners.delete(fn)};},
        emit(value) {for (const fn of [...listeners]) fn(value);}, get size() {return listeners.size;}};
};
function fixture(hooks = true) {
    const cursor = signal(), modelChange = signal(), editorDispose = signal(), modelDispose = signal(), begin = signal(), end = signal();
    let text = '', version = 1, dead = false, active = true, model;
    const segments = [];
    const position = offset => ({lineNumber: 1, column: offset + 1});
    const offset = pos => Math.max(0, Math.min(text.length, pos.column - 1));
    model = {getValueLength: () => text.length, getVersionId: () => version, isDisposed: () => dead,
        getOffsetAt: offset, getPositionAt: position, onWillDispose: modelDispose.listen,
        getValueInRange: range => text.slice(range.startColumn - 1, range.endColumn - 1)};
    const doc = {model, segments, stateOf: s => s.state, rangeOf: s => ({startLineNumber: 1, endLineNumber: 1, startColumn: s.start + 1, endColumn: s.start + s.text.length + 1}),
        ...(hooks ? {onWillExternalUpdate: begin.listen, onDidExternalUpdate: end.listen} : {})};
    function adopt(items) {
        text = ''; segments.length = 0;
        for (const item of items) {
            segments.push({kind: 'script', key: item.id, topId: item.id, start: text.length, text: item.text, state: item.state ?? 'synced',
                map: item.map ?? [{id: item.id, kind: 'statement', start: 0, end: item.text.length}]});
            text += item.text;
        }
    }
    adopt([{id: 'a', text: 'aaaa'}, {id: 'b', text: 'bbbbbb'}]);
    let selections = [], attached = model;
    const calls = [];
    const select = pairs => {selections = pairs.map(([anchor, active]) => ({selectionStartLineNumber: 1, selectionStartColumn: anchor + 1,
        positionLineNumber: 1, positionColumn: active + 1}));};
    select([[7, 5]]);
    const editor = {getModel: () => attached, getSelections: () => selections,
        setSelections: (next, source) => {selections = next; calls.push(next); cursor.emit({reason: 3, source, modelVersionId: version});},
        onDidChangeCursorSelection: cursor.listen, onDidChangeModel: modelChange.listen, onDidDispose: editorDispose.listen};
    const anchor = attachCursorAnchor(editor, doc, () => active);
    const external = items => {begin.emit(); adopt(items); version++; cursor.emit({reason: 2, modelVersionId: version}); end.emit(version);};
    return {anchor, external, adopt, select, cursor, calls, begin, end, editorDispose, modelDispose, modelChange,
        set active(value) {active = value;}, set dead(value) {dead = value;}, set attached(value) {attached = value;},
        bump() {return ++version;}, get version() {return version;}, get pairs() {return selections.map(s => [s.selectionStartColumn - 1, s.positionColumn - 1]);}};
}
// Stable identity, backward range, multi-cursor and independent views.
{
    const f = fixture();
    f.select([[7, 5], [1, 2]]);
    f.external([{id: 'b', text: 'bbbbbb'}, {id: 'a', text: 'aaaa'}]);
    assert.deepEqual(f.pairs, [[3, 1], [7, 8]]);
    assert.equal(f.calls.length, 1);
    f.external([{id: 'b', text: 'b'}, {id: 'a', text: 'a'}]);
    assert.deepEqual(f.pairs, [[1, 1], [2, 2]], 'intra-statement offsets clamp');
    const other = fixture(); other.select([[0, 0]]);
    other.external([{id: 'b', text: 'bbbbbb'}, {id: 'a', text: 'aaaa'}]);
    assert.deepEqual(other.pairs, [[6, 6]], 'view selection is not global');
}
{
    const f = fixture();
    f.external([{id: 'a', text: 'a'}]);
    assert.deepEqual(f.pairs, [[1, 1]], 'deleted identity fallback stays in document');
}
// No hook means explicit transaction only; no after-only heuristic or local typing restore.
{
    const f = fixture(false);
    assert.equal(f.anchor.capture(), true);
    f.adopt([{id: 'b', text: 'bbbbbb'}, {id: 'a', text: 'aaaa'}]);
    const version = f.bump(); f.cursor.emit({reason: 2, modelVersionId: version});
    assert.equal(f.anchor.restore(version), true);
    assert.deepEqual(f.pairs, [[3, 1]]);
    assert.equal(f.anchor.restore(version), false, 'capture consumed');
}
{
    const f = fixture(false); f.anchor.capture();
    f.adopt([{id: 'b', text: 'bbbbbb'}, {id: 'a', text: 'aaaa'}]);
    const version = f.bump(); f.cursor.emit({reason: 1, modelVersionId: version});
    assert.equal(f.anchor.restore(version), true, 'public content-flush recovery allowed');
    assert.deepEqual(f.pairs, [[3, 1]]);
}
{
    const f = fixture();
    f.adopt([{id: 'a', text: '  aaaa  ', map: [{id: 'a', kind: 'statement', start: 2, end: 6}]}]);
    f.select([[0, 3]]);
    assert.equal(f.anchor.capture(), false, 'unmapped selection endpoint is not guessed');
    f.select([[3, 3]]); f.anchor.capture();
    assert.equal(f.anchor.restore(f.version), false, 'no-change transaction does not reset cursor');
}
for (const reason of [0, 3, 4, 5, 6]) {
    const f = fixture(); f.anchor.capture();
    f.select([[0, 0]]); f.cursor.emit({reason, modelVersionId: f.version});
    f.adopt([{id: 'b', text: 'bbbbbb'}, {id: 'a', text: 'aaaa'}]);
    assert.equal(f.anchor.restore(f.bump()), false, `movement/edit reason ${reason} cancels`);
    assert.equal(f.calls.length, 0);
}
{
    const f = fixture(); f.anchor.capture();
    const expected = f.bump(); f.bump();
    assert.equal(f.anchor.restore(expected), false, 'intervening model version cancels');
    assert.equal(f.anchor.restore(f.version), false, 'stale attempt consumed');
}
for (const state of ['dirty', 'error', 'conflict', 'readonly']) {
    const f = fixture(); f.adopt([{id: 'a', text: 'aaaa', state}]); f.select([[1, 1]]);
    assert.equal(f.anchor.capture(), false, state);
}
for (const map of [
    [{id: 'a', kind: 'expression', start: 0, end: 4}],
    [{id: 'a', kind: 'statement', start: -1, end: 4}],
    [{id: 'a', kind: 'statement', start: 0, end: 5}],
    [{id: 'a', kind: 'statement', start: 0.5, end: 4}],
    [{id: 'a', kind: 'statement', start: 0, end: 4}, {id: 'a', kind: 'statement', start: 0, end: 4}]
]) {
    const f = fixture(); f.adopt([{id: 'a', text: 'aaaa', map}]); f.select([[1, 1]]);
    assert.equal(f.anchor.capture(), false, 'invalid/expression/ambiguous map excluded');
}
{
    const f = fixture();
    f.adopt([{id: 'a', text: 'abcdefgh', map: [{id: 'outer', kind: 'statement', start: 0, end: 8}, {id: 'inner', kind: 'statement', start: 2, end: 5}]}]);
    f.select([[3, 4]]);
    f.external([{id: 'a', text: 'abcdefgh', map: [{id: 'outer', kind: 'statement', start: 0, end: 8}, {id: 'inner', kind: 'statement', start: 5, end: 8}]}]);
    assert.deepEqual(f.pairs, [[6, 7]], 'smallest enclosing statement beats parent');
}
for (const invalidate of [f => {f.active = false;}, f => {f.attached = {};}, f => {f.dead = true;}, f => f.modelChange.emit(), f => f.editorDispose.emit(), f => f.modelDispose.emit()]) {
    const f = fixture(); f.anchor.capture(); invalidate(f);
    assert.equal(f.anchor.restore(f.bump()), false);
    f.anchor.dispose(); f.anchor.dispose();
    assert.equal(f.begin.size + f.end.size + f.cursor.size + f.modelChange.size + f.editorDispose.size + f.modelDispose.size, 0);
    f.begin.emit(); f.end.emit(f.version); assert.equal(f.calls.length, 0);
}
console.log('cursorAnchor: reorder, bounded selection/delete, multi-view, synced-map, movement/version and lifecycle cases passed');
