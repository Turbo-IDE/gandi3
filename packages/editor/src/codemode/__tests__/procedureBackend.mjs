// node src/codemode/__tests__/procedureBackend.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
globalThis.__backendHost = {vm: null, allowed: true, events: [], workspaces: []};
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../procedureBackend.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'host', setup(builder) {
        builder.onResolve({filter: /^(@\/|\.\/collaboration$)/}, args => {
            const key = args.path;
            if (['@/vm/engine', '@/blocks/dragBridge', '@/collab/session', '@/files/codeFiles', './collaboration'].includes(key)) {
                return {path: key, namespace: 'mock'};
            }
            return {path: path.resolve(here, '../../', `${key.slice(2)}.ts`)};
        });
        builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({loader: 'js', contents: {
            '@/vm/engine': 'export const engine = {get vm(){return globalThis.__backendHost.vm;}};',
            '@/blocks/dragBridge': 'export const forEachWorkspace = fn => globalThis.__backendHost.workspaces.forEach(([ws,id])=>fn(ws,id));',
            '@/collab/session': 'export const flushCollab = () => {globalThis.__backendHost.events.push("collab");return Promise.resolve();};',
            '@/files/codeFiles': 'export const notifyCodeFilesChanged = () => globalThis.__backendHost.events.push("pages");',
            './collaboration': 'export const canApplyCode = () => globalThis.__backendHost.allowed;'
        }[args.path]}));
        builder.onLoad({filter: /procedureBackend\.ts$/}, async args => {
            const {readFile} = await import('node:fs/promises');
            return {loader: 'ts', contents: await readFile(args.path, 'utf8') + '\nexport * from "@/collab/surfaces"; export {compileSegment} from "@/dsl/segments"; export {compileDsl} from "@/dsl/compiler";'};
        });
    }}]});
const {prepareProcedureBackend: prepare, setCollabActive, setLivePeers, reportProcEdit, currentProcEdit, compileSegment, compileDsl} =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const host = globalThis.__backendHost;
const clone = value => JSON.parse(JSON.stringify(value));
const block = (id, opcode, parent = null) => ({id, opcode, parent, inputs: {}, fields: {}, next: null, topLevel: false});
const mutation = (code, ids = ['a'], names = ids, global = true) => ({proccode: code, argumentids: JSON.stringify(ids),
    argumentnames: JSON.stringify(names), argumentdefaults: JSON.stringify(ids.map(() => '')), isglobal: String(global),
    isreporter: 'false', returntype: 'none', warp: 'false'});
const setup = (global = true) => {
    host.allowed = true; host.events = []; host.workspaces = [];
    const proto = {...block('proto', 'procedures_prototype', 'def'), shadow: true, mutation: mutation('run %s', ['a'], ['a'], global)};
    const def = {...block('def', 'procedures_definition'), topLevel: true, inputs: {custom_block: {block: 'proto', shadow: 'proto'}}};
    const make = (id, blocks) => ({id, isOriginal: true, blocks: {_blocks: blocks, _scripts: Object.values(blocks).filter(b => b.topLevel).map(b => b.id),
        resetCache: () => host.events.push(`cache:${id}`), emitProjectChanged: () => host.events.push(`changed:${id}`)},
        codeFiles: {files: [{id: 'page'}], assign: Object.fromEntries(Object.values(blocks).filter(b => b.topLevel).map(b => [b.id, 'page']))}, comments: {}});
    const call = {...block('call', 'procedures_call'), topLevel: true, mutation: mutation('run %s', ['legacy'], ['a'], global),
        inputs: {legacy: {name: 'legacy', block: 'value', shadow: 'value'}}};
    const value = {...block('value', 'text', 'call'), shadow: true, fields: {TEXT: {name: 'TEXT', value: 'user'}}};
    const targets = [make('owner', {def, proto}), make('dormant', {call, value})];
    const scenes = {scenes: [{state: 'live'}, {state: 'dormant'}], allOriginalTargets: () => targets};
    host.vm = {_projectProcessingUniqueId: 1, runtime: {scenes, targets: [targets[0]], threads: [],
        invalidateCompiledInstances: () => host.events.push('compiled'),
        emitTargetBlocksChanged: id => host.events.push(`announce:${id}`)}, emitTargetsUpdate: () => host.events.push('targets')};
    const initial = compileDsl(`${global ? '@global ' : ''}define("run %s", (a) => {});`, {autoLayout: false});
    const definition = Object.values(initial.blocks).find(b => b.opcode === 'procedures_definition');
    const prototype = Object.values(initial.blocks).find(b => b.opcode === 'procedures_prototype');
    const oldId = JSON.parse(prototype.mutation.argumentids)[0];
    const remap = id => id === definition.id ? 'def' : id === prototype.id ? 'proto' : id;
    const table = Object.fromEntries(Object.values(initial.blocks).map(b => {
        const next = clone(b); next.id = remap(next.id); next.parent = remap(next.parent);
        for (const input of Object.values(next.inputs)) {input.block = remap(input.block); input.shadow = remap(input.shadow);}
        if (next.id === 'proto') {next.mutation.argumentids = '["a"]'; next.inputs.a = next.inputs[oldId];
            next.inputs.a.name = 'a'; delete next.inputs[oldId];}
        return [next.id, next];
    }));
    targets[0].blocks._blocks = table;
    const source = {blocks: clone(table), comments: {}};
    const compiled = compileSegment(`${global ? '@global ' : ''}define("renamed %s", (a) => {});`,
        {base: source.blocks, topId: 'def', procedureBlocks: source.blocks, autoLayout: false});
    return {targets, source, compiled, request: {targetId: 'owner', pageId: 'page', topId: 'def', source, compiled}};
};
let model = 'old';
const adoption = {capture: () => model, restore: saved => {model = saved;}, adopt: direction => {
    assert.equal(host.events.length, 0, 'no publication before model adoption');
    model = direction === 'forward' ? 'new' : 'old';
}, verify: () => null};
try {
    setCollabActive(false); setLivePeers([]); reportProcEdit(null);
    let data = setup(); let prepared = prepare(data.request);
    const before = clone(data.targets.map(t => ({blocks: t.blocks._blocks, scripts: t.blocks._scripts, assign: t.codeFiles.assign})));
    assert.equal(host.events.length, 0, 'prepare is pure');
    const events = [];
    globalThis.window = {Blockly: {Events: {fire: event => events.push(event)}}};
    host.workspaces = [[{id: 'ws1'}, 'owner'], [{id: 'ws2'}, 'dormant']];
    const landed = prepared.land(adoption);
    assert.equal(model, 'new'); assert.equal(data.targets[1].blocks._blocks.call.mutation.proccode, 'renamed %s');
    assert.equal(data.targets[1].blocks._blocks.call.inputs.a.block, 'value');
    assert.equal(events.length, 2); assert.strictEqual(events[0].ticket, events[1].ticket, 'one linked ticket');
    for (const id of ['owner', 'dormant']) assert.ok(host.events.includes(`cache:${id}`) && host.events.includes(`announce:${id}`));
    host.events = []; assert.equal(landed.replay(false), null); assert.equal(model, 'old');
    assert.deepEqual(data.targets.map(t => ({blocks: t.blocks._blocks, scripts: t.blocks._scripts, assign: t.codeFiles.assign})), before);
    host.events = []; assert.equal(landed.replay(true), null); assert.equal(model, 'new');
    host.events = []; data.targets[1].blocks._blocks.value.fields.TEXT.value = 'later';
    assert.match(landed.replay(false), /stale/); assert.equal(data.targets[1].blocks._blocks.value.fields.TEXT.value, 'later');
    assert.equal(host.events.length, 0);
    data = setup(false); prepared = prepare(data.request); assert.deepEqual(prepared.plan.affectedTargetIds, ['owner']);
    prepared.land(adoption); assert.equal(data.targets[1].blocks._blocks.call.mutation.proccode, 'run %s');
    for (const state of ['unloaded', 'loading']) {data = setup(); host.vm.runtime.scenes.scenes[1].state = state;
        host.vm.runtime.scenes.scenes[1].json = '{}'; assert.throws(() => prepare(data.request), /load all/);}
    data = setup(); prepared = prepare(data.request); host.allowed = false;
    assert.throws(() => prepared.land(adoption), /permission/); assert.equal(host.events.length, 0);
    data = setup(); prepared = prepare(data.request); host.vm._projectProcessingUniqueId++;
    assert.throws(() => prepared.land(adoption), /generation/);
    data = setup(); prepared = prepare(data.request); data.targets[0].codeFiles.assign.def = 'other';
    assert.throws(() => prepared.land(adoption), /ownership/);
    data = setup(); prepared = prepare(data.request); const deniedReplay = prepared.land(adoption);
    host.events = []; host.allowed = false; assert.match(deniedReplay.replay(false), /permission/);
    assert.equal(data.targets[0].blocks._blocks.proto.mutation.proccode, 'renamed %s'); assert.equal(host.events.length, 0);
    data = setup(); data.compiled.blocks.def.next = 'missing-body';
    assert.throws(() => prepare(data.request), /reference/);
    data = setup(); data.compiled.blocks.proto.mutation.argumentids = '["fresh"]';
    data.compiled.blocks.proto.inputs.fresh = {...data.compiled.blocks.proto.inputs.a, name: 'fresh'};
    delete data.compiled.blocks.proto.inputs.a;
    prepared = prepare(data.request); assert.equal(prepared.plan.after[1].blocks.call.inputs.fresh.block, 'value', 'name/type bijection');
    data.compiled.blocks.proto.mutation.argumentnames = '["renamed"]';
    assert.throws(() => prepare(data.request), /explicit parameterMap/);
    data.request.parameterMap = {fresh: 'a'};
    const parameter = data.compiled.blocks[data.compiled.blocks.proto.inputs.fresh.block]; parameter.fields.VALUE.value = 'renamed';
    assert.ok(prepare(data.request));
    for (const phase of ['adopt', 'verify']) {
        data = setup(); model = 'old'; prepared = prepare(data.request);
        assert.throws(() => prepared.land({...adoption, [phase]: () => {model = 'broken'; throw new Error('model rejected');}}), /model rejected/);
        assert.equal(model, 'old'); assert.deepEqual(data.targets[0].blocks._blocks, data.source.blocks);
        assert.equal(data.targets[1].blocks._blocks.call.mutation.proccode, 'run %s'); assert.equal(host.events.length, 0);
    }
    data = setup(); prepared = prepare(data.request);
    const rollback = {...adoption, verify: () => {host.allowed = false; return null;}};
    assert.throws(() => prepared.land(rollback), /permission/); assert.deepEqual(data.targets[0].blocks._blocks, data.source.blocks);
    data = setup(); prepared = prepare(data.request); host.vm.runtime.emitTargetBlocksChanged = () => {throw new Error('observer failed');};
    const warn = console.warn; console.warn = () => {};
    try {assert.ok(prepared.land(adoption));} finally {console.warn = warn;}
    assert.equal(data.targets[0].blocks._blocks.proto.mutation.proccode, 'renamed %s', 'publication exceptions cannot roll back announced commit');
    setCollabActive(true);
    data = setup(); prepared = prepare(data.request);
    setLivePeers([{clientId: 2, name: 'Remote', procEdit: {key: 'dormant\0run %s', at: 1}}]);
    assert.throws(() => prepared.land(adoption), /collaborator/); assert.equal(currentProcEdit(), null);
    setLivePeers([]); data = setup(); prepared = prepare(data.request); prepared.land(adoption);
    assert.equal(currentProcEdit(), null, 'dedicated helper lease released');
    setCollabActive(false);
    // Real compiler context: never fabricate a desired signature mutation for these regressions.
    const actual = (edited, original = '@global define("run %s %s", (left, right) => { looks.say(left); });') => {
        const data = setup(); let serial = 0; const idFactory = () => `actual-${++serial}`;
        const initial = compileDsl(original, {idFactory, autoLayout: false});
        assert.ok(initial.blocks, JSON.stringify(initial.diagnostics));
        const topId = Object.values(initial.blocks).find(b => b.opcode === 'procedures_definition').id;
        const proto = Object.values(initial.blocks).find(b => b.opcode === 'procedures_prototype');
        const oldIds = JSON.parse(proto.mutation.argumentids);
        const owner = data.targets[0]; owner.blocks._blocks = clone(initial.blocks); owner.blocks._scripts = [topId];
        owner.codeFiles.assign = {[topId]: 'page'};
        const caller = data.targets[1]; const call = caller.blocks._blocks.call;
        call.mutation = clone(proto.mutation); call.inputs = {};
        oldIds.forEach((id, index) => {
            const valueId = `value-${index}`;
            call.inputs[id] = {name: id, block: valueId, shadow: valueId};
            caller.blocks._blocks[valueId] = {...block(valueId, 'text', 'call'), shadow: true,
                comment: `note-${index}`, fields: {TEXT: {name: 'TEXT', value: `user-${index}`}}};
            caller.comments[`note-${index}`] = {id: `note-${index}`, blockId: valueId, text: `keep-${index}`};
        });
        delete caller.blocks._blocks.value;
        const source = {blocks: clone(owner.blocks._blocks), comments: clone(owner.comments)};
        const compiled = compileSegment(edited, {base: source.blocks, baseComments: source.comments, topId,
            procedureBlocks: source.blocks, idFactory, autoLayout: false});
        assert.equal(compiled.ok, true, JSON.stringify(compiled.diagnostics));
        return {request: {targetId: 'owner', pageId: 'page', topId, source, compiled}, caller, oldIds};
    };
    for (const [label, text, expected] of [
        ['rename', '@global define("run %s %s", (renamed, right) => { looks.say(renamed); });', ['value-0', 'value-1']],
        ['add', '@global define("run %s %s %s", (left, extra, right) => { looks.say(left); });', ['value-0', null, 'value-1']],
        ['remove', '@global define("run %s", (left) => { looks.say(left); });', ['value-0']],
        ['reorder', '@global define("run %s %s", (right, left) => { looks.say(left); });', ['value-1', 'value-0']]
    ]) {
        const data = actual(text); const before = clone(data.caller.blocks._blocks); const comments = clone(data.caller.comments);
        const prepared = prepare(data.request); assert.ok(prepared, label);
        const landing = prepared.land(adoption); const call = data.caller.blocks._blocks.call;
        const newIds = JSON.parse(call.mutation.argumentids);
        expected.forEach((value, index) => {
            if (value) assert.equal(call.inputs[newIds[index]].block, value, label);
            else assert.equal(data.caller.blocks._blocks[call.inputs[newIds[index]].block].fields.TEXT.value, '', label);
        });
        assert.deepEqual(data.caller.comments, comments, `${label}: caller comments retained`);
        for (const id of expected.filter(Boolean)) assert.deepEqual(data.caller.blocks._blocks[id], before[id], `${label}: retained subtree IDs`);
        if (label === 'remove') assert.equal(data.caller.blocks._blocks['value-1'].topLevel, true, 'removed value detached, not deleted');
        host.events = []; assert.equal(landing.replay(false), null, label); assert.deepEqual(data.caller.blocks._blocks, before);
    }
    const ambiguous = actual('@global define("run %s %s %s", (renamed, extra, right) => { looks.say(renamed); });');
    assert.throws(() => prepare(ambiguous.request), /explicit parameterMap/, 'rename+add is not guessed');
    const renameRemove = actual('@global define("run %s", (renamed) => { looks.say(renamed); });');
    assert.throws(() => prepare(renameRemove.request), /explicit parameterMap/, 'rename+remove is not guessed');
    const combined = actual('@global define("run %s %s %s", (left, extra, right) => { looks.say(right); });');
    const combinedPrepared = prepare(combined.request); assert.ok(combinedPrepared, 'compiled body edits authorized exactly');
    const combinedLanding = combinedPrepared.land(adoption);
    host.events = []; assert.equal(combinedLanding.replay(false), null);
    const removedUsed = actual('@global define("run %s", (right) => { motion.movesteps(12); looks.say(right); });');
    const removedPrepared = prepare(removedUsed.request); assert.ok(removedPrepared, 'removed old reporter replaced before validation');
    assert.ok(Object.values(removedPrepared.plan.after[0].blocks).some(b => b.opcode === 'motion_movesteps'));
    const removedLanding = removedPrepared.land(adoption); host.events = []; assert.equal(removedLanding.replay(false), null);
    for (const breakGraph of [r => {r.compiled.blocks[r.topId].next = 'absent';},
        r => {const reporter = Object.values(r.compiled.blocks).find(b => b.opcode === 'argument_reporter_string_number' && !b.shadow);
            reporter.fields.VALUE.value = 'left';}]) {
        const bad = actual('@global define("run %s", (right) => { looks.say(right); });');
        breakGraph(bad.request); assert.throws(() => prepare(bad.request), /reference|parameter reporter/);
    }
    const declaration = actual('@global define("run %s", (right) => { looks.say(right); });');
    declaration.request.compiled.createdVariables.push({id: 'new', name: 'new'});
    assert.throws(() => prepare(declaration.request), /declarations are not staged/);
    const union = actual('@global define("run %s", (right) => { looks.say(right); });');
    const unionSource = {blocks: clone(union.caller.blocks._blocks), comments: clone(union.caller.comments)};
    const newProcedures = union.request.compiled.blocks;
    const migratedCaller = prepare(union.request).plan.after.find(t => t.targetId === 'dormant');
    const unionCompiled = compileSegment('call["run %s"]("edited");', {base: migratedCaller.blocks,
        baseComments: unionSource.comments, topId: 'call', procedureBlocks: newProcedures, rebindCalls: true, autoLayout: false});
    assert.equal(unionCompiled.ok, true, JSON.stringify(unionCompiled.diagnostics));
    union.request.unionJobs = [{targetId: 'dormant', pageId: 'page', topId: 'call', source: unionSource, compiled: unionCompiled}];
    const unionPrepared = prepare(union.request); const unionLanding = unionPrepared.land(adoption);
    assert.deepEqual(union.caller.blocks._blocks.call, unionCompiled.blocks.call, 'dirty caller compiled slice wins exactly');
    host.events = []; assert.equal(unionLanding.replay(false), null);
    assert.deepEqual(union.caller.blocks._blocks, unionSource.blocks, 'joint union undo restores old caller');
    const duplicate = {...union.request, unionJobs: [...union.request.unionJobs, ...union.request.unionJobs]};
    assert.throws(() => prepare(duplicate), /conflicting/);
    union.request.unionJobs[0].compiled = {...unionCompiled, blocks: clone(unionSource.blocks), comments: clone(unionSource.comments)};
    assert.throws(() => prepare(union.request), /stale procedure call|signature mismatch/);
    const typed = actual('@global define("run %b %s", (right, left) => { looks.say(left); });',
        '@global define("run %s %b", (left, right) => { looks.say(left); });');
    const typedPlan = prepare(typed.request).plan;
    const typedCall = typedPlan.after.find(t => t.targetId === 'dormant').blocks.call;
    const typedIds = JSON.parse(typedCall.mutation.argumentids);
    assert.equal(typedCall.inputs[typedIds[0]].block, 'value-1', 'mixed types reordered by name/type');
    assert.equal(typedCall.inputs[typedIds[1]].block, 'value-0');
    console.log('procedureBackend: real compileSegment rename/add/remove/reorder, caller preservation, guards, rollback and linked replay passed');
} finally {setLivePeers([]); reportProcEdit(null); setCollabActive(false); delete globalThis.window;}
