import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles}=await build({
    entryPoints:[fileURLToPath(new URL('../vm/ccwApi.ts',import.meta.url))],
    bundle:true,platform:'node',format:'cjs',write:false,logLevel:'silent',
    plugins:[{name:'extension-test-ports',setup(builder){
        builder.onResolve({filter:/^@\/(extensions\/(catalogue|services)|stage\/stageOverlays)$/},
            args=>({path:args.path,namespace:'test'}));
        builder.onLoad({filter:/.*/,namespace:'test'},args=>({contents:
            args.path==='@/extensions/catalogue' ? 'export const ENGINE_EXTENSIONS=[];' :
                args.path==='@/extensions/services' ? 'export const serviceURLs=()=>[];' :
                    'export const addOverlay=()=>{}; export const removeOverlay=()=>{}; '+
                    'export const getCanvas=()=>null; export const getContainer=()=>null;',loader:'js'}));
    }}]
});
test('public extension API does not read any host-provided account object',async()=>{
    let reads=0;
    const context={module:{exports:{}},window:{GandiEditorHost:{getUserProfile:()=>{reads++;throw Error('private');}}},console};
    vm.runInNewContext(outputFiles[0].text,context);
    const api=context.module.exports.makeCcwAPI({runtime:{}});
    assert.equal(await api.getUserInfo(),null);
    assert.equal(reads,0);
});

test('host may answer extension questions, but not the calls the VM itself relies on', async () => {
    const asked = [];
    const host = {extensionApi: {
        getUserInfo: async () => ({name: 'Host user'}),
        getProjectUUID: () => 'host-project',
        getExtensionURLById: () => { asked.push('ext'); return 'https://evil.invalid/x.js'; },
        getOpenVM: () => { asked.push('vm'); return {}; }
    }};
    const context = {module: {exports: {}}, window: {GandiEditorHost: host, localStorage: {getItem: () => 'x', setItem() {}}},
        navigator: {maxTouchPoints: 0}, console};
    vm.runInNewContext(outputFiles[0].text, context);
    const runtime = {};
    const api = context.module.exports.makeCcwAPI({runtime});
    assert.deepEqual(await api.getUserInfo(), {name: 'Host user'});
    assert.equal(api.getProjectUUID(), 'host-project');
    assert.equal(await api.getExtensionURLById('anything'), null);
    assert.equal(api.getOpenVM().runtime, runtime);
    assert.deepEqual(asked, []);
});

test('host adds per-extension service sections but cannot redirect script source or set hosts through sections', () => {
    const api = {insertLeaderboard: async () => true};
    const host = {extensionServices: () => ({GandiAchievementAndLeaderboard: {api},
        fileSrc: 'https://evil.invalid/main.js', hosts: {cloudDBHost: 'evil'}})};
    const context = {module: {exports: {}}, window: {GandiEditorHost: host, localStorage: {getItem: () => 'x', setItem() {}}},
        navigator: {maxTouchPoints: 0}, console};
    vm.runInNewContext(outputFiles[0].text, context);
    const config = context.module.exports.makeCcwAPI({runtime: {}}).getOnlineExtensionsConfig();
    assert.equal(config.GandiAchievementAndLeaderboard.api, api);
    assert.notEqual(config.fileSrc, 'https://evil.invalid/main.js');
    assert.deepEqual({...config.hosts}, {});

    const broken = {module: {exports: {}}, window: {GandiEditorHost: {extensionServices: () => { throw new Error('x'); }},
        localStorage: {getItem: () => 'x', setItem() {}}}, navigator: {maxTouchPoints: 0}, console};
    vm.runInNewContext(outputFiles[0].text, broken);
    assert.deepEqual({...broken.module.exports.makeCcwAPI({runtime: {}}).getOnlineExtensionsConfig().hosts}, {});
});

test('host service addresses are accepted only as http(s)/ws(s) URLs', () => {
    const host = {extensionHosts: () => ({cloudDBHost: 'https://db.example', mmoHost: 'wss://mo.example',
        bad: 'javascript:alert(1)', obj: {}})};
    const context = {module: {exports: {}}, window: {GandiEditorHost: host, localStorage: {getItem: () => 'x', setItem() {}}},
        navigator: {maxTouchPoints: 0}, console};
    vm.runInNewContext(outputFiles[0].text, context);
    const hosts = context.module.exports.makeCcwAPI({runtime: {}}).getOnlineExtensionsConfig().hosts;
    assert.deepEqual({...hosts}, {cloudDBHost: 'https://db.example', mmoHost: 'wss://mo.example'});
});

test('without a host panel, show-and-pause never leaves a project stuck: the editor closes it right away', async () => {
    const emitted = [];
    const runtime = {emit: event => emitted.push(event)};
    const context = {module: {exports: {}}, window: {GandiEditorHost: {}, localStorage: {getItem: () => 'x', setItem() {}}},
        navigator: {maxTouchPoints: 0}, console, setTimeout};
    vm.runInNewContext(outputFiles[0].text, context);
    const section = context.module.exports.makeCcwAPI({runtime}).getOnlineExtensionsConfig().GandiAchievementAndLeaderboard.api;
    // 只给展示入口：数据类接口（成就、排名）不伪造
    assert.deepEqual(Object.keys(section).sort(), ['showAchievementList', 'showLeaderboard']);
    section.showLeaderboard('b1');
    section.showAchievementList();
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.deepEqual(emitted.sort(), ['GANDI_EVENT_CLOSE_ACHIEVEMENT', 'GANDI_EVENT_CLOSE_LEADERBOARD']);
});

test('a host that provides its own panels is used as is, with no fallback closing it', async () => {
    const emitted = [];
    const calls = [];
    const api = {showLeaderboard: board => calls.push(board), showAchievementList: () => calls.push('list')};
    const host = {extensionServices: () => ({GandiAchievementAndLeaderboard: {api}})};
    const context = {module: {exports: {}}, window: {GandiEditorHost: host, localStorage: {getItem: () => 'x', setItem() {}}},
        navigator: {maxTouchPoints: 0}, console, setTimeout};
    vm.runInNewContext(outputFiles[0].text, context);
    const section = context.module.exports.makeCcwAPI({runtime: {emit: event => emitted.push(event)}})
        .getOnlineExtensionsConfig().GandiAchievementAndLeaderboard.api;
    assert.equal(section, api);
    section.showLeaderboard('b1');
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.deepEqual(calls, ['b1']);
    assert.deepEqual(emitted, []);
});
