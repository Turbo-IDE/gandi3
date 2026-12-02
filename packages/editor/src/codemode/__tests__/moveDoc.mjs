// node src/codemode/__tests__/moveDoc.mjs
// Actual PageDoc move members + real DSL planner/printer/compiler, memory Monaco/landing boundary.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import ts from 'typescript';
import {fileURLToPath} from 'node:url';
const url = new URL('../pageDoc.ts', import.meta.url);
const source = ts.createSourceFile('pageDoc.ts', readFileSync(url, 'utf8'), ts.ScriptTarget.Latest, true);
const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'PageDoc');
const methods = new Set(['moveSide', 'adoptMove', 'moveFits', 'landMove', 'prepareMove', 'linkedMoveContent',
    'refresh', 'expressionMove', 'crossProjection', 'projectMoveFrames', 'moveFrameMembership', 'moveFrameGap', 'rangeAt', 'offsetsOf', 'rangeOf', 'textOf', 'segmentAt', 'scriptOf', 'write', 'onContent']);
const helpers = ['keyOf', 'canonOf', 'clone', 'moveTokens', 'draftsOf', 'freeNotes', 'framesSignature', 'SEGMENT_DECORATION', 'MAX_EXTERNAL'];
const declarations = helpers.map(name => source.statements.find(n => ts.isVariableStatement(n) &&
    n.declarationList.declarations.some(d => d.name.getText(source) === name)).getText(source)).join('\n');
const authoritySource = ts.createSourceFile('collaboration.ts', readFileSync(new URL('../collaboration.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const authority = ['scriptScope', 'canApplyCode'].map(name => authoritySource.statements.find(n => ts.isVariableStatement(n) &&
    n.declarationList.declarations.some(d => d.name.getText(authoritySource) === name)).getText(authoritySource)).join('\n');
const contents = `import {dslTokens} from '../../dsl/parser';
import {printPage, printSegmentOf, segmentBlocks, pageScripts, hashSegment, hashText} from '../../dsl/segments';
import {checkSegment} from '../../dsl/selfcheck';
import {planExpressionMove, planStatementMove} from '../moveTransaction';
import {compileSegment} from '../../dsl/segments';
const host = globalThis.__moveDoc;
const targetById = () => ({id:'sprite',blocks:{_blocks:host.source.blocks},frames:{_frames:host.source.frames},
    codeFiles:{files:[{id:'page',order:0}]}});
const getCollabState = () => ({joining:!host.allowed,fatal:false,room:false});
const pageExists = (_target,pageId) => pageId==='page';
const pageOfFrame = () => 'page';
${authority}
const sourceOf = () => host.source;
const isRestoringCodeMoveSource = (targetId,pageId) => !!host.restoring && targetId==='sprite' && pageId==='page';
const declarationSignature = () => '';
const viewPrintOptions = () => ({positions:false});
const diffEdits = (a,b) => a===b ? [] : [{offset:0,remove:a.length,insert:b}];
const landSegments = (_target,_page,jobs,options) => {
    assertUnion(jobs); host.calls.push({jobs, silent:options.silent});
    if (host.failure) return {segments:[{ok:false,error:'injected landing failure'}]};
    const before = host.source;
    const blocks = {...before.blocks};
    for (const root of jobs[0].topIds) for (const id of Object.keys(segmentBlocks(blocks,root).blocks)) delete blocks[id];
    Object.assign(blocks,jobs[0].compiled.blocks);
    host.source = {...before,blocks,frames:{...before.frames,...jobs[0].frameMembership?.after}};
    host.afterStage?.();
    const error = options.verify();
    if(error) {host.source=before;return {segments:[{ok:false,error}]};}
    host.publications.push({text:host.doc.model.getValue(),synced:host.doc.list.every(s=>host.doc.textOf(s)===s.text)});
    return {segments:[{ok:true}],stopped:0};
};
const assertUnion = jobs => {if(jobs.length!==1 || !jobs[0].topIds) throw Error('not one union');};
${declarations}
export class PageDoc {
${cls.members.filter(n => ts.isPropertyDeclaration(n) || methods.has(n.name?.getText(source))).map(n => n.getText(source)).join('\n')}
}
export {printPage};`;
const result = await build({stdin:{contents,resolveDir:fileURLToPath(new URL('.',import.meta.url)),loader:'ts'},
    bundle:true,format:'esm',platform:'node',write:false,logLevel:'silent',plugins:[{name:'host',setup(b){
        b.onResolve({filter:/^(?:@\/vm\/engine|\.\/collaboration|\.\/source)$/},args=>({path:args.path,namespace:'mock'}));
        b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const targetById=()=>null; export const canApplyCode=()=>true; export const declarationSignature=()=>"";'}));
    }}]});
globalThis.__moveDoc={allowed:true,calls:[],publications:[]};
const host=globalThis.__moveDoc;
const schema=JSON.parse(readFileSync(new URL('../../dsl/core-schema.json',import.meta.url),'utf8'));
const oldWarn=console.warn; console.warn=()=>{};
globalThis.window ??= {clearTimeout(){},setTimeout(){return 1;}};
const {PageDoc,printPage}=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
class Range {constructor(startLineNumber,startColumn,endLineNumber,endColumn){Object.assign(this,{startLineNumber,startColumn,endLineNumber,endColumn});}
    static containsPosition(r,p){return p.lineNumber>=r.startLineNumber&&p.lineNumber<=r.endLineNumber;}}
class Model {
    constructor(text){this.text=text;this.history=[text];this.index=0;this.decorations=new Map();this.count=0;}
    getValue(){return this.text;} getAlternativeVersionId(){return this.index+1;} getVersionId(){return this.index+1;}
    getPositionAt(offset){const lines=this.text.slice(0,offset).split('\n');return {lineNumber:lines.length,column:lines.at(-1).length+1};}
    getOffsetAt(p){return this.text.split('\n').slice(0,p.lineNumber-1).reduce((s,l)=>s+l.length+1,0)+p.column-1;}
    getDecorationRange(id){return this.decorations.get(id);}
    getValueInRange(r){return this.text.slice(this.getOffsetAt({lineNumber:r.startLineNumber,column:r.startColumn}),this.getOffsetAt({lineNumber:r.endLineNumber,column:r.endColumn}));}
    deltaDecorations(old,entries){old.forEach(id=>this.decorations.delete(id));return entries.map(e=>{const id=String(++this.count);this.decorations.set(id,e.range);return id;});}
    pushStackElement(){}
    pushEditOperations(_s,edits){const parts=edits.map(e=>({start:this.getOffsetAt({lineNumber:e.range.startLineNumber,column:e.range.startColumn}),end:this.getOffsetAt({lineNumber:e.range.endLineNumber,column:e.range.endColumn}),text:e.text})).sort((a,b)=>b.start-a.start);
        for(const e of parts)this.text=this.text.slice(0,e.start)+e.text+this.text.slice(e.end);
        this.history=this.history.slice(0,this.index+1);this.history.push(this.text);this.index++;}
    undo(){this.text=this.history[--this.index];} redo(){this.text=this.history[++this.index];}
}
const block=(id,parent,next,topLevel)=>({id,opcode:'motion_turnright',parent,next,topLevel,shadow:false,inputs:{DEGREES:{name:'DEGREES',block:id+'s',shadow:id+'s'}},fields:{},...(topLevel?{x:40,y:40}:{})});
const shadow=id=>({id,opcode:'math_number',parent:id.slice(0,-1),next:null,topLevel:false,shadow:true,inputs:{},fields:{NUM:{name:'NUM',value:'15'}}});
const seed=(custom)=>{
    host.source=custom ?? {blocks:{a:block('a',null,'b',true),b:block('b','a',null,false),c:block('c',null,null,true),as:shadow('as'),bs:shadow('bs'),cs:shadow('cs')},comments:{},frames:{}};
    host.failure=false;host.allowed=true;host.calls=[];host.publications=[];host.afterStage=null;
    const page=printPage(host.source,{positions:false});
    const doc=new PageDoc();host.doc=doc;doc.targetId='sprite';doc.pageId='page';doc.model=new Model(page.text);doc.monaco={Range};doc.draftsLoaded=true;
    Object.assign(doc,{declarationsFor:()=>'',declarationsCurrent:()=>true,remember(){},cacheRegions(){},renderMarks(){},notifyState(){},queueDrafts(){},stateOf:()=> 'synced',touch(){throw Error('ordinary flush scheduled');}});
    Object.defineProperty(doc,'hasLocal',{get:()=>false});
    doc.adoptMove({source:host.source,page});
    return doc;
};
const prepare=doc=>{
    const segment=doc.scriptOf('c');const at=doc.offsetsOf(segment);
    const nextText=segment.text+'\n'+doc.scriptOf('a').text.split('\n').at(-1);
    const insertion={start:at.end,end:at.end,text:'\n'+nextText.split('\n').at(-1)+'\n'};
    const prepared=doc.prepareMove({token:{sourceTargetId:'sprite',sourcePageId:'page',blockId:'b'},expected:{...structuredClone(host.source),scripts:['a','c'],assign:{a:'page',c:'page'}},insertion,destinationText:doc.model.getValue()});
    assert.notEqual(typeof prepared,'string',String(prepared));return prepared;
};
let doc=seed(),before=doc.model.getValue(),original=structuredClone(host.source);
host.restoring=true;
const retainedText=doc.model.getValue(),retainedMap=structuredClone(doc.list.map(s=>s.map)),retainedRefreshes=doc.stats.refreshes;
host.source.blocks.a.next=null;host.source.blocks.b.parent=null;host.source.blocks.b.topLevel=true;
assert.equal(doc.refresh().path,'none');assert.equal(doc.model.getValue(),retainedText);assert.deepEqual(doc.list.map(s=>s.map),retainedMap);assert.equal(doc.stats.refreshes,retainedRefreshes);
host.source=structuredClone(original);host.restoring=false;
let prepared=prepare(doc);host.failure=true;
assert.throws(()=>prepared.stage(),/injected landing failure/);prepared.rollback();
assert.equal(doc.model.getValue(),before);assert.deepEqual(host.source,original);assert.equal(host.publications.length,0);
host.failure=false;doc.model.redo();doc.onContent({isRedoing:true,isUndoing:false});
assert.equal(doc.model.getValue(),before);assert.deepEqual(host.source,original,'aborted move redo must not schedule copy flush');
doc=seed();prepared=prepare(doc);prepared.stage();prepared.publish();
assert.equal(host.calls.length,1);assert.equal(host.calls[0].jobs.length,1);assert.equal(host.calls[0].jobs[0].topIds.length,2);
assert.equal(host.source.blocks.a.next,null);assert.equal(host.source.blocks.c.next,'b');assert.equal(host.source.blocks.b.parent,'c');
assert.ok(host.publications.every(p=>p.synced),'metadata is synced before publication');
const moved=doc.model.getValue();host.failure=true;doc.model.undo();assert.equal(doc.linkedMoveContent({isUndoing:true}),true);
assert.equal(doc.model.getValue(),moved);assert.equal(host.source.blocks.c.next,'b');
host.failure=false;doc.model.undo();doc.onContent({isUndoing:true,isRedoing:false});
assert.equal(doc.model.getValue(),before);assert.equal(host.source.blocks.a.next,'b');
host.failure=true;doc.model.redo();doc.onContent({isUndoing:false,isRedoing:true});assert.equal(doc.model.getValue(),before);assert.equal(host.source.blocks.a.next,'b');
host.failure=false;doc.model.redo();doc.onContent({isUndoing:false,isRedoing:true});assert.equal(doc.model.getValue(),moved);
assert.ok(host.calls.slice(2).every(call=>call.silent),'linked undo does not create independent tickets');
const requestAt=(doc,id,start,text)=>doc.prepareMove({token:{sourceTargetId:'sprite',sourcePageId:'page',blockId:id},
    expected:{...structuredClone(host.source),scripts:Object.values(host.source.blocks).filter(b=>b.topLevel).map(b=>b.id),assign:{a:'page',c:'page'}},
    insertion:{start,end:start,text},destinationText:doc.model.getValue()});
const reorderSeed=()=>{
    const blocks={a:block('a',null,'b',true),b:block('b','a','c',false),c:block('c','b',null,false),as:shadow('as'),bs:shadow('bs'),cs:shadow('cs')};
    blocks.bs.fields.NUM.value='30';blocks.cs.fields.NUM.value='45';
    return seed({blocks,comments:{},frames:{}});
};
doc=reorderSeed();before=doc.model.getValue();original=structuredClone(host.source);
let segment=doc.scriptOf('a'),at=doc.offsetsOf(segment),entry=segment.map.find(e=>e.id==='b'),movedEntry=segment.map.find(e=>e.id==='c');
let moveText=segment.text.slice(movedEntry.start,movedEntry.end)+';\n';
prepared=requestAt(doc,'c',at.start+entry.start,moveText);assert.notEqual(typeof prepared,'string',String(prepared));
prepared.stage();prepared.publish();
assert.deepEqual(host.calls[0].jobs[0].topIds,['a'],'same-root union must not duplicate old root');
assert.deepEqual(host.calls[0].jobs[0].compiled.roots,['a']);
assert.equal(host.source.blocks.a.next,'c');assert.equal(host.source.blocks.c.next,'b');assert.equal(host.source.blocks.b.next,null);
assert.deepEqual(Object.keys(host.source.blocks).sort(),Object.keys(original.blocks).sort(),'all statement and shadow identities survive');
doc.model.undo();doc.onContent({isUndoing:true,isRedoing:false});assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);
doc.model.redo();doc.onContent({isUndoing:false,isRedoing:true});assert.equal(host.source.blocks.a.next,'c');
doc=reorderSeed();segment=doc.scriptOf('a');at=doc.offsetsOf(segment);entry=segment.map.find(e=>e.id==='b');movedEntry=segment.map.find(e=>e.id==='c');
assert.equal(typeof requestAt(doc,'b',at.start+movedEntry.end+1,'\n'+segment.text.slice(entry.start)+'\n'),'string','own suffix must refuse');
assert.equal(host.calls.length,0);
// Reordering a two-statement suffix removes BOTH original spans before proof.
doc=reorderSeed();host.source.blocks.a.next='d';host.source.blocks.b.parent='d';
host.source.blocks.d=block('d','a','b',false);host.source.blocks.ds=shadow('ds');host.source.blocks.ds.fields.NUM.value='60';
const suffixPage=printPage(host.source,{positions:false});doc.model=new Model(suffixPage.text);
doc.adoptMove({source:host.source,page:suffixPage});
segment=doc.scriptOf('a');at=doc.offsetsOf(segment);entry=segment.map.find(e=>e.id==='b');
const beforeD=segment.map.find(e=>e.id==='d').start;
prepared=requestAt(doc,'b',at.start+beforeD,segment.text.slice(entry.start)+'\n');
assert.notEqual(typeof prepared,'string',String(prepared));prepared.stage();prepared.publish();
assert.equal(host.source.blocks.a.next,'b');assert.equal(host.source.blocks.b.next,'c');assert.equal(host.source.blocks.c.next,'d');assert.equal(host.source.blocks.d.next,null);
// An actual blank page gap may detach a suffix as a new root, provided full-page token proof agrees.
doc=seed();before=doc.model.getValue();original=structuredClone(host.source);
segment=doc.scriptOf('a');entry=segment.map.find(e=>e.id==='b');
const untouched=host.source.blocks.c;
const gap=doc.offsetsOf(doc.scriptOf('c')).start-1;
assert.equal(doc.segmentAt(doc.model.getPositionAt(gap)),null);
prepared=requestAt(doc,'b',gap,'\n'+segment.text.slice(entry.start)+'\n');assert.notEqual(typeof prepared,'string',String(prepared));
prepared.stage();prepared.publish();assert.deepEqual(host.calls[0].jobs[0].topIds,['a']);
assert.deepEqual(host.calls[0].jobs[0].compiled.roots,['a','b']);assert.equal(host.source.blocks.a.next,null);assert.equal(host.source.blocks.b.parent,null);
assert.equal(host.source.blocks.b.topLevel,true);assert.equal(host.source.blocks.c,untouched);
doc.model.undo();doc.onContent({isUndoing:true,isRedoing:false});assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);
// Empty top-level control body is a stack socket, not a statement replacement.
const emptyBlocks={a:block('a',null,'b',true),b:block('b','a',null,false),as:shadow('as'),bs:shadow('bs'),
    c:{id:'c',opcode:'control_forever',parent:null,next:null,topLevel:true,shadow:false,inputs:{SUBSTACK:{name:'SUBSTACK',block:null,shadow:null}},fields:{},x:40,y:40}};
doc=seed({blocks:emptyBlocks,comments:{},frames:{}});original=structuredClone(host.source);
segment=doc.scriptOf('c');at=doc.offsetsOf(segment);
const bodyAt=at.start+segment.text.indexOf('{')+1;
prepared=requestAt(doc,'b',bodyAt,'\n'+doc.scriptOf('a').text.split('\n').at(-1)+'\n');
assert.notEqual(typeof prepared,'string',String(prepared));prepared.stage();prepared.publish();
assert.equal(host.source.blocks.c.inputs.SUBSTACK.block,'b');assert.equal(host.source.blocks.b.parent,'c');
doc.model.undo();doc.onContent({isUndoing:true,isRedoing:false});assert.deepEqual(host.source,original);
// Noncanonical model and value/replacement drops remain unsupported without writes.
doc=reorderSeed();segment=doc.scriptOf('a');at=doc.offsetsOf(segment);
doc.model.text+=' ';
assert.equal(requestAt(doc,'c',at.start,'motion.turnRight(45);\n'),'move-noncanonical-document-unsupported');
assert.equal(host.calls.length,0);
// Reporter replacement uses the compiler's exact active-shadow span, retaining hidden fallback IDs.
for(const sameRoot of [false,true]) for(const opcode of ['motion_xposition','sensing_mousedown']) {
    const blocks={a:block('a',null,sameRoot?'c':null,true),c:block('c',sameRoot?'a':null,null,!sameRoot),as:shadow('as'),cs:shadow('cs'),
        r:{id:'r',opcode,parent:'a',next:null,topLevel:false,shadow:false,inputs:{},fields:{}}};
    blocks.a.inputs.DEGREES.block='r';
    doc=seed({blocks,comments:{},frames:{f:{id:'f',title:'expressions',blocks:sameRoot?['a']:['a','c'],x:0,y:0,width:400,height:300}},schema}); before=doc.model.getValue(); original=structuredClone(host.source);
    segment=doc.scriptOf(sameRoot?'a':'c');at=doc.offsetsOf(segment);
    const offset=segment.text.lastIndexOf('15');
    prepared=doc.prepareMove({token:{sourceTargetId:'sprite',sourcePageId:'page',blockId:'r'},
        expected:{...structuredClone(host.source),scripts:sameRoot?['a']:['a','c'],assign:{a:'page',...(!sameRoot?{c:'page'}:{})}},
        insertion:{start:at.start+offset,end:at.start+offset+2,text:opcode==='motion_xposition'?'motion.xposition()':'sensing.mousedown()'},destinationText:before});
    assert.notEqual(typeof prepared,'string',String(prepared));prepared.stage();prepared.publish();
    assert.equal(host.source.blocks.a.inputs.DEGREES.block,'as');assert.equal(host.source.blocks.c.inputs.DEGREES.block,'r');
    assert.equal(host.source.blocks.c.inputs.DEGREES.shadow,'cs');assert.equal(host.source.blocks.r.parent,'c');
    doc.model.undo();doc.onContent({isUndoing:true});assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);
    doc.model.redo();doc.onContent({isRedoing:true});assert.equal(host.source.blocks.r.parent,'c');
}
// Standalone boolean roots become nested: authorize OLD scopes before and NEW
// scopes after staging, including the moved block, and preserve native history.
const standaloneBoolean = () => seed({blocks:{
    r:{id:'r',opcode:'sensing_mousedown',parent:null,next:null,topLevel:true,shadow:false,inputs:{},fields:{},x:20,y:20},
    c:{id:'c',opcode:'control_if',parent:null,next:null,topLevel:true,shadow:false,
        inputs:{CONDITION:{name:'CONDITION',block:null,shadow:null},SUBSTACK:{name:'SUBSTACK',block:null,shadow:null}},fields:{},x:40,y:40}
},comments:{},frames:{},schema});
const prepareBoolean = doc => {
    const destination=doc.scriptOf('c'), span=doc.offsetsOf(destination);
    const offset=destination.text.indexOf('_');
    assert.ok(offset>=0,destination.text);
    const result=doc.prepareMove({token:{sourceTargetId:'sprite',sourcePageId:'page',blockId:'r'},
        expected:{...structuredClone(host.source),scripts:['r','c'],assign:{r:'page',c:'page'}},
        insertion:{start:span.start+offset,end:span.start+offset+1,text:'sensing.mousedown()'},destinationText:doc.model.getValue()});
    assert.notEqual(typeof result,'string',String(result));return result;
};
doc=standaloneBoolean();before=doc.model.getValue();original=structuredClone(host.source);
prepared=prepareBoolean(doc);prepared.stage();prepared.publish();
assert.deepEqual(host.calls[0].jobs[0].topIds,['r','c']);
assert.deepEqual(host.calls[0].jobs[0].compiled.roots,['c']);
assert.equal(host.source.blocks.r.parent,'c');assert.equal(host.source.blocks.r.topLevel,false);
assert.equal(host.source.blocks.c.inputs.CONDITION.block,'r');
const booleanMoved=doc.model.getValue();
doc.model.undo();doc.onContent({isUndoing:true});assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);
doc.model.redo();doc.onContent({isRedoing:true});assert.equal(host.source.blocks.r.parent,'c');assert.equal(doc.model.getValue(),booleanMoved);
for (const failure of ['old-lock','new-lock','moved-lock','missing-root','missing-descendant','authority']) {
    doc=standaloneBoolean();before=doc.model.getValue();prepared=prepareBoolean(doc);
    if(failure==='old-lock') host.source.blocks.r.locked=true;
    original=structuredClone(host.source);
    host.afterStage=()=>{
        if(failure==='new-lock') host.source.blocks.c.locked=true;
        if(failure==='moved-lock') host.source.blocks.r.locked=true;
        if(failure==='missing-root') delete host.source.blocks.c;
        if(failure==='missing-descendant') delete host.source.blocks.r;
        if(failure==='authority') host.allowed=false;
    };
    assert.throws(()=>prepared.stage(),/move-(?:stale-or-locked|locked|graph-readback-mismatch)/);prepared.rollback();
    assert.deepEqual(host.source,original,failure+' restores graph');assert.equal(doc.model.getValue(),before,failure+' restores model');
    assert.equal(host.publications.length,0,failure+' publishes nothing');
}
// Existing frame transfer retains complete metadata and attached comments through history.
for (const standalone of [false,true]) {
    doc=seed(); const custom=structuredClone(host.source);
    if(standalone){custom.blocks.a.next=null;custom.blocks.b.parent=null;custom.blocks.b.topLevel=true;custom.blocks.b.x=40;custom.blocks.b.y=40;}
    custom.frames={f:{id:'f',title:'source',blocks:[standalone?'b':'a'],x:5,y:6,width:400,height:300,color:'12, 34, 56',collapsed:false},
        g:{id:'g',title:'destination',blocks:['c'],x:20,y:30,width:450,height:320}};
    custom.comments={note:{id:'note',text:'attached note',blockId:'b',x:1,y:2,width:100,height:80,minimized:false}};
    doc=seed(custom);before=doc.model.getValue();original=structuredClone(host.source);
    assert.equal(doc.scriptOf('c').frameId,'g');
    const src=doc.scriptOf(standalone?'b':'a'), dst=doc.scriptOf('c'), span=doc.offsetsOf(dst), moved=src.map.find(e=>e.id==='b');
    const text=src.text.slice(moved.start,moved.end)+';';
    prepared=requestAt(doc,'b',span.end,'\n'+text+'\n');assert.notEqual(typeof prepared,'string',String(prepared));
    prepared.stage();prepared.publish();
    assert.deepEqual(host.source.frames.f.blocks,standalone?[]:['a']);assert.deepEqual(host.source.frames.g,original.frames.g);
    assert.deepEqual(host.source.comments,original.comments);assert.equal(host.source.blocks.c.next,'b');
    assert.deepEqual(host.calls[0].jobs[0].frameMembership.before,original.frames);
    for(const frameId of ['f','g']) {
        const locked=structuredClone(original);locked.frames[frameId].locked=true;
        assert.throws(()=>doc.moveFrameMembership({source:locked,roots:standalone?['b','c']:['a','c']},
            {source:host.source,roots:['a','c']}),/move-frame-locked/);
    }
    doc.model.undo();doc.onContent({isUndoing:true});assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);
    doc.model.redo();doc.onContent({isRedoing:true});assert.equal(host.source.blocks.c.next,'b');
}
// Strict whitespace in an existing nonempty frame body detaches as an independent root.
{
    doc=seed();const framed=structuredClone(host.source);
    framed.blocks.bs.fields.NUM.value='30';framed.blocks.cs.fields.NUM.value='45';framed.blocks.c.y=100;
    framed.frames={f:{id:'f',title:'landing',blocks:['c'],x:5,y:6,width:300,height:200,color:'45, 140, 255'}};
    doc=seed(framed);before=doc.model.getValue();original=structuredClone(host.source);
    const frameSegment=doc.list.find(s=>s.kind==='frame'),frameAt=doc.offsetsOf(frameSegment);
    const frameBody=frameAt.start+frameSegment.text.indexOf('{')+2;
    assert.ok(doc.moveFrameGap(frameBody,frameBody));
    segment=doc.scriptOf('a');entry=segment.map.find(e=>e.id==='b');
    prepared=requestAt(doc,'b',frameBody,'\n'+segment.text.slice(entry.start,entry.end)+';\n');
    assert.notEqual(typeof prepared,'string',String(prepared));prepared.stage();prepared.publish();
    assert.equal(host.calls.length,1);assert.deepEqual(host.calls[0].jobs[0].topIds,['a']);
    assert.equal(doc.model.index,1,'one native edit');assert.equal(host.source.blocks.a.next,null);
    assert.equal(host.source.blocks.b.parent,null);assert.equal(host.source.blocks.b.topLevel,true);
    assert.deepEqual(host.source.frames.f,{...original.frames.f,blocks:['b','c']});
    assert.deepEqual(Object.keys(host.source.blocks).sort(),Object.keys(original.blocks).sort());
    assert.equal(doc.scriptOf('b').frameId,'f');
    doc.model.undo();doc.onContent({isUndoing:true});assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);
    doc.model.redo();doc.onContent({isRedoing:true});assert.equal(doc.scriptOf('b').frameId,'f');
}
// Brace/header offsets are not independent body gaps; incomplete root text still refuses.
doc=seed();const framed=structuredClone(host.source);framed.frames={f:{id:'f',title:'landing',blocks:['c'],x:5,y:6,width:300,height:200}};
doc=seed(framed);const frameSegment=doc.list.find(s=>s.kind==='frame'),frameAt=doc.offsetsOf(frameSegment);
for(const point of [frameAt.start,frameAt.start+frameSegment.text.indexOf('{'),frameAt.end-1]) assert.equal(doc.moveFrameGap(point,point),null);
assert.equal(typeof requestAt(doc,'a',frameAt.start+frameSegment.text.indexOf('{')+2,'motion.turnRight(15);\n'),'string','incomplete top-level text must refuse');
// Equal-height roots would move the whole frame before a: full-page proof must refuse.
before=doc.model.getValue();original=structuredClone(host.source);segment=doc.scriptOf('a');entry=segment.map.find(e=>e.id==='b');
prepared=requestAt(doc,'b',frameAt.start+frameSegment.text.indexOf('{')+2,'\n'+segment.text.slice(entry.start,entry.end)+';\n');
assert.equal(prepared,'move-destination-boundary-ambiguous-or-invalid');
assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);assert.equal(host.calls.length,0);
// Actual hat scripts relocate through one coordinate-only union and native linked history.
for (const reverse of [false,true]) for (const sameY of [false,true]) {
    const hat=(id,x,y)=>({id,opcode:'event_whenflagclicked',parent:null,next:null,topLevel:true,shadow:false,inputs:{},fields:{},x,y});
    const blocks={a:hat('a',0,0),c:hat('c',100,sameY?0:100),d:hat('d',200,sameY?0:200)};
    const custom={blocks,comments:{note:{id:'note',blockId:reverse?'a':'d',text:'hat identity',x:1,y:2,width:90,height:60,minimized:false}},frames:{},schema};
    doc=seed(custom);before=doc.model.getValue();original=structuredClone(host.source);
    const id=reverse?'a':'d',left=doc.scriptOf(reverse?'c':'a'),right=doc.scriptOf(reverse?'d':'c');
    const point=doc.offsetsOf(left).end+1;
    assert.ok(point<doc.offsetsOf(right).start);
    const text=doc.scriptOf(id).text;
    prepared=requestAt(doc,id,point,'\n'+text+'\n');assert.notEqual(typeof prepared,'string',String(prepared));
    prepared.stage();prepared.publish();
    assert.equal(host.calls.length,1);assert.equal(doc.model.index,1);assert.deepEqual(host.calls[0].jobs[0].topIds,[id]);
    assert.deepEqual(host.source.comments,original.comments);assert.deepEqual(host.source.frames,original.frames);
    for(const other of Object.keys(blocks).filter(root=>root!==id)) assert.deepEqual(host.source.blocks[other],original.blocks[other]);
    assert.deepEqual(doc.list.filter(s=>s.kind==='script').map(s=>s.topId),reverse?['c','a','d']:['a','d','c']);
    const next=structuredClone(host.source),nextText=doc.model.getValue();
    doc.model.undo();doc.onContent({isUndoing:true});assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);
    doc.model.redo();doc.onContent({isRedoing:true});assert.deepEqual(host.source,next);assert.equal(doc.model.getValue(),nextText);
}
// A proven frame body gap relocates an existing hat and membership atomically.
{
    const hat=(id,y)=>({id,opcode:'event_whenflagclicked',parent:null,next:null,topLevel:true,shadow:false,inputs:{},fields:{},x:40,y});
    const custom={blocks:{a:hat('a',0),c:hat('c',100),d:hat('d',200)},comments:{},
        frames:{f:{id:'f',title:'landing',blocks:['c','d'],x:5,y:6,width:300,height:400,color:'12, 34, 56',collapsed:false}},schema};
    doc=seed(custom);before=doc.model.getValue();original=structuredClone(host.source);
    const point=doc.offsetsOf(doc.scriptOf('c')).end+1;
    assert.ok(doc.moveFrameGap(point,point));
    prepared=requestAt(doc,'a',point,'\n'+doc.scriptOf('a').text+'\n');assert.notEqual(typeof prepared,'string',String(prepared));
    prepared.stage();prepared.publish();assert.equal(host.calls.length,1);assert.equal(doc.model.index,1);
    assert.deepEqual(host.source.frames.f,{...original.frames.f,blocks:['c','a','d']});
    assert.deepEqual(host.source.blocks.c,original.blocks.c);assert.deepEqual(host.source.blocks.d,original.blocks.d);
    assert.equal(doc.scriptOf('a').frameId,'f');
    doc.model.undo();doc.onContent({isUndoing:true});assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);
    doc.model.redo();doc.onContent({isRedoing:true});assert.equal(doc.scriptOf('a').frameId,'f');
}
// Equal-rank gap cannot be encoded without drifting unrelated roots; refuse unchanged.
{
    const hat=id=>({id,opcode:'event_whenflagclicked',parent:null,next:null,topLevel:true,shadow:false,inputs:{},fields:{},x:0,y:0});
    doc=seed({blocks:{a:hat('a'),c:hat('c'),d:hat('d')},comments:{},frames:{},schema});
    before=doc.model.getValue();original=structuredClone(host.source);
    const point=doc.offsetsOf(doc.scriptOf('a')).end+1;
    assert.equal(typeof requestAt(doc,'d',point,'\n'+doc.scriptOf('d').text+'\n'),'string');
    assert.equal(host.calls.length,0);assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);
    for(const edge of [doc.offsetsOf(doc.scriptOf('a')).end,doc.offsetsOf(doc.scriptOf('c')).start])
        assert.equal(typeof requestAt(doc,'d',edge,'\n'+doc.scriptOf('d').text+'\n'),'string','gap endpoints refuse');
}
// A discarded reporter redo branch shares its BEFORE alternative version with a
// subsequent consumed-root move. Match the current branch, not the oldest record.
if (globalThis.__nativeMoveMonaco) {
    const monaco=globalThis.__nativeMoveMonaco;
    const blocks={a:block('a',null,null,true),c:block('c',null,null,true),as:shadow('as'),cs:shadow('cs'),
        reporter:{id:'reporter',opcode:'motion_xposition',parent:'a',next:null,topLevel:false,shadow:false,inputs:{},fields:{}},
        bool:{id:'bool',opcode:'sensing_mousedown',parent:null,next:null,topLevel:true,shadow:false,inputs:{},fields:{},x:20,y:100},
        condition:{id:'condition',opcode:'control_if',parent:null,next:null,topLevel:true,shadow:false,
            inputs:{CONDITION:{name:'CONDITION',block:null,shadow:null},SUBSTACK:{name:'SUBSTACK',block:null,shadow:null}},fields:{},x:40,y:150}};
    blocks.a.inputs.DEGREES.block='reporter';
    const comments={note:{id:'note',text:'untouched identity',blockId:'a',x:1,y:2,width:100,height:80,minimized:false}};
    doc=seed({blocks,comments,frames:{},schema});
    doc.monaco=monaco;doc.model=monaco.editor.createModel(doc.model.getValue(),'plaintext');
    doc.adoptMove({source:host.source,page:printPage(host.source,{positions:false})});
    const listener=doc.model.onDidChangeContent(e=>doc.onContent(e));
    before=doc.model.getValue();original=structuredClone(host.source);
    const synced=()=>assert.ok(doc.list.every(s=>doc.textOf(s)===s.text),'real tracked segment ranges are canonical');
    const request=(id,dst,needle,text)=>{
        const target=doc.scriptOf(dst),at=doc.offsetsOf(target),offset=target.text.indexOf(needle);
        assert.ok(offset>=0,target.text);
        const roots=Object.values(host.source.blocks).filter(b=>b.topLevel&&!b.parent).map(b=>b.id);
        const result=doc.prepareMove({token:{sourceTargetId:'sprite',sourcePageId:'page',blockId:id},
            expected:{...structuredClone(host.source),scripts:roots,assign:Object.fromEntries(roots.map(r=>[r,'page']))},
            insertion:{start:at.start+offset,end:at.start+offset+needle.length,text},destinationText:doc.model.getValue()});
        assert.notEqual(typeof result,'string',String(result));return result;
    };
    prepared=request('reporter','c','15','motion.xposition()');prepared.stage();prepared.publish();synced();
    const reporterRecord=doc.linkedMoves.at(-1);
    const reporterMoved=structuredClone(host.source),reporterText=doc.model.getValue();
    doc.model.undo();assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);synced();
    doc.model.redo();assert.deepEqual(host.source,reporterMoved);assert.equal(doc.model.getValue(),reporterText);synced();
    doc.model.undo();assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);synced();
    prepared=request('bool','condition','_','sensing.mousedown()');prepared.stage();prepared.publish();synced();
    assert.equal(doc.linkedMoves.at(-1).before,reporterRecord.before,'branched native moves reuse the BEFORE alternative version');
    assert.notEqual(doc.linkedMoves.at(-1).after,reporterRecord.after,'native versions are not mock history indexes');
    const consumed=structuredClone(host.source),consumedText=doc.model.getValue();
    assert.equal(doc.list.filter(s=>s.kind==='script').length,3);assert.equal(host.source.blocks.bool.parent,'condition');
    host.failure=true;doc.model.undo();await Promise.resolve();
    assert.deepEqual(host.source,consumed,'failed native land preserves moved VM');
    assert.equal(doc.model.getValue(),consumedText,'failed native land reverses native text after history unlocks');synced();
    host.failure=false;
    doc.model.undo();assert.deepEqual(host.source,original,'native consumed undo restores original graph');assert.equal(doc.model.getValue(),before);synced();
    host.failure=true;doc.model.redo();await Promise.resolve();
    assert.deepEqual(host.source,original,'failed native redo preserves original VM');
    assert.equal(doc.model.getValue(),before,'failed native redo restores original text');synced();
    host.failure=false;
    doc.model.redo();assert.deepEqual(host.source,consumed);assert.equal(doc.model.getValue(),consumedText);synced();
    doc.model.undo();assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);synced();
    prepared=request('bool','condition','_','sensing.mousedown()');host.failure=true;
    assert.throws(()=>prepared.stage(),/injected landing failure/);prepared.rollback();host.failure=false;
    assert.deepEqual(host.source,original);assert.equal(doc.model.getValue(),before);synced();
    doc.model.redo();await Promise.resolve();
    assert.deepEqual(host.source,original,'aborted native redo must preserve graph');
    assert.equal(doc.model.getValue(),before,'aborted native redo must invert after unlock');synced();
    listener.dispose();doc.model.dispose();
}
console.log('moveDoc: union, same-script reorder, page-gap detach/reorder hats, empty body, identity, publication and linked rollback passed');
console.warn=oldWarn;delete globalThis.__moveDoc;delete globalThis.window;
