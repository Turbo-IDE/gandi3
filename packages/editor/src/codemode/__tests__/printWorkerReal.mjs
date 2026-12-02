import assert from 'node:assert/strict';
import {Worker as NodeWorker} from 'node:worker_threads';
import {build} from 'esbuild';
const bundle = async (entry, define) => {
    const {outputFiles} = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, define});
    return `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`;
};
const workerModule = await bundle('src/codemode/print.worker.ts');
const {printPage} = await import(await bundle('src/dsl/segments.ts'));
const workers = [];
const terminations = [];
globalThis.Worker = class {
    constructor() {
        workers.push(this);
        this.native = new NodeWorker(`const {parentPort} = require('node:worker_threads'); globalThis.self = {postMessage: value => parentPort.postMessage(value)};
            import(${JSON.stringify(workerModule)}).then(() => parentPort.on('message', data => self.onmessage({data})));`, {eval: true});
        this.native.on('message', data => this.onmessage?.({data}));
        this.native.on('error', error => this.onerror?.(error));
        this.native.on('messageerror', error => this.onmessageerror?.(error));
    }
    postMessage(data) {this.native.postMessage(data);}
    terminate() {terminations.push(this.native.terminate());}
};
const {printLargePage, warmPrintWorker, releasePrintWorker} = await import(await bundle('src/codemode/printWorker.ts', {
    'import.meta.url': '"file:///test/printWorker.js"', 'import.meta.hot': 'undefined'
}));
const makeSource = count => {
    const blocks = {};
    for (let i = 0; i < count; i++) blocks[`b${i}`] = {id: `b${i}`, opcode: 'demo_move', fields: {X: {name: 'X', value: `left-${i}`}}, inputs: {},
        next: i + 1 < count ? `b${i + 1}` : null, parent: i ? `b${i - 1}` : null, shadow: false, topLevel: !i, x: 0, y: 0};
    return {blocks, schema: {demo_move: {shape: 'command', fields: {X: {}}, inputs: {}, parameters: ['X'], category: 'demo', extension: {id: 'demo'}}}};
};
const source = makeSource(5001);
const other = makeSource(2);
const options = {positions: false, namedExtensions: true};
try {
    assert.equal(warmPrintWorker(), true);
    const coldStart = performance.now();
    const [first, concurrent] = await Promise.all([printLargePage(source, options), printLargePage(other, options)]);
    const coldMs = performance.now() - coldStart;
    assert.deepEqual(first, printPage(source, options));
    assert.deepEqual(concurrent, printPage(other, options));
    const warmStart = performance.now();
    const warm = await printLargePage(source, options);
    const warmMs = performance.now() - warmStart;
    assert.deepEqual(warm, first);
    assert.equal(workers.length, 1);
    const controller = new AbortController();
    const cancelled = printLargePage(source, options, controller.signal);
    const sibling = printLargePage(other, options);
    controller.abort();
    assert.equal(await cancelled, null);
    assert.equal(await sibling, null);
    assert.deepEqual(await printLargePage(other, options), printPage(other, options));
    assert.equal(workers.length, 2);
    console.log(`printWorkerReal: actual Node worker 5001-block output equality, concurrent isolation, reuse, abort/restart passed (cold ${coldMs.toFixed(1)}ms, warm ${warmMs.toFixed(1)}ms)`);
} finally {
    releasePrintWorker();
    await Promise.all(terminations);
    delete globalThis.Worker;
}
