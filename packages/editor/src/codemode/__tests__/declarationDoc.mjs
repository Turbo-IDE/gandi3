// node src/codemode/__tests__/declarationDoc.mjs — current production members + real declaration helper.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const text = fs.readFileSync(new URL('../pageDoc.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('pageDoc.ts', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const cls = ast.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'PageDoc');
const names = ['declarationsFor', 'declarationFailure', 'flush', 'scheduleCheck', 'declare', 'localDrafts', 'stateOf'];
const members = cls.members.filter(node => names.includes(node.name?.getText(ast))).map(node => node.getText(ast)).join('\n');
const bundle = await build({entryPoints: [fileURLToPath(new URL('../declarationText.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {declarationText} = await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
let source; let idleTask; let compiled = 0; let landed = 0; let queued = 0; let notified = 0;
const context = {console: {warn() {}}, declarationText, t: value => value, window: {clearTimeout() {}},
    sourceOf: () => source, canApplyCode: () => true,
    idle: fn => {idleTask = fn; return 1;},
    compileSegment: () => {compiled++; return {ok: true, roots: []};},
    landSegments: () => {landed++; return {declared: true};}};
vm.createContext(context);
vm.runInContext(ts.transpileModule(`class Production {${members}}; globalThis.Production = Production;`,
    {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None}}).outputText, context);
const printed = {identifiers: {variable: 'score'}, declarations: [{id: 'variable', identifier: 'score'}]};
const variable = {id: 'variable', name: 'Score', type: '', value: 1};
function fixture() {
    const item = {key: 'script:root', kind: 'script', topId: 'root', text: 'original', hash: 'base'};
    const fresh = {key: 'new:1', kind: 'script', topId: null, fresh: true, text: '', hash: ''};
    return Object.assign(new context.Production(), {printed, list: [item, fresh], targetId: 'sprite', pageId: 'page',
        disposed: false, flushing: false, moving: false, broken: null, touched: true, editable: true,
        checking: 0, largeCheck: null, checkRun: null, largeCompiles: new Map(), revision: 0,
        stats: {flushes: 0}, model: {getValue: () => 'preserved user draft'},
        refresh() {}, scan() {}, heal() {}, lockedReason: () => null,
        textOf: entry => entry.fresh ? 'new script draft' : 'preserved user draft',
        resort() {}, cacheRegions() {}, renderMarks() {}, queueDrafts() {queued++;}, notifyState() {notified++;},
        checkListeners: new Set([() => {notified++;}])});
}
for (const brokenContext of [{sprite: []}, {sprite: [variable], stage: [variable]},
    {sprite: [variable, {...variable, id: 'other'}]}]) {
    // Missing entity and duplicate ID throw; duplicate same-name is tested with both printed identities.
    source = {blocks: {}, context: brokenContext};
    const doc = fixture();
    if (brokenContext.sprite.length === 2) doc.printed = {identifiers: {variable: 'score', other: 'otherScore'}, declarations: []};
    assert.doesNotThrow(() => doc.scheduleCheck());
    assert.doesNotThrow(() => idleTask(() => 100));
    assert.equal(doc.checking, 0);
    assert.equal(doc.checkRun, null);
    assert.equal(doc.list[0].diagnostics[0].code, 'E_DECLARATION_CONTEXT');
    assert.equal(doc.list[0].check, undefined, 'no readonly healing lock');
    assert.equal(doc.stateOf(doc.list[0]), 'error');
    assert.equal(doc.stateOf(doc.list[1]), 'error', 'fresh draft also blocked');
    assert.equal(doc.localDrafts().length, 2, 'existing and fresh drafts persist');
    assert.equal(doc.model.getValue(), 'preserved user draft');
    const result = doc.flush();
    assert.equal(result.applied, 0); assert.equal(result.deleted, 0); assert.equal(result.failed, 2);
    assert.equal(doc.flushing, false);
    assert.equal(doc.localDrafts().length, 2);
    assert.equal(doc.declare('const newVar = sprite.variable("New", 0);'), false);
    source.context = {sprite: [variable, ...(brokenContext.sprite.length === 2 ? [{...variable, id: 'other', name: 'Other'}] : [])]};
    assert.match(doc.declarationsFor(source), /const score = sprite.variable\("Score", 1\);/);
    assert.equal(doc.list[0].failed, undefined, 'same draft can retry when binding recovers');
    assert.equal(doc.list[0].diagnostics.length, 0);
}
assert.equal(compiled, 0, 'no compile using empty/guessed declaration fallback');
assert.equal(landed, 0, 'no VM writes on binding failure');
assert.ok(queued >= 9); assert.ok(notified >= 9);
assert.doesNotMatch(text, /declFull/);
console.log('declarationDoc: 3 unsafe binding contexts; idle/flush/declare fail closed, both drafts preserved, repaired context retry passed');
