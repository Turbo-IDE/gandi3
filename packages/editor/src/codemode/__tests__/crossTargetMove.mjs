// node src/codemode/__tests__/crossTargetMove.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../crossTargetMove.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'host', setup(builder) {
        builder.onResolve({filter: /^@\//}, args => ({path: args.path, namespace: 'mock'}));
        builder.onLoad({filter: /.*/, namespace: 'mock'}, () => ({contents: `export const engine={}; export const targetById=()=>null;
            export const canApplyCode=()=>true; export const notifyCodeFilesChanged=()=>{};
            export const flushCollab=()=>Promise.resolve(); export const forEachWorkspace=()=>{};`, loader: 'js'}));
        builder.onResolve({filter: /^\.\/collaboration$/}, () => ({path: 'collaboration', namespace: 'mock'}));
    }}]});
const {prepareCrossTargetMove: prepare, inferDestinationDisplacement: inferDisplacement} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const clone = value => JSON.parse(JSON.stringify(value));
const block = (id, next = null) => ({id, opcode: 'motion_movesteps', fields: {}, inputs: {}, next, parent: null, topLevel: true});
class Comment {constructor(id, blockId) {Object.assign(this, {id, blockId, text: 'keep native instance'});}}
const setup = () => {
    const vm = {runtime: {}, _projectProcessingUniqueId: 1};
    const make = (id, blocks, comments = {}) => ({id, isOriginal: true, runtime: vm.runtime,
        blocks: {_blocks: blocks, _scripts: Object.keys(blocks)}, comments, variables: {}, frames: {_frames: {}},
        codeFiles: {files: [{id: `${id}-page`}], assign: Object.fromEntries(Object.keys(blocks).map(key => [key, `${id}-page`]))}});
    const a = make('a', {move: {...block('move'), comment: 'note'}, keep: block('keep')}, {note: new Comment('note', 'move')});
    const b = make('b', {dest: block('dest')});
    const slice = (blocks, comments = {}) => ({blocks: clone(blocks), comments: clone(comments), roots: Object.keys(blocks)});
    const request = {source: {targetId: 'a', before: slice({move: a.blocks._blocks.move}, a.comments), after: slice({}),
        rootPages: {before: {move: 'a-page'}, after: {}}}, destination: {targetId: 'b', before: slice({dest: b.blocks._blocks.dest}),
        after: slice({dest: b.blocks._blocks.dest, move: a.blocks._blocks.move}, a.comments),
        rootPages: {before: {dest: 'b-page'}, after: {dest: 'b-page', move: 'b-page'}}}};
    let allowed = true, publications = 0, installations = 0, installed;
    const host = {vm: () => vm, target: id => [a, b].find(target => target.id === id), permitted: () => allowed,
        binding: (target, kind, id) => target.variables[id] ?? null,
        publish: () => {assert(!a.blocks._blocks.move && b.blocks._blocks.move, 'both sides staged before any publish'); publications++;},
        installTicket: (ticket, replay) => {installed = {ticket, replay}; installations++;}};
    let model = 'before';
    const adoption = {capture: () => model, restore: saved => {model = saved;}, adopt: direction => {model = direction;}, verify: () => null};
    return {vm, a, b, request, host, adoption, deny: () => {allowed = false;}, publications: () => publications,
        installations: () => installations, installed: () => installed, model: () => model};
};
{
    const s = setup(), identities = {block: s.a.blocks._blocks.move, inputs: s.a.blocks._blocks.move.inputs,
        note: s.a.comments.note, table: s.a.blocks._blocks, comments: s.a.comments, scripts: s.a.blocks._scripts, assign: s.a.codeFiles.assign};
    const prepared = prepare(s.request, s.host); assert.equal(s.publications(), 0);
    const landing = prepared.land(s.adoption); assert.equal(s.publications(), 1); assert.equal(s.installations(), 1);
    assert.strictEqual(s.b.blocks._blocks.move, identities.block); assert.strictEqual(s.b.comments.note, identities.note);
    assert.strictEqual(s.installed().ticket, landing.ticket, 'native shared ticket');
    s.host.publish = () => {};
    assert.equal(landing.replay(false), null); assert.equal(landing.ticket.direction, 'backward');
    assert.strictEqual(s.a.blocks._blocks.move, identities.block); assert.strictEqual(s.a.comments.note, identities.note);
    assert.equal(landing.replay(true), null); assert.equal(s.installations(), 1, 'redo never installs separate tickets');
    s.deny(); assert.match(landing.replay(false), /permission/); assert(s.b.blocks._blocks.move);
}
for (const mode of ['adopt', 'verify', 'publish', 'capture-reentrant', 'generation', 'binding']) {
    const s = setup(), original = clone([s.a, s.b]);
    const refs = [s.a.blocks._blocks, s.a.blocks._blocks.move, s.a.blocks._blocks.move.inputs, s.a.comments.note,
        s.a.blocks._scripts, s.a.codeFiles.assign, s.a.frames._frames];
    if (mode === 'binding') {
        const binding = {id: 'global', type: ''}; s.a.variables.global = binding; s.b.variables.global = binding;
        for (const block of [s.a.blocks._blocks.move, s.request.source.before.blocks.move, s.request.destination.after.blocks.move])
            block.fields.VARIABLE = {name: 'VARIABLE', id: 'global', value: 'g'};
        s.request.identityProofs = [{kind: 'variable', id: 'global', binding}];
    }
    const p = prepare(s.request, s.host);
    if (mode === 'generation') s.vm._projectProcessingUniqueId++;
    if (mode === 'binding') s.b.variables.global = {id: 'global', type: ''};
    if (mode === 'capture-reentrant') s.adoption.capture = () => {s.deny(); return 'before';};
    if (mode === 'adopt') s.adoption.adopt = () => {throw new Error('adopt failed');};
    if (mode === 'verify') s.adoption.verify = () => 'verify failed';
    if (mode === 'publish') s.host.publish = () => {throw new Error('publish failed');};
    assert.throws(() => p.land(s.adoption)); assert.equal(s.publications(), 0);
    assert.deepEqual(refs, [s.a.blocks._blocks, s.a.blocks._blocks.move, s.a.blocks._blocks.move.inputs, s.a.comments.note,
        s.a.blocks._scripts, s.a.codeFiles.assign, s.a.frames._frames]);
    refs.forEach((ref, index) => assert.strictEqual(ref, [s.a.blocks._blocks, s.a.blocks._blocks.move, s.a.blocks._blocks.move.inputs,
        s.a.comments.note, s.a.blocks._scripts, s.a.codeFiles.assign, s.a.frames._frames][index]));
    if (!['generation', 'binding'].includes(mode)) assert.deepEqual(clone([s.a, s.b]), original);
}
for (const change of [s => s.request.destination.targetId = 'a', s => s.request.source.rootPages.before = {},
    s => s.request.destination.after.blocks.move.opcode = 'evil_extension',
    s => s.request.destination.after.comments.note.text = 'lost',
    s => s.request.destination.after.blocks.move.parent = 'missing',
    s => s.request.destination.after.blocks.move.mutation = {opaque: 'binding'},
    s => {for (const block of [s.a.blocks._blocks.move, s.request.source.before.blocks.move, s.request.destination.after.blocks.move])
        block.opcode = 'procedures_definition';},
    s => {for (const block of [s.a.blocks._blocks.move, s.request.source.before.blocks.move, s.request.destination.after.blocks.move])
        block.fields.VARIABLE = {name: 'VARIABLE', id: 'local', value: 'x'}; s.a.variables.local = {id: 'local', type: ''};}
]) {const s = setup(); change(s); assert.throws(() => prepare(s.request, s.host)); assert.equal(s.publications(), 0);}
{
    const s = setup(), frame = {id: 'frame', blocks: ['move'], locked: false, label: 'unchanged'};
    s.a.frames._frames.frame = frame; s.a.codeFiles.assign.frame = 'a-page';
    s.request.source.frames = {before: {frame: clone(frame)}, after: {frame: {...clone(frame), blocks: []}}, pages: {frame: 'a-page'}};
    const blocks = frame.blocks;
    s.adoption.verify = () => {s.deny(); return null;};
    const p = prepare(s.request, s.host); assert.throws(() => p.land(s.adoption), /permission/);
    assert.strictEqual(s.a.frames._frames.frame, frame); assert.strictEqual(frame.blocks, blocks); assert.deepEqual(frame.blocks, ['move']);
    assert.equal(s.publications(), 0, 'authority rechecked after adoption before any observer');
}
{
    const s = setup(), binding = {id: 'stage', type: ''};
    s.host.binding = (_target, kind, id) => kind === 'variable' && id === 'stage' ? binding : null;
    for (const block of [s.a.blocks._blocks.move, s.request.source.before.blocks.move, s.request.destination.after.blocks.move])
        block.fields.VARIABLE = {name: 'VARIABLE', id: 'stage', value: 'global'};
    const p = prepare(s.request, s.host), landing = p.land(s.adoption); assert.equal(landing.ticket.direction, 'forward');
}
// Bundle the REAL expression planner/dynamic shape code, not a mocked deletion fixture.
const plannerBundle = await build({entryPoints: [path.resolve(here, '../moveTransaction.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'planner-host', setup(builder) {
        builder.onResolve({filter: /^@\/dsl\//}, args => ({path: path.resolve(here, '../../dsl', `${args.path.slice(6)}.ts`)}));
        builder.onResolve({filter: /^@\//}, args => ({path: args.path, namespace: 'mock'}));
        builder.onResolve({filter: /^\.\/(collaboration|source)$/}, args => ({path: args.path, namespace: 'mock'}));
        builder.onLoad({filter: /.*/, namespace: 'mock'}, () => ({contents: 'export const targetById=()=>null; export const canApplyCode=()=>true; export const declarationSignature=()=>null;', loader: 'js'}));
    }}]});
const {planExpressionMove} = await import(`data:text/javascript;base64,${Buffer.from(plannerBundle.outputFiles[0].contents).toString('base64')}`);
const schema = JSON.parse(await readFile(path.resolve(here, '../../dsl/core-schema.json'), 'utf8'));
const expressionSetup = (boolean = false) => {
    const s = setup(), expression = (id, parent = null, shadow = false) => ({...block(id),
        opcode: boolean && !shadow ? 'operator_not' : shadow ? 'math_number' : 'operator_add', parent, topLevel: !parent, shadow});
    const root = expression('move'); root.comment = 'note';
    const dest = {...block('dest'), opcode: boolean ? 'control_if' : 'motion_movesteps', inputs: {}};
    const input = boolean ? 'CONDITION' : 'STEPS';
    dest.inputs[input] = {name: input, block: 'old', shadow: boolean ? null : 'fallback'};
    const old = expression('old', 'dest'); old.comment = 'old-note';
    const child = expression('old-child', 'old', !boolean); child.comment = 'child-note';
    const childInput = boolean ? 'OPERAND' : 'NUM1';
    old.inputs[childInput] = {name: childInput, block: child.id, shadow: boolean ? null : child.id};
    s.a.blocks._blocks.move = root;
    s.b.blocks._blocks = {dest, old, 'old-child': child};
    if (!boolean) s.b.blocks._blocks.fallback = expression('fallback', 'dest', true);
    s.b.comments = {'old-note': new Comment('old-note', 'old'), 'child-note': new Comment('child-note', 'old-child')};
    const before = {blocks: clone({...s.a.blocks._blocks, ...s.b.blocks._blocks}),
        comments: clone({...s.a.comments, ...s.b.comments}), frames: {}, scripts: ['move', 'keep', 'dest'],
        assign: {move: 'a-page', keep: 'a-page', dest: 'b-page'}};
    const plan = planExpressionMove(before, 'move', {parentId: 'dest', input, pageId: 'b-page'}, {schema});
    s.request.source.before.blocks.move = clone(root);
    const destinationBlocks = Object.fromEntries(Object.entries(plan.after.blocks).filter(([id]) => id !== 'keep'));
    s.request.destination.before = {blocks: clone(s.b.blocks._blocks), comments: clone(s.b.comments), roots: ['dest']};
    s.request.destination.after = {blocks: destinationBlocks, comments: clone(plan.after.comments), roots: ['dest']};
    s.request.destination.rootPages.after = {dest: 'b-page'};
    s.host.publish = () => {};
    return {...s, expressionPlan: plan};
};
const values = table => Object.keys(table).sort().map(id => table[id]);
const nativeRefs = s => [s.a.blocks._blocks, s.b.blocks._blocks, s.a.comments, s.b.comments,
    s.a.blocks._scripts, s.b.blocks._scripts, s.a.codeFiles.assign, s.b.codeFiles.assign,
    ...values(s.a.blocks._blocks), ...values(s.b.blocks._blocks),
    ...values(s.a.comments), ...values(s.b.comments),
    ...values({...s.a.blocks._blocks, ...s.b.blocks._blocks}).flatMap(block => [block.inputs, block.fields, ...Object.values(block.inputs)])];
for (const boolean of [false, true]) for (const explicit of [false, true]) {
    const s = expressionSetup(boolean), refs = nativeRefs(s), before = clone([s.a, s.b]);
    const proof = inferDisplacement(s.request.destination, ['move']);
    assert.deepEqual(proof.blockIds, [...s.expressionPlan.removedBlockIds].sort());
    assert.deepEqual(proof.commentIds, [...s.expressionPlan.removedCommentIds].sort());
    if (explicit) s.request.destinationDisplacement = proof;
    const landing = prepare(s.request, s.host).land(s.adoption);
    assert(!s.b.blocks._blocks.old && !s.b.comments['old-note']);
    for (let cycle = 0; cycle < 3; cycle++) {
        assert.equal(s.installed().replay(false), null);
        assert.deepEqual(clone([s.a, s.b]), before);
        nativeRefs(s).forEach((ref, index) => assert.strictEqual(ref, refs[index], `native reference ${index}`));
        assert.equal(landing.replay(true), null);
        assert.strictEqual(s.b.blocks._blocks.move, refs[9]);
    }
    assert.equal(s.installations(), 1);
}
for (const mode of ['adopt', 'verify', 'publish', 'undo-verify']) {
    const s = expressionSetup(), before = clone([s.a, s.b]), refs = nativeRefs(s), prepared = prepare(s.request, s.host);
    if (mode === 'undo-verify') {
        const landing = prepared.land(s.adoption), forward = clone([s.a, s.b]);
        s.adoption.verify = () => 'undo refused'; assert.match(landing.replay(false), /undo refused/);
        assert.deepEqual(clone([s.a, s.b]), forward); assert.equal(landing.ticket.direction, 'forward');
        s.adoption.verify = () => null; assert.equal(landing.replay(false), null);
    } else {
        if (mode === 'adopt') s.adoption.adopt = () => {throw new Error('adopt refused');};
        if (mode === 'verify') s.adoption.verify = () => 'verify refused';
        if (mode === 'publish') s.host.publish = () => {throw new Error('publish refused');};
        assert.throws(() => prepared.land(s.adoption));
    }
    assert.deepEqual(clone([s.a, s.b]), before);
    nativeRefs(s).forEach((ref, index) => assert.strictEqual(ref, refs[index]));
}
for (const corrupt of [
    s => s.request.destinationDisplacement.rootId = 'fallback',
    s => {for (const parent of [s.b.blocks._blocks.dest, s.request.destination.before.blocks.dest]) parent.inputs.STEPS.name = 'WRONG';},
    s => {s.a.blocks._blocks.old = block('old'); s.a.blocks._scripts.push('old'); s.a.codeFiles.assign.old = 'a-page';},
    s => {s.a.comments['old-note'] = new Comment('old-note', null);},
    s => {delete s.request.destination.after.blocks.fallback; s.request.destination.after.blocks.dest.inputs.STEPS.shadow = null;},
    s => {const extra = block('deleted-root'); s.b.blocks._blocks[extra.id] = extra; s.b.blocks._scripts.push(extra.id); s.b.codeFiles.assign[extra.id] = 'b-page'; s.request.destination.before.blocks[extra.id] = clone(extra); s.request.destination.before.roots.push(extra.id); s.request.destination.rootPages.before[extra.id] = 'b-page';},
    s => s.request.destinationDisplacement.parentId = 'old',
    s => s.request.destinationDisplacement.input = 'OTHER',
    s => s.request.destinationDisplacement.blockIds.push('fallback'),
    s => s.request.destinationDisplacement.blockIds.push('old'),
    s => s.request.destinationDisplacement.commentIds = [],
    s => s.request.destination.after.blocks.fallback.fields.VALUE = {name: 'VALUE', value: 'changed'},
    s => {s.b.codeFiles.assign.old = 'b-page';},
    s => {s.b.frames._frames.f = {id: 'f', blocks: ['old']};},
    s => {s.b.blocks._blocks.outside = {...block('outside'), next: 'old'}; s.b.blocks._scripts.push('outside');},
    s => {s.request.destination.after.blocks.extra = block('extra'); s.request.destination.after.roots.push('extra'); s.request.destination.rootPages.after.extra = 'b-page';},
    s => {s.b.comments.free = new Comment('free', null); s.request.destination.before.comments.free = clone(s.b.comments.free);},
    s => {for (const old of [s.b.blocks._blocks.old, s.request.destination.before.blocks.old]) old.opcode = 'motion_movesteps';}
]) {
    const s = expressionSetup(); s.request.destinationDisplacement = inferDisplacement(s.request.destination, ['move']);
    corrupt(s); const before = clone([s.a, s.b]); assert.throws(() => prepare(s.request, s.host)); assert.deepEqual(clone([s.a, s.b]), before);
}
console.log('crossTargetMove: atomic union, exact inferred displacement, real expression planner, native joint replay and refusal guards passed');
