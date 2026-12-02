// 独立评审发现的问题的回归测试：往返无损（变量与形参同名、`_` 变量名、积木注释）、公开 API 不抛异常
// （`constructor` / `__proto__` 这类键）、极深输入、命名参数、装饰器性能、return / Gandi 专有积木 / 警告码。
//
//   node src/dsl/__tests__/robustness.mjs
//
// 约定：DSL 永远是双向无损的 —— 积木 → DSL → 积木，结构和注释文字完全一致，带底和不带底、blocks 和 js 两种风格都要过。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl, parseDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const STYLES = ['js', 'blocks'];

/** 与 id 无关的积木结构（按遍历顺序编号），带注释文字 */
const canon = (blocks, comments = {}) => {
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
            ...(b.comment ? {comment: comments[String(b.comment)]?.text ?? true} : {}),
            next: walk(b.next)};
    };
    return tops.map(top => walk(top.id));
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
    const self = Object.create(null);
    const stage = Object.create(null);
    for (const variable of result.createdVariables) {
        const entry = {id: variable.id, type: variable.type === 'list' ? 'list' : 'variable'};
        const owner = variable.scope === 'stage' ? stage : self;
        owner[variable.name] = [...(owner[variable.name] ?? []), entry];
    }
    return {variables: {self, stage}, broadcasts: result.createdBroadcasts};
};
const print = (result, style, context = contextOf(result)) => printDsl(result.blocks, false, result.comments ?? {},
    result.frames ?? {}, undefined, context, {style});
const compileOk = (source, options) => {
    const result = compileDsl(source, options);
    assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
    return result;
};
/** 往返（含注释文字）：不带底、文字稳定、带底逐字节还原。返回打印出的文字。 */
const roundTripResult = (first, style, label) => {
    const printed = print(first, style);
    const options = bindingsOf(first);
    const second = compileOk(printed, options);
    assert.deepEqual(canon(second.blocks, second.comments), canon(first.blocks, first.comments), `${label} [${style}] structure\n${printed}`);
    assert.equal(print(second, style, contextOf(first)), printed, `${label} [${style}] text is not stable\n${printed}`);
    assert.deepEqual(second.warnings.filter(item => item.code === 'W_COMMENT_DROPPED'), [], `${label} [${style}] printed comments are all read back\n${printed}`);
    const based = compileOk(printed, {...options, baseBlocks: first.blocks, baseComments: first.comments});
    assert.deepEqual(based.blocks, first.blocks, `${label} [${style}] with base\n${printed}`);
    assert.deepEqual(canon(based.blocks, based.comments), canon(first.blocks, first.comments), `${label} [${style}] with base (comments)`);
    return printed;
};
const roundTrip = (source, style = 'js') => roundTripResult(compileOk(source), style, source);
const both = (source, check) => {
    for (const style of STYLES) check?.(roundTrip(source, style), style);
};
const codesOf = (source, options) => compileDsl(source, options).diagnostics.map(item => item.code);
const warningCodes = (source, options) => compileDsl(source, options).warnings.map(item => item.code);
const bs = String.fromCharCode(92);

// ───────── B1：变量 / 列表和自制积木形参同名 ─────────
{
    const sources = [
        // 变量和形参同名：体内读变量、读形参写出来必须能分开（读形参写 p，读变量写 p2）
        `const p = sprite.variable("p", 0);
const q = sprite.variable("q", 0);
define("f %n %s", (p, q) => { looks.say(p); data.set(p, p); data.set(q, q); looks.say(q); });
looks.say(p);`,
        // 列表和形参同名
        `const p = sprite.list("p", []);
const q = sprite.variable("q", 0);
define("f %n %s", (p, q) => { looks.say(data.itemoflist(q, p)); looks.say(data.lengthoflist(p)); data.addtolist(q, p); data.replaceitemoflist(1, p, q); });`,
        // 形参和变量同名、另一页脚本里只读变量
        `const n = sprite.variable("n", 0);
define("g %n", (n) => { n2 = n; });
define("h %s", (n) => { looks.say(n); });
when.flagclicked(() => { n = n + 1; looks.say(n); });`.replace('n2 = n;', 'data.set(n, n);'),
        // %b 形参和变量同名
        `const flag = sprite.variable("flag", 0);
define("k %b", (flag) => { control.if(flag, () => { data.set(flag, 1); }); });`
    ];
    for (const source of sources) {
        both(source, (printed, style) => {
            // 声明里的字符串真名不变，标识符改名
            assert.match(printed, /const (?:p|n|flag)2 = sprite\.(?:variable|list)\("(?:p|n|flag)"/, `${style}: renamed identifier, real name kept\n${printed}`);
            assert.doesNotMatch(printed, /const (?:p|n|flag) = sprite/, `${style}: no identifier collides with a parameter`);
        });
    }
    // 重名的变量改名后，体内读变量和读形参是不同的积木（体内读到的变量积木数量不变）
    const first = compileOk(sources[0]);
    const count = opcode => Object.values(first.blocks).filter(b => b.opcode === opcode).length;
    assert.ok(count('data_variable') >= 1 && count('argument_reporter_string_number') >= 3, 'both kinds of reporters exist');
    for (const style of STYLES) {
        const second = compileOk(print(first, style), bindingsOf(first));
        for (const opcode of ['data_variable', 'argument_reporter_string_number']) {
            assert.equal(Object.values(second.blocks).filter(b => b.opcode === opcode).length, count(opcode), `${style}: ${opcode} count kept`);
        }
    }
    // 项目里已有的同名变量（不在文件里声明）：形参仍然是形参；用到变量的页声明时改名
    const existing = {variables: {self: {p: [{id: 'VP', type: 'variable'}]}, stage: {}}};
    const used = compileOk('define("f %n", (p) => { looks.say(p); });', existing);
    assert.deepEqual(Object.values(used.blocks).filter(b => b.opcode === 'data_variable'), [], 'parameter shadows the existing variable');
    // 读回时只写用到的变量：用到了就声明成 p2 并带真名
    const readBack = printDsl(first.blocks, false, {}, {}, undefined, contextOf(first), {style: 'js'});
    assert.match(readBack, /const p2 = sprite\.variable\("p", 0\);/);
}

// ───────── S3：变量名 `_` ─────────
{
    for (const name of ['_', '_variable', 'my var']) {
        both(`const u = sprite.variable(${JSON.stringify(name)}, 0);\nconst w = sprite.variable("w", 0);\nu = 5; w = u; looks.say(u);`, (printed, style) => {
            assert.doesNotMatch(printed, /^const _ = /m, `${style}: _ is the empty-input placeholder, not a variable name`);
            assert.match(printed, new RegExp(`sprite\\.variable\\(${JSON.stringify(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, 0\\)`), 'real name kept in the declaration');
        });
    }
    // `_variable` 已被占用时往后编号
    both('const a = sprite.variable("_", 0);\nconst b = sprite.variable("_variable", 0);\na = 1; b = 2; looks.say(a); looks.say(b);');
}

// ───────── B2：用户可控的键不能让公开 API 抛异常 ─────────
const NAMES = ['__proto__', 'constructor', 'prototype', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf'];
{
    // 不抛，而且不能靠兜底糊过去：E_INTERNAL 是「编译器自己出了意外」，用户输入只该得到有意义的诊断
    const noThrow = (source, options) => {
        let result;
        try { result = compileDsl(source, options); } catch (error) { return assert.fail(`compileDsl threw ${error}: ${source}`); }
        assert.ok(!result.diagnostics.some(item => item.code === 'E_INTERNAL'), `${source}: ${JSON.stringify(result.diagnostics)}`);
        const parsed = parseDsl(source);
        assert.ok(!parsed.diagnostics.some(item => item.code === 'E_INTERNAL'), `${source}: parseDsl ${JSON.stringify(parsed.diagnostics)}`);
        return result;
    };
    const forms = (a, b) => [`${a}(1);`, `${a}.${b}(1);`, `${a}.${b}();`, `Math.${a}(1);`, `looks.say({${a}: 1});`,
        `data.set({${a}: ${b}});`, `looks.say(${a});`, `looks.say(${a}.${b});`, `${a}[1];`, `looks.say(${a}[${b}]);`, `${a} = 1;`,
        `${a}.push(1);`, `looks.say(${a}.length);`, `looks.say(${a}.includes(${b}));`, `when.${a}(() => { looks.say(1); });`,
        `call["${a}"]();`, `define("${a} %n", (${b}) => { looks.say(${b}); });`, `define("f %n", (${a}) => { ${a}(); looks.say(${a}); });`,
        `looks.say(operator.${a}(1));`, `control.${a}(${b});`, `looks.say({${a}: {${b}: 1}});`, `repeat(${a}, () => {});`,
        `data.set(${a}, ${b});`, `_.${a}();`, `_.${a}(${b});`, `${a}();`, `event.broadcast(${a});`, `frame("${a}", () => { ${b}(); });`,
        `@${a}\nlooks.say(1);`, `looks.say(\`\${${a}}\`);`, `operator.mathop("${a}", 1);`, `sensing.of("${a}", "${b}");`,
        `define("x %s[${a}]", (${b}) => { looks.say(${b}); });`, `looks.say(${a} ? ${b} : ${a});`, `for (let ${a} = 1; ${a} <= ${b}; ${a}++) { }`];
    let compiled = 0;
    let printed = 0;
    for (const a of NAMES) {
        for (const b of NAMES) {
            for (const source of forms(a, b)) {
                const result = noThrow(source);
                assert.ok(Array.isArray(result.diagnostics) && Array.isArray(result.warnings), source);
                if (result.diagnostics.length) continue;
                compiled++;
                for (const style of STYLES) {
                    let text;
                    try { text = print(result, style); } catch (error) { assert.fail(`printDsl threw ${error}: ${source}`); }
                    printed++;
                    assert.equal(typeof text, 'string');
                    assert.doesNotMatch(text, /function Object|\[native code\]/, `${style}: ${source}`);
                }
            }
        }
        // 变量真名、标识符取这些名字：声明、使用、往返
        for (const b of NAMES) {
            const source = `const x = sprite.variable(${JSON.stringify(a)}, 0);\nconst y = sprite.list(${JSON.stringify(b)}, []);\n` +
                'x = 1; y.push(x); looks.say(y[1]); data.set(x, y.length); x += 2;';
            both(source);
            if (a !== '__proto__') {
                const identifierSource = `const ${a} = sprite.variable("v", 0);\nconst ${b === a ? 'other' : b} = sprite.list("L", []);\n` +
                    `${a} = ${a} + 1; ${b === a ? 'other' : b}.push(${a}); looks.say(${a});`;
                both(identifierSource);
            }
        }
        // 项目里已有的变量（options.variables 是普通对象，键就是这些名字）：不声明直接按名字用
        const plain = () => ({variables: {self: {}, stage: {}}, broadcasts: {}});
        const absent = noThrow(`${/^[A-Za-z_$][\w$]*$/.test(a) ? a : 'x'} = 1;`, plain());
        assert.deepEqual(absent.diagnostics.map(item => item.code), ['E_UNKNOWN_VAR'], `${a}: not a variable of the project`);
        const options = plain();
        Object.defineProperty(options.variables.self, a, {value: {id: `V_${a}`, type: 'variable'}, enumerable: true, configurable: true, writable: true});
        const found = noThrow(`${a} = 1; looks.say(${a}); data.set(${JSON.stringify(a)}, 2);`, options);
        assert.deepEqual(found.diagnostics, [], `${a}: existing variable used by name`);
        assert.ok(Object.values(found.blocks).some(item => item.opcode === 'data_variable' && item.fields.VARIABLE.id === `V_${a}`));
        // 广播名也是普通键
        const broadcastOptions = {variables: {self: {}, stage: {}}, broadcasts: {}};
        Object.defineProperty(broadcastOptions.broadcasts, a, {value: `B_${a}`, enumerable: true, configurable: true, writable: true});
        const cast = noThrow(`const m = broadcast(${JSON.stringify(a)});\nevent.broadcast(m);`, broadcastOptions);
        assert.deepEqual(cast.diagnostics, [], `${a}: broadcast named like an Object.prototype key`);
        const fresh = noThrow(`const m = broadcast(${JSON.stringify(a)});\nevent.broadcast(m);`);
        assert.deepEqual(fresh.diagnostics, []);
        assert.equal(Object.keys(fresh.createdBroadcasts).length, 1, `${a}: created broadcast is recorded`);
    }
    assert.ok(compiled > 50 && printed > 100, `fuzz reached the printer (${compiled} compiled, ${printed} printed)`);
    // 命名参数的键：不存在的键报 E_UNKNOWN_ARG（过去 constructor 之类会被当成存在的输入悄悄放过）
    for (const key of NAMES) {
        assert.ok(codesOf(`looks.say({${key}: 1});`).includes('E_UNKNOWN_ARG'), `looks.say({${key}: 1})`);
        assert.ok(codesOf(`motion.gotoxy({${key}: 1, X: 1, Y: 2});`).includes('E_UNKNOWN_ARG'), key);
    }
    // 积木字段值被改成原型上的名字：打印出块式，不会写成 `Math.function Object() { [native code] }(v)`
    for (const field of NAMES) {
        const made = compileOk('looks.say(Math.abs(motion.xposition()));');
        const mathop = Object.values(made.blocks).find(item => item.opcode === 'operator_mathop');
        mathop.fields.OPERATOR.value = field;
        for (const style of STYLES) {
            const text = print(made, style);
            assert.doesNotMatch(text, /function|native code|undefined/, `${style} ${field}: ${text}`);
        }
        const back = compileDsl(print(made, 'js'));
        assert.ok(back.diagnostics.length > 0 || back.blocks, 'tampered operator never throws');
    }
}

// ───────── S1：极深输入：E_TOO_DEEP，不抛、不静默丢内容 ─────────
{
    const decl = 'const v = sprite.variable("v", 0);\nconst s = sprite.variable("s", "");\n';
    const shapes = {
        plus: n => `v = ${'v + '.repeat(n)}v;`,
        minus: n => `v = ${'v - '.repeat(n)}v;`,
        and: n => `if (${'v > 1 && '.repeat(n)}v > 1) { v = 1; }`,
        ternary: n => `v = ${'v > 1 ? 1 : '.repeat(n)}2;`,
        index: n => `v = s${'[1]'.repeat(n)};`,
        template: n => `looks.say(\`${'${v}x'.repeat(n)}\`);`,
        templateNested: n => `looks.say(${'`${'.repeat(n)}1${'}`'.repeat(n)});`,
        ifNest: n => `${'if (v > 1) { '.repeat(n)}v = 1;${' }'.repeat(n)}`,
        elseIf: n => `if (v > 0) { v = 1; }${' else if (v > 1) { v = 2; }'.repeat(n)}`,
        whileNest: n => `${'while (v > 1) { '.repeat(n)}v = 1;${' }'.repeat(n)}`,
        callNest: n => `looks.say(${'operator.add(1, '.repeat(n)}1${')'.repeat(n)});`,
        blockNest: n => `${'control.if(true, () => { '.repeat(n)}v = 1;${' });'.repeat(n)}`,
        notNest: n => `if (${'!('.repeat(n)}v > 1${')'.repeat(n)}) { v = 1; }`
    };
    for (const [name, make] of Object.entries(shapes)) {
        for (const n of [1200, 3000]) {
            let result;
            try { result = compileDsl(decl + make(n)); } catch (error) { assert.fail(`${name} x${n}: compileDsl threw ${error}`); }
            assert.equal(result.blocks, null, `${name} x${n}: no blocks`);
            const diagnostic = result.diagnostics[0];
            assert.equal(diagnostic?.code, 'E_TOO_DEEP', `${name} x${n}: ${JSON.stringify(result.diagnostics)}`);
            assert.match(diagnostic.message, /400/, 'the diagnostic carries the limit');
            assert.ok(Number.isInteger(diagnostic.line) && Number.isInteger(diagnostic.column), `${name}: position`);
            assert.ok(diagnostic.fix);
        }
        // 上限以内照常编译
        const small = compileDsl(decl + make(60));
        assert.deepEqual(small.diagnostics, [], `${name} x60`);
        assert.ok(Object.keys(small.blocks).length > 60, `${name}: blocks are there`);
    }
    // 用 `${` 嵌套 2 万层：装饰器扫描（过去递归）和解析都不抛
    for (const n of [20000, 200000]) {
        const deep = `looks.say(${'`${'.repeat(n)}1${'}`'.repeat(n)});`;
        const result = compileDsl(deep);
        assert.equal(result.diagnostics[0]?.code, 'E_TOO_DEEP', `nested template x${n}`);
        assert.doesNotThrow(() => parseDsl(deep));
    }
    // 括号嵌套只是语法分组，不算深度
    assert.deepEqual(compileDsl(`${decl}v = ${'('.repeat(300)}1${')'.repeat(300)};`).diagnostics, []);
    // 兜底不返回空结果：任何失败都有诊断
    for (const source of ['v = ' + 'v + '.repeat(5000) + 'v;', '{'.repeat(50000), '('.repeat(50000)]) {
        const parsed = parseDsl(decl + source);
        assert.ok(parsed.diagnostics.length > 0, 'silent empty result is never returned');
    }
    // 兜底：解析 / 编译中途出了没预料到的异常（调用栈溢出、内部错误），只能得到诊断，不抛、不返回「零积木零诊断」的空结果。
    // 用会抛异常的回调模拟（真实的栈溢出位置随 JIT 状态变，不好稳定复现）
    {
        const fail = error => ({has() { throw error; }});
        for (const [error, code] of [[new RangeError('Maximum call stack size exceeded'), 'E_TOO_DEEP'], [new TypeError('boom'), 'E_INTERNAL']]) {
            const parsed = parseDsl('const L = sprite.list("L", []);\nlooks.say(L.length);', {known: {variables: fail(error), lists: fail(error)}});
            assert.deepEqual(parsed.diagnostics.map(item => item.code), [code], `parseDsl: ${error.name} in the middle of parsing`);
            assert.deepEqual(parsed.scripts, []);
            const compiled = compileDsl('looks.say(1);', {idFactory: () => { throw error; }});
            assert.equal(compiled.blocks, null);
            assert.deepEqual(compiled.diagnostics.map(item => item.code), [code], `compileDsl: ${error.name} in the middle of compiling`);
            assert.ok(compiled.diagnostics[0].line >= 1 && compiled.diagnostics[0].message);
        }
    }
    // 打印：同样的深度，过深的积木明确抛 E_TOO_DEEP 错（不是 RangeError、不截断）
    for (const [name, n, deepEnough] of [['plus', 300, true], ['ifNest', 300, true], ['plus', 185, true], ['blockNest', 185, true], ['plus', 175, false], ['ifNest', 175, false],
        ['blockNest', 175, false], ['callNest', 175, false], ['plus', 120, false], ['ifNest', 120, false],
        ['elseIf', 130, false], ['template', 70, false]]) {
        const made = compileOk(decl + shapes[name](n));
        for (const style of STYLES) {
            if (deepEnough) {
                let thrown;
                try { print(made, style); } catch (error) { thrown = error; }
                assert.ok(thrown, `${name} x${n} ${style}: too deep to print`);
                assert.equal(thrown.code, 'E_TOO_DEEP', `${name} ${style}: ${thrown}`);
                assert.ok(!(thrown instanceof RangeError));
                assert.match(thrown.message, /180/);
            } else roundTripResult(made, style, `${name} x${n}`);
        }
    }
}

// ───────── S2：命名参数、必填字段 ─────────
{
    assert.ok(codesOf('looks.say({constructor: 1});').includes('E_UNKNOWN_ARG'));
    assert.ok(codesOf('looks.say({MESSAGE: "hi", nope: 1});').includes('E_UNKNOWN_ARG'));
    assert.ok(codesOf('data.set();').includes('E_MISSING_ARG'), 'data.set() needs its variable');
    assert.ok(codesOf('operator.mathop();').includes('E_MISSING_ARG'));
    assert.ok(codesOf('operator.mathop(null, 1);').includes('E_SLOT_TYPE'));
    assert.deepEqual(codesOf('const v = sprite.variable("v", 0);\ndata.set(v, 1);'), []);
    // 打印出来的积木一定编得回去：没有 `data.set(null, null)` 这样的文字
    const made = compileOk('const v = sprite.variable("v", 0);\ndata.set(v, 1);');
    assert.doesNotMatch(print(made, 'blocks'), /\(null, null\)/);
}

// ───────── S4：积木注释文字往返无损 ─────────
{
    const texts = ['hello', '  lead', 'trail  ', ' both ', 'a */ b', '*/', '/* x */', '', '   ', 'x' + String.fromCharCode(13, 10) + 'y',
        'a\nb', '\nlead', 'trail\n', '\n', 'line1\n\nline3', 'a\n * b', ' * star', '@text "x"', '@text', '/** nested */', '*', '**/',
        'tab\there', '\t', 'cr' + String.fromCharCode(13), String.fromCharCode(0x2028) + 'ls', '中文 注释 ' + String.fromCharCode(0xd83d, 0xde00),
        bs + 'n not a newline', 'trailing backslash' + bs, '"quote"', 'a\n' + ' '.repeat(6) + 'b', '- list\n- item', '```js\ncode\n```'];
    const attach = (made, opcode, text, index = 0) => {
        const target = Object.values(made.blocks).filter(b => b.opcode === opcode && !b.shadow)[index];
        const commentId = `c${Math.random()}`.replace('.', '');
        made.comments = {...made.comments, [commentId]: {id: commentId, text, blockId: target.id, x: 0, y: 0, width: 200, height: 200, minimized: false}};
        target.comment = commentId;
        return target;
    };
    for (const text of texts) {
        for (const opcode of ['looks_say', 'data_variable', 'operator_add', 'event_whenflagclicked', 'control_if', 'control_wait']) {
            const made = compileOk('const v = sprite.variable("v", 0);\nwhen.flagclicked(() => {\n    looks.say(v);\n    control.if(operator.gt(v, 1), () => { looks.say(v + 1); });\n    wait(1);\n});');
            attach(made, opcode, text);
            for (const style of STYLES) roundTripResult(made, style, `comment ${JSON.stringify(text)} on ${opcode}`);
        }
    }
    // 每一块积木都带注释（语句、reporter、嵌套的、条件）
    const full = compileOk(`const v = sprite.variable("v", 0);
const L = sprite.list("L", []);
define("f %n %s", (n, t) => {
    looks.say(n + (v * 2));
    L.push(t);
});
when.flagclicked(() => {
    while (v < 3 && !sensing.mousedown()) {
        v += Math.abs(v - 1);
        looks.say(\`a\${v}b\${L[1]}\`);
    }
    call["f %n %s"](v, "x");
});`);
    Object.values(full.blocks).filter(b => !b.shadow).forEach((b, i) => attach(full, b.opcode, `note ${i} of ${b.opcode}`, Object.values(full.blocks).filter(c => c.opcode === b.opcode && !c.shadow).indexOf(b)));
    for (const style of STYLES) {
        const printed = roundTripResult(full, style, 'every block commented');
        assert.ok((printed.match(/\/\*\*/g) ?? []).length >= Object.values(full.blocks).filter(b => !b.shadow).length - 2, `${style}: every comment is printed`);
    }
    // 空注释保留成 `/** */`（过去整条消失）；挂在 reporter 上的注释不丢
    const empty = compileOk('looks.say("hi");');
    attach(empty, 'looks_say', '');
    assert.match(print(empty, 'js'), /\/\*\* \*\/\s*\n\s*looks\.say/);
    assert.equal(Object.values(roundTripResultComments(empty)).length, 1);
    const reporter = compileOk('const v = sprite.variable("v", 0);\nlooks.say(v);');
    attach(reporter, 'data_variable', 'on the reporter');
    for (const style of STYLES) assert.match(roundTripResult(reporter, style, 'reporter comment'), /\(\/\*\* on the reporter \*\/ v\)/);
    // 手写：带注释的 reporter 写成 (/** 注释 */ 表达式)；注释挂在整块上
    const written = compileOk(`const v = sprite.variable("v", 0);
looks.say((/** whole sum */ v + (/** inner */ 1)));
looks.say((/** the join */ operator.join("a", (/** var */ v))));`.replace('(/** inner */ 1)', '(/** inner */ operator.round(v))'));
    assert.deepEqual(Object.values(written.comments).map(item => item.text).sort(), ['inner', 'the join', 'var', 'whole sum']);
    for (const style of STYLES) roundTripResult(written, style, 'handwritten reporter comments');
    // 打印时两条相邻注释不会合并；多行注释在 frame 里（每行多缩进）也无损
    const framed = compileOk('@at(10, 10) @size(500, 300)\nframe("f", () => {\n    @at(0, 0)\n    when.flagclicked(() => { looks.say("x"); });\n});');
    attach(framed, 'looks_say', 'first line\nsecond line\n  indented');
    attach(framed, 'event_whenflagclicked', ' padded ');
    for (const style of STYLES) roundTripResult(framed, style, 'comments inside a frame');
    // 往返的 W_COMMENT_DROPPED：打印器写出的注释一条都不会被丢
    assert.deepEqual(compileDsl(print(framed, 'js')).warnings.map(item => item.code), []);
}
function roundTripResultComments(made) {
    const back = compileOk(print(made, 'js'));
    assert.deepEqual(Object.values(back.comments).map(item => item.text), Object.values(made.comments).map(item => item.text));
    return back.comments;
}

// ───────── 注释被丢弃时给警告 ─────────
{
    const dropped = source => warningCodes(`const v = sprite.variable("v", 0);\n${source}`).filter(code => code === 'W_COMMENT_DROPPED').length;
    assert.equal(dropped('// line comment\nv = 1;'), 1);
    assert.equal(dropped('/* plain */ v = 1;'), 1);
    assert.equal(dropped('/** attached */\nv = 1;'), 0);
    assert.equal(dropped('if (v > 1) { v = 1; } else /** lost */ if (v > 0) { v = 2; }'), 1, 'comment between else and if');
    assert.equal(dropped('v = 1;\n/** trailing, no statement */'), 1);
    assert.equal(dropped('v = /** on a literal */ 5;'), 1, 'a literal cannot carry a comment');
    assert.equal(dropped('looks.say(/** on a call */ operator.round(v));'), 0);
    const result = compileDsl('const v = sprite.variable("v", 0);\n// c\nv = 1;');
    assert.deepEqual(result.diagnostics, [], 'a dropped comment never blocks the write');
    const warning = result.warnings.find(item => item.code === 'W_COMMENT_DROPPED');
    assert.equal(warning.line, 2);
    assert.ok(warning.fix);
}

// ───────── 装饰器：位置错误要报错、附着是近线性的 ─────────
{
    assert.ok(codesOf('when.flagclicked(() => {\n    @at(1, 2) motion.movesteps(1);\n});').includes('E_DECORATOR'), 'decorator inside a callback');
    assert.ok(codesOf('@warp @at(1, 2) ;').includes('E_DECORATOR'), 'orphan decorator');
    assert.ok(codesOf('looks.say(1);\n@at(5, 5)').includes('E_DECORATOR'), 'decorator at the end');
    assert.deepEqual(codesOf('@at(5, 5)\n/** note */\nwhen.flagclicked(() => {});'), []);
    const perf = count => {
        const source = Array.from({length: count}, (_, i) => `@at(${i * 10}, ${i * 5})\n/** note ${i} */\nwhen.flagclicked(() => {\n    // plain\n    motion.movesteps(${i});\n});`).join('\n');
        const start = performance.now();
        const parsed = parseDsl(source);
        const parseMs = performance.now() - start;
        assert.equal(parsed.scripts.length, count);
        assert.deepEqual(parsed.diagnostics, []);
        assert.ok(parsed.scripts.every((script, i) => script[0].at.x === i * 10 && script[0].comment === `note ${i}`), 'every decorator and comment lands on its own script');
        return parseMs;
    };
    perf(100);
    const elapsed = perf(5000);
    assert.ok(elapsed < 1500, `5000 scripts with decorators parse in ${Math.round(elapsed)} ms (was quadratic)`);
    const started = performance.now();
    const compiled = compileDsl(Array.from({length: 3000}, (_, i) => `@at(${i}, ${i})\nwhen.flagclicked(() => { motion.movesteps(${i}); });`).join('\n'), {autoLayout: false});
    assert.deepEqual(compiled.diagnostics, []);
    assert.ok(performance.now() - started < 3000, 'compile of 3000 decorated scripts is fast');
    const many = Array.from({length: 100000}, () => '@at(1, 2) motion.movesteps(1);').join('\n');
    const manyStart = performance.now();
    assert.equal(parseDsl(many).scripts.length, 100000);
    assert.ok(performance.now() - manyStart < 8000, '100k decorators stay near-linear (was 43 s)');
}

// ───────── S6：return 只能写在 define 里、Gandi 专有积木警告、新警告码 ─────────
{
    for (const source of ['return;', 'return 1;', 'when.flagclicked(() => { return; });', 'when.flagclicked(() => { return 1; });',
        'when.flagclicked(() => { control.if(true, () => { return; }); });']) {
        const found = compileDsl(source).diagnostics.find(item => item.code === 'E_RETURN_OUTSIDE');
        assert.ok(found, source);
        assert.ok(found.fix && found.line === 1 && found.column >= 1);
    }
    assert.deepEqual(codesOf('define("f %n", (n) => { if (n > 1) { return n; } return 0; });'), []);
    assert.deepEqual(codesOf('define("f %n", (n) => { control.if(true, () => { return; }); });'), [], 'return inside a callback inside define');
    // 块式的孤立 procedures.return（停止脚本，TurboWarp 作品里有）保留：往返无损，只给警告
    assert.deepEqual(codesOf('when.flagclicked(() => { procedures.return(1); });'), []);
    assert.deepEqual(warningCodes('when.flagclicked(() => { procedures.return(1); });'), ['W_RETURN_OUTSIDE']);
    both('when.flagclicked(() => { looks.say(1); procedures.return(1); });', (printed, style) => {
        assert.doesNotMatch(printed, /^\s*return/m, `${style}: an orphan return block is printed as a block call\n${printed}`);
    });

    const only = source => compileDsl(`const v = sprite.variable("v", 0);\n${source}`).warnings.filter(item => item.code === 'W_GANDI_ONLY');
    for (const source of ['looks.say(v === 1);', 'v = v ** 2;', 'v = Math.pow(v, 2);', 'v = v > 1 ? 1 : 2;', 'while (v < 3) { break; }',
        'while (v < 3) { continue; }', 'looks.say(v !== 1);']) {
        const warnings = only(source);
        assert.equal(warnings.length, 1, source);
        assert.match(warnings[0].message, /Gandi-only/);
        assert.match(warnings[0].message, /original Scratch/);
    }
    // 一次编译只报一条，列出用到的全部专有积木
    const several = only('when.flagclicked(() => { looks.say(v === 1); v = v ** 2; while (v < 3) { if (v > 1) { break; } } });');
    assert.equal(several.length, 1);
    for (const opcode of ['operator_strictequals', 'operator_power', 'control_break']) assert.match(several[0].message, new RegExp(opcode));
    assert.deepEqual(only('v = v + 1; looks.say(v == 1); if (v > 1) { v = 2; }'), [], 'core blocks do not warn');
    assert.equal(compileDsl('const v = sprite.variable("v", 0);\nv = v ** 2;').diagnostics.length, 0, 'the warning never blocks the write');

    // 新警告 / 错误码
    assert.ok(warningCodes('const s = sprite.variable("s", "");\nlooks.say(s[0]);').includes('W_INDEX_FROM_ONE'));
    assert.ok(warningCodes('const L = sprite.list("L", []);\nlooks.say(L[0]);').includes('W_INDEX_FROM_ONE'));
    assert.ok(warningCodes('const L = sprite.list("L", []);\nL[0] = 1;').includes('W_INDEX_FROM_ONE'));
    assert.ok(!warningCodes('const L = sprite.list("L", []);\nlooks.say(L[1]);').includes('W_INDEX_FROM_ONE'));
    // 修复提示
    const fixOf = (source, code) => compileDsl(source).diagnostics.find(item => item.code === code)?.fix ?? '';
    assert.match(fixOf('while (true) { wait(1); }\nlooks.say(1);', 'E_SLOT_TYPE'), /break/, 'while (true) followed by a statement');
    assert.match(fixOf('repeat(3, () => { break; });', 'E_PARSE'), /control\.break\(\)/);
    assert.match(fixOf('repeat(3, () => { continue; });', 'E_PARSE'), /control\.continue\(\)/);
    assert.ok(fixOf('const v = sprite.variable("v", 0);\nv = true;', 'E_SLOT_TYPE'));
    assert.ok(fixOf('looks.say(true);', 'E_SLOT_TYPE'));
}

// ───────── E_UNKNOWN_VAR / 歧义报在引用处，不是语句首列 ─────────
{
    const at = compileDsl('looks.say("a");   data.set(zzz, 1);').diagnostics.find(item => item.code === 'E_UNKNOWN_VAR');
    assert.ok(at, 'unknown variable in a field slot');
    assert.equal(at.line, 1);
    assert.equal(at.column, 'looks.say("a");   data.set('.length + 1, 'points at the identifier, not the statement');
    const value = compileDsl('looks.say("a"); looks.say(  zzz);').diagnostics.find(item => item.code === 'E_UNKNOWN_VAR');
    assert.equal(value.column, 'looks.say("a"); looks.say(  '.length + 1);
    const ambiguous = compileDsl('looks.say("a"); data.set(  x, 1);', {variables: {self: {x: {id: 'A', type: 'variable'}}, stage: {x: {id: 'B', type: 'variable'}}}})
        .diagnostics.find(item => item.code === 'E_AMBIGUOUS_VAR');
    assert.equal(ambiguous.column, 'looks.say("a"); data.set(  '.length + 1);
}

// ───────── 文档：每个代码都在文档里 ─────────
{
    const doc = fs.readFileSync(path.resolve(here, '../../../docs/features/dsl-syntax.md'), 'utf8');
    const codes = new Set();
    for (const file of ['parser.ts', 'compiler.ts', 'printer.ts', 'safe.ts']) {
        for (const match of fs.readFileSync(path.resolve(here, '..', file), 'utf8').matchAll(/'((?:E|W)_[A-Z_]+)'/g)) codes.add(match[1]);
    }
    assert.ok(codes.size >= 30, `found ${codes.size} codes`);
    for (const code of codes) assert.ok(doc.includes(`\`${code}\``), `${code} is documented in dsl-syntax.md`);
    for (const topic of ['`for` 的语义', 'Gandi 专有积木', '其他写法', '`W_GANDI_ONLY`']) assert.ok(doc.includes(topic), topic);
}

console.log('Robustness: same-name variables and parameters, `_` names, comments, prototype-key fuzz, deep input, decorators, return, Gandi-only warnings passed');
