// node src/dsl/__tests__/stableCanonical.mjs [approved-project.sb3]
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {readFileSync} from 'node:fs';
import {inflateRawSync} from 'node:zlib';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
const root = fileURLToPath(new URL('../../..', import.meta.url));
const legacy = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item) ?? 'null';
const source = readFileSync(new URL('../segmentPrint.ts', import.meta.url), 'utf8');
const load = async contents => {
    const result = await build({absWorkingDir: root, stdin: {contents, resolveDir: fileURLToPath(new URL('../', import.meta.url)), loader: 'ts'},
        bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
    return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
};
const api = await load(source);
const old = await load(source.replace(/export const stable = [\s\S]*?(?=\/\*\* 字符串)/,
    `export const stable = ${legacy.toString()};\n\n`));
const outcome = (serialize, factory) => {
    const events = [];
    try {return {text: serialize(factory(events)), events};}
    catch (error) {return {error: error.constructor.name, message: error.message, events};}
};
const cases = [
    () => undefined, () => null, () => true, () => -0, () => NaN, () => Infinity,
    () => 'escaped\n\t"\\\ud800', () => Symbol('root'), () => function () {}, () => 1n,
    () => ({z: undefined, a: 1, f() {}, s: Symbol('s'), n: NaN}),
    () => [null, undefined, , function () {}, Symbol('s'), NaN, Infinity],
    () => JSON.parse('{"__proto__":{"z":1,"a":2},"constructor":4,"10":10,"2":2,"01":1,"4294967295":9,"0":0,"a":3}'),
    () => Object.assign(Object.create({inherited: 1}), {z: 2, a: 3}),
    () => Object.assign(Object.create(null), {z: 1, a: 2}),
    () => Object.defineProperty({z: 1}, 'hidden', {value: 2}),
    () => Object.assign({a: 1}, {[Symbol('hidden')]: 2}),
    () => new Date('2020-01-01T00:00:00Z'), () => new Number(3), () => new String('ab'),
    () => new Map([['a', 1]]), () => new Set([1]), () => /abc/,
    events => ({z: {toJSON(key) {events.push(`toJSON:${key}`); return {z: 2, a: 1};}}, a: 3}),
    events => ({toJSON(key) {events.push(`root:${key}`); return undefined;}}),
    events => {
        const value = {};
        for (const key of ['z', '10', '2', 'a']) Object.defineProperty(value, key, {enumerable: true,
            get() {events.push(`get:${key}`); return {toJSON(k) {events.push(`json:${k}`); return key;}};}});
        return value;
    },
    events => ({get a() {events.push('a'); throw new Error('getter failure');}, get z() {events.push('z'); return 1;}}),
    events => {const value = {z: 3}; Object.defineProperty(value, 'a', {enumerable: true,
        get() {events.push('a'); delete value.z; value.b = 2; return 1;}}); return value;},
    events => {const value = [1, 2]; Object.defineProperty(value, '0', {get() {events.push('array:0'); return 4;}}); return value;},
    events => new Proxy({z: 2, a: 1}, {
        ownKeys(target) {events.push('ownKeys'); return Reflect.ownKeys(target);},
        getOwnPropertyDescriptor(target, key) {events.push(`descriptor:${String(key)}`); return Reflect.getOwnPropertyDescriptor(target, key);},
        get(target, key, receiver) {events.push(`get:${String(key)}`); return Reflect.get(target, key, receiver);},
        getPrototypeOf(target) {events.push('prototype'); return Reflect.getPrototypeOf(target);}
    }),
    () => {const value = []; value.push(value); return value;},
    () => {const value = {}; value.self = value; return value;},
    () => {const child = {b: 2, a: 1}; return {z: child, a: child};},
    events => Object.assign(Object.create({toJSON(key) {events.push(`inherited:${key}`); return {b: 2, a: 1};}}), {z: 3}),
    events => {const value = [1, 2]; value.toJSON = key => {events.push(`array-json:${key}`); return {z: 3, a: 1};}; return value;},
    events => Object.defineProperty({z: 2}, 'toJSON', {get() {events.push('toJSON-get'); return undefined;}}),
    events => {const value = new Proxy({}, {get(target, key) {events.push(`get:${String(key)}`); return undefined;},
        ownKeys() {events.push('ownKeys'); throw new Error('ownKeys failure');}}); return value;},
    () => {const {proxy, revoke} = Proxy.revocable({}, {}); revoke(); return proxy;}
];
for (const [index, factory] of cases.entries()) {
    const expected = outcome(legacy, factory);
    assert.deepEqual(outcome(api.stable, factory), expected, `stable case ${index}`);
}
console.log(`stableCanonical: ${cases.length} semantic/side-effect/error parity cases passed`);
if (process.argv[2]) {
    // Read central directory directly: no browser, VM deserializer, or zip dependency.
    const zip = readFileSync(process.argv[2]);
    let end = zip.length - 22;
    while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
    assert.ok(end >= 0, 'zip end directory');
    let cursor = zip.readUInt32LE(end + 16), project;
    for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
        assert.equal(zip.readUInt32LE(cursor), 0x02014b50);
        const method = zip.readUInt16LE(cursor + 10), size = zip.readUInt32LE(cursor + 20);
        const nameLength = zip.readUInt16LE(cursor + 28), extraLength = zip.readUInt16LE(cursor + 30), commentLength = zip.readUInt16LE(cursor + 32);
        const name = zip.toString('utf8', cursor + 46, cursor + 46 + nameLength);
        if (name === 'project.json') {
            const local = zip.readUInt32LE(cursor + 42);
            const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
            const data = zip.subarray(start, start + size);
            assert.ok(method === 0 || method === 8);
            project = JSON.parse((method === 8 ? inflateRawSync(data) : data).toString('utf8'));
        }
        cursor += 46 + nameLength + extraLength + commentLength;
    }
    assert.ok(project, 'project.json');
    console.log(project.targets.map(target => ({name: target.name, blocks: Object.keys(target.blocks).length,
        roots: Object.values(target.blocks).filter(block => block && block.topLevel).length})));
    const target = project.targets.find(target => target.name === 'DATA');
    assert.ok(target, 'DATA target');
    // Native JSON + direct expansion of sb3 primitive tuples (no VM or browser).
    const blocks = {};
    let primitiveId = 0;
    const primitive = (input, parent, shadow, savedId) => {
        if (!Array.isArray(input)) return input;
        const [type, value, variableId] = input;
        const names = {4: ['math_number', 'NUM'], 5: ['math_positive_number', 'NUM'], 6: ['math_whole_number', 'NUM'],
            7: ['math_integer', 'NUM'], 8: ['math_angle', 'NUM'], 9: ['colour_picker', 'COLOUR'], 10: ['text', 'TEXT'],
            11: ['event_broadcast_menu', 'BROADCAST_OPTION', 'broadcast_msg'], 12: ['data_variable', 'VARIABLE', ''],
            13: ['data_listcontents', 'LIST', 'list']};
        assert.ok(names[type], `primitive type ${type}`);
        const [opcode, name, variableType] = names[type];
        const id = (type >= 12 && input.length === 4 ? input[3] : type >= 12 && input.length === 6 ? input[5] : savedId) || `canonical-primitive-${++primitiveId}`;
        const field = {name, value};
        if (type >= 11) Object.assign(field, {id: variableId, variableType});
        const block = {id, next: null, parent, shadow, inputs: Object.create(null), opcode, fields: {[name]: field}};
        if (type < 12) block.topLevel = false;
        if (type >= 12 && input.length >= 5) Object.assign(block, {topLevel: true, x: input[3], y: input[4]});
        blocks[id] = block;
        return id;
    };
    for (const [id, block] of Object.entries(target.blocks)) {
        if (Array.isArray(block)) {primitive(block, null, false, id); continue;}
        const inputs = {};
        for (const [name, input] of Object.entries(block.inputs ?? {})) {
            const main = primitive(input[1], id, input[0] === 1);
            inputs[name] = {name, block: main, shadow: input[0] === 1 ? main : input[0] === 2 ? null : primitive(input[2], id, true)};
        }
        const fields = {};
        for (const [name, field] of Object.entries(block.fields ?? {})) fields[name] = {name, value: field[0],
            ...(field.length > 1 ? {id: field[1]} : {}),
            ...({BROADCAST_OPTION: 'broadcast_msg', VARIABLE: '', LIST: 'list'}[name] !== undefined ?
                {variableType: {BROADCAST_OPTION: 'broadcast_msg', VARIABLE: '', LIST: 'list'}[name]} : {})};
        blocks[id] = {...block, id, inputs, fields};
    }
    assert.equal(Object.keys(blocks).length, 6185, 'approved DATA full primitive-expanded corpus');
    const roots = Object.values(blocks).filter(block => block.topLevel).map(block => block.id);
    const comments = target.comments ?? {};
    for (const id of roots) for (const positions of [false, true]) {
        assert.equal(api.hashSegment(blocks, id, comments, {positions}), old.hashSegment(blocks, id, comments, {positions}));
    }
    const run = module => {let result = ''; for (const id of roots) result += module.hashSegment(blocks, id, comments); return result;};
    for (let i = 0; i < 10; i++) {run(old); run(api);}
    const times = {legacy: [], current: []};
    for (let i = 0; i < 35; i++) for (const name of i % 2 ? ['legacy', 'current'] : ['current', 'legacy']) {
        const start = performance.now(); run({legacy: old, current: api}[name]); times[name].push(performance.now() - start);
    }
    console.log(JSON.stringify({node: process.version, blocks: Object.keys(blocks).length, roots: roots.length,
        hashParity: 'all roots, positions false/true', timing: Object.fromEntries(Object.entries(times).map(([name, values]) => {
            values.sort((a, b) => a - b); return [name, {medianMs: values[17], minMs: values[0], p90Ms: values[31]}];
        }))}, null, 2));
}
// Each timed sweep performs fresh traversal, serialization, and hashing; no cross-operation caches.
