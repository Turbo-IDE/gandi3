// 打印只声明本页用到的变量 / 列表 / 广播；编译时没声明的标识符先按名字在项目现有变量里解析。
//
//   node src/dsl/__tests__/used-declarations.mjs
//
// 约定：DSL 永远是双向无损的。写入从不删变量，所以读出来少声明、写回不会丢；往返比的是积木结构，不是声明文本。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const built = await build({entryPoints: [path.join(here, '../index.ts')], bundle: true, platform: 'node', format: 'esm',
    write: false, logLevel: 'silent'});
const {compileDsl, printDsl} = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
const coreSchema = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));
const STYLES = ['js', 'blocks'];

/** 与 id 无关的积木结构（变量字段只比名字） */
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
            ...(b.mutation ? {mutation: JSON.stringify(b.mutation)} : {}), next: walk(b.next)};
    };
    return tops.map(top => walk(top.id));
};
const compile = (source, options = {}) => compileDsl(source, {autoLayout: false, ...options});
const compileOk = (source, options = {}) => {
    const result = compile(source, options);
    assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
    return result;
};
const one = (blocks, opcode) => {
    const found = Object.values(blocks).filter(block => block.opcode === opcode);
    assert.equal(found.length, 1, `${opcode} x${found.length}`);
    return found[0];
};

// ======================= 打印：只声明用到的 =======================
// 一个有两千个变量、三百个列表、两百条广播的作品，这一页只用到几个
const stageVariables = [];
const spriteVariables = [];
for (let i = 0; i < 2000; i++) {
    (i % 2 ? stageVariables : spriteVariables).push({id: `V${i}`, name: `var${i}`, type: '', value: i});
}
for (let i = 0; i < 300; i++) spriteVariables.push({id: `L${i}`, name: `list${i}`, type: 'list', value: [i, 'a']});
for (let i = 0; i < 200; i++) stageVariables.push({id: `B${i}`, name: `msg${i}`, type: 'broadcast_msg', value: `msg${i}`});
const context = {stage: stageVariables, sprite: spriteVariables};
const bindings = list => {
    const result = {};
    for (const item of list) {
        if (item.type === 'broadcast_msg') continue;
        const entry = {id: item.id, type: item.type === 'list' ? 'list' : 'variable'};
        result[item.name] = [...(result[item.name] ?? []), entry];
    }
    return result;
};
const broadcasts = Object.fromEntries(stageVariables.filter(item => item.type === 'broadcast_msg').map(item => [item.name, item.id]));
const options = {variables: {self: bindings(spriteVariables), stage: bindings(stageVariables)}, broadcasts};

const source = `@at(0, 0)
when.flagclicked(() => {
    var0 = 1;
    var1 += var0;
    list3.push(var1);
    looks.say(list3[1]);
    data.set("var2", list3.length);
    event.broadcast(msg7);
});
@at(0, 400)
when.broadcastreceived(msg7, () => { var0++; });`;
// 声明了 msg7，其余都靠项目里已有的名字
const declared = `const msg7 = broadcast("msg7");\n${source}`;
const result = compileOk(declared, options);
const used = ['var0', 'var1', 'var2', 'list3', 'msg7'];
for (const style of STYLES) {
    const printed = printDsl(result.blocks, false, {}, {}, coreSchema, context, {style});
    const declarations = printed.split('\n').filter(line => line.startsWith('const '));
    assert.equal(declarations.length, used.length, `${style}: only the used ones\n${declarations.join('\n')}`);
    for (const name of used) assert.ok(declarations.some(line => line.includes(`("${name}"`)), `${style}: ${name} declared`);
    assert.ok(printed.length < 1500, `${style}: page text stays small (${printed.length})`);
    // 写入从不删变量：只靠本页声明 + 项目现有变量，编回来是同一份积木
    const back = compileOk(printed, options);
    assert.deepEqual(canon(back.blocks), canon(result.blocks), `${style} text only`);
    const based = compileOk(printed, {...options, baseBlocks: result.blocks});
    assert.deepEqual(based.blocks, result.blocks, `${style} with base`);
    assert.equal(printDsl(back.blocks, false, {}, {}, coreSchema, context, {style}), printed, `${style} reprint`);
    // 不给项目变量表（离线、只靠文字）：本页声明的就是全部，同样编得回来
    assert.deepEqual(canon(compileOk(printed, {broadcasts: {}}).blocks), canon(result.blocks), `${style} no project context`);
}
// 没用到的变量不占名字：用到的叫 x，没用到的同名变量不让它改叫 x2
{
    const blocks = compileOk('const x = sprite.variable("x", 0);\nx = 1;', {variables: {self: {x: {id: 'S', type: 'variable'}}, stage: {x: {id: 'G', type: 'variable'}}}});
    assert.equal(blocks.diagnostics.length, 0);
    const printed = printDsl(blocks.blocks, false, {}, {}, coreSchema, {
        stage: [{id: 'G', name: 'x', type: '', value: 0}, {id: 'G2', name: 'y', type: '', value: 0}],
        sprite: [{id: 'S', name: 'x', type: '', value: 0}]});
    assert.match(printed, /const x = sprite\.variable\("x", 0\);/);
    assert.doesNotMatch(printed, /stage\.variable/);
    assert.match(printed, /x = 1;/);
}
// 积木里引用到的、上下文里没有的变量（老作品里字段 id 对不上）仍然声明，不丢
{
    const blocks = compileOk('const ghost = sprite.variable("ghost", 3);\nghost += 1;');
    const printed = printDsl(blocks.blocks, false, {}, {}, coreSchema, {});
    assert.match(printed, /const ghost = sprite\.variable\("ghost", 0\);/);
    assert.deepEqual(canon(compileOk(printed).blocks), canon(blocks.blocks));
}
// 列表值的初始值来自上下文（用到的才带）
{
    const blocks = compileOk('const items = sprite.list("items", []);\nitems.push("a");', {variables: {self: {items: {id: 'LI', type: 'list'}}, stage: {}}});
    const printed = printDsl(blocks.blocks, false, {}, {}, coreSchema, {sprite: [{id: 'LI', name: 'items', type: 'list', value: [1, 2, 3]},
        {id: 'LJ', name: 'other', type: 'list', value: [9]}]});
    assert.match(printed, /sprite\.list\("items", \[1,2,3\]\)/);
    assert.doesNotMatch(printed, /other/);
}

// ======================= 编译：没声明的标识符按名字在项目变量里找 =======================
{
    const self = {score: {id: 'S1', type: 'variable'}, items: {id: 'L1', type: 'list'}};
    const stage = {lives: {id: 'G1', type: 'variable'}, bag: {id: 'LG', type: 'list'}};
    const r = compileOk(`when.flagclicked(() => {
    score = 1;
    score += lives;
    score++;
    lives -= 1;
    items.push(score);
    items[1] = bag.length;
    looks.say(items[2] + bag[1]);
    if (items.includes(score)) { data.set(lives, 3); }
    data.set(score, items.length);
});`, {variables: {self, stage}});
    const ids = Object.values(r.blocks).flatMap(block => Object.values(block.fields)).map(field => field.id).filter(Boolean);
    assert.deepEqual([...new Set(ids)].sort(), ['G1', 'L1', 'LG', 'S1']);
    assert.equal(r.createdVariables.length, 0, 'nothing is created');
    // 同一个标识符引用本角色的
    const say = compileOk('looks.say(score);', {variables: {self, stage}});
    assert.equal(one(say.blocks, 'data_variable').fields.VARIABLE.id, 'S1');
    const lst = compileOk('looks.say(items);', {variables: {self, stage}});
    assert.equal(one(lst.blocks, 'data_listcontents').fields.LIST.id, 'L1');
    // 全局的也行
    assert.equal(one(compileOk('looks.say(lives);', {variables: {self, stage}}).blocks, 'data_variable').fields.VARIABLE.id, 'G1');
    // 文件里的声明优先于项目现有的
    const declaredWins = compileOk('const score = stage.variable("lives", 0);\nlooks.say(score);', {variables: {self, stage}});
    assert.equal(one(declaredWins.blocks, 'data_variable').fields.VARIABLE.id, 'G1');
    // 函数形参盖住同名的项目变量（值的位置）
    const shadowed = compileOk('define("f %n", (score) => { looks.say(score); });', {variables: {self, stage}});
    assert.deepEqual(Object.values(shadowed.blocks).filter(block => block.opcode === 'argument_reporter_string_number' && !block.shadow)
        .map(block => block.fields.VALUE.value), ['score']);
    assert.equal(Object.values(shadowed.blocks).filter(block => block.opcode === 'data_variable').length, 0);
}
// 歧义：同名的角色变量和全局变量
{
    const variables = {self: {x: {id: 'S', type: 'variable'}}, stage: {x: {id: 'G', type: 'variable'}}};
    const value = compile('looks.say(x);', {variables}).diagnostics;
    assert.equal(value.length, 1);
    assert.equal(value[0].code, 'E_AMBIGUOUS_VAR');
    assert.match(value[0].message, /x is ambiguous: sprite variable and stage variable both exist/);
    assert.match(value[0].fix, /const x = sprite\.variable\("x"\);/);
    assert.match(value[0].fix, /const x = stage\.variable\("x"\);/);
    assert.deepEqual([value[0].line, value[0].column], [1, 11], 'at the reference');
    // 字段位置（data.set 的变量名）同样报，写法里给出 @self/ @stage/
    const field = compile('data.set(x, 1);', {variables}).diagnostics;
    assert.equal(field[0].code, 'E_AMBIGUOUS_VAR');
    assert.match(field[0].fix, /"@self\/x" or "@stage\/x"/);
    // 赋值写法一样
    assert.equal(compile('x = 1;', {variables}).diagnostics[0].code, 'E_AMBIGUOUS_VAR');
    // 显式写 @self/ 或声明一份就消歧
    assert.deepEqual(compile('data.set("@self/x", 1);', {variables}).diagnostics, []);
    const chosen = compileOk('const x = stage.variable("x", 0);\nx = 1; looks.say(x);', {variables});
    assert.deepEqual([...new Set(Object.values(chosen.blocks).flatMap(block => Object.values(block.fields)).map(f => f.id).filter(Boolean))], ['G']);
    // 同一边的变量和列表同名：值的位置没法猜，报歧义；赋值（变量）和列表写法不受影响
    const both = {self: {x: [{id: 'V', type: 'variable'}, {id: 'L', type: 'list'}]}, stage: {}};
    assert.equal(compile('looks.say(x);', {variables: both}).diagnostics[0].code, 'E_AMBIGUOUS_VAR');
    assert.deepEqual(compile('x = 1;', {variables: both}).diagnostics, []);
}
// 完全找不到：仍是 E_UNKNOWN_VAR，提示声明写法
{
    for (const source of ['looks.say(nothere);', 'nothere = 1;', 'nothere++;', 'nothere.push(1);']) {
        const found = compile(source, {variables: {self: {score: 'S'}, stage: {}}}).diagnostics;
        assert.equal(found[0].code, source === 'nothere.push(1);' ? 'E_UNKNOWN_BLOCK' : 'E_UNKNOWN_VAR', source);
    }
    const unknown = compile('looks.say(nothere);', {variables: {self: {}, stage: {}}}).diagnostics[0];
    assert.match(unknown.fix, /const nothere = sprite\.variable\("nothere", 0\);/);
    // 没传项目变量表：一律要声明
    assert.equal(compile('score = 1;').diagnostics[0].code, 'E_UNKNOWN_VAR');
}

console.log('Used-only declarations and implicit project variables: print size, round trips (text-only/with base, js/blocks), ambiguity and unknown names passed');
