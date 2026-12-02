// node src/codemode/__tests__/refreshCanonicalScanValidity.mjs
// Actual refresh/refreshSegments with real splitSegments/scanSegments. Boundary spies only.
// A canonical sync is not itself a scanner certificate, especially across foreign write callbacks.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const parse = url => ts.createSourceFile(url.pathname, readFileSync(url, 'utf8'), ts.ScriptTarget.Latest, true);
const load = async code => import(`data:text/javascript;base64,${Buffer.from(ts.transpileModule(code,
    {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText).toString('base64')}`);
const source = parse(new URL('../pageDoc.ts', import.meta.url));
const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'PageDoc');
const names = new Set(['refresh', 'refreshSegments']);
const members = cls.members.filter(n => names.has(n.name?.getText(source))).map(n => n.getText(source)).join('\n');
const {scanSegments} = await load(readFileSync(new URL('../scan.ts', import.meta.url), 'utf8'));
const segments = parse(new URL('../../dsl/segments.ts', import.meta.url));
const split = segments.statements.find(n => ts.isVariableStatement(n) &&
    n.declarationList.declarations.some(d => d.name.getText(segments) === 'splitSegments'));
const {splitSegments} = await load(split.getText(segments));
const host = {};
globalThis.__canonicalScanValidity = host;
const {PageDoc} = await load(`
const host = globalThis.__canonicalScanValidity;
const sourceOf = () => host.source;
const isRestoringCodeMoveSource = () => false;
const declarationSignature = () => 'decl';
const framesSignature = () => '';
const freeNotes = () => '';
const pageScripts = blocks => Object.values(blocks);
const keyOf = (kind,id) => kind + ':' + id;
const prepareSegmentComments = comments => ({comments});
const viewPrintOptions = () => ({});
const fingerprintSegmentOf = (source, printed, id, previous) => {
    host.hashes.push(id);
    const block = source.blocks[id];
    return {hash:block.hash,script:block.hash === previous ? null : {text:block.text,hash:block.hash,map:[],declarations:[]}};
};
const fingerprintSegmentsOf = (source, printed, requests, options) => requests.map(({topId,previousHash}) =>
    ({topId,...fingerprintSegmentOf(source,printed,topId,previousHash,options)}));
export class PageDoc {${members}}
`);
const seed = () => {
    Object.assign(host,{version:1,text:'say("a");\n\nsay("b");',scans:0,hashes:[],strays:[],source:{blocks:{
        a:{id:'a',text:'say("a");',hash:'old'},b:{id:'b',text:'say("b");',hash:'old'}},comments:{}}});
    const list = [
        {key:'script:a',kind:'script',topId:'a',text:'say("a");',hash:'old',map:[],at:{start:0,end:9}},
        {key:'script:b',kind:'script',topId:'b',text:'say("b");',hash:'old',map:[],at:{start:11,end:20}}
    ];
    const doc = new PageDoc();
    Object.assign(doc,{targetId:'target',pageId:'page',list,byKey:new Map(list.map(s=>[s.key,s])),scriptCount:2,
        broken:null,printed:{identifiers:{}},declarations:'decl',frames:'',notes:'',hasLocal:false,
        stats:{refreshes:0,segmentPrints:0},willExternalListeners:new Set(),didExternalListeners:new Set(),
        model:{getVersionId:()=>host.version},offsetsOf:s=>s.at,
        scan(){
            host.scans++;
            const result=scanSegments(host.text,splitSegments(host.text),this.list.map(s=>({
                key:s.key,...s.at,base:s.text,fixed:false,inner:false,fresh:!!s.fresh})));
            host.strays=result.strays;
            for(const s of this.list){const at=result.ranges.get(s.key);if(at)s.at=at;}
        },
        incoming(segment,at,script,changed,records){
            segment.text=script.text;segment.hash=script.hash;
            changed.push(segment.key);records.push({key:segment.key,text:script.text});
            return {...at,text:script.text,places:[{segment,offset:0,length:script.text.length}]};
        },
        commit(edits){
            for(const edit of edits.sort((a,b)=>b.start-a.start)){
                host.text=host.text.slice(0,edit.start)+edit.text+host.text.slice(edit.end);
                const delta=edit.text.length-(edit.end-edit.start);
                for(const s of this.list){
                    if(s.at.start>=edit.end){s.at={start:s.at.start+delta,end:s.at.end+delta};}
                }
                edit.places[0].segment.at={start:edit.start,end:edit.start+edit.text.length};
            }
            host.version++;
            host.afterWrite?.(this);
        },
        changed(){},retryFailed(){},fail(error){throw error;},
        refreshPage(){throw Error('unexpected full fallback');},refreshStructure(){throw Error('unexpected structure');},
        rebuildKeeping(){throw Error('unexpected rebuild');}});
    return doc;
};
try {
    let doc=seed();
    assert.equal(doc.refresh().path,'none');
    const certificate=doc.refreshScan;
    host.source.blocks.a={id:'a',text:'say("canonical remote");',hash:'remote'};
    assert.equal(doc.refresh({roots:new Set(['a'])}).path,'segments');
    assert.equal(host.scans,1,'pre-write model remains certified');
    assert.equal(doc.list[0].text,host.source.blocks.a.text,'the sync adopted canonical printer text');
    assert.equal(doc.refreshScan,certificate,'sync must not silently manufacture a post-write scan certificate');
    doc.refresh({roots:new Set(['a'])});
    assert.equal(host.scans,2,'new model version and new canonical base require a real scan');
    doc.refresh({roots:new Set(['a'])});
    assert.equal(host.scans,2,'the resulting exact certificate can be reused');

    doc=seed();doc.refresh();
    host.afterWrite=()=>{host.text+='\n\nsay("foreign callback");';host.version++;};
    host.source.blocks.a={id:'a',text:'say("canonical remote");',hash:'remote'};
    doc.refresh({roots:new Set(['a'])});
    host.afterWrite=undefined;
    doc.refresh({roots:new Set(['a'])});
    assert.equal(host.scans,2,'foreign callback mutation must reach the real scanner');
    assert.equal(host.strays.length,1,'foreign text outside tracked canonical scripts is not certified away');
    assert.equal(host.text.slice(host.strays[0].start,host.strays[0].end),'say("foreign callback");');
    assert.deepEqual(host.hashes,['a','b','a','a'],'fresh scoped VM hashes remain independent of scan reuse');
    console.log('refreshCanonicalScanValidity: canonical sync invalidation, exact reuse and foreign write-callback stray detection passed (boundary model/printer; no performance claim)');
} finally {delete globalThis.__canonicalScanValidity;}
