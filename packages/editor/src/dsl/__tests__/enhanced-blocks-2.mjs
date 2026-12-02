// 原版增强第二批（反馈 #597 #600 #561）在代码模式里能写、能读、读写稳定。
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

const source = `const 背包 = sprite.list("背包", ["钥匙", "钥匙", "剑"]);
@at(0, 0)
when.flagclicked(() => {
    looks.say(operator.sign(-5));
    looks.say(operator.clamp(999, 0, 100));
    looks.say(operator.maprange(15, 0, 100, 0, 1));
    looks.say(operator.log(8, 2));
    looks.say(operator.nthroot(3, 27));
    looks.say(operator.pi());
    looks.say(operator.e());
    looks.say(motion.directionbetween(0, 0, 10, 10));
    looks.say(motion.distancebetween(0, 0, 3, 4));
    looks.say(data.itemcountinlist("钥匙", 背包));
    looks.say(sensing.stagewidth());
    looks.say(sensing.stageheight());
    looks.switchcostumeto("previous costume");
});
@at(0, 600)
when.true(sensing.mousedown(), () => {
    looks.say("按下");
});
`;
const result = compileDsl(source);
assert.deepEqual(result.diagnostics, [], 'compile');
const opcodes = Object.values(result.blocks).map(block => block.opcode);
for (const opcode of ['operator_sign', 'operator_clamp', 'operator_maprange', 'operator_log', 'operator_nthroot',
    'operator_pi', 'operator_e', 'motion_directionbetween', 'motion_distancebetween', 'data_itemcountinlist',
    'sensing_stagewidth', 'sensing_stageheight', 'event_whentrue']) {
    assert.ok(opcodes.includes(opcode), opcode);
}
const blocks = result.blocks;
const find = opcode => Object.values(blocks).find(block => block.opcode === opcode);
const log = find('operator_log');
assert.equal(blocks[log.inputs.NUM.block].fields.NUM.value, '8');
assert.equal(blocks[log.inputs.BASE.block].fields.NUM.value, '2');
const root = find('operator_nthroot');
assert.equal(blocks[root.inputs.N.block].fields.NUM.value, '3');
const map = find('operator_maprange');
assert.equal(blocks[map.inputs.TO_HIGH.block].fields.NUM.value, '1');
const count = find('data_itemcountinlist');
assert.equal(count.fields.LIST.value, '背包');
const hat = find('event_whentrue');
assert.equal(blocks[hat.inputs.CONDITION.block].opcode, 'sensing_mousedown');
const menu = Object.values(blocks).find(block => block.opcode === 'looks_costume');
assert.equal(menu.fields.COSTUME.value, 'previous costume');

const context = {sprite: [{id: result.createdVariables[0].id, name: '背包', type: 'list', value: []}]};
const printed = printDsl(blocks, false, {}, {}, undefined, context);
for (const text of ['operator.sign(', 'operator.clamp(', 'operator.maprange(', 'operator.log(', 'operator.nthroot(',
    'operator.pi()', 'operator.e()', 'motion.directionbetween(', 'motion.distancebetween(', 'data.itemcountinlist(',
    'sensing.stagewidth()', 'sensing.stageheight()', 'when.true(', '"previous costume"']) {
    assert.ok(printed.includes(text), `printed ${text}\n${printed}`);
}
const again = compileDsl(printed, {variables: {self: {背包: {id: result.createdVariables[0].id, type: 'list'}}}});
assert.deepEqual(again.diagnostics, [], 'recompile');
assert.equal(printDsl(again.blocks, false, {}, {}, undefined, context), printed, 'stable');
console.log('Enhanced blocks 2: DSL compile, print and round trip passed');
