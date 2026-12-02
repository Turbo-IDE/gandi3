// Read-only production audit: actual PageDoc hooks/planners, real Monaco and procedureUnion.
// Procedure setup is a generated-only 2-state native history, not a full VM migration.
// The mocked backend copies the real ticket.direction early-noop contract exactly.
// MOVE prepare/stage/undo/redo, graph mutations and synchronous onContent are real extracted methods.
// Regression checks use the production direction filter; no test-only selector patch.
// node src/codemode/__tests__/nativeMixedHistory.mjs
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import ts from 'typescript';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost/'});
for(const key of ['window','document','navigator','HTMLElement','HTMLCanvasElement','MutationObserver']) Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true,writable:true});
window.matchMedia=()=>({matches:false,addEventListener(){},removeEventListener(){}});
const mb=await build({stdin:{contents:"export * from 'monaco-editor/esm/vs/editor/editor.api.js'",resolveDir:process.cwd()},bundle:true,format:'esm',platform:'browser',write:false,logLevel:'silent',loader:{'.css':'empty'}});
const monaco=await import(`data:text/javascript;base64,${Buffer.from(mb.outputFiles[0].contents).toString('base64')}`);
const ub=await build({entryPoints:[fileURLToPath(new URL('../procedureUnion.ts',import.meta.url))],bundle:true,format:'esm',platform:'node',write:false,logLevel:'silent'});
const union=await import(`data:text/javascript;base64,${Buffer.from(ub.outputFiles[0].contents).toString('base64')}`);
globalThis.__mixedDeps={assert,readFileSync,build,ts,fileURLToPath};
async function fixture(name,end,extra){
 const url=new URL(name,import.meta.url); let text=readFileSync(url,'utf8').split(end)[0];
 const first=text.indexOf('const ');text=text.slice(0,first).replace(/^import .*;$/gm,'')+text.slice(first);text=text.replaceAll('import.meta.url',JSON.stringify(url.href));
 text="const {assert,readFileSync,build,ts,fileURLToPath}=globalThis.__mixedDeps;\n"+text;
 text=text.replace("'linkedMoveContent'","'procedureContent','onContent','linkedMoveContent'");
 text=text.replace('const contents = `','const contents = `import {startsProcedureHistoryReplay,procedureHistoryFits,restoreProcedureHistory} from \'../procedureUnion\';\n').replace('const contents=`','const contents=`import {startsProcedureHistoryReplay,procedureHistoryFits,restoreProcedureHistory} from \'../procedureUnion\';\n');
 text+='\n'+extra;
 return import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
}
function native(doc){const text=doc.model.getValue();doc.monaco=monaco;doc.model=monaco.editor.createModel(text,'plaintext');doc.adoptMove({source:doc.__source(),page:doc.__print(doc.__source(),{positions:false})});doc.touch=()=>{throw Error('ordinary flush scheduled');};}
function staleProcedure(doc){
 const baseline=doc.model.getValue();doc.writing++;
 doc.model.pushStackElement();doc.model.pushEditOperations(null,[{range:doc.model.getFullModelRange(),text:baseline+'\n// generated caller change'}],()=>null);doc.model.pushStackElement();
 const history=union.probeProcedureHistory(doc.model,baseline);
 doc.model.undo();doc.writing--;
 assert.equal(history.states.length,2);assert.equal(doc.model.getAlternativeVersionId(),history.states[0].version);
 let calls=0;const ticket={direction:'backward'};
 const side={source:doc.__source(),page:doc.__print(doc.__source(),{positions:false})};const record={entries:[{doc,history,old:side,next:side}],landing:{ticket,replay(forward){calls++;if(forward===(ticket.direction==='forward'))return null;throw Error('unexpected replay');}}};
 doc.linkedProcedures.push(record);doc.crossNotify??=()=>{};
 return {history,ticket,get calls(){return calls;}};
}
const single=await fixture('./moveDoc.mjs','let doc=seed(),before=', 'export {seed,prepare,host,printPage};');
{
 const doc=single.seed();doc.__source=()=>single.host.source;doc.__print=single.printPage;native(doc);
 const original=structuredClone(single.host.source),baseline=doc.model.getValue(),old=staleProcedure(doc);
 const listener=doc.model.onDidChangeContent(e=>doc.onContent(e));
 const prepared=single.prepare(doc);prepared.stage();prepared.publish();const moved=structuredClone(single.host.source);
 const move=doc.linkedMoves.at(-1);assert.equal(move.before,old.history.states[0].version);
 assert.ok(union.startsProcedureHistoryReplay({getValue:()=>baseline,getAlternativeVersionId:()=>move.before,undo(){},redo(){},pushStackElement(){}},old.history,false));
 doc.model.undo();await Promise.resolve();assert.equal(doc.model.getValue(),baseline);
 assert.equal(old.calls,0);assert.deepEqual(single.host.source,original,'direction guard lets real move backend undo');doc.model.redo();assert.deepEqual(single.host.source,moved);
 console.log('single: production direction guard restores graph + redo');
 listener.dispose();doc.model.dispose();
}
const cross=await fixture('./crossPageMoveDoc.mjs','const warn=console.warn;', 'export {seed,prepare,host,printPage};');
for(const initiator of ['s','d']){
 const docs=cross.seed();for(const [page,doc]of Object.entries(docs)){doc.__source=()=>cross.host.sources[page];doc.__print=cross.printPage;native(doc);}
 const original=structuredClone(cross.host.target),baseline=Object.fromEntries(Object.entries(docs).map(([p,d])=>[p,d.model.getValue()]));
 const old=staleProcedure(docs[initiator]);
 const listeners=Object.values(docs).map(doc=>doc.model.onDidChangeContent(e=>doc.onContent(e)));
 const prepared=cross.prepare();assert.notEqual(typeof prepared,'string',String(prepared));prepared.stage();prepared.publish();const moved=structuredClone(cross.host.target);
 docs[initiator].model.undo();await Promise.resolve();
 assert.equal(old.calls,0);assert.deepEqual(cross.host.target,original);for(const [p,d]of Object.entries(docs))assert.equal(d.model.getValue(),baseline[p]);docs[initiator].model.redo();assert.deepEqual(cross.host.target,moved);
 console.log(`cross/${initiator}: production direction guard restores both histories + graph + redo`);
 listeners.forEach(l=>l.dispose());Object.values(docs).forEach(d=>d.model.dispose());
}
delete globalThis.__mixedDeps;delete globalThis.__moveDoc;delete globalThis.__cross;dom.window.close();
console.log('nativeMixedHistory: 3 real-Monaco production cross-family cases passed (single and either cross-page model)');
process.exit(0);
