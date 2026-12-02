// Actual Monaco synchronous events, alternative versions and tracked ranges in jsdom.
// Run: node src/codemode/__tests__/nativeCrossConsumedMove.mjs
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';
const dom = new JSDOM('<!doctype html><html><body></body></html>', {url:'http://localhost/'});
for (const key of ['window','document','navigator','HTMLElement','HTMLCanvasElement','MutationObserver'])
    Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true,writable:true});
window.matchMedia = () => ({matches:false,addEventListener(){},removeEventListener(){}});
const result = await build({stdin:{contents:"export * from 'monaco-editor/esm/vs/editor/editor.api.js'",resolveDir:process.cwd()},
    bundle:true,format:'esm',platform:'browser',write:false,logLevel:'silent',loader:{'.css':'empty'}});
const monaco = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
globalThis.__nativeCrossMoveMonaco = monaco;
try {await import('./crossPageMoveDoc.mjs');}
catch (error) {console.error(error.stack);process.exit(1);}
delete globalThis.__nativeCrossMoveMonaco;
dom.window.close();
console.log('nativeCrossConsumedMove: native branched reporter/consumed boolean and deferred failure history passed');
process.exit(0);
