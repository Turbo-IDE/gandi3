import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {build} from 'esbuild';
const bundle = async entry => {
    const {outputFiles} = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false});
    return `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`;
};
const {printPage, compileSegment} = await import(await bundle('src/dsl/segments.ts'));
const source = {blocks: {b: {id: 'b', opcode: 'demo_move', fields: {X: {name: 'X', value: 'left'}}, inputs: {}, next: null, parent: null, shadow: false, topLevel: true, x: 0, y: 0}},
    schema: {demo_move: {shape: 'command', fields: {X: {}}, inputs: {}, parameters: ['X'], category: 'demo', extension: {id: 'demo'}}}};
const run = async (entry, data) => {
    const module = await bundle(entry);
    const worker = new Worker(`const {parentPort} = require('node:worker_threads'); globalThis.self = {postMessage: value => parentPort.postMessage(value)};
        import(${JSON.stringify(module)}).then(() => parentPort.on('message', data => self.onmessage({data})));`, {eval: true});
    try {
        return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('worker timed out')), 10000);
            worker.once('message', result => {clearTimeout(timer); resolve(result);});
            worker.once('error', error => {clearTimeout(timer); reject(error);});
            worker.postMessage(data);
        });
    } finally {await worker.terminate();}
};
const options = {positions: false, namedExtensions: true};
const printed = await run('src/codemode/print.worker.ts', {source, options});
assert.deepEqual(printed.page, printPage(source, options));
const compileOptions = {base: source.blocks, topId: 'b', declarations: '', schema: source.schema};
const compiled = await run('src/codemode/compile.worker.ts', {text: printed.page.text, options: compileOptions});
assert.deepEqual(compiled.result, compileSegment(printed.page.text, compileOptions));
assert.equal(compiled.result.ok, true);
console.log('pageWorkersReal: real print/compile workers match pure results and preserve named extension fields');
