import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {webcrypto, createHash} from 'node:crypto';
import http from 'node:http';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/agent/deviceConnection.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}
}).outputText;
const {defineDeviceClient, DEVICE_HUB_URL, WEBSITE_TOKEN_KEY} = await import(
    'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'));
const origin = 'https://gandi.kuke.ink';
const token = 'b'.repeat(64), id = 'a'.repeat(64), pairingToken = 'c'.repeat(48);
const capabilities = ['project', 'extensions', 'network'];
const urlFor = requestId => DEVICE_HUB_URL + '/website/authorize?request=' + requestId;
const success = value => new Response(JSON.stringify({ok: true, result: value}), {
    headers: {'Content-Type': 'application/json'}
});
const connection = editorId => ({editorId, wsEndpoint: 'ws://127.0.0.1:17394', pairingToken,
    grant: {persistent: true, capabilities}});
const popup = () => ({opener: {}, closed: false, navigations: [],
    location: {href: 'about:blank', replace(url) {this.href = url;}},
    close() {this.closed = true;}});
const errorIs = code => error => {
    assert.equal(error.code, code);
    assert(!error.message.includes(token));
    assert(!JSON.stringify(error).includes(token));
    assert(!error.message.includes(pairingToken));
    return true;
};
const harness = (reply, overrides = {}) => {
    const calls = [], writes = [], store = new Map(), popups = [];
    const storage = {getItem: key => store.get(key) ?? null,
        setItem(key, value) {writes.push({key, value}); store.set(key, value);},
        removeItem(key) {store.delete(key);}};
    const client = defineDeviceClient({crypto: webcrypto, getOrigin: () => origin,
        localStorage: storage, sessionStorage: null, getTitle: () => 'Project',
        openPopup() {const p = popup(); popups.push(p); return p;},
        async fetch(url, options) {
            calls.push({url, options});
            if (reply) return reply(url, options, calls.length);
            if (url.endsWith('/begin')) return success({requestId: id, authorizationURL: urlFor(id)});
            if (url.endsWith('/claim')) return success({token, capabilities});
            if (url.endsWith('/cancel')) return success({cancelled: true});
            if (url.endsWith('/revoke')) return success({revoked: true});
            if (url.endsWith('/status')) return success({authorized: true, capabilities});
            return success(connection(JSON.parse(options.body).editorId));
        }, ...overrides});
    return {client, calls, writes, store, storage, popups};
};
const settle = async predicate => {
    for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.fail('Operation did not reach expected state');
};

test('online startup without a saved valid token makes NO local network request or popup', async () => {
    for (const stored of [undefined, '', 'a'.repeat(63), 'A'.repeat(64), 'master-pairing-key']) {
        const h = harness();
        if (stored !== undefined) h.store.set(WEBSITE_TOKEN_KEY, stored);
        assert(h.client.usesWebsiteAuthorization());
        assert(!h.client.hasWebsiteAuthorization());
        assert.throws(() => h.client.getDeviceAuthorizationURL(), errorIs('E_DEVICE_AUTH_REQUIRED'));
        await assert.rejects(h.client.connectDeviceBridge(), errorIs('E_DEVICE_AUTH_REQUIRED'));
        await assert.rejects(h.client.deviceAuthorizationStatus(), errorIs('E_DEVICE_AUTH_REQUIRED'));
        await assert.rejects(h.client.revokeDeviceAuthorization(), errorIs('E_DEVICE_AUTH_REQUIRED'));
        assert.equal(h.calls.length, 0);
        assert.equal(h.popups.length, 0);
    }
});

test('popup opens synchronously, opener detached, SHA256 hex verifier challenge, token-only scoped persistence', async () => {
    const h = harness();
    const pending = h.client.authorizeWebsite();
    assert.equal(h.popups.length, 1, 'Popup must open before asynchronous crypto/network');
    assert.equal(h.popups[0].opener, null);
    assert.equal(h.calls.length, 0);
    await pending;
    assert.equal(h.popups[0].location.href, urlFor(id));
    assert.equal(h.popups[0].closed, false, 'Never close the human confirmation after success');
    const begin = JSON.parse(h.calls[0].options.body), claim = JSON.parse(h.calls[1].options.body);
    assert.deepEqual(Object.keys(begin), ['challenge']);
    assert.match(claim.verifier, /^[0-9a-f]{64}$/);
    assert.equal(begin.challenge, createHash('sha256').update(claim.verifier).digest('hex'));
    assert.notEqual(begin.challenge, claim.verifier);
    assert.equal(claim.requestId, id);
    assert.deepEqual(h.writes, [{key: WEBSITE_TOKEN_KEY, value: token}]);
    assert(!JSON.stringify(h.writes).includes(pairingToken));
    for (const {url, options} of h.calls) {
        assert(url.startsWith(DEVICE_HUB_URL + '/website/'));
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'error');
        assert.equal(options.mode, 'cors');
        assert.equal(options.headers['X-Gandi-Website-Token'], undefined);
        assert(!url.includes(token)); assert(!url.includes(claim.verifier));
    }
});

test('saved token reconnect/restart uses website connect/status/revoke and header, never cookie or master key', async () => {
    const h = harness(); await h.client.authorizeWebsite();
    const fresh = harness(undefined, {localStorage: h.storage});
    assert(fresh.client.hasWebsiteAuthorization());
    const result = await fresh.client.connectDeviceBridge();
    assert.equal(result.pairingToken, pairingToken);
    assert.deepEqual(await fresh.client.deviceAuthorizationStatus(), {authorized: true, capabilities});
    await fresh.client.revokeDeviceAuthorization();
    assert.deepEqual(fresh.calls.map(c => c.url), ['/website/connect', '/website/status', '/website/revoke'].map(p => DEVICE_HUB_URL + p));
    for (const {url, options} of fresh.calls) {
        assert.equal(options.credentials, 'omit');
        assert.equal(options.headers['X-Gandi-Website-Token'], token);
        assert(!url.includes(token)); assert(!options.body?.includes(token));
        assert(!JSON.stringify(options).includes(pairingToken));
    }
    assert.equal(fresh.calls[2].options.body, '{}');
    assert(!h.store.has(WEBSITE_TOKEN_KEY));
    await assert.rejects(fresh.client.connectDeviceBridge(), errorIs('E_DEVICE_AUTH_REQUIRED'));
    assert.equal(fresh.calls.length, 3);
});

test('all loopback origins can opt in and non-same-site defaults website; exact website allowlist', async () => {
    for (const local of ['http://127.0.0.1:5173', 'http://localhost:5173', 'http://[::1]:5173', 'https://127.0.0.1']) {
        const h = harness(undefined, {getOrigin: () => local, websiteAuthorization: true});
        assert(h.client.usesWebsiteAuthorization());
        await h.client.authorizeWebsite();
        await h.client.connectDeviceBridge();
        assert(h.calls.every(c => c.options.credentials === 'omit'));
    }
    for (const invalid of ['https://gandi.kuke.ink.evil.test', 'https://gandi.kuke.ink:444',
        'http://gandi.kuke.ink', 'https://evil.test', 'null', 'https://gandi.kuke.ink/',
        'http://127.0.0.1:65536', 'http://127.1:5173']) {
        const h = harness(undefined, {getOrigin: () => invalid});
        await assert.rejects(h.client.authorizeWebsite(), errorIs('E_DEVICE_AUTH_REQUIRED'));
        assert.equal(h.calls.length, 0); assert.equal(h.popups.length, 0);
    }
});

test('malicious popup URLs, request IDs and begin schemas never navigate or persist credentials', async () => {
    const invalidURLs = ['https://evil.test/website/authorize?request=' + id,
        'http://localhost:17396/website/authorize?request=' + id,
        DEVICE_HUB_URL + '/website/authorize?request=' + id + '&token=' + token,
        urlFor(id) + '#x', urlFor(id) + '&request=' + id,
        DEVICE_HUB_URL + '/website/../website/authorize?request=' + id,
        DEVICE_HUB_URL + '/website/authorize?request=' + id.toUpperCase(),
        DEVICE_HUB_URL.replace('127.0.0.1', 'user:secret@127.0.0.1') + '/website/authorize?request=' + id];
    const invalid = invalidURLs.map(authorizationURL => ({requestId: id, authorizationURL}));
    invalid.push({requestId: 'short', authorizationURL: urlFor(id)},
        {requestId: id, authorizationURL: urlFor(id), extra: token}, {authorizationURL: urlFor(id)}, null);
    for (const begin of invalid) {
        const h = harness(url => url.endsWith('/begin') ? success(begin) : success({cancelled: true}));
        await assert.rejects(h.client.authorizeWebsite(), errorIs('E_DEVICE_RESPONSE'));
        assert.equal(h.writes.length, 0);
        assert.equal(h.popups[0].location.href, 'about:blank');
        assert.equal(h.popups[0].closed, true);
        assert(!h.calls.some(c => c.url.endsWith('/claim')));
    }
});

test('strict claim schemas, scoped token length and capabilities, and byte guards', async () => {
    for (const claim of [{token: 'x'.repeat(64), capabilities}, {token: 'A'.repeat(64), capabilities},
        {token: 'a'.repeat(63), capabilities}, {token, capabilities: ['project']},
        {token, capabilities, extra: token}, {pending: false}, {pending: true, token}, null]) {
        const h = harness(url => url.endsWith('/begin') ? success({requestId: id, authorizationURL: urlFor(id)}) :
            url.endsWith('/claim') ? success(claim) : success({cancelled: true}));
        await assert.rejects(h.client.authorizeWebsite(), errorIs('E_DEVICE_RESPONSE'));
        assert.equal(h.writes.length, 0);
        assert(h.calls.some(c => c.url.endsWith('/cancel')));
    }
    const h = harness(() => new Response('x'.repeat(65537)));
    await assert.rejects(h.client.authorizeWebsite(), errorIs('E_DEVICE_RESPONSE'));
    assert.equal(h.writes.length, 0);
});

test('blocked popup, missing subtle crypto and storage denial fail safely or remain memory-only', async () => {
    const blocked = harness(undefined, {openPopup: () => null});
    await assert.rejects(blocked.client.authorizeWebsite(), errorIs('E_DEVICE_POPUP_BLOCKED'));
    assert.equal(blocked.calls.length, 0);
    const noHash = harness(undefined, {crypto: {getRandomValues: a => webcrypto.getRandomValues(a)}});
    await assert.rejects(noHash.client.authorizeWebsite(), errorIs('E_NO_DEVICE_HUB'));
    assert.equal(noHash.calls.length, 0); assert.equal(noHash.popups[0].closed, true);
    const deniedStorage = {getItem() {throw Error(token);}, setItem() {throw Error(token);}, removeItem() {throw Error(token);}};
    const h = harness(undefined, {localStorage: deniedStorage});
    await h.client.authorizeWebsite();
    await h.client.connectDeviceBridge();
    const reloaded = harness(undefined, {localStorage: deniedStorage});
    await assert.rejects(reloaded.client.connectDeviceBridge(), errorIs('E_DEVICE_AUTH_REQUIRED'));
    assert.equal(reloaded.calls.length, 0);
});

test('abort after begin cancels with request proof; late ignored claim cannot save token', async () => {
    let finish;
    const h = harness(url => url.endsWith('/begin') ? success({requestId: id, authorizationURL: urlFor(id)}) :
        url.endsWith('/claim') ? new Promise(resolve => {finish = resolve;}) : success({cancelled: true}));
    const controller = new AbortController();
    const pending = h.client.authorizeWebsite(controller.signal);
    await settle(() => finish);
    controller.abort(token);
    await assert.rejects(pending, errorIs('E_ABORT'));
    const claim = h.calls.find(c => c.url.endsWith('/claim'));
    const cancel = h.calls.find(c => c.url.endsWith('/cancel'));
    assert(cancel);
    assert.deepEqual(JSON.parse(cancel.options.body), JSON.parse(claim.options.body));
    assert.equal(cancel.options.credentials, 'omit');
    assert.equal(cancel.options.headers['X-Gandi-Website-Token'], undefined);
    finish(success({token, capabilities}));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.writes.length, 0); assert(!h.client.hasWebsiteAuthorization());
});

test('preabort never opens popup; abort during digest never begins; storage reentrant abort clears late credential', async () => {
    const pre = new AbortController(); pre.abort(token);
    const before = harness();
    await assert.rejects(before.client.authorizeWebsite(pre.signal), errorIs('E_ABORT'));
    assert.equal(before.calls.length, 0); assert.equal(before.popups.length, 0);
    let finishHash;
    const during = harness(undefined, {crypto: {getRandomValues: a => webcrypto.getRandomValues(a),
        subtle: {digest: () => new Promise(resolve => {finishHash = resolve;})}}});
    const ctrl = new AbortController(), pending = during.client.authorizeWebsite(ctrl.signal);
    ctrl.abort(); await assert.rejects(pending, errorIs('E_ABORT'));
    finishHash(new ArrayBuffer(32)); await new Promise(resolve => setImmediate(resolve));
    assert.equal(during.calls.length, 0);
    const reentrant = new AbortController(), store = new Map();
    const h = harness(undefined, {localStorage: {getItem: key => store.get(key),
        setItem(key, value) {store.set(key, value); reentrant.abort();}, removeItem: key => store.delete(key)}});
    await assert.rejects(h.client.authorizeWebsite(reentrant.signal), errorIs('E_ABORT'));
    assert.equal(store.size, 0); assert(!h.client.hasWebsiteAuthorization());
});

test('repeat click cancels prior proof, fences stale success, and leaves successful popup open', async () => {
    const completions = [];
    const h = harness(url => url.endsWith('/begin') ? success({requestId: id, authorizationURL: urlFor(id)}) :
        url.endsWith('/claim') ? new Promise(resolve => completions.push(resolve)) : success({cancelled: true}));
    const first = h.client.authorizeWebsite();
    const rejection = assert.rejects(first, errorIs('E_ABORT'));
    await settle(() => completions.length === 1);
    const second = h.client.authorizeWebsite();
    await rejection; await settle(() => completions.length === 2);
    completions[0](success({token: 'd'.repeat(64), capabilities}));
    completions[1](success({token, capabilities}));
    await second;
    assert.deepEqual(h.writes, [{key: WEBSITE_TOKEN_KEY, value: token}]);
    assert.equal(h.popups[0].closed, true); assert.equal(h.popups[1].closed, false);
});

test('120-second whole authorization deadline bounds pending claim and cancels the proof', async () => {
    const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
    let expire;
    globalThis.setTimeout = (callback, ms) => {
        if (ms === 120000) {expire = callback; return 'authorization-deadline';}
        return realSet(callback, ms);
    };
    globalThis.clearTimeout = timer => {if (timer !== 'authorization-deadline') realClear(timer);};
    try {
        const h = harness(url => url.endsWith('/begin') ? success({requestId: id, authorizationURL: urlFor(id)}) :
            url.endsWith('/claim') ? new Promise(() => {}) : success({cancelled: true}));
        const pending = h.client.authorizeWebsite();
        await settle(() => h.calls.some(c => c.url.endsWith('/claim')));
        expire();
        await assert.rejects(pending, errorIs('E_DEVICE_AUTH_TIMEOUT'));
        assert.equal(h.writes.length, 0); assert(h.calls.some(c => c.url.endsWith('/cancel')));
    } finally {globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear;}
});

test('401 clears saved token and never falls back; browser permission and network failures are safe generic', async () => {
    for (const path of ['connectDeviceBridge', 'deviceAuthorizationStatus', 'revokeDeviceAuthorization']) {
        const h = harness(() => new Response(token, {status: 401})); h.store.set(WEBSITE_TOKEN_KEY, token);
        await assert.rejects(h.client[path](), errorIs('E_DEVICE_AUTH_REQUIRED'));
        assert(!h.store.has(WEBSITE_TOKEN_KEY));
        await assert.rejects(h.client.connectDeviceBridge(), errorIs('E_DEVICE_AUTH_REQUIRED'));
        assert.equal(h.calls.length, 1); assert(h.calls[0].url.includes('/website/'));
    }
    for (const [error, code] of [[Object.assign(Error(token), {name: 'NotAllowedError'}), 'E_DEVICE_PERMISSION'],
        [TypeError(token), 'E_NO_DEVICE_HUB'], [Error(pairingToken), 'E_NO_DEVICE_HUB']]) {
        const h = harness(() => {throw error;});
        await assert.rejects(h.client.authorizeWebsite(), errorIs(code));
        assert.equal(h.writes.length, 0);
    }
});

test('owned-popup cleanup never closes a manually navigated user page', async () => {
    const p = popup();
    const h = harness(url => {
        if (url.endsWith('/begin')) return success({requestId: id, authorizationURL: urlFor(id)});
        p.location.href = 'https://example.test/user-page';
        return success({unexpected: token});
    }, {openPopup: () => p});
    await assert.rejects(h.client.authorizeWebsite(), errorIs('E_DEVICE_RESPONSE'));
    assert.equal(p.closed, false);
});

test('localMcp online startup never polls; user click authorizes; disconnect fences late success and restores phase', async () => {
    const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
    const originalSocket = Object.getOwnPropertyDescriptor(globalThis, 'WebSocket');
    const originalMocks = Object.getOwnPropertyDescriptor(globalThis, '__websiteLocalMcpMocks');
    let finish, timers = 0, serviceOffline = false;
    const scheduled = [];
    const sockets = [], toasts = [];
    const h = harness((url, options) => url.endsWith('/begin') ? success({requestId: id, authorizationURL: urlFor(id)}) :
        url.endsWith('/claim') ? new Promise(resolve => {finish = resolve;}) :
            url.endsWith('/cancel') ? success({cancelled: true}) : success(connection(JSON.parse(options.body).editorId)));
    const text = fs.readFileSync(new URL('../src/agent/localMcp.ts', import.meta.url), 'utf8');
    const stripped = text.replace(/^import[\s\S]*?;\r?$/gm, '');
    const dependencies = `const {useSyncExternalStore,t,tm,toast,callTool,connectDeviceBridge,
        revokeDeviceAuthorization,getDeviceAuthorizationURL,authorizeWebsite,usesWebsiteAuthorization,
        hasWebsiteAuthorization,authorizeDeviceOperation,observeApproval,createResponseOperation,
        onProjectOperationChange,projectOperationState}=globalThis.__websiteLocalMcpMocks;\n`;
    const javascript = ts.transpileModule(dependencies + stripped, {
        compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}
    }).outputText;
    try {
        Object.defineProperty(globalThis, 'window', {configurable: true, value: {
            clearTimeout() {}, setTimeout(callback) {timers++; scheduled.push(callback); return timers;}
        }});
        Object.defineProperty(globalThis, 'WebSocket', {configurable: true, value: class {
            static OPEN = 1;
            constructor(url) {this.url = url; this.readyState = 1; sockets.push(this);}
            close() {this.readyState = 3;}
            send() {}
        }});
        Object.defineProperty(globalThis, '__websiteLocalMcpMocks', {configurable: true, value: {
            useSyncExternalStore: () => {}, t: value => value, tm: value => value,
            toast: {success: value => toasts.push(value), warn() {}, error() {}}, callTool: () => {},
            connectDeviceBridge: signal => serviceOffline ? Promise.reject({code: 'E_NO_DEVICE_HUB'}) : h.client.connectDeviceBridge(signal),
            revokeDeviceAuthorization: () => h.client.revokeDeviceAuthorization(),
            getDeviceAuthorizationURL: () => h.client.getDeviceAuthorizationURL(),
            authorizeWebsite: signal => h.client.authorizeWebsite(signal),
            usesWebsiteAuthorization: () => true, hasWebsiteAuthorization: () => h.client.hasWebsiteAuthorization(),
            authorizeDeviceOperation() {}, observeApproval() {}, createResponseOperation() {},
            onProjectOperationChange() {}, projectOperationState: () => ({generation: 'test-generation'})
        }});
        const local = await import('data:text/javascript;base64,' + Buffer.from(javascript).toString('base64'));
        local.resumeLocalMcp();
        await settle(() => local.getLocalMcpState().phase === 'authorization');
        assert.equal(h.calls.length, 0); assert.equal(timers, 0); assert.equal(h.popups.length, 0);
        const connecting = local.authorizeLocalDevice();
        assert.equal(h.popups.length, 1, 'Nested click flow must still synchronously open popup');
        await settle(() => finish);
        local.disconnectLocalMcp();
        await connecting;
        finish(success({token, capabilities}));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(local.getLocalMcpState().phase, 'idle');
        assert.equal(h.writes.length, 0); assert.equal(sockets.length, 0); assert.equal(toasts.length, 0);
        assert.equal(timers, 0);
        finish = undefined;
        const successful = local.authorizeLocalDevice();
        await settle(() => finish);
        finish(success({token, capabilities}));
        await successful;
        assert.equal(sockets.length, 1);
        sockets[0].onmessage({data: JSON.stringify({type: 'paired', generation: 'test-generation', session: 'session'})});
        assert.equal(local.getLocalMcpState().phase, 'paired');
        assert.deepEqual(toasts, ['CLI 已连接']);
        local.disconnectLocalMcp();
        const previousPopupCount = h.popups.length;
        await local.authorizeLocalDevice();
        assert.equal(h.popups.length, previousPopupCount, 'Saved token reconnect must not reauthorize');
        assert.equal(sockets.length, 2);
        local.disconnectLocalMcp();
        serviceOffline = true;
        local.resumeLocalMcp();
        await settle(() => local.getLocalMcpState().phase === 'waiting');
        assert.equal(timers, 1, 'An already-authorized tab waits with bounded backoff for CLI restart');
        serviceOffline = false;
        scheduled[0]();
        await settle(() => sockets.length === 3);
        assert.equal(h.popups.length, previousPopupCount, 'CLI restart never repeats website authorization');
        local.disconnectLocalMcp();
    } finally {
        for (const [key, descriptor] of [['window', originalWindow], ['WebSocket', originalSocket],
            ['__websiteLocalMcpMocks', originalMocks]]) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
        }
    }
});

test('node HTTP website harness: no cookies/nonces; challenge proof, pending, one-time claim and cancel replay', async () => {
    // This server is a protocol fixture, not a browser/human-approval substitute. Production
    // human POST/nonce and allowlist enforcement are independently tested by the hub owner.
    const records = new Map(), requests = [];
    const server = http.createServer(async (req, res) => {
        let text = ''; for await (const chunk of req) text += chunk;
        requests.push({path: req.url, headers: req.headers});
        assert.equal(req.headers.origin, origin); assert.equal(req.headers.cookie, undefined);
        const body = text ? JSON.parse(text) : {};
        let result;
        if (req.url.endsWith('/begin')) {
            const requestId = webcrypto.getRandomValues(new Uint8Array(32));
            const hex = Buffer.from(requestId).toString('hex');
            records.set(hex, {challenge: body.challenge, pending: true});
            result = {requestId: hex, authorizationURL: urlFor(hex)};
        } else if (req.url.endsWith('/claim') || req.url.endsWith('/cancel')) {
            const record = records.get(body.requestId);
            if (!record || createHash('sha256').update(body.verifier).digest('hex') !== record.challenge) {
                res.writeHead(401); res.end('{}'); return;
            }
            if (req.url.endsWith('/cancel')) {records.delete(body.requestId); result = {cancelled: true};}
            else if (record.pending) {record.pending = false; result = {pending: true};}
            else {records.delete(body.requestId); result = {token, capabilities};}
        } else result = connection(body.editorId);
        res.writeHead(200, {'Content-Type': 'application/json'}); res.end(JSON.stringify({ok: true, result}));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const calls = [];
    try {
        const h = harness(undefined, {async fetch(url, options) {
            calls.push({url, options});
            return fetch(base + new URL(url).pathname, {...options, headers: {...options.headers, Origin: origin}});
        }});
        await h.client.authorizeWebsite(); await h.client.connectDeviceBridge();
        const claim = calls.find(c => c.url.endsWith('/claim'));
        const replay = await fetch(base + '/website/authorization/claim', {
            method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json'}, body: claim.options.body});
        assert.equal(replay.status, 401);
        const beginResponse = await fetch(base + '/website/authorization/begin', {method: 'POST',
            headers: {Origin: origin}, body: JSON.stringify({challenge: createHash('sha256').update('e'.repeat(64)).digest('hex')})});
        const {result: begin} = await beginResponse.json();
        const proof = JSON.stringify({requestId: begin.requestId, verifier: 'e'.repeat(64)});
        for (const [path, status] of [['cancel', 200], ['claim', 401], ['cancel', 401]]) {
            const response = await fetch(base + '/website/authorization/' + path, {method: 'POST',
                headers: {Origin: origin}, body: proof});
            assert.equal(response.status, status);
        }
        assert(requests.every(r => !r.path.includes('/authorize?') && !r.headers.cookie));
        assert.equal(calls.find(c => c.url.endsWith('/connect')).options.headers['X-Gandi-Website-Token'], token);
    } finally {await new Promise(resolve => server.close(resolve));}
});
