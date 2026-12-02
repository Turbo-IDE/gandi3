// 动画.json：读出自动片段、写回只存改过的、非法引用整份不写、往返一致。
// 跑法：node src/agent/__tests__/rigAnimation.mjs（在 gandi-gui-3.0 下）
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const result = await build({entryPoints: ['src/agent/rigFiles.ts'], bundle: true, write: false,
    platform: 'node', format: 'esm', plugins: [{name: 'fixtures', setup(b) {
        b.onResolve({filter: /^scratch-vm$/}, args => ({path: args.path, namespace: 'vm-stub'}));
        b.onLoad({filter: /.*/, namespace: 'vm-stub'}, () => ({contents: `
            export default {pathNameOf: c => c.name};
        `, resolveDir: process.cwd()}));
        b.onResolve({filter: /^@\/engine\/(objects|registry)$/}, args => ({path: args.path, namespace: 'fixture'}));
        b.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({contents: args.path.endsWith('objects') ? `
            export const listObjects = () => globalThis.__objs;
            export const beginBatch = () => {}, endBatch = () => {}, cancelBatch = () => {};
        ` : `
            export const getObjectSection = () => null;
            export const listObjectSections = () => [];
            export const listSceneSections = () => [];
        `}));
    }}]});
const stored = {}; // ns -> data.animation
globalThis.window = {};
const sprite = {id: 's', isStage: false, sprite: {sounds: [{name: '哈'}]},
    getCostumes: () => ['站', '跑1', '跑2', '攻击1'].map(name => ({name}))};
globalThis.__objs = [{id: '', costumes: [],
    data: ns => ({...(stored[ns] ?? {})}),
    set: (ns, patch) => { stored[ns] = {...(stored[ns] ?? {}), ...patch}; }}];
let invalidated = 0, ensured = 0;
// 极简 describe：自动识别「跑」（跑1、跑2），存档里同名或 source 为「跑」的盖掉它
window.__engine = {vm: {runtime: {animation: {
    invalidate: () => { invalidated++; }, ensureBlocks: () => { ensured++; },
    describe: () => {
        const own = (stored.animation?.clips ?? []).map(c => ({...c, auto: false}));
        const clips = [...own];
        if (!own.some(c => c.name === '跑' || c.source === '跑')) {
            clips.unshift({id: 'auto:跑', name: '跑', fps: 8, loop: 'loop', auto: true, events: [], sounds: [], tracks: [], source: null,
                frames: {'': [{costume: '跑1', d: 1}, {costume: '跑2', d: 1}]}});
        }
        return {objectId: '', variants: [''], clips, machine: stored.animation?.machine ?? null};
    }}}}};
const {rigSources} = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
const file = () => rigSources(sprite, '/s', () => {}).find(f => f.path === '/s/装配/@角色/动画.json');
const read = async () => JSON.parse(await file().get());
const write = value => file().put(JSON.stringify({value}));
const fails = async (value, pattern) => {
    const before = JSON.stringify(stored);
    await assert.rejects(async () => write(value), pattern);
    assert.equal(JSON.stringify(stored), before, '出错整份不写');
};

// 1. 读出自动片段
let doc = await read();
assert.ok(doc.$fields.clips);
assert.equal(doc.value.clips.length, 1);
assert.equal(doc.value.clips[0].auto, true);
assert.equal(doc.value.clips[0].frames[''][1].costume, '跑2');
assert.equal(doc.value.machine, null);

// 2. 没改过的自动片段不存
await write(doc.value);
assert.deepEqual(stored.animation.clips, []);
assert.equal(stored.animation.v, 1);
assert.equal(invalidated, 1);
assert.equal(ensured, 1);

// 3. 改 fps 后只存改过的那个
const value = (await read()).value;
value.clips[0].fps = 12;
value.clips.push({name: '攻击', loop: 'once', frames: {'': [{costume: '攻击1', d: 2}]}, events: [{at: 0, name: '出拳'}], sounds: [{at: 0, sound: '哈'}],
    tracks: [{prop: 'offsetX', ease: 'ease', keys: [[0, 0], [2, 10]]}]});
await write(value);
assert.equal(stored.animation.clips.length, 2);
assert.equal(stored.animation.clips[0].fps, 12);
assert.equal(stored.animation.clips[0].source, '跑');
assert.equal(stored.animation.clips[0].auto, undefined);
assert.ok(stored.animation.clips[0].id && stored.animation.clips[1].id);
assert.equal(stored.animation.clips[1].fps, 8);

// 4. 往返一致：读出再原样写回，存档不变
const saved = JSON.stringify(stored.animation);
await write((await read()).value);
assert.equal(JSON.stringify(stored.animation), saved);

// 5. 动画机：合法写入、往返、null 删除
const machine = {template: 'x', entry: 's1', params: [{id: 'p1', name: '走', type: 'bool', source: {kind: 'blocks'}}],
    states: [{id: 's1', name: '站', clip: '跑', x: 0, y: 0}, {id: 's2', name: '打', clip: '攻击', x: 1, y: 0,
        kind: 'machine', sub: {entry: 'a', states: [{id: 'a', name: 'a', clip: '攻击', x: 0, y: 0}],
            transitions: [{id: 'tx', from: 'a', to: '_exit_', when: [], timing: 'end', start: 'begin', interrupt: true}]}}],
    transitions: [{id: 't1', from: 's1', to: 's2', when: [{param: 'p1', op: '=', value: true}], timing: 'now', start: 'begin', interrupt: true},
        {id: 't2', from: null, to: 's1', when: [{param: 'p1', op: '≠', value: true}], timing: 'now', start: 'carry', interrupt: false}],
    layers: [{id: 'L1', name: '上身', weight: 50, on: true, entry: 'b', states: [{id: 'b', name: 'b', clip: '跑', x: 0, y: 0}], transitions: []}]};
await write({...(await read()).value, machine});
assert.deepEqual((await read()).value.machine, machine);
await write({...(await read()).value, machine: null});
assert.equal(stored.animation.machine, null);
assert.equal(stored.animation.clips.length, 2, '删动画机不动片段');

// 6. 非法的都报错且不写
const base = () => ({clips: [{name: 'z', frames: {'': [{costume: '站', d: 1}]}}], machine: null});
let v = base(); v.clips[0].frames[''][0].costume = '不存在';
await fails(v, /no costume named "不存在"/);
v = base(); v.clips[0].fps = 99; await fails(v, /fps/);
v = base(); v.clips[0].loop = 'x'; await fails(v, /loop/);
v = base(); v.clips[0].frames[''][0].d = 0; await fails(v, /\.d/);
v = base(); v.clips[0].tracks = [{prop: 'nope', keys: []}]; await fails(v, /prop/);
v = base(); v.clips[0].tracks = [{prop: 'rotation', ease: 'bad', keys: []}]; await fails(v, /ease/);
v = base(); v.clips[0].sounds = [{at: 0, sound: '没有'}]; await fails(v, /no sound/);
const bad = patch => { const m = structuredClone(machine); patch(m); return {clips: [{name: '攻击', frames: {}}, {name: '跑', frames: {}}], machine: m}; };
await fails(bad(m => { m.transitions[0].to = 'zz'; }), /transitions\[0\]\.to/);
await fails(bad(m => { m.transitions[0].from = 'zz'; }), /transitions\[0\]\.from/);
await fails(bad(m => { m.transitions[0].to = '_exit_'; }), /only valid inside a sub machine/);
await fails(bad(m => { m.transitions[0].when[0].param = 'nope'; }), /no param/);
await fails(bad(m => { m.transitions[0].when[0].op = '=='; }), /op/);
await fails(bad(m => { m.transitions[0].timing = 'later'; }), /timing/);
await fails(bad(m => { m.transitions[0].start = 'mid'; }), /start/);
await fails(bad(m => { m.states[0].kind = 'weird'; }), /kind/);
await fails(bad(m => { m.params[0].type = 'text'; }), /type/);
await fails(bad(m => { m.params[0].source = {kind: 'cloud'}; }), /source\.kind/);
await fails(bad(m => { m.states[1].id = 's1'; }), /duplicate state id/);
await fails(bad(m => { m.entry = 'nope'; }), /entry/);
await fails(bad(m => { m.states[1].sub.transitions[0].to = 'q'; }), /sub\.transitions/);
await fails(bad(m => { m.states[0].clip = '没这片段'; }), /no clip named/);
await fails(bad(m => { m.layers[0].entry = 'nope'; }), /layers\[0\]\.entry/);
console.log('动画.json 读写测试通过');
