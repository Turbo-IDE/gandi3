// Selected printing keeps whole-page naming/procedure context, but sorts only requested roots.
// node src/dsl/__tests__/selectedPrinterSetup.mjs [--benchmark] [--fixture=path/to/project.sb3]
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {performance} from 'node:perf_hooks';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDslWithRanges, printPage, printSegmentOf} =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const block = (id, opcode = 'looks_say', extra = {}) => ({id, opcode, parent: null, next: null,
    inputs: {}, fields: {}, shadow: false, ...extra});
const options = {positions: false, anchors: true, namedExtensions: true};
const print = (page, extra = {}) => printDslWithRanges(page.blocks, page.comments ?? {}, page.frames ?? {},
    page.schema, page.context ?? {}, {...options, ...extra});
const sameSegment = (page, id) => {
    const full = printPage(page, options);
    const segment = full.segments.find(item => item.topId === id);
    assert.ok(segment, id);
    const selected = printSegmentOf(page, full, id, options);
    assert.equal(selected.text, full.text.slice(segment.start, segment.end));
    assert.deepEqual(selected.map, full.map.filter(item => item.start >= segment.start && item.end <= segment.end)
        .map(item => ({...item, start: item.start - segment.start, end: item.end - segment.start})));
};
// Coordinates tie: preserve table enumeration (including numeric keys), not caller order.
{
    const blocks = {};
    for (const id of ['z', '20', 'a', '3']) blocks[id] = block(id, 'looks_say', {topLevel: true});
    blocks.first = block('first', 'looks_say', {y: -1}); // legacy implicit root
    blocks.fallback = block('fallback', 'looks_say', {parent: 'missing', y: 2});
    blocks.owner = block('owner', 'looks_say', {next: 'referenced'});
    blocks.referenced = block('referenced', 'looks_say', {topLevel: true});
    blocks.inputOwner = block('inputOwner', 'control_if', {inputs: {
        CONDITION: {name: 'CONDITION', block: 'inputChild', shadow: 'covered'}}});
    blocks.inputChild = block('inputChild', 'operator_equals', {topLevel: true});
    blocks.covered = block('covered', 'looks_say', {topLevel: true});
    blocks.orphan = block('orphan', 'looks_say', {parent: 'owner'});
    blocks.shadow = block('shadow', 'looks_say', {topLevel: true, shadow: true});
    const page = {blocks};
    const only = ['fallback', 'a', 'z', '20', '3', 'first', 'a', 'unknown', 'referenced', 'inputChild', 'covered', 'orphan', 'shadow'];
    const expected = print(page).segments.filter(s => s.kind === 'script' && only.includes(s.topId)).map(s => s.topId);
    assert.deepEqual(print(page, {only}).segments.filter(s => s.kind === 'script').map(s => s.topId), expected);
    assert.deepEqual(expected, ['first', '3', '20', 'z', 'a', 'fallback']);
    assert.equal(print(page, {only: []}).text, '');
}
// Namespace collisions, invalid-name numbering, declaration IDs and hidden local signatures.
{
    const compiled = compileDsl('const v = sprite.variable("Math", 0);\nconst bad = sprite.variable("bad name", 0);\nv = 1;\n\nbad = 2;');
    assert.deepEqual(compiled.diagnostics, []);
    const roots = Object.values(compiled.blocks).filter(b => b.topLevel && !b.shadow);
    const page = {blocks: compiled.blocks, context: {sprite: [
        {id: Object.values(compiled.blocks).find(b => b.fields.VARIABLE?.value === 'Math').fields.VARIABLE.id, name: 'Math', type: '', value: 0},
        {id: Object.values(compiled.blocks).find(b => b.fields.VARIABLE?.value === 'bad name').fields.VARIABLE.id, name: 'bad name', type: '', value: 0}]}};
    page.blocks.proto = block('proto', 'procedures_prototype', {shadow: true,
        mutation: {argumentnames: '["Math2", "_variable"]'}});
    for (const root of roots) sameSegment(page, root.id);
    const full = print(page);
    for (const root of roots) {
        const selected = print(page, {only: [root.id], identifiers: full.identifiers});
        for (const decl of selected.declarations) assert.deepEqual(decl, full.declarations.find(d => d.id === decl.id));
    }
    assert.ok(Object.values(full.identifiers).includes('Math3'));
    assert.ok(Object.values(full.identifiers).includes('_variable2'));
}
// Attached comments, shadows and frame-local maps survive unwrapped selected printing.
{
    const compiled = compileDsl('looks.say("hello");\nlooks.say("world");');
    assert.deepEqual(compiled.diagnostics, []);
    const root = Object.values(compiled.blocks).find(b => b.topLevel && !b.shadow);
    const next = compiled.blocks[root.next];
    const note = {id: 'attached', blockId: next.id, text: `comment ${String.fromCharCode(0xfdd0)}`, x: 0, y: 0, width: 100, height: 80};
    const page = {blocks: compiled.blocks, comments: {attached: note,
        loose: {...note, id: 'loose', blockId: null, text: 'loose'}}, frames: {
        f: {id: 'f', title: 'frame', blocks: [root.id], x: 10, y: 20, width: 100, height: 100}}};
    sameSegment(page, root.id);
    const selected = print(page, {only: [root.id]});
    assert.equal(selected.segments.some(s => s.kind === 'frame' || s.kind === 'note'), false);
    assert.ok(selected.text.includes('comment'));
    assert.equal(selected.text.includes('loose'), false);
}
// Whole-table local prototypes override external ones; external Boolean calls need no coercion.
{
    const blocks = {condition: block('condition', 'control_if', {topLevel: true,
        inputs: {CONDITION: {name: 'CONDITION', block: 'call', shadow: null}}}),
    call: block('call', 'procedures_call_with_return', {parent: 'condition', mutation: {proccode: 'predicate', argumentids: '[]'}}),
    proto: block('proto', 'procedures_prototype', {shadow: true,
        mutation: {proccode: 'predicate', argumentnames: '[]', returntype: 'boolean'}})};
    const procedures = {external: block('external', 'procedures_prototype', {shadow: true,
        mutation: {proccode: 'predicate', returntype: 'string'}})};
    const page = {blocks};
    assert.equal(print(page, {only: ['condition'], procedures}).text.includes('Boolean('), false);
    assert.equal(print(page, {only: ['condition'], procedures: blocks}).text.includes('Boolean('), false);
    delete blocks.proto;
    assert.equal(print(page, {only: ['condition'], procedures}).text.includes('Boolean('), true);
    procedures.external.mutation.returntype = 'boolean';
    assert.equal(print(page, {only: ['condition'], procedures}).text.includes('Boolean('), false);
}
// Binder callback aliases and reserved earlier names keep selected maps stable.
{
    const schema = {
        test_each: {shape: 'command', category: 'test', fields: {}, inputs: {
            KEY: {type: 'string', binder: true, shadowOpcode: 'test_key'}, SUBSTACK: {type: 'stack'}}, parameters: ['KEY', 'SUBSTACK']},
        test_key: {shape: 'reporter', category: 'test', fields: {}, inputs: {}},
        test_show: {shape: 'command', category: 'test', fields: {}, inputs: {VALUE: {type: 'string'}}, parameters: ['VALUE']}
    };
    const blocks = {
        each: block('each', 'test_each', {topLevel: true, inputs: {
            KEY: {name: 'KEY', block: 'keyShadow', shadow: 'keyShadow'},
            SUBSTACK: {name: 'SUBSTACK', block: 'show', shadow: null}}}),
        keyShadow: block('keyShadow', 'test_key', {parent: 'each', shadow: true}),
        show: block('show', 'test_show', {parent: 'each', inputs: {VALUE: {name: 'VALUE', block: 'key', shadow: null}}}),
        key: block('key', 'test_key', {parent: 'show'})
    };
    const page = {blocks, schema};
    sameSegment(page, 'each');
    assert.match(print(page, {only: ['each']}).text, /\bkey\b/);
    const reserved = print(page, {only: ['each'], reservedNames: ['key']});
    assert.notEqual(reserved.text, print(page, {only: ['each']}).text);
    assert.match(reserved.text, /\bkey2\b/);
}
console.log('selectedPrinterSetup: selected roots/context/maps checks passed');
if (process.argv.includes('--benchmark')) {
    const measure = (label, fn) => {
        for (let i = 0; i < 30; i++) fn();
        const samples = [];
        for (let i = 0; i < 120; i++) {const start = performance.now(); fn(); samples.push(performance.now() - start);}
        samples.sort((a, b) => a - b);
        console.log(`${label}: median=${samples[60].toFixed(3)}ms p95=${samples[114].toFixed(3)}ms max=${samples[119].toFixed(3)}ms`);
    };
    const fixture = process.argv.find(arg => arg.startsWith('--fixture='))?.slice('--fixture='.length);
    let page;
    if (fixture) {
        process.env.SCRATCH_VM_ROOT ??= path.resolve(here, '../../../../vm');
        const {loadTargets} = createRequire(import.meta.url)('./corpus.cjs');
        const result = await loadTargets(fixture);
        assert.ok(result.targets, result.error);
        const target = result.targets.find(t => t.name === 'DATA') ?? result.targets.reduce((a, b) =>
            Object.keys(a.blocks).length > Object.keys(b.blocks).length ? a : b);
        page = target;
        console.log(`Actual fixture target=${target.name}; blocks=${Object.keys(target.blocks).length}`);
    } else {
        const blocks = {};
        for (let i = 0; i < 6185; i++) blocks[`b${i}`] = block(`b${i}`, 'looks_say', {topLevel: i % 25 === 0,
            parent: i % 25 ? `b${i - 1}` : null, next: (i + 1) % 25 && i + 1 < 6185 ? `b${i + 1}` : null, y: i});
        page = {blocks};
    }
    const full = print(page);
    const scripts = full.segments.filter(s => s.kind === 'script');
    const root = scripts[Math.floor(scripts.length / 2)].topId;
    console.log(`Node ${process.version}; roots=${scripts.length}; selected=${root}; 30 warmups/120 samples; Node printer only, not browser budget`);
    measure('selected ranges', () => print(page, {only: [root]}));
    measure('whole-page ranges', () => print(page));
}
