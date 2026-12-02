// 写入前的扩展预检走真工具链：真 callTool（tools.tsx 的 prepareExtensions / prepareExtensionsInPatch）+ 真 runtimeSchema +
// 真 dsl/extensionNeeds + 真 VirtualFiles。只有浏览器 / 编辑器依赖是桩（扩展库、确认弹窗、协作状态、设备授权、vmProject 的页面来源）。
//
//   node src/agent/__tests__/writeSugarExtensions.mjs
//
// 覆盖：装了「高级数据结构」时，只含糖（store.set、ads.autoCreate、JSON.stringify、Object.keys、Array.isArray、o.push、o.has、
// o.a = 1、typeof、new Set、for...of）的页能写入，不去扩展库里找名叫 store / JSON / o 的扩展；没装时 store.set 报「需要装高级数据结构」
// （E_MDT_MISSING），不是「库里找不到 store」；真缺的扩展（含带点 id）照旧装 / 报 E_EXTENSION；apply_patch 走同一条预检。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {EventEmitter} from 'node:events';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const legacy = JSON.parse(fs.readFileSync(path.join(root, 'src/dsl/__tests__/fixtures/moreDataTypes-getInfo.json'), 'utf8'));
const market = JSON.parse(fs.readFileSync(path.join(root, 'src/dsl/__tests__/fixtures/moreDataTypes-market-getInfo.json'), 'utf8'));
const key = '__writeSugarExtensions';
const previous = globalThis[key];
const previousWindow = globalThis.window;
const vm = new EventEmitter();
vm.runtime = new EventEmitter();
vm.extensionManager = {isExtensionLoaded: id => globalThis[key].loaded.has(id)};
// 已装扩展的积木信息（和 VM 登记的一样：id、blocks、menuInfo）
Object.defineProperty(vm.runtime, '_blockInfo', {get: () => globalThis[key].blockInfo});
const fixture = {vm, loaded: new Set(), installs: [], asks: [], libraryCalls: 0, answer: true, device: true, written: [], created: [],
    blockInfo: [], collab: {room: null, joining: null, perms: []}};
globalThis[key] = fixture;
globalThis.window = {Blockly: {Blocks: {}, Workspace: class { dispose() {} }}};
const unused = name => `export const ${name}=()=>{throw Error('Unexpected dependency: ${name}');};`;
const F = `globalThis.${key}`;
const stubs = {
    '@/vm/engine': `export const engine={vm:${F}.vm}; export const targetById=()=>null;`,
    '@/files/codeFiles': 'export const notifyCodeFilesChanged=()=>{};',
    '@/ui/toast': 'export const toast={success(){},warn(){},error(){}};',
    '@/collab/session': `export const getCollabState=()=>${F}.collab; export const flushCollab=async()=>null; export const noteExplicitEdit=()=>{}; export const canEdit=()=>true;`,
    '@/i18n': 'export const t=(x,v)=>String(x).replace(/\\{(\\w+)\\}/g,(_,k)=>v?.[k]??"");',
    '@/dsl': 'export const getBlocksHelp=()=>[]; export const getBlocksHelpPage=()=>({items:[]}); export const getDslGuide=()=>"";',
    '@/blocks/loadBlockly': 'export const getToolboxXml=()=>null;',
    '@/extensions/library': `export const getExtensionLibraryState=async()=>{const f=${F};f.libraryCalls++;
        return {entries:[{id:'dolly'},{id:'other'},{id:'my_ext'},{id:'a.b_c'}],loaded:new Set(f.loaded)};};
        export const install=async(entry,url,options={})=>{const f=${F};options.guard?.();f.installs.push(entry.id);f.loaded.add(entry.id);};`,
    '@/ui/ask': `export const ask=async(options)=>{const f=${F};f.asks.push(options.title);return f.answer;};`,
    '@/agent/deviceTrust': `export const hasDeviceAuthorization=()=>${F}.device;`,
    './deviceTrust': `export const hasDeviceAuthorization=()=>${F}.device;`,
    // 一页已有的积木页（可写）。写入走 put；新建走 createVmResource。两者都只记录收到的文字
    './vmProject': `export const vmProjectSources=()=>[
        {id:'blocks:t:page',path:'/s/page.js',kind:'blocks',stamp:()=>'page-rev',get:()=>'looks.say("plain");',
         check:()=>({valid:true,diagnostics:[]}),extensionNeeds:()=>new Map(),put:value=>{${F}.written.push(['put',value]);}},
        {id:'blocks:t:ext',path:'/s/ext.js',kind:'blocks',stamp:()=>'ext-rev',get:()=>'my_ext.go(1);\\nlooks.say("x");\\nmy.go(2);',
         check:()=>({valid:true,diagnostics:[]}),extensionNeeds:()=>new Map()},
        ...${F}.created.map(([p,c])=>({id:'blocks:t:new',path:p,kind:'blocks',stamp:()=>'new-rev',get:()=>c,
         check:()=>({valid:true,diagnostics:[]}),extensionNeeds:()=>new Map(),put:()=>{}}))];
        export const createVmResource=async(vm,p,c,allow,x,options)=>{options.commitGuard();${F}.created.push([p,c]);
            options.commitGuard.committed('blocks:t:new',c);return 'blocks:t:new';};
        export const takeScoreLevels=()=>null;export const setAssetRecycler=()=>{};`,
    './extensionTools': unused('addExtension') + unused('listExtensions') + unused('lookupExtension'),
    './extensionDiscovery': unused('discoverExtensions') + unused('discoverExtension') + unused('discoverExtensionSources'),
    './extensionDiscoveryBlocks': unused('discoverExtensionBlocks'),
    './applyPatch': `export const applyPatch=async(files,patch)=>({applied:true,patch});`,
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
const reset = ({mdt = null} = {}) => {
    Object.assign(fixture, {installs: [], asks: [], libraryCalls: 0, answer: true, device: true, written: [], created: [],
        collab: {room: null, joining: null, perms: []},
        blockInfo: mdt === 'online' ? [{id: 'moreDataTypes', blocks: legacy.blocks, menuInfo: legacy.menus}] :
            mdt === 'market' ? [{id: 'test.moreDataTypes', blocks: market.blocks, menuInfo: market.menus}] : []});
    fixture.loaded.clear();
    vm.emit('PROJECT_LOADING'); vm.emit('PROJECT_LOADED');
};
try {
    const {outputFiles} = await build({
        stdin: {contents: "export {callTool, readTool} from './src/agent/tools.tsx'; export {isDsl} from './src/quickadd/dslInsert.ts';", resolveDir: root},
        bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', jsx: 'automatic',
        alias: {'@': path.join(root, 'src')},
        plugins: [{name: 'write-tools-fixtures', setup(b) {
            b.onResolve({filter: /.*/}, a => Object.hasOwn(stubs, a.path) ? {path: a.path, namespace: 'fixture'} : undefined);
            b.onLoad({filter: /.*/, namespace: 'fixture'}, a => ({contents: stubs[a.path]}));
        }}]
    });
    const api = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
    let passed = 0;
    const test = async (label, mdt, run) => {reset({mdt}); await run(); passed++; console.log(`PASS ${label}`);};
    const DECL = 'const o = stage.variable("o", 0);\nconst r = stage.variable("r", 0);\nconst L = sprite.list("L", []);\n';
    const page = body => `${DECL}when.flagclicked(() => {\n    ${body}\n});\n`;
    const write = content => api.callTool('write_file', {ref: '/s/new.js', content, baseRev: null});
    const rejection = async content => { try { await write(content); } catch (error) { return error; } return assert.fail(`write was accepted: ${content}`); };

    // 评审里的 7 种只含调用式糖的页，再加上无 schema 解析时本来就被拦在预检之外的写法
    const CALL_SUGAR = ['store.set("k", 1);', 'ads.autoCreate(true);', 'r = JSON.stringify(o);', 'r = Object.keys(o);', 'r = Array.isArray(o);',
        'o.push(1);', 'r = o.has("a");'];
    const OTHER_SUGAR = ['o.a = 1;', 'r = typeof o;', 'for (const v of o) { r = v; }', 'o = new Set([1]);', 'for (const [k, v] of Object.entries(o)) { r = v; }'];

    await test('online version installed: pages that only use call sugar are written (no extension called store / JSON / Object / o is looked up)', 'online', async () => {
        for (const body of CALL_SUGAR) {
            fixture.written.length = fixture.created.length = 0;
            const result = await write(page(body));
            assert.equal(fixture.created.length, 1, body);
            assert.equal(fixture.created[0][1], page(body), body);
            assert.equal(result.extensions, undefined, body);
        }
        assert.equal(fixture.libraryCalls, 0, 'the extension library was never asked');
        assert.deepEqual(fixture.installs, []);
        assert.deepEqual(fixture.asks, []);
    });

    await test('online version installed: o.a = 1 / typeof pages are written too (they used to slip through only because the schema-less parse failed)', 'online', async () => {
        for (const body of ['o.a = 1;', 'r = typeof o;', 'o.a += 2;', 'delete o.a;', 'o = {a: 1};', 'r = "a" in o;']) {
            fixture.created.length = 0;
            await write(page(body));
            assert.equal(fixture.created.length, 1, body);
        }
        assert.equal(fixture.libraryCalls, 0);
    });

    await test('market version installed: Set, for...of and the market sugar are written', 'market', async () => {
        for (const body of [...CALL_SUGAR, ...OTHER_SUGAR, 'r = o.map((item) => item);', 'r = Set.union(o, r);']) {
            fixture.created.length = 0;
            await write(page(body));
            assert.equal(fixture.created.length, 1, body);
        }
        assert.equal(fixture.libraryCalls, 0);
        assert.deepEqual(fixture.installs, []);
    });

    await test('no data-structure extension: store.set is "needs the data-structure extension", not "no extension called store"', null, async () => {
        for (const body of CALL_SUGAR) {
            const error = await rejection(page(body));
            assert.equal(error.code, 'E_MDT_MISSING', `${body} ${error.message}`);
            assert.match(error.message, /高级数据结构/);
            assert.ok(!/找不到/.test(error.message), error.message);
            assert.match(error.details.fix, /add_extension/);
            assert.match(error.details.fix, /moreDataTypes/);
            assert.deepEqual(error.details.extensionIds, ['moreDataTypes', 'test.moreDataTypes']);
            assert.ok(error.details.sugar.length >= 1);
        }
        assert.equal(fixture.libraryCalls, 0, 'nothing was looked up in the library');
        assert.deepEqual(fixture.created, [], 'nothing was written');
    });

    await test('a genuinely missing extension still goes to the library: found -> installed, not found -> E_EXTENSION naming it (dotted ids too)', null, async () => {
        const installed = await write(page('dolly.go(5);'));
        assert.deepEqual(installed.extensions, {installed: ['dolly']});
        assert.deepEqual(fixture.installs, ['dolly']);
        const error = await rejection(page('ghost.go(1);'));
        assert.equal(error.code, 'E_EXTENSION');
        assert.deepEqual(error.details.notFound, ['ghost']);
    });

    await test('extension ids with underscores / dots are installed by their exact id (not the first segment of the opcode)', null, async () => {
        const installed = await write(page('my_ext.go(1);\n    ext["a.b_c"].run(2);'));
        assert.deepEqual(installed.extensions.installed.sort(), ['a.b_c', 'my_ext']);
        assert.deepEqual(fixture.installs.sort(), ['a.b_c', 'my_ext']);
        reset({mdt: null});
        const error = await rejection(page('my_ext_nope.go(1);'));
        assert.equal(error.code, 'E_EXTENSION');
        assert.deepEqual(error.details.notFound, ['my_ext_nope'], 'the id as written, not "my"');
    });

    await test('searching by opcode finds blocks of an extension whose id has an underscore', null, async () => {
        const byOpcode = async opcode => (await api.readTool('search_files', {query: opcode, syntax: 'opcode'})).results;
        const hits = await byOpcode('my_ext_go');
        assert.deepEqual(hits.map(hit => [hit.path, hit.line]), [['/s/ext.js', 1]]);
        const core = await byOpcode('looks_say');
        assert.deepEqual(core.map(hit => [hit.path, hit.line]), [['/s/ext.js', 2], ['/s/page.js', 1]]); // sorted by path
        const other = await byOpcode('my_go');
        assert.deepEqual(other.map(hit => hit.line), [3]);
    });

    await test('with the data-structure extension installed, an unknown dotted id is an extension (not an object path) and is reported by its exact id', 'online', async () => {
        const error = await rejection(page('FurryR.NotJS.run();'));
        assert.equal(error.code, 'E_EXTENSION');
        assert.deepEqual(error.details.notFound, ['FurryR.NotJS']);
        // 同一页里糖照常
        const mixed = await rejection(page('o.a = 1;\n    FurryR.NotJS.run();'));
        assert.deepEqual(mixed.details.notFound, ['FurryR.NotJS']);
    });

    await test('apply_patch goes through the same pre-check', 'online', async () => {
        const patch = body => ['--- a/s/page.js', '+++ b/s/page.js', '@@ -1,1 +1,2 @@', ' looks.say("plain");', `+${body}`].join('\n');
        await api.callTool('apply_patch', {patch: patch('o.items.push(1);'), dryRun: false});
        await api.callTool('apply_patch', {patch: patch('store.set("k", 1);'), dryRun: false});
        assert.equal(fixture.libraryCalls, 0);
        assert.deepEqual(fixture.installs, []);
    });
    await test('apply_patch without the extension: sugar is E_MDT_MISSING as well', null, async () => {
        const patch = ['--- a/s/page.js', '+++ b/s/page.js', '@@ -1,1 +1,2 @@', ' looks.say("plain");', '+store.set("k", 1);'].join('\n');
        await assert.rejects(api.callTool('apply_patch', {patch, dryRun: false}), error => error.code === 'E_MDT_MISSING');
        assert.equal(fixture.libraryCalls, 0);
    });

    // 贴入判断（quickadd 的 isDsl）和写入前预检是同一个入口：带着作品的 schema 解析
    const sugarPage = page('o.a = 1;\n    o.items.push(2);\n    r = typeof o;');
    await test('paste detection parses against the project schema: sugar is DSL with the extension and plain text without it', null, async () => {
        assert.equal(api.isDsl(sugarPage), false);
        assert.equal(api.isDsl('hello'), false);
        assert.equal(api.isDsl(page('looks.say("plain");')), true);
    });
    await test('paste detection with the extension installed accepts sugar pages (they used to be mistaken for plain text)', 'online', async () => {
        assert.equal(api.isDsl(sugarPage), true);
        assert.equal(api.isDsl(page('store.set("k", 1);\n    r = JSON.stringify(o);')), true);
    });
    await test('one shared entry: the pre-check, paste detection and snippet thumbnails all parse through dsl/extensionNeeds (no private schema-less parseDsl)', null, async () => {
        for (const file of ['src/agent/tools.tsx', 'src/quickadd/dslInsert.ts', 'src/blocks/comments/snippetDom.ts', 'src/dsl/runtimeSchema.ts']) {
            const source = fs.readFileSync(path.join(root, file), 'utf8');
            assert.ok(/from '@\/dsl\/extensionNeeds'|from '\.\/extensionNeeds'/.test(source), `${file} uses the shared entry`);
            assert.ok(!/\bparseDsl\(/.test(source), `${file} does not call parseDsl directly`);
        }
    });

    console.log(`Write pre-check and sugar: ${passed}/${passed} passed`);
} finally {
    if (previous === undefined) delete globalThis[key]; else globalThis[key] = previous;
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
}
