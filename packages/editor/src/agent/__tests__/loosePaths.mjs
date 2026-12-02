import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../vmProject.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    plugins: [{name: 'browser-render-stub', setup(build) {
        build.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
    }}]});
const {vmProjectSources, createVmScript, checkVariableFields} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const {outputFiles: catalogFiles} = await build({entryPoints: [path.resolve(here, '../virtualFiles.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {VirtualFiles} = await import(`data:text/javascript;base64,${Buffer.from(catalogFiles[0].contents).toString('base64')}`);
const {outputFiles: storageFiles} = await build({entryPoints: [path.resolve(root, 'src/vm/gandiAssets.ts')],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'}});
const {installGandiAssetTypes} = await import(`data:text/javascript;base64,${Buffer.from(storageFiles[0].contents).toString('base64')}`);
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
vm.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(vm.runtime.storage);
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const files = new VirtualFiles(() => vmProjectSources(vm));

// 省略 ~标识 的路径：读、列、写、检查、删除都认；歧义报 E_AMBIGUOUS；规范路径照旧。
const {outputFiles: patchFiles} = await build({stdin: {contents: `export {applyPatch} from './applyPatch';`, resolveDir: path.resolve(here, '..'), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'},
    plugins: [{name: 'stub', setup(b) { b.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true})); }}]});
const {applyPatch} = await import(`data:text/javascript;base64,${Buffer.from(patchFiles[0].contents).toString('base64')}`);
const all = await files.list('');
const sprite = vm.runtime.targets.find(t => !t.isStage);
const spriteJson = all.find(f => f.kind === 'sprite' && f.id.includes(sprite.id));
const page = all.find(f => f.kind === 'blocks' && f.id.includes(sprite.id));
const costume = all.find(f => f.kind === 'svg' && f.path.startsWith(spriteJson.path.replace(/sprite\.json$/, '')));
// 规范路径 -> 只写名字的路径：每段去掉 ~标识
// 规范路径 -> 只写名字的路径：用真实的名字拼，不按字符切（标识里可能有点号和波浪号）
const sceneName = page.path.split('/')[1].slice(0, page.path.split('/')[1].indexOf('~'));
const shortRoot = `/${sceneName}/${sprite.getName()}/`;
const costumeName = sprite.getCostumes().find(item => costume.id.endsWith(`:${item.id}`)).name;
const short = canonical => canonical === page.path ? `${shortRoot}main.js` :
    canonical === costume.path ? `${shortRoot}造型/${costumeName}.svg` : `${shortRoot}sprite.json`;
const shortPage = short(page.path), shortCostume = short(costume.path), shortDir = short(spriteJson.path).replace(/sprite\.json$/, '');
assert.notEqual(shortPage, page.path);
assert.ok(!/~/.test(shortPage) && !/~/.test(shortCostume), `${shortPage} ${shortCostume}`);
assert.equal(files.canonicalPath(shortPage), page.path);
assert.equal(files.canonicalPath(page.path), page.path, 'canonical paths are untouched');
assert.equal(files.canonicalPath(page.id), page.id, 'ids are untouched');

// 读、列
const read = await files.read(shortPage);
assert.equal(read.path, page.path, 'results always carry the canonical path');
const listed = await files.list(shortDir);
assert.ok(listed.length > 2 && listed.every(f => f.path.startsWith(spriteJson.path.replace(/sprite\.json$/, ''))));
assert.equal((await files.list(shortDir + '造型/')).filter(f => f.kind === 'svg').length, sprite.getCostumes().length);

// 写、检查
const written = await files.write(shortPage, 'when.flagclicked(() => { looks.say("short"); });', read.rev);
assert.equal(written.path, page.path);
assert.equal((await files.check(shortPage)).valid, true);
assert.equal((await files.check(shortPage, 'when.flagclicked(() => { looks.say("draft"); });')).valid, true);

// 不存在的：原样报找不到，不会对到别的文件上
await assert.rejects(files.read(shortDir + 'nope.js'), {code: 'E_NOT_FOUND'});
await assert.rejects(files.read('/不存在的场景/x/main.js'), {code: 'E_NOT_FOUND'});

// 歧义：两张名字相同的造型（Scratch 允许 id 不同、名字相同的情况由 VM 改名避免，这里直接造）
const twin = sprite.getCostumes()[1];
const originalName = twin.name;
twin.name = sprite.getCostumes()[0].name;
await assert.rejects(files.read(shortCostume), error => error.code === 'E_AMBIGUOUS' && error.details?.candidates?.length === 2);
twin.name = originalName;

// 删除：补丁里写短路径
const before = sprite.getCostumes().length;
await applyPatch(files, `*** Begin Patch\n*** Delete File: ${shortCostume}\n*** End Patch\n`);
assert.equal(sprite.getCostumes().length, before - 1);
console.log('Paths without ~id: read, list, write, check, delete, ambiguity and canonical passthrough passed');
