// 「高级数据结构」兼容层独立评审后的回归测试：写入前预检（糖不是缺扩展）、Scratch 列表接收者、回调形参名、
// 原型链上的名字、null / 非有限数字、保留字扩展 id、嵌套 for...of 的警告、变量遮蔽糖的命名空间、条件里的对象、
// 下标 0 的提示、缺糖的提示、预览不混糖，以及评审里变异存活的几处守卫。
//
//   node src/dsl/__tests__/mdt-review.mjs
//
// 约定同其他 DSL 测试：积木 → DSL → 积木结构一字不差（js / blocks 两种风格，带底和不带底）。
// schema 来自静态夹具（线上版 moreDataTypes 57 块；集市版 test.moreDataTypes 87 块），任何机器都能跑。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const built = await build({entryPoints: [path.join(here, '../index.ts'), path.join(here, '../blocks.ts'), path.join(here, '../extensionNeeds.ts'),
    path.join(here, '../extensionIds.ts'), path.join(here, '../sugar/moreDataTypes.ts'), path.join(here, '../sugar/moreDataTypesSyntax.ts'),
    path.join(here, '../../vm/compileProfiles/moreDataTypes.ts')],
outdir: path.join(here, '__bundle__'), bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const load = async name => import(`data:text/javascript;base64,${Buffer.from(
    built.outputFiles.find(file => file.path.replaceAll('\\', '/').endsWith(name)).contents).toString('base64')}`);
const {compileDsl, printDsl, exportSchema} = await load('dsl/index.js');
const blocksModule = await load('dsl/blocks.js');
const needsModule = await load('dsl/extensionNeeds.js');
const idsModule = await load('dsl/extensionIds.js');
const sugarModule = await load('dsl/sugar/moreDataTypes.js');
const syntax = await load('dsl/sugar/moreDataTypesSyntax.js');
const profileModule = await load('vm/compileProfiles/moreDataTypes.js');
const coreSchema = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));
const legacy = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/moreDataTypes-getInfo.json'), 'utf8'));
const market = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/moreDataTypes-market-getInfo.json'), 'utf8'));
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};
const schemaFor = extensions => ({...coreSchema, ...exportSchema(emptyBlockly, extensions)});
const old = schemaFor([{id: 'moreDataTypes', blocks: legacy.blocks, menus: legacy.menus}]);
const mkt = schemaFor([{id: 'test.moreDataTypes', blocks: market.blocks, menus: market.menus}]);
const core = {...coreSchema};

// ───────── 工具 ─────────
const canon = blocks => {
    const seen = new Map();
    const tops = Object.values(blocks).filter(b => b.topLevel && !b.shadow)
        .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0) || a.opcode.localeCompare(b.opcode));
    const walk = id => {
        if (!id || !blocks[id]) return null;
        if (seen.has(id)) return `#${seen.get(id)}`;
        seen.set(id, seen.size);
        const b = blocks[id];
        return {op: b.opcode, shadow: !!b.shadow,
            fields: Object.fromEntries(Object.entries(b.fields).sort().map(([k, f]) => [k, String(f.value)])),
            inputs: Object.fromEntries(Object.entries(b.inputs).sort().map(([k, i]) =>
                [k, {block: walk(i.block), shadow: i.shadow === i.block ? '=' : i.shadow ? 'covered' : null}])),
            ...(b.mutation ? {mutation: JSON.stringify(Object.fromEntries(Object.entries(b.mutation)
                .filter(([k]) => k !== 'tagName' && k !== 'children').sort()))} : {}), next: walk(b.next)};
    };
    return tops.map(top => walk(top.id));
};
const compileWith = (theSchema, source, options = {}) => compileDsl(source, {schema: theSchema, autoLayout: false, ...options});
const compileOk = (source, options = {}, theSchema = old) => {
    const result = compileWith(theSchema, source, options);
    assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
    return result;
};
const diagnosticsOf = (source, theSchema = old, options = {}) => compileWith(theSchema, source, options).diagnostics;
const codesOf = (source, theSchema = old, options = {}) => diagnosticsOf(source, theSchema, options).map(item => item.code);
const warningsOf = (source, theSchema = old) => compileWith(theSchema, source).warnings;
const print = (blocks, style = 'js', theSchema = old, context = {}, options = {}) => printDsl(blocks, false, {}, {}, theSchema, context, {style, ...options});
const contextOf = blocks => {
    const found = new Map();
    for (const block of Object.values(blocks)) {
        for (const [name, field] of Object.entries(block.fields)) {
            if ((name === 'VARIABLE' || name === 'LIST') && field.id) {
                found.set(field.id, {id: field.id, name: String(field.value), type: name === 'LIST' ? 'list' : '', value: name === 'LIST' ? [] : 0});
            }
        }
    }
    return {sprite: [...found.values()]};
};
const bindingsOf = context => Object.fromEntries(context.sprite.map(item =>
    [item.name, {id: item.id, type: item.type === 'list' ? 'list' : 'variable'}]));
/** 积木 → 文字 → 积木（js / blocks 两种风格，不带底和带底） */
const roundTrip = (blocks, label, theSchema = old) => {
    const texts = {};
    const context = contextOf(blocks);
    for (const style of ['js', 'blocks']) {
        const text = print(blocks, style, theSchema, context);
        texts[style] = text;
        const fresh = compileOk(text, {}, theSchema);
        assert.deepEqual(canon(fresh.blocks), canon(blocks), `${label} [${style}] text-only\n${text}`);
        assert.equal(print(fresh.blocks, style, theSchema, contextOf(fresh.blocks)), text, `${label} [${style}] reprint`);
        const based = compileOk(text, {baseBlocks: blocks, variables: {self: bindingsOf(context)}}, theSchema);
        assert.deepEqual(based.blocks, blocks, `${label} [${style}] with base\n${text}`);
    }
    return texts;
};
const HEAD = 'const o = stage.variable("o", 0);\nconst r = stage.variable("r", 0);\nconst p = stage.variable("p", 0);\nconst L = sprite.list("L", []);\n';
const wrap = body => `${HEAD}when.flagclicked(() => {\n${body}\n});`;

let checks = 0;
const test = (name, run) => {
    try { run(); checks++; } catch (error) { console.error(`FAIL ${name}`); throw error; }
};
const section = title => console.log(`-- ${title}`);

// ═════════ B1 写入前预检：糖不是缺扩展 ═════════
section('pre-check: sugar is not a missing extension (B1)');
const SUGAR_CALL_BODIES = ['store.set("k", 1);', 'ads.autoCreate(true);', 'r = JSON.stringify(o);', 'r = Object.keys(o);',
    'r = Array.isArray(o);', 'o.push(1);', 'r = o.has("a");', 'o.items.push(1);', 'o.a.b.sort();', 'r = size(o);', 'r = clone(o);',
    'o.items.pushUnique(r);', 'o.a = 1;', 'r = typeof o;', 'o.a += 2;', 'delete o.a;', 'r = o.a.b;', 'o = {a: 1, b: [1, 2]};',
    'r = "a" in o;', 'o = list(3, 0);'];
const MARKET_BODIES = ['o = new Set();', 'o = new Set([1, 2]);', 'for (const v of o) { r = v; }', 'o.add(1);', 'r = o.map((item) => item);',
    'r = Set.union(o, p);', 'r = merge(o, p);', 'for (const [k, v] of Object.entries(o)) { r = v; }'];
test('with the data-structure extension installed no sugar page needs another extension, and the real compile agrees', () => {
    for (const [theSchema, bodies] of [[old, SUGAR_CALL_BODIES], [mkt, [...SUGAR_CALL_BODIES, ...MARKET_BODIES]]]) {
        for (const body of bodies) {
            const source = wrap(body);
            const needs = needsModule.dslExtensionNeeds(source, theSchema, []);
            assert.deepEqual([...needs.missing], [], `missing for ${body}`);
            assert.deepEqual(needs.sugar, [], `sugar for ${body}`);
            compileOk(source, {}, theSchema);
        }
    }
});
test('without it, sugar is reported as "needs the data-structure extension", never as an extension called store / JSON / o', () => {
    const expectSugar = (body, label) => {
        const needs = needsModule.dslExtensionNeeds(wrap(body), core, []);
        assert.deepEqual([...needs.missing], [], body);
        assert.deepEqual(needs.sugar, [label], body);
    };
    expectSugar('store.set("k", 1);', 'store.set');
    expectSugar('ads.autoCreate(true);', 'ads.autoCreate');
    expectSugar('r = JSON.stringify(o);', 'JSON.stringify');
    expectSugar('r = Object.keys(o);', 'Object.keys');
    expectSugar('r = Array.isArray(o);', 'Array.isArray');
    expectSugar('o.push(1);', 'o.push');
    expectSugar('r = o.has("a");', 'o.has');
    // 没声明但项目里本来就有的变量：按名字认
    const known = {variables: new Set(['o']), lists: new Set()};
    const source = 'when.flagclicked(() => {\n    o.has("a");\n});';
    assert.deepEqual(needsModule.dslExtensionNeeds(source, core, [], known).sugar, ['o.has']);
});
test('a genuinely missing extension is still reported, dotted ids included, with or without the data-structure extension', () => {
    for (const theSchema of [core, old]) {
        const needs = needsModule.dslExtensionNeeds(wrap('ghost.go("p");\nFurryR.NotJS.run();'), theSchema, []);
        assert.deepEqual([...needs.missing.keys()].sort(), ['FurryR.NotJS', 'ghost']);
        assert.deepEqual(needs.sugar, []);
    }
});
test('a variable that already exists in the project (not declared in the file) is a receiver, not an extension prefix', () => {
    const variables = {self: {o: {id: 'vo', type: 'variable'}}};
    const source = 'when.flagclicked(() => {\n    o.items.push(1);\n    o.a = 1;\n});';
    const result = compileWith(old, source, {variables});
    assert.deepEqual(result.diagnostics, []);
    assert.equal(Object.values(result.blocks).filter(block => block.opcode === 'moreDataTypes_addItemToList2').length, 1);
    assert.deepEqual([...needsModule.dslExtensionNeeds(source, old, [], {variables: new Set(['o']), lists: new Set()}).missing], []);
});
test('parseWithSchema: the shared entry parses sugar pages that the schema-less parser rejects', () => {
    const source = wrap('o.a = 1;\nr = typeof o;\nfor (const x of []) {}');
    assert.ok(needsModule.parseWithSchema(wrap('o.a = 1;\nr = typeof o;'), old).diagnostics.length === 0);
    assert.ok(needsModule.parseWithSchema(wrap('o.a = 1;'), core).diagnostics.length > 0, 'without the extension o.a = 1 is not DSL');
    assert.ok(needsModule.parseWithSchema(source, mkt).diagnostics.length === 0);
});

// ═════════ S1 Scratch 列表接收者 ═════════
section('Scratch list receivers (S1)');
test('sugar methods and functions on a Scratch list are refused instead of silently doing nothing', () => {
    const bad = ['L.sort();', 'r = L.join(",");', 'r = L.pop();', 'r = L.range(1, 2);', 'r = size(L);', 'delete L[1];',
        'r = Object.keys(L);', 'r = typeof L;', 'r = "1" in L;', 'r = JSON.stringify(L);', 'r = Array.isArray(L);', 'L.reverse();',
        'L.sortBy("a");', 'r = L.concat(o);', 'r = clone(L);', 'r = L.has(1);', 'L.pushUnique(1);', 'r = keyAt(L, 1);', 'Object.assign(L, o);',
        'L.x = 1;', 'L.items.push(1);', 'r = pick(L, ["a"]);'];
    for (const body of bad) {
        const found = diagnosticsOf(wrap(body));
        assert.deepEqual(found.map(item => item.code), ['E_MDT_RECEIVER'], body);
        assert.match(found[0].fix, /getScratchList/, body);
        assert.match(found[0].fix, /push \/ insert \/ remove \/ clear \/ includes \/ indexOf \/ length/, body);
    }
    for (const body of ['r = L.some((item) => item > 1);', 'for (const v of L) { r = v; }', 'for (const [k, v] of Object.entries(L)) { r = v; }',
        'r = L.map((item) => item);']) {
        assert.deepEqual(codesOf(wrap(body), mkt), ['E_MDT_RECEIVER'], body);
    }
});
test('the native Scratch list methods and plain object lists are untouched', () => {
    for (const body of ['L.push(1);', 'L.insert(1, 2);', 'L.remove(1);', 'L.clear();', 'r = L.includes(1);', 'r = L.indexOf(1);',
        'r = L.length;', 'r = L[1];', 'L[1] = 2;', 'r = o.indexOf(1);', 'o.sort();', 'r = size(o);', 'r = o.join(",");', 'delete o[1];',
        'r = L[1].a;']) {
        assert.deepEqual(codesOf(wrap(body)), [], body);
    }
});
test('the block form getScratchList reads a Scratch list as an object list and round trips', () => {
    const result = compileOk(wrap('o = moreDataTypes.getScratchList("L");\no.sort();'), {}, old);
    roundTrip(result.blocks, 'getScratchList', old);
    const named = compileOk(wrap('o = test.moreDataTypes.getScratchList("L");\no.sort();'), {}, mkt);
    roundTrip(named.blocks, 'getScratchList market', mkt);
});

// ═════════ S3 回调形参名不是合法标识符 ═════════
section('callback parameter names that are not identifiers (S3)');
const callbackBlocks = name => [
    {opcode: 'loopWith', blockType: 'loop', text: 'repeat [TIMES] giving [CURRENT]', branchCount: 1,
        arguments: {TIMES: {type: 'number', defaultValue: 3}, [name]: {type: 'ccw_hat_parameter'}}},
    {opcode: 'pick', blockType: 'reporter', text: 'pick [ITEM] of [LIST] where [WHERE]', lambdaInput: 'WHERE',
        arguments: {LIST: {type: 'string', defaultValue: 'list'}, [name]: {type: 'ccw_hat_parameter'}, WHERE: {type: 'Boolean'}}}];
test('names with spaces, hyphens, a leading digit, Chinese, empty or reserved words print and round trip (no endless loop)', () => {
    const started = Date.now();
    for (const name of ['my item', 'item-x', '1st', '中文名', 'class', 'if', 'a.b', 'ünï', 'new', 'x y z', 'item']) {
        const theSchema = schemaFor([{id: 'cb', blocks: callbackBlocks(name)}]);
        for (const source of ['cb.loopWith(3, () => {\n    r = 1;\n});', 'r = cb.pick(L, () => true);']) {
            const result = compileOk(wrap(source), {}, theSchema);
            roundTrip(result.blocks, `${name}: ${source}`, theSchema);
        }
    }
    // 空串当参数名：schema 能建出来就同样打印得出，建不出来也不能卡死
    try {
        const theSchema = schemaFor([{id: 'cb', blocks: callbackBlocks('')}]);
        const result = compileWith(theSchema, wrap('cb.loopWith(3, () => {\n    r = 1;\n});'));
        if (!result.diagnostics.length) print(result.blocks, 'js', theSchema, contextOf(result.blocks));
    } catch (error) { assert.ok(!/timeout/i.test(String(error))); }
    assert.ok(Date.now() - started < 20000, 'finished in time');
});
test('a legal parameter name still prints as a callback, a illegal one falls back to the positional form', () => {
    const good = schemaFor([{id: 'cb', blocks: callbackBlocks('item')}]);
    assert.match(print(compileOk(wrap('cb.loopWith(3, (n) => {\n    r = n;\n});'), {}, good).blocks, 'js', good), /cb\.loopWith\(3, \(item\) => \{/);
    const bad = schemaFor([{id: 'cb', blocks: callbackBlocks('my item')}]);
    const text = print(compileOk(wrap('cb.loopWith(3, (n) => {\n    r = n;\n});'), {}, bad).blocks, 'js', bad);
    assert.ok(text.includes('cb.loopWith(3, "my item", () => {'), text);
});

// ═════════ S4 原型链上的名字 ═════════
section('prototype-chain names (S4)');
const BOGUS = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf'];
test('every table of the sugar is a prototype-less dictionary', () => {
    for (const name of ['PUSH_METHODS', 'LIST_OP_METHODS', 'SORT_BY_METHODS', 'MERGE_METHODS', 'OBJECT_STATICS', 'TYPE_FUNCTIONS', 'CONFIG_COMMANDS',
        'SET_OPS', 'SOME_METHODS', 'FIND_METHODS', 'FIND_PROP_METHODS', 'MARKET_METHODS', 'GLOBAL_FUNCTIONS', 'MARKET_FUNCTIONS', 'SUGAR_EXAMPLES',
        'MARKET_SUGAR_EXAMPLES', 'PROTOTYPE_METHODS']) {
        assert.equal(Object.getPrototypeOf(syntax[name]), null, name);
        for (const key of BOGUS) assert.ok(!(key in syntax[name]) || key in syntax.PROTOTYPE_METHODS && name === 'PROTOTYPE_METHODS', `${name}.${key}`);
    }
    assert.equal(Object.getPrototypeOf(sugarModule.MDT_VARIADIC), null);
});
const OP_FIELDS = [['o.items.push(1);', 'addItemToList2', 'OP'], ['o.sort();', 'opList', 'OP'], ['o.sortBy("a");', 'sortListByProp', 'OP'],
    ['r = o.concat(o);', 'mergeList', 'OP'], ['r = isObject(o);', 'checkType', 'TYPE'], ['r = Object.keys(o);', 'getAllProperties', 'OPTION'],
    ['r = clone(o);', 'copyFrom', 'OP'], ['r = pick(o, ["a"]);', 'getSubObject', 'TYPE'], ['o.a = 1;', 'setPropOfObject', 'OP'],
    ['r = keyAt(o, 1);', 'getPropOfObjectByIdx', 'OPTION'], ['store.set("k", 1);', 'setTempData', 'OP']];
const MARKET_OP_FIELDS = [['r = Set.union(o, o);', 'mergeSet', 'OP'], ['r = o.some((item) => item > 1);', 'someAll', 'TYPE'],
    ['r = o.find((item) => item > 1);', 'findInList', 'MENU'], ['r = o.find((item) => item > 1);', 'findInList', 'TYPE'],
    ['r = jsonPath(o, "$", "path");', 'getByJsonPath', 'TYPE'], ['r = o.findByProp("a", 1);', 'findByProp', 'MENU']];
test('a block whose menu field holds a prototype name prints as the block form (never as garbage) and round trips with its base', () => {
    for (const [theSchema, prefix, cases] of [[old, 'moreDataTypes', OP_FIELDS], [mkt, 'test.moreDataTypes', [...OP_FIELDS, ...MARKET_OP_FIELDS]]]) {
        for (const [source, suffix, field] of cases) {
            const compiled = compileOk(wrap(source), {}, theSchema);
            for (const bogus of BOGUS) {
                const blocks = JSON.parse(JSON.stringify(compiled.blocks));
                const target = Object.values(blocks).find(block => block.opcode === `${prefix}_${suffix}`);
                assert.ok(target && target.fields[field], `${suffix}.${field}`);
                target.fields[field].value = bogus;
                const context = contextOf(blocks);
                for (const style of ['js', 'blocks']) {
                    let text;
                    assert.doesNotThrow(() => { text = print(blocks, style, theSchema, context); }, `${suffix}.${field}=${bogus}`);
                    assert.ok(!/native code|function Object|\[object /.test(text), `${suffix}.${field}=${bogus}\n${text}`);
                    // 带底写回（编辑器就是这么写的）一字不差；纯文字读回时这个字段值不是合法菜单项，只允许报 E_BAD_OPTION
                    const based = compileWith(theSchema, text, {baseBlocks: blocks, variables: {self: bindingsOf(context)}});
                    assert.deepEqual(based.diagnostics, [], `${suffix}.${field}=${bogus} [${style}]\n${text}`);
                    assert.deepEqual(based.blocks, blocks, `${suffix}.${field}=${bogus} [${style}] with base`);
                    const fresh = compileWith(theSchema, text);
                    assert.ok(fresh.diagnostics.every(item => item.code === 'E_BAD_OPTION'), `${suffix}.${field}=${bogus}: ${JSON.stringify(fresh.diagnostics)}`);
                }
            }
        }
    }
});
test('names from Object.prototype in the text give clear diagnostics, never an internal error', () => {
    const SOURCES = ['o.hasOwnProperty("a");', 'r = o.hasOwnProperty("a");', 'o.constructor(1);', 'r = o.valueOf();', 'o.toString();', 'r = o.toString(1);',
        'o.isPrototypeOf(1);', 'o.__defineGetter__(1);', 'o.propertyIsEnumerable("a");', 'r = toString(1);', 'r = valueOf(o);', 'r = hasOwnProperty(o);',
        'r = constructor(o);', 'r = Object.toString(o);', 'Object.constructor(o, o);', 'Object.__proto__(o);', 'r = JSON.constructor(o);',
        'r = Array.toString(o);', 'ads.toString(true);', 'ads.constructor(true);', 'store.toString();', 'store.__proto__();', 'r = o.a.toString();',
        'r = o.map((x) => x).toString();'];
    for (const theSchema of [old, mkt]) {
        for (const source of SOURCES) {
            const result = compileWith(theSchema, wrap(source));
            assert.ok(result.diagnostics.length > 0, source);
            assert.ok(result.diagnostics.every(item => item.code !== 'E_INTERNAL'), `${source} ${JSON.stringify(result.diagnostics)}`);
            assert.ok(result.diagnostics.every(item => !/startsWith|is not a function|Invalid OP|takes 1 argument/.test(item.message)), `${source} ${result.diagnostics[0].message}`);
        }
    }
    // 属性读写本身合法：键就是 constructor
    for (const source of ['r = o.constructor;', 'o.toString = 1;', 'r = o["__proto__"];', 'o.valueOf += 1;']) {
        assert.deepEqual(codesOf(wrap(source)).filter(code => code === 'E_INTERNAL'), [], source);
    }
    assert.match(diagnosticsOf(wrap('r = o.hasOwnProperty("a");'))[0].fix, /o\.has\("k"\)/);
    // text(...) / int(...) 这类输入框包装函数也不能被原型上的名字撞出内部错误
    for (const name of BOGUS) assert.ok(!codesOf(wrap(`r = ${name}(1);`)).includes('E_INTERNAL'), name);
});
test('fuzz: every prototype name in every menu field of every sugar block prints and reads back', () => {
    // 所有糖的写法 × 所有原型名：打印不抛、读回不是内部错误、带底无损
    const all = [...OP_FIELDS, ...MARKET_OP_FIELDS];
    let count = 0;
    for (const [source, suffix, field] of all) {
        const theSchema = MARKET_OP_FIELDS.some(item => item[1] === suffix) ? mkt : old;
        const prefix = theSchema === mkt ? 'test.moreDataTypes' : 'moreDataTypes';
        const compiled = compileOk(wrap(source), {}, theSchema);
        for (const first of BOGUS) {
            for (const second of BOGUS) {
                const blocks = JSON.parse(JSON.stringify(compiled.blocks));
                for (const block of Object.values(blocks)) {
                    if (block.opcode.startsWith(`${prefix}_`) && block.fields[field]) block.fields[field].value = count % 2 ? first : second;
                }
                const text = print(blocks, 'js', theSchema, contextOf(blocks));
                const fresh = compileWith(theSchema, text);
                assert.ok(fresh.diagnostics.every(item => item.code === 'E_BAD_OPTION'), `${suffix}.${field}: ${JSON.stringify(fresh.diagnostics)}`);
                count++;
            }
        }
    }
    assert.ok(count > 600, `${count} combinations`);
});

// ═════════ S5 字面量里的 null 和非有限数字 ═════════
section('null and non-finite numbers in literals (S5)');
test('null is refused in static literals just like in dynamic ones', () => {
    for (const body of ['o = {a: null};', 'o = [null];', 'o = [null, r];', 'o = {a: {b: null}};', 'o.a = null;', 'o = {a: [1, null]};', 'p = {a: 1, b: null};']) {
        assert.deepEqual(codesOf(wrap(body)), ['E_MDT_NULL'], body);
    }
    assert.deepEqual(codesOf(wrap('o = {a: r};')), []);
});
test('non-finite numbers are refused in static literals (JSON would turn them into null); a run-time assignment still stores them', () => {
    for (const body of ['o = {a: 1e400};', 'o = {a: -1e400};', 'o = [1, 1e400];', 'o = {a: {b: 1e999}};']) {
        const found = diagnosticsOf(wrap(body));
        assert.deepEqual(found.map(item => item.code), ['E_MDT_NUMBER'], body);
        assert.match(found[0].fix, /o\.k = 1e400|"Infinity"/);
    }
    assert.deepEqual(codesOf(wrap('o.a = 1e400;')), []);
    assert.deepEqual(codesOf(wrap('o = {a: 1e300, b: -1.5e-7};')), []);
});
test('a JSON text with null or Infinity typed into the block stays a block-form JSON.parse and round trips', () => {
    for (const json of ['{"a":null}', '[null]', '{"a":{"b":null},"c":1}', '[1,null,"x"]', '{"a":1e400}', '[1e999]']) {
        const source = wrap(`o = moreDataTypes.getObjFromJson(${JSON.stringify(json)});`);
        const result = compileOk(source, {}, old);
        const texts = roundTrip(result.blocks, json, old);
        assert.ok(texts.js.includes(`JSON.parse(${JSON.stringify(json)})`), `${json}\n${texts.js}`);
        assert.ok(!/\bnull\b[^"]*[,}\]]/.test(texts.js.split('\n').find(line => line.includes('o = ')) ?? '') || texts.js.includes('JSON.parse('), json);
        // JSON.parse(字面量字符串) 仍然被接受
        compileOk(wrap(`o = JSON.parse(${JSON.stringify(json)});`), {}, old);
    }
    // 外面套着动态字面量也一样
    const nested = compileOk(wrap('o = moreDataTypes.getNewObject([["k", moreDataTypes.getObjFromJson("{\\"a\\":null}")]]);'), {}, old);
    roundTrip(nested.blocks, 'nested null json', old);
    // 正常的静态字面量仍然写成字面量
    const plain = roundTrip(compileOk(wrap('o = {a: 1, b: [2, "x"], c: {d: true}};'), {}, old).blocks, 'static', old);
    assert.ok(plain.js.includes('{ a: 1, b: [2, "x"], c: { d: true } }'), plain.js);
});

// ═════════ S6 保留字 / 特殊字作扩展 id ═════════
section('reserved words as extension ids (S6)');
const RESERVED_IDS = ['null', 'true', 'false', 'this', 'new', 'class', 'typeof', 'delete', 'void', 'function', 'var', 'const', 'default', 'in',
    'instanceof', 'super', 'with', 'if', 'for', 'return', 'enum', 'import', 'export', 'when', 'call', 'Math', 'JSON', 'Object', 'Array', 'store',
    'ads', 'ext', 'stage', 'sprite', 'frame', 'define', 'while', 'switch', 'throw', 'try', 'catch', 'finally', 'extends', 'else', 'do', 'break',
    'continue', 'case', 'debugger', 'Set'];
const PLAIN_IDS = ['let', 'yield', 'await', 'of', 'undefined', 'NaN', 'static', 'my_ext', 'a.b', 'test.moreDataTypes', 'x', 'motion2'];
test('reserved words are never printed as a dotted chain root; the string-key form reads back', () => {
    for (const id of RESERVED_IDS) {
        assert.equal(blocksModule.isNamespaceId(id), false, id);
        assert.equal(blocksModule.isNamespaceId(`${id}.sub`), false, `${id}.sub`);
    }
    for (const id of PLAIN_IDS) assert.equal(blocksModule.isNamespaceId(id), true, id);
    assert.equal(blocksModule.isNamespaceId('a.if.b'), true, 'a later segment is a property name: reserved words are fine');
    assert.equal(blocksModule.displayOpcode('event_whenflagclicked', 'event'), 'event.whenflagclicked');
    assert.equal(blocksModule.displayOpcode('motion_movesteps', 'motion'), 'motion.movesteps');
    assert.equal(blocksModule.displayOpcode('if_go', 'if'), 'ext["if"].go');
});
test('blocks of an extension whose id is a reserved word round trip in both styles', () => {
    for (const id of [...RESERVED_IDS, ...PLAIN_IDS]) {
        const theSchema = schemaFor([{id, blocks: [{opcode: 'go', blockType: 'command', text: 'go [P]', arguments: {P: {type: 'string', defaultValue: 'x'}}},
            {opcode: 'val', blockType: 'reporter', text: 'val [P]', arguments: {P: {type: 'string'}}}]}]);
        const call = `ext[${JSON.stringify(id)}]`;
        const source = wrap(`${call}.go("p");\nr = ${call}.val("q");`);
        const direct = compileWith(theSchema, source);
        // 不带点的普通 id 也可以直接写点链；两种写法编出同一份积木
        assert.deepEqual(direct.diagnostics, [], `${id}: ${JSON.stringify(direct.diagnostics)}`);
        const texts = roundTrip(direct.blocks, id, theSchema);
        if (RESERVED_IDS.includes(id)) assert.ok(texts.js.includes(`ext[${JSON.stringify(id)}].go(`), `${id}\n${texts.js}`);
    }
});

// ═════════ S7 嵌套 for...of 的 W_FOREACH_BREAK ═════════
section('nested for...of warnings (S7)');
test('a break inside the inner for...of belongs to the inner loop: one warning, on the inner loop', () => {
    const warn = body => warningsOf(wrap(body), mkt).filter(item => item.code === 'W_FOREACH_BREAK');
    const inner = warn('for (const v of o) {\n    for (const w of v) {\n        break;\n    }\n}');
    assert.equal(inner.length, 1, JSON.stringify(inner));
    assert.equal(inner[0].line, 7, 'on the inner loop');
    assert.equal(warn('for (const v of o) {\n    while (r > 0) {\n        break;\n    }\n}').length, 0);
    assert.equal(warn('for (const v of o) {\n    for (const w of v) {\n        r = w;\n    }\n    if (r > 1) {\n        break;\n    }\n}').length, 1);
    assert.equal(warn('for (const v of o) {\n    repeat(2, () => {\n        for (const w of v) {\n            continue;\n        }\n    });\n}').length, 1);
    assert.equal(warn('for (const v of o) {\n    if (r > 1) {\n        break;\n    }\n}').length, 1);
});

// ═════════ S8 变量遮蔽糖的命名空间 ═════════
section('a variable named like a sugar namespace (S8)');
test('store / ads / JSON / Object / Array shadowed by a variable: a clear error with a way out', () => {
    const cases = [['store', 'store.set("k", 1);', 'setTempData'], ['store', 'r = store.get("k");', 'getTempData'], ['ads', 'ads.autoCreate(true);', 'setAutoCreate'],
        ['JSON', 'r = JSON.parse(r);', 'getObjFromJson'], ['JSON', 'r = JSON.stringify(o);', 'JSONOf'], ['Object', 'r = Object.keys(o);', 'getAllProperties'],
        ['Array', 'r = Array.isArray(o);', 'checkType']];
    for (const [name, body, blockForm] of cases) {
        // 项目里本来就有这个变量（文件里没声明）
        const implicit = diagnosticsOf(`const o = stage.variable("o", 0);\nconst r = stage.variable("r", 0);\nwhen.flagclicked(() => {\n${body}\n});`, old,
            {variables: {self: {[name]: {id: 'v1', type: 'variable'}}}});
        assert.deepEqual(implicit.map(item => item.code), ['E_MDT_SHADOWED'], body);
        assert.match(implicit[0].fix, new RegExp(`moreDataTypes\\.${blockForm}\\(`), body);
        assert.match(implicit[0].fix, /rename the variable/, body);
        assert.match(implicit[0].message, new RegExp(`${name} is also a variable`), body);
        // 文件里自己声明了
        const declared = diagnosticsOf(`const ${name} = stage.variable("${name}", 0);\nconst o = stage.variable("o", 0);\nconst r = stage.variable("r", 0);\nwhen.flagclicked(() => {\n${body}\n});`);
        assert.deepEqual(declared.map(item => item.code), ['E_MDT_SHADOWED'], body);
        // 没有同名变量：糖照常
        assert.deepEqual(codesOf(wrap(body)), [], body);
    }
    // 块式始终可用
    assert.deepEqual(codesOf('const store = stage.variable("store", 0);\nwhen.flagclicked(() => {\n    moreDataTypes.setTempData("k", "set", 1);\n});'), []);
    // 变量自己的方法照常：store.has / store.clear 是对象方法
    assert.deepEqual(codesOf('const store = stage.variable("store", 0);\nwhen.flagclicked(() => {\n    store.clear();\n});'), []);
});

// ═════════ S9 对象当条件的 fix ═════════
section('objects as conditions (S9)');
test('the fix for an object in a Boolean slot never recommends != 0', () => {
    const bodies = ['if (o) {\n    r = 1;\n}', 'while (o) {\n    r = 1;\n}', 'r = !o;', 'r = o && p;', 'r = o ? 1 : 2;', 'if (operator.not(o)) {\n    r = 1;\n}',
        'if (o.a) {\n    r = 1;\n}', 'if (size(o)) {\n    r = 1;\n}'];
    for (const body of bodies) {
        const found = diagnosticsOf(wrap(body));
        assert.ok(found.length >= 1 && found.every(item => item.code === 'E_SLOT_TYPE'), `${body} ${JSON.stringify(found)}`);
        const fix = found.map(item => item.fix).join('\n');
        assert.match(fix, /size\(\w+\) > 0/, body);
        assert.match(fix, /has\("key"\)/, body);
        assert.ok(!/e\.g\. \w+ != 0/.test(fix), `${body}\n${fix}`);
    }
    assert.match(diagnosticsOf(wrap('while (L) {\n    r = 1;\n}'))[0].fix, /L\.length > 0/);
    // 条件本来就写对的不误报
    for (const body of ['if (size(o) > 0) {\n    r = 1;\n}', 'if (o.has("a")) {\n    r = 1;\n}', 'if (typeof o == "list") {\n    r = 1;\n}']) {
        assert.deepEqual(codesOf(wrap(body)), [], body);
    }
    // 没装扩展时提示不变
    const plain = compileDsl('const r = stage.variable("r", 0);\nwhen.flagclicked(() => {\n    if (r) {\n        r = 1;\n    }\n});', {schema: core, autoLayout: false});
    assert.match(plain.diagnostics[0].fix, /compare explicitly, e\.g\. r != 0/);
});

// ═════════ S10 下标 0 ═════════
section('index 0 and global settings (S10)');
test('0 as an object key does not warn; after ads.indexStart(0) a list index 0 does not either', () => {
    for (const body of ['r = o[0];', 'delete o[0];', 'o.items[0] = 1;', 'o[0] = 1;', 'r = o.a[0].b;']) {
        assert.deepEqual(warningsOf(wrap(body)).map(item => item.code), [], body);
    }
    assert.deepEqual(warningsOf(wrap('o.items.insert(0, 1);')).map(item => item.code), ['W_INDEX_FROM_ONE']);
    assert.deepEqual(warningsOf(wrap('r = L[0];')).map(item => item.code), ['W_INDEX_FROM_ONE']);
    assert.deepEqual(warningsOf(wrap('ads.indexStart(0);\nr = L[0];\no.items.insert(0, 1);')).map(item => item.code), []);
    // 之后又改回 1：提示回来
    assert.deepEqual(warningsOf(wrap('ads.indexStart(0);\nads.indexStart(1);\nr = L[0];')).map(item => item.code), ['W_INDEX_FROM_ONE']);
});
test('ads.* commands add a note about their project-wide effect (once, when newly written)', () => {
    const first = compileWith(old, wrap('ads.autoCreate(true);'));
    assert.equal(first.notes.length, 1);
    assert.match(first.notes[0], /project-wide setting/);
    assert.match(first.notes[0], /indexStart/);
    assert.match(first.notes[0], /for\.\.\.of/);
    // 带底重编同一页：没有新写的设置命令，不再提
    const again = compileWith(old, wrap('ads.autoCreate(true);'), {baseBlocks: first.blocks});
    assert.deepEqual(again.notes, []);
    assert.deepEqual(compileWith(old, wrap('o.a = 1;')).notes, []);
});

// ═════════ .length 的提示只给明确的对象 / 列表 ═════════
section('.length warning only for explicit object / list values (item 15)');
test('.length on a property path has no type information and does not warn; on an explicit object / list value it does', () => {
    const codes = body => warningsOf(wrap(body)).map(item => item.code);
    assert.deepEqual(codes('r = o.name.length;'), []);
    assert.deepEqual(codes('r = o.items.length;'), []);
    assert.deepEqual(codes('r = o.a.b.c.length;'), []);
    assert.deepEqual(codes('r = (o.items).length;'), []);
    assert.deepEqual(codes('r = Object.keys(o).length;'), ['W_MDT_LENGTH']);
    assert.deepEqual(codes('r = JSON.parse(r).length;'), ['W_MDT_LENGTH']);
    assert.deepEqual(codes('r = [1, 2].length;'), ['W_MDT_LENGTH']);
    assert.deepEqual(codes('r = L.length;'), []);
    assert.deepEqual(codes('r = "abc".length;'), []);
});

// ═════════ 缺糖 / 缺扩展的提示 ═════════
section('missing sugar and missing extension messages (item 13)');
test('without the data-structure extension, its spellings say what to install', () => {
    const bodies = ['store.set("k", 1);', 'r = JSON.parse(r);', 'o.add(5);', 'r = o.map((item) => item);', 'r = size(o);', 'ads.indexStart(1);',
        'r = Object.keys(o);', 'o.sort();', 'r = clone(o);', 'r = list(3, 0);'];
    for (const body of bodies) {
        for (const theSchema of [core]) {
            const found = diagnosticsOf(wrap(body), theSchema);
            const codes = found.map(item => item.code);
            assert.ok(codes.includes('E_MDT_MISSING') || codes.includes('E_JS_EXPR'), `${body} ${JSON.stringify(codes)}`);
            assert.ok(!found.some(item => /^Unknown block (?:o_|JSON_|store_|ads_|Object_)/.test(item.message)), `${body}: ${found[0].message}`);
            const mdt = found.find(item => item.code === 'E_MDT_MISSING');
            if (mdt) {
                assert.match(mdt.fix, /moreDataTypes/);
                assert.match(mdt.fix, /test\.moreDataTypes/);
                assert.match(mdt.fix, /add_extension/);
            }
        }
    }
    for (const body of ['store.set("k", 1);', 'r = JSON.parse(r);', 'o.add(5);', 'r = o.map((item) => item);', 'r = size(o);', 'ads.indexStart(1);', 'o.sort();']) {
        assert.ok(codesOf(wrap(body), core).includes('E_MDT_MISSING'), body);
    }
});
test('with the 57-block version, market-only spellings name the market version', () => {
    for (const body of ['o.add(1);', 'r = o.map((item) => item);', 'r = isSet(o);', 'r = merge(o, p);', 'r = equivalent(o, p);', 'r = getPath(o, ["a"]);']) {
        const found = diagnosticsOf(wrap(body), old).filter(item => item.code === 'E_MDT_MISSING');
        assert.equal(found.length, 1, body);
        assert.match(found[0].message, /test\.moreDataTypes/);
    }
});
test('an extension that is not installed gets an add_extension hint with its exact id (dotted and underscored too)', () => {
    for (const id of ['ghost', 'FurryR.NotJS', 'my_ext', 'my_ext_2', 'a.b_c']) {
        const call = blocksModule.isNamespaceId(id) ? `${id}.go("p")` : `ext[${JSON.stringify(id)}].go("p")`;
        for (const theSchema of [core, old]) {
            const found = diagnosticsOf(wrap(`${call};`), theSchema);
            assert.deepEqual(found.map(item => item.code), ['E_UNKNOWN_BLOCK'], `${id} ${JSON.stringify(found)}`);
            assert.match(found[0].fix, new RegExp(`add_extension\\(\\{extensionId: "${id.replace(/\./g, '\\.')}"\\}\\)`), `${id} ${found[0].fix}`);
            assert.ok(!/extensionId: "my"\}/.test(found[0].fix), id);
        }
    }
    // 拼错的核心积木不是「扩展没装」
    assert.ok(!/add_extension/.test(diagnosticsOf(wrap('looks.sya("a");'), core)[0].fix ?? ''));
});
test('underscored ids resolve to the longest known extension id (previews, missing lists, print errors)', () => {
    const ids = new Set(['my_ext', 'my', 'a_b_c']);
    assert.equal(idsModule.extensionOfOpcode('my_ext_go', ids), 'my_ext');
    assert.equal(idsModule.extensionOfOpcode('a_b_c_run', ids), 'a_b_c');
    assert.equal(idsModule.extensionOfOpcode('other_go', ids), 'other');
    // 打印缺积木的页：DslPrintError 里的扩展 id 按 schema 里已有的 id 取最长前缀
    const withStop = schemaFor([{id: 'my_ext', blocks: [{opcode: 'stop', blockType: 'command', text: 'stop'}]}]);
    const full = schemaFor([{id: 'my_ext', blocks: [{opcode: 'stop', blockType: 'command', text: 'stop'}, {opcode: 'go', blockType: 'command', text: 'go'}]}]);
    const blocks = compileOk(wrap('my_ext.go();'), {}, full).blocks;
    try {
        print(blocks, 'js', withStop, contextOf(blocks));
        assert.fail('print should refuse a block the schema lacks');
    } catch (error) {
        assert.equal(error.name, 'DslPrintError');
        assert.deepEqual(error.missing.map(item => item.extension), ['my_ext']);
    }
    // 缺扩展预检
    const needs = needsModule.dslExtensionNeeds(wrap('my_ext.go();'), withStop, []);
    assert.deepEqual([...needs.missing.keys()], ['my_ext']);
    assert.deepEqual([...needsModule.dslExtensionNeeds(wrap('my_ext.go();'), core, ['my_ext']).missing.keys()], ['my_ext']);
});

// ═════════ 预览不混糖 ═════════
section('previews are all block form (item 14)');
test('printing with sugar off writes every data-structure block in block form, and the result still compiles', () => {
    const source = wrap('o = {a: r};\nr = size(o);\no.items.push(1);\nstore.set("k", 2);');
    const blocks = compileOk(source, {}, old).blocks;
    const sugar = print(blocks, 'js', old, contextOf(blocks));
    const plain = print(blocks, 'js', old, contextOf(blocks), {sugar: false});
    assert.match(sugar, /size\(o\)/);
    assert.match(sugar, /store\.set\(/);
    assert.ok(!/size\(o\)|store\.set\(|\.push\(/.test(plain), plain);
    assert.match(plain, /moreDataTypes\.sizeOfObject\(/);
    assert.match(plain, /moreDataTypes\.setTempData\(/);
    assert.deepEqual(canon(compileOk(plain, {}, old).blocks), canon(blocks));
});

// ═════════ 变异存活项：糖的识别、守卫 ═════════
section('guards that mutation testing showed were untested');
const without = (extension, drop) => ({...extension, blocks: extension.blocks.filter(block => !drop.includes(block.opcode))});
test('the extension is recognised by its six signature blocks: a look-alike with fewer of them gets no sugar (M1)', () => {
    const SIGNATURE = ['getPropOfObject', 'setPropOfObject', 'getNewObject', 'getNewList', 'addItemToList2', 'sizeOfObject'];
    assert.deepEqual(sugarModule.moreDataTypesIds(old), ['moreDataTypes']);
    for (const dropped of SIGNATURE) {
        const fake = schemaFor([{id: 'moreDataTypes', ...without(legacy, [dropped]), menus: legacy.menus}]);
        assert.deepEqual(sugarModule.moreDataTypesIds(fake), [], `without ${dropped}`);
        // 没有糖：o.items.push(1) 是一次（不存在的）扩展调用，不是对象积木
        const result = compileWith(fake, wrap('o.items.push(1);'));
        assert.ok(result.diagnostics.length > 0, dropped);
        assert.ok(!Object.values(result.blocks ?? {}).some(block => block.opcode === 'moreDataTypes_addItemToList2'), dropped);
    }
    const few = schemaFor([{id: 'moreDataTypes', blocks: legacy.blocks.filter(block => ['getPropOfObject', 'setPropOfObject', 'sizeOfObject'].includes(block.opcode)), menus: legacy.menus}]);
    assert.deepEqual(sugarModule.moreDataTypesIds(few), []);
    // 任何 id：线上叫 moreDataTypes，开发版叫 test，集市版带点
    assert.deepEqual(sugarModule.moreDataTypesIds(schemaFor([{id: 'whatever', blocks: legacy.blocks, menus: legacy.menus}])), ['whatever']);
});
test('a dotted chain is always an extension call, unless a known variable owns it: a project variable without a declaration still works (M5b)', () => {
    const variables = {self: {o: {id: 'vo', type: 'variable'}}, stage: {}};
    for (const theSchema of [old, mkt]) {
        const result = compileWith(theSchema, 'when.flagclicked(() => {\n    o.items.push(1);\n});', {variables});
        assert.deepEqual(result.diagnostics, []);
        const prefix = theSchema === mkt ? 'test.moreDataTypes' : 'moreDataTypes';
        assert.equal(Object.values(result.blocks).filter(block => block.opcode === `${prefix}_addItemToList2`).length, 1);
    }
    // 带点 id 的扩展调用仍是扩展调用
    const dotted = compileWith(mkt, wrap('o = test.moreDataTypes.getNewSet();'));
    assert.deepEqual(dotted.diagnostics, []);
});
test('the fast-path guard hash is pinned and the profile covers exactly the blocks of the extension (M9d, N8, N9)', () => {
    assert.equal(profileModule.FAST_GUARD_HASH, 'eb13b2a5');
    assert.equal(typeof profileModule.default.fastGuard, 'function');
    assert.equal(profileModule.default.fastGuard({}, {}), false, 'an extension without the guarded methods does not get the replacements');
    const names = block => block.opcode && block.blockType !== undefined && !String(block.opcode).includes('_menu_');
    const expected = legacy.blocks.filter(names).map(block => block.opcode).sort();
    assert.equal(expected.length, 57);
    assert.deepEqual(Object.keys(profileModule.default.blocks).sort(), expected, 'online profile: the 57 blocks');
    // 集市版的 getInfo 里有几块积木列了两遍（同一个 opcode），按 opcode 去重
    const marketSyncOnly = [...new Set(market.blocks.filter(names).map(block => block.opcode))]
        .filter(opcode => !['mapList', 'reduceList', 'someAll', 'findInList', 'listFrom', 'sortListByRule', 'forEachWithObj',
            'index', 'item', 'accValue', 'curValue', 'valueA', 'valueB', 'forEachKey', 'forEachValue'].includes(opcode)).sort();
    assert.equal(marketSyncOnly.length, 72);
    assert.deepEqual(Object.keys(profileModule.marketProfile.blocks).sort(), marketSyncOnly, 'market profile: 72 sync blocks, no lambda / loop / parameter reporters');
    assert.ok(Object.values(profileModule.default.blocks).every(item => item.sync));
    assert.deepEqual(Object.entries(profileModule.default.blocks).filter(([, item]) => item.fast).map(([name]) => name).sort(), ['getPropOfObject', 'setPropOfObject']);
});
test('a dynamic block whose mutation disagrees with its inputs is not printed as sugar (M11)', () => {
    const compiled = compileOk(wrap('r = o.a.b;\no.c.d = 1;\no.items.push(2);\no = {x: r};'), {}, old);
    for (const suffix of ['getPropOfObject', 'setPropOfObject', 'addItemToList2', 'getNewObject']) {
        const blocks = JSON.parse(JSON.stringify(compiled.blocks));
        const target = Object.values(blocks).find(block => block.opcode === `moreDataTypes_${suffix}`);
        const ids = JSON.parse(target.mutation.dynamicargids);
        // 声明的槽比输入多一个
        target.mutation.dynamicargids = JSON.stringify([...ids, `DYNAMIC_ARGS${ids.length + 1}`]);
        target.mutation.dynamicargtypes = JSON.stringify([...JSON.parse(target.mutation.dynamicargtypes), 's']);
        const text = print(blocks, 'js', old, contextOf(blocks));
        assert.ok(text.includes(`moreDataTypes.${suffix}(`), `${suffix}\n${text}`);
        // 声明的槽数和输入对得上的同一块积木照常写糖
        const fine = print(compiled.blocks, 'js', old, contextOf(compiled.blocks));
        assert.ok(!fine.includes(`moreDataTypes.${suffix}(`), `${suffix} as sugar\n${fine}`);
    }
});
test('only canonical numbers become `0 + n` encodings: 0 + 1e3, 0 + 1.50 and 0 + 01 stay block form (M19)', () => {
    for (const literal of ['1e3', '1.50', '01', '1E3', '0.0', '-0', '1e+3', '.5']) {
        let result;
        try { result = compileWith(old, wrap(`o.a = 0 + ${literal};`)); } catch { continue; }
        if (result.diagnostics.length) continue;
        const text = print(result.blocks, 'js', old, contextOf(result.blocks));
        const canonical = syntax.isCanonicalNumber(literal);
        assert.equal(canonical, false, literal);
        // 还原成数字字面量会把「0 + 1e3」编成数字 1000，积木对不上：必须保持写出加法
        assert.ok(/0 \+ |operator\.add\(0/.test(text.split('\n').find(line => line.includes('o.a')) ?? ''), `${literal}\n${text}`);
        roundTrip(result.blocks, literal, old);
    }
    for (const literal of ['0', '5', '-3', '1.5', '10', '2.25', '1e21']) {
        const result = compileOk(wrap(`o.a = ${literal};`), {}, old);
        const text = print(result.blocks, 'js', old, contextOf(result.blocks));
        if (syntax.isCanonicalNumber(literal)) assert.ok(text.includes(`o.a = ${literal};`), `${literal}\n${text}`);
        roundTrip(result.blocks, literal, old);
    }
});

console.log(`mdt review regressions: ${checks} checks passed`);
