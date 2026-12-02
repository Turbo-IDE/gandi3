// 「高级数据结构」（moreDataTypes，作者 Arkos@CCW）的 DSL 兼容层：动态参数 schema、JS 糖、往返无损、语义陷阱、
// 在真实 scratch-vm 里执行、编译配置。
//
//   node src/dsl/__tests__/more-data-types.mjs
//
// 约定（和其他 DSL 测试一样）：DSL 永远是双向无损的，积木 → DSL → 积木结构完全一致；带底（baseBlocks）和不带底、
// blocks 和 js 两种风格都要过。
//
// schema 的来源：
//  - 静态夹具 fixtures/moreDataTypes-getInfo.json：扩展 getInfo() 的结果（去掉图标 data URI 和 dynamicArgsInfo 里的函数），
//    来源见夹具里的 _source。任何机器都能跑。
//  - 真实扩展：环境变量 MDT_SOURCE 指向扩展源码 moreDataTypes.js，
//    存在就装进真实的 scratch-vm（QUESTION 监听器 / runtime.scratchBlocks 桩一下，和线上宿主给的东西一样），
//    走 vm.runtime._blockInfo 取 schema，并真的执行 DSL 编出的积木。不存在则这一部分跳过并打印 SKIP。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const built = await build({entryPoints: [path.join(here, '../index.ts'), path.join(here, '../sugar/moreDataTypes.ts'), path.join(here, '../sugar/moreDataTypesSyntax.ts'),
    path.join(here, '../../vm/compileProfiles/moreDataTypes.ts')],
outdir: path.join(here, '__bundle__'), bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const load = async name => import(`data:text/javascript;base64,${Buffer.from(
    built.outputFiles.find(file => file.path.replaceAll('\\', '/').endsWith(name)).contents).toString('base64')}`);
const {compileDsl, printDsl, exportSchema, getBlocksHelp} = await load('dsl/index.js');
const sugarModule = await load('dsl/sugar/moreDataTypes.js');
const sugarSyntax = await load('dsl/sugar/moreDataTypesSyntax.js');
const require = createRequire(import.meta.url);
const coreSchema = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));
const fixture = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/moreDataTypes-getInfo.json'), 'utf8'));
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};

const fixtureExtensions = id => [{id, blocks: fixture.blocks.map(block => ({...block, blockType: block.blockType})), menus: fixture.menus}];
const schemaFor = (extensions) => ({...coreSchema, ...exportSchema(emptyBlockly, extensions)});
const schema = schemaFor(fixtureExtensions('moreDataTypes'));

// ───────── 工具：和 id 无关的积木结构、编译 / 打印 / 往返 ─────────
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
const compileWith = (theSchema, source, options = {}) =>
    compileDsl(source, {schema: theSchema, autoLayout: false, ...options});
const compileOk = (source, options = {}, theSchema = schema) => {
    const result = compileWith(theSchema, source, options);
    assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
    return result;
};
const diagnostics = (source, theSchema = schema) => compileWith(theSchema, source).diagnostics;
const warnings = (source, theSchema = schema) => compileWith(theSchema, source).warnings;
const print = (blocks, style = 'js', theSchema = schema, context = {}) => printDsl(blocks, false, {}, {}, theSchema, context, {style});
const STYLES = ['js', 'blocks'];
/** 往返：不带底、带底（必须一字不差）、再打印一次文字不变 */
/** 积木里引用到的变量 / 列表：打印的上下文，和编译带底时按名字绑回原来的 id */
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
const byOpcode = (blocks, suffix) => Object.values(blocks).filter(block => block.opcode === `moreDataTypes_${suffix}`);
const one = (blocks, suffix) => {
    const found = byOpcode(blocks, suffix);
    assert.equal(found.length, 1, `${suffix} x${found.length}`);
    return found[0];
};
const textOf = (blocks, block, input) => {
    const child = blocks[block.inputs[input].block];
    return child.opcode === 'text' ? child.fields.TEXT.value : child.opcode === 'math_number' ? child.fields.NUM.value : null;
};
const HEAD = 'const o = stage.variable("o", 0);\nconst r = stage.variable("r", 0);\nconst i = stage.variable("i", 0);\nconst L = sprite.list("L", []);\n';
const wrap = body => `${HEAD}when.flagclicked(() => {\n${body}\n});`;

let checks = 0;
const test = (name, run) => {
    try { run(); checks++; } catch (error) { console.error(`FAIL ${name}`); throw error; }
};
const section = title => console.log(`-- ${title}`);

// ═════════ 1. schema：动态参数并进 variadic ═════════
section('schema');
test('detect the extension by its block signature, whatever its id', () => {
    assert.deepEqual(sugarModule.moreDataTypesIds(schema), ['moreDataTypes']);
    const dev = schemaFor(fixtureExtensions('test'));
    assert.deepEqual(sugarModule.moreDataTypesIds(dev), ['test']);
    const dotted = schemaFor(fixtureExtensions('test.moreDataTypes'));
    assert.deepEqual(sugarModule.moreDataTypesIds(dotted), ['test.moreDataTypes']);
    assert.deepEqual(sugarModule.moreDataTypesIds(coreSchema), []);
});
test('exportSchema gives the six dynamic blocks a dynargs group', () => {
    const expected = {getNewObject: 2, getNewList: 1, createListWithLength: 1, getPropOfObject: 1, setPropOfObject: 1, addItemToList2: 1};
    for (const [suffix, slots] of Object.entries(expected)) {
        const spec = schema[`moreDataTypes_${suffix}`];
        assert.equal(spec.variadic?.length, 1, suffix);
        const [group] = spec.variadic;
        assert.equal(group.slots.length, slots, suffix);
        assert.equal(group.mutation.count, 'dynargs', suffix);
        assert.ok(group.compact, suffix);
        assert.equal(group.min, 0);
    }
    const object = schema.moreDataTypes_getNewObject.variadic[0];
    assert.deepEqual(object.slots.map(slot => [slot.name, slot.stride, slot.offset]), [['DYNAMIC_ARGS', 2, -1], ['DYNAMIC_ARGS', 2, 0]]);
    assert.equal(schema.moreDataTypes_createListWithLength.variadic[0].slots[0].shadowOpcode, 'math_number');
    assert.equal(schema.moreDataTypes_getPropOfObject.variadic[0].insertAfter, 'PROP');
    assert.equal(schema.moreDataTypes_addItemToList2.variadic[0].insertAfter, 'NAME_OR_OBJ');
    // 没有 DYNAMIC_ARGS 的积木不带 variadic
    assert.equal(schema.moreDataTypes_delPropOfObject.variadic, undefined);
    assert.equal(schema.moreDataTypes_sizeOfObject.variadic, undefined);
});
test('IMG image arguments never reach the DSL', () => {
    for (const [opcode, spec] of Object.entries(schema)) {
        if (!opcode.startsWith('moreDataTypes_')) continue;
        assert.ok(!('IMG' in spec.inputs) && !(spec.parameters ?? []).includes('IMG'), opcode);
    }
});

// ═════════ 2. 动态积木的 mutation 和输入与编辑器约定一致 ═════════
section('editor conventions');
/**
 * 编辑器（use-expandable-blocks.js）里一块动态积木存下来的样子：mutationToDom 写 dynamicargids = JSON 数组（DYNAMIC_ARGS1.. 从 1 起
 * 连续）、dynamicargtypes = JSON 数组（s / n / b）；每个 s 槽是 text 影子、n 槽是 math_number 影子。这里不借助 DSL 手造一份，和 DSL
 * 编出来的比。
 */
const editorBlocks = () => {
    const blocks = {};
    let counter = 0;
    const fresh = () => `e${++counter}`;
    const shadow = (opcode, fieldName, value, parent) => {
        const id = fresh();
        blocks[id] = {id, opcode, parent, next: null, inputs: {}, fields: {[fieldName]: {name: fieldName, value}}, shadow: true, topLevel: false};
        return id;
    };
    const make = (opcode, fixed, dynamic, types, fields = {}, parent = null) => {
        const id = fresh();
        const ids = dynamic.map((_, index) => `DYNAMIC_ARGS${index + 1}`);
        const block = {id, opcode: `moreDataTypes_${opcode}`, parent, next: null, inputs: {}, fields, shadow: false, topLevel: parent === null,
            mutation: {tagName: 'mutation', children: [], dynamicargids: JSON.stringify(ids), dynamicargtypes: JSON.stringify(types)}};
        blocks[id] = block;
        for (const [name, value] of Object.entries(fixed)) {
            // 固定参数的默认输入框：数字参数是 math_number、其余是 text（积木库里的定义）
            const numeric = schema[block.opcode].inputs[name].shadowOpcode === 'math_number';
            const child = shadow(numeric ? 'math_number' : 'text', numeric ? 'NUM' : 'TEXT', value, id);
            block.inputs[name] = {name, block: child, shadow: child};
        }
        dynamic.forEach((value, index) => {
            const type = types[index];
            const child = shadow(type === 'n' ? 'math_number' : 'text', type === 'n' ? 'NUM' : 'TEXT', value, id);
            block.inputs[ids[index]] = {name: ids[index], block: child, shadow: child};
        });
        return block;
    };
    return {blocks, make};
};
test('DSL block-form output equals the editor-made block', () => {
    const cases = [
        ['getNewObject', 'moreDataTypes.getNewObject([["a", "1"], ["b", "2"]])', {}, ['a', '1', 'b', '2'], ['s', 's', 's', 's']],
        ['getNewList', 'moreDataTypes.getNewList(["x", "y", "z"])', {}, ['x', 'y', 'z'], ['s', 's', 's']],
        ['getPropOfObject', 'moreDataTypes.getPropOfObject("o", "p", ["q", "r"])', {PROP: 'p', NAME_OR_OBJ: 'o'}, ['q', 'r'], ['s', 's']],
        ['createListWithLength', 'moreDataTypes.createListWithLength("3", "0", [4, 5])', {N: '3', VALUE: '0'}, ['4', '5'], ['n', 'n']]
    ];
    for (const [opcode, call, fixed, dynamic, types] of cases) {
        const editor = editorBlocks();
        const root = editor.make(opcode, fixed, dynamic, types);
        const holder = compileOk(`when.flagclicked(() => { looks.say(${call}); });`).blocks;
        const compiled = byOpcode(holder, opcode)[0];
        assert.ok(compiled, opcode);
        assert.equal(compiled.mutation.dynamicargids, root.mutation.dynamicargids, `${opcode} ids`);
        assert.equal(compiled.mutation.dynamicargtypes, root.mutation.dynamicargtypes, `${opcode} types`);
        assert.deepEqual(Object.keys(compiled.inputs).sort(), Object.keys(root.inputs).sort(), `${opcode} inputs`);
        for (const name of Object.keys(root.inputs)) {
            const mine = holder[compiled.inputs[name].block];
            const theirs = editor.blocks[root.inputs[name].block];
            assert.equal(mine.opcode, theirs.opcode, `${opcode}.${name} shadow type`);
            assert.ok(mine.shadow, `${opcode}.${name} is a shadow`);
        }
    }
});
test('a dynamic block with no extra slots still carries an empty mutation (as the editor writes it)', () => {
    const blocks = compileOk(wrap('o = moreDataTypes.getNewObject([]);\nr = moreDataTypes.getPropOfObject(o, "a");')).blocks;
    for (const suffix of ['getNewObject', 'getPropOfObject']) {
        const block = one(blocks, suffix);
        assert.equal(block.mutation.dynamicargids, '[]', suffix);
        assert.equal(block.mutation.dynamicargtypes, '[]', suffix);
    }
});
test('editor-made dynamic blocks round trip through DSL text', () => {
    const editor = editorBlocks();
    const get = editor.make('getPropOfObject', {PROP: 'hp', NAME_OR_OBJ: 'o'}, ['x'], ['s']);
    editor.blocks.sayText = {id: 'sayText', opcode: 'text', parent: 'say', next: null, inputs: {}, fields: {TEXT: {name: 'TEXT', value: 'Hello!'}}, shadow: true, topLevel: false};
    const say = {id: 'say', opcode: 'looks_say', parent: null, next: null, inputs: {MESSAGE: {name: 'MESSAGE', block: get.id, shadow: 'sayText'}}, fields: {}, shadow: false, topLevel: true};
    get.parent = 'say';
    get.topLevel = false;
    editor.blocks.say = say;
    roundTrip(editor.blocks, 'editor getPropOfObject');
});


// ═════════ 3. JS 糖：文字 → 积木结构 ═════════
section('sugar compile');
/** 积木的紧凑签名：影子写成字面量（"x" / 5n），变量写成 $名字，其余 操作码(字段;输入) */
const sig = (blocks, id) => {
    const b = blocks[id];
    if (!b) return '∅';
    if (b.shadow) {
        const value = Object.values(b.fields)[0]?.value;
        return b.opcode === 'text' ? JSON.stringify(value) : b.opcode === 'math_number' ? `${value}n` : `${b.opcode}:${value}`;
    }
    if (b.opcode === 'data_variable') return `$${b.fields.VARIABLE.value}`;
    if (b.opcode === 'data_listcontents') return `@${b.fields.LIST.value}`;
    const parts = [...Object.entries(b.fields).sort().map(([k, f]) => `${k}=${f.value}`),
        ...Object.entries(b.inputs).sort().map(([k, i]) => `${k}=${sig(blocks, i.block)}`)];
    return `${b.opcode.replace(/^(?:moreDataTypes|operator)_/, '')}(${parts.join(',')})`;
};
const hatNext = blocks => {
    const hat = Object.values(blocks).find(b => b.opcode === 'event_whenflagclicked');
    return blocks[hat.next];
};
const exprSig = (expression, theSchema = schema) => {
    const blocks = compileOk(wrap(`r = ${expression};`), {}, theSchema).blocks;
    return sig(blocks, hatNext(blocks).inputs.VALUE.block);
};
const stmtSig = (statement, theSchema = schema) => {
    const blocks = compileOk(wrap(statement), {}, theSchema).blocks;
    return sig(blocks, hatNext(blocks).id);
};
/** 数字字面量放进对象 / 列表时的编码：0 + n */
const E = n => `add(NUM1=0n,NUM2=${n}n)`;
const json = text => JSON.stringify(text);

test('empty and static literals', () => {
    assert.equal(exprSig('{}'), 'getNewObject()');
    assert.equal(exprSig('[]'), 'getNewList()');
    assert.equal(exprSig('{a: 1, b: [1, 2], c: "x", d: true, e: {f: 2}}'),
        `getObjFromJson(VALUE=${json('{"a":1,"b":[1,2],"c":"x","d":true,"e":{"f":2}}')})`);
    assert.equal(exprSig('[1, "2", [3]]'), `getObjFromJson(VALUE=${json('[1,"2",[3]]')})`);
    assert.equal(exprSig('[[], {}]'), `getObjFromJson(VALUE=${json('[[],{}]')})`);
    assert.equal(exprSig('[-1.5, 1e21]'), `getObjFromJson(VALUE=${json('[-1.5,1e+21]')})`);
});
test('literals with expressions become getNewObject / getNewList', () => {
    assert.equal(exprSig('{a: 1, b: r}'), `getNewObject(DYNAMIC_ARGS1="a",DYNAMIC_ARGS2=${E(1)},DYNAMIC_ARGS3="b",DYNAMIC_ARGS4=$r)`);
    assert.equal(exprSig('[1, r, "s", true]'),
        `getNewList(DYNAMIC_ARGS1=${E(1)},DYNAMIC_ARGS2=$r,DYNAMIC_ARGS3="s",DYNAMIC_ARGS4=getObjFromJson(VALUE="true"))`);
    assert.equal(exprSig('{[r]: 2}'), `getNewObject(DYNAMIC_ARGS1=$r,DYNAMIC_ARGS2=${E(2)})`);
    assert.equal(exprSig('{r}'), 'getNewObject(DYNAMIC_ARGS1="r",DYNAMIC_ARGS2=$r)');
    assert.equal(exprSig('{"a b": r, 1: r}'), 'getNewObject(DYNAMIC_ARGS1="a b",DYNAMIC_ARGS2=$r,DYNAMIC_ARGS3="1",DYNAMIC_ARGS4=$r)');
    assert.equal(exprSig('{inner: {x: 1}, y: r}'),
        `getNewObject(DYNAMIC_ARGS1="inner",DYNAMIC_ARGS2=getObjFromJson(VALUE=${json('{"x":1}')}),DYNAMIC_ARGS3="y",DYNAMIC_ARGS4=$r)`);
    // 整数样的键：静态 JSON 不收，改走 getNewObject 保住积木里的书写顺序（运行时引擎仍会把整数样的键提到最前）
    assert.equal(exprSig('{2: "b", 1: "a"}'), 'getNewObject(DYNAMIC_ARGS1="2",DYNAMIC_ARGS2="b",DYNAMIC_ARGS3="1",DYNAMIC_ARGS4="a")');
    // 重复的键：后面的覆盖前面的（和 JS 一样），所以不能折成 JSON
    assert.equal(exprSig('{a: 1, a: 2}'), `getNewObject(DYNAMIC_ARGS1="a",DYNAMIC_ARGS2=${E(1)},DYNAMIC_ARGS3="a",DYNAMIC_ARGS4=${E(2)})`);
});
test('property reads and paths', () => {
    assert.equal(exprSig('o.a'), 'getPropOfObject(NAME_OR_OBJ=$o,PROP="a")');
    assert.equal(exprSig('o["a b"]'), 'getPropOfObject(NAME_OR_OBJ=$o,PROP="a b")');
    assert.equal(exprSig('o[r]'), 'getPropOfObject(NAME_OR_OBJ=$o,PROP=$r)');
    assert.equal(exprSig('o[1]'), 'getPropOfObject(NAME_OR_OBJ=$o,PROP="1")');
    assert.equal(exprSig('o.a.b[2].c'), 'getPropOfObject(DYNAMIC_ARGS1="b",DYNAMIC_ARGS2="2",DYNAMIC_ARGS3="c",NAME_OR_OBJ=$o,PROP="a")');
    // 加括号的接收者不折进路径：先取 o.a 再取它的 b
    assert.equal(exprSig('(o.a).b'), 'getPropOfObject(NAME_OR_OBJ=getPropOfObject(NAME_OR_OBJ=$o,PROP="a"),PROP="b")');
    assert.equal(exprSig('JSON.parse("{}").a'), 'getPropOfObject(NAME_OR_OBJ=getObjFromJson(VALUE="{}"),PROP="a")');
    // .length 不是属性：字符串长度
    assert.equal(exprSig('o.name.length'), 'length(STRING=getPropOfObject(NAME_OR_OBJ=$o,PROP="name"))');
    // Scratch 列表的下标不并进路径
    assert.equal(exprSig('L[1].name'), 'getPropOfObject(NAME_OR_OBJ=data_itemoflist(LIST=L,INDEX=math_integer:1),PROP="name")');
    // 取字符的老写法不变：字符串字面量、模板、非对象的积木调用
    assert.equal(exprSig('"abc"[2]'), 'letter_of(LETTER=math_whole_number:2,STRING="abc")');
});
test('property writes', () => {
    assert.equal(stmtSig('o.a = 5;'), `setPropOfObject(OP=set,NAME_OR_OBJ=$o,PROP="a",VALUE=${E(5)})`);
    assert.equal(stmtSig('o.a = "5";'), 'setPropOfObject(OP=set,NAME_OR_OBJ=$o,PROP="a",VALUE="5")');
    assert.equal(stmtSig('o.a = r;'), 'setPropOfObject(OP=set,NAME_OR_OBJ=$o,PROP="a",VALUE=$r)');
    assert.equal(stmtSig('o.a.b.c = -2;'),
        `setPropOfObject(OP=set,DYNAMIC_ARGS1="b",DYNAMIC_ARGS2="c",NAME_OR_OBJ=$o,PROP="a",VALUE=${E(-2)})`);
    assert.equal(stmtSig('o.a = true;'), 'setPropOfObject(OP=set,NAME_OR_OBJ=$o,PROP="a",VALUE=getObjFromJson(VALUE="true"))');
    assert.equal(stmtSig('o.a += 2;'), 'setPropOfObject(OP=add,NAME_OR_OBJ=$o,PROP="a",VALUE="2")');
    assert.equal(stmtSig('o.a -= 2;'), 'setPropOfObject(OP=add,NAME_OR_OBJ=$o,PROP="a",VALUE="-2")');
    assert.equal(stmtSig('o.a -= r;'), 'setPropOfObject(OP=add,NAME_OR_OBJ=$o,PROP="a",VALUE=subtract(NUM1=0n,NUM2=$r))');
    assert.equal(stmtSig('o.a++;'), 'setPropOfObject(OP=add,NAME_OR_OBJ=$o,PROP="a",VALUE="1")');
    assert.equal(stmtSig('o.a--;'), 'setPropOfObject(OP=add,NAME_OR_OBJ=$o,PROP="a",VALUE="-1")');
    assert.equal(stmtSig('o.list[r] = [];'), 'setPropOfObject(OP=set,DYNAMIC_ARGS1=$r,NAME_OR_OBJ=$o,PROP="list",VALUE=getNewList())');
    assert.equal(stmtSig('(o.a).b = 1;'),
        `setPropOfObject(OP=set,NAME_OR_OBJ=getPropOfObject(NAME_OR_OBJ=$o,PROP="a"),PROP="b",VALUE=${E(1)})`);
});
test('delete', () => {
    assert.equal(stmtSig('delete o.a;'), 'delPropOfObject(NAME_OR_OBJ=$o,PROP="a")');
    assert.equal(stmtSig('delete o.a.b;'), 'delPropOfObject(NAME_OR_OBJ=getPropOfObject(NAME_OR_OBJ=$o,PROP="a"),PROP="b")');
    assert.equal(stmtSig('delete o[r];'), 'delPropOfObject(NAME_OR_OBJ=$o,PROP=$r)');
});
test('operators and global functions', () => {
    assert.equal(exprSig('typeof o.a'), 'typeOf(VALUE=getPropOfObject(NAME_OR_OBJ=$o,PROP="a"))');
    assert.equal(exprSig('typeof 5'), `typeOf(VALUE=${E(5)})`);
    assert.equal(exprSig('"k" in o'), 'ifObjectPropExist(NAME_OR_OBJ=$o,PROP="k")');
    assert.equal(exprSig('o.has("k")'), 'ifObjectPropExist(NAME_OR_OBJ=$o,PROP="k")');
    assert.equal(exprSig('size(o)'), 'sizeOfObject(NAME_OR_OBJ=$o)');
    assert.equal(exprSig('Object.keys(o)'), 'getAllProperties(OPTION=keys,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('Object.values(o)'), 'getAllProperties(OPTION=values,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('Object.entries(o)'), 'getAllProperties(OPTION=entries,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('keyAt(o, 2)'), 'getPropOfObjectByIdx(OPTION=name,IDX=2n,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('valueAt(o, r)'), 'getPropOfObjectByIdx(OPTION=value,IDX=$r,NAME_OR_OBJ=$o)');
    assert.equal(exprSig('JSON.stringify(o)'), 'JSONOf(VALUE=$o)');
    assert.equal(exprSig('JSON.parse("[1]")'), 'getObjFromJson(VALUE="[1]")');
    assert.equal(exprSig('JSON.parse(r)'), 'getObjFromJson(VALUE=$r)');
    assert.equal(exprSig('clone(o)'), 'copyFrom(OP=shallow,OBJ=$o)');
    assert.equal(exprSig('structuredClone(o)'), 'copyFrom(OP=deep,OBJ=$o)');
    assert.equal(exprSig('Array.isArray(o)'), 'checkType(TYPE=list,VALUE=$o)');
    assert.equal(exprSig('isObject(o)'), 'checkType(TYPE=obj,VALUE=$o)');
    assert.equal(exprSig('isObjectOrList(o)'), 'checkType(TYPE=lOrO,VALUE=$o)');
    assert.equal(exprSig('same(o, 5)'), `strictlyEqual(A=$o,B=${E(5)})`);
    assert.equal(exprSig('list(3, 0)'), `createListWithLength(N=3n,VALUE=${E(0)})`);
    assert.equal(exprSig('list([3, 4, r], "x")'), 'createListWithLength(DYNAMIC_ARGS1=4n,DYNAMIC_ARGS2=$r,N=3n,VALUE="x")');
    assert.equal(exprSig('pick(o, ["a"])'), `getSubObject(TYPE=obj,KEYS=getObjFromJson(VALUE=${json('["a"]')}),OBJ=$o)`);
    assert.equal(exprSig('pickValues(o, r)'), 'getSubObject(TYPE=v,KEYS=$r,OBJ=$o)');
    assert.equal(stmtSig('Object.assign(o, r);'), 'mergeObject(NAME_OR_OBJ=$o,OBJ=$r)');
    assert.equal(stmtSig('o.clear();'), 'clear(NAME=$o)');
});
test('list methods', () => {
    assert.equal(stmtSig('o.push(1);'), `addItemToList2(OP=add,NAME_OR_OBJ=$o,VALUE=${E(1)})`);
    assert.equal(stmtSig('o.items.push("x");'), 'addItemToList2(OP=add,DYNAMIC_ARGS1="items",NAME_OR_OBJ=$o,VALUE="x")');
    assert.equal(stmtSig('o.a[r].push(r);'), 'addItemToList2(OP=add,DYNAMIC_ARGS1="a",DYNAMIC_ARGS2=$r,NAME_OR_OBJ=$o,VALUE=$r)');
    assert.equal(stmtSig('o.pushUnique(r);'), 'addItemToList2(OP=addIfNotExists,NAME_OR_OBJ=$o,VALUE=$r)');
    assert.equal(stmtSig('o.removeValue(r);'), 'addItemToList2(OP=remove,NAME_OR_OBJ=$o,VALUE=$r)');
    assert.equal(stmtSig('(o.items).push(r);'),
        'addItemToList2(OP=add,NAME_OR_OBJ=getPropOfObject(NAME_OR_OBJ=$o,PROP="items"),VALUE=$r)');
    assert.equal(stmtSig('o.insert(2, r);'), 'insertItemIntoList(IDX=2n,NAME_OR_OBJ=$o,VALUE=$r)');
    assert.equal(stmtSig('o.items.insert(1, "z");'),
        'insertItemIntoList(IDX=1n,NAME_OR_OBJ=getPropOfObject(NAME_OR_OBJ=$o,PROP="items"),VALUE="z")');
    assert.equal(exprSig('o.indexOf(r)'), 'indexOf(N=1n,NAME_OR_OBJ=$o,VALUE=$r)');
    assert.equal(exprSig('o.lastIndexOf(r)'), 'indexOf(N=-1n,NAME_OR_OBJ=$o,VALUE=$r)');
    assert.equal(exprSig('o.nthIndexOf(r, 2)'), 'indexOf(N=2n,NAME_OR_OBJ=$o,VALUE=$r)');
    assert.equal(exprSig('o.pop()'), 'pop(IDX=-1n,LIST=$o)');
    assert.equal(exprSig('o.pop(1)'), 'pop(IDX=1n,LIST=$o)');
    assert.equal(exprSig('o.range(2, -1)'), 'slice(A="2",B="-1",NAME_OR_OBJ=$o)');
    assert.equal(exprSig('o.join(",")'), 'join(CH=",",NAME_OR_OBJ=$o)');
    assert.equal(exprSig('r.split(",")'), 'split(CH=",",STR=$r)');
    assert.equal(exprSig('"a,b".split(",")'), 'split(CH=",",STR="a,b")');
    assert.equal(exprSig('o.concat(r)'), 'mergeList(OP=merge,LIST1=$o,LIST2=$r)');
    assert.equal(exprSig('o.union(r)'), 'mergeList(OP=union,LIST1=$o,LIST2=$r)');
    assert.equal(exprSig('o.intersection(r)'), 'mergeList(OP=intersec,LIST1=$o,LIST2=$r)');
    assert.equal(exprSig('o.difference(r)'), 'mergeList(OP=diff,LIST1=$o,LIST2=$r)');
    for (const [method, op] of [['sort', 'asc'], ['sortDesc', 'desc'], ['reverse', 'rev'], ['shuffle', 'shuf'], ['dedupe', 'dedup']]) {
        assert.equal(stmtSig(`o.${method}();`), `opList(OP=${op},NAME_OR_OBJ=$o)`);
    }
    assert.equal(stmtSig('o.sortBy("score");'), 'sortListByProp(OP=asc,NAME_OR_OBJ=$o,PROP="score")');
    assert.equal(stmtSig('o.sortByDesc("score");'), 'sortListByProp(OP=desc,NAME_OR_OBJ=$o,PROP="score")');
});
test('temporary data and configuration', () => {
    assert.equal(stmtSig('store.set("k", 1);'), `setTempData(OP=set,NAME="k",VALUE=${E(1)})`);
    assert.equal(stmtSig('store.add("k", 2);'), 'setTempData(OP=add,NAME="k",VALUE="2")');
    assert.equal(exprSig('store.get("k")'), 'getTempData(NAME="k")');
    assert.equal(exprSig('store.has("k")'), 'ifTempDataExist(NAME="k")');
    assert.equal(exprSig('store.names()'), 'listAllData()');
    assert.equal(stmtSig('store.delete("k");'), 'delTempData(NAME="k")');
    assert.equal(stmtSig('store.clear();'), 'deleteAllTempData()');
    assert.equal(stmtSig('ads.autoCreate(true);'), 'setAutoCreate(ON=moreDataTypes_menu_ON_OFF:on)');
    assert.equal(stmtSig('ads.autoCreate(false);'), 'setAutoCreate(ON=moreDataTypes_menu_ON_OFF:off)');
    assert.equal(stmtSig('ads.indexStart(0);'), 'indexStart(IDX=moreDataTypes_menu_1OR0:0)');
    assert.equal(stmtSig('ads.allowJSON(false);'), 'allowInputJSON(ON=moreDataTypes_menu_ON_OFF:off)');
    assert.equal(stmtSig('ads.showPrefix(false);'), 'setShowPrefix(ON=moreDataTypes_menu_ON_OFF:off)');
    assert.equal(stmtSig('ads.caseSensitive(true);'), 'setCase(ON=moreDataTypes_menu_ON_OFF:on)');
});


// ═════════ 4. 往返：积木 → 文字 → 积木 ═════════
section('round trip');
const SUGAR_SOURCES = [
    // 字面量
    'o = {};', 'o = [];', 'o = {a: 1, b: [1, 2], c: "x", d: true, e: {f: 2}};', 'o = [1, "2", [3], {k: "v"}];',
    'o = {a: 1, b: r};', 'o = [1, r, "s", true, {}, []];', 'o = {[r]: 2, "a b": r, 1: r};', 'o = {inner: {x: 1}, y: r};',
    'o = {2: "b", 1: "a"};', 'o = {a: 1, a: 2};', 'o = [[1, 2], [3, r]];', 'o = {a: {}, b: r};', 'o = [-1, -0.5, 1e21, 0.1, 5, 1.5e-7];',
    'o = {a: "5", b: 5, c: "05", d: -3, e: "", f: "x y"};',
    // 读写
    'r = o.a;', 'r = o["a b"];', 'r = o[r];', 'r = o[1];', 'r = o[-1];', 'r = o.a.b[2].c;', 'r = (o.a).b;', 'r = ((o.a).b).c;',
    'r = o.a[r].b;', 'r = o["1"].x;', 'r = o["01"];', 'r = o[""];', 'r = o["length"];', 'r = o["class"];', 'r = o.constructor;',
    'o.a = 5;', 'o.a = "5";', 'o.a = r;', 'o.a = -2;', 'o.a = true;', 'o.a = {b: r};', 'o.a = [];', 'o.a = [1, 2];',
    'o.a.b.c = 1;', 'o.a[r].c = "z";', 'o[r] = 1;', '(o.a).b = 1;', '(o.a.b).c = r;',
    'o.a += 2;', 'o.a += r;', 'o.a -= 2;', 'o.a -= r;', 'o.a++;', 'o.a--;', 'o.a.b += 1;', 'o.a += -3;', 'o.a += 1.5;', 'o.a += o.b;',
    'delete o.a;', 'delete o.a.b;', 'delete o[r];', 'delete (o.a).b;', 'delete o.a[1].c;',
    // 函数、运算符
    'r = typeof o.a;', 'r = typeof 5;', 'r = typeof (r + 1);', 'r = typeof -r;', 'r = "k" in o;', 'r = o.has("k");', 'r = o.a.has(r);',
    'r = size(o);', 'r = size(o.a);', 'r = Object.keys(o);', 'r = Object.values(o.a);', 'r = Object.entries(o);',
    'r = keyAt(o, 2);', 'r = valueAt(o, r);', 'r = JSON.stringify(o);', 'r = JSON.stringify(5);', 'r = JSON.parse("[1]");',
    'r = JSON.parse(\'{"a": 1}\');', 'r = JSON.parse("5");', 'r = JSON.parse(r);', 'r = JSON.parse("true");', 'r = JSON.parse("{}");',
    'r = JSON.parse("[]");', 'r = clone(o);', 'r = structuredClone(o.a);', 'r = Array.isArray(o);', 'r = isObject(o);',
    'r = isObjectOrList(o);', 'r = same(o, 5);', 'r = same(o.a, r);', 'r = list(3, 0);', 'r = list(3, "0");', 'r = list([3, 4, r], "x");',
    'r = list(r, {});', 'r = pick(o, ["a", "b"]);', 'r = pickValues(o, r);', 'r = pick(o, o.keys);',
    'Object.assign(o, r);', 'Object.assign(o.a, {x: r});', 'o.clear();', 'o.a.clear();',
    // 列表方法
    'o.push(1);', 'o.push("x");', 'o.push(r);', 'o.items.push("x");', 'o.a[r].push(r);', 'o.pushUnique(r);', 'o.removeValue(r);',
    '(o.items).push(r);', '(o.a).items.push(1);', 'o.insert(2, r);', 'o.items.insert(1, "z");', 'o.insert(-1, 5);',
    'r = o.indexOf(r);', 'r = o.indexOf("a");', 'r = o.lastIndexOf(r);', 'r = o.nthIndexOf(r, 2);', 'r = o.nthIndexOf(r, -2);',
    'r = o.nthIndexOf(r, r);', 'r = o.pop();', 'r = o.pop(1);', 'r = o.pop(r);', 'r = o.items.pop();', 'r = o.range(2, -1);',
    'r = o.range(r, 3);', 'r = o.join(",");', 'r = o.join("");', 'r = r.split(",");', 'r = "a,b".split(",");', 'r = o.a.split(r);',
    'r = o.concat(r);', 'r = o.union(o.a);', 'r = o.intersection(r);', 'r = o.difference(r);',
    'o.sort();', 'o.sortDesc();', 'o.reverse();', 'o.shuffle();', 'o.dedupe();', 'o.a.sort();', 'o.sortBy("score");', 'o.sortByDesc(r);',
    // 临时数据、配置
    'store.set("k", 1);', 'store.set("k", o);', 'store.set(r, {a: r});', 'store.add("k", 2);', 'store.add("k", r);', 'r = store.get("k");',
    'r = store.get(r).a;', 'r = store.has("k");', 'r = store.names();', 'store.delete("k");', 'store.clear();',
    'ads.autoCreate(true);', 'ads.autoCreate(false);', 'ads.indexStart(0);', 'ads.indexStart(1);', 'ads.allowJSON(false);',
    'ads.showPrefix(false);', 'ads.caseSensitive(true);',
    // 组合
    'if (o.has("hp") && !("zz" in o)) { o.hp -= 1; }', 'while (size(o.items) > 0) { r = o.items.pop(); }',
    'for (let i = 1; i <= size(o); i++) { r = valueAt(o, i); o[keyAt(o, i)] = r; }',
    'r = o.a + o.b * 2;', 'r = `${o.name}: ${o.hp}`;', 'looks.say(o.name);', 'looks.say(`hp ${o.hp}`);', 'r = o.name == "bob" ? 1 : 0;',
    'if (typeof o.hp == "number") { o.hp++; }', 'if (Array.isArray(o.items) && o.items.indexOf(r) > 0) { o.items.removeValue(r); }',
    'r = o.items[1].name;', 'r = L[1].name;', 'L.push(o.a);', 'r = L.length + size(o);', 'r = L[2];'
];
test('every sugar source round trips in both styles, with and without a base', () => {
    for (const source of SUGAR_SOURCES) {
        const result = compileOk(wrap(source));
        roundTrip(result.blocks, source);
    }
});
test('JS style prints sugar, blocks style prints calls', () => {
    const {blocks} = compileOk(wrap('o.hp += 5;\nr = o.pos.x;\no.items.push(1);'));
    const js = print(blocks, 'js');
    assert.match(js, /o\.hp \+= 5;/);
    assert.match(js, /r = o\.pos\.x;/);
    assert.match(js, /o\.items\.push\(1\);/);
    const blockStyle = print(blocks, 'blocks');
    assert.match(blockStyle, /moreDataTypes\.setPropOfObject\(/);
    assert.match(blockStyle, /moreDataTypes\.getPropOfObject\(/);
    assert.doesNotMatch(blockStyle, /\+=|\.push\(/);
});
test('printed sugar reads like JavaScript', () => {
    const {blocks} = compileOk(wrap([
        'o = {name: "bob", hp: 100, tags: ["a", "b"]};', 'o.pos = {x: 1, y: r};', 'o.hp += 5;', 'o.items = [];', 'o.items.push(3);',
        'r = o.pos.x + o.hp;', 'delete o.pos.y;', 'if ("hp" in o) { r = typeof o.hp; }'].join('\n')));
    const text = print(blocks, 'js');
    for (const expected of ['o = { name: "bob", hp: 100, tags: ["a", "b"] };', 'o.pos = { x: 1, y: r };', 'o.hp += 5;', 'o.items = [];',
        'o.items.push(3);', 'r = o.pos.x + o.hp;', 'delete o.pos.y;', 'if (o.has("hp")) {', 'r = typeof o.hp;']) {
        assert.ok(text.includes(expected), `${expected}\n${text}`);
    }
});

// ═════════ 5. 积木 → 文字：写不成糖的形状回退成块式调用，仍然无损 ═════════
section('fallbacks');
/** 手工造积木：输入值 string → 文字影子，number → math_number 影子，{ref: id} → 盖在影子上的积木 */
const toBlocks = () => {
    const blocks = {};
    let counter = 0;
    const fresh = () => `t${++counter}`;
    const shadowOf = (opcode, fieldName, value, parent) => {
        const id = fresh();
        blocks[id] = {id, opcode, parent, next: null, inputs: {}, fields: {[fieldName]: {name: fieldName, value}}, shadow: true, topLevel: false};
        return id;
    };
    const make = (opcode, {inputs = {}, fields = {}, mutation, parent = null, next = null, defaults = 'text'} = {}) => {
        const id = fresh();
        const block = {id, opcode, parent, next, inputs: {}, fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, {name: k, value: v}])),
            shadow: false, topLevel: parent === null, ...(parent === null ? {x: 0, y: 60 * counter} : {}), ...(mutation ? {mutation: {tagName: 'mutation', children: [], ...mutation}} : {})};
        blocks[id] = block;
        for (const [name, value] of Object.entries(inputs)) {
            if (value && typeof value === 'object' && 'ref' in value) {
                const covered = blocks[value.ref];
                covered.parent = id;
                covered.topLevel = false;
                // 布尔槽（条件）没有影子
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
    const variable = (name, parent = null) => {
        const id = fresh();
        blocks[id] = {id, opcode: 'data_variable', parent, next: null, inputs: {}, shadow: false, topLevel: parent === null,
            fields: {VARIABLE: {name: 'VARIABLE', value: name, id: `var-${name}`}}};
        return blocks[id];
    };
    /** 把一个 reporter 放进 say 里当成一个脚本 */
    const say = reporter => {
        const block = make('looks_say', {inputs: {MESSAGE: {ref: reporter.id}}});
        return block;
    };
    return {blocks, make, dyn, variable, say, shadowOf};
};
const printedText = (blocks, style = 'js') => print(blocks, style);
test('input-box text in the receiver slot is a temporary data name: block form, never sugar', () => {
    const t = toBlocks();
    t.say(t.make('moreDataTypes_getPropOfObject', {inputs: {PROP: 'hp', NAME_OR_OBJ: 'player'}, mutation: t.dyn(0)}));
    const text = printedText(t.blocks);
    assert.match(text, /moreDataTypes\.getPropOfObject\("player", "hp"/);
    roundTrip(t.blocks, 'literal receiver');
    for (const [opcode, inputs, fields] of [
        ['sizeOfObject', {NAME_OR_OBJ: 'list'}, {}], ['delPropOfObject', {NAME_OR_OBJ: 'o', PROP: 'a'}, {}],
        ['ifObjectPropExist', {NAME_OR_OBJ: 'o', PROP: 'a'}, {}], ['clear', {NAME: 'o'}, {}],
        ['insertItemIntoList', {NAME_OR_OBJ: 'l', IDX: 1, VALUE: 'x'}, {}], ['indexOf', {NAME_OR_OBJ: 'l', VALUE: 'x', N: -1}, {}],
        ['opList', {NAME_OR_OBJ: 'l'}, {OP: 'asc'}], ['join', {CH: ',', NAME_OR_OBJ: 'l'}, {}], ['pop', {LIST: 'l', IDX: -1}, {}]]) {
        const u = toBlocks();
        const block = u.make(`moreDataTypes_${opcode}`, {inputs, fields});
        const holder = ['sizeOfObject', 'ifObjectPropExist', 'indexOf', 'pop', 'join'].includes(opcode) ? u.say(block) : block;
        assert.ok(holder);
        const out = printedText(u.blocks);
        assert.match(out, new RegExp(`moreDataTypes\\.${opcode}\\(`), `${opcode}\n${out}`);
        roundTrip(u.blocks, `literal receiver ${opcode}`);
    }
});
test('editor default blocks (everything typed into input boxes) print as block calls and round trip', () => {
    const t = toBlocks();
    const set = t.make('moreDataTypes_setPropOfObject', {inputs: {NAME_OR_OBJ: 'object', PROP: 'prop', VALUE: 'thing'}, fields: {OP: 'set'}, mutation: t.dyn(0)});
    t.make('moreDataTypes_addItemToList2', {inputs: {NAME_OR_OBJ: 'list', VALUE: 'thing'}, fields: {OP: 'add'}, mutation: t.dyn(0)});
    t.say(t.make('moreDataTypes_getNewObject', {inputs: {DYNAMIC_ARGS1: 'a', DYNAMIC_ARGS2: 'b'}, mutation: t.dyn(2)}));
    assert.ok(set);
    roundTrip(t.blocks, 'defaults');
});
test('a value typed into a property slot prints as a string literal (it is text at run time)', () => {
    const t = toBlocks();
    const o = t.variable('o');
    t.make('moreDataTypes_setPropOfObject', {inputs: {NAME_OR_OBJ: {ref: o.id}, PROP: 'hp', VALUE: '100'}, fields: {OP: 'set'}, mutation: t.dyn(0)});
    const text = printedText(t.blocks);
    assert.match(text, /o\.hp = "100";/);
    roundTrip(t.blocks, 'text value');
    const n = toBlocks();
    const o2 = n.variable('o');
    n.make('moreDataTypes_setPropOfObject', {inputs: {NAME_OR_OBJ: {ref: o2.id}, PROP: 'hp', VALUE: '100'}, fields: {OP: 'add'}, mutation: n.dyn(0)});
    assert.match(printedText(n.blocks), /o\.hp \+= 100;/);
    roundTrip(n.blocks, 'add numeric text');
});
test('shapes the parser would read differently fall back to block calls', () => {
    // 1. getNewObject / getNewList 里全是静态值：字面量会被编成 getObjFromJson，所以这块只能写块式
    const a = toBlocks();
    const o = a.variable('o');
    const make = (parent, inputs) => a.make('moreDataTypes_getNewObject', {inputs, mutation: a.dyn(Object.keys(inputs).length)});
    a.say(make(o, {DYNAMIC_ARGS1: 'a', DYNAMIC_ARGS2: 'b'}));
    assert.match(printedText(a.blocks), /moreDataTypes\.getNewObject\(\[\["a", "b"\]\]\)/);
    roundTrip(a.blocks, 'static getNewObject');
    // 2. += 接文字：读回来是报错，写成块式
    const b = toBlocks();
    const ob = b.variable('o');
    b.make('moreDataTypes_setPropOfObject', {inputs: {NAME_OR_OBJ: {ref: ob.id}, PROP: 'k', VALUE: 'abc'}, fields: {OP: 'add'}, mutation: b.dyn(0)});
    assert.match(printedText(b.blocks), /moreDataTypes\.setPropOfObject\(/);
    roundTrip(b.blocks, 'add text');
    // 3. getObjFromJson 的文字不是规范 JSON
    const c = toBlocks();
    for (const text of ['{"a": 1}', '{"a":1,}', '[1, 2]', '{}', '[]', '5', '"s"', 'null', '{"1":1}', '{"__proto__":1}', '{"a":1,"a":2}', '[1e2]', '[-0]', '  [1]']) {
        const t = toBlocks();
        t.say(t.make('moreDataTypes_getObjFromJson', {inputs: {VALUE: text}}));
        roundTrip(t.blocks, `json ${text}`);
    }
    assert.ok(c);
    // 4. 数字加编码以外的 add：普通加法照常打印
    const d = toBlocks();
    const od = d.variable('o');
    const sum = d.make('operator_add', {inputs: {NUM1: 1, NUM2: 5}});
    d.make('moreDataTypes_setPropOfObject', {inputs: {NAME_OR_OBJ: {ref: od.id}, PROP: 'k', VALUE: {ref: sum.id}}, fields: {OP: 'set'}, mutation: d.dyn(0)});
    assert.match(printedText(d.blocks), /o\.k = 1 \+ 5;/);
    roundTrip(d.blocks, 'plain sum');
});
test('blocks with a mutation that does not match their slots fall back, then round trip', () => {
    // 槽数和 mutation 对不上（老作品 / 手改过的存档）：不写成糖
    const t = toBlocks();
    const o = t.variable('o');
    t.make('moreDataTypes_getPropOfObject', {inputs: {NAME_OR_OBJ: {ref: o.id}, PROP: 'a', DYNAMIC_ARGS1: 'b'}, mutation: t.dyn(2)});
    const text = printedText(t.blocks);
    assert.doesNotMatch(text, /o\.a\.b/);
    roundTrip(t.blocks, 'mismatched mutation');
    // 没有 mutation 的动态积木（早期存档）
    const u = toBlocks();
    const ou = u.variable('o');
    u.make('moreDataTypes_getPropOfObject', {inputs: {NAME_OR_OBJ: {ref: ou.id}, PROP: 'a'}});
    roundTrip(u.blocks, 'no mutation');
});
test('object-looking receivers of letter_of / length print as block calls', () => {
    const t = toBlocks();
    const o = t.variable('o');
    const letter = t.make('operator_letter_of', {inputs: {LETTER: 1, STRING: {ref: o.id}}});
    t.say(letter);
    const text = printedText(t.blocks);
    assert.match(text, /operator\.letter_of\((?:num\()?1\)?, o\)/);
    assert.doesNotMatch(text, /o\[1\]/);
    roundTrip(t.blocks, 'letter of variable');
    const u = toBlocks();
    const get = u.make('moreDataTypes_getPropOfObject', {inputs: {NAME_OR_OBJ: 'x', PROP: 'name'}, mutation: u.dyn(0)});
    u.say(u.make('operator_length', {inputs: {STRING: {ref: get.id}}}));
    assert.match(printedText(u.blocks), /operator\.length\(moreDataTypes\.getPropOfObject/);
    roundTrip(u.blocks, 'length of property');
});
test('variables named like sugar namespaces are renamed', () => {
    const text = print(compileOk('const store = stage.variable("store", 0);\nconst Object = stage.variable("Object", 0);\nwhen.flagclicked(() => { store = 1; Object = 2; });',
        {}, coreSchema).blocks, 'js', schema);
    assert.match(text, /store2 = sprite\.variable\("store"/);
    assert.match(text, /Object2 = sprite\.variable\("Object"/);
});


// ═════════ 6. 语义陷阱：诊断和提示 ═════════
section('traps');
const codesOf = source => diagnostics(wrap(source)).map(item => item.code);
const warningCodes = source => warnings(wrap(source)).map(item => item.code);
test('null cannot be stored or compared (a missing property reads as "")', () => {
    assert.deepEqual(codesOf('r = o.k == null;'), ['E_MDT_NULL']);
    assert.deepEqual(codesOf('r = o.k != null;'), ['E_MDT_NULL']);
    assert.deepEqual(codesOf('o.k = null;'), ['E_MDT_NULL']);
    assert.deepEqual(codesOf('o = [1, null, r];'), ['E_MDT_NULL']);
    const [diagnostic] = diagnostics(wrap('r = o.k == null;'));
    assert.match(diagnostic.fix, /o\.k == ""|has\("k"\)/);
    // 静态字面量里的 null 和动态路径一样报错（以前静默编成 JSON null：读出来是 ""，size 还会计数）
    assert.deepEqual(codesOf('o = {a: null};'), ['E_MDT_NULL']);
    assert.deepEqual(codesOf('o = {a: {b: null}};'), ['E_MDT_NULL']);
    assert.deepEqual(codesOf('o = [null];'), ['E_MDT_NULL']);
});
test('+= on a property adds numbers, it never joins text', () => {
    assert.deepEqual(codesOf('o.s += "x";'), ['E_MDT_ADD_TEXT']);
    assert.deepEqual(codesOf('o.s += `x${r}`;'), ['E_MDT_ADD_TEXT']);
    assert.deepEqual(codesOf('o.s += 1;'), []);
    assert.deepEqual(codesOf('o.s += r;'), []);
    assert.deepEqual(codesOf('store.add("k", 1);'), []);
    assert.match(diagnostics(wrap('o.s += "x";'))[0].fix, /o\.k = `\$\{o\.k\}text`/);
    // *= /= 等不支持：写出来
    assert.deepEqual(codesOf('o.k *= 2;'), ['E_JS_EXPR']);
    assert.match(diagnostics(wrap('o.k *= 2;'))[0].fix, /o\.k = o\.k \* v/);
});
test('a string literal in the receiver slot is a temporary-data name, not text', () => {
    assert.deepEqual(codesOf('r = "cfg".k;'), ['E_MDT_RECEIVER']);
    assert.deepEqual(codesOf('"cfg".k = 1;'), ['E_MDT_RECEIVER']);
    assert.deepEqual(codesOf('"cfg".push(1);'), ['E_MDT_RECEIVER']);
    assert.deepEqual(codesOf('r = "cfg".indexOf(1);'), ['E_MDT_RECEIVER']);
    assert.deepEqual(codesOf('delete "cfg".k;'), ['E_MDT_RECEIVER']);
    assert.match(diagnostics(wrap('r = "cfg".k;'))[0].fix, /store\.get\("cfg"\)/);
    // 文字的 split / join 参数、模板、取字符不受影响
    assert.deepEqual(codesOf('r = "a,b".split(",");'), []);
    assert.deepEqual(codesOf('r = "abc"[2];'), []);
    assert.deepEqual(codesOf('r = `${o.name}`.length;'), []);
});
test('indexOf takes a value only; N = 0 is the extension quirk', () => {
    assert.deepEqual(codesOf('r = o.indexOf(r, 2);'), ['E_MDT_INDEXOF']);
    assert.match(diagnostics(wrap('r = o.indexOf(r, 2);'))[0].fix, /lastIndexOf.*nthIndexOf/);
    assert.deepEqual(warningCodes('r = o.nthIndexOf(r, 0);'), ['W_MDT_INDEXOF_ZERO']);
    assert.deepEqual(warningCodes('r = o.nthIndexOf(r, 1);'), []);
});
test('.length of an explicit object / list value is the text length: warned; a property path has no type, so it is not', () => {
    assert.deepEqual(warningCodes('r = Object.keys(o).length;'), ['W_MDT_LENGTH']);
    assert.deepEqual(warningCodes('r = JSON.parse(r).length;'), ['W_MDT_LENGTH']);
    assert.deepEqual(warningCodes('r = [1, 2].length;'), ['W_MDT_LENGTH']);
    assert.deepEqual(warningCodes('r = o.range(1, 2).length;'), ['W_MDT_LENGTH']);
    assert.match(warnings(wrap('r = Object.keys(o).length;'))[0].fix, /size\(x\)/);
    // o.name.length 可能是字符串的长度：没有类型信息，不提醒（运行时仍是值的文字长度）
    assert.deepEqual(warningCodes('r = o.items.length;'), []);
    assert.deepEqual(warningCodes('r = o.a.b.length;'), []);
    // 变量、Scratch 列表、字符串字面量：原来的含义，不提醒
    assert.deepEqual(warningCodes('r = L.length;'), []);
    assert.deepEqual(warningCodes('r = r.length;'), []);
    assert.deepEqual(warningCodes('r = "abc".length;'), []);
    assert.deepEqual(warningCodes('r = `${o.a}`.length;'), []);
});
test('index 0 and == against literals', () => {
    // 路径上的 0 可能是对象的键 "0"（接收者类型未知）：不提示；列表专用的 insert(0, v) 才提示
    assert.deepEqual(warningCodes('r = o.items[0];'), []);
    assert.deepEqual(warningCodes('o.items.insert(0, 1);'), ['W_INDEX_FROM_ONE']);
    assert.deepEqual(warningCodes('r = o.items[1];'), []);
    assert.deepEqual(warningCodes('r = o == {};'), ['W_MDT_EQ']);
    assert.deepEqual(warningCodes('r = o != [];'), ['W_MDT_EQ']);
    assert.deepEqual(warningCodes('r = o.k == "";'), []);
});
test('an object is not a condition (always true in Scratch): the Boolean slot rule already refuses it', () => {
    for (const source of ['if (o) { r = 1; }', 'if (o.hp) { r = 1; }', 'while (o.items) { r = 1; }', 'if (size(o)) { r = 1; }']) {
        const found = diagnostics(wrap(source));
        assert.ok(found.length >= 1 && found.every(item => item.code === 'E_SLOT_TYPE'), `${source} ${JSON.stringify(found)}`);
    }
    assert.deepEqual(codesOf('if (size(o) > 0) { r = 1; }'), []);
    assert.deepEqual(codesOf('if (o.has("hp")) { r = 1; }'), []);
});
test('unsupported spellings say what to write instead', () => {
    assert.deepEqual(codesOf('o = {...r};'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('o = [...L, r];'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('o = {f() { return 1; }};'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('o.push(...r);'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('store.bogus(1);'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('ads.bogus(1);'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('ads.autoCreate(1);'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('ads.indexStart(2);'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('JSON.bogus(1);'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('r = size();'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('r = same(o);'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('o.pop(1, 2);'), ['E_JS_EXPR']);
    assert.deepEqual(codesOf('delete o;'), ['E_JS_EXPR']);
    const loop = diagnostics(wrap('for (const k of Object.keys(o)) { r = k; }'));
    assert.equal(loop[0].code, 'E_UNSUPPORTED');
    assert.match(loop[0].fix, /keyAt\(o, i\)/);
});
test('Scratch lists keep their own methods; includes stays text includes', () => {
    assert.equal(stmtSig('L.push(1);'), 'data_addtolist(LIST=L,ITEM="1")');
    assert.equal(exprSig('L.indexOf(2)'), 'data_itemnumoflist(LIST=L,ITEM="2")');
    assert.equal(exprSig('r.includes("a")'), 'contains(STRING1=$r,STRING2="a")');
    assert.equal(exprSig('o.name.includes("a")'), 'contains(STRING1=getPropOfObject(NAME_OR_OBJ=$o,PROP="name"),STRING2="a")');
    // Scratch 列表的 .k 不是对象属性
    assert.ok(diagnostics(wrap('r = L.k;')).length >= 1);
});
test('without the extension nothing changes', () => {
    const plain = source => compileDsl(wrap(source), {schema: coreSchema, autoLayout: false});
    assert.deepEqual(plain('r = o.a;').diagnostics.map(item => item.code), ['E_JS_EXPR']);
    assert.deepEqual(plain('o.a = 1;').diagnostics.map(item => item.code), ['E_JS_EXPR']);
    assert.deepEqual(plain('r = typeof o;').diagnostics.map(item => item.code), ['E_JS_EXPR']);
    assert.deepEqual(plain('r = o.length;').diagnostics, []);
    assert.deepEqual(plain('r = "abc"[2];').diagnostics, []);
    assert.deepEqual(plain('L.push(1);').diagnostics, []);
    assert.deepEqual(plain('r = r[2];').diagnostics, []);
    // 「x[i]」在装了扩展时是属性访问，没装时仍是取字符
    assert.equal(exprSig('r[2]'), 'getPropOfObject(NAME_OR_OBJ=$r,PROP="2")');
    const letter = compileOk(wrap('r = r[2];'), {}, coreSchema).blocks;
    assert.ok(Object.values(letter).some(block => block.opcode === 'operator_letter_of'));
});


// ═════════ 7. 别的扩展 id、变量里的对象值 ═════════
section('ids and stored values');
test('the sugar works whatever the extension id is called (线上 moreDataTypes、开发版 test、集市版 test.moreDataTypes)', () => {
    const subset = SUGAR_SOURCES.filter((_, index) => index % 3 === 0 || /size|Object|store|ads|push|JSON/.test(SUGAR_SOURCES[index]));
    for (const id of ['test', 'test.moreDataTypes']) {
        const other = schemaFor(fixtureExtensions(id));
        const prefix = `${id}_`;
        assert.ok(other[`${prefix}getPropOfObject`].variadic, id);
        for (const source of subset) {
            const result = compileOk(wrap(source), {}, other);
            assert.ok(Object.values(result.blocks).every(block => !block.opcode.startsWith('moreDataTypes_')), id);
            // 点号 id 的块式写法是成员链 test.moreDataTypes.xxx(...)：两种风格都无损
            roundTrip(result.blocks, `${id}: ${source}`, other);
        }
    }
    // test 这种普通 id 块式写法也无损
    const dev = schemaFor(fixtureExtensions('test'));
    const result = compileOk(wrap('o.a.b = {x: r};\nr = o.items.indexOf(r);'), {}, dev);
    roundTrip(result.blocks, 'dev id', dev);
});
test('values that are saved SafeObject strings pass through the DSL untouched', () => {
    const saved = '<SafeObject> {"@id🗄️":0,"value":{"a":1,"self":"@ref🗄️0","list":{"@id🗄️":1,"value":[1,2]}}}';
    const savedList = ['<SafeObject> {"x":1}', 'plain', '<SafeObject> [1,{"@id🗄️":2,"value":{}}]'];
    const {blocks} = compileOk(wrap('r = o.a;\nL.push(o.self);'));
    const ids = {};
    for (const block of Object.values(blocks)) for (const field of Object.values(block.fields)) if (field.id) ids[field.value] = field.id;
    const context = {stage: [{id: ids.o, name: 'o', type: '', value: saved}, {id: ids.r, name: 'r', type: '', value: 0}, {id: ids.i, name: 'i', type: '', value: 0}],
        sprite: [{id: ids.L, name: 'L', type: 'list', value: savedList}]};
    const text = print(blocks, 'js', schema, context);
    assert.ok(text.includes(JSON.stringify(saved)), text);
    assert.ok(text.includes(JSON.stringify(savedList)), text);
    const back = compileOk(text);
    const values = Object.fromEntries(back.createdVariables.map(item => [item.name, item.value]));
    assert.equal(values.o, saved);
    assert.deepEqual(values.L, savedList);
    // 带底重编：值不变，积木不变
    const based = compileOk(text, {baseBlocks: blocks, variables: {
        self: bindingsOf({sprite: [{name: 'L', id: ids.L, type: 'list'}]}),
        stage: bindingsOf({sprite: ['o', 'r', 'i'].map(name => ({name, id: ids[name], type: ''}))})}});
    assert.deepEqual(based.blocks, blocks);
});
test('block help lists the extension blocks with a copyable example', () => {
    const help = getBlocksHelp('getPropOfObject', schema, 5);
    const entry = help.find(item => item.opcode === 'moreDataTypes_getPropOfObject');
    assert.ok(entry);
    assert.match(entry.blockCall, /moreDataTypes\.getPropOfObject\(/);
    assert.equal(entry.example, 'x = o.a.b[1];');
    const compiled = compileDsl(`const o = stage.variable("o", 0);\nwhen.flagclicked(() => { ${entry.blockCall} });`, {schema, autoLayout: false});
    assert.deepEqual(compiled.diagnostics.filter(item => item.code !== 'E_SLOT_TYPE'), [], entry.blockCall);
    // 每个糖示例都能编（变量先声明好）
    const decl = ['o', 'x', 'L', 'a', 'b', 'c', 'i', 'k', 'ks', 'n', 'p', 's', 't', 'v', 'text', 'parts', 'other']
        .map(name => `const ${name} = stage.variable("${name}", 0);`).join('\n');
    for (const [suffix, example] of Object.entries(sugarSyntax.SUGAR_EXAMPLES)) {
        const found = compileDsl(`${decl}\nwhen.flagclicked(() => {\n${example}\n});`, {schema, autoLayout: false});
        assert.deepEqual(found.diagnostics, [], `${suffix}: ${example}`);
    }
});


// ═════════ 8. 真实 scratch-vm：执行、存档、编译配置 ═════════
section('live scratch-vm');
const MDT_SOURCE = process.env.MDT_SOURCE ?? '';
process.env.SCRATCH_VM_ROOT ??= path.resolve(here, '../../../../vm');
const VM_ROOT = process.env.SCRATCH_VM_ROOT;
const live = fs.existsSync(MDT_SOURCE) && fs.existsSync(path.join(VM_ROOT, 'test/fixtures/make-test-vm.js'));
if (!live) {
    console.log(`SKIP live scratch-vm checks: need the extension source (MDT_SOURCE=${MDT_SOURCE}) and scratch-vm (SCRATCH_VM_ROOT=${VM_ROOT})`);
} else {
    const makeVM = require(path.join(VM_ROOT, 'test/fixtures/make-test-vm'));
    const JSGenerator = require(path.join(VM_ROOT, 'src/compiler/jsgen'));
    const sb3 = require(path.join(VM_ROOT, 'src/serialization/sb3'));
    const profileModule = await load('vm/compileProfiles/moreDataTypes.js');
    // 扩展源码里的 id 是开发占位 test；线上叫 moreDataTypes。打包时换掉
    const bundle = await build({entryPoints: [MDT_SOURCE], bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
        plugins: [{name: 'extension-id', setup(b) {
            b.onLoad({filter: /moreDataTypes\.js$/}, args => ({
                contents: fs.readFileSync(args.path, 'utf8').replace('const extensionId = "test";', 'const extensionId = "moreDataTypes";'),
                loader: 'js', resolveDir: path.dirname(args.path)}));
        }}]});
    globalThis.window = globalThis;
    globalThis.Scratch = {BlockType: require(path.join(VM_ROOT, 'src/extension-support/block-type')),
        ArgumentType: require(path.join(VM_ROOT, 'src/extension-support/argument-type')), Cast: require(path.join(VM_ROOT, 'src/util/cast'))};
    new Function('module', 'exports', bundle.outputFiles[0].text)({exports: {}}, {});
    const ExtensionClass = globalThis.tempExt.Extension;
    const defaultProject = fs.readFileSync(path.join(VM_ROOT, 'test/fixtures/default.sb3'));
    const OLD_PROFILE = ['copyFrom', 'getNewList', 'getNewObject', 'getObjFromJson', 'getPropOfObject', 'getPropOfObjectByIdx',
        'ifObjectPropExist', 'mergeObject', 'setPropOfObject', 'sizeOfObject'];

    /** 一个装好扩展的真实 VM（和线上宿主一样：QUESTION 监听器给 VM、runtime.scratchBlocks 给 Blockly 的最小桩） */
    const liveVm = async ({compiled = false, profile = 'full'} = {}) => {
        const vm = makeVM();
        if (profile !== 'none') {
            const copy = {...profileModule.default};
            if (profile === 'old') copy.blocks = Object.fromEntries(Object.entries(copy.blocks).filter(([name]) => OLD_PROFILE.includes(name)));
            vm.extensionManager.addCompileProfile(copy);
        }
        await vm.loadProject(defaultProject);
        vm.setCompilerOptions({enabled: compiled});
        const carrier = {props: {vm}};
        const probe = function () { return this; };
        vm.runtime.addListener('QUESTION', function (...args) { return probe.apply(carrier, args); });
        vm.runtime.scratchBlocks = {FieldImage: class {}, ScratchMsgs: {locales: {en: {}, 'zh-cn': {}}, translate: key => key}, Blocks: {},
            ScratchBlocks: {ProcedureUtils: {}}};
        const originalWarn = console.warn;
        console.warn = () => {};
        let extension;
        try {
            extension = new ExtensionClass(vm.runtime);
            vm.extensionManager._registerInternalExtension(extension);
        } finally { console.warn = originalWarn; }
        const extensions = vm.runtime._blockInfo.map(category => ({id: category.id,
            blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo}));
        const liveSchema = schemaFor(extensions);
        const stage = vm.runtime.getTargetForStage();
        const sprite = vm.runtime.targets.find(target => !target.isStage);
        const generated = [];
        const errors = [];
        vm.runtime.on('COMPILE_ERROR', (target, error) => errors.push(String(error)));
        const api = {vm, extension, schema: liveSchema, stage, sprite, generated, errors,
            /** 编译 DSL、放进角色、点绿旗跑完；返回所有变量的当前值 */
            async run(source, {steps = 400} = {}) {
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
                for (let step = 0; step < steps && vm.runtime.threads.length; step++) {
                    vm.runtime._step();
                    await new Promise(resolve => setImmediate(resolve));
                }
                JSGenerator.testingApparatus = null;
                assert.equal(vm.runtime.threads.length, 0, 'the script finished');
                return result;
            },
            value(name) {
                const found = [...Object.values(sprite.variables), ...Object.values(stage.variables)].find(item => item.name === name);
                return found?.value;
            },
            /** 值的文字（SafeObject 取它的 JSON） */
            text(name) {
                const raw = this.value(name);
                return raw === undefined ? undefined : typeof raw === 'object' && raw !== null ? String(raw) : raw;
            },
            clearScripts() {
                for (const id of Object.keys(sprite.blocks._blocks)) sprite.blocks.deleteBlock(id);
                sprite.blocks._scripts = [];
            }};
        return api;
    };
    await (async () => {
        // 夹具和真实扩展一致：真实扩展的 getInfo（经 VM 登记）导出的 schema，和夹具导出的 schema 在每块积木上相同
        const env = await liveVm();
        try {
            const strip = spec => JSON.stringify({shape: spec.shape, inputs: spec.inputs, fields: spec.fields, parameters: spec.parameters,
                variadic: spec.variadic, branchCount: spec.branchCount});
            const opcodes = Object.keys(schema).filter(opcode => opcode.startsWith('moreDataTypes_'));
            assert.ok(opcodes.length > 55, `${opcodes.length} blocks in the fixture`);
            for (const opcode of opcodes) {
                assert.ok(env.schema[opcode], `${opcode} is in the live schema`);
                assert.equal(strip(env.schema[opcode]), strip(schema[opcode]), `${opcode}: fixture and live extension agree`);
            }
            // 积木清单：和线上包 / 集市版共有的 57 块（扩展有新积木时这里会提醒）
            assert.equal(Object.keys(env.schema).filter(opcode => opcode.startsWith('moreDataTypes_') && !opcode.includes('_menu_')).length, 57);
            checks++;
        } finally { env.vm.quit(); }
    })();

    const DECLARE = ['o', 'p', 'q', 'r', 's', 't', 'u', 'i', 'n'].map(name => `const ${name} = sprite.variable("${name}", 0);`).join('\n');
    const program = body => `${DECLARE}\nconst L = sprite.list("L", []);\nwhen.flagclicked(() => {\n${body}\n});`;

    // 每一条：DSL 程序和跑完之后各变量该有的值（SafeObject 取 JSON 文字）。解释器和编译模式都要给出同样的值。
    const PROGRAMS = [
        {name: 'numbers are numbers, text stays text (the number-vs-text fact)',
            source: 'o = {}; o.n = 5; o.s = "5"; o.m = 2 + 3; p = typeof o.n; q = typeof o.s; r = JSON.stringify(o); s = typeof o.m;',
            expect: {p: 'number', q: 'string', r: '{"n":5,"s":"5","m":5}', s: 'number'},
            // 引擎的事实：编译模式把数字样的文字常量（"5"）当数字 5 传给扩展积木，解释器传文字 "5"。0 + 5 编码的数字两边一致
            compiled: {q: 'number', r: '{"n":5,"s":5,"m":5}'}},
        {name: 'a number typed into an input box is text in the interpreter (the compiler passes the constant as a number)',
            source: 'o = {}; moreDataTypes.setPropOfObject(o, "x", "set", "5"); moreDataTypes.setPropOfObject(o, "y", "set", num(5)); p = JSON.stringify(o);',
            expect: {p: '{"x":"5","y":"5"}'}, compiled: {p: '{"x":5,"y":5}'}},
        {name: 'object literals keep numbers, strings and booleans',
            source: 'o = {a: 1, b: "1", c: true, d: [1, "2"], e: {f: 3}}; p = JSON.stringify(o); q = typeof o.c; r = typeof o.d;',
            expect: {p: '{"a":1,"b":"1","c":true,"d":[1,"2"],"e":{"f":3}}', q: 'boolean', r: 'list'}},
        {name: 'dynamic literals evaluate their expressions',
            source: 'n = 3 + 4; o = {a: n, b: [n, 1], [n + 1]: "x", c: n > 3 ? "big" : "small"}; p = JSON.stringify(o); q = typeof o.a;',
            expect: {p: '{"8":"x","a":7,"b":[7,1],"c":"big"}', q: 'number'}},
        {name: 'a number written into a variable is text until arithmetic touches it (Scratch rule): it is stored as text',
            source: 'n = 7; o = {a: n}; o.b = n; p = JSON.stringify(o); q = typeof n;',
            expect: {p: '{"a":"7","b":"7"}', q: 'string'}, compiled: {p: '{"a":7,"b":7}', q: 'number'}},
        {name: 'a numeric text constant becomes a number when compiled (typeof, same, store, o.k = "5"); a join or a {...} literal keeps the text',
            source: 'p = typeof "5"; n = 7; q = typeof n; r = same("5", 5); o = {}; o.a = "5"; o.b = "5" + ""; o.c = {k: "5"}; s = JSON.stringify(o); store.set("k", "5"); t = typeof store.get("k"); store.clear();',
            expect: {p: 'string', q: 'string', r: false, s: '{"a":"5","b":"5","c":{"k":"5"}}', t: 'string'},
            compiled: {p: 'number', q: 'number', r: true, s: '{"a":5,"b":"5","c":{"k":"5"}}', t: 'number'}},
        {name: 'JSON.parse of a numeric constant: the 57-block extension returns empty text when compiled',
            source: 'p = JSON.parse("5"); q = typeof p; n = 5; r = JSON.parse(n); s = typeof r; t = JSON.parse("[1]"); u = typeof t;',
            expect: {p: 5, q: 'number', r: 5, s: 'number', u: 'list'}, compiled: {p: '', q: 'string', r: '', s: 'string'}},
        {name: 'getScratchList reads the Scratch list itself as an object list: sorting it sorts the list',
            source: 'L.push(3); L.push(1); L.push(2); o = moreDataTypes.getScratchList("L"); o.sort(); p = L[1]; o.push(9); q = L.length; r = size(o);',
            expect: {p: 1, q: 4, r: 4}},
        {name: 'integer-like keys are moved to the front by the engine, so only the blocks keep the writing order',
            source: 'o = {}; o["2"] = "b"; o["1"] = "a"; o.x = 1; p = JSON.stringify(o); q = Object.keys(o).join(",");',
            expect: {p: '{"1":"a","2":"b","x":1}', q: '1,2,x'}},
        {name: 'a missing property reads as empty text; null and undefined both vanish',
            source: 'o = {a: 1}; p = o.zzz; q = typeof o.zzz; r = "zzz" in o; s = o.has("a"); t = o.zzz == "";',
            expect: {p: '', q: 'string', r: false, s: true, t: true}},
        {name: 'paths: nested read, write, add',
            source: 'o = {a: {b: [10, 20, {c: 5}]}}; p = o.a.b[1]; q = o.a.b[3].c; o.a.b[2] = 99; o.a.b[3].c += 1; o.a.d = {}; r = JSON.stringify(o);',
            expect: {p: '10', q: '5', r: '{"a":{"b":[10,99,{"c":6}],"d":{}}}'}},
        {name: 'indexes start at 1 and negative ones count from the end (for lists in paths and methods)',
            source: 'o = [10, 20, 30]; p = o[1]; q = o[-1]; r = o[0]; s = o[4]; t = o.pop(); u = o.pop(1); n = JSON.stringify(o);',
            expect: {p: '10', q: '30', r: '', s: '', t: '30', u: '10', n: '[20]'}},
        {name: 'autoCreate is off by default: writing below a missing path does nothing; turning it on creates the path',
            source: 'o = {}; o.a.b = 1; p = JSON.stringify(o); ads.autoCreate(true); o.a.b = 1; q = JSON.stringify(o); ads.autoCreate(false);',
            expect: {p: '{}', q: '{"a":{"b":1}}'}},
        {name: 'objects are shared by reference (aliasing); clone and structuredClone copy',
            source: 'o = {x: 1, deep: {y: 1}}; p = o; p.x = 2; q = clone(o); q.x = 3; q.deep.y = 9; r = structuredClone(o); r.deep.y = 7; s = JSON.stringify(o); t = same(o, p); u = same(o, q);',
            expect: {s: '{"x":2,"deep":{"y":9}}', t: true, u: false}},
        {name: '== on objects compares JSON text, same() compares identity',
            source: 'o = {x: 1}; p = clone(o); q = o == p; r = same(o, p); s = same(o, o);',
            expect: {q: true, r: false, s: true}},
        {name: 'delete removes a property; on a list it removes the item and shifts the rest',
            source: 'o = {a: 1, b: 2}; delete o.a; p = JSON.stringify(o); q = [1, 2, 3, r]; delete q[1]; s = JSON.stringify(q); delete q[-1]; t = JSON.stringify(q);',
            expect: {p: '{"b":2}', s: '[2,3,0]', t: '[2,3]'}},
        {name: 'size, keys, values, entries, keyAt, valueAt',
            source: 'o = {a: 1, b: 2}; p = size(o); q = JSON.stringify(Object.keys(o)); r = JSON.stringify(Object.values(o)); s = JSON.stringify(Object.entries(o)); t = keyAt(o, 2); u = valueAt(o, 1); n = size([1, 2, 3, r]);',
            expect: {p: '2', q: '["a","b"]', r: '[1,2]', s: '[["a",1],["b",2]]', t: 'b', u: '1', n: '4'}},
        {name: 'list methods',
            source: 'o = []; o.push(3); o.push(1); o.push(2); o.pushUnique(2); o.pushUnique(5); o.removeValue(1); o.insert(1, 9); p = JSON.stringify(o); o.sort(); q = JSON.stringify(o); o.reverse(); r = JSON.stringify(o); s = o.join("-"); t = JSON.stringify(o.range(2, 3)); u = JSON.stringify(o.range(2, -1));',
            expect: {p: '[9,3,2,5]', q: '[2,3,5,9]', r: '[9,5,3,2]', s: '9-5-3-2', t: '[5,3]', u: '[5,3,2]'}},
        {name: 'indexOf: first, last, nth; the zero quirk',
            source: 'o = ["a", "b", "a", "c", "a"]; p = o.indexOf("a"); q = o.lastIndexOf("a"); r = o.nthIndexOf("a", 2); s = o.indexOf("zz"); t = o.nthIndexOf("c", 0); u = o.nthIndexOf("a", -2);',
            expect: {p: '1', q: '5', r: '3', s: '0', t: '1', u: '3'}},
        {name: 'list algebra and split / join',
            source: 'o = [1, 2, 3, 3]; p = [3, 4]; q = JSON.stringify(o.concat(p)); r = JSON.stringify(o.union(p)); s = JSON.stringify(o.intersection(p)); t = JSON.stringify(o.difference(p)); u = JSON.stringify("a,b,c".split(",")); n = "x-y".split("-").join("+");',
            expect: {q: '[1,2,3,3,3,4]', r: '[1,2,3,4]', s: '[3,3]', t: '[1,2]', u: '["a","b","c"]', n: 'x+y'}},
        {name: 'sortBy / dedupe / shuffle keep the elements',
            source: 'o = [{n: "a", v: 3}, {n: "b", v: 1}, {n: "c", v: 2}]; o.sortBy("v"); p = JSON.stringify(o.range(1, 3)); o.sortByDesc("v"); q = o[1].n; q = [1, 1, r]; q.dedupe(); s = size(q);',
            expect: {p: '[{"n":"b","v":1},{"n":"c","v":2},{"n":"a","v":3}]', s: '2'}},
        {name: 'typeof, Array.isArray, isObject',
            source: 'o = {}; p = []; q = typeof o; r = typeof p; s = Array.isArray(p); t = Array.isArray(o); u = isObject(o); n = isObjectOrList(p) ? 1 : 0;',
            expect: {q: 'object', r: 'list', s: true, t: false, u: true, n: '1'}},
        {name: 'list(n, v) and multi-dimensional lists share nothing',
            source: 'o = list(3, 0); p = JSON.stringify(o); q = list([2, 2], "x"); q[1][1] = "y"; r = JSON.stringify(q);',
            expect: {p: '[0,0,0]', r: '[["y","x"],["x","x"]]'}},
        {name: 'temporary data',
            source: 'store.set("k", {a: 1}); store.set("n", 5); store.add("n", 2); p = store.get("k").a; q = store.get("n"); r = store.has("k"); s = store.names(); store.delete("k"); t = store.has("k"); store.clear(); u = store.names();',
            expect: {p: '1', q: '7', r: true, s: 'k,n', t: false, u: ''}},
        {name: 'a variable holding a temporary data name is read as that object (first-argument quirk)',
            source: 'store.set("tmp", {a: 1}); n = "tmp"; p = n.a; store.clear();',
            expect: {p: '1'}},
        {name: 'allowInputJSON: a JSON text is read as an object until you turn it off',
            source: 'n = "{\\"a\\": 1}"; p = n.a; ads.allowJSON(false); q = n.a; ads.allowJSON(true);',
            expect: {p: '1', q: ''}},
        {name: 'indexStart 0 turns lists 0-based; set it back afterwards',
            source: 'o = [10, 20, 30]; ads.indexStart(0); p = o[0]; q = o[2]; r = o[3]; ads.indexStart(1); s = o[1];',
            expect: {p: '10', q: '30', r: '', s: '10'}},
        {name: 'Object.assign merges, pick keeps keys, JSON round trip',
            source: 'o = {a: 1}; Object.assign(o, {b: 2}); p = JSON.stringify(o); q = JSON.stringify(pick(o, ["b"])); r = JSON.stringify(pickValues(o, ["a", "b"])); s = JSON.parse(JSON.stringify(o)).b; t = JSON.parse("[1, 2]")[2];',
            expect: {p: '{"a":1,"b":2}', q: '{"b":2}', r: '[1,2]', s: '2', t: '2'}},
        {name: 'object-valued expressions in loops',
            source: 'o = {a: 1, b: 2, c: 3}; p = 0; for (let i = 1; i <= size(o); i++) { p += valueAt(o, i); o[keyAt(o, i)] = valueAt(o, i) * 10; } q = JSON.stringify(o);',
            expect: {p: '6', q: '{"a":10,"b":20,"c":30}'}},
        {name: 'Scratch lists next to objects',
            source: 'L.push(1); L.push(2); o = {n: L.length}; p = o.n; q = L[2]; L.clear(); r = L.length;',
            expect: {p: '2', q: '2', r: '0'}}
    ];
    const settings = {interpreted: {compiled: false}, compiled: {compiled: true}};
    for (const [mode, options] of Object.entries(settings)) {
        for (const item of PROGRAMS) {
            await (async () => {
                const env = await liveVm(options);
                try {
                    await env.run(program(item.source));
                    assert.deepEqual(env.errors, [], `${mode}: ${item.name}`);
                    for (const [name, expected] of Object.entries({...item.expect, ...(mode === 'compiled' ? item.compiled : {})})) {
                        const actual = env.text(name);
                        assert.equal(typeof expected === 'boolean' ? actual === true || actual === 'true' : String(actual),
                            typeof expected === 'boolean' ? expected : String(expected), `${mode}: ${item.name}: ${name} = ${JSON.stringify(actual)}\n${item.source}`);
                    }
                } finally { env.vm.quit(); }
                checks++;
            })();
        }
    }
    console.log(`  ${PROGRAMS.length} programs x 2 modes executed`);

    await (async () => {
        const env = await liveVm();
        try {
            // 配置命令把设置存进舞台上的注释（扩展自己的做法），重开作品时读回
            await env.run(program('ads.autoCreate(true); ads.indexStart(0); ads.caseSensitive(false);'));
            const comment = env.stage.comments._ArkosExtensionConfig_;
            assert.ok(comment, 'config comment written');
            const config = JSON.parse(comment.text.split('\n').pop()).moreDataTypes;
            assert.equal(config.autoCreate, true);
            assert.equal(config.idxFrom1, false);
            assert.equal(config.caseSensitive, false);
            checks++;
        } finally { env.vm.quit(); }
    })();

    await (async () => {
        // 存盘：mutation 和输入名就是编辑器写的那样；读回来的积木打印出来和原来的文字一样
        const env = await liveVm();
        try {
            const source = program('o = {a: 1, b: r}; o.a.b.c = 2; r = o.a.b[1]; o.items.push(r); L.push(1);');
            const result = await env.run(source);
            const saved = JSON.parse(env.vm.toJSON());
            const savedBlocks = saved.targets.find(target => !target.isStage).blocks;
            const savedObject = Object.values(savedBlocks).find(block => block.opcode === 'moreDataTypes_getNewObject');
            assert.equal(savedObject.mutation.dynamicargids, '["DYNAMIC_ARGS1","DYNAMIC_ARGS2","DYNAMIC_ARGS3","DYNAMIC_ARGS4"]');
            assert.equal(savedObject.mutation.dynamicargtypes, '["s","s","s","s"]');
            assert.deepEqual(Object.keys(savedObject.inputs).sort(), ['DYNAMIC_ARGS1', 'DYNAMIC_ARGS2', 'DYNAMIC_ARGS3', 'DYNAMIC_ARGS4']);
            const reloaded = await sb3.deserialize(saved, env.vm.runtime, null, false);
            const target = reloaded.targets.find(item => !item.isStage);
            const reloadedBlocks = JSON.parse(JSON.stringify(target.blocks._blocks));
            const text = print(result.blocks, 'js', env.schema, contextOf(result.blocks));
            const again = print(reloadedBlocks, 'js', env.schema, contextOf(reloadedBlocks));
            assert.equal(again.replace(/@at\([^)]*\)\n?/g, ''), text.replace(/@at\([^)]*\)\n?/g, ''), 'saved and reloaded blocks print the same text');
            assert.deepEqual(canon(reloadedBlocks), canon(result.blocks), 'saved and reloaded blocks have the same structure');
            checks++;
        } finally { env.vm.quit(); }
    })();

    await (async () => {
        // 存档里变量的对象值是 "<SafeObject> {...}" 字符串：DSL 读写原样透传
        const env = await liveVm();
        try {
            await env.run(program('o = {a: 1, list: [1, 2]}; p = o; L.push({k: r}); L.push("plain");'));
            const saved = JSON.parse(env.vm.toJSON());
            const target = saved.targets.find(item => !item.isStage);
            const variable = Object.entries(target.variables).find(([, item]) => item[0] === 'o');
            assert.match(variable[1][1], /^<SafeObject> \{/, 'the editor saves objects as <SafeObject> strings');
            const listValue = Object.values(target.lists)[0][1];
            assert.ok(listValue.some(item => String(item).startsWith('<SafeObject>')));
            const blocks = compileOk(wrap('r = o.a;'), {}, env.schema).blocks;
            const field = Object.values(blocks).find(block => block.opcode === 'data_variable').fields.VARIABLE;
            const context = {sprite: [{id: field.id, name: 'o', type: '', value: variable[1][1]}, {id: 'lst', name: 'L', type: 'list', value: listValue}]};
            const text = printDsl(blocks, false, {}, {}, env.schema, context, {style: 'js'});
            assert.ok(text.includes(JSON.stringify(variable[1][1])), text);
            const back = compileWith(env.schema, text);
            assert.deepEqual(back.diagnostics, []);
            assert.equal(back.createdVariables.find(item => item.name === 'o').value, variable[1][1]);
            checks++;
        } finally { env.vm.quit(); }
    })();

    await (async () => {
        // 编译配置：自制积木里用到这些积木，整个过程能内联；旧配置（只有十块）下它们是生成器
        const source = `${DECLARE}
define("tally %n", (v) => { o.items.push(v); store.set("k", v); p = size(o) + o.items.indexOf(v); o.items.sort(); typeof v; });
when.flagclicked(() => { o = {items: []}; call["tally %n"](3); call["tally %n"](1); q = JSON.stringify(o); });`.replace('typeof v;', 'r = typeof v;');
        const count = async profile => {
            const env = await liveVm({compiled: true, profile});
            try {
                await env.run(source);
                assert.deepEqual(env.errors, [], `profile ${profile}`);
                assert.equal(env.text('q'), '{"items":[1,3]}', `profile ${profile}: result`);
                return env.generated.filter(item => /function\*/.test(item)).length;
            } finally { env.vm.quit(); }
        };
        const full = await count('full');
        const old = await count('old');
        const none = await count('none');
        assert.equal(full, 0, 'with every block declared sync the procedure inlines and no script is a generator');
        assert.ok(old > 0 && none > 0, `without the declarations the scripts stay generators (old ${old}, none ${none})`);
        checks++;
    })();
    console.log('  save / reload, stored values, compile profile checked');
}


// ═════════ 9. 随机积木：积木 → 文字 → 积木必须结构一致 ═════════
section('block fuzz');
{
    // 确定性随机数
    let seed = 20260926;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const pick = list => list[Math.floor(random() * list.length)];
    const TEXTS = ['', 'a', 'hp', '5', '-3', 'a b', 'length', '{"a":1}', '[1,2]', 'true', '1.0', '01', 'x"y', '__proto__', '1e3', 'class', ' ', '日本'];
    const NUMBERS = [0, 1, -1, 2, 1.5, 1000];
    const FIELD_OPTIONS = {
        OP: {setPropOfObject: ['set', 'add'], setTempData: ['set', 'add'], addItemToList2: ['add', 'remove', 'addIfNotExists'],
            opList: ['shuf', 'rev', 'asc', 'desc', 'dedup'], sortListByProp: ['asc', 'desc'], mergeList: ['merge', 'union', 'intersec', 'diff'],
            copyFrom: ['shallow', 'deep'], setPropOfObjectAndReturn: ['set', 'add'], setItemOfList: ['set', 'add', 'insert'],
            addItemToListAndReturn: ['add', 'remove', 'addIfNotExists']},
        TYPE: {checkType: ['list', 'obj', 'lOrO'], getSubObject: ['obj', 'v']},
        OPTION: {getAllProperties: ['keys', 'values', 'entries'], getPropOfObjectByIdx: ['name', 'value'], newEmptyObjOrArray: ['[]', '{}']},
        NAME: {getScratchList: ['empty'], setScratchList: ['empty']}
    };
    const MENU_INPUTS = {ON: ['on', 'off'], IDX: ['1', '0']};
    let printedAsSugar = 0;
    let printedAsBlocks = 0;
    const variants = (opcode, spec) => {
        const suffix = opcode.replace('moreDataTypes_', '');
        const out = [];
        for (let n = 0; n < 70; n++) {
            const t = toBlocks();
            const filler = (name, shadowOpcode) => {
                const kind = random();
                if (spec.inputs[name]?.type === 'boolean') {
                    return {ref: t.make('operator_equals', {inputs: {OPERAND1: pick(TEXTS), OPERAND2: 1}}).id, noShadow: true};
                }
                if (shadowOpcode?.includes('_menu_')) {
                    const key = name;
                    const id = t.shadowOf(shadowOpcode, Object.keys(schema[shadowOpcode].fields)[0], pick(MENU_INPUTS[key] ?? ['on']), null);
                    return {raw: id};
                }
                if (kind < 0.3) return pick(TEXTS);
                if (kind < 0.45) return pick(NUMBERS);
                if (kind < 0.6) return {ref: t.variable('o').id};
                if (kind < 0.7) {
                    return {ref: t.make('moreDataTypes_getPropOfObject', {inputs: {NAME_OR_OBJ: {ref: t.variable('o').id}, PROP: pick(TEXTS)}, mutation: t.dyn(0)}).id};
                }
                if (kind < 0.76) {
                    const e = t.make('operator_add', {inputs: {NUM1: 0, NUM2: pick(NUMBERS)}});
                    return {ref: e.id};
                }
                if (kind < 0.81) return {ref: t.make('moreDataTypes_getObjFromJson', {inputs: {VALUE: pick(['true', 'false', '{"a":1}', '[1,"x"]', '{}', '[]', '5'])}}).id};
                if (kind < 0.86) return {ref: t.make('moreDataTypes_getNewList', {mutation: t.dyn(0)}).id};
                if (kind < 0.9) {
                    const names = ['DYNAMIC_ARGS1', 'DYNAMIC_ARGS2'];
                    return {ref: t.make('moreDataTypes_getNewObject', {inputs: {[names[0]]: pick(TEXTS), [names[1]]: pick([...TEXTS, ...NUMBERS])}, mutation: t.dyn(2)}).id};
                }
                if (kind < 0.94) return {ref: t.make('operator_add', {inputs: {NUM1: pick(NUMBERS), NUM2: pick(NUMBERS)}}).id};
                if (kind < 0.97) return {ref: t.make('operator_join', {inputs: {STRING1: pick(TEXTS), STRING2: pick(TEXTS)}}).id};
                return {ref: t.make('data_variable' === 'x' ? '' : 'operator_length', {inputs: {STRING: pick(TEXTS)}}).id};
            };
            const inputs = {};
            const fields = {};
            const group = spec.variadic?.[0];
            const count = group ? pick([0, 0, 1, 2, 3]) : 0;
            for (const [name, input] of Object.entries(spec.inputs)) {
                const made = filler(name, input.shadowOpcode);
                inputs[name] = made;
            }
            for (const [name] of Object.entries(spec.fields)) {
                fields[name] = pick(FIELD_OPTIONS[name]?.[suffix] ?? ['x']);
            }
            // 动态槽
            const dynamicNames = [];
            if (group) {
                for (let unit = 1; unit <= count; unit++) {
                    for (const slotSpec of group.slots) {
                        const slotIndex = unit * (slotSpec.stride ?? 1) + (slotSpec.offset ?? 0);
                        dynamicNames.push([`${slotSpec.name}${slotIndex}`, slotSpec.type === 'number']);
                    }
                }
            }
            const real = {};
            for (const [name, made] of Object.entries(inputs)) real[name] = made;
            for (const [name, numeric] of dynamicNames) real[name] = filler(name, numeric ? 'math_number' : 'text');
            // 把 filler 的结果落进积木
            const finalInputs = {};
            const raws = {};
            for (const [name, made] of Object.entries(real)) {
                if (made && typeof made === 'object' && 'raw' in made) raws[name] = made.raw;
                else finalInputs[name] = made;
            }
            // 槽数和 mutation 对不上的积木是坏档：文字里只有槽名，读回时 mutation 只能按槽名推，不属于无损的范围。只造一致的，
            // 以及「没有任何动态槽、也没有 mutation」的早期存档
            const mutationKind = group ? (count === 0 ? pick(['good', 'none']) : 'good') : 'plain';
            let goodMutation;
            if (group && mutationKind === 'good') {
                const total = count * group.slots.length;
                goodMutation = {dynamicargids: JSON.stringify(Array.from({length: total}, (_, i) => `DYNAMIC_ARGS${i + 1}`)),
                    dynamicargtypes: JSON.stringify(Array.from({length: total}, (_, i) => group.slots[i % group.slots.length].type === 'number' ? 'n' : 's'))};
            }
            const block = t.make(opcode, {inputs: finalInputs, fields, ...(goodMutation ? {mutation: goodMutation} : {})});
            for (const [name, id] of Object.entries(raws)) {
                block.inputs[name] = {name, block: id, shadow: id};
                t.blocks[id].parent = block.id;
            }
            let root = block;
            if (spec.shape === 'reporter') root = t.say(block);
            else if (spec.shape === 'boolean') root = t.make('control_wait_until', {inputs: {CONDITION: {ref: block.id, noShadow: true}}});
            out.push({t, root, label: `${suffix} #${n}`});
        }
        return out;
    };
    test('random block shapes of every extension block print and re-read identically (js and blocks style, with and without a base)', () => {
        let total = 0;
        for (const [opcode, spec] of Object.entries(schema)) {
            if (!opcode.startsWith('moreDataTypes_') || opcode.includes('_menu_') || spec.shape === 'hat') continue;
            for (const {t, label} of variants(opcode, spec)) {
                if (process.env.MDT_TRACE) console.log(label);
                let text;
                try { text = print(t.blocks, 'js', schema, contextOf(t.blocks)); }
                catch (error) { assert.fail(`${label}: print failed: ${error.message}`); }
                if (/\.(?:push|has|sort|indexOf|pop|insert|clear)\(|\bsize\(|JSON\.|= \{|\[\]|typeof|\bin\b|store\.|ads\./.test(text)) printedAsSugar++; else printedAsBlocks++;
                try { roundTrip(t.blocks, label); }
                catch (error) {
                    console.error(`${label}\n${text}`);
                    throw error;
                }
                total++;
            }
        }
        console.log(`  ${total} random blocks round-tripped (${printedAsSugar} texts with sugar, ${printedAsBlocks} block-form only)`);
    });
}

console.log(`${checks} checks passed (part 7)`);
