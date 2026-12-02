import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles} = await build({
    entryPoints: [fileURLToPath(new URL('./save.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
    plugins: [{name: 'translation', setup(builder) {
        builder.onResolve({filter: /^@\/i18n$/}, () => ({path: 'i18n', namespace: 'test'}));
        builder.onLoad({filter: /.*/, namespace: 'test'}, () => ({
            contents: 'export const t=x=>x;', loader: 'js'
        }));
    }}]
});
const context = {module: {exports: {}}, crypto: {randomUUID: () => 'generated-operation'}};
vm.runInNewContext(outputFiles[0].text, context);
const {saveHostDocument, isSaveShortcut} = context.module.exports;

test('missing capability rejects before snapshot generation', async () => {
    let snapshots = 0;
    await assert.rejects(saveHostDocument({title: 'Project', snapshot: async () => {
        snapshots++; return new Blob(['unused']);
    }}, {}), /当前宿主不支持保存/);
    assert.equal(snapshots, 0);
});

test('each save click sends the current snapshot bytes and unique operation, without business data', async () => {
    let current = 'first project';
    let operations = 0;
    const received = [];
    const host = {saveDocument: async data => {received.push(data); return {revision: 'opaque-revision'};}};
    const project = {title: 'Project', snapshot: async () => new Blob([current])};
    const click = () => saveHostDocument(project, host, () => `operation-${++operations}`);
    const result = await click();
    current = 'edited project';
    await click();
    assert.equal(result.revision, 'opaque-revision');
    assert.deepEqual(received.map(data => new TextDecoder().decode(data.bytes)),
        ['first project', 'edited project']);
    assert.deepEqual(received.map(data => data.operationId), ['operation-1', 'operation-2']);
    for (const data of received) {
        assert.equal(data.title, 'Project');
        assert.ok(data.bytes instanceof ArrayBuffer);
        assert.deepEqual(Object.keys(data).sort(), ['bytes', 'cover', 'operationId', 'title']);
        assert.equal(data.cover, null);
    }
});

test('stage cover is passed through, and a failing capture still saves the project', async () => {
    const received = [];
    const host = {saveDocument: async data => {received.push(data); return {revision: 'r'};}};
    const snapshot = async () => new Blob(['p']);
    await saveHostDocument({title: 'P', snapshot, cover: () => 'data:image/png;base64,cG5n'}, host, () => 'a');
    await saveHostDocument({title: 'P', snapshot, cover: () => { throw new Error('no renderer'); }}, host, () => 'b');
    assert.deepEqual(received.map(data => data.cover), ['data:image/png;base64,cG5n', null]);
});

test('host is not called until async Blob bytes are ready', async () => {
    let release;
    let started;
    const converting = new Promise(resolve => {started = resolve;});
    let calls = 0;
    const bytes = new TextEncoder().encode('complete sb3').buffer;
    const pending = saveHostDocument({title: 'Project', snapshot: async () => ({
        arrayBuffer: () => new Promise(resolve => {release = resolve; started();})
    })}, {saveDocument: async data => {
        calls++; assert.equal(data.bytes, bytes); return {revision: 'r1'};
    }});
    await converting;
    assert.equal(calls, 0);
    release(bytes);
    await pending;
    assert.equal(calls, 1);
});

test('snapshot, byte conversion and host failures propagate; unconfirmed saves never succeed', async () => {
    let calls = 0;
    const host = {saveDocument: async () => {calls++; return {revision: 'r1'};}};
    await assert.rejects(saveHostDocument({title: 'P', snapshot: async () => {
        throw Error('snapshot failure');
    }}, host), /snapshot failure/);
    await assert.rejects(saveHostDocument({title: 'P', snapshot: async () => ({arrayBuffer: async () => {
        throw Error('bytes failure');
    }})}, host), /bytes failure/);
    assert.equal(calls, 0);
    const project = {title: 'P', snapshot: async () => new Blob(['sb3'])};
    await assert.rejects(saveHostDocument(project, {saveDocument: async () => {
        throw Error('host failure');
    }}), /host failure/);
    await assert.rejects(saveHostDocument(project, {saveDocument: async () => ({})}), /宿主未确认保存/);
});

test('Ctrl and Cmd S match, but modified shortcuts and composing do not', () => {
    const event = {key: 's', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false};
    assert.equal(isSaveShortcut({...event, ctrlKey: true}), true);
    assert.equal(isSaveShortcut({...event, key: 'S', metaKey: true}), true);
    for (const modifier of ['shiftKey', 'altKey', 'isComposing']) {
        assert.equal(isSaveShortcut({...event, ctrlKey: true, [modifier]: true}), false);
    }
    assert.equal(isSaveShortcut(event), false);
});

test('public UI gates menu, snapshots from engine after boot, and keeps no-host download route', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    assert.match(app, /clientBridge\(\)\?\.saveDocument \? \[\{\s*label: i18nT\('保存到宿主'\),\s*onClick: saveToHost/);
    assert.match(app, /await boot;[\s\S]*getTargetForStage\(\)[\s\S]*return engine\.snapshotProject\(/);
    assert.match(app, /if \(clientBridge\(\)\?\.saveDocument\) saveToHost\(\);\s*else saveToComputer\(\);/);
    assert.match(app, /engine\.saveToFile\(titleRef\.current\)/);
    assert.match(app, /dirty\.saved\(version\);\s*setStatus\(i18nT\('已保存到宿主'\)\)/);
    assert.match(app, /return engine\.snapshotProject\(\(\) => \{ version = dirty\.mark\(\); \}\)/);
    assert.match(app, /onClientTabLeave\(\{\s*isDirty: \(\) => dirty\.isDirty\(\)/);
    assert.match(app, /saving\.current \|\| loading \|\| joining/);
    const source = readFileSync(new URL('./save.ts', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /baseRevision|fetch\(|getAccount|platform/);
});
