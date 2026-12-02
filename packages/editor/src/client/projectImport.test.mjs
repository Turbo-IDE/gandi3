import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles} = await build({
    entryPoints: [fileURLToPath(new URL('./projectImport.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'
});
const setup = load => {
    let receive;
    let unsubscribed = false;
    const context = {module: {exports: {}}, window: {GandiEditorHost: {
        onProjectReceived: handler => {receive = handler; return () => {unsubscribed = true;};}
    }}};
    vm.runInNewContext(outputFiles[0].text, context);
    const off = context.module.exports.onClientProjectImport(load);
    return {receive: file => receive(file), off, get unsubscribed() {return unsubscribed;}};
};

test('host receives the actual pending document-load acknowledgment', async () => {
    let resolveLoad;
    const loaded = new Promise(resolve => {resolveLoad = resolve;});
    const file = {name: 'host.sb3'};
    const subscription = setup(received => {assert.equal(received, file); return loaded;});
    const acknowledgment = subscription.receive(file);
    assert.equal(acknowledgment, loaded);
    let acknowledged = false;
    acknowledgment.then(() => {acknowledged = true;});
    await Promise.resolve();
    assert.equal(acknowledged, false);
    resolveLoad();
    await acknowledgment;
    assert.equal(acknowledged, true);
    subscription.off();
    assert.equal(subscription.unsubscribed, true);
});

test('document-load failure rejects host acknowledgment', async () => {
    const failure = Error('invalid project');
    const subscription = setup(async () => {throw failure;});
    await assert.rejects(subscription.receive({name: 'broken.sb3'}), error => error === failure);
});

test('synchronous receivers remain compatible', () => {
    let received;
    const subscription = setup(file => {received = file;});
    const file = {name: 'sync.sb3'};
    assert.equal(subscription.receive(file), undefined);
    assert.equal(received, file);
});

test('App acknowledgment waits for boot and openFile, rejects failure and inactive receivers', () => {
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const load = app.slice(app.indexOf('    const load = '), app.indexOf('    useEffect(onClientTabLeave'));
    assert.match(load, /const load = \(file: File\): Promise<void>/);
    assert.match(load, /return engine\.openFile\(file\)/);
    assert.match(load, /setStatus\(i18nT\('打开失败：[\s\S]*throw err;/);
    assert.match(load, /finally\(\(\) => setLoading\(null\)\)/);
    const subscription = app.slice(app.indexOf('const unsubscribe = onClientProjectImport'),
        app.indexOf('return () => { active = false; unsubscribe(); };'));
    assert.match(subscription, /return boot\.then\(\(\) =>/);
    assert.match(subscription, /if \(!active\) throw new Error/);
    assert.match(subscription, /return loadRef\.current\(file\)/);
    assert.doesNotMatch(subscription, /\.catch\(/);
    assert.match(app, /void load\(file\)\.catch\(\(\) => undefined\)/);
    const mode = readFileSync(new URL('./mode.ts', import.meta.url), 'utf8');
    assert.match(mode, /onProjectReceived\?: \(handler: \(file: File\) => Promise<void> \| void\)/);
});
