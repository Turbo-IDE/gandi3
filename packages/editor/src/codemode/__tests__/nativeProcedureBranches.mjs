// node src/codemode/__tests__/nativeProcedureBranches.mjs — real Monaco, no browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';
const dom = new JSDOM('<!doctype html><html><body></body></html>', {url:'http://localhost/'});
for (const key of ['window','document','navigator','HTMLElement','HTMLCanvasElement','MutationObserver'])
    Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true,writable:true});
window.matchMedia = () => ({matches:false,addEventListener(){},removeEventListener(){}});
const bundle = await build({stdin:{contents:"export * from 'monaco-editor/esm/vs/editor/editor.api.js'",resolveDir:process.cwd()},
    bundle:true,format:'esm',platform:'browser',write:false,logLevel:'silent',loader:{'.css':'empty'}});
const monaco = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const text = fs.readFileSync(new URL('../pageDoc.ts',import.meta.url),'utf8');
const ast = ts.createSourceFile('pageDoc.ts',text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
const cls = ast.statements.find(node=>ts.isClassDeclaration(node)&&node.name.text==='PageDoc');
const methods = cls.members.filter(node=>['procedureContent','landProcedure'].includes(node.name?.getText(ast))).map(node=>node.getText(ast)).join('\n');
const docs = new Map(); let graph = 'base'; let refusal = false; let sequence = 0; let intermediateNotifications = 0;
const page = (id, branch=graph) => `${id}: ${branch}`;
const context = {console,queueMicrotask,docs,SEGMENT_DECORATION:{},
    sourceOf:id=>({id,blocks:{}}),pageScripts:()=>[],canApplyCode:()=>true,
    diffEdits:(old,next)=>old===next?[]:[{offset:0,remove:old.length,insert:next}]};
vm.createContext(context);
const transpile = code=>ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.None}}).outputText;
vm.runInContext(transpile(fs.readFileSync(new URL('../procedureUnion.ts',import.meta.url),'utf8').replace(/export /g,'')),context);
vm.runInContext(transpile(`class Production {${methods}};globalThis.Production=Production;`),context);
function edit(model,value){model.pushStackElement();model.pushEditOperations(null,[{range:model.getFullModelRange(),text:value}],()=>null);model.pushStackElement();}
function doc(id){
    const model=monaco.editor.createModel(page(id),'plaintext',monaco.Uri.parse(`inmemory://procedure/${++sequence}/${id}`));
    const result=Object.assign(new context.Production(),{targetId:id,pageId:'page',model,monaco,
        disposed:false,isDisposed:false,stale:false,broken:null,editable:true,draftsLoaded:true,moving:false,flushing:false,
        largeCompiles:new Map(),procedureCompiles:new Map(),largeCheck:null,linkedProcedures:[],list:[],writing:0,revision:0,
        cacheRegions(){},crossNotify(){if([...docs.values()].some(doc=>doc.moving))intermediateNotifications++;},
        rangeAt(start,end){const a=model.getPositionAt(start),b=model.getPositionAt(end);return new monaco.Range(a.lineNumber,a.column,b.lineNumber,b.column);},
        textOf:item=>model.getValue(),offsetsOf:()=>({start:0,end:model.getValue().length}),
        moveSide(){return {page:{text:page(id)},roots:[]};},
        write(edits){if(edits.length)edit(model,edits[0].text);},
        adoptMove(side){assert.equal(model.getValue(),side.page.text);this.adopted=side.page.text;},
        moveFits:side=>side.page.text===page(id)});
    Object.defineProperty(result,'isDisposed',{get:()=>result.disposed||model.isDisposed()});
    model.onDidChangeContent(event=>{if(!result.writing&&!result.isDisposed)result.procedureContent(event);});
    docs.set(id,result);return result;
}
function prepared(branch){return {plan:{affectedTargetIds:['owner','caller','caller2']},land(adoption){
    const before=graph; const saved=adoption.capture();
    try{graph=branch;adoption.adopt('forward');assert.equal(adoption.verify('forward'),null);}
    catch(error){graph=before;adoption.restore(saved);throw error;}
    let applied=true;
    return {ticket:{get direction(){return applied?'forward':'backward';}},replay(forward){if(applied===forward)return null; // Actual backend's successful already-direction noop.
        let capture;try{if(refusal)return 'injected replay refusal';capture=adoption.capture();graph=forward?branch:before;
            adoption.adopt(forward?'forward':'backward');assert.equal(adoption.verify(forward?'forward':'backward'),null);
            applied=forward;return null;
        }catch(error){graph=forward?before:branch;if(capture)adoption.restore(capture);return error.message;}}};
}};}
function migrate(owner,branch){const baseline=page('owner');edit(owner.model,`owner: typed ${branch}`);owner.list=[{kind:'script',text:baseline}];
    owner.landProcedure(prepared(branch),new Map([[owner,{version:owner.model.getVersionId(),text:owner.model.getValue(),jobs:[{tag:owner.list[0],compiled:{ok:true}}]}]]));}
async function settle(){await new Promise(resolve=>queueMicrotask(resolve));}
function exact(side){assert.equal(graph,side);for(const doc of docs.values()){assert.equal(doc.model.getValue(),page(doc.targetId,side));assert.equal(doc.moving,false);assert.equal(doc.broken,null);}}
for(const initiator of ['caller2','owner']){
    docs.clear();graph='base'; const owner=doc('owner'),caller=doc('caller'),caller2=doc('caller2');
    const baseline=new Map([...docs].map(([id,doc])=>[id,doc.model.getAlternativeVersionId()]));
    migrate(owner,'P1');docs.get(initiator).model.undo();await settle();exact('base');
    migrate(owner,'P2');const current=new Map([...docs].map(([id,doc])=>[id,doc.model.getAlternativeVersionId()]));
    docs.get(initiator).model.undo();await settle();exact('base');
    for(const [id,doc] of docs)assert.equal(doc.model.getAlternativeVersionId(),baseline.get(id),'exact baseline native version');
    docs.get(initiator).model.redo();await settle();exact('P2');
    for(const [id,doc] of docs)assert.equal(doc.model.getAlternativeVersionId(),current.get(id),'exact P2 native version');
    // Refusal at a synchronous generated caller event cannot redo while Monaco is locked.
    refusal=true;caller2.model.undo();assert.equal(graph,'P2');assert.ok([...docs.values()].every(doc=>doc.moving),'ALL models held until inverse');
    await settle();exact('P2');for(const [id,doc] of docs)assert.equal(doc.model.getAlternativeVersionId(),current.get(id));
    refusal=false;caller2.model.undo();await settle();exact('base');
    refusal=true;caller2.model.redo();assert.ok([...docs.values()].every(doc=>doc.moving));await settle();exact('base');
    refusal=false;caller2.model.redo();await settle();exact('P2');
    for(const doc of docs.values())doc.model.dispose();
}
// A backend successful noop is not success unless EVERY model/VM endpoint agrees.
docs.clear();graph='base';const noopOwner=doc('owner');doc('caller');const noopCaller=doc('caller2');migrate(noopOwner,'P1');
noopOwner.linkedProcedures.at(-1).landing.replay=()=>null;
noopCaller.model.undo();await settle();assert.equal(graph,'P1');
for(const doc of docs.values()){assert.equal(doc.broken,'procedure-model-readback-mismatch');doc.model.dispose();}
// The deferred owner walk is fenced against disposal, new branches and foreign edits.
for(const disturb of ['version','generation','disposal']){
    docs.clear();graph='base';const owner=doc('owner');doc('caller');const peer=doc('caller2');migrate(owner,'P1');
    owner.model.undo();assert.ok([...docs.values()].every(doc=>doc.moving));
    if(disturb==='version')edit(peer.model,'foreign peer edit');
    if(disturb==='generation')peer.linkedProcedures.push({});
    if(disturb==='disposal')peer.model.dispose();
    await settle();assert.equal(graph,'P1');assert.equal(owner.broken,'procedure-model-readback-mismatch');
    if(disturb==='version')assert.equal(peer.model.getValue(),'foreign peer edit','fence must not overwrite independent edit');
    for(const doc of docs.values())if(!doc.model.isDisposed())doc.model.dispose();
}
assert.equal(intermediateNotifications,0,'no release notification during held native replay');
dom.window.close();console.log('nativeProcedureBranches: newest P1/P2 branches, owner/caller undo redo, exact histories, locked inverse and fences passed');
process.exit(0);
