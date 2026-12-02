// Execute the real worker module off-thread and compare its result to the pure checker.
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {build} from 'esbuild';
const bundle = async entry => {
    const {outputFiles} = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false});
    return `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`;
};
const workerModule = await bundle('src/codemode/check.worker.ts');
const {checkSegment} = await import(await bundle('src/dsl/selfcheck.ts'));
const source = {blocks: {b: {id: 'b', opcode: 'demo_move', fields: {X: {name: 'X', value: 'left'}, Y: {name: 'Y', value: 'right'}}, inputs: {}, next: null, parent: null, shadow: false, topLevel: true, x: 0, y: 0}},
    schema: {demo_move: {shape: 'command', fields: {X: {}, Y: {}}, inputs: {}, parameters: ['Y', 'X'], category: 'demo', extension: {id: 'demo'}}}};
const text = 'demo.move({ X: "left", Y: "right" });';
const expected = checkSegment(source, 'b', text, '');
const worker = new Worker(`const {parentPort} = require('node:worker_threads');
    globalThis.self = {postMessage: value => parentPort.postMessage(value)};
    import(${JSON.stringify(workerModule)}).then(() => parentPort.on('message', data => self.onmessage({data}))).catch(error => {throw error;});`, {eval: true});
try {
    const actual = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('real worker timed out')), 10000);
        worker.once('message', result => {clearTimeout(timer); resolve(result);});
        worker.once('error', error => {clearTimeout(timer); reject(error);});
        worker.postMessage({source, topId: 'b', text, declarations: ''});
    });
    assert.deepEqual(actual.result, expected);
    assert.equal(actual.result.status, 'ok', JSON.stringify(actual.result));
    console.log('checkWorkerReal: real off-thread checker matches synchronous result with reversed extension schema');
} finally { await worker.terminate(); }
