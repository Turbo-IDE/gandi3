import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.join(here, '../selection.ts'),
    path.join(here, '../index.ts')], outdir: path.join(here, '__bundle__'),
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const load = async file => import(`data:text/javascript;base64,${Buffer.from(file.contents).toString('base64')}`);
const {printSelectionDsl} = await load(outputFiles.find(file => file.path.endsWith('selection.js')));
const {compileDsl, parseDsl, printDsl} = await load(outputFiles.find(file => file.path.endsWith('index.js')));
const source = `const score = stage.variable("score", 0);
const unused = sprite.variable("unused", 0);
@at(80, 120) when.flagclicked(() => { data.set(score, 1); looks.say("done"); });
@at(190, 270) when.keypressed("space", () => { motion.movesteps(10); });`;
const result = compileDsl(source);
assert.deepEqual(result.diagnostics, []);
const blocks = result.blocks;
const roots = Object.values(blocks).filter(block => block.topLevel);
const score = result.createdVariables.find(variable => variable.name === 'score');
const unused = result.createdVariables.find(variable => variable.name === 'unused');
const context = {stage: [score], sprite: [unused]};
const frame = printSelectionDsl(blocks, roots.map(block => block.id), {}, {}, undefined, context,
    {title: 'Flight', x: 60, y: 80});
assert.match(frame, /@at\(0, 0\) @size\(400, 300\)\nframe\("Flight", \(\) => \{/);
assert.match(frame, /@at\(20, 40\)/);
assert.match(frame, /@at\(130, 190\)/);
assert.match(frame, /const score = stage\.variable/);
assert.doesNotMatch(frame, /unused/);
assert.equal(parseDsl(frame).scripts.length, 2);
const pasted = compileDsl(frame);
assert.deepEqual(pasted.diagnostics, []);
assert.equal(Object.values(pasted.frames).length, 1);
assert.deepEqual(Object.values(pasted.frames)[0].blocks.length, 2);
assert.deepEqual(Object.values(pasted.blocks).filter(item => item.topLevel).map(item => [item.x, item.y]),
    [[20, 40], [130, 190]]);

const middle = Object.values(blocks).find(block => block.opcode === 'data_setvariableto');
const block = printSelectionDsl(blocks, [middle.id], {[middle.id]: {x: 300, y: 400}}, {}, undefined, context);
assert.match(block, /@at\(0, 0\)/);
// 设为 的输入框是文字框（积木栏里就是），数字写进去存成文字，打印带引号
assert.match(block, /score = 1;/);
assert.match(block, /looks\.say\("done"\)/);
assert.doesNotMatch(block, /when\.flagclicked/);
assert.deepEqual(compileDsl(block).diagnostics, []);
assert.equal(printSelectionDsl(blocks, ['missing'], {}), '');
assert.equal(blocks[middle.id].parent, roots[0].id, 'Copying must not change the source block');
assert.deepEqual(roots.map(root => [root.x, root.y]), [[80, 120], [190, 270]]);
const placed = compileDsl(`@at(300, 400) frame("Flight", () => {
    @at(15, 25) when.flagclicked(() => { motion.movesteps(1); });
    @at(200, 100) when.keypressed("space", () => { motion.movesteps(2); });
});`);
assert.deepEqual(placed.diagnostics, []);
assert.deepEqual(Object.values(placed.blocks).filter(item => item.topLevel).map(item => [item.x, item.y]),
    [[315, 425], [500, 500]]);
assert.deepEqual(Object.values(placed.frames).map(item => [item.title, item.x, item.y, item.blocks.length]),
    [['Flight', 300, 400, 2]]);
const roundTrip = compileDsl(printDsl(placed.blocks, false, {}, placed.frames));
assert.deepEqual(roundTrip.diagnostics, []);
assert.deepEqual(Object.values(roundTrip.frames).map(item => [item.title, item.x, item.y, item.blocks.length]),
    [['Flight', 300, 400, 2]]);
assert.deepEqual(Object.values(roundTrip.blocks).filter(item => item.topLevel).map(item => [item.x, item.y]),
    [[315, 425], [500, 500]]);
const decoratedFrameSource = `@at(0, 0) @size(420, 560) @color("#4c97ff") @locked @collapsed
frame("代码框", () => {
    @at(50, 50) @warp @global
    define("一步执行 %c", (身体) => { 身体(); });
    @at(50, 318) @warp @global @reporter
    define("一步执行 %s", (输入) => { procedures.return(输入); });
});`;
assert.deepEqual(parseDsl(decoratedFrameSource).diagnostics, []);
const decoratedFrame = compileDsl(decoratedFrameSource);
assert.deepEqual(decoratedFrame.diagnostics, []);
const richFrame = Object.values(decoratedFrame.frames)[0];
assert.deepEqual([richFrame.title, richFrame.x, richFrame.y, richFrame.width, richFrame.height,
    richFrame.color, richFrame.locked, richFrame.collapsed],
['代码框', 0, 0, 420, 560, '76, 151, 255', true, true]);
assert.deepEqual(Object.values(decoratedFrame.blocks).filter(block => block.topLevel)
    .map(block => [block.x, block.y]), [[50, 50], [50, 318]]);
const decoratedPrinted = printDsl(decoratedFrame.blocks, false, {}, decoratedFrame.frames);
assert.match(decoratedPrinted, /@at\(0, 0\) @size\(420, 560\) @color\("#4c97ff"\) @locked @collapsed/);
assert.match(decoratedPrinted, /@at\(50, 318\) @warp @global @reporter/);
const decoratedAgain = compileDsl(decoratedPrinted);
assert.deepEqual(decoratedAgain.diagnostics, []);
assert.equal(printDsl(decoratedAgain.blocks, false, {}, decoratedAgain.frames), decoratedPrinted);
const driftedBlocks = structuredClone(decoratedFrame.blocks);
const driftedFrames = structuredClone(decoratedFrame.frames);
const driftedRoots = Object.values(driftedBlocks).filter(block => block.topLevel);
driftedRoots[0].x = 50.00000000000001;
driftedRoots[1].x = 50.00000000000001;
driftedFrames[richFrame.id].width = 308.00000000000006;
const stablePrint = printDsl(driftedBlocks, false, {}, driftedFrames);
assert.match(stablePrint, /@at\(50, 50\) @warp @global/);
assert.match(stablePrint, /@at\(50, 318\) @warp @global @reporter/);
assert.match(stablePrint, /@size\(308, 560\)/);
assert.doesNotMatch(stablePrint, /50\.00000000000001|308\.00000000000006/);
assert.deepEqual(compileDsl(stablePrint).diagnostics, []);
const copiedDrift = printSelectionDsl(driftedBlocks, [driftedRoots[0].id],
    {[driftedRoots[0].id]: {x: 60.300000000000004, y: 50}}, {}, undefined, {},
    {title: '代码框', x: 10.3, y: 0, width: 308, height: 480});
assert.match(copiedDrift, /@at\(50, 50\) @warp @global/);
driftedRoots[0].x = 50.0000001;
assert.match(printDsl(driftedBlocks, false, {}, driftedFrames), /@at\(50\.0000001, 50\)/);
const sameName = compileDsl('frame("A", () => { looks.say("one"); });\n' +
    'frame("A", () => { looks.say("two"); });');
assert.equal(Object.values(sameName.frames).length, 2);
assert.equal(parseDsl('frame("A", () => { frame("B", () => { looks.say("no"); }); });')
    .diagnostics[0].code, 'E_FRAME');
const procedure = compileDsl(`define("act %c", (body) => { body(); });
@at(100, 200) when.flagclicked(() => { call["act %c"](() => { looks.say("inside"); }); });`);
assert.deepEqual(procedure.diagnostics, []);
const procedureRoot = Object.values(procedure.blocks).find(item => item.opcode === 'event_whenflagclicked');
const selectedCall = printSelectionDsl(procedure.blocks, [procedureRoot.id], {});
assert.doesNotMatch(selectedCall, /define\("act %c"/);
assert.match(selectedCall, /call\["act %c"\]\(\(\) => \{/);
assert.equal(compileDsl(selectedCall).diagnostics[0].code, 'E_PROC');
assert.deepEqual(compileDsl(selectedCall, {procedureBlocks: procedure.blocks}).diagnostics, []);
const fullProcedure = compileDsl(`define("积木名称 %s %b %c", (输入, 条件, 身体) => {
    身体();
});
@at(90, 100) call["积木名称 %s %b %c"](operator.random(1, 10),
    operator.compare("100", ">", "50"), () => { control.wait(1); });`);
assert.deepEqual(fullProcedure.diagnostics, []);
const callRoot = Object.values(fullProcedure.blocks).find(item => item.opcode === 'procedures_call');
const copied = printSelectionDsl(fullProcedure.blocks, [callRoot.id], {});
assert.match(copied, /call\["积木名称 %s %b %c"\]\(random\(1, 10\), operator\.compare\("100", ">", "50"\), \(\) => \{/);
assert.match(copied, /wait\(1\)/);
assert.doesNotMatch(copied, /define\(/);
const standalone = compileDsl(copied, {procedureBlocks: fullProcedure.blocks});
assert.deepEqual(standalone.diagnostics, []);
assert.equal(Object.values(standalone.blocks).filter(item => item.opcode === 'procedures_definition').length, 0);
const prototype = Object.values(fullProcedure.blocks).find(item => item.opcode === 'procedures_prototype');
const ids = JSON.parse(prototype.mutation.argumentids);
const recreated = Object.values(standalone.blocks).find(item => item.opcode === 'procedures_call');
assert.deepEqual(JSON.parse(recreated.mutation.argumentids), ids);
assert.equal(standalone.blocks[recreated.inputs[`SUBSTACK${ids[2]}`].block].opcode, 'control_wait');
const reporterDefinition = compileDsl('@at(80, 100) @warp @reporter\n' +
    'define("积木名称", () => { procedures.return(operator.random(1, 10)); });');
assert.deepEqual(reporterDefinition.diagnostics, []);
const reporterRoot = Object.values(reporterDefinition.blocks).find(item => item.opcode === 'procedures_definition');
const copiedReporter = printSelectionDsl(reporterDefinition.blocks, [reporterRoot.id], {});
assert.match(copiedReporter, /@at\(0, 0\) @warp @reporter/);
assert.match(copiedReporter, /return random\(1, 10\);/);
const pastedReporter = compileDsl(copiedReporter);
assert.deepEqual(pastedReporter.diagnostics, []);
assert.equal(Object.values(pastedReporter.blocks).find(item => item.opcode === 'procedures_prototype')
    .mutation.returntype, 'string');
const overloaded = compileDsl('define("go %n", (n) => { looks.say(n); });\n' +
    'define("go %s", (text) => { looks.say(text); });\ncall["go %s"]("hi");');
assert.deepEqual(overloaded.diagnostics, []);
const overloadedCall = Object.values(overloaded.blocks).find(item => item.opcode === 'procedures_call');
const copiedOverload = printSelectionDsl(overloaded.blocks, [overloadedCall.id], {});
assert.match(copiedOverload, /call\["go %s"\]\("hi"\)/);
assert.deepEqual(compileDsl(copiedOverload, {procedureBlocks: overloaded.blocks}).diagnostics, []);
console.log('Selected block chains and frame members print as pasteable relative DSL');
