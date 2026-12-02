import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
const root = fileURLToPath(new URL('../..', import.meta.url));
const bundled = await build({stdin: {contents: `export * from './agent/virtualFiles'; export * from './agent/turns'; export * from './agent/transaction'; export * from './agent/sha256';`, resolveDir: root, loader: 'ts'}, bundle: true, write: false, platform: 'node', format: 'esm', logLevel: 'silent'});
const {VirtualFiles, TurnLog, Transaction, sha256} = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`);
const gate = () => {let release; const promise = new Promise(r => {release = r;}); return {promise, release};};
function fixture({snapshot = false} = {}) {
    const state = new Map([['a', {id: 'a', path: 'a', text: 'before', hidden: 'before-hidden', writable: true}]]);
    let nextPut;
    let failCreate;
    const source = value => ({id: value.id, path: value.path, kind: 'script', get: () => value.text,
        revSeed: () => value.hidden, canWrite: () => value.writable,
        put: (text, guard) => {
            if (nextPut) {const work = nextPut; nextPut = null; return work(value, text, guard);}
            guard?.(); value.text = text; value.hidden = 'ai-hidden'; guard?.committed();
        }, move: (path, guard) => {guard?.(); value.path = path; guard?.committed(); return value.id;},
        remove: guard => {guard?.(); state.delete(value.id); guard?.committed();},
        ...(snapshot ? {snapshot: () => ({text: value.text, hidden: value.hidden}), restore: (old, guard) => {
            guard?.(); Object.assign(value, old); guard?.committed();
        }} : {})});
    const files = new VirtualFiles(() => [...state.values()].map(source), (path, text, guard) => {
        if (failCreate) return failCreate(path, text, guard);
        guard?.(); state.set(path, {id: path, path, text, hidden: '', writable: true}); guard?.committed(path); return path;
    });
    return {state, files, pausePut: fn => {nextPut = fn;}, failCreate: fn => {failCreate = fn;}};
}
const code = expected => error => error.code === expected;
test('synchronous SHA-256 matches platform vectors including Unicode and multi-block data', () => {
    for (const text of ['', 'abc', '中🙂', 'a'.repeat(100000)])
        assert.equal(sha256(text), createHash('sha256').update(text).digest('hex'));
});
test('digest await cannot open a UI overwrite window', async () => {
    const f = fixture(); const before = await f.files.read('a');
    const native = crypto.subtle.digest;
    crypto.subtle.digest = () => {throw new Error('must not await digest');};
    try {await f.files.write('a', 'ai', before.rev); assert.equal(f.state.get('a').text, 'ai');}
    finally {crypto.subtle.digest = native;}
});
for (const mutation of ['write', 'move', 'remove', 'restore']) test(`${mutation} uses full hidden state and permissions`, async () => {
    const f = fixture({snapshot: true}); const before = await f.files.read('a'); f.state.get('a').hidden = 'human';
    const invoke = () => mutation === 'write' ? f.files.write('a', 'ai', before.rev) : mutation === 'move' ?
        f.files.move('a', 'b', before.rev) : mutation === 'remove' ? f.files.remove('a', before.rev) :
            f.files.restore('a', {text: 'old', hidden: 'old'}, before.rev);
    await assert.rejects(invoke(), code('E_CONFLICT')); assert.equal(f.state.get('a').hidden, 'human');
    f.state.get('a').writable = false; await assert.rejects(invoke(), code('E_PERM'));
});
test('media preparation guard catches UI/remote edits, permission loss and cancellation', async () => {
    for (const change of ['edit', 'permission', 'cancel']) {
        const f = fixture(); let valid = true; const scoped = f.files.withGuard(() => {if (!valid) throw Object.assign(new Error('cancelled'), {code: 'E_CONTEXT'});});
        const before = await scoped.read('a'); const started = gate(); const proceed = gate();
        f.pausePut(async (value, text, guard) => {started.release(); await proceed.promise; guard(); value.text = text; guard.committed();});
        const request = scoped.write('a', 'ai', before.rev); await started.promise;
        if (change === 'edit') f.state.get('a').text = 'human';
        if (change === 'permission') f.state.get('a').writable = false;
        if (change === 'cancel') valid = false;
        proceed.release(); await assert.rejects(request, code(change === 'edit' ? 'E_CONFLICT' : change === 'permission' ? 'E_PERM' : 'E_CONTEXT'));
        assert.notEqual(f.state.get('a').text, 'ai');
    }
});
test('async get stamp preserves hidden conflict and fails closed without stamp', async () => {
    let text = 'old', hidden = 'raw', writable = true;
    const src = {id: 'a', path: 'a', kind: 'audio', get: async () => text, stamp: () => JSON.stringify([text, hidden]),
        canWrite: () => writable, put: async (value, guard) => {await Promise.resolve(); guard(); text = value; guard.committed();}};
    const files = new VirtualFiles(() => [src]); const base = await files.read('a'); hidden = 'human';
    await assert.rejects(files.write('a', 'ai', base.rev), code('E_CONFLICT'));
    delete src.stamp; const unsupported = await files.read('a');
    await assert.rejects(files.write('a', 'ai', unsupported.rev), code('E_CAS_UNSUPPORTED'));
});
test('all scoped write/move/remove/restore operations share a queue and observers', async () => {
    const f = fixture({snapshot: true}); const turns = new TurnLog(f.files); const before = await f.files.read('a');
    const requests = [f.files.withGuard(() => {}).write('a', 'ai', before.rev), f.files.withGuard(() => {}).move('a', 'b', before.rev),
        f.files.remove('a', before.rev), f.files.restore('a', {text: 'x', hidden: 'x'}, before.rev)];
    const result = await Promise.allSettled(requests); assert.equal(result.filter(x => x.status === 'fulfilled').length, 1);
    assert.equal(turns.list()[0].files.length, 1);
});
for (const kind of ['ordinary', 'snapshot', 'created', 'move']) for (const human of [false, true])
    test(`${kind} rollback ${human ? 'skips later human edits' : 'restores exact own post-state'}`, async () => {
        const f = fixture({snapshot: kind === 'snapshot'}); const tx = new Transaction(f.files); const base = await f.files.read('a');
        if (kind === 'created') await tx.stage({op: 'write', ref: 'new', content: 'ai', baseRev: null});
        else if (kind === 'move') await tx.stage({op: 'move', ref: 'a', to: 'b', content: 'ai', baseRev: base.rev});
        else await tx.stage({op: 'write', ref: 'a', content: 'ai', baseRev: base.rev});
        await tx.stage({op: 'write', ref: 'fail', content: 'fail', baseRev: null});
        f.failCreate((path, text, guard) => {
            if (path === 'new') {guard(); f.state.set('new', {id: 'new', path: 'new', text, hidden: '', writable: true}); guard.committed('new'); return 'new';}
            if (human) f.state.get(kind === 'created' ? 'new' : 'a').hidden = 'human-hidden';
            throw new Error('later failure');
        });
        let failure; try {await tx.commit();} catch (error) {failure = error;}
        assert.ok(failure); const rollback = failure.details.transaction.rollback;
        if (human) {assert.ok(rollback.every(x => !x.ok)); assert.equal(f.state.get(kind === 'created' ? 'new' : 'a').hidden, 'human-hidden');}
        else {assert.ok(rollback.every(x => x.ok)); if (kind === 'created') assert.equal(f.state.has('new'), false);
            else {assert.equal(f.state.get('a').text, 'before'); assert.equal(f.state.get('a').path, 'a');
                if (kind === 'snapshot') assert.equal(f.state.get('a').hidden, 'before-hidden');}}
    });
test('undo never adopts edits that arrive after synchronous successful mutation receipt', async () => {
    const f = fixture({snapshot: true}); const turns = new TurnLog(f.files); const before = await f.files.read('a');
    f.pausePut(async (value, text, guard) => {guard(); value.text = text; guard.committed(); await Promise.resolve(); value.hidden = 'human';});
    await f.files.write('a', 'ai', before.rev); const undo = await turns.undo();
    assert.equal(undo.restored.length, 0); assert.match(undo.skipped[0].reason, /E_CONFLICT/); assert.equal(f.state.get('a').hidden, 'human');
});
for (const scenario of ['hidden', 'permission', 'created']) test(`undo protects ${scenario}`, async () => {
    const f = fixture({snapshot: true}); const turns = new TurnLog(f.files); const before = await f.files.read('a');
    await f.files.write(scenario === 'created' ? 'new' : 'a', 'ai', scenario === 'created' ? null : before.rev);
    const value = f.state.get(scenario === 'created' ? 'new' : 'a');
    if (scenario === 'permission') value.writable = false; else value.hidden = 'human';
    const undo = await turns.undo(); assert.equal(undo.restored.length + undo.removed.length, 0); assert.equal(undo.skipped.length, 1);
});
test('rollback permission revoked after own write is skipped', async () => {
    const f = fixture({snapshot: true}); const tx = new Transaction(f.files); const before = await f.files.read('a');
    await tx.stage({op: 'write', ref: 'a', content: 'ai', baseRev: before.rev});
    await tx.stage({op: 'write', ref: 'fail', content: 'x', baseRev: null});
    f.failCreate(() => {f.state.get('a').writable = false; throw new Error('fail');});
    await assert.rejects(tx.commit(), error => {assert.equal(error.details.transaction.rollback[0].reason, 'E_PERM'); return true;});
    assert.equal(f.state.get('a').text, 'ai');
});
test('snapshot captured at actual mutation boundary, not at stage/preparation start', async () => {
    const f = fixture({snapshot: true}); const before = await f.files.read('a'); const started = gate(); const proceed = gate();
    let snapshotCount = 0;
    const originalSources = f.files.sourceList.bind(f.files);
    const sources = () => originalSources().map(source => ({...source, snapshot: () => {snapshotCount++; return {text: f.state.get('a').text, hidden: f.state.get('a').hidden};}}));
    const files = new VirtualFiles(sources); const tx = new Transaction(files);
    f.pausePut(async (value, text, guard) => {started.release(); await proceed.promise; guard(); value.text = text; guard.committed();});
    await tx.stage({op: 'write', ref: 'a', content: 'ai', baseRev: before.rev});
    const request = tx.commit(); await started.promise; assert.equal(snapshotCount, 0); // No snapshot before preparation finishes.
    f.state.get('a').hidden = 'human'; proceed.release(); await assert.rejects(request, code('E_CONFLICT'));
    assert.equal(f.state.get('a').hidden, 'human');
});
test('commit receipt survives mutator throwing after successful boundary and prevents human rollback', async () => {
    for (const human of [false, true]) {
        const f = fixture({snapshot: true}); const tx = new Transaction(f.files); const before = await f.files.read('a');
        await tx.stage({op: 'write', ref: 'a', content: 'ai', baseRev: before.rev});
        f.pausePut(async (value, text, guard) => {guard(); value.text = text; guard.committed(); await Promise.resolve();
            if (human) value.hidden = 'human'; throw new Error('post-commit failure');});
        await assert.rejects(tx.commit(), error => {assert.equal(error.details.transaction.rollback[0].ok, !human); return true;});
        assert.equal(f.state.get('a').text, human ? 'ai' : 'before');
    }
});
test('undo normal snapshot and in-place move uses guarded VFS', async () => {
    const f = fixture({snapshot: true}); const turns = new TurnLog(f.files); const before = await f.files.read('a');
    const moved = await f.files.move('a', 'b', before.rev); await f.files.write('a', 'ai', moved.rev);
    const undo = await turns.undo(); assert.deepEqual(undo.skipped, []); assert.deepEqual(undo.restored, ['a']);
    assert.equal(f.state.get('a').text, 'before'); assert.equal(f.state.get('a').hidden, 'before-hidden'); assert.equal(f.state.get('a').path, 'a');
});
test('async media receipts retain base64 encoding and never adopt delayed human byte edits', async () => {
    let bytes = new Uint8Array([1, 2, 3]); let hidden = 'old';
    const source = {id: 'a', path: 'a', kind: 'audio', get: async () => bytes.slice(), stamp: () => JSON.stringify([[...bytes], hidden]),
        put: async (value, guard) => {await Promise.resolve(); guard(); bytes = value.slice(); guard.committed();}};
    const files = new VirtualFiles(() => [source]); const before = await files.read('a');
    const after = await files.write('a', 'BAUG', before.rev); assert.equal(after.encoding, 'base64'); assert.equal(after.content, 'BAUG');
    source.put = async (value, guard) => {guard(); bytes = value.slice(); guard.committed(); await Promise.resolve(); hidden = 'human';};
    const tx = new Transaction(files); await tx.stage({op: 'write', ref: 'a', content: 'BwgJ', baseRev: after.rev});
    // A successful async put may return its exact old receipt, but undo/rollback must use its old postRev.
    const turns = new TurnLog(files); await tx.commit(); const undo = await turns.undo();
    assert.equal(undo.skipped.length, 1); assert.equal(hidden, 'human'); assert.deepEqual([...bytes], [7, 8, 9]);
});
for (const mutation of ['write', 'move', 'remove', 'restore']) test(`deferred ${mutation} checks final CAS after remote edit`, async () => {
    const f = fixture({snapshot: true}); const value = f.state.get('a'); const started = gate(); const proceed = gate();
    const source = f.files.source('a');
    const pause = apply => async (...args) => {const guard = args.at(-1); started.release(); await proceed.promise; guard(); const result = apply(...args); guard.committed(); return result;};
    if (mutation === 'write') source.put = pause(text => {value.text = text;});
    if (mutation === 'move') source.move = pause(path => {value.path = path; return 'a';});
    if (mutation === 'remove') source.remove = pause(() => {f.state.delete('a');});
    if (mutation === 'restore') source.restore = pause(snapshot => {Object.assign(value, snapshot);});
    const files = new VirtualFiles(() => [{...source, path: value.path}]); const base = await files.read('a');
    const request = mutation === 'write' ? files.write('a', 'ai', base.rev) : mutation === 'move' ? files.move('a', 'b', base.rev) :
        mutation === 'remove' ? files.remove('a', base.rev) : files.restore('a', {text: 'old', hidden: 'old'}, base.rev);
    await started.promise; value.hidden = 'remote'; proceed.release(); await assert.rejects(request, code('E_CONFLICT'));
    assert.equal(value.hidden, 'remote'); assert.equal(value.path, 'a'); assert.equal(f.state.has('a'), true);
});
