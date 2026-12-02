// 扩展 id 的 DSL 命名：带点（`test.moreDataTypes`）、带下划线、带连字符 / 空格 / 中文的 id，和任意积木名。
//
//   node src/dsl/__tests__/ext-ids.mjs
//
// 约定：积木 → DSL → 积木结构完全一致（带底、不带底，js 和 blocks 两种风格）；打印出来的文字里不出现无法解析的写法。
//   - id 每一段（按 `.` 拆）都是标识符：点链 `a.b.name(...)`，id 里的下划线属于 id；
//   - 否则 `ext["id"].name(...)`；积木名写不成标识符时 `ext["id"]["name"](...)`。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const built = await build({entryPoints: [path.join(here, '../index.ts'), path.join(here, '../blocks.ts')], outdir: path.join(here, '__bundle__'),
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const load = async name => import(`data:text/javascript;base64,${Buffer.from(
    built.outputFiles.find(file => file.path.replaceAll('\\', '/').endsWith(name)).contents).toString('base64')}`);
const {compileDsl, printDsl, exportSchema} = await load('/index.js');
const blocksModule = await load('/blocks.js');
const coreSchema = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};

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
            next: walk(b.next)};
    };
    return tops.map(top => walk(top.id));
};
const contextOf = blocks => {
    const found = new Map();
    for (const block of Object.values(blocks)) {
        const field = block.fields.VARIABLE;
        if (field?.id) found.set(field.id, {id: field.id, name: String(field.value), type: '', value: 0});
    }
    return {sprite: [...found.values()]};
};
const bindingsOf = context => Object.fromEntries(context.sprite.map(item => [item.name, {id: item.id, type: 'variable'}]));

let checks = 0;
let counter = 0;
const roundTrip = (blocks, schema, label) => {
    const context = contextOf(blocks);
    const texts = {};
    for (const style of ['js', 'blocks']) {
        const text = printDsl(blocks, false, {}, {}, schema, context, {style});
        texts[style] = text;
        assert.ok(!/block\(/.test(text), `${label} [${style}] unprintable form\n${text}`);
        const fresh = compileDsl(text, {schema, autoLayout: false});
        assert.deepEqual(fresh.diagnostics, [], `${label} [${style}]\n${text}\n${JSON.stringify(fresh.diagnostics)}`);
        assert.deepEqual(canon(fresh.blocks), canon(blocks), `${label} [${style}] text-only\n${text}`);
        assert.equal(printDsl(fresh.blocks, false, {}, {}, schema, contextOf(fresh.blocks), {style}), text, `${label} [${style}] reprint`);
        const based = compileDsl(text, {schema, autoLayout: false, baseBlocks: blocks, variables: {self: bindingsOf(context)}});
        assert.deepEqual(based.diagnostics, [], `${label} [${style}] with base\n${text}`);
        assert.deepEqual(based.blocks, blocks, `${label} [${style}] with base\n${text}`);
    }
    checks++;
    return texts;
};

// ───────── 确定的表：写法就是约定 ─────────
const extension = (id, names) => ({id, blocks: names.flatMap(name => [
    {opcode: name, blockType: 'command', text: `${name} [X]`, arguments: {X: {type: 'string', defaultValue: 'a'}}},
    {opcode: `${name}R`, blockType: 'reporter', text: `${name}R [X]`, arguments: {X: {type: 'string', defaultValue: 'b'}}}])});
const schemaOf = (...extensions) => ({...coreSchema, ...exportSchema(emptyBlockly, extensions)});

/** 一页积木：旗子 → ext1.cmd(ext2.reporter("v")); 变量 = ext1.reporter("v"); 再接一句只填输入框的命令 */
const build_ = (calls, variable) => {
    const blocks = {};
    let n = 0;
    const id = () => `b${++n}`;
    const shadow = (parent, text) => {
        const sid = id();
        blocks[sid] = {id: sid, opcode: 'text', parent, next: null, inputs: {}, fields: {TEXT: {name: 'TEXT', value: text}}, shadow: true, topLevel: false};
        return sid;
    };
    const hat = id();
    blocks[hat] = {id: hat, opcode: 'event_whenflagclicked', parent: null, next: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0};
    let previous = hat;
    for (const {command, reporter} of calls) {
        const c = id();
        blocks[c] = {id: c, opcode: command, parent: previous, next: null, inputs: {}, fields: {}, shadow: false, topLevel: false};
        blocks[previous].next = c;
        const x = {name: 'X', block: null, shadow: null};
        blocks[c].inputs.X = x;
        if (reporter) {
            const r = id();
            blocks[r] = {id: r, opcode: reporter, parent: c, next: null, inputs: {}, fields: {}, shadow: false, topLevel: false};
            const rs = shadow(r, 'v');
            blocks[r].inputs.X = {name: 'X', block: rs, shadow: rs};
            x.block = r;
            x.shadow = shadow(c, 'dflt');
        } else {
            x.block = x.shadow = shadow(c, 'plain');
        }
        previous = c;
    }
    if (variable) {
        const s = id();
        const r = id();
        blocks[s] = {id: s, opcode: 'data_setvariableto', parent: previous, next: null, fields: {VARIABLE: {name: 'VARIABLE', value: variable.name, id: `var-${variable.name}`, variableType: ''}},
            inputs: {}, shadow: false, topLevel: false};
        blocks[previous].next = s;
        blocks[r] = {id: r, opcode: variable.reporter, parent: s, next: null, inputs: {}, fields: {}, shadow: false, topLevel: false};
        const rs = shadow(r, 'w');
        blocks[r].inputs.X = {name: 'X', block: rs, shadow: rs};
        const vs = shadow(s, '0');
        blocks[s].inputs.VALUE = {name: 'VALUE', block: r, shadow: vs};
    }
    return blocks;
};

const IDS = ['plain', 'my_ext', 'a.b', 'test.moreDataTypes', 'a.b.c.d', 'x_y.z_w', 'my-ext', '中文', 'a b', 'a.中', 'a-b.c', '$d', '1abc', 'a..b',
    'ext', 'ext.x', 'a_b', 'a.b_c', 'Test.MoreDataTypes', '_', '_.a', 'a.', '.a'];
const NAMES = ['do', 'getThing', 'get_thing', '_hidden', 'Q', 'a1', 'forEach', 'length', 'constructor', 'toString', 'do-it', 'two words', '中文', '1st', 'a.b', '__proto__x'];

console.log('-- fixed examples');
{
    const dotted = schemaOf(extension('test.moreDataTypes', ['getThing']));
    const blocks = build_([{command: 'test.moreDataTypes_getThing', reporter: 'test.moreDataTypes_getThingR'}]);
    const texts = roundTrip(blocks, dotted, 'dotted');
    assert.match(texts.js, /test\.moreDataTypes\.getThing\(test\.moreDataTypes\.getThingR\("v"\)\)/);
    const hyphen = schemaOf(extension('my-ext', ['do-it']));
    const text = roundTrip(build_([{command: 'my-ext_do-it', reporter: 'my-ext_do-itR'}]), hyphen, 'hyphen').js;
    assert.match(text, /ext\["my-ext"\]\["do-it"\]\("plain"|ext\["my-ext"\]\["do-itR"\]\("v"\)/);
    // 已有写法一字不变：id 没有点、名字是标识符
    const plain = schemaOf(extension('plain', ['getThing']));
    assert.match(roundTrip(build_([{command: 'plain_getThing', reporter: null}]), plain, 'plain').js, /plain\.getThing\("plain"\)/);
    // 变量名和扩展前缀同名：变量改名，写出来的点链不会被变量截走
    const clash = schemaOf(extension('test.moreDataTypes', ['getThing']));
    const clashBlocks = build_([{command: 'test.moreDataTypes_getThing', reporter: null}], {name: 'test', reporter: 'test.moreDataTypes_getThingR'});
    const clashTexts = roundTrip(clashBlocks, clash, 'variable named like the namespace');
    assert.match(clashTexts.js, /const test2 = /);
    assert.match(clashTexts.blocks, /const test2 = /);
    // 没装扩展：点链照样解析，报「积木不存在」并带上完整的扩展 id（宿主据此安装）
    const missing = compileDsl('when.flagclicked(() => {\n    test.moreDataTypes.getThing("x");\n});', {schema: coreSchema, autoLayout: false});
    assert.equal(missing.diagnostics.length, 1);
    assert.equal(missing.diagnostics[0].code, 'E_UNKNOWN_BLOCK');
    assert.match(missing.diagnostics[0].message, /test\.moreDataTypes_getThing/);
    checks++;
}

console.log('-- ids and names are reversible');
{
    // 可逆性：id 的写法（displayOpcode）解析回同一个 opcode，不同的 (id, 名字) 写出不同的文字
    const seen = new Map();
    for (const id of IDS) {
        for (const name of NAMES) {
            const opcode = `${id}_${name}`;
            const shown = blocksModule.displayOpcode(opcode, id);
            assert.ok(!seen.has(shown) || seen.get(shown) === opcode, `${shown} is ambiguous: ${seen.get(shown)} and ${opcode}`);
            seen.set(shown, opcode);
        }
    }
    checks++;
}

console.log('-- random ids x block names x shapes');
{
    let seed = 20261002;
    const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    const pick = list => list[Math.floor(rand() * list.length)];
    const usable = IDS.filter(id => !['a..b', 'a.', '.a'].includes(id));
    const shapes = Object.create(null);
    for (let round = 0; round < 400; round++) {
        const ids = [...new Set([pick(usable), pick(usable), pick(usable)])];
        const names = [pick(NAMES), pick(NAMES)];
        // 同一 opcode 被两个 id 写成一样（`a_b` 的 `c` 与 `a` 的 `b_c`）会让 VM 本身分不清：这种组合不算
        const opcodes = ids.flatMap(id => names.map(name => `${id}_${name}`));
        if (new Set(opcodes).size !== opcodes.length) continue;
        const clash = ids.flatMap(id => names.flatMap(name => [`${id}_${name}`, `${id}_${name}R`]));
        if (new Set(clash).size !== clash.length) continue;
        const schema = schemaOf(...ids.map(id => extension(id, names)));
        const calls = Array.from({length: 1 + Math.floor(rand() * 3)}, () => {
            const idA = pick(ids);
            const idB = pick(ids);
            const nameA = pick(names);
            const nameB = pick(names);
            return {command: `${idA}_${nameA}`, reporter: rand() < 0.6 ? `${idB}_${nameB}R` : null};
        });
        const variable = rand() < 0.5 ? {name: pick(['test', 'ext', 'a', 'my', 'plain', 'x', 'Test', 'my_ext']),
            reporter: `${pick(ids)}_${pick(names)}R`} : null;
        const blocks = build_(calls, variable);
        const label = `round ${round} ids=${JSON.stringify(ids)} names=${JSON.stringify(names)}`;
        const texts = roundTrip(blocks, schema, label);
        for (const text of Object.values(texts)) {
            shapes[/ext\[/.test(text) ? 'ext[...]' : 'chain'] = (shapes[/ext\[/.test(text) ? 'ext[...]' : 'chain'] ?? 0) + 1;
            counter++;
        }
    }
    console.log(`   ${counter} texts round-tripped`, JSON.stringify(shapes));
    assert.ok(shapes['ext[...]'] > 20 && shapes.chain > 20);
}

console.log(`ext ids: ${checks} checks passed`);
