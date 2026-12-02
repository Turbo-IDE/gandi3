import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const {JSDOM} = require('jsdom');
const browser = new JSDOM('<!doctype html><html><body></body></html>', {runScripts: 'outside-only', url: 'http://localhost'});
for (const file of ['blockly_compressed_vertical.js', 'msg/messages.js', 'msg/scratch_msgs.js',
    'blocks_compressed.js', 'blocks_compressed_vertical.js']) {
    browser.window.eval(fs.readFileSync(path.resolve(here, '../../../../blocks', file), 'utf8'));
}
const Blockly = browser.window.Blockly;
Blockly.ScratchMsgs.setLocale('en');
const {outputFiles} = await build({entryPoints: [path.join(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {exportSchema, compileDsl, printDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const ternaryBundle = await build({entryPoints: [path.join(here, '../../blocks/ternaryBlock.ts')], bundle: true,
    platform: 'browser', format: 'iife', globalName: 'TernaryBlock', write: false, logLevel: 'silent'});
browser.window.eval(`${ternaryBundle.outputFiles[0].text}\nwindow.__ternary = TernaryBlock;`);
browser.window.__ternary.installTernaryBlock(Blockly);
const dynamicWorkspace = new Blockly.Workspace();
const dynamicXml = Blockly.Xml.textToDom('<xml><block type="operator_ternary">' +
    '<mutation items="2" prefix="CONDITION,THEN" />' +
    '<value name="THEN2"><shadow type="text"><field name="TEXT">苹果</field></shadow></value>' +
    '</block></xml>');
const dynamicBlock = Blockly.Xml.domToBlock(dynamicXml.firstElementChild, dynamicWorkspace);
assert.ok(dynamicBlock.getInput('CONDITION2'));
assert.equal(dynamicBlock.getInput('THEN2').connection.targetBlock().getFieldValue('TEXT'), '苹果');
dynamicWorkspace.dispose();
const schema = exportSchema(Blockly, [], Blockly.Blocks.defaultToolbox);
assert.ok(Object.keys(schema).length >= 180);
assert.deepEqual(schema.data_setvariableto.parameters, ['VARIABLE', 'VALUE']);
assert.equal(schema.event_whenflagclicked.shape, 'hat');
assert.equal(schema.control_if.branchCount, 1);
assert.equal(schema.motion_movesteps.inputs.STEPS.shadowOpcode, 'math_number');
assert.equal(schema.looks_costume.fields.COSTUME.dynamicOptions, true);
const control = JSON.parse(fs.readFileSync(path.resolve(here, '../../../../vm/scratch_blocks.json'), 'utf8'))
    .categories.core.control;
const liveSchema = exportSchema(Blockly, [{id: 'control', blocks: control.blocks, menus: control.menus}],
    Blockly.Blocks.defaultToolbox);
const savedToolbox = Blockly.Blocks.defaultToolbox;
Blockly.Blocks.defaultToolbox = null; // The editor clears this after saving its single shared palette.
assert.equal(exportSchema(Blockly, [], Blockly.Blocks.defaultToolbox)
    .control_create_clone_of.inputs.CLONE_OPTION.shadowOpcode, undefined);
const restoredSchema = exportSchema(Blockly, [], savedToolbox);
assert.equal(restoredSchema.control_create_clone_of.inputs.CLONE_OPTION.shadowOpcode,
    'control_create_clone_of_menu');
Blockly.Blocks.defaultToolbox = savedToolbox;
assert.equal(liveSchema.control_create_clone_of.inputs.CLONE_OPTION.shadowOpcode,
    'control_create_clone_of_menu', 'VM metadata must not replace the Blockly menu shadow');
const clone = compileDsl('control.create_clone_of("_myself_");', {schema: liveSchema});
assert.deepEqual(clone.diagnostics, []);
const cloneBlock = Object.values(clone.blocks).find(block => block.opcode === 'control_create_clone_of');
assert.equal(clone.blocks[cloneBlock.inputs.CLONE_OPTION.shadow].opcode, 'control_create_clone_of_menu');
assert.equal(clone.blocks[cloneBlock.inputs.CLONE_OPTION.shadow].fields.CLONE_OPTION.value, '_myself_');
const workspace = new Blockly.Workspace();
const cloneXml = Blockly.Xml.textToDom('<xml><block type="control_create_clone_of"><value name="CLONE_OPTION">' +
    '<shadow type="control_create_clone_of_menu"><field name="CLONE_OPTION">_myself_</field></shadow>' +
    '</value></block></xml>');
const importedClone = Blockly.Xml.domToBlock(cloneXml.firstElementChild, workspace);
const importedMenu = importedClone.getInput('CLONE_OPTION').connection.targetBlock();
assert.equal(importedMenu.type, 'control_create_clone_of_menu');
assert.ok(importedMenu.getField('CLONE_OPTION') instanceof Blockly.FieldDropdown);
assert.equal(importedMenu.getFieldValue('CLONE_OPTION'), '_myself_');
workspace.dispose();
const branchDsl = compileDsl('@at(0, 0) define("named %s %b %c", (input, condition, body) => {' +
    ' body(); });');
assert.deepEqual(branchDsl.diagnostics, []);
const prototype = Object.values(branchDsl.blocks).find(block => block.opcode === 'procedures_prototype');
const names = JSON.parse(prototype.mutation.argumentnames);
const ids = JSON.parse(prototype.mutation.argumentids);
assert.deepEqual(names, ['input', 'condition', 'body']);
const branchWorkspace = new Blockly.Workspace();
const mutation = branchWorkspace.newBlock('procedures_prototype');
mutation.isInsertionMarker = () => true;
const mutationDom = Blockly.Xml.textToDom('<xml><mutation proccode="named %s %b %c" ' +
    `argumentnames='${JSON.stringify(names)}' argumentids='${JSON.stringify(ids)}' ` +
    `argumentdefaults='${prototype.mutation.argumentdefaults}' warp="false" ` +
    'isreporter="false" isglobal="false" targetid="null"/></xml>').firstElementChild;
mutation.domToMutation(mutationDom);
const runner = mutation.getInput(`SUBSTACK${ids[2]}`).connection.targetBlock();
assert.equal(runner.getFieldValue('VALUE'), 'body', 'The prototype C-slot must render its actual name');
branchWorkspace.dispose();
const reporterDsl = compileDsl('@reporter define("积木名称", () => {' +
    ' procedures.return(operator.random(1, 10)); });\nlooks.say(call["积木名称"]());', {schema});
assert.deepEqual(reporterDsl.diagnostics, []);
const reporterPrototype = Object.values(reporterDsl.blocks).find(block => block.opcode === 'procedures_prototype');
assert.equal(reporterPrototype.mutation.returntype, 'string');
const reporterCall = Object.values(reporterDsl.blocks).find(block => block.opcode === 'procedures_call_with_return');
assert.ok(reporterCall);
const reporterWorkspace = new Blockly.Workspace();
const reporterXml = Blockly.Xml.textToDom('<xml><block type="procedures_call_with_return">' +
    '<mutation proccode="积木名称" argumentids="[]" argumentnames="[]" ' +
    'argumentdefaults="[]" warp="false" isreporter="true" returntype="string" />' +
    '</block></xml>');
const importedReporter = Blockly.Xml.domToBlock(reporterXml.firstElementChild, reporterWorkspace);
assert.ok(importedReporter.outputConnection, 'Reporter call must have an output connection');
assert.equal(importedReporter.previousConnection, null, 'Reporter call must not have a command connection');
reporterWorkspace.dispose();
const sample = compileDsl('@at(5, 6) when.flagclicked(() => {' +
    ' data.set(score, 3); control.if(operator.not(_), () => { motion.movesteps(10); }); });', {schema,
variables: {stage: {score: 'existing-score'}}});
// 项目里已有的变量不用在本页声明：按名字唯一匹配就直接用（不新建）
assert.deepEqual(sample.diagnostics, []);
assert.equal(Object.values(sample.blocks).find(block => block.opcode === 'data_setvariableto').fields.VARIABLE.id,
    'existing-score');
// 完全找不到的名字不能凭空建变量
const unknownName = compileDsl('when.flagclicked(() => { data.set(nothere, 3); });', {schema,
    variables: {stage: {score: 'existing-score'}}});
assert.equal(unknownName.diagnostics[0].code, 'E_UNKNOWN_VAR', 'Undeclared identifier cannot create a variable');
const declared = compileDsl('const score = stage.variable("score", 0);\n' +
    '@at(5, 6) when.flagclicked(() => {' +
    ' data.set(score, 3); control.if(operator.not(_), () => { motion.movesteps(10); }); });', {schema,
variables: {stage: {score: 'existing-score'}}});
assert.deepEqual(declared.diagnostics, []);
assert.equal(Object.values(declared.blocks).find(block => block.opcode === 'data_setvariableto').fields.VARIABLE.id,
    'existing-score');
const printed = printDsl(declared.blocks, false, {}, {}, schema, {stage:
    [{id: 'existing-score', name: 'score', type: '', value: 0}]});
assert.match(printed, /score = 3;/);
assert.deepEqual(compileDsl(printed, {schema, variables: {stage: {score: 'existing-score'}}}).diagnostics, []);
const extension = {...schema, 'my_extension_speak': {shape: 'command', fields: {}, inputs: {
    TEXT: {type: 'string'}, VOICE: {type: 'string'}}, parameters: ['VOICE', 'TEXT'], category: 'my_extension'}};
assert.deepEqual(compileDsl('my_extension.speak("Alice", "Hello");', {schema: extension}).diagnostics, []);
const lightingSchema = exportSchema(Blockly, [{id: 'gandiLighting', blocks: [
    {opcode: 'ambient', blockType: 'command', text: '环境光设为 [COLOR] 强度 [INTENSITY]%',
        arguments: {COLOR: {type: 'color', defaultValue: '#34416f'},
            INTENSITY: {type: 'number', defaultValue: 35}}},
    {opcode: 'angle', blockType: 'command', text: '方向 [ANGLE]',
        arguments: {ANGLE: {type: 'angle', defaultValue: 45}}},
    {opcode: 'pattern', blockType: 'command', text: '图案 [MATRIX] 音符 [NOTE]',
        arguments: {MATRIX: {type: 'matrix', defaultValue: '111000000'},
            NOTE: {type: 'note', defaultValue: 60}}},
    {opcode: 'media', blockType: 'command', text: '[ICON] 造型 [COSTUME] 声音 [SOUND]',
        arguments: {ICON: {type: 'image', defaultValue: 'data:image/png;base64,aGVsbG8='},
            COSTUME: {type: 'costume', defaultValue: 'costume1'},
            SOUND: {type: 'sound', defaultValue: 'pop'}}}
]}], Blockly.Blocks.defaultToolbox);
assert.equal(lightingSchema.gandiLighting_ambient.inputs.COLOR.shadowOpcode, 'colour_picker');
assert.equal(lightingSchema.gandiLighting_ambient.inputs.INTENSITY.shadowOpcode, 'math_number');
assert.equal(lightingSchema.gandiLighting_angle.inputs.ANGLE.shadowOpcode, 'math_angle');
assert.equal(lightingSchema.gandiLighting_pattern.inputs.MATRIX.shadowOpcode, 'matrix');
assert.equal(lightingSchema.gandiLighting_pattern.inputs.NOTE.shadowOpcode, 'note');
assert.deepEqual(lightingSchema.gandiLighting_media.parameters, ['COSTUME', 'SOUND']);
assert.equal(lightingSchema.gandiLighting_media.inputs.COSTUME.shadowOpcode, 'looks_costume');
assert.equal(lightingSchema.gandiLighting_media.inputs.SOUND.shadowOpcode, 'sound_sounds_menu');
const lighting = compileDsl('gandiLighting.ambient("#462120", "35");', {schema: lightingSchema});
assert.deepEqual(lighting.diagnostics, []);
const lightBlock = Object.values(lighting.blocks).find(block => block.opcode === 'gandiLighting_ambient');
assert.equal(lighting.blocks[lightBlock.inputs.COLOR.block].opcode, 'colour_picker');
assert.equal(lighting.blocks[lightBlock.inputs.COLOR.block].fields.COLOUR.value, '#462120');
assert.equal(lighting.blocks[lightBlock.inputs.INTENSITY.block].opcode, 'math_number');
assert.deepEqual(compileDsl(printDsl(lighting.blocks, false, {}, {}, lightingSchema), {schema: lightingSchema}).diagnostics, []);
const coveredLight = compileDsl('gandiLighting.ambient(operator.join("#", "462120"), 35);',
    {schema: lightingSchema});
assert.deepEqual(coveredLight.diagnostics, []);
const coveredBlock = Object.values(coveredLight.blocks).find(block => block.opcode === 'gandiLighting_ambient');
assert.equal(coveredLight.blocks[coveredBlock.inputs.COLOR.shadow].opcode, 'colour_picker');
assert.equal(coveredLight.blocks[coveredBlock.inputs.COLOR.shadow].fields.COLOUR.value, '#34416f');
const invalidColor = compileDsl('gandiLighting.ambient("not a color", 35);', {schema: lightingSchema});
assert.equal(invalidColor.diagnostics[0].code, 'E_SLOT_TYPE');
const angle = compileDsl('gandiLighting.angle("45");', {schema: lightingSchema});
assert.deepEqual(angle.diagnostics, []);
const angleBlock = Object.values(angle.blocks).find(block => block.opcode === 'gandiLighting_angle');
assert.equal(angle.blocks[angleBlock.inputs.ANGLE.block].opcode, 'math_angle');
const special = compileDsl('gandiLighting.pattern("111000000", 60);', {schema: lightingSchema});
assert.deepEqual(special.diagnostics, []);
const specialBlock = Object.values(special.blocks).find(block => block.opcode === 'gandiLighting_pattern');
assert.equal(special.blocks[specialBlock.inputs.MATRIX.block].fields.MATRIX.value, '111000000');
assert.equal(special.blocks[specialBlock.inputs.NOTE.block].fields.NOTE.value, '60');
const media = compileDsl('gandiLighting.media("costume1", "pop");', {schema: lightingSchema});
assert.deepEqual(media.diagnostics, []);
const mediaBlock = Object.values(media.blocks).find(block => block.opcode === 'gandiLighting_media');
assert.equal(media.blocks[mediaBlock.inputs.COSTUME.block].opcode, 'looks_costume');
assert.equal(media.blocks[mediaBlock.inputs.SOUND.block].opcode, 'sound_sounds_menu');
const penSchema = exportSchema(Blockly, [{id: 'pen', blocks: [{opcode: 'setPenColorToColor',
    blockType: 'command', text: 'set pen color to [COLOR]', arguments: {COLOR: {type: 'color'}}}]}],
Blockly.Blocks.defaultToolbox);
const pen = compileDsl('pen.setPenColorToColor("#462120");', {schema: penSchema});
assert.deepEqual(pen.diagnostics, []);
const penBlock = Object.values(pen.blocks).find(block => block.opcode === 'pen_setPenColorToColor');
assert.equal(pen.blocks[penBlock.inputs.COLOR.block].opcode, 'colour_picker');
assert.equal(pen.blocks[penBlock.inputs.COLOR.block].fields.COLOUR.value, '#462120');
assert.match(printDsl(pen.blocks, false, {}, {}, penSchema), /pen\.setPenColorToColor\("#462120"\)/);
const oldPen = compileDsl('pen.setPenColorToColor(text("#462120"));', {schema: penSchema});
assert.deepEqual(oldPen.diagnostics, []);
const repairedPen = compileDsl('pen.setPenColorToColor("#462120");',
    {schema: penSchema, baseBlocks: oldPen.blocks});
assert.deepEqual(repairedPen.diagnostics, []);
const repairedBlock = Object.values(repairedPen.blocks).find(block => block.opcode === 'pen_setPenColorToColor');
assert.equal(repairedPen.blocks[repairedBlock.inputs.COLOR.block].opcode, 'colour_picker');
console.log('Runtime Blockly schema, visual order, variables, hats and extension calls passed');
