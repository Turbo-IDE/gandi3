// 缺扩展页的只读预览统一写块式：页上同时有已装的「高级数据结构」积木和没装的扩展积木时，预览里不混出
// 「一半糖（size(o)、store.set）一半块式」；装上缺的扩展之后读到的是正式写法（糖）。真 VM + 真 vmProjectSources / VirtualFiles。
// 另：带下划线的扩展 id 在预览里按已知 id 的最长前缀还原。
//
//   node src/agent/__tests__/previewSugar.mjs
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
        "export {VirtualFiles} from './virtualFiles.ts';",
        "export {exportSchema, compileDsl} from '@/dsl';",
        "export {installGandiAssetTypes} from '@/vm/gandiAssets';"
    ].join('\n'), resolveDir: path.resolve(here, '..'), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'},
    plugins: [{name: 'browser-render-stub', setup(b) {
        b.onResolve({filter: /sound2[/]audio[/]render$/}, () => ({path: 'sound2-render', external: true}));
    }}]
});
const api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const {vmProjectSources, createVmResource, missingExtensionBlocks, withRawSpecs, VirtualFiles, exportSchema, compileDsl, installGandiAssetTypes} = api;
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const coreSchema = JSON.parse(fs.readFileSync(path.resolve(root, 'src/dsl/core-schema.json'), 'utf8'));
const legacy = JSON.parse(fs.readFileSync(path.resolve(root, 'src/dsl/__tests__/fixtures/moreDataTypes-getInfo.json'), 'utf8'));
let passed = 0;
const check = async (name, run) => {await run(); passed++; console.log(`PASS ${name}`);};

const vm = makeVM();
await vm.runtime.gandi && (vm.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(vm.runtime.storage));
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const sprite = vm.runtime.targets.find(t => t.isOriginal && !t.isStage);
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};
const ghostInfo = {id: 'my_ghost', blocks: [{opcode: 'go', blockType: 'command', text: 'go [N]', arguments: {N: {type: 'number', defaultValue: 1}}}]};
const mdtInfo = {id: 'moreDataTypes', blocks: legacy.blocks, menus: legacy.menus};
const withGhost = {...coreSchema, ...exportSchema(emptyBlockly, [mdtInfo, ghostInfo])};
const withoutGhost = {...coreSchema, ...exportSchema(emptyBlockly, [mdtInfo])};
let schema = withoutGhost;
// 扩展注册表（官方 / 自定义 / 已装）里有 my_ghost：预览按已知 id 还原带下划线的 id
const files = new VirtualFiles(() => vmProjectSources(vm, {schema: () => schema, knownExtensionIds: () => ['my_ghost']}),
    (p, c, commitGuard) => createVmResource(vm, p, c, undefined, undefined, {schema: () => schema, commitGuard}));

// 一页：糖积木（size / store.set / push）和一块没装扩展的积木混在一起
const source = [
    'const o = sprite.variable("o", 0);', 'const r = sprite.variable("r", 0);', '',
    'when.flagclicked(() => {', '    o = { a: r };', '    r = size(o);', '    store.set("k", 2);', '    o.items.push(1);', '    my_ghost.go(3);', '});', ''].join('\n');
const compiled = compileDsl(source, {schema: withGhost, autoLayout: false});
assert.deepEqual(compiled.diagnostics, [], JSON.stringify(compiled.diagnostics));
for (const variable of compiled.createdVariables) {
    sprite.createVariable(variable.id, variable.name, variable.type, false);
    sprite.variables[variable.id].value = variable.value;
}
for (const block of Object.values(compiled.blocks)) sprite.blocks.createBlock(block);
sprite.blocks.resetCache();
const pageOf = async () => (await files.list()).find(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${sprite.id}:`));
const page = await pageOf();

await check('a page with an uninstalled extension reads as an all-block-form preview (no half sugar, half blocks)', async () => {
    assert.deepEqual([...missingExtensionBlocks(sprite.blocks._blocks, withoutGhost, ['my_ghost']).keys()], ['my_ghost']);
    const read = await files.read(page.id);
    assert.match(read.content, /my_ghost\.go\(/, read.content);
    assert.match(read.content, /moreDataTypes\.sizeOfObject\(/, read.content);
    assert.match(read.content, /moreDataTypes\.setTempData\(/, read.content);
    assert.match(read.content, /moreDataTypes\.addItemToList2\(/, read.content);
    assert.ok(!/\bsize\(o\)|store\.set\(|\.push\(/.test(read.content), read.content);
});

await check('once the missing extension is installed the same page reads as sugar again', async () => {
    schema = withGhost;
    const read = await files.read(page.id);
    assert.match(read.content, /size\(o\)/, read.content);
    assert.match(read.content, /store\.set\("k", 2\)/, read.content);
    assert.match(read.content, /my_ghost\.go\(3\)/, read.content);
    assert.ok(!/moreDataTypes\.sizeOfObject\(/.test(read.content), read.content);
});

await check('an uninstalled extension whose id has an underscore is named by its longest known id in the preview helpers', async () => {
    // schema 里还有 my_ghost 的另一块积木时，操作码 my_ghost_go 还原成 my_ghost（不是 my）
    const known = {...coreSchema, ...exportSchema(emptyBlockly, [mdtInfo, {id: 'my_ghost', blocks: [{opcode: 'stop', blockType: 'command', text: 'stop'}]}])};
    assert.deepEqual([...missingExtensionBlocks(sprite.blocks._blocks, known).keys()], ['my_ghost']);
    // 注册表里有 id、schema 里一块也没有：靠已知 id
    assert.deepEqual([...missingExtensionBlocks(sprite.blocks._blocks, withoutGhost, ['my_ghost']).keys()], ['my_ghost']);
    const raw = withRawSpecs(withoutGhost, sprite.blocks._blocks, ['my_ghost']);
    assert.equal(raw.my_ghost_go.category, 'my_ghost');
});

console.log(`Preview without half sugar: ${passed}/${passed} passed`);
