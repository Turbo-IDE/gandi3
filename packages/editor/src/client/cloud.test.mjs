import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles} = await build({entryPoints: [fileURLToPath(new URL('./cloud.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'});
const load = window => {
    const context = {module: {exports: {}}, window, console: {warn() {}}};
    vm.runInNewContext(outputFiles[0].text, context);
    return context.module.exports.connectHostCloud;
};
const fakeVm = hasCloud => {
    const handlers = new Map();
    const posted = [];
    let provider = null;
    return {
        posted, get provider() { return provider; },
        emit: (name, ...args) => (handlers.get(name) || []).forEach(fn => fn(...args)),
        setHas: v => { hasCloud = v; },
        runtime: {hasCloudData: () => hasCloud,
            on: (n, f) => handlers.set(n, [...(handlers.get(n) || []), f]),
            off: (n, f) => handlers.set(n, (handlers.get(n) || []).filter(x => x !== f))},
        setCloudProvider: p => { provider = p; },
        postIOData: (device, data) => posted.push([device, data])
    };
};
const tick = () => new Promise(r => setTimeout(r, 0));

test('no host capability: nothing connects', () => {
    const connect = load({});
    const v = fakeVm(true);
    connect(v)();
    assert.equal(v.provider, null);
});

test('connects only when the project has cloud data, relays both directions, and closes on unload', async () => {
    const sent = [];
    let onUpdate;
    let closed = 0;
    const host = {cloudVariables: {connect: async handlers => {
        onUpdate = handlers.onUpdate;
        return {create: (n, v) => sent.push(['create', n, v]), set: (n, v) => sent.push(['set', n, v]),
            rename: (a, b) => sent.push(['rename', a, b]), remove: n => sent.push(['remove', n]), close: () => closed++};
    }}};
    const connect = load({GandiEditorHost: host});
    const v = fakeVm(false);
    const dispose = connect(v, host);
    await tick();
    assert.equal(v.provider, null, 'no cloud variables, no session');
    v.setHas(true);
    v.emit('HAS_CLOUD_DATA_UPDATE', true);
    await tick();
    v.provider.updateVariable('☁ score', 3);
    v.provider.createVariable('☁ best', 0);
    onUpdate('☁ score', 7);
    assert.deepEqual(sent, [['set', '☁ score', 3], ['create', '☁ best', 0]]);
    assert.deepEqual(JSON.parse(JSON.stringify(v.posted)), [['cloud', {varUpdate: {name: '☁ score', value: 7}}]]);
    v.emit('PROJECT_LOADED');
    await tick();
    assert.equal(closed, 1, 'a new project drops the old session');
    dispose();
    assert.equal(v.provider, null);
    assert.equal(closed, 2);
});

test('host refusal or a session arriving after dispose never attaches a provider', async () => {
    let release;
    let closed = 0;
    const host = {cloudVariables: {connect: () => new Promise(r => { release = r; })}};
    const v = fakeVm(true);
    const dispose = load({GandiEditorHost: host})(v, host);
    dispose();
    release({create() {}, set() {}, rename() {}, remove() {}, close: () => closed++});
    await tick();
    assert.equal(v.provider, null);
    assert.equal(closed, 1);
    const refused = fakeVm(true);
    load({})(refused, {cloudVariables: {connect: async () => null}});
    await tick();
    assert.equal(refused.provider, null);
});

test('switching projects: a late session for the old project is never attached, the new one is', async () => {
    const releases = [];
    const closed = [];
    const host = {cloudVariables: {connect: handlers => new Promise(r => releases.push(label => r({
        label, onUpdate: handlers.onUpdate, create() {}, set() {}, rename() {}, remove() {}, close: () => closed.push(label)})))}};
    const v = fakeVm(true);
    load({GandiEditorHost: host})(v, host);
    v.emit('PROJECT_LOADED');
    assert.equal(releases.length, 2);
    releases[0]('old-project');
    await tick();
    assert.equal(v.provider, null, 'stale grant must not attach');
    assert.deepEqual(closed, ['old-project']);
    releases[1]('new-project');
    await tick();
    assert.notEqual(v.provider, null);
    assert.deepEqual(closed, ['old-project']);
});

test('updates from a closed session are ignored', async () => {
    let session;
    const host = {cloudVariables: {connect: async handlers => (session = {onUpdate: handlers.onUpdate,
        create() {}, set() {}, rename() {}, remove() {}, close() {}})}};
    const v = fakeVm(true);
    const dispose = load({GandiEditorHost: host})(v, host);
    await tick();
    session.onUpdate('☁ a', 1);
    dispose();
    session.onUpdate('☁ a', 2);
    assert.equal(v.posted.length, 1);
});
