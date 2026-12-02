// Pure-memory union landing regression: node src/codemode/__tests__/atomicUnion.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const host = {tickets: [], events: [], denied: null};
globalThis.__atomicUnion = host;
const mocks = {
    '@/agent/vmProject': `export const alignVariables = () => {}; export const checkVariableFields = () => [];
        export const pageState = (target, page) => ({blocks: target.blocks._blocks, comments: target.comments,
            roots: target.blocks._scripts.filter(id => target.codeFiles.assign[id] === page),
            frames: Object.fromEntries(Object.entries(target.frames._frames).filter(([id, f]) =>
                (target.codeFiles.assign[id] ?? target.codeFiles.assign[f.blocks[0]]) === page))});`,
    '@/blocks/dragBridge': 'export const forEachWorkspace = fn => fn({id: "ws", viewId: "sprite/page", options: {}}, "sprite");',
    '@/blocks/arrangeApply': 'export const schemaLabelOf = () => () => undefined;',
    '@/collab/session': 'export const getCollabState = () => ({room: null}); export const flushCollab = async () => {};',
    '@/collab/surfaces': 'export const livePeers = () => [];',
    '@/dsl/layout': `export const placeCompiled = ({blocks, roots}) => {for (const root of roots) {blocks[root].x = 900; blocks[root].y = 900;}};`,
    '@/dsl/segments': `export const segmentBlocks = (all, root, comments) => {
        const blocks = {}; const pending = [root];
        while (pending.length) {const id = pending.pop(); if (!id || blocks[id] || !all[id]) continue;
            const b = blocks[id] = all[id]; pending.push(b.next);
            for (const input of Object.values(b.inputs ?? {})) pending.push(input.block, input.shadow);}
        return {blocks, comments: Object.fromEntries(Object.entries(comments).filter(([, c]) => blocks[c.blockId]))};
    };`,
    '@/files/codeFiles': 'export const notifyCodeFilesChanged = () => {};',
    '@/i18n': 'export const t = s => s;',
    '@/ui/toast': 'export const toast = {warn() {}};',
    '@/vm/engine': 'export const engine = {get vm() {return globalThis.__atomicUnion.vm;}}; export const targetById = id => globalThis.__atomicUnion.targets.find(t => t.id === id);',
    './procedureLease': 'export const acquireCodeProcedureLease = () => ({ok:true, release(){}});',
    './collaboration': 'export const canApplyCode = (_t, _p, root) => root !== globalThis.__atomicUnion.denied;'
};
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../applyDelta.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'pure-host', setup(b) {
        b.onResolve({filter: /.*/}, args => Object.hasOwn(mocks, args.path) ? {path: args.path, namespace: 'mock'} : undefined);
        b.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: mocks[args.path], loader: 'js'}));
    }}]});
const {landSegments} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
globalThis.window = {Blockly: {utils: {genUid: () => 'group'}, Events: {fire: ticket => host.tickets.push(ticket)}}};
const block = (id, parent = null, next = null) => ({id, opcode: 'motion_movesteps', topLevel: !parent,
    shadow: false, parent, next, inputs: {}, fields: {}, ...(!parent ? {x: id === 'a' ? 10 : 100, y: 20} : {})});
const note = (id, blockId, text = id) => ({id, blockId, text, x: 0, y: 0, width: 200, height: 200, minimized: false});
const compiled = (blocks, comments = {}) => ({ok: true, blocks, comments,
    roots: Object.values(blocks).filter(b => b.topLevel).map(b => b.id), diagnostics: [], createdVariables: [], createdBroadcasts: {}});
const reset = () => {
    const sprite = {id: 'sprite', sprite: {}, variables: {}, comments: {na: note('na', 'm'), nb: note('nb', 'b'), no: note('no', 'outside')},
        frames: {_frames: {}}, codeFiles: {files: [{id: 'page'}, {id: 'other'}], assign: {a: 'page', b: 'page', outside: 'other'}},
        blocks: {_blocks: {a: block('a', null, 'm'), m: block('m', 'a'), b: block('b'), outside: block('outside')},
            _scripts: ['a', 'outside', 'b'], resetCache() {}, emitProjectChanged() {host.events.push('project');}},
        createComment(id, blockId, text, x, y, width, height, minimized) {this.comments[id] = {id, blockId, text, x, y, width, height, minimized};}};
    const stage = {id: 'stage', variables: {}};
    host.targets = [sprite, stage]; host.denied = null; host.tickets = []; host.events = [];
    host.vm = {runtime: {targets: host.targets, threads: [], getStageForTarget: () => stage,
        emitTargetBlocksChanged() {host.events.push('blocks');}}, emitTargetsUpdate() {}};
    return sprite;
};
const moved = () => compiled({a: block('a'), b: block('b', null, 'm'), m: block('m', 'b')},
    {na: note('na', 'm', 'moved'), nb: note('nb', 'b')});
const union = (c, options) => landSegments('sprite', 'page', [{topId: null, topIds: ['a', 'b'], compiled: c}], options);
const snapshot = s => JSON.stringify([s.blocks._blocks, s.blocks._scripts, s.comments, s.codeFiles.assign, s.frames],
    (_key, value) => value && typeof value === 'object' && !Array.isArray(value) ?
        Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
try {
    let s = reset(); const before = snapshot(s); const refs = {...s.blocks._blocks}; const notes = {...s.comments};
    const scripts = s.blocks._scripts; const assign = s.codeFiles.assign;
    const failed = union(moved(), {verify: (_job, roots) => {
        assert.deepEqual(roots, ['a', 'b']); assert.equal(s.blocks._blocks.m.parent, 'b'); return 'injected verify failure';
    }});
    assert.equal(failed.segments[0].ok, false); assert.deepEqual(failed.segments[0].roots, ['a', 'b']);
    assert.equal(snapshot(s), before); for (const id in refs) assert.strictEqual(s.blocks._blocks[id], refs[id]);
    for (const id in notes) assert.strictEqual(s.comments[id], notes[id]);
    assert.strictEqual(s.blocks._scripts, scripts); assert.strictEqual(s.codeFiles.assign, assign);
    assert.equal(host.tickets.length, 0); assert.equal(host.events.length, 0);

    s = reset(); const original = snapshot(s); const outside = s.blocks._blocks.outside;
    assert.equal(union(moved()).segments[0].ok, true); assert.equal(s.blocks._blocks.m.parent, 'b');
    assert.deepEqual(s.blocks._scripts, ['a', 'outside', 'b']); assert.equal(s.codeFiles.assign.a, 'page'); assert.equal(s.codeFiles.assign.b, 'page');
    assert.strictEqual(s.blocks._blocks.outside, outside); assert.equal(host.tickets.length, 1);
    const landed = snapshot(s); host.tickets[0].run(false); assert.equal(snapshot(s), original);
    host.tickets[0].run(true); assert.equal(snapshot(s), landed); assert.strictEqual(s.blocks._blocks.outside, outside);

    // Removed roots and their slots return with one undo; no union member is treated as outside.
    s = reset(); const deleting = snapshot(s);
    assert.equal(union(compiled({b: block('b', null, 'm'), m: block('m', 'b')})).segments[0].ok, true);
    assert.deepEqual(s.blocks._scripts, ['outside', 'b']); assert.equal(s.codeFiles.assign.a, undefined);
    host.tickets[0].run(false); assert.equal(snapshot(s), deleting); host.tickets[0].run(true);
    assert.deepEqual(s.blocks._scripts, ['outside', 'b']);

    for (const reason of ['permission', 'page', 'frame', 'duplicate', 'outside-id']) {
        s = reset(); let c = moved(); let ids = ['a', 'b'];
        if (reason === 'permission') host.denied = 'b';
        if (reason === 'page') s.codeFiles.assign.b = 'other';
        if (reason === 'frame') s.frames._frames.f = {id: 'f', blocks: ['b']};
        if (reason === 'duplicate') ids = ['a', 'a'];
        if (reason === 'outside-id') c.blocks.outside = block('outside');
        const untouched = snapshot(s);
        assert.equal(landSegments('sprite', 'page', [{topId: null, topIds: ids, compiled: c}]).segments[0].ok, false, reason);
        assert.equal(snapshot(s), untouched, reason); assert.equal(host.tickets.length, 0);
    }

    // Explicit frame projection changes membership only; original frame objects and bounds survive.
    const frameJob = s => {
        s.frames._frames.f = {id: 'f', title: 'source', blocks: ['a'], x: 1, y: 2, width: 300, height: 200, color: '#abc', collapsed: true};
        s.frames._frames.g = {id: 'g', title: 'destination', blocks: ['b'], x: 400, y: 2, width: 300, height: 200};
        s.codeFiles.assign.f = s.codeFiles.assign.g = 'page';
        const before = structuredClone(s.frames._frames), after = structuredClone(before);
        after.f.blocks = []; after.g.blocks = ['a', 'b'];
        return {topId: null, topIds: ['a', 'b'], compiled: moved(), frameMembership: {before, after, pages: {f: 'page', g: 'page'}}};
    };
    for (const failure of ['verify', 'stale', 'metadata', 'omitted', 'duplicate', 'outside', 'locked', 'permission']) {
        s = reset(); const j = frameJob(s), before = snapshot(s), f = s.frames._frames.f, g = s.frames._frames.g;
        const fm = f.blocks, gm = g.blocks;
        if (failure === 'stale') j.frameMembership.before.f.title = 'stale';
        if (failure === 'metadata') j.frameMembership.after.f.width++;
        if (failure === 'omitted') {delete j.frameMembership.before.f; delete j.frameMembership.after.f; delete j.frameMembership.pages.f;}
        if (failure === 'duplicate') j.frameMembership.after.f.blocks = ['a'];
        if (failure === 'outside') j.frameMembership.after.g.blocks.push('outside');
        if (failure === 'locked') {f.locked = true; j.frameMembership.before.f.locked = j.frameMembership.after.f.locked = true;}
        if (failure === 'permission') host.denied = 'b';
        const untouched = snapshot(s);
        const r = landSegments('sprite', 'page', [j], {verify: () => failure === 'verify' ? 'injected' : null});
        assert.equal(r.segments[0].ok, false, failure); assert.equal(snapshot(s), untouched, failure);
        assert.strictEqual(s.frames._frames.f, f); assert.strictEqual(s.frames._frames.g, g);
        assert.strictEqual(f.blocks, fm); assert.strictEqual(g.blocks, gm); assert.equal(host.tickets.length, 0);
        if (failure === 'verify') assert.equal(snapshot(s), before);
    }
    s = reset(); const j = frameJob(s), originalFrames = {...s.frames._frames}, frameBefore = snapshot(s);
    assert.equal(landSegments('sprite', 'page', [j]).segments[0].ok, true);
    assert.deepEqual(s.frames._frames.f.blocks, []); assert.deepEqual(s.frames._frames.g.blocks, ['a', 'b']);
    assert.equal(host.tickets.length, 1); const frameAfter = snapshot(s);
    host.tickets[0].run(false); assert.equal(snapshot(s), frameBefore);
    host.tickets[0].run(true); assert.equal(snapshot(s), frameAfter);
    for (const id in originalFrames) assert.strictEqual(s.frames._frames[id], originalFrames[id]);
    s.frames._frames.g.width++; const later = snapshot(s); host.tickets[0].run(false); assert.equal(snapshot(s), later);

    // Layout must not overwrite explicit coordinates, even one axis of a partially placed root.
    s = reset(); const c = moved(); c.blocks.extra = block('extra'); delete c.blocks.extra.y; c.roots.push('extra');
    assert.equal(union(c).segments[0].ok, true); assert.equal(s.blocks._blocks.a.x, 10);
    assert.equal(s.blocks._blocks.b.x, 100); assert.equal(s.blocks._blocks.extra.x, 100); assert.equal(s.blocks._blocks.extra.y, 900);

    // Normal per-job behavior remains partial success, not a batch transaction.
    s = reset(); const partial = landSegments('sprite', 'page', [
        {topId: 'a', compiled: compiled({a: {...block('a'), x: 77}})},
        {topId: 'b', compiled: {ok: false, diagnostics: [{message: 'bad compile'}]}}
    ]);
    assert.deepEqual(partial.segments.map(j => j.ok), [true, false]); assert.equal(s.blocks._blocks.a.x, 77);
    console.log('atomicUnion: union move, identity rollback, single undo/redo, membership, guards, coordinates and partial success passed');
} finally {delete globalThis.__atomicUnion; delete globalThis.window;}
