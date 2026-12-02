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
const legacyTarget = vm.runtime.targets.find(item => item.isOriginal && !item.isStage);
legacyTarget.codeFiles = undefined;
const legacyEntry = (await files.list()).find(item => item.id.startsWith(`blocks:${legacyTarget.id}:`));
assert.ok(legacyEntry);
await files.read(legacyEntry.id);
assert.equal(legacyTarget.codeFiles, undefined, 'Listing and reading must not create project page metadata');
await files.write(legacyEntry.id, 'when.flagclicked(() => { motion.movesteps(3); });',
    legacyEntry.rev);
assert.ok(legacyTarget.codeFiles?.files?.length, 'First edit should persist page metadata');
const entries = await files.list();
// 角色属性和引擎物体能写（下面单独测），其余是从作品算出来的只读视图
for (const kind of ['overview', 'guide', 'order', 'library']) {
    const entry = entries.find(file => file.kind === kind);
    assert.ok(entry, `Missing ${kind} virtual file`);
    assert.equal(entry.writable, false);
    await assert.rejects(files.write(entry.id, '', entry.rev), {code: 'E_READ_ONLY'});
}
assert.match((await files.read('project:overview')).content, /Gandi 3 project/);
const script = entries.find(file => file.kind === 'blocks');
assert.ok(script);
assert.ok(entries.some(file => file.kind === 'svg' || file.kind === 'png'));
const vectorFile = entries.find(file => file.kind === 'svg');
if (vectorFile) {
    // VM 生成的 id 里可能有冒号，不能按冒号拆：按已知的角色 id 前缀对
    const vectorTarget = vm.runtime.targets.find(target => vectorFile.id.startsWith(`costume:${target.id}:`));
    const vectorId = vectorFile.id.slice(`costume:${vectorTarget.id}:`.length);
    const vector = vectorTarget.getCostumes().find(costume => costume.id === vectorId);
    const resized = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="20" ' +
        'viewBox="0 0 16 20" data-rotation-center-x="7" data-rotation-center-y="12">' +
        '<rect width="16" height="20" fill="#f00"/></svg>';
    await files.write(vectorFile.id, resized, vectorFile.rev);
    assert.equal(vector.rotationCenterX, 7);
    assert.equal(vector.rotationCenterY, 12);
}
const original = await files.read(script.id);
assert.doesNotMatch(original.content, /@gandi3-state/, 'Live DSL should not expose encoded VM state');
assert.equal((await files.check(script.id, original.content)).valid, true,
    'An unedited existing DSL file should pass its own checker');
const invalidDsl = 'when.flagclicked(() => { imaginary.block({}); });';
const checked = await files.check(script.id, invalidDsl);
assert.equal(checked.valid, false);
assert.ok(checked.diagnostics.some(diagnostic => diagnostic.code === 'E_UNKNOWN_BLOCK'));
assert.equal((await files.read(script.id)).rev, original.rev, 'check must not write');
await assert.rejects(files.write(script.id, invalidDsl, original.rev), error =>
    error.code === 'E_DSL' && error.details?.some(diagnostic => diagnostic.code === 'E_UNKNOWN_BLOCK'));
const code = 'when.flagclicked(() => { motion.movesteps(7); });';
let saved = await files.write(script.id, code, original.rev);
assert.match(saved.content, /motion\.movesteps/);
await assert.rejects(files.write(script.id, code, original.rev), {code: 'E_CONFLICT'});
const target = vm.runtime.targets.find(item => item.isOriginal && script.id.startsWith(`blocks:${item.id}:`));
assert.ok(target, `Missing target for ${script.id}`);
const targetId = target.id;
assert.ok(Object.values(target.blocks._blocks).some(block => block.opcode === 'motion_movesteps'));
const twoScripts = '@at(10, 20) when.flagclicked(() => { motion.movesteps(7); });\n' +
    '@at(40, 90) when.keypressed("space", () => { looks.show(); });';
saved = await files.write(script.id, twoScripts, saved.rev);
const untouched = Object.values(target.blocks._blocks).find(block => block.opcode === 'looks_show');
assert.ok(untouched);
saved = await files.write(script.id, twoScripts.replace('motion.movesteps(7)', 'motion.movesteps(8)'), saved.rev);
assert.strictEqual(target.blocks._blocks[untouched.id], untouched,
    'A separate script must keep its VM block object, not just its ID');
const visible = await files.read(script.id);
untouched.mutation = {tagName: 'mutation', children: [], hiddenRevisionTest: 'changed'};
const hiddenChanged = await files.read(script.id);
assert.equal(hiddenChanged.content, visible.content);
assert.notEqual(hiddenChanged.rev, visible.rev, 'Unprinted VM changes must still invalidate the revision');
await assert.rejects(files.write(script.id, visible.content, visible.rev), {code: 'E_CONFLICT'});
delete untouched.mutation;
const variableFile = (await files.list()).find(item => item.id === `variables:${targetId}`);
const beforeVariables = await files.read(variableFile.id);
const value = JSON.parse(beforeVariables.content);
const newId = 'agent-test-variable';
value[newId] = {id: newId, name: 'agentScore', type: '', value: 3, isCloud: false};
await files.write(variableFile.id, JSON.stringify(value), beforeVariables.rev);
assert.equal(target.variables[newId].value, 3);
target.variables[newId]._slot = {owner: target.variables};
assert.equal(JSON.parse((await files.read(variableFile.id)).content)[newId].value, 3,
    'Variable VFS must not serialize runtime slot cycles');
delete target.variables[newId]._slot;
const declared = await files.read(variableFile.id);
const useVariable = `const agentScore = ${target.isStage ? 'stage' : 'sprite'}.variable("agentScore", 3);\n` +
    'when.flagclicked(() => { data.set(agentScore, 4); });';
await files.write(script.id, useVariable, (await files.read(script.id)).rev);
assert.ok(Object.values(target.blocks._blocks).some(block => block.fields?.VARIABLE?.id === newId));
const stage = vm.runtime.scenes.entryStage();
const afterVariableScript = await files.read(script.id);
await files.write(script.id, 'const agentPing = broadcast("agentPing");\n' +
    'when.flagclicked(() => { event.broadcast(agentPing); });',
    afterVariableScript.rev);
assert.ok(Object.values(stage.variables).some(variable => variable.type === 'broadcast_msg' && variable.name === 'agentPing'));
await assert.rejects(files.write(variableFile.id, '{}', (await files.read(variableFile.id)).rev), {code: 'E_VARIABLES'});
// 删除 / 改名：在用的变量删不掉（说明谁在用），没人用的可以改名、删除
{
    const broadcastScript = (await files.read(script.id));
    await files.write(script.id, useVariable, broadcastScript.rev);
    const current = JSON.parse((await files.read(variableFile.id)).content);
    const usedOnly = {...current}; delete usedOnly[newId];
    await assert.rejects(files.write(variableFile.id, JSON.stringify(usedOnly), (await files.read(variableFile.id)).rev),
        error => error.code === 'E_VARIABLES' && /still used/.test(error.message));
    const tempId = 'agent-temp-variable';
    await files.write(variableFile.id, JSON.stringify({...current, [tempId]: {id: tempId, name: 'agentTemp', type: '', value: 1, isCloud: false}}),
        (await files.read(variableFile.id)).rev);
    assert.ok(target.variables[tempId]);
    const withTemp = JSON.parse((await files.read(variableFile.id)).content);
    await files.write(variableFile.id, JSON.stringify({...withTemp, [tempId]: {...withTemp[tempId], name: 'agentTemp2'}}),
        (await files.read(variableFile.id)).rev);
    assert.equal(target.variables[tempId].name, 'agentTemp2');
    await assert.rejects(files.write(variableFile.id, JSON.stringify({...withTemp, [tempId]: {...withTemp[tempId], name: 'agentScore'}}),
        (await files.read(variableFile.id)).rev), {code: 'E_VARIABLES'});
    await assert.rejects(files.write(variableFile.id, JSON.stringify({...withTemp, [tempId]: {...withTemp[tempId], type: 'list', value: []}}),
        (await files.read(variableFile.id)).rev), {code: 'E_VARIABLES'});
    const afterRename = JSON.parse((await files.read(variableFile.id)).content);
    delete afterRename[tempId];
    await files.write(variableFile.id, JSON.stringify(afterRename), (await files.read(variableFile.id)).rev);
    assert.equal(target.variables[tempId], undefined);
    await files.write(script.id, broadcastScript.content, (await files.read(script.id)).rev);
}
const scripts = new VirtualFiles(() => vmProjectSources(vm), (filePath, body, commitGuard) => createVmScript(vm, filePath, body, undefined, commitGuard));
const automation = await scripts.write('/自动化/scripts/createBird.js',
    'async function main({input}) { return {bird: input.name}; }', null);
assert.equal(automation.kind, 'script');
assert.equal((await scripts.list('/自动化/scripts/')).length, 1);
assert.equal((await scripts.list('/代码/')).some(file => file.id === automation.id), false);
await assert.rejects(scripts.write(automation.path, 'duplicate', null), {code: 'E_CONFLICT'});
await assert.rejects(scripts.write('/自动化/scripts/../evil.js', 'bad', null), {code: 'E_CREATE'});
await assert.rejects(scripts.write('/自动化/scripts/large.js', 'x'.repeat(256 * 1024 + 1), null), {code: 'E_SIZE'});
const readOnlyScripts = new VirtualFiles(() => vmProjectSources(vm, {canWrite: () => false}),
    (filePath, body, commitGuard) => createVmScript(vm, filePath, body, () => false, commitGuard));
await assert.rejects(readOnlyScripts.write('/自动化/scripts/blocked.js', 'bad', null), {code: 'E_PERM'});
await assert.rejects(readOnlyScripts.write(automation.id, 'bad', automation.rev), {code: 'E_PERM'});
const archive = await vm.saveProjectSb3('nodebuffer');
const loaded = makeVM();
loaded.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(loaded.runtime.storage);
await loaded.loadProject(archive);
const reloaded = loaded.runtime.scenes.getTargetInAnyScene(targetId);
assert.ok(Object.values(reloaded.blocks._blocks).some(block => block.opcode === 'event_broadcast'));
assert.equal(reloaded.variables[newId].value, 3);
const restoredScripts = new VirtualFiles(() => vmProjectSources(loaded));
assert.equal((await restoredScripts.read(automation.path)).content, automation.content);
const jsType = vm.runtime.storage.AssetType.JavaScript;
if (jsType) {
    vm.createGandiAssetFile('agenttest', jsType, 'let x = 1;');
    const codeFile = (await files.list()).find(file => file.kind === 'code' && file.path.endsWith('agenttest.js'));
    assert.ok(codeFile);
    assert.equal((await files.write(codeFile.id, 'let x = 2;', codeFile.rev)).content, 'let x = 2;');
}
// 检查和写入同一条路：列表积木写进当前角色，检查、写入都过；字段类型和变量对不上时两边都报 E_VAR_TYPE
{
    const sprite = vm.runtime.targets.find(item => item.isOriginal && !item.isStage);
    const varsFile = (await files.list()).find(file => file.id === `variables:${sprite.id}`);
    const declared = JSON.parse((await files.read(varsFile.id)).content);
    declared['list-check'] = {name: '检查列表', type: 'list', value: []};
    await files.write(varsFile.id, JSON.stringify(declared), (await files.read(varsFile.id)).rev);
    const pageFile = (await files.list()).find(file => file.id.startsWith(`blocks:${sprite.id}:`));
    const dsl = 'when.flagclicked(() => {\n    data.deletealloflist("检查列表");\n    data.addtolist("a", "检查列表");\n});\n';
    const checked = await files.check(pageFile.id, dsl);
    assert.equal(checked.valid, true, JSON.stringify(checked.diagnostics));
    await files.write(pageFile.id, dsl, (await files.read(pageFile.id)).rev);
    const listFields = Object.values(sprite.blocks._blocks).filter(b => b.fields?.LIST).map(b => b.fields.LIST);
    assert.equal(listFields.length, 2);
    assert.ok(listFields.every(field => field.variableType === 'list'), JSON.stringify(listFields));
    // 修复前的样子：列表字段没带 variableType（积木库当普通变量比，装页时抛）
    const broken = {b: {id: 'b', opcode: 'data_addtolist', fields: {LIST: {name: 'LIST', id: 'list-check', value: '检查列表'}}}};
    const problems = checkVariableFields(broken, [sprite], [], [], '/p.js');
    assert.equal(problems.length, 1);
    assert.equal(problems[0].code, 'E_VAR_TYPE');
    // 类型对得上、指向不存在的变量（积木库会补一个）都不报
    assert.equal(checkVariableFields({b: {id: 'b', opcode: 'data_addtolist', fields: {LIST: {name: 'LIST', id: 'list-check',
        value: '检查列表', variableType: 'list'}}}}, [sprite], [], [], '/p.js').length, 0);
    assert.equal(checkVariableFields({b: {id: 'b', opcode: 'data_setvariableto', fields: {VARIABLE: {name: 'VARIABLE',
        id: 'nowhere', value: 'x'}}}}, [sprite], [], [], '/p.js').length, 0);
}
vm.quit();
loaded.quit();
console.log('VM virtual file list, DSL write, revision, SB3 reload and check/write variable-type parity passed');
