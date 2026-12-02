import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {webcrypto} from 'node:crypto';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/agent/deviceConnection.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022}
}).outputText;
const moduleURL = 'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64');
const {defineDeviceClient, getDeviceAuthorizationURL, DEVICE_HUB_URL} = await import(moduleURL);
const token = 'a'.repeat(48);
const caps = ['project', 'extensions', 'network'];
const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status, headers: {'Content-Type': 'application/json'}
});
const success = value => json({ok: true, result: value});
const statusResult = authorized => ({authorized, capabilities: authorized ? [...caps] : []});
const connection = editorId => ({editorId, wsEndpoint: 'ws://127.0.0.1:17394',
    pairingToken: token, grant: {persistent: true, capabilities: [...caps]}});
const harness = (reply, overrides = {}) => {
    const calls = [], writes = [];
    const client = defineDeviceClient({crypto: webcrypto, getTitle: () => 'Project title',
        getOrigin: () => 'http://127.0.0.1:5173',
        sessionStorage: {setItem(key, value) {writes.push({key, value});}},
        fetch: async (url, options) => {
            calls.push({url, options});
            return reply ? reply(url, options, calls.length) : success(connection(JSON.parse(options.body).editorId));
        }, ...overrides});
    return {client, calls, writes};
};
const fails = code => error => {
    assert.equal(error.code, code);
    assert.equal(error.name, 'DeviceConnectionError');
    assert(!error.message.includes(token));
    assert(!JSON.stringify(error).includes(token));
    return true;
};

test('fixed authorization URL and credentialed CORS status/connect/revoke requests', async () => {
    assert.equal(DEVICE_HUB_URL, 'http://127.0.0.1:17396');
    assert.equal(getDeviceAuthorizationURL(), DEVICE_HUB_URL + '/authorize');
    const h = harness((url, options) => {
        if (url.endsWith('/device/status')) return success(statusResult(true));
        if (url.endsWith('/device/revoke')) return success({revoked: true});
        return success(connection(JSON.parse(options.body).editorId));
    });
    assert.equal(h.client.getDeviceAuthorizationURL(), getDeviceAuthorizationURL());
    assert.deepEqual(await h.client.deviceAuthorizationStatus(), statusResult(true));
    const result = await h.client.connectDeviceBridge();
    assert.match(result.editorId, /^[0-9a-f]{32}$/);
    assert.deepEqual(result.capabilities, caps);
    assert.deepEqual(result.grant, {persistent: true, capabilities: caps});
    assert.equal(result.pairingToken, token);
    await h.client.revokeDeviceAuthorization();
    assert.deepEqual(h.calls.map(({url}) => url), ['/device/status', '/editor/connect', '/device/revoke'].map(p => DEVICE_HUB_URL + p));
    assert.deepEqual(h.calls.map(({options}) => options.method), ['GET', 'POST', 'POST']);
    for (const {options} of h.calls) {
        assert.equal(options.credentials, 'include');
        assert.equal(options.mode, 'cors');
        assert.equal(options.redirect, 'error');
        assert.equal(options.cache, 'no-store');
        assert(options.signal instanceof AbortSignal);
        assert.equal(options.headers.Accept, 'application/json');
        assert(!JSON.stringify(options.headers).includes(token));
    }
    assert.equal(h.calls[0].options.body, undefined);
    assert.deepEqual(JSON.parse(h.calls[1].options.body), {editorId: result.editorId, title: 'Project title'});
    assert.equal(h.calls[1].options.headers['Content-Type'], 'application/json');
    assert.equal(h.calls[2].options.body, '{}');
    assert.equal(h.calls[2].options.headers['Content-Type'], 'application/json');
    assert(h.calls.every(({url}) => !url.endsWith('/authorize')), 'Client must not scrape the form CSRF nonce');
    const long = harness(undefined, {getTitle: () => 'Title\n' + '字'.repeat(200)});
    await long.client.connectDeviceBridge();
    const sentTitle = JSON.parse(long.calls[0].options.body).title;
    assert.equal(sentTitle.length, 120); assert(!/[\u0000-\u001f\u007f]/.test(sentTitle));
});

test('first authorization is never approved automatically, later reconnect succeeds', async () => {
    let authorized = false;
    const h = harness((_url, options) => authorized ? success(connection(JSON.parse(options.body).editorId)) :
        json({message: `secret ${token}`}, 401));
    await assert.rejects(h.client.connectDeviceBridge(), fails('E_DEVICE_AUTH_REQUIRED'));
    assert.equal(h.calls.length, 1);
    assert.equal(h.calls[0].url, DEVICE_HUB_URL + '/editor/connect');
    authorized = true;
    const result = await h.client.connectDeviceBridge();
    assert.equal(result.editorId, JSON.parse(h.calls[0].options.body).editorId);
    assert.equal(h.calls.length, 2);
});

test('401 maps consistently on status and revoke; unauthorized false is a valid status', async () => {
    const h = harness(() => json({authorized: false}, 401));
    await assert.rejects(h.client.deviceAuthorizationStatus(), fails('E_DEVICE_AUTH_REQUIRED'));
    await assert.rejects(h.client.revokeDeviceAuthorization(), fails('E_DEVICE_AUTH_REQUIRED'));
    assert.deepEqual(await harness(() => success(statusResult(false))).client.deviceAuthorizationStatus(), statusResult(false));
});

test('CORS/network/server absence failures never expose raw errors or secrets', async () => {
    for (const error of [new TypeError(`CORS blocked ${token}`), Error(`No server ${token}`), {secret: token}]) {
        const h = harness(() => {throw error;});
        await assert.rejects(h.client.connectDeviceBridge(), fails('E_NO_DEVICE_HUB'));
        await assert.rejects(h.client.deviceAuthorizationStatus(), fails('E_NO_DEVICE_HUB'));
        await assert.rejects(h.client.revokeDeviceAuthorization(), fails('E_NO_DEVICE_HUB'));
    }
});

test('cloned sessionStorage never reuses an editor ID; same-page reconnect does', async () => {
    const store = new Map([['gandi3.device.editorId', 'c'.repeat(32)]]);
    let reads = 0, writes = 0;
    const storage = {
        getItem() {reads++; throw Error('must not read cloned identity');},
        setItem(key, value) {writes++; assert.equal(key, 'gandi3.device.editorId'); store.set(key, value);}
    };
    const first = harness(undefined, {sessionStorage: storage});
    const a = await first.client.connectDeviceBridge();
    const second = harness(undefined, {sessionStorage: storage});
    const b = await second.client.connectDeviceBridge();
    const again = await first.client.connectDeviceBridge();
    assert.notEqual(a.editorId, b.editorId);
    assert.notEqual(a.editorId, 'c'.repeat(32));
    assert.equal(a.editorId, again.editorId);
    assert.equal(reads, 0);
    assert.equal(writes, 2);
    assert.equal(store.get('gandi3.device.editorId'), b.editorId);
    assert(!JSON.stringify([...store]).includes(token));
});

test('no pairing credential is persisted and denied storage does not break connections', async () => {
    const h = harness(undefined, {sessionStorage: {setItem() {throw Error('Storage blocked');}}});
    assert.equal((await h.client.connectDeviceBridge()).pairingToken, token);
    const normal = harness();
    const result = await normal.client.connectDeviceBridge();
    assert.deepEqual(normal.writes, [{key: 'gandi3.device.editorId', value: result.editorId}]);
    assert(!JSON.stringify(normal.writes).includes(token));
    assert(!normal.calls.some(({url}) => url.includes('/website/')),
        'Legacy same-site cookie flow must not use website credentials');
});

test('entropy source failures do not reveal secrets and never fall back to weak identities', async () => {
    const h = harness(undefined, {crypto: {getRandomValues() {throw Error(`entropy ${token}`);}}});
    await assert.rejects(h.client.connectDeviceBridge(), fails('E_NO_DEVICE_HUB'));
    assert.equal(h.calls.length, 0);
    assert.equal(h.writes.length, 0);
});

test('strict response identities, credentials, capability grants and object schemas', async () => {
    const mutations = [
        value => null, value => [], value => 'plain text',
        value => ({...value, editorId: 'f'.repeat(32)}),
        value => ({...value, pairingToken: 'a'.repeat(47)}),
        value => ({...value, pairingToken: 'A'.repeat(48)}),
        value => ({...value, pairingToken: 123}),
        value => ({...value, extraCredential: token}),
        value => ({...value, grant: null}),
        value => ({...value, grant: {...value.grant, persistent: false}}),
        value => ({...value, grant: {...value.grant, persistent: 'true'}}),
        value => ({...value, grant: {...value.grant, master: token}}),
        value => ({...value, grant: {...value.grant, capabilities: ['project', 'extensions']}}),
        value => ({...value, grant: {...value.grant, capabilities: [...caps, 'shell']}}),
        value => ({...value, grant: {...value.grant, capabilities: ['project', 'project', 'network']}})
    ];
    for (const mutate of mutations) {
        const h = harness((_url, options) => success(mutate(connection(JSON.parse(options.body).editorId))));
        await assert.rejects(h.client.connectDeviceBridge(), fails('E_DEVICE_RESPONSE'));
    }
    const reordered = harness((_url, options) => {
        const value = connection(JSON.parse(options.body).editorId);
        value.grant.capabilities.reverse();
        return success(value);
    });
    assert.deepEqual((await reordered.client.connectDeviceBridge()).capabilities, caps);
});

test('only the exact loopback root websocket endpoint is accepted', async () => {
    const rejected = ['ws://localhost:17394/', 'ws://127.0.0.2:17394/', 'ws://127.0.0.1:0/',
        'ws://127.0.0.1:65536/', 'ws://127.0.0.1:017394/',
        'wss://127.0.0.1:17394/', 'https://127.0.0.1:17394/', 'ws://127.0.0.1:17394/path',
        'ws://127.0.0.1:17394/?token=' + token, 'ws://127.0.0.1:17394/#secret',
        'ws://user:password@127.0.0.1:17394/', 'ws://127.0.0.1:17394/../',
        'ws://127.0.0.1:17394/./', 'ws://127.0.0.1:17394/\\', 'ws://2130706433:17394/',
        'ws://127.1:17394/', 'ws://[::1]:17394/', 'ws://127.0.0.1:17394/\n'];
    for (const wsEndpoint of rejected) {
        const h = harness((_url, options) => success({...connection(JSON.parse(options.body).editorId), wsEndpoint}));
        await assert.rejects(h.client.connectDeviceBridge(), fails('E_DEVICE_RESPONSE'));
    }
    for (const port of [1, 17394, 65535]) for (const suffix of ['', '/']) {
        const wsEndpoint = `ws://127.0.0.1:${port}${suffix}`;
        const h = harness((_url, options) => success({...connection(JSON.parse(options.body).editorId), wsEndpoint}));
        assert.equal((await h.client.connectDeviceBridge()).wsEndpoint, `ws://127.0.0.1:${port}/`);
    }
});

test('status/envelope/revoke schemas, HTTP errors and malformed JSON fail without echoing response bodies', async () => {
    for (const value of [null, [], {}, {authorized: 1, capabilities: caps}, {authorized: 'true', capabilities: caps},
        {authorized: true}, {authorized: true, capabilities: caps, secret: token},
        {authorized: true, capabilities: ['project', 'extensions']},
        {authorized: true, capabilities: ['project', 'project', 'network']},
        {authorized: true, capabilities: [...caps, 'shell']}, {authorized: false, capabilities: caps}]) {
        await assert.rejects(harness(() => success(value)).client.deviceAuthorizationStatus(), fails('E_DEVICE_RESPONSE'));
    }
    const malformedEnvelopes = [statusResult(true), {ok: true}, {result: statusResult(true)},
        {ok: 1, result: statusResult(true)}, {ok: true, result: statusResult(true), secret: token},
        {ok: true, result: statusResult(true), error: {code: 'E_SECRET', message: token}},
        {ok: false, error: {code: 'E_SECRET', message: token}},
        {ok: false, error: {code: 'E_DEVICE_AUTH_REQUIRED', message: token, extra: token}},
        {ok: false, error: {code: 1, message: token}}];
    for (const envelope of malformedEnvelopes)
        await assert.rejects(harness(() => json(envelope)).client.deviceAuthorizationStatus(), fails('E_DEVICE_RESPONSE'));
    await assert.rejects(harness(() => json({ok: false, error: {code: 'E_DEVICE_AUTH_REQUIRED', message: token}}))
        .client.deviceAuthorizationStatus(), fails('E_DEVICE_AUTH_REQUIRED'));
    await assert.rejects(harness((_url, options) => json(connection(JSON.parse(options.body).editorId)))
        .client.connectDeviceBridge(), fails('E_DEVICE_RESPONSE'));
    for (const result of [{}, {revoked: false}, {revoked: true, extra: token}, null])
        await assert.rejects(harness(() => success(result)).client.revokeDeviceAuthorization(), fails('E_DEVICE_RESPONSE'));
    await assert.rejects(harness(() => new Response(null, {status: 204})).client.revokeDeviceAuthorization(),
        fails('E_DEVICE_RESPONSE'));
    for (const response of [new Response(`bad ${token}`), json({secret: token}, 500), json({secret: token}, 403),
        new Response(Uint8Array.from([0xff])), new Response(null, {status: 204})]) {
        await assert.rejects(harness(() => response).client.deviceAuthorizationStatus(), fails('E_DEVICE_RESPONSE'));
    }
});

test('JSON streaming has a 64 KiB byte limit including multibyte content and misleading headers', async () => {
    for (const body of ['x'.repeat(65537), '字'.repeat(22000)]) {
        await assert.rejects(harness(() => new Response(body)).client.deviceAuthorizationStatus(), fails('E_DEVICE_RESPONSE'));
    }
    for (const length of ['65537', '9999999999999999999999', 'not-a-number']) {
        await assert.rejects(harness(() => new Response('{"authorized":true}', {headers: {'Content-Length': length}}))
            .client.deviceAuthorizationStatus(), fails('E_DEVICE_RESPONSE'));
    }
    let pulls = 0, cancelled = 0;
    const stream = new ReadableStream({
        pull(controller) {pulls++; controller.enqueue(new Uint8Array(32769));},
        cancel() {cancelled++;}
    }, {highWaterMark: 0});
    await assert.rejects(harness(() => new Response(stream, {headers: {'Content-Length': '1'}}))
        .client.deviceAuthorizationStatus(), fails('E_DEVICE_RESPONSE'));
    assert.equal(pulls, 2);
    assert.equal(cancelled, 1);
    const envelope = JSON.stringify({ok: true, result: statusResult(true)});
    const exact = envelope + ' '.repeat(65536 - envelope.length);
    assert.deepEqual(await harness(() => new Response(exact)).client.deviceAuthorizationStatus(), statusResult(true));
});

test('pre-aborted calls make no request and in-flight cancellation is safely bounded', async () => {
    const before = new AbortController(); before.abort(token);
    const h = harness();
    await assert.rejects(h.client.connectDeviceBridge(before.signal), fails('E_ABORT'));
    await assert.rejects(h.client.deviceAuthorizationStatus(before.signal), fails('E_ABORT'));
    assert.equal(h.calls.length, 0);
    assert.equal(h.writes.length, 0);
    let observed;
    const pending = harness((_url, options) => {observed = options.signal; return new Promise(() => {});});
    const abort = new AbortController();
    const request = pending.client.connectDeviceBridge(abort.signal);
    assert.equal(observed.aborted, false);
    abort.abort(token);
    await assert.rejects(request, fails('E_ABORT'));
    assert.equal(observed.aborted, true);
});

test('cancellation interrupts a stalled response stream and releases it', async () => {
    let cancelled = false;
    const h = harness(() => new Response(new ReadableStream({cancel() {cancelled = true;}})));
    const abort = new AbortController();
    const request = h.client.deviceAuthorizationStatus(abort.signal);
    await Promise.resolve(); await Promise.resolve();
    abort.abort(token);
    await assert.rejects(request, fails('E_ABORT'));
    assert.equal(cancelled, true);
});

test('all requests use the eight-second abort deadline, including ignored fetch signals', async () => {
    const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
    let expire, duration, cleared = 0, observed;
    globalThis.setTimeout = (callback, delay) => {expire = callback; duration = delay; return 42;};
    globalThis.clearTimeout = id => {assert.equal(id, 42); cleared++;};
    try {
        const h = harness((_url, options) => {observed = options.signal; return new Promise(() => {});});
        const request = h.client.deviceAuthorizationStatus();
        assert.equal(duration, 8000);
        expire();
        await assert.rejects(request, fails('E_NO_DEVICE_HUB'));
        assert.equal(observed.aborted, true);
        assert.equal(cleared, 1);
    } finally {globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear;}
});

test('browser exports use window.fetch, document title and one singleton page identity', async () => {
    const descriptors = new Map(['window', 'document', 'crypto', 'localStorage'].map(key =>
        [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const calls = [], writes = [];
    const fakeWindow = {sessionStorage: {setItem(key, value) {writes.push({key, value});}},
        async fetch(url, options) {
            assert.equal(this, fakeWindow);
            calls.push({url, options});
            if (url.endsWith('/device/status')) return success(statusResult(true));
            if (url.endsWith('/device/revoke')) return success({revoked: true});
            return success(connection(JSON.parse(options.body).editorId));
        }};
    try {
        Object.defineProperty(globalThis, 'window', {value: fakeWindow, configurable: true});
        Object.defineProperty(globalThis, 'document', {value: {title: 'Browser project'}, configurable: true});
        Object.defineProperty(globalThis, 'crypto', {value: webcrypto, configurable: true});
        Object.defineProperty(globalThis, 'localStorage', {get() {throw Error('No persistent credentials');}, configurable: true});
        const browser = await import(moduleURL + '#browser-singleton');
        const a = await browser.connectDeviceBridge();
        const b = await browser.connectDeviceBridge();
        assert.equal(a.editorId, b.editorId);
        assert.equal(writes.length, 1);
        assert.equal(JSON.parse(calls[0].options.body).title, 'Browser project');
        assert.deepEqual(await browser.deviceAuthorizationStatus(), statusResult(true));
        await browser.revokeDeviceAuthorization();
    } finally {
        for (const [key, descriptor] of descriptors) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    }
});
