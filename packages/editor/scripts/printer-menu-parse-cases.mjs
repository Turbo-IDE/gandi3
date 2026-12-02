// Test-only old-helper oracle and bounded real printPage comparison.
// node scripts/printer-menu-parse-cases.mjs [--benchmark [approved-corpus.sb3]]
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {spawnSync} from 'node:child_process';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const src = fileURLToPath(new URL('../src/', import.meta.url));
const printerFile = path.join(src, 'dsl/printer.ts');
const snapshot = process.env.PRINTER_MENU_SNAPSHOT ?? fs.readFileSync(printerFile, 'utf8');
const helperPattern = /const parseMenus = \(value: unknown\): Array<unknown\[\] \| null> => \{[\s\S]*?\n\};/;
const oldSource = `const parseMenus = (value: unknown): Array<unknown[] | null> => {
    try { const result = JSON.parse(String(value)); return Array.isArray(result) ? result : []; }
    catch { return []; }
};`;
assert.equal((snapshot.match(helperPattern) ?? []).length, 1);
const before = snapshot.replace(helperPattern, oldSource);
assert.notEqual(before, snapshot, 'Expected the production undefined/null fast path');
function loader(printerSource) {
    const cache = new Map();
    function load(file) {
        if (cache.has(file)) return cache.get(file);
        if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file, 'utf8'));
        const exports = {}; cache.set(file, exports);
        const source = file === printerFile ? `${printerSource}\nexport {parseMenus};` : fs.readFileSync(file, 'utf8');
        const code = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022, esModuleInterop: true}}).outputText;
        new Function('exports', 'require', code)(exports, name => name.startsWith('.') ?
            load(path.resolve(path.dirname(file), name + (path.extname(name) ? '' : '.ts'))) : require(name));
        return exports;
    }
    return load;
}
const original = loader(before), candidate = loader(snapshot);
const oldHelper = original(printerFile).parseMenus, newHelper = candidate(printerFile).parseMenus;
const fixtures = [];
const plain = (name, value) => fixtures.push([name, () => value]);
for (const [name, value] of [
    ['undefined', undefined], ['null', null], ['true', true], ['false', false], ['zero', 0], ['negative zero', -0],
    ['number', 12.5], ['NaN', NaN], ['Infinity', Infinity], ['bigint', 123n], ['symbol', Symbol('menu')],
    ['empty', ''], ['whitespace', '  '], ['invalid JSON', 'undefined'], ['encoded null', 'null'], ['object JSON', '{}'],
    ['empty menu', '[]'], ['valid menu', '[["one","two"],null]'],
    ['nested/primitives JSON', '[null,true,false,1,"text",[1,[null]],{"x":2}]'],
    ['raw array', [1, 2]], ['raw nested array', [[1], null]], ['plain object', {}],
    ['String object valid', new String('[["one"],null]')], ['String object invalid', new String('undefined')]
]) plain(name, value);
fixtures.push(
    ['toPrimitive valid', trace => ({[Symbol.toPrimitive](hint) {trace.push(hint); return '[["x"]]';}})],
    ['toPrimitive throws', trace => ({[Symbol.toPrimitive](hint) {trace.push(hint); throw Error('coercion');}})],
    ['toPrimitive nonprimitive', trace => ({[Symbol.toPrimitive](hint) {trace.push(hint); return {};}})],
    ['toString/valueOf order', trace => ({toString() {trace.push('toString'); return {};}, valueOf() {trace.push('valueOf'); return '[]';}})],
    ['getter throws', trace => Object.defineProperty({}, Symbol.toPrimitive, {get() {trace.push('getter'); throw Error('getter');}})],
    ['toString getter throws', trace => Object.defineProperty({}, 'toString', {get() {trace.push('toString getter'); throw Error('getter');}})],
    ['proxy coercion', trace => new Proxy({toString() {trace.push('call'); return '[[1],null]';}},
        {get(target, key, receiver) {trace.push(String(key)); return Reflect.get(target, key, receiver);}})],
    ['proxy get throws', trace => new Proxy({}, {get(_target, key) {trace.push(String(key)); throw Error('proxy');}})],
    ['revoked proxy', () => {const {proxy, revoke} = Proxy.revocable({}, {}); revoke(); return proxy;}]
);
if (!process.argv.includes('--cold-child')) {
    for (const [name, make] of fixtures) {
        const oldTrace = [], newTrace = [];
        assert.deepStrictEqual(newHelper(make(newTrace)), oldHelper(make(oldTrace)), name);
        assert.deepStrictEqual(newTrace, oldTrace, `${name}: identical coercion side effects`);
    }
    const first = newHelper(undefined), second = newHelper(undefined);
    assert.notEqual(first, second, 'No shared mutable empty-array result');
    console.log(`parseMenus: ${fixtures.length} old-helper semantic cases passed; coercion traces and fresh arrays preserved`);
}

if (process.argv.includes('--benchmark') || process.argv.includes('--cold-child')) {
    const corpusArg = process.argv[process.argv.indexOf('--benchmark') + 1];
    const corpus = process.env.PRINTER_MENU_CORPUS ?? (corpusArg && !corpusArg.startsWith('--') ? corpusArg : undefined);
    if (!corpus) throw new Error('usage: --benchmark <corpus.sb3> (or PRINTER_MENU_CORPUS)');
    const vmRequire = createRequire(new URL('../../vm/package.json', import.meta.url));
    const JSZip = vmRequire('jszip'), {deserializeBlocks} = vmRequire('./src/serialization/sb3');
    const zip = await JSZip.loadAsync(fs.readFileSync(corpus));
    const project = JSON.parse(await zip.file('project.json').async('string'));
    // SB3 creates random IDs for inline shadows. Seed only deserialization so
    // fresh processes print exactly the same graph, including segment hashes.
    const random = Math.random;
    let seed = 0x573;
    Math.random = () => {seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000;};
    let targets;
    try { targets = project.targets.map((item, i) => ({...item, id: item.id ?? `t${i}`, isOriginal: true,
        blocks: {_blocks: deserializeBlocks(item.blocks)}, frames: {_frames: item.frames ?? {}},
        variables: Object.fromEntries([...Object.entries(item.variables ?? {}).map(([id, v]) => [id, {name: v[0], value: v[1], type: ''}]),
            ...Object.entries(item.lists ?? {}).map(([id, v]) => [id, {name: v[0], value: v[1], type: 'list'}]),
            ...Object.entries(item.broadcasts ?? {}).map(([id, name]) => [id, {name, type: 'broadcast_msg'}])])}));
    } finally { Math.random = random; }
    const target = targets.find(t => t.name === 'DATA' && Object.keys(t.blocks._blocks).length === 6185);
    assert.ok(target, 'Expected approved DATA/6185 corpus');
    const stage = targets.find(t => t.isStage);
    const pageId = target.codeFiles?.files?.[0]?.id ?? `main-${target.id}`;
    const declared = owner => Object.entries(owner.variables).map(([id, value]) => ({id, ...value}));
    function runner(load) {
        const {printPage, CODE_MODE_PRINT} = load(path.join(src, 'dsl/segmentPrint.ts'));
        const {sourcePage} = load(path.join(src, 'codemode/sourcePage.ts'));
        const {procedureContext} = load(path.join(src, 'dsl/procedureContext.ts'));
        const {DEFAULT_FOLD_LIMITS} = load(path.join(src, 'agent/foldedLists.ts'));
        const schema = load(path.join(src, 'dsl/core-schema.json'));
        return () => {
            const start = performance.now(), cpu = process.cpuUsage();
            const external = procedureContext({blocks: {_blocks: {}}}, targets.filter(t => t !== target));
            const state = sourcePage(target, pageId, external);
            const page = {...state, schema, context: {stage: declared(stage), sprite: target === stage ? [] : declared(target)}};
            const options = {...CODE_MODE_PRINT, foldLists: DEFAULT_FOLD_LIMITS, procedures: state.procedureBlocks};
            const prepared = performance.now();
            const result = printPage(page, options);
            const end = performance.now(), used = process.cpuUsage(cpu);
            assert.equal(Object.keys(state.blocks).length, 6185); assert.equal(state.roots.length, 41);
            assert.equal(result.map.length, 784);
            return {totalMs: end - start, prepMs: prepared - start, printMs: end - prepared,
                cpuMs: (used.user + used.system) / 1000, result};
        };
    }
    if (process.argv.includes('--cold-child')) {
        const load = process.env.PRINTER_MENU_MODE === 'before' ? original : candidate;
        console.log(JSON.stringify(runner(load)()));
    } else {
        const cold = {before: [], after: []};
        // Exactly two fresh-process pairs, reversed order on pair 2. Both use one printer snapshot.
        const coldOrders = process.argv.includes('--one-cold-pair') ? [['after', 'before']] : [['before', 'after'], ['after', 'before']];
        for (const order of coldOrders) {
            const pair = {};
            for (const mode of order) {
                const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--cold-child'], {
                    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
                    env: {...process.env, PRINTER_MENU_SNAPSHOT: snapshot, PRINTER_MENU_CORPUS: corpus, PRINTER_MENU_MODE: mode}});
                assert.equal(child.status, 0, child.stderr || child.error?.message);
                pair[mode] = JSON.parse(child.stdout);
                const {result, ...timing} = pair[mode]; cold[mode].push(timing);
            }
            assert.deepStrictEqual(pair.after.result, pair.before.result, 'Cold full PrintedPage equality');
        }
        const runs = {before: runner(original), after: runner(candidate)}, warm = {before: [], after: []};
        for (let round = 0; round < 10; round++) {
            const pair = {};
            for (const mode of round % 2 ? ['after', 'before'] : ['before', 'after']) {
                pair[mode] = runs[mode]();
                const {result, ...timing} = pair[mode]; warm[mode].push(timing);
            }
            assert.deepStrictEqual(pair.after.result, pair.before.result, 'Warm full PrintedPage equality');
        }
        const median = values => {const sorted = [...values].sort((a, b) => a - b), n = sorted.length; return (sorted[(n - 1) >> 1] + sorted[n >> 1]) / 2;};
        const missing = {before: [], after: []};
        let sink = 0;
        for (let round = 0; round < 10; round++) for (const mode of round % 2 ? ['after', 'before'] : ['before', 'after']) {
            const helper = mode === 'before' ? oldHelper : newHelper;
            const start = performance.now(), cpu = process.cpuUsage();
            for (let i = 0; i < 10000; i++) sink += helper(undefined).length;
            const used = process.cpuUsage(cpu);
            missing[mode].push({ms: performance.now() - start, cpuMs: (used.user + used.system) / 1000});
        }
        assert.equal(sink, 0);
        const summarize = samples => Object.fromEntries(Object.entries(samples).map(([mode, rows]) => [mode,
            Object.fromEntries(Object.keys(rows[0]).map(key => [key, median(rows.map(row => row[key]))]))]));
        console.log(JSON.stringify({node: process.version, corpus, blocks: 6185, roots: 41, statements: 784,
            coldPairs: coldOrders.length, coldSamples: cold, coldMedian: summarize(cold), warmAlternatingPairs: 10,
            warmSamples: warm, warmMedian: summarize(warm), fullPrintedPageEquality: true,
            missingInputCallsPerSample: 10000, missingInputMedian: summarize(missing),
            limitations: 'Node only; module transpilation, corpus read/unzip/deserialization excluded. Each measured call includes external procedure context, sourcePage, declarations/options and actual printPage including hashes. Cold means first print in a fresh process, not startup time. No browser or sub-100ms budget claim; other printer logic held identical in snapshot.'}, null, 2));
    }
}
