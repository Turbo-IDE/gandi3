import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const load = async entry => {
    const {outputFiles} = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm',
        write: false, logLevel: 'silent', alias: {'@': path.join(root, 'src')},
        plugins: [{name: 'render-stub', setup(build) {
            build.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
        }}]});
    return import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
};
const {vmProjectSources, createVmResource} = await load(path.join(here, '../vmProject.ts'));
const {VirtualFiles} = await load(path.join(here, '../virtualFiles.ts'));
const require = createRequire(import.meta.url);
const makeVM = require(path.join(root, '../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
await vm.loadProject(fs.readFileSync(path.join(root, '../vm/test/fixtures/default.sb3')));
const sprite = vm.runtime.targets.find(target => target.isOriginal && !target.isStage);
const stage = vm.runtime.getStageForTarget(sprite);
const coreSchema = JSON.parse(fs.readFileSync(path.join(root, 'src/dsl/core-schema.json'), 'utf8'));
let activeSchema = {...coreSchema};
let createCalls = 0;
let guardCalls = 0;
const options = {schema: () => activeSchema};
const files = new VirtualFiles(() => vmProjectSources(vm, options), (...args) => {
    createCalls++; return createVmResource(vm, args[0], args[1], undefined, undefined, {...options, commitGuard: args[2]});
});
const owner = files.sourceList().find(source => source.id === `sprite:${sprite.id}`);
const prefix = owner.path.slice(0, -'/sprite.json'.length);
const newPath = `${prefix}/game/lifecycle.js`;
const page = files.sourceList().find(source => source.id.startsWith(`blocks:${sprite.id}:`));
const scoped = files.withGuard(() => guardCalls++);
const before = () => JSON.stringify(vm.runtime.targets.map(target => [target.id, target.codeFiles,
    target.blocks._blocks, target.blocks._scripts, target.variables, target.comments, target.frames?._frames]));
const unchanged = before();
let result = await scoped.check(newPath, 'const score = stage.variable("prospectiveScore", 10);\n' +
    'const items = sprite.list("prospectiveItems", []); const ping = broadcast("prospectivePing");\n' +
    'control.start_as_clone(() => { looks.show(); });\nwhen.flagclicked(() => { data.set(score, 3); event.broadcast(ping); });');
assert.equal(result.valid, true, JSON.stringify(result));
assert.deepEqual(result.context, {path: newPath, targetId: sprite.id, targetPath: prefix, stageId: stage.id,
    page: 'prospective', schema: 'core-and-installed'});
assert.equal(before(), unchanged, 'check must not create declarations, pages, folders, blocks, comments or frames');
assert.equal(createCalls, 0);
assert.ok(guardCalls >= 2);
await assert.rejects(files.read(newPath), {code: 'E_NOT_FOUND'});
await assert.rejects(files.check(newPath), {code: 'E_NOT_FOUND'});
result = await files.check(newPath, 'missing.onReady(() => {});');
assert.equal(result.valid, false);
assert.ok(result.diagnostics.some(item => item.code === 'E_UNKNOWN_BLOCK' && item.path === newPath));
activeSchema = {...coreSchema, custom_onReady: {shape: 'hat', inputs: {}, fields: {}, category: 'custom'}};
result = await files.check(newPath, 'custom.onReady(() => { looks.show(); }); when.flagclicked(() => {});');
assert.equal(result.valid, true, JSON.stringify(result));
activeSchema = {...coreSchema};
assert.equal((await files.check(newPath, 'custom.onReady(() => {});')).valid, false, 'not installed means invalid');
for (const suffix of ['../evil.js', 'game/%2e%2e/evil.js', 'game//bad.js', 'game/%5cbad.js', 'game/%00bad.js',
    'game/%zz.js', 'game/', 'game/draft.txt']) {
    await assert.rejects(files.check(`${prefix}/${suffix}`, 'looks.show();'), {code: 'E_CHECK_PATH'}, suffix);
}
await assert.rejects(files.check(newPath.replace(/^\/[^/]+/, '/wrong-scene'), 'looks.show();'), {code: 'E_NOT_FOUND'});
await assert.rejects(files.check(newPath.replace(/~[^/]+\//, '~wrong/'), 'looks.show();'), {code: 'E_NOT_FOUND'});
// Read-only permission does not prevent compilation; the project/generation guard still applies.
const readonly = new VirtualFiles(() => vmProjectSources(vm, {...options, canWrite: () => false}));
assert.equal((await readonly.check(newPath, 'looks.show();')).valid, true);
assert.equal(before(), unchanged);
let canceled = false;
const canceledFiles = files.withGuard(() => {if (canceled) throw Object.assign(new Error('obsolete project'), {code: 'E_PROJECT'});});
canceled = true;
await assert.rejects(canceledFiles.check(newPath, 'looks.show();'), {code: 'E_PROJECT'});
// Same target cross-page procedures and existing variables use real project context.
const existing = await files.read(page.id);
await files.write(page.id, 'const shared = sprite.variable("checkShared", 99);\n' +
    'define("move %n", (steps) => { motion.movesteps(steps); });', existing.rev);
const shared = Object.values(sprite.variables).find(item => item.name === 'checkShared');
shared.value = 731;
const stable = before();
const originalRev = (await files.read(page.id)).rev;
result = await files.check(newPath, 'const shared = sprite.variable("checkShared", 0);\n' +
    'when.flagclicked(() => { call["move %n"](7); looks.say(shared); });');
assert.equal(result.valid, true, JSON.stringify(result));
assert.equal(shared.value, 731);
assert.equal(before(), stable);
assert.equal((await files.read(page.id)).rev, originalRev);
const existingResult = await files.check(page.id, (await files.read(page.id)).content);
assert.equal(existingResult.context.page, 'existing');
assert.equal(existingResult.context.targetId, sprite.id);
// Prior check never weakens write CAS, including hidden/runtime variable dependencies.
shared.value++;
await assert.rejects(files.write(page.id, 'looks.show();', originalRev), {code: 'E_CONFLICT'});
const readSources = vmProjectSources(vm, options);
const oldOwner = readSources.find(source => source.id === owner.id);
const removed = vm.runtime.getTargetById;
vm.runtime.getTargetById = () => undefined;
const sceneLookup = vm.runtime.scenes.getTargetInAnyScene;
vm.runtime.scenes.getTargetInAnyScene = () => undefined;
assert.throws(() => oldOwner.checkChild(newPath, 'looks.show();'), {code: 'E_CONFLICT'});
vm.runtime.getTargetById = removed;
vm.runtime.scenes.getTargetInAnyScene = sceneLookup;
vm.quit();
console.log('Prospective page check: declarations/context/schema/path/scoped guards/readonly/cross-page procedure/full CAS passed');
process.exit(0);
