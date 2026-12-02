const test = require('tap').test;
const fs = require('fs');
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const dispatch = require('../../src/dispatch/central-dispatch');
const BlockType = require('../../src/extension-support/block-type');

// 先建 host 再建 background，刻意让全局 runtime/extensions facade 指向后者。
const pair = t => {
    const host = makeTestVM();
    const background = makeTestVM();
    t.teardown(() => {
        host.disposeAll();
        background.disposeAll();
    });
    return {host, background};
};
const extension = (id, value) => ({
    name: value,
    getInfo () {
        return {id, name: this.name, blocks: [{opcode: 'value', blockType: BlockType.REPORTER, text: this.name}]};
    },
    value () {
        return value;
    }
});
const category = (vm, id) => vm.runtime._blockInfo.find(info => info.id === id);
const primitive = (vm, id) => vm.runtime._primitives[`${id}_value`];
const settle = () => new Promise(resolve => setImmediate(resolve));

test('同域双 VM：本地注册、同 ID 服务、refresh 和卸载只作用于拥有者', async t => {
    const {host, background} = pair(t);
    const hostExt = extension('ownerReporter', 'host');
    const backgroundExt = extension('ownerReporter', 'background');
    host.extensionManager.registerExtension('ownerReporter', hostExt);
    t.ok(host.extensionManager.isExtensionLoaded('ownerReporter'));
    t.equal(primitive(host, 'ownerReporter')(), 'host', 'host loaded 后立即有自己的 reporter');
    t.ok(category(host, 'ownerReporter'), 'host schema 同步注册');
    t.notOk(category(background, 'ownerReporter'), '背景未收到 host 元数据');
    t.notOk(primitive(background, 'ownerReporter'), '背景未收到 host 原语');
    background.extensionManager.registerExtension('ownerReporter', backgroundExt);
    const hostService = host.extensionManager._loadedExtensions.get('ownerReporter');
    const backgroundService = background.extensionManager._loadedExtensions.get('ownerReporter');
    t.not(hostService, backgroundService, '同 ID 本地服务不撞名');
    t.equal(primitive(host, 'ownerReporter')(), 'host');
    t.equal(primitive(background, 'ownerReporter')(), 'background');
    t.equal(host.runtime.extensionInstances.ownerReporter, hostExt);
    t.equal(background.runtime.extensionInstances.ownerReporter, backgroundExt);
    hostExt.name = 'host refreshed';
    await host.extensionManager.refreshBlocks('ownerReporter');
    t.equal(category(host, 'ownerReporter').name, 'host refreshed');
    t.equal(category(background, 'ownerReporter').name, 'background', 'refresh 不污染背景 schema');
    backgroundExt.name = 'background refreshed';
    await background.extensionManager.refreshBlocks(backgroundService);
    t.equal(category(background, 'ownerReporter').name, 'background refreshed');
    t.equal(category(host, 'ownerReporter').name, 'host refreshed');
    host.extensionManager.deleteExtensionById('ownerReporter');
    t.notOk(primitive(host, 'ownerReporter'));
    t.notOk(category(host, 'ownerReporter'));
    t.notOk(dispatch.services[hostService]);
    t.equal(dispatch.services[backgroundService], backgroundExt, '卸载保留另一 VM 服务');
    t.equal(primitive(background, 'ownerReporter')(), 'background');
});

test('clear 和 dispose 清理自己的服务/元数据，不影响同域其它 VM', async t => {
    const {host, background} = pair(t);
    host.extensionManager.registerExtension('ownerClear', extension('ownerClear', 'host'));
    background.extensionManager.registerExtension('ownerClear', extension('ownerClear', 'background'));
    const backgroundService = background.extensionManager._loadedExtensions.get('ownerClear');
    host.clear();
    t.notOk(host.extensionManager.isExtensionLoaded('ownerClear'));
    t.notOk(primitive(host, 'ownerClear'), 'clear 不残留旧原语');
    t.notOk(host.runtime.extensionInstances.ownerClear, 'clear 不残留本地实例');
    t.equal(primitive(background, 'ownerClear')(), 'background');
    host.extensionManager.registerExtension('ownerClear', extension('ownerClear', 'host again'));
    const hostService = host.extensionManager._loadedExtensions.get('ownerClear');
    background.disposeAll();
    t.notOk(dispatch.services[backgroundService]);
    t.notOk(background.extensionManager.isExtensionLoaded('ownerClear'));
    t.equal(dispatch.services[hostService], host.runtime.extensionInstances.ownerClear);
    t.equal(primitive(host, 'ownerClear')(), 'host again', 'dispose 不拆其它 VM 的原语');
    t.ok(category(host, 'ownerClear'));
});

test('异步元数据注册仍经服务调用，结果注册到拥有者；clear/dispose 取消迟到注册', async t => {
    const {host, background} = pair(t);
    const info = extension('ownerAsync', 'host async').getInfo();
    const serviceName = 'owner-registration-async-service';
    const provider = extension('ownerAsync', 'host async');
    provider.getInfo = () => Promise.resolve(info);
    dispatch.setServiceSync(serviceName, provider);
    host.extensionManager.loadingAsyncExtensions = 1;
    await host.extensionManager.registerExtensionService(serviceName);
    t.equal(primitive(host, 'ownerAsync')(), 'host async');
    t.notOk(category(background, 'ownerAsync'));
    t.equal(host.extensionManager.loadingAsyncExtensions, 0);
    for (const operation of ['clear', 'disposeAll']) {
        let release;
        const delayed = extension(`ownerLate${operation}`, 'late');
        delayed.getInfo = () => new Promise(resolve => { release = resolve; });
        const lateService = `owner-registration-late-${operation}`;
        dispatch.setServiceSync(lateService, delayed);
        const pending = host.extensionManager.registerExtensionService(lateService);
        host[operation]();
        await t.rejects(pending, {code: 'E_PROJECT_CHANGED'}, `${operation} 及时取消等待`);
        release(extension(`ownerLate${operation}`, 'late').getInfo());
        await settle();
        t.notOk(host.extensionManager.isExtensionLoaded(`ownerLate${operation}`));
        t.notOk(category(host, `ownerLate${operation}`));
        t.notOk(category(background, `ownerLate${operation}`));
        t.notOk(dispatch.services[lateService], '等待中的服务已由拥有者释放');
    }
});

test('异步 refresh 在换代后不复活 schema；原注册 guard 保留', async t => {
    const {host, background} = pair(t);
    const ext = extension('ownerRefresh', 'before');
    host.extensionManager.registerExtension('ownerRefresh', ext);
    let release;
    ext.getInfo = () => new Promise(resolve => { release = resolve; });
    const pending = host.extensionManager.refreshBlocks('ownerRefresh');
    host.clear();
    release(extension('ownerRefresh', 'late metadata').getInfo());
    await pending;
    t.notOk(category(host, 'ownerRefresh'));
    t.notOk(category(background, 'ownerRefresh'));
    const blocked = Object.assign(new Error('stale registration'), {code: 'E_PROJECT_CHANGED'});
    t.throws(() => host.extensionManager.registerExtension('ownerGuard', extension('ownerGuard', 'no'), false,
        () => { throw blocked; }), {code: 'E_PROJECT_CHANGED'});
    t.notOk(primitive(host, 'ownerGuard'));
    t.notOk(category(background, 'ownerGuard'));
});

test('公开 URL 装载到 owning VM，AbortSignal 和作品换代仍拒绝迟到源码', async t => {
    const {host, background} = pair(t);
    const savedFetch = global.fetch;
    t.teardown(() => { global.fetch = savedFetch; });
    const source = `((Scratch) => {
        const runtime = Scratch.runtime;
        Scratch.extensions.register(new class {
            getInfo() { return {id: 'ownerURL', name: 'URL owner', blocks: [
                {opcode: 'value', blockType: Scratch.BlockType.REPORTER, text: 'owner value'}]}; }
            value() { return runtime.ownerValue; }
        });
    })(Scratch);`;
    host.runtime.ownerValue = 'host URL';
    background.runtime.ownerValue = 'background URL';
    global.fetch = async url => ({ok: true, url, text: async () => source});
    await host.extensionManager.loadExtensionURL('https://extensions.test/owner.js');
    t.equal(primitive(host, 'ownerURL')(), 'host URL');
    t.notOk(category(background, 'ownerURL'));
    await background.extensionManager.loadExtensionURL('https://extensions.test/owner.js');
    t.equal(primitive(background, 'ownerURL')(), 'background URL');
    t.equal(primitive(host, 'ownerURL')(), 'host URL');
    for (const operation of ['signal', 'generation']) {
        let release;
        global.fetch = () => new Promise(resolve => { release = resolve; });
        const controller = new AbortController();
        const pending = host.extensionManager.loadExtensionURL(`https://extensions.test/${operation}.js`, false,
            {signal: controller.signal});
        await settle();
        if (operation === 'signal') controller.abort(Object.assign(new Error('cancelled'), {code: 'E_CANCELLED'}));
        else host.clear();
        await t.rejects(pending, {code: operation === 'signal' ? 'E_CANCELLED' : 'E_PROJECT_CHANGED'});
        release({ok: true, url: `https://extensions.test/${operation}.js`, text: async () => source});
        await settle();
        if (operation === 'generation') t.notOk(category(host, 'ownerURL'), '旧源码不能写回新作品');
        t.equal(primitive(background, 'ownerURL')(), 'background URL', '取消不破坏其它 VM');
    }
});

// 真实 bundle 可选：验证 metadata/primitive/实例归属；不假装无 renderer 单测覆盖视觉物理。
const particlesBundle = path.resolve(__dirname, '../../../editor/public/engine/gandi-particles.js');
test('真实 gandiParticles 同域双 VM 装载、refresh 和背景释放', {
    skip: !fs.existsSync(particlesBundle) && 'Sibling GUI particles bundle is not available'
}, async t => {
    const {host, background} = pair(t);
    const savedFetch = global.fetch;
    t.teardown(() => { global.fetch = savedFetch; });
    const source = fs.readFileSync(particlesBundle, 'utf8');
    global.fetch = async url => ({ok: true, url, text: async () => source});
    await host.extensionManager.loadExtensionURL('https://extensions.test/gandi-particles.js');
    const hostInstance = host.runtime.ext_gandiParticles;
    t.teardown(() => hostInstance.controller.dispose());
    t.ok(category(host, 'gandiParticles'));
    t.type(host.runtime._primitives.gandiParticles_rigCount, 'function');
    t.notOk(category(background, 'gandiParticles'));
    t.notOk(background.runtime._primitives.gandiParticles_rigCount);
    await background.extensionManager.loadExtensionURL('https://extensions.test/gandi-particles.js');
    const backgroundInstance = background.runtime.ext_gandiParticles;
    t.teardown(() => backgroundInstance.controller.dispose());
    t.not(hostInstance, backgroundInstance, '真实 bundle 实例不共享');
    t.equal(host.runtime.extensionInstances.gandiParticles, hostInstance);
    t.equal(background.runtime.extensionInstances.gandiParticles, backgroundInstance);
    await host.extensionManager.refreshBlocks('gandiParticles');
    t.equal(host.runtime.extensionInstances.gandiParticles, hostInstance, 'refresh 保留 host owning instance');
    background.disposeAll();
    t.ok(category(host, 'gandiParticles'));
    t.type(host.runtime._primitives.gandiParticles_rigCount, 'function', '背景销毁后 host reporter 仍在');
});
