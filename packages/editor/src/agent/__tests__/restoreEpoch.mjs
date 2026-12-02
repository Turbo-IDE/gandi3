// Isolated memory fixtures: no live VM, browser project, listener port, or disk bundle.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {build} from 'esbuild';

const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return {promise, resolve, reject}; };
const turn = () => new Promise(resolve => setImmediate(resolve));
const rows = new Map();
const vm = new EventEmitter();
vm.runtime = new EventEmitter();
vm._projectProcessingUniqueId = 0;
let project = 'A', dirtySaves = 0, flushes = 0, serializations = 0, loads = 0;
let saveGate, thumbGate, validationGate, extensionGate, loadGate, storeGate;
let collab = {};
vm.saveProjectSb3 = async () => {
    serializations++;
    const value = project;
    if (saveGate) { const gate = saveGate; saveGate = undefined; await gate.promise; }
    return new Blob([value]);
};
vm.validateProject = async bytes => {
    if (validationGate) { const gate = validationGate; validationGate = undefined; await gate.promise; }
    if (new TextDecoder().decode(bytes) === 'invalid') throw new Error('Invalid project bytes');
};
vm.extensionManager = {
    _loadedExtensions: new Map(),
    getExtensionURLs: () => ({}),
    isExtensionLoaded(id) { return this._loadedExtensions.has(id); },
    async loadExtensionURL(url, _replace, options) {
        assert.equal(typeof options.guard, 'function');
        assert.ok(options.signal instanceof AbortSignal);
        options.guard();
        if (extensionGate) { const gate = extensionGate; extensionGate = undefined; await gate.promise; }
        options.guard();
        this._loadedExtensions.set(url, true);
    }
};
const replace = value => {
    vm._projectProcessingUniqueId++;
    vm.emit('PROJECT_LOADING');
    project = value;
    vm.emit('PROJECT_LOADED');
};
const engine = {
    vm,
    // 版本历史按文件存（history/local.ts）：project.json 就是原来 sb3 的那几个字节
    async snapshotFiles() { return {'project.json': new Uint8Array(await (await vm.saveProjectSb3()).arrayBuffer())}; },
    captureStage: () => thumbGate ? 'memory-thumb' : null,
    async loadProject(bytes) {
        loads++;
        const token = ++vm._projectProcessingUniqueId;
        vm.emit('PROJECT_LOADING');
        project = new TextDecoder().decode(bytes);
        vm.extensionManager._loadedExtensions.clear();
        if (loadGate) { const gate = loadGate; loadGate = undefined; await gate.promise; }
        if (vm._projectProcessingUniqueId === token) vm.emit('PROJECT_LOADED');
    }
};
globalThis.__restoreEpochFixture = {engine, collab: () => collab, flush: () => { flushes++; }};
globalThis.fetch = async () => {
    const gate = thumbGate;
    thumbGate = undefined;
    if (gate) await gate.promise;
    return {blob: async () => new Blob(['thumb'])};
};
globalThis.document = {hidden: false};
globalThis.localStorage = {getItem: () => '5', setItem: () => {}};
let tick = () => {};
globalThis.window = {setInterval: fn => { tick = fn; return 1; }, clearInterval: () => {},
    // 自动存是「停手之后」：改动排一个 setTimeout，测试手动 tick() 当作时间到了
    setTimeout: fn => { tick = fn; return 1; }, clearTimeout: () => {}};
const db = {transaction() {
    let aborted = false;
    const transaction = {
        abort() { aborted = true; queueMicrotask(() => transaction.onabort?.()); },
        objectStore() {
            const request = (result, mutation) => {
                const req = {result};
                const finish = () => { if (aborted) return; mutation?.(); req.onsuccess?.(); transaction.oncomplete?.(); };
                const gate = mutation && storeGate;
                if (gate) { storeGate = undefined; void gate.promise.then(finish); }
                else queueMicrotask(finish);
                return req;
            };
            return {get: id => request(rows.get(id)), getAll: () => request([...rows.values()]),
                put: row => request(row.id, () => rows.set(row.id, row)),
                delete: id => request(undefined, () => rows.delete(id))};
        }
    };
    return transaction;
}};
globalThis.indexedDB = {open() { const request = {result: db}; queueMicrotask(() => request.onsuccess()); return request; }};
const result = await build({stdin: {contents: `export * from './src/restore/store.ts'; export * from './src/agent/operation.ts';`, resolveDir: process.cwd()},
    bundle: true, write: false, platform: 'node', format: 'esm', plugins: [{name: 'fixture', setup(b) {
        b.onResolve({filter: /^@\/(vm\/engine|i18n|collab\/session|paint2\/ui\/editorSync|agent\/virtualFiles)$/}, args => ({path: args.path, namespace: 'fixture'}));
        b.onResolve({filter: /^\.\/virtualFiles$/}, () => ({path: '@/agent/virtualFiles', namespace: 'fixture'}));
        b.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({contents:
            args.path === '@/i18n' ? 'export const t = s => s;' :
            args.path === '@/vm/engine' ? 'export const engine = globalThis.__restoreEpochFixture.engine;' :
            args.path === '@/collab/session' ? 'export const getCollabState = globalThis.__restoreEpochFixture.collab;' :
            args.path === '@/agent/virtualFiles' ? 'export class FileError extends Error { constructor(code,message,path,details){super(message);this.code=code;this.path=path;this.details=details;} }' :
            'export const flushEditors = globalThis.__restoreEpochFixture.flush;'}));
    }}]});
const api = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
api.setProjectNameSource(() => project);
const point = (id, bytes = id, extensions) => rows.set(id, {id, kind: 'manual', label: id, project: id, at: 1,
    blob: new Blob([bytes]), thumb: null, size: bytes.length, extensions});
const assertCode = code => error => error.code === code;
const complete = async id => {
    for (let i = 0; i < 30; i++) {
        const status = api.listRestoreOperations().find(value => value.operationId === id);
        if (['completed', 'failed', 'cancelled', 'superseded'].includes(status?.phase)) return status;
        await turn();
    }
    assert.fail('Restore operation did not settle');
};

// Queue ownership is the generation at enqueue, not the project after earlier work finishes.
{
    const gate = deferred(); saveGate = gate;
    const first = api.saveRestorePoint('manual', 'first'); first.catch(() => {});
    await turn();
    const queued = api.saveRestorePoint('manual', 'queued'); queued.catch(() => {});
    const previous = serializations;
    replace('B'); gate.resolve();
    await assert.rejects(first, assertCode('E_CANCELLED'));
    await assert.rejects(queued, assertCode('E_PROJECT_CHANGED'));
    assert.equal(serializations, previous, 'old queued save must not serialize B');
    assert.equal([...rows.values()].filter(row => ['first', 'queued'].includes(row.label)).length, 0);
}
// A late thumbnail cannot mix A bytes with B metadata or clear B's dirty autosave marker.
{
    api.startAutoRestorePoints();
    const gate = deferred(); thumbGate = gate;
    const saving = api.saveRestorePoint('manual', 'late-thumb'); saving.catch(() => {});
    await turn(); replace('C'); vm.runtime.emit('PROJECT_CHANGED'); gate.resolve();
    await assert.rejects(saving);
    // 屏障用 ai：内容和刚才的自动版本一样时会并到它身上，手动的会把它升成手动、就找不到 auto 了
    tick(); await api.saveRestorePoint('ai', 'autosave-barrier');
    assert.ok([...rows.values()].some(row => row.kind === 'auto' && row.project === 'C'));
    dirtySaves++;
}
// A cancelled request aborts its uncommitted IDB mutation, not just its returned Promise.
{
    const gate = deferred(); storeGate = gate;
    const request = api.createOperation();
    const saving = api.saveRestorePoint('manual', 'cancelled-store', request); saving.catch(() => {});
    await turn(); request.cancel('timeout'); gate.resolve();
    await assert.rejects(saving); request.dispose();
    assert.equal([...rows.values()].some(row => row.label === 'cancelled-store'), false);
}
// Refuse invalid bytes or unacknowledged/non-transport requests before replacing anything.
{
    point('invalid', 'invalid');
    const request = api.createResponseOperation();
    const previous = loads;
    await assert.rejects(api.prepareRestore('invalid', request), /Invalid project/);
    request.dispose(); assert.equal(loads, previous);
    const ordinary = api.createOperation();
    await assert.rejects(Promise.resolve().then(() => api.prepareRestore('C', ordinary)), assertCode('E_RESPONSE_HANDOFF'));
    ordinary.dispose();
}
// Exactly validated bytes and backup are prepared; response acknowledgement precedes reset.
{
    point('restored-A', 'restored-A');
    const request = api.createResponseOperation();
    const previous = loads;
    const receipt = await api.prepareRestore('restored-A', request);
    assert.equal(receipt.accepted, true); assert.equal(receipt.completed, false);
    assert.equal(receipt.validation, 'validated'); assert.equal(loads, previous);
    assert.ok(rows.has(receipt.backup.id));
    let responseQueued = false;
    const observe = api.onProjectOperationChange(() => assert.ok(responseQueued, 'reset cannot precede accepted response'));
    responseQueued = true; request.acknowledgeResponse(); request.dispose();
    const status = await complete(receipt.operationId); observe();
    assert.equal(status.phase, 'completed'); assert.equal(status.completed, true);
    assert.equal(status.projectReplacementStarted, true); assert.equal(project, 'restored-A');
    assert.equal(status.result.restored.id, 'restored-A');
}
// A response never sent/disposed, cancelled, or a collab join before load causes no late replacement.
for (const action of ['dispose', 'cancel', 'collab']) {
    point('never-' + action);
    const request = api.createResponseOperation();
    const receipt = await api.prepareRestore('never-' + action, request);
    const previous = loads;
    if (action === 'dispose') request.dispose();
    else if (action === 'cancel') { request.cancel('request timed out'); request.dispose(); }
    else { collab = {joining: 'load'}; request.acknowledgeResponse(); request.dispose(); }
    const status = await complete(receipt.operationId);
    assert.notEqual(status.phase, 'completed'); assert.equal(loads, previous);
    assert.equal(status.projectReplacementStarted, false);
    collab = {};
}
// A delayed validation cannot replace a later project.
{
    point('late-validation'); const request = api.createResponseOperation();
    const gate = deferred(); validationGate = gate;
    const preparing = api.prepareRestore('late-validation', request); preparing.catch(() => {});
    await turn(); const previous = loads; replace('human-project'); gate.resolve();
    await assert.rejects(preparing); request.dispose(); assert.equal(loads, previous);
}
// Extension await is cancelled at the replacement generation; late code cannot register into human project.
{
    point('extensions', 'extension-project', {extra: 'extra', second: 'second'});
    const gate = deferred(); extensionGate = gate;
    const request = api.createResponseOperation(); const receipt = await api.prepareRestore('extensions', request);
    request.acknowledgeResponse(); request.dispose(); await turn();
    assert.equal(api.listRestoreOperations().find(value => value.operationId === receipt.operationId).phase, 'reinstalling');
    replace('human-new'); vm.runtime.emit('PROJECT_CHANGED'); gate.resolve();
    const status = await complete(receipt.operationId);
    assert.equal(status.phase, 'superseded');
    assert.equal(vm.extensionManager.isExtensionLoaded('extra'), false);
    assert.equal(vm.extensionManager.isExtensionLoaded('second'), false);
    tick(); await api.saveRestorePoint('ai', 'dirty-barrier');
    assert.ok([...rows.values()].some(row => row.kind === 'auto' && row.project === 'human-new'));
}
// An edit synchronously after PROJECT_LOADED must stay dirty even before restore resumes.
{
    point('immediate-edit');
    const human = () => vm.runtime.emit('PROJECT_CHANGED');
    vm.once('PROJECT_LOADED', human);
    const request = api.createResponseOperation(); const receipt = await api.prepareRestore('immediate-edit', request);
    request.acknowledgeResponse(); request.dispose();
    assert.equal((await complete(receipt.operationId)).phase, 'completed');
    tick(); await api.saveRestorePoint('ai', 'immediate-dirty-barrier');
    assert.ok([...rows.values()].some(row => row.kind === 'auto' && row.project === 'immediate-edit'));
}
// Another load supersedes a pending replacement; late completion cannot report restored or reinstall.
{
    point('slow-load', 'slow-project', {late: 'late'});
    const gate = deferred(); loadGate = gate;
    const request = api.createResponseOperation(); const receipt = await api.prepareRestore('slow-load', request);
    request.acknowledgeResponse(); request.dispose(); await turn();
    replace('winner'); gate.resolve();
    const status = await complete(receipt.operationId);
    assert.equal(status.phase, 'superseded'); assert.equal(project, 'winner');
    assert.equal(vm.extensionManager.isExtensionLoaded('late'), false);
}
// UI API still resolves only after completed restore and does not re-run its old guard after intentional reset.
{
    point('ui', 'ui-project'); const source = api.createOperation();
    const result = await api.restoreTo('ui', () => source.check()); source.dispose();
    assert.equal(result.restored.id, 'ui'); assert.equal(project, 'ui-project');
}
assert.ok(flushes > 0 && dirtySaves > 0);
// Exercise the actual localMcp answer boundary using a memory socket, not a live server.
{
    const sockets = [];
    globalThis.__restoreBridgeFixture = {callTool: async (_method, args, context) => bridgeApi.prepareRestore(args.id, context)};
    class Socket {
        static OPEN = 1;
        constructor() { this.readyState = 1; this.sent = []; sockets.push(this); }
        send(text) {
            const message = JSON.parse(text);
            if (this.failResponse && message.type === 'response') throw new Error('socket queue failure');
            this.sent.push(message);
        }
        close() { this.readyState = 3; this.onclose?.({code: 1000}); }
        receive(message) { this.onmessage({data: JSON.stringify(message)}); }
    }
    globalThis.WebSocket = Socket;
    globalThis.window.setTimeout = () => 1;
    globalThis.window.clearTimeout = () => {};
    const bundled = await build({stdin: {contents: `export * from './src/restore/store.ts'; export * from './src/agent/operation.ts'; export * from './src/agent/localMcp.ts';`, resolveDir: process.cwd()},
        bundle: true, write: false, platform: 'node', format: 'esm', plugins: [{name: 'bridge-fixture', setup(b) {
            b.onResolve({filter: /^\.\/tools$/}, () => ({path: 'tools', namespace: 'fixture'}));
            // CLI 活动和积木特效与还原无关，只是 localMcp 引了它们
            b.onResolve({filter: /^\.\/(activity|blockFlash)$/}, args => ({path: args.path.slice(2), namespace: 'fixture'}));
            b.onResolve({filter: /^react$/}, () => ({path: 'react', namespace: 'fixture'}));
            b.onResolve({filter: /^@\/(vm\/engine|i18n|collab\/session|paint2\/ui\/editorSync|agent\/virtualFiles|ui\/toast)$/}, args => ({path: args.path, namespace: 'fixture'}));
            b.onResolve({filter: /^\.\/virtualFiles$/}, () => ({path: '@/agent/virtualFiles', namespace: 'fixture'}));
            b.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({contents:
                args.path === 'tools' ? 'export const callTool = (...args) => globalThis.__restoreBridgeFixture.callTool(...args); export const files = {observe: () => () => {}, list: async () => [], sourceList: () => []};' :
                args.path === 'activity' ? 'export const activityStart = () => 0; export const activityEnd = () => {}; export const activityTouched = () => {};' :
                args.path === 'blockFlash' ? 'export const captureBlocks = () => null; export const showBlockChanges = () => {};' :
                args.path === 'react' ? 'export const useSyncExternalStore = () => {};' :
                args.path === '@/i18n' ? 'export const t = s => s; export const tm = s => s;' :
                args.path === '@/vm/engine' ? 'export const engine = globalThis.__restoreEpochFixture.engine;' :
                args.path === '@/collab/session' ? 'export const getCollabState = globalThis.__restoreEpochFixture.collab;' :
                args.path === '@/ui/toast' ? 'export const toast = {error(){},warn(){},success(){}};' :
                args.path === '@/agent/virtualFiles' ? 'export class FileError extends Error { constructor(code,message,path,details){super(message);this.code=code;this.path=path;this.details=details;} }' :
                'export const flushEditors = globalThis.__restoreEpochFixture.flush;'}));
        }}]});
    const bridgeApi = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].contents).toString('base64'));
    bridgeApi.pairLocalMcp('a'.repeat(48));
    const socket = sockets.at(-1); socket.onopen();
    const pair = () => { const generation = bridgeApi.projectOperationState().generation; socket.receive({type: 'paired', generation, session: 'session'}); return generation; };
    point('bridge-success');
    socket.receive({type: 'request', id: 1, method: 'restore', args: {id: 'bridge-success'}, session: 'session', generation: pair()});
    for (let i = 0; i < 30 && !socket.sent.some(value => value.type === 'project-reset'); i++) await turn();
    const responseIndex = socket.sent.findIndex(value => value.type === 'response' && value.id === 1);
    const resetIndex = socket.sent.findIndex(value => value.type === 'project-reset');
    assert.ok(responseIndex >= 0 && resetIndex > responseIndex, 'actual localMcp must queue receipt before reset');
    assert.equal(socket.sent[responseIndex].result.completed, false);
    for (let i = 0; i < 30 && bridgeApi.listRestoreOperations().at(-1)?.phase !== 'completed'; i++) await turn();
    assert.equal(bridgeApi.listRestoreOperations().at(-1)?.phase, 'completed');
    point('bridge-failure'); socket.failResponse = true;
    const before = loads;
    socket.receive({type: 'request', id: 2, method: 'restore', args: {id: 'bridge-failure'}, session: 'session', generation: pair()});
    for (let i = 0; i < 30 && !['cancelled', 'failed'].includes(bridgeApi.listRestoreOperations().at(-1)?.phase); i++) await turn();
    assert.equal(loads, before, 'failed response queue must not initiate a replacement');
    bridgeApi.disconnectLocalMcp();
}
console.log('Restore epoch: queued backups, exact validation, transport response ordering, cancellation, guarded reinstall and UI completion passed');
