import assert from 'node:assert/strict';
import {build} from 'esbuild';
const timers = new Map();
let timerId = 0;
const nativeSetTimeout = globalThis.setTimeout;
const nativeClearTimeout = globalThis.clearTimeout;
const instances = [];
let constructorFails = false;
globalThis.Worker = class {
    constructor() {if (constructorFails) throw Error('unavailable'); instances.push(this); this.messages = [];}
    postMessage(data) {if (this.cloneFails) throw Error('DataCloneError'); this.messages.push(data);}
    terminate() {this.stopped = true;}
};
const {outputFiles} = await build({entryPoints: ['src/codemode/printWorker.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
    define: {'import.meta.url': '"file:///test/printWorker.js"', 'import.meta.hot': 'globalThis.testHot'}});
let dispose;
globalThis.testHot = {dispose: callback => {dispose = callback;}};
const {printLargePage, warmPrintWorker, releasePrintWorker} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
globalThis.setTimeout = (callback, ms) => {assert.equal(ms, 30000); const id = ++timerId; timers.set(id, callback); return id;};
globalThis.clearTimeout = id => timers.delete(id);
const reply = (worker, index, page) => worker.onmessage({data: {id: worker.messages[index].id, page}});
try {
    assert.equal(warmPrintWorker(), true);
    const source = {blocks: {}};
    const options = {base: source.blocks};
    const first = printLargePage(source, options);
    const second = printLargePage({}, {});
    const w = instances[0];
    assert.equal(instances.length, 1);
    // The private print-only wire envelope may be reduced; graph aliases and
    // the caller's complete acquisition source must remain unchanged.
    assert.equal(w.messages[0].source.blocks, source.blocks);
    assert.equal(w.messages[0].options.base, options.base);
    assert.deepEqual(source, {blocks: {}});
    assert.deepEqual(options, {base: source.blocks});
    const cloned = structuredClone(w.messages[0]);
    assert.equal(cloned.source.blocks, cloned.options.base);
    assert.notEqual(w.messages[0].id, w.messages[1].id);
    w.onmessage({data: {id: -1, page: 'wrong'}});
    w.onmessage({data: {page: 'missing-id'}});
    reply(w, 1, {text: 'second'});
    reply(w, 0, {text: 'first'});
    assert.deepEqual(await first, {text: 'first'});
    assert.deepEqual(await second, {text: 'second'});
    assert.equal(w.stopped, undefined);
    const doneController = new AbortController();
    const third = printLargePage({}, {}, doneController.signal);
    reply(w, 2, {text: 'third'});
    doneController.abort();
    assert.deepEqual(await third, {text: 'third'});
    assert.equal(w.stopped, undefined);
    const abortController = new AbortController();
    const aborted = printLargePage({}, {}, abortController.signal);
    const sibling = printLargePage({}, {});
    const stale = w.onmessage;
    const staleError = w.onerror;
    abortController.abort();
    assert.equal(await aborted, null);
    assert.equal(await sibling, null);
    assert.equal(w.stopped, true);
    const fresh = printLargePage({}, {});
    const w2 = instances[1];
    stale({data: {id: w2.messages[0].id, page: 'stale-generation'}});
    staleError();
    reply(w2, 0, {text: 'fresh'});
    assert.deepEqual(await fresh, {text: 'fresh'});
    assert.equal(w2.stopped, undefined);
    // Stale response from a completed request cannot complete a later request.
    const later = printLargePage({}, {});
    const [lateTimeout] = timers.values();
    reply(w2, 0, {text: 'stale-request'});
    reply(w2, 1, {text: 'later'});
    assert.deepEqual(await later, {text: 'later'});
    lateTimeout(); // Timeout already dispatched before clearTimeout must not kill a warm worker.
    assert.equal(w2.stopped, undefined);
    const cloneSibling = printLargePage({}, {});
    w2.cloneFails = true;
    assert.equal(await printLargePage({}, {}), null);
    w2.cloneFails = false;
    reply(w2, 2, {text: 'clone-sibling'});
    assert.deepEqual(await cloneSibling, {text: 'clone-sibling'});
    const afterClone = printLargePage({}, {});
    reply(w2, 3, {text: 'clone-recovered'});
    assert.deepEqual(await afterClone, {text: 'clone-recovered'});
    const printError = printLargePage({}, {});
    w2.onmessage({data: {id: w2.messages[4].id, error: true}});
    assert.equal(await printError, null);
    assert.equal(w2.stopped, undefined);
    for (const event of ['onerror', 'onmessageerror']) {
        const pending = printLargePage({}, {});
        const other = printLargePage({}, {});
        instances.at(-1)[event]();
        assert.equal(await pending, null);
        assert.equal(await other, null);
    }
    const timeout = printLargePage({}, {});
    const timeoutSibling = printLargePage({}, {});
    const [timeoutCallback] = timers.values();
    timeoutCallback();
    assert.equal(await timeout, null);
    assert.equal(await timeoutSibling, null);
    assert.equal(instances.at(-1).stopped, true);
    const alreadyAborted = new AbortController(); alreadyAborted.abort();
    const count = instances.length;
    assert.equal(await printLargePage({}, {}, alreadyAborted.signal), null);
    assert.equal(instances.length, count);
    constructorFails = true;
    assert.equal(await printLargePage({}, {}), null);
    assert.equal(warmPrintWorker(), false);
    constructorFails = false;
    const hmrPending = printLargePage({}, {});
    dispose();
    assert.equal(await hmrPending, null);
    assert.equal(instances.at(-1).stopped, true);
    assert.equal(timers.size, 0);
    console.log('printWorker: reuse, cross IDs, aliases, stale generations, abort races, sibling fail-close, clone/error/messageerror/timeout, lifecycle and HMR passed');
} finally {
    releasePrintWorker();
    globalThis.setTimeout = nativeSetTimeout;
    globalThis.clearTimeout = nativeClearTimeout;
    delete globalThis.Worker;
    delete globalThis.testHot;
}
