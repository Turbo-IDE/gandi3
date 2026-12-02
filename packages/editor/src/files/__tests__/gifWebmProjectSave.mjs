/* Actual save helper, mocked recording/storage boundaries; browser proves real recording. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {readFile} from 'node:fs/promises';
const s={files:[],allowed:true,current:true,recordHook:null,readHook:null,records:0};globalThis.__webmSave=s;
const stubs={
'@/files/gandiFiles':`const s=globalThis.__webmSave;export const getFileById=id=>s.files.find(f=>f.id===id);export const currentFiles=()=>s.files;export const freeName=(base,ext,files,place)=>{let n=base,i=2;while(files.some(f=>f.name===n&&f.dataFormat===ext&&f.owner===place.owner&&f.folder===place.folder))n=base+' '+i++;return n;};export const createFile=(name,kind,bytes,place,ext)=>{if(!s.allowed)throw Error('denied');const f={id:'new'+s.files.length,name,kind,body:bytes,owner:place.owner,folder:place.folder,dataFormat:ext};s.files.push(f);return f;};`,
'@/collab/session':`export const canEdit=()=>globalThis.__webmSave.allowed;`,
'@/i18n':`export const t=x=>x;`,
'./exportGifWebm':`export const recordGifWebm=async(snapshot,signal)=>{const s=globalThis.__webmSave;s.records++;await s.recordHook?.();return {arrayBuffer:async()=>{await s.readHook?.();return Uint8Array.from([26,69,223,163]).buffer;}};};`
};
const result=await build({entryPoints:['src/paint/saveGifWebmProject.ts'],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent',plugins:[{name:'webm-boundaries',setup(b){b.onResolve({filter:/.*/},a=>a.path in stubs?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'js'}));}}]});
const {saveGifWebmProject}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
const reset=()=>{s.files=[{id:'gif',name:'clip',dataFormat:'gif',owner:'role',folder:'motion',body:Uint8Array.of(71,73,70)}];s.allowed=s.current=true;s.recordHook=s.readHook=null;s.records=0;return new AbortController();};
const run=c=>saveGifWebmProject('gif',{frames:[]},c.signal,()=>s.current);
test('project WebM uses binary bytes and source location, leaves original untouched',async()=>{const c=reset(),original=s.files[0];const f=await run(c);assert.equal(s.files[0],original);assert.deepEqual(original.body,Uint8Array.of(71,73,70));assert.deepEqual(f.body,Uint8Array.of(26,69,223,163));assert.equal(f.kind,'File');assert.equal(f.dataFormat,'webm');assert.deepEqual([f.owner,f.folder],['role','motion']);});
test('collisions use current source place, ignoring names elsewhere',async()=>{const c=reset();s.files.push({id:'other',name:'clip',dataFormat:'webm',owner:'elsewhere',folder:'motion'});assert.equal((await run(c)).name,'clip');assert.equal((await run(c)).name,'clip 2');});
for(const when of ['before','record','read'])test(`cancellation ${when} never creates WebM`,async()=>{const c=reset();if(when==='before')c.abort(Error('cancel'));else s[when==='record'?'recordHook':'readHook']=()=>c.abort(Error('cancel'));await assert.rejects(()=>run(c),/cancel/);assert.equal(s.files.length,1);if(when==='before')assert.equal(s.records,0);});
for(const change of ['stale','removed','permission'])for(const when of ['before','record','read'])test(`${change} ${when} blocks project save`,async()=>{const c=reset();const mutate=()=>{if(change==='stale')s.current=false;else if(change==='removed')s.files=[];else s.allowed=false;};if(when==='before')mutate();else s[when==='record'?'recordHook':'readHook']=mutate;await assert.rejects(()=>run(c));assert.ok(!s.files.some(f=>f.dataFormat==='webm'));if(when==='before')assert.equal(s.records,0);});
test('actual recorder returns Blob and contains no local-download side effects',async()=>{const source=await readFile('src/paint/exportGifWebm.ts','utf8');assert.match(source,/export const recordGifWebm[\s\S]*Promise<Blob>/);assert.match(source,/return blob;/);assert.doesNotMatch(source,/createObjectURL|revokeObjectURL|\.download\s*=|link\.click/);});
