// 一次纯内存安全回归；不启动 VM、DOM、worker、IndexedDB 或浏览器。
// node src/codemode/__tests__/safety.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const host = {targets: [], tickets: [], events: [], warnings: [], alignmentFailure: false};
globalThis.__codeSafety = host;
const mocks = {
    '@/agent/vmProject': `export const alignVariables = (_vm, owner, id, action) => {
        if (globalThis.__codeSafety.alignmentFailure) throw Error('alignment failure');
        if (owner.isStage) for (const target of globalThis.__codeSafety.targets.filter(t => t.isStage)) {
            if (action === 'delete') delete target.variables[id]; else target.variables[id] = owner.variables[id];
        }
    }; export const checkVariableFields = () => []; export const pageState = target => ({blocks: target.blocks._blocks,
        comments: target.comments, roots: target.blocks._scripts, frames: {}});`,
    '@/blocks/dragBridge': 'export const forEachWorkspace = fn => fn(globalThis.__codeSafety.ws, "sprite");',
    '@/blocks/arrangeApply': 'export const schemaLabelOf = () => () => undefined;',
    '@/collab/session': 'export const getCollabState = () => ({room: null}); export const flushCollab = async () => {};',
    '@/dsl/layout': 'export const placeCompiled = () => {};',
    '@/dsl/segments': `export const segmentBlocks = (all, root, comments) => {
        const blocks = {}; const pending = [root];
        while (pending.length) {const id = pending.pop(); if (!id || blocks[id] || !all[id]) continue;
            const block = blocks[id] = all[id]; pending.push(block.next);
            for (const input of Object.values(block.inputs ?? {})) pending.push(input.block, input.shadow);}
        return {blocks, comments: Object.fromEntries(Object.entries(comments).filter(([, c]) => blocks[c.blockId]))};
    };`,
    '@/files/codeFiles': 'export const notifyCodeFilesChanged = () => {}; export const listFiles = () => [];',
    '@/i18n': 'export const t = s => s;',
    '@/ui/toast': 'export const toast = {warn: s => globalThis.__codeSafety.warnings.push(s)};',
    '@/vm/engine': 'export const engine = {get vm() {return globalThis.__codeSafety.vm;}}; export const targetById = id => globalThis.__codeSafety.targets.find(t => t.id === id);',
    '@/restore/store': 'export const currentProjectName = () => "test";',
    './collaboration': 'export const canApplyCode = () => true;',
    './scan': 'export const draftPrefix = (p, t, page) => `${p}/${t}/${page}/`; export const draftKey = (p, t, page, s) => draftPrefix(p, t, page) + s;'
};
const {outputFiles} = await build({stdin: {contents: `export * from './applyDelta'; export * from './drafts';`,
    resolveDir: path.resolve(here, '..'), loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false,
    logLevel: 'silent', plugins: [{name: 'pure-host', setup(builder) {
        builder.onResolve({filter: /.*/}, args => Object.hasOwn(mocks, args.path) ? {path: args.path, namespace: 'mock'} : undefined);
        builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: mocks[args.path], loader: 'js'}));
    }}]});
const {landSegments, landDeclarations, saveDrafts} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
globalThis.window = {Blockly: {utils: {genUid: () => 'group'}, Events: {fire: ticket => host.tickets.push(ticket)}}};
const target = (id, isStage = false) => ({id, originalTargetId: id, isStage, isOriginal: true, variables: {}, comments: {},
    sprite: {name: id}, blocks: {_blocks: {}, _scripts: [], resetCache() {}, emitProjectChanged() {}},
    createVariable(id, name, type, isCloud) {
        if (!Object.hasOwn(this.variables, id)) this.variables[id] = {id, name, type, isCloud, targetId: this.id,
            value: type === 'list' ? [] : type === 'broadcast_msg' ? name : 0};
        if (host.createFailure === id) throw Error('create failure');
    }, createComment(id, blockId, text, x, y, width, height, minimized) {
        this.comments[id] = {id, blockId, text, x, y, width, height, minimized};
    }});
const reset = () => {
    const sprite = target('sprite'); const stage = target('stage', true); const dormant = target('dormant', true);
    host.targets = [sprite, stage, dormant]; host.tickets = []; host.events = []; host.warnings = [];
    host.createFailure = null; host.alignmentFailure = false; host.unloaded = false;
    host.ws = {id: 'workspace', viewId: 'sprite/page', options: {}};
    host.vm = {runtime: {targets: [sprite, stage], threads: [], getStageForTarget: () => stage, getTargetForStage: () => stage,
        scenes: {allOriginalTargets: () => host.targets, isVariableUsedByUnloaded: () => host.unloaded},
        emitTargetBlocksChanged() {}, invalidateCompiledInstances() {},
        emitTargetVariablesChanged: (...args) => host.events.push(args)}, emitTargetsUpdate() {}};
    return {sprite, stage, dormant};
};
const compiled = (createdVariables = [], createdBroadcasts = {}, blocks = {}) => ({ok: true, blocks, comments: {},
    roots: Object.values(blocks).filter(b => b.topLevel).map(b => b.id), diagnostics: [], createdVariables, createdBroadcasts});
const declaration = (id, scope = 'sprite', type = '', value = 5) => ({id, scope, type, name: id, value});
const block = (id, variableId) => ({id, opcode: 'data_setvariableto', topLevel: true, shadow: false,
    parent: null, next: null, inputs: {}, fields: {VARIABLE: {id: variableId, name: 'VARIABLE', value: variableId}}, x: 0, y: 0});
const land = (result, options) => landSegments('sprite', 'page', [{topId: null, compiled: result}], options);
const json = () => JSON.stringify(host.targets.map(t => [t.variables, t.blocks._blocks, t.comments]));
const warning = console.warn;
console.warn = () => {};
try {
    let {sprite, stage, dormant} = reset();
    sprite.createVariable('occupied', 'human', '', false); const human = sprite.variables.occupied; human.value = 99;
    let result = land(compiled([declaration('fresh'), declaration('occupied')]));
    assert.equal(result.segments[0].ok, false); assert.strictEqual(sprite.variables.occupied, human);
    assert.equal(human.value, 99); assert.equal(sprite.variables.fresh, undefined); assert.equal(host.events.length, 0);
    result = land(compiled([], {message: 'occupied'})); assert.equal(result.segments[0].ok, false);
    Object.defineProperty(stage.variables, 'ghost', {value: {isSceneGhost: true}, configurable: true});
    assert.equal(land(compiled([declaration('ghost', 'stage')])).segments[0].ok, false, 'Nonenumerable ghost ID remains occupied');
    assert.equal(land(compiled([declaration('dup')], {duplicate: 'dup'})).segments[0].ok, false);

    ({sprite, stage, dormant} = reset());
    host.createFailure = 'partial';
    result = land(compiled([declaration('first', 'stage'), declaration('partial')]));
    assert.equal(result.segments[0].ok, false);
    assert.ok(host.targets.every(t => !t.variables.first && !t.variables.partial), 'Create that throws after insertion rolls back all tables');
    assert.equal(host.events.length, 0); assert.equal(host.tickets.length, 0);
    host.createFailure = null; host.alignmentFailure = true;
    assert.equal(land(compiled([declaration('align', 'stage')])).segments[0].ok, false);
    assert.equal(stage.variables.align, undefined);
    host.alignmentFailure = false;
    result = land(compiled([declaration('verified', 'stage')], {}, {root: block('root', 'verified')}), {verify: () => 'reject'});
    assert.equal(result.segments[0].ok, false); assert.equal(sprite.blocks._blocks.root, undefined);
    assert.ok(host.targets.every(t => !t.variables.verified));

    ({sprite, stage, dormant} = reset());
    const initial = [1, 2];
    assert.equal(landDeclarations('sprite', 'page', compiled([declaration('list', 'sprite', 'list', initial), declaration('global', 'stage')], {message: 'message-id'})), true);
    initial.push(3); assert.deepEqual(sprite.variables.list.value, [1, 2], 'Initial list does not alias compiler values');
    assert.equal(host.tickets.length, 1, 'Declaration-only action gets one ticket');
    assert.strictEqual(stage.variables.global, dormant.variables.global);
    const ticket = host.tickets[0];
    host.alignmentFailure = true; const beforeUndo = json(); ticket.run(false);
    assert.equal(json(), beforeUndo, 'Failed undo restores all variable tables atomically');
    host.alignmentFailure = false; ticket.run(false);
    assert.equal(sprite.variables.list, undefined); assert.equal(stage.variables.global, undefined); assert.equal(dormant.variables.global, undefined);
    assert.equal(stage.variables['message-id'], undefined);
    host.createFailure = 'global'; const beforeReplay = json(); ticket.run(true);
    assert.equal(json(), beforeReplay, 'Failed redo rolls back declarations already recreated');
    host.createFailure = null;
    ticket.run(true); assert.deepEqual(sprite.variables.list.value, [1, 2]); ticket.run(false);
    assert.equal(sprite.variables.list, undefined, 'Repeated redo/undo tracks the new instance');
    sprite.createVariable('list', 'humanLater', 'list', false); const conflict = json(); ticket.run(true);
    assert.equal(json(), conflict, 'One redo collision leaves blocks and all declarations unchanged');

    ({sprite} = reset());
    result = land(compiled([declaration('value')], {}, {root: block('root', 'value')}));
    assert.equal(result.segments[0].ok, true); sprite.variables.value.value = 999;
    host.tickets[0].run(false); assert.equal(sprite.blocks._blocks.root, undefined); assert.equal(sprite.variables.value.value, 999);
    const later = json(); host.tickets[0].run(true); assert.equal(json(), later, 'Retained changed variable blocks all redo writes');

    for (const laterChange of ['other-script', 'dormant-script', 'unloaded', 'replacement', 'monitor', 'sensing', 'list-value']) {
        ({sprite, stage, dormant} = reset());
        const type = laterChange === 'list-value' ? 'list' : '';
        land(compiled([declaration('shared', 'stage', type, type ? [1] : 5)], {}, {root: block('root', 'shared')}));
        if (laterChange === 'other-script') sprite.blocks._blocks.other = block('other', 'shared');
        if (laterChange === 'dormant-script') dormant.blocks._blocks.other = block('other', 'shared');
        if (laterChange === 'unloaded') host.unloaded = true;
        if (laterChange === 'replacement') stage.variables.shared = {...stage.variables.shared};
        if (laterChange === 'monitor') host.vm.runtime.monitorBlocks = {_blocks: {monitor: block('monitor', 'shared')}};
        if (laterChange === 'sensing') sprite.blocks._blocks.other = {id: 'other', opcode: 'sensing_of', fields: {PROPERTY: {value: 'shared'}}};
        if (laterChange === 'list-value') stage.variables.shared.value.push(2);
        const kept = stage.variables.shared;
        host.tickets[0].run(false); assert.strictEqual(stage.variables.shared, kept, `${laterChange} preserves later variable data`);
        assert.equal(sprite.blocks._blocks.root, undefined);
    }

    ({sprite} = reset());
    land(compiled([declaration('odd-list', 'sprite', 'list', [null])])); sprite.variables['odd-list'].value[0] = NaN;
    host.tickets[0].run(false); assert.ok(Number.isNaN(sprite.variables['odd-list'].value[0]), 'NaN does not collapse to null when checking user changes');
    ({sprite} = reset());
    land(compiled([declaration('message-id', 'stage', 'broadcast_msg', 'message-id')]));
    sprite.blocks._blocks.dynamic = {id: 'dynamic', opcode: 'event_broadcast', fields: {}, inputs: {BROADCAST_INPUT: {block: 'computed'}}};
    host.tickets[0].run(false); assert.ok(host.targets[1].variables['message-id'], 'Dynamic broadcast sender conservatively retains the declaration');

    // 纯内存 IndexedDB 合约：transaction 创建/结束顺序、失败 boolean、同步 put 失败也整体 abort。
    const transactions = []; const rows = new Map(); let synchronousFailure = false;
    const db = {transaction() {
        const tx = {error: null, pending: new Map(rows), objectStore: () => ({delete() {tx.pending.clear();},
            put(row) {if (synchronousFailure) throw Error('DataCloneError'); tx.pending.set(row.key, row);}}),
            abort() {queueMicrotask(() => tx.onabort());},
            commit() {rows.clear(); for (const [k, v] of tx.pending) rows.set(k, v); tx.oncomplete();}};
        transactions.push(tx); return tx;
    }};
    globalThis.indexedDB = {open() {const request = {result: db}; queueMicrotask(() => request.onsuccess()); return request;}};
    globalThis.IDBKeyRange = {bound: (...keys) => keys};
    const place = {project: 'p', target: 't', page: 'page'};
    const draft = text => [{segment: 'script:root', topId: 'root', base: 'base', text}];
    const a = saveDrafts(place, draft('first')); const b = saveDrafts(place, draft('second'));
    await new Promise(resolve => queueMicrotask(resolve));
    assert.equal(transactions.length, 2); transactions[0].commit(); assert.equal(await a, true);
    transactions[1].error = Error('quota'); transactions[1].onerror(); transactions[1].onabort(); assert.equal(await b, false);
    assert.equal([...rows.values()][0].text, 'first');
    synchronousFailure = true; assert.equal(await saveDrafts(place, draft('bad-clone')), false);
    assert.equal([...rows.values()][0].text, 'first', 'Synchronous put failure does not commit deleting old drafts');
    synchronousFailure = false; const clear = saveDrafts(place, []);
    await new Promise(resolve => queueMicrotask(resolve)); transactions.at(-1).commit(); assert.equal(await clear, true); assert.equal(rows.size, 0);
    console.log('codemode safety: declarations, atomic rollback/replay, later data and draft transaction results passed');
} catch (error) {
    console.error(error.name, error.message); process.exitCode = 1;
} finally {console.warn = warning; delete globalThis.__codeSafety; delete globalThis.window; delete globalThis.indexedDB; delete globalThis.IDBKeyRange;}
