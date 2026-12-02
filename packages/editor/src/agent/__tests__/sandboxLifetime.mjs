import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle=await build({stdin:{contents:`export {runSandboxScript} from './src/agent/sandbox/host'; export {VirtualFiles} from './src/agent/virtualFiles';`,resolveDir:process.cwd(),loader:'ts'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
const {runSandboxScript,VirtualFiles}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const files=new VirtualFiles(()=>[{id:'script',path:'/自动化/scripts/lifetime.js',kind:'script',get:()=> 'async function main() {}'}]);
const rev=(await files.read('script')).rev;
let approval, pending, fetched=0,cancelled=0;
globalThis.location={origin:'http://127.0.0.1:5180'};
const oldFetch=globalThis.fetch;
globalThis.fetch=async()=>{fetched++;throw Error('fetch must not happen');};
const controller=new AbortController();
const operation={signal:controller.signal,check(){if(controller.signal.aborted)throw Error('cancelled');},cancel(){cancelled++;controller.abort();}};
try {
  const result=await runSandboxScript(files,async()=>({}),()=>new Promise(resolve=>approval=resolve),{path:'/自动化/scripts/lifetime.js',expectedRev:rev},async(_,__,call)=>{
    pending=call('net.request',{url:'https://example.test/data'}).then(()=>null,error=>error);
    await new Promise(resolve=>setImmediate(resolve));
    return {ok:false,error:{code:'E_TIMEOUT',message:'test timeout'}};
  },undefined,operation);
  assert.equal(result.ok,false);assert.equal(cancelled,1);
  approval(true);assert(await pending);assert.equal(fetched,0,'Late approval after failed runner never fetches');
  console.log('Sandbox execution lifetime blocks pending network approval after runner failure');
} finally {globalThis.fetch=oldFetch;}
