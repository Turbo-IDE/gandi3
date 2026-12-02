// Pure-memory multi-page union regression: node src/codemode/__tests__/multiPageUnion.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const host = {tickets: [], events: [], denied: null, injection: null};
globalThis.__multiUnion = host;
const mocks = {
    '@/agent/vmProject': `export const alignVariables = () => {if (globalThis.__multiUnion.injection === 'align') throw Error('align');};
        export const checkVariableFields = () => [];
        export const pageState = (target, page) => ({blocks: target.blocks._blocks, comments: target.comments,
            roots: target.blocks._scripts.filter(id => target.codeFiles.assign[id] === page),
            frames: Object.fromEntries(Object.entries(target.frames._frames).filter(([id, f]) =>
                (target.codeFiles.assign[id] ?? target.codeFiles.assign[f.blocks[0]]) === page))});`,
    '@/blocks/dragBridge': `export const forEachWorkspace = fn => {for (const p of ['p', 'q', 'outside'])
        fn({id: 'ws-' + p, viewId: 'sprite/' + p, options: {}}, 'sprite');};`,
    '@/blocks/arrangeApply': 'export const schemaLabelOf = () => () => undefined;',
    '@/collab/session': 'export const getCollabState = () => ({room: null}); export const flushCollab = async () => {};',
    '@/collab/surfaces': 'export const livePeers = () => [];',
    '@/dsl/layout': 'export const placeCompiled = () => {};',
    '@/dsl/segments': `export const segmentBlocks = (all, root, comments) => {
        const blocks = {}; const pending = [root];
        while (pending.length) {const id = pending.pop(); if (!id || blocks[id] || !all[id]) continue;
            const b = blocks[id] = all[id]; pending.push(b.next);
            for (const input of Object.values(b.inputs ?? {})) pending.push(input.block, input.shadow);}
        if (globalThis.__multiUnion.injection === 'postcheck' && all.m?.parent === 'b') delete blocks.m;
        return {blocks, comments: Object.fromEntries(Object.entries(comments).filter(([, c]) => blocks[c.blockId]))};
    };`,
    '@/files/codeFiles': 'export const notifyCodeFilesChanged = () => globalThis.__multiUnion.events.push("pages");',
    '@/i18n': 'export const t = s => s;',
    '@/ui/toast': 'export const toast = {warn() {}};',
    '@/vm/engine': 'export const engine = {get vm() {return globalThis.__multiUnion.vm;}}; export const targetById = id => globalThis.__multiUnion.targets.find(t => t.id === id);',
    './procedureLease': 'export const acquireCodeProcedureLease = () => ({ok:true, release(){}});',
    './collaboration': 'export const canApplyCode = (_t, page, root) => page !== globalThis.__multiUnion.denied && root !== globalThis.__multiUnion.denied;'
};
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../applyDelta.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'pure-host', setup(b) {
        b.onResolve({filter: /.*/}, args => Object.hasOwn(mocks, args.path) ? {path: args.path, namespace: 'mock'} : undefined);
        b.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: mocks[args.path], loader: 'js'}));
    }}]});
const {landSegments} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
globalThis.window = {Blockly: {utils: {genUid: () => 'group'}, Events: {fire: ticket => host.tickets.push(ticket)}}};
const block = (id, parent = null, next = null) => ({id, opcode: 'motion_movesteps', topLevel: !parent,
    shadow: false, parent, next, inputs: {}, fields: {}, ...(!parent ? {x: 10, y: 20} : {})});
const note = (id, blockId, text = id) => ({id, blockId, text, x: 0, y: 0, width: 200, height: 200, minimized: false});
const compiled = (blocks, comments = {}) => ({ok: true, blocks, comments,
    roots: Object.values(blocks).filter(b => b.topLevel).map(b => b.id), diagnostics: [], createdVariables: [], createdBroadcasts: {}});
const reset = () => {
    const sprite = {id: 'sprite', sprite: {}, variables: {}, comments: {nm: note('nm', 'm'), nb: note('nb', 'b'), no: note('no', 'outside')},
        frames: {_frames: {}}, codeFiles: {files: [{id: 'p'}, {id: 'q'}, {id: 'outside'}], assign: {a: 'p', b: 'q', outside: 'outside', orphan: 'outside'}},
        blocks: {_blocks: {a: block('a', null, 'm'), m: block('m', 'a'), b: block('b'), outside: block('outside')},
            _scripts: ['a', 'outside', 'b'], resetCache() {if (host.injection === 'cache') {host.injection = null; throw Error('cache');}},
            emitProjectChanged() {host.events.push('project');}},
        createComment(id, blockId, text, x, y, width, height, minimized) {
            this.comments[id] = {id, blockId, text, x, y, width, height, minimized};
            if (host.injection === 'comment') throw Error('comment');
        },
        createVariable(id, name, type) {this.variables[id] = {id, name, type, value: 0}; if (host.injection === 'create') throw Error('create');}};
    const stage = {id: 'stage', variables: {}};
    host.targets = [sprite, stage]; host.denied = null; host.injection = null; host.tickets = []; host.events = [];
    host.vm = {runtime: {targets: host.targets, threads: [], getStageForTarget: () => stage,
        emitTargetBlocksChanged(_id, e) {host.events.push(e[0]);}}, emitTargetsUpdate() {}};
    return sprite;
};
const moved = () => compiled({a: block('a'), b: block('b', null, 'm'), m: block('m', 'b')},
    {nm: note('nm', 'm', 'moved'), nb: note('nb', 'b')});
const job = (c = moved(), after = {a: 'q', b: 'p'}) => ({topId: null, topIds: ['a', 'b'],
    rootPages: {before: {a: 'p', b: 'q'}, after}, compiled: c});
const union = (j, opts) => landSegments('sprite', 'p', [j ?? job()], opts);
const snapshot = s => JSON.stringify([s.blocks._blocks, s.blocks._scripts, s.comments, s.codeFiles.assign, s.variables, s.frames],
    (_key, value) => value && typeof value === 'object' && !Array.isArray(value) ?
        Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
const warn = console.warn; console.warn = () => {};
try {
    for (const injection of ['create', 'align', 'comment', 'postcheck', 'cache', 'verify-return', 'verify-throw']) {
        const s = reset(), before = snapshot(s), refs = {...s.blocks._blocks}, notes = {...s.comments};
        const scripts = s.blocks._scripts, assign = s.codeFiles.assign;
        const j = job();
        if (['create', 'align'].includes(injection)) j.compiled.createdVariables.push({id: 'v', name: 'v', type: '', scope: 'sprite', value: 0});
        host.injection = injection;
        const r = union(j, {verify: (_job, roots) => {
            assert.deepEqual(roots, ['a', 'b']); assert.equal(s.blocks._blocks.m.parent, 'b');
            assert.deepEqual(s.codeFiles.assign, {a: 'q', b: 'p', outside: 'outside', orphan: 'outside'});
            assert.equal(host.events.length, 0); assert.equal(host.tickets.length, 0);
            if (injection === 'verify-throw') throw Error('verify');
            return injection === 'verify-return' ? 'verify' : null;
        }});
        assert.equal(r.segments[0].ok, false, injection); assert.equal(snapshot(s), before, injection);
        for (const id in refs) assert.strictEqual(s.blocks._blocks[id], refs[id], injection);
        for (const id in notes) assert.strictEqual(s.comments[id], notes[id], injection);
        assert.strictEqual(s.blocks._scripts, scripts); assert.strictEqual(s.codeFiles.assign, assign);
        assert.equal(host.tickets.length, 0); assert.equal(host.events.length, 0);
    }
    for (const variant of ['retained', 'disappear', 'new', 'ownership-only']) {
        const s = reset(), before = snapshot(s), outside = s.blocks._blocks.outside, outsideNote = s.comments.no;
        let j = job();
        if (variant === 'disappear') j = job(compiled({b: block('b', null, 'm'), m: block('m', 'b')}, {nm: note('nm', 'm')}), {b: 'p'});
        if (variant === 'new') {const c = moved(); c.blocks.n = block('n'); c.roots.push('n'); j = job(c, {a: 'q', b: 'p', n: 'q'});}
        if (variant === 'ownership-only') j = job(compiled({...s.blocks._blocks}, {...s.comments}));
        if (variant === 'ownership-only') {delete j.compiled.blocks.outside; delete j.compiled.comments.no; j.compiled.roots = ['a', 'b'];}
        const r = union(j); assert.equal(r.segments[0].ok, true, variant); assert.equal(r.segments[0].changed, true);
        assert.equal(host.tickets.length, 2); assert.deepEqual(host.tickets.map(t => t.workspaceId), ['ws-p', 'ws-q']);
        assert.deepEqual(s.blocks._scripts, variant === 'disappear' ? ['outside', 'b'] : variant === 'new' ? ['n', 'a', 'outside', 'b'] : ['a', 'outside', 'b']);
        const after = snapshot(s); host.tickets[0].run(false); assert.equal(snapshot(s), before);
        const events = host.events.length; host.tickets[1].run(false); assert.equal(host.events.length, events);
        host.denied = 'q'; host.tickets[0].run(true); assert.equal(snapshot(s), before);
        host.denied = null; host.tickets[1].run(true); assert.equal(snapshot(s), after);
        assert.strictEqual(s.blocks._blocks.outside, outside); assert.strictEqual(s.comments.no, outsideNote);
        host.denied = 'q'; host.tickets[0].run(false); assert.equal(snapshot(s), after);
    }
    // Frames remain on their original pages while a source script joins the destination script.
    for (const injection of [null, 'comment', 'cache', 'verify-return']) {
        const s = reset();
        s.frames._frames.f = {id: 'f', title: 'source', blocks: ['a'], x: 1, y: 2, width: 300, height: 200};
        s.frames._frames.g = {id: 'g', title: 'destination', blocks: ['b'], x: 400, y: 2, width: 300, height: 200};
        s.codeFiles.assign.f = 'p'; s.codeFiles.assign.g = 'q';
        const beforeFrames = structuredClone(s.frames._frames), afterFrames = structuredClone(beforeFrames);
        afterFrames.f.blocks = [];
        const j = job(compiled({b: block('b', null, 'a'), a: block('a', 'b', 'm'), m: block('m', 'a')},
            {nm: note('nm', 'm', 'joined'), nb: note('nb', 'b')}), {b: 'q'});
        j.frameMembership = {before: beforeFrames, after: afterFrames, pages: {f: 'p', g: 'q'}};
        const before = snapshot(s), f = s.frames._frames.f, g = s.frames._frames.g, fm = f.blocks, gm = g.blocks;
        host.injection = injection;
        const r = union(j, {verify: () => {
            assert.deepEqual(f.blocks, []); assert.deepEqual(g.blocks, ['b']);
            return injection === 'verify-return' ? 'verify' : null;
        }});
        assert.equal(r.segments[0].ok, !injection);
        assert.strictEqual(s.frames._frames.f, f); assert.strictEqual(s.frames._frames.g, g);
        if (injection) {
            assert.equal(snapshot(s), before); assert.strictEqual(f.blocks, fm); assert.strictEqual(g.blocks, gm);
            assert.equal(host.events.length, 0); assert.equal(host.tickets.length, 0);
        } else {
            const after = snapshot(s); host.tickets[0].run(false); assert.equal(snapshot(s), before);
            assert.deepEqual(f.blocks, ['a']); host.tickets[1].run(true); assert.equal(snapshot(s), after);
            assert.deepEqual(f.blocks, []); assert.deepEqual(g.blocks, ['b']);
        }
    }
    // Replay is the same joint swap, including its pre-publication cache reset.
    for (const injection of ['comment', 'cache']) {
        const s = reset(); assert.equal(union().segments[0].ok, true);
        const before = snapshot(s), scripts = s.blocks._scripts, assign = s.codeFiles.assign;
        const blocks = {...s.blocks._blocks}, notes = {...s.comments}, events = host.events.length;
        host.injection = injection; host.tickets[0].run(false);
        assert.equal(snapshot(s), before); assert.strictEqual(s.blocks._scripts, scripts);
        assert.strictEqual(s.codeFiles.assign, assign); assert.equal(host.events.length, events);
        for (const id in blocks) assert.strictEqual(s.blocks._blocks[id], blocks[id]);
        for (const id in notes) assert.strictEqual(s.comments[id], notes[id]);
        host.injection = null; host.tickets[1].run(false); assert.equal(s.codeFiles.assign.a, 'p');
    }
    for (const reason of ['permission', 'old-map', 'new-map', 'missing-map', 'extra-map', 'duplicate-root', 'frame', 'duplicate-job', 'stale-undo']) {
        const s = reset(); const j = job();
        if (reason === 'permission') host.denied = 'q';
        if (reason === 'old-map') j.rootPages.before.b = 'p';
        if (reason === 'new-map') j.rootPages.after.b = 'missing';
        if (reason === 'missing-map') delete j.rootPages.after.b;
        if (reason === 'extra-map') j.rootPages.after.extra = 'p';
        if (reason === 'duplicate-root') j.topIds = ['a', 'a'];
        if (reason === 'frame') s.frames._frames.f = {blocks: ['b']};
        const before = snapshot(s);
        if (reason === 'stale-undo') {
            assert.equal(union(j).segments[0].ok, true); s.codeFiles.assign.orphan = 'p';
            const now = snapshot(s); host.tickets[0].run(false); assert.equal(snapshot(s), now); continue;
        }
        const r = reason === 'duplicate-job' ? landSegments('sprite', 'p', [j, j]) : union(j);
        assert.equal(r.segments[0].ok, false, reason); assert.equal(snapshot(s), before); assert.equal(host.events.length, 0);
    }
    console.log('multiPageUnion: ownership maps, retained/disappeared/new roots, script order, identity rollback stages, shared undo/redo, authority and stale replay passed');
} finally {console.warn = warn; delete globalThis.__multiUnion; delete globalThis.window;}
