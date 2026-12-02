// Run: node --test __tests__/videoPreviewReuse.mjs
// Executes real React JSX with initial-state hook fixtures and mocked file/media
// boundaries. Effects intentionally do not run: browser verification owns media
// decoding, object URL cleanup, frame sampling, and hidden-panel pause behavior.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const file={id:'video-file',name:'preview',fileName:'preview.webm',path:'role/media/preview.webm',dataFormat:'webm',kind:'File',size:2048};
globalThis.__videoPreviewFixture={file,updates:[],source:{id:file.id,revision:7},url:false,refs:[]};
const state=globalThis.__videoPreviewFixture;
const stubs={
  '@/i18n':'export const t=(s,p={})=>s.replace(/\\{(\\w+)\\}/g,(_,k)=>p[k]??"{"+k+"}");',
  '@/vm/engine':'export const engine={vm:{getGandiAssetById:()=>({assetId:"stamp7"})}};',
  '@/ui/toast':'export const toast={warn:()=>{},error:()=>{},info:()=>{}};',
  './gandiFiles':'export const getFileById=id=>id===globalThis.__videoPreviewFixture.file.id?globalThis.__videoPreviewFixture.file:null;export const readFileBytes=()=>new Uint8Array([1,2,3]);',
  './mediaOpen':'export const useVideoSource=()=>globalThis.__videoPreviewFixture.source;export const clearMediaSource=kind=>globalThis.__videoPreviewFixture.updates.push(["clear",kind]);export const openMediaInEditor=(...args)=>globalThis.__videoPreviewFixture.updates.push(["open",...args]);',
  './fileSession':'export const flushSession=()=>{};',
  './FileIcon':'export default function FileIcon(){return null;}'
};
const load=async relative=>{
  const result=await build({entryPoints:[path.join(root,relative)],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent',external:['react/jsx-runtime',import.meta.resolve('react')],plugins:[{name:'video-boundaries',setup(b){
    b.onResolve({filter:/\.css$/},a=>({path:a.path,namespace:'css-stub'}));
    b.onLoad({filter:/.*/,namespace:'css-stub'},()=>({contents:'',loader:'js'}));
    b.onResolve({filter:/^react$/},()=>({path:'react',namespace:'hooks'}));
    b.onLoad({filter:/.*/,namespace:'hooks'},()=>({contents:`import React from ${JSON.stringify(import.meta.resolve('react'))};export default React;export const useState=v=>{const s=globalThis.__videoPreviewFixture;return [s.url&&v===null?'blob:test-preview':v,n=>s.updates.push(n)]};export const useEffect=()=>{};export const useMemo=f=>f();export const useRef=v=>{const s=globalThis.__videoPreviewFixture;const r={current:v};s.refs.push(r);return r;};`,loader:'js'}));
    b.onResolve({filter:/.*/},a=>a.path in stubs?{path:a.path,namespace:'boundary'}:undefined);
    b.onLoad({filter:/.*/,namespace:'boundary'},a=>({contents:stubs[a.path],loader:'js'}));
  }}]});
  const code=result.outputFiles[0].text.replace(/from "react\/jsx-runtime"/g,`from ${JSON.stringify(import.meta.resolve('react/jsx-runtime'))}`);
  return (await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))).default;
};
const nodesOf=tree=>{const nodes=[];const visit=n=>{if(!n||typeof n!=='object')return;nodes.push(n);React.Children.forEach(n.props?.children,visit);};visit(tree);return nodes;};
const reset=()=>{state.url=false;state.updates.length=0;state.refs.length=0;state.source={id:file.id,revision:7};};
const sharedUse=relative=>{const p=path.join(root,relative),source=fs.readFileSync(p,'utf8');const tree=ts.createSourceFile(p,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);const names=new Set(),uses=new Set();const visit=n=>{if(ts.isImportDeclaration(n)&&/VideoFilePreview$/.test(n.moduleSpecifier.text)&&n.importClause?.name)names.add(n.importClause.name.text);if(ts.isJsxOpeningElement(n)||ts.isJsxSelfClosingElement(n))uses.add(n.tagName.getText(tree));ts.forEachChild(n,visit);};visit(tree);assert.ok([...names].some(n=>uses.has(n)),relative+': actual shared import and JSX use');};
const Preview=await load('src/files/VideoFilePreview.tsx');
const FileMedia=await load('src/files/FileMedia.tsx');
const VideoEditor=await load('src/files/VideoEditor.tsx');
test('FileMedia imports and renders the actual shared video player',()=>sharedUse('src/files/FileMedia.tsx'));
test('standalone video panel imports and renders the same player',()=>sharedUse('src/files/VideoEditor.tsx'));
test('shared preview renders the custom player shell and icon controls',()=>{reset();const html=renderToStaticMarkup(React.createElement(Preview,{fileId:file.id,revision:7}));for(const value of ['video-editor-stage','video-editor-controls','video-editor-track','video-editor-bar','video-editor-zoom','视频进度','上一帧','下一帧','播放速度','循环播放','静音','适应窗口'])assert.ok(html.includes(value),value);for(const value of ['video-editor-head','只读预览','估算','视频编辑器'])assert.ok(!html.includes(value),value);assert.ok(html.includes('role="slider"'));assert.ok(!html.includes('<video'));});
test('shared preview video has no browser-native controls and carries real event handlers',()=>{reset();state.url=true;const tree=Preview({fileId:file.id,revision:7});const nodes=nodesOf(tree);const video=nodes.find(n=>n.type==='video');assert.ok(video);assert.equal(video.props.src,'blob:test-preview');assert.equal(video.props.controls,undefined);assert.equal(video.props.playsInline,true);assert.equal(video.props.preload,'metadata');video.props.onPlay();video.props.onPause();video.props.onEnded();assert.deepEqual(state.updates,[true,false,false]);const html=renderToStaticMarkup(tree);assert.ok(html.includes('<video'));assert.ok(!/<video[^>]*\bcontrols(?:=|\s|>)/.test(html));});
test('custom playback acts on the video element, not an editor route',async()=>{reset();state.url=true;const tree=Preview({fileId:file.id,revision:7});const play=nodesOf(tree).find(n=>n.type==='button'&&n.props['aria-label']==='播放');let played=0,paused=0;state.refs[0].current={paused:true,play:async()=>{played++;},pause:()=>paused++};assert.equal(play.props.disabled,false);play.props.onClick();await Promise.resolve();assert.equal(played,1);state.refs[0].current.paused=false;play.props.onClick();assert.equal(paused,1);});
test('custom speed, loop and mute controls update player state',()=>{reset();state.url=true;const nodes=nodesOf(Preview({fileId:file.id,revision:7}));const press=label=>nodes.find(n=>n.type==='button'&&n.props['aria-label']===label).props.onClick();press('播放速度');press('循环播放');press('静音');assert.deepEqual(state.updates,[1.5,true,true]);});
test('header appears only with a back action and invokes the caller callback',()=>{reset();let back=0;const tree=Preview({fileId:file.id,revision:7,onBack:()=>back++});const nodes=nodesOf(tree);nodes.find(n=>n.type==='button'&&n.props['aria-label']==='返回文件').props.onClick();assert.equal(back,1);const html=renderToStaticMarkup(tree);assert.ok(html.includes('video-editor-head'));assert.ok(html.includes(file.fileName));});
test('standalone wrapper supplies selected file identity revision and back action',()=>{reset();const tree=VideoEditor({});assert.equal(tree.props.fileId,file.id);assert.equal(tree.props.revision,7);assert.equal(typeof tree.type,'function');tree.props.onBack();assert.deepEqual(state.updates,[['clear','video']]);});
test('standalone wrapper has an honest empty state without a source',()=>{reset();state.source=null;const html=renderToStaticMarkup(VideoEditor({}));assert.ok(html.includes('选择一个视频文件以预览'));assert.ok(!html.includes('视频编辑器打开'));});
test('FileMedia renders shared video immediately before its own object URL exists',()=>{reset();const tree=FileMedia({file,onStatus:()=>{}});assert.equal(tree.props['data-media'],'video');const shared=nodesOf(tree).find(n=>typeof n.type==='function'&&n.props?.fileId===file.id);assert.ok(shared);assert.equal(shared.props.revision,'stamp7');assert.ok(!nodesOf(tree).some(n=>n.type==='video'));assert.equal(state.url,false);});
test('FileMedia offers no video editor entry',()=>{reset();const tree=FileMedia({file,onStatus:()=>{}});const shared=nodesOf(tree).find(n=>typeof n.type==='function'&&n.props?.fileId===file.id);assert.equal(shared.props.actions,undefined);assert.equal(shared.props.onBack,undefined);const html=renderToStaticMarkup(tree);assert.ok(!html.includes('视频编辑器'));assert.ok(!html.includes('未开发'));assert.ok(html.includes('video-editor-controls'));assert.ok(!/<video[^>]*\bcontrols(?:=|\s|>)/.test(html));});
test('FileMedia passes real dimensions and duration metadata into its status extent',()=>{reset();const tree=FileMedia({file,onStatus:()=>{}});const shared=nodesOf(tree).find(n=>typeof n.type==='function'&&n.props?.fileId===file.id);shared.props.onMetadata({width:840,height:680,duration:0.33});assert.deepEqual(state.updates,['840 × 680  0.33 秒']);});
