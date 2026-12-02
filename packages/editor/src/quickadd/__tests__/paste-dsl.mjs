// 工作区粘贴 DSL / 复制积木同时复制文本的逻辑：判定、反馈、阈值、落点几何、剪贴板优先级、选择读取。
//
//   node src/quickadd/__tests__/paste-dsl.mjs
//
// DOM 接线（pasteListener / copyText 的 install）在浏览器探针里验；这里只测纯逻辑，依赖全部注入。
// selectionDsl 用真实 VM 夹具里的积木表和真实的打印器，再编译回去确认复制出去的文本能原样贴回来。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const target = vm.runtime.targets.find(item => !item.isStage && item.isOriginal);
globalThis.__pasteTestVm = vm;
globalThis.__pasteTestTarget = target;
globalThis.__pasteTestInfos = [];
globalThis.__pasteTestCopyText = true;

const load = async file => import(`data:text/javascript;base64,${Buffer.from(file.contents).toString('base64')}`);
const stubs = {
    '@/i18n': 'export const t = (value, params) => value.replace(/\\{(\\w+)\\}/g, (_m, key) => String(params?.[key]));',
    '@/settings': 'export const getSettings = () => ({copyBlocksAsText: globalThis.__pasteTestCopyText});',
    '@/ui/toast': 'export const toast = {info: text => globalThis.__pasteTestInfos.push(text), success() {}, error() {}};',
    '@/vm/engine': 'export const engine = {vm: globalThis.__pasteTestVm}; ' +
        'export const targetById = id => id === globalThis.__pasteTestTarget.id ? globalThis.__pasteTestTarget : null;',
    '@/dsl/runtimeSchema': 'import core from "@/dsl/core-schema.json"; export const runtimeSchema = () => core;'
};
const {outputFiles} = await build({
    stdin: {resolveDir: root, contents: `
        export * from './src/quickadd/pasteDsl.ts';
        export * from './src/quickadd/placement.ts';
        export * from './src/blocks/clipboardPriority.ts';
        export * from './src/blocks/copyText.ts';
        export {selectionDsl} from './src/blocks/copyDslMenu.ts';`},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    alias: {'@': path.resolve(root, 'src')},
    plugins: [{name: 'stubs', setup(plugin) {
        plugin.onResolve({filter: /^@\/(i18n|settings|ui\/toast|vm\/engine|dsl\/runtimeSchema)$/}, args =>
            ({path: args.path, namespace: 'stub'}));
        plugin.onLoad({filter: /.*/, namespace: 'stub'}, args => ({contents: stubs[args.path], resolveDir: root,
            loader: 'js'}));
    }}]
});
const m = await load(outputFiles[0]);
const {outputFiles: dslFiles} = await build({entryPoints: [path.resolve(root, 'src/dsl/index.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl} = await load(dslFiles[0]);

let passed = 0;
const test = async (label, run) => { await run(); passed++; console.log(`PASS ${label}`); };

// ---------- 判定 ----------
const fake = {isDsl: s => s.startsWith('dsl:'), resemblesDsl: s => s.startsWith('draft:')};
await test('classifyPaste: plain / dsl / draft, empty and oversized stay plain', () => {
    assert.equal(m.classifyPaste('', fake), 'plain');
    assert.equal(m.classifyPaste('   \n', fake), 'plain');
    assert.equal(m.classifyPaste('hello world', fake), 'plain');
    assert.equal(m.classifyPaste('dsl:ok', fake), 'dsl');
    assert.equal(m.classifyPaste('draft:half(', fake), 'draft');
    assert.equal(m.classifyPaste('dsl:' + 'x'.repeat(m.PASTE_HARD_LIMIT), fake), 'plain');
});

// ---------- pasteDsl ----------
const makeDeps = (overrides = {}) => {
    const log = {inserts: [], errors: [], asks: [], editors: []};
    const deps = {...fake, canEdit: () => true,
        insert: async (...args) => { log.inserts.push(args); return [{}]; },
        toast: {error: (text, options) => log.errors.push({text, options}), info() {}},
        ask: async options => { log.asks.push(options); return true; },
        openEditor: request => log.editors.push(request), ...overrides};
    return {deps, log};
};
const ws = {options: {}};
const at = {x: 12, y: 34};

await test('pasteDsl inserts at the drop point, avoiding scripts and selecting the new ones', async () => {
    const {deps, log} = makeDeps();
    assert.equal(await m.pasteDsl('dsl:x', ws, at, deps), 'inserted');
    assert.deepEqual(log.inserts, [[ws, 'dsl:x', 12, 34, {avoidOverlap: true, selectAll: true, anchor: true}]]);
    assert.deepEqual(log.errors, []);
});
await test('compile failure: nothing inserted by us, first diagnostic in a toast, edit-in-Quick-Add action', async () => {
    const diagnostics = [{line: 3, column: 5, code: 'E_X', message: 'bad block', fix: 'use looks.say'},
        {line: 4, column: 1, code: 'E_Y', message: 'other'}, {line: 5, column: 1, code: 'E_Z', message: 'third'}];
    const {deps, log} = makeDeps({insert: async () => { throw Object.assign(new Error('x'), {diagnostics}); }});
    assert.equal(await m.pasteDsl('draft:y', ws, at, deps), 'failed');
    assert.equal(log.errors.length, 1);
    assert.match(log.errors[0].text, /^第 3 行第 5 列：bad block \(use looks\.say\) 另有 2 条$/);
    assert.equal(log.errors[0].options.action.label, '在快捷添加里编辑');
    log.errors[0].options.action.run();
    assert.deepEqual(log.editors, [{ws, text: 'draft:y', x: 12, y: 34}]);
});
await test('non-diagnostic failure shows the message with no edit action', async () => {
    const {deps, log} = makeDeps({insert: async () => { throw new Error('工作区不可用'); }});
    assert.equal(await m.pasteDsl('dsl:x', ws, at, deps), 'failed');
    assert.equal(log.errors[0].text, '工作区不可用');
    assert.equal(log.errors[0].options, undefined);
});
await test('read-only, flyout, missing permission and missing workspace refuse with a message', async () => {
    for (const [label, workspace, canEdit, message] of [
        ['readOnly', {options: {readOnly: true}}, true, '这里不能粘贴积木'],
        ['flyout', {isFlyout: true, options: {}}, true, '这里不能粘贴积木'],
        ['null', null, true, '这里不能粘贴积木'],
        ['perm', ws, false, '没有编辑积木的权限']]) {
        const {deps, log} = makeDeps({canEdit: () => canEdit});
        assert.equal(await m.pasteDsl('dsl:x', workspace, at, deps), 'rejected', label);
        assert.equal(log.inserts.length, 0, label);
        assert.equal(log.errors[0].text, message, label);
    }
});
await test('large clipboard asks first; declining inserts nothing, small ones never ask', async () => {
    const many = 'dsl:' + 'a();\n'.repeat(m.PASTE_CONFIRM_LINES + 5);
    const big = 'dsl:' + 'x'.repeat(m.PASTE_CONFIRM_BYTES + 1);
    for (const text of [many, big]) {
        const declined = makeDeps({ask: async () => false});
        assert.equal(await m.pasteDsl(text, ws, at, declined.deps), 'cancelled');
        assert.equal(declined.log.inserts.length, 0);
        const accepted = makeDeps();
        assert.equal(await m.pasteDsl(text, ws, at, accepted.deps), 'inserted');
        assert.equal(accepted.log.asks.length, 1);
        assert.match(accepted.log.asks[0].title, /^粘贴 \d+ 行代码？$/);
    }
    const small = makeDeps();
    await m.pasteDsl('dsl:' + 'a();\n'.repeat(100), ws, at, small.deps);
    assert.equal(small.log.asks.length, 0);
});

// ---------- 落点几何 ----------
await test('freeShift: free spot stays, overlapped drops below, chains clear, full canvas goes to the bottom', () => {
    const box = {x: 100, y: 100, w: 100, h: 50};
    assert.deepEqual(m.freeShift(box, []), {dx: 0, dy: 0});
    assert.deepEqual(m.freeShift(box, [{x: 500, y: 500, w: 50, h: 50}]), {dx: 0, dy: 0});
    assert.deepEqual(m.freeShift(box, [{x: 150, y: 120, w: 100, h: 100}]), {dx: 0, dy: 144});
    // 让开第一块之后又撞上第二块：继续往下
    assert.deepEqual(m.freeShift(box, [{x: 150, y: 120, w: 100, h: 100}, {x: 100, y: 250, w: 100, h: 100}]),
        {dx: 0, dy: 274});
    // 只是贴边（间距之外）不算压住
    assert.deepEqual(m.freeShift(box, [{x: 100, y: 200, w: 100, h: 50}]), {dx: 0, dy: 0});
    const stacked = Array.from({length: 200}, (_, i) => ({x: 100, y: i * 50, w: 100, h: 50}));
    const shift = m.freeShift(box, stacked, 24, 8);
    assert.ok(100 + shift.dy >= 200 * 50 - 50 + 24, 'bottom of everything');
    assert.deepEqual(m.unionOf([]), null);
    assert.deepEqual(m.unionOf([{x: 0, y: 0, w: 10, h: 10}, {x: 20, y: 5, w: 10, h: 30}]), {x: 0, y: 0, w: 30, h: 35});
});

// ---------- 剪贴板优先级 ----------
await test('clipboardPriority: own text wins, no-blur wins, newer external text wins, explicit DSL copy wins', () => {
    const p = m.createClipboardPriority();
    assert.equal(p.internalWins('dsl'), false, 'nothing copied in this page');
    p.noteInternalCopy('a();\r\nb();');
    assert.equal(p.internalWins('a();\nb();'), true, 'our own text, CRLF-insensitive');
    assert.equal(p.internalWins('other();'), true, 'page never lost focus');
    p.noteFocusLost();
    assert.equal(p.internalWins('a();\nb();'), true, 'still our text after leaving');
    assert.equal(p.internalWins('other();'), false, 'copied elsewhere meanwhile');
    p.noteInternalCopy(null);
    assert.equal(p.internalWins('anything();'), true, 'text off / too big: internal until we lose focus');
    p.noteFocusLost();
    assert.equal(p.internalWins('anything();'), false);
    p.noteInternalCopy('x();');
    p.noteSystemText();
    assert.equal(p.internalWins('y();'), false, 'explicit copy-as-DSL clears the internal priority');
    assert.equal(p.internalWins('x();'), false);
});

// ---------- 选择读取与 Ctrl+C ----------
const block = (id, extra = {}) => ({id, workspace: {isFlyout: false, options: {}}, isShadow: () => false,
    isDeletable: () => true, isMovable: () => true, getDescendants: () => [{}], type: 'looks_say', ...extra});
await test('readSelection: batch heads, single block, frame; shadows, flyout, immovable and comments are ignored', () => {
    const w = {isFlyout: false, options: {}};
    const a = block('a', {workspace: w});
    const b = block('b', {workspace: w, parentBlock_: a});
    const c = block('c', {workspace: w, parentBlock_: {id: 'outside'}});
    const batch = m.readSelection({batchSelectedElements: [{a, b, c}, {}]});
    assert.deepEqual(batch.ids, ['a', 'c']);
    assert.deepEqual(batch.picked.sort(), ['a', 'b', 'c']);
    assert.equal(batch.ws, w);
    assert.deepEqual(m.readSelection({selected: a}).ids, ['a']);
    assert.equal(m.readSelection({selected: block('s', {isShadow: () => true})}), null);
    assert.equal(m.readSelection({selected: block('p', {type: 'procedures_prototype'})}), null);
    assert.equal(m.readSelection({selected: block('f', {workspace: {isFlyout: true, options: {}}})}), null);
    assert.equal(m.readSelection({selected: block('r', {workspace: {isFlyout: false, options: {readOnly: true}}})}), null);
    assert.equal(m.readSelection({selected: block('n', {isDeletable: () => false})}), null);
    assert.equal(m.readSelection({selected: block('m', {isMovable: () => false})}), null);
    assert.equal(m.readSelection({selected: block('c', {isComment: true})}), null);
    assert.equal(m.readSelection({}), null);
    assert.equal(m.readSelection({batchSelectedElements: [{}, {}]}), null);
    class Frame {}
    const frame = Object.assign(new Frame(), {workspace: w, getBlockIds: () => ['a', 'b'],
        workspace2: null});
    frame.workspace = {...w, getBlockById: id => ({a, b})[id]};
    const framed = m.readSelection({Frame, selected: frame});
    assert.deepEqual(framed.ids, ['a', 'b']);
    assert.equal(framed.frame, frame);
});
await test('copyTextOnKey: writes the DSL, respects the setting, size limit, print failure and empty selection', async () => {
    const w = {isFlyout: false, options: {}};
    const written = [];
    const infos = [];
    const base = {blockly: () => ({selected: block('a', {workspace: w})}), enabled: () => true,
        print: s => `printed:${s.ids.join(',')}`, write: async text => { written.push(text); }, info: text => infos.push(text)};
    assert.equal(m.copyTextOnKey(base), 'printed:a');
    assert.deepEqual(written, ['printed:a']);
    assert.equal(m.copyTextOnKey({...base, enabled: () => false}), null);
    assert.equal(written.length, 1, 'setting off: nothing written');
    assert.equal(m.copyTextOnKey({...base, blockly: () => ({})}), undefined);
    assert.equal(m.copyTextOnKey({...base, print: () => { throw new Error('missing extension'); }}), null);
    assert.equal(m.copyTextOnKey({...base, print: () => ''}), null);
    const huge = block('h', {workspace: w, getDescendants: () => new Array(m.COPY_TEXT_MAX_BLOCKS + 1).fill({})});
    assert.equal(m.copyTextOnKey({...base, blockly: () => ({selected: huge})}), null);
    assert.equal(written.length, 1, 'over the limit: internal clipboard only');
    assert.match(infos[0], /^选中的积木超过 200 块/);
    const edge = block('e', {workspace: w, getDescendants: () => new Array(m.COPY_TEXT_MAX_BLOCKS).fill({})});
    assert.equal(m.copyTextOnKey({...base, blockly: () => ({selected: edge})}), 'printed:e', 'exactly at the limit is fine');
});

// ---------- 复制出去的文本能原样贴回来（真实打印器 + 真实编译器） ----------
await test('selectionDsl: whole stack, only the picked segment, and the text compiles back', () => {
    const compiled = compileDsl('@at(10, 20) when.flagclicked(() => { looks.say("a"); looks.say("b"); looks.say("c"); });');
    assert.deepEqual(compiled.diagnostics, []);
    Object.assign(target.blocks._blocks, compiled.blocks);
    const hat = Object.values(compiled.blocks).find(b => b.opcode === 'event_whenflagclicked');
    const says = [];
    for (let id = hat.next; id; id = compiled.blocks[id].next) says.push(id);
    const workspace = {documentId: target.id, getBlockById: id => ({getRelativeToSurfaceXY: () =>
        ({x: compiled.blocks[id].x ?? 0, y: compiled.blocks[id].y ?? 0})})};
    const whole = m.selectionDsl(workspace, [hat.id]);
    assert.match(whole, /when\.flagclicked/);
    for (const text of ['"a"', '"b"', '"c"']) assert.ok(whole.includes(text), text);
    assert.deepEqual(compileDsl(whole).diagnostics, []);
    // 批量选择里只选了串中间的 a、b：c 不能跟着出去
    const part = m.selectionDsl(workspace, [says[0]], undefined, [says[0], says[1]]);
    assert.ok(part.includes('"a"') && part.includes('"b"'));
    assert.ok(!part.includes('"c"'), part);
    const back = compileDsl(part);
    assert.deepEqual(back.diagnostics, []);
    assert.equal(Object.values(back.blocks).filter(b => b.opcode === 'looks_say').length, 2);
    // 复制不改 VM 里的积木表
    assert.equal(target.blocks._blocks[says[1]].next, says[2]);
});

console.log(`Paste DSL / copy as text: ${passed} checks passed`);
