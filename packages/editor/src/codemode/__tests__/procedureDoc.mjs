// node src/codemode/__tests__/procedureDoc.mjs — extracted PRODUCTION methods, not a rewritten algorithm.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const text = fs.readFileSync(new URL('../pageDoc.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('pageDoc.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'PageDoc');
const methods = ['landProcedure', 'procedureContent', 'flush', 'dispose'];
const selected = cls.members.filter(node => methods.includes(node.name?.getText(ast))).map(node => node.getText(ast)).join('\n');
const script = ts.transpileModule(`class Production {${selected}}; globalThis.Production=Production;`,
    {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None}}).outputText;
let direction = 'old'; let allowed = true; let ordinary = 0; let refused = false;
let rejectInitial = false; let rejectReplay = false;
const docs = new Map();
let pageTexts = null;
const pageText = (id, side) => pageTexts?.[id]?.[side] ?? `${id}-${side}`;
// This deterministic adapter has no native service lock; run its microtasks inline.
const context = {console, docs, queueMicrotask: action => action(), window: {clearTimeout(){}, location: {reload(){}}}, SEGMENT_DECORATION: {},
    sourceOf: id => ({blocks: {root: {id, topLevel: true, opcode:'procedures_definition'}}}), pageScripts: () => [{id: 'root'}],
    canApplyCode: () => allowed, diffEdits: (from,to) => from === to ? [] : [{offset:0,remove:from.length,insert:to}],
    landSegments: () => {ordinary++; return {segments:[], stopped:0, declared:false};},
    prepareProcedureBackend: () => {if(refused) throw new Error('refused migration'); return null;},
    shiftAnchors:()=>[], clone:value=>JSON.parse(JSON.stringify(value)), canonOf:item=>item.text,
    describeDiagnostic: () => 'apply failed', segmentBlocks: () => ({blocks:{},comments:{}}), compileSegment: () => ({ok:true}),
    prepareSegmentComments:()=>new Map(), toast:{info(){}}, t:x=>x};
vm.createContext(context);
const historyScript = ts.transpileModule(fs.readFileSync(new URL('../procedureUnion.ts', import.meta.url), 'utf8')
    .replace(/export /g, ''), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
vm.runInContext(historyScript, context); vm.runInContext(script, context);
function model(old, next, edited=false) {
    // Preserve an older unrelated native unit, plus two independently closed typing units.
    let index=edited?3:1; const values=[`${old}-older`,old,`${old}-typing`,next];
    if (!edited) values.splice(2);
    return {getValue:()=>values[index], getAlternativeVersionId:()=>index+1, isDisposed:()=>false,
        pushStackElement(){}, undo(){index=Math.max(0,index-1);}, redo(){index=Math.min(values.length-1,index+1);},
        deltaDecorations: (_old, incoming)=>incoming.map((_,i)=>`d${i}`),
        edit(value){values.splice(index+1);values.push(value);index++;}, dispose(){this.dead=true;}, getVersionId:()=>index+1};
}
function doc(id, edited=false) {
    const result = Object.assign(new context.Production(), {targetId:id,pageId:'page', model:model(pageText(id,'old'),edited?pageText(id,'signature-with-old-callers'):pageText(id,'next'),edited),
        disposed:false,isDisposed:false,stale:false,broken:null,editable:true,draftsLoaded:true,moving:false,flushing:false,
        largeCompiles:new Map(),procedureCompiles:new Map(),procedureLocalResults:new Map(),largeCheck:null,linkedProcedures:[],list:[],writing:0,revision:0,touched:false,
        cacheRegions(){}, crossNotify(){}, rangeAt:(start,end)=>({start,end}), textOf:item=>item.text,
        offsetsOf:()=>({start:0,end:this?.model?.getValue?.().length??10}),
        moveSide(){return {page:{text:pageText(id,direction)},roots:['root']};},
        write(edits){if(edits.length)this.model.edit(edits[0].text);},
        adoptMove(side){assert.equal(this.model.getValue(),side.page.text);this.adopted=side.page.text;this.hasLocal=false;},
        moveFits:side=>side.page.text===pageText(id,direction)});
    result.offsetsOf=()=>({start:0,end:result.model.getValue().length});
    docs.set(id,result); return result;
}
function proof(owner, text=pageText(owner.targetId,'old')) {
    const segment={kind:'script',text};owner.list=[segment];owner.textOf=()=>owner.model.getValue();
    return new Map([[owner,{version:owner.model.getVersionId(),text:owner.model.getValue(),jobs:[{tag:segment,compiled:{ok:true}}]}]]);
}
function prepared(owner) {
    return {plan:{affectedTargetIds:[owner,'peer']},land(adoption){
        const saved=adoption.capture();
        try {direction='next';adoption.adopt('forward',this.plan);assert.equal(adoption.verify('forward',this.plan),null);
            if(rejectInitial)throw new Error('initial staged readback refused');}
        catch(error){direction='old';adoption.restore(saved);throw error;}
        return {ticket:{get direction(){return direction==='next'?'forward':'backward';}},replay(forward){let saved;try {saved=adoption.capture();direction=forward?'next':'old';
            adoption.adopt(forward?'forward':'backward');const problem=adoption.verify(forward?'forward':'backward');
            if(problem)throw new Error(problem);if(rejectReplay)throw new Error('replay staged readback refused');
            return null;}catch(error){direction=forward?'old':'next';if(saved)adoption.restore(saved);return error.message;}}};
    }};
}
let owner=doc('owner',true), peer=doc('peer');
owner.landProcedure(prepared('owner'),proof(owner));
assert.equal(peer.model.getValue(),'peer-next');assert.equal(owner.linkedProcedures.length,1);
assert.equal(owner.model.getValue(),'owner-next','generated same-page caller diff applied to edited owner');
assert.equal(owner.linkedProcedures[0].entries.find(entry=>entry.doc===owner).history.states.length,4,
    'two typing units plus generated caller unit retained');
owner.model.undo();assert.equal(owner.procedureContent({isUndoing:true}),true);
assert.equal(peer.model.getValue(),'peer-old');assert.equal(direction,'old');
owner.model.redo();owner.procedureContent({isRedoing:true});assert.equal(peer.model.getValue(),'peer-next');
allowed=false;owner.model.undo();owner.procedureContent({isUndoing:true});
assert.equal(owner.model.getValue(),'owner-next','denied undo restored, never ordinary flush');allowed=true;
const finalVersion=owner.model.getAlternativeVersionId();
rejectReplay=true;owner.model.undo();owner.procedureContent({isUndoing:true});
assert.equal(owner.model.getValue(),'owner-next');assert.equal(owner.model.getAlternativeVersionId(),finalVersion);
assert.equal(peer.model.getValue(),'peer-next','peer restored after full failed multi-unit walk');
rejectReplay=false;owner.model.undo();owner.procedureContent({isUndoing:true});
rejectReplay=true;owner.model.redo();owner.procedureContent({isRedoing:true});
assert.equal(owner.model.getValue(),'owner-old','failed redo reverses initiating typing unit after checkpoint restoration');
assert.equal(peer.model.getValue(),'peer-old');rejectReplay=false;
owner.model.undo();assert.equal(owner.model.getValue(),'owner-old-older','unrelated older history preserved');
owner.model.redo();owner.model.redo();owner.procedureContent({isRedoing:true});
assert.equal(owner.model.getValue(),'owner-next');
// Refusal after staged generated edits restores exact initial edited checkpoint, not old or final.
docs.clear();direction='old';owner=doc('owner',true);peer=doc('peer');
const editedVersion=owner.model.getAlternativeVersionId();rejectInitial=true;
assert.throws(()=>owner.landProcedure(prepared('owner'),proof(owner)),/initial staged readback refused/);
assert.equal(owner.model.getValue(),'owner-signature-with-old-callers');
assert.equal(owner.model.getAlternativeVersionId(),editedVersion);assert.equal(peer.model.getValue(),'peer-old');
assert.equal(owner.linkedProcedures.length,0);assert.equal(peer.linkedProcedures.length,0);rejectInitial=false;
docs.clear();direction='old';owner=doc('owner',true);peer=doc('peer');peer.draftsLoaded=false;
assert.throws(()=>owner.landProcedure(prepared('owner'),proof(owner)),/document-not-synced/);
peer.draftsLoaded=true;peer.largeCompiles.set('pending',{});
assert.throws(()=>owner.landProcedure(prepared('owner'),proof(owner)),/worker-pending/);
// Real compiler-backed same-page caller fixture through extracted production methods.
const compilerBundle=await build({entryPoints:[fileURLToPath(new URL('../../dsl/compiler.ts',import.meta.url))],
    bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {compileDsl}=await import(`data:text/javascript;base64,${Buffer.from(compilerBundle.outputFiles[0].contents).toString('base64')}`);
const before='define("run %s", (value) => { looks.say(value); });\ncall["run %s"]("user");';
const typed=before.replace('define("run','define("renamed');
const canonical=typed.replace('call["run','call["renamed');
for(const source of [before,canonical])assert.ok(compileDsl(source,{autoLayout:false}).blocks);
pageTexts={owner:{old:before,'signature-with-old-callers':typed,next:canonical}};
docs.clear();direction='old';owner=doc('owner',true);peer=doc('peer');
owner.landProcedure(prepared('owner'),proof(owner,before));
assert.equal(owner.model.getValue(),canonical);
assert.ok(Object.values(compileDsl(owner.model.getValue(),{autoLayout:false}).blocks)
    .some(block=>block.opcode==='procedures_call'&&block.mutation.proccode==='renamed %s'));
owner.model.undo();assert.equal(owner.model.getValue(),typed);
assert.equal(owner.procedureContent({isUndoing:true}),true);assert.equal(owner.model.getValue(),before);
owner.model.redo();owner.procedureContent({isRedoing:true});assert.equal(owner.model.getValue(),canonical);
pageTexts=null;
// Production flush: refusal must not invoke ordinary landing, diagnostics must retain exact cause.
const segment={kind:'script',topId:'root',text:'old',check:{status:'ok'}};
const flusher=Object.assign(new context.Production(),{targetId:'owner',pageId:'page',applyTimer:0,disposed:false,
    flushing:false,moving:false,broken:null,touched:true,editable:true,list:[segment],largeCompiles:new Map(),procedureCompiles:new Map(),procedureLocalResults:new Map(),stats:{flushes:0,compiles:0},
    refresh(){},scan(){},heal(){},declarationsFor:()=>'',textOf:()=> 'new',lockedReason:()=>null,
    resort(){},cacheRegions(){},renderMarks(){},queueDrafts(){},notifyState(){}});
refused=true;const output=flusher.flush();assert.equal(output.failed,1);assert.equal(ordinary,0);
assert.match(segment.diagnostics[0].detail,/refused migration/);
// Production flush batches definition/body and dirty callers against the NEW map, including open peers.
refused=false;docs.clear();ordinary=0;
const localDefinition={kind:'script',topId:'def',text:'old definition',check:{status:'ok'},map:[]};
const localCaller={kind:'script',topId:'call',text:'old caller',check:{status:'ok'},map:[]};
const peerCaller={kind:'script',topId:'peerCall',text:'old peer caller',check:{status:'ok'},map:[]};
const sources={owner:{blocks:{def:{id:'def',opcode:'procedures_definition'},proto:{id:'proto',opcode:'procedures_prototype',mutation:{proccode:'old'}},call:{id:'call',opcode:'procedures_call'}},compile:{procedureBlocks:{proto:{id:'proto',mutation:{proccode:'old'}}}}},
    peer:{blocks:{peerCall:{id:'peerCall',opcode:'procedures_call'}},compile:{procedureBlocks:{proto:{id:'proto',mutation:{proccode:'old'}}}}}};
context.sourceOf=id=>sources[id];context.segmentBlocks=(blocks,root)=>({blocks:root==='def'?{def:blocks.def,proto:blocks.proto}:{[root]:blocks[root]},comments:{}});
const order=[];context.compileSegment=(text,options)=>{
    order.push(options.topId);
    if(options.topId!=='def')assert.equal(options.procedureBlocks.proto.mutation.proccode,'new');
    return {ok:true,blocks:options.topId==='def'?{def:{id:'def',opcode:'procedures_definition'},proto:{id:'proto',opcode:'procedures_prototype',mutation:{proccode:'new'}}}:{[options.topId]:{id:options.topId}},
        roots:[options.topId],createdVariables:[],createdBroadcasts:{}};
};
let requests=[];context.prepareProcedureBackend=request=>{requests.push(request);return {plan:{affectedTargetIds:['owner','peer']}};};
const batch=Object.assign(flusher,{list:[localCaller,localDefinition],touched:true,largeCheck:null,
    model:model('batch-old','batch-new',true),textOf:item=>'new '+item.topId,stats:{flushes:0,compiles:0,landed:0},
    landProcedure(prepared,dirty){assert.equal(dirty.get(this).jobs.length,2);assert.equal(dirty.get(batchPeer).jobs.length,1);}});
const batchPeer=Object.assign(doc('peer'),{list:[peerCaller],textOf:()=> 'new peerCall',lockedReason:()=>null,declarationsFor:()=>''});
const batched=batch.flush();assert.equal(batched.applied,2);assert.equal(ordinary,0);
assert.deepEqual(order,['def','call','peerCall']);assert.equal(requests.at(-1).unionJobs.length,2);
// Invalid peer compile refuses the WHOLE union without any normal fallback.
order.length=0;batch.touched=true;localDefinition.failed=undefined;localCaller.failed=undefined;
context.compileSegment=(text,options)=>options.topId==='peerCall'?{ok:false}:({ok:true,blocks:options.topId==='def'?sources.owner.blocks:{[options.topId]:{}},roots:[options.topId]});
const blocked=batch.flush();assert.equal(blocked.failed,1);assert.equal(blocked.applied,0);assert.equal(ordinary,0);
// Large dirty peers wait for ALL workers; results never enter a peer's ordinary cache.
localDefinition.failed=undefined;localCaller.failed=undefined;batch.touched=true;
batch.procedureLocalResults.clear();batchPeer.revision=0;batch.revision=0;
const normalSlice=context.segmentBlocks;
const huge=Object.fromEntries(Array.from({length:5001},(_,i)=>['h'+i,{id:'h'+i}]));
context.segmentBlocks=(blocks,root)=>root==='peerCall'?{blocks:huge,comments:{}}:normalSlice(blocks,root);
const workers=[];let cancelled=0;let landedUnions=0;
context.startLargeCompile=(text,options,done)=>{workers.push({text,options,done});return ()=>{cancelled++;};};
context.compileSegment=(text,options)=>({ok:true,blocks:options.topId==='def'?
    {def:{id:'def',opcode:'procedures_definition'},proto:{id:'proto',opcode:'procedures_prototype',mutation:{proccode:'new'}}}:
    {[options.topId]:{id:options.topId}},roots:[options.topId],createdVariables:[],createdBroadcasts:{}});
batch.touch=function(){this.touched=true;};
batch.landProcedure=(prepared,dirty)=>{landedUnions++;assert.equal(dirty.get(batchPeer).jobs.length,1);};
assert.equal(batch.flush().applied,0);assert.equal(localDefinition.failed,undefined);
assert.equal(workers.length,1);assert.equal(batchPeer.largeCompiles.size,0);assert.equal(ordinary,0);
// Identical context keeps one worker. New schema MUST invalidate its completed result.
assert.equal(batch.flush().applied,0);assert.equal(workers.length,1);
workers[0].done({ok:true,blocks:{peerCall:{}},roots:['peerCall']});
sources.peer.schema={changed:true};
assert.equal(batch.flush().applied,0);assert.equal(workers.length,2);assert.ok(cancelled>0);
assert.equal(landedUnions,0);assert.equal(localDefinition.failed,undefined);
workers[1].done({ok:true,blocks:{peerCall:{}},roots:['peerCall']});
// A NEW-signature change with identical model text/revision also invalidates the peer result.
sources.owner.compile.procedureBlocks.extra={id:'extra',opcode:'procedures_prototype',mutation:{proccode:'other'}};
const priorCompile=context.compileSegment;
context.compileSegment=(text,options)=>{const result=priorCompile(text,options);
    if(options.topId==='def')result.blocks.proto.mutation.proccode='new-again';return result;};
assert.equal(batch.flush().applied,0);assert.equal(workers.length,3);assert.equal(landedUnions,0);
workers[2].done({ok:true,blocks:{peerCall:{}},roots:['peerCall']});
assert.equal(batch.flush().applied,2);assert.equal(landedUnions,1);assert.equal(batch.procedureCompiles.size,0);
// Permissions are rechecked after waiting; completed workers never bypass refusal.
batch.touched=true;localDefinition.failed=undefined;localCaller.failed=undefined;
assert.equal(batch.flush().applied,0);
workers.at(-1).done({ok:true,blocks:{peerCall:{}},roots:['peerCall']});
allowed=false;assert.equal(batch.flush().applied,0);assert.equal(landedUnions,1);allowed=true;
// Local >5000 callers must not reuse a completed worker after NEW procedure context changes.
docs.clear();batch.list=[localCaller];localCaller.failed=undefined;batch.touched=true;batch.largeCompiles.clear();
context.prepareProcedureBackend=()=>null;
context.segmentBlocks=(blocks,root)=>({blocks:huge,comments:{}});
const workerCount=workers.length;
assert.equal(batch.flush().applied,0);assert.equal(workers.length,workerCount+1);
workers.at(-1).done({ok:true,blocks:{call:{}},roots:['call']});
sources.owner.compile.procedureBlocks.proto.mutation.proccode='changed-again';
assert.equal(batch.flush().applied,0);assert.equal(workers.length,workerCount+2);
assert.equal(ordinary,0,'stale local result cannot land against changed procedure context');
context.compileSegment=()=>({ok:true});
// Actual constructor preamble must fail closed before createModel or dispose.
const constructor=cls.members.find(ts.isConstructorDeclaration).getText(ast);
assert.match(constructor,/existing && !existing\.isDisposed\(\).*throw new Error/);
assert.doesNotMatch(constructor,/getModel\(uri\)\?\.dispose/);
const preamble=constructor.slice(constructor.indexOf('const uri'),constructor.indexOf('this.model ='));
let collisionsDisposed=0,created=0;
vm.runInContext(ts.transpileModule(`function collision(monaco,targetId,pageId){${preamble}};globalThis.collision=collision;`,
    {compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
context.hex=value=>value;
assert.throws(()=>context.collision({Uri:{from:value=>value},editor:{getModel:()=>({isDisposed:()=>false,
    dispose(){collisionsDisposed++;}}),createModel(){created++;}}},'owner','page'),/ownership collision/);
assert.equal(collisionsDisposed,0);assert.equal(created,0);
let disposed=0;const dead=Object.assign(new context.Production(),{disposed:true,model:{dispose(){disposed++;}}});dead.dispose();assert.equal(disposed,0);
assert.match(text,/if \(doc\?\.isDisposed\) \{docs\.delete\(key\); doc = undefined;\}/);
assert.match(text,/import\.meta\.hot\.accept\(\(\) => window\.location\.reload\(\)\)/);
console.log('procedureDoc: production joint adoption, native undo/redo, denial reversal, draft/worker refusal, no fallback, disposal and ownership checks passed');
