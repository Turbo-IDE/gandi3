import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

const blocksOf = source => {
    const result = compileDsl(source);
    assert.deepEqual(result.diagnostics, [], source);
    return result.blocks;
};
const find = (blocks, opcode) => Object.values(blocks).find(block => block.opcode === opcode);

// 不带参数：和原版一样，没有 mutation，打印也没有多余的东西
const plain = blocksOf('const m = broadcast("m");\n@at(0, 0)\nevent.broadcast(m);\n@at(0, 200)\nwhen.broadcastreceived(m, () => {\n  looks.say("hi");\n});\n');
assert.equal(find(plain, 'event_broadcast').mutation, undefined);
assert.equal(find(plain, 'event_whenbroadcastreceived').mutation, undefined);
assert.match(printDsl(plain), /event\.broadcast\(m\);/);

// 带参数：发的一头写成列表，收的一头写成回调形参
const source = 'const m = broadcast("m");\n@at(0, 0)\nevent.broadcast(m, ["苹果", 7]);\n' +
    '@at(0, 200)\nwhen.broadcastreceived(m, (血量, 名字) => {\n  looks.say(血量);\n  looks.say(名字);\n});\n';
const blocks = blocksOf(source);
const send = find(blocks, 'event_broadcast');
assert.equal(send.mutation.items, '2');
assert.equal(send.mutation.prefix, 'ARG');
assert.equal(blocks[send.inputs.ARG1.block].fields.TEXT.value, '苹果');
const hat = find(blocks, 'event_whenbroadcastreceived');
assert.equal(hat.mutation.items, '2');
assert.equal(hat.mutation.prefix, 'PARAM');
const oval = blocks[hat.inputs.PARAM1.block];
assert.equal(oval.opcode, 'ccw_hat_parameter');
assert.equal(oval.shadow, true);
assert.equal(oval.fields.VALUE.value, '血量');

// 打印再编译：稳定
const printed = printDsl(blocks);
assert.match(printed, /event\.broadcast\(m, \[/);
assert.match(printed, /when\.broadcastreceived\(m, \(血量, 名字\) =>/);
assert.equal(printDsl(blocksOf(printed)), printed);

console.log('Broadcast parameters: DSL compile, print and round trip passed');
