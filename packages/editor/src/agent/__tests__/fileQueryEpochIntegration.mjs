import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// Exercise the actual tools adapter, VirtualFiles, fileQuery and tool contract.
// Only unrelated browser/VM dependencies are stubs; no copied query adapter.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const key = '__fileQueryEpochIntegration';
const previous = globalThis[key];
const previousWindow = globalThis.window;
const vm = new EventEmitter();
vm.runtime = new EventEmitter();
const fixture = {
    vm,
    content: 'needle alpha',
    sourceCalls: 0,
    mutationAttempts: 0
};
globalThis[key] = fixture;
globalThis.window = {};
const unused = name => `export const ${name}=()=>{throw Error('Unexpected dependency: ${name}');};`;
const stubs = {
    '@/vm/engine': `export const engine={vm:globalThis.${key}.vm}; export const targetById=()=>null;`,
    '@/files/codeFiles': unused('notifyCodeFilesChanged'),
    '@/collab/session': 'export const getCollabState=()=>({room:null,joining:null,perms:[]}); export const flushCollab=async()=>null; export const noteExplicitEdit=()=>{};',
    '@/i18n': 'export const t=x=>x;',
    '@/dsl': 'export const getBlocksHelp=()=>[]; export const getBlocksHelpPage=()=>({items:[]}); export const getDslGuide=()=>"";',
    '@/dsl/runtimeSchema': 'export const runtimeSchema=()=>({}); export const missingExtensionsInDsl=()=>new Map(); export const installExtensionsForDsl=async()=>({installed:[]}); export const guardExtensionInstall=()=>{}; export const registryExtensionIds=()=>[];',
    '@/ui/ask': unused('ask'),
    './vmProject': `export const vmProjectSources=()=>{const f=globalThis.${key};f.sourceCalls++;return [
        {id:'code:a',path:'/fixture/a.js',kind:'code',get:()=>f.content,stamp:()=>f.content},
        {id:'code:b',path:'/fixture/b.js',kind:'code',get:()=> 'needle beta',stamp:()=> 'needle beta'},
        {id:'code:c',path:'/fixture/c.js',kind:'code',get:()=> 'needle gamma',stamp:()=> 'needle gamma'}
    ];};export const createVmResource=()=>{globalThis.${key}.mutationAttempts++;throw Error('Unexpected write');};export const takeScoreLevels=()=>null;export const setAssetRecycler=()=>{};`,
    './extensionTools': unused('addExtension') + unused('listExtensions') + unused('lookupExtension'),
    './extensionDiscovery': unused('discoverExtensions') + unused('discoverExtension') + unused('discoverExtensionSources'),
    './extensionDiscoveryBlocks': unused('discoverExtensionBlocks'),
    './applyPatch': unused('applyPatch'),
    './sandbox/host': unused('runSandboxScript'),
    './sandbox/inWorker': unused('runInWorker'),
    './turns': 'export class TurnLog {constructor(){}}',
    './projectExport': unused('exportProjectSb3'),
    './outline': unused('projectOutline'),
    './readExtensionsHost': 'export const prepareReadExtensions=async()=>({installed:[],missing:[]});export const readInstalledExtensions=()=>[];',
    './arrange': unused('arrangeProject'),
    './serializationError': unused('describeSb3Error'),
    '@/vm/projectSettings': unused('readProjectSettings') + unused('setProjectSetting'),
    './projectSettingsTool': unused('getProjectSettings') + unused('setProjectSettings'),
    './runner': 'export const installRunnerDiagnostics=()=>{};export const runnerProjectOptions=()=>({});' +
        unused('evaluateAssertion') + unused('readState') + unused('runProject') + unused('readLogs'),
    './view': 'export const setRigViewer=()=>{};' + unused('viewFile') + unused('viewRig') +
        unused('stageCaptureCapabilities') + unused('stageCaptureDescription'),
    './rigFiles': 'export const rigSources=()=>[];export const rigOverlayOf=()=>null;' + unused('createRigFile'),
    '@/restore/store': unused('listRestorePoints') + unused('prepareRestore') +
        unused('listRestoreOperations') + unused('saveRestorePoint'),
    '@/trash/bin': 'export const rememberAsset=()=>{}; export const rememberSprite=async()=>false;',
    '@/scenes/scenes': 'export const blankStage=()=>({});',
    '@/lint/scan': unused('lintProject'),
    '@/runner/host': 'export class BackgroundStage {constructor(){} dispose(){}}'
};
try {
    const {outputFiles} = await build({
        stdin: {contents: "export {callTool,readTool} from './src/agent/tools.tsx'; export {projectOperationState} from './src/agent/operation.ts';", resolveDir: root},
        bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', jsx: 'automatic',
        plugins: [{name: 'query-epoch-fixtures', setup(b) {
            b.onResolve({filter: /.*/}, a => Object.hasOwn(stubs, a.path) ? {path: a.path, namespace: 'fixture'} : undefined);
            b.onLoad({filter: /.*/, namespace: 'fixture'}, a => ({contents: stubs[a.path]}));
        }}]
    });
    const api = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
    let passed = 0;
    const test = async (label, run) => {await run(); passed++; console.log(`PASS ${label}`);};
    for (const entrypoint of ['callTool', 'readTool']) {
        for (const name of ['find_files', 'search_files']) {
            const invoke = args => api[entrypoint](name, args);
            const args = name === 'find_files' ? {prefix: '/fixture/', limit: 1} :
                {prefix: '/fixture/', query: 'needle', limit: 1};
            const pageItems = page => name === 'find_files' ? page.files : page.results;
            const firstPage = async () => {
                const page = await invoke(args);
                assert.equal(page.total, 3);
                assert.equal(pageItems(page)[0].id, 'code:a');
                assert.equal(page.hasMore, true);
                assert.equal(typeof page.nextCursor, 'string');
                return page;
            };
            await test(`${entrypoint}/${name}: same epoch continuation`, async () => {
                const first = await firstPage();
                const second = await invoke({...args, cursor: first.nextCursor});
                assert.equal(second.projectRevision, first.projectRevision);
                assert.equal(pageItems(second)[0].id, 'code:b');
            });
            await test(`${entrypoint}/${name}: edit -> revert identical manifest rejects cursor`, async () => {
                const first = await firstPage();
                const generation = api.projectOperationState().generation;
                fixture.content = 'temporary edited content';
                vm.runtime.emit('PROJECT_CHANGED');
                fixture.content = 'needle alpha';
                vm.runtime.emit('PROJECT_CHANGED');
                assert.equal(api.projectOperationState().generation, generation, 'ABA is not a project load');
                const fresh = await firstPage();
                assert.deepEqual(pageItems(fresh), pageItems(first), 'file manifest/content revisions are identical');
                assert.notEqual(fresh.projectRevision, first.projectRevision, 'actual adapter includes ordinary edit epoch');
                await assert.rejects(invoke({...args, cursor: first.nextCursor}), {code: 'E_QUERY_CHANGED'});
            });
            await test(`${entrypoint}/${name}: identical manifest project reload rejects cursor`, async () => {
                const first = await firstPage();
                const generation = api.projectOperationState().generation;
                vm.emit('PROJECT_LOADED');
                assert.notEqual(api.projectOperationState().generation, generation);
                const fresh = await firstPage();
                assert.deepEqual(pageItems(fresh), pageItems(first));
                assert.notEqual(fresh.projectRevision, first.projectRevision);
                await assert.rejects(invoke({...args, cursor: first.nextCursor}), {code: 'E_QUERY_CHANGED'});
            });
            await test(`${entrypoint}/${name}: actual contract rejects unknown epoch argument`, async () => {
                const sourceCalls = fixture.sourceCalls;
                await assert.rejects(invoke({...args, projectRevision: 'client-forged'}), {code: 'E_ARGS'});
                assert.equal(fixture.sourceCalls, sourceCalls, 'validation occurs before query adapter');
            });
        }
    }
    assert.equal(fixture.mutationAttempts, 0);
    assert.ok(fixture.sourceCalls > 0, 'actual VirtualFiles must query vmProject fixture sources');
    console.log(`File query epoch integration: ${passed}/${passed} passed; readonly mutation attempts: 0`);
} finally {
    if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous;
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
}
