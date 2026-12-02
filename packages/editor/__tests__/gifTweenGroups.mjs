// Run: node --test __tests__/gifTweenGroups.mjs
// Executes the actual pure TypeScript metadata helper. No GIF pixels, VM, or browser mocks.
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {outputFiles}=await build({entryPoints:[path.join(root,'src/paint/gifTweenGroups.ts')],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {remapGifTweenGroups:remap,gifGroupsAt:at,removeGifGroupMetadata:dissolve,groupsAfterGifSave:afterSave}=await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
const map=(pairs)=>new Map(pairs);
const ids=(n)=>map(Array.from({length:n},(_,i)=>[i,i]));
test('groups contain inserted intermediates, not either tween endpoint',()=>{
 const original=[{id:'outer',frames:[1,2,3]}];
 // Tween between indices 1 and 2 inserts frames at 2,3; existing frames shift right.
 const moved=remap(original,map([[0,0],[1,1],[2,4],[3,5],[4,6]]),[2,3],1);
 const created=[...moved,{id:'inserted',frames:[2,3]}];
 assert.deepEqual(created,[{id:'outer',frames:[1,2,3,4,5]},{id:'inserted',frames:[2,3]}]);
 assert.deepEqual(created[1].frames,[2,3]);
 assert.ok(!created[1].frames.includes(1));assert.ok(!created[1].frames.includes(4));
});
test('duplicate a grouped frame inherits membership and keeps both nested brackets',()=>{
 const groups=[{id:'outer',frames:[1,2,3,4]},{id:'inner',frames:[2,3]}];
 const out=remap(groups,map([[0,0],[1,1],[2,2],[3,4],[4,5],[5,6]]),[3],2);
 assert.deepEqual(out,[{id:'outer',frames:[1,2,3,4,5]},{id:'inner',frames:[2,3,4]}]);
 assert.deepEqual(groups,[{id:'outer',frames:[1,2,3,4]},{id:'inner',frames:[2,3]}]);
});
test('duplicate outside a group shifts indices without extending membership',()=>{
 assert.deepEqual(remap([{id:'g',frames:[2,3]}],map([[0,0],[1,2],[2,3],[3,4]]),[1],0),[{id:'g',frames:[3,4]}]);
});
test('moving members inside the same contiguous bracket keeps sorted unique membership',()=>{
 assert.deepEqual(remap([{id:'g',frames:[1,2,3]}],map([[0,0],[1,3],[2,1],[3,2],[4,4]])),[{id:'g',frames:[1,2,3]}]);
});
test('moving a member out dissolves only the now-discontiguous bracket',()=>{
 assert.deepEqual(remap([{id:'outer',frames:[1,2,3,4]},{id:'inner',frames:[2,3]}],map([[0,0],[1,1],[2,4],[3,2],[4,3],[5,5]])),[{id:'outer',frames:[1,2,3,4]}]);
});
test('deleting a member shrinks brackets and clears empty groups without adding endpoints',()=>{
 const groups=[{id:'outer',frames:[1,2,3]},{id:'only',frames:[2]}];
 assert.deepEqual(remap(groups,map([[0,0],[1,1],[3,2],[4,3]])),[{id:'outer',frames:[1,2]}]);
});
test('delete group index mapping leaves both original endpoints',()=>{
 // Original endpoint0, intermediate1/2/3, endpoint4. Editor deletes member indices.
 const group={id:'g',frames:[1,2,3]};
 const survivors=[0,1,2,3,4].filter(i=>!group.frames.includes(i));
 assert.deepEqual(survivors,[0,4]);
 assert.deepEqual(remap([group],map(survivors.map((from,to)=>[from,to]))),[]);
});
test('nested group lookup orders outer to inner and returns none at endpoint',()=>{
 const groups=[{id:'inner',frames:[2,3]},{id:'outer',frames:[1,2,3,4]}];
 assert.deepEqual(at(groups,2).map(g=>g.id),['outer','inner']);
 assert.deepEqual(at(groups,0),[]);assert.deepEqual(at(groups,4).map(g=>g.id),['outer']);
});
test('dissolve removes only requested session metadata, leaving nested children untouched',()=>{
 const groups=[{id:'outer',frames:[1,2,3]},{id:'inner',frames:[2]}];
 assert.deepEqual(dissolve(groups,'outer'),[{id:'inner',frames:[2]}]);
 assert.deepEqual(dissolve(groups,'missing'),groups);assert.equal(groups.length,2);
});
test('failed/cancelled saves or exports must keep metadata; only successful original save clears',()=>{
 const groups=[{id:'g',frames:[1,2]}];
 assert.equal(afterSave(groups,false),groups);
 assert.deepEqual(afterSave(groups,true),[]);assert.equal(groups.length,1);
});
test('remap deduplicates inherited indices and preserves ID',()=>{
 assert.deepEqual(remap([{id:'g',frames:[1,2]}],ids(4),[2,2],1),[{id:'g',frames:[1,2]}]);
});
