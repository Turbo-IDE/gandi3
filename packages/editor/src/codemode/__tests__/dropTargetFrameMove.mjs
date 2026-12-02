// node src/codemode/__tests__/dropTargetFrameMove.mjs
// Actual planning and bridge callbacks; no browser, snippet writer or backend mutation.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const source = ts.createSourceFile('dropTarget.ts', readFileSync(new URL('../dropTarget.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const names = new Set(['isMoveDrag', 'frameWhitespace', 'plan', 'registerCodeDropTarget']);
const declarations = source.statements.filter(node => ts.isVariableStatement(node) &&
    node.declarationList.declarations.some(item => names.has(item.name.getText(source)))).map(node => node.getText(source)).join('\n');
const result = await build({stdin: {loader: 'ts', resolveDir: fileURLToPath(new URL('.', import.meta.url)), contents: `
import {tokenizer} from 'acorn';
import {dslTokens} from '../../dsl/parser';
const host = globalThis.__frameDrop;
const targets = new Set(); let active=null, releaseHover=null, releasePreload=null, releaseBridge=null, previewCache=null, fragmentCache=null;
const visible=()=>host.visible, canEditCode=()=>host.allowed;
const sourceOf=()=>({schema:{}}), fragmentForBlock=()=>host.fragment;
const planInsertion=()=>{host.planning++;return null;}, planPointerInsertion=planInsertion, insertionCompiles=()=>true;
const installPaletteHover=()=>()=>{}, installMovePreload=()=>()=>{};
const installPaletteBridge=bridge=>{host.bridge=bridge;return ()=>{};};
const enabled=()=>true, clear=()=>{previewCache=null;fragmentCache=null;}, hide=()=>{};
const atPointer=()=>host.target, pointerRange=()=>host.span;
const show=(_target,_position,value)=>{host.preview=value;};
const refused=()=> 'refused', t=value=>value, toast={info:()=>host.toasts++};
const captureMove=()=>host.token, cancelMove=()=>host.cancels++;
const restoreMoveSource=()=>true;
const commitMove=(token,doc,insertion)=>{host.commits.push({token,doc,insertion});return {ok:true};};
const insert=()=>{host.copies++;return true;};
${declarations}
export {plan};`}, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const host = globalThis.__frameDrop = {visible:true,allowed:true,planning:0,toasts:0,cancels:0,copies:0,commits:[],token:{blockId:'moving'}};
const element = () => ({hidden:true,className:'',classList:{add(){}},setAttribute(){},cloneNode:element,remove(){}});
globalThis.document = {createElement:element,body:{append(){}}};
const {registerCodeDropTarget,plan} = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].contents).toString('base64')}`);
const text = '@color("#abcdef") @size(400, 300)\nframe("title { with } braces", () => {\n\n  motion.turnRight(15);\n\n});';
let version=1;
const position = offset => ({lineNumber:1,column:offset+1});
const range = (start,end) => ({startLineNumber:1,startColumn:start+1,endLineNumber:1,endColumn:end+1});
const childStart=text.indexOf('motion'), childEnd=text.indexOf(';')+1;
const frame={kind:'frame',topId:'frame',text};
const child={kind:'script',topId:'child',frameId:'frame',text:text.slice(childStart,childEnd)};
const model={getOffsetAt:p=>p.column-1,getPositionAt:position,getValue:()=>text,getVersionId:()=>version,onDidChangeContent:()=>({dispose(){}})};
let frameText=text;
const doc={model,targetId:'sprite',pageId:'page',broken:false,segments:[frame,child],
    segmentAt:p=>p.column-1>=childStart&&p.column-1<=childEnd?child:frame,
    rangeOf:s=>s===frame?range(0,text.length):range(childStart,childEnd),
    textOf:s=>s===frame?frameText:s.text,lockedReason:()=> 'readonly',stateOf:()=> 'readonly'};
let selections=[];
const editor={getSelections:()=>selections,getTargetAtClientPoint:()=>({position:host.span.start}),
    createDecorationsCollection:()=>({clear(){}}),onDidScrollChange:()=>({dispose(){}}),onDidFocusEditorWidget:()=>({dispose(){}}),hasWidgetFocus:()=>false};
host.fragment={kind:'statement',text:'motion.turnRight(30);',snippet:'motion.turnRight(${1:30});',opcode:'motion_turnright'};
const dispose=registerCodeDropTarget({doc,editor,isVisible:()=>true});
host.target={doc,editor};
const gap=text.indexOf('\n',text.indexOf('frame('))+1;
host.span={start:position(gap)};
assert.equal(plan(host.target,{},host.span.start),null,'COPY still refuses readonly frame');
assert.equal(plan(host.target,{},host.span.start,undefined,false,true)?.insertion.start,gap);
assert.equal(host.planning,0,'frame wrapper never reaches plain insertion planner');
const block={workspace:{isFlyout:false}};
const move=host.bridge.begin(block,{altKey:true});
host.bridge.hover(block,0,0,move);
assert.ok(host.preview,'token-present MOVE previews frame whitespace');
host.bridge.hover(block,0,0);
assert.equal(host.preview,null,'COPY cannot reuse MOVE cached preview');
host.bridge.hover(block,0,0,{move:true,token:null});
assert.equal(host.preview,null,'failed capture cannot authorize frame preview');
host.bridge.drop(block,0,0,move);
assert.equal(host.commits.length,0,'release stages only until source restore');
assert.equal(host.copies,0,'MOVE never invokes snippet writer');
assert.equal(move.pending.base,0);
assert.deepEqual(move.pending.insertion,{start:gap,end:gap,text:host.fragment.text,snippet:host.fragment.snippet});
host.bridge.afterRestore(move);
assert.deepEqual(host.commits[0].insertion,{start:gap,end:gap,text:host.fragment.text});
assert.equal(host.commits[0].token,host.token);
for(const offset of [text.indexOf('{'),text.indexOf('=>')+1,childStart,childEnd,text.lastIndexOf('}')]) {
    assert.equal(plan(host.target,{},position(offset),undefined,false,true),null,'title/header/child/closing token refused');
}
assert.equal(plan(host.target,{},position(gap),position(gap+1),false,true),null,'selected whitespace never becomes MOVE gap');
assert.equal(plan(host.target,{},position(childStart),position(childEnd),false,true),null,'readonly frame member wrap remains refused');
host.fragment={...host.fragment,kind:'expression'};
assert.equal(plan(host.target,{},position(gap),undefined,false,true),null,'reporter cannot land standalone');
host.fragment={...host.fragment,kind:'hat'};
assert.ok(plan(host.target,{},position(gap),undefined,false,true),'standalone hat stages for backend proof');
frameText=text+' ';
assert.equal(plan(host.target,{},position(gap),undefined,false,true),null,'changed wrapper is not canonical');
frameText=text;
selections=[{},{}];
assert.equal(plan(host.target,{},position(gap),undefined,false,true),null,'multi-selection guard preserved');
selections=[];
const stale=host.bridge.begin(block,{altKey:true});host.bridge.drop(block,0,0,stale);version++;
host.bridge.afterRestore(stale);
assert.equal(host.commits.length,1,'stale pending version never reaches commit');
dispose();
console.log('dropTargetFrameMove: MOVE-only frame gap staging, token/cache guards and restored commit handoff passed');
