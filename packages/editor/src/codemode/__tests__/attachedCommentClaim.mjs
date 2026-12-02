// node src/codemode/__tests__/attachedCommentClaim.mjs
// Native VM union undo + real claim/prune + extracted BlocksPanel claim condition.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {EventEmitter} from 'node:events';
import {build} from 'esbuild';
import ts from 'typescript';
const require = createRequire(new URL('../../../../vm/package.json', import.meta.url));
const Target = require('./src/engine/target');
const here = fileURLToPath(new URL('.', import.meta.url));
const host = {tickets: [], targets: []};
globalThis.__attachedClaim = host;
const mocks = {
    '@/vm/engine': 'export const engine={get vm(){return globalThis.__attachedClaim.vm;}}; export const targetById=id=>globalThis.__attachedClaim.targets.find(t=>t.id===id);',
    '@/i18n': 'export const t=s=>s;',
    '@/agent/vmProject': `export const alignVariables=()=>{}; export const checkVariableFields=()=>[];
        export const pageState=(t,p)=>({blocks:t.blocks._blocks,comments:t.comments,roots:t.blocks._scripts.filter(id=>t.codeFiles.assign[id]===p),frames:{}});`,
    '@/blocks/dragBridge': 'export const forEachWorkspace=fn=>fn({id:"ws",viewId:"sprite/page",options:{}},"sprite");',
    '@/blocks/arrangeApply': 'export const schemaLabelOf=()=>()=>undefined;',
    '@/collab/session': 'export const getCollabState=()=>({room:null}); export const flushCollab=async()=>{};',
    '@/collab/surfaces': 'export const livePeers=()=>[];',
    '@/dsl/layout': 'export const placeCompiled=()=>{};',
    '@/dsl/segments': `export const segmentBlocks=(all,root,comments)=>{const blocks={},todo=[root];
        while(todo.length){const id=todo.pop();if(!id||blocks[id]||!all[id])continue;const b=blocks[id]=all[id];todo.push(b.next);
            for(const s of Object.values(b.inputs??{}))todo.push(s.block,s.shadow);}
        return {blocks,comments:Object.fromEntries(Object.entries(comments).filter(([,c])=>blocks[c.blockId]))};};`,
    '@/ui/toast': 'export const toast={warn(){}};',
    './procedureLease': 'export const acquireCodeProcedureLease=()=>({ok:true,release(){}});',
    './collaboration': 'export const canApplyCode=()=>true;'
};
const bundled = await build({stdin:{contents:'export * from "../applyDelta"; export * from "../../files/codeFiles";',resolveDir:here,loader:'ts'},
    bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent',plugins:[{name:'host',setup(b){
        b.onResolve({filter:/.*/},args=>Object.hasOwn(mocks,args.path)?{path:args.path,namespace:'mock'}:args.path==='@/files/codeFiles'?{path:fileURLToPath(new URL('../../files/codeFiles.ts',import.meta.url))}:undefined);
        b.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:mocks[args.path]}));
    }}]});
const {claim,landSegments}=await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].contents).toString('base64')}`);
const panelText=readFileSync(new URL('../../panels/BlocksPanel.tsx',import.meta.url),'utf8');
const ast=ts.createSourceFile('BlocksPanel.tsx',panelText,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
let condition;
const visit=n=>{if(ts.isIfStatement(n)&&n.expression.getText(ast).includes("e.type === 'comment_create'"))condition=n.getText(ast);ts.forEachChild(n,visit);};visit(ast);
assert(condition,'actual native listener claim condition found');
const claimEvent=new Function('target','targetId','fileRef','claim','e','targetInAnyScene',condition);
const rt=new EventEmitter();Object.assign(rt,{getStageForTarget:()=>host.stage,emitProjectChanged(){},emitTargetCommentsChanged(){},emitTargetFramesChanged(){},emitTargetBlocksChanged(){},threads:[]});
const target=new Target(rt,null,null,'sprite');target.originalTargetId='sprite';target.sprite={};
host.stage=new Target(rt,null,null,'stage');host.stage.isStage=true;
host.targets=[target,host.stage];rt.targets=host.targets;rt.getTargetById=id=>host.targets.find(t=>t.id===id);
host.vm={runtime:rt,emitTargetsUpdate(){}};
globalThis.window={Blockly:{utils:{genUid:()=> 'group'},Events:{fire:e=>host.tickets.push(e)}}};
const block=(id,parent=null,inputs={})=>({id,opcode:'motion_movesteps',parent,next:null,inputs,fields:{},shadow:false,topLevel:!parent,...(!parent?{x:10,y:20}:{})});
for(const b of [block('src',null,{STEPS:{name:'STEPS',block:'moving',shadow:null}}),block('moving','src'),block('same',null,{STEPS:{name:'STEPS',block:'old',shadow:null}}),block('old','same'),block('same-if'),block('foreign')])target.blocks.createBlock(b);
for(const [id,b] of [['old-note','old'],['same-if-old-note','same-if']])target.createComment(id,b,id,1,2,200,100,true,true);
target.codeFiles={files:[{id:'page',path:'',order:0},{id:'other',path:'other',order:1}],assign:{src:'page',same:'page','same-if':'page',foreign:'other','same-if-old-note':'page'}};
const snapshot=()=>JSON.stringify({blocks:target.blocks._blocks,comments:target.comments,scripts:target.blocks._scripts,frames:target.frames._frames,assign:target.codeFiles.assign},(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const event=(commentId,blockId)=>({type:'comment_create',commentId,blockId,text:commentId,xy:{x:1,y:2},width:200,height:100,minimized:true});
const receive=e=>{claimEvent(target,'sprite',{current:'page'},claim,e,id=>host.targets.find(t=>t.id===id));target.blocks.blocklyListen(e,'workspace',target);};
const before=snapshot();
// Establish the observed bug with the actual pruning implementation, not a mock.
claim('sprite','page',['old-note']);assert.equal(target.codeFiles.assign['old-note'],'page');assert.equal(target.codeFiles.assign['same-if-old-note'],undefined);
target.codeFiles.assign={src:'page',same:'page','same-if':'page',foreign:'other','same-if-old-note':'page'};
const next={src:block('src'),same:block('same',null,{STEPS:{name:'STEPS',block:'moving',shadow:null}}),moving:block('moving','same')};
const compiled={ok:true,blocks:next,comments:{},roots:['src','same'],rootId:'src',diagnostics:[],createdVariables:[],createdBroadcasts:{}};
const result=landSegments('sprite','page',[{topId:null,topIds:['src','same'],compiled}]);
assert.equal(result.segments[0].ok,true);assert.equal(host.tickets.length,1);
const after=snapshot();host.tickets[0].run(false);assert.equal(snapshot(),before,'native ticket restores full snapshot before visibility');
// XML-created rendered comments fire create when made visible AFTER event suppression ends.
receive(event('old-note','old'));assert.equal(snapshot(),before,'deferred registered attached create cannot claim/prune exact undo assignment');
host.tickets[0].run(true);assert.equal(snapshot(),after);host.tickets[0].run(false);receive(event('old-note','old'));assert.equal(snapshot(),before);
const registered=target.comments['old-note'];receive(event('old-note','old'));assert.strictEqual(target.comments['old-note'],registered,'native VM mapping remains idempotent');
target.codeFiles.assign.foreign='page';const concurrent=snapshot();receive(event('old-note','old'));assert.equal(snapshot(),concurrent,'registered visibility must not overwrite concurrent unrelated ownership');
receive(event('new-note','old'));assert.equal(target.codeFiles.assign['new-note'],'page','genuine attached creation still claims');assert.equal(target.blocks.getBlock('old').comment,'new-note');
receive(event('loose-note',null));assert.equal(target.codeFiles.assign['loose-note'],'page','loose creation still claims');assert.equal(target.comments['loose-note'].blockId,null);
console.log('PASS native attached comment visibility claim: exact union undo/redo, prune reproduction, native mapping, new and loose claims');
