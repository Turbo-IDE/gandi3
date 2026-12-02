import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const messages = [];
const copied = [];
globalThis.__copyDslTest = {messages, copied};
Object.defineProperty(globalThis.navigator, 'clipboard', {configurable: true,
    value: {writeText: async text => { copied.push(text); }}});
const {outputFiles} = await build({entryPoints: [path.join(here, '../copyDslMenu.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(here, '../..')},
    plugins: [{name: 'menu-stubs', setup(plugin) {
        // runtimeSchema 带着扩展库和整条界面依赖链：这里只要它返回一份 schema
        for (const name of ['@/dsl/selection', '@/dsl/schema', '@/dsl/runtimeSchema', '@/blocks/loadBlockly', '@/vm/engine',
            '@/ui/toast', '@/i18n']) plugin.onResolve({filter: new RegExp(`^${name}$`)}, () =>
            ({path: name, namespace: 'stub'}));
        plugin.onResolve({filter: /^\.\/loadBlockly$/}, () => ({path: '@/blocks/loadBlockly', namespace: 'stub'}));
        plugin.onLoad({filter: /.*/, namespace: 'stub'}, args => ({contents: ({
            '@/dsl/selection': `export const printSelectionDsl = (_blocks, ids, _positions, _comments, _schema,
                _context, frame) => frame ? 'frame:' + frame.title + ':' + ids.join(',') : 'block:' + ids.join(',');`,
            '@/dsl/schema': 'export const exportSchema = () => ({});',
            '@/dsl/runtimeSchema': 'export const runtimeSchema = () => ({});',
            '@/blocks/loadBlockly': 'export const getToolboxXml = () => "<xml/>";',
            '@/vm/engine': `export const targetById = () => ({blocks: {_blocks: {}}, comments: {}});
                export const engine = {vm: {runtime: {_blockInfo: [], getTargetForStage: () => ({variables: {}})}}};`,
            '@/ui/toast': `export const toast = {success: value => globalThis.__copyDslTest.messages.push(value),
                error: value => globalThis.__copyDslTest.messages.push(value)};`,
            '@/i18n': 'export const t = value => value;'
        })[args.path]}));
    }}]});
const {installCopyDslMenu} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const ws = {documentId: 'target', options: {}, getBlockById: () => ({getRelativeToSurfaceXY: () => ({x: 20, y: 30})})};
let options = [];
const Blockly = {ContextMenu: {show: (_event, items) => { options = items; }},
    BlockSvg: function () {}, Frame: function () {}};
Blockly.BlockSvg.prototype.showContextMenu_ = function () { Blockly.ContextMenu.show({}, [], false); };
Blockly.Frame.prototype.showContextMenu_ = function () { Blockly.ContextMenu.show({}, [], false); };
installCopyDslMenu(Blockly);
const block = Object.assign(new Blockly.BlockSvg(), {workspace: ws, id: 'middle', type: 'looks_say',
    isShadow: () => false});
block.showContextMenu_({});
assert.equal(options[0].text, '复制为 DSL');
options[0].callback();
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(copied, ['block:middle']);
const frame = Object.assign(new Blockly.Frame(), {workspace: ws, title: 'Flight',
    getBlockIds: () => ['first', 'second'], getBoundingFrameRect: () => ({x: 10, y: 15})});
frame.showContextMenu_({});
assert.equal(options[0].text, '复制框内积木为 DSL');
options[0].callback();
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(copied, ['block:middle', 'frame:Flight:first,second']);
Object.assign(block, {isInFlyout: true});
block.showContextMenu_({});
assert.equal(options.length, 0);
assert.deepEqual(messages, ['已复制 DSL', '已复制 DSL']);
console.log('Block and frame context menus copy their selected DSL');
