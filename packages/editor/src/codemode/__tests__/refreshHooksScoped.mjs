// node src/codemode/__tests__/refreshHooksScoped.mjs
// Extract actual PageDoc refresh members; spy only at source/printer/model boundaries.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const text = readFileSync(new URL('../pageDoc.ts', import.meta.url), 'utf8');
const source = ts.createSourceFile('pageDoc.ts', text, ts.ScriptTarget.Latest, true);
const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name.text === 'PageDoc');
const names = new Set(['refresh', 'refreshSegments', 'onWillExternalUpdate', 'onDidExternalUpdate']);
const members = cls.members.filter(n => names.has(n.name?.getText(source))).map(n => n.getText(source)).join('\n');
const code = `
const host = globalThis.__refreshTest;
const sourceOf = () => host.source;
const isRestoringCodeMoveSource = () => host.restoring;
const declarationSignature = () => host.declarations;
const framesSignature = source => source.frames;
const freeNotes = source => source.notes;
const pageScripts = blocks => Object.values(blocks);
const keyOf = (kind, id) => kind + ':' + (id ?? '');
const prepareSegmentComments = comments => {const index = {comments}; host.prepared.push(index); return index;};
const hashSegment = (blocks, id, comments, options) => {host.hashes.push(id); host.hashIndexes.push(options.commentIndex); assertIndex(comments, options.commentIndex); return blocks[id].hash;};
const assertIndex = (comments, index) => {if (!index || index.comments !== comments) throw Error('wrong comment index');};
const viewPrintOptions = () => ({});
const printSegmentOf = (source, _printed, id, options) => {assertIndex(source.comments, options.commentIndex); host.printIndexes.push(options.commentIndex); host.printSources.push(source); return {text:id+'!',hash:'new',map:[],declarations:[]};};
const fingerprintSegmentOf = (source, printed, id, previous, options) => {
    const hash = hashSegment(source.blocks, id, source.comments, options);
    return {hash, script: hash === previous ? null : printSegmentOf(source, printed, id, options)};
};
const fingerprintSegmentsOf = (source, printed, requests, options) => requests.map(({topId, previousHash}) =>
    ({topId, ...fingerprintSegmentOf(source, printed, topId, previousHash, options)}));
export class PageDoc {${members}}
`;
globalThis.__refreshTest = {};
const host = globalThis.__refreshTest;
const js = ts.transpileModule(code, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const {PageDoc} = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
const none = () => ({path:'none',changed:[],added:[],removed:[],edits:0});
const seed = () => {
    Object.assign(host, {source:{blocks:{a:{id:'a',hash:'old'},b:{id:'b',hash:'old'}},comments:{},frames:'frames',notes:'notes'},
        hashes:[],prepared:[],hashIndexes:[],printIndexes:[],printSources:[],declarations:'decl',restoring:false});
    const doc = new PageDoc();
    Object.assign(doc, {targetId:'target',pageId:'page',disposed:false,moving:false,stale:true,broken:null,
        model:{getVersionId:()=>host.version},stats:{refreshes:0,segmentPrints:0},printed:{identifiers:{}},
        declarations:'decl',frames:'frames',notes:'notes',scriptCount:2,hasLocal:false,
        willExternalListeners:new Set(),didExternalListeners:new Set(),list:['a','b'].map(id => ({key:'script:'+id,kind:'script',topId:id,hash:'old',text:id,map:[]})),
        scan(){host.events?.push('scan');this.list[0].map=[{id:'new-map'}];},
        changed(){host.events?.push('changed');},retryFailed(){host.events?.push('retry');},
        refreshPage(){host.events?.push('page');return {path:'page',changed:[],added:[],removed:[],edits:0};},
        refreshStructure(){throw Error('unexpected local structure');},rebuildKeeping(){return none();},
        fail(error){host.events?.push('fail');return {path:'reset',changed:[],added:[],removed:[],edits:0};},
        offsetsOf(){return {start:0,end:1};},incoming(segment,_at,script){segment.hash=script.hash;return null;},
        commit(){host.version++;host.events?.push('commit');}});
    doc.byKey = new Map(doc.list.map(segment => [segment.key,segment]));
    host.version=1;
    return doc;
};
let doc=seed();
host.source.blocks.a.hash='new';host.source.blocks.b.hash='new';
assert.equal(doc.refresh({roots:new Set(['a'])}).path,'segments');
assert.deepEqual(host.hashes,['a'],'known hints hash only affected roots');
assert.equal(doc.list[1].hash,'old');
assert.equal(host.prepared.length,1);
assert.equal(host.hashIndexes[0],host.prepared[0]);
assert.equal(host.printIndexes[0],host.prepared[0]);
assert.equal(host.printSources[0],host.source,'segment printer retains the complete source/context');
// One index is reused across multiple roots, but never retained across source operations.
doc=seed();host.source.blocks.a.hash='new';host.source.blocks.b.hash='new';
assert.equal(doc.refresh().path,'segments');
assert.equal(host.prepared.length,1);
assert.ok([...host.hashIndexes,...host.printIndexes].every(index=>index===host.prepared[0]));
host.source.comments.note={id:'note',blockId:'b',text:'in-place VM mutation'};
doc.refresh();
assert.equal(host.prepared.length,2);
assert.notEqual(host.prepared[0],host.prepared[1],'same mutable comment table gets a fresh index');
assert.ok(host.hashIndexes.slice(2).every(index=>index===host.prepared[1]));
for (const roots of [undefined,new Set(['unknown']),new Set(['a','unknown'])]) {
    doc=seed();host.source.blocks.b.hash='new';
    assert.equal(doc.refresh({roots}).path,'segments');assert.deepEqual(host.hashes,['a','b'],'missing/unknown hints use full hashing');
}
doc=seed();host.source.blocks.b.hash='new';assert.equal(doc.refresh({roots:new Set()}).path,'segments');assert.deepEqual(host.hashes,['a','b'],'empty hints conservatively scan every root');
doc=seed();assert.equal(doc.refresh({full:true,roots:new Set(['a'])}).path,'page');assert.deepEqual(host.hashes,[],'full refresh ignores root hints');
for (const mutate of [() => {host.declarations='changed';},() => {host.source.frames='changed';},
    () => {host.source.notes='changed';},() => {host.source.blocks.c={id:'c',hash:'new'};},
    () => {delete host.source.blocks.b;host.source.blocks.c={id:'c',hash:'new'};}]) {
    doc=seed();mutate();assert.equal(doc.refresh({roots:new Set(['a'])}).path,'page');assert.deepEqual(host.hashes,[],'structural guard precedes scoped hashes');
}
doc=seed();host.events=[];host.source.blocks.a.hash='new';
doc.onWillExternalUpdate(()=>{throw Error('bad begin view');});
const offWill=doc.onWillExternalUpdate(()=>{assert.deepEqual(doc.list[0].map,[]);host.events.push('will');});
doc.onDidExternalUpdate(()=>{throw Error('bad end view');});
const offDid=doc.onDidExternalUpdate(version=>{assert.equal(version,2);assert.equal(doc.list[0].map[0].id,'new-map');host.events.push('did');});
doc.refresh({roots:new Set(['a'])});
assert.deepEqual(host.events,['will','scan','commit','changed','did'],'hooks bracket maps and final changed; exceptions isolated');
offWill();offDid();host.events=[];doc.refresh();assert.deepEqual(host.events,['scan'],'unsubscribed listeners stay detached');
// A failing refresh still closes the bracket after fail()/changed().
doc=seed();host.events=[];doc.scan=()=>{host.events.push('scan');throw Error('injected');};
doc.onWillExternalUpdate(()=>host.events.push('will'));doc.onDidExternalUpdate(v=>{assert.equal(v,1);host.events.push('did');});
assert.equal(doc.refresh().path,'reset');assert.deepEqual(host.events,['will','scan','fail','changed','did']);
// Ignored MOVE/disposed refreshes never fire hooks; no typing/flush path was modified.
for (const flag of ['disposed','moving']) {doc=seed();host.events=[];doc[flag]=true;doc.onWillExternalUpdate(()=>host.events.push('will'));assert.equal(doc.refresh().path,'none');assert.deepEqual(host.events,[]);}
doc=seed();host.events=[];host.restoring=true;doc.onWillExternalUpdate(()=>host.events.push('will'));doc.refresh();assert.deepEqual(host.events,[]);
assert.ok(text.includes('this.refreshSegments(source, options.roots, !retry)'));
// Region deferral is allowed only before an adjacent changed(), not retry publication.
doc=seed();host.events=[];host.source.blocks.a.hash='new';
let deferred;
doc.commit=(_edits,_mode,_records,_structural,flag)=>{deferred=flag;host.events.push('commit');};
doc.refresh();assert.equal(deferred,true);assert.deepEqual(host.events,['scan','commit','changed']);
doc=seed();host.events=[];host.source.blocks.a.hash='new';host.declarations='new-decl';
doc.declarations='new-decl';
// Direct method callers must retain the conservative default.
doc.commit=(_edits,_mode,_records,_structural,flag)=>{deferred=flag;};
doc.refreshSegments(host.source);assert.equal(deferred,false);
doc=seed();host.events=[];host.declarations='changed';
doc.refreshSegments=(_source,_roots,flag)=>{deferred=flag;return {path:'segments',changed:['a'],added:[],removed:[],edits:1};};
doc.refresh();assert.equal(deferred,false);assert.deepEqual(host.events,['scan','retry','changed']);
const view = readFileSync(new URL('../CodeView.tsx',import.meta.url),'utf8');
assert.ok(view.includes('attachCursorAnchor(editor, doc, () => !dead && isCurrentDoc(doc) && editorRef.current === editor)'));
assert.ok(view.includes('() => cursorAnchor.dispose()'));
console.log('refreshHooksScoped: hooks, isolation, unsubscribe, failure, MOVE guards, root scope and structural fallback passed');
