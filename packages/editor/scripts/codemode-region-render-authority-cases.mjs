import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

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
let state = {room: null, joining: false, fatal: false, perms: ['edit.blocks']}, peers = [], checks = [];
const {canApplyCode} = load('../src/codemode/collaboration.ts', {
    '@/vm/engine': {targetById: () => target}, '@/i18n': {t: translate},
    '@/collab/session': {getCollabState: () => state},
    '@/collab/surfaces': {livePeers: () => peers, currentHolding: () => null, selfClient: () => 1}
});
const {PageDoc} = load('../src/codemode/pageDoc.ts', {
    '@/i18n': {t: translate}, './collaboration': {canApplyCode: (...args) => {checks.push(args); return canApplyCode(...args);}}
});
class Range {
    constructor(startLineNumber, startColumn, endLineNumber, endColumn) {
        Object.assign(this, {startLineNumber, startColumn, endLineNumber, endColumn});
    }
}
const script = (id, extra = {}) => ({key: `script:${id}`, kind: 'script', topId: id, text: 'base', map: [], decoration: id, ...extra});
const block = (id, parent = null, extra = {}) => ({id, parent, topLevel: !parent, shadow: false,
    opcode: 'motion_movesteps', inputs: {}, ...extra});
const reset = () => {
    target.locked = false; target.blocks.locked = false;
    target.blocks._blocks = {a: block('a', null, {next: 'child'}), child: block('child', 'a'), b: block('b')};
    state = {room: null, joining: false, fatal: false, perms: ['edit.blocks']}; peers = []; checks = [];
};
const make = (list, hooks = {}) => {
    const doc = Object.create(PageDoc.prototype), effects = [], ranges = new Map(list.map((item, index) =>
        [item.decoration, new Range(index + 1, 1, index + 1, 5)]));
    Object.assign(doc, {targetId: 'target', pageId: 'page', list, marks: [], regionCache: [], disposed: false,
        broken: null, editable: true, applyTimer: 1, touched: false, revision: 0, listeners: new Set(),
        queueDrafts() {}, notifyState() {hooks.notify?.(doc);}, scheduleCheck() {},
        monaco: {Range, MarkerSeverity: {Error: 8, Warning: 4, Info: 2}, editor: {
            setModelMarkers: (_model, _owner, items) => {doc.outputMarkers = items; effects.push('markers'); hooks.markers?.(doc);}}},
        model: {getDecorationRange: id => {hooks.range?.(id); return ranges.get(id) ?? null;},
            getOffsetAt: position => {hooks.offset?.(position); return (position.lineNumber - 1) * 10 + position.column - 1;},
            getValueInRange: () => 'base', getLineMaxColumn: () => 5,
            getWordAtPosition: () => null,
            deltaDecorations: (_old, items) => {doc.outputMarks = items; effects.push('decorations'); hooks.decorations?.(doc); return [];}}});
    return {doc, effects};
};

// Stable-state oracle: fused feedback is identical to the old two independent passes.
let cases = 0;
for (const permission of ['open', 'target', 'child', 'joining', 'fatal', 'role', 'held', 'drag']) {
    for (const variant of [{}, {fresh: true, topId: null}, {check: {status: 'readonly', reason: 'compile-error'}},
        {problems: {missing: ['extension'], shared: []}}]) {
        reset();
        if (permission === 'target') target.locked = true;
        if (permission === 'child') target.blocks._blocks.child.locked = true;
        if (permission === 'joining') state.joining = true;
        if (permission === 'fatal') state.fatal = true;
        if (['role', 'held', 'drag'].includes(permission)) state.room = {};
        if (permission === 'role') state.perms = [];
        if (permission === 'held') peers = [{clientId: 2, holding: {key: 'blocks:target/page', ids: ['child']}}];
        if (permission === 'drag') peers = [{clientId: 2, drag: {kind: 'blocks', key: 'blocks:target/page', data: {blockId: 'child'}}}];
        const list = [{...script('decl'), kind: 'decl'}, {...script('frame'), kind: 'frame'},
            script('a', variant), script('b'), {...script('note'), kind: 'note'}];
        const previous = make(list), next = make(list);
        previous.doc.cacheRegions(); previous.doc.renderMarks(); checks = [];
        next.doc.refreshLocks();
        assert.deepEqual(next.doc.regions(), previous.doc.regions());
        assert.deepEqual(next.doc.outputMarks, previous.doc.outputMarks);
        assert.deepEqual(next.doc.outputMarkers, previous.doc.outputMarkers);
        assert.deepEqual(next.effects, ['decorations', 'markers']);
        assert.equal(checks.length, 2, 'one graph authority walk per script, not per feedback consumer'); cases++;
    }
}
// Never precompute every script: a synchronous read of a later range may revoke it.
reset();
const changing = make([script('a'), script('b')], {range: id => {if (id === 'b') target.blocks._blocks.b.locked = true;}});
changing.doc.refreshLocks();
assert.deepEqual(changing.doc.regions().map(item => item.kind), ['open', 'locked']);
assert.equal(changing.doc.outputMarks[0].options.linesDecorationsClassName, 'cm-readonly-mark');
// Offset wrappers are called before current authority, even if they mutate in place.
reset();
const offsetMutation = make([script('a')], {offset: () => {target.blocks._blocks.child.locked = true;}});
offsetMutation.doc.refreshLocks();
assert.equal(offsetMutation.doc.regions()[0].kind, 'locked');
// Native Monaco decoration publication can revoke authority on this same stack.
// Feedback is computed before publication (as before); action/state calls must NOT reuse it.
for (const publication of ['decorations', 'markers']) {
    reset();
    const item = script('a');
    const current = make([item], {[publication]: doc => {
        target.blocks._blocks.child.locked = true;
        assert.equal(doc.canEditSegment(item), false);
        assert.equal(doc.stateOf(item), 'readonly');
    }});
    current.doc.refreshLocks();
    assert.equal(current.doc.regions()[0].kind, 'open');
    current.doc.refreshLocks();
    assert.equal(current.doc.regions()[0].kind, 'locked');
}
// Refresh listeners publish only AFTER the fused authority lifetime has ended.
reset();
const item = script('a'), refresh = make([item]);
refresh.doc.listeners.add(() => {state.joining = true; assert.equal(refresh.doc.canEditSegment(item), false);});
refresh.doc.changed({path: 'none', changed: [], added: [], removed: [], edits: 0});
assert.equal(refresh.doc.revision, 1);
refresh.doc.refreshLocks(); assert.equal(refresh.doc.regions()[0].kind, 'locked');
// Fresh public actions/render passes do not trust unchanged target/model identities.
reset();
const current = make([script('a')]); current.doc.refreshLocks();
target.blocks._blocks.child.parent = 'b'; checks = []; current.doc.refreshLocks();
assert.equal(current.doc.regions()[0].kind, 'locked'); assert.equal(checks.length, 1);
// Broken/disposed wrappers still retain the previous cacheRegions behavior.
for (const early of [{broken: 'print failed'}, {disposed: true}]) {
    reset(); const value = make([script('a')]); Object.assign(value.doc, early); value.doc.refreshLocks();
    assert.equal(value.doc.regions()[0].kind, 'open'); assert.deepEqual(value.effects, []);
}
// Large locally read-only segments remain visibly marked; never skip their guard.
reset();
for (let i = 0; i < 12000; i++) target.blocks._blocks[`long${i}`] = block(`long${i}`, i ? `long${i - 1}` : null,
    {next: i < 11999 ? `long${i + 1}` : null});
const huge = make([script('long0', {check: {status: 'readonly', reason: 'compile-error'}})]);
checks = []; huge.doc.refreshLocks(); assert.equal(checks.length, 1);
assert.equal(huge.doc.regions()[0].kind, 'locked');
assert.equal(huge.doc.outputMarks[0].options.linesDecorationsClassName, 'cm-readonly-mark');
console.log(`codemode region/render authority: ${cases} oracle cases + synchronous mutation/publication/large-script cases passed`);
