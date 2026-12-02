// Run actual transpiled watch + RefreshTargets against deterministic VM/docs/scheduler mocks.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import {EventEmitter} from 'node:events';
const compile = relative => ts.transpileModule(fs.readFileSync(new URL(relative, import.meta.url), 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}}).outputText;
const load = (relative, deps, window = {}, microtask = () => {}) => {
    const exports = {};
    new Function('exports', 'require', 'window', 'queueMicrotask', compile(relative))(exports, name => {
        assert.ok(name in deps, `unexpected import ${name}`); return deps[name];
    }, window, microtask);
    return exports;
};
const routing = load('../src/codemode/refreshTargets.ts', {});
const block = (id, opcode = 'motion_movesteps') => ({id, opcode, topLevel: true, parent: null, shadow: false, inputs: {}});
const target = id => ({id, blocks: {_blocks: {a: block('a'), b: block('b'), c: block('c')}},
    codeFiles: {files: [{id: 'p', order: 0}, {id: 'q', order: 1}], assign: {a: 'p', b: 'q', c: 'p'}}});
function harness() {
    const vm = new EventEmitter(); vm.runtime = new EventEmitter();
    const targets = new Map(['t', 'u'].map(id => [id, target(id)]));
    const timers = new Map(), microtasks = [], changes = new Set(), files = new Set(), held = new Set(), log = [];
    let timerId = 0;
    const h = {vm, targets, timers, microtasks, changes, files, held, log, docs: [], joining: false};
    h.doc = (targetId = 't', pageId = 'p', visible = true, unappliedCount = 0) => {
        const d = {targetId, pageId, visible, unappliedCount, moving: false, stale: false, current: true, calls: [],
            get isRefreshDeferred() {return d.moving;}, declarationsCurrent: () => d.current,
            refresh(options = {}) {
                d.calls.push({full: options.full, roots: options.roots ? [...options.roots].sort() : undefined});
                log.push(`${targetId}/${pageId}:refresh`); d.current = true; d.stale = false; d.callback?.();
            }};
        h.docs.push(d); return d;
    };
    h.remote = (id = 't', changed = ['a'], extra = {}) => vm.emit('TARGET_BLOCKS_CHANGED', id, ['remote', {changed, removed: [], ...extra}]);
    h.local = (id = 't', ids = ['a']) => vm.emit('TARGET_BLOCKS_CHANGED', id, ['update', Object.fromEntries(ids.map(id => [id, {}]))]);
    h.micro = () => {while (microtasks.length) microtasks.shift()();};
    h.frame = () => {const queued = [...timers]; timers.clear(); for (const [, fn] of queued) fn();};
    h.sync = () => {for (const fn of changes) fn();};
    h.install = () => load('../src/codemode/watch.ts', {
        '@/files/codeFiles': {onCodeFilesChanged: fn => {files.add(fn); return () => files.delete(fn);}},
        '@/vm/engine': {engine: {vm}, targetById: id => targets.get(id)},
        './pageDoc': {openDocs: () => h.docs, onDocsChanged: fn => changes.add(fn)},
        './moveTransaction': {isRestoringCodeMoveSource: (id, page) => held.has(`${id}/${page}`)},
        './refreshTargets': routing, './source': {invalidateSourceContext: () => {}}
    }, {setTimeout: (fn, ms) => {assert.equal(ms, 16); timers.set(++timerId, fn); return timerId;},
        clearTimeout: id => timers.delete(id)}, fn => microtasks.push(fn)).installDocWatch();
    return h;
}
let cases = 0;
const test = (name, fn) => {fn(); cases++; console.log('ok', name);};
test('remote burst performs unhinted barrier before local apply, no repeated exact timer refresh', () => {
    const h = harness(), p = h.doc(), q = h.doc('t', 'q'); h.install();
    h.remote(); h.remote('t', ['c']); h.micro(); h.log.push('local:apply');
    assert.deepEqual(p.calls, [{full: false, roots: undefined}]);
    assert.deepEqual(q.calls, [{full: false, roots: undefined}], 'unproven page remains conservative');
    h.frame(); assert.equal(p.calls.length, 1); assert.equal(q.calls.length, 1);
    assert.deepEqual(h.log, ['t/p:refresh', 't/q:refresh', 'local:apply']);
});
test('queued same-target local roots consumed, other-target local roots retained', () => {
    const h = harness(), p = h.doc(), u = h.doc('u'); h.install();
    h.local('t', ['c']); h.remote(); h.local('u'); h.micro();
    assert.equal(p.calls[0].roots, undefined); assert.equal(u.calls.length, 0);
    h.frame(); assert.equal(p.calls.length, 1); assert.deepEqual(u.calls[0].roots, ['a']);
});
test('callback same-page/new-page/other-target local hints survive detached batch', () => {
    const h = harness(), p = h.doc(), q = h.doc('t', 'q'), u = h.doc('u'); h.install();
    p.callback = () => {delete p.callback; h.local('t', ['c', 'b']); h.local('u');};
    h.remote(); h.micro(); h.frame();
    assert.deepEqual(p.calls.map(c => c.roots), [undefined, ['c']]);
    assert.deepEqual(q.calls.map(c => c.roots), [undefined, ['b']]);
    assert.deepEqual(u.calls.map(c => c.roots), [['a']]);
});
test('callback remote schedules fresh merge, not erased by earlier batch', () => {
    const h = harness(), p = h.doc(); h.install();
    p.callback = () => {delete p.callback; h.remote('t', ['c']);}; h.remote(); h.micro(); h.frame();
    assert.deepEqual(p.calls.map(c => c.roots), [undefined, undefined]);
});
for (const event of ['PROJECT_CHANGED', 'workspaceUpdate', 'SCENES_UPDATE', 'EXTENSION_ADDED', 'BLOCKSINFO_UPDATE', 'PROJECT_LOADED']) {
    test(`conservative ${event} is not discharged by partial immediate merge`, () => {
        const h = harness(), p = h.doc(), u = h.doc('u'); h.install();
        h.vm.emit(event); h.remote(); h.micro(); assert.equal(u.calls.length, 0); h.frame();
        const full = ['EXTENSION_ADDED', 'BLOCKSINFO_UPDATE', 'PROJECT_LOADED'].includes(event);
        assert.equal(p.calls.length, 2); assert.equal(u.calls.length, 1);
        assert.equal(p.calls[0].full, full); if (!full) assert.equal(p.calls[0].roots, undefined);
        assert.equal(u.calls[0].full, full);
    });
}
test('callback full/project events affect every doc after immediate merge', () => {
    const h = harness(), p = h.doc(), u = h.doc('u'); h.install();
    p.callback = () => {delete p.callback; h.vm.runtime.emit('BLOCKSINFO_UPDATE'); h.vm.emit('PROJECT_CHANGED');};
    h.remote(); h.micro(); h.frame(); assert.equal(p.calls[1].full, true); assert.equal(u.calls[0].full, true);
});
for (const extra of [{frames: true}, {comments: true}]) test('unattributed remote metadata remains conservative/full', () => {
    const h = harness(), p = h.doc(), u = h.doc('u'); h.install(); h.remote('t', [], extra); h.micro(); h.frame();
    assert.equal(p.calls[0].full, true); assert.equal(p.calls[0].roots, undefined);
    assert.equal(p.calls.length, 2); assert.equal(u.calls[0].full, true);
});
test('empty and unknown target events never become no-change assertions', () => {
    const h = harness(), p = h.doc(), u = h.doc('u'); h.install();
    h.remote('missing'); h.micro(); h.frame(); assert.equal(p.calls.length, 1); assert.equal(u.calls.length, 1);
    h.remote('t', []); h.micro(); h.frame(); assert.equal(p.calls.at(-1).full, true);
});
test('procedure roots promote global/full refresh', () => {
    const h = harness(), p = h.doc(), u = h.doc('u'); h.targets.get('t').blocks._blocks.a.opcode = 'procedures_prototype';
    h.install(); h.remote(); h.micro(); h.frame(); assert.equal(p.calls[0].full, true); assert.equal(u.calls[0].full, true);
});
for (const moving of [false, true]) test(`${moving ? 'MOVE' : 'restore'} hold retains refresh request across timer frames`, () => {
    const h = harness(), p = h.doc(), q = h.doc('t', 'q'); h.install();
    if (moving) p.moving = true; else h.held.add('t/p');
    h.remote(); h.micro(); h.frame(); assert.equal(p.calls.length, 0); assert.equal(q.calls.length, 1);
    assert.equal(h.timers.size, 1); p.moving = false; h.held.clear(); h.frame();
    assert.equal(p.calls.length, 1); assert.equal(p.calls[0].roots, undefined);
});
test('unproven held remote page still receives conservative merge after restore', () => {
    const h = harness(), p = h.doc(), q = h.doc('t', 'q'); h.install();
    h.held.add('t/q'); h.remote(); h.micro(); h.frame();
    assert.equal(p.calls.length, 1); assert.equal(q.calls.length, 0);
    h.held.clear(); h.frame(); assert.equal(q.calls.length, 1); assert.equal(q.calls[0].roots, undefined);
});
test('hidden clean docs stale; hidden local drafts merge immediately', () => {
    const h = harness(), p = h.doc('t', 'p', false), q = h.doc('t', 'q', false, 1); h.install();
    h.remote('t', ['a', 'b']); h.micro(); h.frame();
    assert.equal(p.stale, true); assert.equal(p.calls.length, 0); assert.equal(q.calls.length, 1);
});
test('joining docs remain refreshable; targetsUpdate declaration change still scanned', () => {
    const h = harness(), p = h.doc(), u = h.doc('u'); h.joining = true; h.install();
    h.remote(); h.micro(); u.current = false; h.vm.emit('targetsUpdate'); h.frame();
    assert.equal(p.calls.length, 1); assert.equal(u.calls.length, 1); assert.equal(u.calls[0].roots, undefined);
});
test('unsubscribe invalidates queued remote microtask; new revision events survive', () => {
    const h = harness(), p = h.doc(); h.install(); h.remote(); h.docs = []; h.sync();
    assert.equal(h.vm.listenerCount('TARGET_BLOCKS_CHANGED'), 0); assert.equal(h.files.size, 0); assert.equal(h.timers.size, 0);
    h.docs = [p]; h.sync(); h.remote('t', ['c']); h.micro(); h.frame();
    assert.deepEqual(p.calls.map(c => c.roots), [undefined]);
});
test('callback unsubscribe/reopen cannot restore detached old hints', () => {
    const h = harness(), p = h.doc(), q = h.doc('t', 'q'); h.install();
    p.callback = () => {delete p.callback; h.docs = []; h.sync(); h.docs = [p, q]; h.sync(); h.local('t', ['c']);};
    h.remote('t', ['a', 'b']); h.micro(); h.frame();
    assert.deepEqual(p.calls.map(c => c.roots), [undefined, ['c']]); assert.equal(q.calls.length, 0);
});
console.log(`codemode watch remote cases passed (${cases})`);
