// Real VM/helper cancellation regression, no network, servers or user projects.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';

const require = createRequire(import.meta.url);
const helper = require(fileURLToPath(new URL('../../../../vm/src/extension-support/extension-load-helper.js', import.meta.url)));
const makeVM = require(fileURLToPath(new URL('../../../../vm/test/fixtures/make-test-vm.js', import.meta.url)));
const {prepareExtensionScript, createdScriptLoader, withScratchAPI, createExtensionLoadContext} = helper;
const dom = new JSDOM('<!doctype html><body></body>', {url: 'https://editor.test/'});
const names = ['window', 'document', 'fetch', 'Scratch', 'IIFEExtensionInfoList', 'ExtensionLib', 'tempExt', 'scratchExtensions'];
const saved = names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]);
const vm = makeVM();
const manager = vm.extensionManager;
const downloads = [];
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => {resolve = a; reject = b;}); return {promise, resolve, reject}; };
const tick = () => new Promise(resolve => setImmediate(resolve));
const bounded = promise => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {timer = setTimeout(() => reject(new Error('test hung')), 2000);})])
        .finally(() => clearTimeout(timer));
};
const registration = id => `globalThis.__extensionCancellation.executed.push(${JSON.stringify(id)});
Scratch.extensions.register(new class { getInfo() { return {id:${JSON.stringify(id)},name:'Test',blocks:[]}; } });`;
const deliver = (download, source) => download.result.resolve({ok:true,status:200,url:download.url,text:async()=>source});
const startDownload = async operation => {
    const before = downloads.length;
    const promise = operation();
    await tick();
    assert.equal(downloads.length, before + 1);
    return {promise, download: downloads.at(-1)};
};
const globalsClean = () => {
    assert.equal(globalThis.Scratch, undefined);
    for (const name of names.slice(4)) assert.equal(globalThis[name], undefined, `${name} must not leak`);
    assert.equal(dom.window.document.querySelectorAll('script').length, 0, 'no executable src nodes may be pending');
};

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.__extensionCancellation = {executed: []};
globalThis.fetch = (url, options) => {
    const result = deferred();
    downloads.push({url:String(url),signal:options.signal,result});
    // Deliberately ignore abort: a misbehaving transport may deliver downloaded bytes late.
    return result.promise;
};
try {
    // No Scratch API during download; abort settles immediately even if fetch ignores it.
    const controller = new AbortController();
    const cancelled = await startDownload(() => manager.loadExtensionURL('https://extensions.test/cancelled.js', false,
        {signal:controller.signal}));
    globalsClean();
    controller.abort(Object.assign(new Error('cancel test'), {code:'E_CANCELLED'}));
    await assert.rejects(bounded(cancelled.promise), {code:'E_CANCELLED'});
    assert.equal(cancelled.download.signal.aborted, true);
    deliver(cancelled.download, registration('cancelled'));
    await tick();
    assert.deepEqual(globalThis.__extensionCancellation.executed, []);
    assert.equal(manager.isExtensionLoaded('cancelled'), false);
    globalsClean();

    // Headers alone are not preparation: cancellation while the response body is still being
    // downloaded must also prevent later evaluation of that text.
    const bodyController = new AbortController();
    const body = deferred();
    const bodyLoad = await startDownload(() => manager.loadExtensionURL('https://extensions.test/body.js', false,
        {signal:bodyController.signal}));
    bodyLoad.download.result.resolve({ok:true,status:200,url:bodyLoad.download.url,text:()=>body.promise});
    await tick();
    globalsClean();
    bodyController.abort(Object.assign(new Error('cancel body'), {code:'E_CANCELLED'}));
    await assert.rejects(bounded(bodyLoad.promise), {code:'E_CANCELLED'});
    body.resolve(registration('bodyCancelled'));
    await tick();
    assert.equal(globalThis.__extensionCancellation.executed.includes('bodyCancelled'), false);
    globalsClean();

    // Manager generation clear cancels loads without any caller options.
    const old = await startDownload(() => manager.loadExtensionURL('https://extensions.test/old.js'));
    manager.clearLoadedExtensions();
    await assert.rejects(bounded(old.promise), {code:'E_PROJECT_CHANGED'});
    deliver(old.download, registration('old'));
    await tick();
    assert.equal(manager.isExtensionLoaded('old'), false);
    assert.deepEqual(globalThis.__extensionCancellation.executed, []);
    globalsClean();

    // The next load still works, proving cancelled requests do not wedge the exclusive queue.
    const localeBeforeLive = vm.listenerCount('LOCALE_CHANGED');
    const live = await startDownload(() => manager.loadExtensionURL('https://extensions.test/live.js'));
    deliver(live.download, registration('live'));
    assert.deepEqual(await bounded(live.promise), ['live']);
    assert.equal(manager.isExtensionLoaded('live'), true);
    assert.equal(vm.listenerCount('LOCALE_CHANGED'), localeBeforeLive + 1, 'loaded translation remains live');
    assert.deepEqual(globalThis.__extensionCancellation.executed, ['live']);
    globalsClean();

    // CCW lookup can ignore cancellation, but its late URL must never begin a download.
    const lookup = deferred();
    vm.runtime.ccwAPI.getExtensionURLById = () => lookup.promise;
    const beforeLookup = downloads.length;
    const pendingLookup = manager.loadExtensionURL('ccwPending');
    await tick();
    manager.clearLoadedExtensions();
    await assert.rejects(bounded(pendingLookup), {code:'E_PROJECT_CHANGED'});
    lookup.resolve('https://extensions.test/late-lookup.js');
    await tick();
    assert.equal(downloads.length, beforeLookup);

    // Service promises already evaluated are not reversible, but registration stays fenced and
    // the API scope is cleaned before another queued request receives Scratch.
    const lib = deferred();
    globalThis.__extensionCancellation.lib = lib.promise;
    const localeBeforeLib = vm.listenerCount('LOCALE_CHANGED');
    const lateLib = await startDownload(() => manager.loadExternalExtensionToLibrary('https://extensions.test/library.js'));
    deliver(lateLib.download, 'globalThis.ExtensionLib = globalThis.__extensionCancellation.lib;');
    await tick();
    assert.ok(globalThis.Scratch, 'API exists only during authorized execution/registration');
    manager.clearLoadedExtensions();
    await assert.rejects(bounded(lateLib.promise), {code:'E_PROJECT_CHANGED'});
    await tick();
    globalsClean();
    lib.resolve({late: {info:{extensionId:'lateLib'},Extension:()=>class {}}});
    await tick();
    assert.equal(manager._customExtensionInfo.lateLib, undefined);
    assert.equal(vm.listenerCount('LOCALE_CHANGED'), localeBeforeLib, 'cancelled translation listener removed');
    const serviceResult = deferred();
    globalThis.__extensionCancellation.serviceResult = serviceResult.promise;
    const lateService = await startDownload(() => manager.loadExternalExtensionToLibrary('https://extensions.test/service.js'));
    deliver(lateService.download, 'globalThis.scratchExtensions={default:()=>globalThis.__extensionCancellation.serviceResult};');
    await tick();
    manager.clearLoadedExtensions();
    await assert.rejects(bounded(lateService.promise), {code:'E_PROJECT_CHANGED'});
    serviceResult.resolve({default:{lateService:{info:{extensionId:'lateService'},Extension:()=>class {}}}});
    await tick();
    assert.equal(manager._officialExtensionInfo.lateService, undefined);
    globalsClean();

    // Arbitrary constructor/getInfo code can synchronously invalidate the project. We cannot
    // undo that code, but the host must not insert the extension afterwards.
    const afterConstructor = await startDownload(() => manager.loadExternalExtensionToLibrary('https://extensions.test/constructor.js'));
    deliver(afterConstructor.download, `globalThis.tempExt={info:{extensionId:'constructorReset'},Extension:()=>class {
        constructor() { globalThis.__extensionCancellation.reset(); }
        getInfo() { return {id:'constructorReset',name:'Reset',blocks:[]}; }
    }};`);
    await bounded(afterConstructor.promise);
    globalThis.__extensionCancellation.reset = () => manager.clearLoadedExtensions();
    await assert.rejects(bounded(manager.loadExtensionURL('constructorReset')), {code:'E_PROJECT_CHANGED'});
    assert.equal(manager.isExtensionLoaded('constructorReset'), false);
    const staleInfo = await startDownload(() => manager.loadExternalExtensionToLibrary('https://extensions.test/get-info.js'));
    deliver(staleInfo.download, `Scratch.extensions.register({getInfo() {
        globalThis.__extensionCancellation.reset();
        return {id:'getInfoReset',name:'Reset',blocks:[]};
    }});`);
    await assert.rejects(bounded(staleInfo.promise), {code:'E_PROJECT_CHANGED'});
    assert.equal(manager._customExtensionInfo.getInfoReset, undefined);
    globalsClean();
    const factory = deferred();
    const factoryInfo = await startDownload(() => manager.loadExternalExtensionToLibrary('https://extensions.test/factory.js'));
    globalThis.__extensionCancellation.factory = factory.promise;
    deliver(factoryInfo.download, `globalThis.tempExt={info:{extensionId:'lateFactory'},
        Extension:()=>globalThis.__extensionCancellation.factory};`);
    await bounded(factoryInfo.promise);
    const pendingFactory = manager.loadExtensionURL('lateFactory');
    await tick();
    manager.clearLoadedExtensions();
    await assert.rejects(bounded(pendingFactory), {code:'E_PROJECT_CHANGED'});
    factory.resolve(class {getInfo(){return {id:'lateFactory',name:'Late',blocks:[]};}});
    await tick();
    assert.equal(manager.isExtensionLoaded('lateFactory'), false);
    globalsClean();

    // Aborted queued scope never executes its callback, even while an earlier scope is blocked.
    const activeController = new AbortController();
    const block = deferred();
    const originalScratch = {sentinel:true};
    globalThis.Scratch = originalScratch;
    let capturedRegister;
    const active = withScratchAPI(vm, () => {capturedRegister = globalThis.Scratch.extensions.register; return block.promise;},
        {signal:activeController.signal});
    const queuedController = new AbortController();
    let queuedRan = false;
    const queued = withScratchAPI(vm, () => {queuedRan=true;}, {signal:queuedController.signal});
    queuedController.abort(Object.assign(new Error('cancel queued'), {code:'E_CANCELLED'}));
    await assert.rejects(bounded(queued), {code:'E_CANCELLED'});
    assert.equal(queuedRan, false);
    activeController.abort(Object.assign(new Error('cancel active'), {code:'E_CANCELLED'}));
    await assert.rejects(bounded(active), {code:'E_CANCELLED'});
    await tick();
    assert.equal(globalThis.Scratch, originalScratch, 'preexisting global descriptor restored');
    assert.throws(() => capturedRegister({getInfo:()=>({id:'lateRegister'})}), {code:'E_CANCELLED'});
    delete globalThis.Scratch;
    block.resolve();
    await tick();
    await bounded(withScratchAPI(vm, () => undefined));
    globalsClean();

    // Fully prepared bytes may wait for the exclusive API scope. Cancellation removes this
    // queued scope so those bytes are never evaluated when the previous extension releases it.
    const blockerController = new AbortController();
    const blocker = deferred();
    const occupied = withScratchAPI(vm, () => blocker.promise, {signal:blockerController.signal});
    const bytesController = new AbortController();
    const queuedBytes = await startDownload(() => manager.loadExtensionURL('https://extensions.test/queued-bytes.js', false,
        {signal:bytesController.signal}));
    deliver(queuedBytes.download, registration('queuedBytes'));
    await tick();
    bytesController.abort(Object.assign(new Error('cancel queued bytes'), {code:'E_CANCELLED'}));
    await assert.rejects(bounded(queuedBytes.promise), {code:'E_CANCELLED'});
    blockerController.abort(Object.assign(new Error('release blocker'), {code:'E_CANCELLED'}));
    await assert.rejects(bounded(occupied), {code:'E_CANCELLED'});
    blocker.resolve();
    await tick();
    assert.equal(globalThis.__extensionCancellation.executed.includes('queuedBytes'), false);
    globalsClean();

    // Loader timeout rejects exactly once, never calls success late, and aborts its download.
    let success = 0; let failures = 0; let lastError;
    const loader = createdScriptLoader({url:'https://extensions.test/timeout.js',timeout:10,
        onSuccess:()=>success++,onError:error=>{failures++;lastError=error;}});
    await tick();
    const timedDownload = downloads.at(-1);
    await assert.rejects(bounded(loader), {code:'E_TIMEOUT'});
    assert.equal(lastError.code, 'E_TIMEOUT');
    assert.equal(failures, 1);
    assert.equal(timedDownload.signal.aborted, true);
    deliver(timedDownload, registration('timeout'));
    await tick();
    assert.equal(success, 0);
    assert.equal(failures, 1);
    assert.equal(globalThis.__extensionCancellation.executed.includes('timeout'), false);
    globalsClean();

    // Timeout inside the exclusive scope restores globals and releases queued work.
    const never = deferred();
    const timeoutScope = withScratchAPI(vm, () => never.promise, {timeout:10});
    const nextScope = withScratchAPI(vm, () => 'next');
    await assert.rejects(bounded(timeoutScope), {code:'E_TIMEOUT'});
    assert.equal(await bounded(nextScope), 'next');
    globalsClean();
    never.resolve();

    // Permission/project guard failure after fetched bytes settle blocks ALL execution.
    let allowed = true;
    let guardFailure;
    const guarded = createdScriptLoader({url:'https://extensions.test/guard.js',guard:()=>{
        if (!allowed) throw Object.assign(new Error('permission withdrawn'),{code:'E_PERM'});
    },onSuccess:()=>{throw new Error('unexpected success');},onError:error=>{guardFailure=error;}});
    await tick();
    allowed = false;
    deliver(downloads.at(-1), registration('guard'));
    await assert.rejects(bounded(guarded), {code:'E_PERM'});
    assert.equal(guardFailure.code, 'E_PERM');
    assert.equal(globalThis.__extensionCancellation.executed.includes('guard'), false);

    // Fail closed, not blob rewriting: relative AND bare module imports retain no falsely
    // promised semantics. They require a separately supported native module-graph boundary.
    for (const source of ['import "./dependency.js";', 'import value from "bare-package";',
        'globalThis.__extensionCancellation.executed.push("bad"); export default {};',
        'import("./dependency.js");', 'import /* comment */ ("./dependency.js");',
        'import\u00a0\u2028("./unicode.js");',
        'const template = `outer ${`inner ${import("./nested.js")}`}`;']) {
        const preparing = prepareExtensionScript('https://extensions.test/module.js');
        await tick();
        deliver(downloads.at(-1), source);
        await assert.rejects(bounded(preparing), {code:'E_EXTENSION_MODULE'});
    }
    assert.equal(globalThis.__extensionCancellation.executed.includes('bad'), false);

    // False import text must no longer prevent authorized registration, and preparation itself
    // still cannot execute anything. This follows the same guarded path as a real bundle.
    const literalBundle = await startDownload(() => manager.loadExtensionURL('https://extensions.test/literal.js'));
    deliver(literalBundle.download, `const parserMessage = "Trailing comma is not allowed in import()";
        const pattern = /import\\s*\\(/;
        const template = \`import("raw")\`;
        ${registration('literalImportText')}`);
    assert.deepEqual(await bounded(literalBundle.promise), ['literalImportText']);
    assert.equal(manager.isExtensionLoaded('literalImportText'), true);
    globalsClean();

    // Preparation/download/compilation and execution errors all settle onError; the old append
    // catch logged without rejecting, which wedged the load limiter.
    let executionFailure;
    const throws = createdScriptLoader({url:'https://extensions.test/throws.js',onSuccess:()=>{},
        onError:error=>{executionFailure=error;}});
    await tick();
    deliver(downloads.at(-1), 'throw new Error("execute failed");');
    await assert.rejects(bounded(throws), /execute failed/);
    assert.match(executionFailure.message, /execute failed/);
    const context = createExtensionLoadContext([],()=>{},10);
    await assert.rejects(bounded(context.wait(new Promise(()=>{}))), {code:'E_TIMEOUT'});
    context.dispose();
    globalsClean();
    console.log('Extension cancellation: delayed bytes, generation reset, signal/guard, CCW lookup, late registrations, queued/active scope cleanup, timeout and module boundary passed');
} finally {
    vm.quit();
    dom.window.close();
    delete globalThis.__extensionCancellation;
    for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis,name,descriptor);
        else delete globalThis[name];
    }
}
