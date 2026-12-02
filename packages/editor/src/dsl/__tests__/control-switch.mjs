import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

/*
 * 原版增强：匹配积木（control_switch，#601）写成 JS 的 switch；声音标签（#602）的积木式调用。
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

const wrap = body => `const x = sprite.variable("x", 0);\n@at(0, 0)\nwhen.flagclicked(() => {\n${body}\n});\n`;
const blocksOf = source => {
    const result = compileDsl(source);
    assert.deepEqual(result.diagnostics, [], source);
    return result.blocks;
};
const all = (blocks, opcode) => Object.values(blocks).filter(block => block.opcode === opcode);
const textOf = (blocks, input) => {
    const shadow = blocks[input.block];
    return shadow.fields.TEXT?.value ?? shadow.fields.NUM?.value;
};
const errorsOf = source => compileDsl(source).diagnostics.map(item => item.message);

// 三条 case + default：一块积木，items=3，口按 SUBSTACK / SUBSTACK3 / SUBSTACK4，default 在 SUBSTACK2
const source = wrap(`    switch (x) {
        case 1:
            looks.say("a");
            break;
        case "b":
            looks.say("b");
            break;
        case "c":
            break;
        default:
            looks.say("d");
    }`);
const blocks = blocksOf(source);
const [sw] = all(blocks, 'control_switch');
assert.equal(sw.mutation.items, '3');
assert.equal(sw.mutation.prefix, 'CASE,SUBSTACK+1');
assert.equal(textOf(blocks, sw.inputs.CASE), '1');
assert.equal(textOf(blocks, sw.inputs.CASE2), 'b');
assert.equal(textOf(blocks, sw.inputs.CASE3), 'c');
assert.equal(blocks[sw.inputs.SUBSTACK.block].opcode, 'looks_say');
assert.equal(blocks[sw.inputs.SUBSTACK3.block].opcode, 'looks_say');
assert.equal(sw.inputs.SUBSTACK4.block ?? null, null, '空的 case 是空口');
assert.equal(blocks[sw.inputs.SUBSTACK2.block].opcode, 'looks_say');
assert.equal(all(blocks, 'control_break').length, 0, 'case 末尾的 break 属于 switch，不变成「跳出循环」');

// 打印回来是同一段 switch，再编译再打印不变
const printed = printDsl(blocks);
assert.match(printed, /switch \(x\) \{\n {8}case 1:\n {12}looks\.say\("a"\);\n {12}break;/);
assert.match(printed, /default:\n {12}looks\.say\("d"\);\n {4}\}/);
assert.equal(printDsl(blocksOf(printed)), printed);

// 一条 case、没有 default：不写 mutation，打印不出 default
const single = blocksOf(wrap('    switch (x) { case 1: looks.say(1); }'));
const [one] = all(single, 'control_switch');
assert.equal(one.mutation, undefined);
assert.doesNotMatch(printDsl(single), /default/);

// case 体里的「跳出循环」：打印成 control.break()（裸 break 读回来是跳出 switch），外面的 while (true) 仍是会结束的循环
const loop = blocksOf(wrap('    while (true) {\n        switch (x) { case 1: control.break(); break; }\n    }'));
assert.equal(all(loop, 'control_while').length, 1);
assert.equal(all(loop, 'control_break').length, 1);
const loopPrinted = printDsl(loop);
assert.match(loopPrinted, /case 1:\n\s+control\.break\(\);\n\s+break;/);
assert.equal(printDsl(blocksOf(loopPrinted)), loopPrinted);
// 只有 case 末尾的 break：循环里没有跳出，是「重复执行」
assert.equal(all(blocksOf(wrap('    while (true) { switch (x) { case 1: looks.say(1); break; } }')), 'control_forever').length, 1);

// 花括号包着的 case
assert.equal(all(blocksOf(wrap('    switch (x) { case 1: { looks.say(1); break; } case 2: { looks.say(2); } }')), 'looks_say').length, 2);

// 积木式写法也认：值、每条的值和口、最后的 default
const call = blocksOf(wrap('    control.switch(x, 1, () => { looks.say("a"); }, "b", () => { looks.say("b"); }, () => { looks.say("d"); });'));
assert.equal(all(call, 'control_switch')[0].mutation.items, '2');
assert.match(printDsl(call), /switch \(x\) \{/);

// 写不成积木的 JS：说清楚
assert.match(errorsOf(wrap('    switch (x) { case 1: looks.say(1); case 2: break; }'))[0], /falling through/);
assert.match(errorsOf(wrap('    switch (x) { default: looks.say(0); case 2: break; }'))[0], /default must be the last/);
assert.match(errorsOf(wrap('    switch (x) { case 1: if (x > 1) { break; } looks.say(1); break; }'))[0], /break can only end a case/);
assert.match(errorsOf(wrap('    switch (x) { case 1: case 2: looks.say(1); break; }'))[0], /sharing one body/);
assert.match(errorsOf(wrap('    switch (x) { default: looks.say(1); }'))[0], /at least one case/);
// 内层循环里的 break 是那个循环的
assert.deepEqual(errorsOf(wrap('    switch (x) { case 1: while (true) { break; } break; }')), []);

// 声音标签：声音槽垫的是「声音 / 所有声音」下拉，标签槽是文字
const tags = blocksOf(wrap('    sound.settag("_all_", "add", "BGM");\n    sound.settagvolume("BGM", 50);\n' +
    '    sound.changetagvolume("BGM", -10);\n    looks.say(sound.tagvolume("BGM"));\n    sound.tagcontrol("BGM", "pause");'));
const settag = all(tags, 'sound_settag')[0];
assert.equal(tags[settag.inputs.SOUND_MENU.block].opcode, 'sound_soundsorall_menu');
assert.equal(settag.fields.ACTION.value, 'add');
assert.equal(textOf(tags, settag.inputs.TAG), 'BGM');
assert.equal(tags[all(tags, 'sound_settagvolume')[0].inputs.VOLUME.block].opcode, 'math_number');
assert.equal(all(tags, 'sound_tagcontrol')[0].fields.ACTION.value, 'pause');
const tagsPrinted = printDsl(tags);
assert.equal(printDsl(blocksOf(tagsPrinted)), tagsPrinted);

console.log('control_switch / sound tags: DSL compile, print and round trip passed');
