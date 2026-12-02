// node src/codemode/__tests__/procedureMigration.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../procedureMigration.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'host', setup(builder) {
        builder.onResolve({filter: /^@\//}, args => ({path: path.resolve(here, '../../', `${args.path.slice(2)}.ts`)}));
        builder.onLoad({filter: /procedureMigration\.ts$/}, async args => {
            const {readFile} = await import('node:fs/promises');
            return {loader: 'ts', contents: await readFile(args.path, 'utf8') + '\nexport * from "@/collab/surfaces";'};
        });
    }}]});
const {planProcedureMigration: plan, snapshotProcedureTarget: snapshot, stageProcedureMigration: stage,
    stageProcedureMigrationReplay: replay, setCollabActive, setLivePeers, reportProcEdit, currentProcEdit,
    onLocalProcEdit} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const clone = value => JSON.parse(JSON.stringify(value));
const block = (id, opcode, parent = null) => ({id, opcode, parent, inputs: {}, fields: {}, next: null, topLevel: false});
const mutation = (code, ids, names = ids, global = true) => ({proccode: code, argumentids: JSON.stringify(ids),
    argumentnames: JSON.stringify(names), argumentdefaults: JSON.stringify(ids.map(() => '')), isglobal: String(global),
    isreporter: 'false', returntype: 'none', warp: 'false'});
const setup = (global = true) => {
    const proto = {...block('proto', 'procedures_prototype', 'def'), shadow: true,
        mutation: mutation('run %s %b %c', ['a', 'b', 'c'], undefined, global)};
    const call = {...block('call', 'procedures_call'), topLevel: true, comment: 'note',
        mutation: mutation('run %s %b %c', ['legacy-a', 'legacy-b', 'legacy-c'], undefined, global),
        inputs: {'legacy-a': {name: 'legacy-a', block: 'value', shadow: 'shadow'},
            'legacy-b': {name: 'legacy-b', block: 'bool', shadow: null},
            SUBSTACKlegacy: {name: 'SUBSTACKlegacy', block: 'stack', shadow: null}}};
    call.inputs['SUBSTACKlegacy-c'] = call.inputs.SUBSTACKlegacy; delete call.inputs.SUBSTACKlegacy;
    call.inputs['SUBSTACKlegacy-c'].name = 'SUBSTACKlegacy-c';
    const makeTarget = (id, blocks) => ({id, blocks: {_blocks: blocks, _scripts: ['call']},
        codeFiles: {assign: {call: 'page'}}, comments: {note: {id: 'note', blockId: 'call', text: 'Keep me'}}});
    const values = {call, value: {...block('value', 'operator_join', 'call')}, shadow: {...block('shadow', 'text', 'call'), shadow: true},
        bool: block('bool', 'operator_equals', 'call'), stack: block('stack', 'motion_movesteps', 'call')};
    const owner = makeTarget('owner', {...clone(values), def: {...block('def', 'procedures_definition'), topLevel: true,
        inputs: {custom_block: {block: 'proto', shadow: 'proto'}}}, proto});
    owner.blocks._scripts.push('def');
    return [owner, makeTarget('dormant', clone(values))];
};
const request = (targets, code = 'renamed %c %s %s', ids = ['new-c', 'new-a', 'added']) => ({targets: targets.map(snapshot),
    ownerTargetId: 'owner', prototypeId: 'proto', completeProject: true,
    template: {proto: {...clone(targets[0].blocks._blocks.proto), mutation: mutation(code, ids, undefined,
        targets[0].blocks._blocks.proto.mutation.isglobal === 'true')}}, parameterMap: {'new-c': 'c', 'new-a': 'a', added: null}});
const hostOf = targets => ({targets: () => targets, guard: () => null, publish: () => {}});
try {
    setCollabActive(false); setLivePeers([]); reportProcEdit(null);
    const targets = setup(); const original = clone(targets); const p = plan(request(targets));
    assert.deepEqual(targets, original, 'planner is pure');
    for (const next of p.after) {
        const call = next.blocks.call;
        assert.equal(call.mutation.proccode, 'renamed %c %s %s');
        assert.equal(call.inputs['new-a'].block, 'value');
        assert.equal(call.inputs['new-a'].shadow, 'shadow');
        assert.equal(call.inputs['SUBSTACKnew-c'].block, 'stack');
        assert.equal(next.blocks[call.inputs.added.shadow].opcode, 'text');
        assert.equal(next.blocks.bool.parent, null); assert.equal(next.blocks.bool.topLevel, true);
        assert.equal(next.assign.bool, 'page'); assert.equal(call.comment, 'note');
    }
    const identities = {call: targets[1].blocks._blocks.call, inputs: targets[1].blocks._blocks.call.inputs,
        scripts: targets[1].blocks._scripts, note: targets[1].comments.note};
    const host = hostOf(targets); let transaction = stage(p, host); assert.equal(transaction.verify(), null);
    assert.strictEqual(targets[1].blocks._blocks.call, identities.call);
    assert.strictEqual(targets[1].comments.note, identities.note);
    transaction.rollback(); assert.deepEqual(targets, original);
    assert.strictEqual(targets[1].blocks._blocks.call.inputs, identities.inputs);
    assert.strictEqual(targets[1].blocks._scripts, identities.scripts);
    let publications = 0; host.publish = () => {publications++;};
    transaction = stage(p, host); const ticket = transaction.publish(); assert.equal(publications, 1);
    replay(ticket, host).publish(); assert.deepEqual(targets, original, 'undo restores removed slots exactly');
    replay(ticket, host).publish(); assert.deepEqual(targets.map(snapshot), p.after, 'redo restores exact added shadow IDs');
    assert.throws(() => stage(p, host), /stale/);
    const failed = setup(); const failedHost = hostOf(failed); failedHost.publish = () => {throw new Error('land failed');};
    assert.throws(() => stage(plan(request(failed)), failedHost).publish(), /land failed/); assert.deepEqual(failed, setup());
    const denied = setup(); const deniedPlan = plan(request(denied)); const deniedHost = hostOf(denied);
    const staged = stage(deniedPlan, deniedHost); deniedHost.guard = () => 'ownership lost';
    assert.match(staged.verify(), /ownership/); staged.rollback(); assert.deepEqual(denied, setup());
    for (const change of [r => r.completeProject = false, r => r.template.proto.mutation.proccode = 'run %q',
        r => r.parameterMap['new-a'] = 'c', r => r.template.proto.mutation.returntype = 'bad',
        r => r.template.proto.mutation.argumentoptions = '[[],null,null]', r => r.template.proto.parent = 'other']) {
        const r = request(setup()); change(r); assert.throws(() => plan(r), /procedure migration/);
    }
    // 颜色参数（#615）：{"type": "colour"} 是合法的一项，新加的颜色参数在调用上直接是调色板
    {
        const r = request(setup());
        r.template.proto.mutation.argumentoptions = JSON.stringify([null, null, {type: 'colour'}]);
        r.template.proto.mutation.argumentdefaults = JSON.stringify(['', '', '#00FF00']);
        const colourPlan = plan(r);
        for (const next of colourPlan.after) {
            const shadow = next.blocks[next.blocks.call.inputs.added.shadow];
            assert.equal(shadow.opcode, 'colour_picker');
            assert.equal(shadow.fields.COLOUR.value, '#00FF00');
        }
    }
    // 每次读取时重新计算（#342）：{"type": "lazy"} 是合法的一项；新加的这种参数在调用上仍是文字框，调用照抄选项
    {
        const r = request(setup());
        r.template.proto.mutation.argumentoptions = JSON.stringify([{type: 'lazy'}, null, {type: 'lazy'}]);
        const lazyPlan = plan(r);
        for (const next of lazyPlan.after) {
            const shadow = next.blocks[next.blocks.call.inputs.added.shadow];
            assert.equal(shadow.opcode, 'text');
            assert.deepEqual(JSON.parse(next.blocks.call.mutation.argumentoptions), [{type: 'lazy'}, null, {type: 'lazy'}]);
        }
    }
    const local = setup(false); const localPlan = plan(request(local));
    assert.deepEqual(localPlan.after[1], localPlan.before[1], 'locals do not migrate other targets');
    const reorder = request(setup(), 'reordered %b %c %s', ['b', 'c', 'a']); delete reorder.parameterMap;
    const reordered = plan(reorder); assert.equal(reordered.after[1].blocks.call.inputs.a.block, 'value');
    assert.equal(reordered.after[1].blocks.call.inputs.b.block, 'bool');
    const remove = request(setup(), 'removed', []); delete remove.parameterMap;
    const removed = plan(remove); assert.deepEqual(removed.after[1].blocks.call.inputs, {});
    assert.equal(removed.after[1].blocks.shadow.shadow, false, 'removed shadow retained rather than silently deleting comments/data');
    const bodyTargets = setup(false);
    bodyTargets[0].blocks._blocks.def.next = 'old-body';
    bodyTargets[0].blocks._blocks['old-body'] = {...block('old-body', 'argument_reporter_string_number', 'def'),
        fields: {VALUE: {name: 'VALUE', value: 'a'}}};
    const bodyRequest = request(bodyTargets, 'removed', []); delete bodyRequest.parameterMap;
    assert.throws(() => plan(bodyRequest), /removed parameter is still used/);
    bodyRequest.editedDefinition = {roots: ['def'], comments: {}, blocks: {
        def: {...clone(bodyTargets[0].blocks._blocks.def), next: 'new-body'}, proto: bodyRequest.template.proto,
        'new-body': {...block('new-body', 'motion_movesteps', 'def'), fields: {STEPS: {name: 'STEPS', value: 12}}}}};
    const bodyPlan = plan(bodyRequest);
    assert.ok(bodyPlan.before[0].blocks['old-body']); assert.ok(!bodyPlan.after[0].blocks['old-body']);
    const bodyOriginal = clone(bodyTargets); const bodyStage = stage(bodyPlan, hostOf(bodyTargets));
    assert.equal(bodyStage.verify(), null); bodyStage.rollback(); assert.deepEqual(bodyTargets, bodyOriginal);
    const malformedBody = clone(bodyRequest); malformedBody.editedDefinition.blocks['new-body'].next = 'foreign';
    assert.throws(() => plan(malformedBody), /reference/);
    setCollabActive(true);
    for (const [global, key, blocked] of [[true, 'dormant\0run %s %b %c', true],
        [true, 'other\0renamed %c %s %s', true], [false, 'dormant\0run %s %b %c', false],
        [false, 'owner\0run %s %b %c', true]]) {
        setLivePeers([{clientId: 2, name: 'Remote', procEdit: {key, at: 1}}]);
        const ts = setup(global); const pl = plan(request(ts));
        if (blocked) assert.throws(() => stage(pl, hostOf(ts)), /collaborator/);
        else {const tx = stage(pl, hostOf(ts)); tx.rollback();}
        assert.equal(currentProcEdit(), null);
    }
    setLivePeers([]); reportProcEdit({key: 'owner\0other', at: 1});
    assert.throws(() => stage(p, hostOf(setup())), /local procedure/); reportProcEdit(null);
    const stop = onLocalProcEdit(() => {const owned = currentProcEdit(); if (owned) reportProcEdit(null);});
    assert.throws(() => stage(p, hostOf(setup())), /lease replaced/); stop();
    const reentrant = setup(); const reentrantPlan = plan(request(reentrant));
    const stopMutation = onLocalProcEdit(() => {if (currentProcEdit()) reentrant[1].blocks._blocks.call.fields.extra = {value: 'remote'};});
    assert.throws(() => stage(reentrantPlan, hostOf(reentrant)), /changed during lease/);
    assert.equal(reentrant[1].blocks._blocks.call.fields.extra.value, 'remote', 'reentrant foreign edit is not overwritten');
    assert.equal(currentProcEdit(), null); stopMutation();
    setCollabActive(false);
    const throws = setup(); const throwsHost = hostOf(throws); const throwsStage = stage(plan(request(throws)), throwsHost);
    throwsHost.guard = () => {throw new Error('guard failed');};
    assert.throws(() => throwsStage.publish(), /guard failed/); assert.deepEqual(throws, setup());
    assert.throws(() => stage({...p}, hostOf(setup())), /unrecognized/, 'forged plan cannot authorize migration');
    console.log('procedureMigration: add/remove/reorder, legacy IDs, stack inputs, local/global/dormant locks, identities, rollback, linked replay passed');
} finally {reportProcEdit(null); setLivePeers([]); setCollabActive(false);}
