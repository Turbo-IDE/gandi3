// JS 风格的 DSL：写法的降级（解析）、打印、往返无损、错误码，以及随机表达式树的属性测试。
//
//   node src/dsl/__tests__/js-syntax.mjs            全部
//   node src/dsl/__tests__/js-syntax.mjs --trees=5000   随机树的数量（默认 2500）
//
// 约定：DSL 永远是双向无损的 —— 积木 → DSL → 积木，结构完全一致，带底（baseBlocks）和不带底两条路径都要过。
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl, parseDsl, getBlocksHelp} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

/** 与 id 无关的积木结构（按遍历顺序编号） */
const canon = blocks => {
    const seen = new Map();
    const tops = Object.values(blocks).filter(b => b.topLevel && !b.shadow)
        .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0) || a.opcode.localeCompare(b.opcode));
    const walk = id => {
        if (!id || !blocks[id]) return null;
        if (seen.has(id)) return `#${seen.get(id)}`;
        seen.set(id, seen.size);
        const b = blocks[id];
        const argumentIds = /^procedures_/.test(b.opcode) ? JSON.parse(b.mutation?.argumentids || '[]') : [];
        const inputName = k => {
            const index = argumentIds.indexOf(k.replace(/^SUBSTACK/, ''));
            return index < 0 ? k : `#arg${index}`;
        };
        return {op: b.opcode, shadow: !!b.shadow,
            fields: Object.fromEntries(Object.entries(b.fields).sort().map(([k, f]) => [k, String(f.value)])),
            inputs: Object.fromEntries(Object.entries(b.inputs).map(([k, i]) => [inputName(k), i]).sort().map(([k, i]) =>
                [k, {block: walk(i.block), shadow: i.shadow === i.block ? '=' : i.shadow ? 'covered' : null}])),
            ...(b.mutation ? {mutation: JSON.stringify({...b.mutation, argumentids: undefined, argumentnames: undefined})} : {}),
            next: walk(b.next)};
    };
    return tops.map(top => walk(top.id));
};
const compileOk = (source, options) => {
    const result = compileDsl(source, options);
    assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
    return result;
};
const contextOf = result => {
    const stage = [];
    const sprite = [];
    for (const variable of result.createdVariables) {
        (variable.scope === 'stage' ? stage : sprite).push({id: variable.id, name: variable.name, type: variable.type, value: variable.value});
    }
    for (const [name, id] of Object.entries(result.createdBroadcasts)) stage.push({id, name, type: 'broadcast_msg', value: name});
    return {stage, sprite};
};
const bindingsOf = result => {
    const self = {};
    const stage = {};
    for (const variable of result.createdVariables) {
        const entry = {id: variable.id, type: variable.type === 'list' ? 'list' : 'variable'};
        const owner = variable.scope === 'stage' ? stage : self;
        owner[variable.name] = [...(owner[variable.name] ?? []), entry];
    }
    return {variables: {self, stage}, broadcasts: result.createdBroadcasts};
};
const print = (result, style, context = contextOf(result)) => printDsl(result.blocks, false, result.comments ?? {},
    result.frames ?? {}, undefined, context, {style});

/**
 * 往返：源文 → 积木 →（style 打印）→ 积木，结构必须一致；再打印一遍文字必须一字不差；
 * 带底重编必须逐字节（含 id）还原。返回打印出来的文字。
 */
const roundTrip = (source, style = 'js') => {
    const first = compileOk(source);
    const printed = print(first, style);
    const options = bindingsOf(first);
    const second = compileOk(printed, options);
    assert.deepEqual(canon(second.blocks), canon(first.blocks), `${style} structure\n${source}\n---\n${printed}`);
    assert.equal(print(second, style, contextOf(first)), printed, `${style} text is not stable\n${source}\n---\n${printed}`);
    const based = compileOk(printed, {...options, baseBlocks: first.blocks, baseComments: first.comments});
    assert.deepEqual(based.blocks, first.blocks, `${style} with base\n${source}\n---\n${printed}`);
    return printed;
};
const declarations = `const v = sprite.variable("v", 0);
const w = sprite.variable("w", 0);
const s = sprite.variable("s", "");
const L = sprite.list("L", []);
`;
/** 两份源文编出同一棵积木树 */
const sameBlocks = (jsSource, blockSource) => {
    const left = compileOk(declarations + jsSource);
    const right = compileOk(declarations + blockSource);
    assert.deepEqual(canon(left.blocks), canon(right.blocks), `${jsSource}\n≠\n${blockSource}`);
};
const codeOf = (source, code, fixPattern) => {
    const parsed = compileDsl(declarations + source);
    const found = parsed.diagnostics.find(item => item.code === code);
    assert.ok(found, `${source}: expected ${code}, got ${JSON.stringify(parsed.diagnostics)}`);
    if (fixPattern) assert.match(found.fix ?? '', fixPattern, `${source}: fix`);
};

// ───────── 一、解析：每种 JS 写法降级成哪块积木 ─────────
// 控制
sameBlocks('if (v > 1) { v += 1; }', 'control.if(operator.gt(v, 1), () => { data.change(v, 1); });');
sameBlocks('if (v > 1) { v = 2; } else { v = 3; }',
    'control.if_else(operator.gt(v, 1), () => { data.set(v, 2); }, () => { data.set(v, 3); });');
sameBlocks('if (v > 1) { v = 2; } else if (v > 0) { v = 3; } else { v = 4; }',
    'control.if_else(operator.gt(v, 1), () => { data.set(v, 2); }, () => { control.if_else(operator.gt(v, 0), () => { data.set(v, 3); }, () => { data.set(v, 4); }); });');
sameBlocks('if (v > 1) v = 2; else v = 3;',
    'control.if_else(operator.gt(v, 1), () => { data.set(v, 2); }, () => { data.set(v, 3); });');
sameBlocks('while (v < 3) { v++; }', 'control.while(operator.lt(v, 3), () => { data.change(v, 1); });');
sameBlocks('while (true) { wait(1); }', 'control.forever(() => { control.wait(1); });');
sameBlocks('repeat(3, () => { v++; }); repeatUntil(v > 5, () => { v++; }); wait(1); waitUntil(v > 1); stop("all");',
    'control.repeat(3, () => { data.change(v, 1); }); control.repeat_until(operator.gt(v, 5), () => { data.change(v, 1); }); control.wait(1); control.wait_until(operator.gt(v, 1)); control.stop("all");');
sameBlocks('for (let v = 1; v <= 10; v++) { w += v; }', 'control.for_each(v, 10, () => { data.change(w, v); });');
sameBlocks('for (v = 1; v <= w + 1; ++v) { }', 'control.for_each(v, operator.add(w, 1), () => {});');
sameBlocks('for (v = 1; v <= 3; v += 1) { }', 'control.for_each(v, 3, () => {});');
sameBlocks('while (v < 3) { if (w > 1) { break; } continue; }',
    'control.while(operator.lt(v, 3), () => { control.if(operator.gt(w, 1), () => { control.break(); }); control.continue(); });');
sameBlocks('define("f %n", (n) => { if (n > 1) { return n; } return 0; });',
    'define("f %n", (n) => { control.if(operator.gt(n, 1), () => { procedures.return(n); }); procedures.return(0); });');
sameBlocks('if (true) { }', 'control.if(true, () => {});');
// 运算：标准 JS 优先级，嵌套二元（不是扁平的 operator_arithmetic）
sameBlocks('looks.say(v + w * 2);', 'looks.say(operator.add(v, operator.multiply(w, 2)));');
sameBlocks('looks.say(v + w + 2);', 'looks.say(operator.add(operator.add(v, w), 2));');
sameBlocks('looks.say(v - (w - 1));', 'looks.say(operator.subtract(v, operator.subtract(w, 1)));');
sameBlocks('looks.say(v - w - 1);', 'looks.say(operator.subtract(operator.subtract(v, w), 1));');
sameBlocks('looks.say((v + w) * 2 / 3 % 4);',
    'looks.say(operator.mod(operator.divide(operator.multiply(operator.add(v, w), 2), 3), 4));');
sameBlocks('looks.say(2 ** v ** 2);', 'looks.say(operator.power(2, operator.power(v, 2)));');
sameBlocks('looks.say(-v);', 'looks.say(operator.subtract(0, v));');
sameBlocks('looks.say(-(v + w));', 'looks.say(operator.subtract(0, operator.add(v, w)));');
sameBlocks('looks.say(-5 + v);', 'looks.say(operator.add(-5, v));');
sameBlocks('if (v > 1 && w < 2 || v == 3) { }',
    'control.if(operator.or(operator.and(operator.gt(v, 1), operator.lt(w, 2)), operator.equals(v, 3)), () => {});');
sameBlocks('if (v > 1 && (w < 2 || v == 3)) { }',
    'control.if(operator.and(operator.gt(v, 1), operator.or(operator.lt(w, 2), operator.equals(v, 3))), () => {});');
sameBlocks('if (!(v > 1)) { }', 'control.if(operator.not(operator.gt(v, 1)), () => {});');
sameBlocks('if (v != 1) { }', 'control.if(operator.not(operator.equals(v, 1)), () => {});');
sameBlocks('if (v <= 1) { }', 'control.if(operator.not(operator.gt(v, 1)), () => {});');
sameBlocks('if (v >= 1) { }', 'control.if(operator.not(operator.lt(v, 1)), () => {});');
sameBlocks('if (v === 1) { }', 'control.if(operator.strictequals(v, 1), () => {});');
sameBlocks('if (v !== 1) { }', 'control.if(operator.not(operator.strictequals(v, 1)), () => {});');
sameBlocks('if ((v < 1) == (w < 1)) { }', 'control.if(operator.equals(operator.lt(v, 1), operator.lt(w, 1)), () => {});');
sameBlocks('looks.say(v > 1 ? "a" : w > 1 ? "b" : "c");',
    'looks.say(operator.ternary(operator.gt(v, 1), "a", operator.ternary(operator.gt(w, 1), "b", "c")));');
sameBlocks('looks.say(Math.round(v) + Math.abs(v) + Math.floor(v) + Math.ceil(v) + Math.sqrt(v) + Math.log(v) + Math.log10(v) + Math.exp(v));',
    'looks.say(operator.add(operator.add(operator.add(operator.add(operator.add(operator.add(operator.add(operator.round(v), operator.mathop("abs", v)), operator.mathop("floor", v)), operator.mathop("ceiling", v)), operator.mathop("sqrt", v)), operator.mathop("ln", v)), operator.mathop("log", v)), operator.mathop("e ^", v)));');
sameBlocks('looks.say(sin(v) + cos(v) + tan(v) + asin(v) + acos(v) + atan(v) + random(1, 6));',
    'looks.say(operator.add(operator.add(operator.add(operator.add(operator.add(operator.add(operator.mathop("sin", v), operator.mathop("cos", v)), operator.mathop("tan", v)), operator.mathop("asin", v)), operator.mathop("acos", v)), operator.mathop("atan", v)), operator.random(1, 6)));');
sameBlocks('looks.say(s.length + s[1] + (s.includes("a") ? 1 : 0));',
    'looks.say(operator.add(operator.add(operator.length(s), operator.letter_of(1, s)), operator.ternary(operator.contains(s, "a"), 1, 0)));');
sameBlocks('looks.say("abc".length);', 'looks.say(operator.length("abc"));');
// `+`：任一边语法上是字符串（字面量、模板、join）就是拼接，否则是数字加
sameBlocks('looks.say("a" + v);', 'looks.say(operator.join("a", v));');
sameBlocks('looks.say(v + "a");', 'looks.say(operator.join(v, "a"));');
sameBlocks('looks.say(v + w);', 'looks.say(operator.add(v, w));');
sameBlocks('looks.say(text("10") + 1);', 'looks.say(operator.add(text("10"), 1));');
sameBlocks('looks.say(1 + 2 + "b");', 'looks.say(operator.join(operator.add(1, 2), "b"));');
sameBlocks('looks.say("a" + v + "b");', 'looks.say(operator.join("a", operator.join(v, "b")));');
sameBlocks('looks.say(`a${v}b`);', 'looks.say(operator.join("a", operator.join(v, "b")));');
sameBlocks('looks.say(`${v}${w}`);', 'looks.say(operator.join(v, w));');
sameBlocks('looks.say(`a${v}b${w}`);', 'looks.say(operator.join("a", operator.join(v, operator.join("b", w))));');
sameBlocks('looks.say(operator.join("a", v) + w);', 'looks.say(operator.join(operator.join("a", v), w));');
sameBlocks('looks.say(`x` + 1);', 'looks.say(operator.join("x", 1));');
sameBlocks('looks.say(`${v}`);', 'looks.say(operator.join(v, ""));');
sameBlocks('looks.say(`a\\`b\\${c}\\\\`);', 'looks.say("a`b${c}\\\\");');
// 变量与赋值：各自的结构，不互相合并
sameBlocks('v = 1;', 'data.set(v, 1);');
sameBlocks('v += w;', 'data.change(v, w);');
sameBlocks('v -= 1;', 'data.change(v, -1);');
sameBlocks('v -= w;', 'data.change(v, operator.subtract(0, w));');
sameBlocks('v++; v--; ++v;', 'data.change(v, 1); data.change(v, -1); data.change(v, 1);');
sameBlocks('v *= 2; v /= 2; v %= 2; v **= 2;',
    'data.set(v, operator.multiply(v, 2)); data.set(v, operator.divide(v, 2)); data.set(v, operator.mod(v, 2)); data.set(v, operator.power(v, 2));');
sameBlocks('v = v + 1;', 'data.set(v, operator.add(v, 1));');
sameBlocks('s += "a";', 'data.set(s, operator.join(s, "a"));');
// 列表
sameBlocks('L.push(v); L.insert(2, v); L.remove(1); L.clear(); L[3] = v;',
    'data.addtolist(v, L); data.insertatlist(v, 2, L); data.deleteoflist(1, L); data.deletealloflist(L); data.replaceitemoflist(3, L, v);');
sameBlocks('looks.say(L.length + L[1] + L.indexOf(v)); if (L.includes(v)) { }',
    'looks.say(operator.add(operator.add(data.lengthoflist(L), data.itemoflist(1, L)), data.itemnumoflist(v, L))); control.if(data.listcontainsitem(L, v), () => {});');
// 旧写法全部保留
sameBlocks('control.if(operator.gt(v, 1), () => { data.change(v, 1); });', 'control.if(operator.gt(v, 1), () => { data.change(v, 1); });');
// 形参先于别名、变量和列表
{
    const shadowed = compileOk('@warp\ndefine("f %c", (wait) => { wait(); });');
    assert.ok(Object.values(shadowed.blocks).some(block => block.opcode === 'procedures_run_branch'));
    assert.ok(!Object.values(shadowed.blocks).some(block => block.opcode === 'control_wait'));
}
{
    // 声明 let、注释附着在 if / while 上
    const commented = compileOk(`${declarations}/** 先判断 */\nif (v > 1) {\n    /** 加一 */\n    v += 1;\n}\n/** 循环 */\nwhile (v < 9) { v++; }`);
    const notes = Object.values(commented.comments).map(note => note.text).sort();
    assert.deepEqual(notes, ['先判断', '加一', '循环']);
    assert.equal(compileOk('let t = sprite.variable("t", 0);\nt = 1;').createdVariables.length, 1);
}

// ───────── 二、错误码与 fix ─────────
codeOf('if (v > 1 > 2) { }', 'E_CHAINED_COMPARE', /&&/);
codeOf('if (v == 1 == 2) { }', 'E_CHAINED_COMPARE');
codeOf('define("f %n", (n) => { n = 2; });', 'E_ASSIGN_PARAM', /declared variable/);
codeOf('define("f %n", (n) => { n++; });', 'E_ASSIGN_PARAM');
codeOf('L = 3;', 'E_ASSIGN_TARGET', /L\.push/);
codeOf('x = 1;', 'E_UNKNOWN_VAR', /sprite\.variable/);
codeOf('for (let i = 0; i < 10; i++) { }', 'E_UNSUPPORTED_FOR', /while/);
codeOf('for (let v = 1; v < 10; v++) { }', 'E_UNSUPPORTED_FOR');
codeOf('for (let v = 1; v <= 10; v += 2) { }', 'E_UNSUPPORTED_FOR');
codeOf('for (;;) { }', 'E_UNSUPPORTED_FOR');
codeOf('for (const x of L) { }', 'E_UNSUPPORTED', /L\.length/);
codeOf('do { } while (v > 1);', 'E_UNSUPPORTED', /while/);
codeOf('switch (v) { }', 'E_UNSUPPORTED', /case/);
codeOf('v = typeof s;', 'E_JS_EXPR');
codeOf('v = new Foo();', 'E_JS_EXPR', /block call/);
codeOf('v = s ?? 1;', 'E_JS_EXPR', /ternary/);
codeOf('v = --w;', 'E_JS_EXPR', /\+= 1/);
codeOf('v = function () {};', 'E_JS_EXPR');
codeOf('looks.say(v & 1);', 'E_JS_EXPR', /&&/);
codeOf('Math.sin(v);', 'E_JS_EXPR', /degrees/);
codeOf('looks.say(Math.max(1, 2));', 'E_JS_EXPR');
codeOf('looks.say(s.foo);', 'E_JS_EXPR');
codeOf('if (v) { }', 'E_SLOT_TYPE');
codeOf('looks.say("a" - 1);', 'E_SLOT_TYPE', /text\("a"\)/);
codeOf('L.push(1, 2);', 'E_JS_EXPR');
assert.equal(compileDsl(`${declarations}while (v < 3) { break; v++; }`).diagnostics.some(item => item.code === 'E_SLOT_TYPE'), true,
    'break is terminal');
assert.equal(parseDsl(`${declarations}looks.say(v);;;`).diagnostics.length, 0, 'empty statements are ignored');

// ───────── 三、打印：JS 风格的文字，往返无损 ─────────
const printsAs = (source, expected, style = 'js') => {
    const printed = roundTrip(declarations + source, style);
    const lines = printed.split('\n');
    const text = lines.slice(lines.findIndex(line => line.startsWith('@at')) + 1).join('\n').trim();
    assert.equal(text, expected.trim(), `printed text for: ${source}\n${printed}`);
    return printed;
};
printsAs('if (v > 1 && !(w == 3)) { v += 1; } else if (v <= 0) { v--; } else { v = v * 2; }',
    `if (v > 1 && w != 3) {
    v += 1;
} else if (v <= 0) {
    v -= 1;
} else {
    v = v * 2;
}`);
printsAs('while (true) { wait(1); }', 'while (true) {\n    wait(1);\n}');
printsAs('control.while(true, () => { wait(1); });', 'control.while(true, () => {\n    wait(1);\n});');
printsAs('repeatUntil(v > 5, () => { v++; });', 'repeatUntil(v > 5, () => {\n    v += 1;\n});');
printsAs('looks.say(operator.and(v > 1, operator.and(w > 1, v > 2)));', 'looks.say(v > 1 && (w > 1 && v > 2));');
printsAs('looks.say(operator.and(operator.and(v > 1, w > 1), v > 2));', 'looks.say(v > 1 && w > 1 && v > 2);');
printsAs('looks.say(operator.subtract(v, operator.subtract(w, 1)));', 'looks.say(v - (w - 1));');
printsAs('looks.say(operator.subtract(operator.subtract(v, w), 1));', 'looks.say(v - w - 1);');
printsAs('looks.say(operator.add(v, operator.multiply(w, 2)));', 'looks.say(v + w * 2);');
printsAs('looks.say(operator.multiply(operator.add(v, w), 2));', 'looks.say((v + w) * 2);');
printsAs('looks.say(operator.add(v, operator.add(w, 1)));', 'looks.say(v + (w + 1));');
printsAs('looks.say(operator.power(operator.power(v, 2), 3));', 'looks.say((v ** 2) ** 3);');
printsAs('looks.say(operator.power(v, operator.power(2, 3)));', 'looks.say(v ** 2 ** 3);');
printsAs('looks.say(operator.power(-2, v));', 'looks.say((-2) ** v);');
printsAs('looks.say(operator.subtract(0, operator.add(v, w)));', 'looks.say(-(v + w));');
printsAs('looks.say(operator.subtract(0, operator.subtract(0, v)));', 'looks.say(-(-v));');
printsAs('looks.say(operator.subtract(0, 5));', 'looks.say(0 - 5);');
printsAs('looks.say(operator.subtract(0, v));', 'looks.say(-v);');
printsAs('looks.say(operator.subtract(1, v));', 'looks.say(1 - v);');
printsAs('looks.say(operator.not(operator.not(v > 1)));', 'looks.say(!(v <= 1));');
printsAs('looks.say(operator.not(operator.and(v > 1, w > 1)));', 'looks.say(!(v > 1 && w > 1));');
printsAs('looks.say(operator.equals(operator.equals(v, 1), w));', 'looks.say((v == 1) == w);');
printsAs('looks.say(operator.gt(operator.equals(v, 1), w));', 'looks.say((v == 1) > w);');
printsAs('looks.say(operator.equals(operator.gt(v, 1), w));', 'looks.say(v > 1 == w);');
printsAs('looks.say(operator.ternary(v > 1, "a", operator.ternary(w > 1, "b", "c")));', 'looks.say(v > 1 ? "a" : w > 1 ? "b" : "c");');
printsAs('looks.say(operator.join("a", v));', 'looks.say(`a${v}`);');
printsAs('looks.say(operator.join(operator.join("a", v), "b"));', 'looks.say(operator.join(`a${v}`, "b"));');
printsAs('looks.say(operator.add(operator.join("a", v), 1));', 'looks.say(operator.add(`a${v}`, 1));');
printsAs('looks.say(operator.add(text("a"), 1));', 'looks.say(text("a") + 1);');
printsAs('looks.say(operator.join(v, w));', 'looks.say(`${v}${w}`);');
printsAs('looks.say(operator.join("a", "b"));', 'looks.say(`a${"b"}`);');
printsAs('looks.say(operator.join("", v));', 'looks.say(`${""}${v}`);');
printsAs('looks.say(operator.join("a`${b}\\\\\\n", v));', 'looks.say(`a\\`\\${b}\\\\\\n${v}`);');
printsAs('looks.say(operator.join(v, operator.join(w, operator.join(s, "!"))));', 'looks.say(`${v}${w}${s}!`);');
printsAs('looks.say(operator.join(operator.join(1, 2), 3));', 'looks.say(operator.join(`1${"2"}`, "3"));');
printsAs('v = v + 1; v += 1; v -= 1; v += -1;', 'v = v + 1;\nv += 1;\nv -= 1;\nv -= 1;');
printsAs('v -= w; v += operator.subtract(0, w);', 'v -= w;\nv -= w;');
printsAs('v = "1"; v = "-0.5"; v = "01"; v = "1.0"; v = "abc"; v = "Infinity"; v = 7;',
    'v = 1;\nv = -0.5;\nv = "01";\nv = "1.0";\nv = "abc";\nv = "Infinity";\nv = 7;');
printsAs('if (v == "1") { }', 'if (v == 1) {}');
printsAs('if (v > "1.5") { }', 'if (v > 1.5) {}');
printsAs('looks.say("1");', 'looks.say("1");');
printsAs('s += "a";', 's = `${s}a`;');
printsAs('data.change(v, operator.join("a", "b"));', 'data.change(v, `a${"b"}`);');
printsAs('if (true) { } else if (false) { }', 'if (true) {} else if (false) {}');
printsAs('control.while(false, () => {});', 'while (false) {}');
printsAs('looks.say(operator.equals(1, 1));', 'looks.say(1 == 1);');
printsAs('control.wait_until(operator.equals(1, 0));', 'waitUntil(false);');
printsAs('looks.say(Math.round(v) + sin(v) + Math.exp(v) + operator.mathop("10 ^", v));',
    'looks.say(Math.round(v) + sin(v) + Math.exp(v) + operator.mathop("10 ^", v));');
printsAs('looks.say(s.length + s[1] + s.includes("a"));'.replace('+ s.includes("a")', '+ (s.includes("a") ? 1 : 0)'),
    'looks.say(s.length + s[1] + (s.includes("a") ? 1 : 0));');
printsAs('looks.say((v + w).length);', 'looks.say((v + w).length);');
printsAs('looks.say(operator.length(5));', 'looks.say("5".length);');
printsAs('looks.say(operator.length(num(5)));', 'looks.say(num(5).length);');
printsAs('looks.say(operator.length(L));', 'looks.say(operator.length(L));');
printsAs('L.push("5"); L.push("a"); L[2] = 3; L.insert(1, "x"); L.remove(2); L.clear();',
    'L.push(5);\nL.push("a");\nL[2] = 3;\nL.insert(1, "x");\nL.remove(2);\nL.clear();');
printsAs('looks.say(L.length + L[2] + L.indexOf("a")); if (L.includes(3)) { }',
    'looks.say(L.length + L[2] + L.indexOf("a"));\nif (L.includes(3)) {}');
printsAs('looks.say(operator.letter_of(2, L));', 'looks.say(operator.letter_of(2, L));');
printsAs('for (let v = 1; v <= w + 1; v++) { w += v; }', 'for (let v = 1; v <= w + 1; v++) {\n    w += v;\n}');
printsAs('for (let v = 1; v <= (w < 1 ? 2 : 3); v++) { }', 'for (let v = 1; v <= (w < 1 ? 2 : 3); v++) {}');
printsAs('define("f %n", (n) => { if (n > 1) { return n; } return 0; });',
    'define("f %n", (n) => {\n    if (n > 1) {\n        return n;\n    }\n    return 0;\n});');
// 同样的积木写成块式也一样往返
for (const style of ['blocks', 'js']) {
    roundTrip(`${declarations}control.if(operator.gt(v, 1), () => { data.change(v, 1); });`, style);
}
// 带 mutation 的紧凑积木、elif、左折叠 join 保持块式
{
    const compact = compileOk(`${declarations}control.if({CONDITION: operator.gt(v, 1), SUBSTACK: () => { v++; },
        CONDITION2: operator.lt(v, 0), SUBSTACK3: () => { v--; }});
    looks.say(operator.compare(v, "≠", w));
    looks.say(operator.arithmetic(v, "+", w, "*", 2));
    looks.say(operator.logic(v > 1, "|", w > 1));
    looks.say(operator.join("a", v, w));
    looks.say(operator.ternary({CONDITION: v > 1, THEN: "a", CONDITION2: v > 2, THEN2: "b", ELSE: "c"}));`);
    const printed = print(compact, 'js');
    assert.match(printed, /control\.if\(\{/);
    assert.match(printed, /operator\.compare\(/);
    assert.match(printed, /operator\.arithmetic\(/);
    assert.match(printed, /operator\.logic\(/);
    assert.match(printed, /operator\.join\(/);
    assert.match(printed, /operator\.ternary\(\{/);
    assert.doesNotMatch(printed, / != | \* | \|\| |`/);
    roundTrip(`${declarations}looks.say(operator.compare(v, "≠", w));\nlooks.say(operator.arithmetic(v, "+", w, "*", 2));`);
}
// else if 折叠：内层带注释、有兄弟积木时写 else { ... }
{
    const folded = print(compileOk(`${declarations}if (v > 1) { v = 2; } else { /** 注释 */ if (v > 0) { v = 3; } }`), 'js');
    assert.match(folded, /else \{\n\s+\/\*\* 注释 \*\/\n\s+if \(v > 0\)/);
    const sibling = print(compileOk(`${declarations}if (v > 1) { v = 2; } else { if (v > 0) { v = 3; } v = 4; }`), 'js');
    assert.match(sibling, /else \{\n\s+if \(v > 0\)/);
    assert.doesNotMatch(sibling, /else if/);
    assert.match(print(compileOk(`${declarations}if (v > 1) { v = 2; } else if (v > 0) { v = 3; }`), 'js'), /else if \(v > 0\)/);
    roundTrip(`${declarations}if (v > 1) { v = 2; } else { /** 注释 */ if (v > 0) { v = 3; } }`);
    roundTrip(`${declarations}if (v > 1) { v = 2; } else { if (v > 0) { v = 3; } v = 4; }`);
    roundTrip(`${declarations}/** 外层 */\nif (v > 1) { /** 里面 */ v = 2; } else if (v > 0) { v = 3; } else if (v > -1) { v = 5; }`);
}
// break / continue：最近的循环是 JS 语句才写 break；repeat 回调里写 control.break()
{
    const loop = printsAs('while (v < 3) { if (v == 2) { break; } continue; }',
        'while (v < 3) {\n    if (v == 2) {\n        break;\n    }\n    continue;\n}');
    assert.ok(loop);
    printsAs('repeat(3, () => { if (v == 2) { control.break(); } control.continue(); });',
        'repeat(3, () => {\n    if (v == 2) {\n        control.break();\n    }\n    control.continue();\n});');
    printsAs('while (true) { repeat(2, () => { control.break(); }); if (v > 1) { break; } }',
        'while (true) {\n    repeat(2, () => {\n        control.break();\n    });\n    if (v > 1) {\n        break;\n    }\n}');
    // forever 里有 break 时 while (true) 读回来是 while：这样的 forever 保持积木式
    printsAs('control.forever(() => { control.if(v > 1, () => { control.break(); }); });',
        'control.forever(() => {\n    if (v > 1) {\n        control.break();\n    }\n});');
    printsAs('control.while(true, () => { control.if(v > 1, () => { control.break(); }); });',
        'while (true) {\n    if (v > 1) {\n        break;\n    }\n}');
    printsAs('control.while(true, () => { wait(1); });', 'control.while(true, () => {\n    wait(1);\n});');
    // break 属于最近的那一层循环：嵌套循环里的 break 不让外层 while (true) 变成会结束的循环
    printsAs('control.forever(() => { control.repeat(2, () => { control.break(); }); });',
        'while (true) {\n    repeat(2, () => {\n        control.break();\n    });\n}');
    {
        const parsed = compileOk(declarations + 'while (true) { if (v > 1) { break; } } v = 5;');
        const opcodes = Object.values(parsed.blocks).map(block => block.opcode);
        assert.ok(opcodes.includes('control_while') && !opcodes.includes('control_forever'), 'while (true) with break is a loop that ends');
        assert.ok(opcodes.includes('data_setvariableto'), 'and code can follow it');
        assert.match(print(parsed, 'js'), /while \(true\) \{\n {4}if \(v > 1\) \{\n {8}break;\n {4}\}\n\}\nv = 5;/);
        roundTrip(declarations + 'while (true) { if (v > 1) { break; } } v = 5;');
        assert.ok(compileDsl(declarations + 'while (true) { wait(1); } v = 5;').diagnostics.some(item => /terminal/.test(item.message)),
            'forever is terminal');
    }
    printsAs('for (let v = 1; v <= 3; v++) { if (w > 1) { break; } }', 'for (let v = 1; v <= 3; v++) {\n    if (w > 1) {\n        break;\n    }\n}');
}
// 形参与别名同名：用长名
printsAs('define("f %c %n", (wait, repeat) => { wait(); control.wait(repeat); control.repeat(2, () => {}); });',
    'define("f %c %n", (wait, repeat) => {\n    wait();\n    control.wait(repeat);\n    control.repeat(2, () => {});\n});');
// 形参和 Math、三角函数、random、列表同名：形参优先，打印不再用会被读成形参的写法
{
    const clash = printsAs(`@warp
define("f %n %n %n", (Math, sin, random) => {
    looks.say(operator.round(sin));
    looks.say(operator.mathop("sin", Math));
    looks.say(operator.random(1, 2));
    looks.say(operator.length(Math));
});`, `define("f %n %n %n", (Math, sin, random) => {
    looks.say(operator.round(sin));
    looks.say(operator.mathop("sin", Math));
    looks.say(operator.random(1, 2));
    looks.say(Math.length);
});`);
    assert.ok(clash);
    printsAs('@warp\ndefine("f %n %c", (L, repeat) => { looks.say(operator.length(L)); control.repeat(2, () => { repeat(); }); });',
        'define("f %n %c", (L, repeat) => {\n    looks.say(L.length);\n    control.repeat(2, () => {\n        repeat();\n    });\n});');
    printsAs('@warp @boolean\ndefine("f %b", (b) => { return b && v > 1; });', 'define("f %b", (b) => {\n    return b && v > 1;\n});');
    printsAs('@warp @reporter\ndefine("f", () => { return operator.equals(1, 1); });', 'define("f", () => {\n    return true;\n});');
}

// 变量和命名空间同名：加后缀
{
    const named = compileOk('const data = sprite.variable("data", 0);\nconst Math = sprite.list("Math", []);\ndata = 1;\nMath.push(data);\nlooks.say(Math.length);');
    const printed = printDsl(named.blocks, false, {}, {}, undefined, contextOf(named), {style: 'js'});
    assert.match(printed, /const data2 = sprite\.variable\("data", 0\)/);
    assert.match(printed, /const Math2 = sprite\.list\("Math", \[\]\)/);
    assert.match(printed, /data2 = 1;/);
    roundTrip('const data = sprite.variable("data", 0);\nconst Math = sprite.list("Math", []);\ndata = 1;\nMath.push(data);');
    const plain = printDsl(named.blocks, false, {}, {}, undefined, contextOf(named), {style: 'blocks'});
    assert.match(plain, /const data = /);
}
// 默认风格、blocks 风格不受影响
{
    const result = compileOk(`${declarations}if (v > 1) { v += 1; }`);
    const blocks = print(result, 'blocks');
    assert.match(blocks, /control\.if\(operator\.gt\(v, "1"\), \(\) => \{/);
    assert.match(blocks, /data\.change\(v, 1\)/);
    assert.equal(printDsl(result.blocks, false, {}, {}, undefined, contextOf(result), {style: 'blocks'}), blocks);
    roundTrip(`${declarations}if (v > 1) { v += 1; }`, 'blocks');
}

// 混合脚本：代码框、注释、自制积木（带 C 形参数和 return）、广播、JavaScript 语句和块式调用交错
{
    const mixed = `${declarations}const go = broadcast("go");
@at(100, 100) @size(520, 420)
frame("main", () => {
    @at(10, 10)
    when.flagclicked(() => {
        /** 初始化 */
        v = 0;
        /** 主循环 */
        while (true) {
            /** 判断 */
            if (v > 3) {
                /** 退出 */
                break;
            }
            v++;
        }
        event.broadcast(go);
        looks.say(call["calc %n %c"](v + 1, () => { looks.say(\`v=\${v}\`); }));
        L.push(call["calc %n %c"](2, () => {}));
        repeat(3, () => { if (v > 1) { control.break(); } v -= 1; });
    });
});
@at(300, 0) @warp @reporter
define("calc %n %c", (n, body) => {
    body();
    for (let w = 1; w <= n; w++) { s += \`\${w},\`; }
    return n * 2;
});
@at(300, 400)
when.broadcastreceived(go, () => { stop("other scripts in sprite"); v = random(1, 6) > 3 ? 1 : 0; });`;
    const printed = roundTrip(mixed, 'js');
    for (const pattern of [/while \(true\) \{\n {12}\/\*\* 判断 \*\/\n {12}if \(v > 3\) \{\n {16}\/\*\* 退出 \*\/\n {16}break;/,
        /control\.break\(\);/, /for \(let w = 1; w <= n; w\+\+\) \{/, /return n \* 2;/, /v\+\+|v \+= 1;/, /s = `\$\{s\}\$\{w\},`;/]) {
        assert.match(printed, pattern);
    }
    roundTrip(mixed, 'blocks');
}

// 指南和帮助里的示例必须能编、能往返
{
    const {getDslGuide} = await import(new URL('../../../../cli/lib/dsl-guides.mjs', import.meta.url).href);
    const guide = getDslGuide('syntax');
    const script = /when\.flagclicked\(\(\) => \{\n {4}score = 0;[\s\S]*?\n\}\);/.exec(guide)?.[0];
    const definition = /define\("clamp %n"[^\n]*\);/.exec(guide)?.[0];
    assert.ok(script && definition, 'the syntax guide carries the JavaScript-style example');
    const guideSource = `const score = stage.variable("score", 0);\nconst i = sprite.variable("i", 0);\nconst items = sprite.list("items", []);\n` +
        `@at(0, 0)\n${script}\n@at(400, 0) @warp @reporter\n${definition.replace(/ \/\/.*$/, '')}`;
    roundTrip(guideSource, 'js');
    roundTrip(guideSource, 'blocks');
    assert.doesNotMatch(guide, /not JavaScript operators/);
}

// get_blocks_help 的 JavaScript 示例：每一条都能编、能往返，和 blockCall 编出同一份积木
{
    const names = 'const myVariable = sprite.variable("myVariable", 0);\nconst myList = sprite.list("myList", []);\n';
    const withJs = getBlocksHelp('', {}, 1000).filter(item => item.blockCall);
    assert.ok(withJs.length >= 40, `help has JavaScript examples (${withJs.length})`);
    for (const item of withJs) {
        const source = names + item.example.replace(/^define/, '@reporter define');
        const js = compileOk(source);
        roundTrip(source, 'js');
        assert.ok(Object.values(js.blocks).some(block => block.opcode === item.opcode), `${item.opcode} example builds its own block`);
        // 控制、变量、列表：积木式写法和 JavaScript 写法用的是同一批积木（字面量取默认值，不比）
        if (/^(control_|data_)/.test(item.opcode)) {
            const call = compileDsl(names + item.blockCall.replace(/^define/, '@reporter define'));
            assert.deepEqual(call.diagnostics, [], `${item.opcode}: ${item.blockCall}`);
            const opcodes = result => Object.values(result.blocks).filter(block => !block.shadow && block.opcode !== 'looks_say').map(block => block.opcode).sort();
            assert.ok(opcodes(call).includes(item.opcode), `${item.opcode}: blockCall builds its own block`);
            if (item.shape === 'command' && !/^control_(break|continue)$/.test(item.opcode)) {
                assert.deepEqual(opcodes(call), opcodes(js), `${item.opcode}: blockCall differs from the JavaScript example`);
            }
        }
    }
    assert.equal(getBlocksHelp('control_wait')[0].example, 'wait(1);');
    assert.equal(getBlocksHelp('control_wait')[0].blockCall, 'control.wait(1);');
    assert.equal(getBlocksHelp('motion_movesteps')[0].blockCall, undefined);
}

// ───────── 三·补、变异验证补出来的用例 ─────────
// for 的起点只能是 1：别的起点（0、2、小数、负数、文字、变量、表达式）编成「对于每个」会悄悄变成从 1 数起
for (const start of ['0', '2', '1.5', '-1', '"1"', 'w', '1 + 0']) {
    codeOf(`for (let v = ${start}; v <= 10; v++) { }`, 'E_UNSUPPORTED_FOR');
    codeOf(`for (v = ${start}; v <= 10; v++) { }`, 'E_UNSUPPORTED_FOR');
}
// 模板字符串里的 \r、U+2028、U+2029 要转义写出（原样写进去，换行符会把文字拆成两行 / 读回来变样）
for (const style of ['js', 'blocks']) {
    const text = roundTrip(`${declarations}looks.say(\`a\\rb\${v}c\\u2028d\\u2029e\`);`, style);
    // 模板里转义写出；积木式写法里的字符串是 JSON 字符串（回车转义，U+2028 / U+2029 合法，原样留）
    assert.ok(!text.includes(String.fromCharCode(13)), style + ': CR is escaped in the printed text');
    if (style === 'js') assert.ok(![0x2028, 0x2029].some(code => text.includes(String.fromCharCode(code))), 'template escapes the line separators');
    if (style === 'js') assert.match(text, /`a\\rb\$\{v\}c\\u2028d\\u2029e`/);
    roundTrip(`${declarations}looks.say("a\\rb\\u2028c\\u2029d");`, style);
}
// -0 文字：原文照留（别退化成 0）。积木里存的是文字 "-0"，打印、编回来都是 "-0"
{
    const made = compileOk(`${declarations}motion.movesteps(1); motion.turnright(1);`);
    for (const block of Object.values(made.blocks)) if (block.opcode === 'math_number') block.fields.NUM.value = '-0';
    for (const style of ['js', 'blocks']) {
        const text = print(made, style);
        assert.match(text, /movesteps\(-0\)/, `${style}: -0 stays -0`);
        const back = compileOk(text, bindingsOf(made));
        assert.deepEqual(canon(back.blocks), canon(made.blocks), `-0 ${style}`);
        assert.ok(Object.values(back.blocks).some(item => item.opcode === 'math_number' && String(item.fields.NUM.value) === '-0'));
    }
    roundTrip(`${declarations}looks.say(-0); v = -0; v = 0; looks.say(0);`, 'js');
}
// if / if_else 缺分支口（积木上没有 SUBSTACK 输入）：写成 `if (..) {}` 读回来会多出一个空口，不是同一块，保持块式
for (const style of ['js', 'blocks']) {
    const text = roundTrip(`${declarations}control.if(operator.gt(v, 1));`, style);
    assert.match(text, /control\.if\((?:v > 1|operator\.gt\(v, "?1"?\)), null\)/, `${style}: absent branch stays null`);
    const elseText = roundTrip(`${declarations}control.if_else(operator.gt(v, 1), () => { v = 1; });`, style);
    assert.match(elseText, /, null\)/, `${style}: absent else branch stays null`);
}

// ───────── 四、随机表达式树的属性测试 ─────────
const treeCount = Number(process.argv.find(arg => arg.startsWith('--trees='))?.slice(8) ?? 2500);
const random = (seed => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
})(20260930);
const pick = list => list[Math.floor(random() * list.length)];
const chance = p => random() < p;
const NUMBERS = ['0', '1', '2', '3.5', '-4', '10', '0.5', '-0.5', '1e3', '0.10'];
const WORDS = ['"a"', '"hello world"', '"5"', '"1.0"', '"-3"', '""', '"a\\"b"', '"x\\ny"', '"${v}"', '"`"', '"\\\\"', '"héllo"',
    '"@at(1, 2)"', '"//"', '"/*"', '"Infinity"', '"NaN"', '"  "', '"0"', '"\\u2028"'];
const REFS = ['v', 'w'];
/** 写明输入框种类的字面量（int(3)、text("10")）和整个列表（reporter） */
const TYPED = ['num(5)', 'int(3)', 'positive(2)', 'whole(4)', 'angle(90)', 'text("10")', 'text("a")', 'num(0)'];
const numberLeaf = () => chance(0.08) ? pick(['num(5)', 'int(3)', 'positive(2)', 'whole(4)', 'text("10")', 'num(0)']) :
    chance(0.6) ? pick(NUMBERS) : pick(REFS);
const anyLeaf = () => chance(0.08) ? pick(TYPED) : chance(0.04) ? 'L' : chance(0.4) ? pick(WORDS) : chance(0.6) ? pick(NUMBERS) : pick([...REFS, 's']);
const MATHOPS = ['abs', 'floor', 'ceiling', 'sqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'ln', 'log', 'e ^', '10 ^'];
/** 数字槽里放什么：多半是数字表达式，偶尔放别的 reporter（比如 join，用来试 + 的读法） */
const num = depth => {
    if (depth <= 0 || chance(0.25)) return numberLeaf();
    const d = depth - 1;
    const slot = () => chance(0.12) ? reporter(d) : num(d);
    switch (Math.floor(random() * 14)) {
    case 0: return `operator.add(${slot()}, ${slot()})`;
    case 1: return `operator.subtract(${slot()}, ${slot()})`;
    case 2: return `operator.multiply(${slot()}, ${slot()})`;
    case 3: return `operator.divide(${slot()}, ${slot()})`;
    case 4: return `operator.mod(${slot()}, ${slot()})`;
    case 5: return `operator.power(${num(d)}, ${num(d)})`;
    case 6: return `operator.round(${slot()})`;
    case 7: return `operator.mathop(${JSON.stringify(pick(MATHOPS))}, ${slot()})`;
    case 8: return `operator.random(${slot()}, ${slot()})`;
    case 9: return `operator.length(${str(d)})`;
    case 10: return `operator.letter_of(${num(d)}, ${str(d)})`;
    case 11: return `operator.subtract(0, ${num(d)})`;
    case 12: return `operator.ternary(${bool(d)}, ${num(d)}, ${num(d)})`;
    default: return chance(0.5) ? 'data.lengthoflist(L)' : `data.itemoflist(${num(d)}, L)`;
    }
};
/** 数字槽里偶尔放别的 reporter（join、字母、布尔），用来试 + 的读法；不放裸字符串（放不进数字框） */
const reporter = depth => pick([`operator.join(${anyLeaf()}, ${anyLeaf()})`, `operator.letter_of(1, ${pick(WORDS)})`,
    bool(depth, false), `operator.join(${numberLeaf()}, ${numberLeaf()})`]);
const str = depth => {
    if (depth <= 0 || chance(0.3)) return chance(0.7) ? pick(WORDS) : pick(['s', 'v', 'L', 'text("a")']);
    const d = depth - 1;
    switch (Math.floor(random() * 4)) {
    case 0: return `operator.join(${any(d)}, ${any(d)})`;
    case 1: return `operator.letter_of(${num(d)}, ${str(d)})`;
    case 2: return `operator.ternary(${bool(d)}, ${str(d)}, ${str(d)})`;
    default: return `operator.join(${str(d)}, ${chance(0.5) ? pick(WORDS) : num(d)})`;
    }
};
/** 布尔表达式；literal=false 时不出裸的 true / false（它们只能放在布尔槽里） */
const bool = (depth, literal = true) => {
    if (depth <= 0 || chance(0.15)) return literal ? pick(['true', 'false', 'sensing.mousedown()']) : pick(['sensing.mousedown()', 'operator.gt(v, 1)']);
    const d = depth - 1;
    switch (Math.floor(random() * 12)) {
    case 0: return `operator.gt(${any(d)}, ${any(d)})`;
    case 1: return `operator.lt(${any(d)}, ${any(d)})`;
    case 2: return `operator.equals(${any(d)}, ${any(d)})`;
    case 3: return `operator.strictequals(${any(d)}, ${any(d)})`;
    case 4: return `operator.and(${bool(d)}, ${bool(d)})`;
    case 5: return `operator.or(${bool(d)}, ${bool(d)})`;
    case 6: return `operator.not(${bool(d)})`;
    case 7: return `operator.not(operator.${pick(['gt', 'lt', 'equals', 'strictequals'])}(${any(d)}, ${any(d)}))`;
    case 8: return `operator.contains(${str(d)}, ${str(d)})`;
    case 9: return `data.listcontainsitem(L, ${any(d)})`;
    case 10: return `operator.contains(${str(d)}, ${any(d)})`;
    default: return `operator.not(operator.not(${bool(d)}))`;
    }
};
const any = depth => {
    if (depth <= 0) return anyLeaf();
    const roll = random();
    return roll < 0.45 ? num(depth) : roll < 0.7 ? str(depth) : roll < 0.9 ? bool(depth, false) : anyLeaf();
};
const simple = depth => {
    switch (Math.floor(random() * 10)) {
    case 0: return `looks.say(${any(depth)});`;
    case 1: return `data.set(${pick(REFS)}, ${any(depth)});`;
    case 2: return `data.change(${pick(REFS)}, ${num(depth)});`;
    case 3: return `data.addtolist(${any(depth)}, L);`;
    case 4: return `data.insertatlist(${any(depth)}, ${num(depth)}, L);`;
    case 5: return `data.deleteoflist(${num(depth)}, L);`;
    case 6: return `data.replaceitemoflist(${num(depth)}, L, ${any(depth)});`;
    case 7: return `control.wait(${num(depth)});`;
    case 8: return 'data.deletealloflist(L);';
    default: return `motion.movesteps(${num(depth)});`;
    }
};
/** 一串语句；终结积木（forever / break / continue）只放在最后 */
const statements = (depth, inLoop, terminal = true) => {
    const lines = [];
    const count = 1 + Math.floor(random() * 3);
    for (let i = 0; i < count; i++) {
        if (depth <= 0 || chance(0.55)) { lines.push(simple(2)); continue; }
        const inner = () => statements(depth - 1, inLoop);
        const loopBody = () => statements(depth - 1, true);
        switch (Math.floor(random() * 9)) {
        case 0: lines.push(`control.if(${bool(2)}, () => { ${inner()} });`); break;
        case 1: lines.push(`control.if_else(${bool(2)}, () => { ${inner()} }, () => { ${inner()} });`); break;
        case 2: lines.push(`control.while(${bool(2)}, () => { ${loopBody()} });`); break;
        case 3: lines.push(`control.repeat(${num(2)}, () => { ${loopBody()} });`); break;
        case 4: lines.push(`control.repeat_until(${bool(2)}, () => { ${loopBody()} });`); break;
        case 5: lines.push(`control.for_each(${pick(REFS)}, ${num(2)}, () => { ${loopBody()} });`); break;
        case 6: lines.push(`control.wait_until(${bool(2)});`); break;
        case 7:
            lines.push(`control.if(${bool(2)}, () => { ${statements(depth - 1, inLoop, false)} ${inLoop ? pick(['control.break();', 'control.continue();', '']) : ''} });`);
            break;
        default: lines.push(`control.if_else(${bool(2)}, () => { ${inner()} }, () => { control.if(${bool(2)}, () => { ${inner()} }); });`);
        }
    }
    if (!terminal) return lines.join(' ');
    if (depth > 0 && chance(0.12)) lines.push(`control.forever(() => { ${statements(depth - 1, true)} });`);
    else if (inLoop && chance(0.15)) lines.push(pick(['control.break();', 'control.continue();']));
    return lines.join(' ');
};
let programs = 0;
let expressions = 0;
let jsFeatures = 0;
for (let index = 0; index < treeCount; index++) {
    const source = index % 3 === 0 ?
        `${declarations}when.flagclicked(() => { ${statements(2, false)} });` :
        `${declarations}when.flagclicked(() => { looks.say(${any(4)}); control.if(${bool(4)}, () => { looks.say(${any(3)}); }); });`;
    let printed;
    try { printed = roundTrip(source, 'js'); }
    catch (error) {
        error.message = `tree #${index}: ${error.message}`;
        throw error;
    }
    if (index % 7 === 0) roundTrip(source, 'blocks');
    programs++;
    expressions += (source.match(/operator\./g) ?? []).length;
    if (/ [-+*/%<>]=? |&&|\|\||`|\?|Math\./.test(printed)) jsFeatures++;
}
assert.ok(programs >= Math.min(treeCount, 2000), `ran ${programs} trees`);
assert.ok(jsFeatures > programs * 0.6, `property test must exercise JS forms (${jsFeatures}/${programs})`);

console.log(`JS-syntax DSL: parse/print/errors passed; property test ${programs} random programs (${expressions} operator nodes, ${jsFeatures} printed with JS forms), js and blocks round trips identical`);
