/* Read-only role media must not create protected collaboration records.
 * Run: node src/files/__tests__/mediaPermissions.mjs
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import * as Y from 'yjs';
const here=path.dirname(fileURLToPath(import.meta.url));
const result=await build({entryPoints:[path.join(here,'../../collab/sync/media.ts')],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent',plugins:[{name:'test-dependencies',setup(b){
 b.onResolve({filter:/^\.\/engine$/},()=>({path:'engine',namespace:'stub'}));
 b.onResolve({filter:/^yjs$/},()=>({path:'yjs',namespace:'stub'}));
 b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:a.path==='engine'?'export const LOCAL = "local-test";':'export const Map=globalThis.__testY.Map;',loader:'js'}));
}}]});
globalThis.__testY=Y;
globalThis.window={setTimeout,clearTimeout};
const M=await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);
const doc=new Y.Doc(); let updates=0; doc.on('update',()=>updates++);
const initial={tracks:[],tempo:120}; const received=[]; let readonly=true;
const session=M.openScore(doc,'sound-id',initial,s=>received.push(s),()=>readonly);
assert.equal(updates,0); assert.equal(doc.getMap('score').has('sound-id'),false);
session.push(initial); assert.equal(updates,0);
console.log('ok   readonly open/push creates no protected records');
const paint=M.openPaint(doc,'costume-id',{children:[],rotationCentre:{x:0,y:0}},()=>{},()=>true);
assert.equal(doc.getMap('paint').has('costume-id'),false);assert.equal(updates,0);paint.close();
console.log('ok   readonly paint open creates no protected costume record');
const map=new Y.Map();doc.getMap('score').set('sound-id',map);map.set('_meta',{tracks:[],tempo:140});
await Promise.resolve();await Promise.resolve();
assert(received.length>0,'readonly viewer attaches when authorized peer creates record');
console.log('ok   readonly viewer attaches to later remote record');
session.close();const count=received.length;map.set('_meta',{tracks:[],tempo:150});await Promise.resolve();await Promise.resolve();assert.equal(received.length,count);
console.log('ok   close removes remote subscriptions');
const second=M.openScore(doc,'new-sound',initial,()=>{},()=>readonly); readonly=false;second.push(initial);
assert.equal(doc.getMap('score').has('new-sound'),true);second.close();
console.log('ok   granted permission initializes on next push');
delete globalThis.__testY;delete globalThis.window;doc.destroy();console.log('\n5/5 passed');
