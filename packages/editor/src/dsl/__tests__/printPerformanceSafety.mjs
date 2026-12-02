// Pure printer regressions + opt-in synthetic 6,185-block benchmark (no browser/files generated).
// node src/dsl/__tests__/printPerformanceSafety.mjs [--benchmark]
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {printDsl, printDslWithRanges, printPage, printSegmentOf} =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const block = (id, opcode, extra = {}) => ({id, opcode, parent: null, next: null, inputs: {}, fields: {},
    shadow: false, topLevel: false, ...extra});
const synthetic = (count = 6185) => {
    const blocks = {};
    for (let i = 0; i < count; i++) blocks[`b${i}`] = block(`b${i}`, 'looks_say', {topLevel: i % 25 === 0,
        parent: i % 25 ? `b${i - 1}` : null, next: (i + 1) % 25 && i + 1 < count ? `b${i + 1}` : null,
        fields: {MESSAGE: {name: 'MESSAGE', value: `synthetic-${i}`}}, x: 0, y: i});
    return {blocks};
};
const options = {positions: false, namedExtensions: true};
const page = synthetic();
const full = printPage(page, options);
for (const topId of ['b0', 'b2500', 'b6175']) {
    const segment = full.segments.find(s => s.topId === topId);
    const bounded = printSegmentOf(page, full, topId, options);
    assert.equal(bounded.text, full.text.slice(segment.start, segment.end));
    assert.deepEqual(bounded.map, full.map.filter(m => m.start >= segment.start && m.end <= segment.end)
        .map(m => ({...m, start: m.start - segment.start, end: m.end - segment.start})));
}
const chars = Array.from({length: 32}, (_, i) => String.fromCharCode(0xfdd0 + i));
const check = (source, opts = {}) => {
    const printed = printDslWithRanges(source.blocks, source.comments ?? {}, source.frames ?? {}, source.schema,
        source.context ?? {}, {...options, ...opts});
    assert.equal(printed.text, printDsl(source.blocks, false, source.comments ?? {}, source.frames ?? {}, source.schema,
        source.context ?? {}, {...options, ...opts}), 'range markers never damage generated text');
    return printed;
};
// Existing raw-field/comment collisions, including exhaustion, retain their text exactly.
for (const text of [chars.slice(0, 3).join(''), chars.join('')]) {
    const source = {blocks: {say: block('say', 'looks_say', {topLevel: true,
        fields: {MESSAGE: {name: 'MESSAGE', value: text}}})},
    comments: {note: {id: 'note', text, x: 0, y: 0, width: 100, height: 100}}};
    const result = check(source);
    if (text.length === 3) assert.ok(result.segments.length);
    else assert.deepEqual(result.segments, [], 'all 32 occupied: existing no-map fallback');
}
// Names/signatures elsewhere in the full table must still reserve identifiers for bounded printing.
{
    const blocks = {set: block('set', 'data_setvariableto', {topLevel: true,
        fields: {VARIABLE: {name: 'VARIABLE', value: 'p', id: 'v'}},
        inputs: {VALUE: {name: 'VALUE', block: 'n', shadow: 'n'}}}),
    n: block('n', 'math_number', {parent: 'set', shadow: true, fields: {NUM: {name: 'NUM', value: '1'}}}),
    proto: block('proto', 'procedures_prototype', {shadow: true, mutation: {argumentnames: '["p"]'}})};
    const source = {blocks, context: {sprite: [{id: 'v', name: 'p', type: '', value: 0}]}};
    const result = check(source, {only: ['set']});
    assert.equal(result.identifiers.v, 'p2', 'unprinted procedure parameters still reserve names');
}
// Collisions in nested declaration payloads were invisible to raw-string scanning.
{
    const text = chars.slice(0, 3).join('');
    const source = {blocks: {set: block('set', 'data_setvariableto', {topLevel: true,
        fields: {VARIABLE: {name: 'VARIABLE', value: 'v', id: 'v'}}})},
    context: {sprite: [{id: 'v', name: 'v', type: '', value: {nested: [text]}}]}};
    const printed = check(source);
    assert.ok(printed.text.includes(text));
    assert.equal(printed.segments.length, 2);
    assert.equal(printed.statements.length, 1);
    for (const segment of printed.segments) assert.ok(printed.text.slice(segment.start, segment.end).length);
    // Irrelevant payloads cannot exhaust markers for a bounded segment.
    source.blocks.unprinted = block('unprinted', 'looks_say', {topLevel: true,
        fields: {MESSAGE: {name: 'MESSAGE', value: chars.join('')}}});
    assert.equal(check(source, {only: ['set']}).statements.length, 1);
}
// Frame color and anchored IDs are generated text too, not just fields/comments.
{
    const text = chars.slice(0, 3).join('');
    const id = `say-${text}`;
    const source = {blocks: {[id]: block(id, 'looks_say', {topLevel: true})},
        frames: {f: {id: 'f', title: 'frame', color: text, blocks: [id], x: 0, y: 0, width: 100, height: 100}}};
    const result = check(source, {anchors: true});
    assert.equal(result.segments.length, 2);
    assert.equal(result.statements.length, 1);
    assert.equal(result.statements[0].id, id);
}
// A call's Boolean return type must remain visible outside options.only.
{
    const source = {blocks: {
        condition: block('condition', 'control_if', {topLevel: true,
            inputs: {CONDITION: {name: 'CONDITION', block: 'call', shadow: null}}}),
        call: block('call', 'procedures_call_with_return', {parent: 'condition',
            mutation: {proccode: 'predicate', argumentids: '[]'}}),
        proto: block('proto', 'procedures_prototype', {shadow: true,
            mutation: {proccode: 'predicate', argumentnames: '[]', returntype: 'boolean'}})
    }};
    const result = check(source, {only: ['condition']});
    assert.equal(result.text.includes('Boolean('), false);
    delete source.blocks.proto;
    const procedures = {external: block('external', 'procedures_prototype', {shadow: true,
        mutation: {proccode: 'predicate', returntype: 'string'}})};
    assert.ok(check(source, {only: ['condition'], procedures}).text.includes('Boolean('));
}
// Partially rendered too-deep scripts discard their markers, not later healthy maps.
{
    const blocks = {good: block('good', 'looks_say', {topLevel: true, y: 1000})};
    for (let i = 0; i < 200; i++) {
        blocks[`if${i}`] = block(`if${i}`, 'control_if', {topLevel: i === 0,
            parent: i ? `if${i - 1}` : null,
            inputs: {SUBSTACK: {name: 'SUBSTACK', block: `say${i}`, shadow: null}}});
        blocks[`say${i}`] = block(`say${i}`, 'looks_say', {parent: `if${i}`, next: i < 199 ? `if${i + 1}` : null});
    }
    const result = printDslWithRanges(blocks, {}, {}, undefined, {}, options);
    assert.ok(result.segments.find(s => s.topId === 'if0').problems.tooDeep);
    assert.ok(result.statements.find(s => s.id === 'good'));
    assert.ok(result.segments.find(s => s.topId === 'good'));
}
if (process.argv.includes('--benchmark')) {
    const measure = (label, fn) => {
        for (let i = 0; i < 30; i++) fn();
        const samples = [];
        for (let i = 0; i < 120; i++) {const start = performance.now(); fn(); samples.push(performance.now() - start);}
        samples.sort((a, b) => a - b);
        console.log(`${label}: median=${samples[60].toFixed(3)}ms p95=${samples[114].toFixed(3)}ms max=${samples[119].toFixed(3)}ms`);
    };
    console.log(`Synthetic blocks=${Object.keys(page.blocks).length}; selected b2500=25 blocks; Node ${process.version}`);
    measure('bounded ranges', () => printDslWithRanges(page.blocks, {}, {}, undefined, {}, {...options, only: ['b2500']}));
    measure('printSegmentOf (includes fingerprint)', () => printSegmentOf(page, full, 'b2500', options));
    measure('whole-page ranges', () => printDslWithRanges(page.blocks, {}, {}, undefined, {}, options));
}
console.log('printPerformanceSafety: pure printer checks passed');
