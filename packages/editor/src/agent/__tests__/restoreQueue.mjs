// 不依赖浏览器：模拟 IDB 事务完成时机，验证保存串行与定时入口。
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const rows = new Map();
let active = 0, peak = 0, sequence = 0, tick = () => {}, dirty;
globalThis.__restoreFixture = {
    vm: {saveProjectSb3: async () => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 5)); active--; return new Blob(['project ' + ++sequence]); },
        runtime: {on: (event, fn) => { if (event === 'PROJECT_CHANGED') dirty = fn; }}, on: () => {},
        // 扩展：装了但还没有积木在用的不进 sb3，装载作品时 VM 只装 sb3 里记的那些（这里一律清空）
        extensionManager: {
            _loadedExtensions: new Map(),
            getExtensionURLs () { return Object.fromEntries([...this._loadedExtensions.keys()].filter(id => id !== 'pen').map(id => [id, `https://ext/${id}.js`])); },
            isExtensionLoaded (id) { return this._loadedExtensions.has(id); },
            async loadExtensionURL (url) {
                if (url.includes('broken')) throw new Error('offline');
                this._loadedExtensions.set(url.startsWith('https://ext/') ? url.slice(12, -3) : url, 'service');
            }
        }},
    async snapshotFiles() { return {'project.json': new Uint8Array(await (await globalThis.__restoreFixture.vm.saveProjectSb3()).arrayBuffer())}; },
    loadProject: async () => { globalThis.__restoreFixture.vm.extensionManager._loadedExtensions.clear(); },
    captureStage: () => null
};
globalThis.document = {hidden: false};
globalThis.localStorage = {getItem: () => '5', setItem: () => {}};
globalThis.window = {setInterval: fn => { tick = fn; return 1; }, clearInterval: () => {},
    // 自动存是「停手之后」：改动排一个 setTimeout，测试手动 tick() 当作时间到了
    setTimeout: fn => { tick = fn; return 1; }, clearTimeout: () => {}};
const db = {transaction: () => {
    const transaction = {objectStore: () => {
        const request = result => { const req = {result}; setTimeout(() => { req.onsuccess?.(); transaction.oncomplete?.(); }, 0); return req; };
        return {getAll: () => request([...rows.values()]), get: id => request(rows.get(id)),
            put: row => { rows.set(row.id, row); return request(row.id); }, delete: id => { rows.delete(id); return request(); }};
    }};
    return transaction;
}};
globalThis.indexedDB = {open: () => { const req = {result: db}; setTimeout(() => req.onsuccess(), 0); return req; }};
const result = await build({entryPoints: ['src/restore/store.ts'], bundle: true, write: false, platform: 'node', format: 'esm',
    plugins: [{name: 'fixture', setup(b) {
        b.onResolve({filter: /^@\//}, args => args.path === '@/agent/operation' || args.path === '@/agent/virtualFiles' ||
            args.path.startsWith('@/history/') || args.path === '@/library/zip' ?
            ({path: process.cwd() + '/src/' + args.path.slice(2) + '.ts'}) : ({path: args.path, namespace: 'fixture'}));
        b.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({contents:
            args.path === '@/i18n' ? 'export const t = s => s;' :
            args.path === '@/vm/engine' ? 'export const engine = globalThis.__restoreFixture;' :
            args.path === '@/collab/session' ? 'export const getCollabState = () => ({});' :
            'export const flushEditors = () => {};'}));
    }}]});
const store = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
await Promise.all([store.saveRestorePoint('manual', 'a'), store.saveRestorePoint('manual', 'b')]);
assert.equal(peak, 1, 'serialization must not overlap');
assert.equal((await store.listRestorePoints()).length, 2);
store.startAutoRestorePoints();
tick();
await store.saveRestorePoint('manual', 'barrier');
assert.equal([...rows.values()].filter(r => r.kind === 'auto').length, 0, 'clean project is not autosaved');
dirty(); tick();
await store.saveRestorePoint('manual', 'barrier2');
assert.equal([...rows.values()].filter(r => r.kind === 'auto').length, 1, 'dirty project is autosaved');
// 容量压力只删自动项，不能删用户手动备份（不需要真分配 500MB）。
rows.set('large-manual', {id: 'large-manual', kind: 'manual', label: 'keep', at: 0,
    project: 'test', size: store.MAX_BYTES + 1, blob: new Blob(['backup']), thumb: null});
await store.saveRestorePoint('auto', 'capacity-check');
assert.ok(rows.has('large-manual'), 'manual restore points survive automatic pruning');
// 还原与下一次保存串行，内部的还原前备份不能与外层队列互相等待。
const restored = await store.restoreTo('large-manual');
assert.equal(restored.restored.id, 'large-manual');
assert.equal(restored.backup.kind, 'before-restore');
assert.ok(rows.has(restored.backup.id));
// 存的时候装着的扩展（有没有积木在用都算）记下来，还原后补装；装不上的报出来，不让还原失败
{
    const manager = globalThis.__restoreFixture.vm.extensionManager;
    manager._loadedExtensions.set('pen', 'builtin');
    manager._loadedExtensions.set('gandiScene', 'service');
    manager._loadedExtensions.set('broken', 'service');
    const point = await store.saveRestorePoint('manual', 'with-extensions');
    assert.deepEqual(rows.get(point.id).extensions, {pen: 'pen', gandiScene: 'https://ext/gandiScene.js',
        broken: 'https://ext/broken.js'});
    const back = await store.restoreTo(point.id);
    assert.deepEqual(back.extensions.reinstalled.sort(), ['gandiScene', 'pen']);
    assert.deepEqual(back.extensions.failed.map(item => item.id), ['broken']);
    assert.ok(manager.isExtensionLoaded('gandiScene') && manager.isExtensionLoaded('pen'));
}
console.log('还原点串行保存、定时入口、手动保留、还原前备份和还原后补装扩展测试通过');
