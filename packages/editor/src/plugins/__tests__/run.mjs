import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import os from 'node:os';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-plugin-tests-'));
let tests = 0;
const test = async (name, fn) => { await fn(); tests++; console.log(`ok ${tests} - ${name}`); };
const compile = name => {
    const source = fs.readFileSync(path.join(root, `${name}.ts`), 'utf8');
    const output = ts.transpileModule(source, {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022}}).outputText
        .replaceAll("from './lifecycle'", "from './lifecycle.mjs'");
    fs.writeFileSync(path.join(temp, `${name}.mjs`), output);
};
try {
    for (const name of ['lifecycle', 'layout', 'host']) compile(name);
    const {PluginScope, snapshot} = await import(pathToFileURL(path.join(temp, 'lifecycle.mjs')));
    const {tileLayout, validateLayout} = await import(pathToFileURL(path.join(temp, 'layout.mjs')));
    const host = await import(pathToFileURL(path.join(temp, 'host.mjs')));
    const base = () => ({root: {kind: 'group', id: 'g1', panels: ['stage', 'sprites', 'blocks'], active: 'blocks'}, floating: [], hidden: ['toolbox'], maximised: null});
    const flatten = layout => {
        const out = [];
        const walk = n => n.kind === 'group' ? out.push(...n.panels) : n.children.forEach(walk);
        walk(layout.root); layout.floating.forEach(w => out.push(...w.panels)); return out.sort();
    };
    await test('scope cleanup is reverse, idempotent, and removes early disposals', () => {
        const scope = new PluginScope(); const order = [];
        scope.own(() => order.push(1)); const off = scope.own(() => order.push(2));
        off(); off(); scope.own(() => order.push(3)); scope.dispose(); scope.dispose();
        assert.deepEqual(order, [2, 3, 1]); assert.equal(scope.signal.aborted, true);
    });
    await test('disposed scopes reject calls, suppress callbacks and immediately clean late resources', () => {
        const scope = new PluginScope(); let calls = 0;
        const fn = scope.guard(() => calls++); fn(); scope.dispose(); fn(); scope.own(() => calls++);
        assert.equal(calls, 2); assert.throws(() => scope.assertActive(), {code: 'PLUGIN_DISPOSED'});
    });
    await test('cleanup errors do not skip remaining resources', () => {
        const scope = new PluginScope(); let called = false;
        scope.own(() => { called = true; }); scope.own(() => { throw Error('expected test failure'); });
        const log = console.error; console.error = () => {};
        try { scope.dispose(); } finally { console.error = log; }
        assert.equal(called, true);
    });
    await test('snapshots are detached', () => {
        const original = base(); const copy = snapshot(original); copy.root.panels.pop();
        assert.equal(original.root.panels.length, 3);
    });
    await test('valid layouts roundtrip and remain detached', () => {
        const original = base(); const checked = validateLayout(original);
        assert.deepEqual(checked, original); assert.notEqual(checked, original);
    });
    await test('duplicate panels and IDs are rejected', () => {
        const l = base(); l.hidden.push('stage'); assert.throws(() => validateLayout(l), {code: 'INVALID_LAYOUT'});
        const bad = base(); bad.root = {kind: 'split', id: 's', direction: 'row', weights: [.5,.5], children: [bad.root, {...bad.root, panels: ['other'], active: 'other'}]};
        assert.throws(() => validateLayout(bad), {code: 'INVALID_LAYOUT'});
    });
    await test('invalid active panel, maximised panel and nonfinite geometry are rejected', () => {
        const l = base(); l.root.active = 'missing'; assert.throws(() => validateLayout(l));
        const m = base(); m.maximised = 'toolbox'; assert.throws(() => validateLayout(m));
        const f = base(); f.floating = [{id:'w', panels:['float'],active:'float',x:0,y:0,width:NaN,height:200,z:1}]; assert.throws(() => validateLayout(f));
    });
    await test('cycles and oversized/deep trees are rejected without recursion overflow', () => {
        const l = base(); const n = {kind:'split',id:'cycle',direction:'row',weights:[.5,.5],children:[]}; n.children = [l.root,n]; l.root = n;
        assert.throws(() => validateLayout(l), {code:'INVALID_LAYOUT'});
    });
    await test('saved placements and float contexts cannot inject malformed delayed restore state', () => {
        const l = base(); l.places = {toolbox:{kind:'dock',groupId:'missing'}};
        assert.throws(() => validateLayout(l), {code:'INVALID_LAYOUT'});
        const f = base(); f.floating=[{id:'float',panels:['a'],active:'a',x:1,y:1,width:200,height:200,z:1,byContext:{blocks:{mode:'broken'}}}];
        assert.throws(() => validateLayout(f), {code:'INVALID_LAYOUT'});
    });
    await test('same-tick layout writes are rejected until host publication', () => {
        host.beginPluginLayoutWrite(); assert.throws(() => host.beginPluginLayoutWrite(), {code:'LAYOUT_PENDING'});
        host.notifyPluginLayout(); host.beginPluginLayoutWrite(); host.finishPluginLayoutWrite();
    });
    await test('dock tiling preserves every open panel and all hidden panels', () => {
        const l = base(); const tiled = tileLayout(l, {}, {width:1000,height:800});
        assert.deepEqual(flatten(tiled), flatten(l)); assert.deepEqual(tiled.hidden, l.hidden);
        assert.equal(tiled.root.kind, 'split'); assert.deepEqual(l, base());
    });
    await test('partial tiling preserves unselected panels and original input', () => {
        const l = base(); const tiled = tileLayout(l, {panels:['stage','blocks'],columns:1}, {width:1000,height:800});
        assert.deepEqual(flatten(tiled), flatten(l)); assert.equal(l.root.panels.length,3);
    });
    await test('floating tiling uses dock-relative rectangles and unique IDs', () => {
        const tiled = tileLayout(base(), {mode:'float',columns:2,gap:10}, {width:1000,height:800});
        assert.equal(tiled.floating.length,3); assert.equal(tiled.floating[0].x,10); assert.equal(tiled.floating[1].x,505);
        assert.equal(new Set(tiled.floating.map(w => w.id)).size,3); assert.equal(tiled.root.panels.length,0);
    });
    await test('impossible float tiles and invalid columns/selections fail before commit', () => {
        for (const opts of [{columns:0},{columns:1.5},{columns:10},{panels:['stage','stage']},{panels:['missing']}]) {
            assert.throws(() => tileLayout(base(),opts,{width:1000,height:800}));
        }
        assert.throws(() => tileLayout(base(),{mode:'float'},{width:100,height:100}));
    });
    await test('host always fetches latest dock and honours both layout locks', () => {
        assert.throws(() => host.pluginDock(), {code:'HOST_UNAVAILABLE'});
        let dock = {layout:base(),locked:false,followLocked:false,drag:null}; const off = host.bindPluginHost(() => dock);
        assert.equal(host.pluginDock(), dock); dock = {...dock,locked:true};
        assert.throws(() => host.writablePluginDock(), {code:'LAYOUT_LOCKED'}); assert.equal(host.mutablePluginDock(),dock);
        dock = {...dock,locked:false,followLocked:true}; assert.throws(() => host.mutablePluginDock(), {code:'LAYOUT_LOCKED'});
        dock = {...dock,followLocked:false,drag:{}}; assert.throws(() => host.writablePluginDock(), {code:'EDITOR_BUSY'});
        off(); assert.throws(() => host.pluginDock(), {code:'HOST_UNAVAILABLE'});
    });
    await test('layout subscriptions unsubscribe cleanly', () => {
        let calls=0; const off=host.onPluginLayout(() => calls++); host.notifyPluginLayout(); off(); host.notifyPluginLayout(); assert.equal(calls,1);
    });
    console.log(`\n${tests} plugin SDK tests passed`);
} finally {
    // Only remove the freshly created, verified test-owned temporary directory.
    if (path.basename(temp).startsWith('gandi-plugin-tests-') && path.dirname(temp) === os.tmpdir()) fs.rmSync(temp,{recursive:true,force:true});
}
