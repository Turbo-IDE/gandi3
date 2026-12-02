import test from 'node:test';import assert from 'node:assert/strict';import {build} from 'esbuild';import path from 'node:path';
const result=await build({entryPoints:[path.resolve(import.meta.dirname,'../extensionDiscoveryFetch.ts')],bundle:true,platform:'node',format:'esm',write:false});
const api=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
let serial=0;const url=()=>`https://example.com/service/js/f-${serial++}.js`;
test('asset URLs are constrained and source URL display redacts secrets',()=>{
 assert.equal(api.discoveryURL('chunk.js','https://example.com/service/js/main.js'),'https://example.com/service/js/chunk.js');
 for(const value of ['http://example.com/service/js/a.js','https://other.com/service/js/a.js','../private.js','https://name:secret@example.com/service/js/a.js','chunk.js#hash'])assert.throws(()=>api.discoveryURL(value,'https://example.com/service/js/main.js'));
 assert.equal(api.publicDiscoveryURL('https://name:secret@example.com/a.js?token=secret#x'),'https://example.com/a.js');
});
test('fetch streams inert text with omitted credentials, rejected redirects and bounded cached reuse',async()=>{
 let count=0;globalThis.fetch=async(u,options)=>{count++;assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');return new Response('globalThis.__executed=true;',{headers:{'content-type':'text/javascript'}})};globalThis.__executed=false;
 const target=url();assert.equal(await api.fetchDiscoveryText(target),'globalThis.__executed=true;');assert.equal(await api.fetchDiscoveryText(target),'globalThis.__executed=true;');assert.equal(count,1);assert.equal(globalThis.__executed,false);
});
test('declared/decompressed/UTF8/HTML/error responses fail closed without installation',async()=>{
 globalThis.fetch=async()=>new Response('small',{headers:{'content-length':String(api.DISCOVERY_FETCH_LIMITS.fileBytes+1)}});await assert.rejects(api.fetchDiscoveryText(url()),/byte limit/);
 globalThis.fetch=async()=>new Response(new Uint8Array(api.DISCOVERY_FETCH_LIMITS.fileBytes+1));await assert.rejects(api.fetchDiscoveryText(url()),/byte limit/);
 globalThis.fetch=async()=>new Response(new Uint8Array([0xc3,0x28]));await assert.rejects(api.fetchDiscoveryText(url()));
 globalThis.fetch=async()=>new Response('<!DOCTYPE html><html>login');await assert.rejects(api.fetchDiscoveryText(url()),/HTML/);
 globalThis.fetch=async()=>new Response('',{status:403});await assert.rejects(api.fetchDiscoveryText(url()),/HTTP 403/);
});
test('pre-cancelled operations do not reuse cached text or start network',async()=>{
 const controller=new AbortController();controller.abort(new Error('cancelled'));let calls=0;globalThis.fetch=async()=>{calls++;return new Response('code')};await assert.rejects(api.fetchDiscoveryText(url(),undefined,controller.signal),/cancelled/);assert.equal(calls,0);
});
