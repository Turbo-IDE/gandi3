import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {dslGuides, getDslGuide as getOfflineGuide, dslGuideTopics, dslGuideMetadata} from '../../../../cli/lib/dsl-guides.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.join(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, parseDsl, printDsl, getBlocksHelp, getDslGuide} = await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const schema = {
    ...JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8')),
    custom_onReady: {shape: 'hat', fields: {MODE: {options: ['ready']}}, inputs: {VALUE: {type: 'number'}},
        parameters: ['MODE', 'VALUE'], category: 'custom'},
    event_notAHat: {shape: 'command', fields: {}, inputs: {}, category: 'event'},
    custom_command: {shape: 'command', fields: {}, inputs: {}, category: 'custom'}
};
let count = 0;
const compile = source => {
    const result = compileDsl(source, {schema});
    assert.deepEqual(result.diagnostics, [], source); assert.ok(result.blocks); count++;
    return result;
};
const roots = result => Object.values(result.blocks).filter(block => block.topLevel && !block.shadow);
const clone = getBlocksHelp('control_start_as_clone')[0];
const flag = getBlocksHelp('event_whenflagclicked')[0];
const custom = getBlocksHelp('custom_onReady', schema)[0];
assert.match(clone.example, /^control\.start_as_clone/);
assert.match(custom.example, /^custom\.onReady/);
const combined = `${clone.example}\n${flag.example}\n${custom.example}`;
assert.equal(roots(compile(combined)).length, 3);
assert.equal(parseDsl(combined, {schema}).scripts.length, 3);
const invalid = compileDsl('when.start_as_clone(() => {});');
assert.ok(invalid.diagnostics.some(item => item.code === 'E_UNKNOWN_BLOCK'));
const source = '/** floating */\nlooks.show(); looks.say("hello");\n' +
    '/** clone */\ncontrol.start_as_clone(() => { looks.show(); });\n' +
    '/** custom */\ncustom.onReady("ready", 3, () => { motion.movesteps(7); });\n' +
    'when.flagclicked(() => { looks.hide(); });\n' +
    'event.notAHat(); custom.command();\n@at(10, 30) looks.show(); looks.hide();';
const result = compile(source);
assert.equal(roots(result).length, 6);
assert.ok(Object.values(result.comments).some(comment => comment.text === 'custom'));
const eventCommand = Object.values(result.blocks).find(block => block.opcode === 'event_notAHat');
assert.equal(result.blocks[eventCommand.next].opcode, 'custom_command', 'event_ prefix must not split a command');
const printed = printDsl(result.blocks, false, result.comments, result.frames, schema);
const again = compileDsl(printed, {schema, baseBlocks: result.blocks, baseComments: result.comments, baseFrames: result.frames});
assert.deepEqual(again.diagnostics, []);
assert.equal(printDsl(again.blocks, false, again.comments, again.frames, schema), printed);
assert.deepEqual(again.blocks, result.blocks);
const frame = compile('@at(100, 100) @size(500, 300) frame("hats", () => {\n' +
    'control.start_as_clone(() => { looks.show(); });\n' +
    'custom.onReady({MODE:"ready", VALUE:2}, () => { looks.hide(); });\n' +
    '/** flag */ when.flagclicked(() => {});\n@at(30, 120) looks.show(); looks.hide();\n});');
assert.equal(roots(frame).length, 4);
const frameText = printDsl(frame.blocks, false, frame.comments, frame.frames, schema);
const frameAgain = compileDsl(frameText, {schema, baseBlocks: frame.blocks, baseComments: frame.comments, baseFrames: frame.frames});
assert.deepEqual(frameAgain.diagnostics, []);
assert.equal(printDsl(frameAgain.blocks, false, frameAgain.comments, frameAgain.frames, schema), frameText);
compile('looks.show(); define("go", () => { looks.hide(); }); call["go"](); looks.show();');
assert.equal(roots(compile('event.broadcastandwait(sensing.answer()); looks.show();')).length, 1,
    'ordinary core event commands remain in one stack');
assert.equal(dslGuideMetadata.offline, true);
assert.deepEqual(dslGuideTopics, ['syntax', 'procedures', 'frames', 'comments']);
for (const topic of dslGuideTopics) {
    assert.equal(getDslGuide(topic), dslGuides[topic]);
    assert.equal(getOfflineGuide(topic), dslGuides[topic]);
    assert.match(dslGuides[topic], /[Qq]uery/);
}
assert.match(getOfflineGuide('extensions'), /paired editor|paired runtime/);
// Copyable static samples (including comment snippet and frames) compile, not just prose assertions.
compile('control.start_as_clone(() => { looks.show(); });\nwhen.flagclicked(() => { looks.say("ready"); });');
compile('define("go %n", (steps) => { motion.movesteps(steps); });\ncall["go %n"](10);');
compile('define("wrap %c", (body) => { body(); });\ncall["wrap %c"](() => { looks.say("hi"); });');
compile('@at(100, 100) @size(500, 300) @color("#334455") frame("lifecycle", () => {' +
    '@at(20, 30) control.start_as_clone(() => { looks.show(); });' +
    '@at(20, 150) when.flagclicked(() => { looks.say("ready"); }); });');
compile('/**\nA clone lifecycle example:\n```gandi-dsl clone\ncontrol.start_as_clone(() => { looks.show(); });\n```\n*/\n' +
    'when.flagclicked(() => { looks.say("ready"); });');
compile('@note(20, 30, 200, 120) comment("Markdown with \\n-escaped lines");');
console.log(`Hat boundaries and offline DSL guides: ${count} compile cases passed, help composition + print roundtrip + shared guide parity`);
