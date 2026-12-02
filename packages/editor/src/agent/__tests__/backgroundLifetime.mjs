import assert from 'node:assert/strict';
import {build} from 'esbuild';
const b=await build({stdin:{contents:`export {BackgroundStage} from './src/runner/host';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {BackgroundStage}=await import('data:text/javascript;base64,'+Buffer.from(b.outputFiles[0].contents).toString('base64'));
const listeners=new Set(), frames=[];globalThis.location={origin:'http://test.local'};
globalThis.window={addEventListener(_,fn){listeners.add(fn);},removeEventListener(_,fn){listeners.delete(fn);},setTimeout,clearTimeout};
globalThis.document={createElement(){const frame={style:{},setAttribute(){},contentWindow:{postMessage(){throw Error('cancelled save must not post');}},remove(){frame.removed=true;}};frames.push(frame);return frame;},body:{appendChild(frame){queueMicrotask(()=>{for(const fn of [...listeners])fn({source:frame.contentWindow,origin:location.origin,data:{gandiRunner:1,ready:true}});});}}};
let release,entered;const enteredPromise=new Promise(r=>entered=r);
const stage=new BackgroundStage({version:()=>1,save(){entered();return new Promise(r=>release=r);}});
const controller=new AbortController();const operation={signal:controller.signal,check(){if(controller.signal.aborted)throw Error('cancelled');}};
const pending=stage.run({frames:2},operation);await enteredPromise;controller.abort();release(new ArrayBuffer(0));await assert.rejects(pending,/cancelled/);
assert.equal(stage.status().open,false);assert.equal(stage.status().loaded,false);assert.equal(listeners.size,0);
// An unresolved save must release the queue on dispose, without needing the save to eventually resolve.
const hanging=new BackgroundStage({version:()=>1,save(){return new Promise(()=>{});}});const h=hanging.run({frames:2});await new Promise(r=>setTimeout(r,0));hanging.dispose();await assert.rejects(h,e=>e.code==='E_RUNNER_CLOSED');assert.equal(hanging.status().open,false);
console.log('Background cancellation cannot post/reopen or leave listeners, and unresolved serialization releases the queue');
