import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles} = await build({entryPoints: ['src/codemode/checkWorker.ts'], bundle: true, platform: 'node', format: 'esm', write: false, define: {'import.meta.url': '"file:///test/checkWorker.js"'}});
const instances = [];
globalThis.Worker = class {
    constructor() { instances.push(this); }
    postMessage(data) { this.data = data; }
    terminate() { this.stopped = true; }
};
const {startLargeCheck} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const results = [];
startLargeCheck({}, 'hat', 'text', '', result => results.push(result));
instances[0].onmessage({data: {result: {topId: 'hat', status: 'ok'}}});
assert.equal(results[0].status, 'ok');
assert.equal(instances[0].stopped, true);
const cancel = startLargeCheck({}, 'hat', 'text', '', result => results.push(result));
cancel();
instances[1].onmessage({data: {result: {topId: 'hat', status: 'ok'}}});
assert.equal(results.length, 1);
startLargeCheck({}, 'hat', 'text', '', result => results.push(result));
instances[2].onmessage({data: {result: {topId: 'wrong', status: 'ok'}}});
assert.equal(results[1].status, 'readonly');
startLargeCheck({}, 'hat', 'text', '', result => results.push(result));
instances[3].onerror();
assert.equal(results[2].status, 'readonly');
console.log('checkWorker: success, cancellation, wrong-root and unavailable fail-closed passed');
