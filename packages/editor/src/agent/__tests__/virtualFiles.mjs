import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../virtualFiles.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {VirtualFiles} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
let code = 'hello';
let png = Uint8Array.of(0, 1, 2, 255);
const files = new VirtualFiles(() => [
    {id: 'code:1', path: '/代码/test.js', kind: 'code', get: () => code, put: (value, commitGuard) => { commitGuard(); code = value; commitGuard.committed(); }},
    {id: 'image:1', path: '/造型/pixel.png', kind: 'png', get: () => png, put: (value, commitGuard) => { commitGuard(); png = value; commitGuard.committed(); }}
]);
const listed = await files.list('/代码');
assert.equal(listed.length, 1);
assert.equal(listed[0].content, undefined);
const first = await files.read('code:1');
assert.equal(first.content, 'hello');
await assert.rejects(files.write('code:1', 'changed', 'wrong'), {code: 'E_CONFLICT'});
assert.equal(code, 'hello');
assert.equal((await files.write('/代码/test.js', 'changed', first.rev)).content, 'changed');
const binary = await files.read('image:1');
assert.equal(binary.content, 'AAEC/w==');
assert.equal(binary.encoding, 'base64');
await assert.rejects(files.write('image:1', 'not-base64!', binary.rev), {code: 'E_ENCODING'});
assert.deepEqual(png, Uint8Array.of(0, 1, 2, 255));
await files.write('image:1', 'AQIDBA==', binary.rev);
assert.deepEqual(png, Uint8Array.of(1, 2, 3, 4));
const concurrent = await files.read('code:1');
const [firstWrite, secondWrite] = await Promise.allSettled([
    files.write('code:1', 'one', concurrent.rev), files.write('code:1', 'two', concurrent.rev)
]);
assert.equal(firstWrite.status, 'fulfilled');
assert.equal(secondWrite.status, 'rejected');
assert.equal(secondWrite.reason.code, 'E_CONFLICT');
assert.equal(code, 'one');
let allowed = false;
const guarded = new VirtualFiles(() => [{id: 'guarded', path: '/guarded.js', kind: 'code',
    get: () => code, put: (value, commitGuard) => { commitGuard(); code = value; commitGuard.committed(); }, canWrite: () => allowed}]);
assert.equal((await guarded.list())[0].writable, false);
await assert.rejects(guarded.write('guarded', 'blocked', (await guarded.read('guarded')).rev), {code: 'E_PERM'});
allowed = true;
assert.equal((await guarded.list())[0].writable, true);
const searchable = new VirtualFiles(() => [{id: 'blocks:1', path: '/Sprite/main.js', kind: 'blocks',
    get: () => 'motion.movesteps({ STEPS: 10 });\ndata.setvariableto({ $field_VARIABLE: "score" });'}]);
assert.deepEqual((await searchable.search('motion_movesteps', '', 10, 'opcode')).map(hit =>
    [hit.id, hit.line, hit.column]), [['blocks:1', 1, 1]]);
assert.equal((await searchable.search('score', '', 10, 'variable'))[0].line, 2);
assert.deepEqual(await searchable.search('score', '/Other'), []);
await assert.rejects(searchable.search(''), {code: 'E_QUERY'});
const created = new Map();
const scripts = new VirtualFiles(() => [...created].map(([name, value]) => ({
    id: `script:${name}`, path: `/自动化/scripts/${name}.js`, kind: 'script',
    get: () => value, put: (next, commitGuard) => { commitGuard(); created.set(name, next); commitGuard.committed(); }
})), (filePath, value, commitGuard) => {
    if (!/^\/自动化\/scripts\/[A-Za-z][A-Za-z0-9_-]*\.js$/.test(filePath))
        throw new Error('invalid script path');
    const name = filePath.slice('/自动化/scripts/'.length, -3);
    commitGuard();
    created.set(name, value);
    commitGuard.committed(`script:${name}`);
});
const newScript = await scripts.write('/自动化/scripts/demo.js', 'async function main() { return 1; }', null);
assert.equal(newScript.kind, 'script');
assert.equal((await scripts.read(newScript.id)).content, 'async function main() { return 1; }');
await assert.rejects(scripts.write(newScript.path, 'overwrite', null), {code: 'E_CONFLICT'});
assert.equal((await scripts.write(newScript.id, 'async function main() { return 2; }', newScript.rev)).kind, 'script');
await assert.rejects(scripts.write('/other.js', 'wrong place', null));
// ---------- 写入结果带回编译警告 / 提示：单文件写、事务里的每个文件都能看到 ----------
{
    let page = 'a';
    const outcome = {warnings: [{code: 'W_TEST', message: 'careful', line: 1, column: 1, severity: 'warning'}], notes: ['note one'],
        normalizedEqualsInput: false, firstDifference: {line: 1, input: 'a', normalized: 'b'}};
    let pending;
    const source = {id: 'blocks:t', path: '/t/main.js', kind: 'blocks', get: () => page,
        put: (value, commitGuard) => { commitGuard(); page = value; pending = outcome; commitGuard.committed(); },
        takeOutcome: () => { const hit = pending; pending = undefined; return hit; }};
    const withOutcome = new VirtualFiles(() => [source]);
    const before = await withOutcome.read('blocks:t');
    const written = await withOutcome.write('blocks:t', 'b', before.rev);
    assert.deepEqual(written.warnings, outcome.warnings);
    assert.deepEqual(written.notes, outcome.notes);
    assert.equal(written.normalizedEqualsInput, false);
    assert.deepEqual(written.firstDifference, outcome.firstDifference);
    // 没有警告的写入不多出任何字段
    const plain = await new VirtualFiles(() => [{...source, takeOutcome: undefined}]).write('blocks:t', 'c', (await withOutcome.read('blocks:t')).rev);
    assert.ok(!('warnings' in plain) && !('notes' in plain));
    const received = [];
    const again = await withOutcome.read('blocks:t');
    await withOutcome.write('blocks:t', 'd', again.rev, {onCommitted: receipt => received.push(receipt)});
    assert.deepEqual(received[0].warnings, outcome.warnings, 'the receipt object carries the warnings for transactions');
}
console.log('Virtual file revisions, text, binary, conflict and decode checks passed');
