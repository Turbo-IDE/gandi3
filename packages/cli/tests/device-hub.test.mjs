import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer, request as httpRequest} from 'node:http';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import WebSocket from 'ws';
import {createDeviceHub} from '../lib/device-hub.mjs';

const code = 'c'.repeat(48);
const editorOrigin = 'http://127.0.0.1:5173';
const secondOrigin = 'http://127.0.0.1:5174';
const editorId = 'a'.repeat(32);
const message = socket => new Promise(resolve => socket.once('message', data => resolve(JSON.parse(data.toString()))));
const cookieValue = (response, name) => response.headers.getSetCookie().find(value => value.startsWith(`${name}=`))?.split(';')[0];
const fixture = async options => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gandi-hub-test-'));
    const hub = createDeviceHub({code, port: 0, stateDir, log: () => {}, ...options});
    await hub.ready;
    const url = hub.endpoint;
    const request = async (route, options = {}) => fetch(`${url}${route}`, options);
    const editors = async () => (await (await request('/editors', {headers: {Authorization: `Bearer ${code}`}})).json()).result.editors;
    const authorize = async () => {
        const page = await request('/authorize');
        assert.equal(page.headers.get('referrer-policy'), 'same-origin');
        const html = await page.text();
        const nonce = html.match(/name="nonce" value="([a-f0-9]{48})"/)[1];
        const nonceCookie = cookieValue(page, 'gandi_authorizing');
        const response = await request('/authorize', {method: 'POST', headers: {Origin: url, Cookie: nonceCookie,
            'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({action: 'authorize', nonce}).toString()});
        assert.equal(response.status, 200);
        const deviceCookie = cookieValue(response, 'gandi_device');
        assert.ok(deviceCookie);
        return deviceCookie;
    };
    const connect = async (deviceCookie, id = editorId, origin = editorOrigin, title = 'Project one') => {
        const response = await request('/editor/connect', {method: 'POST', headers: {Origin: origin,
            Cookie: deviceCookie, 'Content-Type': 'application/json'}, body: JSON.stringify({editorId: id, title})});
        return {response, body: await response.json()};
    };
    const cleanup = async () => { await hub.close(); await fs.rm(stateDir, {recursive: true, force: true}); };
    return {hub, url, stateDir, request, editors, authorize, connect, cleanup};
};
test('editor revoke uses exact trusted Origin, cookie and JSON preflight without exposing a grant', async () => {
    const f = await fixture();
    try {
        const cookie = await f.authorize();
        const preflight = await f.request('/device/revoke', {method: 'OPTIONS', headers: {Origin: editorOrigin,
            'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type'}});
        assert.equal(preflight.status, 204);
        const headers = {Origin: editorOrigin, Cookie: cookie, 'Content-Type': 'application/json'};
        assert.equal((await f.request('/device/revoke', {method: 'POST', headers: {...headers, Origin: 'https://evil.example'}, body: '{}'})).status, 403);
        assert.equal((await f.request('/device/revoke', {method: 'POST', headers, body: '{"approve":true}'})).status, 400);
        const revoked = await f.request('/device/revoke', {method: 'POST', headers, body: '{}'});
        assert.equal(revoked.status, 200); assert.equal((await revoked.json()).result.revoked, true);
        assert.equal((await f.connect(cookie)).response.status, 401);
    } finally {await f.cleanup();}
});
const pair = async (credential, origin = editorOrigin, generation = 7, candidate = credential.pairingToken) => {
    const socket = new WebSocket(credential.wsEndpoint, {origin});
    await once(socket, 'open');
    const reply = message(socket);
    socket.send(JSON.stringify({type: 'pair', code: candidate, generation}));
    return {socket, reply: await reply};
};

test('device hub rejects invalid configuration and exposes only loopback listeners', async () => {
    for (const options of [{code: 'bad'}, {code, port: -1}, {code, port: 65536}, {code, port: 1.2}, {code, stateDir: ''}])
        assert.throws(() => createDeviceHub(options));
    const f = await fixture();
    try {
        assert.equal(f.hub.http.address().address, '127.0.0.1');
        assert.equal(f.hub.authorizationURL, `${f.url}/authorize`);
        assert.deepEqual(await f.editors(), []);
        assert.equal((await f.request('/editors')).status, 401);
        assert.equal((await f.request('/editors', {headers: {Authorization: `Bearer ${code}`, Origin: editorOrigin}})).status, 401);
        const hostileHostStatus = await new Promise((resolve, reject) => {
            const request = httpRequest(`${f.url}/authorize`, {headers: {Host: 'attacker.example'}}, response => {
                response.resume(); response.on('end', () => resolve(response.statusCode));
            });
            request.on('error', reject); request.end();
        });
        assert.equal(hostileHostStatus, 403);
    } finally { await f.cleanup(); }
});

test('authorization is an explicit same-origin, single-use CSRF-protected form; GET/query never grants', async () => {
    const f = await fixture();
    try {
        assert.equal((await f.request('/authorize?action=authorize')).status, 404);
        const page = await f.request('/authorize');
        const html = await page.text();
        assert.match(html, /Third-party extension code/);
        assert.match(html, /network/);
        assert.match(html, /127\.0\.0\.1/);
        assert.equal(html.includes(code), false);
        assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
        assert.equal(cookieValue(page, 'gandi_device'), undefined);
        for (const setCookie of page.headers.getSetCookie()) {
            assert.match(setCookie, /HttpOnly/); assert.match(setCookie, /SameSite=Strict/); assert.match(setCookie, /Max-Age=120/);
            assert.equal(setCookie.includes('Domain='), false);
        }
        const nonce = html.match(/name="nonce" value="([a-f0-9]{48})"/)[1];
        const nonceCookie = cookieValue(page, 'gandi_authorizing');
        const body = new URLSearchParams({action: 'authorize', nonce}).toString();
        const post = headers => f.request('/authorize', {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded', ...headers}, body});
        assert.equal((await post({Cookie: nonceCookie})).status, 403);
        assert.equal((await post({Cookie: nonceCookie, Origin: 'null'})).status, 403);
        assert.equal((await post({Cookie: nonceCookie, Origin: editorOrigin})).status, 403);
        assert.equal((await post({Origin: f.url})).status, 403);
        const invalid = await f.request('/authorize', {method: 'POST', headers: {Origin: f.url, Cookie: nonceCookie,
            'Content-Type': 'application/x-www-form-urlencoded'}, body: `${body}&unexpected=true`});
        assert.equal(invalid.status, 400);
        const accepted = await post({Cookie: nonceCookie, Origin: f.url});
        assert.equal(accepted.status, 200);
        const setCookie = accepted.headers.getSetCookie().find(value => value.startsWith('gandi_device='));
        assert.match(setCookie, /Path=\/; HttpOnly; SameSite=Strict; Max-Age=31536000/);
        assert.equal(setCookie.includes('Domain='), false);
        assert.equal((await post({Cookie: nonceCookie, Origin: f.url})).status, 403);
        const saved = JSON.parse(await fs.readFile(path.join(f.stateDir, 'device-grants.json'), 'utf8'));
        assert.equal(saved.grants.length, 1);
        assert.match(saved.grants[0], /^[a-f0-9]{64}$/);
        assert.equal(JSON.stringify(saved).includes(code), false);
        assert.equal(JSON.stringify(saved).includes(cookieValue(accepted, 'gandi_device').split('=')[1]), false);
    } finally { await f.cleanup(); }
});

test('browser connect requires device cookie and exact trusted Origin; CORS never reflects foreign origins or master', async () => {
    const f = await fixture();
    try {
        const attempt = await f.connect('');
        assert.equal(attempt.response.status, 401);
        assert.equal(attempt.body.error.code, 'E_DEVICE_AUTH_REQUIRED');
        assert.equal(attempt.body.error.authorizationURL, f.hub.authorizationURL);
        assert.equal(attempt.response.headers.get('access-control-allow-origin'), editorOrigin);
        assert.equal(attempt.response.headers.get('access-control-allow-credentials'), 'true');
        assert.equal(attempt.response.headers.get('vary'), 'Origin');
        assert.deepEqual(await f.editors(), []);
        const deviceCookie = await f.authorize();
        for (const origin of ['null', 'http://attacker.example', 'http://127.0.0.1.attacker.example:5173',
            'http://127.1:5173', `${editorOrigin}/`, `${editorOrigin}/path`, 'ftp://127.0.0.1:5173', f.url]) {
            const rejected = await f.connect(deviceCookie, editorId, origin);
            assert.equal(rejected.response.status, 403, origin);
            assert.equal(rejected.response.headers.get('access-control-allow-origin'), null);
            assert.equal(JSON.stringify(rejected.body).includes(code), false);
        }
        const native = await f.request('/editor/connect', {method: 'POST', headers: {Authorization: `Bearer ${code}`,
            'Content-Type': 'application/json'}, body: JSON.stringify({editorId, title: 'native'})});
        assert.equal(native.status, 403);
        const masterOnly = await f.request('/editor/connect', {method: 'POST', headers: {Origin: editorOrigin, Authorization: `Bearer ${code}`,
            'Content-Type': 'application/json'}, body: JSON.stringify({editorId, title: 'native'})});
        assert.equal(masterOnly.status, 401);
        const preflight = await f.request('/editor/connect', {method: 'OPTIONS', headers: {Origin: editorOrigin,
            'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type'}});
        assert.equal(preflight.status, 204);
        assert.equal(preflight.headers.get('access-control-allow-origin'), editorOrigin);
        assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST');
        assert.equal(preflight.headers.get('access-control-allow-headers'), 'Content-Type');
        for (const extra of [{'Access-Control-Request-Method': 'GET'}, {'Access-Control-Request-Headers': 'Authorization'},
            {Origin: 'https://evil.example'}]) {
            assert.equal((await f.request('/editor/connect', {method: 'OPTIONS', headers: {Origin: editorOrigin,
                'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'Content-Type', ...extra}})).status, 403);
        }
        for (const origin of ['http://localhost:5173', 'http://[::1]:5173', 'https://127.0.0.1:5173']) {
            const status = await f.request('/device/status', {headers: {Origin: origin, Cookie: deviceCookie}});
            assert.equal(status.status, 200);
            assert.equal(status.headers.get('access-control-allow-origin'), origin);
        }
        assert.deepEqual(await f.editors(), []);
    } finally { await f.cleanup(); }
});

test('two projects use isolated credentials and routes while CLI master authentication and binding remain intact', async () => {
    const f = await fixture();
    try {
        const deviceCookie = await f.authorize();
        const first = (await f.connect(deviceCookie)).body.result;
        const second = (await f.connect(deviceCookie, 'b'.repeat(32), secondOrigin, 'Project two')).body.result;
        assert.notEqual(first.pairingToken, code);
        assert.notEqual(second.pairingToken, first.pairingToken);
        assert.notEqual(first.wsEndpoint, second.wsEndpoint);
        assert.equal(first.endpoint, undefined);
        assert.deepEqual(first.grant, {persistent: true, capabilities: ['project', 'extensions', 'network']});
        const wrong = await pair(first, editorOrigin, 7, second.pairingToken);
        assert.equal(wrong.reply.code, 'E_BAD_CODE');
        await once(wrong.socket, 'close');
        const masterWrong = await pair(first, editorOrigin, 7, code);
        assert.equal(masterWrong.reply.code, 'E_BAD_CODE');
        await once(masterWrong.socket, 'close');
        const a = await pair(first);
        const b = await pair(second, secondOrigin, 11);
        assert.equal(a.reply.type, 'paired'); assert.equal(b.reply.type, 'paired');
        assert.notEqual(a.reply.session, b.reply.session);
        a.socket.on('message', frame => {
            const request = JSON.parse(frame.toString());
            if (request.type === 'request') a.socket.send(JSON.stringify({type: 'response', id: request.id, result: 'one'}));
        });
        b.socket.on('message', frame => {
            const request = JSON.parse(frame.toString());
            if (request.type === 'request') b.socket.send(JSON.stringify({type: 'response', id: request.id, result: 'two'}));
        });
        const editors = await f.editors();
        assert.equal(editors.length, 2);
        assert.equal(editors[0].paired, true);
        assert.equal(editors[0].generation, 7);
        assert.equal(editors[1].generation, 11);
        assert.equal(JSON.stringify(editors).includes(first.pairingToken), false);
        assert.equal(JSON.stringify(editors).includes(code), false);
        const call = async (record, method, session, bearer = code) => (await (await fetch(`${record.endpoint}/call`,
            {method: 'POST', headers: {Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json'},
                body: JSON.stringify({method, args: {}, session})})).json());
        assert.equal((await call(editors[0], 'get_overview')).result, 'one');
        assert.equal((await call(editors[1], 'get_overview')).result, 'two');
        assert.equal((await call(editors[0], 'run')).error.code, 'E_PROJECT_CHANGED');
        assert.equal((await call(editors[0], 'run', b.reply.session)).error.code, 'E_PROJECT_CHANGED');
        assert.equal((await call(editors[0], 'run', a.reply.session)).result, 'one');
        const httpDenied = await fetch(`${editors[0].endpoint}/status`, {headers: {Authorization: `Bearer ${first.pairingToken}`}});
        assert.equal(httpDenied.status, 401);
        const duplicate = (await f.connect(deviceCookie)).body.result;
        assert.deepEqual(duplicate, first);
        assert.equal((await f.editors())[0].session, a.reply.session);
        const foreign = new WebSocket(first.wsEndpoint, {origin: secondOrigin});
        await assert.rejects(once(foreign, 'open'), /401/);
    } finally { await f.cleanup(); }
});

test('malformed and oversized registration payloads fail without child creation', async () => {
    const f = await fixture();
    try {
        const deviceCookie = await f.authorize();
        for (const payload of [null, [], {editorId, title: 'x', extra: true}, {editorId: 'bad', title: 'x'},
            {editorId, title: 'x'.repeat(121)}, {editorId, title: 'line\nbreak'}, {editorId, title: {}},
            {editorId, title: 'x', constructor: {}}, {editorId, title: 'x', __proto__: {}}]) {
            // __proto__ in an object literal is not serialized; exercise it separately below.
            if (Object.keys(payload ?? {}).length === 2 && payload?.title === 'x') continue;
            const response = await f.request('/editor/connect', {method: 'POST', headers: {Origin: editorOrigin,
                Cookie: deviceCookie, 'Content-Type': 'application/json'}, body: JSON.stringify(payload)});
            assert.equal(response.status, 400);
        }
        for (const body of ['{"editorId":"' + editorId + '","title":"x","__proto__":{}}', '{', 'x'.repeat(32769)]) {
            const response = await f.request('/editor/connect', {method: 'POST', headers: {Origin: editorOrigin,
                Cookie: deviceCookie, 'Content-Type': 'application/json'}, body});
            assert.equal(response.status, body.length > 32768 ? 413 : 400);
        }
        assert.deepEqual(await f.editors(), []);
    } finally { await f.cleanup(); }
});

test('grants survive restart, are hashed and master-bound, and device status has no credential', async () => {
    const f = await fixture();
    let restarted;
    let rotated;
    try {
        const deviceCookie = await f.authorize();
        const token = deviceCookie.split('=')[1];
        const saved = JSON.parse(await fs.readFile(path.join(f.stateDir, 'device-grants.json'), 'utf8'));
        assert.deepEqual(saved.grants, [createHash('sha256').update(token).digest('hex')]);
        assert.equal(saved.masterHash, createHash('sha256').update(code).digest('hex'));
        await f.hub.close();
        restarted = createDeviceHub({code, port: 0, stateDir: f.stateDir, log: () => {}});
        await restarted.ready;
        const status = await (await fetch(`${restarted.endpoint}/device/status`, {headers: {Origin: editorOrigin, Cookie: deviceCookie}})).json();
        assert.deepEqual(status, {ok: true, result: {authorized: true, capabilities: ['project', 'extensions', 'network']}});
        assert.equal(JSON.stringify(status).includes(token), false);
        assert.deepEqual(restarted.listEditors(), []);
        await restarted.close();
        rotated = createDeviceHub({code: 'd'.repeat(48), port: 0, stateDir: f.stateDir, log: () => {}});
        await rotated.ready;
        const invalidated = await (await fetch(`${rotated.endpoint}/device/status`, {headers: {Origin: editorOrigin, Cookie: deviceCookie}})).json();
        assert.equal(invalidated.result.authorized, false);
        assert.deepEqual(JSON.parse(await fs.readFile(path.join(f.stateDir, 'device-grants.json'), 'utf8')).grants, []);
    } finally { await restarted?.close(); await rotated?.close(); await f.cleanup(); }
});

test('CLI revoke closes all child bridges, invalidates cookies, and browser revoke requires Origin and nonce cookie', async () => {
    const f = await fixture();
    try {
        const deviceCookie = await f.authorize();
        const credential = (await f.connect(deviceCookie)).body.result;
        const {socket} = await pair(credential);
        assert.equal((await f.request('/device/revoke', {method: 'POST', headers: {Cookie: deviceCookie}})).status, 403);
        assert.equal((await f.request('/device/revoke', {method: 'POST', headers: {Cookie: deviceCookie, Origin: editorOrigin}})).status, 403);
        const closed = once(socket, 'close');
        const revoked = await f.request('/device/revoke', {method: 'POST', headers: {Authorization: `Bearer ${code}`}});
        assert.equal(revoked.status, 200);
        await closed;
        assert.deepEqual(await f.editors(), []);
        assert.equal((await f.connect(deviceCookie)).response.status, 401);
        const nextCookie = await f.authorize();
        const page = await f.request('/authorize', {headers: {Cookie: nextCookie}});
        const nonce = (await page.text()).match(/name="nonce" value="([a-f0-9]{48})"/)[1];
        const body = new URLSearchParams({action: 'revoke', nonce}).toString();
        const headers = {Origin: f.url, Cookie: nextCookie, 'Content-Type': 'application/x-www-form-urlencoded'};
        assert.equal((await f.request('/device/revoke', {method: 'POST', headers, body})).status, 403);
        headers.Cookie = `${nextCookie}; ${cookieValue(page, 'gandi_authorizing')}`;
        assert.equal((await f.request('/device/revoke', {method: 'POST', headers, body})).status, 200);
        assert.equal((await f.connect(nextCookie)).response.status, 401);
    } finally { await f.cleanup(); }
});

test('eight active editors are bounded; registration retention is capped without changing paired sessions', async () => {
    const f = await fixture();
    try {
        const deviceCookie = await f.authorize();
        const credentials = [];
        const peers = [];
        for (let index = 1; index <= 8; index++) {
            const credential = (await f.connect(deviceCookie, index.toString(16).padStart(32, '0'))).body.result;
            credentials.push(credential);
            peers.push(await pair(credential));
        }
        assert.equal((await f.connect(deviceCookie, '9'.padStart(32, '0'))).response.status, 429);
        assert.equal((await f.editors()).length, 8);
        assert.deepEqual((await f.connect(deviceCookie, '1'.padStart(32, '0'))).body.result, credentials[0]);
        assert.equal((await f.editors())[0].session, peers[0].reply.session);
        const closed = once(peers[0].socket, 'close');
        peers[0].socket.close(); await closed;
        for (let index = 9; index <= 16; index++) {
            const connected = await f.connect(deviceCookie, index.toString(16).padStart(32, '0'));
            assert.equal(connected.response.status, 200);
            assert.equal((await f.editors()).length, 8);
        }
        assert.equal((await f.connect(deviceCookie, '11'.padStart(32, '0'))).response.status, 200);
        assert.equal((await f.editors()).length, 8);
        assert.equal((await f.editors())[0].session, peers[1].reply.session);
    } finally { await f.cleanup(); }
});

test('grant cap evicts oldest browser and never stores raw credentials', async () => {
    const f = await fixture();
    try {
        const first = await f.authorize();
        const registered = (await f.connect(first)).body.result;
        const {socket} = await pair(registered);
        const disconnected = once(socket, 'close');
        assert.equal((await f.editors())[0].paired, true);
        for (let index = 0; index < 16; index++) await f.authorize();
        await disconnected;
        const saved = JSON.parse(await fs.readFile(path.join(f.stateDir, 'device-grants.json'), 'utf8'));
        assert.equal(saved.grants.length, 16);
        assert.equal((await f.connect(first)).response.status, 401);
        assert.equal((await f.editors()).length, 0);
    } finally { await f.cleanup(); }
});

test('distinct device grants cannot retrieve another grant child token even with the same origin and editor ID', async () => {
    const f = await fixture();
    try {
        const first = await f.authorize(); const a = (await f.connect(first)).body.result;
        const second = await f.authorize(); const b = (await f.connect(second)).body.result;
        assert.notEqual(a.pairingToken, b.pairingToken); assert.notEqual(a.wsEndpoint, b.wsEndpoint);
        assert.equal((await f.connect(first)).body.result.pairingToken, a.pairingToken);
        assert.equal((await f.connect(second)).body.result.pairingToken, b.pairingToken);
    } finally {await f.cleanup();}
});
test('occupied hub port rolls startup back without mutating persistent grants', async () => {
    const occupied = createServer();
    occupied.listen(0, '127.0.0.1');
    await once(occupied, 'listening');
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gandi-hub-busy-'));
    const sentinel = JSON.stringify({masterHash: 'sentinel', grants: []});
    await fs.writeFile(path.join(stateDir, 'device-grants.json'), sentinel);
    const hub = createDeviceHub({code, port: occupied.address().port, stateDir, log: () => {}});
    try {
        await assert.rejects(hub.ready, {code: 'EADDRINUSE'});
        assert.equal(hub.http.listening, false);
        assert.equal(await fs.readFile(path.join(stateDir, 'device-grants.json'), 'utf8'), sentinel);
        assert.deepEqual(hub.listEditors(), []);
        await hub.close();
    } finally {
        await new Promise(resolve => occupied.close(resolve));
        await fs.rm(stateDir, {recursive: true, force: true});
    }
});

test('a tab that just lost its socket survives a sibling connecting; long-gone and never-paired leftovers are retired', async () => {
    const f = await fixture({staleUnpairedMs: 50, staleDisconnectedMs: 600});
    try {
        const deviceCookie = await f.authorize();
        const id = ch => ch.repeat(32);
        const a = (await f.connect(deviceCookie, id('a'))).body.result;
        const peerA = await pair(a);
        await new Promise(resolve => setTimeout(resolve, 120)); // A's registration is older than staleUnpairedMs
        const droppedA = once(peerA.socket, 'close');
        peerA.socket.close(); await droppedA;
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal((await f.connect(deviceCookie, id('b'))).response.status, 200);
        let ids = (await f.editors()).map(editor => editor.editorId);
        assert.ok(ids.includes(id('a')), 'a freshly disconnected tab is within its reconnect window');
        const state = (await f.editors()).find(editor => editor.editorId === id('a'));
        assert.equal(state.everPaired, true);
        assert.equal(typeof state.unpairedSince, 'number');
        // B never paired and is older than staleUnpairedMs; once C registers, B goes, A (still inside 600 ms) stays.
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal((await f.connect(deviceCookie, id('c'))).response.status, 200);
        ids = (await f.editors()).map(editor => editor.editorId);
        assert.ok(ids.includes(id('a')) && !ids.includes(id('b')), JSON.stringify(ids));
        // After the disconnect window passes, A is retired too.
        await new Promise(resolve => setTimeout(resolve, 700));
        assert.equal((await f.connect(deviceCookie, id('d'))).response.status, 200);
        ids = (await f.editors()).map(editor => editor.editorId);
        assert.ok(!ids.includes(id('a')), 'abandoned after the window: ' + JSON.stringify(ids));
    } finally { await f.cleanup(); }
});

test('a disconnected editor still holding an operation receipt is never retired', async () => {
    const f = await fixture({staleUnpairedMs: 20, staleDisconnectedMs: 20});
    try {
        const deviceCookie = await f.authorize();
        const a = (await f.connect(deviceCookie, 'a'.repeat(32))).body.result;
        const peerA = await pair(a);
        const listed = (await f.editors())[0];
        const asked = once(peerA.socket, 'message');
        const call = fetch(`${listed.endpoint}/call`, {method: 'POST', headers: {Authorization: `Bearer ${code}`},
            body: JSON.stringify({method: 'get_project_settings', args: {}, session: listed.session})}).then(r => r.json()).catch(() => null);
        await asked;
        const dropped = once(peerA.socket, 'close');
        peerA.socket.close(); await dropped; await call;
        await new Promise(resolve => setTimeout(resolve, 100));
        const mid = (await f.editors()).find(editor => editor.editorId === 'a'.repeat(32));
        assert.equal(mid?.busy, true, 'receipt kept after the socket dropped: ' + JSON.stringify(mid));
        assert.equal((await f.connect(deviceCookie, 'b'.repeat(32))).response.status, 200);
        assert.ok((await f.editors()).some(editor => editor.editorId === 'a'.repeat(32)), 'busy record survives a sibling connect');
    } finally { await f.cleanup(); }
});

test('a reloaded tab names its previous id: the hub links them only when the old page is gone', async () => {
    const f = await fixture();
    try {
        const deviceCookie = await f.authorize();
        const id = ch => ch.repeat(32);
        const connectAs = async (editorId, previous) => (await f.request('/editor/connect', {method: 'POST',
            headers: {Origin: editorOrigin, Cookie: deviceCookie, 'Content-Type': 'application/json'},
            body: JSON.stringify({editorId, title: 'Tab', ...(previous ? {previous} : {})})})).json();
        const a = (await connectAs(id('a'))).result;
        const peerA = await pair(a);
        // a duplicated tab inherits sessionStorage and names a, but a is still open: no succession
        const dup = await connectAs(id('d'), id('a'));
        assert.equal(dup.ok, true);
        assert.equal((await f.editors()).find(editor => editor.editorId === id('d')).lineage, undefined);
        // the reload: a's page is gone, the new page names it
        const dropped = once(peerA.socket, 'close');
        peerA.socket.close(); await dropped;
        await new Promise(resolve => setTimeout(resolve, 50));
        assert.equal((await connectAs(id('b'), id('a'))).ok, true);
        const listed = await f.editors();
        assert.deepEqual(listed.find(editor => editor.editorId === id('b')).lineage, [id('a')]);
        assert.ok(!listed.some(editor => editor.editorId === id('a')), 'the predecessor is retired at once');
        // a second reload carries the whole line
        const peerB = await pair((await connectAs(id('b'))).result);
        const droppedB = once(peerB.socket, 'close');
        peerB.socket.close(); await droppedB;
        await new Promise(resolve => setTimeout(resolve, 50));
        await connectAs(id('c'), id('b'));
        assert.deepEqual((await f.editors()).find(editor => editor.editorId === id('c')).lineage, [id('b'), id('a')]);
        // previous must be another 32-hex id
        assert.equal((await connectAs(id('e'), id('e'))).ok, false);
        assert.equal((await connectAs(id('e'), 'zz')).ok, false);
    } finally { await f.cleanup(); }
});

test('a disconnected editor whose operations all finished is retired when capacity is needed', async () => {
    const f = await fixture({staleUnpairedMs: 60000, staleDisconnectedMs: 60000});
    try {
        const deviceCookie = await f.authorize();
        const ids = [...'abcdef12'].map(ch => ch.repeat(32));
        const peers = [];
        for (const editorId of ids) { const made = await f.connect(deviceCookie, editorId); assert.equal(made.response.status, 200, JSON.stringify(made.body)); peers.push(await pair(made.body.result)); }
        // a finished call leaves a receipt on a's bridge; that must not keep it alive once its tab is gone
        const listed = (await f.editors()).find(editor => editor.editorId === ids[0]);
        const asked = once(peers[0].socket, 'message');
        const call = fetch(`${listed.endpoint}/call`, {method: 'POST', headers: {Authorization: `Bearer ${code}`},
            body: JSON.stringify({method: 'get_project_settings', args: {}, session: listed.session})}).then(r => r.json());
        const request = JSON.parse((await asked)[0].toString());
        peers[0].socket.send(JSON.stringify({type: 'response', id: request.id, result: {ok: 1}}));
        assert.equal((await call).ok, true);
        const dropped = once(peers[0].socket, 'close');
        peers[0].socket.close(); await dropped;
        await new Promise(resolve => setTimeout(resolve, 50));
        const ninth = await f.connect(deviceCookie, '3'.repeat(32));
        assert.equal(ninth.response.status, 200, JSON.stringify(ninth.body));
        assert.ok(!(await f.editors()).some(editor => editor.editorId === ids[0]));
        for (const peer of peers.slice(1)) peer.socket.close();
    } finally { await f.cleanup(); }
});
