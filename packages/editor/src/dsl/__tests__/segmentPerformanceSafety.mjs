// node src/dsl/__tests__/segmentPerformanceSafety.mjs [--benchmark]
// Independent legacy canonical/slice oracle; no browser, disk artifacts, or full tsc.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {performance} from 'node:perf_hooks';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({stdin: {contents: "export * from './index'; export * from './segments';",
    resolveDir: path.resolve(here, '..'), loader: 'ts'}, bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {hashText, hashSegment, segmentBlocks, prepareSegmentComments, printPage, printSegmentOf,
    printSegment, printDslWithRanges, compileDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const stable = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item) ?? 'null';
const legacySlice = (blocks, topId, comments = {}) => {
    const slice = {}, pending = [topId];
    while (pending.length) {
        const id = pending.pop();
        if (!id || slice[id] || !blocks[id]) continue;
        const block = blocks[id]; slice[id] = block; pending.push(block.next);
        for (const input of Object.values(block.inputs ?? {})) pending.push(input.block, input.shadow);
    }
    const attached = {};
    for (const comment of Object.values(comments)) if (comment.blockId && slice[comment.blockId]) attached[comment.id] = comment;
    return {blocks: slice, comments: attached};
};
const legacyHash = (blocks, topId, comments = {}, options = {}) => {
    const slice = legacySlice(blocks, topId, comments), parts = [];
    for (const id of Object.keys(slice.blocks).sort()) {
        const block = slice.blocks[id];
        if (id === topId && !options.positions) {const {x, y, ...rest} = block; parts.push(stable(rest));}
        else parts.push(stable(block));
    }
    for (const id of Object.keys(slice.comments).sort()) parts.push(stable(slice.comments[id]));
    return hashText(parts.join('\n'));
};
const block = (id, extra = {}) => ({id, opcode: 'looks_say', parent: null, next: null, shadow: false,
    topLevel: true, inputs: {}, fields: {MESSAGE: {name: 'MESSAGE', value: id}}, ...extra});
const comment = (id, blockId, extra = {}) => ({id, blockId, text: id, x: null, y: null, width: 100,
    height: 100, minimized: false, ...extra});
let checks = 0;
const equivalence = (blocks, comments, roots) => {
    const before = stable({blocks, comments}), commentIndex = prepareSegmentComments(comments);
    for (const root of roots) {
        assert.deepEqual(segmentBlocks(blocks, root, comments, commentIndex), legacySlice(blocks, root, comments));
        for (const positions of [false, true]) {
            const expected = legacyHash(blocks, root, comments, {positions});
            assert.equal(hashSegment(blocks, root, comments, {positions}), expected);
            assert.equal(hashSegment(blocks, root, comments, {positions, commentIndex}), expected);
            checks++;
        }
    }
    assert.equal(stable({blocks, comments}), before, 'never mutate source graph');
};
// Canonical JSON semantics remain untouched: omitted/null/primitive values, numeric keys,
// own __proto__, toJSON, arrays, mutation payloads and non-finite values.
{
    const payload = JSON.parse('{"__proto__":{"z":1,"a":2},"constructor":3,"10":"ten","2":"two"}');
    const blocks = {root: block('root', {x: 4, y: 8, mutation: {payload, a: null, z: undefined,
        bool: false, number: NaN, infinity: Infinity, minusZero: -0, arr: [undefined, null, false, 0, '', {z: 2, a: 1}],
        custom: {toJSON() {return {z: 4, a: 2};}}},
        inputs: {A: {block: 'child', shadow: 'shadow'}, B: {block: null, shadow: null}}, next: 'missing'}),
    child: block('child', {topLevel: false, parent: 'root', next: 'root'}),
    shadow: block('shadow', {shadow: true, topLevel: false}), other: block('other')};
    const comments = {c: comment('same', 'root'), d: comment('same', 'child', {text: 'last wins'}),
        detached: comment('detached', null), hostile: comment('constructor', 'toString'),
        nullOwner: comment('nullOwner', ''), unrelated: comment('unrelated', 'other')};
    equivalence(blocks, comments, ['root', 'child', 'shadow', 'missing', 'constructor', '__proto__']);
    const h = hashSegment(blocks, 'root', comments);
    blocks.root.x++; blocks.root.y++;
    assert.equal(hashSegment(blocks, 'root', comments), h, 'top positions excluded');
    assert.notEqual(hashSegment(blocks, 'root', comments, {positions: true}), h);
    blocks.shadow.fields.MESSAGE.value = 'changed shadow';
    assert.notEqual(hashSegment(blocks, 'root', comments), h, 'shadow changes counted');
    comments.d.blockId = 'other'; comments.c.text = 'in-place change';
    equivalence(blocks, comments, ['root', 'other']);
}
// Deterministic randomized large graphs: cycles, shared/shadow ownership, missing links,
// mismatched table keys/comment ids and duplicate ids must match legacy enumeration exactly.
let seed = 0x7123ab;
const random = n => {seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n;};
for (let round = 0; round < 12; round++) {
    const blocks = {}, comments = {}, count = 700;
    for (let i = 0; i < count; i++) blocks[`b${i}`] = block(`b${i}`, {next: random(4) ? `b${random(count + 20)}` : null,
        inputs: {A: {block: `b${random(count + 20)}`, shadow: random(3) ? null : `b${random(count)}`}},
        mutation: {z: [{z: random(9), a: null}], a: random(9)}, x: random(10), y: random(10)});
    for (let i = 0; i < count * 2; i++) comments[`key${i}`] = comment(`c${random(900)}`, random(5) ? `b${random(count + 20)}` : null);
    equivalence(blocks, comments, ['b0', 'b9', 'b400', 'b699', 'missing']);
}
const options = {positions: false, namedExtensions: true};
const checkPrint = page => {
    const full = printPage(page, options), commentIndex = prepareSegmentComments(page.comments);
    for (const segment of full.segments.filter(s => s.kind === 'script')) {
        const expected = full.text.slice(segment.start, segment.end);
        const baseline = printSegmentOf(page, full, segment.topId, options);
        const indexed = printSegmentOf(page, full, segment.topId, {...options, commentIndex});
        assert.deepEqual(indexed, baseline, 'prepared index leaves whole result unchanged');
        assert.equal(indexed.text, expected);
        assert.equal(indexed.hash, legacyHash(page.blocks, segment.topId, page.comments));
        assert.deepEqual(indexed.map, full.map.filter(m => m.start >= segment.start && m.end <= segment.end)
            .map(m => ({...m, start: m.start - segment.start, end: m.end - segment.start})));
        // Independent O(lines) reference for exact strict newline lower_bound, including ends.
        const raw = printDslWithRanges(page.blocks, page.comments ?? {}, {}, page.schema, page.context ?? {},
            {...options, identifiers: full.identifiers, reservedNames: full.aliases.slice(0, segment.aliasesBefore), only: [segment.topId]});
        const s = raw.segments.find(s => s.kind === 'script' && s.topId === segment.topId);
        const plain = raw.text.slice(s.start, s.end), breaks = [];
        for (let i = 0; i < plain.length; i++) if (plain[i] === '\n') breaks.push(i);
        const framed = Object.values(page.frames ?? {}).some(f => f.blocks.includes(segment.topId));
        const shifted = offset => offset + (framed ? breaks.filter(n => n < offset).length * 4 : 0);
        assert.deepEqual(indexed.map, raw.statements.filter(m => m.start >= s.start && m.end <= s.end)
            .map(m => ({id: m.id, kind: 'statement', start: shifted(m.start - s.start), end: shifted(m.end - s.start)})));
    }
    assert.equal(printSegment(page, 'missing', {...options, commentIndex}), null);
};
{
    let id = 0;
    const compiled = compileDsl('define("predicate %s", (p) => { looks.say(p); });\n\nwhen.flagclicked(() => {\n    looks.say("a\\nb");\n    looks.say("end");\n});', {idFactory: () => `n${++id}`});
    assert.deepEqual(compiled.diagnostics, []);
    const page = {blocks: compiled.blocks, comments: compiled.comments ?? {}, frames: {}};
    const initial = printPage(page, options);
    const roots = initial.segments.filter(s => s.kind === 'script').map(s => s.topId);
    page.frames.f = {id: 'f', title: 'Frame', blocks: roots, x: 0, y: 0, width: 300, height: 200};
    page.comments.attached = comment('attached', roots[1], {text: 'line one\nline two'});
    checkPrint(page);
}
const synthetic = count => {
    const blocks = {}, comments = {}, roots = [];
    for (let i = 0; i < count; i++) {
        const root = i % 25 === 0;
        blocks[`b${i}`] = block(`b${i}`, {topLevel: root, parent: root ? null : `b${i - 1}`,
            next: (i + 1) % 25 && i + 1 < count ? `b${i + 1}` : null, x: 0, y: i});
        comments[`c${i}`] = comment(`c${i}`, `b${i}`);
        if (root) roots.push(`b${i}`);
    }
    return {blocks, comments, roots};
};
const large = synthetic(1000);
checkPrint(large);
// Expected refresh shape: 45 stable segments, then exactly one changed after an in-place edit.
{
    const page = synthetic(1125);
    const hashes = () => {
        const commentIndex = prepareSegmentComments(page.comments);
        return page.roots.map(root => hashSegment(page.blocks, root, page.comments, {commentIndex}));
    };
    const before = hashes();
    assert.equal(before.length, 45);
    assert.deepEqual(hashes(), before);
    page.blocks.b501.fields.MESSAGE.value = 'one edit';
    assert.deepEqual(hashes().flatMap((hash, i) => hash === before[i] ? [] : [page.roots[i]]), ['b500']);
    page.comments.c1000.blockId = 'b501';
    const after = hashes();
    assert.notEqual(after[20], before[20]);
    assert.notEqual(after[40], before[40], 'moving comment changes both owning segments');
}
for (const value of [null, true, false, 0, -0, 1.5, '', 'line\\nbreak', '\\ufdd0']) {
    checkPrint({blocks: {primitive: block('primitive', {fields: {MESSAGE: {name: 'MESSAGE', value}}})},
        comments: {note: comment('note', 'primitive')}});
}
// Prepared scans touch each comment once, not once per root (algorithmic performance gate).
{
    let reads = 0;
    const tracked = Object.fromEntries(Object.entries(large.comments).map(([key, value]) => [key,
        new Proxy(value, {get(target, property) {if (property === 'blockId') reads++; return target[property];}})]));
    const commentIndex = prepareSegmentComments(tracked);
    const preparedReads = reads;
    for (const root of large.roots) hashSegment(large.blocks, root, tracked, {commentIndex});
    assert.equal(reads - preparedReads, 1000, 'each attached blockId is read once by canonical JSON, never per-root scanned');
}
if (process.argv.includes('--benchmark')) {
    const measure = (label, fn) => {
        for (let i = 0; i < 3; i++) fn();
        const samples = [];
        for (let i = 0; i < 12; i++) {const start = performance.now(); fn(); samples.push(performance.now() - start);}
        samples.sort((a, b) => a - b);
        console.log(`${label}: median=${samples[6].toFixed(2)}ms p95=${samples[11].toFixed(2)}ms`);
    };
    for (const count of [1000, 5001]) {
        const page = synthetic(count);
        console.log(`blocks/comments=${count}, roots=${page.roots.length}, Node=${process.version}`);
        measure('legacy all-root hashes', () => page.roots.map(root => legacyHash(page.blocks, root, page.comments)));
        measure('prepared all-root hashes (including preparation)', () => {
            const commentIndex = prepareSegmentComments(page.comments);
            return page.roots.map(root => hashSegment(page.blocks, root, page.comments, {commentIndex}));
        });
        measure('printPage including hashes', () => printPage(page, options));
    }
}
console.log(`segmentPerformanceSafety: ${checks} legacy hash comparisons + print/map/mutation checks passed`);
