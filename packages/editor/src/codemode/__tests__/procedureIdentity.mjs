// Focused real compileSegment regressions; no VM, DOM, browser or generated files.
// node src/codemode/__tests__/procedureIdentity.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../../dsl/segments.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileSegment} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const block = (id, opcode, extra = {}) => ({id, opcode, parent: null, next: null, inputs: {}, fields: {},
    shadow: false, topLevel: false, ...extra});
const baseOf = (names = ['left', 'right'], types = names.map(() => 's'), extra = {}) => {
    const ids = names.map((_, i) => `arg-${i}`);
    const mutation = {tagName: 'mutation', children: [], proccode: `old ${types.map(t => `%${t}`).join(' ')}`,
        argumentids: JSON.stringify(ids), argumentnames: JSON.stringify(names),
        argumentdefaults: JSON.stringify(names.map(n => `default-${n}`)), warp: 'false',
        argumentoptions: JSON.stringify(names.map(n => [n, `${n}-other`])),
        colour: '#abcdef', category: 'old-category', description: 'old-description', isreporter: 'true', ...extra};
    const base = {def: block('def', 'procedures_definition', {topLevel: true, x: 30, y: 40,
        inputs: {custom_block: {name: 'custom_block', block: 'proto', shadow: 'proto'}}}),
    proto: block('proto', 'procedures_prototype', {parent: 'def', shadow: true, mutation})};
    ids.forEach((id, i) => {
        if (types[i] === 'c') return;
        const reporter = `shadow-${i}`;
        base.proto.inputs[id] = {name: id, block: reporter, shadow: reporter};
        base[reporter] = block(reporter, types[i] === 'b' ? 'argument_reporter_boolean' : 'argument_reporter_string_number',
            {parent: 'proto', shadow: true, fields: {VALUE: {name: 'VALUE', value: names[i]}}});
    });
    return base;
};
const compile = (base, signature, body = '') => {
    const before = JSON.stringify(base);
    let fresh = 0;
    const result = compileSegment(`define(${JSON.stringify(signature)}, () => {${body}});`,
        {base, topId: 'def', idFactory: () => `fresh-${++fresh}`});
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal(JSON.stringify(base), before, 'compile never mutates source blocks');
    assert.equal(result.rootId, 'def');
    assert.equal(result.blocks.def.inputs.custom_block.block, 'proto');
    const proto = result.blocks.proto;
    const ids = JSON.parse(proto.mutation.argumentids);
    const names = JSON.parse(proto.mutation.argumentnames);
    const types = [...proto.mutation.proccode.matchAll(/%([snbc])/g)].map(m => m[1]);
    ids.forEach((id, i) => {
        if (types[i] === 'c') {assert.equal(proto.inputs[id], undefined); return;}
        const input = proto.inputs[id];
        assert.equal(input.name, id); assert.equal(input.block, input.shadow);
        assert.equal(result.blocks[input.block].fields.VALUE.value, names[i]);
        assert.equal(result.blocks[input.block].parent, 'proto');
        if (base.proto.inputs[id]) assert.equal(input.block, base.proto.inputs[id].block, 'shadow follows logical ID');
    });
    assert.equal(proto.mutation.colour, '#abcdef'); assert.equal(proto.mutation.category, 'old-category');
    assert.equal(proto.mutation.description, 'old-description');
    if (!body) {
        assert.equal(proto.mutation.isreporter, 'true');
        assert.equal(proto.mutation.returntype, undefined, 'legacy reporter metadata not normalized away');
    }
    return {result, proto, ids};
};
let base = baseOf();
let compiled = compile(base, 'renamed %s[left] %s[right]');
assert.deepEqual(compiled.ids, ['arg-0', 'arg-1']);
assert.equal(compiled.proto.mutation.argumentdefaults, base.proto.mutation.argumentdefaults);
assert.equal(compiled.proto.mutation.argumentoptions, base.proto.mutation.argumentoptions);
compiled = compile(base, 'old %s[left] %s[right] %b[enabled]');
assert.deepEqual(compiled.ids.slice(0, 2), ['arg-0', 'arg-1']); assert.ok(compiled.ids[2].startsWith('fresh-'));
assert.deepEqual(JSON.parse(compiled.proto.mutation.argumentdefaults), ['default-left', 'default-right', 'false']);
assert.deepEqual(JSON.parse(compiled.proto.mutation.argumentoptions), [['left', 'left-other'], ['right', 'right-other'], null]);
compiled = compile(base, 'old %s[right]');
assert.deepEqual(compiled.ids, ['arg-1']); assert.equal(compiled.result.blocks['shadow-0'], undefined);
assert.deepEqual(JSON.parse(compiled.proto.mutation.argumentdefaults), ['default-right']);
compiled = compile(base, 'old %s[right] %s[left]');
assert.deepEqual(compiled.ids, ['arg-1', 'arg-0']);
assert.deepEqual(JSON.parse(compiled.proto.mutation.argumentdefaults), ['default-right', 'default-left']);
assert.deepEqual(JSON.parse(compiled.proto.mutation.argumentoptions), [['right', 'right-other'], ['left', 'left-other']]);
compiled = compile(base, 'old %s[renamed] %s[right]');
assert.deepEqual(compiled.ids, ['arg-0', 'arg-1']);
compiled = compile(base, 'old %s[first] %s[second]');
assert.ok(compiled.ids.every(id => id.startsWith('fresh-')), 'ambiguous multiple renames do not assume position');
compiled = compile(base, 'old %s[right] %s[renamed]');
assert.equal(compiled.ids[0], 'arg-1'); assert.ok(compiled.ids[1].startsWith('fresh-'), 'reorder plus rename cannot guess slot identity');
compiled = compile(base, 'old %b[left] %s[right]');
assert.ok(compiled.ids[0].startsWith('fresh-')); assert.equal(compiled.ids[1], 'arg-1');
base = baseOf(['value', 'enabled', 'branch'], ['n', 'b', 'c']);
compiled = compile(base, 'new %c[branch] %b[enabled] %n[value]');
assert.deepEqual(compiled.ids, ['arg-2', 'arg-1', 'arg-0']);
base = baseOf(['same', 'same']);
compiled = compile(base, 'old %s[same] %s[same]');
assert.deepEqual(compiled.ids, ['arg-0', 'arg-1'], 'unchanged duplicate-name signature retains positional identities');
compiled = compile(base, 'old %s[same] %s[other]');
assert.ok(compiled.ids.every(id => id.startsWith('fresh-')), 'edited duplicate names have no unique logical match');
// Real parameter references in the body keep their block identity and follow the renamed field.
base = baseOf(['left']);
base.def.next = 'say';
base.say = block('say', 'looks_say', {parent: 'def', inputs: {MESSAGE: {name: 'MESSAGE', block: 'body-param', shadow: null}}});
base['body-param'] = block('body-param', 'argument_reporter_string_number', {parent: 'say',
    fields: {VALUE: {name: 'VALUE', value: 'left'}}});
compiled = compile(base, 'renamed %s[newName]', 'looks.say(argument.reporter_string_number("newName"));');
assert.deepEqual(compiled.ids, ['arg-0'], JSON.stringify(compiled.proto.mutation));
assert.equal(compiled.result.blocks.say.inputs.MESSAGE.block, 'body-param');
assert.equal(compiled.result.blocks['body-param'].fields.VALUE.value, 'newName');
base = baseOf(['value', 'enabled'], ['s', 'b'], {argumentdefaults: undefined, argumentoptions: undefined});
compiled = compile(base, 'new %b[enabled] %s[value] %s[extra]');
assert.deepEqual(JSON.parse(compiled.proto.mutation.argumentdefaults), ['false', '', '']);
// Unanchored definitions retain the exported compiler's existing positional behavior.
base = baseOf();
const unanchored = compileSegment('define("old %s[right] %s[left]", () => {});',
    {procedureBlocks: base, idFactory: (() => {let i = 0; return () => `new-${++i}`;})()});
assert.equal(unanchored.ok, true, JSON.stringify(unanchored.diagnostics));
const proto = Object.values(unanchored.blocks).find(b => b.opcode === 'procedures_prototype');
assert.deepEqual(JSON.parse(proto.mutation.argumentids), ['arg-0', 'arg-1']);
console.log('procedure identity: real compileSegment label/append/drop/reorder/rename/type/legacy metadata and unanchored isolation passed');
