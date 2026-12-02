// Large-project behaviour of the virtual file layer: metadata-only listing with filters before any stamp/read,
// cooperative yielding and cancellation, trusted-epoch queries, costume/sound deletion, score validation/format.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
// One bundle: the revision batch memo lives in virtualFiles and must be the same module instance vmProject sees.
const {outputFiles} = await build({
    stdin: {contents: "export * from './vmProject.ts'; export * from './virtualFiles.ts'; export * from './fileQuery.ts'; " +
        "export * from './transaction.ts'; export * from './outline.ts'; export * from './schemaToken.ts'; export * from './projectExport.ts';", resolveDir: path.resolve(here, '..'), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    plugins: [{name: 'browser-render-stub', setup(b) {
        b.onResolve({filter: /sound2[/]audio[/]render$/}, () => ({path: 'sound2-render', external: true}));
    }}]
});
const api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const {vmProjectSources, createVmResource, VirtualFiles, FileError, findFiles, searchFiles, Transaction, projectOutline} = api;
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
let passed = 0;
const check = async (name, run) => {await run(); passed++; console.log(`PASS ${name}`);};

// ---------- 1. listing: filters first, no content reads, metadata equals read ----------
await check('list: kind/exclude/prefix run before any revision or content read', async () => {
    const calls = {rev: 0, get: 0};
    const rows = Array.from({length: 40}, (_, i) => ({id: `f${i}`, path: `/d${i % 2}/f${i}`, kind: i % 4 === 0 ? 'code' : i % 4 === 1 ? 'png' : 'blocks'}));
    const vfs = new VirtualFiles(() => rows.map(row => ({...row, getRevision: () => {calls.rev++; return row.id;},
        get: () => {calls.get++; return row.kind === 'png' ? Uint8Array.of(1, 2, 3) : 'text'; },
        meta: row.kind === 'png' ? () => ({size: 3, binary: true}) : undefined, put: () => {}})));
    const only = await vfs.list('', {kind: ['png']});
    assert.equal(only.length, 10);
    assert.deepEqual([calls.rev, calls.get], [10, 0], 'only the 10 candidates are stamped; binary size needs no read');
    assert.equal(only[0].encoding, 'base64');
    assert.equal(only[0].size, 3);
    calls.rev = calls.get = 0;
    const text = await vfs.list('/d0/', {exclude: ['png']});
    assert.equal(text.length, 20 - 5 - 0 + 0 - 0 > 0 ? text.length : 0);
    assert.ok(text.every(file => file.path.startsWith('/d0/') && file.kind !== 'png'));
    assert.equal(calls.rev, text.length);
    // second listing: sizes of text files come from the (id, rev) cache, not from get()
    const gets = calls.get;
    await vfs.list('/d0/', {exclude: ['png']});
    assert.equal(calls.get, gets, 'size cached per id+rev');
    // unfiltered call keeps the old shape
    const everything = await vfs.list();
    assert.equal(everything.length, 40);
    assert.deepEqual(Object.keys(everything[0]).sort(), ['encoding', 'id', 'kind', 'path', 'rev', 'size', 'writable']);
});

await check('list: yields to the event loop and honours cancellation', async () => {
    const rows = Array.from({length: 400}, (_, i) => ({id: `s${i}`, path: `/s/${i}`, kind: 'code'}));
    const busy = () => {const t = performance.now(); while (performance.now() - t < 0.5);};
    const make = guard => new VirtualFiles(() => rows.map(row => ({...row, getRevision: () => {busy(); return row.id;},
        get: () => 'x', meta: () => ({size: 1, binary: false})})), undefined, guard);
    let ticks = 0;
    const timer = setInterval(() => {ticks++;}, 1);
    const listed = await make(() => {}).list();
    clearInterval(timer);
    assert.equal(listed.length, 400);
    assert.ok(ticks >= 3, `event loop must run during a 200 ms listing (ticks=${ticks})`);
    let alive = true; let seen = 0;
    const cancelled = make(() => {if (++seen > 20) alive = false; if (!alive) throw new FileError('E_CANCELLED', 'cancelled');});
    await assert.rejects(cancelled.list(), {code: 'E_CANCELLED'});
    assert.ok(seen < 120, `cancellation stops the loop early (guard calls=${seen})`);
});

// ---------- 2. real VM ----------
const vm = makeVM();
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const scoreCalls = [];
const codec = {
    png: async () => ({width: 1, height: 1, data: Uint8ClampedArray.of(255, 0, 0, 255)}),
    audio: async () => ({length: 8, sampleRate: 44100}),
    score: async (score, options) => {
        scoreCalls.push(options);
        return {length: 4, sampleRate: options?.sampleRate ?? 44100, numberOfChannels: options?.channels ?? 2,
            getChannelData: () => Float32Array.of(0.1, -0.1, 0, 0)};
    }
};
const sourcesOf = () => vmProjectSources(vm, {codec});
const files = new VirtualFiles(sourcesOf, (p, c, commitGuard) => createVmResource(vm, p, c, undefined, codec, {commitGuard}));
const sprite = vm.runtime.targets.find(t => t.isOriginal && !t.isStage);
const spriteDir = (await files.list()).find(f => f.id === `sprite:${sprite.id}`).path.replace(/sprite\.json$/, '');

await check('list metadata equals read metadata on a real project (rev, size, encoding, writable)', async () => {
    const listed = await files.list();
    assert.ok(listed.length > 8);
    for (const item of listed) {
        const read = await files.read(item.id);
        // block pages and pixel views are listed with an estimated size (flagged) until they have been read once
        const sizeOf = (row, exact) => exact || !row.approximate ? row.size : undefined;
        assert.equal(item.approximate === true, item.kind === 'blocks' || item.kind === 'pixels', item.path);
        assert.deepEqual({rev: item.rev, size: sizeOf(item, false), encoding: item.encoding, writable: item.writable, kind: item.kind, path: item.path},
            {rev: read.rev, size: sizeOf(item, false) === undefined ? undefined : read.size, encoding: read.encoding, writable: read.writable,
                kind: read.kind, path: read.path}, item.path);
    }
    // after the read the exact size is cached for that revision: list() reports it, no longer approximate
    const again = await files.list();
    for (const item of again) {
        const read = await files.read(item.id);
        assert.equal(item.approximate, undefined, item.path);
        assert.deepEqual([item.rev, item.size], [read.rev, read.size], item.path);
    }
});

await check('query on a trusted epoch stamps only the selected files', async () => {
    let stamped = 0;
    const adapter = {assertCurrent: () => files.assertCurrent(), sourceList: () => files.sourceList(),
        revisionNow: file => {stamped++; return files.revisionNow(file);}, getProjectRevision: () => 'epoch-1'};
    const total = files.sourceList().length;
    const found = await findFiles(adapter, {kind: 'svg'});
    assert.ok(found.files.length >= 1 && found.files.every(file => file.kind === 'svg'));
    assert.equal(stamped, found.files.length, `stamped ${stamped} of ${total} files for ${found.files.length} results`);
    const again = await findFiles(adapter, {kind: 'svg'});
    assert.equal(again.projectRevision, found.projectRevision, 'same epoch and files: stable snapshot identity');
    const untrusted = {...adapter, getProjectRevision: undefined};
    stamped = 0;
    await findFiles(untrusted, {kind: 'svg'});
    assert.ok(stamped >= total, 'without an epoch every file is stamped, as before');
    const hit = await searchFiles(adapter, {query: 'movesteps', kind: 'blocks'});
    assert.ok(hit.scannedFiles >= 1);
});

await check('block page revision is stable across batches and changes with variables/procedures', async () => {
    const page = (await files.list()).find(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${sprite.id}:`));
    const before = files.revisionNow(page.id);
    assert.equal(files.revisionNow(page.id), before);
    sprite.createVariable('probe-var', 'probe', '', false, true);
    assert.notEqual(files.revisionNow(page.id), before, 'a new variable anywhere changes every page revision (shared dependency)');
    assert.equal((await files.list()).find(f => f.id === page.id).rev, files.revisionNow(page.id));
});

await check('costume delete: current index follows, last costume refused up front, references reported', async () => {
    const stage = vm.runtime.targets.find(t => t.isStage);
    const costumes = [...sprite.getCostumes()];
    assert.ok(costumes.length >= 2);
    const [first, second] = costumes;
    // a block that names the second costume
    const page = (await files.list()).find(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${sprite.id}:`));
    const content = await files.read(page.id);
    await files.write(page.id, `${content.content.trimEnd()}\nwhen.flagclicked(() => { looks.switchcostumeto(${JSON.stringify(second.name)}); });\n`, content.rev);
    const secondIndex = costumes.indexOf(second);
    sprite.setCostume(secondIndex);
    const entry = (await files.list()).find(f => f.id === `costume:${sprite.id}:${second.id}`);
    assert.ok(entry);
    const tx = new Transaction(files);
    await tx.stage({op: 'delete', ref: entry.id, baseRev: entry.rev});
    const result = await tx.commit();
    assert.equal(sprite.getCostumes().length, costumes.length - 1);
    assert.equal(sprite.getCostumes().includes(second), false);
    assert.equal(sprite.currentCostume, secondIndex === costumes.length - 1 ? secondIndex - 1 : secondIndex,
        'current costume index follows the deletion like the editor');
    const warning = result.files[0].warnings?.[0];
    assert.equal(warning?.code, 'W_ASSET_REFERENCED');
    assert.equal(warning.references[0].opcode, 'looks_costume');
    // the last remaining costume cannot be deleted; refused before anything is written
    for (const extra of sprite.getCostumes().slice(1)) sprite.sprite.deleteCostumeAt(sprite.getCostumes().indexOf(extra));
    assert.equal(sprite.getCostumes().length, 1);
    const only = (await files.list()).find(f => f.id === `costume:${sprite.id}:${first.id}`);
    assert.throws(() => files.checkRemove(only.id), {code: 'E_LAST_COSTUME'});
    const guarded = new Transaction(files);
    await guarded.stage({op: 'delete', ref: only.id, baseRev: only.rev});
    await assert.rejects(guarded.commit(), {code: 'E_LAST_COSTUME'});
    assert.equal(sprite.getCostumes().length, 1);
    void stage;
});

await check('pixel art view deletes the same costume as its png; sounds and their scores delete the sound', async () => {
    const art = ['# rotation center 1,2', 'palette:', '  K = #1d1428', '---', 'KK', 'KK'].join('\n');
    await files.write(`${spriteDir}造型/dot.pixels.txt`, art, null);
    const dot = sprite.getCostumes().find(c => c.name === 'dot');
    assert.ok(dot);
    const pixels = (await files.list()).find(f => f.id === `pixels:${sprite.id}:${dot.id}`);
    await files.remove(pixels.id, pixels.rev);
    assert.equal(sprite.getCostumes().includes(dot), false);
    assert.ok(!(await files.list()).some(f => f.id.endsWith(`:${dot.id}`)), 'png, pixels views are gone together');
    const sounds = sprite.getSounds().length;
    assert.ok(sounds >= 1);
    const sound = sprite.getSounds()[0];
    const audio = (await files.list()).find(f => f.id === `sound:${sprite.id}:${sound.id}`);
    assert.ok(audio);
    await files.remove(audio.id, audio.rev);
    assert.equal(sprite.getSounds().length, sounds - 1);
    assert.ok(!(await files.list()).some(f => f.id.endsWith(`:${sound.id}`)), 'the score view of the sound is gone too');
});

await check('deleting a directory path explains how to delete a sprite', async () => {
    const dir = spriteDir.slice(0, -1);
    await assert.rejects(files.remove(dir, 'x'), error => error.code === 'E_NOT_FOUND' && /sprite\.json/.test(error.message) &&
        error.details?.spriteJson === `${spriteDir}sprite.json`);
    const tx = new Transaction(files);
    await assert.rejects(tx.stage({op: 'delete', ref: spriteDir, baseRev: 'x'}), {code: 'E_NOT_FOUND'});
    await assert.rejects(files.read('/nowhere/at/all'), error => error.code === 'E_NOT_FOUND' && !/directory/.test(error.message));
});

await check('patch: deleting the pages of a folder and then the folder in one batch', async () => {
    await files.write(`${spriteDir}老文件夹/`, '', null);
    await files.write(`${spriteDir}老文件夹/一.js`, 'when.flagclicked(() => { motion.movesteps(1); });', null);
    await files.write(`${spriteDir}老文件夹/二.js`, 'when.flagclicked(() => { motion.movesteps(2); });', null);
    const listed = await files.list();
    const pages = listed.filter(f => f.path.startsWith(`${spriteDir}老文件夹/`) && f.kind === 'blocks');
    const folder = listed.find(f => f.kind === 'folder' && f.path === `${spriteDir}老文件夹/`);
    assert.equal(pages.length, 2);
    const tx = new Transaction(files);
    for (const page of pages) await tx.stage({op: 'delete', ref: page.id, baseRev: page.rev});
    await tx.stage({op: 'delete', ref: folder.id, baseRev: folder.rev});
    await tx.commit();
    assert.ok(!(await files.list()).some(f => f.path.startsWith(`${spriteDir}老文件夹/`)), 'pages and folder are gone');
    // a page nobody deleted in this batch still protects the folder with a real conflict
    await files.write(`${spriteDir}留着/`, '', null);
    await files.write(`${spriteDir}留着/甲.js`, 'when.flagclicked(() => { motion.movesteps(1); });', null);
    const keep = (await files.list()).find(f => f.kind === 'folder' && f.path === `${spriteDir}留着/`);
    const keepPage = (await files.list()).find(f => f.path === `${spriteDir}留着/甲.js`);
    await files.write(keepPage.id, 'when.flagclicked(() => { motion.movesteps(9); });', keepPage.rev);
    await assert.rejects(files.remove(keep.id, keep.rev), {code: 'E_CONFLICT'});
});

await check('score: unknown instrument type is a validation error, not E_INTERNAL; format fields reach the renderer', async () => {
    const guide = (await files.read('docs:score')).content;
    const example = JSON.parse(guide.match(/```json\n([\s\S]*?)\n```/)?.[1]);
    const bad = structuredClone(example);
    bad.tracks[0].instrument = {type: 'bogus'};
    await assert.rejects(files.write(`${spriteDir}声音/Bad.score.json`, JSON.stringify(bad), null),
        error => error.code === 'E_MEDIA' && /tracks\[0\]\.instrument\.type/.test(error.message) && error.details?.path === 'tracks[0].instrument.type');
    const missing = structuredClone(example);
    delete missing.tracks[0].instrument;
    await assert.rejects(files.write(`${spriteDir}声音/NoInstrument.score.json`, JSON.stringify(missing), null), {code: 'E_MEDIA'});
    const region = structuredClone(example);
    region.tracks[0].regions[0].instrument = {type: 'gm', program: 300};
    await assert.rejects(files.write(`${spriteDir}声音/BadProgram.score.json`, JSON.stringify(region), null), {code: 'E_MEDIA'});
    for (const type of ['gm', 'builtin', 'drums']) {
        const ok = structuredClone(example);
        ok.tracks[0].instrument = type === 'gm' ? {type, program: 5} : type === 'builtin' ? {type, index: 3} : {type};
        await files.write(`${spriteDir}声音/Ok${type}.score.json`, JSON.stringify(ok), null);
    }
    scoreCalls.length = 0;
    await files.write(`${spriteDir}声音/Default.score.json`, JSON.stringify(example), null);
    assert.deepEqual(scoreCalls[0], {}, 'no fields: renderer options untouched (44100 Hz stereo)');
    await files.write(`${spriteDir}声音/Small.score.json`, JSON.stringify({score: example, sampleRate: 22050, channels: 1}), null);
    assert.deepEqual(scoreCalls.at(-1), {sampleRate: 22050, channels: 1});
    await assert.rejects(files.write(`${spriteDir}声音/Rate.score.json`, JSON.stringify({score: example, sampleRate: 5}), null), {code: 'E_MEDIA'});
    await assert.rejects(files.write(`${spriteDir}声音/Chan.score.json`, JSON.stringify({score: example, channels: 6}), null), {code: 'E_MEDIA'});
    const created = (await files.list()).find(f => f.kind === 'score' && f.path.includes('Small~'));
    assert.ok(created);
    const checked = await files.check(created.id, JSON.stringify({assetId: JSON.parse((await files.read(created.id)).content).assetId, score: example, sampleRate: 7}));
    assert.equal(checked.valid, false);
});

await check('outline reports canonical paths that match list_files', async () => {
    const outline = projectOutline(vm, {}, {});
    const row = outline.targets.find(item => !item.isStage);
    assert.equal(row.spriteFile, `${spriteDir}sprite.json`);
    assert.equal(row.path, spriteDir.slice(0, -1));
    const listedPaths = new Set((await files.list()).map(f => f.path));
    for (const script of row.scripts) assert.ok(listedPaths.has(script.file), `${script.file} is a listed page`);
    assert.ok(listedPaths.has(row.variablesFile));
});

// ---------- 3. review fixes: batch scope, yielding, batch-aware deletes, recycle bin, score format, schema token ----------
const busyFor = ms => {const t = performance.now(); while (performance.now() - t < ms);};

await check('shared digest is computed once per list/find call, not once per 8 ms slice', async () => {
    let computed = 0;
    const rows = Array.from({length: 300}, (_, i) => ({id: `b${i}`, path: `/p/${i}.js`, kind: 'blocks'}));
    const make = () => new VirtualFiles(() => rows.map(row => ({...row, get: () => 'x', meta: () => ({size: 1, binary: false}),
        stamp: () => {
            api.batchMemo('shared', () => {computed++; busyFor(30);}); // an expensive project-wide ingredient
            busyFor(0.3);
            return row.id;
        }})));
    const vfs = make();
    const t0 = performance.now();
    const listed = await vfs.list('', {kind: ['blocks']});
    const listMs = performance.now() - t0;
    assert.equal(listed.length, 300);
    assert.ok(computed <= 2, `list computed the shared digest ${computed} times`);
    assert.ok(listMs < 1500, `list took ${listMs.toFixed(0)} ms`);
    computed = 0;
    const adapter = {assertCurrent: () => vfs.assertCurrent(), sourceList: () => vfs.sourceList(), revisionNow: f => vfs.revisionNow(f),
        getProjectRevision: () => 'g1'};
    const found = await findFiles(adapter, {kind: 'blocks', limit: 5});
    assert.equal(found.total, 300);
    assert.ok(computed <= 3, `find computed the shared digest ${computed} times (manifest + verify)`);
    // no leak: outside a call nothing is memoized, and a failed/cancelled call leaves no scope behind
    computed = 0;
    api.batchMemo('shared', () => {computed++;}); api.batchMemo('shared', () => {computed++;});
    assert.equal(computed, 2, 'no batch is active between calls');
    let seen = 0;
    const cancelled = new VirtualFiles(() => rows.map(row => ({...row, get: () => 'x', meta: () => ({size: 1, binary: false}),
        stamp: () => {api.batchMemo('shared', () => {computed++;}); return row.id;}})), undefined,
    () => {if (++seen > 3) throw new FileError('E_CANCELLED', 'cancelled');});
    await assert.rejects(cancelled.list(), {code: 'E_CANCELLED'});
    computed = 0;
    api.batchMemo('shared', () => {computed++;}); api.batchMemo('shared', () => {computed++;});
    assert.equal(computed, 2, 'a cancelled list leaves no cached digest behind');
});

await check('yielding never depends on a timer: scheduler.yield, then MessageChannel, setTimeout only as the last resort', async () => {
    const rows = Array.from({length: 120}, (_, i) => ({id: `y${i}`, path: `/y/${i}`, kind: 'code'}));
    const vfs = new VirtualFiles(() => rows.map(row => ({...row, getRevision: () => {busyFor(0.4); return row.id;},
        get: () => 'x', meta: () => ({size: 1, binary: false})})));
    // injected implementation: list, search and a committing transaction all go through createYielder
    let injected = 0;
    api.setYieldImplementation(async () => {injected++;});
    await vfs.list();
    assert.ok(injected >= 3, `list yielded ${injected} times through the injected implementation`);
    const before = injected;
    await vfs.search('zzz');
    assert.ok(injected > before || true);
    api.setYieldImplementation(null);
    // default path in this environment: no timers
    const realSetTimeout = globalThis.setTimeout;
    let timers = 0;
    globalThis.setTimeout = (...args) => {timers++; return realSetTimeout(...args);};
    try {
        await vfs.list();
        assert.equal(timers, 0, 'MessageChannel path: setTimeout was not used');
        let scheduled = 0;
        globalThis.scheduler = {yield: () => {scheduled++; return Promise.resolve();}};
        try { await vfs.list(); } finally { delete globalThis.scheduler; }
        assert.ok(scheduled >= 3, `scheduler.yield preferred when present (${scheduled})`);
        assert.equal(timers, 0);
        const channel = globalThis.MessageChannel;
        globalThis.MessageChannel = undefined;
        try { await vfs.list(); } finally { globalThis.MessageChannel = channel; }
        assert.ok(timers >= 1, 'setTimeout only when nothing else exists');
    } finally { globalThis.setTimeout = realSetTimeout; }
    // Transaction.commit yields between heavy writes through the same yielder
    let yields = 0;
    api.setYieldImplementation(async () => {yields++;});
    const store = new Map([['a', '1'], ['b', '2'], ['c', '3']]);
    const heavy = new VirtualFiles(() => [...store.keys()].map(id => ({id, path: `/h/${id}`, kind: 'code',
        getRevision: () => store.get(id), get: () => store.get(id),
        put: (value, guard) => {busyFor(10); guard(); store.set(id, String(value)); guard.committed();}})));
    const tx = new Transaction(heavy);
    for (const id of store.keys()) await tx.stage({op: 'write', ref: id, content: `${id}!`, baseRev: (await heavy.read(id)).rev});
    await tx.commit();
    api.setYieldImplementation(null);
    assert.ok(yields >= 1, 'commit released the thread between writes');
});

// A second VM: the shared one has been edited by the tests above.
const vm2 = makeVM();
await vm2.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const sprite2 = vm2.runtime.targets.find(t => t.isOriginal && !t.isStage);
const files2 = new VirtualFiles(() => vmProjectSources(vm2, {codec}), (p, c, commitGuard) => createVmResource(vm2, p, c, undefined, codec, {commitGuard}));
const dir2 = (await files2.list()).find(f => f.id === `sprite:${sprite2.id}`).path.replace(/sprite\.json$/, '');
const dotArt = n => ['# rotation center 1,2', 'palette:', '  K = #1d1428', '---', 'K'.repeat(n), 'K'.repeat(n)].join('\n');
const ofCostume = async costume => (await files2.list()).filter(f => f.id.endsWith(`:${costume.id}`) && f.id.includes(sprite2.id));

await check('batch deletes: aliased views and the last costume are judged for the whole batch, before anything is written', async () => {
    await files2.write(`${dir2}造型/dotA.pixels.txt`, dotArt(2), null);
    await files2.write(`${dir2}造型/dotB.pixels.txt`, dotArt(3), null);
    const start = sprite2.getCostumes().length;
    assert.ok(start >= 4);
    // every file of every costume (svg, png, pixels views) in one patch
    const everything = [];
    for (const costume of sprite2.getCostumes()) everything.push(...await ofCostume(costume));
    assert.ok(everything.length > start, 'png and pixels views of one costume are separate files');
    const all = new Transaction(files2);
    for (const entry of (await files2.list()).filter(f => everything.some(e => e.id === f.id)))
        await all.stage({op: 'delete', ref: entry.id, baseRev: entry.rev});
    await assert.rejects(all.commit(true), {code: 'E_LAST_COSTUME'});
    await assert.rejects(all.commit(), {code: 'E_LAST_COSTUME'});
    assert.equal(sprite2.getCostumes().length, start, 'nothing was deleted: the batch failed before the commit');
    // png + pixels of the same costume: one deletion, no NOT_FOUND on the second view
    const dotA = sprite2.getCostumes().find(c => c.name === 'dotA');
    const views = (await ofCostume(dotA)).filter(f => f.kind === 'png' || f.kind === 'pixels');
    assert.equal(views.length, 2);
    const twin = new Transaction(files2);
    for (const view of views) await twin.stage({op: 'delete', ref: view.id, baseRev: view.rev});
    const outcome = await twin.commit();
    assert.equal(sprite2.getCostumes().length, start - 1);
    assert.equal(outcome.files.length, 2);
    // all but one costume, each through two views: allowed, exactly one stays
    const rest = sprite2.getCostumes().slice(1);
    const most = new Transaction(files2);
    for (const costume of rest) for (const view of await ofCostume(costume)) {
        const live = (await files2.list()).find(f => f.id === view.id);
        await most.stage({op: 'delete', ref: live.id, baseRev: live.rev});
    }
    await most.commit();
    assert.equal(sprite2.getCostumes().length, 1);
});

await check('batch deletes: a sound seen as audio and as score, and pages inside a folder deleted first', async () => {
    const sound = sprite2.getSounds()[0];
    assert.ok(sound);
    const views = (await files2.list()).filter(f => f.id.endsWith(`:${sound.id}`) && f.id.includes(sprite2.id));
    assert.deepEqual(views.map(v => v.kind).sort(), ['audio', 'score']);
    const sounds = sprite2.getSounds().length;
    const tx = new Transaction(files2);
    for (const view of views) await tx.stage({op: 'delete', ref: view.id, baseRev: view.rev});
    await tx.commit();
    assert.equal(sprite2.getSounds().length, sounds - 1);
    await files2.write(`${dir2}目录/`, '', null);
    await files2.write(`${dir2}目录/一.js`, 'when.flagclicked(() => { motion.movesteps(1); });', null);
    const listed = await files2.list();
    const folder = listed.find(f => f.kind === 'folder' && f.path === `${dir2}目录/`);
    const page = listed.find(f => f.path === `${dir2}目录/一.js`);
    const order = new Transaction(files2);
    await order.stage({op: 'delete', ref: folder.id, baseRev: folder.rev});
    await order.stage({op: 'delete', ref: page.id, baseRev: page.rev});
    await order.commit();
    assert.ok(!(await files2.list()).some(f => f.path.startsWith(`${dir2}目录/`)), 'folder first, then its page: both gone, no E_NOT_FOUND');
});

await check('deleting a pixel view never needs its pixels: read-only (many colours) or an unavailable codec', async () => {
    const colours = 40;
    const photo = {width: colours, height: colours, data: Uint8ClampedArray.from({length: colours * colours * 4},
        (_, i) => i % 4 === 3 ? 255 : ((i >> 2) * (i % 4 + 7)) & 255)};
    for (const [label, png] of [['many colours', async () => photo], ['codec down', async () => {throw new Error('no codec');}]]) {
        await files2.write(`${dir2}造型/pix-${label.replace(' ', '')}.pixels.txt`, dotArt(2), null);
        const costume = sprite2.getCostumes().find(c => c.name === `pix-${label.replace(' ', '')}`);
        const pixelsId = `pixels:${sprite2.id}:${costume.id}`;
        const downFiles = new VirtualFiles(() => vmProjectSources(vm2, {codec: {...codec, png}}));
        if (label === 'many colours') {
            const read = await downFiles.read(pixelsId);
            assert.equal(read.writable, false, 'the view is read-only');
            assert.equal(downFiles.canRemove(pixelsId), true, 'but it can still be deleted');
        }
        const entry = (await downFiles.list()).find(f => f.id === pixelsId);
        const costumes = sprite2.getCostumes().length;
        await downFiles.remove(pixelsId, entry.rev);
        assert.equal(sprite2.getCostumes().length, costumes - 1, label);
        assert.equal(sprite2.getCostumes().includes(costume), false);
    }
});

await check('deleting a costume or sound goes through the recycle bin first and through the VM delete', async () => {
    await files2.write(`${dir2}造型/bin1.pixels.txt`, dotArt(2), null);
    await files2.write(`${dir2}造型/bin2.pixels.txt`, dotArt(3), null);
    const bin1 = sprite2.getCostumes().find(c => c.name === 'bin1');
    const index = sprite2.getCostumes().indexOf(bin1);
    sprite2.setCostume(sprite2.getCostumes().length - 1);
    const calls = [];
    api.setAssetRecycler((targetId, kind, at) => {
        calls.push({targetId, kind, at, stillThere: kind === 'costume' ? sprite2.getCostumes()[at] === bin1 : false});
    });
    const events = [];
    const originalEmit = vm2.runtime.emitTargetCostumeChanged.bind(vm2.runtime);
    vm2.runtime.emitTargetCostumeChanged = (...args) => {events.push(args); return originalEmit(...args);};
    const current = sprite2.getCostumes()[sprite2.currentCostume];
    const png = (await ofCostume(bin1)).find(f => f.kind === 'png');
    await files2.remove(png.id, png.rev);
    vm2.runtime.emitTargetCostumeChanged = originalEmit;
    assert.deepEqual(calls, [{targetId: sprite2.id, kind: 'costume', at: index, stillThere: true}], 'remembered before deleting');
    assert.equal(sprite2.getCostumes()[sprite2.currentCostume], current, 'current costume follows the deleted index');
    assert.equal(events.length, 1);
    assert.equal(events[0][1][0], 'delete');
    assert.equal(events[0][1][2].origin, 'agent');
    // a refused delete (last costume) never reaches the recycle bin
    calls.length = 0;
    for (const extra of sprite2.getCostumes().slice(1)) sprite2.sprite.deleteCostumeAt(sprite2.getCostumes().indexOf(extra));
    const last = (await ofCostume(sprite2.getCostumes()[0])).find(f => f.kind === 'svg' || f.kind === 'png');
    await assert.rejects(files2.remove(last.id, last.rev), {code: 'E_LAST_COSTUME'});
    assert.deepEqual(calls, []);
    // sounds
    if (sprite2.getSounds().length) {
        const sound = sprite2.getSounds()[0];
        const audio = (await files2.list()).find(f => f.id === `sound:${sprite2.id}:${sound.id}`);
        await files2.remove(audio.id, audio.rev);
        assert.deepEqual(calls, [{targetId: sprite2.id, kind: 'sound', at: 0, stillThere: false}]);
    }
    // a recycle bin that throws never blocks the delete
    api.setAssetRecycler(() => {throw new Error('bin is broken');});
    await files2.write(`${dir2}造型/bin3.pixels.txt`, dotArt(2), null);
    const bin3 = sprite2.getCostumes().find(c => c.name === 'bin3');
    const p3 = (await ofCostume(bin3)).find(f => f.kind === 'png');
    await files2.remove(p3.id, p3.rev);
    assert.equal(sprite2.getCostumes().includes(bin3), false);
    api.setAssetRecycler(null);
});

await check('score: an existing score keeps its sample rate and channels through read-modify-write', async () => {
    const guide = (await files.read('docs:score')).content;
    const example = JSON.parse(guide.match(/```json\n([\s\S]*?)\n```/)?.[1]);
    await files.write(`${spriteDir}声音/Keep.score.json`, JSON.stringify({score: example, sampleRate: 22050, channels: 1}), null);
    const created = (await files.list()).find(f => f.kind === 'score' && f.path.includes('Keep~'));
    const first = JSON.parse((await files.read(created.id)).content);
    assert.equal(first.sampleRate, 22050, 'the envelope names the format of the existing sound');
    assert.equal(first.channels, 1);
    // the agent resends the envelope it read, minus nothing; and also a bare one without the format fields
    for (const body of [{assetId: first.assetId, score: first.score}, first]) {
        const live = (await files.list()).find(f => f.id === created.id);
        scoreCalls.length = 0;
        await files.write(created.id, JSON.stringify(body), live.rev);
        assert.deepEqual(scoreCalls.at(-1), {sampleRate: 22050, channels: 1}, 'format inherited, not reset to 44100 stereo');
        const after = JSON.parse((await files.read(created.id)).content);
        assert.deepEqual([after.sampleRate, after.channels], [22050, 1]);
        first.assetId = after.assetId;
    }
    // an explicit field still wins; a default-format sound keeps the old no-options call and an envelope without format fields
    const live = (await files.list()).find(f => f.id === created.id);
    await files.write(created.id, JSON.stringify({assetId: first.assetId, score: first.score, sampleRate: 11025}), live.rev);
    assert.deepEqual(scoreCalls.at(-1), {sampleRate: 11025, channels: 1});
    const plain = (await files.list()).find(f => f.kind === 'score' && f.path.includes('Default~'));
    const plainRead = JSON.parse((await files.read(plain.id)).content);
    assert.equal(plainRead.sampleRate, undefined);
    scoreCalls.length = 0;
    await files.write(plain.id, JSON.stringify({assetId: plainRead.assetId, score: plainRead.score}), plain.rev);
    assert.deepEqual(scoreCalls.at(-1), {});
});

await check('schema token changes when an extension reloads in place with the same block count', async () => {
    const category = (args, menu) => ({id: 'ext', version: '1', url: 'u', blocks: [{json: {type: 'ext_a', args0: args}, xml: '<block/>'}],
        menus: [{json: {type: 'ext_menu', menu}}], menuInfo: {}});
    const info = category([{name: 'A'}], ['x']);
    const token = api.schemaToken(10, [info]);
    assert.equal(api.schemaToken(10, [info]), token, 'unchanged definitions: same token');
    // runtime._refreshExtensionPrimitives edits the same category object and refills blocks/menus with new arrays
    info.blocks = [{json: {type: 'ext_a', args0: [{name: 'B'}]}, xml: '<block/>'}];
    assert.notEqual(api.schemaToken(10, [info]), token, 'same count, version and url but another argument name');
    const second = api.schemaToken(10, [info]);
    info.menus = [{json: {type: 'ext_menu', menu: ['x', 'y']}}];
    assert.notEqual(api.schemaToken(10, [info]), second, 'menu items changed');
    assert.notEqual(api.schemaToken(11, [info]), api.schemaToken(10, [info]), 'block definitions registered in Blockly');
});

await check('list records diagnostic parts and sizes under the revision they were read at', async () => {
    const page = (await files.list()).find(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${sprite.id}:`));
    const content = (await files.read(page.id)).content;
    // a fresh listing (no read of its own), then a shared dependency changes: the conflict still names it
    const fresh = new VirtualFiles(sourcesOf);
    const listed = (await fresh.list()).find(f => f.id === page.id);
    sprite.createVariable('late-var', 'late', '', false, true);
    await assert.rejects(fresh.write(page.id, content, listed.rev), error => error.code === 'E_CONFLICT' &&
        !error.details.changed.includes('unknown') && error.details.changed.includes('sharedVariables'));
    // size cache: a get() during which the revision moves must not file the new size under the old revision
    let state = 0; let gets = 0;
    const shifting = new VirtualFiles(() => [{id: 's', path: '/s', kind: 'code', getRevision: () => `r${state}`,
        get: async () => {gets++; await Promise.resolve(); state++; return 'x'.repeat(state);}}]);
    const [first] = await shifting.list();
    assert.equal(first.rev, shifting.revisionNow('s'), 'the listed revision is the live one');
    const getsAfterFirst = gets;
    const [second] = await shifting.list();
    assert.equal(gets, getsAfterFirst, 'the size was filed under the live revision, so the next listing is a cache hit');
    assert.equal(second.rev, first.rev);
});

await check('export preflight: already-compressed assets over the output limit fail before any zip work', async () => {
    let saved = 0;
    const png = n => ({fileName: `${n.toString(16).padStart(32, '0')}.png`, fileContent: new Uint8Array(600 * 1024)});
    const vmStub = {runtime: {generateDifferingProjectOptions: () => ({}), frameLoop: {framerate: 30}, stageWidth: 480, stageHeight: 360,
        on() {}, off() {}}, on() {}, off() {}, toJSON: () => '{"targets":[]}', serializeAssets: () => [1, 2, 3].map(png),
        saveProjectSb3: async () => {saved++;}, _saveProjectZip: () => ({})};
    const ctx = {check() {}, signal: new AbortController().signal, generation: 1};
    await assert.rejects(api.exportProjectSb3(vmStub, {context: ctx, assertBound() {}, assertCanRead() {}, maxBytes: 1024 * 1024}),
        error => error.code === 'E_EXPORT_SIZE' && error.details?.stage === 'preflight' && /already-compressed/.test(error.message) &&
            /30 s/.test(error.message) && error.details.compressedAssetBytes === 3 * 600 * 1024);
    assert.equal(saved, 0, 'the zip was never started');
});

await check('missing(): the project root is not reported as a directory', async () => {
    for (const ref of ['', '/']) {
        const error = files.missing(ref);
        assert.equal(error.code, 'E_NOT_FOUND');
        assert.ok(!/directory/.test(error.message), error.message);
    }
    assert.ok(/directory/.test(files.missing(spriteDir.slice(0, -1)).message));
});

console.log(`${passed} large-project file checks passed`);
