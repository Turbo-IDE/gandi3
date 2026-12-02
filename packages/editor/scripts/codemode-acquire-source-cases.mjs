import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

// Run the actual PageDoc constructor/rebuild/acquisition with narrow dependency mocks.
// No copied constructor or pool logic: import.meta.hot is the only removed runtime hook.
const sourceCode = fs.readFileSync(new URL('../src/codemode/pageDoc.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(sourceCode.replace(/^if \(import\.meta\.hot\).*$/m, ''), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}
}).outputText;
const deferred = () => {let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve};};
const source = (size = 1, label = 'current') => ({
    label, blocks: Object.fromEntries(Array.from({length: size}, (_, i) => [String(i), {id: String(i)}])),
    comments: {note: {text: label, blockId: '0'}}, frames: {}, schema: {label},
    context: {stage: [{id: 'v', name: label, value: 1}], sprite: []},
    compile: {variables: {stage: {[label]: {id: 'v'}}}, sceneMenus: {label}, procedureBlocks: {label}}
});
const page = input => ({text: `${input.label}\n`, map: [], names: {}, segments: [
    {kind: 'script', topId: '0', hash: input.label, start: 0, end: input.label.length + 1}
]});
function harness(initialSource = source()) {
    let current = initialSource, reads = 0, prints = 0, disposedListeners = 0, draftReads = 0;
    const calls = [], printed = [], checks = [], idle = [], models = new Map();
    let drafts = Promise.resolve([]), worker = async input => page(input);
    class Range {
        constructor(startLineNumber, startColumn, endLineNumber, endColumn) {
            Object.assign(this, {startLineNumber, startColumn, endLineNumber, endColumn});
        }
    }
    const monaco = {Range, Uri: {from: value => ({toString: () => JSON.stringify(value)})}, MarkerSeverity: {Error: 8, Warning: 4, Info: 2}, editor: {
        EndOfLineSequence: {LF: 0}, getModel: uri => models.get(uri.toString()), setModelMarkers() {},
        createModel(value, _language, uri) {
            let dead = false, serial = 0;
            const decorations = new Map();
            const model = {
                setEOL() {}, updateOptions() {}, isDisposed: () => dead,
                dispose() {dead = true; models.delete(uri.toString());},
                setValue(next) {value = next; decorations.clear();}, getValue: () => value,
                getValueLength: () => value.length,
                getFullModelRange: () => new Range(1, 1, 2, 1),
                getPositionAt(offset) {const lines = value.slice(0, offset).split('\n'); return {lineNumber: lines.length, column: lines.at(-1).length + 1};},
                getOffsetAt(position) {return value.split('\n').slice(0, position.lineNumber - 1).reduce((n, line) => n + line.length + 1, 0) + position.column - 1;},
                getValueInRange(range) {return value.slice(this.getOffsetAt({lineNumber: range.startLineNumber, column: range.startColumn}), this.getOffsetAt({lineNumber: range.endLineNumber, column: range.endColumn}));},
                deltaDecorations(old, additions) {for (const id of old) decorations.delete(id); return additions.map(item => {const id = `d${++serial}`; decorations.set(id, item.range); return id;});},
                getDecorationRange: id => decorations.get(id),
                onDidChangeContent: () => ({dispose: () => {disposedListeners++;}})
            };
            models.set(uri.toString(), model); return model;
        }
    }};
    const deps = {
        '@/i18n': {t: text => text}, '@/dsl/parser': {dslTokens: () => []},
        './source': {sourceOf: (targetId, pageId) => {reads++; calls.push([targetId, pageId]); return current;},
            viewPrintOptions: input => ({sceneMenus: input.compile.sceneMenus, procedures: input.compile.procedureBlocks}),
            declarationSignature: () => 'declarations'},
        '@/dsl/segments': {printPage: (input, options) => {prints++; printed.push({input, options}); return page(input);}},
        './drafts': {draftPlaceOf: (targetId, pageId) => ({targetId, pageId}), loadDrafts: () => {draftReads++; return drafts;}, saveDrafts: async () => true},
        './language': {DSL_LANGUAGE: 'gdsl'}, './collaboration': {canApplyCode: () => true},
        './moveTransaction': {registerMoveBackend: () => () => {}},
        './declarationText': {declarationText: input => input.label},
        '@/dsl/selfcheck': {checkSegment: input => {checks.push(input); return {topId: '0', status: 'ok'};}},
        './printWorker': {printLargePage: (...args) => worker(...args)},
        './printSnapshot': {printSourceSignature: input => input.label}
    };
    const window = {requestIdleCallback: fn => {idle.push(fn); return idle.length;}, cancelIdleCallback() {}, clearTimeout() {}, setTimeout: () => 1};
    const exports = {};
    new Function('exports', 'require', 'window', code)(exports, name => deps[name] ?? {}, window);
    return {api: exports, monaco, calls, printed, checks, idle,
        get reads() {return reads;}, get prints() {return prints;}, get draftReads() {return draftReads;}, get disposedListeners() {return disposedListeners;},
        set current(value) {current = value;}, set drafts(value) {drafts = value;}, set worker(value) {worker = value;}};
}

for (const size of [0, 1, 5000]) {
    const input = source(size, `size-${size}`), h = harness(input);
    const promise = h.api.acquireDocAsync(h.monaco, 'target', 'page');
    // Constructor printing runs before acquireDocAsync returns its Promise.
    assert.equal(h.reads, 1); assert.equal(h.prints, 1);
    assert.equal(h.printed[0].input, input); // whole source, not just blocks
    assert.equal(h.printed[0].options.sceneMenus, input.compile.sceneMenus);
    assert.equal(h.printed[0].options.procedures, input.compile.procedureBlocks);
    assert.deepEqual(h.calls, [['target', 'page']]);
    const doc = await promise;
    assert.equal(doc.model.getValue(), `${input.label}\n`); assert.equal(doc.holders, 1);
    assert.equal(doc.broken, null); doc.dispose();
}

{
    const h = harness(), events = [];
    h.api.onDocsChanged(() => events.push(h.api.openDocs().map(doc => doc.holders)));
    const a = await h.api.acquireDocAsync(h.monaco, 'target', 'page');
    const b = await h.api.acquireDocAsync(h.monaco, 'target', 'page');
    const c = h.api.acquireDoc(h.monaco, 'target', 'page');
    assert.equal(a, b); assert.equal(a, c); assert.equal(a.holders, 3);
    assert.equal(h.reads, 1); assert.equal(h.prints, 1);
    assert.deepEqual(events, [[0]]); // existing synchronous pool listener-before-increment ordering
    a.flush = () => ({applied: 0, failed: 0, deleted: 0}); a.saveDraftsNow = async () => {};
    h.api.releaseDoc(a); h.api.releaseDoc(b); assert.equal(a.holders, 1); assert.deepEqual(events, [[0]]);
    h.api.releaseDoc(c); assert.equal(a.isDisposed, true); assert.equal(h.disposedListeners, 1);
    assert.deepEqual(events, [[0], []]); assert.equal(h.api.docOf('target', 'page'), null);
    const replacement = await h.api.acquireDocAsync(h.monaco, 'target', 'page');
    replacement.dispose();
    const afterDisposedPool = await h.api.acquireDocAsync(h.monaco, 'target', 'page');
    assert.notEqual(afterDisposedPool, replacement); assert.equal(afterDisposedPool.holders, 1);
    afterDisposedPool.dispose();
}
{
    const h = harness(), doc = await h.api.acquireDocAsync(h.monaco, 't', 'p');
    // An unapplied document remains pooled after its final holder releases.
    doc.list[0].failed = doc.model.getValue();
    doc.flush = () => ({applied: 0, failed: 1, deleted: 0}); doc.saveDraftsNow = async () => {};
    h.api.releaseDoc(doc); assert.equal(doc.holders, 0); assert.equal(doc.isDisposed, false);
    assert.equal(h.api.docOf('t', 'p'), doc);
    assert.equal(await h.api.acquireDocAsync(h.monaco, 't', 'p'), doc);
    assert.equal(doc.holders, 1); assert.equal(h.reads, 1); doc.dispose();
}
{
    const h = harness(), input = source();
    const doc = h.api.acquireDoc(h.monaco, 't', 'p', {source: source(1, 'forged')});
    assert.equal(h.reads, 1); assert.equal(doc.model.getValue(), `${input.label}\n`);
    assert.throws(() => new h.api.PageDoc(h.monaco, 't', 'p'), /codemode model ownership collision: live model already exists/);
    doc.dispose();
}
{
    const h = harness(null), warn = console.warn;
    console.warn = () => {};
    try {
        const doc = await h.api.acquireDocAsync(h.monaco, 'gone', 'page');
        assert.equal(h.reads, 2); // preserve absent-source fallback and constructor broken handling
        assert.equal(h.prints, 0); assert.equal(doc.broken, 'target is gone'); assert.equal(doc.holders, 1);
        doc.dispose();
    } finally {console.warn = warn;}
}
{
    const h = harness(), pending = deferred(); h.drafts = pending.promise;
    const doc = await h.api.acquireDocAsync(h.monaco, 't', 'p');
    assert.equal(h.draftReads, 1); assert.equal(doc.draftsLoaded, false); assert.equal(h.reads, 1);
    h.current = source(1, 'fresh-after-await');
    pending.resolve([{topId: '0', base: 'current', text: 'current\n'}]);
    await doc.draftLoad;
    assert.equal(doc.draftsLoaded, true); assert.equal(h.reads, 1);
    doc.scheduleCheck(); assert.equal(h.idle.length, 1);
    h.idle.shift()({timeRemaining: () => 100});
    assert.equal(h.reads, 2); assert.equal(h.checks[0].label, 'fresh-after-await');
    assert.equal(doc.checkRun.source, h.checks[0]); doc.dispose();
}
{
    const h = harness(), pending = deferred(); h.drafts = pending.promise;
    const doc = await h.api.acquireDocAsync(h.monaco, 't', 'p'); doc.dispose();
    pending.resolve([{topId: '0', text: 'must-not-restore'}]); await doc.draftLoad;
    assert.equal(doc.draftsLoaded, false); assert.equal(h.reads, 1);
}
{
    const h = harness(), abort = new AbortController(); abort.abort();
    await assert.rejects(h.api.acquireDocAsync(h.monaco, 't', 'p', abort.signal), {name: 'AbortError'});
    assert.equal(h.reads, 0); assert.equal(h.api.openDocs().length, 0);
}
{
    const h = harness(source(5001, 'large')), events = [];
    h.api.onDocsChanged(() => events.push(h.api.openDocs().map(doc => doc.holders)));
    const doc = await h.api.acquireDocAsync(h.monaco, 't', 'p');
    assert.equal(h.reads, 2); assert.equal(h.prints, 0); assert.equal(doc.holders, 1);
    assert.equal(doc.model.getValue(), 'large\n'); assert.deepEqual(events, [[1]]);
    doc.dispose();
}
{
    const h = harness(source(5001, 'large')), pending = deferred(), abort = new AbortController();
    h.worker = () => pending.promise;
    const opening = h.api.acquireDocAsync(h.monaco, 't', 'p', abort.signal);
    abort.abort(); pending.resolve(page(source(5001, 'large')));
    await assert.rejects(opening, {name: 'AbortError'});
    assert.equal(h.reads, 1); assert.equal(h.api.openDocs().length, 0);
}
{
    const h = harness(source(5001, 'large')), pending = deferred(); h.worker = () => pending.promise;
    const opening = h.api.acquireDocAsync(h.monaco, 't', 'p');
    const pooled = h.api.acquireDoc(h.monaco, 't', 'p');
    pending.resolve(page(source(5001, 'large')));
    assert.equal(await opening, pooled); assert.equal(pooled.holders, 2); assert.equal(h.reads, 2);
    pooled.dispose();
}
assert.match(sourceCode, /if \(import\.meta\.hot\) import\.meta\.hot\.accept\(\(\) => window\.location\.reload\(\)\);/);
console.log('codemode acquire source cases passed (threshold/whole-source/pool/events/collision/absent/drafts/fresh-check/abort)');
