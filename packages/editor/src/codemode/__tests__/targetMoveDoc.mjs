// node src/codemode/__tests__/targetMoveDoc.mjs
// Real PageDoc coordinator + DSL with two independent native model histories.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import ts from 'typescript';
import {fileURLToPath} from 'node:url';
const source=ts.createSourceFile('pageDoc.ts',readFileSync(new URL('../pageDoc.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
const cls=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name.text==='PageDoc');
const names=new Set(['moveFrameGap','projectMoveFrames','moveFrameMembership','moveSide','adoptMove','moveFits','crossProjection','crossSnapshotFits','landCrossMove','prepareCrossMove','prepareTargetMove','prepareMove','expressionMove','crossMoveContent','crossNotify','linkedMoveContent','rangeAt','offsetsOf','rangeOf','textOf','segmentAt','scriptOf','write','retainedByMove']);
const helpers=['keyOf','canonOf','clone','moveTokens','draftsOf','freeNotes','framesSignature','SEGMENT_DECORATION','MAX_EXTERNAL'];
const decl=helpers.map(name=>source.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(source)===name)).getText(source)).join('\n');
const contents=`import {dslTokens} from '../../dsl/parser';
import {printPage,printSegmentOf,segmentBlocks,pageScripts,hashSegment,hashText} from '../../dsl/segments';
import {checkSegment} from '../../dsl/selfcheck'; import {planExpressionMove, planStatementMove} from '../moveTransaction'; import {compileSegment} from '../../dsl/segments';
import {planTargetMove} from '../targetMovePlan'; import {prepareCrossTargetMove as prepareJoint} from '../crossTargetMove'; const host=globalThis.__cross; const targetById=id=>host.targets[id]; const createCrossTargetMoveHost=()=>host.joint; const prepareCrossTargetMove=(request,joint)=>prepareJoint(request,joint);
const sourceOf=(t,p)=>host.docs[p].crossProjection({...host.sources[p],schema:host.schema},snap(host.targets[t])); const snap=t=>({blocks:t.blocks._blocks,comments:t.comments,frames:t.frames._frames,scripts:t.blocks._scripts,assign:t.codeFiles.assign}); const docOf=(_t,p)=>host.docs[p]??null;
const acquireDoc=()=>{throw Error('unexpected acquire')};
const canApplyCode=(_t,p)=>host.allowed[p]!==false; const declarationSignature=()=>'';
const viewPrintOptions=()=>({positions:false}); const diffEdits=(a,b)=>a===b?[]:[{offset:0,remove:a.length,insert:b}];
const landSegments=(_t,_p,jobs,options)=>{
 host.calls++; const job=jobs[0]; if(host.fail==='before')return {segments:[{ok:false,error:'injected'}]};
 const previous=structuredClone(host.target); const previousSources=host.sources;
 for(const root of job.topIds)for(const id of Object.keys(segmentBlocks(host.target.blocks._blocks,root).blocks))delete host.target.blocks._blocks[id];
 Object.assign(host.target.blocks._blocks,job.compiled.blocks);
 host.target.blocks._scripts=host.target.blocks._scripts.filter(id=>!job.topIds.includes(id)).concat(job.compiled.roots);
 for(const root of job.topIds)delete host.target.codeFiles.assign[root];Object.assign(host.target.codeFiles.assign,job.rootPages.after);
 Object.assign(host.target.frames._frames,job.frameMembership?.after);
 host.sources=Object.fromEntries(Object.entries(host.docs).map(([p,d])=>[p,d.crossProjection(previousSources[p],{blocks:host.target.blocks._blocks,comments:host.target.comments,frames:host.target.frames._frames,scripts:host.target.blocks._scripts,assign:host.target.codeFiles.assign})]));
 const error=host.fail==='after'?'injected':options.verify(); if(error){host.target=previous;host.sources=previousSources;return {segments:[{ok:false,error}]};}
 host.publications++;return {segments:[{ok:true}],stopped:0};
};
${decl}
export class PageDoc {${cls.members.filter(n=>ts.isPropertyDeclaration(n)||names.has(n.name?.getText(source))).map(n=>n.getText(source)).join('\n')}}
export {printPage,planTargetMove};`;
const result=await build({stdin:{contents,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'ts'},bundle:true,format:'esm',platform:'node',write:false,logLevel:'silent',plugins:[{name:'host',setup(b){b.onResolve({filter:/^(?:@\/vm\/engine|@\/files\/codeFiles|@\/collab\/session|@\/blocks\/dragBridge|\.\/collaboration|\.\/source)$/},args=>({path:args.path,namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const engine={};export const notifyCodeFilesChanged=()=>{};export const flushCollab=()=>Promise.resolve();export const forEachWorkspace=()=>{};export const targetById=()=>null;export const canApplyCode=()=>true;export const declarationSignature=()=>"";'}));}}]});
globalThis.__cross={};const host=globalThis.__cross;globalThis.window={clearTimeout(){}};
const {PageDoc,printPage,planTargetMove}=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
class Range {constructor(startLineNumber,startColumn,endLineNumber,endColumn){Object.assign(this,{startLineNumber,startColumn,endLineNumber,endColumn});}static containsPosition(r,p){return p.lineNumber>=r.startLineNumber&&p.lineNumber<=r.endLineNumber;}}
class Model {
 constructor(text){this.text=text;this.history=[text];this.index=0;this.decorations=new Map();this.count=0;}
 getValue(){return this.text;}getAlternativeVersionId(){return this.index+1;}getVersionId(){return this.index+1;}isDisposed(){return false;}
 getPositionAt(offset){const lines=this.text.slice(0,offset).split('\n');return {lineNumber:lines.length,column:lines.at(-1).length+1};}
 getOffsetAt(p){return this.text.split('\n').slice(0,p.lineNumber-1).reduce((s,l)=>s+l.length+1,0)+p.column-1;}
 getDecorationRange(id){return this.decorations.get(id);}getValueInRange(r){return this.text.slice(this.getOffsetAt({lineNumber:r.startLineNumber,column:r.startColumn}),this.getOffsetAt({lineNumber:r.endLineNumber,column:r.endColumn}));}
 deltaDecorations(old,entries){old.forEach(id=>this.decorations.delete(id));return entries.map(e=>{const id=String(++this.count);this.decorations.set(id,e.range);return id;});}pushStackElement(){}
 pushEditOperations(_s,edits){const parts=edits.map(e=>({start:this.getOffsetAt({lineNumber:e.range.startLineNumber,column:e.range.startColumn}),end:this.getOffsetAt({lineNumber:e.range.endLineNumber,column:e.range.endColumn}),text:e.text})).sort((a,b)=>b.start-a.start);for(const e of parts)this.text=this.text.slice(0,e.start)+e.text+this.text.slice(e.end);this.history=this.history.slice(0,this.index+1);this.history.push(this.text);this.index++;}
 undo(){this.text=this.history[--this.index];}redo(){this.text=this.history[++this.index];}
}
const block=(id,parent,next,topLevel)=>({id,opcode:'motion_turnright',parent,next,topLevel,shadow:false,inputs:{DEGREES:{name:'DEGREES',block:id+'s',shadow:id+'s'}},fields:{},...(topLevel?{x:40,y:40}:{})});
const shadow=id=>({id,opcode:'math_number',parent:id.slice(0,-1),next:null,topLevel:false,shadow:true,inputs:{},fields:{NUM:{name:'NUM',value:'15'}}});
function seed(top=false){
 const blocks={a:block('a',null,top?null:'b',true),b:block('b',top?null:'a',null,top),c:block('c',null,null,true),as:shadow('as'),bs:shadow('bs'),cs:shadow('cs')};
 host.target={blocks:{_blocks:blocks,_scripts:top?['a','b','c']:['a','c']},comments:{},frames:{_frames:{}},codeFiles:{files:[{id:'s'},{id:'d'}],assign:{a:'s',...(top?{b:'s'}:{}),c:'d'}}};
 host.sources={s:{blocks:Object.fromEntries(Object.entries(blocks).filter(([id])=>!['c','cs'].includes(id))),comments:{},frames:{}},d:{blocks:{c:blocks.c,cs:blocks.cs},comments:{},frames:{}}};
 host.docs={};host.allowed={};host.calls=0;host.publications=0;host.fail=null;
 for(const p of ['s','d']){const doc=new PageDoc();host.docs[p]=doc;doc.targetId='t';doc.pageId=p;doc.monaco={Range};doc.model=new Model(printPage(host.sources[p],{positions:false}).text);doc.draftsLoaded=true;Object.assign(doc,{declarationsFor:()=>'',declarationsCurrent:()=>true,remember(){},cacheRegions(){},renderMarks(){},notifyState(){},queueDrafts(){},stateOf:()=> 'synced',canEditSegment:()=>true,status:()=>({phase:'synced'})});Object.defineProperty(doc,'hasLocal',{get:()=>!!doc.dirty});doc.adoptMove({source:host.sources[p],page:printPage(host.sources[p],{positions:false})});}
 return host.docs;
}
function prepare(){const d=host.docs.d,segment=d.scriptOf('c'),at=d.offsetsOf(segment);const b=host.docs.s.scriptOf('b')??host.docs.s.scriptOf('a');const text=b.text.split('\n').at(-1);return d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'b'},expected:{blocks:structuredClone(host.target.blocks._blocks),comments:{},frames:{},scripts:host.target.blocks._scripts.slice(),assign:{...host.target.codeFiles.assign}},insertion:{start:at.end,end:at.end,text:'\n'+text+'\n'},destinationText:d.model.getValue()});}

const schema=JSON.parse(readFileSync(new URL('../../dsl/core-schema.json',import.meta.url),'utf8'));
function targetSeed(top=false){const docs=seed(top);host.schema=schema;host.targets={};host.runtime={};
 for(const p of ['s','d']){const blocks=host.sources[p].blocks;host.targets[p]={id:p,isOriginal:true,runtime:host.runtime,blocks:{_blocks:blocks,_scripts:Object.values(blocks).filter(b=>b.topLevel).map(b=>b.id)},comments:{},frames:{_frames:{}},codeFiles:{files:[{id:p}],assign:Object.fromEntries(Object.values(blocks).filter(b=>b.topLevel).map(b=>[b.id,p]))}};docs[p].targetId=p;host.sources[p].schema=schema;}
 host.joint={vm:()=>({runtime:host.runtime}),target:id=>host.targets[id],permitted:(_id,p)=>host.allowed[p]!==false,binding:()=>null,installTicket(_ticket,replay){host.nativeReplay=replay;},publish(){host.publications++;assert.ok(Object.values(docs).every(d=>d.list.every(s=>d.textOf(s)===s.text)));}};
 const vm={runtime:host.runtime};host.joint.vm=()=>vm;return docs;}
function targetPrepare(id='b',expression=false){const d=host.docs.d,seg=d.scriptOf('c'),at=d.offsetsOf(seg);let insertion={start:at.end,end:at.end,text:'\n'+(host.docs.s.scriptOf('b')??host.docs.s.scriptOf('a')).text.split('\n').at(-1)+'\n'};
 if(expression){const offset=seg.text.indexOf('15');insertion={start:at.start+offset,end:at.start+offset+2,text:'motion.xposition()'};}
 const t=host.targets.s;return d.prepareMove({token:{sourceTargetId:'s',sourcePageId:'s',blockId:id},expected:structuredClone({blocks:t.blocks._blocks,comments:t.comments,frames:t.frames._frames,scripts:t.blocks._scripts,assign:t.codeFiles.assign}),insertion,destinationText:d.model.getValue()});}
for(const top of [false,true])for(const initiator of ['s','d']){const docs=targetSeed(top),old=structuredClone(host.targets),texts=Object.fromEntries(Object.entries(docs).map(([p,d])=>[p,d.model.getValue()]));const p=targetPrepare();assert.notEqual(typeof p,'string',String(p));p.stage();p.publish();assert.equal(host.targets.s.blocks._blocks.b,undefined);assert.equal(host.targets.d.blocks._blocks.c.next,'b');assert.ok(docs.s.retainedByMove&&docs.d.retainedByMove);docs[initiator].model.undo();docs[initiator].linkedMoveContent({isUndoing:true});assert.deepEqual(host.targets,old);for(const page of ['s','d'])assert.equal(docs[page].model.getValue(),texts[page]);docs[initiator].model.redo();docs[initiator].linkedMoveContent({isRedoing:true});assert.equal(host.targets.d.blocks._blocks.b.parent,'c');}
for(const initiator of ['s','d']){const docs=targetSeed(),t=host.targets.s;t.blocks._blocks.r={id:'r',opcode:'motion_xposition',parent:'a',next:null,topLevel:false,shadow:false,inputs:{},fields:{}};t.blocks._blocks.a.inputs.DEGREES.block='r';for(const page of ['s','d']){const printed=printPage(host.sources[page],{positions:false});docs[page].model=new Model(printed.text);docs[page].adoptMove({source:host.sources[page],page:printed});}const p=targetPrepare('r',true);assert.notEqual(typeof p,'string',String(p));p.stage();p.publish();assert.equal(t.blocks._blocks.a.inputs.DEGREES.block,'as');assert.equal(host.targets.d.blocks._blocks.c.inputs.DEGREES.block,'r');docs[initiator].model.undo();docs[initiator].linkedMoveContent({isUndoing:true});assert.equal(t.blocks._blocks.a.inputs.DEGREES.block,'r');}
let docs=targetSeed(),p=targetPrepare();host.allowed.s=false;assert.throws(()=>p.stage(),/locked|permission/);p.rollback();assert.equal(docs.s.model.index,0);
docs=targetSeed();p=targetPrepare();const old=structuredClone(host.targets);docs.d.write=()=>{throw Error('injected model')};assert.throws(()=>p.stage(),/injected model/);p.rollback();assert.deepEqual(host.targets,old);assert.equal(docs.s.model.index,0);assert.equal(host.publications,0);
docs=targetSeed();p=targetPrepare();const nativeOld=structuredClone(host.targets);p.stage();p.publish();assert.equal(host.nativeReplay(false),null);assert.deepEqual(host.targets,nativeOld);assert.equal(docs.s.model.index,0);assert.equal(docs.d.model.index,0);assert.equal(host.nativeReplay(true),null);assert.equal(docs.s.model.index,1);assert.equal(docs.d.model.index,1);
docs=targetSeed();const pair=Object.fromEntries(['source','destination'].map((key,i)=>{const t=host.targets[i?'d':'s'];return [key,structuredClone({blocks:t.blocks._blocks,comments:t.comments,frames:t.frames._frames,scripts:t.blocks._scripts,assign:t.codeFiles.assign})]}));
pair.source.blocks.b.fields.VARIABLE={name:'VARIABLE',value:'score',id:'local'};const context={schema,compile:{variables:{self:{score:{id:'local',type:'variable'}},stage:{}}}};assert.throws(()=>planTargetMove(pair,'b',{parentId:'c',pageId:'d'},{source:context,destination:context}),/local-variable/);
const stageContext={schema,compile:{variables:{self:{},stage:{score:{id:'local',type:'variable'}}}}};assert.doesNotThrow(()=>planTargetMove(pair,'b',{parentId:'c',pageId:'d'},{source:stageContext,destination:stageContext}));
pair.source.blocks.b.opcode='procedures_call';assert.throws(()=>planTargetMove(pair,'b',{parentId:'c',pageId:'d'},{source:stageContext,destination:stageContext}),/procedure-or-binder/);
console.log('targetMoveDoc: actual DSL pair statements/reporters, either-model/native-ticket shared undo/redo, local/procedure rejection, shared stage IDs, locks, model rollback passed');
