// node src/codemode/__tests__/crossPageMoveDoc.mjs
// Real PageDoc coordinator + DSL with two independent native model histories.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import ts from 'typescript';
import {fileURLToPath} from 'node:url';
const source=ts.createSourceFile('pageDoc.ts',readFileSync(new URL('../pageDoc.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true);
const cls=source.statements.find(n=>ts.isClassDeclaration(n)&&n.name.text==='PageDoc');
const names=new Set(['moveFrameGap','projectMoveFrames','moveFrameMembership','moveSide','adoptMove','moveFits','crossProjection','crossSnapshotFits','landCrossMove','prepareCrossMove','expressionMove','crossMoveContent','crossNotify','linkedMoveContent','rangeAt','offsetsOf','rangeOf','textOf','segmentAt','scriptOf','write','retainedByMove']);
const helpers=['keyOf','canonOf','clone','moveTokens','draftsOf','freeNotes','framesSignature','SEGMENT_DECORATION','MAX_EXTERNAL'];
const decl=helpers.map(name=>source.statements.find(n=>ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>d.name.getText(source)===name)).getText(source)).join('\n');
const contents=`import {dslTokens} from '../../dsl/parser';
import {printPage,printSegmentOf,segmentBlocks,pageScripts,hashSegment,hashText} from '../../dsl/segments';
import {checkSegment} from '../../dsl/selfcheck'; import {planExpressionMove, planStatementMove} from '../moveTransaction'; import {compileSegment} from '../../dsl/segments';
const host=globalThis.__cross; const targetById=()=>host.target;
const sourceOf=(_t,p)=>host.sources[p]; const docOf=(_t,p)=>host.docs[p]??null;
const acquireDoc=()=>{throw Error('unexpected acquire')};
const canApplyCode=(_t,p,root)=>{
 host.gates.push({page:p,root});
 if(host.allowed[p]===false||host.target.locked||!host.target.codeFiles.files.some(file=>file.id===p))return false;
 if(root===false)return true;
 const block=host.target.blocks._blocks[root];
 if(!block||!block.topLevel||block.parent||block.shadow||(host.target.codeFiles.assign[root]??host.target.codeFiles.files[0].id)!==p)return false;
 const closure=segmentBlocks(host.target.blocks._blocks,root).blocks;
 return !Object.values(closure).some(block=>block.locked)&&!Object.values(host.target.frames._frames).some(frame=>frame.locked&&frame.blocks.some(id=>closure[id]));
}; const declarationSignature=()=>'';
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
 host.afterStage?.(); const error=host.fail==='after'?'injected':options.verify(); if(error){host.target=previous;host.sources=previousSources;return {segments:[{ok:false,error}]};}
 host.publications++;return {segments:[{ok:true}],stopped:0};
};
${decl}
export class PageDoc {${cls.members.filter(n=>ts.isPropertyDeclaration(n)||names.has(n.name?.getText(source))).map(n=>n.getText(source)).join('\n')}}
export {printPage};`;
const result=await build({stdin:{contents,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'ts'},bundle:true,format:'esm',platform:'node',write:false,logLevel:'silent',plugins:[{name:'host',setup(b){b.onResolve({filter:/^(?:@\/vm\/engine|\.\/collaboration|\.\/source)$/},args=>({path:args.path,namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const targetById=()=>null;export const canApplyCode=()=>true;export const declarationSignature=()=>"";'}));}}]});
globalThis.__cross={};const host=globalThis.__cross;globalThis.window ??= {clearTimeout(){}};
const {PageDoc,printPage}=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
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
 host.docs={};host.allowed={};host.gates=[];host.calls=0;host.publications=0;host.fail=null;host.afterStage=null;
 for(const p of ['s','d']){const doc=new PageDoc();host.docs[p]=doc;doc.targetId='t';doc.pageId=p;doc.monaco={Range};doc.model=new Model(printPage(host.sources[p],{positions:false}).text);doc.draftsLoaded=true;Object.assign(doc,{declarationsFor:()=>'',declarationsCurrent:()=>true,remember(){},cacheRegions(){},renderMarks(){},notifyState(){},queueDrafts(){},stateOf:()=> 'synced',canEditSegment:()=>true,status:()=>({phase:'synced'})});Object.defineProperty(doc,'hasLocal',{get:()=>!!doc.dirty});doc.adoptMove({source:host.sources[p],page:printPage(host.sources[p],{positions:false})});}
 return host.docs;
}
function prepare(){const d=host.docs.d,segment=d.scriptOf('c'),at=d.offsetsOf(segment);const b=host.docs.s.scriptOf('b')??host.docs.s.scriptOf('a');const text=b.text.split('\n').at(-1);return d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'b'},expected:{blocks:structuredClone(host.target.blocks._blocks),comments:{},frames:{},scripts:host.target.blocks._scripts.slice(),assign:{...host.target.codeFiles.assign}},insertion:{start:at.end,end:at.end,text:'\n'+text+'\n'},destinationText:d.model.getValue()});}
const warn=console.warn;console.warn=()=>{};
for(const top of [false,true])for(const initiator of ['s','d']){const docs=seed(top),old=Object.fromEntries(Object.entries(docs).map(([p,d])=>[p,d.model.getValue()]));const prepared=prepare();assert.notEqual(typeof prepared,'string',String(prepared));prepared.stage();prepared.publish();assert.equal(host.calls,1);assert.equal(host.target.blocks._blocks.c.next,'b');assert.equal(host.target.codeFiles.assign.b,undefined);assert.ok(docs.s.retainedByMove);const moved=docs.d.model.getValue();docs[initiator].model.undo();assert.equal(docs[initiator].linkedMoveContent({isUndoing:true}),true);assert.equal(docs.s.model.getValue(),old.s);assert.equal(docs.d.model.getValue(),old.d);assert.equal(host.target.codeFiles.assign.b,top?'s':undefined);docs[initiator].model.redo();docs[initiator].linkedMoveContent({isRedoing:true});assert.equal(docs.d.model.getValue(),moved);}
for(const failure of ['before','after']){const docs=seed(),old=docs.s.model.getValue(),original=structuredClone(host.target);const p=prepare();host.fail=failure;assert.throws(()=>p.stage(),/injected/);p.rollback();assert.deepEqual(host.target,original);assert.equal(docs.s.model.getValue(),old);assert.equal(host.publications,0);docs.d.model.redo();docs.d.linkedMoveContent({isRedoing:true});assert.deepEqual(host.target,original);}
let docs=seed();docs.s.dirty=true;assert.equal(prepare(),'move-document-not-synced');assert.equal(host.calls,0);
docs=seed();let p=prepare();p.stage();p.publish();const moved=docs.d.model.getValue();host.allowed.s=false;docs.d.model.undo();docs.d.linkedMoveContent({isUndoing:true});assert.equal(docs.d.model.getValue(),moved);assert.equal(host.target.blocks._blocks.c.next,'b');
docs=seed();p=prepare();p.stage();p.publish();docs.s.model.pushEditOperations(null,[{range:docs.s.rangeAt(0,0),text:' '}]);docs.d.model.undo();docs.d.linkedMoveContent({isUndoing:true});assert.equal(host.target.blocks._blocks.c.next,'b','peer history refuses undo');
docs=seed();delete host.docs.s;assert.equal(prepareMissing(),'move-source-document-requires-preload');
function prepareMissing(){const d=host.docs.d;return d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'b'},expected:{frames:{}},insertion:{start:0,end:0,text:'x'},destinationText:d.model.getValue()});}
docs=seed();docs.s.canEditSegment=()=>false;assert.equal(prepare(),'move-stale-or-locked');
docs=seed();p=prepare();const previous=docs.d.write;docs.d.write=()=>{throw Error('model injected')};assert.throws(()=>p.stage(),/model injected/);p.rollback();assert.equal(docs.s.model.index,0);assert.equal(host.publications,0);docs.d.write=previous;
const raw=readFileSync(new URL('../pageDoc.ts',import.meta.url),'utf8');assert.match(raw,/doc\.holders > 0 \|\| doc\.retainedByMove/);assert.match(raw,/!doc\.retainedByMove && doc\.unappliedCount === 0/);
// Production cross-page reporter replacement preserves both histories and hidden fallback IDs.
for(const initiator of ['s','d']) {
 docs=seed();const schema=JSON.parse(readFileSync(new URL('../../dsl/core-schema.json',import.meta.url),'utf8'));
 const all=host.target.blocks._blocks;all.r={id:'r',opcode:'motion_xposition',parent:'a',next:null,topLevel:false,shadow:false,inputs:{},fields:{}};all.a.inputs.DEGREES.block='r';
 host.sources.s.blocks.r=all.r;
 for(const page of ['s','d']){host.sources[page].schema=schema;const printed=printPage(host.sources[page],{positions:false});docs[page].model=new Model(printed.text);docs[page].adoptMove({source:host.sources[page],page:printed});}
 const old=structuredClone(host.target),texts=Object.fromEntries(Object.entries(docs).map(([p,d])=>[p,d.model.getValue()]));
 const segment=docs.d.scriptOf('c'),at=docs.d.offsetsOf(segment),offset=segment.text.indexOf('15');
 p=docs.d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'r'},expected:{blocks:structuredClone(all),comments:{},frames:{},scripts:['a','c'],assign:{a:'s',c:'d'}},
 insertion:{start:at.start+offset,end:at.start+offset+2,text:'motion.xposition()'},destinationText:docs.d.model.getValue()});
 assert.notEqual(typeof p,'string',String(p));p.stage();p.publish();assert.equal(host.target.blocks._blocks.a.inputs.DEGREES.block,'as');assert.equal(host.target.blocks._blocks.c.inputs.DEGREES.block,'r');
 docs[initiator].model.undo();docs[initiator].linkedMoveContent({isUndoing:true});assert.deepEqual(host.target,old);for(const page of ['s','d'])assert.equal(docs[page].model.getValue(),texts[page]);
 docs[initiator].model.redo();docs[initiator].linkedMoveContent({isRedoing:true});assert.equal(host.target.blocks._blocks.r.parent,'c');
}
// Cross-page existing frames: standalone and child-suffix moves keep frame pages fixed.
for(const top of [false,true]) {
 docs=seed(top);const all=host.target.blocks._blocks;
 const f={id:'f',title:'source frame',blocks:[top?'b':'a'],x:5,y:6,width:400,height:300};
 const g={id:'g',title:'destination frame',blocks:['c'],x:10,y:20,width:500,height:350,color:'12, 34, 56'};
 host.target.frames._frames={f,g};host.target.codeFiles.assign.f='s';host.target.codeFiles.assign.g='d';
 host.sources.s.frames={f};host.sources.d.frames={g};
 for(const page of ['s','d']){const printed=printPage(host.sources[page],{positions:false});docs[page].model=new Model(printed.text);docs[page].adoptMove({source:host.sources[page],page:printed});}
 const old=structuredClone(host.target),oldText=Object.fromEntries(Object.entries(docs).map(([p,d])=>[p,d.model.getValue()]));
 const dst=docs.d.scriptOf('c'),at=docs.d.offsetsOf(dst),src=docs.s.scriptOf(top?'b':'a'),m=src.map.find(e=>e.id==='b');
 p=docs.d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'b'},expected:{blocks:structuredClone(all),comments:{},frames:structuredClone(host.target.frames._frames),scripts:host.target.blocks._scripts.slice(),assign:{...host.target.codeFiles.assign}},
 insertion:{start:at.end,end:at.end,text:'\n'+src.text.slice(m.start,m.end)+';\n'},destinationText:docs.d.model.getValue()});
 assert.notEqual(typeof p,'string',String(p));p.stage();p.publish();
 assert.deepEqual(host.target.frames._frames.f.blocks,top?[]:['a']);assert.deepEqual(host.target.frames._frames.g,g);
 assert.equal(host.target.codeFiles.assign.f,'s');assert.equal(host.target.codeFiles.assign.g,'d');assert.equal(docs.d.scriptOf('c').frameId,'g');
 docs.s.model.undo();docs.s.linkedMoveContent({isUndoing:true});assert.deepEqual(host.target,old);for(const page of ['s','d'])assert.equal(docs[page].model.getValue(),oldText[page]);
 docs.d.model.redo();docs.d.linkedMoveContent({isRedoing:true});assert.equal(host.target.blocks._blocks.c.next,'b');
 host.target.frames._frames.g.locked=true;host.sources.d.frames.g=host.target.frames._frames.g;
 const moved=docs.d.model.getValue();docs.d.model.undo();docs.d.linkedMoveContent({isUndoing:true});assert.equal(docs.d.model.getValue(),moved,'locked destination frame refuses history');
}
// Standalone detach into a proven nonempty frame body keeps ownership and both histories.
for(const initiator of ['s','d']) {
 docs=seed();host.target.blocks._blocks.bs.fields.NUM.value='30';host.target.blocks._blocks.cs.fields.NUM.value='45';
 const g={id:'g',title:'body { title',blocks:['c'],x:10,y:20,width:500,height:350};
 host.target.frames._frames={g};host.target.codeFiles.assign.g='d';host.sources.d.frames={g};
 for(const page of ['s','d']){const printed=printPage(host.sources[page],{positions:false});docs[page].model=new Model(printed.text);docs[page].adoptMove({source:host.sources[page],page:printed});}
 const old=structuredClone(host.target),oldText=Object.fromEntries(Object.entries(docs).map(([page,doc])=>[page,doc.model.getValue()]));
 const dst=docs.d.list.find(s=>s.kind==='frame'),at=docs.d.offsetsOf(dst),body=at.start+dst.text.lastIndexOf('{')+2;
 const src=docs.s.scriptOf('a'),entry=src.map.find(e=>e.id==='b');
 p=docs.d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'b'},expected:{blocks:structuredClone(host.target.blocks._blocks),comments:{},frames:structuredClone(host.target.frames._frames),scripts:host.target.blocks._scripts.slice(),assign:{...host.target.codeFiles.assign}},
 insertion:{start:body,end:body,text:'\n'+src.text.slice(entry.start,entry.end)+';\n'},destinationText:docs.d.model.getValue()});
 assert.notEqual(typeof p,'string',String(p));p.stage();p.publish();assert.equal(host.calls,1);
 assert.deepEqual(host.target.frames._frames.g,{...g,blocks:['b','c']});assert.equal(host.target.codeFiles.assign.b,'d');assert.equal(host.target.codeFiles.assign.g,'d');
 assert.equal(host.target.blocks._blocks.b.parent,null);assert.equal(docs.d.scriptOf('b').frameId,'g');
 docs[initiator].model.undo();docs[initiator].linkedMoveContent({isUndoing:true});
 const restored=structuredClone(host.target);restored.blocks._scripts.sort();old.blocks._scripts.sort();assert.deepEqual(restored,old);
 for(const page of ['s','d'])assert.equal(docs[page].model.getValue(),oldText[page]);
 docs[initiator].model.redo();docs[initiator].linkedMoveContent({isRedoing:true});assert.equal(host.target.codeFiles.assign.b,'d');
}
// Consumed standalone boolean: OLD source r / destination c; NEW source empty /
// destination c. A real strict gate must never ask for nested r on either page.
function standaloneBoolean(lock){
 const docs=seed(),schema=JSON.parse(readFileSync(new URL('../../dsl/core-schema.json',import.meta.url),'utf8'));
 const r={id:'r',opcode:'operator_equals',parent:null,next:null,topLevel:true,shadow:false,x:40,y:40,inputs:{OPERAND1:{name:'OPERAND1',block:'r1',shadow:'r1'},OPERAND2:{name:'OPERAND2',block:'r2',shadow:'r2'}},fields:{}};
 const literal=id=>({id,opcode:'text',parent:'r',next:null,topLevel:false,shadow:true,inputs:{},fields:{TEXT:{name:'TEXT',value:id}}});
 const c={id:'c',opcode:'control_if',parent:null,next:null,topLevel:true,shadow:false,x:40,y:40,inputs:{CONDITION:{name:'CONDITION',block:null,shadow:null},SUBSTACK:{name:'SUBSTACK',block:null,shadow:null}},fields:{}};
 const q={id:'q',opcode:'operator_not',parent:'c',next:null,topLevel:false,shadow:false,inputs:{OPERAND:{name:'OPERAND',block:null,shadow:null}},fields:{}};c.inputs.CONDITION.block='q';
 host.target.blocks={_blocks:{r,r1:literal('r1'),r2:literal('r2'),c,q},_scripts:['r','c']};host.target.codeFiles.assign={r:'s',c:'d'};
 if(lock==='source-root')r.locked=true;
 if(lock==='destination-root')c.locked=true;
 if(lock==='source-descendant')host.target.blocks._blocks.r1.locked=true;
 host.sources.s={blocks:{r,r1:host.target.blocks._blocks.r1,r2:host.target.blocks._blocks.r2},comments:{},frames:{},schema};host.sources.d={blocks:{c,q},comments:{},frames:{},schema};
 for(const page of ['s','d']){const printed=printPage(host.sources[page],{positions:false});docs[page].model=new Model(printed.text);docs[page].adoptMove({source:host.sources[page],page:printed});}
 const dst=docs.d.scriptOf('c'),at=docs.d.offsetsOf(dst),start=dst.text.indexOf('!_'),condition={start,end:start+2};
 assert.ok(start>=0,'boolean replacement text mapped');
 const expected=structuredClone({blocks:host.target.blocks._blocks,comments:{},frames:{},scripts:host.target.blocks._scripts,assign:host.target.codeFiles.assign});
 const prepared=docs.d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'r'},expected,insertion:{start:at.start+condition.start,end:at.start+condition.end,text:'"r1" == "r2"'},destinationText:docs.d.model.getValue()});
 assert.notEqual(typeof prepared,'string',String(prepared));return {docs,prepared};
}
for(const initiator of ['s','d']){
 const {docs,prepared}=standaloneBoolean(),old=structuredClone(host.target),texts={s:docs.s.model.getValue(),d:docs.d.model.getValue()};
 prepared.stage();prepared.publish();assert.equal(host.target.blocks._blocks.r.parent,'c');assert.equal(host.target.codeFiles.assign.r,undefined);assert.equal(host.publications,1);
 assert.deepEqual(host.gates.filter(g=>g.root!==false),[{page:'s',root:'r'},{page:'d',root:'c'},{page:'d',root:'c'}]);
 docs[initiator].model.undo();docs[initiator].linkedMoveContent({isUndoing:true});assert.deepEqual(host.target,old);assert.equal(docs.s.model.getValue(),texts.s);assert.equal(docs.d.model.getValue(),texts.d);
 docs[initiator].model.redo();docs[initiator].linkedMoveContent({isRedoing:true});assert.equal(host.target.blocks._blocks.r.parent,'c');
 // The moved boolean's descendants remain guarded by the new destination closure.
 host.target.blocks._blocks.r1.locked=true;const moved=docs.d.model.getValue();docs[initiator].model.undo();docs[initiator].linkedMoveContent({isUndoing:true});assert.equal(docs.d.model.getValue(),moved);assert.equal(host.target.blocks._blocks.r.parent,'c');
}
for(const fault of ['source-root','destination-root','source-descendant','moved-descendant','source-page','destination-page','stale-map','uncovered-old-id']){
 const {docs,prepared}=standaloneBoolean(fault),texts={s:docs.s.model.getValue(),d:docs.d.model.getValue()};
 if(fault==='source-page')host.allowed.s=false;
 if(fault==='destination-page')host.allowed.d=false;
 if(fault==='stale-map')host.target.codeFiles.assign.r='d';
 if(fault==='moved-descendant')host.afterStage=()=>{host.target.blocks._blocks.r1.locked=true;};
 if(fault==='uncovered-old-id'){
  // An orphan compiled OLD ID must not bypass NEW-root scope coverage.
  host.afterStage=()=>{const record=docs.s.crossMoves.at(-1);record.entries[1].next.compiled.blocks.q=structuredClone(original.blocks._blocks.q);};
 }
 const original=structuredClone(host.target);assert.throws(()=>prepared.stage(),/move-stale-or-locked|move-graph-readback-mismatch|move-changed-during-prepare/);prepared.rollback();assert.deepEqual(host.target,original);assert.equal(host.publications,0);for(const page of ['s','d'])assert.equal(docs[page].model.getValue(),texts[page]);
}
// A hat source keeps its authorized root while its statement suffix enters a C body.
for(const initiator of ['s','d']){
 docs=seed();const all=host.target.blocks._blocks;all.a={id:'a',opcode:'event_whenflagclicked',parent:null,next:'b',topLevel:true,shadow:false,x:40,y:40,inputs:{},fields:{}};delete all.as;
 all.c={id:'c',opcode:'control_repeat',parent:null,next:null,topLevel:true,shadow:false,x:40,y:40,inputs:{TIMES:{name:'TIMES',block:'cs',shadow:'cs'},SUBSTACK:{name:'SUBSTACK',block:null,shadow:null}},fields:{}};
 host.sources.s.blocks={a:all.a,b:all.b,bs:all.bs};host.sources.d.blocks={c:all.c,cs:all.cs};
 const schema=JSON.parse(readFileSync(new URL('../../dsl/core-schema.json',import.meta.url),'utf8'));
 for(const page of ['s','d']){host.sources[page].schema=schema;const printed=printPage(host.sources[page],{positions:false});docs[page].model=new Model(printed.text);docs[page].adoptMove({source:host.sources[page],page:printed});}
 const old=structuredClone(host.target),dst=docs.d.scriptOf('c'),at=docs.d.offsetsOf(dst),src=docs.s.scriptOf('a'),span=src.map.find(e=>e.id==='b'),insert=at.start+dst.text.lastIndexOf('}');
 p=docs.d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'b'},expected:structuredClone({blocks:all,comments:{},frames:{},scripts:['a','c'],assign:{a:'s',c:'d'}}),insertion:{start:insert,end:insert,text:src.text.slice(span.start,span.end)+';\n'},destinationText:docs.d.model.getValue()});
 assert.notEqual(typeof p,'string',String(p));p.stage();p.publish();assert.equal(host.target.blocks._blocks.a.next,null);assert.equal(host.target.blocks._blocks.c.inputs.SUBSTACK.block,'b');assert.equal(host.target.blocks._blocks.b.parent,'c');
 docs[initiator].model.undo();docs[initiator].linkedMoveContent({isUndoing:true});assert.deepEqual(host.target,old);docs[initiator].model.redo();docs[initiator].linkedMoveContent({isRedoing:true});assert.equal(host.target.blocks._blocks.b.parent,'c');
}
// Optional native-mode adapter: existing mock cases stay unchanged; this appended
// branch uses real models and dispatches history only inside synchronous events.
if(globalThis.__nativeCrossMoveMonaco){
 const native=globalThis.__nativeCrossMoveMonaco;
 const snapshot=()=>structuredClone({blocks:host.target.blocks._blocks,comments:host.target.comments,frames:host.target.frames._frames,scripts:host.target.blocks._scripts,assign:host.target.codeFiles.assign});
 const graph=()=>{const result=structuredClone(host.target);result.blocks._scripts.sort();return result;};
 const state=docs=>Object.fromEntries(Object.entries(docs).map(([page,doc])=>[page,{text:doc.model.getValue(),version:doc.model.getAlternativeVersionId(),ranges:doc.list.map(item=>({key:item.key,at:doc.offsetsOf(item),map:structuredClone(item.map)}))}]));
 const synced=docs=>{for(const doc of Object.values(docs))for(const item of doc.list)assert.equal(doc.textOf(item),item.text,'exact tracked segment readback');};
 for(const initiator of ['s','d']){
  const {docs}=standaloneBoolean();const all=host.target.blocks._blocks;
  all.a=block('a',null,null,true);all.as=shadow('as');all.z=block('z',null,null,true);all.zs=shadow('zs');
  all.e={id:'e',opcode:'motion_xposition',parent:'a',next:null,topLevel:false,shadow:false,inputs:{},fields:{}};all.a.inputs.DEGREES.block='e';
  host.target.blocks._scripts.push('a','z');Object.assign(host.target.codeFiles.assign,{a:'s',z:'d'});
  Object.assign(host.sources.s.blocks,{a:all.a,as:all.as,e:all.e});Object.assign(host.sources.d.blocks,{z:all.z,zs:all.zs});
  const note={id:'note',blockId:'a',text:'preserve graph comment',x:2,y:3,width:160,height:80,minimized:false};
  host.target.comments.note=note;host.sources.s.comments.note=note;all.a.comment='note';
  const listeners=[];
  for(const page of ['s','d']){const doc=docs[page],printed=printPage(host.sources[page],{positions:false});doc.monaco=native;doc.model=native.editor.createModel(printed.text,'plaintext');doc.adoptMove({source:host.sources[page],page:printed});listeners.push(doc.model.onDidChangeContent(event=>{if(!doc.writing&&(event.isUndoing||event.isRedoing))assert.equal(doc.linkedMoveContent(event),true);}));}
  const original=graph(),initial=state(docs);
  const history=async(page,method)=>{await docs[page].model[method]();await Promise.resolve();synced(docs);};
  const reporter=()=>{const dst=docs.d.scriptOf('z'),at=docs.d.offsetsOf(dst),start=dst.text.indexOf('15');return docs.d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'e'},expected:snapshot(),insertion:{start:at.start+start,end:at.start+start+2,text:'motion.xposition()'},destinationText:docs.d.model.getValue()});};
  const boolean=()=>{const dst=docs.d.scriptOf('c'),at=docs.d.offsetsOf(dst),start=dst.text.indexOf('!_');return docs.d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'r'},expected:snapshot(),insertion:{start:at.start+start,end:at.start+start+2,text:'"r1" == "r2"'},destinationText:docs.d.model.getValue()});};
  let prepared=reporter();assert.notEqual(typeof prepared,'string',String(prepared));prepared.stage();prepared.publish();
  await history(initiator,'undo');assert.deepEqual(graph(),original);assert.deepEqual(state(docs),initial);
  await history(initiator,'redo');assert.equal(host.target.blocks._blocks.e.parent,'z');
  await history(initiator,'undo');assert.deepEqual(graph(),original);assert.deepEqual(state(docs),initial);
  prepared=boolean();assert.notEqual(typeof prepared,'string',String(prepared));prepared.stage();prepared.publish();
  const consumed=graph(),consumedState=state(docs);assert.equal(host.target.blocks._blocks.r.parent,'c');assert.equal(host.target.codeFiles.assign.r,undefined);assert.equal(docs.s.scriptOf('r'),null);
  for(const page of [initiator,initiator==='s'?'d':'s']){
   await history(page,'undo');assert.deepEqual(graph(),original);assert.deepEqual(state(docs),initial);
   await history(page,'redo');assert.deepEqual(graph(),consumed);assert.deepEqual(state(docs),consumedState);
   for(const failure of ['before','after']){
    host.fail=failure;const publications=host.publications;
    const pending=docs[page].model.undo();assert.ok(Object.values(docs).every(doc=>doc.moving),'all documents stay suspended while originating native inverse is locked');
    await pending;await Promise.resolve();assert.deepEqual(graph(),consumed);assert.deepEqual(state(docs),consumedState);assert.equal(host.publications,publications);assert.ok(Object.values(docs).every(doc=>!doc.moving));
    host.fail=null;await history(page,'undo');assert.deepEqual(graph(),original);assert.deepEqual(state(docs),initial);
    host.fail=failure;const redoPending=docs[page].model.redo();assert.ok(Object.values(docs).every(doc=>doc.moving));await redoPending;await Promise.resolve();assert.deepEqual(graph(),original);assert.deepEqual(state(docs),initial);
    host.fail=null;await history(page,'redo');assert.deepEqual(graph(),consumed);assert.deepEqual(state(docs),consumedState);
   }
  }
  listeners.forEach(listener=>listener.dispose());Object.values(docs).forEach(doc=>doc.model.dispose());
 }
 // Fully consumed source page (no surviving scripts) has independent native
 // undo history too, not a synthetic empty-root gate or a reset model.
 for(const initiator of ['s','d']){
  const {docs}=standaloneBoolean(),listeners=[];
  for(const page of ['s','d']){const doc=docs[page],printed=printPage(host.sources[page],{positions:false});doc.monaco=native;doc.model=native.editor.createModel(printed.text,'plaintext');doc.adoptMove({source:host.sources[page],page:printed});listeners.push(doc.model.onDidChangeContent(event=>{if(!doc.writing&&(event.isUndoing||event.isRedoing))assert.equal(doc.linkedMoveContent(event),true);}));}
  const original=graph(),initial=state(docs),dst=docs.d.scriptOf('c'),at=docs.d.offsetsOf(dst),start=dst.text.indexOf('!_');
  const prepared=docs.d.prepareCrossMove({token:{sourceTargetId:'t',sourcePageId:'s',blockId:'r'},expected:snapshot(),insertion:{start:at.start+start,end:at.start+start+2,text:'"r1" == "r2"'},destinationText:docs.d.model.getValue()});
  assert.notEqual(typeof prepared,'string',String(prepared));prepared.stage();prepared.publish();assert.equal(docs.s.model.getValue(),'');assert.equal(docs.s.list.length,0);
  const consumed=graph(),moved=state(docs);
  for(const page of [initiator,initiator==='s'?'d':'s']){
   await docs[page].model.undo();await Promise.resolve();assert.deepEqual(graph(),original);assert.deepEqual(state(docs),initial);synced(docs);
   await docs[page].model.redo();await Promise.resolve();assert.deepEqual(graph(),consumed);assert.deepEqual(state(docs),moved);synced(docs);
  }
  listeners.forEach(listener=>listener.dispose());Object.values(docs).forEach(doc=>doc.model.dispose());
 }
}
console.warn=warn;delete globalThis.__cross;if(!globalThis.__nativeCrossMoveMonaco)delete globalThis.window;
console.log('crossPageMoveDoc: strict stage root scopes, standalone boolean and hat-body identity, either-model history, locks, union coverage, stale ownership and rollback passed');
