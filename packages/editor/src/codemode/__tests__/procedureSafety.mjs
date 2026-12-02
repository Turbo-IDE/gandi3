// Focused pure-memory landing regression; no VM, DOM, collaboration server or output files.
// node src/codemode/__tests__/procedureSafety.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const host = {targets: [], peers: [], room: null, events: [], tickets: [], warnings: []};
globalThis.__procedureSafety = host;
const mocks = {
    '@/agent/vmProject': 'export const alignVariables = () => {}; export const checkVariableFields = () => []; export const pageState = t => ({blocks: t.blocks._blocks, comments: {}, roots: t.blocks._scripts, frames: {}});',
    '@/blocks/dragBridge': 'export const forEachWorkspace = fn => fn({id: "ws", viewId: "sprite/page", options: {}}, "sprite");',
    '@/blocks/arrangeApply': 'export const schemaLabelOf = () => () => undefined;',
    '@/collab/session': 'export const getCollabState = () => ({room: globalThis.__procedureSafety.room}); export const flushCollab = async () => {};',
    '@/collab/surfaces': 'export const livePeers = () => globalThis.__procedureSafety.peers;',
    '@/dsl/layout': 'export const placeCompiled = () => {};',
    '@/dsl/segments': `export const segmentBlocks = (all, root) => {
        const blocks = {}; const pending = [root];
        while (pending.length) {const id = pending.pop(); if (!id || blocks[id] || !all[id]) continue;
            const block = blocks[id] = all[id]; pending.push(block.next);
            for (const input of Object.values(block.inputs ?? {})) pending.push(input.block, input.shadow);}
        return {blocks, comments: {}};
    };`,
    '@/files/codeFiles': 'export const notifyCodeFilesChanged = () => {};',
    '@/i18n': 'export const t = s => s;',
    '@/ui/toast': 'export const toast = {warn: s => globalThis.__procedureSafety.warnings.push(s)};',
    '@/vm/engine': 'export const engine = {get vm() {return globalThis.__procedureSafety.vm;}}; export const targetById = id => globalThis.__procedureSafety.targets.find(t => t.id === id);',
    // Isolate the additional landing-time signature gate from existing page/holding gates.
    './procedureLease': 'export const acquireCodeProcedureLease = () => ({ok:true, release(){}});',
    './collaboration': 'export const canApplyCode = () => true;'
};
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../applyDelta.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'pure-host', setup(builder) {
        builder.onResolve({filter: /.*/}, args => Object.hasOwn(mocks, args.path) ? {path: args.path, namespace: 'mock'} : undefined);
        builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: mocks[args.path], loader: 'js'}));
    }}]});
const {landSegments} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
globalThis.window = {Blockly: {utils: {genUid: () => 'group'}, Events: {fire: ticket => host.tickets.push(ticket)}}};
const clone = value => JSON.parse(JSON.stringify(value));
const block = (id, opcode, parent = null) => ({id, opcode, parent, next: null, shadow: false, inputs: {}, fields: {}});
const signature = {tagName: 'mutation', children: [], proccode: 'jump %n', argumentids: '["arg"]',
    argumentnames: '["height"]', argumentdefaults: '[""]', warp: 'false'};
const definition = (mutation = signature) => ({
    root: {...block('root', 'procedures_definition'), topLevel: true, x: 0, y: 0, next: 'body',
        inputs: {custom_block: {name: 'custom_block', block: 'proto', shadow: 'proto'}}},
    proto: {...block('proto', 'procedures_prototype', 'root'), shadow: true, mutation: clone(mutation)},
    body: {...block('body', 'motion_movesteps', 'root'), fields: {STEPS: {name: 'STEPS', value: 1}}}
});
const call = (id, code = signature.proccode) => ({...block(id, 'procedures_call'), topLevel: true, x: 0, y: 0,
    mutation: {...clone(signature), proccode: code}});
const target = id => ({id, variables: {}, comments: {}, sprite: {}, codeFiles: {files: [{id: 'page'}, {id: 'other-page'}], assign: {}},
    blocks: {_blocks: {}, _scripts: [], resetCache() {}, emitProjectChanged() {host.events.push('project');}}});
const reset = () => {
    const sprite = target('sprite'); const other = target('other'); const stage = target('stage');
    host.targets = [sprite, other, stage]; host.room = null; host.peers = []; host.events = []; host.tickets = []; host.warnings = [];
    sprite.blocks._blocks = definition(); sprite.blocks._scripts = ['root']; sprite.codeFiles.assign.root = 'page';
    sprite.blocks._blocks.caller = call('caller'); sprite.blocks._scripts.push('caller'); sprite.codeFiles.assign.caller = 'other-page';
    other.blocks._blocks.caller = call('caller'); other.blocks._scripts = ['caller'];
    host.vm = {runtime: {targets: [sprite, stage], scenes: {allOriginalTargets: () => host.targets}, threads: [],
        getStageForTarget: () => stage, emitTargetBlocksChanged: () => host.events.push('blocks')}, emitTargetsUpdate() {}};
    return {sprite, other};
};
const compiled = blocks => ({ok: true, blocks, roots: Object.values(blocks).filter(b => b.topLevel).map(b => b.id),
    comments: {}, diagnostics: [], createdVariables: [], createdBroadcasts: {}});
const land = (blocks, topId = 'root') => landSegments('sprite', 'page', [{topId, compiled: compiled(blocks)}]);
try {
    for (const [key, value] of Object.entries({proccode: 'leap %s', argumentids: '["new"]', argumentnames: '["new"]',
        argumentdefaults: '["10"]', argumentoptions: '[["a","b"]]', warp: 'true', returntype: 'boolean',
        isreporter: 'true', isglobal: 'true', targetid: '"other"', futureSignatureKey: true})) {
        const {sprite, other} = reset(); const original = {...sprite.blocks._blocks}; const outside = other.blocks._blocks.caller;
        const next = definition({...signature, [key]: value});
        // Must fail before declaration creation too.
        const job = compiled(next); job.createdVariables = [{id: 'newvar', name: 'newvar', scope: 'sprite', type: ''}];
        const result = landSegments('sprite', 'page', [{topId: 'root', compiled: job}]);
        assert.equal(result.segments[0].ok, false, key); assert.match(result.segments[0].error, /编辑积木/);
        for (const [id, object] of Object.entries(original)) assert.strictEqual(sprite.blocks._blocks[id], object, key);
        assert.strictEqual(other.blocks._blocks.caller, outside); assert.equal(sprite.variables.newvar, undefined);
        assert.equal(host.events.length, 0); assert.equal(host.tickets.length, 0);
    }
    reset(); assert.equal(land({}).segments[0].ok, false, 'Definition deletion cannot orphan calls');
    let {sprite} = reset(); const next = definition(); next.body.fields.STEPS.value = 2;
    assert.equal(land(next).segments[0].ok, true, 'Body-only edit remains allowed'); assert.equal(host.tickets.length, 1);
    host.tickets[0].run(false); assert.equal(sprite.blocks._blocks.body.fields.STEPS.value, 1);
    host.tickets[0].run(true); assert.equal(sprite.blocks._blocks.body.fields.STEPS.value, 2);
    reset(); const equivalent = definition({...signature, argumentids: '[ "arg" ]', warp: false, returntype: 'none', isreporter: false});
    assert.equal(land(equivalent).segments[0].ok, true, 'JSON whitespace / bool / legacy return representation is not a signature edit');
    reset(); assert.equal(land(definition({...signature, colour: '#123456', category: 'x', description: 'new'})).segments[0].ok, true);
    for (const [owner, code, mutation, topId] of [
        ['sprite', 'jump %n', signature, 'root'],
        ['sprite', 'new %n', {...signature, proccode: 'new %n'}, null],
        ['other', 'jump %n', {...signature, isglobal: 'true'}, 'root']
    ]) {
        reset(); host.room = 'room'; host.peers = [{procEdit: {key: `${owner}\0${code}`, at: 1}}];
        assert.equal(land(definition(mutation), topId).segments[0].ok, false, 'Old/new/global signature lock rechecked');
        assert.equal(host.events.length, 0);
    }
    ({sprite} = reset()); sprite.blocks._blocks = {caller: call('caller')}; sprite.blocks._scripts = ['caller'];
    host.targets[1].blocks._blocks = definition({...signature, isglobal: 'true'});
    host.room = 'room'; host.peers = [{procEdit: {key: `other\0${signature.proccode}`, at: 1}}];
    assert.equal(land({caller: call('caller')}, 'caller').segments[0].ok, false, 'Legacy global call resolves dormant owner lock');
    ({sprite} = reset()); const body = definition(); body.body.fields.STEPS.value = 3; land(body);
    host.room = 'room'; host.peers = [{procEdit: {key: `sprite\0${signature.proccode}`, at: 1}}];
    host.tickets[0].run(false); assert.equal(sprite.blocks._blocks.body.fields.STEPS.value, 3, 'Replay rechecks procedure locks');
    console.log('codemode procedure safety: signature refusal, unchanged bodies, metadata equivalence, old/new/global locks and replay passed');
} finally {delete globalThis.__procedureSafety; delete globalThis.window;}
