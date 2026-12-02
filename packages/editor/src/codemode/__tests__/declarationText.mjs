import assert from 'node:assert/strict';
import {build} from 'esbuild';

const {outputFiles} = await build({stdin: {contents: `
    export {declarationText, DeclarationTextError} from './src/codemode/declarationText';
    export {compileDsl} from './src/dsl/compiler';
    export {printPage, compileSegment, CODE_MODE_PRINT} from './src/dsl/segments';
    export {default as coreSchema} from './src/dsl/core-schema.json';
`, resolveDir: process.cwd()}, bundle: true, platform: 'node', format: 'esm', write: false});
const {declarationText, DeclarationTextError, compileDsl, printPage, compileSegment, CODE_MODE_PRINT, coreSchema} =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
let sequence = 0;
const schema = {...coreSchema, fixture_store: {...coreSchema.data_setvariableto, category: 'fixture',
    text: {en: 'store ? as ?'}, inputs: {...coreSchema.data_setvariableto.inputs}}};
const first = compileDsl(`
const a = stage.variable("重复", -0);
const b = sprite.variable("重复", "中文\\n\\\"\\\\");
const c = sprite.variable("☁ 云变量", 123);
const d = sprite.list("重复", ["中文", 7, "\\\"", "\\\\", null]);
const e = broadcast("重复");
when.flagclicked(() => {
    a = b;
    b = c;
    d.push(a);
    event.broadcast(e);
    fixture.store(b, a);
});`, {schema, idFactory: () => `id${++sequence}`});
assert.deepEqual(first.diagnostics, []);
const stage = first.createdVariables.filter(v => v.scope === 'stage');
const sprite = first.createdVariables.filter(v => v.scope === 'sprite');
const bindings = list => {
    const result = Object.create(null);
    for (const v of list) {
        const entry = {id: v.id, type: v.type === 'list' ? 'list' : 'variable'};
        result[v.name] = result[v.name] ? [result[v.name], entry].flat() : entry;
    }
    return result;
};
const source = {schema, blocks: first.blocks, comments: first.comments, frames: first.frames,
    context: {stage: [...stage, ...Object.entries(first.createdBroadcasts).map(([name, id]) =>
        ({id, name, type: 'broadcast_msg', value: name}))], sprite},
    compile: {variables: {stage: bindings(stage), self: bindings(sprite)}, broadcasts: first.createdBroadcasts}};
const view = printPage(source, {...CODE_MODE_PRINT, foldLists: {maxItems: 1, maxBytes: 1}});
assert.match(view.text, /items \*\//);
assert.equal(view.declarations.length, 5);
// The old declarationsFor implementation really does print NOTHING, despite full context.
const empty = printPage({...source, blocks: {}, comments: {}, frames: {}}, CODE_MODE_PRINT);
assert.equal(empty.text, '');
assert.deepEqual(empty.declarations, []);
assert.deepEqual(empty.identifiers, {});
assert.equal(declarationText(source, null), '');
assert.equal(declarationText(source, empty), '');
const full = declarationText(source, view);
assert.equal(full, printPage(source, CODE_MODE_PRINT).declarations.map(d => d.text).join('\n'));
assert.match(full, /stage\.variable\("重复", -0\)/);
assert.match(full, /sprite\.variable\("☁ 云变量", 123\)/);
assert.doesNotMatch(full, /items \*\//);
assert.deepEqual(view.declarations.map(d => d.identifier), full.split('\n').map(line => /^const (\S+)/.exec(line)[1]));
for (const segment of view.segments.filter(s => s.kind === 'script')) {
    const text = view.text.slice(segment.start, segment.end);
    const bad = compileSegment(text, {base: source.blocks, topId: segment.topId, schema, ...source.compile});
    assert.equal(bad.ok, false, 'missing original declaration aliases must reproduce a compilation failure');
    const result = compileSegment(text, {base: source.blocks, topId: segment.topId, schema,
        declarations: full, ...source.compile});
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.deepEqual(result.createdVariables, []);
    assert.deepEqual(result.createdBroadcasts, {});
    const refs = blocks => Object.values(blocks).flatMap(b => Object.values(b.fields ?? {}).filter(f => f.id).map(f => f.id)).sort();
    assert.deepEqual(refs(result.blocks), refs(source.blocks), 'actual scalar/list/broadcast/extension slots preserve original IDs');
}
// Fresh live initial values, not the view placeholders or a declaration-signature cache.
const list = sprite.find(v => v.type === 'list');
list.value = ['live', ...Array.from({length: 400}, (_, i) => i)];
assert.ok(declarationText(source, view).includes(JSON.stringify(list.value)));
const count = view.declarations.length;
source.context.sprite.push({id: 'unused', name: '未使用', type: 'list', get value() {throw new Error('unused list was traversed');}});
assert.equal(declarationText(source, view).split('\n').length, count);
// Alias-only incremental rows are still actual known identities, not guessed unused variables.
const incremental = {...view, declarations: view.declarations.filter(d => d.id !== list.id)};
assert.match(declarationText(source, incremental), /sprite\.list/);
const aliasMap = Object.fromEntries(Object.entries(view.identifiers).map(([id, name]) => [id, `actual_${name}`]));
const aliased = {...view, identifiers: aliasMap, declarations: view.declarations.map(d => ({...d, identifier: aliasMap[d.id]}))};
assert.ok(declarationText(source, aliased).startsWith(`const ${aliasMap[view.declarations[0].id]} = `));
const removed = {...source, context: {stage: source.context.stage, sprite: source.context.sprite.filter(v => v.id !== list.id)}};
assert.throws(() => declarationText(removed, view), DeclarationTextError);
const invalid = {...view, identifiers: {...view.identifiers, [list.id]: 'x; throw 0;'}};
assert.throws(() => declarationText(source, invalid), DeclarationTextError);
const collision = {...source, context: {stage: [...source.context.stage, {...source.context.stage[0]}], sprite}};
assert.throws(() => declarationText(collision, view), DeclarationTextError);
// Prototype-looking IDs and names are data, never properties on an ordinary lookup dictionary.
const proto = printPage({...source, blocks: {}, context: {}}, CODE_MODE_PRINT);
proto.identifiers = Object.fromEntries([['__proto__', 'safeAlias']]);
proto.declarations = [{id: '__proto__', identifier: 'safeAlias', text: 'ignored'}];
assert.equal(declarationText({blocks: {}, context: {sprite: [{id: '__proto__', name: '__proto__', type: '', value: 8}]}}, proto),
    'const safeAlias = sprite.variable("__proto__", 8);');
console.log('declarationText: real empty printer regression, full live declarations, aliases, compileSegment IDs, folded lists, extension slots and failclosed safety passed');
