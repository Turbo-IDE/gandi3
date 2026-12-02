// 含缺扩展积木的页是只读预览：write_file / edit_file / apply_patch / transaction 一律 E_DEGRADED_WRITE，积木表一字不动；
// 装上扩展后同样形态的积木往返无损。另：带下划线的扩展 id 按最长前缀还原。真 VM + 真 vmProjectSources / VirtualFiles。
//
//   node src/agent/__tests__/degradedWriteGuard.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const {outputFiles} = await build({
    stdin: {contents: [
        "export {vmProjectSources, createVmResource, missingExtensionBlocks, withRawSpecs} from './vmProject.ts';",
        "export {VirtualFiles, FileError} from './virtualFiles.ts';",
        "export {editFile} from './exactEdit.ts';",
        "export {applyPatch} from './applyPatch.ts';",
        "export {Transaction} from './transaction.ts';",
        "export {exportSchema, printDsl} from '@/dsl';",
        "export {extensionOfOpcode} from '@/dsl/extensionIds.ts';",
        "export {installGandiAssetTypes} from '@/vm/gandiAssets';"
    ].join('\n'), resolveDir: path.resolve(here, '..'), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'},
    plugins: [{name: 'browser-render-stub', setup(b) {
        b.onResolve({filter: /sound2[/]audio[/]render$/}, () => ({path: 'sound2-render', external: true}));
    }}]
});
const api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const {vmProjectSources, createVmResource, missingExtensionBlocks, withRawSpecs, VirtualFiles, editFile, applyPatch, Transaction,
    exportSchema, extensionOfOpcode, installGandiAssetTypes} = api;
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const coreSchema = JSON.parse(fs.readFileSync(path.resolve(root, 'src/dsl/core-schema.json'), 'utf8'));
let passed = 0;
const check = async (name, run) => {await run(); passed++; console.log(`PASS ${name}`);};

const vm = makeVM();
await vm.runtime.gandi && (vm.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(vm.runtime.storage));
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const sprite = vm.runtime.targets.find(t => t.isOriginal && !t.isStage);

// ---- 扩展 ghost 的 getInfo：装上后 schema 里才有这些积木 ----
const ghostInfo = {id: 'ghost', version: '1', menus: {targets: {acceptReporters: true, items: ['a b', 'c']}},
    blocks: [
        {opcode: 'go', blockType: 'command', text: 'go [TARGET]', arguments: {TARGET: {type: 'string', menu: 'targets'}}},
        {opcode: 'if', blockType: 'command', text: 'if [COND]', arguments: {COND: {type: 'Boolean'}}},
        {opcode: 'step', blockType: 'command', text: 'step [M]', arguments: {M: {type: 'string'}}},
        {opcode: 'move', blockType: 'command', text: 'move [DIST]', arguments: {DIST: {type: 'number', defaultValue: 5}}}]};
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};
const installed = {...coreSchema, ...exportSchema(emptyBlockly, [ghostInfo])};
let schema = coreSchema;
const files = new VirtualFiles(() => vmProjectSources(vm, {schema: () => schema}),
    (p, c, commitGuard) => createVmResource(vm, p, c, undefined, undefined, {schema: () => schema, commitGuard}));
const pageOf = async () => (await files.list()).find(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${sprite.id}:`));
const blocksJson = () => JSON.stringify(sprite.blocks._blocks);

// ---- 注入：像打开别人的作品那样直接放进积木表 ----
const table = sprite.blocks._blocks;
const add = item => {table[item.id] = {inputs: {}, fields: {}, next: null, parent: null, topLevel: false, shadow: false, ...item}; return item.id;};
const shadow = (id, parent, opcode, field, value) => add({id, parent, opcode, shadow: true, fields: {[field]: {name: field, value}}});
const top = (id, opcode, y, extra = {}) => {add({id, opcode, topLevel: true, x: 10, y, ...extra}); sprite.blocks._scripts.push(id); return id;};
// 菜单影子
top('go', 'ghost_go', 1000, {inputs: {TARGET: {name: 'TARGET', block: 'go-m', shadow: 'go-m'}}});
add({id: 'go-m', parent: 'go', opcode: 'ghost_menu_targets', shadow: true, fields: {targets: {name: 'targets', value: 'a b'}}});
// 布尔槽：里面是一块比较，没有影子
top('if', 'ghost_if', 1100, {inputs: {COND: {name: 'COND', block: 'if-e', shadow: null}}});
add({id: 'if-e', parent: 'if', opcode: 'operator_equals', inputs: {OPERAND1: {name: 'OPERAND1', block: 'if-a', shadow: 'if-a'},
    OPERAND2: {name: 'OPERAND2', block: 'if-b', shadow: 'if-b'}}});
shadow('if-a', 'if-e', 'text', 'TEXT', '1'); shadow('if-b', 'if-e', 'text', 'TEXT', '2');
// 同一脚本三个 step，各带不同的隐藏 mutation
top('s1', 'ghost_step', 1200, {next: 's2', mutation: {tagName: 'mutation', children: [], tag: 'A'},
    inputs: {M: {name: 'M', block: 's1-m', shadow: 's1-m'}}});
add({id: 's2', parent: 's1', opcode: 'ghost_step', next: 's3', mutation: {tagName: 'mutation', children: [], tag: 'B'},
    inputs: {M: {name: 'M', block: 's2-m', shadow: 's2-m'}}});
add({id: 's3', parent: 's2', opcode: 'ghost_step', mutation: {tagName: 'mutation', children: [], tag: 'C'},
    inputs: {M: {name: 'M', block: 's3-m', shadow: 's3-m'}}});
shadow('s1-m', 's1', 'text', 'TEXT', 'x'); shadow('s2-m', 's2', 'text', 'TEXT', 'y'); shadow('s3-m', 's3', 'text', 'TEXT', 'z');
// 数字槽
top('mv', 'ghost_move', 1300, {inputs: {DIST: {name: 'DIST', block: 'mv-n', shadow: 'mv-n'}}});
shadow('mv-n', 'mv', 'math_number', 'NUM', '5');
sprite.blocks.resetCache();
const pristine = blocksJson();
const page = await pageOf();

const degraded = error => error.code === 'E_DEGRADED_WRITE' && Array.isArray(error.details?.missingExtensions) &&
    error.details.missingExtensions.includes('ghost') && /add_extension/.test(error.details.fix);

await check('the page with missing-extension blocks reads as a preview and names the missing extension', async () => {
    const needs = missingExtensionBlocks(sprite.blocks._blocks, coreSchema);
    assert.deepEqual([...needs.keys()], ['ghost']);
    const read = await files.read(page.id);
    assert.match(read.content, /ghost\.go\(/);
    assert.match(read.content, /ghost\.step\(/);
    assert.equal(blocksJson(), pristine, 'reading changes nothing');
});

await check('write_file of the preview is rejected (menu shadow / boolean slot / mutation) and the page and block table are untouched', async () => {
    const read = await files.read(page.id);
    await assert.rejects(files.write(page.id, read.content, read.rev), degraded);
    assert.equal(blocksJson(), pristine);
    assert.equal((await files.read(page.id)).rev, read.rev, 'page revision unchanged');
});

await check('deleting or swapping blocks in the preview (hidden mutations would follow the position) is rejected', async () => {
    const read = await files.read(page.id);
    const lines = read.content.split('\n');
    const stepLines = lines.filter(line => /ghost\.step\(/.test(line));
    assert.equal(stepLines.length, 3, read.content);
    const dropped = lines.filter(line => line !== stepLines[1]).join('\n');
    await assert.rejects(files.write(page.id, dropped, read.rev), degraded);
    const swapped = lines.map(line => line === stepLines[0] ? stepLines[1] : line === stepLines[1] ? stepLines[0] : line).join('\n');
    await assert.rejects(files.write(page.id, swapped, read.rev), degraded);
    assert.equal(blocksJson(), pristine);
});

await check('changing a number slot, or misspelling an input name, is rejected (not silently re-shadowed / created)', async () => {
    const read = await files.read(page.id);
    assert.match(read.content, /DIST: ?5|ghost\.move\(/);
    await assert.rejects(files.write(page.id, read.content.replace(/DIST: ?5/, 'DIST: "7"'), read.rev), degraded);
    await assert.rejects(files.write(page.id, read.content.replace(/DIST: ?5/, 'DISTT: 5'), read.rev), degraded);
    assert.equal(blocksJson(), pristine);
});

await check('edit_file, apply_patch and transaction take the same road: rejected, nothing written', async () => {
    const read = await files.read(page.id);
    await assert.rejects(editFile(files, {ref: page.id, baseRev: read.rev, edits: [{oldText: '"x"', newText: '"x2"'}]}),
        error => error.code === 'E_CHECK' && JSON.stringify(error.details).includes('E_DEGRADED_WRITE'));
    const patch = ['*** Begin Patch', `*** Update File: ${page.path}`, '@@', '-' + read.content.split('\n').find(line => /ghost\.step\(/.test(line)),
        '+' + read.content.split('\n').find(line => /ghost\.step\(/.test(line)).replace('"x"', '"x2"'), '*** End Patch'].join('\n');
    await assert.rejects(applyPatch(files, patch, {baseRevs: {[page.path]: read.rev}}), error => {
        assert.ok(JSON.stringify(error.details ?? error.message).includes('E_DEGRADED_WRITE') || error.code === 'E_DEGRADED_WRITE',
            JSON.stringify(error.details ?? error.message));
        return true;
    });
    const transaction = new Transaction(files);
    await transaction.stage({op: 'write', ref: page.id, content: read.content, baseRev: read.rev});
    await assert.rejects(transaction.commit(), error => JSON.stringify(error.details ?? error.message).includes('E_DEGRADED_WRITE'));
    assert.equal(blocksJson(), pristine);
    // check 也如实说：这次写入不会成功
    const checked = await files.check(page.id, read.content);
    assert.equal(checked.valid, false);
    assert.ok(checked.diagnostics.some(item => item.code === 'E_DEGRADED_WRITE'));
});

await check('after the extension is installed the same shapes round-trip: menu shadow, boolean slot, hidden mutation, number slot', async () => {
    schema = installed;
    assert.equal(missingExtensionBlocks(sprite.blocks._blocks, schema).size, 0, 'nothing is degraded any more');
    const read = await files.read(page.id);
    assert.match(read.content, /ghost\.go\(/);
    const written = await files.write(page.id, read.content, read.rev);
    assert.equal(written.normalizedEqualsInput, true);
    for (const id of ['go', 'go-m', 'if', 'if-e', 's1', 's2', 's3', 'mv', 'mv-n']) {
        assert.ok(table[id], `${id} kept its id`);
    }
    assert.equal(table['go-m'].opcode, 'ghost_menu_targets');
    assert.equal(table['go-m'].fields.targets.value, 'a b');
    assert.equal(table.if.inputs.COND.shadow, null, 'the Boolean slot stays shadow-less');
    assert.deepEqual([table.s1.mutation.tag, table.s2.mutation.tag, table.s3.mutation.tag], ['A', 'B', 'C']);
    assert.equal(table['mv-n'].opcode, 'math_number');
    assert.equal(blocksJson(), pristine, 'block table byte-identical after the round trip');
    schema = coreSchema;
});

await check('extension ids with underscores: longest known-id prefix, so my_ext is missing, not "my"', async () => {
    assert.equal(extensionOfOpcode('my_ext_go'), 'my', 'no hint: first segment');
    assert.equal(extensionOfOpcode('my_ext_go', ['my_ext']), 'my_ext');
    assert.equal(extensionOfOpcode('my_ext_go', ['my', 'my_ext']), 'my_ext', 'longest wins');
    assert.equal(extensionOfOpcode('my_ext', ['my_ext']), 'my', 'the id alone is not an opcode');
    const blocks = {a: {id: 'a', opcode: 'my_ext_go', inputs: {}, fields: {}, next: null, parent: null, topLevel: true, shadow: false}};
    // 文本影子积木不是 id 同样叫 text 的那个扩展的积木；真正的 text_ 积木仍算缺扩展
    assert.equal(missingExtensionBlocks({a: {opcode: 'text'}}, coreSchema, ['text']).size, 0);
    assert.deepEqual([...missingExtensionBlocks({a: {opcode: 'text_setFont'}}, coreSchema, ['text']).keys()], ['text']);
    assert.deepEqual([...missingExtensionBlocks(blocks, coreSchema, ['my_ext']).keys()], ['my_ext']);
    assert.deepEqual([...missingExtensionBlocks(blocks, coreSchema).keys()], ['my']);
    // 已装扩展的 schema 里带着它的 id：同一前缀的别的积木也能还原
    const known = {...coreSchema, my_ext_other: {shape: 'command', inputs: {}, fields: {}, parameters: [], category: 'my_ext',
        extension: {id: 'my_ext'}}};
    assert.deepEqual([...missingExtensionBlocks(blocks, known).keys()], ['my_ext']);
    assert.equal(withRawSpecs(coreSchema, blocks, ['my_ext']).my_ext_go.category, 'my_ext');
    // 降级预览打印成 my_ext.go(...)，不是 my.ext_go
    const text = api.printDsl(blocks, false, {}, {}, withRawSpecs(coreSchema, blocks, ['my_ext']), {});
    assert.match(text, /my_ext\.go\(/);
});

console.log(`${passed} degraded-write checks passed`);
