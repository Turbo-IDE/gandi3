import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {EventEmitter} from 'node:events';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const vm = new EventEmitter(); globalThis.__testVm = vm;
const nodes = []; globalThis.__askNodes = nodes;
const {outputFiles} = await build({stdin: {contents: `export * from './src/agent/operation'; export * from './src/ui/ask';`, resolveDir: root},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', jsx: 'automatic',
    plugins: [{name: 'test-dependencies', setup(b) {
        b.onResolve({filter: /^(?:@\/vm\/engine|@\/i18n|react-dom\/client|\.\/ConfirmDialog)$/}, a => ({path: a.path, namespace: 'stub'}));
        b.onLoad({filter: /.*/, namespace: 'stub'}, a => ({contents:
            a.path === '@/vm/engine' ? 'export const engine={vm:globalThis.__testVm};' :
            a.path === '@/i18n' ? 'export const t=x=>x;' :
            a.path === 'react-dom/client' ? 'export const createRoot=()=>({render:node=>globalThis.__askNodes.push(node)});' :
            'export default function ConfirmDialog(){}'}));
    }}]});
globalThis.document = new JSDOM('<body></body>').window.document;
const api = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const op = api.createOperation(); let later = false;
const waiting = api.operationWait(new Promise(r => {globalThis.__complete=r;}), op);
vm.emit('PROJECT_LOADING'); assert.throws(()=>op.check(),{code:'E_PROJECT_CHANGED'});
await assert.rejects(waiting,{code:'E_CANCELLED'}); globalThis.__complete(true);
vm.emit('PROJECT_LOADED'); const next=api.createOperation(); next.check();
const a=new AbortController(); const first=api.ask({title:'first',signal:a.signal});
const second=api.ask({title:'second'}); assert.equal(nodes.at(-1).props.title,'first');
a.abort(); assert.equal(await first,false); assert.equal(nodes.at(-1).props.title,'second');
nodes.at(-1).props.onOk(); assert.equal(await second,true);
const third=api.ask({title:'third',signal:next.signal}); const cancelWait=api.operationWait(third,next);
next.cancel(); await assert.rejects(cancelWait,{code:'E_CANCELLED'}); assert.equal(await third,false);
assert.equal(nodes.at(-1),null); op.dispose();next.dispose();
console.log('Operation epoch/loading/cancel and FIFO approval isolation passed');
