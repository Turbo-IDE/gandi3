// 编译器回归：F15 原地写复用旧输入框值 / F14 颜色槽兜底 / P5 参数 id / F4 / F6 / 警告级诊断。
// 运行：node src/dsl/__tests__/compile-fixes.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl, literalReadsBackDifferently} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const bundleOf = async file => {
    const built = await build({entryPoints: [path.resolve(here, file)], bundle: true, platform: 'node', format: 'esm',
        write: false, logLevel: 'silent'});
    return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
};
const {compareNormalized} = await bundleOf('../../agent/dslCompare.ts');
const {procedureContext} = await bundleOf('../procedureContext.ts');

let counter = 0;
const idFactory = () => `id${++counter}`;
const bindingsOf = result => ({self: Object.fromEntries(result.createdVariables
    .filter(item => item.scope === 'sprite').map(item => [item.name, {id: item.id, type: item.type === 'list' ? 'list' : 'variable'}]))});
const byOpcode = (blocks, opcode) => Object.values(blocks).filter(block => block.opcode === opcode);
const literalOf = (blocks, block, input) => blocks[block.inputs[input].block].fields[Object.keys(blocks[block.inputs[input].block].fields)[0]].value;

// ---- F15：被变量 reporter 盖住的空 shadow，原地改成字面量 0 必须写进 "0" ----
{
    const first = compileDsl([
        'const k = sprite.variable("k", 0);', 'const aliveN = sprite.variable("aliveN", 0);',
        'when.flagclicked(() => { data.setvariableto(k, aliveN); });'].join('\n'), {idFactory});
    assert.deepEqual(first.diagnostics, []);
    const covered = byOpcode(first.blocks, 'data_setvariableto')[0];
    assert.equal(first.blocks[covered.inputs.VALUE.shadow].fields.TEXT.value, '', 'premise: reporter-covered shadow is empty');
    const second = compileDsl([
        'const k = sprite.variable("k", 0);', 'const aliveN = sprite.variable("aliveN", 0);',
        'when.flagclicked(() => { data.setvariableto(k, 0); });'].join('\n'),
    {idFactory, baseBlocks: first.blocks, variables: bindingsOf(first)});
    assert.deepEqual(second.diagnostics, []);
    const set = byOpcode(second.blocks, 'data_setvariableto')[0];
    assert.equal(String(literalOf(second.blocks, set, 'VALUE')), '0', 'literal 0 must not collapse into the old empty shadow');
    assert.deepEqual(second.warnings.filter(item => item.code === 'W_LITERAL_CHANGED'), []);
}
// 旧值是空白串、新值是 0，也要写进去
{
    const first = compileDsl('const k = sprite.variable("k", 0);\nwhen.flagclicked(() => { data.setvariableto(k, text(" ")); });', {idFactory});
    const second = compileDsl('const k = sprite.variable("k", 0);\nwhen.flagclicked(() => { data.setvariableto(k, 0); });',
        {idFactory, baseBlocks: first.blocks, variables: bindingsOf(first)});
    assert.deepEqual(second.diagnostics, []);
    const set = byOpcode(second.blocks, 'data_setvariableto')[0];
    assert.equal(String(literalOf(second.blocks, set, 'VALUE')), '0');
}
// 正常的数值保形仍然有效：旧值 "1.0"（数字写法）不因新字面量 1 被改写
{
    const first = compileDsl('const k = sprite.variable("k", 0);\nwhen.flagclicked(() => { data.setvariableto(k, text("1.0")); });', {idFactory});
    const second = compileDsl('const k = sprite.variable("k", 0);\nwhen.flagclicked(() => { data.setvariableto(k, "1.0"); });',
        {idFactory, baseBlocks: first.blocks, variables: bindingsOf(first)});
    const set = byOpcode(second.blocks, 'data_setvariableto')[0];
    assert.equal(literalOf(second.blocks, set, 'VALUE'), '1.0');
}

// ---- F14：颜色槽里放 reporter，补出来的默认颜色必须是合法 #rrggbb ----
{
    const result = compileDsl([
        'const c = sprite.variable("c", "#ff0000");',
        'when.flagclicked(() => {',
        '  control.if(sensing.coloristouchingcolor(c, "#00ff00"), () => { motion.movesteps(1); });',
        '  control.if(sensing.coloristouchingcolor(operator.ternary(operator.equals(c, 1), "#ff0000", "#0000ff"), "#00ff00"), () => { motion.movesteps(1); });',
        '});'].join('\n'), {idFactory});
    assert.deepEqual(result.diagnostics, []);
    const touching = byOpcode(result.blocks, 'sensing_coloristouchingcolor');
    assert.equal(touching.length, 2);
    for (const block of touching) {
        const shadow = result.blocks[block.inputs.COLOR.shadow];
        assert.equal(shadow.opcode, 'colour_picker');
        assert.match(String(shadow.fields.COLOUR.value), /^#[0-9a-f]{6}$/i);
    }
}

// ---- P5：定义页删掉重建，别页的旧调用不能丢参数 ----
{
    const callerSource = 'when.flagclicked(() => { call["move %n"](5); });';
    const defineSource = '@warp\ndefine("move %n[dx]", dx => { motion.movesteps(dx); });';
    const define1 = compileDsl(defineSource, {idFactory});
    assert.deepEqual(define1.diagnostics, []);
    const caller = compileDsl(callerSource, {idFactory, procedureBlocks: define1.blocks});
    assert.deepEqual(caller.diagnostics, []);
    const oldIds = JSON.parse(byOpcode(caller.blocks, 'procedures_call')[0].mutation.argumentids);
    // 重建定义页：基线里只剩调用页的积木
    const define2 = compileDsl(defineSource, {idFactory, procedureBlocks: caller.blocks});
    assert.deepEqual(define2.diagnostics, []);
    const newIds = JSON.parse(byOpcode(define2.blocks, 'procedures_prototype')[0].mutation.argumentids);
    assert.deepEqual(newIds, oldIds, 'rebuilt definition adopts the ids existing calls already use');
    assert.deepEqual(define2.warnings.filter(item => item.code === 'W_STALE_CALL_IDS'), []);
    // 调用之间 id 已经分叉：给警告，不改别页
    const diverged = JSON.parse(JSON.stringify(caller.blocks));
    const call = byOpcode(diverged, 'procedures_call')[0];
    call.mutation.argumentids = JSON.stringify(['legacy']);
    const forked = compileDsl('@warp\ndefine("move %n[dx]", dx => { motion.movesteps(dx); });',
        {idFactory, procedureBlocks: diverged});
    assert.equal(forked.warnings.filter(item => item.code === 'W_STALE_CALL_IDS').length, 0,
        'single existing call defines the ids, so it is adopted');
    const two = {...diverged, ...JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(caller.blocks)
        .map(([key, value]) => [`${key}_b`, {...value, id: `${key}_b`, parent: null, next: null, inputs: {}}]))))};
    two[`${call.id}_b`].mutation = {...two[`${call.id}_b`].mutation, argumentids: JSON.stringify(['other'])};
    const mixed = compileDsl(defineSource, {idFactory, procedureBlocks: {...two, [`${call.id}_c`]: {...two[`${call.id}_b`],
        id: `${call.id}_c`}}});
    assert.equal(mixed.warnings.filter(item => item.code === 'W_STALE_CALL_IDS').length, 1);
}

// ---- F4：声明已存在的变量带初始值 → note ----
{
    const first = compileDsl('const k = sprite.variable("k", 5);\nwhen.flagclicked(() => { data.set(k, 1); });', {idFactory});
    assert.deepEqual(first.notes, []);
    const second = compileDsl('const k = sprite.variable("k", 9);\nwhen.flagclicked(() => { data.set(k, 1); });',
        {idFactory, baseBlocks: first.blocks, variables: bindingsOf(first)});
    assert.deepEqual(second.diagnostics, []);
    assert.equal(second.notes.length, 1);
    assert.match(second.notes[0], /k already exists; the initial value is ignored/);
}

// ---- F6：procedures.return 接 true / false ----
{
    const result = compileDsl([
        '@warp\ndefine("ok", () => { procedures.return(true); });',
        '@warp\ndefine("no", () => { procedures.return(false); });'].join('\n'), {idFactory});
    // 返回类型默认 none 时不报错也不会编错；只验证字面量被接受
    assert.deepEqual(result.diagnostics.filter(item => item.code === 'E_SLOT_TYPE'), []);
    const returns = byOpcode(result.blocks, 'procedures_return');
    assert.equal(returns.length, 2);
    const equals = returns.map(block => result.blocks[block.inputs.RETURN.block]);
    assert.deepEqual(equals.map(block => block.opcode), ['operator_equals', 'operator_equals']);
    assert.deepEqual(equals.map(block => literalOf(result.blocks, block, 'OPERAND2')).map(String), ['1', '0']);
}

// ---- 警告级诊断 ----
const codes = result => result.warnings.map(item => item.code);
// 用真实积木表构造 reporter：先编译定义，再把原型改成有返回值
{
    const make = (warp, body) => {
        const result = compileDsl(`${warp ? '@warp\n' : ''}define("slow", () => { ${body} });`, {idFactory});
        assert.deepEqual(result.diagnostics, []);
        const prototype = byOpcode(result.blocks, 'procedures_prototype')[0];
        prototype.mutation = {...prototype.mutation, returntype: 'string', isreporter: 'true'};
        return result.blocks;
    };
    const caller = 'const v = sprite.variable("v", 0);\nwhen.flagclicked(() => { data.set(v, call["slow"]()); });';
    const loopy = compileDsl(caller, {idFactory, procedureBlocks: make(false, 'control.wait(1); procedures.return(1);')});
    assert.deepEqual(loopy.diagnostics, []);
    assert.ok(codes(loopy).includes('W_REPORTER_LOOP_NOT_WARP'), JSON.stringify(loopy.warnings));
    assert.equal(loopy.warnings[0].severity, 'warning');
    assert.ok(loopy.blocks, 'warnings never block compilation');
    const fine = compileDsl(caller, {idFactory, procedureBlocks: make(true, 'control.wait(1); procedures.return(1);')});
    assert.ok(!codes(fine).includes('W_REPORTER_LOOP_NOT_WARP'));
    const noLoop = compileDsl(caller, {idFactory, procedureBlocks: make(false, 'procedures.return(1);')});
    assert.ok(!codes(noLoop).includes('W_REPORTER_LOOP_NOT_WARP'));
}
{
    // D1：forever 里每帧调用的非 warp 过程，自己含循环
    const define = body => compileDsl(`define("tick", () => { ${body} });`, {idFactory}).blocks;
    const caller = 'when.flagclicked(() => { control.forever(() => { call["tick"](); }); });';
    const bad = compileDsl(caller, {idFactory, procedureBlocks: define('control.repeat(10, () => { motion.movesteps(1); });')});
    assert.deepEqual(bad.diagnostics, []);
    assert.ok(codes(bad).includes('W_FRAME_LOOP_NOT_WARP'), JSON.stringify(bad.warnings));
    const ok = compileDsl(caller, {idFactory, procedureBlocks: define('motion.movesteps(1);')});
    assert.ok(!codes(ok).includes('W_FRAME_LOOP_NOT_WARP'));
    const outside = compileDsl('when.flagclicked(() => { call["tick"](); });',
        {idFactory, procedureBlocks: define('control.repeat(10, () => { motion.movesteps(1); });')});
    assert.ok(!codes(outside).includes('W_FRAME_LOOP_NOT_WARP'));
}
{
    // P6：looks.costume 菜单当值用
    const bad = compileDsl('when.flagclicked(() => { looks.say(operator.equals(looks.costume("a"), "a")); });', {idFactory});
    assert.deepEqual(bad.diagnostics, []);
    assert.ok(codes(bad).includes('W_MENU_AS_VALUE'), JSON.stringify(bad.warnings));
    const ok = compileDsl('when.flagclicked(() => { looks.switchcostumeto("a"); looks.switchcostumeto(looks.costume("a")); });', {idFactory});
    assert.deepEqual(ok.warnings, []);
}
// ---- P5 补强：沿用 id 给 note；个数不符不沿用；零参数不误报；跨角色的全局过程调用 ----
{
    const callerSource = 'when.flagclicked(() => { call["move %n"](5); });';
    const defineSource = '@warp\ndefine("move %n[dx]", dx => { motion.movesteps(dx); });';
    const define1 = compileDsl(defineSource, {idFactory});
    const caller = compileDsl(callerSource, {idFactory, procedureBlocks: define1.blocks});
    const rebuilt = compileDsl(defineSource, {idFactory, procedureBlocks: caller.blocks});
    assert.ok(rebuilt.notes.some(note => /1 call\(s\) of move %n elsewhere keep their argument ids/.test(note)), JSON.stringify(rebuilt.notes));
    // ids 个数和形参个数对不上：不沿用，给 W_STALE_CALL_IDS
    const wrong = JSON.parse(JSON.stringify(caller.blocks));
    byOpcode(wrong, 'procedures_call')[0].mutation.argumentids = JSON.stringify(['a', 'b']);
    const refused = compileDsl(defineSource, {idFactory, procedureBlocks: wrong});
    const refusedIds = JSON.parse(byOpcode(refused.blocks, 'procedures_prototype')[0].mutation.argumentids);
    assert.ok(!refusedIds.includes('a') && !refusedIds.includes('b'), 'length-mismatched ids are not adopted');
    assert.ok(codes(refused).includes('W_STALE_CALL_IDS'), JSON.stringify(refused.warnings));
    assert.ok(!refused.notes.some(note => /keep their argument ids/.test(note)));
    // 零参数过程：旧调用没有 argumentids 属性也不算过期
    const zeroDefine = compileDsl('define("ping", () => { motion.movesteps(1); });', {idFactory});
    const zeroCaller = compileDsl('when.flagclicked(() => { call["ping"](); });', {idFactory, procedureBlocks: zeroDefine.blocks});
    const bare = JSON.parse(JSON.stringify(zeroCaller.blocks));
    delete byOpcode(bare, 'procedures_call')[0].mutation.argumentids;
    const zeroAgain = compileDsl('define("ping", () => { motion.movesteps(1); });', {idFactory, procedureBlocks: bare});
    assert.ok(!codes(zeroAgain).includes('W_STALE_CALL_IDS'), JSON.stringify(zeroAgain.warnings));
    // 跨角色：全局过程在 A 重建，B 里的调用也参与沿用
    const globalSource = '@global @warp\ndefine("move %n[dx]", dx => { motion.movesteps(dx); });';
    const globalDefine = compileDsl(globalSource, {idFactory});
    const callerInB = compileDsl(callerSource, {idFactory, procedureBlocks: globalDefine.blocks});
    const roleA = {blocks: {_blocks: {}}};
    const roleB = {blocks: {_blocks: callerInB.blocks}};
    const roleC = {blocks: {_blocks: globalDefine.blocks}};
    const context = procedureContext(roleA, [roleA, roleB, roleC]);
    const rebuiltInA = compileDsl(globalSource, {idFactory, procedureBlocks: procedureContext(roleA, [roleA, roleB])});
    assert.equal(rebuiltInA.diagnostics.length, 0);
    const callIdsInB = JSON.parse(byOpcode(callerInB.blocks, 'procedures_call')[0].mutation.argumentids);
    assert.deepEqual(JSON.parse(byOpcode(rebuiltInA.blocks, 'procedures_prototype')[0].mutation.argumentids), callIdsInB,
        'definition rebuilt in role A adopts the ids calls in role B use');
    assert.ok(Object.values(context).some(block => block.opcode === 'procedures_call'), 'calls in other roles are visible');
    // B 自己有同名局部过程：它的调用不算
    const localInB = {blocks: {_blocks: {...callerInB.blocks,
        ...compileDsl('define("move %n[dx]", dx => { motion.movesteps(dx); });', {idFactory}).blocks}}};
    assert.ok(!Object.values(procedureContext(roleA, [roleA, localInB, roleC])).some(block => block.opcode === 'procedures_call'));
}

// ---- 让出一帧的积木也算「会等待」（D1 / D2），依据 scratch-vm ----
{
    const defineWith = (warp, body, reporter = true) => {
        const result = compileDsl(`const go = broadcast("go");
${warp ? '@warp\n' : ''}define("slow", () => { ${body} });`, {idFactory});
        assert.deepEqual(result.diagnostics, [], body);
        const prototype = byOpcode(result.blocks, 'procedures_prototype')[0];
        if (reporter) prototype.mutation = {...prototype.mutation, returntype: 'string', isreporter: 'true'};
        return result.blocks;
    };
    const reporterCaller = 'const v = sprite.variable("v", 0);\nwhen.flagclicked(() => { data.set(v, call["slow"]()); });';
    const frameCaller = 'when.flagclicked(() => { control.forever(() => { call["slow"](); }); });';
    for (const body of ['motion.glidesecstoxy(1, 10, 10); procedures.return(1);', 'looks.sayforsecs("hi", 1); procedures.return(1);',
        'sound.playuntildone("pop"); procedures.return(1);', 'event.broadcastandwait(go); procedures.return(1);']) {
        const reporter = compileDsl(reporterCaller, {idFactory, procedureBlocks: defineWith(false, body)});
        assert.ok(codes(reporter).includes('W_REPORTER_LOOP_NOT_WARP'), body + JSON.stringify(reporter.warnings));
    }
    for (const body of ['motion.glidesecstoxy(1, 10, 10);', 'sensing.askandwait("name?");', 'looks.thinkforsecs("hm", 1);']) {
        const frame = compileDsl(frameCaller, {idFactory, procedureBlocks: defineWith(false, body, false)});
        assert.ok(codes(frame).includes('W_FRAME_LOOP_NOT_WARP'), body + JSON.stringify(frame.warnings));
    }
    const quiet = compileDsl(frameCaller, {idFactory, procedureBlocks: defineWith(false, 'looks.say("hi");', false)});
    assert.ok(!codes(quiet).includes('W_FRAME_LOOP_NOT_WARP'));
}

// ---- W_LITERAL_CHANGED 的判据（可注入的小函数） ----
{
    assert.equal(literalReadsBackDifferently(5, 5), false);
    assert.equal(literalReadsBackDifferently(5, '5'), false);
    assert.equal(literalReadsBackDifferently(0, ''), true, 'empty text is not 0');
    assert.equal(literalReadsBackDifferently(0, '  '), true);
    assert.equal(literalReadsBackDifferently(0, '0'), false);
    assert.equal(literalReadsBackDifferently(1.5, '1.50'), false);
    assert.equal(literalReadsBackDifferently(2, '3'), true);
    assert.equal(literalReadsBackDifferently('abc', 'abc'), false);
    assert.equal(literalReadsBackDifferently('abc', 'abd'), true);
    assert.equal(literalReadsBackDifferently(true, 'true'), false);
    assert.equal(literalReadsBackDifferently(Number.NaN, 'NaN'), false);
}

// ---- 回执：规范化是否一致不看 @at / @size ----
{
    const source = 'when.flagclicked(() => {\n    motion.movesteps(10);\n});';
    const compiled = compileDsl(source, {idFactory});
    const printed = printDsl(compiled.blocks, false, compiled.comments ?? {}, compiled.frames ?? {});
    assert.match(printed, /@at\(/, 'premise: auto layout adds @at to the printed text');
    assert.equal(compareNormalized(source, printed).equal, true, 'no @at in the input still counts as equal');
    assert.equal(compareNormalized('@at(3, 4) ' + source, printed).equal, true, 'inline @at is position, not wording');
    assert.equal(compareNormalized('@size(1, 2)\n' + source, printed).equal, true);
    const changed = compareNormalized(source.replace('10', '12'), printed);
    assert.equal(changed.equal, false);
    assert.equal(changed.firstDifference.line, 2, 'points at the line that really differs');
    assert.match(changed.firstDifference.input, /12/);
    assert.match(changed.firstDifference.normalized, /10/);
}

// ---- @async：异步运行写进原型和调用的 mutation，读回来还是 @async；返回值积木不许 ----
{
    const source = '@async\ndefine("spawn %n[n]", n => { motion.movesteps(n); });\nwhen.flagclicked(() => { call["spawn %n"](3); });';
    const result = compileDsl(source, {idFactory});
    assert.deepEqual(result.diagnostics, []);
    assert.equal(byOpcode(result.blocks, 'procedures_prototype')[0].mutation.async, 'true');
    assert.equal(byOpcode(result.blocks, 'procedures_call')[0].mutation.async, 'true', 'call copies async from the prototype');
    assert.match(printDsl(result.blocks), /@async\s*\ndefine/);
    // 去掉 @async 再编：属性跟着没了
    const plain = compileDsl('define("spawn %n[n]", n => { motion.movesteps(n); });', {idFactory, procedureBlocks: result.blocks});
    assert.equal(byOpcode(plain.blocks, 'procedures_prototype')[0].mutation.async, undefined);
    const reporter = compileDsl('@async @reporter\ndefine("r", () => { procedures.return(1); });', {idFactory});
    assert.ok(reporter.diagnostics.some(item => item.code === 'E_PROC'), '@async on a reporter is rejected');
    const cShape = compileDsl('@async\ndefine("each %c[body]", body => { body(); });', {idFactory});
    assert.ok(cShape.diagnostics.some(item => item.code === 'E_PROC'), '@async on a C-shaped block is rejected');
}

// ---- @lazy(形参)：每次读取时重新计算（#342），写进原型和调用的 argumentoptions，读回来还是 @lazy ----
{
    const source = '@lazy(cond)\ndefine("while %b[cond] %c[body]", (cond, body) => { repeatUntil(!cond, () => { body(); }); });\n' +
        'when.flagclicked(() => { call["while %b %c"](sensing.mousedown(), () => { motion.movesteps(1); }); });';
    const result = compileDsl(source, {idFactory});
    assert.deepEqual(result.diagnostics, []);
    const proto = byOpcode(result.blocks, 'procedures_prototype')[0];
    assert.deepEqual(JSON.parse(proto.mutation.argumentoptions), [{type: 'lazy'}, null]);
    assert.deepEqual(JSON.parse(byOpcode(result.blocks, 'procedures_call')[0].mutation.argumentoptions), [{type: 'lazy'}, null],
        'call copies argumentoptions from the prototype');
    const printed = printDsl(result.blocks);
    assert.match(printed, /@lazy\(cond\)\s*\ndefine/);
    const again = compileDsl(printed, {idFactory, baseBlocks: result.blocks});
    assert.deepEqual(again.diagnostics, []);
    assert.deepEqual(again.blocks, result.blocks, '@lazy round-trips through code mode');
    // 去掉 @lazy 再编：那一项回到 null，原来没有的 argumentoptions 不会凭空多出来
    const plain = compileDsl('define("while %b[cond] %c[body]", (cond, body) => { body(); });', {idFactory, procedureBlocks: result.blocks});
    assert.deepEqual(plain.diagnostics, []);
    const plainOptions = byOpcode(plain.blocks, 'procedures_prototype')[0].mutation.argumentoptions;
    assert.ok(plainOptions === undefined || JSON.parse(plainOptions).every(item => item === null), 'removing @lazy drops it');
    assert.equal(byOpcode(compileDsl('define("f %s[x]", x => {});', {idFactory}).blocks, 'procedures_prototype')[0]
        .mutation.argumentoptions, undefined, 'no @lazy, no argumentoptions');
    // 文本参数、中文形参、两个一起
    const text = compileDsl('@lazy(值, b)\ndefine("show %s[值] %s[b]", (值, b) => { looks.say(值); });', {idFactory});
    assert.deepEqual(text.diagnostics, []);
    assert.deepEqual(JSON.parse(byOpcode(text.blocks, 'procedures_prototype')[0].mutation.argumentoptions), [{type: 'lazy'}, {type: 'lazy'}]);
    assert.match(printDsl(text.blocks), /@lazy\(值, b\)/);
    // 写错：不认识的形参、积木堆、不在 define 上
    for (const bad of ['@lazy(nope)\ndefine("f %s[x]", x => {});', '@lazy(body)\ndefine("each %c[body]", body => { body(); });',
        '@lazy(x)\nlooks.say("x");']) {
        assert.ok(compileDsl(bad, {idFactory}).diagnostics.some(item => item.code === 'E_PROC'), bad);
    }
}

// ---- @global：去掉就改回本角色；只有模块能新加（QQ 反馈：AI 给普通角色加了 @global 之后删不掉）----
{
    const protoOf = result => byOpcode(result.blocks, 'procedures_prototype')[0];
    const globalSource = '@global\ndefine("ping %s[x]", x => { looks.say(x); });';
    const plainSource = 'define("ping %s[x]", x => { looks.say(x); });';
    const made = compileDsl(globalSource, {idFactory});
    assert.deepEqual(made.diagnostics, []);
    assert.equal(protoOf(made).mutation.isglobal, 'true');
    // 去掉 @global 再编：变回 'false'，读回来没有 @global
    const removed = compileDsl(plainSource, {idFactory, baseBlocks: made.blocks});
    assert.deepEqual(removed.diagnostics, []);
    assert.equal(protoOf(removed).mutation.isglobal, 'false', 'removing @global makes the block local again');
    assert.doesNotMatch(printDsl(removed.blocks), /@global/);
    // 别的角色有同名全局积木，这里写一块不带 @global 的：是本角色自己的普通积木，不带 isglobal
    const rebuilt = compileDsl(plainSource, {idFactory, procedureBlocks: made.blocks});
    assert.notEqual(protoOf(rebuilt).mutation.isglobal, 'true');
    // 从来不是全局的：不凭空写 isglobal
    const plain = compileDsl(plainSource, {idFactory});
    assert.equal(protoOf(plain).mutation.isglobal, undefined, 'no @global, no isglobal');
    assert.equal(protoOf(compileDsl(plainSource, {idFactory, baseBlocks: plain.blocks})).mutation.isglobal, undefined);
    // 不是模块：新加 @global 报错；已经是全局的照常能编、能去掉
    assert.ok(compileDsl(globalSource, {idFactory, globalAllowed: false}).diagnostics.some(item => item.code === 'E_PROC' &&
        /module/.test(item.message)), 'non-module cannot add @global');
    assert.ok(compileDsl(globalSource, {idFactory, globalAllowed: false, baseBlocks: plain.blocks}).diagnostics
        .some(item => item.code === 'E_PROC'), 'non-module cannot turn a local block global');
    assert.deepEqual(compileDsl(globalSource, {idFactory, globalAllowed: false, baseBlocks: made.blocks}).diagnostics, [],
        'an existing global block stays editable');
    assert.deepEqual(compileDsl(plainSource, {idFactory, globalAllowed: false, baseBlocks: made.blocks}).diagnostics, []);
    assert.deepEqual(compileDsl(globalSource, {idFactory, globalAllowed: true}).diagnostics, []);
    // 别的角色还在调：去掉 @global 给警告
    const caller = compileDsl('when.flagclicked(() => { call["ping %s"]("hi"); });', {idFactory, procedureBlocks: made.blocks});
    const withCaller = compileDsl(plainSource, {idFactory, baseBlocks: made.blocks,
        procedureBlocks: {...made.blocks, ...caller.blocks}});
    assert.ok((withCaller.warnings ?? []).some(item => item.code === 'W_GLOBAL_REMOVED'), JSON.stringify(withCaller.warnings));
}

// ---- @menu / @colour：自制积木的下拉菜单、颜色参数，读得出、写得进、去掉就改回普通输入框 ----
{
    const protoOf = result => byOpcode(result.blocks, 'procedures_prototype')[0];
    const source = '@menu(dir, ["左", "右", "带\\"引号"])\n@colour(c)\ndefine("go %s[dir] %n[n] %s[c]", (dir, n, c) => { looks.say(dir); });\n' +
        'when.flagclicked(() => { call["go %s %n %s"]("右", 3, "#00ff00"); });';
    const result = compileDsl(source, {idFactory});
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(JSON.parse(protoOf(result).mutation.argumentoptions), [['左', '右', '带"引号'], null, {type: 'colour'}]);
    const callBlock = byOpcode(result.blocks, 'procedures_call')[0];
    assert.deepEqual(JSON.parse(callBlock.mutation.argumentoptions), JSON.parse(protoOf(result).mutation.argumentoptions),
        'call copies the options');
    const ids = JSON.parse(callBlock.mutation.argumentids);
    assert.equal(result.blocks[callBlock.inputs[ids[0]].shadow].opcode, 'procedures_dropdown_arg', 'dropdown argument on the call');
    assert.equal(result.blocks[callBlock.inputs[ids[2]].shadow].opcode, 'colour_picker', 'colour argument on the call');
    const printed = printDsl(result.blocks);
    assert.match(printed, /@menu\(dir, \["左", "右", "带\\"引号"\]\)/);
    assert.match(printed, /@colour\(c\)/);
    const again = compileDsl(printed, {idFactory, baseBlocks: result.blocks});
    assert.deepEqual(again.diagnostics, []);
    assert.deepEqual(again.blocks, result.blocks, '@menu / @colour round-trip through code mode');
    // 去掉：改回普通输入框；一个都没有了就不留 argumentoptions
    const plain = compileDsl('define("go %s[dir] %n[n] %s[c]", (dir, n, c) => {});', {idFactory, baseBlocks: result.blocks});
    assert.deepEqual(plain.diagnostics, []);
    const left = protoOf(plain).mutation.argumentoptions;
    assert.ok(left === undefined || JSON.parse(left).every(item => item === null), left);
    // 和 @lazy 一起：不同参数可以，同一个不行
    const mixed = compileDsl('@lazy(n)\n@menu(dir, ["a"])\ndefine("go %s[dir] %n[n]", (dir, n) => {});', {idFactory});
    assert.deepEqual(mixed.diagnostics, []);
    assert.deepEqual(JSON.parse(protoOf(mixed).mutation.argumentoptions), [['a'], {type: 'lazy'}]);
    // 编辑器做的下拉（作品里本来就有）：读出来就是 @menu
    const editorMade = JSON.parse(JSON.stringify(plain.blocks));
    protoOf({blocks: editorMade}).mutation.argumentoptions = JSON.stringify([['x', 'y'], null, null]);
    assert.match(printDsl(editorMade), /@menu\(dir, \["x", "y"\]\)/);
    // 写错
    for (const bad of ['@menu(nope, ["a"])\ndefine("f %s[x]", x => {});', '@menu(x, ["a"])\ndefine("f %b[x]", x => {});',
        '@menu(x, [""])\ndefine("f %s[x]", x => {});', '@menu(x, ["a"])\n@colour(x)\ndefine("f %s[x]", x => {});',
        '@lazy(x)\n@menu(x, ["a"])\ndefine("f %s[x]", x => {});', '@menu(x, ["a"])\nlooks.say("x");']) {
        assert.ok(compileDsl(bad, {idFactory}).diagnostics.some(item => item.code === 'E_PROC'), bad);
    }
    // 单引号不认：不是装饰器，整句报错而不是悄悄丢掉
    assert.ok(compileDsl("@menu(x, ['a'])\ndefine(\"f %s[x]\", x => {});", {idFactory}).diagnostics.length > 0);
}

console.log('compile-fixes ok');
