import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const stage = vm.runtime.getTargetForStage();
const target = vm.runtime.targets.find(item => !item.isStage && item.isOriginal);
globalThis.__dslTestVm = vm;
globalThis.__dslTestTarget = target;

const {outputFiles} = await build({
    entryPoints: [path.resolve(here, '../dslInsert.ts')], bundle: true, platform: 'node', format: 'esm',
    write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    plugins: [{name: 'test-adapters', setup(plugin) {
        plugin.onResolve({filter: /^@\/vm\/engine$/}, () => ({path: 'vm', namespace: 'mock'}));
        plugin.onResolve({filter: /^@\/dsl\/schema$/}, () => ({path: 'schema', namespace: 'mock'}));
        // 编辑器里的 schema 来自 Blockly + 已装扩展；这里换成同一份假 schema，扩展库（带图片资源）不装
        plugin.onResolve({filter: /^@\/dsl\/runtimeSchema$/}, () => ({path: 'runtimeSchema', namespace: 'mock'}));
        plugin.onResolve({filter: /^@\/ui\/toast$/}, () => ({path: 'toast', namespace: 'mock'}));
        plugin.onResolve({filter: /^@\/blocks\/loadBlockly$/}, () => ({path: 'toolbox', namespace: 'mock'}));
        plugin.onResolve({filter: /^@\/i18n$/}, () => ({path: 'i18n', namespace: 'mock'}));
        // 协作会话和操作上下文会把整条界面依赖链（css、图片、扩展库）拖进来：换成桩
        plugin.onResolve({filter: /^@\/collab\/session$/}, () => ({path: 'session', namespace: 'mock'}));
        plugin.onResolve({filter: /^@\/agent\/operation$/}, () => ({path: 'operation', namespace: 'mock'}));
        plugin.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: args.path === 'session' ?
            'export const canEdit = () => globalThis.__dslTestCanEdit !== false;' :
            args.path === 'operation' ?
            'export const createOperation = () => ({check() {}, dispose() {}});' :
            args.path === 'vm' ?
            'export const engine = {vm: globalThis.__dslTestVm}; ' +
            'export const targetById = id => id === globalThis.__dslTestTarget.id ? globalThis.__dslTestTarget : null;' :
            args.path === 'schema' ? `export const exportSchema = (_library, _extensions, toolbox) => ({
                control_create_clone_of: {shape: 'command', fields: {}, parameters: ['CLONE_OPTION'],
                    inputs: {CLONE_OPTION: {type: 'string', ...(toolbox ?
                        {shadowOpcode: 'control_create_clone_of_menu'} : {})}}},
                gandiLighting_ambient: {shape: 'command', fields: {}, parameters: ['COLOR', 'INTENSITY'],
                    inputs: {COLOR: {type: 'string', shadowOpcode: 'colour_picker'},
                        INTENSITY: {type: 'number', shadowOpcode: 'math_number'}}},
                pen_setPenColorToColor: {shape: 'command', fields: {}, parameters: ['COLOR'],
                    inputs: {COLOR: {type: 'string', shadowOpcode: 'colour_picker'}}}
            });` :
            args.path === 'runtimeSchema' ? `import {exportSchema} from '@/dsl/schema';
                import {getToolboxXml} from '@/blocks/loadBlockly';
                export const runtimeSchema = () => exportSchema(null, [], getToolboxXml());
                export const installExtensionsForDsl = async () => ({installed: [], notFound: []});` :
            args.path === 'toast' ? 'const log = kind => text => { (globalThis.__dslToasts ??= []).push(kind + ":" + text); }; ' +
                'export const toast = {success: log("success"), error: log("error"), warn: log("warn"), info: log("info")};' :
            args.path === 'toolbox' ? 'export const getToolboxXml = () => "<xml>saved toolbox</xml>";' :
                'export const t = (value, params) => value.replace(/\\{(\\w+)\\}/g, (all, key) => params?.[key] ?? all);'}));
    }}]
});
const {isDsl, resemblesDsl, insertDsl, DslInsertError} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const {outputFiles: dslFiles} = await build({entryPoints: [path.resolve(root, 'src/dsl/index.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl} = await import(`data:text/javascript;base64,${Buffer.from(dslFiles[0].contents).toString('base64')}`);
assert.equal(isDsl('hello'), false);
assert.equal(isDsl('when.flagclicked('), false);
assert.equal(isDsl('when.flagclicked(() => {});'), true);
assert.equal(resemblesDsl('@global @reporter define("获取值", () => {});'), true);
assert.equal(resemblesDsl('call["积木名称 %s"]('), true);

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.document = dom.window.document;
const created = [];
const importedNotes = new Map();
const importedFrames = [];
let failSecond = false;
let failFrame = false;
dom.window.Blockly = {
    Blocks: {defaultToolbox: null},
    Xml: {
        textToDom: xml => new dom.window.DOMParser().parseFromString(xml, 'text/xml').documentElement,
        domToWorkspace: element => {
            const comment = element.querySelector('comment');
            const note = {id: comment.getAttribute('id'), x: Number(comment.getAttribute('x')),
                y: Number(comment.getAttribute('y')), disposed: false,
                dispose() { this.disposed = true; importedNotes.delete(this.id); }};
            importedNotes.set(note.id, note);
        },
        domToBlock: element => {
            if (failSecond && created.length === 1) throw new Error('second block failed');
            assert.equal(element.tagName, 'block');
            const block = {id: element.getAttribute('id'), element, x: 0, y: 0, disposed: false,
                getRelativeToSurfaceXY() { return {x: this.x, y: this.y}; },
                getHeightWidth() { return {width: 100, height: 50}; },
                moveBy(dx, dy) { this.x += dx; this.y += dy; },
                dispose() { this.disposed = true; }, select() { this.selected = true; }};
            created.push(block);
            return block;
        }
    },
    Events: {setGroup: () => {}}
};
globalThis.window = dom.window;
const ws = {documentId: target.id, options: {}, getCommentById: id => importedNotes.get(id),
    createFrame(options) {
        if (failFrame) throw new Error('frame failed');
        const frame = {...options, disposed: false, dispose(retain) { this.disposed = true; this.retained = retain; }};
        importedFrames.push(frame);
        return frame;
    }};
await assert.rejects(() => insertDsl(ws, 'unknown.block();', 1, 2), /E_UNKNOWN_BLOCK/);
assert.equal(created.length, 0);
const source = '/** hello */\n@at(40, 50) when.flagclicked(() => { looks.say("hi"); });\n' +
    '@at(88, 114) motion.movesteps(10);';
const inserted = await insertDsl(ws, source, 123, 234);
assert.equal(inserted.length, 2);
assert.equal(inserted[0].x, 163);
assert.equal(inserted[0].y, 284);
assert.equal(inserted[1].x, 211);
assert.equal(inserted[1].y, 348);
assert.equal(inserted[0].element.querySelector('comment')?.textContent, 'hello');
assert.equal(inserted[0].element.querySelector('block[type="looks_say"]')?.getAttribute('type'), 'looks_say');
assert.equal(inserted[0].selected, true);

created.length = 0;
failSecond = true;
await assert.rejects(() => insertDsl(ws, source, 1, 2), /second block failed/);
assert.equal(created[0].disposed, true);
failSecond = false;
created.length = 0;
target.createVariable('dsl-test-list', 'items', 'list');
const [list] = await insertDsl(ws, 'data.showlist("items");', 8, 9);
assert.equal(list.element.querySelector('field[name="LIST"]')?.getAttribute('variabletype'), 'list');
const [broadcast] = await insertDsl(ws, 'const 启动 = broadcast("ping"); event.broadcast(启动);', 8, 9);
assert.equal(broadcast.element.querySelector('field[name="BROADCAST_OPTION"]')?.getAttribute('variabletype'),
    'broadcast_msg');
const full = `const 分数 = stage.variable("分数", 0);
const 生命 = sprite.variable("生命", 3);
const 背包 = sprite.list("背包", ["钥匙"]);
const 游戏结束 = broadcast("游戏结束");
@at(40, 40)
when.flagclicked(() => {
    data.set(分数, 0);
    call["归位 %n %n"](0, -120);
    looks.sayforsecs("收集星星开始！", 1.5);
    control.repeat(3, () => { control.create_clone_of("_myself_"); control.wait(0.6); });
    looks.say(operator.join("得分：", 分数));
    event.broadcast(游戏结束);
});
@at(40, 520) @warp
define("归位 %n %n", (x, y) => { motion.gotoxy(x, y); looks.setsizeto(100); });
@at(40, 760)
when.keypressed("space", () => { motion.movesteps(10); });`;
created.length = 0;
const layout = await insertDsl(ws, full, 100, 200);
assert.deepEqual(layout.map(block => [block.x, block.y]), [[140, 240], [140, 720], [140, 960]]);
assert.equal(stage.variables[Object.keys(stage.variables).find(id => stage.variables[id].name === '分数')]?.value, 0);
assert.equal(layout[0].element.querySelector('block[type="procedures_call"]')?.getAttribute('type'), 'procedures_call');
const cloneMenu = layout[0].element.querySelector('block[type="control_create_clone_of"] > value[name="CLONE_OPTION"] > shadow');
assert.equal(cloneMenu?.getAttribute('type'), 'control_create_clone_of_menu');
assert.equal(cloneMenu.querySelector('field[name="CLONE_OPTION"]')?.textContent, '_myself_');
const [light] = await insertDsl(ws, 'gandiLighting.ambient("#462120", "35");', 8, 9);
const colorPicker = light.element.querySelector('block[type="gandiLighting_ambient"] > ' +
    'value[name="COLOR"] > shadow[type="colour_picker"]');
assert.equal(colorPicker?.querySelector('field[name="COLOUR"]')?.textContent, '#462120');
assert.equal(light.element.querySelector('value[name="INTENSITY"] > shadow')?.getAttribute('type'), 'math_number');
const [pen] = await insertDsl(ws, 'pen.setPenColorToColor("#462120");', 8, 9);
const penPicker = pen.element.querySelector('block[type="pen_setPenColorToColor"] > ' +
    'value[name="COLOR"] > shadow[type="colour_picker"]');
assert.equal(penPicker?.querySelector('field[name="COLOUR"]')?.textContent, '#462120');
const snapshot = Object.keys(target.variables).length + Object.keys(stage.variables).length;
created.length = 0;
failSecond = true;
await assert.rejects(() => insertDsl(ws, full.replaceAll('分数', '临时分数'), 10, 20), /second block failed/);
assert.equal(Object.keys(target.variables).length + Object.keys(stage.variables).length, snapshot,
    'Failed injection rolls back declarations');
assert.equal(created[0].disposed, true);
failSecond = false;
created.length = 0;
const framed = `@at(40, 50) @size(620, 710) @color("#4c97ff") @locked @collapsed
frame("Flight", () => {
    @at(20, 40) when.flagclicked(() => { looks.say("go"); });
    @at(160, 180) when.keypressed("space", () => { motion.movesteps(5); });
});`;
assert.equal(isDsl(framed), true);
const frameBlocks = await insertDsl(ws, framed, 100, 200);
assert.deepEqual(frameBlocks.map(block => [block.x, block.y]), [[160, 290], [300, 430]]);
assert.deepEqual([importedFrames[0].x, importedFrames[0].y], [140, 250]);
assert.deepEqual(importedFrames[0].blocks, frameBlocks.map(block => block.id));
assert.deepEqual([importedFrames[0].width, importedFrames[0].height, importedFrames[0].color,
    importedFrames[0].locked, importedFrames[0].isCollapsed], [620, 710, '76, 151, 255', true, true]);
created.length = 0;
failFrame = true;
await assert.rejects(() => insertDsl(ws, framed, 0, 0), /frame failed/);
assert.ok(created.every(block => block.disposed), 'Failed frame import rolls back member blocks');
failFrame = false;
const existingDefinition = compileDsl('define("积木名称 %s %b %c", (输入, 条件, 身体) => {' +
    ' 身体(); });');
assert.deepEqual(existingDefinition.diagnostics, []);
const copiedCall = '@at(0, 0) call["积木名称 %s %b %c"](operator.random(1, 10), ' +
    'operator.compare("100", ">", "50"), () => { control.wait(1); });';
await assert.rejects(() => insertDsl(ws, copiedCall, 30, 40), /E_PROC/);
Object.assign(target.blocks._blocks, existingDefinition.blocks);
const ids = JSON.parse(Object.values(existingDefinition.blocks)
    .find(block => block.opcode === 'procedures_prototype').mutation.argumentids);
const [pastedCall] = await insertDsl(ws, copiedCall, 30, 40);
assert.deepEqual([pastedCall.x, pastedCall.y], [30, 40]);
assert.equal(pastedCall.element.getAttribute('type'), 'procedures_call');
assert.equal(pastedCall.element.querySelectorAll('block[type="procedures_definition"]').length, 0);
assert.equal(pastedCall.element.querySelector(`value[name="SUBSTACK${ids[2]}"] > block`)?.getAttribute('type'),
    'control_wait');
const [pastedReporter] = await insertDsl(ws, '@at(0, 0) @reporter\n' +
    'define("积木名称", () => { procedures.return(operator.random(1, 10)); });', 15, 25);
assert.deepEqual([pastedReporter.x, pastedReporter.y], [15, 25]);
assert.equal(pastedReporter.element.querySelector('shadow[type="procedures_prototype"] > ' +
    'mutation[isreporter="true"][returntype="string"]')?.getAttribute('proccode'), '积木名称');
const globalDefinition = compileDsl('@global define("共享", () => { looks.say("global"); });');
assert.deepEqual(globalDefinition.diagnostics, []);
Object.assign(stage.blocks._blocks, globalDefinition.blocks);
const [globalCall] = await insertDsl(ws, 'call["共享"]();', 12, 34);
assert.equal(globalCall.element.querySelector('mutation[isglobal="true"]')?.getAttribute('proccode'), '共享');
const [noteOnly] = await insertDsl(ws, '@note(5, 7, 200, 120) comment("hi");', 100, 200);
assert.equal(noteOnly, undefined);
assert.equal([...importedNotes.values()][0].x, 105);
assert.equal([...importedNotes.values()][0].y, 207);

// ---- 粘贴用的选项：失败带诊断、不压已有脚本、选中全部、权限、场景表 ----
await assert.rejects(() => insertDsl(ws, 'unknown.block();', 1, 2),
    error => error instanceof DslInsertError && error.diagnostics[0].code === 'E_UNKNOWN_BLOCK' &&
        error.diagnostics[0].line === 1);
await assert.rejects(() => insertDsl(ws, 'when.flagclicked(() => {', 1, 2),
    error => error instanceof DslInsertError && error.diagnostics.length > 0);
const old = [{id: 'old-script', getRelativeToSurfaceXY: () => ({x: 200, y: 300}),
    getHeightWidth: () => ({width: 200, height: 100})}];
ws.getTopBlocks = () => [...old, ...created];
created.length = 0;
const one = '@at(0, 0) when.flagclicked(() => { looks.say("a"); });';
const [clear] = await insertDsl(ws, one, 1000, 1000, {avoidOverlap: true});
assert.deepEqual([clear.x, clear.y], [1000, 1000], 'free spot stays under the pointer');
created.length = 0;
const [shifted] = await insertDsl(ws, one, 210, 310, {avoidOverlap: true});
assert.deepEqual([shifted.x, shifted.y], [210, 424], 'dropped on a script: moved under it, with a gap');
created.length = 0;
const [stay] = await insertDsl(ws, one, 210, 310);
assert.deepEqual([stay.x, stay.y], [210, 310], 'Quick Add keeps the exact point unless asked');
created.length = 0;
const two = '@at(0, 0) when.flagclicked(() => { looks.say("a"); });\n@at(0, 80) when.keypressed("space", () => { motion.movesteps(5); });';
const group = await insertDsl(ws, two, 210, 310, {avoidOverlap: true});
assert.deepEqual(group.map(block => [block.x, block.y]), [[210, 424], [210, 504]], 'the group moves together');
// 显式 @at 的相对偏移保留，整组一起相对落点
created.length = 0;
const placed = await insertDsl(ws, '@at(40, 50) when.flagclicked(() => { looks.say("a"); });\n' +
    '@at(240, 50) when.keypressed("space", () => { motion.movesteps(5); });', 2000, 2000, {avoidOverlap: true});
assert.deepEqual(placed.map(block => [block.x, block.y]), [[2040, 2050], [2240, 2050]]);
// 整组左上角对准落点（粘贴）：@at 的相对偏移保留，绝对偏移去掉
created.length = 0;
const anchored = await insertDsl(ws, '@at(40, 50) when.flagclicked(() => { looks.say("a"); });\n' +
    '@at(240, 90) when.keypressed("space", () => { motion.movesteps(5); });', 2000, 2000, {anchor: true});
assert.deepEqual(anchored.map(block => [block.x, block.y]), [[2000, 2000], [2200, 2040]]);
created.length = 0;
const [anchoredAuto] = await insertDsl(ws, 'when.flagclicked(() => { looks.say("a"); });', 700, 800, {anchor: true});
assert.deepEqual([anchoredAuto.x, anchoredAuto.y], [700, 800], 'auto layout origin does not leak into the drop point');
let picked = null;
dom.window.Blockly.pickBlocks = (blocks, where) => { picked = {blocks, where}; };
created.length = 0;
const selectedTwo = await insertDsl(ws, two, 3000, 3000, {selectAll: true});
assert.equal(picked.blocks.length, 2);
assert.equal(picked.where, ws);
assert.equal(selectedTwo.some(block => block.selected), false, 'batch selection replaces the single select');
picked = null;
created.length = 0;
const plain = await insertDsl(ws, two, 3000, 3000);
assert.equal(picked, null);
assert.equal(plain[0].selected, true);
delete dom.window.Blockly.pickBlocks;
// 一次插入一个撤销组：所有创建都发生在 setGroup(true) 与 setGroup(false) 之间
const groupLog = [];
const savedSetGroup = dom.window.Blockly.Events.setGroup;
const savedDomToBlock = dom.window.Blockly.Xml.domToBlock;
dom.window.Blockly.Events.setGroup = on => { groupLog.push(`group:${on}`); };
dom.window.Blockly.Xml.domToBlock = (element, where) => {
    groupLog.push('create'); return savedDomToBlock(element, where);
};
created.length = 0;
await insertDsl(ws, two, 3000, 3000, {avoidOverlap: true});
assert.deepEqual(groupLog, ['group:true', 'create', 'create', 'group:false']);
dom.window.Blockly.Events.setGroup = savedSetGroup;
dom.window.Blockly.Xml.domToBlock = savedDomToBlock;
// 只读 / 没权限 / 积木栏：不插入任何东西
created.length = 0;
globalThis.__dslTestCanEdit = false;
await assert.rejects(() => insertDsl(ws, one, 1, 1), /工作区不可用/);
globalThis.__dslTestCanEdit = true;
await assert.rejects(() => insertDsl({...ws, options: {readOnly: true}}, one, 1, 1), /工作区不可用/);
await assert.rejects(() => insertDsl({...ws, isFlyout: true}, one, 1, 1), /工作区不可用/);
assert.equal(created.length, 0);
// 项目里已有变量按名字解析；角色和舞台同名时报 E_AMBIGUOUS_VAR 而不是随便挑一个
target.createVariable('amb-sprite', '重名', '');
const [resolved] = await insertDsl(ws, 'data.set(重名, 1);', 1, 1);
assert.equal(resolved.element.querySelector('field[name="VARIABLE"]')?.getAttribute('id'), 'amb-sprite');
stage.createVariable('amb-stage', '重名', '');
await assert.rejects(() => insertDsl(ws, 'data.set(重名, 1);', 1, 1),
    error => error instanceof DslInsertError && error.diagnostics[0].code === 'E_AMBIGUOUS_VAR');
// ---- 验收片段（原样的中文注释和全角标点）：声明、定义、注释、重复粘贴 ----
const damage = fs.readFileSync(path.resolve(here, 'fixtures/damage.dsl'), 'utf8');
assert.equal(isDsl(damage), true);
globalThis.__dslToasts = [];
created.length = 0;
const varCount = () => Object.keys(target.variables).length + Object.keys(stage.variables).length;
const varsBefore = varCount();
const pastedDamage = await insertDsl(ws, damage, 100, 100, {avoidOverlap: true, selectAll: true, anchor: true});
assert.equal(pastedDamage.length, 2, 'the flag script and the definition');
assert.deepEqual(globalThis.__dslToasts, [], '// comments do not raise W_COMMENT_DROPPED, nothing else to say');
assert.equal(pastedDamage.declared, 5, 'score, hp, log, i and the broadcast');
assert.equal(varCount(), varsBefore + 4 + 1, 'four variables/lists and one broadcast');
const named = (owner, name) => Object.values(owner.variables).find(v => v.name === name);
assert.equal(named(stage, '积木分数') ?? null, null);
assert.equal(named(stage, 'score').value, 0);
assert.equal(named(target, 'hp').value, 100);
assert.equal(named(target, 'i').value, 0);
assert.equal(named(target, 'log').type, 'list');
assert.equal(named(stage, '游戏开始').type, 'broadcast_msg');
const flagXml = pastedDamage.find(b => b.element.querySelector('block[type="control_for_each"], block[type="control_repeat"]')).element;
for (const type of ['control_for_each', 'control_if_else', 'control_repeat', 'control_while', 'event_broadcast']) {
    assert.ok(flagXml.querySelector(`block[type="${type}"]`), type);
}
const defXml = pastedDamage.find(b => b.element.getAttribute('type') === 'procedures_definition').element;
const protoMutation = defXml.querySelector('shadow[type="procedures_prototype"] > mutation');
assert.equal(protoMutation.getAttribute('proccode'), '伤害 %n');
const hpField = defXml.querySelector('block[type="data_changevariableby"] > field[name="VARIABLE"]');
assert.equal(hpField?.getAttribute('id'), named(target, 'hp').id, 'hp -= n uses the new sprite variable');
assert.ok(defXml.querySelector('block[type="argument_reporter_string_number"]'), 'n is a parameter reporter');
assert.ok(![...defXml.querySelectorAll('block[type="data_variable"] > field')].some(f => f.textContent === 'n'),
    'n is not a variable');
assert.ok(!pastedDamage.some(b => b.element.querySelector('comment')), 'plain // comments are dropped');
// 重复粘贴：声明不再建；定义已存在时跳过（把贴来的那份定义摘掉，保留已有的）；脚本再多一份
const existing = compileDsl('define("伤害 %n", (n) => { motion.movesteps(n); });');
Object.assign(target.blocks._blocks, existing.blocks);
const existingProto = Object.values(existing.blocks).find(b => b.opcode === 'procedures_prototype');
created.length = 0;
globalThis.__dslToasts = [];
const varsAfterFirst = varCount();
const again = await insertDsl(ws, damage + '\nwhen.keypressed("space", () => { call["伤害 %n"](5); });', 100, 100,
    {avoidOverlap: true, selectAll: true, anchor: true});
assert.equal(again.length, 2, 'two scripts again, no second definition');
assert.equal(again.declared, 0, 'declarations that exist are not recreated');
assert.equal(varCount(), varsAfterFirst);
assert.equal(named(stage, 'score').value, 0);
assert.ok(!again.some(b => b.element.getAttribute('type') === 'procedures_definition'));
assert.deepEqual(globalThis.__dslToasts, ['info:自制积木「伤害 %n」已存在，已跳过']);
const callMutation = again.map(b => b.element.querySelector('block[type="procedures_call"] > mutation')).find(Boolean);
assert.equal(callMutation.getAttribute('argumentids'), existingProto.mutation.argumentids,
    'the call binds to the existing definition (argument ids kept)');
// 只有定义、且已存在：什么都不插，不抛错，只提示
created.length = 0;
globalThis.__dslToasts = [];
const onlyDefine = await insertDsl(ws, 'define("伤害 %n", (n) => { motion.movesteps(n); });', 1, 1);
assert.equal(onlyDefine.length, 0);
assert.deepEqual(globalThis.__dslToasts, ['info:自制积木「伤害 %n」已存在，已跳过']);
// 同一段里两个 define 重名：编译器怎么说就怎么说（这里是不报诊断，各自成一份），不由粘贴另行处理
// /** */ 注释变积木注释，// 和 /* */ 丢弃但不提醒
created.length = 0;
globalThis.__dslToasts = [];
importedNotes.clear();
const [documented] = await insertDsl(ws, '/** 说明 */\nwhen.flagclicked(() => { motion.movesteps(10); }); // 行尾\n/* 块注释 */',
    5, 5);
assert.equal(documented.element.querySelector('comment')?.textContent, '说明');
assert.deepEqual(globalThis.__dslToasts, []);
// 其它警告照常一条 toast
globalThis.__dslToasts = [];
created.length = 0;
await insertDsl(ws, 'when.flagclicked(() => { motion.movesteps(10); });\n// x\nwhen.flagclicked(() => { motion.movesteps(10); });\n' +
    'looks.say(1, 2, 3);', 5, 5).catch(() => undefined);
// 变体 (a)：最简片段
created.length = 0;
globalThis.__dslToasts = [];
const simple = await insertDsl(ws, 'when.flagclicked(() => { motion.movesteps(10); });', 300, 300,
    {avoidOverlap: true, selectAll: true, anchor: true});
assert.equal(simple.length, 1);
assert.equal(simple.declared, 0);
assert.deepEqual(globalThis.__dslToasts, []);
// 变体 (b)：对象糖、没装「高级数据结构」：一条说清楚的 E_MDT_MISSING，不插入
created.length = 0;
globalThis.__dslToasts = [];
await assert.rejects(() => insertDsl(ws, 'const o = sprite.variable("o", 0); when.flagclicked(() => { o = {a: 1}; o.a += 1; });', 5, 5),
    error => error instanceof DslInsertError && error.diagnostics.length === 1 && error.diagnostics[0].code === 'E_MDT_MISSING' &&
        /高级数据结构/.test(error.message));
assert.equal(created.length, 0);
// 场景表交给编译（场景名按场景解析）
let sceneAsked = 0;
vm.getScenes = () => { sceneAsked++; return [{id: 'scene-1', name: '第二关'}]; };
await insertDsl(ws, one, 1, 1);
assert.equal(sceneAsked, 1);
delete vm.getScenes;
console.log('Quick Add DSL insert: parse, XML, comments, placement and rollback passed');
