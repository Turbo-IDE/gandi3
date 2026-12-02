import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('./publish.ts',import.meta.url))],
    bundle:true,platform:'node',format:'cjs',write:false,logLevel:'silent',
    plugins:[{name:'translation',setup(builder){
        builder.onResolve({filter:/^@\/i18n$/},()=>({path:'i18n',namespace:'test'}));
        // 导出对话框是点了才动态载入的界面，这里只测发布，不打进来。
        builder.onResolve({filter:/^@\/ui\/(openExportDialog|askChoice)$/},args=>({path:args.path,external:true}));
        builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const t=x=>x;',loader:'js'}));
    }}]});
const setup=bridge=>{
    const context={module:{exports:{}},window:{GandiEditorHost:bridge}};
    vm.runInNewContext(outputFiles[0].text,context);
    let snapshots=0;
    return {run:()=>context.module.exports.openHostPublish({title:'Project',cover:()=> 'data:image/png;base64,cG5n',
        snapshot:async()=>{snapshots++;return new Blob(['original']);}}),get snapshots(){return snapshots;}};
};
test('host capability required before creating a snapshot',async()=>{
    const s=setup({unrelatedHostField:true});
    await assert.rejects(s.run(),/当前宿主不支持发布/);assert.equal(s.snapshots,0);
});
test('editor delegates unchanged project and cover without performing host account/business work',async()=>{
    let input;
    const s=setup({unrelatedHostField:true,
        authorize:()=>{throw Error('editor must not authorize publication');},
        openPublishDialog:async data=>{input=data;return {opened:true};}});
    await s.run();assert.equal(s.snapshots,1);
    assert.equal(new TextDecoder().decode(input.sb3),'original');
    assert.equal(input.cover,'data:image/png;base64,cG5n');
});
test('generic host preparation completes before snapshot and authenticated opening',async()=>{
    let release;
    const order=[];
    const s=setup({preparePublishDialog:async()=>{
        order.push('prepare'); await new Promise(resolve=>{release=resolve;});
    },openPublishDialog:async()=>{order.push('open');return {opened:true};}});
    const running=s.run();
    assert.equal(s.snapshots,0);assert.deepEqual(order,['prepare']);
    release();await running;
    assert.equal(s.snapshots,1);assert.deepEqual(order,['prepare','open']);
});
test('failed preparation never snapshots or hands off publication',async()=>{
    let opens=0;
    const s=setup({preparePublishDialog:async()=>{throw Error('preparation rejected');},
        openPublishDialog:async()=>{opens++;return {opened:true};}});
    await assert.rejects(s.run(),/preparation rejected/);
    assert.equal(s.snapshots,0);assert.equal(opens,0);
});
test('failed host opening propagates without legacy fallback',async()=>{
    for(const openPublishDialog of [async()=>({opened:false}),async()=>{throw Error('host failure');}]){
        const s=setup({unrelatedHostField:true,openPublishDialog});
        await assert.rejects(s.run(),/无法打开发布对话框|host failure/);
    }
});
test('the paper-plane button is capability gated and public source has no platform business',()=>{
    const app=readFileSync(new URL('../App.tsx',import.meta.url),'utf8');
    const button=app.indexOf('<button className="app-publish"');
    assert.ok(button>app.lastIndexOf('<FileMenu',button));
    assert.match(app.slice(app.lastIndexOf('<FileMenu',button),button),/hostCanPublish &&/);
    assert.match(app,/const hostCanPublish = Boolean\(clientBridge\(\)\?\.openPublishDialog \|\| clientBridge\(\)\?\.exportProject\)/);
    assert.match(app.slice(button,app.indexOf('</button>',button)),/stroke="currentColor"/);
    // 文件菜单里不再有「通过宿主导出」：导出从发布按钮进。
    assert.doesNotMatch(app,/通过宿主导出/);
    const source=readFileSync(new URL('./publish.ts',import.meta.url),'utf8');
    assert.doesNotMatch(source,/CCW|OSS|creation|submit|fetch\(/);
    // 导出设置模型和对话框只认通用的宿主能力，不带任何社区 / 客户端专有的东西。
    for (const file of ['./exportSettings.ts','../ui/ExportDialog.tsx','../ui/openExportDialog.tsx']) {
        assert.doesNotMatch(readFileSync(new URL(file,import.meta.url),'utf8'),/ccw\.site|xiguacity|Gandi3HostBridge|GandiEditorPreload|gandi3:|47653|ipcRenderer/i,file);
    }
});