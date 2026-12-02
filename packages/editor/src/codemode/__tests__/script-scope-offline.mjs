// node src/codemode/__tests__/script-scope-offline.mjs [--bench]
// Actual exported gate versus the pre-optimization gate, including real pageOfFrame.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.resolve(here, '../collaboration.ts'), 'utf8');
const optimized = `    // Offline only block/frame lock bits are authority: no frame/comment drag ids
    // are consumed. Still read every frame's lock afresh, but do not traverse the
    // membership lists of unlocked frames (often the entire page's scripts).
    const ids = room ? new Set(blockIds) : blockIds;
    const frames = target.frames?._frames ?? {};
    for (const id of Object.keys(frames)) {
        const frame = frames[id];
        if (!room && !frame.locked) continue;`;
const original = `    const ids = new Set(blockIds);
    for (const [id, frame] of Object.entries(target.frames?._frames ?? {}) as Array<[string, Any]>) {`;
assert.ok(source.includes(optimized), 'Oracle replacement must match exactly');
const host = {state: {room: null, perms: ['edit.blocks'], joining: null, fatal: null}, target: null, peers: []};
globalThis.__scopeOffline = host;
const mocks = {
    '@/agent/vmProject': `export const pageState=()=>{throw Error('script gate must not project entire page');};`,
    '@/collab/session': `const h=globalThis.__scopeOffline;export const getCollabState=()=>h.state;
        export const collabPresence=()=>null;export const onCollabState=()=>()=>{};`,
    '@/collab/surfaces': `const h=globalThis.__scopeOffline;export const livePeers=()=>h.peers;
        export const currentHolding=()=>h.holding??null;export const selfClient=()=>10;
        export const onLivePeers=()=>()=>{};export const reportHolding=()=>{};`,
    '@/collab/where': `export const reportEditorPage=()=>{};`,
    '@/i18n': `export const t=s=>s;`,
    '@/vm/engine': `const h=globalThis.__scopeOffline;export const targetById=id=>h.target?.id===id?h.target:null;
        export const engine={vm:{runtime:{getTargetById:targetById}}};`,
    '@/files/codeFiles': `export * from ${JSON.stringify(path.resolve(here, '../../files/codeFiles.ts').replaceAll('\\', '/'))};`
};
const load = async contents => {
    const {outputFiles} = await build({stdin: {contents, resolveDir: path.resolve(here, '..'), loader: 'ts'},
        bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
        plugins: [{name: 'scope-mocks', setup(builder) {
            builder.onResolve({filter: /.*/}, args => Object.hasOwn(mocks, args.path) ?
                {path: args.path, namespace: 'mock'} : args.namespace === 'mock' && path.isAbsolute(args.path) ? {path: args.path} : undefined);
            builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: mocks[args.path], loader: 'js'}));
        }}]});
    return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
};
const actual = await load(source), oracle = await load(source.replace(optimized, original)
    .replace('        if (room) ids.add(id);', '        ids.add(id);'));
const reset = () => {
    host.state.room = null; host.peers = []; host.holding = null;
    const blocks = {
        root: {id: 'root', topLevel: true, parent: null, opcode: 'procedures_definition', next: 'child', inputs: {}},
        child: {id: 'child', topLevel: false, parent: 'root', inputs: {S: {block: 'reporter', shadow: 'shadow'}}},
        reporter: {id: 'reporter', topLevel: false, parent: 'child', fields: {VALUE: {value: 'fresh'}}},
        shadow: {id: 'shadow', topLevel: false, parent: 'child', shadow: true},
        other: {id: 'other', topLevel: true, parent: null, locked: true}
    };
    host.target = {id: 'sprite', blocks: {_blocks: blocks, getBlock: id => host.target.blocks._blocks[id]},
        codeFiles: {files: [{id: 'otherPage', order: 1}, {id: 'page', order: 0}], assign: {other: 'otherPage'}},
        frames: {_frames: {f: {id: 'f', blocks: ['root', 'other']}}}, comments: {c: {id: 'c', blockId: 'child'}}};
    return host.target;
};
let checks = 0;
const gate = (expected, page = 'page', script = 'root') => {
    const args = ['sprite', page, script];
    assert.equal(actual.canApplyCode(...args), oracle.canApplyCode(...args), 'actual agrees with original gate');
    assert.equal(actual.canApplyCode(...args), expected); checks++;
};
let target = reset(); gate(true);
// Same graph objects mutate in place: no event/invalidation to rescue a stale cache.
for (const id of ['root', 'child', 'reporter', 'shadow']) {
    target.blocks._blocks[id].locked = true; gate(false);
    target.blocks._blocks[id].locked = false; gate(true);
}
target.blocks._blocks.reporter.fields.VALUE.value = 'changed inline'; gate(true);
target.blocks._blocks.child.inputs.S.shadow = 'missing'; gate(false);
target.blocks._blocks.child.inputs.S.shadow = 'shadow'; gate(true);
target.blocks._blocks.child.inputs.S = null; gate(false);
target.blocks._blocks.child.inputs.S = {block: 'reporter', shadow: 'shadow'};
target.blocks._blocks.child.inputs = []; gate(false);
target.blocks._blocks.child.inputs = {S: {block: 'reporter', shadow: 'shadow'}};
for (const next of ['missing', 'other', 'root', 3]) {target.blocks._blocks.child.next = next; gate(false);}
delete target.blocks._blocks.child.next; gate(true);
target.blocks._blocks.reporter.id = 'stale'; gate(false); target.blocks._blocks.reporter.id = 'reporter';
target.frames._frames.f.locked = true; gate(false);
target.codeFiles.assign.f = 'otherPage'; gate(true);
target.codeFiles.assign.f = 'deletedPage'; gate(false);
target.frames._frames.f.blocks = ['gone', 'other', 'child']; gate(true, 'page');
target.frames._frames.f.blocks = ['gone', 'child']; gate(false);
target.frames._frames.f.blocks = ['other']; gate(true);
target.frames._frames.f.blocks = ['child']; gate(false);
target.frames._frames.f.locked = false; gate(true);
target.comments.c.locked = true; gate(true); // Original semantics: comment.locked isn't a script authority bit.
host.state.room = 'room';
for (const id of ['root', 'child', 'shadow', 'f', 'c']) {
    host.peers = [{drag: {kind: 'blocks', key: 'blocks:sprite/page', data: {blockId: id}}}]; gate(false);
    host.peers[0].drag.key = 'blocks:other/page'; gate(true);
}
host.peers = [{holding: {key: 'blocks:sprite/page', ids: ['shadow']}}]; gate(false);
assert.equal(actual.isCodeScriptHeld('sprite', 'page', 'root'), true);
host.peers = [{procEdit: {key: 'sprite\u0000dance'}}];
target.blocks._blocks.reporter.opcode = 'procedures_prototype';
target.blocks._blocks.reporter.mutation = {proccode: 'dance'}; gate(false);
target.blocks._blocks.reporter.mutation.proccode = 'new inline'; gate(true);
host.peers = [{drag: {kind: 'blocks', key: 'blocks:sprite/page', data: {blockId: 'c'}}}];
target.comments.c.blockId = 'other'; gate(true);
target.comments.c.blockId = 'shadow'; gate(false);
host.state.room = null; gate(true); host.peers = [];
target.codeFiles.assign.root = 'otherPage'; gate(false); gate(true, 'otherPage');
delete target.codeFiles.assign.root; gate(true); gate(false, 'otherPage'); gate(false, 'missing');
gate(false, 'page', 'missing'); gate(false, 'page', 'shadow');
target.locked = true; gate(false); target.locked = false;
target.blocks.locked = true; gate(false); target.blocks.locked = false;
const pages = target.codeFiles; delete target.codeFiles;
gate(true, 'main-sprite'); assert.equal(target.codeFiles, undefined);
target.frames._frames.f.locked = true; gate(false, 'main-sprite'); assert.equal(target.codeFiles, undefined);
target.codeFiles = pages;
target = reset();
await Promise.resolve(); target.frames._frames.f.locked = true; gate(false);
await Promise.resolve(); target.frames._frames.f.locked = false; gate(true);
// Deterministic work counter: an unlocked frame's long membership list must not be read offline.
let memberships = 0, blockScans = 0, commentScans = 0;
const membership = new Proxy(['root', 'other'], {get(t, key, r) {if (key === 'some') memberships++; return Reflect.get(t, key, r);}});
target.frames._frames.f.blocks = membership;
target.blocks._blocks = new Proxy(target.blocks._blocks, {ownKeys(t) {blockScans++; return Reflect.ownKeys(t);}});
target.comments = new Proxy(target.comments, {ownKeys(t) {commentScans++; return Reflect.ownKeys(t);}});
assert.equal(oracle.canApplyCode('sprite', 'page', 'root'), true); assert.equal(memberships, 1);
memberships = 0;
for (let i = 0; i < 41; i++) assert.equal(actual.canApplyCode('sprite', 'page', 'root'), true);
assert.equal(memberships, 0); assert.equal(blockScans, 0); assert.equal(commentScans, 0);
target.frames._frames.f.locked = true;
assert.equal(actual.canApplyCode('sprite', 'page', 'root'), false); assert.equal(memberships, 1);
console.log(`PASS ${checks} script-scope oracle checks; offline 41 calls: 0 unlocked-frame membership traversals / 0 whole-block or comment scans`);
if (process.argv.includes('--bench')) {
    target = reset(); const roots = [], raw = {}, total = 6185, count = Math.ceil(total / 41);
    for (let i = 0; i < total; i++) {
        const id = `b${i}`, top = i % count === 0;
        if (top) roots.push(id);
        raw[id] = {id, topLevel: top, parent: top ? null : `b${i - 1}`, inputs: {},
            next: i + 1 < total && (i + 1) % count !== 0 ? `b${i + 1}` : null};
    }
    target.blocks._blocks = raw;
    target.frames._frames = Object.fromEntries(Array.from({length: 41}, (_, i) => [`f${i}`, {id: `f${i}`, blocks: [...roots]}]));
    // Synthetic only, not DATA6185/41 or browser refresh latency.
    const sample = module => {const start = performance.now();
        for (let repeat = 0; repeat < 20; repeat++) for (const root of roots) assert.equal(module.canApplyCode('sprite', 'page', root), true);
        return (performance.now() - start) / 20;};
    sample(actual); sample(oracle);
    console.log(`SYNTHETIC blocks=${total} roots=${roots.length} unlockedFrames=41: original=${sample(oracle).toFixed(2)}ms optimized=${sample(actual).toFixed(2)}ms per all-roots pass (not browser timing)`);
}
