import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomBytes, createHash} from 'node:crypto';
import {once} from 'node:events';
import WebSocket from 'ws';
import {createDeviceHub} from '../lib/device-hub.mjs';

const master = 'a'.repeat(48);
const site = 'https://gandi.kuke.ink';
const verifier = () => randomBytes(32).toString('hex');
const challenge = value => createHash('sha256').update(value).digest('hex');
const fixture = async () => {
    const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gandi-website-'));
    let hub = createDeviceHub({code: master, port: 0, stateDir, log() {}});
    await hub.ready;
    const request = (route, body, origin = site, token) => fetch(hub.endpoint + route, {
        method: body === undefined ? 'GET' : 'POST', headers: {Origin: origin,
            ...(body === undefined ? {} : {'Content-Type': 'application/json'}),
            ...(token ? {'X-Gandi-Website-Token': token} : {})}, ...(body === undefined ? {} : {body: JSON.stringify(body)})
    });
    const begin = async () => {
        const proof = verifier();
        const response = await request('/website/authorization/begin', {challenge: challenge(proof)});
        assert.equal(response.status, 200);
        const value = (await response.json()).result;
        return {...value, verifier: proof};
    };
    const consent = async value => {
        const page = await fetch(value.authorizationURL);
        assert.equal(page.status, 200);
        const html = await page.text();
        assert.match(html, /https:\/\/gandi.kuke.ink/);
        assert(!html.includes(value.verifier));
        const nonce = /name="nonce" value="([a-f0-9]{64})"/.exec(html)[1];
        const cookie = page.headers.getSetCookie()[0].split(';')[0];
        const options = {method: 'POST', headers: {Origin: hub.endpoint, Cookie: cookie,
            'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({nonce, action: 'authorize'}).toString()};
        const accepted = await fetch(value.authorizationURL, options);
        assert.equal(accepted.status, 200);
        assert(!(await accepted.text()).includes(master));
        return options;
    };
    const claim = value => request('/website/authorization/claim', {requestId: value.requestId, verifier: value.verifier});
    const grant = async () => {
        const value = await begin();await consent(value);
        return (await (await claim(value)).json()).result.token;
    };
    const connect = token => request('/website/connect', {editorId: 'b'.repeat(32), title: 'Online project'}, site, token);
    return {stateDir, request, begin, consent, claim, grant, connect, get hub() {return hub;},
        restart: async () => {await hub.close();hub = createDeviceHub({code: master, port: 0, stateDir, log() {}});await hub.ready;},
        cleanup: async () => {await hub.close();assert.equal(path.dirname(stateDir), os.tmpdir());await fs.rm(stateDir, {recursive: true, force: true});}};
};

test('online grant requires native human consent and verifier; website token works without cookies', async () => {
    const f = await fixture();
    try {
        const value = await f.begin();
        assert.equal((await f.connect('')).status, 401);
        assert.deepEqual((await (await f.claim(value)).json()).result, {pending: true});
        const wrongProof = await f.claim({...value, verifier: verifier()});assert.equal(wrongProof.status, 401);
        const wrongOrigin = await f.request('/website/authorization/claim', {requestId: value.requestId, verifier: value.verifier}, 'http://127.0.0.1:5300');
        assert.equal(wrongOrigin.status, 401);
        const options = await f.consent(value);
        assert.equal((await fetch(value.authorizationURL, options)).status, 403);
        const claimed = (await (await f.claim(value)).json()).result;
        assert.match(claimed.token, /^[a-f0-9]{64}$/);
        assert.deepEqual(claimed.capabilities, ['project', 'extensions', 'network']);
        assert.equal((await f.claim(value)).status, 401);
        const response = await f.connect(claimed.token);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('access-control-allow-origin'), site);
        assert.equal(response.headers.get('access-control-allow-credentials'), null);
        const connection = (await response.json()).result;
        assert.notEqual(connection.pairingToken, master);
        assert.equal((await f.request('/website/status', undefined, 'http://127.0.0.1:5300', claimed.token)).status, 200);
        assert.equal((await (await f.request('/website/status', undefined, 'http://127.0.0.1:5300', claimed.token)).json()).result.authorized, false);
        const socket = new WebSocket(connection.wsEndpoint, {origin: site});await once(socket, 'open');
        const paired = once(socket, 'message');socket.send(JSON.stringify({type: 'pair', code: connection.pairingToken, generation: 'online'}));
        assert.equal(JSON.parse((await paired)[0]).type, 'paired');
        const closed = once(socket, 'close');
        const revoked = await f.request('/website/revoke', {}, site, claimed.token);assert.equal(revoked.status, 200);
        await closed;
        assert.equal((await f.connect(claimed.token)).status, 401);
        const undelivered = await f.begin();await f.consent(undelivered);
        const issued = (await (await f.claim(undelivered)).json()).result.token;
        assert.equal((await f.connect(issued)).status, 200);
        assert.equal((await f.request('/website/authorization/cancel', {requestId: undelivered.requestId,
            verifier: undelivered.verifier})).status, 200);
        assert.equal((await f.connect(issued)).status, 401);
        const saved = await fs.readFile(path.join(f.stateDir, 'website-grants.json'), 'utf8');
        assert(!saved.includes(claimed.token));assert(!saved.includes(master));
    } finally {await f.cleanup();}
});

test('website authorization is origin scoped, cancellable, one-use, bounded and persistent across hub restarts', async () => {
    const f = await fixture();
    try {
        for (const origin of ['https://evil.example', 'https://gandi.kuke.ink.evil.example', 'null', 'https://gandi.kuke.ink/']) {
            const response = await f.request('/website/authorization/begin', {challenge: challenge(verifier())}, origin);
            assert.equal(response.status, 403);assert.equal(response.headers.get('access-control-allow-origin'), null);
        }
        const value = await f.begin();
        assert.equal((await f.request('/website/authorization/cancel', {requestId: value.requestId, verifier: value.verifier})).status, 200);
        assert.equal((await fetch(value.authorizationURL)).status, 410);
        assert.equal((await f.claim(value)).status, 401);
        const cancelledAfterConsent = await f.begin();
        await f.consent(cancelledAfterConsent);
        assert.equal((await f.request('/website/authorization/cancel', {requestId: cancelledAfterConsent.requestId,
            verifier: cancelledAfterConsent.verifier})).status, 200);
        assert.equal((await f.claim(cancelledAfterConsent)).status, 401);
        const noUnclaimedGrant = JSON.parse(await fs.readFile(path.join(f.stateDir, 'website-grants.json'), 'utf8'));
        assert.deepEqual(noUnclaimedGrant.grants, []);
        const token = await f.grant();
        const saved = await fs.readFile(path.join(f.stateDir, 'website-grants.json'), 'utf8');
        assert(!saved.includes(token));assert.match(saved, /"hash":"[a-f0-9]{64}"/);
        await f.restart();
        assert.equal((await f.connect(token)).status, 200);
        const revoked = await fetch(f.hub.endpoint + '/device/revoke', {method: 'POST', headers: {Authorization: `Bearer ${master}`}});
        assert.equal(revoked.status, 200);assert.equal((await f.connect(token)).status, 401);
        for (let index = 0; index < 32; index++) await f.begin();
        assert.equal((await f.request('/website/authorization/begin', {challenge: challenge(verifier())})).status, 429);
    } finally {await f.cleanup();}
});

test('website preflight and service lifecycle never authorize foreign websites or CLI master browser calls', async () => {
    const f = await fixture();
    try {
        const preflight = await fetch(f.hub.endpoint + '/website/connect', {method: 'OPTIONS', headers: {Origin: site,
            'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-gandi-website-token'}});
        assert.equal(preflight.status, 204);assert.equal(preflight.headers.get('access-control-allow-origin'), site);
        assert.equal(preflight.headers.get('access-control-allow-credentials'), null);
        const token = await f.grant();
        const malformed = await f.request('/website/connect', {editorId: 'b'.repeat(32), title: 'x', approve: true}, site, token);
        assert.equal(malformed.status, 400);
        assert.equal((await fetch(f.hub.endpoint + '/service/status')).status, 401);
        assert.equal((await fetch(f.hub.endpoint + '/service/stop', {method: 'POST', headers: {Origin: site, Authorization: `Bearer ${master}`}})).status, 401);
        const status = await fetch(f.hub.endpoint + '/service/status', {headers: {Authorization: `Bearer ${master}`}});
        assert.deepEqual((await status.json()).result, {service: 'gandi-cli', version: '0.1.0', pid: process.pid});
    } finally {await f.cleanup();}
});
