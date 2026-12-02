import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Worker as NodeWorker} from 'node:worker_threads';
import {build} from 'esbuild';
import ts from 'typescript';

const root = new URL('../', import.meta.url);
const bundle = async (entry, options = {}) => (await build({entryPoints: [new URL(entry, root).pathname.replace(/^\/(\w:)/, '$1')],
    bundle: true, platform: 'node', write: false, logLevel: 'silent', ...options})).outputFiles[0].text;
const importBundle = async entry => import(`data:text/javascript;base64,${Buffer.from(await bundle(entry,
    {format: 'esm', define: {'import.meta.url': JSON.stringify(new URL(entry, root).href)}})).toString('base64')}`);
const workerCode = await bundle('src/codemode/check.worker.ts', {format: 'cjs'});
const bootstrap = `const {parentPort} = require('node:worker_threads'); global.self = {
    postMessage: value => parentPort.postMessage(value)};
${workerCode}
parentPort.on('message', data => self.onmessage({data}));`;
let workers = 0, posts = 0;
class WorkerAdapter {
    constructor() {
        workers++;
        this.worker = new NodeWorker(bootstrap, {eval: true});
        this.worker.on('message', data => this.onmessage?.({data}));
        this.worker.on('error', error => this.onerror?.(error));
    }
    postMessage(message) {posts++; this.worker.postMessage(message);}
    terminate() {void this.worker.terminate();}
}
global.Worker = WorkerAdapter;
const {startLargeCheckBatch, checkSourceSignature} = await importBundle('src/codemode/checkWorker.ts');
const {compileDsl, printPage, checkSegment} = await importBundle('src/dsl/index.ts');
const compiled = compileDsl(Array.from({length: 41}, (_, i) =>
    `when.flagclicked(() => { ${Array.from({length: 75}, () => `looks.say("${i}");`).join(' ')} });`).join('\n'));
assert.deepEqual(compiled.diagnostics, []);
const source = {blocks: compiled.blocks, comments: compiled.comments ?? {}, context: {stage: [], sprite: []},
    compile: {procedureBlocks: compiled.blocks}};
const page = printPage(source);
const declarations = page.segments.filter(s => s.kind === 'decl').map(s => page.text.slice(s.start, s.end)).join('\n');
const checks = page.segments.filter(s => s.kind === 'script').map(s => ({topId: s.topId, text: page.text.slice(s.start, s.end)}));
assert.equal(checks.length, 41);
assert.ok(Object.keys(source.blocks).length > 5000);
const before = JSON.stringify(source);
const results = await new Promise(resolve => startLargeCheckBatch(source, checks, declarations, resolve));
assert.deepEqual(results, checks.map(({topId, text}) => checkSegment(source, topId, text, declarations)));
assert.ok(results.every(result => result.status === 'ok'));
assert.equal(workers, 1); assert.equal(posts, 1); assert.equal(JSON.stringify(source), before);
// Real worker cancellation terminates and settles once, readonly, without changing source blocks.
let settled = 0;
const canceled = await new Promise(resolve => {
    const cancel = startLargeCheckBatch(source, checks, declarations, value => {settled++; resolve(value);});
    cancel(); cancel();
});
assert.equal(settled, 1); assert.ok(canceled.every(result => result.status === 'readonly'));
assert.equal(JSON.stringify(source), before);
// A silent worker hits the unchanged 30s deadline and settles every check readonly.
const realSetTimeout = global.setTimeout;
let deadline;
global.Worker = class {postMessage() {} terminate() {}};
global.setTimeout = (callback, milliseconds) => {assert.equal(milliseconds, 30000); deadline = callback; return 1;};
const timedOut = await new Promise(resolve => {startLargeCheckBatch(source, checks, declarations, resolve); deadline();});
assert.ok(timedOut.every(result => result.status === 'readonly'));
global.setTimeout = realSetTimeout;
// Structured-clone/send failures also settle rather than leaving a pending ticket.
global.Worker = class {postMessage() {throw new Error('DataCloneError');} terminate() {}};
const failed = await new Promise(resolve => startLargeCheckBatch(source, checks, declarations, resolve));
assert.ok(failed.every(result => result.status === 'readonly'));
global.Worker = WorkerAdapter;
// Full graph context participates in staleness, including off-page definitions and variable identity.
const signature = checkSourceSignature(source);
const changed = structuredClone(source);
changed.compile.procedureBlocks.offpage = {...Object.values(source.blocks)[0], id: 'offpage'};
assert.notEqual(checkSourceSignature(changed), signature);
changed.context.stage.push({id: 'remote', name: 'renamed', type: '', value: 0});
assert.notEqual(checkSourceSignature(changed), signature);

// Execute the actual scheduleCheck method with a small document harness, not a browser.
const docCode = fs.readFileSync(new URL('src/codemode/pageDoc.ts', root), 'utf8');
const method = docCode.slice(docCode.indexOf('    scheduleCheck(): void {'), docCode.indexOf('\n    dispose(): void {', docCode.indexOf('    scheduleCheck(): void {')));
const harness = ts.transpileModule(`class Harness {${method}}`, {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText;
const idleTasks = [];
let liveSource, workerCalls = 0, done, canceledTickets = 0, permission = true;
const declarationsSeen = [];
const Harness = new Function('idle', 'sourceOf', 'canonOf', 'checkSourceSignature', 'startLargeCheckBatch', 'canApplyCode', 'unprintable', 'checkSegment',
    `${harness}; return Harness;`)(fn => {idleTasks.push(fn); return idleTasks.length;}, () => liveSource, s => s.text,
    checkSourceSignature, (s, requests, aliases, callback) => {workerCalls++; declarationsSeen.push(aliases); done = callback; return () => {canceledTickets++;};},
    () => permission, () => {throw new Error('unexpected unprintable');}, () => {throw new Error('large page ran synchronous check');});
const makeDoc = () => Object.assign(new Harness(), {
    checking: 0, largeCheck: null, checkRun: null, disposed: false, broken: null, revision: 1,
    targetId: 'target', pageId: 'page', stats: {checks: 0}, checkListeners: [], touched: false, editable: true,
    list: checks.map(s => ({kind: 'script', ...s})), declarationsFor: () => 'actual_aliases', textOf: s => s.text,
    cacheRegions() {}, renderMarks() {}, refresh() {}, touch() {}, declarationFailure() {}, queueDrafts() {}, notifyState() {}
});
const runIdle = () => {const fn = idleTasks.shift(); assert.ok(fn); fn(() => 100);};
liveSource = structuredClone(source);
// Many small scripts on a >5000-block page must batch, never run checkSegment on the main thread.
for (let i = 0; i < 5001; i++) liveSource.blocks[`extra-${i}`] = {id: `extra-${i}`, opcode: 'text', shadow: true};
const doc = makeDoc(); doc.scheduleCheck(); runIdle();
assert.equal(workerCalls, 1); assert.equal(declarationsSeen[0], 'actual_aliases'); assert.ok(doc.largeCheck);
done(results); assert.deepEqual(doc.list.map(s => s.check), results);
// A remote context edit before watcher refresh invalidates every reply even when revision/text stay unchanged.
const stale = makeDoc(); stale.scheduleCheck(); runIdle();
liveSource.compile.procedureBlocks.remote = {id: 'remote', opcode: 'procedures_prototype'};
done(results); assert.ok(stale.list.every(s => !s.check)); assert.equal(stale.checkRun, null);
// Revision changes cancel old tickets and queue a fresh run.
runIdle(); stale.revision++; stale.scheduleCheck(); assert.equal(canceledTickets, 1);
// Disposal prevents both fresh reads and adoption.
const callback = done; stale.disposed = true; callback(results); assert.ok(stale.list.every(s => !s.check));
idleTasks.length = 0;
const locked = makeDoc(); locked.scheduleCheck(); runIdle(); permission = false; done(results);
assert.ok(locked.list.every(s => !s.check)); assert.equal(idleTasks.length, 0); permission = true;
const edited = makeDoc(); edited.scheduleCheck(); runIdle(); edited.list[0].text += '\n// local edit'; done(results);
assert.equal(edited.list[0].check, undefined); assert.ok(edited.list.slice(1).every(s => s.check));
idleTasks.length = 0;
const badDeclarations = makeDoc(); let declarationFailures = 0;
badDeclarations.declarationsFor = () => {throw Object.assign(new Error('binding failed'), {code: 'E_DECLARATION_CONTEXT'});};
badDeclarations.declarationFailure = () => {declarationFailures++;};
const warn = console.warn; console.warn = () => {};
badDeclarations.scheduleCheck(); runIdle(); console.warn = warn;
assert.equal(declarationFailures, 1); assert.equal(idleTasks.length, 0);
console.log('codemode actual worker batch/cancel/timeout and schedule context/permission/declaration cases passed');
