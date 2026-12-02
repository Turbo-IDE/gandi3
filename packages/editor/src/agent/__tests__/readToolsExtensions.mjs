// 读取工具的扩展接线：走真 readTool（tools.tsx）+ 真 readExtensionsHost.ts + 真 readExtensions.ts + 真 runtimeSchema 的 guard +
// 真 VirtualFiles / fileQuery。只有浏览器 / 编辑器依赖是桩（扩展库、确认弹窗、协作状态、设备授权、vmProject 的页面来源）。
//
//   node src/agent/__tests__/readToolsExtensions.mjs
//
// 覆盖：未授权设备必须弹确认、拒绝后降级；设备授权才跳过确认；协作无 edit.project 不碰扩展库；权限中途被撤销降级不抛；
// 并发读取只装一次、只问一次；search_files 只为命中的页装扩展；check（不带内容）会装、带内容不装；换作品清空失败记忆。
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const key = '__readToolsExtensions';
const previous = globalThis[key];
const previousWindow = globalThis.window;
const vm = new EventEmitter();
vm.runtime = new EventEmitter();
vm.extensionManager = {isExtensionLoaded: id => globalThis[key].loaded.has(id)};
const fixture = {vm, loaded: new Set(), installs: [], asks: [], libraryCalls: 0, answer: true, device: false, askDelay: 0,
    collab: {room: null, joining: null, perms: []}, onAsk: null};
globalThis[key] = fixture;
globalThis.window = {};
const unused = name => `export const ${name}=()=>{throw Error('Unexpected dependency: ${name}');};`;
const F = `globalThis.${key}`;
const page = (id, pathName, extension, opcode, previewText, realText) => `{id:'${id}',path:'${pathName}',kind:'blocks',
    stamp:()=>${F}.loaded.has('${extension}')?'${realText}':'${previewText}',
    get:()=>${F}.loaded.has('${extension}')?'${realText}':'${previewText}',
    check:()=>({valid:true,diagnostics:[]}),
    extensionNeeds:()=>${F}.loaded.has('${extension}')?new Map():new Map([['${extension}',['${opcode}']]])}`;
const stubs = {
    '@/vm/engine': `export const engine={vm:${F}.vm}; export const targetById=()=>null;`,
    '@/files/codeFiles': unused('notifyCodeFilesChanged'),
    '@/collab/session': `export const getCollabState=()=>${F}.collab; export const flushCollab=async()=>null; export const noteExplicitEdit=()=>{};`,
    '@/i18n': 'export const t=(x,v)=>String(x).replace(/\\{(\\w+)\\}/g,(_,k)=>v?.[k]??"");',
    '@/dsl': 'export const getBlocksHelp=()=>[]; export const getBlocksHelpPage=()=>({items:[]}); export const getDslGuide=()=>"";',
    '@/blocks/loadBlockly': 'export const getToolboxXml=()=>null;',
    '@/extensions/library': `export const getExtensionLibraryState=async()=>{const f=${F};f.libraryCalls++;
        return {entries:[{id:'dolly'},{id:'other'}],loaded:new Set(f.loaded)};};
        export const install=async(entry,url,options={})=>{const f=${F};options.guard?.();f.installs.push(entry.id);
        await new Promise(r=>setTimeout(r,5));options.guard?.();f.loaded.add(entry.id);};`,
    '@/ui/ask': `export const ask=async(options)=>{const f=${F};f.asks.push(options.title);
        if(f.onAsk)f.onAsk();if(f.askDelay)await new Promise(r=>setTimeout(r,f.askDelay));return f.answer;};`,
    '@/agent/deviceTrust': `export const hasDeviceAuthorization=()=>${F}.device;`,
    './deviceTrust': `export const hasDeviceAuthorization=()=>${F}.device;`,
    './vmProject': `export const vmProjectSources=()=>[
        ${page('blocks:t:a', '/s/a.js', 'dolly', 'dolly_go', 'dolly.go({ DIST: 5 });', 'dolly.go(5);')},
        ${page('blocks:t:b', '/s/b.js', 'other', 'other_zap', 'other.zap({ X: 1 });', 'other.zap(1);')},
        {id:'blocks:t:c',path:'/s/c.js',kind:'blocks',stamp:()=>'c',get:()=>'looks.say("plain");',check:()=>({valid:true,diagnostics:[]}),
         extensionNeeds:()=>new Map()}];
        export const createVmResource=()=>{throw Error('Unexpected write');};export const takeScoreLevels=()=>null;export const setAssetRecycler=()=>{};`,
    './extensionTools': unused('addExtension') + unused('listExtensions') + unused('lookupExtension'),
    './extensionDiscovery': unused('discoverExtensions') + unused('discoverExtension') + unused('discoverExtensionSources'),
    './extensionDiscoveryBlocks': unused('discoverExtensionBlocks'),
    './applyPatch': unused('applyPatch'),
    './sandbox/host': unused('runSandboxScript'),
    './sandbox/inWorker': unused('runInWorker'),
    './turns': 'export class TurnLog {constructor(){}}',
    './projectExport': unused('exportProjectSb3'),
    './outline': unused('projectOutline'),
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
    './scenes': unused('assertScenePermission') + unused('listScenes') + unused('runSceneEdit') + unused('sceneOverview'),
    './sceneRuntime': unused('runSceneAction') + unused('pickSceneView') + unused('requireHostStageConfirmation'),
    '@/lint/scan': unused('lintProject'),
    '@/runner/host': 'export class BackgroundStage {constructor(){} dispose(){}}'
};
const reset = () => {
    Object.assign(fixture, {installs: [], asks: [], libraryCalls: 0, answer: true, device: false, askDelay: 0, onAsk: null,
        collab: {room: null, joining: null, perms: []}});
    fixture.loaded.clear();
    // 换作品：读取路径的失败记忆、装过的记录清空
    vm.emit('PROJECT_LOADING'); vm.emit('PROJECT_LOADED');
};
try {
    const {outputFiles} = await build({
        stdin: {contents: "export {readTool} from './src/agent/tools.tsx'; export {readInstalledExtensions} from './src/agent/readExtensionsHost.ts';",
            resolveDir: root},
        bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', jsx: 'automatic',
        plugins: [{name: 'read-tools-fixtures', setup(b) {
            b.onResolve({filter: /.*/}, a => Object.hasOwn(stubs, a.path) ? {path: a.path, namespace: 'fixture'} : undefined);
            b.onLoad({filter: /.*/, namespace: 'fixture'}, a => ({contents: stubs[a.path]}));
        }}]
    });
    const api = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
    let passed = 0;
    const test = async (label, run) => {reset(); await run(); passed++; console.log(`PASS ${label}`);};
    const read = ref => api.readTool('read_file', {ref});

    await test('unauthorised device: the user is asked; declining degrades the page and installs nothing (not an always-true approve)', async () => {
        fixture.answer = false;
        const result = await read('blocks:t:a');
        assert.deepEqual(fixture.asks.length, 1);
        assert.match(fixture.asks[0], /dolly/);
        assert.deepEqual(fixture.installs, []);
        assert.equal(result.degraded, true);
        assert.deepEqual(result.missingExtensions.map(item => [item.extension, item.code]), [['dolly', 'E_APPROVAL']]);
        assert.match(result.content, /dolly\.go\(\{ DIST: 5 \}\)/, 'read-only preview');
        // 拒绝记住了：再读不再弹窗
        await read('blocks:t:a');
        assert.equal(fixture.asks.length, 1);
    });

    await test('unauthorised device, user accepts: installed once, installedExtensions reported, real DSL returned', async () => {
        const result = await read('blocks:t:a');
        assert.equal(fixture.asks.length, 1);
        assert.deepEqual(fixture.installs, ['dolly']);
        assert.deepEqual(result.installedExtensions, ['dolly']);
        assert.equal(result.degraded, undefined);
        assert.match(result.content, /dolly\.go\(5\)/);
        assert.deepEqual(api.readInstalledExtensions(), ['dolly']);
    });

    await test('authorised device skips the confirmation (and only then)', async () => {
        fixture.device = true; fixture.answer = false; // 就算弹窗会拒绝，也不该弹
        const result = await read('blocks:t:a');
        assert.deepEqual(fixture.asks, []);
        assert.deepEqual(fixture.installs, ['dolly']);
        assert.deepEqual(result.installedExtensions, ['dolly']);
    });

    await test('collaboration without edit.project: the extension library is not even touched, the page degrades with E_PERM', async () => {
        fixture.collab = {room: {id: 'r'}, joining: null, perms: ['read.project']};
        const result = await read('blocks:t:a');
        assert.equal(fixture.libraryCalls, 0);
        assert.deepEqual(fixture.installs, []);
        assert.deepEqual(fixture.asks, []);
        assert.equal(result.degraded, true);
        assert.deepEqual(result.missingExtensions.map(item => item.code), ['E_PERM']);
        // 有权限的协作成员照常
        fixture.collab = {room: {id: 'r'}, joining: null, perms: ['edit.project']};
        assert.deepEqual((await read('blocks:t:a')).installedExtensions, ['dolly']);
    });

    await test('permission revoked while the confirmation is open: the read degrades, it does not throw, nothing is installed', async () => {
        fixture.collab = {room: {id: 'r'}, joining: null, perms: ['edit.project']};
        fixture.onAsk = () => {fixture.collab = {room: {id: 'r'}, joining: null, perms: []};};
        const result = await read('blocks:t:a');
        assert.deepEqual(fixture.installs, []);
        assert.equal(result.degraded, true);
        assert.deepEqual(result.missingExtensions.map(item => item.code), ['E_PERM']);
    });

    await test('two concurrent reads of the same page: one confirmation, one install', async () => {
        fixture.askDelay = 15;
        const [first, second] = await Promise.all([read('blocks:t:a'), read('blocks:t:a')]);
        assert.equal(fixture.asks.length, 1);
        assert.deepEqual(fixture.installs, ['dolly']);
        assert.match(first.content, /dolly\.go\(5\)/);
        assert.match(second.content, /dolly\.go\(5\)/);
    });

    await test('search_files installs only for the pages that matched, not for every block page under the prefix', async () => {
        fixture.device = true;
        const none = await api.readTool('search_files', {query: 'no-such-text', kind: 'blocks'});
        assert.deepEqual(fixture.installs, [], 'a query that matches nothing installs nothing');
        assert.equal(none.total, 0);
        assert.deepEqual(none.degraded.map(item => item.missingExtensions[0]).sort(), ['dolly', 'other']);
        const hit = await api.readTool('search_files', {query: 'dolly', kind: 'blocks'});
        assert.deepEqual(fixture.installs, ['dolly'], 'only the extension of the matching page; "other" stays uninstalled');
        assert.deepEqual(hit.installedExtensions, ['dolly']);
        assert.equal(hit.total, 1);
        assert.match(hit.results[0].preview.text, /dolly\.go\(5\)/, 'the hit is printed again with the real DSL');
        assert.deepEqual(hit.degraded.map(item => item.missingExtensions[0]), ['other'], 'the unmatched page is still a preview');
    });

    await test('search_files with no permission to install: no library access, results still come back from the previews', async () => {
        fixture.collab = {room: {id: 'r'}, joining: null, perms: []};
        const hit = await api.readTool('search_files', {query: 'dolly', kind: 'blocks'});
        assert.equal(fixture.libraryCalls, 0);
        assert.equal(hit.total, 1);
        assert.deepEqual(hit.missingExtensions.map(item => item.code), ['E_PERM']);
    });

    await test('check without content installs the page\'s extensions like a read; check with a draft never installs', async () => {
        fixture.device = true;
        const draft = await api.readTool('check', {ref: 'blocks:t:a', content: 'dolly.go(1);'});
        assert.deepEqual(fixture.installs, []);
        assert.equal(draft.installedExtensions, undefined);
        const stored = await api.readTool('check', {ref: 'blocks:t:a'});
        assert.deepEqual(fixture.installs, ['dolly']);
        assert.deepEqual(stored.installedExtensions, ['dolly']);
    });

    await test('switching projects forgets failures and the installed log (nothing leaks into the next project)', async () => {
        fixture.answer = false;
        await read('blocks:t:a');
        await read('blocks:t:a');
        assert.equal(fixture.asks.length, 1, 'failure remembered within one project');
        vm.emit('PROJECT_LOADING'); vm.emit('PROJECT_LOADED');
        await read('blocks:t:a');
        assert.equal(fixture.asks.length, 2, 'asked again after the project changed');
        fixture.answer = true;
        vm.emit('PROJECT_LOADING'); vm.emit('PROJECT_LOADED');
        await read('blocks:t:a');
        assert.deepEqual(api.readInstalledExtensions(), ['dolly']);
        fixture.loaded.clear();
        vm.emit('PROJECT_LOADING'); vm.emit('PROJECT_LOADED');
        assert.deepEqual(api.readInstalledExtensions(), [], 'the next project does not inherit the log');
    });

    console.log(`Read tools and extensions: ${passed}/${passed} passed`);
} finally {
    if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous;
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
}
