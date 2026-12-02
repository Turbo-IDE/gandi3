// 扩展积木表里的 xml / button 条目只是积木栏的摆放，不能当成积木定义。
//
//   node src/dsl/__tests__/ext-palette-xml.mjs
//
// 多莉 Pro 把「克隆并指定 ID」的真积木藏起来（hideFromPalette），再配一条同 opcode 的 blockType:"xml" 摆放项
// （积木栏里预填好影子）。schema 要是把那条也当定义读，它没有参数，会盖掉前面的真定义：
// 积木目录里参数为空，读出来原样写回都报 Unknown input TARGET。
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.join(here, '../index.ts')], bundle: true, platform: 'node', format: 'esm',
    write: false, logLevel: 'silent'});
const {compileDsl, exportSchema} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};

const extension = {id: 'witCat.dollyPro', blocks: [
    {opcode: 'createCloneAndSpecifyID', blockType: 'command', hideFromPalette: true, text: '[IMG]克隆[TARGET]并设置ID[ID]',
        arguments: {TARGET: {type: 'string', menu: 'SPRITE_MENU'}, ID: {type: 'string', defaultValue: '自定义ID'},
            IMG: {type: 'image', dataURI: ''}}},
    {opcode: 'createCloneAndSpecifyID', blockType: 'xml',
        xml: '<block type="witCat.dollyPro_createCloneAndSpecifyID"><value name="ID"><shadow type="text"/></value></block>'},
    {opcode: 'reset', blockType: 'button', text: 'Reset'}
], menus: {SPRITE_MENU: {acceptReporters: true, items: 'spriteMenu'}}};

const schema = exportSchema(emptyBlockly, [extension]);
const spec = schema['witCat.dollyPro_createCloneAndSpecifyID'];
assert.deepEqual(spec.parameters, ['TARGET', 'ID'], 'the real definition keeps its parameters');
assert.deepEqual(Object.keys(spec.inputs).sort(), ['ID', 'TARGET']);
assert.equal(schema['witCat.dollyPro_reset'], undefined, 'a palette button is not a block');

const result = compileDsl('when.flagclicked(() => { witCat.dollyPro.createCloneAndSpecifyID({TARGET: "_myself_", ID: "卡"}); });',
    {schema, autoLayout: false});
assert.deepEqual(result.diagnostics, [], JSON.stringify(result.diagnostics));
const block = Object.values(result.blocks).find(item => item.opcode === 'witCat.dollyPro_createCloneAndSpecifyID');
assert.deepEqual(Object.keys(block.inputs).sort(), ['ID', 'TARGET']);
console.log('ext-palette-xml: ok');
