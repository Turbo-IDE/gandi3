// VFS 场景设置必须使用文件所属舞台，不能串到当前舞台。
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const result = await build({entryPoints: ['src/agent/rigFiles.ts'], bundle: true, write: false,
    platform: 'node', format: 'esm', plugins: [{name: 'scene-fixtures', setup(b) {
        // vm/displayName 只借 scratch-vm 的几个纯函数；这里不装整个 VM，直接指到它们所在的源文件
        b.onResolve({filter: /^scratch-vm$/}, args => ({path: args.path, namespace: 'vm-stub'}));
        b.onLoad({filter: /.*/, namespace: 'vm-stub'}, () => ({contents: `
            import {createRequire} from 'node:module';
            const tree = createRequire(${JSON.stringify(import.meta.url)})('../../../../vm/src/util/folder-tree.js');
            export default {displayNameOf: tree.displayNameOf, menuLabelsOf: tree.menuLabelsOf, pathNameOf: tree.pathNameOf};
        `, resolveDir: process.cwd()}));
        b.onResolve({filter: /^@\/engine\/(objects|registry)$/}, args => ({path: args.path, namespace: 'fixture'}));
        b.onLoad({filter: /.*/, namespace: 'fixture'}, args => ({contents: args.path.endsWith('objects') ? `
            const unsupported = () => { throw Error('unexpected non-scene operation'); };
            export const listObjects = unsupported, objectById = unsupported, costumeScope = unsupported,
                beginBatch = () => {}, endBatch = () => {}, cancelBatch = () => {},
                isCostumeScope = unsupported, costumeOfScope = unsupported, resolveItems = unsupported,
                setItemsOrder = unsupported;
            export const sceneData = (ns, target) => { if (!target) throw Error('missing target'); return target.data[ns] || {}; };
            export const setSceneData = (ns, patch, opts, target) => { if (!target) throw Error('missing target'); target.data[ns] = patch; };
        ` : `
            export const getObjectSection = () => null;
            export const listObjectSections = () => [];
            export const listSceneSections = () => [{id:'physicsWorld', defaults:{gravityY:-1000, boundary:'none'}}];
        `}));
    }}]});
globalThis.window = {};
const {rigSources} = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
const a = {id: 'a', isStage: true, data: {physicsWorld: {gravityY: -100}}};
const b = {id: 'b', isStage: true, data: {physicsWorld: {gravityY: -200}}};
const source = target => rigSources(target, '/' + target.id, () => {}).find(f => f.id.endsWith(':physicsWorld'));
const fa = source(a), fb = source(b);
assert.equal(JSON.parse(await fa.get()).value.gravityY, -100);
assert.equal(JSON.parse(await fb.get()).value.gravityY, -200);
await fb.put(JSON.stringify({gravityY: -300}));
assert.equal(a.data.physicsWorld.gravityY, -100);
assert.equal(b.data.physicsWorld.gravityY, -300);
assert.equal(JSON.parse(await fa.get()).value.gravityY, -100);
console.log('场景设置 VFS 读写目标隔离测试通过');
