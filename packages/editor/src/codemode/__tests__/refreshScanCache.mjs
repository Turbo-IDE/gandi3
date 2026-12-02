// node src/codemode/__tests__/refreshScanCache.mjs
// Execute actual refresh; reuse is text-only, never a VM hash or authority cache.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
import ts from 'typescript';
const parse = url => ts.createSourceFile(url.pathname, readFileSync(url, 'utf8'), ts.ScriptTarget.Latest, true);
const source = parse(new URL('../pageDoc.ts', import.meta.url));
const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'PageDoc');
const methods = new Set(['refresh', 'refreshSegments']);
const members = cls.members.filter(n => methods.has(n.name?.getText(source))).map(n => n.getText(source)).join('\n');
const importTs = async code => import(`data:text/javascript;base64,${Buffer.from(ts.transpileModule(code,
    {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText).toString('base64')}`);
const scanner = await importTs(readFileSync(new URL('../scan.ts', import.meta.url), 'utf8'));
const segments = parse(new URL('../../dsl/segments.ts', import.meta.url));
const split = segments.statements.find(n => ts.isVariableStatement(n) &&
    n.declarationList.declarations.some(d => d.name.getText(segments) === 'splitSegments'));
const {splitSegments} = await importTs(split.getText(segments));
const host = {};
globalThis.__refreshScanCacheTest = host;
const {PageDoc} = await importTs(`
const host = globalThis.__refreshScanCacheTest;
const sourceOf = () => host.source;
const isRestoringCodeMoveSource = () => host.restoring;
const declarationSignature = () => 'decl';
const framesSignature = () => '';
const freeNotes = () => '';
const pageScripts = blocks => Object.values(blocks);
const keyOf = (kind, id) => kind + ':' + id;
const prepareSegmentComments = comments => ({comments});
const hashSegment = (blocks, id) => {host.hashes++; return blocks[id].hash;};
const viewPrintOptions = () => ({});
const printSegmentOf = (source, printed, id) => {
    host.printedSource = source; host.printedContext = printed;
    return {text: id, hash: source.blocks[id].hash, map: [{id}], declarations: []};
};
const fingerprintSegmentOf = (source, printed, id, previous, options) => {
    const hash = hashSegment(source.blocks, id, source.comments, options);
    return {hash, script: hash === previous ? null : printSegmentOf(source, printed, id, options)};
};
const fingerprintSegmentsOf = (source, printed, requests, options) => requests.map(({topId, previousHash}) =>
    ({topId, ...fingerprintSegmentOf(source, printed, topId, previousHash, options)}));
export class PageDoc {${members}}
`);
const none = () => ({path:'none',changed:[],added:[],removed:[],edits:0});
const seed = (count = 2, lines = 1) => {
    Object.assign(host, {hashes:0,scans:0,locals:0,version:1,restoring:false,events:[],source:{blocks:{},comments:{}}});
    const chunks = Array.from({length:count}, (_, i) => Array.from({length:lines}, (_, j) => `say("${i}:${j}");`).join('\n'));
    host.text = chunks.join('\n\n');
    let offset = 0;
    const list = chunks.map((text, i) => {
        const id = `root${i}`;
        host.source.blocks[id] = {id,hash:'old'};
        const segment = {key:'script:'+id,kind:'script',topId:id,text,hash:'old',map:[],at:{start:offset,end:offset+text.length}};
        offset += text.length + 2;
        return segment;
    });
    const doc = new PageDoc();
    Object.assign(doc, {targetId:'target',pageId:'page',list,byKey:new Map(list.map(s=>[s.key,s])),
        scriptCount:count,broken:null,printed:{identifiers:{},aliases:['reserved']},declarations:'decl',frames:'',notes:'',
        stats:{refreshes:0,segmentPrints:0},willExternalListeners:new Set(),didExternalListeners:new Set(),
        model:{getVersionId:()=>host.version},offsetsOf:s=>s.at,
        scan(){host.scans++; scanner.scanSegments(host.text,splitSegments(host.text),this.list.map(s=>({
            key:s.key,start:s.at.start,end:s.at.end,base:s.text,fixed:false,inner:!!s.frameId,fresh:!!s.fresh})));},
        refreshPage(){return { ...none(),path:'page'};},refreshStructure(){return {...none(),path:'page'};},
        rebuildKeeping(){return none();},retryFailed(){},changed(){host.events.push('changed');},
        fail(error){throw error;},incoming(segment,_at,script){segment.hash=script.hash;segment.map=script.map;return null;},commit(){}});
    Object.defineProperty(doc,'hasLocal',{get(){host.locals++;return false;}});
    return doc;
};
try {
    let doc=seed();
    doc.refresh();doc.refresh();
    assert.equal(host.scans,1,'unchanged text/segments scan once');
    assert.equal(host.hashes,4,'every unhinted refresh still hashes every live root');
    assert.equal(host.locals,0,'successful no-change fast path does not read all local text');
    host.source.blocks.root1.hash='remote';
    assert.equal(doc.refresh().path,'segments');
    assert.equal(doc.list[1].hash,'remote','remote before flush is never hidden by scan reuse');
    assert.equal(host.scans,1);
    assert.equal(host.printedSource,host.source,'printer still receives entire live source');
    assert.equal(host.printedContext,doc.printed,'alias/identifier context stays exact');
    assert.deepEqual(doc.list[1].map,[{id:'root1'}]);
    for (const mutate of [() => {host.version++;},() => {doc.list[0].text+=' ';},
        () => {doc.list[0].fresh=true;},() => {doc.list[0].gone=true;},() => {doc.list[0].frameId='frame';},
        () => {doc.list[0].key='changed-key';},() => {doc.list[0].kind='note';},
        () => {doc.list[0].at={start:1,end:2};},() => {doc.list[0]={...doc.list[0]};},
        () => {doc.list.reverse();},() => {doc.list.push({...doc.list[0],key:'new:1',topId:null});}]) {
        const before=host.scans;mutate();doc.refresh();assert.equal(host.scans,before+1,'tracked changes invalidate');
    }
    doc=seed();doc.refresh();host.version++;let fail=true;
    doc.scan=()=>{host.scans++;if(fail)throw Error('injected scan failure');};
    assert.throws(()=>doc.refresh(),/injected scan failure/);assert.equal(doc.refreshScan,undefined);
    fail=false;doc.refresh();assert.equal(host.scans,3,'failed scan is retried');
    doc=seed();doc.refresh();host.events=[];
    doc.willExternalListeners.add(()=>{host.version++;host.events.push('will');});
    doc.didExternalListeners.add(()=>host.events.push('did'));
    doc.refresh();assert.equal(host.scans,2,'begin hooks invalidate before scan lookup');
    assert.deepEqual(host.events,['will','did']);
    for(const flag of ['moving','disposed']) {doc=seed();doc[flag]=true;doc.refresh();assert.equal(host.scans,0);}
    doc=seed();host.restoring=true;doc.refresh();assert.equal(host.scans,0);
    doc=seed(41,151); // 6191 statement lines: measured scan workload, not a VM/printer/browser benchmark.
    let start=performance.now();doc.refresh();const first=performance.now()-start;
    start=performance.now();for(let i=0;i<100;i++)doc.refresh();const repeated=(performance.now()-start)/100;
    assert.equal(host.scans,1);assert.equal(host.hashes,41*101);
    console.log(`refreshScanCache: invalidation, live remote hashes, exact context and guards passed; 41×151-line scanner fixture first=${first.toFixed(2)}ms reused=${repeated.toFixed(2)}ms (stub hashes/printer; NOT total refresh cost)`);
} finally {delete globalThis.__refreshScanCacheTest;}
