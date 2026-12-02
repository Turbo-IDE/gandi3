page.on('dialog', dialog => dialog.type() === 'beforeunload' ? dialog.accept() : dialog.dismiss());
await page.goto('http://127.0.0.1:5354/', {waitUntil: 'domcontentloaded'});
await page.waitForFunction(() => !!window.__engine?.vm?.editingTarget, {timeout: 60000});
const symbols = await page.evaluate(async () => {
    const source = await (await fetch('/src/codemode/dropTarget.ts')).text();
    const coreUrl = [...document.scripts].find(script => script.src.includes('blockly_compressed_vertical.js'))?.src;
    const core = coreUrl ? await (await fetch(coreUrl)).text() : '';
    return {register: source.includes('registerCodeDropTarget'), snippet: source.includes('snippetController2'), externalCore: core.includes('ExternalBlockTarget')};
});
assert(symbols.register && symbols.snippet && symbols.externalCore, 'new source symbols must be served first');
await page.evaluate(async () => {
    document.querySelectorAll('.dock-float .dock-float-btn[title="关闭"], .dock-float .dock-float-btn[title="Close"]').forEach(button => button.click());
    const vm = window.__engine.vm;
    const target = vm.runtime.targets.find(t => t.isOriginal && !t.isStage);
    window.__engine.setEditingTarget(target.id);
    const blocks = [
        {id:'m5-hat',opcode:'event_whenflagclicked',next:'m5-move',parent:null,inputs:{},fields:{},shadow:false,topLevel:true,x:80,y:80},
        {id:'m5-move',opcode:'motion_movesteps',next:null,parent:'m5-hat',inputs:{STEPS:{name:'STEPS',block:'m5-num',shadow:'m5-num'}},fields:{},shadow:false,topLevel:false},
        {id:'m5-num',opcode:'math_number',next:null,parent:'m5-move',inputs:{},fields:{NUM:{name:'NUM',value:'5'}},shadow:true,topLevel:false}
    ];
    blocks.forEach(block=>target.blocks.createBlock(block)); target.blocks.resetCache(); vm.emitWorkspaceUpdate();
    window.__m5Target = target;
    (await import('/src/settings.ts')).setSetting('experimentalCodeMode',true);
});
await page.locator('.ws-switch-item').nth(1).click();
await page.waitForFunction(() => window.__codemode?.doc?.scriptOf('m5-hat') && window.__codemode.doc.draftsReady, {timeout:60000});
const prepared = await page.evaluate(async () => {
    const cm=window.__codemode;
    // Lead owns CodeView wiring. If not yet connected, exercise the exact returned API against the actual CodeView editor/doc.
    if (!window.Blockly.ExternalBlockTarget) window.__m5Dispose=(await import('/src/codemode/dropTarget.ts')).registerCodeDropTarget({editor:cm.editor,doc:cm.doc,isVisible:()=>!document.querySelector('.ws-code')?.hidden});
    cm.editor.focus();
    const line=cm.doc.model.getValue().split('\n').findIndex(line=>line.includes('motion.movesteps'))+1;
    cm.editor.setPosition({lineNumber:line,column:5});
    window.__m5Baseline=cm.doc.model.getValue();
    const B=window.Blockly;
    const all=Object.values(B.Workspace.WorkspaceDB_);
    const flyouts=all.filter(ws=>ws.isFlyout);
    const block=flyouts.flatMap(ws=>ws.getTopBlocks(false)).find(block=>block.type==='motion_movesteps');
    if(!block) return {error:'motion palette block not present',flyouts:flyouts.length};
    window.__m5PaletteBlock=block;
    const path=block.getSvgRoot().querySelector('.blocklyPath')??block.getSvgRoot();
    const box=path.getBoundingClientRect();
    return {x:box.left+8,y:box.top+box.height/2,line,api:!!B.ExternalBlockTarget,initial:window.__m5Baseline};
});
assert(!prepared.error, JSON.stringify(prepared));
await page.mouse.click(prepared.x,prepared.y);
await page.waitForFunction(()=>window.__codemode.doc.model.getValue()!==window.__m5Baseline);
await page.waitForFunction(()=>window.__codemode.doc.status().phase==='synced');
const clicked=await page.evaluate(()=>({text:window.__codemode.doc.model.getValue(),tabSnippet:window.__codemode.editor.getContribution('snippetController2')?.isInSnippet?.(),moves:Object.values(window.__m5Target.blocks._blocks).filter(b=>b.opcode==='motion_movesteps').length}));
assert.equal(clicked.moves,2);
await page.keyboard.press('Tab');
await page.keyboard.press('Escape');
await page.keyboard.press('Control+z');
await page.waitForFunction(()=>window.__codemode.doc.model.getValue()===window.__m5Baseline && window.__codemode.doc.status().phase==='synced');
const coords=await page.evaluate(line=>{
    const cm=window.__codemode;
    cm.editor.focus();cm.editor.setPosition({lineNumber:line,column:5});
    const pos=cm.editor.getPosition(); const point=cm.editor.getScrolledVisiblePosition(pos);const rect=cm.editor.getDomNode().getBoundingClientRect();
    const path=window.__m5PaletteBlock.getSvgRoot().querySelector('.blocklyPath');const source=path.getBoundingClientRect();
    return {source:{x:source.left+8,y:source.top+source.height/2},dest:{x:rect.left+point.left,y:rect.top+point.top+point.height/2}};
},prepared.line);
await page.mouse.move(coords.source.x,coords.source.y);await page.mouse.down();
await page.mouse.move(coords.source.x+24,coords.source.y+8,{steps:4});
await page.mouse.move(coords.dest.x,coords.dest.y,{steps:18});
const preview=await page.evaluate(()=>({ghost:[...document.querySelectorAll('.cm-palette-ghost')].map(g=>({hidden:g.hidden,invalid:g.classList.contains('is-invalid'),text:g.textContent})),gesture:Object.values(window.Blockly.Workspace.WorkspaceDB_).some(ws=>!!ws.currentGesture_)}));
await page.mouse.up();
await page.waitForFunction(()=>window.__codemode.doc.model.getValue()!==window.__m5Baseline && window.__codemode.doc.status().phase==='synced');
const dragged=await page.evaluate(()=>({text:window.__codemode.doc.model.getValue(),moves:Object.values(window.__m5Target.blocks._blocks).filter(b=>b.opcode==='motion_movesteps').length,temporary:Object.values(window.Blockly.Workspace.WorkspaceDB_).filter(ws=>ws.options?.paletteMode).reduce((n,ws)=>n+ws.getTopBlocks(false).length,0),gestures:Object.values(window.Blockly.Workspace.WorkspaceDB_).filter(ws=>!!ws.currentGesture_).length}));
assert.equal(dragged.moves,2);assert.equal(dragged.gestures,0);
await page.keyboard.press('Escape');await page.keyboard.press('Control+z');
await page.waitForFunction(()=>window.__codemode.doc.model.getValue()===window.__m5Baseline && window.__codemode.doc.status().phase==='synced');
return {symbols,clicked,preview,dragged,undo:true};
