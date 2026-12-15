import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {build} from 'esbuild';
const root=path.resolve(import.meta.dirname,'../../..');
let state={vm:{extensionManager:{_loadedExtensions:new Map(),_officialExtensionInfo:{},_customExtensionInfo:{}},runtime:{_blockInfo:[]}}};
globalThis.__discoveryEngine=state;globalThis.__discoveryServices=[];globalThis.__discoveryBuiltin=[{id:'pen',name:'Pen',description:'Draw with a pen',tag:'scratch'}];globalThis.__discoveryCCW={};
const out=await build({entryPoints:[path.join(root,'src/agent/extensionDiscovery.ts')],bundle:true,platform:'node',format:'esm',write:false,define:{'import.meta.env.VITE_GANDI_MARKETPLACE_LOOKUP':'"https://market.example.test/extensions/{id}"','import.meta.env.VITE_GANDI_MARKETPLACE_PAGE':'"https://market.example.test/extension/{id}"'},plugins:[{name:'fixtures',setup(b){b.onResolve({filter:/^@\/(extensions\/(catalogue|services)|vm\/engine)$/},args=>({path:args.path,namespace:'fixture'}));b.onResolve({filter:/virtualFiles$/},()=>({path:'virtualFiles',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path.includes('catalogue')?'export const BUILTIN=globalThis.__discoveryBuiltin;export const CCW_DEPENDENT_EXTENSIONS=globalThis.__discoveryCCW??{};':args.path.includes('services')?'export const serviceURLs=()=>globalThis.__discoveryServices;':args.path.includes('engine')?'export const engine=globalThis.__discoveryEngine;':'export class FileError extends Error {constructor(code,message){super(message);this.code=code}}',loader:'js'}));}}]});
const api=await import('data:text/javascript;base64,'+Buffer.from(out.outputFiles[0].contents).toString('base64'));
globalThis.fetch=async()=>{throw new Error('Offline fixture; network not allowed')};
const beforeFetch=globalThis.fetch;
const registry=(id,description,l10n={})=>({info:{extensionId:id,name:id,description,tags:['gandi']},l10n});
test('multilingual introductions, alias grounding, paging and unknown semantics',async()=>{
 state.vm.extensionManager._officialExtensionInfo={GandiKamera:registry('GandiKamera','camera.description',{'zh-cn':{'camera.description':'开放世界横版闯关相机'},en:{'camera.description':'Camera for open-world games'}}),other:registry('other','speech voice')};
 let result=await api.discoverExtensions({query:'open-world',searchIn:'introduction'});assert.equal(result.total,1);assert.equal(result.extensions[0].extensionId,'GandiKamera');assert.equal(result.extensions[0].description,'开放世界横版闯关相机');
 result=await api.discoverExtensions({query:'ＣＡＭＥＲＡ'});assert.equal(result.extensions[0].extensionId,'GandiKamera');assert.equal(result.catalogue.complete,false);
 result=await api.discoverExtensions({limit:1});assert.equal(result.count,1);assert.equal(result.total,3);assert.equal(result.nextOffset,1);assert.equal((await api.discoverExtensions({limit:1,offset:1})).count,1);
 delete state.vm.extensionManager._officialExtensionInfo.GandiKamera;assert.equal((await api.discoverExtensions({query:'camera'})).total,0);assert.equal((await api.discoverExtension('GandiKamera')).unknown,true);
});
test('metadata getters and lazy service loaders are never invoked',async()=>{
 let calls=0;const tags=['ok'];Object.defineProperty(tags,'0',{get(){calls++;throw Error('getter')}});const entry={info:{extensionId:'safe',name:'safe',tags},l10n:{}};Object.defineProperty(entry.info,'description',{get(){calls++;throw Error('getter')}});Object.defineProperty(entry,'Extension',{get(){calls++;throw Error('factory')}});state.vm.extensionManager._officialExtensionInfo={safe:entry};state.vm.extensionManager.loadGandiExternalExtensionServers=()=>{calls++;throw Error('loader')};
 const result=await api.discoverExtensions();assert.ok(result.extensions.some(x=>x.extensionId==='safe'));assert.equal(calls,0);
});
test('CCW-dependent official ids are hidden by default but remain registered',async()=>{
 globalThis.__discoveryCCW.CCWData='cloud DB via ccwAPI hosts.cloudDBHost';
 state.vm.extensionManager._officialExtensionInfo={cloudy:registry('CCWData','Cloud database for games')};
 let result=await api.discoverExtensions({query:'cloud'});assert.equal(result.total,0);
 result=await api.discoverExtensions({query:'cloud',includeHidden:true});assert.equal(result.total,1);assert.equal(result.extensions[0].extensionId,'CCWData');assert.equal(result.extensions[0].hidden,true);
 const detail=await api.discoverExtension('CCWData');assert.equal(detail.found,true);assert.equal(detail.hidden,true);assert.equal(detail.installable,false);
 delete globalThis.__discoveryCCW.CCWData;state.vm.extensionManager._officialExtensionInfo={};
});
test('runtime block search and candidate vocabulary have distinct evidence',async()=>{
 state.vm.extensionManager._officialExtensionInfo={demo:registry('demo','A generic extension',{en:{'b.text':'quaternion rotation'}}),live:registry('live','A generic extension')};state.vm.extensionManager._loadedExtensions=new Map([['live','service']]);state.vm.runtime._blockInfo=[{id:'live',blocks:[{info:{opcode:'detect',blockType:'reporter',text:'Detect microphone volume',arguments:{}}}],menuInfo:{}}];
 let result=await api.discoverExtensions({query:'microphone',searchIn:'blocks'});assert.equal(result.extensions[0].extensionId,'live');assert.equal(result.extensions[0].match.evidence,'registered-blocks');
 result=await api.discoverExtensions({query:'quaternion',searchIn:'blocks'});assert.equal(result.extensions[0].match.evidence,'candidate-vocabulary-not-block-proof');assert.equal((await api.discoverExtensions({query:'quaternion',searchIn:'introduction'})).total,0);
});
const fixtures=process.env.GANDI_DISCOVERY_FIXTURES;
test('actual service multilingual catalogue detail, sources and paged full listing',{skip:!fixtures},async()=>{
 const main=fs.readFileSync(path.join(fixtures,'camera-service-source.js'),'utf8');const catalogue=fs.readFileSync(path.join(fixtures,'extension-catalogue-source.js'),'utf8');globalThis.__discoveryServices=['https://extensions.example.test/static/js/main.js'];globalThis.fetch=async u=>u.endsWith('/main.js')?new Response(main):u.includes('/extensions.')?new Response(catalogue):new Response('',{status:404});state.vm.extensionManager._officialExtensionInfo={};
 const intro=await api.discoverExtensions({query:'open-world',searchIn:'introduction'});assert.ok(intro.extensions.some(x=>x.extensionId==='GandiKamera'));const detail=await api.discoverExtension('GandiKamera');assert.equal(detail.name,'G-相机 v0.2');assert.ok(detail.description.includes('开放世界'));assert.ok(detail.descriptions.en.includes('side-scrolling'));assert.ok(detail.authors.some(x=>x.name==='DT'));assert.equal(detail.blockMetadata,'source-preview-available');
 const first=await api.discoverExtensions({source:'extension-service',limit:20,includeHidden:true});let ids=first.extensions.map(x=>x.extensionId);let page=first;while(page.hasMore){page=await api.discoverExtensions({source:'extension-service',limit:20,offset:page.nextOffset,includeHidden:true});ids.push(...page.extensions.map(x=>x.extensionId));}assert.equal(new Set(ids).size,ids.length);assert.equal(ids.length,90);assert.equal(first.totalExact,false);assert.equal(first.catalogue.sources.find(x=>x.url)?.status,'partial');console.log(JSON.stringify({realCatalogue:{count:ids.length,camera:detail,complete:first.catalogue.complete}}));globalThis.__discoveryServices=[];globalThis.fetch=beforeFetch;
});
test('exact marketplace JSON lookup returns actual intro/author without executable code',async()=>{
 globalThis.__discoveryServices=[];globalThis.fetch=async u=>{assert.equal(u,'https://market.example.test/extensions/community-fixture');return new Response(JSON.stringify({body:{eid:'community-fixture',name:'Community sample',description:'Provides useful panel controls',publisher:{nickname:'Author'},versions:[{assetUri:'https://example.com/code.js'}]}}))};
 const result=await api.discoverExtension('https://market.example.test/extension/community-fixture');assert.equal(result.found,true);assert.equal(result.description,'Provides useful panel controls');assert.equal(result.author,'Author');assert.equal(result.source,'marketplace');assert.equal(result.blockMetadata,'unknown');globalThis.fetch=beforeFetch;
});
test('source failures are explicit unknown and do not drop existing registry',async()=>{
 state.vm.extensionManager._officialExtensionInfo={cached:registry('cached','Known earlier entry')};globalThis.__discoveryServices=['https://example.invalid/static/js/main.js'];globalThis.fetch=async()=>{throw new Error('offline')};const result=await api.discoverExtensions({source:'extension-service'});assert.ok(result.total>=1);assert.equal(result.totalExact,false);assert.equal(result.catalogue.sources.find(x=>x.url)?.status,'unavailable');globalThis.__discoveryServices=[];globalThis.fetch=beforeFetch;
});
