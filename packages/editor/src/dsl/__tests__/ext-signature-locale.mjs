// 扩展积木的位置参数先后只看 arguments 的键序，不跟界面语言走。
//
//   node src/dsl/__tests__/ext-signature-locale.mjs
//
// 扩展的 getInfo() 按界面语言给积木文字，译文常常换语序（「向场景 [SCENE] 广播 [MESSAGE]」/
// "broadcast [MESSAGE] to scene [SCENE]"）。签名要是照文字里占位符的先后排，同一行
// `gandiTilemap.fogReveal(100, 50, 3)` 在中文界面和英文界面里就是两个意思，而且不报错。
//
//  1. 内置扩展：真实 scratch-vm，vm.setLocale 切到英文、中文各取一次 schema（和编辑器的 runtimeSchema() 同一条路：
//     refreshBlocks → runtime._blockInfo → exportSchema），每一块的签名必须一样。不写死任何一块的具体顺序。
//  2. 合成扩展：同一份 arguments、两种语序的文字，签名相同并且就是键序；同一行位置参数编出同一份积木。
//  3. 「高级数据结构」的回调糖：形参绑到哪个参数槽由 sugar/moreDataTypes.ts 钉住；扩展把 arguments 的键换个先后写，
//     `o.map((item, index) => …)` 这些写法编出来的积木也不变。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const load = async entry => {
    const {outputFiles} = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
    return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
};
const {compileDsl, exportSchema} = await load(path.join(here, '../index.ts'));
const require = createRequire(import.meta.url);
process.env.SCRATCH_VM_ROOT ??= path.resolve(here, '../../../../vm');
const makeVM = require(path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/make-test-vm'));
const coreSchema = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};

const test = (name, run) => {
    try { run(); } catch (error) { console.error(`FAIL ${name}`); throw error; }
};
/** 积木的结构（不含 id）：换一份 schema 编出来的是不是同一份积木，拿它比 */
const shapeOf = (blocks, id) => {
    const block = id ? blocks[id] : undefined;
    if (!block) return null;
    return {op: block.opcode, shadow: !!block.shadow,
        fields: Object.fromEntries(Object.entries(block.fields).sort().map(([name, field]) => [name, String(field.value)])),
        inputs: Object.fromEntries(Object.entries(block.inputs).sort().map(([name, input]) => [name, shapeOf(blocks, input.block)])),
        next: shapeOf(blocks, block.next)};
};
const scriptsOf = blocks => Object.values(blocks).filter(block => block.topLevel && !block.shadow).map(block => shapeOf(blocks, block.id));
const compileOk = (source, schema) => {
    const result = compileDsl(source, {schema, autoLayout: false});
    assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
    return result.blocks;
};

// ───────── 1. 内置扩展：中文界面和英文界面 ─────────
const vm = makeVM();
// 十几个扩展各挂一个 PROJECT_STOP_ALL 监听器，超过 Node 默认的 10 个会刷一条警告
vm.runtime.setMaxListeners(100);
await vm.loadProject(fs.readFileSync(path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/default.sb3')));
const notLoaded = [];
for (const id of Object.keys(vm.extensionManager.builtinExtensions)) {
    try { await vm.extensionManager.loadExtensionURL(id); } catch { notLoaded.push(id); }
}
// 这几个有中英文两套文字：一个都没装上，下面就什么也没比
for (const id of ['gandiScene', 'gandiTilemap', 'gandiAnimation', 'pen', 'videoSensing']) assert.ok(vm.extensionManager.isExtensionLoaded(id), `${id} did not load`);
// Scratch 官方扩展的译文是编辑器在 setLocale 时递给 VM 的（src/vm/engine.ts），这里照样递
const translations = (await load(path.resolve(here, '../../../node_modules/scratch-l10n/locales/extensions-msgs.js'))).default;
const schemaIn = async locale => {
    await vm.setLocale(locale, locale === 'en' ? {} : translations[locale] ?? {});
    return exportSchema(emptyBlockly, vm.runtime._blockInfo.map(category => ({id: category.id,
        blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo,
        version: category.version, url: category.url})));
};
const english = await schemaIn('en');
const chinese = await schemaIn('zh-cn');
test('every built-in extension block has the same signature in the Chinese and the English editor', () => {
    assert.deepEqual(Object.keys(chinese).sort(), Object.keys(english).sort());
    let severalParameters = 0;
    let translated = 0;
    for (const [opcode, spec] of Object.entries(english)) {
        const other = chinese[opcode];
        assert.equal(other.shape, spec.shape, opcode);
        assert.deepEqual(other.parameters ?? [], spec.parameters ?? [],
            `${opcode}: zh-cn ${JSON.stringify(other.text?.en)} / en ${JSON.stringify(spec.text?.en)}`);
        if ((spec.parameters ?? []).length > 1) severalParameters++;
        if (other.text?.en !== spec.text?.en) translated++;
    }
    // 比较不是空的：有不少多参数的积木，而且语言真的换过（文字不一样）
    assert.ok(severalParameters >= 10, `only ${severalParameters} blocks with several parameters`);
    assert.ok(translated >= 10, `only ${translated} blocks changed their text with the locale`);
});

// ───────── 2. 合成扩展：文字换语序，签名不动 ─────────
const fadeArguments = {SECONDS: {type: 'number', defaultValue: 1}, NAME: {type: 'string', defaultValue: 'all'},
    PROP: {type: 'string', defaultValue: 'intensity'}, VALUE: {type: 'number', defaultValue: 0}};
const lampSchema = text => ({...coreSchema, ...exportSchema(emptyBlockly,
    [{id: 'lamp', blocks: [{opcode: 'fade', blockType: 'command', text, arguments: fadeArguments}], menus: {}}])});
test('the order of the placeholders in the label does not change the signature', () => {
    const zh = lampSchema('在 [SECONDS] 秒内把 [NAME] 的 [PROP] 变为 [VALUE]');
    const en = lampSchema('fade [PROP] of [NAME] to [VALUE] in [SECONDS] secs');
    assert.deepEqual(zh.lamp_fade.parameters, Object.keys(fadeArguments));
    assert.deepEqual(en.lamp_fade.parameters, Object.keys(fadeArguments));
    const line = 'when.flagclicked(() => { lamp.fade(2, "desk", "intensity", 50); });';
    const [script] = scriptsOf(compileOk(line, zh));
    assert.deepEqual(scriptsOf(compileOk(line, en)), [script]);
    const fade = script.next;
    assert.deepEqual(Object.fromEntries(Object.entries(fade.inputs).map(([name, value]) => [name, Object.values(value.fields)[0]])),
        {NAME: 'desk', PROP: 'intensity', SECONDS: '2', VALUE: '50'});
});
test('arguments missing from the label keep their place, inline images and label-only placeholders are not parameters', () => {
    const schema = exportSchema(emptyBlockly, [{id: 'odd', blocks: [
        {opcode: 'mix', blockType: 'command', text: '[ICON] mix [B] with [GHOST]',
            arguments: {A: {type: 'number'}, ICON: {type: 'image'}, B: {type: 'string'}}},
        {opcode: 'twice', blockType: 'loop', text: 'with [SECOND] and [FIRST]', branchCount: 1,
            arguments: {FIRST: {type: 'number'}, SECOND: {type: 'number'}}}], menus: {}}]);
    assert.deepEqual(schema.odd_mix.parameters, ['A', 'B']);
    assert.deepEqual(schema.odd_twice.parameters, ['FIRST', 'SECOND', 'SUBSTACK']);
});

// ───────── 3. 「高级数据结构」的回调糖不跟着扩展的键序走 ─────────
const market = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/moreDataTypes-market-getInfo.json'), 'utf8'));
const CALLBACK_BLOCKS = ['mapList', 'reduceList', 'someAll', 'findInList', 'sortListByRule', 'forEachWithObj'];
const marketSchema = blocks => ({...coreSchema, ...exportSchema(emptyBlockly, [{id: market.id, blocks, menus: market.menus}])});
const withKeysReversed = block => ({...block, arguments: Object.fromEntries(Object.entries(block.arguments ?? {}).reverse())});
const SUGAR = `${['o', 'r'].map(name => `const ${name} = stage.variable("${name}", 0);`).join('\n')}
when.flagclicked(() => {
    r = o.map((item, index) => item * 2);
    r = o.reduce((acc, item, index) => acc - item, 0);
    r = o.some((item, index) => index > item);
    r = o.find((item, index) => item > index);
    o.sort((a, b) => a - b);
    for (const [key, value] of Object.entries(o)) {
        r = key;
    }
});`;
test('callback sugar binds the same parameter slots whatever order the extension lists its arguments in', () => {
    const shipped = compileOk(SUGAR, marketSchema(market.blocks));
    const reordered = compileOk(SUGAR, marketSchema(market.blocks.map(block =>
        CALLBACK_BLOCKS.includes(block.opcode) ? withKeysReversed(block) : block)));
    assert.deepEqual(scriptsOf(reordered), scriptsOf(shipped));
    // 不只是两边一样，还得是对的：map 的第一个形参是「当前项」那个槽，reduce 的第一个是累计值
    const find = suffix => Object.values(shipped).find(block => block.opcode === `${market.id}_${suffix}`);
    const slotOpcode = (block, name) => shipped[block.inputs[name].block].opcode;
    const bodyOpcode = (block, body, name) => shipped[shipped[block.inputs[body].block].inputs[name].block].opcode;
    const map = find('mapList');
    assert.equal(bodyOpcode(map, 'EXP', 'NUM1'), slotOpcode(map, 'ITEM'));
    const reduce = find('reduceList');
    assert.equal(bodyOpcode(reduce, 'EXP', 'NUM1'), slotOpcode(reduce, 'ACC'));
    assert.equal(bodyOpcode(reduce, 'EXP', 'NUM2'), slotOpcode(reduce, 'ITEM'));
    const some = find('someAll');
    assert.equal(bodyOpcode(some, 'CONDITION', 'OPERAND1'), slotOpcode(some, 'IDX'));
    assert.equal(bodyOpcode(some, 'CONDITION', 'OPERAND2'), slotOpcode(some, 'ITEM'));
});

console.log(`Extension signatures: ${Object.keys(english).length} built-in extension entries identical in zh-cn and en` +
    `${notLoaded.length ? ` (not loaded here: ${notLoaded.join(', ')})` : ''}, label order ignored, callback sugar pinned`);
// 有的内置扩展装上之后留着定时器（视频侦测的轮询），不主动退出进程不会结束
process.exit(0);
