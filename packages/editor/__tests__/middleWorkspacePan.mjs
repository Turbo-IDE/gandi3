import assert from 'node:assert/strict';
import test from 'node:test';
import {build} from 'esbuild';
import fs from 'node:fs';
const result=await build({entryPoints:[new URL('../src/quickadd/middleWorkspacePan.ts',import.meta.url).pathname.replace(/^\/([A-Z]:)/,'$1')],bundle:true,platform:'node',format:'esm',write:false});
const {installMiddleWorkspacePan}=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'));
// Explicit event/clock/scrollbar boundaries. Only the production gesture implementation runs.
class Events {
 listeners=new Map();
 addEventListener(type,listener){const items=this.listeners.get(type)??[];items.push(listener);this.listeners.set(type,items);}
 removeEventListener(type,listener){this.listeners.set(type,(this.listeners.get(type)??[]).filter(one=>one!==listener));}
 fire(type,props={}){const event={button:1,buttons:4,clientX:100,clientY:100,preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;},...props};for(const fn of [...this.listeners.get(type)??[]]){fn(event);if(event.stopped)break;}return event;}
}
const fixture=()=>{
 const document=new Events(),window=new Events();let timer=0;const timers=new Map();window.setTimeout=fn=>{timers.set(++timer,fn);return timer;};window.clearTimeout=id=>timers.delete(id);window.tick=()=>{for(const fn of [...timers.values()])fn();timers.clear();};
 const classes=new Set(),injection={};const host={isConnected:true,contains:one=>one===injection,classList:{add:c=>classes.add(c),remove:c=>classes.delete(c)}};
 const scrolls=[],clicks=[];let pans=0,resizes=0;const metrics={contentLeft:-500,contentTop:-400,contentWidth:1600,contentHeight:1400,viewWidth:800,viewHeight:600};const ws={scrollX:-100,scrollY:-80,scale:2,options:{readOnly:true},getInjectionDiv:()=>injection,getMetrics:()=>metrics,scrollbar:{resize:()=>resizes++,set:(x,y)=>scrolls.push([x,y])}};
 const block={kind:'block'},blank={kind:'blank'},frame={kind:'frame'},foreign={kind:'foreign'};let eligible=true;
 const off=installMiddleWorkspacePan({document,window,resolve:target=>target===foreign?null:target?{host,ws}:null,canClick:()=>eligible,onClick:(...args)=>clicks.push(args),onPanStart:()=>pans++});
 const down=(target=block,props={})=>document.fire('mousedown',{target,...props});const move=(x,y,props={})=>document.fire('mousemove',{target:block,clientX:x,clientY:y,...props});const up=(x=100,y=100,props={})=>document.fire('mouseup',{target:block,clientX:x,clientY:y,...props});
 return {document,window,classes,host,ws,metrics,scrolls,clicks,block,blank,frame,foreign,off,down,move,up,setEligible:v=>eligible=v,get pans(){return pans;},get resizes(){return resizes;},get timerCount(){return timers.size;}};
};
test('middle press on a block captures before Blockly, but opens only on short release',()=>{const f=fixture();const event=f.down();assert.equal(event.prevented,true);assert.equal(event.stopped,true);assert.equal(f.clicks.length,0);f.up();assert.equal(f.clicks.length,1);assert.equal(f.clicks[0][0],f.ws);assert.deepEqual(f.clicks[0].slice(1,3),[100,100]);assert.equal(f.timerCount,0);f.off();});
for(const kind of ['blank','frame'])test(`short middle click on ${kind} retains quick-add`,()=>{const f=fixture();f.down(f[kind]);f.up();assert.equal(f.clicks.length,1);assert.equal(f.pans,0);f.off();});
test('middle movement on a block pans CSS pixels at any zoom without a quick-add popup',()=>{const f=fixture();f.down();f.move(130,120);assert.equal(f.resizes,1);assert.equal(f.pans,1);assert.equal(f.classes.has('is-middle-panning'),true);assert.deepEqual(f.scrolls[0],[570,460]);f.up(130,120);assert.equal(f.clicks.length,0);assert.equal(f.classes.size,0);f.off();});
test('hold without movement enters pan mode and never opens input on release',()=>{const f=fixture();f.down();f.window.tick();assert.equal(f.pans,1);f.up();assert.equal(f.clicks.length,0);assert.equal(f.classes.size,0);f.off();});
test('sub-threshold movement remains a click at the original pointer position',()=>{const f=fixture();f.down();f.move(102,101);f.up(102,101);assert.equal(f.scrolls.length,0);assert.equal(f.clicks.length,1);assert.deepEqual(f.clicks[0].slice(1,3),[100,100]);f.off();});
test('release displacement detects a drag even when no mousemove was dispatched',()=>{const f=fixture();f.down();f.up(120,115);assert.equal(f.clicks.length,0);assert.deepEqual(f.scrolls[0],[580,465]);f.off();});
test('configured non-middle quick-add binding does not disable middle panning or open input',()=>{const f=fixture();f.setEligible(false);f.down();f.up();assert.equal(f.clicks.length,0);f.down();f.move(110,100);f.up(110,100);assert.equal(f.pans,1);assert.equal(f.clicks.length,0);f.off();});
test('left and right presses are left to their existing handlers',()=>{const f=fixture();for(const button of [0,2]){const e=f.down(f.block,{button});assert.equal(e.prevented,undefined);assert.equal(e.stopped,undefined);}assert.equal(f.timerCount,0);f.off();});
test('foreign surfaces such as flyouts/widgets are not captured',()=>{const f=fixture();const e=f.down(f.foreign);assert.equal(e.prevented,undefined);assert.equal(f.timerCount,0);f.off();});
test('lost middle-button state cancels instead of opening input',()=>{const f=fixture();f.down();f.move(110,100,{buttons:0});f.up();assert.equal(f.clicks.length,0);assert.equal(f.pans,0);assert.equal(f.timerCount,0);f.off();});
for(const cancel of ['blur','hidden','detach','dispose'])test(`${cancel} restores cursor class and cancels pending click`,()=>{const f=fixture();f.down();f.move(110,100);if(cancel==='blur')f.window.fire('blur');if(cancel==='hidden'){f.document.hidden=true;f.document.fire('visibilitychange');}if(cancel==='detach'){f.host.isConnected=false;f.move(120,100);}if(cancel==='dispose')f.off();f.up();assert.equal(f.classes.size,0);assert.equal(f.clicks.length,0);assert.equal(f.timerCount,0);f.off();});
test('auxclick is suppressed only on an eligible workspace surface',()=>{const f=fixture();assert.equal(f.document.fire('auxclick',{target:f.block}).prevented,true);assert.equal(f.document.fire('auxclick',{target:f.foreign}).prevented,undefined);f.off();});
test('native workspace bounds clamp extremely distant pointer movement',()=>{const f=fixture();f.down();f.move(9999,-9999);assert.deepEqual(f.scrolls[0],[0,800]);f.up(9999,-9999);f.off();});
test('pan origin is captured after native scrollbar resize normalizes scroll state',()=>{const f=fixture();f.ws.scrollbar.resize=()=>{f.ws.scrollX=-200;f.ws.scrollY=-160;};f.down();f.move(110,105);assert.deepEqual(f.scrolls[0],[690,555]);f.up(110,105);f.off();});
test('integration routes middle separately while retaining non-middle blank-only binding',()=>{const source=fs.readFileSync(new URL('../src/quickadd/QuickAdd.tsx',import.meta.url),'utf8');assert.match(source,/installMiddleWorkspacePan\(\{/);assert.match(source,/if \(e\.button === 1 \|\| !matchMouse/);assert.match(source,/onClick: open/);assert.match(source,/onPanStart: \(\) => setSession\(null\)/);assert.match(source,/offMiddle\(\)/);assert.match(source,/ws\?\.getInjectionDiv\?\.\(\)\?\.contains\(element\)/);});
