import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl, parseDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const source = `const 分数 = stage.variable("分数", 0);
const 背包 = sprite.list("背包", ["钥匙"]);
const 游戏结束 = broadcast("游戏结束");
@at(40, 40)
when.flagclicked(() => {
    data.set(分数, 0);
    call["归位 %n %n"](0, -120);
    looks.say(operator.join("得分：", 分数));
    event.broadcast(游戏结束);
});
@at(40, 520) @warp
define("归位 %n %n", (x, y) => { motion.gotoxy(x, y); });
@at(40, 760)
when.keypressed("space", () => { motion.movesteps(10); });`;
assert.deepEqual(parseDsl(source).diagnostics, []);
assert.equal(parseDsl('looks.say("literal @at(1, 2)"); // @warp').scripts[0][0].positions[0],
    'literal @at(1, 2)');
const result = compileDsl(source);
assert.deepEqual(result.diagnostics, []);
assert.equal(result.createdVariables.length, 2);
assert.equal(Object.keys(result.createdBroadcasts).length, 1);
const roots = Object.values(result.blocks).filter(block => block.topLevel);
assert.deepEqual(roots.map(root => [root.x, root.y]), [[40, 40], [40, 520], [40, 760]]);
const context = {stage: [{id: result.createdVariables[0].id, name: '分数', type: '', value: 0},
    {id: result.createdBroadcasts['游戏结束'], name: '游戏结束', type: 'broadcast_msg', value: '游戏结束'}],
sprite: [{id: result.createdVariables[1].id, name: '背包', type: 'list', value: ['钥匙']}]};
const printed = printDsl(result.blocks, false, {}, {}, undefined, context);
assert.doesNotMatch(printed, /\$field_|\$xy|@gandi3-state|procedures\.call/);
assert.match(printed, /@at\(40, 520\) @warp/);
const again = compileDsl(printed, {variables: {stage: {分数: result.createdVariables[0].id},
    self: {背包: {id: result.createdVariables[1].id, type: 'list'}}},
broadcasts: {'游戏结束': result.createdBroadcasts['游戏结束']}});
assert.deepEqual(again.diagnostics, []);
assert.equal(printDsl(again.blocks, false, {}, {}, undefined, context), printed);
const typed = compileDsl('motion.movesteps(text("10"));\nlooks.say(operator.join("a", "b"));');
const ternarySource = '@at(0, 0)\noperator.ternary({ THEN: "苹果", ELSE: "香蕉", THEN2: "" });';
const ternaryResult = compileDsl(ternarySource);
assert.deepEqual(ternaryResult.diagnostics, []);
const ternaryBlock = Object.values(ternaryResult.blocks).find(block => block.opcode === 'operator_ternary');
assert.equal(ternaryBlock.mutation.items, '2');
assert.equal(ternaryBlock.mutation.prefix, 'CONDITION,THEN');
assert.equal(ternaryResult.blocks[ternaryBlock.inputs.THEN2.block].fields.TEXT.value, '');
const ternaryPrinted = printDsl(ternaryResult.blocks);
assert.match(ternaryPrinted, /THEN2: ""/);
assert.deepEqual(compileDsl(ternaryPrinted).diagnostics, []);
assert.equal(printDsl(compileDsl(ternaryPrinted).blocks), ternaryPrinted);
const emptyExtra = compileDsl('operator.ternary({ THEN: "苹果", ELSE: "香蕉", THEN2: null });');
assert.deepEqual(emptyExtra.diagnostics, []);
const emptyPrinted = printDsl(emptyExtra.blocks);
assert.match(emptyPrinted, /THEN2: null/);
assert.equal(compileDsl(emptyPrinted).blocks &&
    Object.values(compileDsl(emptyPrinted).blocks).find(block => block.opcode === 'operator_ternary').mutation.items, '2');
const reduced = compileDsl('operator.ternary({ THEN: "苹果", ELSE: "香蕉" });',
    {baseBlocks: ternaryResult.blocks});
assert.deepEqual(reduced.diagnostics, []);
const reducedBlock = Object.values(reduced.blocks).find(block => block.opcode === 'operator_ternary');
assert.equal(reducedBlock.mutation, undefined);
assert.equal(reducedBlock.inputs.THEN2, undefined);
assert.equal(compileDsl('operator.ternary({ THEN65: "too many" });').diagnostics[0].code, 'E_VARIADIC_LIMIT');
const variadicResult = compileDsl('operator.join({ STRING1: "a", STRING2: "b", STRING3: "c" });');
assert.deepEqual(variadicResult.diagnostics, []);
assert.equal(Object.values(variadicResult.blocks).find(block => block.opcode === 'operator_join').mutation.items, '3');
assert.deepEqual(compileDsl(printDsl(variadicResult.blocks)).diagnostics, []);
assert.deepEqual(compileDsl('operator.join("a", "b", "c");').diagnostics, []);
const arithmetic = compileDsl('operator.arithmetic(1, "+", 2, "*", 3);');
assert.deepEqual(arithmetic.diagnostics, []);
const arithmeticBlock = Object.values(arithmetic.blocks).find(block => block.opcode === 'operator_arithmetic');
assert.equal(arithmeticBlock.mutation.items, '3');
assert.equal(arithmeticBlock.fields.OP2.value, '*');
assert.deepEqual(compileDsl(printDsl(arithmetic.blocks)).diagnostics, []);
const dynamicIf = compileDsl('control.if(operator.not(_), () => {}, operator.not(_), () => { looks.say("yes"); }, () => {});');
assert.deepEqual(dynamicIf.diagnostics, []);
assert.equal(Object.values(dynamicIf.blocks).find(block => block.opcode === 'control_if').mutation.elif, '1');
const branchDefinition = compileDsl(`@at(0, 0) @warp @global
define("积木名称 %s %b %c", (输入, 条件, 身体) => {
    control.if(条件, () => {
        control.repeat(输入, () => { 身体(); });
    });
});`);
assert.deepEqual(branchDefinition.diagnostics, []);
const overloaded = `@warp @global define("一步执行 %c", (身体) => { 身体(); });
@warp @global @reporter define("一步执行 %s", (输入) => { procedures.return(输入); });
@at(0, 300) control.wait(call["一步执行 %s"]("2"));`;
const overloadedResult = compileDsl(overloaded);
assert.deepEqual(overloadedResult.diagnostics, []);
const overloadedPrint = printDsl(overloadedResult.blocks);
assert.match(overloadedPrint, /call\["一步执行 %s"\]\("2"\)/);
assert.deepEqual(compileDsl(overloadedPrint).diagnostics, []);
const numericProcedure = compileDsl('define("数字 %n", (输入) => {}); call["数字 %n"]("20");');
assert.deepEqual(numericProcedure.diagnostics, []);
assert.match(printDsl(numericProcedure.blocks), /call\["数字 %n"\]\(20\)/);
const stringProcedure = compileDsl('define("文本 %s", (输入) => {}); call["文本 %s"](20);');
assert.deepEqual(stringProcedure.diagnostics, []);
assert.match(printDsl(stringProcedure.blocks), /call\["文本 %s"\]\("20"\)/);
assert.equal(compileDsl(overloaded.replace('call["一步执行 %s"]', 'call.一步执行'))
    .diagnostics[0].code, 'E_PROC');
assert.equal(parseDsl('call.归位(1, 2);').diagnostics[0].code, 'E_PROC');
assert.equal(parseDsl('call[模板](1);').diagnostics[0].code, 'E_PROC');
assert.equal(compileDsl('define("唯一 %n", (输入) => {}); call["唯一"](10);')
    .diagnostics[0].code, 'E_PROC', 'A unique procedure still requires its exact template');
assert.deepEqual(compileDsl('define("移动 %n 步到 %s", (步数, 位置) => {});\n' +
    'call["移动 %n 步到 %s"](10, "这里");').diagnostics, []);
assert.equal(compileDsl('define("移动 %n 步到 %s", (步数, 位置) => {});\n' +
    'call.移动(10, "这里");').diagnostics[0].code, 'E_PROC');
const branchPrototype = Object.values(branchDefinition.blocks).find(block => block.opcode === 'procedures_prototype');
assert.deepEqual(JSON.parse(branchPrototype.mutation.argumentnames), ['输入', '条件', '身体']);
assert.equal(JSON.parse(branchPrototype.mutation.argumentids).length, 3);
assert.equal(branchPrototype.mutation.isglobal, 'true');
const branchDefinitionPrinted = printDsl(branchDefinition.blocks);
assert.match(branchDefinitionPrinted, /@at\(0, 0\) @warp @global/);
assert.match(branchDefinitionPrinted, /repeat\(输入, \(\) => \{\s*身体\(\)/);
assert.doesNotMatch(branchDefinitionPrinted, /shadowed|procedures\.run_branch/);
assert.deepEqual(compileDsl(branchDefinitionPrinted).diagnostics, []);
assert.equal(compileDsl('@global looks.say("no");').diagnostics[0].code, 'E_PROC');
const branchCall = compileDsl(`define("积木名称 %s %b %c", (输入, 条件, 身体) => {
    身体();
});
@at(60, 100) when.flagclicked(() => {
    call["积木名称 %s %b %c"]("hello", operator.not(_), () => { looks.say("inside"); });
});`);
assert.deepEqual(branchCall.diagnostics, []);
const invocation = Object.values(branchCall.blocks).find(block => block.opcode === 'procedures_call');
const invocationId = JSON.parse(Object.values(branchCall.blocks)
    .find(block => block.opcode === 'procedures_prototype').mutation.argumentids)[2];
assert.ok(invocation.inputs[`SUBSTACK${invocationId}`].block);
const branchPrinted = printDsl(branchCall.blocks);
assert.match(branchPrinted, /%c/);
assert.match(branchPrinted, /\(\) => \{\s*looks\.say\("inside"\)/);
assert.deepEqual(compileDsl(branchPrinted).diagnostics, []);
const reporterSource = `@at(0, 0) @reporter
define("积木名称", () => {
    procedures.return(operator.random(1, 10));
});
@at(0, 120) looks.say(call["积木名称"]());`;
const reporter = compileDsl(reporterSource);
assert.deepEqual(reporter.diagnostics, []);
const reporterPrototype = Object.values(reporter.blocks).find(block => block.opcode === 'procedures_prototype');
// 编辑器里的积木库就是这么存的（字符串）\nassert.equal(reporterPrototype.mutation.isreporter, 'true');
assert.equal(reporterPrototype.mutation.returntype, 'string');
assert.equal(Object.values(reporter.blocks).filter(block => block.opcode === 'procedures_call_with_return').length, 1);
const reporterPrinted = printDsl(reporter.blocks);
assert.match(reporterPrinted, /@reporter\s+define\("积木名称", \(\) => \{/);
const reporterRoundTrip = compileDsl(reporterPrinted);
assert.deepEqual(reporterRoundTrip.diagnostics, []);
assert.equal(Object.values(reporterRoundTrip.blocks).find(block => block.opcode === 'procedures_prototype')
    .mutation.returntype, 'string');
assert.equal(Object.values(reporterRoundTrip.blocks).filter(block => block.opcode === 'procedures_call_with_return').length, 1);
const booleanReporter = compileDsl('@boolean define("条件", () => {' +
    ' procedures.return(operator.equals(1, 1)); });\ncontrol.if(call["条件"](), () => { looks.say("yes"); });');
assert.deepEqual(booleanReporter.diagnostics, []);
assert.equal(Object.values(booleanReporter.blocks).find(block => block.opcode === 'procedures_prototype')
    .mutation.returntype, 'boolean');
assert.match(printDsl(booleanReporter.blocks), /@boolean/);
assert.deepEqual(compileDsl(printDsl(booleanReporter.blocks)).diagnostics, []);
assert.equal(parseDsl('@type("reporter") define("bad", () => {});').diagnostics[0].code, 'E_PARSE');
assert.equal(parseDsl('call("old", 1);').diagnostics[0].code, 'E_PROC');
assert.equal(parseDsl('procedures.run_branch("body");').diagnostics[0].code, 'E_PROC');
const unmarked = compileDsl('define("普通积木", () => { procedures.return(1); });');
assert.deepEqual(unmarked.diagnostics, []);
assert.equal(Object.values(unmarked.blocks).find(block => block.opcode === 'procedures_prototype')
    .mutation.isreporter, undefined, 'Only @reporter or an existing prototype determines reporter shape');
assert.equal(parseDsl('define("bad", () => {}, {returntype: "string"});').diagnostics[0].code, 'E_PROC');
assert.equal(compileDsl('@reporter looks.say("no");').diagnostics[0].code, 'E_PROC');
assert.deepEqual(typed.diagnostics, []);
assert.match(printDsl(typed.blocks), /text\("10"\)/);
assert.match(printDsl(typed.blocks), /looks\.say\(`a\$\{"b"\}`\)/);
assert.match(printDsl(typed.blocks, false, {}, {}, undefined, {}, {style: 'blocks'}), /looks\.say\(operator\.join\(/);
assert.equal(compileDsl('looks.say(shadowed(operator.join("a", "b"), ""));').diagnostics[0].code,
    'E_UNKNOWN_BLOCK');
const defaults = compileDsl('control.repeat(operator.random(1, 10), () => {});\n' +
    'looks.say(operator.join("a", "b"));\nmotion.goto(operator.join("a", "b"));');
assert.deepEqual(defaults.diagnostics, []);
const repeatInput = Object.values(defaults.blocks).find(block => block.opcode === 'control_repeat').inputs.TIMES;
assert.equal(defaults.blocks[repeatInput.shadow].opcode, 'math_whole_number');
assert.equal(defaults.blocks[repeatInput.shadow].fields.NUM.value, 0);
const sayInput = Object.values(defaults.blocks).find(block => block.opcode === 'looks_say').inputs.MESSAGE;
assert.equal(defaults.blocks[sayInput.shadow].opcode, 'text');
assert.equal(defaults.blocks[sayInput.shadow].fields.TEXT.value, '');
const gotoInput = Object.values(defaults.blocks).find(block => block.opcode === 'motion_goto').inputs.TO;
assert.equal(defaults.blocks[gotoInput.shadow].opcode, 'motion_goto_menu');
assert.equal(defaults.blocks[gotoInput.shadow].fields.TO.value, '_mouse_');
defaults.blocks[repeatInput.shadow].fields.NUM.value = '7';
assert.deepEqual(compileDsl(printDsl(defaults.blocks), {baseBlocks: defaults.blocks}).blocks, defaults.blocks,
    'Editing an existing reporter keeps its covered shadow');
const menuProcedure = compileDsl('define("choose %s", (option) => { looks.say(option); });');
assert.deepEqual(menuProcedure.diagnostics, []);
const menuPrototype = Object.values(menuProcedure.blocks).find(block => block.opcode === 'procedures_prototype');
menuPrototype.mutation.argumentoptions = JSON.stringify([['red', 'blue']]);
const menuCall = compileDsl('call["choose %s"](operator.join("r", "ed"));', {procedureBlocks: menuProcedure.blocks});
assert.deepEqual(menuCall.diagnostics, []);
const menuInvocation = Object.values(menuCall.blocks).find(block => block.opcode === 'procedures_call');
const menuInput = menuInvocation.inputs[JSON.parse(menuPrototype.mutation.argumentids)[0]];
assert.equal(menuCall.blocks[menuInput.shadow].opcode, 'procedures_dropdown_arg');
assert.equal(menuCall.blocks[menuInput.shadow].fields.VALUE.value, 'red');
// 颜色参数（#615）：argumentoptions 那一项是 {"type": "colour"}，调用上是调色板，往返不丢
{
    const defined = compileDsl('define("tint %s %s", (c, label) => { looks.say(c); });');
    assert.deepEqual(defined.diagnostics, []);
    const proto = Object.values(defined.blocks).find(block => block.opcode === 'procedures_prototype');
    proto.mutation.argumentoptions = JSON.stringify([{type: 'colour'}, null]);
    const ids = JSON.parse(proto.mutation.argumentids);
    const called = compileDsl('call["tint %s %s"]("#00ff00", "x");', {procedureBlocks: defined.blocks});
    assert.deepEqual(called.diagnostics, []);
    const caller = Object.values(called.blocks).find(block => block.opcode === 'procedures_call');
    const colourShadow = called.blocks[caller.inputs[ids[0]].shadow];
    assert.equal(colourShadow.opcode, 'colour_picker');
    assert.equal(colourShadow.fields.COLOUR.value, '#00ff00');
    assert.equal(called.blocks[caller.inputs[ids[1]].shadow].opcode, 'text');
    // 不是颜色码的字面量放不进调色板：报错并提示写 text(...)，不悄悄换成文字框
    assert.equal(compileDsl('call["tint %s %s"]("red", "x");', {procedureBlocks: defined.blocks}).diagnostics[0]?.code,
        'E_SLOT_TYPE');
    // 定义 + 调用一起打印再编译回去：一字不差，argumentoptions 那串原样留着
    const whole = {...defined.blocks, ...called.blocks};
    const printed = printDsl(whole);
    assert.match(printed, /call\["tint %s %s"\]\("#00ff00", "x"\)/);
    const back = compileDsl(printed, {baseBlocks: whole});
    assert.deepEqual(back.diagnostics, []);
    assert.deepEqual(back.blocks, whole, 'Colour argument round-trips through code mode');
    const backProto = Object.values(back.blocks).find(block => block.opcode === 'procedures_prototype');
    assert.deepEqual(JSON.parse(backProto.mutation.argumentoptions), [{type: 'colour'}, null]);
}
const precise = compileDsl('motion.movesteps(0.10);');
assert.deepEqual(precise.diagnostics, []);
assert.match(printDsl(precise.blocks), /motion\.movesteps\(0\.10\)/);
assert.equal(printDsl(compileDsl(printDsl(precise.blocks)).blocks), printDsl(precise.blocks));
// raw() 已移除：DSL 只写 schema 里有的积木；缺扩展时先装上、重新取 schema
assert.equal(compileDsl('raw("future_magic", {fields: {}, inputs: {}});').diagnostics[0].code, 'E_UNKNOWN_BLOCK');
assert.equal(compileDsl('future.magic();').diagnostics[0].code, 'E_UNKNOWN_BLOCK');
// 打印时遇到 schema 里没有的积木：报错并列出缺的积木和扩展，不打印成编不回去的文字
{
    const table = {
        hat: {id: 'hat', opcode: 'event_whenflagclicked', parent: null, next: 'x', topLevel: true, shadow: false,
            x: 0, y: 0, fields: {}, inputs: {}},
        x: {id: 'x', opcode: 'future_magic', parent: 'hat', next: null, topLevel: false, shadow: false, fields: {}, inputs: {}}
    };
    assert.throws(() => printDsl(table), error => error.name === 'DslPrintError' &&
        error.missing.length === 1 && error.missing[0].opcode === 'future_magic' && error.missing[0].extension === 'future');
}
const noteSource = '@note(20, 30, 240, 140) comment("Remember @at(1, 2)");';
const noteResult = compileDsl(noteSource);
assert.deepEqual(noteResult.diagnostics, []);
assert.equal(Object.values(noteResult.comments)[0].text, 'Remember @at(1, 2)');
assert.equal(printDsl(noteResult.blocks, false, noteResult.comments), noteSource + '\n');
const scoped = compileDsl('const globalScore = stage.variable("score", 0);\n' +
    'const localScore = sprite.variable("score", 1);\n' +
    'when.flagclicked(() => { data.set(globalScore, 2); data.set(localScore, 3); });');
assert.deepEqual(scoped.diagnostics, []);
const fieldIds = Object.values(scoped.blocks).filter(block => block.opcode === 'data_setvariableto')
    .map(block => block.fields.VARIABLE.id);
assert.notEqual(fieldIds[0], fieldIds[1], 'Stage and sprite variables with the same name retain scope');
assert.equal(compileDsl('event.broadcast("undeclared");').diagnostics[0].code, 'E_BROADCAST');
assert.equal(compileDsl('const 消息1 = broadcast("消息1"); event.broadcast("消息1");')
    .diagnostics[0].code, 'E_BROADCAST');
const broadcastMenu = compileDsl('const 消息1 = broadcast("消息1"); event.broadcast(消息1);');
assert.deepEqual(broadcastMenu.diagnostics, []);
assert.ok(Object.values(broadcastMenu.blocks).some(block =>
    block.fields.BROADCAST_OPTION?.variableType === 'broadcast_msg'));
assert.match(printDsl(broadcastMenu.blocks), /event\.broadcast\(消息1\)/);
assert.deepEqual(compileDsl('event.broadcast(operator.join("消息", "1"));').diagnostics, []);
for (const invalid of ['event.whenflagclicked({ $xy: { x: 1, y: 2 } });',
    'define({ proccode: "old %n[n]", warp: false }, () => {});',
    'motion.movesteps({ $field_STEPS: 1 });']) {
    assert.ok(compileDsl(invalid).diagnostics.length, `Legacy syntax accepted: ${invalid}`);
}
console.log('New DSL: declarations, procedure, decorators, round-trip and legacy rejection passed');
