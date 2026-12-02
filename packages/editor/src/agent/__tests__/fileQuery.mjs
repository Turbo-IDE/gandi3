import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const bundle = async entry => {
    const {outputFiles} = await build({entryPoints: [path.resolve(here, entry)], bundle: true,
        platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
    return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
};
const {VirtualFiles} = await bundle('../virtualFiles.ts');
const {findFiles, searchFiles, readFileLines, FILE_QUERY_LIMITS: limits} = await bundle('../fileQuery.ts');
let reads = 0;
let rows = [
    {id: 'z', path: '/代码/根.js', kind: 'code', value: '😀Hello HELLO\r\nİhello\r\n尾巴\n'},
    {id: 'a', path: '/代码/deep/a.js', kind: 'blocks', value: 'motion.movesteps({ STEPS: 10 });\nhello hello'},
    {id: 'b', path: '/代码/deep/b.ts', kind: 'script', value: 'literal [a]+? .* \\ hello'},
    {id: 'star', path: '/代码/a*.js', kind: 'code', value: 'star'},
    {id: 'question', path: '/代码/a?.js', kind: 'code', value: 'question'},
    {id: 'bin', path: '/assets/pixel.png', kind: 'png', value: Uint8Array.of(1, 2, 3)},
    {id: 'binary-other', path: '/assets/raw.dat', kind: 'library', value: Uint8Array.of(0, 1)},
    {id: 'empty', path: '/zero.txt', kind: 'overview', value: ''}
];
const source = row => ({id: row.id, path: row.path, kind: row.kind,
    get: () => {reads++; return row.value;}, getRevision: () => String(row.version ?? 0),
    put: () => {throw new Error('Queries must not mutate');}});
const vfs = new VirtualFiles(() => rows.map(source));
const checks = [];
const check = async (name, fn) => {await fn(); checks.push(name);};
await check('find glob root/deep semantics, prefix/kind/include/exclude and sort', async () => {
    assert.deepEqual((await findFiles(vfs, {glob: '**/*.js', exclude: ['**/deep/**']})).files.map(x => x.id),
        ['star', 'question', 'z']);
    assert.deepEqual((await findFiles(vfs, {glob: '代码/*.js'})).files.map(x => x.id), ['star', 'question', 'z']);
    assert.deepEqual((await findFiles(vfs, {glob: '/代码/**/*.js', include: ['**/deep/*'], kind: 'blocks'})).files.map(x => x.id), ['a']);
    assert.deepEqual((await findFiles(vfs, {glob: '**/?.js'})).files.map(x => x.id), ['a', 'z']);
    assert.deepEqual((await findFiles(vfs, {glob: '**/a\\*.js'})).files.map(x => x.id), ['star']);
    assert.deepEqual((await findFiles(vfs, {glob: '**/a\\?.js'})).files.map(x => x.id), ['question']);
    assert.equal((await findFiles(vfs, {prefix: '/missing'})).total, 0);
    assert.equal((await findFiles(vfs, {sort: 'id'})).files[0].id, 'a');
    await assert.rejects(findFiles(vfs, {glob: 'a**b'}), {code: 'E_QUERY'});
    await assert.rejects(findFiles(vfs, {glob: 'a\\x'}), {code: 'E_QUERY'});
    await assert.rejects(findFiles(vfs, {limit: 0}), {code: 'E_QUERY'});
    await assert.rejects(findFiles(vfs, {include: Array(33).fill('*')}), {code: 'E_QUERY'});
    assert.equal(reads, 0, 'Stamped metadata enumeration does not materialize content');
});
await check('stable find cursor and query/revision/project invalidation', async () => {
    const all = await findFiles(vfs); let page = await findFiles(vfs, {limit: 2});
    const ids = page.files.map(x => x.id); const cursor = page.nextCursor;
    while (page.hasMore) {page = await findFiles(vfs, {limit: 3, cursor: page.nextCursor}); ids.push(...page.files.map(x => x.id));}
    assert.deepEqual(ids, all.files.map(x => x.id)); assert.equal(new Set(ids).size, ids.length);
    await assert.rejects(findFiles(vfs, {cursor, kind: 'code'}), {code: 'E_QUERY_CURSOR'});
    await assert.rejects(findFiles(vfs, {cursor: 'invalid'}), {code: 'E_QUERY_CURSOR'});
    rows[0].version = 1;
    await assert.rejects(findFiles(vfs, {cursor}), {code: 'E_QUERY_CHANGED'});
    rows[0].version = 0;
    rows.push({id: 'new', path: '/new', kind: 'overview', value: ''});
    await assert.rejects(findFiles(vfs, {cursor}), {code: 'E_QUERY_CHANGED'});
    rows.pop();
    rows[0].path = '/renamed.js';
    await assert.rejects(findFiles(vfs, {cursor}), {code: 'E_QUERY_CHANGED'});
    rows[0].path = '/代码/根.js';
});
await check('literal default, unicode accurate offsets, CRLF and context', async () => {
    const result = await searchFiles(vfs, {query: 'hello', prefix: '/代码/根', context: 1});
    assert.deepEqual(result.results.map(x => [x.line, x.column, x.endColumn, x.startOffset, x.endOffset]),
        [[1, 3, 8, 2, 7], [1, 9, 14, 8, 13], [2, 2, 7, 16, 21]]);
    assert.equal(result.results[2].preview.text, 'İhello');
    assert.equal(result.results[0].context[0].line, 2);
    assert.equal(result.totalExact, true); assert.equal(result.hasMore, false);
    assert.equal((await searchFiles(vfs, {query: 'hello', caseSensitive: true, prefix: '/代码/根'})).total, 1);
    assert.equal((await searchFiles(vfs, {query: '[a]+? .* \\', prefix: '/代码/deep/b'})).total, 1);
    assert.equal((await searchFiles(vfs, {query: '.*', prefix: '/代码/deep/b'})).total, 1);
    const zero = await searchFiles(vfs, {query: 'no such needle'});
    assert.equal(zero.total, 0); assert.equal(zero.hasMore, false);
    await assert.rejects(searchFiles(vfs, {query: ''}), {code: 'E_QUERY'});
    await assert.rejects(searchFiles(vfs, {query: 'multi\nline'}), {code: 'E_QUERY'});
});
await check('search stable paging and files/count modes', async () => {
    let page = await searchFiles(vfs, {query: 'hello', limit: 2}); const first = page.nextCursor;
    const hits = [...page.results];
    while (page.nextCursor) {page = await searchFiles(vfs, {query: 'hello', limit: 2, cursor: page.nextCursor}); hits.push(...page.results);}
    assert.equal(hits.length, 6); assert.equal(new Set(hits.map(x => `${x.id}:${x.startOffset}`)).size, 6);
    const files = await searchFiles(vfs, {query: 'hello', mode: 'files'});
    assert.deepEqual(files.results.map(x => x.id), ['a', 'b', 'z']);
    assert.equal(files.totalMatches, undefined);
    const counts = await searchFiles(vfs, {query: 'hello', mode: 'count'});
    assert.deepEqual(counts.results.map(x => [x.id, x.count]), [['a', 2], ['b', 1], ['z', 3]]);
    assert.equal(counts.totalMatches, 6);
    await assert.rejects(searchFiles(vfs, {query: 'Hello', cursor: first}), {code: 'E_QUERY_CURSOR'});
    rows[7].version = 1; // unrelated project file also invalidates cursor
    await assert.rejects(searchFiles(vfs, {query: 'hello', cursor: first}), {code: 'E_QUERY_CHANGED'});
    rows[7].version = 0;
});
await check('binary skipped explicitly, no base64 search', async () => {
    const result = await searchFiles(vfs, {query: 'abc', prefix: '/assets'});
    assert.equal(result.total, 0); assert.equal(result.totalExact, true);
    assert.deepEqual(result.skipped.map(x => [x.id, x.reason]), [['bin', 'binary'], ['binary-other', 'binary']]);
    await assert.rejects(readFileLines(vfs, {ref: 'bin'}), {code: 'E_ENCODING'});
    await assert.rejects(readFileLines(vfs, {ref: 'binary-other'}), {code: 'E_ENCODING'});
});
await check('bounded regex subset, escaping, anchors and adversarial rejection', async () => {
    assert.equal((await searchFiles(vfs, {query: 'h[ae]llo', syntax: 'regex'})).total, 6);
    assert.equal((await searchFiles(vfs, {query: '\\[a\\]\\+\\?', syntax: 'regex'})).total, 1);
    assert.equal((await searchFiles(vfs, {query: '^$', syntax: 'regex', prefix: '/zero'})).total, 1);
    assert.equal((await searchFiles(vfs, {query: '^', syntax: 'regex', prefix: '/代码/根'})).total, 4);
    for (const query of ['(a+)+$', '(a|aa)+$', 'a*a*a*a*b', '(?=x)', '(a)\\1', '[', '[z-a]', '\\p{L}', 'a{999999}', 'a?'])
        await assert.rejects(searchFiles(vfs, {query, syntax: 'regex'}), {code: 'E_QUERY'});
    await assert.rejects(searchFiles(vfs, {query: 'x'.repeat(129), syntax: 'regex'}), {code: 'E_QUERY'});
    await assert.rejects(searchFiles(vfs, {query: 'x'.repeat(257)}), {code: 'E_QUERY'});
});
await check('huge file, huge line and scan budget are not silently complete', async () => {
    const old = rows;
    rows = [{id: 'huge', path: '/huge', kind: 'code', value: 'x'.repeat(limits.fileChars + 1)},
        {id: 'long', path: '/long', kind: 'code', value: 'x'.repeat(limits.lineChars + 1) + '\nhello'}];
    const result = await searchFiles(vfs, {query: 'hello'});
    assert.deepEqual(result.skipped.map(x => x.reason), ['file-size', 'line-size']);
    assert.equal(result.total, 1); assert.equal(result.totalExact, false);
    assert.equal(result.hasMore, null); assert.equal(result.truncated, true);
    await assert.rejects(readFileLines(vfs, {ref: 'huge'}), {code: 'E_QUERY_LIMIT'});
    rows = Array.from({length: 5}, (_, i) => ({id: String(i), path: `/${i}`, kind: 'code',
        value: ('a'.repeat(1023) + '\n').repeat(1024)}));
    const budget = await searchFiles(vfs, {query: 'absent'});
    assert.equal(budget.scannedChars, limits.scanChars); assert.equal(budget.scannedFiles, 4);
    assert.deepEqual(budget.skipped.map(x => x.reason), ['scan-budget']);
    assert.equal(budget.hasMore, null); rows = old;
});
await check('hard result ceiling, preview coordinates and output bounds', async () => {
    const old = rows;
    rows = [{id: 'many', path: '/many', kind: 'code', value: 'x '.repeat(limits.results + 1)}];
    const result = await searchFiles(vfs, {query: 'x', limit: 500});
    assert.equal(result.results.length, 500); assert.equal(result.total, limits.results);
    assert.equal(result.totalExact, false); assert.equal(result.hasMore, true);
    assert.ok(result.results.every(x => x.preview.text.length <= limits.previewChars));
    const second = await searchFiles(vfs, {query: 'x', limit: 500, cursor: result.nextCursor});
    assert.equal(second.results[0].column, 1001); assert.ok(second.results[0].preview.clipped);
    assert.equal(second.results[0].preview.text[second.results[0].column - second.results[0].preview.startColumn], 'x');
    const count = await searchFiles(vfs, {query: 'x', mode: 'count'});
    assert.equal(count.results[0].count, limits.results); assert.equal(count.totalMatchesExact, false);
    rows[0].value = 'x '.repeat(limits.results);
    const exact = await searchFiles(vfs, {query: 'x'});
    assert.equal(exact.totalExact, true); assert.equal(exact.total, limits.results);
    rows = old;
});
await check('line range preserves CRLF, reports precise range and rejects ambiguity', async () => {
    const result = await readFileLines(vfs, {ref: 'z', startLine: 1, endLine: 2});
    assert.equal(result.content, '😀Hello HELLO\r\nİhello');
    assert.deepEqual(result.range, {startLine: 1, endLine: 2, startOffset: 0, endOffset: 21,
        totalLines: 4, totalChars: 26, columnUnit: 'utf16'});
    assert.equal(result.hasMore, true); assert.equal(result.truncated, true);
    assert.equal((await readFileLines(vfs, {ref: 'z', startLine: 4})).content, '');
    await assert.rejects(readFileLines(vfs, {ref: 'z', expectedRev: 'wrong'}), {code: 'E_QUERY_CHANGED'});
    await assert.rejects(readFileLines(vfs, {ref: 'z', startLine: 5}), {code: 'E_QUERY'});
    await assert.rejects(readFileLines(vfs, {ref: 'z', startLine: 0}), {code: 'E_QUERY'});
    await assert.rejects(readFileLines(vfs, {ref: 'z', startLine: 3, endLine: 1}), {code: 'E_QUERY'});
    await assert.rejects(readFileLines(vfs, {ref: 'z', endLine: 501}), {code: 'E_QUERY'});
    rows.push({id: 'duplicate-path', path: '/代码/根.js', kind: 'code', value: ''});
    await assert.rejects(readFileLines(vfs, {ref: '/代码/根.js'}), {code: 'E_AMBIGUOUS'});
    assert.equal((await readFileLines(vfs, {ref: 'z'})).id, 'z'); rows.pop();
});
await check('async project mutation aborts mixed snapshot; guard propagated', async () => {
    let revision = 0;
    const changing = new VirtualFiles(() => [{id: 'changing', path: '/changing', kind: 'code',
        getRevision: () => String(revision), get: async () => {revision++; return 'hello';}}]);
    await assert.rejects(searchFiles(changing, {query: 'hello'}), {code: 'E_QUERY_CHANGED'});
    revision = 0;
    await assert.rejects(readFileLines(changing, {ref: 'changing'}), {code: 'E_QUERY_CHANGED'});
    let alive = true;
    const guarded = vfs.withGuard(() => {if (!alive) {const e = new Error('cancelled'); e.code = 'E_CANCELLED'; throw e;}});
    alive = false; await assert.rejects(findFiles(guarded), {code: 'E_CANCELLED'});
});
await check('legacy search compatibility unchanged', async () => {
    assert.equal((await vfs.search('motion_movesteps', '', 10, 'opcode'))[0].id, 'a');
    assert.equal((await vfs.search('hello', '', 1)).length, 1);
});
await check('newline-heavy and adversarial glob aggregate budgets', async () => {
    const old = rows;
    rows = [{id: 'lines', path: '/lines', kind: 'code', value: '\n'.repeat(limits.fileLines)}];
    const result = await searchFiles(vfs, {query: '^', syntax: 'regex'});
    assert.equal(result.skipped[0].reason, 'line-count'); assert.equal(result.totalExact, false);
    await assert.rejects(readFileLines(vfs, {ref: 'lines'}), {code: 'E_QUERY_LIMIT'});
    rows = Array.from({length: 100}, (_, i) => ({id: String(i), path: '/' + 'x'.repeat(4000), kind: 'code', value: ''}));
    await assert.rejects(findFiles(vfs, {glob: '*'.repeat(200).split('').join('?')}), {code: 'E_QUERY'});
    await assert.rejects(findFiles(vfs, {glob: '*?'.repeat(120)}), {code: 'E_QUERY_LIMIT'});
    rows = old;
});
await check('trusted project epoch invalidates identical-manifest cursor', async () => {
    let epoch = 'project-1';
    const adapter = {assertCurrent: () => vfs.assertCurrent(), sourceList: () => vfs.sourceList(),
        revisionNow: file => vfs.revisionNow(file), getProjectRevision: () => epoch};
    const page = await findFiles(adapter, {limit: 1});
    epoch = 'project-2';
    await assert.rejects(findFiles(adapter, {limit: 1, cursor: page.nextCursor}), {code: 'E_QUERY_CHANGED'});
});
console.log(`${checks.length} focused fileQuery groups passed: ${checks.join('; ')}`);
console.log('Bounded safety: no FS IO/mutation, fixed-width regex subset, revision-bound cursors; no browser/CLI wiring claimed.');
