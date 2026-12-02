// node src/codemode/__tests__/collaboration.mjs
// Optional isolated two-browser smoke: --browser (requires 5355 and collab 1275).
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const stateListeners = new Set();
const liveListeners = new Set();
const docListeners = new Set();
const fileListeners = new Set();
const vm = new EventEmitter(); vm.runtime = new EventEmitter();
const host = {state: {room: 'room', perms: ['edit.blocks'], joining: null, fatal: null},
    target: {id: 'sprite', codeFiles: {files: [{id: 'page', order: 0}, {id: 'other', order: 1}], assign: {}},
        blocks: {_blocks: {}}, comments: {}, frames: {_frames: {}}}, peers: [], docs: [], vm, reports: [],
    stateListeners, liveListeners, docListeners, fileListeners, presence: null};
globalThis.__codeCollaboration = host;
vm.runtime.getTargetById = id => host.target?.id === id ? host.target : null;
host.target.blocks.getBlock = id => host.target.blocks._blocks[id];
const mocks = {
    './source': `export const invalidateSourceContext=()=>{};`,
    './moveTransaction': `export const isRestoringCodeMoveSource=()=>false;`,
    '@/agent/vmProject': `export const pageState = (t, page) => {const ids = Object.keys(t.blocks._blocks).filter(id =>
        (t.codeFiles?.assign[id] ?? t.codeFiles?.files[0].id ?? 'main-' + t.id) === page);
        return {blocks:Object.fromEntries(ids.map(id=>[id,t.blocks._blocks[id]])),comments:t.comments,
            frames:Object.fromEntries(Object.entries(t.frames._frames).filter(([,f]) => f.page === page))};};`,
    '@/collab/session': `const h=globalThis.__codeCollaboration; export const getCollabState=()=>h.state;
        export const onCollabState=fn=>{h.stateListeners.add(fn);return ()=>h.stateListeners.delete(fn);};
        export const collabPresence=()=>h.presence;`,
    '@/collab/surfaces': `const h=globalThis.__codeCollaboration;export const livePeers=()=>h.peers;
        export const onLivePeers=fn=>{h.liveListeners.add(fn);return ()=>h.liveListeners.delete(fn);};
         export const selfClient=()=>10; export const currentHolding=()=>h.holding??null; export const reportHolding=value=>{h.holding=value;};`,
    '@/collab/where': `export const reportEditorPage=(...args)=>globalThis.__codeCollaboration.reports.push(args);`,
    '@/i18n': `export const t=(s,p={})=>s.replace(/\\{([^}]+)\\}/g,(_,k)=>p[k]??'');`,
    '@/vm/engine': `const h=globalThis.__codeCollaboration;export const targetById=id=>h.target?.id===id?h.target:id==='other'?{id:'other',blocks:{_blocks:{}},codeFiles:{files:[{id:'other-page'}],assign:{}}}:null;
        export const engine={vm:h.vm};`,
    './pageDoc': `const h=globalThis.__codeCollaboration;export const openDocs=()=>h.docs;
        export const onDocsChanged=fn=>{h.docListeners.add(fn);return ()=>h.docListeners.delete(fn);};`,
    '@/files/codeFiles': `export * from ${JSON.stringify(path.resolve(here, '../../files/codeFiles.ts').replaceAll('\\', '/'))};`
};
const {outputFiles} = await build({stdin: {contents: `export * from './collaboration'; export * from './watch';`,
    resolveDir: path.resolve(here, '..'), loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false,
    logLevel: 'silent', plugins: [{name: 'pure-collaboration', setup(builder) {
        builder.onResolve({filter: /.*/}, args => Object.hasOwn(mocks, args.path) ? {path: args.path, namespace: 'mock'} :
            args.namespace === 'mock' && path.isAbsolute(args.path) ? {path: args.path} : undefined);
        builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: mocks[args.path], loader: 'js'}));
    }}]});
const {canApplyCode, isCodeScriptHeld, mapCodePresence, attachCodeCollaboration, installDocWatch} =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
let checks = 0;
const test = (name, fn) => {fn(); checks++; console.log('ok', name);};
const gate = () => canApplyCode('sprite', 'page');
const block = (id, page = 'page', extra = {}) => {host.target.blocks._blocks[id] = {id, opcode: 'motion_movesteps', topLevel: true, parent: null, ...extra};
    host.target.codeFiles.assign[id] = page;};
block('root');
test('edit.blocks works independently of edit.code', () => {
    assert.equal(gate(), true); host.state.perms = ['edit.code']; assert.equal(gate(), false);
    host.state.perms = ['edit.blocks']; assert.equal(gate(), true);
});
test('joining/fatal cannot write; offline can retain/edit blocks', () => {
    host.state.joining = 'load'; assert.equal(gate(), false); host.state.joining = null;
    host.state.fatal = {}; assert.equal(gate(), false); host.state.fatal = null;
    host.state.status = 'offline'; assert.equal(gate(), true);
});
test('missing target/page never mutates or creates legacy metadata', () => {
    assert.equal(canApplyCode('gone', 'page'), false); assert.equal(canApplyCode('sprite', 'gone'), false);
    const pages = host.target.codeFiles; delete host.target.codeFiles;
    assert.equal(canApplyCode('sprite', 'main-sprite'), true); assert.equal(host.target.codeFiles, undefined);
    assert.equal(gate(), false); host.target.codeFiles = pages;
});
test('target, block, frame locks are live; unrelated page lock is ignored', () => {
    host.target.locked = true; assert.equal(gate(), false); host.target.locked = false;
    host.target.blocks._blocks.root.locked = true; assert.equal(gate(), false);
    host.target.blocks._blocks.root.locked = false;
    block('otherRoot', 'other', {locked: true}); assert.equal(gate(), true);
    host.target.frames._frames.f = {page: 'page', locked: true}; assert.equal(gate(), false);
    delete host.target.frames._frames.f;
});
test('holding/drag/procedure locks only apply to matching page identities', () => {
    host.peers = [{holding: {key: 'blocks:sprite/page', ids: ['root']}}]; assert.equal(gate(), false);
    host.peers[0].holding.key = 'blocks:other/page'; assert.equal(gate(), true);
    host.peers[0].holding.key = 'blocks:sprite'; assert.equal(gate(), false);
    host.peers[0].holding.ids = ['missing']; assert.equal(gate(), true);
    host.peers = [{drag: {key: 'blocks:sprite/page', kind: 'blocks', data: {blockId: 'root'}}}]; assert.equal(gate(), false);
    block('prototype', 'page', {opcode: 'procedures_prototype', mutation: {proccode: 'dance'}});
    host.peers = [{procEdit: {key: 'sprite\u0000dance', at: 1}}]; assert.equal(gate(), false);
    host.peers[0].procEdit.key = 'other\u0000dance'; assert.equal(gate(), true); host.peers = [];
});
test('script gates traverse descendants and shadows but ignore unrelated script locks', () => {
    block('free', 'page', {inputs: {}});
    block('child', 'page', {topLevel: false, parent: 'root', inputs: {SLOT: {block: 'reporter', shadow: 'shadow'}}});
    block('reporter', 'page', {topLevel: false, parent: 'child'});
    block('shadow', 'page', {topLevel: false, parent: 'child', shadow: true});
    host.target.blocks._blocks.root.next = 'child';
    host.peers = [{holding: {key: 'blocks:sprite/page', ids: ['shadow']}}];
    assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    assert.equal(canApplyCode('sprite', 'page', 'free'), true);
    assert.equal(canApplyCode('sprite', 'page', false), true);
    assert.equal(canApplyCode('sprite', 'page', 'missing'), false);
    host.target.frames._frames.scope = {page: 'page', blocks: ['child'], locked: true};
    host.peers = [];
    assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    assert.equal(canApplyCode('sprite', 'page', 'free'), true);
    delete host.target.frames._frames.scope;
    delete host.target.blocks._blocks.root.next;
});
test('ordered script lease resolves concurrent claims by time then client id', () => {
    host.holding = {key: 'blocks:sprite/page', ids: ['root'], at: 100};
    host.peers = [{clientId: 11, holding: {key: 'blocks:sprite/page', ids: ['root'], at: 100}}];
    assert.equal(canApplyCode('sprite', 'page', 'root'), true);
    host.peers[0].clientId = 9;
    assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    host.peers[0].holding.at = 101;
    assert.equal(canApplyCode('sprite', 'page', 'root'), true);
    host.peers[0].holding.at = 99;
    assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    host.holding = null; host.peers = [];
});
test('scoped locks and awareness update between calls without caching', () => {
    const target = host.target;
    const root = target.blocks._blocks.root;
    assert.equal(canApplyCode('sprite', 'page', 'root'), true);
    root.locked = true; assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    root.locked = false;
    host.peers = [{holding: {key: 'blocks:sprite/page', ids: ['root']}}];
    assert.equal(isCodeScriptHeld('sprite', 'page', 'root'), true);
    assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    host.peers = [{drag: {key: 'blocks:sprite/page', kind: 'blocks', data: {blockId: 'root'}}}];
    assert.equal(isCodeScriptHeld('sprite', 'page', 'root'), false);
    assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    host.peers = [{procEdit: {key: 'sprite\u0000dance'}}];
    root.inputs = {PROTO: {block: 'prototype'}};
    Object.assign(target.blocks._blocks.prototype, {topLevel: false, parent: 'root'});
    assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    host.peers = []; assert.equal(canApplyCode('sprite', 'page', 'root'), true);
    target.comments.attached = {id: 'attached', blockId: 'prototype'};
    target.frames._frames.attachedFrame = {id: 'attachedFrame', blocks: ['root']};
    for (const id of ['attached', 'attachedFrame']) {
        host.peers = [{drag: {key: 'blocks:sprite/page', kind: 'blocks', data: {blockId: id}}}];
        assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    }
    host.peers = []; delete target.comments.attached; delete target.frames._frames.attachedFrame;
    const room = host.state.room; host.state.room = null;
    target.blocks._blocks.prototype.locked = true;
    assert.equal(canApplyCode('sprite', 'page', 'root'), false, 'Offline scope still checks descendant locks');
    target.blocks._blocks.prototype.locked = false; host.state.room = room;
    delete root.inputs; Object.assign(target.blocks._blocks.prototype, {topLevel: true, parent: null});
});
test('exact page ownership, frame source fallback, and malformed graphs fail closed', () => {
    const target = host.target, root = target.blocks._blocks.root;
    target.codeFiles.files.reverse(); delete target.codeFiles.assign.root;
    assert.equal(canApplyCode('sprite', 'page', 'root'), true, 'Default page follows order, not array position');
    assert.equal(canApplyCode('sprite', 'other', 'root'), false);
    target.codeFiles.files.reverse(); target.codeFiles.assign.root = 'page';
    target.frames._frames.fallback = {id: 'fallback', blocks: ['gone', 'root'], locked: true};
    target.codeFiles.assign.fallback = 'deleted-page';
    assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    target.codeFiles.assign.fallback = 'other';
    assert.equal(canApplyCode('sprite', 'page', 'root'), true, 'Filed unrelated page frame is not in scope');
    delete target.codeFiles.assign.fallback; delete target.frames._frames.fallback;
    root.next = 'missing'; assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    root.next = 'otherRoot'; assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    root.next = 'root'; assert.equal(canApplyCode('sprite', 'page', 'root'), false);
    delete root.next;
    assert.equal(canApplyCode('sprite', 'page', 'shadow'), false, 'Detached shadow is not a script root');
    assert.equal(canApplyCode('sprite', 'unknown', 'root'), false);
    const pages = target.codeFiles; delete target.codeFiles;
    target.frames._frames.legacy = {id: 'legacy', blocks: ['root'], locked: true};
    assert.equal(canApplyCode('sprite', 'main-sprite', 'root'), false);
    delete target.frames._frames.legacy;
    assert.equal(canApplyCode('sprite', 'main-sprite', 'root'), true);
    assert.equal(target.codeFiles, undefined); target.codeFiles = pages;
});
const doc = {targetId: 'sprite', pageId: 'page', model: {}, scriptOf: id => id === 'root' ? {} : null};
const peer = (where, extra = {}) => ({clientId: 1, name: '<img src=x>', where, ...extra});
const where = {target: 'sprite', page: 'page', focus: 'blocks:sprite/page', pages: {}};
test('presence uses stable script id; invalid id falls back to page, never offsets', () => {
    const mapped = mapCodePresence([peer({...where, pages: {codemode: {target: 'sprite', page: 'page', script: 'root'}}},
        {pointer: {key: 'blocks:sprite/page', x: 123, y: 456}})], doc);
    assert.deepEqual(mapped, [{clientId: 1, name: '<img src=x>', script: 'root'}]);
    assert.equal(mapCodePresence([peer({...where, pages: {codemode: {target: 'sprite', page: 'page', script: 'gone'}}})], doc)[0].script, null);
    assert.deepEqual(mapCodePresence([peer(where)], doc), [{clientId: 1, name: '<img src=x>', script: null}]);
});
test('other target/page/costume/file presence does not invent a script', () => {
    for (const change of [{target: 'other'}, {page: 'other'}, {focus: 'costume:sprite/c'}, {file: 'file-id'},
        {pages: {codemode: {target: 'other', page: 'other', script: 'root'}}}])
        assert.deepEqual(mapCodePresence([peer({...where, ...change})], doc), []);
});
const timers = new Map(); let nextTimer = 0;
globalThis.window = {setTimeout: fn => {timers.set(++nextTimer, fn); return nextTimer;}, clearTimeout: id => timers.delete(id)};
const runTimers = () => {const list = [...timers.values()]; timers.clear(); list.forEach(fn => fn());};
globalThis.document = {createElement: () => ({style: {}, setAttribute() {}, remove() {this.removed = true;}})};
const callbacks = new Map(); const segments = new Set(); const states = new Set();
Object.assign(doc, {refreshLocks() {}, setEditable: value => {doc.editable = value;}, segmentAt: () => ({kind: 'script', topId: 'root'}),
    onSegmentsChanged: fn => {segments.add(fn); return () => segments.delete(fn);},
    onStateChanged: fn => {states.add(fn); return () => states.delete(fn);}});
const editor = {focused: true, getModel: () => doc.model, getPosition: () => ({lineNumber: 99, column: 88}),
    hasTextFocus() {return this.focused;}, updateOptions(options) {this.options = options;},
    addOverlayWidget(widget) {this.widget = widget;}, removeOverlayWidget() {this.widget = null;}};
for (const event of ['onDidChangeCursorPosition','onDidFocusEditorText','onDidBlurEditorText','onDidLayoutChange','onDidChangeModel'])
    editor[event] = fn => {callbacks.set(event, fn); return {dispose: () => callbacks.delete(event)};};
const presenceListeners = new Set();
host.presence = {getPeers: () => [peer(where)], onChange: fn => {presenceListeners.add(fn); return () => presenceListeners.delete(fn)}};
let visible = true;
let dispose;
test('attach publishes ids only, uses plain-text marker and rechecks permission', () => {
    dispose = attachCodeCollaboration(editor, doc, () => visible);
    assert.deepEqual(host.reports.at(-1), ['codemode', {target: 'sprite', page: 'page', script: 'root'}]);
    assert.equal(editor.widget.getDomNode().textContent, '<img src=x> 在此积木页');
    assert.equal(editor.options.readOnly, false);
    assert.equal(host.holding.key, 'blocks:sprite/page');
    assert.deepEqual(host.holding.ids, ['root']);
    assert.equal(typeof host.holding.at, 'number');
    host.state.perms = ['edit.code']; stateListeners.forEach(fn => fn());
    assert.equal(editor.options.readOnly, true); assert.equal(doc.editable, false);
    host.state.perms = ['edit.blocks']; stateListeners.forEach(fn => fn());
    host.peers = [{holding: {key: 'blocks:sprite/page', ids: ['root']}}]; liveListeners.forEach(fn => fn());
    assert.equal(editor.options.readOnly, false);
    assert.equal(canApplyCode('sprite', 'page', 'root'), false); host.peers = [];
});
test('hidden/blur release location; dispose unsubscribes and is idempotent', () => {
    visible = false; callbacks.get('onDidLayoutChange')(); assert.deepEqual(host.reports.at(-1), ['codemode', null]);
    assert.equal(editor.widget.getDomNode().style.display, 'none');
    assert.equal(host.holding, null, 'Hidden view releases its script lease');
    visible = true; callbacks.get('onDidFocusEditorText')();
    host.holding = {key: 'paint:elsewhere', ids: ['foreign']};
    visible = false; callbacks.get('onDidBlurEditorText')();
    assert.deepEqual(host.holding, {key: 'paint:elsewhere', ids: ['foreign']}, 'Do not release another surface lease');
    dispose(); dispose(); assert.equal(editor.widget, null);
    assert.equal(stateListeners.size + liveListeners.size + presenceListeners.size + segments.size + states.size + callbacks.size, 0);
});
const docs = (id, visible, dirty = false) => ({targetId: id, pageId: id === 'sprite' ? 'page' : 'other-page', visible, unappliedCount: dirty ? 1 : 0, stale: false, refreshed: 0,
    declarationsCurrent: () => true, refresh() {this.refreshed++; this.stale = false;}});
const dirty = docs('sprite', false, true), clean = docs('sprite', false), other = docs('other', true);
host.docs = [dirty, clean, other]; installDocWatch();
vm.emit('TARGET_BLOCKS_CHANGED', 'sprite', ['remote', {changed: ['root'], removed: []}]);
await Promise.resolve();
test('remote event refreshes hidden dirty doc immediately; clean hidden stays stale; target is sampled', () => {
    assert.equal(dirty.refreshed, 1); assert.equal(clean.stale, true); assert.equal(other.refreshed, 0);
    runTimers(); assert.equal(dirty.refreshed, 1); assert.equal(other.refreshed, 0);
});
test('local scoped and global batches retain proper sampling', () => {
    vm.emit('TARGET_BLOCKS_CHANGED', 'other', ['update', {}]); runTimers(); assert.equal(other.refreshed, 1);
    vm.emit('PROJECT_CHANGED'); vm.emit('TARGET_BLOCKS_CHANGED', 'sprite', ['update', {}]); runTimers();
    assert.equal(other.refreshed, 2);
});
vm.emit('TARGET_BLOCKS_CHANGED', 'sprite', ['remote', {}]);
host.docs = []; docListeners.forEach(fn => fn()); await Promise.resolve();
test('watch teardown cancels queued remote batch and all VM/file listeners', () => {
    assert.equal(vm.listenerCount('TARGET_BLOCKS_CHANGED'), 0); assert.equal(vm.listenerCount('PROJECT_CHANGED'), 0);
    assert.equal(vm.listenerCount('targetsUpdate'), 0); assert.equal(fileListeners.size, 0); assert.equal(timers.size, 0);
});
console.log(`PASS ${checks} pure collaboration checks (no Y.Text / no remote character cursors)`);

if (process.argv.includes('--bench')) {
    // Actual exported gate, raw VM-shaped target; no editor/browser timing claims.
    const savedTarget = host.target, savedState = host.state;
    host.state = {...host.state, room: null};
    const oldOfflineGate = (target, root) => {
        const all = target.blocks._blocks;
        const roots = Object.values(all).filter(b => b.topLevel && !b.shadow &&
            (target.codeFiles.assign[b.id] ?? 'page') === 'page').map(b => b.id);
        const blocks = {}, pending = [...roots];
        while (pending.length) {
            const id = pending.pop(); if (!id || !all[id] || blocks[id]) continue;
            blocks[id] = all[id];
            pending.push(all[id].next);
            for (const input of Object.values(all[id].inputs ?? {})) pending.push(input.block, input.shadow);
        }
        const ids = new Set(), scope = [root];
        while (scope.length) {
            const id = scope.pop(); if (ids.has(id) || !blocks[id]) continue;
            ids.add(id); if (blocks[id].next) scope.push(blocks[id].next);
            for (const input of Object.values(blocks[id].inputs ?? {})) {
                if (input.block) scope.push(input.block); if (input.shadow) scope.push(input.shadow);
            }
        }
        const narrowed = Object.fromEntries(Object.entries(blocks).filter(([id]) => ids.has(id)));
        return !Object.values(narrowed).some(b => b.locked);
    };
    for (const size of [1000, 5001, 6185]) {
        const raw = {}, roots = [], assign = {};
        for (let i = 0; i < size; i++) {
            const id = `b${i}`, top = i % 5 === 0;
            if (top) {roots.push(id); assign[id] = 'page';}
            raw[id] = {id, opcode: 'motion_movesteps', topLevel: top, parent: top ? null : `b${i - 1}`,
                next: i + 1 < size && (i + 1) % 5 !== 0 ? `b${i + 1}` : null, inputs: {}};
        }
        let scans = 0;
        host.target = {id: 'sprite', codeFiles: {files: [{id: 'page', order: 0}], assign},
            blocks: {_blocks: raw}, comments: {}, frames: {_frames: {}}};
        const run = fn => {const start = performance.now();
            for (const root of roots) assert.equal(fn(root), true); return performance.now() - start;};
        run(root => canApplyCode('sprite', 'page', root));
        const scoped = run(root => canApplyCode('sprite', 'page', root));
        const baseline = run(root => oldOfflineGate(host.target, root));
        host.target.blocks._blocks = new Proxy(raw, {ownKeys(t) {scans++; return Reflect.ownKeys(t);}});
        run(root => canApplyCode('sprite', 'page', root)); const scopedScans = scans;
        console.log(`BENCH blocks=${size} roots=${roots.length} calls=${roots.length} old=${baseline.toFixed(2)}ms scoped=${scoped.toFixed(2)}ms rawScans=${roots.length}->${scopedScans}`);
        assert.equal(scopedScans, 0, 'Script permission checks must not enumerate the target graph');
    }
    host.target = savedTarget; host.state = savedState;
}

if (process.argv.includes('--browser')) {
    // Reuse only the existing browser/bootstrap helpers, NOT its full typing suite.
    process.env.GANDI_URL ||= 'http://localhost:5355/';
    process.env.COLLAB_URL ||= 'http://127.0.0.1:1275';
    assert.equal(new URL(process.env.GANDI_URL).port, '5355', 'Use isolated editor port 5355');
    assert.equal(new URL(process.env.COLLAB_URL).hostname, '127.0.0.1', 'Never test an online collaboration server');
    assert.equal(new URL(process.env.COLLAB_URL).port, '1275', 'Use isolated collaboration port 1275');
    const {launch, until} = await import('../../../../../tests/e2e/dev/fileProbe.mjs');
    let A; let B;
    try {
        A = await launch({name: 'm4-A', collab: true}); B = await launch({name: 'm4-B', collab: true});
        const stamp = Date.now();
        for (const [client, suffix] of [[A,'a'], [B,'b']]) await client.page.evaluate(async uid =>
            (await import(window.__appUrl('/src/collab/client/api.ts'))).signIn({uid,name:uid}), `m4-${suffix}-${stamp}`);
        const ids = await A.page.evaluate(async () => {
            const vm = window.__engine.vm; const target = vm.runtime.targets.find(t => !t.isStage && t.isOriginal);
            const pages = await import(window.__appUrl('/src/files/codeFiles.ts')); const pageId = pages.firstFileId(target.id);
            target.blocks.createBlock({id:'m4-move',opcode:'motion_movesteps',next:null,parent:null,shadow:false,topLevel:true,x:100,y:100,
                fields:{},inputs:{STEPS:{name:'STEPS',block:'m4-number',shadow:'m4-number'}}});
            target.blocks.createBlock({id:'m4-number',opcode:'math_number',next:null,parent:'m4-move',shadow:true,topLevel:false,
                fields:{NUM:{name:'NUM',value:'10'}},inputs:{}});
            pages.claim(target.id,pageId,['m4-move']);
            const api = (await import(window.__appUrl('/src/collab/client/api.ts'))).api;
            const session = await import(window.__appUrl('/src/collab/session.ts'));
            const room = await api.createRoom('m4-code-blocks'); await session.joinRoom(room.id);
            const invite = await api.createInvite(room.id,'editor');
            return {targetId:target.id,pageId,invite:invite.token};
        });
        await B.page.evaluate(async inv => {const api=(await import(window.__appUrl('/src/collab/client/api.ts'))).api;
            const room=await api.acceptInvite(inv);await (await import(window.__appUrl('/src/collab/session.ts'))).joinRoom(room);},ids.invite);
        assert.equal(await until(B.page, async ids => {const e=await import(window.__appUrl('/src/vm/engine.ts'));
            return !!e.targetById(ids.targetId)?.blocks.getBlock('m4-number');}, ids, 30000), true);
        await A.page.evaluate(async ids => {
            const monaco=await (await import(window.__appUrl('/src/files/monaco.ts'))).loadMonaco();
            const pd=await import(window.__appUrl('/src/codemode/pageDoc.ts'));
            (await import(window.__appUrl('/src/codemode/language.ts'))).registerDsl(monaco);
            window.__m4doc=pd.acquireDoc(monaco,ids.targetId,ids.pageId);
            const watch=await import(window.__appUrl('/src/codemode/watch.ts'));watch.installDocWatch();
            window.__m4visible=window.__m4doc.watchedBy(()=>true);
            window.__m4editor=monaco.editor.create(document.body.appendChild(document.createElement('div')),
                {model:window.__m4doc.model});
            await new Promise(r=>setTimeout(r,250));
        }, ids);
        const before = await A.page.evaluate(() => window.__m4doc.model.getValue());
        assert.match(before,/10/);
        await A.page.evaluate(() => {const d=window.__m4doc;const s=d.scriptOf('m4-move'); const range=d.rangeOf(s);
            d.model.pushEditOperations([], [{range,text:d.textOf(s).replace('10','37')}],()=>[]);d.flush();});
        assert.equal(await until(B.page, async ids => {const e=await import(window.__appUrl('/src/vm/engine.ts'));
            return String(e.targetById(ids.targetId).blocks.getBlock('m4-number').fields.NUM.value)==='37';}, ids,30000), true,
            'A code change must reach B blocks');
        await B.page.evaluate(async ids => {const e=await import(window.__appUrl('/src/vm/engine.ts'));const vm=e.engine.vm;
            // The exact VM listener used by a Blockly numeric-field event.
            vm.blockListenerForTarget(ids.targetId)({type:'change',blockId:'m4-number',element:'field',name:'NUM',newValue:'84'});
            await (await import(window.__appUrl('/src/collab/session.ts'))).flushCollab();},ids);
        assert.equal(await until(A.page, () => window.__m4doc.model.getValue().includes('84'), null,30000),true,
            'B block field event must refresh A text');
        assert.equal(A.errors.filter(e=>!e.includes('net::')).length,0, A.errors.join('\n'));
        console.log('PASS real isolated two-client A code → B blocks; B block event → A text (5355 / 1275)');
    } finally {
        await Promise.all([A?.browser.close(),B?.browser.close()]);
    }
}
