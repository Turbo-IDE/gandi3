import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import ts from 'typescript';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const {outputFiles} = await build({stdin: {contents: "export * from './src/agent/exactEdit'; export * from './src/agent/virtualFiles';",
    resolveDir: root, loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {editFile, VirtualFiles, FileError, EXACT_EDIT_LIMITS} = await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const gate = () => {let release; const promise = new Promise(resolve => {release = resolve;}); return {promise, release};};
const hash = text => createHash('sha256').update(text).digest('hex');
function fixture(text = 'hello', options = {}) {
    const state = {text, hidden: 'seed', writable: true, current: true, puts: 0, checks: 0, creates: 0};
    const source = {id: 'a', path: '/code/a.js', kind: options.kind ?? 'code',
        get: options.asyncGet ? async () => state.text : () => state.text,
        revSeed: () => state.hidden, canWrite: () => state.writable,
        put: (value, guard) => {
            guard(); state.puts++; state.text = options.normalize ? options.normalize(value) : value;
            guard.committed('a', state.text);
        }};
    if (options.asyncGet) source.stamp = () => JSON.stringify([state.text, state.hidden]);
    if (options.check) source.check = async value => {state.checks++; return options.check(value, state);};
    if (options.readOnly) delete source.put;
    const sources = [source];
    const files = new VirtualFiles(() => sources, () => {state.creates++;}, () => {
        if (!state.current) throw new FileError('E_CONTEXT', 'Cancelled');
    });
    const args = async (edits = [{oldText: 'hello', newText: 'world'}], extra = {}) => ({ref: 'a',
        baseRev: (await files.read('a')).rev, edits, ...extra});
    return {state, source, sources, files, args};
}
const span = (value, side) => value.hunks.map(hunk => hunk[side].join('')).join('');

test('TypeScript exactEdit scope has no diagnostics under repository compiler options', () => {
    const config = ts.readConfigFile(root + '/tsconfig.json', ts.sys.readFile);
    assert.equal(config.error, undefined);
    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
    const program = ts.createProgram([root + '/src/agent/exactEdit.ts'], parsed.options);
    const diagnostics = ts.getPreEmitDiagnostics(program).filter(item => !item.file ||
        item.file.fileName.replaceAll('\\', '/').endsWith('/src/agent/exactEdit.ts'));
    assert.deepEqual(diagnostics.map(item => ts.flattenDiagnosticMessageText(item.messageText, '\n')), []);
});

test('sequential exact Unicode replacements preserve CRLF and missing final newline', async () => {
    const f = fixture('header\r\n甲🙂 = 1;\r\ntail');
    const result = await editFile(f.files, await f.args([
        {oldText: '甲🙂', newText: '乙🦊'}, {oldText: '乙🦊 = 1', newText: '乙🦊 = 2'}]));
    assert.equal(f.state.text, 'header\r\n乙🦊 = 2;\r\ntail');
    assert.equal(result.committed, true); assert.equal(result.valid, true);
    assert.equal(result.desiredMatchesActual, true); assert.equal(result.projectionSideEffects, false);
    assert.equal(result.postRev, (await f.files.read('a')).rev);
    assert.deepEqual(result.edits.map(item => item.replacements), [1, 1]);
    assert.equal(span(result.actualDiff, 'removed'), '甲🙂 = 1;\r\n');
    assert.equal(span(result.actualDiff, 'added'), '乙🦊 = 2;\r\n');
    assert.equal(result.actualDiff.before.sha256, hash('header\r\n甲🙂 = 1;\r\ntail'));
    assert.equal(result.actualDiff.after.bytes, Buffer.byteLength(f.state.text));
    assert.equal(result.actualDiff.after.endsWithNewline, false);
    assert.equal(result.content, undefined);
});

test('ambiguous, missing and overlapping matches fail without a write', async () => {
    for (const [text, oldText, reason] of [['aaa', 'aa', 'ambiguous'], ['xx xx', 'xx', 'ambiguous'],
        ['hello', 'missing', 'not-found']]) {
        const f = fixture(text);
        await assert.rejects(editFile(f.files, await f.args([{oldText, newText: 'changed'}])), error => {
            assert.equal(error.code, 'E_MATCH'); assert.equal(error.details.reason, reason); return true;
        });
        assert.equal(f.state.text, text); assert.equal(f.state.puts, 0);
    }
});

test('replaceAll counts left-to-right nonoverlapping occurrences and replacement text is literal', async () => {
    const f = fixture('aaaaa');
    const result = await editFile(f.files, await f.args([{oldText: 'aa', newText: '$&🙂', replaceAll: true}]));
    assert.equal(f.state.text, '$&🙂$&🙂a');
    assert.deepEqual(result.edits, [{index: 0, replacements: 2, mode: 'all-nonoverlapping'}]);
});

test('a later failed edit leaves every earlier edit unapplied', async () => {
    const f = fixture();
    await assert.rejects(editFile(f.files, await f.args([
        {oldText: 'hello', newText: 'world'}, {oldText: 'missing', newText: 'x'}])), {code: 'E_MATCH'});
    assert.equal(f.state.text, 'hello'); assert.equal(f.state.puts, 0);
});

test('stale read revision wins before matching, checking or hooks, including hidden seeds', async () => {
    const f = fixture('hello', {kind: 'blocks', check: () => ({valid: true, diagnostics: []})});
    const args = await f.args([{oldText: 'missing', newText: 'x'}]); f.state.hidden = 'remote';
    let hooks = 0;
    await assert.rejects(editFile(f.files, args, {beforeCommit: () => {hooks++;}}), {code: 'E_CONFLICT'});
    assert.equal(f.state.checks, 0); assert.equal(hooks, 0); assert.equal(f.state.puts, 0);
});

test('dry run validates blocks and returns invalid preview without hooks/writes/creation', async () => {
    const diagnostics = [{severity: 'error', code: 'unknown', message: 'Missing extension'}];
    const f = fixture('hello', {kind: 'blocks', check: () => ({valid: false, diagnostics})});
    let hooks = 0;
    const result = await editFile(f.files, await f.args(undefined, {dryRun: true}), {beforeCommit: () => {hooks++;}});
    assert.equal(result.dryRun, true); assert.equal(result.committed, false); assert.equal(result.valid, false);
    assert.deepEqual(result.check.diagnostics, diagnostics); assert.equal(result.actualDiff, null);
    assert.equal(span(result.plannedDiff, 'added'), 'world'); assert.equal(result.postRev, null);
    assert.equal(f.state.puts + f.state.creates + hooks, 0); assert.equal(f.state.text, 'hello');
});

test('invalid blocks commit reports E_CHECK before hook; generic code does not need a checker', async () => {
    const f = fixture('hello', {kind: 'blocks', check: () => ({valid: false, diagnostics: []})});
    let hooks = 0;
    await assert.rejects(editFile(f.files, await f.args(), {beforeCommit: () => {hooks++;}}), error => {
        assert.equal(error.code, 'E_CHECK'); assert.equal(error.details.valid, false);
        assert.equal(error.details.plannedDiff.changed, true); return true;
    });
    assert.equal(hooks + f.state.puts, 0);
    const generic = fixture(); await editFile(generic.files, await generic.args()); assert.equal(generic.state.checks, 0);
    const absent = fixture('hello', {kind: 'blocks'});
    await assert.rejects(editFile(absent.files, await absent.args()), {code: 'E_CHECK'});
});

test('checker side effects changing revisions and permissions cannot reach a hook or commit', async () => {
    for (const change of ['hidden', 'permission', 'cancel']) {
        const f = fixture('hello', {kind: 'blocks', check: (_, state) => {
            if (change === 'hidden') state.hidden = 'human';
            if (change === 'permission') state.writable = false;
            if (change === 'cancel') state.current = false;
            return {valid: true, diagnostics: []};
        }});
        let hooks = 0;
        await assert.rejects(editFile(f.files, await f.args(), {beforeCommit: () => {hooks++;}}),
            {code: change === 'hidden' ? 'E_CONFLICT' : change === 'permission' ? 'E_PERM' : 'E_CONTEXT'});
        assert.equal(hooks + f.state.puts, 0);
    }
});

test('async hooks cannot bypass hidden CAS, permission loss or cancellation', async () => {
    for (const change of ['hidden', 'text', 'permission', 'cancel']) {
        const f = fixture(); const started = gate(); const proceed = gate();
        const request = editFile(f.files, await f.args(), {beforeCommit: async (content, file) => {
            assert.equal(content, 'world'); assert.equal(file.content, 'hello'); started.release(); await proceed.promise;
        }});
        await started.promise;
        if (change === 'hidden') f.state.hidden = 'human';
        if (change === 'text') f.state.text = 'human';
        if (change === 'permission') f.state.writable = false;
        if (change === 'cancel') f.state.current = false;
        proceed.release();
        await assert.rejects(request, {code: change === 'permission' ? 'E_PERM' : change === 'cancel' ? 'E_CONTEXT' : 'E_CONFLICT'});
        assert.equal(f.state.puts, 0);
    }
});

test('request and hook file mutation cannot change the owned plan or baseRev', async () => {
    const f = fixture(); const args = await f.args();
    await editFile(f.files, args, {beforeCommit: (_, file) => {
        args.edits[0].newText = 'malicious'; args.baseRev = 'wrong'; file.rev = 'wrong'; file.content = 'wrong';
    }});
    assert.equal(f.state.text, 'world');
});

test('queued cancellation/permission/revision changes fail in the final VFS guard', async () => {
    for (const change of ['hidden', 'permission', 'cancel']) {
        const f = fixture(); const started = gate(); const proceed = gate();
        // Occupy the VFS queue with a mutation that fails before its boundary, so its revision is unchanged.
        f.source.put = async (value, guard) => {
            if (value === 'queue-holder') {started.release(); await proceed.promise; throw new Error('release queue');}
            guard(); f.state.text = value; f.state.puts++; guard.committed();
        };
        const args = await f.args();
        const holder = f.files.write('a', 'queue-holder', args.baseRev).catch(() => {});
        await started.promise;
        const hookDone = gate();
        const request = editFile(f.files, args, {beforeCommit: () => {hookDone.release();}});
        await hookDone.promise;
        // Allow exactEdit to pass its after-hook guard and enqueue behind the holder.
        await Promise.resolve(); await Promise.resolve();
        if (change === 'hidden') f.state.hidden = 'human';
        if (change === 'permission') f.state.writable = false;
        if (change === 'cancel') f.state.current = false;
        proceed.release(); await holder;
        await assert.rejects(request, {code: change === 'hidden' ? 'E_CONFLICT' : change === 'permission' ? 'E_PERM' : 'E_CONTEXT'});
        assert.equal(f.state.puts, 0);
    }
});

test('normalization yields separate planned, actual and projection diffs from the exact receipt', async () => {
    const f = fixture('hello', {normalize: value => `${value.trim()}\r\n`});
    const result = await editFile(f.files, await f.args([{oldText: 'hello', newText: ' world '}])) ;
    assert.equal(span(result.plannedDiff, 'added'), ' world ');
    assert.equal(span(result.actualDiff, 'added'), 'world\r\n');
    assert.equal(span(result.projectionDiff, 'removed'), ' world ');
    assert.equal(span(result.projectionDiff, 'added'), 'world\r\n');
    assert.equal(result.desiredMatchesActual, false); assert.equal(result.projectionSideEffects, true);
});

test('malicious reentrant put changing text after commit never becomes the reported actual edit', async () => {
    for (const asyncPut of [false, true]) {
        const f = fixture(); let ownRev;
        const put = (value, guard) => {
            guard(); f.state.text = value.toUpperCase(); guard.committed(); ownRev = f.files.revisionNow('a');
            f.state.text = 'later human edit';
        };
        f.source.put = asyncPut ? async (value, guard) => {put(value, guard); await Promise.resolve();} : put;
        const result = await editFile(f.files, await f.args());
        assert.equal(span(result.actualDiff, 'added'), 'WORLD'); assert.equal(result.postRev, ownRev);
        assert.equal(result.actualDiff.after.sha256, hash('WORLD'));
        assert.notEqual(result.postRev, (await f.files.read('a')).rev); assert.equal(f.state.text, 'later human edit');
    }
});

test('reentrant observer cannot rewrite the owned synchronous receipt object', async () => {
    const f = fixture();
    f.files.observe({before: () => {}, after: ({receipt}) => {
        receipt.postContent = 'forged'; receipt.postRev = 'forged';
    }});
    const result = await editFile(f.files, await f.args());
    assert.equal(result.id, 'a'); assert.equal(span(result.actualDiff, 'added'), 'world');
    assert.equal(result.postRev, (await f.files.read('a')).rev);
});

test('post-commit exceptions and cancellation preserve commit receipt details without fake rollback', async () => {
    for (const change of ['throw', 'cancel', 'remove']) {
        const f = fixture();
        f.source.put = (value, guard) => {
            guard(); f.state.text = value; guard.committed();
            if (change === 'throw') {f.state.text = 'later human'; throw new Error('after mutation');}
            if (change === 'cancel') f.state.current = false;
            if (change === 'remove') f.sources.length = 0;
        };
        await assert.rejects(editFile(f.files, await f.args()), error => {
            assert.ok(error instanceof FileError); assert.equal(error.details.committed, true);
            assert.equal(error.details.rollback, 'not-attempted'); assert.equal(error.details.commitReceipt.id, 'a');
            assert.equal(error.details.commitReceipt.sha256, hash('world'));
            assert.equal(span(error.details.preview.actualDiff, 'added'), 'world'); return true;
        });
        assert.equal(f.state.text, change === 'throw' ? 'later human' : 'world');
    }
});

test('async stamped text sources use supplied synchronous normalized content receipt', async () => {
    const f = fixture('hello', {asyncGet: true, normalize: text => text + '\n'});
    const result = await editFile(f.files, await f.args());
    assert.equal(span(result.actualDiff, 'added'), 'world\n'); assert.equal(result.desiredMatchesActual, false);
    delete f.source.stamp;
    await assert.rejects(editFile(f.files, await f.args([{oldText: 'world', newText: 'x'}])), {code: 'E_CAS_UNSUPPORTED'});
});

test('existing writable UTF-8 files only: no creation, binary, ambiguous paths or null revisions', async () => {
    const f = fixture(); const valid = await f.args();
    await assert.rejects(editFile(f.files, {...valid, ref: '/missing'}), {code: 'E_NOT_FOUND'});
    await assert.rejects(editFile(f.files, {...valid, baseRev: null}), {code: 'E_ARGS'});
    const binary = fixture(Uint8Array.of(1, 2));
    await assert.rejects(editFile(binary.files, await binary.args()), {code: 'E_ENCODING'});
    const readOnly = fixture('hello', {readOnly: true});
    await assert.rejects(editFile(readOnly.files, await readOnly.args()), {code: 'E_READ_ONLY'});
    f.sources.push({...f.source, id: 'b'});
    await assert.rejects(editFile(f.files, {...valid, ref: '/code/a.js'}), {code: 'E_AMBIGUOUS'});
    assert.equal(f.state.creates, 0);
});

test('argument, UTF-8 input sum, intermediate/result and file caps fail without mutation', async () => {
    const f = fixture(); const valid = await f.args();
    for (const edits of [[], Array.from({length: 51}, () => ({oldText: 'a', newText: 'b'})),
        [{oldText: '', newText: 'x'}], [{oldText: 'h', newText: 4}], [{oldText: 'h', newText: 'x', replaceAll: 1}]])
        await assert.rejects(editFile(f.files, {...valid, edits}), {code: 'E_ARGS'});
    for (const edits of [[{oldText: 'h'.repeat(512 * 1024 + 1), newText: ''}],
        [{oldText: 'h', newText: '中'.repeat(180000)}],
        Array.from({length: 3}, () => ({oldText: 'h'.repeat(200000), newText: 'x'.repeat(200000)}))])
        await assert.rejects(editFile(f.files, {...valid, edits}), {code: 'E_EDIT_LIMIT'});
    await assert.rejects(editFile(f.files, {...valid, edits: [{oldText: 'h', newText: '\ud800'}]}), {code: 'E_ENCODING'});
    const large = fixture('x'.repeat(1024 * 1024 + 1));
    await assert.rejects(editFile(large.files, await large.args([{oldText: 'x', newText: 'a', replaceAll: true}])), {code: 'E_EDIT_LIMIT'});
    const expanded = fixture('a'.repeat(600000));
    await assert.rejects(editFile(expanded.files, await expanded.args([{oldText: 'a', newText: 'aa', replaceAll: true}])), {code: 'E_EDIT_LIMIT'});
    assert.equal(f.state.puts + large.state.puts + expanded.state.puts, 0);
});

test('large Unicode and escaped diffs stay within aggregate byte/line caps and hash full inputs', async () => {
    for (const [oldText, newText] of [['甲🙂'.repeat(40000), '乙🦊'.repeat(40000)],
        ['a\n'.repeat(1000), 'b\n'.repeat(1000)], ['\u0000'.repeat(100000), '\u0001'.repeat(100000)]]) {
        const f = fixture(oldText); const result = await editFile(f.files, await f.args([{oldText, newText}]));
        const diffs = [result.plannedDiff, result.actualDiff, result.projectionDiff];
        assert.ok(Buffer.byteLength(JSON.stringify(diffs)) <= EXACT_EDIT_LIMITS.diffBytes);
        assert.ok(diffs.flatMap(value => value.hunks).reduce((sum, hunk) => sum + hunk.removed.length + hunk.added.length, 0) <= 500);
        assert.equal(result.actualDiff.before.sha256, hash(oldText)); assert.equal(result.actualDiff.after.sha256, hash(newText));
        assert.equal(result.actualDiff.before.bytes, Buffer.byteLength(oldText)); assert.equal(result.actualDiff.truncated, true);
        assert.equal(result.actualDiff.hunks[0].omitted.marker, '… omitted …');
    }
});

test('common prefix/suffix diff is an honest contiguous span, not falsely minimal', async () => {
    const f = fixture('header\na\nunchanged\nb\ntail\n');
    const result = await editFile(f.files, await f.args([{oldText: 'a\nunchanged\nb', newText: 'A\nunchanged\nB'}]));
    assert.equal(result.actualDiff.minimal, false); assert.equal(result.actualDiff.hunks.length, 1);
    assert.equal(result.actualDiff.hunks[0].oldStart, 2); assert.equal(result.actualDiff.hunks[0].oldLines, 3);
    assert.equal(span(result.actualDiff, 'removed'), 'a\nunchanged\nb\n');
    assert.equal(span(result.actualDiff, 'added'), 'A\nunchanged\nB\n');
});

test('no-op exact replacement still has accurate unchanged digests and a guarded receipt', async () => {
    const f = fixture(); const result = await editFile(f.files, await f.args([{oldText: 'hello', newText: 'hello'}]));
    assert.equal(result.actualDiff.changed, false); assert.deepEqual(result.actualDiff.hunks, []);
    assert.equal(result.desiredMatchesActual, true); assert.equal(f.state.puts, 1);
});
console.log('Exact edit scoped TypeScript, matching, CAS, checks, cancellation, receipts and bounded diff tests loaded');
