// Execute the actual shared NodeTree/FolderRow read-only location mode.
// VM/tree records are explicit boundaries; no browser, effects or storage claim.
import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import React from 'react';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const state={};globalThis.__gifDestinationTreeTest=state;
const item=(kind,id,name)=>({kind,id,name,targetId:'stage'});
const folder=(name,path,folders=[],items=[])=>({name,path,folders,items});
const reset=()=>Object.assign(state,{events:[],trees:{stage:folder('','',[folder('actors','actors',[],[item('sprite','role','Sprite A')]),folder('背景','背景')],[item('costume','background','Background'),item('file','code','Code')]),role:folder('','',[folder('造型','造型'),folder('custom','custom',[folder('nested','custom/nested')]),folder('声音','声音')],[item('costume','asset','Costume'),item('sound','sound','Sound'),item('page','page','Page'),item('file','file','File')])}});
const stubs={
 '@/i18n':'export const t=s=>s;',
 '@/vm/tree':`const s=globalThis.__gifDestinationTreeTest;export const listTree=id=>s.trees[id];export const defaultFoldersOf=id=>id==='role'?['造型','声音']:['背景'];export const hiddenRootPageOf=()=>null;export const baseName=s=>s.split('/').at(-1);`,
 '@/files/gandiFiles':'export const getFileById=()=>null;export const kindForExt=()=>null;export const splitFileName=s=>({name:s});',
 '@/vm/engine':'export const targetById=()=>null;',
 '@/files/FileIcon':'export default ()=>null;'
};
const output=await build({stdin:{contents:`export {default as NodeTree} from './src/panels/sprites/NodeTree';export {FolderRow} from './src/panels/sprites/TreeRows';`,resolveDir:root,loader:'tsx'},bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent',external:['react','react/jsx-runtime'],plugins:[{name:'tree-boundaries',setup(b){
 b.onResolve({filter:/\.(svg|css)$/},a=>({path:a.path,namespace:'empty'}));b.onLoad({filter:/.*/,namespace:'empty'},()=>({contents:'export default "";',loader:'js'}));
 b.onResolve({filter:/^\.\/(Presence|RenameInput|PageIcon|treeSelection|treePlace)$/},a=>({path:a.path,namespace:'leaf'}));b.onLoad({filter:/.*/,namespace:'leaf'},a=>({contents:a.path==='./treePlace'?'export const isStageId=id=>id===\'stage\';':a.path==='./treeSelection'?'export const keyOf={folder:(id,path)=>`folder:${id}:${path}`};':a.path==='./Presence'?'export default ()=>null;export const presenceOn=()=>[];':'export default ()=>null;',loader:'js'}));
 b.onResolve({filter:/.*/},a=>a.path in stubs?{path:a.path,namespace:'stub'}:null);b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path],loader:'js'}));
}}]});
const code=output.outputFiles[0].text.replace(/from "react"/g,`from ${JSON.stringify(import.meta.resolve('react'))}`).replace(/from "react\/jsx-runtime"/g,`from ${JSON.stringify(import.meta.resolve('react/jsx-runtime'))}`);
const {NodeTree,FolderRow}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const nodesOf=tree=>{const nodes=[];const visit=n=>{if(!n||typeof n!=='object')return;if(typeof n.type==='function'){visit(n.type(n.props));return;}nodes.push(n);React.Children.forEach(n.props?.children,visit);};visit(tree);return nodes;};
const location=()=>({selected:(id,path)=>id==='role'&&path==='custom',problem:(id,path)=>id==='stage'&&path==='actors'?'Here are sprites':null,select:(id,path)=>state.events.push(['select',id,path]),isOpen:()=>true,toggle:(id,path)=>state.events.push(['toggle',id,path])});
test('actual NodeTree retains nested paths, container identity and default-folder ordering',()=>{reset();const nodes=nodesOf(NodeTree({containerId:'role',depth:0,location:location()}));const rows=nodes.filter(n=>n.props?.['data-location-folder']!==undefined);assert.deepEqual(rows.map(n=>[n.props['data-location-target'],n.props['data-location-folder'],n.props['aria-level']]),[['role','custom',2],['role','custom/nested',3],['role','造型',2],['role','声音',2]]);assert.equal(rows[0].props['aria-selected'],true);assert.ok(!nodes.some(n=>n.props?.['data-drop']));});
test('actual shared tree keeps sprites inside their stage folder while filtering asset/page/file leaves',()=>{reset();const calls=[];const nodes=nodesOf(NodeTree({containerId:'stage',depth:0,location:location(),renderSprite:(entry,depth)=>{calls.push([entry.id,depth]);return React.createElement('div',{key:entry.id,'data-sprite-root':entry.id});}}));assert.deepEqual(calls,[['role',2]]);assert.deepEqual(nodes.filter(n=>n.props?.['data-location-folder']!==undefined).map(n=>n.props['data-location-folder']),['actors','背景']);assert.equal(nodes.filter(n=>n.props?.['data-sprite-root']).length,1);});
test('folder click selects without confirming or expanding and chevron expands without selecting',()=>{reset();const row=FolderRow({location:location(),containerId:'role',node:state.trees.role.folders[1],at:2,open:false});row.props.onClick();assert.deepEqual(state.events,[['select','role','custom']]);state.events=[];let stopped=0;nodesOf(row).find(n=>n.props?.className==='sx-chevron').props.onClick({stopPropagation:()=>stopped++});assert.equal(stopped,1);assert.deepEqual(state.events,[['toggle','role','custom']]);});
test('invalid stage folder is not selectable but its chevron remains expandable',()=>{reset();const row=FolderRow({location:location(),containerId:'stage',node:state.trees.stage.folders[0],at:1,open:false});assert.equal(row.props['aria-disabled'],true);row.props.onClick();assert.deepEqual(state.events,[]);nodesOf(row).find(n=>n.props?.className==='sx-chevron').props.onClick({stopPropagation(){}});assert.deepEqual(state.events,[['toggle','stage','actors']]);});
test('readonly FolderRow shares guides/icons but exposes no mutation, context menu, drag or add action',()=>{reset();const row=FolderRow({location:location(),containerId:'role',node:state.trees.role.folders[1],at:3,open:true});const nodes=nodesOf(row);assert.equal(nodes.filter(n=>n.props?.className==='sx-guide').length,3);assert.ok(nodes.some(n=>n.props?.className==='sx-icon is-folder'));for(const n of nodes){for(const key of ['draggable','onContextMenu','onDragStart','onDragOver','onDrop'])assert.equal(n.props?.[key],undefined,key);}assert.ok(!nodes.some(n=>n.props?.className==='sx-actions'||n.props?.className==='sx-action'));});
test('readonly folder keyboard selection and expansion remain separate',()=>{reset();const row=FolderRow({location:location(),containerId:'role',node:state.trees.role.folders[1],at:1,open:false});let prevented=0;row.props.onKeyDown({key:'Enter',preventDefault:()=>prevented++});row.props.onKeyDown({key:'ArrowRight',preventDefault:()=>prevented++});assert.equal(prevented,2);assert.deepEqual(state.events,[['select','role','custom'],['toggle','role','custom']]);});
