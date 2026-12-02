// 可变输入组（扩展积木的 ➕➖ 参数、核心的多操作数 / elif）与 hat 参数椭圆：编译、打印、往返无损。
//
//   node src/dsl/__tests__/variadic-hat.mjs
//
// 约定：DSL 永远是双向无损的 —— 积木 → DSL → 积木，结构完全一致，带底（baseBlocks）和不带底、blocks 和 js 两种
// 风格都要过。扩展积木用真实的 schema：装上场景扩展（gandiScene）、从 runtime._blockInfo 取 getInfo()，
// 走和编辑器同一段 exportSchema，不手写桩。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const built = await build({entryPoints: [path.join(here, '../index.ts'), path.join(here, '../layout.ts')],
    outdir: path.join(here, '__bundle__'), bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const load = async file => import(`data:text/javascript;base64,${Buffer.from(file.contents).toString('base64')}`);
const {compileDsl, printDsl, parseDsl, exportSchema, getBlocksHelp} = await load(built.outputFiles.find(file => file.path.endsWith('index.js')));
const {measureStack} = await load(built.outputFiles.find(file => file.path.endsWith('layout.js')));
const require = createRequire(import.meta.url);
process.env.SCRATCH_VM_ROOT ??= path.resolve(here, '../../../../vm');
const makeVM = require(path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/make-test-vm'));
const coreSchema = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));

// ---- 真实 schema：场景扩展的 getInfo()（已被 VM 摊平出 expandable 规格） ----
const vm = makeVM();
await vm.loadProject(fs.readFileSync(path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/default.sb3')));
await vm.extensionManager.loadExtensionURL('gandiScene');
const extensions = vm.runtime._blockInfo.map(category => ({id: category.id,
    blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo,
    version: category.version, url: category.url}));
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};
const schema = {...coreSchema, ...exportSchema(emptyBlockly, extensions)};

/** 与 id 无关的积木结构（按遍历顺序编号），mutation 原样比 */
const canon = blocks => {
    const seen = new Map();
    const tops = Object.values(blocks).filter(b => b.topLevel && !b.shadow)
        .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0) || a.opcode.localeCompare(b.opcode));
    const walk = id => {
        if (!id || !blocks[id]) return null;
        if (seen.has(id)) return `#${seen.get(id)}`;
        seen.set(id, seen.size);
        const b = blocks[id];
        return {op: b.opcode, shadow: !!b.shadow,
            fields: Object.fromEntries(Object.entries(b.fields).sort().map(([k, f]) => [k, String(f.value)])),
            inputs: Object.fromEntries(Object.entries(b.inputs).sort().map(([k, i]) =>
                [k, {block: walk(i.block), shadow: i.shadow === i.block ? '=' : i.shadow ? 'covered' : null}])),
            ...(b.mutation ? {mutation: JSON.stringify(b.mutation)} : {}), next: walk(b.next)};
    };
    return tops.map(top => walk(top.id));
};
const compileOk = (source, options = {}) => {
    const result = compileDsl(source, {schema, autoLayout: false, ...options});
    assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
    return result;
};
const codes = (source, options = {}) => compileDsl(source, {schema, autoLayout: false, ...options}).diagnostics;
const print = (blocks, style) => printDsl(blocks, false, {}, {}, schema, {}, {style});
const byOpcode = (blocks, opcode) => Object.values(blocks).filter(block => block.opcode === opcode);
const one = (blocks, opcode) => {
    const found = byOpcode(blocks, opcode);
    assert.equal(found.length, 1, `${opcode} x${found.length}`);
    return found[0];
};
const literal = (blocks, block, input) => Object.values(blocks[block.inputs[input].block].fields)[0].value;
const STYLES = ['js', 'blocks'];
/** 往返：不带底（只靠文字）、带底（原积木表当底，必须一字不差）、再打印一次文字不变 */
const roundTrip = (blocks, label = '') => {
    for (const style of STYLES) {
        const text = print(blocks, style);
        const fresh = compileOk(text);
        assert.deepEqual(canon(fresh.blocks), canon(blocks), `${label} [${style}] text-only\n${text}`);
        assert.equal(print(fresh.blocks, style), text, `${label} [${style}] reprint`);
        const based = compileOk(text, {baseBlocks: blocks});
        assert.deepEqual(based.blocks, blocks, `${label} [${style}] with base\n${text}`);
    }
};
const roundTripSource = (source, label = source) => {
    const result = compileOk(source);
    roundTrip(result.blocks, label);
    return result;
};

// ======================= 1. schema：可变输入组与 hat 参数 =======================
{
    const params = schema.gandiScene_switchToWithParams;
    assert.deepEqual(params.parameters, ['SCENE'], 'start slots are not fixed parameters');
    assert.equal(params.variadic.length, 1);
    const group = params.variadic[0];
    assert.deepEqual(group.slots.map(slot => slot.name), ['KEY', 'VALUE']);
    assert.deepEqual([group.min, group.max, group.start, group.compact], [0, 12, 1, true]);
    assert.deepEqual(group.mutation, {count: 'items', prefix: 'KEY,VALUE'});
    const hat = schema.gandiScene_whenSceneStartsWithParams;
    assert.equal(hat.variadic[0].rename, true);
    assert.equal(hat.variadic[0].slots[0].hatParam, true);
    assert.deepEqual(hat.parameters, []);
    assert.equal(schema.gandiScene_whenSceneMessage.inputs.DATA.hatParam, true);
    assert.equal(schema.gandiScene_whenSceneMessage.inputs.DATA.defaultValue, 'DATA', 'the oval shows its placeholder name');
    assert.deepEqual(schema.gandiScene_runScenes.variadic[0].slots.map(slot => slot.name), ['SCENE']);
    assert.equal(schema.gandiScene_runScenes.variadic[0].start, 2);
    // 随包的 core-schema.json 已带 variadic（exportSchema 把 dynamic.ts 的 CORE_VARIADIC 写进去）；可变槽类型要和固定槽一致
    assert.deepEqual(schema.operator_arithmetic.variadic[0].slots.map(slot => [slot.name, slot.type]), [['NUM', 'string']]);
    assert.deepEqual(schema.operator_logic.variadic[0].slots.map(slot => [slot.name, slot.type]), [['OPERAND', 'boolean']]);
    // 阈值是数字框（积木栏里有两份 event_whengreaterthan，测试用 Extensions 分类那份是 hat 参数椭圆，生成器只认第一份）
    assert.equal(schema.event_whengreaterthan.inputs.VALUE.shadowOpcode, 'math_number');
    assert.notEqual(schema.event_whengreaterthan.inputs.VALUE.hatParam, true);
    assert.equal(coreSchema.event_whengreaterthan.inputs.VALUE.shadowOpcode, 'math_number', 'shipped core-schema.json');
}

// ======================= 2. 场景参数：0 / 1 / 2 / 多对往返 =======================
{
    // 省略 = {} = 0 对：写 items=0，不留两个空槽
    for (const source of ['gandiScene.switchToWithParams("main");', 'gandiScene.switchToWithParams("main", {});']) {
        const result = compileOk(source);
        const block = one(result.blocks, 'gandiScene_switchToWithParams');
        assert.deepEqual(block.mutation, {tagName: 'mutation', children: [], items: '0', prefix: 'KEY,VALUE'});
        assert.deepEqual(Object.keys(block.inputs), ['SCENE']);
        roundTrip(result.blocks, source);
        assert.match(print(result.blocks, 'js'), /switchToWithParams\("main", \{\}\)/);
    }
    // 1 对、2 对：键名即参数名
    const two = compileOk('gandiScene.switchToWithParams("main", {关卡: 1, 难度: 2});');
    const twoBlock = one(two.blocks, 'gandiScene_switchToWithParams');
    assert.deepEqual(twoBlock.mutation, {tagName: 'mutation', children: [], items: '2', prefix: 'KEY,VALUE'});
    assert.deepEqual(Object.keys(twoBlock.inputs).sort(), ['KEY1', 'KEY2', 'SCENE', 'VALUE1', 'VALUE2']);
    assert.equal(literal(two.blocks, twoBlock, 'KEY1'), '关卡');
    assert.equal(literal(two.blocks, twoBlock, 'VALUE2'), '2');
    assert.equal(print(two.blocks, 'js').trim(), 'gandiScene.switchToWithParams("main", { 关卡: "1", 难度: "2" });');
    roundTrip(two.blocks, 'two pairs');
    roundTripSource('gandiScene.switchToWithParams("main", {level: 1});', 'one pair');
    // 键不是合法标识符：字符串键；数字样的键（JS 对象会重排）、重名的键、非字面量的键：元组数组
    roundTripSource('gandiScene.switchToWithParams("main", {"关 卡": 1, "b-c": "x"});', 'quoted keys');
    const numeric = roundTripSource('gandiScene.switchToWithParams("main", [["b", 1], ["2", 2], ["1", 3]]);', 'numeric keys');
    assert.match(print(numeric.blocks, 'js'), /\[\["b", "1"\], \["2", "2"\], \["1", "3"\]\]/);
    assert.deepEqual(['KEY1', 'KEY2', 'KEY3'].map(name => literal(numeric.blocks, one(numeric.blocks, 'gandiScene_switchToWithParams'), name)),
        ['b', '2', '1'], 'order is kept even for index-like keys');
    const duplicate = roundTripSource('gandiScene.switchToWithParams("main", [["a", 1], ["a", 2]]);', 'duplicate keys');
    assert.match(print(duplicate.blocks, 'js'), /\[\["a", "1"\], \["a", "2"\]\]/);
    const computed = roundTripSource('gandiScene.switchToWithParams("main", [[sensing.answer(), looks.size()]]);', 'reporter key');
    assert.match(print(computed.blocks, 'js'), /\[\[sensing\.answer\(\), looks\.size\(\)\]\]/);
    roundTripSource('gandiScene.switchToWithParams("main", {typed: 1, opcode: 2, reference: 3, empty: 4});', 'reserved-looking keys');
    // 空着的输入（_）和没有输入记录（null）分得开
    roundTripSource('gandiScene.switchToWithParams("main", [["a", _], ["b", null]]);', 'empty and absent values');
    // 一个槽的组：数组
    const runs = roundTripSource('gandiScene.runScenes(["a", "b", "c"]);');
    assert.deepEqual(one(runs.blocks, 'gandiScene_runScenes').mutation, {tagName: 'mutation', children: [], items: '3', prefix: 'SCENE'});
    assert.match(print(runs.blocks, 'js'), /runScenes\(\["a", "b", "c"\]\)/);
    // 上下限
    assert.equal(codes('gandiScene.runScenes([]);')[0].code, 'E_DYNAMIC_LIMIT');
    assert.equal(codes(`gandiScene.switchToWithParams("main", {${Array.from({length: 13}, (_, i) => `k${i}: ${i}`).join(', ')}});`)[0].code,
        'E_VARIADIC_LIMIT');
    assert.equal(codes('gandiScene.runScenes("a");')[0].code, 'E_SLOT_TYPE');
    // 具名写法（底层）：槽数从槽名推；起始槽数不写 mutation，多于起始槽数写
    const rawStart = compileOk('gandiScene.switchToWithParams({SCENE: "x", KEY1: "a", VALUE1: 1});');
    assert.equal(one(rawStart.blocks, 'gandiScene_switchToWithParams').mutation, undefined);
    roundTrip(rawStart.blocks, 'named start-state block without mutation');
    const rawMore = compileOk('gandiScene.switchToWithParams({SCENE: "x", KEY1: "a", VALUE1: 1, KEY2: "b", VALUE2: 2});');
    assert.equal(one(rawMore.blocks, 'gandiScene_switchToWithParams').mutation.items, '2');
    // 带底改槽数：2 对 → 1 对 → 3 对，不留孤儿输入，没动的积木 id 不变
    let current = two;
    const editSource = pairs => `@at(0, 0)\ngandiScene.switchToWithParams("main", {${pairs.map(([k, v]) => `${k}: ${v}`).join(', ')}});`;
    const shrink = compileOk(editSource([['关卡', 1]]), {baseBlocks: current.blocks});
    const shrunk = one(shrink.blocks, 'gandiScene_switchToWithParams');
    assert.equal(shrunk.mutation.items, '1');
    assert.deepEqual(Object.keys(shrunk.inputs).sort(), ['KEY1', 'SCENE', 'VALUE1']);
    assert.equal(shrunk.id, twoBlock.id);
    assert.equal(shrunk.inputs.KEY1.block, twoBlock.inputs.KEY1.block, 'kept slot keeps its input block');
    assert.equal(Object.values(shrink.blocks).filter(block => block.opcode === 'text').length, 2, 'removed slot leaves no blocks behind');
    current = compileOk(editSource([['关卡', 1], ['难度', 2], ['血量', 100]]), {baseBlocks: shrink.blocks});
    assert.equal(one(current.blocks, 'gandiScene_switchToWithParams').mutation.items, '3');
    roundTrip(current.blocks, 'three pairs after edits');
    // 编辑器里存下来的样子（带 items / prefix 的 mutation）→ 打印 → 编译，和原样一致
    const editorShaped = JSON.parse(JSON.stringify(two.blocks));
    for (const style of STYLES) {
        assert.deepEqual(compileOk(print(editorShaped, style), {baseBlocks: editorShaped}).blocks, editorShaped);
    }
}

// ======================= 3. 用 VM 验：mutation 与输入一致、存盘重读不丢 =======================
{
    const sprite = vm.runtime.targets.find(target => !target.isStage && target.isOriginal);
    const source = `@at(10, 10)
gandiScene.switchToWithParams("main", {关卡: 1, 难度: 2});
@at(10, 200)
gandiScene.whenSceneStartsWithParams((level, 难度) => {
    looks.say(level);
    looks.say(难度);
});
@at(10, 400)
gandiScene.switchToWithParams("main");
@at(10, 600)
gandiScene.whenSceneMessage("m", (payload) => { looks.say(payload); });`;
    const result = compileOk(source);
    for (const block of Object.values(result.blocks)) sprite.blocks.createBlock(block);
    const switchBlocks = byOpcode(sprite.blocks._blocks, 'gandiScene_switchToWithParams');
    const wide = switchBlocks.find(block => block.mutation.items === '2');
    const xml = sprite.blocks.blockToXML(wide.id);
    assert.match(xml, /<mutation[^>]*items="2"[^>]*prefix="KEY,VALUE"|<mutation[^>]*prefix="KEY,VALUE"[^>]*items="2"/);
    for (const name of ['KEY1', 'VALUE1', 'KEY2', 'VALUE2']) assert.match(xml, new RegExp(`<value name="${name}">`));
    assert.doesNotMatch(xml, /name="KEY3"/);
    const empty = switchBlocks.find(block => block.mutation.items === '0');
    assert.doesNotMatch(sprite.blocks.blockToXML(empty.id), /name="KEY1"/);
    const hat = byOpcode(sprite.blocks._blocks, 'gandiScene_whenSceneStartsWithParams')[0];
    const hatXml = sprite.blocks.blockToXML(hat.id);
    assert.match(hatXml, /<value name="PARAM1"><shadow[^>]*type="ccw_hat_parameter"[^>]*><field name="VALUE">level<\/field>/);
    assert.match(hatXml, /<value name="PARAM2"><shadow[^>]*type="ccw_hat_parameter"[^>]*><field name="VALUE">难度<\/field>/);
    // VM 里读回来的表 → 打印 → 编译，和 VM 里的一模一样（编辑器写下来的就是这个形态）
    const fromVm = JSON.parse(JSON.stringify(sprite.blocks._blocks));
    for (const style of STYLES) {
        const text = print(fromVm, style);
        assert.deepEqual(canon(compileOk(text).blocks), canon(fromVm), `VM table [${style}]\n${text}`);
        assert.deepEqual(compileOk(text, {baseBlocks: fromVm}).blocks, fromVm, `VM table with base [${style}]`);
    }
    // 存盘、重装：槽和 mutation 都在
    const archive = await vm.saveProjectSb3('nodebuffer');
    const reloaded = makeVM();
    await reloaded.loadProject(archive);
    const loaded = reloaded.runtime.targets.find(target => !target.isStage && target.isOriginal).blocks._blocks;
    const loadedHat = Object.values(loaded).find(block => block.opcode === 'gandiScene_whenSceneStartsWithParams');
    assert.equal(loadedHat.mutation.items, '2');
    assert.ok(loadedHat.inputs.PARAM1 && loadedHat.inputs.PARAM2 && !loadedHat.inputs.PARAM3);
    assert.equal(Object.values(loaded).find(block => block.opcode === 'gandiScene_switchToWithParams' &&
        block.mutation?.items === '0').inputs.KEY1, undefined);
    reloaded.quit();
}

// ======================= 4. hat 参数 =======================
{
    // 可改名的槽：形参名就是椭圆里的字（运行时按名字取值）；体内引用是一块 ccw_hat_parameter
    const result = compileOk(`gandiScene.whenSceneStartsWithParams((level, 难度) => {
    looks.say(level);
    looks.say(难度 + 1);
});`);
    const hat = one(result.blocks, 'gandiScene_whenSceneStartsWithParams');
    assert.deepEqual(hat.mutation, {tagName: 'mutation', children: [], items: '2', prefix: 'PARAM'});
    assert.equal(result.blocks[hat.inputs.PARAM1.block].opcode, 'ccw_hat_parameter');
    assert.equal(result.blocks[hat.inputs.PARAM1.block].shadow, true);
    assert.equal(result.blocks[hat.inputs.PARAM1.block].fields.VALUE.value, 'level');
    assert.equal(result.blocks[hat.inputs.PARAM2.block].fields.VALUE.value, '难度');
    const references = byOpcode(result.blocks, 'ccw_hat_parameter').filter(block => !block.shadow);
    assert.deepEqual(references.map(block => block.fields.VALUE.value).sort(), ['level', '难度']);
    assert.equal(byOpcode(result.blocks, 'argument_reporter_string_number').length, 0, 'not a procedure parameter reporter');
    assert.equal(print(result.blocks, 'js').trim(), `gandiScene.whenSceneStartsWithParams((level, 难度) => {
    looks.say(level);
    looks.say(难度 + 1);
});`);
    roundTrip(result.blocks, 'rename group');
    // 形参个数决定槽数（0 个也写 items=0）
    const none = compileOk('gandiScene.whenSceneStartsWithParams(() => { looks.say("x"); });');
    assert.equal(one(none.blocks, 'gandiScene_whenSceneStartsWithParams').mutation.items, '0');
    roundTrip(none.blocks, 'zero params');
    assert.equal(codes(`gandiScene.whenSceneStartsWithParams((${Array.from({length: 9}, (_, i) => `p${i}`).join(', ')}) => {});`)[0].code,
        'E_VARIADIC_LIMIT');
    // 不可改名的静态槽：形参只是 DSL 里的别名，椭圆里的字仍是默认占位名（改名会让运行时读成空串）
    const fixed = compileOk('gandiScene.whenSceneMessage("m", (payload) => { looks.say(payload); });');
    const message = one(fixed.blocks, 'gandiScene_whenSceneMessage');
    assert.equal(fixed.blocks[message.inputs.DATA.block].fields.VALUE.value, 'DATA');
    assert.equal(fixed.blocks[message.inputs.DATA.block].opcode, 'ccw_hat_parameter');
    assert.deepEqual(byOpcode(fixed.blocks, 'ccw_hat_parameter').filter(block => !block.shadow).map(block => block.fields.VALUE.value), ['DATA']);
    assert.equal(print(fixed.blocks, 'js').trim(), 'gandiScene.whenSceneMessage("m", (DATA) => {\n    looks.say(DATA);\n});',
        'printed alias is the real name');
    roundTrip(fixed.blocks, 'static hat parameter');
    // 形参比槽多：报错并列出槽
    const extra = codes('gandiScene.whenSceneMessage("m", (a, b) => { looks.say(a); });');
    assert.equal(extra[0].code, 'E_HAT_PARAMS');
    assert.match(extra[0].fix, /DATA/);
    // 不需要的参数省略：没写的静态槽用默认名补全，shadow 一定在
    const omitted = compileOk('gandiScene.whenSceneMessage("m", () => { looks.say("x"); });');
    assert.equal(omitted.blocks[one(omitted.blocks, 'gandiScene_whenSceneMessage').inputs.DATA.block].fields.VALUE.value, 'DATA');
    // 老写法仍能编：位置字符串、体内 ccw.hat_parameter("x")
    const legacy = compileOk('gandiScene.whenSceneMessage("m", "DATA", () => { looks.say(ccw.hat_parameter("DATA")); });');
    assert.deepEqual(canon(legacy.blocks), canon(fixed.blocks));
    const legacyGroup = compileOk('gandiScene.whenSceneStartsWithParams(["a", "b"], () => { looks.say(ccw.hat_parameter("a")); });');
    assert.equal(one(legacyGroup.blocks, 'gandiScene_whenSceneStartsWithParams').mutation.items, '2');
    // 椭圆是 hat 之外的作用域不存在：未定义的标识符报 E_UNKNOWN_VAR，提示这个 hat 声明了什么，位置在引用处
    const unknown = codes(`gandiScene.whenSceneStartsWithParams((level) => {
    looks.say(
        nope);
});`);
    assert.equal(unknown[0].code, 'E_UNKNOWN_VAR');
    assert.match(unknown[0].fix, /level/);
    assert.deepEqual([unknown[0].line, unknown[0].column], [3, 9]);
    // 形参不继承给别的脚本
    assert.equal(codes(`gandiScene.whenSceneStartsWithParams((level) => { looks.say(level); });
@at(0, 300)
when.flagclicked(() => { looks.say(level); });`)[0].code, 'E_UNKNOWN_VAR');
    // 形参不能被赋值
    assert.equal(codes('const v = sprite.variable("v", 0);\ngandiScene.whenSceneStartsWithParams((level) => { v = 1; level = 2; });')[0].code,
        'E_ASSIGN_PARAM');
    // 没有参数椭圆的 hat 写了形参：说清楚
    const noParams = codes('when.flagclicked((x) => { looks.say(x); });');
    assert.equal(noParams[0].code, 'E_HAT_PARAMS');
    assert.match(noParams[0].message, /has no parameters/);
    // 非 hat 积木的回调不能带形参
    assert.equal(codes('control.repeat(3, (i) => {});')[0].code, 'E_JS_EXPR');

    // ---- 打印回退：名字写不成标识符 / 重名 / 和变量冲突 / 不是标准椭圆 ----
    const spaced = compileOk('gandiScene.whenSceneStartsWithParams(["my level", "b"], () => { looks.say(ccw.hat_parameter("my level")); });');
    assert.match(print(spaced.blocks, 'js'), /whenSceneStartsWithParams\(\["my level", "b"\], \(\) => \{\n {4}looks\.say\(ccw\.hat_parameter\("my level"\)\);/);
    roundTrip(spaced.blocks, 'unprintable parameter name');
    // 形参和变量同名：变量先出现在前面的脚本里（已经叫 level）→ 这个 hat 退回名字数组；
    // 变量只在这个 hat 体里用 → 形参先占名字，变量改叫 level2，两条路都能编回同一份积木
    const clash = compileOk(`const level = sprite.variable("level", 0);
@at(0, 0)
when.flagclicked(() => { level = 1; });
@at(0, 300)
gandiScene.whenSceneStartsWithParams(["level"], () => { looks.say(level); looks.say(ccw.hat_parameter("level")); });`);
    for (const style of STYLES) {
        const clashText = print(clash.blocks, style);
        assert.match(clashText, /whenSceneStartsWithParams\(\["level"\]/, 'a parameter named like a printed variable stays a name list');
        assert.deepEqual(canon(compileOk(clashText).blocks), canon(clash.blocks), `variable and parameter clash [${style}]`);
    }
    const lazy = compileOk(`const level = sprite.variable("level", 0);
gandiScene.whenSceneStartsWithParams((level2) => { level = 1; looks.say(level); looks.say(level2); });`);
    const lazyText = print(lazy.blocks, 'js');
    assert.match(lazyText, /whenSceneStartsWithParams\(\(level2\) =>/);
    assert.deepEqual(canon(compileOk(lazyText).blocks), canon(lazy.blocks));
    const renamed = compileOk(`const level = sprite.variable("level", 0);
gandiScene.whenSceneStartsWithParams((level2) => { level = 1; looks.say(level2); });`);
    {
        // 椭圆叫 level、变量也叫 level：打印时变量让位
        const same = compileOk(`gandiScene.whenSceneStartsWithParams((level) => { looks.say(level); });
@at(0, 300)
when.flagclicked(() => { data.set("level", 1); });`, {variables: {self: {level: {id: 'V1', type: 'variable'}}, stage: {}}});
        const sameText = print(same.blocks, 'js');
        assert.match(sameText, /\(level\) =>/);
        assert.match(sameText, /level2 = 1/);
        assert.deepEqual(canon(compileOk(sameText).blocks), canon(same.blocks));
    }
    {
        // 同一页里 hat 形参、define 形参、变量三者同名：变量标识符让位，真名留在声明里；两种风格往返无损
        const triple = compileOk(`const level = sprite.variable("level", 0);
@at(0, 0)
gandiScene.whenSceneStartsWithParams((level2) => { level = level2; looks.say(level2); });
@at(0, 300)
define("f %n", (level) => { looks.say(level); data.set(level, level); });
@at(0, 600)
when.flagclicked(() => { looks.say(level); });`);
        // 自制积木的参数 id 每次编译都重新生成（这份 canon 不换算），按文字比：再编再打印必须一字不差
        for (const style of STYLES) {
            const styled = print(triple.blocks, style);
            assert.equal(print(compileOk(styled).blocks, style), styled, `hat / define parameter and variable share a name [${style}]`);
        }
        const text = print(triple.blocks, 'js');
        assert.match(text, /define\("f %n", \(level\) =>/, 'the define parameter keeps its name');
        assert.match(text, /const level\d = sprite\.variable\("level", 0\);/, 'the variable identifier moved, the real name stayed');
        // 以 hat 形参名 level 写的页：形参 level、变量改名
        const direct = compileOk(`const level = sprite.variable("level", 0);
gandiScene.whenSceneStartsWithParams((level2) => { looks.say(level2); });
define("g %n", (level) => { data.set(level, level); });`);
        for (const style of STYLES) {
            const styled = print(direct.blocks, style);
            assert.equal(print(compileOk(styled).blocks, style), styled, `define parameter named like a variable [${style}]`);
        }
    }
    assert.ok(renamed);
    // 体内引用别处的椭圆（没对上这个 hat 的名字）保留 ccw.hat_parameter("x")
    const stray = compileOk(`gandiScene.whenSceneStartsWithParams((level) => { looks.say(ccw.hat_parameter("other")); looks.say(level); });`);
    assert.match(print(stray.blocks, 'js'), /ccw\.hat_parameter\("other"\)/);
    assert.match(print(stray.blocks, 'js'), /looks\.say\(level\)/);
    roundTrip(stray.blocks, 'stray oval');
    // 半成品：不带 mutation 的 hat（老 DSL 写出来的），读 / 写不动它
    const bare = compileOk('gandiScene.whenSceneStartsWithParams({}, () => { looks.say("x"); });');
    assert.equal(one(bare.blocks, 'gandiScene_whenSceneStartsWithParams').mutation, undefined);
    assert.match(print(bare.blocks, 'js'), /whenSceneStartsWithParams\(\{\}, \(\) => \{/, 'named form with the callback outside the braces');
    roundTrip(bare.blocks, 'hat without mutation');
    // 打印：具名形式的 hat 回调写在 {} 外面，是合法 DSL
    const namedHat = compileOk('gandiScene.whenSceneStartsWithParams({PARAM1: "a", PARAM2: "b"}, () => { looks.say("x"); });');
    assert.equal(one(namedHat.blocks, 'gandiScene_whenSceneStartsWithParams').mutation.items, '2');

    // ---- 带底编辑：影子不被降级成 text ----
    const first = compileOk(`@at(0, 0)
gandiScene.whenSceneStartsWithParams((level, 难度) => { looks.say(level); });`);
    const edited = compileOk(`@at(0, 0)
gandiScene.whenSceneStartsWithParams((level, 难度) => { looks.say(level); looks.say(难度); });`, {baseBlocks: first.blocks});
    const editedHat = one(edited.blocks, 'gandiScene_whenSceneStartsWithParams');
    assert.equal(editedHat.id, one(first.blocks, 'gandiScene_whenSceneStartsWithParams').id);
    assert.equal(edited.blocks[editedHat.inputs.PARAM1.block].opcode, 'ccw_hat_parameter');
    assert.equal(editedHat.inputs.PARAM1.block, one(first.blocks, 'gandiScene_whenSceneStartsWithParams').inputs.PARAM1.block, 'oval keeps its block id');
    roundTrip(edited.blocks, 'edited hat');
    // schema 不认识这个槽（老的 schema 没有 PARAM 组）：沿用已有影子的 opcode，不悄悄换成 text
    const stale = {...schema, gandiScene_whenSceneStartsWithParams: {...schema.gandiScene_whenSceneStartsWithParams, variadic: undefined}};
    const staleEdit = compileDsl(`@at(0, 0)
gandiScene.whenSceneStartsWithParams({PARAM1: "level", PARAM2: "难度"}, () => { looks.say(ccw.hat_parameter("level")); });`,
    {schema: stale, autoLayout: false, baseBlocks: first.blocks});
    assert.deepEqual(staleEdit.diagnostics, []);
    const staleHat = one(staleEdit.blocks, 'gandiScene_whenSceneStartsWithParams');
    assert.equal(staleEdit.blocks[staleHat.inputs.PARAM1.block].opcode, 'ccw_hat_parameter');
    assert.equal(staleHat.inputs.PARAM1.block, one(first.blocks, 'gandiScene_whenSceneStartsWithParams').inputs.PARAM1.block);
    assert.equal(staleEdit.blocks[staleHat.inputs.PARAM2.block].opcode, 'ccw_hat_parameter');

    // ---- 社区扩展里真实的带参数 hat（wit_cat/Interpreter 的 response、
    //      kukemc/WebHook 的 webHookRequestCompleted）：静态参数槽，固定参数夹在椭圆前面 ----
    {
        const community = {...schema, ...exportSchema(emptyBlockly, [
            {id: 'WitCatInterpreter', blocks: [{opcode: 'response', blockType: 'hat',
                text: '当响应 [func] 参数 [params] 状态 [code] 返回 [values]',
                arguments: {func: {type: 'string', defaultValue: 'print'}, params: {type: 'ccw_hat_parameter'},
                    code: {type: 'ccw_hat_parameter'}, values: {type: 'ccw_hat_parameter'}}}]},
            {id: 'kukemcWebhook', blocks: [{opcode: 'webHookRequestCompleted', blockType: 'hat', text: '请求完成 [STATUS]',
                arguments: {STATUS: {type: 'ccw_hat_parameter'}}}]}])};
        const communityCompile = source => {
            const compiled = compileDsl(source, {schema: community, autoLayout: false});
            assert.deepEqual(compiled.diagnostics, [], source);
            return compiled;
        };
        const names = result => {
            const hat = Object.values(result.blocks).find(block => block.topLevel);
            return ['params', 'code', 'values', 'STATUS'].filter(name => hat.inputs[name])
                .map(name => [name, result.blocks[hat.inputs[name].block].fields.VALUE.value]);
        };
        const response = communityCompile(`WitCatInterpreter.response("print", (params, code, values) => {
    looks.say(params);
    looks.say(code + values);
});`);
        assert.deepEqual(names(response), [['params', 'params'], ['code', 'code'], ['values', 'values']]);
        assert.deepEqual(byOpcode(response.blocks, 'ccw_hat_parameter').filter(block => !block.shadow)
            .map(block => block.fields.VALUE.value).sort(), ['code', 'params', 'values']);
        for (const style of STYLES) {
            const text = printDsl(response.blocks, false, {}, {}, community, {}, {style});
            assert.match(text, /^WitCatInterpreter\.response\("print", \(params, code, values\) => \{/);
            assert.deepEqual(canon(compileDsl(text, {schema: community, autoLayout: false}).blocks), canon(response.blocks));
            assert.deepEqual(compileDsl(text, {schema: community, autoLayout: false, baseBlocks: response.blocks}).blocks, response.blocks);
        }
        // 别名只是 DSL 里的叫法：椭圆里的字仍是占位名；少写的参数用默认名补全
        const aliased = communityCompile('WitCatInterpreter.response("print", (a, b) => { looks.say(b); });');
        assert.deepEqual(names(aliased), [['params', 'params'], ['code', 'code'], ['values', 'values']]);
        assert.deepEqual(byOpcode(aliased.blocks, 'ccw_hat_parameter').filter(block => !block.shadow).map(block => block.fields.VALUE.value), ['code']);
        assert.match(printDsl(aliased.blocks, false, {}, {}, community, {}, {style: 'js'}), /\(params, code, values\) => \{\n {4}looks\.say\(code\);/);
        // 老写法：椭圆名按位置写成字符串
        const old = communityCompile('WitCatInterpreter.response("print", "params", "code", "values", () => { looks.say(ccw.hat_parameter("code")); });');
        assert.equal(JSON.stringify(canon(old.blocks).length), '1');
        assert.deepEqual(names(old), [['params', 'params'], ['code', 'code'], ['values', 'values']]);
        // 椭圆里的字不是默认名（被谁改过）：不能写成形参，退回位置字符串，往返照样无损
        const renamed = JSON.parse(JSON.stringify(response.blocks));
        const renamedHat = Object.values(renamed).find(block => block.topLevel);
        renamed[renamedHat.inputs.code.block].fields.VALUE.value = 'status code';
        for (const style of STYLES) {
            const text = printDsl(renamed, false, {}, {}, community, {}, {style});
            assert.match(text, /response\("print", "params", "status code", "values", \(\) => \{/);
            assert.deepEqual(canon(compileDsl(text, {schema: community, autoLayout: false}).blocks), canon(renamed));
        }
        const webhook = communityCompile('kukemcWebhook.webHookRequestCompleted((STATUS) => { looks.say(STATUS); });');
        assert.deepEqual(names(webhook), [['STATUS', 'STATUS']]);
        assert.match(printDsl(webhook.blocks, false, {}, {}, community, {}, {style: 'js'}), /webHookRequestCompleted\(\(STATUS\) => \{/);
    }

    // ---- 事件 whengreaterthan 的阈值是数字框（不是 hat 参数椭圆） ----
    const loud = compileOk('when.greaterthan("LOUDNESS", 10, () => { looks.say("loud"); });');
    const loudHat = one(loud.blocks, 'event_whengreaterthan');
    assert.equal(loud.blocks[loudHat.inputs.VALUE.block].opcode, 'math_number', 'a numeric threshold is a number box');
    assert.equal(loud.blocks[loudHat.inputs.VALUE.block].fields.NUM.value, '10');
    roundTrip(loud.blocks, 'whengreaterthan threshold');
    // 阈值省略：数字框默认值，不会冒出名叫 extra 的椭圆
    const timer = compileOk('when.greaterthan("TIMER", () => { looks.say("a"); });');
    const timerHat = one(timer.blocks, 'event_whengreaterthan');
    assert.ok(!byOpcode(timer.blocks, 'ccw_hat_parameter').length, 'no hat parameter oval for a threshold');
    assert.ok(!timerHat.inputs.VALUE || timer.blocks[timerHat.inputs.VALUE.block]?.opcode !== 'ccw_hat_parameter');
    roundTrip(timer.blocks, 'whengreaterthan default threshold');
    // 回调形参不是这个积木的东西：报错而不是造出椭圆
    assert.ok(codes('when.greaterthan("TIMER", (extra) => { looks.say(extra); });').some(d => d.code === 'E_HAT_PARAMS'));
    // 阈值是报告器：往返无损
    roundTripSource('when.greaterthan("TIMER", sensing.answer(), () => { looks.say("a"); });', 'whengreaterthan reporter');
    // 旧作品里编辑器直接做出来的 whengreaterthan（数字框影子，值带小数、负数）：带底一字不差、不带底结构一致
    for (const value of ['10', '0', '-3.5', '1e3']) {
        const hat = compileOk('when.greaterthan("LOUDNESS", 10, () => { looks.say("loud"); });').blocks;
        const head = one(hat, 'event_whengreaterthan');
        hat[head.inputs.VALUE.block].fields.NUM.value = value;
        roundTrip(hat, 'legacy whengreaterthan ' + value);
    }
}

// ======================= 5. 核心：多操作数 / 多分支 =======================
{
    const sum = compileOk('looks.say(operator.add(1, 2, 3, 4));');
    const arithmetic = one(sum.blocks, 'operator_arithmetic');
    assert.equal(arithmetic.mutation.items, '4');
    assert.deepEqual(['OP1', 'OP2', 'OP3'].map(name => arithmetic.fields[name].value), ['+', '+', '+']);
    assert.deepEqual(canon(sum.blocks), canon(compileOk('looks.say(operator.arithmetic(1, "+", 2, "+", 3, "+", 4));').blocks));
    roundTrip(sum.blocks, 'operator.add(a,b,c,d)');
    const mixed = roundTripSource('looks.say(operator.arithmetic(1, "+", 2, "-", 3, "*", 4));');
    assert.deepEqual(['OP1', 'OP2', 'OP3'].map(name => one(mixed.blocks, 'operator_arithmetic').fields[name].value), ['+', '-', '*']);
    // 两个操作数仍是普通的 operator_add
    assert.equal(byOpcode(compileOk('looks.say(operator.add(1, 2));').blocks, 'operator_add').length, 1);
    // 报错指到能用的写法
    const subtract = codes('looks.say(operator.subtract(1, 2, 3));')[0];
    assert.equal(subtract.code, 'E_UNKNOWN_ARG');
    assert.match(subtract.fix, /operator\.arithmetic\(a, "-", b, "-", c\)/);
    const ifElse = codes('control.if(sensing.mousedown(), () => {}, () => {});')[0];
    assert.equal(ifElse.code, 'E_UNKNOWN_ARG');
    assert.match(ifElse.fix, /control\.if_else/);
    assert.match(ifElse.fix, /several branches/);
    const named = codes('looks.say(operator.add({NUM1: 1, NUM2: 2, NUM3: 3}));')[0];
    assert.equal(named.code, 'E_UNKNOWN_ARG');
    assert.match(named.fix, /operator\.arithmetic/);
    // 多分支 if：位置写法和 elif 紧凑形态往返不变
    const branches = roundTripSource(`control.if(sensing.mousedown(), () => { looks.say("a"); },
    sensing.mousedown(), () => { looks.say("b"); }, sensing.mousedown(), () => { looks.say("c"); },
    () => { looks.say("else"); });`);
    const manyIf = one(branches.blocks, 'control_if');
    assert.deepEqual(manyIf.mutation, {tagName: 'mutation', children: [], elif: '2', base: 'control_if'});
    assert.deepEqual(Object.keys(manyIf.inputs).sort(), ['CONDITION', 'CONDITION2', 'CONDITION3', 'SUBSTACK', 'SUBSTACK2', 'SUBSTACK3', 'SUBSTACK4']);
    assert.match(print(branches.blocks, 'js'), /control\.if\(\{ CONDITION: /);
}

// ======================= 6. layout：多分支 if 的高度要算上 SUBSTACK3+ =======================
{
    const heightOf = source => {
        const result = compileOk(source);
        const root = Object.values(result.blocks).find(block => block.topLevel && !block.shadow);
        return measureStack(result.blocks, root.id).h;
    };
    const say = text => `() => { looks.say("${text}"); }`;
    const base = heightOf(`control.if_else({CONDITION: sensing.mousedown(), SUBSTACK: ${say('a')}, SUBSTACK2: ${say('else')}});`);
    const three = heightOf(`control.if({CONDITION: sensing.mousedown(), SUBSTACK: ${say('a')}, CONDITION2: sensing.mousedown(),
        SUBSTACK3: ${say('b')}, SUBSTACK2: ${say('else')}});`);
    const four = heightOf(`control.if({CONDITION: sensing.mousedown(), SUBSTACK: ${say('a')}, CONDITION2: sensing.mousedown(),
        SUBSTACK3: ${say('b')}, CONDITION3: sensing.mousedown(), SUBSTACK4: ${say('c')}, SUBSTACK2: ${say('else')}});`);
    assert.ok(three - base >= 32 + 24, `an elif branch adds a branch: ${base} -> ${three}`);
    assert.ok(four - three >= 32 + 24, `a second elif branch adds another: ${three} -> ${four}`);
    // 扩展里可增减的 C 口也算
    const callHeight = heightOf('looks.say("x");');
    assert.ok(callHeight < base);
}

// ======================= 7. 编译器小事 =======================
{
    // (a) 布尔槽里放变量：E_SLOT_TYPE 的 fix 写成显式比较，不自动补
    const bool = compileDsl('const v = sprite.variable("score", 0);\nif (v) { looks.say("x"); }', {schema, autoLayout: false});
    assert.equal(bool.diagnostics[0].code, 'E_SLOT_TYPE');
    assert.match(bool.diagnostics[0].fix, /score != 0/);
    assert.match(bool.diagnostics[0].fix, /JavaScript/);
    assert.equal(compileOk('const v = sprite.variable("score", 0);\nif (v != 0) { looks.say("x"); }').diagnostics.length, 0);
    const reporter = compileDsl('if (looks.size()) { looks.say("x"); }', {schema, autoLayout: false}).diagnostics[0];
    assert.equal(reporter.code, 'E_SLOT_TYPE');
    assert.match(reporter.fix, /!= 0/);
    // (b) 变量引用的诊断位置是引用处，不是 1:1
    const located = compileDsl(`const v = sprite.variable("v", 0);
when.flagclicked(() => {
    if (v) {}
});`, {schema, autoLayout: false}).diagnostics[0];
    assert.equal(located.code, 'E_SLOT_TYPE');
    assert.deepEqual([located.line, located.column], [3, 9]);
    // (c) 未知的裸调用指一条能写的路
    for (const [source, expected] of [['forever(() => {});', /while \(true\)/], ['sleep(1);', /wait\(seconds\)/],
        ['say("hi");', /looks\.say\(\.\.\.\)/]]) {
        const found = compileDsl(source, {schema, autoLayout: false}).diagnostics[0];
        assert.equal(found.code, 'E_UNKNOWN_BLOCK', source);
        assert.match(found.message, /^Unknown block @call:/);
        assert.match(found.fix, expected, source);
    }
    // (d) 变量与形参同名：字段位置按变量解析，值位置才按形参
    const same = compileOk(`const n = sprite.variable("n", 0);
define("f %n", (n) => {
    data.set(n, 5);
    data.change(n, 1);
    looks.say(n);
});`);
    const set = one(same.blocks, 'data_setvariableto');
    assert.match(set.fields.VARIABLE.id ?? '', /./, 'field points at the variable, not the parameter');
    assert.equal(set.fields.VARIABLE.value, 'n');
    assert.equal(set.fields.VARIABLE.variableType ?? '', '');
    const say = one(same.blocks, 'looks_say');
    assert.equal(same.blocks[say.inputs.MESSAGE.block].opcode, 'argument_reporter_string_number', 'values read the parameter');
    // 项目里已有的变量不用在本页声明；同名歧义要报、列出候选
    const existing = compileOk('data.set(score, 1); looks.say(score);', {variables: {stage: {score: {id: 'S1', type: 'variable'}}}});
    assert.equal(one(existing.blocks, 'data_setvariableto').fields.VARIABLE.id, 'S1');
    assert.equal(one(existing.blocks, 'data_variable').fields.VARIABLE.id, 'S1');
    const ambiguous = codes('looks.say(score);', {variables: {stage: {score: {id: 'S1', type: 'variable'}},
        self: {score: {id: 'S2', type: 'variable'}}}});
    assert.equal(ambiguous[0].code, 'E_AMBIGUOUS_VAR');
    assert.match(ambiguous[0].message, /sprite variable and stage variable/);
    assert.match(ambiguous[0].fix, /sprite\.variable\("score"\)/);
    assert.match(ambiguous[0].fix, /stage\.variable\("score"\)/);
    // 声明一份就消歧
    const resolved = compileOk('const score = stage.variable("score", 0);\nlooks.say(score);', {variables: {stage: {score: {id: 'S1', type: 'variable'}},
        self: {score: {id: 'S2', type: 'variable'}}}});
    assert.equal(one(resolved.blocks, 'data_variable').fields.VARIABLE.id, 'S1');
    const missing = codes('looks.say(nothere);', {variables: {stage: {score: 'S1'}}})[0];
    assert.equal(missing.code, 'E_UNKNOWN_VAR');
    assert.match(missing.fix, /sprite\.variable\("nothere", 0\)/);
}

// ======================= 8. 帮助里的示例也是真的 =======================
{
    const helps = getBlocksHelp('switchToWithParams', schema, 5);
    assert.ok(helps.length, 'help lists the block');
    const text = JSON.stringify(helps);
    assert.match(text, /switchToWithParams/);
    // 示例必须能编译
    for (const entry of getBlocksHelp('gandiScene', schema, 200)) {
        const example = entry.example;
        if (!example) continue;
        const diagnostics = codes(example);
        assert.deepEqual(diagnostics.filter(item => item.code !== 'E_UNKNOWN_VAR'), [], `${entry.opcode}\n${example}`);
    }
}

// ======================= 9. 评审补丁：逐槽类型 / items 沿用 / 超限诊断 / `_` 形参 / 悬空变量引用 =======================
{
    // 逐槽可选类型（expandable.types）：布尔槽没有 text 影子，类型字母 argtypes 带底保留、纯文本重编也写出来
    const {applyExpandable} = require(path.resolve(process.env.SCRATCH_VM_ROOT, 'src/extension-support/expandable-blocks.js'));
    const info = {id: 'syn', menus: {}};
    const block = {opcode: 'typed', blockType: 'command', text: 'typed [EXPAND]',
        expandable: {slot: [{name: 'V', type: 'string'}], types: ['s', 'n', 'b'], min: 0, max: 6, start: 1}};
    applyExpandable(block, info);
    const typedSchema = {...schema, ...exportSchema(emptyBlockly, [{id: 'syn', blocks: [block], menus: {}, version: '1'}])};
    const group = typedSchema.syn_typed.variadic[0];
    assert.deepEqual(group.types, ['s', 'n', 'b'], 'the declared per-slot types are read from the VM declaration');
    assert.equal(group.slots[0].typed, true);
    const typedOk = (source, options = {}) => {
        const result = compileDsl(source, {schema: typedSchema, autoLayout: false, ...options});
        assert.deepEqual(result.diagnostics, [], source);
        return result;
    };
    const fresh = typedOk('syn.typed(["a", num(5), 1 == 2]);');
    const typed = one(fresh.blocks, 'syn_typed');
    assert.equal(typed.mutation.argtypes, 'snb', 'letters follow what each slot holds');
    assert.equal(typed.inputs.V3.shadow, null, 'the Boolean slot has no text shadow');
    assert.equal(fresh.blocks[typed.inputs.V2.block].opcode, 'math_number');
    // 编辑器做出来的那种积木：带底一字不差，纯文本重编结构一致
    for (const style of STYLES) {
        const text = printDsl(fresh.blocks, false, {}, {}, typedSchema, {}, {style});
        assert.deepEqual(typedOk(text, {baseBlocks: fresh.blocks}).blocks, fresh.blocks, `typed with base [${style}]\n${text}`);
        assert.deepEqual(canon(typedOk(text).blocks), canon(fresh.blocks), `typed text-only [${style}]\n${text}`);
    }
    // 旧积木没有 argtypes、类型都是默认的：带底写回不添属性
    const legacy = typedOk('syn.typed(["a", "b"]);');
    delete one(legacy.blocks, 'syn_typed').mutation.argtypes;
    const legacyText = printDsl(legacy.blocks, false, {}, {}, typedSchema, {}, {style: 'js'});
    assert.deepEqual(typedOk(legacyText, {baseBlocks: legacy.blocks}).blocks, legacy.blocks, 'no argtypes appears on a legacy block');
    // 槽里的东西换了种类：字母跟着换
    const edited = typedOk(printDsl(fresh.blocks, false, {}, {}, typedSchema, {}, {style: 'js'}).replace('1 == 2', '"t"'),
        {baseBlocks: fresh.blocks});
    assert.equal(one(edited.blocks, 'syn_typed').mutation.argtypes, 'snb'.replace(/b$/, 's'));
}
{
    // 旧作品里 join / 多操作数运算 / 三元带着和槽数一致的 mutation（items="2"、带 prefix 的三元）：带底写回一字不差
    const legacy = [['looks.say(operator.join("a", "b"));', 'operator_join', {items: '2'}],
        ['looks.say(operator.arithmetic(1, "+", 2));', 'operator_arithmetic', {items: '2'}],
        ['looks.say(operator.ternary(1 == 1, "a", "b"));', 'operator_ternary', {items: '1', prefix: 'CONDITION,THEN'}]];
    for (const [text, opcode, mutation] of legacy) {
        const base = compileOk(text).blocks;
        const target = Object.values(base).find(item => item.opcode === opcode);
        assert.ok(target, `${opcode} compiled`);
        target.mutation = {tagName: 'mutation', children: [], ...mutation};
        for (const style of STYLES) {
            const printed = print(base, style);
            assert.deepEqual(compileOk(printed, {baseBlocks: base}).blocks, base, `${opcode} keeps its ${JSON.stringify(mutation)} [${style}]`);
        }
    }
    // 槽数变了，旧 mutation 就不再对：按新槽数写
    const joinBase = compileOk('looks.say(operator.join("a", "b"));').blocks;
    Object.values(joinBase).find(item => item.opcode === 'operator_join').mutation = {tagName: 'mutation', children: [], items: '2'};
    const grown = compileOk('looks.say(operator.join("a", "b", "c"));', {baseBlocks: joinBase});
    assert.equal(Object.values(grown.blocks).find(item => item.opcode === 'operator_join').mutation.items, '3');
}
{
    // 超过上限：一条 E_VARIADIC_LIMIT，不是一串 E_UNKNOWN_ARG
    const pairs = Array.from({length: 13}, (_, i) => `KEY${i + 1}: "k${i}", VALUE${i + 1}: ${i}`).join(', ');
    const diagnostics = codes(`gandiScene.switchToWithParams({ SCENE: "main", ${pairs} });`);
    assert.deepEqual(diagnostics.map(item => item.code), ['E_VARIADIC_LIMIT']);
    assert.match(diagnostics[0].message, /at most 12 group/);
    assert.match(diagnostics[0].message, /has 13/);
    assert.match(diagnostics[0].fix, /split/);
    // 底稿里的脏数据（items=13）同样一条
    const dirty = compileOk('gandiScene.switchToWithParams("main", {a: 1});').blocks;
    const head = one(dirty, 'gandiScene_switchToWithParams');
    head.mutation.items = '13';
    for (let i = 1; i <= 13; i++) {
        for (const slot of ['KEY', 'VALUE']) {
            const shadow = `${slot}${i}-s`;
            dirty[shadow] = {id: shadow, opcode: 'text', parent: head.id, next: null, shadow: true, topLevel: false, inputs: {},
                fields: {TEXT: {name: 'TEXT', value: `${slot}${i}`}}};
            head.inputs[`${slot}${i}`] = {name: `${slot}${i}`, block: shadow, shadow};
        }
    }
    const printed = print(dirty, 'js');
    assert.deepEqual(codes(printed, {baseBlocks: dirty}).map(item => item.code), ['E_VARIADIC_LIMIT']);
    assert.deepEqual(codes(printed).map(item => item.code), ['E_VARIADIC_LIMIT']);
    // 下限仍是 E_DYNAMIC_LIMIT
    assert.equal(codes('gandiScene.runScenes([]);')[0].code, 'E_DYNAMIC_LIMIT');
}
{
    // hat 形参真叫 `_`：回调形参 `_` 的意思是「不要这个参数」，所以打印成字符串位置形式，往返无损，体内引用不丢
    const result = compileOk('gandiScene.whenSceneStartsWithParams(["_"], () => { looks.say(ccw.hat_parameter("_")); });');
    for (const style of STYLES) {
        const printed = print(result.blocks, style);
        assert.ok(!/\(\(_\) =>/.test(printed), printed);
    }
    roundTrip(result.blocks, 'hat parameter named _');
    // `_` 仍然是「不要」：写成形参时槽里放默认名，体内没有引用
    const skipped = compileOk('gandiScene.whenSceneStartsWithParams((_, b) => { looks.say(b); });');
    roundTrip(skipped.blocks, 'skipped hat parameter');
}
{
    // 悬空的变量引用（共享角色引用了别的场景舞台的变量、变量已删）：声明沿用底稿里的 id，不新建、积木一字不动
    const base = compileOk('const lives = sprite.variable("lives", 0);\nlives = 1;', {variables: {self: {lives: {id: 'GONE', type: 'variable'}}}}).blocks;
    const set = Object.values(base).find(item => item.opcode === 'data_setvariableto');
    assert.equal(set.fields.VARIABLE.id, 'GONE');
    const printed = printDsl(base, false, {}, {}, schema, {stage: [], sprite: []}, {});
    const result = compileDsl(printed, {schema, autoLayout: false, baseBlocks: base, variables: {self: {}, stage: {}}});
    assert.deepEqual(result.diagnostics, []);
    assert.deepEqual(result.createdVariables, [], 'no variable is created');
    assert.deepEqual(result.blocks, base, 'block table byte-identical');
    assert.ok(result.warnings.some(item => item.code === 'W_VARIABLE_NOT_VISIBLE'));
    // 没有底稿（新写的文本）声明一个不存在的变量照旧是新建
    const created = compileDsl(printed, {schema, autoLayout: false, variables: {self: {}, stage: {}}});
    assert.equal(created.createdVariables.length, 1);
}

vm.quit();
console.log('Variadic groups and hat parameters: schema, scene 0/1/2/n pairs, hat parameters, core multi-operand, layout, compiler fixes passed');
process.exit(0);
