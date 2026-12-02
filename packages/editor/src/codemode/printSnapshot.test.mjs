import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles} = await build({
    entryPoints: [fileURLToPath(new URL('./printSnapshot.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
});
const context = {module: {exports: {}}};
vm.runInNewContext(outputFiles[0].text, context);
const {printSourceSignature} = context.module.exports;
const oldSignature = source => JSON.stringify({...source, context: {
    stage: source.context?.stage?.map(({value, ...variable}) => variable),
    sprite: source.context?.sprite?.map(({value, ...variable}) => variable)
}});
const block = (id, opcode = 'motion_movesteps') => ({id, opcode, next: null, parent: null,
    inputs: {}, fields: {STEPS: {value: '10'}}, mutation: {proccode: 'test'}, shadow: false, topLevel: true});
const fixture = () => {
    const local = block('local');
    return {blocks: {local, unreachable: block('unreachable')},
        comments: {note: {id: 'note', text: 'comment', blockId: null}},
        frames: {frame: {id: 'frame', title: 'frame', x: 1}},
        schema: {motion_movesteps: {inputs: ['STEPS']}},
        context: {stage: [{id: 'v', name: 'score', type: '', value: 5}],
            sprite: [{id: 'l', name: 'items', type: 'list', value: [1, 2]}]},
        compile: {procedureBlocks: {local, otherpage: block('otherpage'), external: block('external')},
            variables: {self: {items: {id: 'l', type: 'list'}}}, broadcasts: {message: 'b'},
            dynamicOptions: {menu: ['a']}, sceneMenus: {scene: ['one']}}};
};
// Decode for an independent equality check against the previous JSON guard.
const restoredSignature = signature => {
    const {source} = JSON.parse(signature);
    const table = source.compile?.procedureBlocks;
    if (table?.tags) {
        const decoded = Object.create(null);
        for (const [id, tag] of Object.entries(table.tags)) {
            assert.ok(tag === 0 || tag === 1);
            decoded[id] = tag === 0 ? source.blocks[id] : table.values[id];
        }
        source.compile.procedureBlocks = decoded;
    }
    return JSON.stringify(source);
};

test('same-ID aliases serialize content once; external and otherpage values stay complete', () => {
    const source = fixture();
    const encoded = JSON.parse(printSourceSignature(source));
    const table = encoded.source.compile.procedureBlocks;
    assert.deepEqual(table.tags, {local: 0, otherpage: 1, external: 1});
    assert.equal(Object.hasOwn(table, 'references'), false);
    assert.deepEqual(Object.keys(table.values), ['otherpage', 'external']);
    assert.equal(restoredSignature(printSourceSignature(source)), oldSignature(source));
    assert.deepEqual(encoded.source.blocks, source.blocks);
});

for (const [name, mutate] of [
    ['local field', s => {s.blocks.local.fields.STEPS.value = '11';}],
    ['local mutation', s => {s.blocks.local.mutation.proccode = 'changed';}],
    ['unreachable full graph', s => {s.blocks.unreachable.next = 'local';}],
    ['external procedure', s => {s.compile.procedureBlocks.external.mutation.proccode = 'external changed';}],
    ['otherpage procedure', s => {s.compile.procedureBlocks.otherpage.opcode = 'changed';}],
    ['context name', s => {s.context.stage[0].name = 'renamed';}],
    ['context ID', s => {s.context.sprite[0].id = 'new';}],
    ['context type', s => {s.context.stage[0].type = 'list';}],
    ['schema', s => {s.schema.motion_movesteps.inputs.push('OTHER');}],
    ['scene menus', s => {s.compile.sceneMenus.scene.push('two');}],
    ['compile binding', s => {s.compile.variables.self.items.id = 'new';}],
    ['broadcast', s => {s.compile.broadcasts.message = 'other';}],
    ['dynamic menu', s => {s.compile.dynamicOptions.menu.push('b');}],
    ['comment', s => {s.comments.note.text = 'changed';}],
    ['frame', s => {s.frames.frame.title = 'changed';}]
]) test(`${name} in-place mutations invalidate on the next call`, () => {
    const source = fixture();
    const before = printSourceSignature(source);
    mutate(source);
    assert.notEqual(printSourceSignature(source), before);
    assert.equal(restoredSignature(printSourceSignature(source)), oldSignature(source));
});

test('context values and non-stage/sprite context fields omit exactly as before', () => {
    const source = fixture();
    const before = printSourceSignature(source);
    source.context.stage[0].value = {huge: [NaN, undefined, 3]};
    source.context.sprite[0].value.push(99);
    source.context.extra = 'ignored';
    assert.equal(printSourceSignature(source), before);
    assert.equal(restoredSignature(before), oldSignature(source));
    source.blocks.local.fields.STEPS.value = 'a real block value';
    assert.notEqual(printSourceSignature(source), before);
});

test('shared same-ID aliases, copied records and cross-ID sharing are distinct and live', async () => {
    const source = fixture();
    source.blocks.second = block('second');
    source.compile.procedureBlocks.second = source.blocks.second;
    const before = printSourceSignature(source);
    const copy = structuredClone(source.blocks.local);
    source.compile.procedureBlocks.local = copy;
    assert.notEqual(printSourceSignature(source), before);
    assert.equal(JSON.parse(printSourceSignature(source)).source.compile.procedureBlocks.tags.local, 1);
    await Promise.resolve();
    copy.fields.STEPS.value = 'copied mutation';
    assert.notEqual(restoredSignature(printSourceSignature(source)), restoredSignature(before));
    source.compile.procedureBlocks.cross = source.blocks.second;
    const shared = printSourceSignature(source);
    source.blocks.second.fields.STEPS.value = 'shared mutation';
    assert.notEqual(printSourceSignature(source), shared);
    assert.equal(restoredSignature(printSourceSignature(source)), oldSignature(source));
});

test('reference-shaped genuine records and hostile property IDs cannot collide', () => {
    const source = fixture();
    source.blocks.local = {tags: {local: 'reference'}, references: {local: 'local'}, values: {}};
    source.compile.procedureBlocks.local = source.blocks.local;
    const alias = printSourceSignature(source);
    source.compile.procedureBlocks.local = structuredClone(source.blocks.local);
    assert.notEqual(printSourceSignature(source), alias);
    Object.defineProperty(source.blocks, '__proto__', {value: block('__proto__'), enumerable: true});
    Object.defineProperty(source.compile.procedureBlocks, '__proto__', {value: source.blocks.__proto__, enumerable: true});
    assert.equal(restoredSignature(printSourceSignature(source)), oldSignature(source));
});

test('ordinary JSON omission/null semantics and absent optional tables are retained', () => {
    for (const source of [{blocks: {}}, {blocks: {}, compile: {}}, {blocks: {}, context: {stage: []}}, fixture()]) {
        source.misc = {omitted: undefined, ignored: () => {}, numbers: [NaN, Infinity, undefined], nil: null};
        if (source.compile?.procedureBlocks) source.compile.procedureBlocks.omitted = undefined;
        assert.equal(restoredSignature(printSourceSignature(source)), oldSignature(source));
    }
    const source = fixture();
    source.blocks.local.circular = source.blocks.local;
    assert.throws(() => printSourceSignature(source), /circular/i);
    assert.throws(() => oldSignature(source), /circular/i);
});

test('bounded 6185-record graph reduces duplicate JSON, without promising a timing budget', () => {
    const blocks = Object.fromEntries(Array.from({length: 6185}, (_, i) => [`b${i}`, block(`b${i}`)]));
    const source = {blocks, compile: {procedureBlocks: {...blocks, external: block('external')}}};
    const old = oldSignature(source);
    const next = printSourceSignature(source);
    assert.equal(restoredSignature(next), old);
    assert.ok(next.length < old.length * 0.7, `${next.length} vs ${old.length}`);
});

// Previous string-tag envelope is an independent oracle for observable reads.
const previousEnvelopeSignature = source => {
    const procedures = source.compile?.procedureBlocks;
    const references = Object.create(null);
    const values = Object.create(null);
    const tags = Object.create(null);
    if (procedures) {
        for (const [id, value] of Object.entries(procedures)) {
            if (value === undefined || typeof value === 'function' || typeof value === 'symbol') continue;
            if (Object.prototype.hasOwnProperty.call(source.blocks, id) && value === source.blocks[id]) {
                tags[id] = 'reference';
                references[id] = id;
            } else {
                tags[id] = 'value';
                values[id] = value;
            }
        }
    }
    return JSON.stringify({source: {...source,
        ...(procedures ? {compile: {...source.compile, procedureBlocks: {tags, references, values}}} : {}),
        context: {
            stage: source.context?.stage?.map(({value, ...variable}) => variable),
            sprite: source.context?.sprite?.map(({value, ...variable}) => variable)
        }
    }});
};

test('procedure getters are acquired eagerly before any same-ID block reads', () => {
    const run = signature => {
        const trace = [];
        const first = block('first');
        const second = block('second');
        const blocks = {};
        const procedures = {};
        for (const [id, value] of [['first', first], ['second', second]]) {
            Object.defineProperty(blocks, id, {enumerable: true, get() {trace.push(`block:${id}`); return value;}});
            Object.defineProperty(procedures, id, {enumerable: true, get() {
                trace.push(`procedure:${id}`);
                if (id === 'second') first.fields.STEPS.value = 'eager';
                return value;
            }});
        }
        const encoded = signature({blocks, compile: {procedureBlocks: procedures}});
        return {trace, encoded};
    };
    const current = run(printSourceSignature);
    assert.deepEqual(current.trace, ['procedure:first', 'procedure:second',
        'block:first', 'block:second', 'block:first', 'block:second']);
    assert.deepEqual(current.trace, run(previousEnvelopeSignature).trace);
    assert.equal(JSON.parse(current.encoded).source.blocks.first.fields.STEPS.value, 'eager');
});

test('proxy ownKeys, descriptors and gets match the previous eager envelope exactly', () => {
    const run = signature => {
        const trace = [];
        const wrap = (label, object) => new Proxy(object, {
            ownKeys(target) {trace.push(`${label}:ownKeys`); return Reflect.ownKeys(target);},
            getOwnPropertyDescriptor(target, key) {
                trace.push(`${label}:descriptor:${String(key)}`);
                return Reflect.getOwnPropertyDescriptor(target, key);
            },
            get(target, key, receiver) {
                trace.push(`${label}:get:${String(key)}`);
                return Reflect.get(target, key, receiver);
            }
        });
        const local = block('local');
        const inherited = block('inherited');
        const blocks = wrap('blocks', Object.assign(Object.create({inherited}), {local}));
        const procedures = wrap('procedures', {local, inherited, copy: {...local},
            omitted: undefined, fn() {}, symbol: Symbol('skip')});
        signature(wrap('source', {blocks, compile: wrap('compile', {procedureBlocks: procedures})}));
        return trace;
    };
    assert.deepEqual(run(printSourceSignature), run(previousEnvelopeSignature));
});

test('original property keys reach toJSON for aliases and original values, including omission', () => {
    const run = signature => {
        const trace = [];
        const make = (label, omit = false) => ({toJSON(key) {
            trace.push([label, key]);
            return omit ? undefined : {label, key};
        }});
        const local = make('local');
        const source = {blocks: {local}, compile: {procedureBlocks: {
            local, external: make('external'), omitted: make('omitted', true), '2': make('numeric')
        }}};
        return {trace, signature: signature(source)};
    };
    const current = run(printSourceSignature);
    assert.deepEqual(current.trace, [['local', 'local'], ['numeric', '2'],
        ['external', 'external'], ['omitted', 'omitted']]);
    assert.deepEqual(current.trace, run(previousEnvelopeSignature).trace);
    assert.equal(restoredSignature(current.signature), run(oldSignature).signature);
    const table = JSON.parse(current.signature).source.compile.procedureBlocks;
    assert.equal(table.tags.omitted, 1);
    assert.equal(Object.hasOwn(table.values, 'omitted'), false);
});

test('numeric enumeration, hostile keys and all skipped value types retain object semantics', () => {
    const blocks = Object.create({inherited: block('inherited')});
    const procedures = Object.create(null);
    for (const id of ['10', '2', '__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
        Object.defineProperty(blocks, id, {enumerable: true, value: block(id)});
        procedures[id] = blocks[id];
    }
    procedures.inherited = blocks.inherited;
    procedures.undefined = undefined;
    procedures.function = () => {};
    procedures.symbol = Symbol('ignored');
    procedures.nil = null;
    const source = {blocks, compile: {procedureBlocks: procedures}};
    const signature = printSourceSignature(source);
    const table = JSON.parse(signature).source.compile.procedureBlocks;
    assert.deepEqual(Object.keys(table.tags), ['2', '10', '__proto__', 'constructor',
        'toString', 'hasOwnProperty', 'inherited', 'nil']);
    assert.equal(table.tags.inherited, 1);
    assert.equal(table.tags.nil, 1);
    assert.equal(table.values.nil, null);
    assert.equal(restoredSignature(signature), oldSignature(source));
});

test('numeric tags, envelopes and literal zero or one original values cannot collide', () => {
    const source = {blocks: {}, compile: {procedureBlocks: Object.create(null)}};
    for (const [id, value] of Object.entries({zero: 0, one: 1, array: [0, 1],
        envelope: {tags: {envelope: 0}, values: {}}, reference: {tag: 0, id: 'reference'}})) {
        source.compile.procedureBlocks[id] = value;
    }
    const signature = printSourceSignature(source);
    const table = JSON.parse(signature).source.compile.procedureBlocks;
    assert.ok(Object.values(table.tags).every(tag => tag === 1));
    assert.equal(restoredSignature(signature), oldSignature(source));
    source.blocks.envelope = source.compile.procedureBlocks.envelope;
    const alias = printSourceSignature(source);
    assert.notEqual(alias, signature);
    assert.equal(JSON.parse(alias).source.compile.procedureBlocks.tags.envelope, 0);
    assert.equal(restoredSignature(alias), oldSignature(source));
});

test('acquisition uses the same helper both sides of await and keeps existing abort/pool guards', () => {
    const source = readFileSync(new URL('./pageDoc.ts', import.meta.url), 'utf8');
    const acquisition = source.slice(source.indexOf('export const acquireDocAsync'), source.indexOf('export const acquireDoc ='));
    assert.match(acquisition, /const signature = printSourceSignature\(source\);/);
    assert.match(acquisition, /await printLargePage[^]*printSourceSignature\(latest\) !== signature/);
    assert.match(acquisition, /signal\?\.aborted[^]*docs\.has\(key\)[^]*sourceOf\(targetId, pageId\)/);
    assert.doesNotMatch(acquisition, /snapshotOf/);
});
