// node src/codemode/__tests__/currentTextRanges.mjs
// Actual PageDoc members vs their former full-value/slice oracle; no timing/performance claim.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source = ts.createSourceFile('pageDoc.ts', readFileSync(new URL('../pageDoc.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'PageDoc');
const names = new Set(['incoming', 'commit', 'refreshSegments', 'hasLocal', 'rangeAt', 'offsetsOf', 'rangeOf', 'textOf']);
const members = cls.members.filter(n => names.has(n.name?.getText(source))).map(n => n.getText(source)).join('\n');
const load = async code => import(`data:text/javascript;base64,${Buffer.from(ts.transpileModule(code, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText).toString('base64')}`);
const {diffEdits} = await load(readFileSync(new URL('../../files/textDiff.ts', import.meta.url), 'utf8'));
const {merge3} = await load(readFileSync(new URL('../merge.ts', import.meta.url), 'utf8'));
const host = {diffEdits, merge3};
globalThis.__currentTextRanges = host;
const prefix = `const host = globalThis.__currentTextRanges;
const diffEdits = host.diffEdits, merge3 = host.merge3;
const canonOf = segment => segment.canon ?? segment.text;
const keyOf = (kind,id) => kind + ':' + id;
const declarationSignature = () => 'decl';
const framesSignature = () => 'frames';
const freeNotes = () => '';
const pageScripts = blocks => Object.values(blocks);
const prepareSegmentComments = comments => ({comments});
const viewPrintOptions = () => ({});
const fingerprintSegmentOf = (source,_printed,id,previous) => ({hash:source.blocks[id].hash,
    script: source.blocks[id].hash === previous ? null : source.blocks[id].script});
const fingerprintSegmentsOf = (source, printed, requests, options) => requests.map(({topId,previousHash}) =>
    ({topId,...fingerprintSegmentOf(source,printed,topId,previousHash,options)}));`;
const oldMembers = members
    .replace('this.model.getValueInRange(this.rangeAt(at.start, at.end))', 'this.model.getValue().slice(at.start, at.end)')
    .replace('const fine: Array<{range: IRange; text: string}> = [];', 'const full = this.model.getValue();\nconst fine: Array<{range: IRange; text: string}> = [];')
    .replace('this.model.getValueInRange(this.rangeAt(edit.start, edit.end))', 'full.slice(edit.start, edit.end)')
    .replace(/const loose = stale\.some\(\(\{segment\}\) => \{[\s\S]*?\}\) && this\.hasLocal;/, 'const loose = this.hasLocal;');
assert.notEqual(oldMembers, members);
const {PageDoc} = await load(`${prefix}\nexport class PageDoc {${members}}`);
const {PageDoc: OldPageDoc} = await load(`${prefix}\nexport class PageDoc {${oldMembers}}`);
class Range {
    constructor(startLineNumber,startColumn,endLineNumber,endColumn) {Object.assign(this,{startLineNumber,startColumn,endLineNumber,endColumn});}
}
// Monaco-compatible current-EOL offset/range boundary. Reads default to TextDefined, not forced LF.
class Model {
    constructor(text,eol) {this.text=text;this.eol=eol;this.decorations=new Map();this.fullReads=0;this.rangeReads=[];}
    getValue(eol) {assert.equal(eol,undefined);this.fullReads++;return this.text;}
    getPositionAt(offset) {
        offset=Math.min(Math.max(offset,0),this.text.length);
        const lines=this.text.split(this.eol);let start=0;
        for(let i=0;i<lines.length;i++) {
            if(offset<=start+lines[i].length || i===lines.length-1) return {lineNumber:i+1,column:Math.min(offset-start,lines[i].length)+1};
            if(offset<start+lines[i].length+this.eol.length) return {lineNumber:i+1,column:lines[i].length+1};
            start+=lines[i].length+this.eol.length;
        }
    }
    getOffsetAt(p) {const lines=this.text.split(this.eol);return lines.slice(0,p.lineNumber-1).reduce((n,l)=>n+l.length+this.eol.length,0)+p.column-1;}
    span(r) {return {start:this.getOffsetAt({lineNumber:r.startLineNumber,column:r.startColumn}),end:this.getOffsetAt({lineNumber:r.endLineNumber,column:r.endColumn})};}
    getValueInRange(r,eol) {assert.equal(eol,undefined,'do not force LF');const at=this.span(r);this.rangeReads.push(at);return this.text.slice(at.start,at.end);}
    getDecorationRange(id) {return this.decorations.get(id);}
}
const seed = (Ctor,text,eol='\n',pieces=[]) => {
    const doc=new Ctor();doc.model=new Model(text,eol);doc.monaco={Range};
    Object.assign(doc,{list:[],byKey:new Map(),stats:{merges:0,conflicts:0,repaired:0,segmentPrints:0},events:[],
        targetId:'target',declarations:'decl',frames:'frames',notes:'',printed:{identifiers:{}},
        touch(){this.events.push('touch');this.onTouch?.();},
        write(fine,mode,items,structural){
            this.events.push({fine:structuredClone(fine),mode,items:structuredClone(items),structural});
            const edits=fine.map(edit=>({...this.model.span(edit.range),text:edit.text})).sort((a,b)=>b.start-a.start);
            for(const edit of edits)this.model.text=this.model.text.slice(0,edit.start)+edit.text+this.model.text.slice(edit.end);
            this.onWrite?.();
        },
        moveDecorations(fixes){for(const fix of fixes)this.model.decorations.set(fix.id,fix.range);},
        rebuildKeeping(){this.events.push('rebuild');},cacheRegions(){this.events.push('cache');}});
    for(const [i,piece] of pieces.entries()) {
        const segment={key:'script:'+i,kind:'script',topId:String(i),hash:'old',text:text.slice(piece.start,piece.end),map:[],decoration:String(i),...piece};
        doc.list.push(segment);doc.byKey.set(segment.key,segment);doc.model.decorations.set(segment.decoration,doc.rangeAt(piece.start,piece.end));
    }
    Object.defineProperty(doc,'scriptCount',{get:()=>doc.list.filter(s=>s.kind==='script'&&s.topId).length});
    return doc;
};
const snapshot = doc => ({text:doc.model.text,list:structuredClone(doc.list),stats:doc.stats,events:doc.events,decorations:[...doc.model.decorations]});
const compareIncoming = (eol,base,current,theirs,patch={}) => {
    const run=Ctor=>{
        const prefix='前置😀'+eol;const doc=seed(Ctor,prefix+current+eol+'尾',eol,[{start:prefix.length,end:prefix.length+current.length,text:base,...patch}]);
        const changed=[],records=[];const edit=doc.incoming(doc.list[0],doc.offsetsOf(doc.list[0]),{text:theirs,hash:'new',map:[{id:'更新'}]},changed,records);
        return {doc,result:{edit,changed,records,snapshot:snapshot(doc)}};
    };
    const old=run(OldPageDoc),next=run(PageDoc);assert.deepEqual(next.result,old.result);assert.equal(next.doc.model.fullReads,0);assert.equal(next.doc.model.rangeReads.length,1);
};
for(const eol of ['\n','\r\n']) {
    for(const [base,current,theirs,patch] of [
        ['中文😀'+eol+'line','中文😀'+eol+'line','中文😺'+eol+'changed'],
        ['','','新'],['delete','delete',''],['same','same','same'],
        ['a'+eol+'b'+eol+'c','A'+eol+'b'+eol+'c','a'+eol+'b'+eol+'C'],
        ['base','local','remote'],['base','base','remote',{conflict:{text:'older',hash:'other',map:[]}}],
        ['formatted','formatted','canonical',{canon:'canonical'}]
    ]) compareIncoming(eol,base,current,theirs,patch);
    const cases=[
        {text:'α'+eol+'中😀'+eol+'ω', edits:[{start:0,end:1,text:'β'},{start:1+eol.length,end:4+eol.length,text:'新😀'}]},
        {text:'hello'+eol+'尾',edits:[{start:0,end:5,text:''},{start:5+eol.length,end:5+eol.length,text:'插入😀'}]},
        {text:'',edits:[{start:0,end:0,text:'中文😀'+eol+'次行'}]},
        {text:'abc'+eol+'def',edits:[{start:0,end:3+eol.length+3,text:'ABC'+eol+'DEF'}]},
    ];
    for(const fixture of cases) {
        const run=Ctor=>{
            const doc=seed(Ctor,fixture.text,eol,fixture.text?[{start:0,end:fixture.text.length}]:[]);
            const edits=fixture.edits.map(e=>({...e,places:[]}));doc.commit(edits,'sync',[{key:'x',text:'record'}],true);
            return doc;
        };
        const old=run(OldPageDoc),next=run(PageDoc);assert.deepEqual(snapshot(next),snapshot(old));assert.equal(next.model.fullReads,0);
    }
}
// A merge touch callback mutates a different current range: the next incoming must read it fresh.
for(const Ctor of [PageDoc,OldPageDoc]) {
    const doc=seed(Ctor,'A\nb\nc\n\nbase','\n',[{start:0,end:5,text:'a\nb\nc'},{start:7,end:11}]);
    doc.onTouch=()=>{doc.model.text='A\nb\nc\n\nlive';};
    doc.incoming(doc.list[0],{start:0,end:5},{text:'a\nb\nC',hash:'new',map:[]},[],[]);
    assert.deepEqual(doc.events,['touch']);
    assert.equal(doc.incoming(doc.list[1],{start:7,end:11},{text:'base',hash:'new',map:[]},[],[]),null);
    assert.equal(doc.model.text.slice(7),'live');
}
// Multiple replacement places plus displaced untouched decorations use original offsets exactly.
for(const Ctor of [PageDoc,OldPageDoc]) {
    const doc=seed(Ctor,'one\n\n中😀\n\ntail','\n',[{start:0,end:3},{start:5,end:8},{start:10,end:14}]);
    doc.commit([{start:0,end:3,text:'ONE LONG',places:[{segment:doc.list[0],offset:0,length:8}]},
        {start:10,end:14,text:'',places:[{segment:doc.list[2],offset:0,length:0}]}],'user');
    assert.equal(doc.model.text,'ONE LONG\n\n中😀\n\n');assert.deepEqual(doc.offsetsOf(doc.list[1]),{start:10,end:13});
    assert.ok(!doc.events.includes('rebuild'));
}
// No retained text: incoming after touch/write mutations and a second commit read the live model.
for(const Ctor of [PageDoc,OldPageDoc]) {
    const doc=seed(Ctor,'first\nsecond','\n',[{start:0,end:5},{start:6,end:12}]);
    doc.commit([{start:0,end:5,text:'FIRST',places:[]}],'user');doc.model.text='FIRST\nFRESH!';
    const changed=[],records=[];
    const edit=doc.incoming(doc.list[1],{start:6,end:12},{text:'second',hash:'new',map:[]},changed,records);
    assert.equal(edit,null,'current fresh mutation is dirty; same remote canonical is not adopted');
    doc.commit([{start:6,end:12,text:'FINAL!',places:[]}],'user');assert.equal(doc.model.text,'FIRST\nFINAL!');
}
const frameSeed = (Ctor,{staleFrame=true,local=false,missing=false,noRange=false}={}) => {
    const doc=seed(Ctor,'a\n\nb','\n',[{start:0,end:1,frameId:staleFrame?'f':undefined},{start:3,end:4}]);
    const frame={key:'frame:f',kind:'frame',topId:null,hash:'',text:'a',map:[],decoration:'frame'};
    if(!missing) {doc.list.unshift(frame);doc.byKey.set(frame.key,frame);if(!noRange)doc.model.decorations.set('frame',doc.rangeAt(0,1));}
    const scripts=doc.list.filter(s=>s.kind==='script');if(local)scripts[1].canon='b';
    doc.source={blocks:Object.fromEntries(scripts.map(s=>[s.topId,{id:s.topId,hash:'new',script:{text:s.topId==='0'?'A':'B',hash:'new',map:[],declarations:[]}}]))};
    const original=Object.getOwnPropertyDescriptor(Ctor.prototype,'hasLocal').get;doc.locals=0;
    Object.defineProperty(doc,'hasLocal',{get(){this.locals++;this.events.push('local snapshot');return original.call(this);}});
    return {doc,frame,scripts};
};
for(const options of [{staleFrame:false},{missing:true},{noRange:true},{} ,{local:true}]) {
    const old=frameSeed(OldPageDoc,options),next=frameSeed(PageDoc,options);
    const a=old.doc.refreshSegments(old.doc.source),b=next.doc.refreshSegments(next.doc.source);assert.deepEqual(b,a);
    // hasLocal getter observability is intentionally removed only when it cannot maintain a frame.
    old.doc.events=old.doc.events.filter(e=>e!=='local snapshot');next.doc.events=next.doc.events.filter(e=>e!=='local snapshot');
    assert.deepEqual(snapshot(next.doc),snapshot(old.doc));
    assert.equal(next.doc.locals,options.staleFrame===false||options.missing||options.noRange?0:1);
}
// No stale framed root (including scoped-out framed roots) never asks hasLocal.
for(const scoped of [undefined,new Set(['1'])]) {
    const {doc}=frameSeed(PageDoc);
    doc.source.blocks['0'].hash='old';
    assert.equal(doc.refreshSegments(doc.source,scoped).path,'segments');assert.equal(doc.locals,0);
}
{
    const {doc}=frameSeed(PageDoc);
    for(const block of Object.values(doc.source.blocks))block.hash='old';
    assert.equal(doc.refreshSegments(doc.source).path,'none');assert.equal(doc.locals,0);
}
// Multiple stale framed scripts share exactly one pre-todo local snapshot.
{
    const {doc,frame,scripts}=frameSeed(PageDoc);scripts[1].frameId='f';
    frame.text='a\n\nb';doc.model.decorations.set('frame',doc.rangeAt(0,4));
    doc.refreshSegments(doc.source);assert.equal(doc.locals,1);assert.equal(frame.text,'A\n\nB');
}
// Frame-local snapshot must precede ALL incoming callbacks, not be deferred to the first framed incoming.
for(const Ctor of [PageDoc,OldPageDoc]) {
    const {doc,frame,scripts}=frameSeed(Ctor);
    const original=doc.incoming.bind(doc);doc.incoming=(...args)=>{doc.events.push('incoming');scripts[1].canon='callback-local';return original(...args);};
    doc.refreshSegments(doc.source);assert.equal(doc.locals,1);assert.equal(frame.text,'A');
    assert.equal(doc.events[0],'local snapshot');assert.equal(doc.events[1],'incoming');
}
// A fresh operation sees mutations after write callbacks, never reuses the previous hasLocal snapshot.
const {doc,frame,scripts}=frameSeed(PageDoc);doc.onWrite=()=>{scripts[1].canon='new-local';};
doc.refreshSegments(doc.source);assert.equal(frame.text,'A');
doc.source.blocks['0'].hash='newer';doc.source.blocks['0'].script={text:'Z',hash:'newer',map:[],declarations:[]};
doc.refreshSegments(doc.source);assert.equal(doc.locals,2);assert.equal(frame.text,'A','later local state suppresses maintenance');
delete globalThis.__currentTextRanges;
console.log('currentTextRanges: actual incoming/commit old-oracle LF/CRLF, Unicode, merge/conflict, empty/deletion/multiple/displaced edits, fresh mutation and lazy framed snapshot cases passed (no performance claim)');
