import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

// Execute the production class methods, including write(), commit(), changed(),
// cacheRegions(), renderMarks(), and the real live collaboration guard.
const load = (path, dependencies) => {
    const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8');
    const imports = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true).statements.filter(ts.isImportDeclaration);
    const all = Object.fromEntries(imports.map(node => [node.moduleSpecifier.text, {}]));
    Object.assign(all, dependencies);
    const code = ts.transpileModule(source.replace('if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());', ''), {
        compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
    const exports = {};
    new Function('exports', 'require', 'window', code)(exports, name => {
        assert.ok(name in all, `unexpected import ${name}`); return all[name];
    }, {Blockly: {Blocks: {}}, setTimeout: () => 1});
    return exports;
};
const translate = (text, args = {}) => text.replace(/\{(\w+)\}/g, (_, key) => args[key] ?? `{${key}}`);
const target = {id: 'target', blocks: {_blocks: {}}, comments: {}, frames: {_frames: {}},
    codeFiles: {files: [{id: 'page', order: 0}], assign: {}}};
let state, peers, checks;
const {canApplyCode} = load('../src/codemode/collaboration.ts', {
    '@/vm/engine': {targetById: () => target}, '@/i18n': {t: translate},
    '@/collab/session': {getCollabState: () => state},
    '@/collab/surfaces': {livePeers: () => peers, currentHolding: () => null, selfClient: () => 1}
});
const {PageDoc} = load('../src/codemode/pageDoc.ts', {
    '@/i18n': {t: translate}, './collaboration': {canApplyCode: (...args) => {checks++; return canApplyCode(...args);}},
    '@/files/textDiff': {diffEdits: (_old, text) => [{offset: 0, remove: 4, insert: text}]}
});
class Range {
    constructor(startLineNumber, startColumn, endLineNumber, endColumn) {
        Object.assign(this, {startLineNumber, startColumn, endLineNumber, endColumn});
    }
}
const reset = () => {
    target.locked = false; target.blocks.locked = false;
    target.blocks._blocks = {
        a: {id: 'a', parent: null, topLevel: true, shadow: false, opcode: 'motion_movesteps', inputs: {}, next: 'child'},
        child: {id: 'child', parent: 'a', topLevel: false, shadow: false, opcode: 'motion_movesteps', inputs: {}}
    };
    state = {room: null, joining: false, fatal: false, perms: ['edit.blocks']}; peers = []; checks = 0;
};
const make = (hooks = {}) => {
    const doc = Object.create(PageDoc.prototype);
    const segment = {key: 'script:a', kind: 'script', topId: 'a', text: 'next', map: [], decoration: 'a'};
    let value = 'base', tracked = new Range(1, 1, 1, 5), version = 1;
    const effects = [];
    Object.assign(doc, {targetId: 'target', pageId: 'page', list: [segment], marks: [], regionCache: [],
        disposed: false, broken: null, editable: true, writing: 0, external: [], stats: {edits: 0, repaired: 0},
        revision: 0, checkRun: {}, listeners: new Set(),
        queueDrafts() {effects.push('drafts');}, notifyState() {effects.push('state');}, scheduleCheck() {effects.push('check');},
        rangeAt: (start, end) => new Range(1, start + 1, 1, end + 1),
        monaco: {Range, MarkerSeverity: {Error: 8, Warning: 4, Info: 2}, editor: {
            setModelMarkers: () => {effects.push('markers'); hooks.markers?.(doc, segment);}}},
        model: {
            getDecorationRange: () => tracked,
            getOffsetAt: position => position.column - 1,
            getValueInRange: range => {hooks.read?.(doc, segment); return value.slice(range.startColumn - 1, range.endColumn - 1);},
            getLineMaxColumn: () => value.length + 1,
            getWordAtPosition: () => null,
            pushStackElement() {}, getAlternativeVersionId: () => version,
            pushEditOperations: (_selections, edits) => {
                for (const edit of edits) value = value.slice(0, edit.range.startColumn - 1) + edit.text + value.slice(edit.range.endColumn - 1);
                if (hooks.forceRepair) tracked = new Range(1, 2, 1, 6);
                version++; effects.push('content'); hooks.content?.(doc, segment);
            },
            changeDecorations: callback => {
                callback({changeDecoration: (_id, range) => {tracked = range;}});
                effects.push('repair'); hooks.repair?.(doc, segment);
            },
            deltaDecorations: (_old, items) => {doc.outputMarks = items; effects.push('decorations'); hooks.decorations?.(doc, segment); return [];}
        }});
    return {doc, segment, effects, edit: {start: 0, end: 4, text: 'next', places: [{segment, offset: 0, length: 4}]}};
};
const result = {path: 'segments', changed: ['script:a'], added: [], removed: [], edits: 1};

// No opt-in caller: the existing cache remains fresh before commit returns.
reset();
let current = make({content: () => {target.blocks._blocks.child.locked = true;}});
current.doc.commit([current.edit], 'sync');
assert.equal(current.doc.regions()[0].kind, 'locked');
assert.equal(checks, 1);
current.doc.changed(result); assert.equal(checks, 2);

// Explicit sync opt-in removes only the duplicate authority traversal, not render
// or notifications. Its fresh guard observes callbacks INSIDE the native write.
reset();
current = make({content: () => {target.blocks._blocks.child.locked = true;}});
current.doc.commit([current.edit], 'sync', [], false, true);
assert.equal(checks, 0);
current.doc.changed(result);
assert.equal(checks, 1);
assert.equal(current.doc.regions()[0].kind, 'locked');
assert.equal(current.doc.outputMarks[0].options.linesDecorationsClassName, 'cm-readonly-mark');
assert.deepEqual(current.effects, ['content', 'decorations', 'markers', 'drafts', 'state', 'check']);
assert.equal(current.doc.revision, 1); assert.equal(current.doc.checkRun, null);

// Range repair is another native publication before the final changed boundary.
reset(); current = make({forceRepair: true, repair: () => {state.joining = true;}});
current.doc.commit([current.edit], 'sync', [], false, true);
assert.equal(checks, 0); assert.deepEqual(current.effects, ['content', 'repair']);
current.doc.changed(result); assert.equal(current.doc.regions()[0].kind, 'locked');

// Never let a user-mode caller opt out of the immediate region refresh.
reset(); current = make();
current.doc.commit([current.edit], 'user', [], false, true);
assert.equal(current.doc.regions()[0].kind, 'open'); assert.equal(checks, 1);

// A mutation after commit proves why changed() must not reuse commit guards.
for (const mutate of [
    () => {target.blocks._blocks.child.locked = true;},
    () => {state.joining = true;},
    () => {state.fatal = true;},
    () => {state.room = {}; state.perms = [];},
    () => {state.room = {}; peers = [{clientId: 2, holding: {key: 'blocks:target/page', ids: ['child']}}];}
]) {
    reset(); current = make(); current.doc.commit([current.edit], 'sync');
    assert.equal(current.doc.regions()[0].kind, 'open');
    mutate(); current.doc.changed(result);
    assert.equal(current.doc.regions()[0].kind, 'locked');
    assert.equal(current.doc.canEditSegment(current.segment), false);
}

// Regions publish before native render listeners; actions invoked by those
// listeners independently reread the full live permission/descendant graph.
for (const publication of ['decorations', 'markers']) {
    reset(); current = make({[publication]: (doc, segment) => {
        assert.equal(doc.regions()[0].kind, 'open');
        target.blocks._blocks.child.locked = true;
        assert.equal(doc.canEditSegment(segment), false);
        assert.equal(doc.stateOf(segment), 'readonly');
    }});
    current.doc.commit([current.edit], 'sync', [], false, true);
    current.doc.changed(result);
}

// No-op commit and mismatch fallback never create a deferred authority token.
reset(); current = make(); current.doc.commit([], 'sync', [], false, true);
current.doc.changed(result); assert.equal(checks, 1);
reset(); current = make(); let rebuilds = 0;
current.doc.model.pushEditOperations = () => {};
current.doc.rebuildKeeping = () => {rebuilds++;};
const warn = console.warn;
try {console.warn = () => {}; current.doc.commit([current.edit], 'sync', [], false, true);}
finally {console.warn = warn;}
assert.equal(rebuilds, 1);
current.doc.changed(result); assert.equal(checks, 1);
console.log('codemode commit region boundary: default/user caching, sync opt-in, native callbacks, live revocations, no-op/fallback passed');
