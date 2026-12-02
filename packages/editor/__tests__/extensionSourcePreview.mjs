import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import ts from 'typescript';

// Compile trusted extractor code only. No extension text is ever passed to eval/Function/import.
const file = new URL('../src/agent/extensionSourcePreview.ts', import.meta.url);
const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}
}).outputText;
const module = {exports: {}};
new Function('require', 'module', 'exports', compiled)(createRequire(file), module, module.exports);
const {extractExtensionSourcePreview: extract, EXTENSION_PREVIEW_LIMITS: limits} = module.exports;
const preview = (sourceText, extra = {}) => extract({extensionId: 'demo', sourceText, ...extra});
const block = '{opcode:"safe",text:"safe [X]",blockType:"command",arguments:{X:{type:"number",defaultValue:0}}}';
const info = `return {id:"demo",blocks:[${block}]};`;
const unknown = result => {
    assert.equal(result.confidence, 'unknown');
    assert.equal(result.complete, false);
    assert.equal(result.runnable, false);
    assert.deepEqual(result.blocks, []);
};

// Verbatim metadata fragments from gandi_kamera.a7de2d08.js. Wrapper and return list are
// reduced; the three descriptors preserve the actual transpiled locals/enums/fm syntax.
const cameraFragment = `
var w="GandiKamera",f={setFixedOneSprite:"make [SPRITE] [FOLLOW] the camera",setBoth:"set camera to x: [X] y: [Y]",setZoom:"set camera zoom to [VAL] %"},d={setFixedOneSprite:"让 [SPRITE] [FOLLOW]摄像机",setBoth:"将摄像机位置设置为 x：[X] y：[Y]",setZoom:"将摄像机缩放设置为 [VAL]％"};
function Kamera(){remoteConstructor({NS:w,cn:d,en:f});}
var descriptors=[{key:"getInfo",value:function(){
var a={opcode:"setFixedOneSprite",blockType:n().COMMAND,text:this.fm({setFixedOneSprite:"make [SPRITE] [FOLLOW] the camera"}),arguments:{SPRITE:{type:r().STRING,menu:"MENU_SPRITE"},FOLLOW:{type:r().STRING,defaultValue:"unfollow",menu:"FOLLOW"}}},m={opcode:"setBoth",blockType:n().COMMAND,text:this.fm({setBoth:"set camera to x: [X] y: [Y]"}),arguments:{X:{type:r().NUMBER,defaultValue:0},Y:{type:r().NUMBER,defaultValue:0}}},A={opcode:"setZoom",blockType:n().COMMAND,text:this.fm({setZoom:"set camera zoom to [VAL] %"}),arguments:{VAL:{type:r().NUMBER,defaultValue:100}}};
return{id:w,blocks:[a,m,A],menus:{FOLLOW:[{text:this.fm({follow:"follow"}),value:"follow"},{text:this.fm({unfollow:"unfollow"}),value:"unfollow"}],MENU_SPRITE:{acceptReporters:!0,items:"__spriteListWithMe"}}};
}}];
function unrelated(){var f=1,d=2;f++;d++;}
`;

const checkCamera = (source, expectedCount) => {
    const result = preview(source, {extensionId: 'GandiKamera', locale: 'en', sourceURL: 'https://example.invalid/camera.js'});
    assert.equal(result.confidence, 'partial');
    assert.equal(result.complete, false);
    assert.equal(result.runnable, false);
    assert.equal(result.blocks.length, expectedCount);
    const fixed = result.blocks.find(b => b.opcode === 'setFixedOneSprite');
    assert.equal(fixed.id, 'GandiKamera_setFixedOneSprite');
    assert.equal(fixed.text, 'make [SPRITE] [FOLLOW] the camera');
    assert.equal(fixed.type, undefined);
    assert.equal(fixed.typeReference, 'n().COMMAND');
    assert.equal(fixed.arguments.find(a => a.name === 'FOLLOW').defaultValue, 'unfollow');
    assert.equal(fixed.arguments.find(a => a.name === 'SPRITE').menu, 'MENU_SPRITE');
    assert.equal(fixed.arguments.find(a => a.name === 'SPRITE').typeReference, 'r().STRING');
    assert.equal(result.blocks.find(b => b.opcode === 'setBoth').text, 'set camera to x: [X] y: [Y]');
    assert.deepEqual(result.blocks.find(b => b.opcode === 'setBoth').arguments.map(a => a.defaultValue), [0, 0]);
    const zoom = result.blocks.find(b => b.opcode === 'setZoom');
    assert.equal(zoom.text, 'set camera zoom to [VAL] %');
    assert.equal(zoom.arguments[0].defaultValue, 100);
    const sprites = result.menus.find(m => m.name === 'MENU_SPRITE');
    assert.equal(sprites.dynamic, true);
    assert.deepEqual(sprites.items, []);
    const cn = preview(source, {extensionId: 'GandiKamera', locale: 'zh-CN'});
    assert.equal(cn.blocks.find(b => b.opcode === 'setZoom').text, '将摄像机缩放设置为 [VAL]％');
    assert.equal(cn.blocks.find(b => b.opcode === 'setBoth').text, '将摄像机位置设置为 x：[X] y：[Y]');
    assert.equal(cn.blocks.find(b => b.opcode === 'setFixedOneSprite').text, '让 [SPRITE] [FOLLOW]摄像机');
    return result;
};

test('actual transpiled Camera descriptor fragments, enums, defaults and lexical dictionaries', () => {
    const result = checkCamera(cameraFragment, 3);
    assert.equal(result.menus.length, 2);
    assert.equal(result.menus.find(m => m.name === 'FOLLOW').dynamic, false);
});

test('full Camera fixture (explicit EXTENSION_PREVIEW_CAMERA_SOURCE only)', {
    skip: !process.env.EXTENSION_PREVIEW_CAMERA_SOURCE
}, () => {
    const source = fs.readFileSync(process.env.EXTENSION_PREVIEW_CAMERA_SOURCE, 'utf8');
    const result = checkCamera(source, 44);
    assert.equal(new Set(result.blocks.map(b => b.opcode)).size, 43);
    assert.equal(result.menus.length, 16);
    assert.deepEqual(result.menus.filter(m => m.dynamic).map(m => m.name),
        ['FOLDERS', 'MENU_SPRITE', 'MENU_LIST', 'MENU_VARS']);
    assert.equal(result.menus.find(m => m.name === 'BORDER_TYPE').items.length, 4);
    assert.equal(result.menus.find(m => m.name === 'BORDER_TYPE_WITH_ALL').items.length, 5);
    console.log(`Camera verified: ${result.blocks.length} entries, 43 unique opcodes, ${result.menus.length} menus; dynamic: FOLDERS, MENU_SPRITE, MENU_LIST, MENU_VARS`);
});

test('literal metadata, spreads, concat, own properties and UTF-8 source ranges', () => {
    const source = `const defaults={X:{type:"number",defaultValue:-12}}; class Demo {getInfo(){const a={opcode:"hello",text:"你好 [X]",blockType:"command",arguments:{...defaults}};return{id:"demo",blocks:[a,...[${block}]],menus:{M:{items:["a"].concat([{text:"B",value:2}]),acceptReporters:!0}}};}}`;
    const result = preview(source);
    assert.equal(result.confidence, 'partial');
    assert.equal(result.blocks.length, 2);
    assert.equal(result.blocks[0].arguments[0].defaultValue, -12);
    assert.equal(result.menus[0].dynamic, false);
    assert.deepEqual(result.menus[0].items, [{text: 'a', value: 'a'}, {text: 'B', value: 2}]);
    const range = result.blocks[1].sourceRange;
    assert.equal(range.byteStart, Buffer.byteLength(source.slice(0, range.start)));
    assert.equal(range.byteEnd, Buffer.byteLength(source.slice(0, range.end)));
});

test('source imports, constructor, getInfo, fm, getters, menu hooks and call expressions never execute', () => {
    globalThis.__extensionPreviewExecuted = 0;
    const source = `import remote from "https://example.invalid/evil.js";
        const hit=()=>{globalThis.__extensionPreviewExecuted++;throw Error("executed");};
        class Demo {constructor(){hit();} fm(){hit();} menu(){hit();}
        getInfo(){hit();return{id:"demo",blocks:[{opcode:"safe",get text(){hit();},get blockType(){hit();},arguments:{X:{get defaultValue(){hit();},type:"number"}}},hit()],menus:{M:{items:this.menu()}}};}}
        new Demo(); import("https://example.invalid/evil-again.js"); hit();`;
    try {
        const result = preview(source);
        assert.equal(globalThis.__extensionPreviewExecuted, 0);
        assert.equal(result.blocks.length, 1);
        assert.equal(result.blocks[0].text, undefined);
        assert.equal(result.blocks[0].arguments[0].defaultValue, undefined);
        assert.equal(result.menus[0].dynamic, true);
    } finally {delete globalThis.__extensionPreviewExecuted;}
});

test('getInfo accessors are not treated as metadata methods', () => {
    unknown(preview(`class Demo {get getInfo(){${info}}}`));
});

test('multiple getInfo methods and arbitrary opcode objects are not attributed', () => {
    unknown(preview(`class A {getInfo(){${info}}} class B {getInfo(){${info}}}`));
    unknown(preview(`const arbitrary={id:"demo",blocks:[${block}]};`));
});

test('mismatched, missing, mutated and computed extension IDs fail unknown', () => {
    for (const source of [
        `class Demo {getInfo(){return{id:"other",blocks:[${block}]};}}`,
        `class Demo {getInfo(){return{blocks:[${block}]};}}`,
        `let id="demo";id=external;class Demo {getInfo(){return{id,blocks:[${block}]};}}`,
        `class Demo {getInfo(){return{id:external(),blocks:[${block}]};}}`
    ]) unknown(preview(source));
});

test('reassigned, updated, destructured, mutated and aliased block bindings do not make false claims', () => {
    const cases = [
        `let blocks=[${block}]; blocks=other;`,
        `let blocks=[${block}]; blocks++;`,
        `let blocks=[${block}]; ({blocks}=other);`,
        `const blocks=[${block}]; blocks.push(other);`,
        `const blocks=[${block}]; blocks[0]=other;`,
        `const blocks=[${block}]; const alias=blocks; alias.reverse();`,
        `const blocks=[${block}]; external(blocks);`,
        `var blocks; if (condition) blocks=[${block}];`
    ];
    for (const setup of cases) unknown(preview(`class Demo {getInfo(){${setup}return{id:"demo",blocks};}}`));
});

test('conditional return and conditional declaration cannot advertise arbitrary blocks', () => {
    unknown(preview(`class Demo {getInfo(){if(condition)return external();${info}}}`));
    unknown(preview(`class Demo {getInfo(){if(condition){var blocks=[${block}];}return{id:"demo",blocks};}}`));
    unknown(preview(`class Demo {getInfo(){return condition?{id:"demo",blocks:[${block}]}:external();}}`));
});

test('unrelated lexical declarations and mutations do not pollute the selected method', () => {
    const result = preview(`const blocks=[${block}];function unrelated(){var blocks=[];blocks.push(external);}
        class Demo {getInfo(){return{id:"demo",blocks};}}`);
    assert.equal(result.blocks.length, 1);
    unknown(preview(`const blocks=[${block}];class Demo {getInfo({blocks}){return{id:"demo",blocks};}}`));
    unknown(preview(`const id="demo";class Demo {getInfo({id}){return{id,blocks:[${block}]};}}`));
});

test('unknown spread/key can override earlier fields and cannot preserve an invented block', () => {
    unknown(preview(`class Demo {getInfo(){return{id:"demo",blocks:[{...${block},...external}]};}}`));
    unknown(preview(`class Demo {getInfo(){return{id:"demo",blocks:[{...${block},[external]:42}]};}}`));
});

test('partial safe data remains usable while dynamic text, defaults, visibility and menu hooks stay unresolved', () => {
    const result = preview(`class Demo {getInfo(){return{id:"demo",blocks:[${block},{opcode:"dynamic",text:external(),blockType:remote.TYPE,hideFromPalette:external,arguments:{X:{type:remote.NUMBER,defaultValue:external(),menu:"M"}}}],menus:{M:{items:"dynamicHook"}}};}}`);
    assert.equal(result.confidence, 'partial');
    assert.equal(result.blocks.length, 2);
    assert.equal(result.blocks[1].text, undefined);
    assert.equal(result.blocks[1].typeReference, 'remote.TYPE');
    assert.equal(result.blocks[1].arguments[0].defaultValue, undefined);
    assert.ok(result.blocks[1].unavailable.includes('hideFromPalette'));
    assert.equal(result.menus[0].dynamic, true);
});

test('bounded depth guards parsing before stack overflow and ignores brackets in string/comment data', () => {
    for (const source of [
        `${'('.repeat(300)}1${')'.repeat(300)}`,
        `${'!'.repeat(2000)}true`,
        `${'a='.repeat(2000)}1`,
        `${'if(a)'.repeat(1000)}a;`
    ]) {
        const result = preview(source);
        unknown(result);
        assert.ok(result.diagnostics.some(d => d.code === 'DEPTH_LIMIT'));
    }
    assert.equal(preview(`/* ${'['.repeat(1000)} */ class Demo {getInfo(){return{id:"demo",blocks:[{opcode:"ok",text:${JSON.stringify('('.repeat(500))}}]};}}`).blocks.length, 1);
});

test('pure source cap remains 8 MiB and AST node budget discards partial results', () => {
    assert.equal(limits.sourceBytes, 8 * 1024 * 1024);
    const oversized = preview(' '.repeat(limits.sourceBytes + 1));
    unknown(oversized);
    assert.equal(oversized.diagnostics[0].code, 'SOURCE_LIMIT');
    const ast = preview(`const array=[${'0,'.repeat(limits.astNodes + 1)}];class Demo {getInfo(){${info}}}`);
    unknown(ast);
    assert.ok(ast.diagnostics.some(d => d.code === 'AST_LIMIT'));
    assert.ok(ast.analysis.astNodes <= limits.astNodes);
});
