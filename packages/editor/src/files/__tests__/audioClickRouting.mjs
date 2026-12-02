/* Run: node src/files/__tests__/audioClickRouting.mjs
 * Executes actual followView routing, mediaTypes and dock/model helpers.
 * Dock/VM/settings/media decoder are boundaries, deliberately stubbed. This tests
 * caller options and fallback wiring, not codec support or mounted browser UI.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const state = {
    files: new Map(), mediaCalls: [], dockCalls: [], recent: [], targetCalls: [],
    clickMode: 'preview', editingTarget: {id: 'initial-role'}
};
globalThis.__audioRoutingTest = state;
const stubs = {
    react: 'export const useSyncExternalStore = (_subscribe, read) => read();',
    '@/vm/engine': `const s = globalThis.__audioRoutingTest;
        export const engine = {vm:{get editingTarget(){return s.editingTarget;},
        runtime:{getTargetById:id=>({id})}},setEditingTarget:id=>{
            s.targetCalls.push(id);s.editingTarget={id};}};`,
    './currentFile': 'export const onWorkspaceChosen = fn => {globalThis.__audioRoutingTest.workspaceChosen=fn;};',
    './gandiFiles': 'export const getFileById = id => globalThis.__audioRoutingTest.files.get(id);',
    './recentFiles': 'export const noteOpened = (...args) => globalThis.__audioRoutingTest.recent.push(args);',
    '@/settings': 'export const getSettings = () => ({fileClickOpens:globalThis.__audioRoutingTest.clickMode});',
    './mediaOpen': `export const openMediaInEditor = async (...args) => {
        globalThis.__audioRoutingTest.mediaCalls.push(args);
    };`
};
const {outputFiles} = await build({entryPoints:[path.join(here, '../followView.ts')], bundle:true,
    platform:'node', format:'esm', write:false, logLevel:'silent', plugins:[{name:'routing-boundaries',setup(b){
        b.onResolve({filter:/.*/}, args => args.path in stubs ? {path:args.path,namespace:'stub'} : undefined);
        b.onLoad({filter:/.*/,namespace:'stub'}, args=>({contents:stubs[args.path],loader:'js'}));
    }}]});
const M = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const layout = {root:{id:'workspace',kind:'group',panels:['blocks','file#existing'],active:'blocks'},floating:[]};
M.bindFileDock({layout,
    openBeside:(...args)=>state.dockCalls.push(['openBeside',...args]),
    activate:(...args)=>state.dockCalls.push(['activate',...args]),
    float:(...args)=>state.dockCalls.push(['float',...args])
});
for (const [id,ext] of [['song','ogg'],['upper','MP3'],['image','png'],['code','js'],['midi','mid'],['existing','wav']]) {
    state.files.set(id,{id,dataFormat:ext,owner:'owner-role'});
}
const settle = () => new Promise(resolve=>setImmediate(resolve));
const reset = (clickMode='preview') => {
    M.setFollowView({kind:'blocks'}); state.clickMode=clickMode;
    state.mediaCalls.length=state.dockCalls.length=state.recent.length=state.targetCalls.length=0;
    state.editingTarget={id:'initial-role'};
};
let count=0;
const test = async (label,fn) => {await fn();++count;console.log(`ok   ${label}`);};

for (const mode of ['preview','tab']) await test(`audio single click uses sound preview regardless ${mode} setting`,async()=>{
    reset(mode);M.setFollowView({kind:'file',fileId:'code'});M.openFileByClick('song');await settle();
    assert.equal(state.mediaCalls.length,1);
    const [id,kind,options]=state.mediaCalls[0];
    assert.equal(id,'song');assert.equal(kind,'audio');assert.equal(options.audioMode,'preview');
    assert.equal(typeof options.onUnsupported,'function');
    assert.deepEqual(M.getFollowView(),{kind:'file',fileId:'code'},'workspace content stays unchanged');
    assert.deepEqual(state.dockCalls,[],'caller does not open a pinned/workspace panel');
    assert.deepEqual(state.targetCalls,[],'preview caller does not select the owning role');
    assert.deepEqual(state.recent,[['owner-role','song']]);
});
await test('uppercase audio extension routes to preview',async()=>{
    reset();M.openFileByClick('upper');await settle();assert.equal(state.mediaCalls[0][2].audioMode,'preview');
});
for(const id of ['image','code','midi']) for(const mode of ['preview','tab']) {
    await test(`${id} retains ${mode} file opening`,async()=>{
        reset(mode);M.openFileByClick(id);await settle();assert.deepEqual(state.mediaCalls,[]);
        if(mode==='tab') {
            assert.deepEqual(state.dockCalls,[['openBeside',`file#${id}`,'file#existing',{adjacent:true}]]);
            assert.deepEqual(M.getFollowView(),{kind:'blocks'});
        } else {
            assert.deepEqual(state.dockCalls,[['openBeside','blocks','blocks']]);
            assert.deepEqual(M.getFollowView(),{kind:'file',fileId:id});
            assert.deepEqual(state.targetCalls,['owner-role']);
        }
    });
}
await test('explicit double-click/pin audio keeps independent file panel',async()=>{
    reset();M.openPinnedFile('song');await settle();
    assert.deepEqual(state.mediaCalls,[]);
    assert.deepEqual(state.dockCalls,[['openBeside','file#song','file#existing',{adjacent:true}]]);
});
await test('already pinned audio activates without opening duplicate preview',async()=>{
    reset();M.openPinnedFile('existing');await settle();
    assert.deepEqual(state.mediaCalls,[]);assert.deepEqual(state.dockCalls,[['activate','file#existing']]);
});
await test('explicit floating audio keeps independent file window',async()=>{
    reset();globalThis.document={querySelector:()=>({getBoundingClientRect:()=>({width:1000,height:800})})};
    try {M.openFileFloating('song');await settle();
        assert.deepEqual(state.mediaCalls,[]);
        assert.deepEqual(state.dockCalls,[['float','file#song',{x:275,y:107,width:450,height:480}]]);
    } finally {delete globalThis.document;}
});
await test('unsupported audio callback returns to original file information preview',async()=>{
    reset('tab');M.openFileByClick('song');await settle();
    const callback=state.mediaCalls[0][2].onUnsupported;
    callback();
    assert.deepEqual(M.getFollowView(),{kind:'file',fileId:'song'});
    assert.deepEqual(state.dockCalls,[['openBeside','blocks','blocks']],
        'decode failure explicitly uses follower information card even when settings prefer tabs');
    assert.deepEqual(state.targetCalls,['owner-role']);
    assert.equal(state.mediaCalls.length,1,'fallback cannot recurse to sound preview');
});
await test('deleted audio before delayed fallback does not open nonexistent file',async()=>{
    reset();M.openFileByClick('song');await settle();const file=state.files.get('song');state.files.delete('song');
    try {state.mediaCalls[0][2].onUnsupported();assert.deepEqual(state.dockCalls,[]);
        assert.deepEqual(M.getFollowView(),{kind:'blocks'});
    } finally {state.files.set('song',file);}
});
await test('missing file click has no route or side effects',async()=>{
    reset();M.openFileByClick('missing');await settle();
    assert.deepEqual(state.mediaCalls,[]);assert.deepEqual(state.dockCalls,[]);assert.deepEqual(state.recent,[]);
});
console.log(`\n${count}/${count} passed`);
delete globalThis.__audioRoutingTest;

/* Explicit edit is exported by mediaOpen, not followView. Tests assert that this
 * caller only adds preview on SINGLE click; it does not rewrite direct editor
 * actions. Decoder stale-request and dirty-guard fallback policy belong to
 * mediaOpen's separate tests rather than this deliberately stubbed boundary.
 */
