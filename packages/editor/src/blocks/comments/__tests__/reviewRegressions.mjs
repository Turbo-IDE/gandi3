import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {createRequire} from 'node:module';
import fs from 'node:fs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const require = createRequire(import.meta.url);
const {JSDOM} = require('jsdom');
const browser = new JSDOM('<!doctype html><body></body>', {url: 'http://localhost', runScripts: 'outside-only'});
Object.assign(globalThis, {window: browser.window, document: browser.window.document,
    DOMParser: browser.window.DOMParser, Node: browser.window.Node, CustomEvent: browser.window.CustomEvent});
const load = async (contents, mocks = {}) => {
    const output = await build({stdin: {contents, resolveDir: root, loader: 'ts'}, bundle: true,
        write: false, platform: 'node', format: 'esm', logLevel: 'silent', plugins: [{name: 'test-only-mocks', setup(b) {
            b.onResolve({filter: /.*/}, args => {
                if (Object.hasOwn(mocks, args.path)) return {path: args.path, namespace: 'mock'};
            });
            b.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: mocks[args.path], loader: 'js'}));
        }}]});
    return import(`data:text/javascript;base64,${Buffer.from(output.outputFiles[0].contents).toString('base64')}`);
};
const i18n = 'export const t = s => s;';
const {decode, encode, replaceSnippet} = await load('export * from "./src/blocks/comments/content";', {'@/i18n': i18n});
for (const input of [
    'intro\r\n\r\n```gandi-dsl example\r\nlooks.say("中");\r\n\r\n\r\n```  \r\ntail  \r\n',
    '  ~~~~gandi-dsl\n  looks.say("hi");\n~~~~~\n',
    '````text\n```gandi-dsl\nlooks.say("not an example");\n```\n````\n',
    '```text\n```gandi-dsl\nlooks.say("unclosed outer");\n```',
    'plain\r\n\r\n\r\ntext  ', '```gandi-dsl\n  looks.say("hi");  \n```'
]) assert.equal(encode(decode(input)), input);
assert.equal(decode('````\n```gandi-dsl\na();\n```\n````').filter(p => p.kind === 'blocks').length, 0);
for (const input of ['- ````text\n  ```gandi-dsl\n  a();\n  ```\n  ````',
    '> ````text\n> ```gandi-dsl\n> a();\n> ```\n> ````']) {
    assert.equal(decode(input).filter(p => p.kind === 'blocks').length, 0);
    assert.equal(encode(decode(input)), input);
}
assert.equal(decode('```gandi-dsl\r\nlooks.say("yes");\r\n```\r\n').filter(p => p.kind === 'blocks').length, 1);
const edited = replaceSnippet('head\r\n```gandi-dsl\r\nlooks.say("old");\r\n```\r\ntail  ',
    '/** one\n\n\n two */\nlooks.say("new");', 0);
assert.ok(edited.includes('one\n\n\n two'));
assert.ok(edited.endsWith('\r\ntail  '));
const legacy = 'gandi-rich' + JSON.stringify({body: '<p>Safe <b>body</b></p><script>not executed</script>',
    snippets: [{xml: '<block type="motion_movesteps"/>'}]});
assert.ok(encode(decode(legacy)).includes('Safe **body**'));
assert.equal(decode(legacy).filter(p => p.kind === 'blocks').length, 0);
assert.equal(decode('gandi-rich' + JSON.stringify({blocks: [{kind: 'text', text: '<p>Body</p>'},
    {kind: 'blocks', xml: '<block/>'}]}))[0].md, 'Body');

const {compileDsl, parseDsl, exportSchema, printSelectionDsl} = await load(`
    export {compileDsl} from './src/dsl/compiler'; export {parseDsl} from './src/dsl/parser';
    export {exportSchema} from './src/dsl/schema'; export {printSelectionDsl} from './src/dsl/selection';`);
for (const constructor of ['sprite.variable("score", 1)', 'sprite.list("score", [1])', 'broadcast("score")']) {
    const result = compileDsl(`const a=${constructor}; const b=${constructor}; looks.say(b);`);
    assert.ok(result.diagnostics.some(d => d.code === 'E_DECL'));
    assert.equal(result.blocks, null);
}
const reused = compileDsl('const a=sprite.list("same", []); looks.say(a);', {variables: {self: {
    same: [{id: 'scalar', type: 'variable'}, {id: 'list-id', type: 'list'}]}}});
assert.deepEqual(reused.diagnostics, []);
assert.equal(Object.values(reused.blocks).find(b => b.opcode === 'data_listcontents').fields.LIST.id, 'list-id');
assert.equal(reused.createdVariables.length, 0);
const sameName = compileDsl('const scalar=sprite.variable("same", 1); const list=sprite.list("same", []); looks.say(list);');
assert.deepEqual(sameName.diagnostics, []);
assert.equal(Object.values(sameName.blocks).find(b => b.opcode === 'data_listcontents').fields.LIST.id,
    sameName.createdVariables.find(v => v.type === 'list').id);
for (const text of ['*important*', '  *important*', '* bullet\n* other', '**bold**\n\n  * nested']) {
    assert.equal(parseDsl(`/** ${text} */\nlooks.say("yes");`).scripts[0][0].comment, text.trim());
}
assert.equal(parseDsl('/**\n * **bold**\n * ```gandi-dsl\n * looks.say("hello");\n * ```\n */\nlooks.say("yes");')
    .scripts[0][0].comment, '**bold**\n```gandi-dsl\nlooks.say("hello");\n```');
const stubSchema = exportSchema({Blocks: {data_listcontents: {}}, INPUT_VALUE: 1, NEXT_STATEMENT: 2,
    Workspace: class {newBlock() {return {inputList: [{name: '', type: 0,
        fieldRow: [{name: 'LIST', getVariable() {}, variableType_: 'list'}]}], outputConnection: {}, dispose() {}};}
        dispose() {}}});
assert.equal(stubSchema.data_listcontents.fields.LIST.variableType, 'list');
// Source-targeted real Blockly import: a list getter must retain the existing list ID/type.
for (const file of ['blockly_compressed_vertical.js', 'msg/messages.js', 'msg/scratch_msgs.js',
    'blocks_compressed.js', 'blocks_compressed_vertical.js']) {
    browser.window.eval(fs.readFileSync(path.resolve(root, '../blocks', file), 'utf8'));
}
const Blockly = window.Blockly;
const liveSchema = exportSchema(Blockly);
assert.equal(liveSchema.data_listcontents.fields.LIST.variableType, 'list');
const liveList = compileDsl('looks.say(data.listcontents("same"));', {schema: liveSchema, variables: {self: {
    same: [{id: 'scalar', type: 'variable'}, {id: 'list-id', type: 'list'}]}}});
assert.deepEqual(liveList.diagnostics, []);
const getter = Object.values(liveList.blocks).find(b => b.opcode === 'data_listcontents');
const workspace = new Blockly.Workspace();
workspace.createVariable('same', 'list', 'list-id');
const xml = Blockly.Xml.textToDom(`<xml><block type="data_listcontents"><field name="LIST" id="${getter.fields.LIST.id}" ` +
    `variabletype="${getter.fields.LIST.variableType}">same</field></block></xml>`);
const imported = Blockly.Xml.domToBlock(xml.firstElementChild, workspace);
assert.equal(imported.getField('LIST').getVariable().id_, 'list-id');
assert.equal(imported.getField('LIST').getVariable().type, 'list');
workspace.dispose();
const chain = {};
for (let i = 0; i < 12000; i++) chain[`b${i}`] = {id: `b${i}`, opcode: 'motion_movesteps',
    parent: i ? `b${i - 1}` : null, next: i < 11999 ? `b${i + 1}` : null,
    inputs: {}, fields: {}, shadow: false, topLevel: i === 0};
const started = performance.now();
const copied = printSelectionDsl(chain, ['b0'], {});
assert.equal((copied.match(/motion\.movesteps/g) ?? []).length, 12000);
console.log(`12,000-block selection: ${Math.round(performance.now() - started)} ms`);

const targets = new Map(); let serialized = []; let inserts = [];
globalThis.__commentTest = {targets, serialized, inserts};
const mocks = {'@/i18n': i18n,
    '@/vm/engine': 'export const targetById = id => globalThis.__commentTest.targets.get(id); export const engine = {vm: {runtime: {targets: [], getStageForTarget: t => t}}};',
    '@/dsl/runtimeSchema': 'export const runtimeSchema = () => ({});',
    '@/dsl/procedureContext': 'export const procedureContext = () => ({});',
    '@/quickadd/dslInsert': 'export const insertDsl = async (...args) => {globalThis.__commentTest.inserts.push(args); return [];};',
    '@/ui/toast': 'export const toast = {error: e => {throw e;}};',
    '../blockThumbs': `export const drawBlock = () => ({x:0,y:0,width:60,height:30,
        node:document.createElementNS('http://www.w3.org/2000/svg','g'),dispose(){}});`,
    '../colours': 'export const blocklyColours = () => ({});'};
const {mountSnippet, registerWorkspace, dropWorkspaceAt} = await load(`
    export {mountSnippet} from './src/blocks/comments/snippetDom';
    export {registerWorkspace, dropWorkspaceAt} from './src/blocks/dragBridge';`, mocks);
window.Blockly = {Xml: {textToDom: s => new DOMParser().parseFromString(s, 'text/xml').documentElement}};
for (const id of ['A', 'B']) targets.set(id, {variables: {scalar: {name: 'same', type: ''},
    list: {name: 'same', type: 'list'}}, blocks: {blockToXML(root, comments, blocks) {
        serialized.push([id, Object.values(blocks).find(b => b.opcode === 'data_listcontents')?.fields.LIST.id]);
        return '<block type="data_listcontents"/>'; }}});
const owner = {documentId: 'A', scale: 1};
const simple = mountSnippet({kind: 'blocks', id: 'one', dsl: 'looks.say(data.listcontents("same"));'}, () => {}, owner);
document.body.appendChild(simple);
assert.deepEqual(serialized.at(-1), ['A', 'list']);
for (const dsl of ['@at(0, 0) looks.say("first");\n@at(100, 100) looks.say("second");',
    'frame("F", () => { looks.say("frame"); });',
    'const score=sprite.variable("score", 123); looks.say(score);', '@note(0, 0, 100, 100) comment("note");',
    Array.from({length: 601}, () => 'looks.say("long");').join('\n')]) {
    const before = serialized.length;
    const el = mountSnippet({kind: 'blocks', id: 'all', dsl}, () => {}, owner);
    assert.equal(el.querySelector('pre')?.textContent, dsl);
    assert.equal(serialized.length, before);
}
const panel = document.createElement('div'); document.body.appendChild(panel);
panel.getBoundingClientRect = () => ({left: 100, top: 100, right: 500, bottom: 500});
const dest = {documentId: 'B', scale: 2, getCanvas: () => ({getScreenCTM: () => ({a:2,b:0,c:0,d:2,e:100,f:100})})};
const registration = registerWorkspace('B', panel, dest);
let hit = panel; document.elementsFromPoint = () => [hit];
assert.equal(dropWorkspaceAt(150, 150).workspace, dest);
const overlay = document.createElement('div'); document.body.appendChild(overlay); hit = overlay;
assert.equal(dropWorkspaceAt(150, 150), null); hit = panel;
const pointer = (target, type, x, y, id = 1) => {const e = new window.Event(type, {bubbles:true,cancelable:true});
    Object.assign(e, {button:0,pointerId:id,clientX:x,clientY:y}); target.dispatchEvent(e);};
const drag = () => {pointer(simple, 'pointerdown', 10, 10); pointer(window, 'pointermove', 150, 150);};
pointer(simple, 'pointerdown', 10, 10); pointer(window, 'pointerup', 150, 150);
assert.equal(inserts.length, 0, 'click cannot insert');
drag(); pointer(window, 'pointercancel', 150, 150); pointer(window, 'pointerup', 150, 150);
assert.equal(inserts.length, 0); assert.equal(document.querySelector('.gc-snip-ghost'), null);
drag(); simple.disposeSnippet(); pointer(window, 'pointerup', 150, 150); assert.equal(inserts.length, 0);
drag(); pointer(window, 'pointerup', 50, 50); assert.equal(inserts.length, 0);
drag(); pointer(window, 'pointerup', 150, 150); assert.equal(inserts.length, 1);
assert.equal(inserts[0][0], dest); assert.deepEqual(inserts[0].slice(2), [20, 20]);
drag(); hit = overlay; pointer(window, 'pointerup', 150, 150); assert.equal(inserts.length, 1);
hit = panel; dest.options = {readOnly:true}; assert.equal(dropWorkspaceAt(150,150), null);
registration.release(); browser.window.close();
console.log('Comment codec/owner/preview/drag and DSL F14/F16/F20/F24 regressions passed');
