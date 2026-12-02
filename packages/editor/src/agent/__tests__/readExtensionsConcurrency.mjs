// 读取装扩展的并发与一致性：并发读取共享同一次确认和安装、超时后安装仍在继续时补记 installedLog、权限在中途被撤销时降级、
// 换作品清空记录；折叠占位只认代码里的（字符串 / 注释里的不算）；search_files 折叠时 totalExact:false。纯函数 + 桩 env。
//
//   node src/agent/__tests__/readExtensionsConcurrency.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const {outputFiles} = await build({
    stdin: {contents: [
        "export {ensureReadExtensions, ReadExtensionState} from './readExtensions.ts';",
        "export {FileError} from './virtualFiles.ts';",
        "export {expandFoldedLists, foldedListsIn} from './foldedLists.ts';",
        "export {searchFiles} from './fileQuery.ts';"
    ].join('\n'), resolveDir: path.resolve(here, '..'), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')}
});
const {ensureReadExtensions, ReadExtensionState, FileError, expandFoldedLists, foldedListsIn, searchFiles} =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
let passed = 0;
const check = async (name, run) => {await run(); passed++; console.log(`PASS ${name}`);};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const needsOf = (...ids) => new Map(ids.map(id => [id, [`${id}_go`]]));
const makeEnv = (overrides = {}) => {
    const log = {approve: [], installs: [], signals: [], library: 0};
    const env = {
        guard: () => {},
        library: async () => {log.library++; await sleep(5); return {entries: [{id: 'dolly'}, {id: 'other'}], loaded: new Set()};},
        install: async (entry, signal) => {log.installs.push(entry.id); log.signals.push(signal); await sleep(20); return true;},
        approve: async ids => {log.approve.push(ids); await sleep(5); return true;},
        ...overrides
    };
    return {env, log};
};

await check('two concurrent reads share one confirmation and one install; both reports are consistent', async () => {
    const state = new ReadExtensionState();
    const {env, log} = makeEnv();
    const [first, second] = await Promise.all([ensureReadExtensions(needsOf('dolly'), env, state),
        ensureReadExtensions(needsOf('dolly'), env, state)]);
    assert.deepEqual(log.installs, ['dolly'], 'installed once');
    assert.deepEqual(log.approve, [['dolly']], 'asked once');
    assert.deepEqual(first.installed, ['dolly']);
    assert.deepEqual(second.installed, ['dolly'], 'the follower is told it is installed too');
    assert.deepEqual([first.missing, second.missing], [[], []]);
    assert.deepEqual(state.installedLog, ['dolly'], 'logged once');
    assert.equal(state.inflight.size, 0, 'nothing left in flight');
});

await check('concurrent reads with overlapping needs: only the extension nobody has is decided by the second read', async () => {
    const state = new ReadExtensionState();
    const {env, log} = makeEnv();
    const [, second] = await Promise.all([ensureReadExtensions(needsOf('dolly'), env, state),
        ensureReadExtensions(needsOf('dolly', 'other'), env, state)]);
    assert.deepEqual([...log.installs].sort(), ['dolly', 'other']);
    assert.equal(log.installs.filter(id => id === 'dolly').length, 1);
    assert.deepEqual([...second.installed].sort(), ['dolly', 'other']);
});

await check('a declined confirmation is shared by the concurrent read and not asked twice', async () => {
    const state = new ReadExtensionState();
    const {env, log} = makeEnv({approve: async ids => {log.approve.push(ids); await sleep(5); return false;}});
    const [first, second] = await Promise.all([ensureReadExtensions(needsOf('dolly'), env, state),
        ensureReadExtensions(needsOf('dolly'), env, state)]);
    assert.equal(log.approve.length, 1);
    assert.deepEqual([first.missing[0].code, second.missing[0].code], ['E_APPROVAL', 'E_APPROVAL']);
    assert.deepEqual(log.installs, []);
});

await check('the leader is cancelled: the follower does not inherit the cancellation, it decides for itself', async () => {
    const state = new ReadExtensionState();
    let cancelled = false;
    const leader = makeEnv({check: () => {if (cancelled) throw new FileError('E_CANCELLED', 'cancelled');},
        approve: async () => {await sleep(10); cancelled = true; throw new Error('closed');}});
    const follower = makeEnv();
    const results = await Promise.allSettled([ensureReadExtensions(needsOf('dolly'), leader.env, state),
        ensureReadExtensions(needsOf('dolly'), follower.env, state)]);
    assert.equal(results[0].status, 'rejected');
    assert.equal(results[0].reason.code, 'E_CANCELLED');
    assert.equal(results[1].status, 'fulfilled');
    assert.deepEqual(results[1].value.installed, ['dolly']);
    assert.deepEqual(follower.log.installs, ['dolly']);
});

await check('timeout: install is told to abort; when an install ignores the abort and finishes late, installedLog catches up', async () => {
    const state = new ReadExtensionState();
    let finish;
    const {env, log} = makeEnv({timeoutMs: 30, install: (entry, signal) => {
        log.installs.push(entry.id); log.signals.push(signal);
        return new Promise(resolve => {finish = () => resolve(true);});
    }});
    const report = await ensureReadExtensions(needsOf('dolly'), env, state);
    assert.equal(report.missing[0].code, 'E_INSTALL');
    assert.match(report.missing[0].reason, /timed out/);
    assert.equal(log.signals[0].aborted, true, 'the install was asked to stop');
    assert.deepEqual(state.installedLog, [], 'not installed yet');
    assert.ok(state.failures.has('dolly'));
    finish(); await sleep(5);
    assert.deepEqual(state.installedLog, ['dolly'], 'the late install is registered');
    assert.equal(state.failures.has('dolly'), false, 'and the failure memory is dropped');
    assert.equal(state.installing.size, 0);
});

await check('a read that arrives while a timed-out install is still running waits for it instead of installing twice', async () => {
    const state = new ReadExtensionState();
    let finish; let starts = 0;
    const {env} = makeEnv({timeoutMs: 60, install: () => {starts++; return new Promise(resolve => {finish = () => resolve(true);});}});
    const first = await ensureReadExtensions(needsOf('dolly'), env, state);
    assert.equal(first.missing[0].code, 'E_INSTALL');
    state.failures.clear(); // 失败记忆过期后的下一次读取
    // 第二次读取的确认、查库各 5 ms，之后才轮到「等安装」；安装在它开始等之后才结束
    setTimeout(() => finish(), 30);
    const second = await ensureReadExtensions(needsOf('dolly'), env, state);
    assert.equal(starts, 1, 'one install in total');
    assert.deepEqual(second.installed, ['dolly']);
});

await check('permission revoked while waiting for the library / the confirmation: the read degrades (E_PERM), it does not throw', async () => {
    for (const phase of ['library', 'approve']) {
        let revoked = false;
        const {env, log} = makeEnv({
            guard: () => {if (revoked) throw new FileError('E_PERM', 'collab: edit.project revoked');},
            library: async () => {await sleep(5); if (phase === 'library') revoked = true; return {entries: [{id: 'dolly'}], loaded: new Set()};},
            approve: async () => {await sleep(5); if (phase === 'approve') revoked = true; return true;}});
        const report = await ensureReadExtensions(needsOf('dolly'), env, new ReadExtensionState());
        assert.deepEqual(report.missing.map(item => [item.extension, item.code]), [['dolly', 'E_PERM']], phase);
        assert.deepEqual(log.installs, [], `${phase}: nothing installed`);
        assert.match(report.missing[0].reason, /revoked/);
    }
});

await check('permission revoked after the install finished: the extension is still reported installed', async () => {
    let revoked = false;
    const {env} = makeEnv({guard: () => {if (revoked) throw new FileError('E_PERM', 'revoked');},
        install: async () => {await sleep(5); revoked = true; return true;}});
    const state = new ReadExtensionState();
    const report = await ensureReadExtensions(needsOf('dolly'), env, state);
    assert.deepEqual(report.installed, ['dolly']);
    assert.deepEqual(state.installedLog, ['dolly']);
});

await check('switching projects clears the failure memory and the installed log; a late install of the old project does not leak in', async () => {
    const state = new ReadExtensionState();
    let finish;
    const {env} = makeEnv({timeoutMs: 20, install: () => new Promise(resolve => {finish = () => resolve(true);})});
    await ensureReadExtensions(needsOf('dolly'), env, state);
    assert.ok(state.failures.has('dolly'));
    state.installedLog.push('stale');
    state.clear();
    assert.deepEqual([state.failures.size, state.installedLog.length], [0, 0]);
    finish(); await sleep(5);
    assert.deepEqual(state.installedLog, [], 'the old project install is not recorded into the new project');
});

// ---------- 折叠占位 ----------
await check('a placeholder-looking text inside a string or a comment is not a stray placeholder; a real one still is', async () => {
    const lookup = (scope, name) => name === 'inv' ? [1, 2, 3] : undefined;
    const decl = 'const inv = stage.list("inv", [/* 30 items */]);\n';
    const clean = [
        decl + 'looks.say("[/* 3 items */]");',
        decl + "looks.say('[/* 3 items */]');",
        decl + 'looks.say(`[/* 3 items */]`);',
        decl + '// was [/* 3 items */]',
        decl + '/* old [/* 3 items */] */',
        decl + 'looks.say("a \\" [/* 3 items */]");'
    ];
    for (const text of clean) {
        const result = expandFoldedLists(text, lookup);
        assert.deepEqual(result.unresolved, [], text);
        assert.equal(result.expanded, 1);
        assert.ok(result.text.includes('[1,2,3]'));
    }
    const stray = expandFoldedLists(decl + 'looks.say(1); const x = sprite.variable("x", [/* 3 items */]);', lookup);
    assert.deepEqual(stray.unresolved.map(item => [item.name, item.line]), [['?', 2]]);
    const outside = expandFoldedLists(decl + 'looks.say("a"); [/* 3 items */];', lookup);
    assert.equal(outside.unresolved.length, 1);
    assert.deepEqual(foldedListsIn(decl).map(item => item.count), [30]);
});

await check('search_files over folded pages: totalExact:false and folded:true with a hint', async () => {
    const sources = [
        {id: 'blocks:a:1', path: '/s/a.js', kind: 'blocks', stamp: () => 'a', extensionNeeds: () => new Map(),
            get: () => 'const inv = stage.list("inv", [/* 300 items */]);\nlooks.say(inv.length);'},
        {id: 'blocks:a:2', path: '/s/b.js', kind: 'blocks', stamp: () => 'b', extensionNeeds: () => new Map(), get: () => 'looks.say("plain");'}];
    const adapter = {assertCurrent: () => {}, revisionNow: () => 'r', getProjectRevision: () => 'p', sourceList: () => sources};
    const hit = await searchFiles(adapter, {query: 'inv.length'});
    assert.equal(hit.total, 1);
    assert.equal(hit.totalExact, false);
    assert.equal(hit.folded, true);
    assert.match(hit.foldedHint, /full: true/);
    const plain = await searchFiles(adapter, {query: 'plain', prefix: '/s/b.js'});
    assert.equal(plain.totalExact, true);
    assert.equal(plain.folded, undefined);
});

console.log(`${passed} read-extension concurrency and fold checks passed`);
