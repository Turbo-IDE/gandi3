import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.join(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(here, '../../../../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
await vm.loadProject(fs.readFileSync(path.resolve(here, '../../../../vm/test/fixtures/default.sb3')));
const stage = vm.runtime.getTargetForStage();
const sprite = vm.runtime.targets.find(candidate => !candidate.isStage && candidate.isOriginal);
const stageSource = `const 得分 = stage.variable("得分", 0);
@at(40, 40)
when.flagclicked(() => {
    data.set(得分, 5);
    control.repeat(2, () => { looks.say("hello"); });
});
const modr = stage.variable("modr", 0);
const le = stage.variable("le", 0);
const ci = stage.variable("ci", 0);
const cs = stage.variable("cs", 0);
const sum = stage.variable("sum", 0);
const i = stage.variable("i", 0);
const txt = stage.variable("txt", "");
const ch = stage.variable("ch", "");
const stopped = stage.variable("stopped", 0);
const total = stage.variable("total", 0);
const items = stage.list("items", []);
@at(40, 300)
when.flagclicked(() => {
    modr = -7 % 3;
    le = 3 <= 3 ? 1 : 0;
    ci = "a" == "A" ? 1 : 0;
    cs = "a" === "A" ? 1 : 0;
    sum = 0;
    for (let i = 1; i <= 5; i++) { sum += i; }
    txt = \`n=\${sum}!\`;
    ch = txt[2];
    stopped = 0;
    while (true) { stopped++; if (stopped >= 4) { break; } }
    items.push(10); items.push(20); items.push(30);
    total = items.length + items.indexOf(20) + items[3];
    if (sum > 10 && !(sum == 16)) { stopped += 100; } else if (sum <= 0) { stopped = -1; }
    repeat(2, () => { sum -= 1; });
    sum = sum ** 2 % 100;
});`;
const stageResult = compileDsl(stageSource);
assert.deepEqual(stageResult.diagnostics, []);
for (const variable of stageResult.createdVariables) {
    stage.createVariable(variable.id, variable.name, variable.type, false);
    stage.variables[variable.id].value = variable.value;
}
for (const block of Object.values(stageResult.blocks)) stage.blocks.createBlock(block);
const spriteSource = `@at(40, 520) @warp @global
define("前进 %n", (步数) => { motion.movesteps(步数); });
@at(40, 720)
define("执行 %c", (身体) => { 身体(); });
@at(40, 40)
when.flagclicked(() => {
    call["前进 %n"](35);
    call["执行 %c"](() => { motion.movesteps(7); });
    control.if(true, () => { motion.movesteps(5); });
    control.if({CONDITION: false, SUBSTACK: () => { motion.movesteps(100); },
        CONDITION2: true, SUBSTACK3: () => { motion.movesteps(3); },
        SUBSTACK2: () => { motion.movesteps(200); }});
    looks.say(operator.ternary({CONDITION: false, THEN: "苹果", CONDITION2: true,
        THEN2: "香蕉", ELSE: "梨"}));
});`;
const spriteResult = compileDsl(spriteSource);
assert.deepEqual(spriteResult.diagnostics, []);
assert.equal(Object.values(spriteResult.blocks).find(block => block.opcode === 'procedures_call')
    .mutation.isglobal, 'true');
for (const block of Object.values(spriteResult.blocks)) sprite.blocks.createBlock(block);
assert.equal(sprite.blocks.getGlobalProceduresXML().length, 1, '@global must be recognized by the VM');
const printed = printDsl(spriteResult.blocks);
assert.match(printed, /@warp/);
assert.match(printed, /@global/);
assert.deepEqual(compileDsl(printed).diagnostics, []);
const archive = await vm.saveProjectSb3('nodebuffer');
const reloaded = makeVM();
await reloaded.loadProject(archive);
const loadedStage = reloaded.runtime.getTargetForStage();
const loadedSprite = reloaded.runtime.targets.find(candidate => !candidate.isStage && candidate.isOriginal);
const loadedTernary = Object.values(loadedSprite.blocks._blocks).find(block => block.opcode === 'operator_ternary');
assert.equal(loadedTernary.mutation.items, '2');
assert.ok(loadedTernary.inputs.THEN2);
assert.equal(Object.values(loadedSprite.blocks._blocks).find(block => block.opcode === 'control_if' &&
    block.mutation?.elif === '1').mutation.base, 'control_if');
assert.ok(Object.values(loadedStage.blocks._blocks).some(block => block.opcode === 'control_repeat'));
assert.equal(String(Object.values(loadedSprite.blocks._blocks).find(block => block.opcode === 'procedures_prototype')
    .mutation.warp), 'true');
const start = loadedSprite.x;
reloaded.greenFlag();
for (let tick = 0; tick < 80 && reloaded.runtime.threads.length; tick++) reloaded.runtime._step();
assert.equal(loadedSprite.x, start + 50);
// JavaScript 风格脚本在 VM 里实际跑出来的值
const stageValue = name => Object.values(loadedStage.variables).find(item => item.name === name)?.value;
assert.equal(Number(stageValue('modr')), 2, '% takes the sign of the divisor, unlike JavaScript');
assert.equal(Number(stageValue('le')), 1, '3 <= 3');
assert.equal(Number(stageValue('ci')), 1, '== ignores case');
assert.equal(Number(stageValue('cs')), 0, '=== is case-sensitive');
assert.equal(stageValue('txt'), 'n=15!', 'for (let i = 1; i <= 5; i++) sums 1..5, template string joins');
assert.equal(stageValue('ch'), '=', 'string indexes start at 1');
assert.equal(Number(stageValue('stopped')), 104, 'while (true) with break, then if / else if');
assert.equal(Number(stageValue('total')), 35, 'list length + indexOf + L[3]');
assert.equal(Number(stageValue('sum')), 69, 'repeat(2) then ** before %');
assert.deepEqual(Object.values(loadedStage.variables).find(item => item.name === 'items').value.map(Number), [10, 20, 30]);
vm.quit();
reloaded.quit();
console.log('New DSL blocks accepted by VM, saved, reloaded and executed');
