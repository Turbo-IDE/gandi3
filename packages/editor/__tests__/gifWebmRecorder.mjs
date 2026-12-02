// Actual recorder function with deterministic canvas/MediaRecorder/timer boundaries.
import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
const state={modes:[],attempts:[],holds:[],stops:0,now:0,signal:null};
const realPerf=globalThis.performance;
Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>state.now}});
globalThis.window={setTimeout:(fn,ms)=>{const entry={active:true};if(ms<5000){state.holds.push(ms);queueMicrotask(()=>{if(entry.active){state.now+=ms;fn();}});}return entry;},clearTimeout:e=>{if(e)e.active=false;}};
class Canvas {getContext(){return {putImageData(){state.now+=2;},fillRect(){},drawImage(){},fillStyle:''};}captureStream(){const track={requestFrame(){assert.equal(state.attempts.at(-1).started,true);state.attempts.at(-1).frames++;},stop(){state.stops++;}};return {getVideoTracks:()=>[track],getTracks:()=>[track]};}}
globalThis.HTMLCanvasElement=Canvas;globalThis.document={createElement:()=>new Canvas()};
const header=Uint8Array.from([0x1a,0x45,0xdf,0xa3,0x80,0x18,0x53,0x80,0x67,0xff,0x15,0x49,0xa9,0x66,0x80]);
const valid=Uint8Array.from([...header,0x1f,0x43,0xb6,0x75,0x86,0xa3,0x84,0x81,0,0,0]);
globalThis.MediaRecorder=class {static isTypeSupported(x){return /vp[89]/.test(x);}constructor(stream,{mimeType}){this.state='inactive';this.mode=state.modes.shift()??'valid';this.entry={mimeType,started:false,frames:0};state.attempts.push(this.entry);}start(){this.state='recording';queueMicrotask(()=>{if(this.mode==='error'){this.state='inactive';this.onerror?.({error:new Error('cold encoder failed')});return;}this.entry.started=true;this.onstart?.();if(this.mode==='abort')state.signal.abort(new DOMException('cancelled','AbortError'));});}stop(){this.state='inactive';queueMicrotask(()=>{this.ondataavailable?.({data:new Blob([this.mode==='header'?header:valid])});this.onstop?.();});}};
const result=await build({entryPoints:['src/paint/exportGifWebm.ts'],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent',plugins:[{name:'recorder-boundaries',setup(b){b.onResolve({filter:/^@\/i18n$/},()=>({path:'i18n',namespace:'stub'}));b.onResolve({filter:/^\.\/webmDuration$/},()=>({path:'duration',namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:a.path==='i18n'?`export const t=(s,o)=>s.replace('{detail}',o?.detail??'');`:`export const withWebmDuration=async(blob,ms)=>{globalThis.__duration=ms;return blob;};`,loader:'js'}));}}]});
const {recordGifWebm}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
const doc={width:840,height:680,repeat:0,frames:[40,50,40,40,40,40,40,40].map(delayMs=>({delayMs,image:{width:840,height:680}}))};
function reset(modes){state.modes=[...modes];state.attempts=[];state.holds=[];state.stops=0;state.now=0;state.signal=new AbortController();}
test('cold header-only VP9 is rejected and VP8 retry records actual blocks',async()=>{reset(['header','valid']);const blob=await recordGifWebm(doc,state.signal.signal);assert.ok(blob.size>header.length);assert.equal(state.attempts.length,2);assert.match(state.attempts[0].mimeType,/vp9/);assert.match(state.attempts[1].mimeType,/vp8/);assert.equal(state.stops,2);assert.equal(globalThis.__duration,330);assert.ok(state.attempts.every(a=>a.frames===9));});
test('short frames retain minimum complete holds despite painting startup work',async()=>{reset(['valid']);await recordGifWebm(doc,state.signal.signal);assert.deepEqual(state.holds,[40,50,40,40,40,40,40,40,40]);assert.equal(state.stops,1);});
test('start event encoder error retries and preserves underlying error if all fail',async()=>{reset(['error','error']);await assert.rejects(recordGifWebm(doc,state.signal.signal),/cold encoder failed/);assert.equal(state.stops,2);assert.equal(state.attempts.length,2);});
test('cancellation during start does not retry encoder and releases stream',async()=>{reset(['abort','valid']);await assert.rejects(recordGifWebm(doc,state.signal.signal),e=>e.name==='AbortError');assert.equal(state.attempts.length,1);assert.equal(state.stops,1);});
test('invalid dimensions are rejected before stream or encoder is created',async()=>{reset(['valid']);await assert.rejects(recordGifWebm({...doc,width:0},state.signal.signal),/尺寸/);assert.equal(state.attempts.length,0);});
test.after(()=>{Object.defineProperty(globalThis,'performance',{configurable:true,value:realPerf});});
