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

const list = await files.list('');
const sprite = vm.runtime.targets.find(t => !t.isStage);
const stage = vm.runtime.getTargetForStage();
const spritePage = list.find(f => f.kind === 'blocks' && f.id.includes(sprite.id));
const stageVars = list.find(f => f.kind === 'variables' && f.id === 'variables:' + stage.id);
const spriteVars = list.find(f => f.kind === 'variables' && f.id === 'variables:' + sprite.id);
console.log('page', spritePage?.path, '|', stageVars?.path, '|', spriteVars?.path);
const rd = async f => await files.read(f.id);
const attempt = async (label, run) => { try { await run(); console.log(label, 'OK'); } catch (e) { console.log(label, 'REFUSED', e.code, String(e.message).slice(0, 160)); } };

// 1) a list on the stage, then a sprite-local list with the same name that hides it
let sv = await rd(stageVars); let o = JSON.parse(sv.content);
o.g1 = {id: 'g1', name: 'mapRows', type: 'list', value: ['a'], isCloud: false};
await files.write(stageVars.id, JSON.stringify(o), sv.rev);
let pv = await rd(spriteVars); let p = JSON.parse(pv.content);
p.l1 = {id: 'l1', name: 'mapRows', type: 'list', value: [], isCloud: false};
await attempt('declare local with the same name', async () => files.write(spriteVars.id, JSON.stringify(p), pv.rev));

const ids = () => Object.values(sprite.blocks._blocks).filter(b => b.fields?.LIST).map(b => b.fields.LIST.id);
let pg = await rd(spritePage);
await attempt('page uses sprite.list', async () => files.write(spritePage.id,
    'const mapRows = sprite.list("mapRows", []);\nwhen.flagclicked(() => { mapRows.push(1); });', pg.rev));
console.log('  block list ids', ids());

// 2) the fix an agent would do: point the page at the stage list, then remove the local one
pg = await rd(spritePage);
await attempt('page rewritten to stage.list', async () => files.write(spritePage.id,
    'const mapRows = stage.list("mapRows", []);\nwhen.flagclicked(() => { mapRows.push(1); });', pg.rev));
console.log('  block list ids', ids());
pv = await rd(spriteVars); p = JSON.parse(pv.content); delete p.l1;
await attempt('remove the now unused local list', async () => files.write(spriteVars.id, JSON.stringify(p), pv.rev));
console.log('  local still there:', !!sprite.variables.l1);

// 3) removing a stage variable nobody uses, while a sprite has a local of the same name that IS used
sv = await rd(stageVars); o = JSON.parse(sv.content);
o.g2 = {id: 'g2', name: 'hp', type: '', value: 0, isCloud: false};
await files.write(stageVars.id, JSON.stringify(o), sv.rev);
pv = await rd(spriteVars); p = JSON.parse(pv.content);
p.l2 = {id: 'l2', name: 'hp', type: '', value: 0, isCloud: false};
await attempt('declare local hp', async () => files.write(spriteVars.id, JSON.stringify(p), pv.rev));
pg = await rd(spritePage);
await attempt('page uses local hp', async () => files.write(spritePage.id,
    'const hp = sprite.variable("hp", 0);\nwhen.flagclicked(() => { hp = 3; });', pg.rev));
sv = await rd(stageVars); o = JSON.parse(sv.content); delete o.g2;
await attempt('remove unused stage hp', async () => files.write(stageVars.id, JSON.stringify(o), sv.rev));
console.log('  stage hp still there:', !!stage.variables.g2);
// 回归：同名的局部 / 全局变量按 id 判断是否在用，互不误伤
assert.equal(sprite.variables.l1, undefined, 'unused sprite-local list must be removable once the page points at the stage list');
assert.ok(stage.variables.g1, 'the stage list stays');
assert.equal(stage.variables.g2, undefined, 'unused stage variable must be removable while a same-named local is in use');
assert.ok(sprite.variables.l2, 'the local in use stays');
console.log('Same-named local/global variables: usage is decided by id passed');
