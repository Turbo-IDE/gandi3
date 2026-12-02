/* Run: node src/files/__tests__/gifUploadPreservation.mjs
 * Executes actual uploadInto and vm/upload. VM/storage/tree/code-file UI boundaries
 * are mocked; verifies that animated GIFs and mp4/webm are routed to costumes with their
 * original bytes (one moving costume each), and the batch undo. Not GIF decoding or playback.
 */
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const here=path.dirname(fileURLToPath(import.meta.url));
const s={files:new Map(),costumes:[],undo:[],errors:[],allowed:true,seq:0};
globalThis.__gifUploadTest=s;
globalThis.FileReader=class { readAsText(f){f.text().then(v=>{this.result=v;this.onload();});} readAsArrayBuffer(f){f.arrayBuffer().then(v=>{this.result=v;this.onload();});} };
const common=`const s=globalThis.__gifUploadTest;`;
const gf=common+`
export const currentFiles=()=>[...s.files.values()];
export const freeName=(base,ext,files,place)=>{let n=base,i=2;while(files.some(f=>f.name===n&&f.dataFormat===ext&&f.owner===place.owner&&f.folder===place.folder))n=base+' '+i++;return n;};
export const createFile=(name,kind,body,place,ext)=>{if(!s.allowed)throw new Error('edit.code denied');const f={id:'f'+ ++s.seq,name,dataFormat:ext,body:new Uint8Array(body),...place};s.files.set(f.id,f);return f;};
export const getFileById=id=>s.files.get(id);export const deleteFile=id=>s.files.delete(id);
export const snapshotFile=id=>s.files.get(id)||null;export const restoreFile=f=>s.files.set(f.id,f);`;
const engine=common+`const role={id:'role',isStage:false,getName:()=> 'Sprite',sprite:{costumes:s.costumes,sounds:[]},deleteCostume:i=>s.costumes.splice(i,1)};
const stage={id:'stage',isStage:true,getName:()=> 'Stage',sprite:{costumes:[],sounds:[]}};
export const targetById=id=>id==='role'?role:id==='stage'?stage:null;
export const engine={stageWidth:480,stageHeight:360,storage:{AssetType:{ImageVector:'svg',ImageBitmap:'png'},createAsset:(type,ext,data)=>({assetId:'asset'+ ++s.seq,data})},vm:{editingTarget:role,runtime:{targets:[stage,role]},addCostume:async(md5,item,id)=>{s.costumes.push({...item,id:'c'+ ++s.seq});},emitTargetsUpdate:()=>{}}};`;
const tree=String.raw`export const normalizePath=p=>p.replace(/^\/+|\/+$/g,'');export const placeIn=(id,folder)=>id==='stage'&&!folder?{}:{owner:id,folder};export const ensureFolder=()=>{};export const holdProblem=()=>null;export const notifyTreeChanged=()=>{};`;
const stubs={
'scratch-svg-renderer':`export const sanitizeSvg={sanitizeByteStream:b=>b};`,
'./engine':engine,'@/vm/engine':engine,'./tree':tree,'@/vm/tree':tree,
'@/files/gandiFiles':gf,
'@/ui/askChoice':`export const askChoice=async()=> 'raw';`,
'@/i18n':`export const t=(x)=>x;`,
'@/vm/sprites':`export const deleteSprite=()=>{};export const isModuleName=()=>false;`,
'@/files/uploadCheck':`export const checkUploadSizes=async f=>f;`,
'@/collab/session':common+`export const canEdit=()=>s.allowed;`,
'@/ui/toast':common+`export const toast={error:e=>s.errors.push(e),warn:()=>{}};`,
'./useCodeFiles':`import {createFile} from '@/files/gandiFiles';export const uploadCodeFiles=async(files,place)=>{const made=[];for(const f of files){try {const ext=f.name.split('.').pop().toLowerCase();const name=f.name.replace(/\.[^.]+$/,'');made.push(createFile(name,'File',new Uint8Array(await f.arrayBuffer()),place,ext).id);}catch(e){globalThis.__gifUploadTest.errors.push(e.message);}}return {made,replaced:[]};};`,
'./treePlace':`export const currentStageId=()=> 'stage';`,
'./treeSelection':`export const keyOf={asset:(...x)=>x,code:x=>x,sprite:x=>x};export const requestFocus=()=>{};`,
'./treeUndo':common+`export const push=x=>s.undo.push(x);`
};
const result=await build({stdin:{contents:`export * from './src/vm/upload.ts';export * from './src/panels/sprites/uploadInto.ts';`,resolveDir:path.resolve(here,'../../..'),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent',plugins:[{name:'gif-boundaries',setup(b){b.onResolve({filter:/.*/},a=>a.path in stubs?{path:a.path,namespace:'stub'}:undefined);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'js'}));}}]});
const M=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
// 最小的真 GIF：1×1，两帧（每帧：图像描述 + LZW 最小码长 + 一个数据子块 + 结束）。不用解码，只走块结构。
const frame=[44,0,0,0,0,1,0,1,0,0,2,2,76,1,0];
const bytes=new Uint8Array([71,73,70,56,57,97,1,0,1,0,0,0,0,...frame,...frame,59]);
const still=new Uint8Array([71,73,70,56,57,97,1,0,1,0,0,0,0,...frame,59]);
const file=(name,type='image/gif',body=bytes)=>new File([body],name,{type});
let count=0;const test=async(n,fn)=>{await fn();++count;console.log('ok   '+n);};
const reset=()=>{s.files.clear();s.costumes.length=s.undo.length=s.errors.length=0;s.allowed=true;};
for(const [name,type] of [['animation.gif','image/gif'],['ONE.GIF',''],['clip.mp4','video/mp4'],['clip.webm',''],['mime-only.bin','video/webm']])await test(`${name}/${type} is a costume, not a file`,()=>assert.equal(M.uploadKindOf(file(name,type)),'image'));
await test('other video formats stay ordinary files',()=>{assert.equal(M.uploadKindOf(file('a.mov','video/quicktime')),'file');assert.equal(M.uploadKindOf(file('a.avi','')),'file');});
await test('static PNG/SVG and audio classifications unchanged',()=>{assert.equal(M.uploadKindOf(file('a.png','image/png')),'image');assert.equal(M.uploadKindOf(file('a.svg','image/svg+xml')),'image');assert.equal(M.uploadKindOf(file('a.wav','audio/wav')),'sound');});
await test('gifInfo walks blocks without decoding: size and whether it moves',async()=>{const m=await M.parseMediaCostume(file('a.gif'));assert.equal(m.dataFormat,'gif');assert.equal(await M.parseMediaCostume(file('one.gif','image/gif',still)),null);assert.equal(await M.parseMediaCostume(file('cut.gif','image/gif',bytes.slice(0,20))),null);assert.equal(await M.parseMediaCostume(file('a.png','image/png')),null);});
await test('animated GIF tree upload becomes one costume with the original bytes and one-step undo/redo',async()=>{reset();await M.uploadInto([file('animated.gif')],{containerId:'role',folder:''},{reveal:()=>{}});assert.equal(s.files.size,0);assert.equal(s.costumes.length,1);const c=s.costumes[0];assert.equal(c.dataFormat,'gif');assert.equal(c.name,'animated');assert.deepEqual(new Uint8Array(c.asset.data),bytes);assert.equal(c.bitmapResolution,1);assert.equal(c.rotationCenterX,0.5);assert.equal(c.rotationCenterY,0.5);assert.match(c.md5,/\.gif$/);assert.equal(s.undo.length,1);s.undo[0].undo();assert.equal(s.costumes.length,0);await s.undo[0].redo();assert.equal(s.costumes.length,1);assert.equal(s.costumes[0].dataFormat,'gif');});
await test('MIME-only GIF is still recognised by its bytes',async()=>{reset();await M.uploadInto([file('mime-only.png','image/gif')],{containerId:'role',folder:''},{reveal:()=>{}});assert.equal(s.costumes.length,1);assert.equal(s.costumes[0].dataFormat,'gif');assert.equal(s.costumes[0].name,'mime-only');assert.equal(s.files.size,0);});
await test('explicit costume upload keeps the GIF a GIF instead of a first-frame PNG',async()=>{reset();assert.equal(await M.uploadCostume(file('clip.gif'),'role'),'clip');assert.equal(s.files.size,0);assert.equal(s.costumes.length,1);assert.equal(s.costumes[0].dataFormat,'gif');assert.deepEqual(new Uint8Array(s.costumes[0].asset.data),bytes);});
await test('mixed SVG and GIF batch adds two costumes, no files, one undo',async()=>{reset();await M.uploadInto([file('still.svg','image/svg+xml',new TextEncoder().encode('<svg/>')),file('motion.gif')],{containerId:'role',folder:''},{reveal:()=>{}});assert.deepEqual(s.costumes.map(c=>c.dataFormat),['svg','gif']);assert.equal(s.files.size,0);assert.equal(s.undo.length,1);s.undo[0].undo();assert.equal(s.costumes.length,0);await s.undo[0].redo();assert.equal(s.costumes.length,2);});
console.log(`\n${count}/${count} passed`);delete globalThis.__gifUploadTest;
