// 「高级数据结构」集市版（扩展 id `test.moreDataTypes`，v1.6.18，比线上的 moreDataTypes 多 22 块积木和 8 块参数 reporter）：
// 带点 id 的写法、Set / 遍历 / 回调糖、回调形参的编译与打印、往返无损、在真实 scratch-vm 里执行。
//
//   node src/dsl/__tests__/more-data-types-market.mjs
//
// 约定同其他 DSL 测试：积木 → DSL → 积木结构一字不差，blocks 和 js 两种风格、带底和不带底都要过。
//
// schema 的来源：
//  - 静态夹具 fixtures/moreDataTypes-market-getInfo.json：集市版 getInfo() 的结果（去掉图标 data URI、tooltip 和 dynamicArgsInfo
//    里的函数），来源见夹具里的 _source。任何机器都能跑。
//  - 真实扩展：环境变量 MDT_MARKET_SOURCE 指向扩展源码（moreDataTypes.js，
//    bfs-web.ccw.site/extensions/test.moreDataTypes 的 versions[0]），存在就装进真实的 scratch-vm
//    （scratch-blocks 用桩，jsdom 给 document），走 vm.runtime._blockInfo 取 schema、解释和编译两种模式真的执行 DSL 编出的积木。
//    不存在则这一部分跳过并打印 SKIP。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const built = await build({entryPoints: [path.join(here, '../index.ts'), path.join(here, '../sugar/moreDataTypes.ts'),
    path.join(here, '../sugar/moreDataTypesSyntax.ts'), path.join(here, '../../vm/compileProfiles/moreDataTypes.ts')],
outdir: path.join(here, '__bundle__'), bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const load = async name => import(`data:text/javascript;base64,${Buffer.from(
    built.outputFiles.find(file => file.path.replaceAll('\\', '/').endsWith(name)).contents).toString('base64')}`);
const {compileDsl, printDsl, exportSchema, getBlocksHelp} = await load('dsl/index.js');
const sugarModule = await load('dsl/sugar/moreDataTypes.js');
const sugarSyntax = await load('dsl/sugar/moreDataTypesSyntax.js');
const profileModule = await load('vm/compileProfiles/moreDataTypes.js');
const require = createRequire(import.meta.url);
const coreSchema = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));
const market = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/moreDataTypes-market-getInfo.json'), 'utf8'));
const legacy = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/moreDataTypes-getInfo.json'), 'utf8'));
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};
const schemaFor = extensions => ({...coreSchema, ...exportSchema(emptyBlockly, extensions)});
const ID = 'test.moreDataTypes';
const P = `${ID}_`;
const schema = schemaFor([{id: ID, blocks: market.blocks, menus: market.menus}]);
const oldSchema = schemaFor([{id: 'moreDataTypes', blocks: legacy.blocks, menus: legacy.menus}]);

// ───────── 工具（和 more-data-types.mjs 同一套） ─────────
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
const compileOk = (source, options = {}, theSchema = schema) => {
    const result = compileWith(theSchema, source, options);
    assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
    return result;
};
const diagnostics = (source, theSchema = schema) => compileWith(theSchema, source).diagnostics;
const warnings = (source, theSchema = schema) => compileWith(theSchema, source).warnings;
const codes = (source, theSchema = schema) => diagnostics(source, theSchema).map(item => item.code);
const print = (blocks, style = 'js', theSchema = schema, context = {}) => printDsl(blocks, false, {}, {}, theSchema, context, {style});
const STYLES = ['js', 'blocks'];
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
/** 往返：不带底、带底（必须一字不差）、再打印一次文字不变 */
const roundTrip = (blocks, label = '', theSchema = schema) => {
    const texts = {};
    const context = contextOf(blocks);
    for (const style of STYLES) {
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
const roundTripSource = (source, label = source, theSchema = schema) => {
    const result = compileOk(source, {}, theSchema);
    return {...result, texts: roundTrip(result.blocks, label, theSchema)};
};
const HEAD = ['o', 'p', 'q', 'r', 's', 'i', 'x'].map(name => `const ${name} = stage.variable("${name}", 0);`).join('\n') +
    '\nconst L = sprite.list("L", []);\n';
const wrap = body => `${HEAD}when.flagclicked(() => {\n${body}\n});`;
/** 积木的紧凑签名：影子写成字面量，变量写成 $名字，其余 操作码(字段;输入)；回调参数槽里的影子写成 ⟨参数⟩ */
const sig = (blocks, id) => {
    const b = blocks[id];
    if (!b) return '∅';
    if (b.shadow) {
        const value = Object.values(b.fields)[0]?.value;
        if (!Object.keys(b.fields).length) return `⟨${b.opcode.replace(P, '')}⟩`;
        return b.opcode === 'text' ? JSON.stringify(value) : b.opcode === 'math_number' ? `${value}n` : `${b.opcode}:${value}`;
    }
    if (b.opcode === 'data_variable') return `$${b.fields.VARIABLE.value}`;
    if (b.opcode === 'data_listcontents') return `@${b.fields.LIST.value}`;
    const stack = next => {
        const out = [];
        for (let current = next; current && blocks[current]; current = blocks[current].next) out.push(sig(blocks, current));
        return `{${out.join(';')}}`;
    };
    const parts = [...Object.entries(b.fields).sort().map(([k, f]) => `${k}=${f.value}`),
        ...Object.entries(b.inputs).sort().map(([k, i]) => `${k}=${k.startsWith('SUBSTACK') ? stack(i.block) : sig(blocks, i.block)}`)];
    return `${b.opcode.replace(/^(?:test\.moreDataTypes|moreDataTypes|operator)_/, '')}(${parts.join(',')})`;
};
const hatNext = blocks => blocks[Object.values(blocks).find(b => b.opcode === 'event_whenflagclicked').next];
const exprSig = (expression, theSchema = schema) => {
    const blocks = compileOk(wrap(`r = ${expression};`), {}, theSchema).blocks;
    return sig(blocks, hatNext(blocks).inputs.VALUE.block);
};
const stmtSig = (statement, theSchema = schema) => {
    const blocks = compileOk(wrap(statement), {}, theSchema).blocks;
    return sig(blocks, hatNext(blocks).id);
};
/** 脚本体的打印结果（去掉声明和 hat 外壳，一行一句） */
const printOf = (body, style = 'js', theSchema = schema) => {
    const result = compileOk(wrap(body), {}, theSchema);
    const lines = print(result.blocks, style, theSchema, contextOf(result.blocks)).split('\n');
    const start = lines.findIndex(line => line.startsWith('when.flagclicked'));
    return lines.slice(start + 1, lines.lastIndexOf('});')).map(line => line.replace(/^ {4}/, '')).join('\n');
};
/** 数字字面量放进集合 / 列表时的编码：0 + n */
const E = n => `add(NUM1=0n,NUM2=${n}n)`;

let checks = 0;
const test = (name, run) => {
    try { run(); checks++; } catch (error) { console.error(`FAIL ${name}`); throw error; }
};
const section = title => console.log(`-- ${title}`);

// ═════════ 1. schema ═════════
section('schema');
const NEW_BLOCKS = ['equivalent', 'forEachWithObj', 'flat', 'findByProp', 'splitToObj', 'joinObj', 'getPropByPath', 'getByJsonPath', 'merge',
    'getNewSet', 'toSet', 'mergeSet', 'createOrClearSet', 'addToSet', 'removeFromSet', 'listFrom', 'someAll', 'findInList', 'reduceList',
    'mapList', 'sortListByRule', 'allowNegIdx'];
const PARAM_REPORTERS = ['index', 'item', 'accValue', 'curValue', 'valueA', 'valueB', 'forEachKey', 'forEachValue'];
test('the market extension is recognised by its block signature, whatever its dotted id', () => {
    assert.deepEqual(sugarModule.moreDataTypesIds(schema), [ID]);
    assert.deepEqual(sugarModule.moreDataTypesIds(oldSchema), ['moreDataTypes']);
});
test('22 new blocks and 8 parameter reporters, on top of the 57 of the online version', () => {
    const opcodes = Object.keys(schema).filter(opcode => opcode.startsWith(P) && !opcode.includes('_menu_'));
    for (const name of [...NEW_BLOCKS, ...PARAM_REPORTERS]) assert.ok(schema[`${P}${name}`], name);
    for (const name of legacy.blocks.map(block => block.opcode)) assert.ok(schema[`${P}${name}`], `legacy ${name}`);
    // 源码里还有一块 forEachWithList，但它在 getInfo 里是注释掉的：不是积木
    assert.equal(opcodes.length, 57 + NEW_BLOCKS.length + PARAM_REPORTERS.length);
    assert.equal(schema[`${P}forEachWithList`], undefined);
    for (const name of PARAM_REPORTERS) {
        assert.equal(schema[`${P}${name}`].shape, 'reporter', name);
        assert.deepEqual(schema[`${P}${name}`].parameters, [], name);
    }
});
test('callback blocks: parameter slots are binders, the body is a C slot or the lambda input', () => {
    const expected = {
        forEachWithObj: {binders: ['KEY', 'VALUE'], body: 'SUBSTACK', lambda: undefined, shape: 'command'},
        mapList: {binders: ['ITEM', 'IDX'], body: 'EXP', lambda: 'EXP', shape: 'reporter'},
        reduceList: {binders: ['ACC', 'ITEM', 'IDX'], body: 'EXP', lambda: 'EXP', shape: 'reporter'},
        someAll: {binders: ['ITEM', 'IDX'], body: 'CONDITION', lambda: 'CONDITION', shape: 'boolean'},
        findInList: {binders: ['ITEM', 'IDX'], body: 'CONDITION', lambda: 'CONDITION', shape: 'reporter'},
        listFrom: {binders: ['IDX'], body: 'ITEM', lambda: 'ITEM', shape: 'reporter'},
        sortListByRule: {binders: ['A', 'B'], body: 'EXP', lambda: 'EXP', shape: 'command'}
    };
    for (const [name, want] of Object.entries(expected)) {
        const spec = schema[`${P}${name}`];
        assert.equal(spec.shape, want.shape, name);
        assert.equal(spec.lambda, want.lambda, name);
        assert.deepEqual(Object.keys(spec.inputs).filter(key => spec.inputs[key].binder).sort(), [...want.binders].sort(), name);
        for (const key of want.binders) assert.match(spec.inputs[key].shadowOpcode, new RegExp(`^${ID.replace('.', '\\.')}_`), `${name}.${key}`);
    }
    assert.equal(schema[`${P}mapList`].inputs.EXP.type, 'string');
    assert.equal(schema[`${P}someAll`].inputs.CONDITION.type, 'boolean');
    assert.equal(schema[`${P}forEachWithObj`].inputs.KEY.shadowOpcode, `${P}forEachKey`);
    assert.equal(schema[`${P}reduceList`].inputs.ITEM.shadowOpcode, `${P}curValue`);
    // 别的积木没有参数槽，老版本也没有
    for (const [opcode, spec] of Object.entries(schema)) {
        if (!Object.values(spec.inputs).some(input => input.binder)) assert.ok(!(spec.lambda), opcode);
    }
    assert.ok(!Object.values(oldSchema).some(spec => spec.lambda || Object.values(spec.inputs).some(input => input.binder)));
});
test('getNewSet and merge have a dynargs group (merge after B)', () => {
    const set = schema[`${P}getNewSet`].variadic[0];
    assert.equal(set.mutation.count, 'dynargs');
    assert.equal(set.slots.length, 1);
    const merge = schema[`${P}merge`].variadic[0];
    assert.equal(merge.insertAfter, 'B');
    assert.deepEqual(schema[`${P}merge`].parameters, ['A', 'B']);
    assert.deepEqual(schema[`${P}getNewSet`].parameters, []);
});
test('IMG image arguments never reach the DSL', () => {
    for (const [opcode, spec] of Object.entries(schema)) {
        if (!opcode.startsWith(P)) continue;
        assert.ok(!('IMG' in spec.inputs) && !(spec.parameters ?? []).includes('IMG'), opcode);
    }
});
test('menus of the new blocks are fields with their options', () => {
    assert.deepEqual(schema[`${P}someAll`].fields.TYPE.options, ['some', 'all']);
    assert.deepEqual(schema[`${P}findInList`].fields.TYPE.options, ['f', 'l', 'all']);
    assert.deepEqual(schema[`${P}findInList`].fields.MENU.options, ['value', 'idx']);
    assert.deepEqual(schema[`${P}mergeSet`].fields.OP.options, ['union', 'intersec', 'diff']);
    assert.ok(schema[`${P}checkType`].fields.TYPE.options.includes('set'));
    assert.deepEqual(schema[`${P}getByJsonPath`].fields.TYPE.options, ['value', 'path', 'pointer', 'parent', 'parentProperty', 'all']);
});

// ═════════ 2. 糖：文字 → 积木结构 ═════════
section('sugar compile');
test('Set literals, conversion and set algebra', () => {
    assert.equal(exprSig('new Set()'), 'getNewSet()');
    assert.equal(exprSig('new Set([1, r, "a", true])'),
        `getNewSet(DYNAMIC_ARGS1=${E(1)},DYNAMIC_ARGS2=$r,DYNAMIC_ARGS3="a",DYNAMIC_ARGS4=getObjFromJson(VALUE="true"))`);
    assert.equal(exprSig('new Set(L)'), 'toSet(VALUE=@L)');
    assert.equal(exprSig('new Set(o.items)'), 'toSet(VALUE=getPropOfObject(NAME_OR_OBJ=$o,PROP="items"))');
    // 多套一层括号的数组字面量是「把这个列表转成集合」，不是集合字面量
    assert.equal(exprSig('new Set(([1, 2]))'), `toSet(VALUE=getObjFromJson(VALUE=${JSON.stringify('[1,2]')}))`);
    assert.equal(exprSig('Set.union(o, p)'), 'mergeSet(OP=union,LIST1=$o,LIST2=$p)');
    assert.equal(exprSig('Set.intersection(o, p)'), 'mergeSet(OP=intersec,LIST1=$o,LIST2=$p)');
    assert.equal(exprSig('Set.difference(o, p)'), 'mergeSet(OP=diff,LIST1=$o,LIST2=$p)');
    assert.equal(stmtSig('o.add(5);'), `addToSet(NAME_OR_OBJ=$o,VALUE=${E(5)})`);
    assert.equal(stmtSig('o.add("5");'), 'addToSet(NAME_OR_OBJ=$o,VALUE="5")');
    assert.equal(stmtSig('o.delete(r);'), 'removeFromSet(NAME_OR_OBJ=$o,VALUE=$r)');
    assert.equal(exprSig('o.has(r)'), 'ifObjectPropExist(NAME_OR_OBJ=$o,PROP=$r)');
    assert.equal(exprSig('size(o)'), 'sizeOfObject(NAME_OR_OBJ=$o)');
    assert.equal(exprSig('isSet(o)'), 'checkType(TYPE=set,VALUE=$o)');
    assert.equal(exprSig('typeof new Set()'), 'typeOf(VALUE=getNewSet())');
});
test('plain functions and methods of the other new reporters', () => {
    assert.equal(exprSig('equivalent(o, 5)'), `equivalent(A=$o,B=${E(5)})`);
    assert.equal(exprSig('o.flat(2)'), 'flat(DEPTH=2n,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('o.flat()'), 'flat(DEPTH=1n,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('o.findByProp("name", "a")'), 'findByProp(MENU=value,KEY="name",NAME_OR_OBJ=$o,VALUE="a")');
    assert.equal(exprSig('o.findIndexByProp("score", 90)'), `findByProp(MENU=idx,KEY="score",NAME_OR_OBJ=$o,VALUE=${E(90)})`);
    assert.equal(exprSig('"a=1,b=2".splitToObj("=", ",")'), 'splitToObj(CH1="=",CH2=",",STR="a=1,b=2")');
    assert.equal(exprSig('s.splitToObj("=", ",")'), 'splitToObj(CH1="=",CH2=",",STR=$s)');
    assert.equal(exprSig('o.joinObj("=", ",")'), 'joinObj(CH1="=",CH2=",",OBJ=$o)');
    assert.equal(exprSig('getPath(o, ["a", "b"])'), `getPropByPath(OBJ=$o,PATH=getObjFromJson(VALUE=${JSON.stringify('["a","b"]')}))`);
    assert.equal(exprSig('jsonPath(o, "$..x")'), 'getByJsonPath(TYPE=value,OBJ=$o,PATH="$..x")');
    assert.equal(exprSig('jsonPath(o, "$..x", "path")'), 'getByJsonPath(TYPE=path,OBJ=$o,PATH="$..x")');
    assert.equal(exprSig('merge(o, p)'), 'merge(A=$o,B=$p)');
    assert.equal(exprSig('merge(o, p, q, 1)'), 'merge(A=$o,B=$p,DYNAMIC_ARGS1=$q,DYNAMIC_ARGS2="1")');
    assert.equal(stmtSig('ads.negativeIndex(true);'), 'allowNegIdx(ON=test.moreDataTypes_menu_ON_OFF:on)');
});
test('callbacks: map / reduce / some / every / find* / sort / list', () => {
    assert.equal(exprSig('o.map((item, index) => item * 2)'),
        'mapList(EXP=multiply(NUM1=item(),NUM2=2n),IDX=⟨index⟩,ITEM=⟨item⟩,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('o.map((item) => 5)'), `mapList(EXP=${E(5)},IDX=⟨index⟩,ITEM=⟨item⟩,NAME_OR_OBJ=$o)`);
    assert.equal(exprSig('o.map(() => "x")'), 'mapList(EXP="x",IDX=⟨index⟩,ITEM=⟨item⟩,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('o.reduce((acc, cur, index) => acc + cur, 0)'),
        `reduceList(ACC=⟨accValue⟩,ACC0=${E(0)},EXP=add(NUM1=accValue(),NUM2=curValue()),IDX=⟨index⟩,ITEM=⟨curValue⟩,NAME_OR_OBJ=$o)`);
    assert.equal(exprSig('o.some((item) => item > 1)'),
        'someAll(TYPE=some,CONDITION=gt(OPERAND1=item(),OPERAND2="1"),IDX=⟨index⟩,ITEM=⟨item⟩,NAME_OR_OBJ=$o)');
    assert.ok(exprSig('o.every((item) => item > 1)').startsWith('someAll(TYPE=all,CONDITION='));
    const find = (method, menu, type) => {
        const text = exprSig(`o.${method}((item) => item > 1)`);
        assert.equal(text, `findInList(MENU=${menu},TYPE=${type},CONDITION=gt(OPERAND1=item(),OPERAND2="1"),IDX=⟨index⟩,ITEM=⟨item⟩,NAME_OR_OBJ=$o)`);
    };
    find('find', 'value', 'f');
    find('findLast', 'value', 'l');
    find('filter', 'value', 'all');
    find('findIndex', 'idx', 'f');
    find('findLastIndex', 'idx', 'l');
    find('findIndexes', 'idx', 'all');
    assert.equal(stmtSig('o.sort((a, b) => a - b);'), 'sortListByRule(A=⟨valueA⟩,B=⟨valueB⟩,EXP=subtract(NUM1=valueA(),NUM2=valueB()),NAME_OR_OBJ=$o)');
    assert.equal(stmtSig('o.sort();'), 'opList(OP=asc,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('list(3, (n) => n * 2)'), 'listFrom(IDX=⟨index⟩,ITEM=multiply(NUM1=index(),NUM2=2n),N=3n)');
    assert.equal(exprSig('list(3, 0)'), `createListWithLength(N=3n,VALUE=${E(0)})`.replace(`VALUE=${E(0)}`, `VALUE=${E(0)}`));
});
test('for...of is the loop block: a key and a value slot, the body is its C slot', () => {
    assert.equal(stmtSig('for (const [k, v] of Object.entries(o)) { r = k; }'),
        'forEachWithObj(KEY=⟨forEachKey⟩,NAME_OR_OBJ=$o,SUBSTACK={data_setvariableto(VARIABLE=r,VALUE=forEachKey())},VALUE=⟨forEachValue⟩)');
    assert.equal(stmtSig('for (const v of o) { r = v; }'),
        'forEachWithObj(KEY=⟨forEachKey⟩,NAME_OR_OBJ=$o,SUBSTACK={data_setvariableto(VARIABLE=r,VALUE=forEachValue())},VALUE=⟨forEachValue⟩)');
    assert.equal(stmtSig('for (const v of o) { }'), 'forEachWithObj(KEY=⟨forEachKey⟩,NAME_OR_OBJ=$o,SUBSTACK={},VALUE=⟨forEachValue⟩)');
    // 遍历的是一个表达式：Object.keys(o) 是 getAllProperties 积木，v 就是每个键
    assert.equal(stmtSig('for (const k of Object.keys(o)) { r = k; }').slice(0, 60),
        'forEachWithObj(KEY=⟨forEachKey⟩,NAME_OR_OBJ=getAllProperties(NAME_OR_OBJ=$o,OPTION=keys)'.slice(0, 60));
    // 只写键：[k] 绑定键槽
    assert.equal(stmtSig('for (const [k] of Object.entries(o)) { r = k; }'),
        'forEachWithObj(KEY=⟨forEachKey⟩,NAME_OR_OBJ=$o,SUBSTACK={data_setvariableto(VARIABLE=r,VALUE=forEachKey())},VALUE=⟨forEachValue⟩)');
    // 块式回调写法同一块积木
    assert.equal(stmtSig(`${ID}.forEachWithObj(o, (key, value) => { r = value; });`),
        'forEachWithObj(KEY=⟨forEachKey⟩,NAME_OR_OBJ=$o,SUBSTACK={data_setvariableto(VARIABLE=r,VALUE=forEachValue())},VALUE=⟨forEachValue⟩)');
});

// ═════════ 3. 积木 → 文字：打印、往返 ═════════
section('print and round trip');
/** [源码, 打印出来的样子（和源码一样就不写）] */
const CANONICAL = [
    ['o = new Set();'], ['o = new Set([1, "a", r, true]);'], ['o = new Set(L);'], ['o = new Set(([1, 2]));'], ['o = new Set(o.items);'],
    ['o = Set.union(p, q);'], ['o = Set.intersection(p, q);'], ['o = Set.difference(p, q);'],
    ['o.add(5);'], ['o.add("5");'], ['o.delete(r);'], ['r = o.has("a");'], ['r = size(new Set([1]));'], ['r = isSet(o);'], ['r = typeof o;'],
    ['if (equivalent(o, p)) {\n    r = 1;\n}'], ['r = equivalent(o, 5);'],
    ['r = o.flat(2);'], ['r = o.flat();', 'r = o.flat(1);'],
    ['r = o.findByProp("name", "a");'], ['r = o.findIndexByProp("score", 90);'],
    ['o = "a=1,b=2".splitToObj("=", ",");'], ['o = s.splitToObj("=", ",");'], ['r = o.joinObj("=", ",");'],
    ['r = getPath(o, ["a", "b"]);'], ['r = getPath(o, p);'],
    ['r = jsonPath(o, "$..x");'], ['r = jsonPath(o, "$..x", "path");'], ['r = jsonPath(o, "$..x", "value");', 'r = jsonPath(o, "$..x");'],
    ['o = merge(p, q);'], ['o = merge(p, q, o, 1);'],
    ['ads.negativeIndex(true);'], ['ads.negativeIndex(false);'],
    ['r = o.map((item, index) => item * 2);'], ['r = o.map((item) => 5);', 'r = o.map((item, index) => 5);'],
    ['r = o.map((item, index) => "x");'], ['r = o.map((item, index) => true);'], ['r = o.map((item, index) => ({ a: item }));'],
    ['r = o.map((item, index) => p.reduce((acc, item2, index2) => acc + item2 + item, 0));'],
    ['r = o.reduce((acc, item, index) => acc + item, 0);'], ['r = o.reduce((acc, item, index) => `${acc}${item}`, "");'],
    ['r = o.reduce((acc, item, index) => acc + index, { a: 1 });'],
    ['if (o.some((item, index) => item > 1)) {\n    r = 1;\n}'], ['r = o.every((item, index) => item > 1);'],
    ['r = o.find((item, index) => item > 1);'], ['r = o.findLast((item, index) => item > 1);'], ['r = o.filter((item, index) => item > 1);'],
    ['r = o.findIndex((item, index) => item > 1);'], ['r = o.findLastIndex((item, index) => item > 1);'], ['r = o.findIndexes((item, index) => item > 1);'],
    ['o.sort((a, b) => a - b);'], ['o.sort();'], ['o.sort((a, b) => b.n - a.n);', 'o.sort((a, b) => b.n - a.n);'],
    ['r = list(3, (index) => index * 2);'], ['r = list(3, 0);'], ['r = list(3, (index) => ({ i: index }));'],
    ['for (const value of o) {\n    r = value;\n}'], ['for (const [key, value] of Object.entries(o)) {\n    r = key;\n    p += value;\n}'],
    ['for (const value of o) {}'], ['for (const value of Object.keys(o)) {\n    r = value;\n}'],
    ['for (const [key, value] of Object.entries(Object.entries(o))) {\n    r = key;\n}'],
    ['for (const value of o) {\n    for (const value2 of value) {\n        r = value2;\n    }\n}'],
    ['for (const value of o) {\n    r = o.map((item, index) => item + value);\n}'],
    ['for (const [key, value] of Object.entries(o)) {\n    if (value > 2) {\n        break;\n    }\n    r = key;\n}'],
    ['for (const value of o) {\n    if (value == 1) {\n        continue;\n    }\n    r = value;\n}'],
    ['while (true) {\n    for (const value of o) {\n        break;\n    }\n}', 'control.forever(() => {\n    for (const value of o) {\n        break;\n    }\n});'],
    ['for (let i = 1; i <= size(o); i++) {\n    for (const value of o) {\n        r = value;\n    }\n}'],
    ['for (const [key] of Object.entries(o)) {\n    r = key;\n}', 'for (const [key, value] of Object.entries(o)) {\n    r = key;\n}']
];
test('every sugar prints as the text it came from (js style), and round trips in both styles', () => {
    for (const [source, printed] of CANONICAL) {
        const text = printOf(source);
        assert.equal(text, printed ?? source, source);
        roundTripSource(wrap(source), source);
    }
});
test('callbacks print as plain block calls in blocks style', () => {
    const text = printOf('r = o.map((item, index) => item * 2);\nfor (const [key, value] of Object.entries(o)) {\n    r = key;\n}', 'blocks');
    assert.match(text, /data\.set\(r, test\.moreDataTypes\.mapList\(o, \(item, index\) => operator\.multiply\(item, 2\)\)\);/);
    assert.match(text, /test\.moreDataTypes\.forEachWithObj\(o, \(key, value\) => \{\n {4}data\.set\(r, key\);\n\}\);/);
    // 糖不写：集合、遍历都是块式
    const sets = printOf('o = new Set([1]);\no.add(2);\nr = o.has(2);', 'blocks');
    assert.match(sets, /test\.moreDataTypes\.getNewSet\(\[/);
    assert.match(sets, /test\.moreDataTypes\.addToSet\(o, operator\.add\(0, 2\)\);/);
    assert.ok(!/new Set|\bo\.add\(/.test(sets), sets);
});
test('callback parameter names avoid variables, other parameters and the namespaces', () => {
    const names = ['item', 'index', 'key', 'value', 'a', 'b', 'acc', 'test', 'Set'];
    const declare = names.map(name => `const ${name === 'Set' ? 'SetVar' : name} = stage.variable("${name}", 0);`).join('\n');
    const program = body => `${declare}\nconst o = stage.variable("o", 0);\nconst r = stage.variable("r", 0);\nwhen.flagclicked(() => {\n${body}\n});`;
    const source = program('r = o.map((m, n) => m + item + index);\nfor (const [k, v] of Object.entries(o)) { r = k + value + key + v + a; }\n' +
        'o.sort((x, y) => x - y + b);\nr = o.reduce((s, c, n) => s + c + acc + test, 0);');
    const result = compileOk(source);
    const text = print(result.blocks, 'js', schema, contextOf(result.blocks));
    // 变量只在回调体里第一次出现时，形参先占名字、变量改叫 xxx2；形参的名字不撞变量
    assert.match(text, /o\.map\(\(item, index\) => item \+ item2 \+ index2\)/);
    assert.match(text, /for \(const \[key, value\] of Object\.entries\(o\)\)/);
    assert.match(text, /o\.sort\(\(a2, b\) => a2 - b \+ b2\)/);
    roundTrip(result.blocks, 'names');
    // 变量先在前面的脚本里出现：形参改名
    const earlier = compileOk(program('r = item + index + key + value + a + b + acc;\nr = o.map((m, n) => m + n);\nfor (const [k, v] of Object.entries(o)) { r = k + v; }\n' +
        'o.sort((x, y) => x - y);\nr = o.reduce((s, c, n) => s + c, 0);'));
    const earlierText = print(earlier.blocks, 'js', schema, contextOf(earlier.blocks));
    assert.match(earlierText, /o\.map\(\(item2, index2\) => item2 \+ index2\)/);
    assert.match(earlierText, /for \(const \[key2, value2\] of Object\.entries\(o\)\)/);
    assert.match(earlierText, /o\.sort\(\(a2, b2\) => a2 - b2\)/);
    assert.match(earlierText, /o\.reduce\(\(acc2, item2, index2\) => acc2 \+ item2, 0\)/);
    roundTrip(earlier.blocks, 'names after');
});
test('a parameter reporter outside any callback stays a block call', () => {
    const text = printOf('r = test.moreDataTypes.item();\nr = test.moreDataTypes.forEachKey();\nr = o.map((item, index) => test.moreDataTypes.forEachValue());');
    assert.match(text, /r = test\.moreDataTypes\.item\(\);/);
    assert.match(text, /r = test\.moreDataTypes\.forEachKey\(\);/);
    assert.match(text, /o\.map\(\(item, index\) => test\.moreDataTypes\.forEachValue\(\)\)/);
    roundTripSource(wrap('r = test.moreDataTypes.item();\nr = o.map((item, index) => test.moreDataTypes.forEachValue());'));
});
test('a callback inside another reads the nearest parameter of the same block', () => {
    // 里层 map 重新绑定了 item：里层体里的 item 块读的是里层的值；打印回来写成里层的形参
    const blocks = compileOk(wrap('r = o.map((a, i) => o.map((b) => b));')).blocks;
    roundTrip(blocks, 'nested');
    // 里层没有重新绑定的块，外层形参照常看得见：reduce 绑定的是 accValue / curValue / index，map 的 item 还是 map 的
    const mixed = compileOk(wrap('r = o.map((a, i) => p.reduce((acc, cur) => acc + cur + a, 0));')).blocks;
    roundTrip(mixed, 'mixed');
    assert.equal(codes(wrap('r = o.map((a, i) => p.some((b, j) => b > a));')).join(), 'E_PARAM_SHADOWED');
});

// ═════════ 4. 回调形参的规则和报错 ═════════
section('callback parameters');
test('parameters are only valid inside their callback, and bind in order', () => {
    assert.deepEqual(codes(wrap('r = o.map((item) => item);\nr = item;')), ['E_UNKNOWN_VAR']);
    assert.deepEqual(codes(wrap('for (const v of o) { r = v; }\nr = v;')), ['E_UNKNOWN_VAR']);
    // 形参不能赋值
    assert.deepEqual(codes(wrap('for (const v of o) { v = 1; }')), ['E_ASSIGN_PARAM']);
    // 少写形参：后面的槽用默认影子
    roundTripSource(wrap('r = o.reduce((acc) => acc, 0);'));
    // 一个形参也不写：回调体不引用槽
    assert.equal(exprSig('o.reduce(() => 1, 0)').includes('ACC=⟨accValue⟩'), true);
    // 具名写法、第二个参数的回调、块式写法
    const named = `${ID}.mapList({NAME_OR_OBJ: o, EXP: (item) => item});`;
    const second = `${ID}.mapList({NAME_OR_OBJ: o}, (item) => item);`;
    const positional = `${ID}.mapList(o, (item) => item);`;
    const reference = canon(compileOk(wrap(`r = ${positional.slice(0, -1)};`)).blocks);
    for (const form of [named, second, positional]) {
        const blocks = compileOk(wrap(`r = ${form.slice(0, -1)};`)).blocks;
        assert.deepEqual(canon(blocks), reference, form);
    }
    // 老写法：每个槽都写出来（参数槽写成那块积木自己的调用）
    const legacy = compileOk(wrap(`r = ${ID}.mapList(o, ${ID}.item(), ${ID}.index(), "thing");`)).blocks;
    assert.equal(sig(legacy, hatNext(legacy).inputs.VALUE.block), 'mapList(EXP="thing",IDX=⟨index⟩,ITEM=⟨item⟩,NAME_OR_OBJ=$o)');
});
test('wrong callbacks are explained', () => {
    const one = (source, code, pattern) => {
        const found = diagnostics(wrap(source));
        assert.equal(found[0]?.code, code, `${source}\n${JSON.stringify(found)}`);
        if (pattern) assert.match(`${found[0].message} ${found[0].fix ?? ''}`, pattern, source);
    };
    one('r = o.map(5);', 'E_JS_EXPR', /takes a callback/);
    one('r = o.map((a, b, c) => a);', 'E_HAT_PARAMS', /2 callback parameter/);
    one('r = o.map((item) => { r = 1; });', 'E_SLOT_TYPE', /expression/);
    one(`${ID}.forEachWithObj(o, (k, v) => 5);`, 'E_SLOT_TYPE', /\{ \.\.\. \} body/);
    one('for (const [a, b, c] of Object.entries(o)) { }', 'E_UNSUPPORTED');
    one('for (const [a, b] of o) { }', 'E_UNSUPPORTED', /Object\.entries/);
    one('for (x of o) { }', 'E_UNSUPPORTED');
    one('for (const x in o) { }', 'E_UNSUPPORTED');
    one('r = o.some(1, 2);', 'E_JS_EXPR');
    one('o.sort((a, b) => a - b, 1);', 'E_JS_EXPR');
    one('r = new Set(1, 2);', 'E_JS_EXPR');
    one('r = new Set([...L]);', 'E_JS_EXPR');
    one('r = jsonPath(o, "$", p);', 'E_JS_EXPR');
    one('r = Set.bogus(o, p);', 'E_JS_EXPR');
    // 非 hat、没有参数槽的积木的回调不收形参
    one('control.repeat(3, (i) => {});', 'E_JS_EXPR', /takes no parameters/);
    // 表达式体的回调只给有 lambda 体的积木
    one('control.repeat(3, () => 1);', 'E_JS_EXPR', /Arrow body must be a block/);
    one(`r = ${ID}.mapList(o, (x) => x, 1);`, 'E_SLOT_TYPE', /last argument/);
    assert.equal(diagnostics(wrap(`r = ${ID}.mapList(o, (x) => x, 1);`)).length, 1, 'one error, not one per pass');
});
test('an outer parameter hidden by an inner callback of the same block is an error', () => {
    // 里层没写形参的槽也算：reduce 有 index 槽，写 (acc, cur) 时它照样在运行时定义 index
    const hidden = diagnostics(wrap('r = o.map((row, k) => row.reduce((acc, cur) => acc + cur + k, 0));'));
    assert.deepEqual(hidden.map(item => item.code), ['E_PARAM_SHADOWED']);
    assert.match(hidden[0].message, /the IDX slot of test.moreDataTypes.reduceList/);
    const found = diagnostics(wrap('r = o.map((a, i) => o.map((b) => a * 10 + b));'));
    assert.deepEqual(found.map(item => item.code), ['E_PARAM_SHADOWED']);
    assert.match(found[0].message, /a is a parameter of an outer callback/);
    assert.match(found[0].fix, /variable/);
    // 复制到变量里就行
    roundTripSource(wrap('r = o.map((a, i) => 1);'));
    assert.deepEqual(codes(wrap('r = o.map((a, i) => o.map((b) => b));')), []);
    // 同名形参（里层盖住外层）不是这个错：写的就是里层
    assert.deepEqual(codes(wrap('r = o.map((a, i) => o.map((a) => a));')), []);
});
test('break and continue in the loop block warn about compile mode', () => {
    const body = 'for (const v of o) {\n    if (v > 1) {\n        break;\n    }\n}';
    const loopWarnings = source => warnings(wrap(source)).map(item => item.code).filter(code => code !== 'W_GANDI_ONLY');
    assert.deepEqual(loopWarnings(body), ['W_FOREACH_BREAK']);
    assert.deepEqual(loopWarnings('for (const v of o) {\n    if (v > 1) {\n        continue;\n    }\n}'), ['W_FOREACH_BREAK']);
    // 嵌套的核心循环自己接住 break
    assert.deepEqual(loopWarnings('for (const v of o) {\n    while (r < 3) {\n        r += 1;\n        if (r == 2) {\n            break;\n        }\n    }\n}'), []);
    assert.deepEqual(loopWarnings('for (const v of o) { r = v; }'), []);
});

// ═════════ 5. 带点的扩展 id ═════════
section('dotted extension id');
test('blocks style names the block with the id as a member chain', () => {
    const text = printOf('o = new Set([1]);\nr = o.map((item) => item);', 'blocks');
    assert.match(text, /test\.moreDataTypes\.getNewSet\(/);
    assert.match(text, /test\.moreDataTypes\.mapList\(/);
    // 块式、糖：两种写法是同一块积木
    const block = canon(compileOk(wrap(`r = ${ID}.getNewSet([1, 2]);`)).blocks);
    const sugar = canon(compileOk(wrap('r = new Set([1, 2]);')).blocks);
    assert.ok(JSON.stringify(block).includes('test.moreDataTypes_getNewSet'));
    assert.deepEqual(block.map(item => item.op), sugar.map(item => item.op));
});
test('a variable named like the namespace root is renamed in both styles', () => {
    const declared = 'const test = stage.variable("test", 0);\nconst o = stage.variable("o", 0);\nwhen.flagclicked(() => {\n    test = new Set([1]);\n    o = test.has(1);\n});';
    const result = compileOk(declared);
    for (const style of STYLES) {
        const text = print(result.blocks, style, schema, contextOf(result.blocks));
        assert.match(text, /const test2 = (?:stage|sprite)\.variable\("test", 0\)/, style);
    }
    roundTrip(result.blocks, 'test variable');
});
test('a declared variable named like the namespace root is a variable, so the chain is an object path', () => {
    const blocks = compileOk('const test = stage.variable("test", 0);\nwhen.flagclicked(() => {\n    test.moreDataTypes.push(1);\n});').blocks;
    assert.equal(sig(blocks, hatNext(blocks).id), `addItemToList2(OP=add,DYNAMIC_ARGS1="moreDataTypes",NAME_OR_OBJ=$test,VALUE=${E(1)})`);
    // 没声明时（项目里隐式的同名变量不算），点链是扩展调用
    assert.deepEqual(codes('when.flagclicked(() => {\n    looks.say(test.moreDataTypes.getNewSet());\n});'), []);
});
test('every sugar works for the dotted id, and for ids with no dot (online / dev)', () => {
    for (const id of ['moreDataTypes', 'test', ID, 'a.b.c', 'my-ext']) {
        // 积木里的 shadowType 写着扩展自己的 id（`${extensionId}_item`）：换 id 要一起换
        const blocks = JSON.parse(JSON.stringify(market.blocks).replaceAll(`"${P}`, `"${id}_`));
        const other = schemaFor([{id, blocks, menus: market.menus}]);
        for (const [source] of CANONICAL.filter((_, index) => index % 2 === 0)) {
            const result = compileOk(wrap(source), {}, other);
            assert.ok(id === ID || Object.values(result.blocks).every(block => !block.opcode.startsWith(P)), id);
            roundTrip(result.blocks, `${id}: ${source}`, other);
        }
    }
});

// ═════════ 6. 旧版（moreDataTypes，57 块）不认新写法 ═════════
section('online version');
test('the 57-block version rejects the new spellings and keeps the old ones', () => {
    const one = (source, code) => assert.ok(codes(wrap(source), oldSchema).includes(code), `${source} ${codes(wrap(source), oldSchema)}`);
    one('r = new Set();', 'E_JS_EXPR');
    // 积木不在的集市版写法：报缺的是集市版，不是只说 o_add 这个操作码不存在
    one('o.add(1);', 'E_MDT_MISSING');
    one('r = o.map((item) => item);', 'E_MDT_MISSING');
    one('r = isSet(o);', 'E_MDT_MISSING');
    one('r = merge(o, p);', 'E_MDT_MISSING');
    one('r = Set.union(o, p);', 'E_JS_EXPR');
    one('ads.negativeIndex(true);', 'E_JS_EXPR');
    one('for (const v of o) { }', 'E_UNSUPPORTED');
    one('r = list(3, (n) => n);', 'E_JS_EXPR');
    // 老写法照常；`o.sort()` 仍是升序排序，`o.sort(回调)` 在旧版里不存在
    assert.deepEqual(codes(wrap('o.sort(); r = o.has("a"); o.push(1); r = list(3, 0);'), oldSchema), []);
    one('o.sort((a, b) => a - b);', 'E_JS_EXPR');
    // 两个版本的 opcode 前缀不同：同一份文字用哪个前缀编，看作品里装的是哪个
    const a = compileOk(wrap('r = o.has("a");'), {}, oldSchema).blocks;
    const b = compileOk(wrap('r = o.has("a");')).blocks;
    assert.ok(Object.values(a).some(block => block.opcode === 'moreDataTypes_ifObjectPropExist'));
    assert.ok(Object.values(b).some(block => block.opcode === `${P}ifObjectPropExist`));
});

// ═════════ 7. 帮助、编译配置 ═════════
section('help and compile profile');
test('block help lists every new block with an example that compiles', () => {
    const decl = ['o', 'p', 'q', 'r', 's', 'a', 'b', 'c', 'L'].map(name => `const ${name} = stage.variable("${name}", 0);`).join('\n');
    for (const name of [...NEW_BLOCKS, ...PARAM_REPORTERS]) {
        const entry = getBlocksHelp(`${P}${name}`, schema, 3).find(item => item.opcode === `${P}${name}`);
        assert.ok(entry, name);
        // 块式调用：能编（缺变量名、占位的报别的错不算：只看没有语法 / 未知积木错误）
        for (const text of [entry.example, entry.blockCall].filter(Boolean)) {
            const found = compileDsl(`${decl}\nconst myList = sprite.list("myList", []);\nwhen.flagclicked(() => {\n${text}\n});`, {schema, autoLayout: false});
            const bad = found.diagnostics.filter(item => ['E_PARSE', 'E_UNKNOWN_BLOCK', 'E_JS_EXPR', 'E_HAT_PARAMS', 'E_UNSUPPORTED'].includes(item.code));
            assert.deepEqual(bad, [], `${name}: ${text}`);
        }
    }
    const map = getBlocksHelp(`${P}mapList`, schema, 3).find(item => item.opcode === `${P}mapList`);
    assert.match(map.blockCall, /test\.moreDataTypes\.mapList\("list", \(item, index\) => "thing"\);/);
    assert.equal(map.example, 'L = o.map((item, index) => item * 2);');
    const each = getBlocksHelp(`${P}forEachWithObj`, schema, 3).find(item => item.opcode === `${P}forEachWithObj`);
    assert.match(each.blockCall, /test\.moreDataTypes\.forEachWithObj\("list\/object\/set", \(key, value\) => \{\}\);/);
    for (const [suffix, example] of Object.entries(sugarSyntax.MARKET_SUGAR_EXAMPLES)) {
        const names = ['o', 'a', 'b', 'c', 'r', 's', 'L'].map(name => `const ${name} = stage.variable("${name}", 0);`).join('\n');
        const found = compileDsl(`${names}\nwhen.flagclicked(() => {\n${example}\n});`, {schema, autoLayout: false});
        assert.deepEqual(found.diagnostics, [], `${suffix}: ${example}`);
    }
});
test('the compile profile declares sync only for blocks that never yield', () => {
    {
        const profile = profileModule.marketProfile;
        assert.equal(profile.id, ID);
        for (const name of ['equivalent', 'flat', 'findByProp', 'splitToObj', 'joinObj', 'getPropByPath', 'getByJsonPath', 'merge', 'getNewSet', 'toSet',
            'mergeSet', 'createOrClearSet', 'addToSet', 'removeFromSet', 'allowNegIdx', 'getPropOfObject', 'setPropOfObject', 'getNewList']) {
            assert.deepEqual(profile.blocks[name], {sync: true}, name);
        }
        // 会让出的：lambda 积木、循环；参数 reporter 只读线程上的参数栈
        for (const name of ['mapList', 'reduceList', 'someAll', 'findInList', 'listFrom', 'sortListByRule', 'forEachWithObj', ...PARAM_REPORTERS]) {
            assert.equal(profile.blocks[name], undefined, name);
        }
        // 没有 fast 替身：替身是对着线上版源码写的，集市版的哈希对不上
        assert.ok(Object.values(profile.blocks).every(item => !item.fast));
        // 每一块声明了 sync 的积木都在 schema 里
        for (const name of Object.keys(profile.blocks)) assert.ok(schema[`${P}${name}`], name);
    }
});

// ═════════ 8. 任意积木上的回调形参（合成扩展：C 型积木 + hat 参数椭圆 / lambda） ═════════
section('callback parameters on any block');
const cbxBlocks = [
    {opcode: 'loopWith', blockType: 'loop', text: 'repeat [TIMES] giving [CURRENT]', branchCount: 1,
        arguments: {TIMES: {type: 'number', defaultValue: 3}, CURRENT: {type: 'ccw_hat_parameter'}}},
    {opcode: 'eachOf', blockType: 'conditional', text: 'for each [ITEM] at [POS] of [LIST]', branchCount: 1,
        arguments: {LIST: {type: 'string', defaultValue: 'list'}, ITEM: {type: 'ccw_hat_parameter'}, POS: {type: 'ccw_hat_parameter'}}},
    {opcode: 'pick', blockType: 'reporter', text: 'pick [ITEM] of [LIST] where [WHERE]', lambdaInput: 'WHERE',
        arguments: {LIST: {type: 'string', defaultValue: 'list'}, ITEM: {type: 'ccw_hat_parameter'}, WHERE: {type: 'Boolean'}}},
    {opcode: 'plain', blockType: 'conditional', text: 'if [COND]', branchCount: 1, arguments: {COND: {type: 'Boolean'}}}
];
const cbx = schemaFor([{id: 'cbx', blocks: cbxBlocks}]);
const cbxWrap = body => `${HEAD}when.flagclicked(() => {\n${body}\n});`;
const cbxOk = (body, label = body) => {
    const result = compileOk(cbxWrap(body), {}, cbx);
    roundTrip(result.blocks, label, cbx);
    return result;
};
test('hat-parameter slots on C blocks and lambdas bind callback parameters', () => {
    assert.equal(cbx.cbx_loopWith.inputs.CURRENT.hatParam, true);
    const loop = compileOk(cbxWrap('cbx.loopWith(3, (n) => {\n    r = n;\n});'), {}, cbx).blocks;
    assert.equal(sig(loop, hatNext(loop).id),
        'cbx_loopWith(CURRENT=ccw_hat_parameter:CURRENT,SUBSTACK={data_setvariableto(VARIABLE=r,VALUE=ccw_hat_parameter(VALUE=CURRENT))},TIMES=3n)');
    const each = compileOk(cbxWrap('cbx.eachOf(L, (item, pos) => {\n    r = pos + item;\n});'), {}, cbx).blocks;
    const eachBlock = Object.values(each).find(block => block.opcode === 'cbx_eachOf');
    assert.deepEqual(Object.keys(eachBlock.inputs).sort(), ['ITEM', 'LIST', 'POS', 'SUBSTACK']);
    assert.equal(each[eachBlock.inputs.ITEM.block].fields.VALUE.value, 'ITEM');
    assert.equal(each[eachBlock.inputs.POS.block].fields.VALUE.value, 'POS');
    // 体里的引用是普通的 ccw_hat_parameter，字是椭圆里的参数名
    const refs = Object.values(each).filter(block => block.opcode === 'ccw_hat_parameter' && !block.shadow);
    assert.deepEqual(refs.map(block => block.fields.VALUE.value).sort(), ['ITEM', 'POS']);
    const pick = compileOk(cbxWrap('r = cbx.pick(L, (x) => x > 1);'), {}, cbx).blocks;
    const pickBlock = Object.values(pick).find(block => block.opcode === 'cbx_pick');
    assert.equal(pick[pickBlock.inputs.WHERE.block].opcode, 'operator_gt');
    assert.equal(pick[pickBlock.inputs.ITEM.block].fields.VALUE.value, 'ITEM');
});
test('callback parameters of C blocks and lambdas print back and round trip', () => {
    const programs = [
        ['cbx.loopWith(3, (CURRENT) => {\n    r = CURRENT;\n});'], ['cbx.loopWith(3, () => {});', 'cbx.loopWith(3, (CURRENT) => {});'],
        ['cbx.eachOf(L, (ITEM, POS) => {\n    r = POS + ITEM;\n});'], ['r = cbx.pick(L, (ITEM) => ITEM > 1);'],
        ['cbx.eachOf(L, (ITEM, POS) => {\n    cbx.loopWith(2, (CURRENT) => {\n        r = ITEM + CURRENT + POS;\n    });\n});'],
        ['r = cbx.pick(L, (ITEM) => ITEM == r);'], ['cbx.plain(true, () => {\n    r = 1;\n});', 'cbx.plain(true, () => {\n    r = 1;\n});']
    ];
    for (const [source, printed] of programs) {
        const result = compileOk(cbxWrap(source), {}, cbx);
        assert.equal(printOf(source, 'js', cbx), printed ?? source, source);
        roundTrip(result.blocks, source, cbx);
    }
});
test('forms of the same callback block: named, second-argument callback, full positional', () => {
    const reference = canon(compileOk(cbxWrap('cbx.eachOf(L, (a, b) => {\n    r = a;\n});'), {}, cbx).blocks);
    const same = source => assert.deepEqual(canon(compileOk(cbxWrap(source), {}, cbx).blocks), reference.map(item => item), source);
    // 具名：回调放在回调体输入的键里 / 作第二个参数
    same('cbx.eachOf({LIST: L, SUBSTACK: (a, b) => {\n    r = a;\n}});');
    same('cbx.eachOf({LIST: L}, (a, b) => {\n    r = a;\n});');
    // 老写法：每个参数槽写成默认名的字符串；体里引用写成 ccw.hat_parameter。位置按 arguments 的键序（LIST, ITEM, POS），不是文字里的先后
    same('cbx.eachOf(L, "ITEM", "POS", () => {\n    r = ccw.hat_parameter("ITEM");\n});');
});
test('callback parameters of hat-parameter slots are scoped and errors are explained', () => {
    assert.deepEqual(codes(cbxWrap('cbx.loopWith(3, (n) => { r = n; });\nr = n;'), cbx), ['E_UNKNOWN_VAR']);
    assert.deepEqual(codes(cbxWrap('cbx.loopWith(3, (n) => { n = 1; });'), cbx), ['E_ASSIGN_PARAM']);
    assert.deepEqual(codes(cbxWrap('cbx.loopWith(3, (n, m) => { });'), cbx), ['E_HAT_PARAMS']);
    assert.deepEqual(codes(cbxWrap('cbx.plain(true, (n) => { });'), cbx), ['E_JS_EXPR']);
    assert.deepEqual(codes(cbxWrap('r = cbx.pick(L, (n) => { r = 1; });'), cbx), ['E_SLOT_TYPE']);
});
/** 积木表里用到的某个变量字段（盖在槽上的变量积木要用同一个变量，不能凭空造一个同名的） */
const anyVariable = blocks => ({...Object.values(blocks).find(block => block.fields.VARIABLE)?.fields.VARIABLE});
/** 删掉一个积木和它下面的一切（输入、下一块）：改形状的时候不留没人引用的孤儿 */
const removeTree = (blocks, id) => {
    const block = id ? blocks[id] : undefined;
    if (!block) return;
    delete blocks[id];
    for (const input of Object.values(block.inputs)) {
        removeTree(blocks, input.block);
        removeTree(blocks, input.shadow);
    }
    removeTree(blocks, block.next);
};
/** 去掉 owner 的输入 name：连里面的积木一起删（不删输入记录本身时 keep = true，只清空） */
const dropInput = (blocks, owner, name, keep = false) => {
    removeTree(blocks, owner.inputs[name].block);
    if (owner.inputs[name].shadow !== owner.inputs[name].block) removeTree(blocks, owner.inputs[name].shadow);
    if (keep) owner.inputs[name] = {name, block: null, shadow: null};
    else delete owner.inputs[name];
};
test('shapes that are not the standard callback form fall back to block calls and still round trip', () => {
    const base = compileOk(cbxWrap('cbx.eachOf(L, (a, b) => {\n    r = a + b;\n});'), {}, cbx).blocks;
    const eachOf = blocks => Object.values(blocks).find(block => block.opcode === 'cbx_eachOf');
    const clone = () => JSON.parse(JSON.stringify(base));
    const variants = {
        'renamed oval': blocks => { blocks[eachOf(blocks).inputs.ITEM.block].fields.VALUE.value = 'renamed'; },
        'no body input': blocks => dropInput(blocks, eachOf(blocks), 'SUBSTACK'),
        'empty body': blocks => dropInput(blocks, eachOf(blocks), 'SUBSTACK', true),
        'slot covered': blocks => {
            const owner = eachOf(blocks);
            const cover = {id: 'cover', opcode: 'data_variable', parent: owner.id, next: null, inputs: {}, fields: {VARIABLE: anyVariable(blocks)},
                shadow: false, topLevel: false};
            blocks.cover = cover;
            owner.inputs.POS = {...owner.inputs.POS, block: 'cover'};
        },
        'slot missing': blocks => dropInput(blocks, eachOf(blocks), 'POS'),
    };
    for (const [name, change] of Object.entries(variants)) {
        const blocks = clone();
        change(blocks);
        roundTrip(blocks, name, cbx);
    }
});

// ═════════ 9. 回调积木的回退形状（集市版真积木） ═════════
section('fallback shapes');
test('non-standard callback blocks of the market extension print as block calls and round trip', () => {
    const base = compileOk(wrap('r = o.map((item, index) => item * index);\nfor (const [key, value] of Object.entries(o)) {\n    r = key + value;\n}')).blocks;
    const ofKind = (blocks, opcode) => Object.values(blocks).find(block => block.opcode === `${P}${opcode}`);
    const clone = () => JSON.parse(JSON.stringify(base));
    const cover = (blocks, owner, name) => {
        blocks.cover = {id: 'cover', opcode: 'data_variable', parent: owner.id, next: null, inputs: {}, fields: {VARIABLE: anyVariable(blocks)},
            shadow: false, topLevel: false};
        owner.inputs[name] = {...owner.inputs[name], block: 'cover'};
    };
    const variants = {
        'item slot covered': blocks => cover(blocks, ofKind(blocks, 'mapList'), 'ITEM'),
        'index slot missing': blocks => dropInput(blocks, ofKind(blocks, 'mapList'), 'IDX'),
        'lambda input missing': blocks => dropInput(blocks, ofKind(blocks, 'mapList'), 'EXP'),
        'lambda body empty': blocks => dropInput(blocks, ofKind(blocks, 'mapList'), 'EXP', true),
        'key slot covered': blocks => cover(blocks, ofKind(blocks, 'forEachWithObj'), 'KEY'),
        'loop body missing': blocks => dropInput(blocks, ofKind(blocks, 'forEachWithObj'), 'SUBSTACK'),
        'loop body empty': blocks => dropInput(blocks, ofKind(blocks, 'forEachWithObj'), 'SUBSTACK', true),
        'parameter reporter used as a value elsewhere': blocks => {
            const owner = ofKind(blocks, 'mapList');
            const spare = {id: 'spare', opcode: `${P}accValue`, parent: owner.id, next: null, inputs: {}, fields: {}, shadow: false, topLevel: false};
            removeTree(blocks, owner.inputs.NAME_OR_OBJ.block);
            blocks.spare = spare;
            owner.inputs.NAME_OR_OBJ = {...owner.inputs.NAME_OR_OBJ, block: 'spare'};
        }
    };
    for (const [name, change] of Object.entries(variants)) {
        const blocks = clone();
        change(blocks);
        roundTrip(blocks, name);
    }
});

// ═════════ 10. 随机形状：每块积木 70 个，js / blocks 两种风格、带底不带底、重新打印都要一致 ═════════
section('block fuzz');
{
    let seed = 20261002;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const pick = list => list[Math.floor(random() * list.length)];
    const TEXTS = ['', 'a', 'hp', '5', '-3', 'a b', 'length', '{"a":1}', '[1,2]', 'true', '1.0', 'x"y', '__proto__', '日本'];
    const NUMBERS = [0, 1, -1, 2, 1.5, 1000];
    const NAMES = ['o', 'item', 'key', 'value', 'a', 'index', 'acc', 'r'];
    /** 手工造积木：输入值 string → 文字影子，number → 数字影子，{ref: id} → 盖在影子上的积木 */
    const toBlocks = () => {
        const blocks = {};
        let counter = 0;
        const fresh = () => `t${++counter}`;
        const shadowOf = (opcode, fieldName, value, parent) => {
            const id = fresh();
            blocks[id] = {id, opcode, parent, next: null, inputs: {}, fields: fieldName === null ? {} : {[fieldName]: {name: fieldName, value}},
                shadow: true, topLevel: false};
            return id;
        };
        const make = (opcode, {inputs = {}, fields = {}, mutation, parent = null, defaults = 'text'} = {}) => {
            const id = fresh();
            const block = {id, opcode, parent, next: null, inputs: {}, fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, {name: k, value: v}])),
                shadow: false, topLevel: parent === null, ...(parent === null ? {x: 0, y: 60 * counter} : {}),
                ...(mutation ? {mutation: {tagName: 'mutation', children: [], ...mutation}} : {})};
            blocks[id] = block;
            for (const [name, value] of Object.entries(inputs)) {
                if (value && typeof value === 'object' && 'ref' in value) {
                    const covered = blocks[value.ref];
                    covered.parent = id;
                    covered.topLevel = false;
                    delete covered.x;
                    delete covered.y;
                    const under = value.noShadow ? null : shadowOf(defaults, defaults === 'math_number' ? 'NUM' : 'TEXT', '', id);
                    block.inputs[name] = {name, block: value.ref, shadow: under};
                } else {
                    const numeric = typeof value === 'number';
                    const child = shadowOf(numeric ? 'math_number' : 'text', numeric ? 'NUM' : 'TEXT', numeric ? String(value) : value, id);
                    block.inputs[name] = {name, block: child, shadow: child};
                }
            }
            return block;
        };
        const dyn = (count, types = 's') => ({dynamicargids: JSON.stringify(Array.from({length: count}, (_, i) => `DYNAMIC_ARGS${i + 1}`)),
            dynamicargtypes: JSON.stringify(Array.from({length: count}, (_, i) => Array.isArray(types) ? types[i] : types))});
        const variable = name => {
            const id = fresh();
            blocks[id] = {id, opcode: 'data_variable', parent: null, next: null, inputs: {}, shadow: false, topLevel: true, x: 0, y: 60 * counter,
                fields: {VARIABLE: {name: 'VARIABLE', value: name, id: `var-${name}`}}};
            return blocks[id];
        };
        return {blocks, make, dyn, variable, shadowOf};
    };

    const callbackInfo = spec => {
        const parameters = spec.parameters ?? [];
        const binders = parameters.filter(name => spec.inputs[name]?.binder);
        const body = spec.lambda ?? parameters.find(name => spec.inputs[name]?.type === 'stack');
        return binders.length && body ? {binders, body, kind: spec.inputs[body].type === 'stack' ? 'branch' : 'lambda'} : null;
    };
    const FIELD_OPTIONS = name => {
        const found = {OP: ['set', 'add', 'union', 'intersec', 'diff', 'asc', 'desc'], TYPE: ['list', 'obj', 'lOrO', 'set', 'some', 'all', 'f', 'l', 'value', 'path', 'parent'],
            MENU: ['value', 'idx'], OPTION: ['keys', 'values', 'entries', 'name', 'value']};
        return found[name] ?? ['x'];
    };
    const CALLBACK_OPCODES = Object.entries(schema).filter(([opcode, spec]) => opcode.startsWith(P) && callbackInfo(spec)).map(([opcode]) => opcode);
    const REPORTER_CALLBACKS = CALLBACK_OPCODES.filter(opcode => schema[opcode].shape !== 'command');

    let sugarTexts = 0;
    let blockTexts = 0;
    let loopTexts = 0;
    let scoped = 0;
    const generate = (opcode, forced = {}) => {
        const t = toBlocks();
        // scope：当前能引用的参数 reporter 的操作码（最里层在最后）
        const filler = (name, spec, scope, depth, bool = false) => {
            const input = spec.inputs[name];
            if (input?.type === 'boolean' || bool) {
                const side = () => expression(scope, depth + 1);
                return {ref: t.make('operator_equals', {inputs: {OPERAND1: side(), OPERAND2: side()}}).id, noShadow: true};
            }
            if (input?.shadowOpcode?.includes('_menu_')) {
                const menu = schema[input.shadowOpcode];
                const fieldName = Object.keys(menu.fields)[0];
                const id = t.shadowOf(input.shadowOpcode, fieldName, pick(menu.fields[fieldName].options ?? ['on']), null);
                return {raw: id};
            }
            return expression(scope, depth);
        };
        const expression = (scope, depth) => {
            const kind = random();
            if (kind < 0.22) return pick(TEXTS);
            if (kind < 0.32) return pick(NUMBERS);
            if (kind < 0.5 && scope.length) { scoped++; return {ref: t.make(pick(scope)).id}; }
            if (kind < 0.6) return {ref: t.variable(pick(NAMES)).id};
            if (kind < 0.7) {
                const side = () => scope.length && random() < 0.7 ? {ref: t.make(pick(scope)).id} : pick(NUMBERS);
                return {ref: t.make('operator_add', {inputs: {NUM1: side(), NUM2: side()}}).id};
            }
            if (kind < 0.76) return {ref: t.make(`${P}getPropOfObject`, {inputs: {NAME_OR_OBJ: {ref: t.variable('o').id}, PROP: pick(TEXTS)}, mutation: t.dyn(0)}).id};
            if (kind < 0.8) {
                const items = random() < 0.5 ? 0 : 1;
                return {ref: t.make(`${P}getNewSet`, {inputs: items ? {DYNAMIC_ARGS1: pick(TEXTS)} : {}, mutation: t.dyn(items)}).id};
            }
            if (kind < 0.84) return {ref: t.make(`${P}getObjFromJson`, {inputs: {VALUE: pick(['true', '{"a":1}', '[1,"x"]', '[]'])}}).id};
            if (depth < 2 && kind < 0.96) return {ref: callbackBlock(pick(REPORTER_CALLBACKS), scope, depth + 1).id};
            return {ref: t.make('operator_join', {inputs: {STRING1: pick(TEXTS), STRING2: {ref: t.variable(pick(NAMES)).id}}}).id};
        };
        const statements = (owner, scope, depth, inLoop) => {
            const count = pick([1, 1, 2, 3]);
            const ids = [];
            for (let n = 0; n < count; n++) {
                const kind = random();
                let block;
                if (kind < 0.35) {
                    block = t.make('looks_say', {parent: 'pending', inputs: {MESSAGE: expression(scope, depth)}});
                } else if (kind < 0.6) {
                    block = t.make('data_setvariableto', {parent: 'pending', fields: {VARIABLE: pick(NAMES)}, inputs: {VALUE: expression(scope, depth)}});
                    block.fields.VARIABLE.id = `var-${block.fields.VARIABLE.value}`;
                } else if (kind < 0.72 && depth < 2) {
                    block = callbackBlock(pick(CALLBACK_OPCODES.filter(item => schema[item].shape === 'command')), scope, depth + 1, 'pending');
                } else if (kind < 0.85 && depth < 3) {
                    block = t.make('control_if', {parent: 'pending', inputs: {CONDITION: filler('CONDITION', {inputs: {CONDITION: {type: 'boolean'}}}, scope, depth, true)}});
                    block.inputs.SUBSTACK = {name: 'SUBSTACK', block: null, shadow: null};
                    attach(block, 'SUBSTACK', scope, depth + 1, inLoop);
                } else if (inLoop && kind < 0.93) {
                    // break / continue 是终结积木：后面不能再接
                    block = t.make(random() < 0.5 ? 'control_break' : 'control_continue', {parent: 'pending'});
                    ids.push(block.id);
                    break;
                } else {
                    block = t.make('looks_say', {parent: 'pending', inputs: {MESSAGE: pick(TEXTS)}});
                }
                ids.push(block.id);
            }
            ids.forEach((id, index) => {
                t.blocks[id].parent = index ? ids[index - 1] : owner.id;
                t.blocks[id].next = ids[index + 1] ?? null;
                delete t.blocks[id].x;
                delete t.blocks[id].y;
                t.blocks[id].topLevel = false;
            });
            return ids[0];
        };
        const attach = (owner, name, scope, depth, inLoop) => {
            const state = random();
            if (state < 0.1) { delete owner.inputs[name]; return; }
            if (state < 0.25) { owner.inputs[name] = {name, block: null, shadow: null}; return; }
            owner.inputs[name] = {name, block: statements(owner, scope, depth, inLoop), shadow: null};
        };
        /** 一块带参数槽的积木：参数槽、回调体、其余输入各自随机 */
        const callbackBlock = (callbackOpcode, scope, depth, parent = null) => {
            const spec = schema[callbackOpcode];
            const info = callbackInfo(spec);
            const inner = [...scope, ...info.binders.map(name => spec.inputs[name].shadowOpcode)];
            const inputs = {};
            const fields = {};
            const raws = {};
            let body;
            for (const name of spec.parameters) {
                if (spec.fields[name]) { fields[name] = pick(spec.fields[name].options ? spec.fields[name].options : FIELD_OPTIONS(name)); continue; }
                if (info.binders.includes(name)) continue;
                if (name === info.body) {
                    if (info.kind === 'lambda') body = random();
                    continue;
                }
                const made = filler(name, spec, scope, depth);
                if (made && typeof made === 'object' && 'raw' in made) raws[name] = made.raw;
                else inputs[name] = made;
            }
            // lambda 体：缺 / 空 / 表达式（条件体是布尔表达式）
            let lambdaValue;
            if (info.kind === 'lambda' && body >= 0.16) {
                lambdaValue = spec.inputs[info.body].type === 'boolean' ? filler(info.body, spec, inner, depth) : expression(inner, depth);
                inputs[info.body] = lambdaValue;
            }
            const block = t.make(callbackOpcode, {inputs, fields, parent: parent === null ? null : parent});
            for (const [name, id] of Object.entries(raws)) {
                block.inputs[name] = {name, block: id, shadow: id};
                t.blocks[id].parent = block.id;
            }
            if (info.kind === 'lambda' && body < 0.16) {
                if (body >= 0.08) block.inputs[info.body] = {name: info.body, block: null, shadow: null};
            }
            for (const name of info.binders) {
                const state = random();
                const opcodeOfSlot = spec.inputs[name].shadowOpcode;
                const shadow = t.shadowOf(opcodeOfSlot, null, null, block.id);
                if (state < 0.88) block.inputs[name] = {name, block: shadow, shadow};
                else if (state < 0.94) {
                    const cover = t.variable(pick(NAMES));
                    cover.parent = block.id;
                    cover.topLevel = false;
                    delete cover.x;
                    delete cover.y;
                    block.inputs[name] = {name, block: cover.id, shadow};
                } else delete t.blocks[shadow];
            }
            if (info.kind === 'branch') {
                block.inputs[info.body] = {name: info.body, block: null, shadow: null};
                attach(block, info.body, inner, depth + 1, true);
            }
            return block;
        };

        const spec = schema[opcode];
        let block;
        if (callbackInfo(spec)) block = callbackBlock(opcode, [...(forced.scope ?? [])], 0);
        else {
            const inputs = {};
            const fields = {};
            const raws = {};
            const group = spec.variadic?.[0];
            const count = group ? pick([0, 0, 1, 2, 3]) : 0;
            const scope = forced.scope ?? [];
            for (const name of spec.parameters ?? []) {
                if (spec.fields[name]) { fields[name] = pick(spec.fields[name].options ?? FIELD_OPTIONS(name)); continue; }
                const made = filler(name, spec, scope, 1);
                if (made && typeof made === 'object' && 'raw' in made) raws[name] = made.raw;
                else inputs[name] = made;
            }
            const dynamicNames = [];
            if (group) {
                for (let unit = 1; unit <= count; unit++) {
                    for (const slotSpec of group.slots) dynamicNames.push([`${slotSpec.name}${unit * (slotSpec.stride ?? 1) + (slotSpec.offset ?? 0)}`, slotSpec.type === 'number']);
                }
            }
            for (const [name, numeric] of dynamicNames) inputs[name] = numeric ? pick(NUMBERS) : expression(scope, 1);
            const total = count * (group?.slots.length ?? 0);
            const mutation = group ? {dynamicargids: JSON.stringify(Array.from({length: total}, (_, i) => `DYNAMIC_ARGS${i + 1}`)),
                dynamicargtypes: JSON.stringify(Array.from({length: total}, (_, i) => group.slots[i % group.slots.length].type === 'number' ? 'n' : 's'))} : undefined;
            block = t.make(opcode, {inputs, fields, ...(mutation ? {mutation} : {})});
            for (const [name, id] of Object.entries(raws)) {
                block.inputs[name] = {name, block: id, shadow: id};
                t.blocks[id].parent = block.id;
            }
        }
        let root = block;
        if (spec.shape === 'reporter') root = t.make('looks_say', {inputs: {MESSAGE: {ref: block.id}}});
        else if (spec.shape === 'boolean') root = t.make('control_wait_until', {inputs: {CONDITION: {ref: block.id, noShadow: true}}});
        return {t, root};
    };

    const TARGETS = [...NEW_BLOCKS, ...PARAM_REPORTERS, 'checkType', 'typeOf', 'sizeOfObject', 'ifObjectPropExist', 'getPropOfObject', 'setPropOfObject',
        'addItemToList2', 'opList', 'sortListByProp', 'mergeList', 'getNewList', 'getNewObject'];
    test('random block shapes of the market blocks print and re-read identically (js and blocks style, with and without a base)', () => {
        let total = 0;
        for (const name of TARGETS) {
            const opcode = `${P}${name}`;
            for (let n = 0; n < 70; n++) {
                // 参数 reporter 自己：让它出现在某个回调里或者游离着
                const forced = PARAM_REPORTERS.includes(name) ? {} : {};
                const {t} = generate(opcode, forced);
                const label = `${name} #${n}`;
                let text;
                try { text = print(t.blocks, 'js', schema, contextOf(t.blocks)); }
                catch (error) { assert.fail(`${label}: print failed: ${error.message}`); }
                if (/\bnew Set|\.(?:add|delete|map|reduce|some|every|find\w*|filter|sort|flat|splitToObj|joinObj)\(|\bfor \(const|\bSet\.|\bmerge\(|\bequivalent\(|\bgetPath\(|\bjsonPath\(|\bisSet\(|\blist\(\w+, \(/.test(text)) sugarTexts++;
                else blockTexts++;
                if (/\bfor \(const/.test(text)) loopTexts++;
                try { roundTrip(t.blocks, label); }
                catch (error) {
                    console.error(`${label}\n${text}`);
                    throw error;
                }
                total++;
            }
        }
        console.log(`  ${total} random blocks round-tripped (${sugarTexts} texts with sugar, ${blockTexts} block-form only, ${loopTexts} with for...of, ${scoped} parameter references)`);
    });
    test('parameter reporters used inside other callbacks (scoping fuzz)', () => {
        let total = 0;
        for (const name of CALLBACK_OPCODES.map(opcode => opcode.slice(P.length))) {
            for (let n = 0; n < 30; n++) {
                const {t} = generate(`${P}${name}`, {scope: ['item', 'index', 'forEachKey', 'accValue'].map(item => `${P}${item}`)});
                try { roundTrip(t.blocks, `${name} scoped #${n}`); }
                catch (error) { console.error(print(t.blocks, 'js', schema, contextOf(t.blocks))); throw error; }
                total++;
            }
        }
        console.log(`  ${total} nested callback shapes round-tripped`);
    });
}

// ═════════ 11. 真实 scratch-vm + 真实的集市版扩展：解释执行、编译执行 ═════════
section('live scratch-vm');
const MARKET_SOURCE = process.env.MDT_MARKET_SOURCE ?? '';
process.env.SCRATCH_VM_ROOT ??= path.resolve(here, '../../../../vm');
const VM_ROOT = process.env.SCRATCH_VM_ROOT;
let JSDOM = null;
try { ({JSDOM} = require('jsdom')); } catch { /* jsdom 只用来给扩展一个 document */ }
const live = fs.existsSync(MARKET_SOURCE) && fs.existsSync(path.join(VM_ROOT, 'test/fixtures/make-test-vm.js')) && JSDOM;
if (!live) {
    console.log(`SKIP live scratch-vm checks: need the market extension source (MDT_MARKET_SOURCE=${MARKET_SOURCE}), scratch-vm (SCRATCH_VM_ROOT=${VM_ROOT}) and jsdom`);
} else {
    const makeVM = require(path.join(VM_ROOT, 'test/fixtures/make-test-vm'));
    const JSGenerator = require(path.join(VM_ROOT, 'src/compiler/jsgen'));
    const defaultProject = fs.readFileSync(path.join(VM_ROOT, 'test/fixtures/default.sb3'));
    // VM 的日志（缺渲染模块、编译模式生成的代码……）和扩展装不上 JSONPath 库（要从 unpkg 取）的报错：测试输出里不要
    const writes = {out: process.stdout.write, err: process.stderr.write};
    const quiet = original => function(chunk, ...rest) {
        return /\[90mvm|JSONPath/.test(String(chunk)) ? true : original.call(this, chunk, ...rest);
    };
    process.stdout.write = quiet(writes.out);
    process.stderr.write = quiet(writes.err);
    const extensionSource = fs.readFileSync(MARKET_SOURCE, 'utf8');
    /** scratch-blocks 的桩：任何属性都是还能再取属性、再调用的东西（扩展在装上时往 Blockly 里打补丁，这里只要不抛） */
    const deep = () => new Proxy(function() {}, {get: (target, key) => key === Symbol.toPrimitive ? () => '' : key === 'prototype' ? {} : deep(),
        apply: () => deep(), construct: () => deep(), set: () => true});
    const dom = new JSDOM('<!doctype html><body></body>');
    globalThis.document = dom.window.document;
    globalThis.window = globalThis;
    globalThis.HTMLElement = dom.window.HTMLElement;
    let registered = null;
    globalThis.Scratch = {BlockType: require(path.join(VM_ROOT, 'src/extension-support/block-type')),
        ArgumentType: require(path.join(VM_ROOT, 'src/extension-support/argument-type')),
        TargetType: require(path.join(VM_ROOT, 'src/extension-support/target-type')), Cast: require(path.join(VM_ROOT, 'src/util/cast')),
        extensions: {register(extension) { registered = extension; }}, translate: Object.assign(key => key, {setup() {}})};

    /** 一个装好集市版扩展的真实 VM（和线上宿主一样：QUESTION 监听器给 VM、scratch-blocks 用桩）。profile：编译配置带哪些积木 */
    const liveVm = async ({compiled = false, profile = 'full'} = {}) => {
        const vm = makeVM();
        if (profile !== 'none') {
            vm.extensionManager.addCompileProfile(profile === 'full' ? profileModule.marketProfile :
                {...profileModule.marketProfile, blocks: Object.fromEntries(Object.entries(profileModule.marketProfile.blocks)
                    .filter(([name]) => !['merge', 'findByProp', 'getPropByPath', 'allowNegIdx'].includes(name)))});
        }
        await vm.loadProject(defaultProject);
        vm.setCompilerOptions({enabled: compiled});
        const carrier = {props: {vm}};
        const probe = function() { return this; };
        vm.runtime.addListener('QUESTION', function(...args) { return probe.apply(carrier, args); });
        vm.runtime.scratchBlocks = deep();
        vm.runtime.flyoutBlocks = vm.runtime.flyoutBlocks || {getInputs() { return {}; }};
        globalThis.Scratch.vm = vm;
        globalThis.Scratch.runtime = vm.runtime;
        registered = null;
        const originalWarn = console.warn;
        const originalError = console.error;
        console.warn = () => {};
        console.error = () => {};
        try {
            (0, eval)(extensionSource);
            vm.extensionManager._registerInternalExtension(registered);
        } finally { console.warn = originalWarn; console.error = originalError; }
        const extensions = vm.runtime._blockInfo.map(category => ({id: category.id,
            blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo}));
        const liveSchema = schemaFor(extensions);
        const stage = vm.runtime.getTargetForStage();
        const sprite = vm.runtime.targets.find(target => !target.isStage);
        const generated = [];
        const errors = [];
        vm.runtime.on('COMPILE_ERROR', (target, error) => errors.push(String(error)));
        return {vm, extension: registered, schema: liveSchema, stage, sprite, generated, errors,
            async run(source) {
                const result = compileWith(liveSchema, source);
                assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
                for (const variable of result.createdVariables) {
                    const owner = variable.scope === 'stage' ? stage : sprite;
                    if (!Object.values(owner.variables).some(item => item.name === variable.name)) {
                        owner.createVariable(variable.id, variable.name, variable.type, false);
                        owner.variables[variable.id].value = variable.value;
                    }
                }
                JSGenerator.testingApparatus = {report: (gen, factory) => generated.push(String(factory))};
                for (const block of Object.values(result.blocks)) sprite.blocks.createBlock(block);
                vm.greenFlag();
                for (let step = 0; step < 400 && vm.runtime.threads.length; step++) {
                    vm.runtime._step();
                    await new Promise(resolve => setImmediate(resolve));
                }
                JSGenerator.testingApparatus = null;
                assert.equal(vm.runtime.threads.length, 0, 'the script finished');
                return result;
            },
            value(name) {
                return [...Object.values(sprite.variables), ...Object.values(stage.variables)].find(item => item.name === name)?.value;
            },
            /** 值的文字（SafeObject 取它的 JSON） */
            text(name) {
                const raw = this.value(name);
                return raw === undefined ? undefined : typeof raw === 'object' && raw !== null ? String(raw) : raw;
            }};
    };
    const VARIABLES = ['o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w'];
    const declare = VARIABLES.map(name => `const ${name} = sprite.variable("${name}", 0);`).join('\n');
    const program = body => `${declare}\nwhen.flagclicked(() => {\n${body}\n});`;

    await (async () => {
        // 夹具和真实扩展一致：真实 getInfo（经 VM 登记）导出的 schema，和夹具导出的 schema 在每块积木上相同
        const env = await liveVm();
        try {
            const strip = spec => JSON.stringify({shape: spec.shape, inputs: spec.inputs, fields: spec.fields, parameters: spec.parameters,
                variadic: spec.variadic, branchCount: spec.branchCount, lambda: spec.lambda});
            const opcodes = Object.keys(schema).filter(opcode => opcode.startsWith(P));
            assert.ok(opcodes.length > 87, `${opcodes.length} entries in the fixture schema`);
            for (const opcode of opcodes) {
                assert.ok(env.schema[opcode], `${opcode} is in the live schema`);
                assert.equal(strip(env.schema[opcode]), strip(schema[opcode]), `${opcode}: fixture and live extension agree`);
            }
            assert.equal(Object.keys(env.schema).filter(opcode => opcode.startsWith(P) && !opcode.includes('_menu_')).length, 87,
                'the extension grew: check the new blocks (schema fixture, DSL sugar, compile profile)');
            checks++;
        } finally { env.vm.quit(); }
    })();

    // 每一条：DSL 程序和跑完之后各变量该有的值（SafeObject 取 JSON 文字）。解释器和编译模式都要给出同样的值，
    // 除了 `compiled` 里写的（引擎 / 扩展的实际差异，文档里列成陷阱）
    const PROGRAMS = [
        {name: 'sets: literal, add, delete, size, typeof, isSet',
            source: 'p = new Set([1, 2, 2, 3]); p.add(7); p.delete(1); q = size(p); s = typeof p; t = isSet(p); u = isSet(o);',
            expect: {p: '[2,3,7]', q: 3, s: 'set', t: true, u: false}},
        {name: 'set membership: the interpreter passes text, the compiler passes the constant as a number',
            source: 'p = new Set([1, 2]); r = p.has(2); s = p.has("2");',
            expect: {r: false, s: false}, compiled: {r: true, s: true}},
        {name: 'set algebra: the compiled mergeSet of 1.6.18 returns an empty set',
            source: 'p = new Set([1, 2, 3]); q = new Set([2, 3, 4]); r = size(Set.union(p, q)); s = size(Set.intersection(p, q)); t = size(Set.difference(p, q));',
            expect: {p: '[1,2,3]', q: '[2,3,4]', r: 4, s: 2, t: 1}, compiled: {r: 0, s: 0, t: 0}},
        {name: 'merge of two sets is their union in both modes; a set serialises as {} (the way to a list is merge([], s)); has() with a computed number finds it',
            source: 'p = new Set([1, 2]); q = new Set([2, 3]); r = size(merge(p, q)); s = JSON.stringify(merge([], p)); t = JSON.stringify(p); u = p.has(1 + 1);',
            expect: {r: 3, s: '[1,2]', t: '{}', u: true}},
        {name: 'list to set removes duplicates',
            source: 'o = [1, 2, 2, 3]; p = new Set(o); q = size(p); r = size(new Set(new Set([5, 5])));',
            expect: {p: '[1,2,3]', q: 3, r: 1}},
        {name: 'equivalent compares deeply, same() by identity',
            source: 'o = {a: [1, 2]}; p = {a: [1, 2]}; q = equivalent(o, p); r = same(o, p); s = equivalent([1, 2], [2, 1]);',
            expect: {q: true, r: false, s: false}},
        {name: 'flat, splitToObj, joinObj, getPath',
            source: 'o = [1, [2, [3]], 4]; p = JSON.stringify(o.flat(1)); q = JSON.stringify(o.flat(2)); r = "a=1, b=2".splitToObj("=", ","); s = r.joinObj(":", ";"); t = getPath({a: {b: [10, 20]}}, ["a", "b", 2]); u = getPath({a: 1}, ["zz"]);',
            expect: {p: '[1,2,[3],4]', q: '[1,2,3,4]', r: '{"a":"1","b":"2"}', s: 'a:1;b:2', t: 20, u: ''}},
        {name: 'merge lists, objects, and mixed kinds (empty text)',
            source: 'o = [1, 2]; p = JSON.stringify(merge(o, [3], [4, 5])); q = JSON.stringify(merge({a: 1}, {b: 2})); r = JSON.stringify(merge(o, {a: 1}));',
            expect: {p: '[1,2,3,4,5]', q: '{"a":1,"b":2}', r: '""'}},
        {name: 'find an item by property',
            source: 'o = [{n: "a", v: 1}, {n: "b", v: 2}]; p = JSON.stringify(o.findByProp("n", "b")); q = o.findIndexByProp("n", "b"); r = JSON.stringify(o.findByProp("v", 2));',
            expect: {p: '{"n":"b","v":2}', q: 2, r: '{"n":"b","v":2}'}},
        {name: 'map and reduce',
            source: 'o = [1, 2, 3, 4]; p = JSON.stringify(o.map((item, index) => item * index)); q = o.reduce((acc, item, index) => acc + item, 0); r = o.reduce((acc, item) => `${acc}${item}`, "x");',
            expect: {p: '[1,4,9,16]', q: 10, r: 'x1234'}},
        {name: 'some, every, find*',
            source: 'o = [5, 6, 7, 8]; p = o.some((item) => item > 7); q = o.every((item) => item > 7); r = [].some((item) => true); s = o.find((item) => item > 5); t = o.findLast((item) => item < 8); u = JSON.stringify(o.filter((item) => item % 2 == 0)); v = o.findIndex((item) => item > 5); w = JSON.stringify(o.findIndexes((item) => item > 5));',
            expect: {p: true, q: false, r: false, s: 6, t: 7, u: '[6,8]', v: 2, w: '[2,3,4]'}},
        {name: 'sort by rule and list from a rule',
            source: 'o = [3, 1, 2]; o.sort((a, b) => a - b); p = JSON.stringify(o); o.sort((a, b) => b - a); q = JSON.stringify(o); r = JSON.stringify(list(4, (index) => index * index));',
            expect: {p: '[1,2,3]', q: '[3,2,1]', r: '[1,4,9,16]'}},
        {name: 'for...of over a list, an object, a set',
            source: 'o = [10, 20, 30]; p = 0; q = ""; for (const [key, value] of Object.entries(o)) { p += value; q = `${q}${key},`; } r = 0; for (const value of o) { r += value; } s = ""; for (const [key, value] of Object.entries({a: 1, b: 2})) { s = `${s}${key}=${value};`; } t = 0; for (const value of new Set([1, 2, 3])) { t += value; }',
            expect: {p: 60, q: '1,2,3,', r: 60, s: 'a=1;b=2;', t: 6}},
        {name: 'nested loops and callbacks see their own parameters',
            source: 'o = [[1, 2], [3, 4]]; p = JSON.stringify(o.map((row) => row.map((cell) => cell * 2))); q = 0; for (const row of o) { for (const cell of row) { q += cell; } } r = JSON.stringify(o.map((row) => row.reduce((acc, cur, j) => acc + cur + j, 0)));',
            expect: {p: '[[2,4],[6,8]]', q: 10, r: '[6,10]'}},
        {name: 'break and continue: the compiled loop of 1.6.18 ignores them (the DSL warns)',
            source: 'o = [1, 2, 3, 4]; p = 0; for (const value of o) { if (value > 2) { break; } p += value; } q = 0; for (const value of o) { if (value == 2) { continue; } q += value; }',
            expect: {p: 3, q: 8}, compiled: {p: 10, q: 10}},
        {name: 'ads.indexStart(0) before a for...of: the compiled loop keys are fixed at compile time (lambda blocks follow the setting)',
            source: 'o = [10, 20]; ads.indexStart(0); q = ""; for (const [key, value] of Object.entries(o)) { q = `${q}${key},`; } p = JSON.stringify(o.map((item, index) => index)); ads.indexStart(1);',
            expect: {p: '[0,1]', q: '0,1,'}, compiled: {q: '1,2,'}},
        {name: 'a numeric constant given to JSON.parse is fine as text, but not once the compiler knows it is a number',
            source: 'p = JSON.parse("5"); q = typeof p; r = 5; s = JSON.parse(r); t = typeof s;',
            expect: {p: 5, q: 'number', s: 5, t: 'number'}, compiled: {s: '', t: 'string'}},
        {name: 'numeric text constants: typeof, same(), has() and stored values differ between the modes (a join keeps the text)',
            source: 'o = {}; o.a = "5"; o.b = "5" + ""; p = JSON.stringify(o); q = typeof "5"; r = same("5", 5); s = typeof o.b;',
            expect: {p: '{"a":"5","b":"5"}', q: 'string', r: false, s: 'string'}, compiled: {p: '{"a":5,"b":"5"}', q: 'number', r: true}},
        {name: 'reduce works on an object (it adds the values), map on an object gives an empty list',
            source: 'o = {a: 1, b: 2}; p = o.reduce((acc, item) => acc + item, 0); q = JSON.stringify(o.map((item) => item));',
            expect: {p: 3, q: '[]'}},
        {name: 'integer-like keys are moved to the front by the engine, so only the blocks keep the writing order',
            source: 'o = {"2": "b", "1": "a"}; p = JSON.stringify(o); q = Object.keys(o).join(","); o = {x: 1}; o["2"] = "b"; o["1"] = "a"; r = Object.keys(o).join(",");',
            expect: {p: '{"1":"a","2":"b"}', q: '1,2', r: '1,2,x'}}
    ];
    const withoutOnes = values => Object.fromEntries(Object.entries(values));
    for (const compiled of [false, true]) {
        for (const item of PROGRAMS) {
            const env = await liveVm({compiled});
            try {
                const result = await env.run(program(item.source));
                const text = print(result.blocks, 'js', env.schema, contextOf(result.blocks));
                // 打印出来的文字重新编译，积木结构一样（真实 schema 上也无损）
                assert.deepEqual(canon(compileOk(text, {}, env.schema).blocks), canon(result.blocks), `${item.name}: reprint\n${text}`);
                const expected = {...withoutOnes(item.expect), ...(compiled ? item.compiled : {})};
                for (const [name, value] of Object.entries(expected)) {
                    assert.equal(env.text(name), value, `${compiled ? 'compiled' : 'interpreted'}: ${item.name}: ${name}\n${item.source}`);
                }
                if (compiled) assert.deepEqual(env.errors, [], item.name);
            } finally { env.vm.quit(); }
            checks++;
        }
    }
    console.log(`  ${PROGRAMS.length} programs x 2 modes executed`);

    await (async () => {
        // 编译配置：自制积木里只用同步积木，整个过程能内联（没有生成器）；去掉其中几块的声明就变成生成器；
        // 用到 lambda 积木的自制积木一定是生成器（它们会让出）
        const sync = `${declare}
define("tally %n", (n) => { o = [n, 2]; p = merge(o, [n]); q = o.findByProp("a", n); r = getPath({a: n}, ["a"]); ads.negativeIndex(true); s = size(new Set(o)); });
when.flagclicked(() => { call["tally %n"](3); call["tally %n"](1); t = size(o); });`;
        const lambda = `${declare}
define("tally %n", (n) => { q = [n, 2].map((item) => item * 2); });
when.flagclicked(() => { call["tally %n"](3); });`;
        const generators = async (source, profile) => {
            const env = await liveVm({compiled: true, profile});
            try {
                await env.run(source);
                assert.deepEqual(env.errors, [], `profile ${profile}`);
                return env.generated.filter(item => /function\*/.test(item)).length;
            } finally { env.vm.quit(); }
        };
        assert.equal(await generators(sync, 'full'), 0, 'with every block declared sync the procedure inlines');
        assert.ok(await generators(sync, 'partial') > 0, 'without the declarations of merge / findByProp / getPropByPath / allowNegIdx the procedure stays a generator');
        assert.ok(await generators(sync, 'none') > 0);
        assert.ok(await generators(lambda, 'full') > 0, 'lambda blocks yield: the procedure that uses one is a generator');
        checks++;
    })();
    console.log('  schema agrees with the live extension, compile profile checked');
    process.stdout.write = writes.out;
    process.stderr.write = writes.err;
}
console.log(`${checks} checks passed`);
