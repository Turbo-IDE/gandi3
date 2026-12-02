// node src/dsl/__tests__/segmentFingerprint.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({stdin: {contents: "export * from './index'; export * from './segments';",
    resolveDir: path.resolve(here, '..'), loader: 'ts'}, bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printPage, printSegment, printSegmentOf, hashSegment, fingerprintSegmentOf,
    prepareSegmentComments} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
let id = 0;
const compiled = compileDsl('define("predicate %s", (p) => { looks.say(p); });\n\nwhen.flagclicked(() => {\n    looks.say("a\\nb");\n    looks.say("end");\n});', {idFactory: () => `n${++id}`});
assert.deepEqual(compiled.diagnostics, []);
const page = {blocks: compiled.blocks, comments: compiled.comments ?? {}, frames: {}};
const options = {positions: false, namedExtensions: true};
const initial = printPage(page, options);
const roots = initial.segments.filter(s => s.kind === 'script').map(s => s.topId);
page.frames.f = {id: 'f', title: 'Frame', blocks: roots, x: 0, y: 0, width: 300, height: 200};
page.comments.c = {id: 'c', blockId: roots[1], text: 'line one\nline two', x: null, y: null, width: 100, height: 100, minimized: false};
const full = printPage(page, options);
const before = JSON.stringify(page);
for (const root of roots) {
    for (const opts of [{}, options, {...options, positions: true}, {...options, commentIndex: prepareSegmentComments(page.comments)}]) {
        const result = fingerprintSegmentOf(page, full, root, undefined, opts);
        assert.deepEqual(result.script, printSegmentOf(page, full, root, opts), 'default/options, names, framed text and map match');
        assert.equal(result.hash, hashSegment(page.blocks, root, page.comments));
        assert.equal(result.script.hash, result.hash);
        assert.deepEqual(fingerprintSegmentOf(page, full, root, result.hash, opts), {hash: result.hash, script: null});
        assert.deepEqual(fingerprintSegmentOf(page, full, root, 'caller supplied wrong hash', opts).script, result.script);
    }
}
assert.equal(JSON.stringify(page), before, 'source graph is unchanged');
const root = roots[1];
let previous = hashSegment(page.blocks, root, page.comments);
const changed = mutate => {
    mutate();
    const result = fingerprintSegmentOf(page, full, root, previous, {...options, commentIndex: prepareSegmentComments(page.comments)});
    assert.notEqual(result.hash, previous, 'in-place edit invalidates previous hash');
    assert.deepEqual(result.script, printSegmentOf(page, full, root, options), 'result describes current graph, not earlier identity');
    previous = result.hash;
};
changed(() => {page.comments.c.text = 'edited comment';});
changed(() => {page.comments.c.blockId = roots[0];});
changed(() => {page.blocks[root].mutation = {nested: {value: 1}};});
changed(() => {page.blocks[root].mutation.nested.value = 2;});
const say = Object.values(page.blocks).find(b => b.opcode === 'looks_say' && b.parent === root);
const literal = page.blocks[say.inputs.MESSAGE.block ?? say.inputs.MESSAGE.shadow];
changed(() => {Object.values(literal.fields)[0].value = 'edited field';});
changed(() => {literal.id += '-changed';});
// Root positions are excluded even when positions are printed; forcing printing keeps parity.
page.blocks[root].x = 500; page.blocks[root].y = 600;
assert.equal(fingerprintSegmentOf(page, full, root, previous, {positions: true}).hash, previous);
assert.deepEqual(fingerprintSegmentOf(page, full, root, undefined, {positions: true}).script,
    printSegmentOf(page, full, root, {positions: true}));
// No token/cache survives a call: removed/replaced roots and unknown top IDs are reread.
const saved = page.blocks[root];
changed(() => {delete page.blocks[root];});
assert.equal(fingerprintSegmentOf(page, full, root, undefined, options).script, null);
page.blocks[root] = saved;
assert.deepEqual(fingerprintSegmentOf(page, full, root, undefined, options).script, printSegmentOf(page, full, root, options));
assert.deepEqual(fingerprintSegmentOf(page, full, 'missing', undefined, options),
    {hash: hashSegment(page.blocks, 'missing', page.comments), script: null});
assert.equal(printSegment(page, 'missing'), null);
console.log('segmentFingerprint: passed default/options, names/frame maps, current hashes, comments, mutation, fields, ids, removal/replacement');
