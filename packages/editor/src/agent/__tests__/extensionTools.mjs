import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const loaded = new Set();
const calls = [];
let room = null;
let joining = null;
globalThis.__extensionToolTest = {loaded, calls, get room() { return room; }, get joining() { return joining; }};
const entries = [
    {id: 'gandiLighting', name: '光照', description: '光源', tag: 'gandi'},
    {id: 'gandiParticles', name: '粒子', description: '粒子', tag: 'gandi'},
    {id: 'gandiPhysics', name: '物理', description: '物理引擎', tag: 'gandi'},
    {id: 'GandiKamera', name: 'Kamera 相机', description: '舞台镜头', tag: 'gandi'},
    {id: 'videoSensing', name: '视频侦测', description: '摄像头动作', tag: 'scratch'},
    {id: 'hidden', name: '隐藏', description: '', tag: 'experimental', hidden: true},
    {id: '', name: '自定义扩展', description: '', tag: 'custom', promptForUrl: true}
];
globalThis.__extensionToolTest.entries = entries;
const stubs = {
    '@/collab/session': 'export const getCollabState = () => ({room: globalThis.__extensionToolTest.room, joining: globalThis.__extensionToolTest.joining, perms: ["edit.project"]});',
    '@/i18n': 'export const t = (value, params = {}) => value.replace(/\\{(\\w+)\\}/g, (_, key) => params[key]);',
    '@/extensions/catalogue': 'export const BUILTIN = [{id: "gandiLighting"}]; export const CCW_DEPENDENT_EXTENSIONS = {};',
    '@/extensions/marketplace': 'export const hasMarketplace = () => true; export const marketplaceId = value => null; export const marketplaceURL = async value => value === "mduiPro" ? "https://example.test/mduiPro.js" : null;',
    '@/extensions/services': 'export const serviceURLs = () => ["https://example.test/service.js"];',
    '@/extensions/library': `export const getExtensionLibraryState = async () => ({
        entries: globalThis.__extensionToolTest.entries, loaded: globalThis.__extensionToolTest.loaded});
        export const install = async entry => {
            globalThis.__extensionToolTest.calls.push(entry.id);
            globalThis.__extensionToolTest.loaded.add(entry.id);
        };`,
    '@/vm/engine': `export const engine = {vm: {extensionManager: {
        _loadedExtensions: globalThis.__extensionToolTest.loaded,
        isExtensionLoaded: id => globalThis.__extensionToolTest.loaded.has(id),
        isExtensionURLLoaded: url => globalThis.__extensionToolTest.calls.includes(url),
        loadExtensionURL: async url => { globalThis.__extensionToolTest.calls.push(url);
            globalThis.__extensionToolTest.loaded.add('WitCatHTML'); return ['WitCatHTML']; }
    }}};`
};
const {outputFiles} = await build({entryPoints: [path.join(here, '../extensionTools.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [{name: 'extension-tool-test', setup(plugin) {
        for (const [name, contents] of Object.entries(stubs)) {
            plugin.onResolve({filter: new RegExp(`^${name}$`)}, () => ({path: name, namespace: 'stub'}));
            plugin.onLoad({filter: /.*/, namespace: 'stub'}, args => ({contents: stubs[args.path]}));
        }
    }}]});
const {listExtensions, lookupExtension, addExtension} = await import(`data:text/javascript;base64,${
    Buffer.from(outputFiles[0].contents).toString('base64')}`);
assert.deepEqual((await listExtensions()).extensions.map(entry => entry.extensionId),
    ['gandiLighting', 'gandiParticles', 'gandiPhysics', 'GandiKamera', 'videoSensing']);
for (const [id, queries] of Object.entries({
    GandiKamera: ['camera', 'ＣＡＭＥＲＡ', '相机', 'camera follow', 'fixed HUD', 'side-scrolling', '跟随角色', '固定屏幕'],
    gandiPhysics: ['physics', '物理', 'rigid body', 'gravity', '碰撞', '平台跳跃'],
    gandiParticles: ['particle', 'particles', '粒子', 'spark', 'emitter', '拖尾', '烟雾'],
    gandiLighting: ['light', 'lighting', '光照', 'shadow', '环境光', '聚光'],
    videoSensing: ['webcam', '摄像头', 'motion detection']
})) for (const query of queries) {
    assert.deepEqual((await listExtensions(query)).extensions.map(entry => entry.extensionId), [id], query);
}
assert.equal((await listExtensions('unlisted service capability')).count, 0);
assert.equal((await listExtensions('unlisted service capability')).catalogue.complete, false);
// 服务不返回相机时，别名不能制造虚假的 found/installable；仍保留 incomplete 语义。
const camera = entries.splice(entries.findIndex(entry => entry.id === 'GandiKamera'), 1)[0];
assert.equal((await listExtensions('camera')).count, 0);
assert.equal((await lookupExtension('GandiKamera')).unknown, true);
entries.push(camera);
// 英文服务元数据同样支持中文发现，不依赖当前界面语言。
const physics = entries.find(entry => entry.id === 'gandiPhysics');
physics.name = 'Dynamics'; physics.description = 'Bodies and joints';
assert.deepEqual((await listExtensions('物理')).extensions.map(entry => entry.extensionId), ['gandiPhysics']);
assert.equal((await listExtensions()).catalogue.complete, false, 'the marketplace is not fully enumerated');
assert.equal((await lookupExtension('mduiPro')).source, 'marketplace');
assert.equal((await lookupExtension('unknown')).unknown, true);
assert.deepEqual(await addExtension('gandiLighting'),
    {extensionId: 'gandiLighting', name: '光照', loaded: true, alreadyLoaded: false});
assert.deepEqual(await addExtension('gandiLighting'),
    {extensionId: 'gandiLighting', name: '光照', loaded: true, alreadyLoaded: true});
assert.deepEqual(calls, ['gandiLighting']);
assert.deepEqual(await addExtension('mduiPro'), {extensionId: 'WitCatHTML', extensionIds: ['WitCatHTML'], marketplaceId: 'mduiPro',
    loaded: true, alreadyLoaded: false, source: 'marketplace'});
assert.deepEqual(calls, ['gandiLighting', 'https://example.test/mduiPro.js']);
await assert.rejects(addExtension('hidden'), {code: 'E_EXTENSION'});
await assert.rejects(addExtension('https://example.com/extension.js'), {code: 'E_EXTENSION'});
// 正在进入协作（作品换到一半）：不装
joining = 'load';
await assert.rejects(addExtension('gandiParticles'), {code: 'E_PERM'});
assert.deepEqual(calls, ['gandiLighting', 'https://example.test/mduiPro.js']);
joining = null;
// 协作中照常装（权限 edit.project 由 tools.tsx 检查；扩展记在作品元数据里，随同步进协作文档）
room = {id: 'active'};
assert.deepEqual(await addExtension('gandiParticles'),
    {extensionId: 'gandiParticles', name: '粒子', loaded: true, alreadyLoaded: false});
assert.deepEqual(calls, ['gandiLighting', 'https://example.test/mduiPro.js', 'gandiParticles']);
console.log('MCP extension catalogue, install, idempotency, hidden entries, joining guard and in-room install passed');
