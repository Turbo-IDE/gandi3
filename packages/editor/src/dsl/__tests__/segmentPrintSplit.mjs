// node src/dsl/__tests__/segmentPrintSplit.mjs
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../../..', import.meta.url));
const bundle = async options => build({absWorkingDir: root, bundle: true, platform: 'node', format: 'esm',
    write: false, metafile: true, logLevel: 'silent', ...options});
const url = result => `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`;
const api = await import(url(await bundle({stdin: {contents: `export * as publicApi from './src/dsl/segments';
    export * as printApi from './src/dsl/segmentPrint'; export {compileDsl} from './src/dsl/compiler';`, resolveDir: root, loader: 'ts'}})));
const moved = ['CODE_MODE_PRINT', 'hashText', 'prepareSegmentComments', 'segmentBlocks', 'hashSegment', 'printPage',
    'printSegment', 'printSegmentOf', 'fingerprintSegmentOf', 'pageScripts'];
assert.deepEqual(Object.keys(api.publicApi).sort(), [...moved, 'compileSegment', 'diagnosePage', 'splitSegments'].sort());
for (const name of moved) assert.equal(api.publicApi[name], api.printApi[name], `${name} is an exact reexport`);
assert.equal('stable' in api.publicApi, false, 'private helper is not added to established public API');
const workerPath = 'src/codemode/print.worker.ts';
const workerText = readFileSync(path.join(root, workerPath), 'utf8');
const workerBundle = await bundle({entryPoints: [workerPath]});
const previousGraph = await bundle({stdin: {contents: workerText.replace("'../dsl/segmentPrint'", "'../dsl/segments'"),
    resolveDir: path.join(root, 'src/codemode'), loader: 'ts'}});
const inputs = Object.keys(workerBundle.metafile.inputs).sort();
for (const forbidden of ['compiler.ts', 'parser.ts', 'layout.ts', 'selfcheck.ts', 'segments.ts', 'moreDataTypesParse.ts']) {
    assert.equal(inputs.some(input => input.endsWith(`/${forbidden}`)), false, `worker must not load ${forbidden}`);
}
assert.ok(inputs.some(input => input.includes('/acorn/')), 'printer still needs Acorn (not DSL parser)');
const removed = Object.keys(previousGraph.metafile.inputs).filter(input => !inputs.includes(input) && input !== '<stdin>').sort();
assert.deepEqual(removed, ['src/dsl/compiler.ts', 'src/dsl/layout.ts', 'src/dsl/parser.ts', 'src/dsl/segments.ts',
    'src/dsl/sugar/moreDataTypesParse.ts']);
const removedBytes = removed.reduce((sum, input) => sum + previousGraph.metafile.inputs[input].bytes, 0);
console.log(JSON.stringify({runtimeInputs: inputs, removedRuntimeInputs: removed, removedSourceBytes: removedBytes,
    addedRuntimeInput: 'src/dsl/segmentPrint.ts', addedSourceBytes: workerBundle.metafile.inputs['src/dsl/segmentPrint.ts'].bytes}));
const makeSource = count => {
    const blocks = {};
    for (let i = 0; i < count; i++) blocks[`b${i}`] = {id: `b${i}`, opcode: 'demo_move',
        fields: {X: {name: 'X', value: `left-${i}`}}, inputs: {}, next: i + 1 < count ? `b${i + 1}` : null,
        parent: i ? `b${i - 1}` : null, shadow: false, topLevel: !i, x: 0, y: 0};
    return {blocks, schema: {demo_move: {shape: 'command', fields: {X: {}}, inputs: {}, parameters: ['X'],
        category: 'demo', extension: {id: 'demo'}}}, context: {stage: [{id: 'unused', name: 'unused', type: '', value: 17}]},
        compile: {procedureBlocks: blocks, broadcasts: {message: 'broadcast-id'}}};
};
const runWorker = async (result, requests) => {
    const worker = new Worker(`const {parentPort} = require('node:worker_threads');
        globalThis.self = {postMessage: value => parentPort.postMessage(value)};
        import(${JSON.stringify(url(result))}).then(() => parentPort.on('message', data => self.onmessage({data})));`, {eval: true});
    try {
        return await Promise.all(requests.map(data => new Promise((resolve, reject) => {
            const onMessage = message => {if (message.id !== data.id) return; worker.off('message', onMessage); resolve(message);};
            worker.on('message', onMessage); worker.once('error', reject); worker.postMessage(data);
        })));
    } finally {await worker.terminate();}
};
const options = {positions: false, namedExtensions: true};
const requests = [5001, 6185].map((count, id) => ({id, source: makeSource(count), options}));
const [current, previous] = await Promise.all([runWorker(workerBundle, requests), runWorker(previousGraph, requests)]);
assert.deepEqual(current, previous, 'real worker messages match previous public-path worker');
for (const request of requests) {
    assert.deepEqual(current[request.id], {id: request.id, page: api.publicApi.printPage(request.source, options)});
    assert.deepEqual(current[request.id].page, api.printApi.printPage(request.source, options));
    assert.equal(Object.keys(request.source.blocks).length, [5001, 6185][request.id], 'full graph retained');
}
let id = 0;
const compiled = api.compileDsl('define("predicate %s", (p) => { looks.say(p); });\n\nwhen.flagclicked(() => {\n    looks.say("a\\nb");\n    looks.say("end");\n});', {idFactory: () => `n${++id}`});
assert.deepEqual(compiled.diagnostics, []);
const page = {blocks: compiled.blocks, comments: compiled.comments ?? {}, frames: {}};
const full = api.printApi.printPage(page, options);
const roots = full.segments.filter(s => s.kind === 'script').map(s => s.topId);
page.frames.f = {id: 'f', title: 'Frame', blocks: roots, x: 0, y: 0, width: 300, height: 200};
page.comments.c = {id: 'c', blockId: roots[1], text: 'one\ntwo', x: null, y: null, width: 100, height: 100, minimized: false};
const framed = api.printApi.printPage(page, options);
const before = JSON.stringify(page);
for (const topId of roots) {
    const segment = framed.segments.find(s => s.kind === 'script' && s.topId === topId);
    const script = api.printApi.printSegmentOf(page, framed, topId, options);
    assert.equal(script.text, framed.text.slice(segment.start, segment.end));
    assert.deepEqual(script.map, framed.map.filter(m => m.start >= segment.start && m.end <= segment.end)
        .map(m => ({...m, start: m.start - segment.start, end: m.end - segment.start})));
    for (const opts of [{}, options, {...options, positions: true}, {...options, commentIndex: api.printApi.prepareSegmentComments(page.comments)}]) {
        const result = api.printApi.fingerprintSegmentOf(page, framed, topId, undefined, opts);
        assert.deepEqual(result.script, api.publicApi.printSegmentOf(page, framed, topId, opts));
        assert.deepEqual(api.publicApi.fingerprintSegmentOf(page, framed, topId, result.hash, opts), {hash: result.hash, script: null});
    }
}
assert.equal(JSON.stringify(page), before);
const hash = api.printApi.hashSegment(page.blocks, roots[1], page.comments);
page.comments.c.text = 'changed';
assert.notEqual(api.printApi.fingerprintSegmentOf(page, framed, roots[1], hash, options).hash, hash);
assert.equal(api.printApi.printSegment(page, 'missing'), null);
assert.deepEqual(api.publicApi.pageScripts(page.blocks), api.printApi.pageScripts(page.blocks));
const script = api.publicApi.printSegmentOf(page, framed, roots[1], options);
assert.ok(api.publicApi.compileSegment(script.text, {base: page.blocks, baseComments: page.comments, topId: roots[1]}).ok,
    'compile side still imports the relocated extraction/hash helpers');
console.log('segmentPrintSplit: exact public reexports, isolated runtime graph, actual worker 5001/6185 parity, frame maps/fingerprints/compile passed');
