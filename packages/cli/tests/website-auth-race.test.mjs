import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createWebsiteAuthorization} from '../lib/website-auth.mjs';

const site = 'https://gandi.kuke.ink', hub = 'http://127.0.0.1:17396';
const verifier = 'a'.repeat(64);
const hash = value => createHash('sha256').update(value).digest('hex');
const response = () => ({headers: {}, destroyed: false, setHeader(key, value) {this.headers[key] = value;},
    writeHead(status, headers) {this.status = status;Object.assign(this.headers, headers);}, end(body) {this.body = body;}});

test('stop during live grant eviction rolls persistent state back and cannot issue an undelivered token', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'gandi-website-race-'));
    const saved = {masterHash: 'b'.repeat(64), grants: Array.from({length: 16}, (_, index) => ({origin: site, hash: hash(String(index))}))};
    await fs.writeFile(path.join(home, 'website-grants.json'), JSON.stringify(saved));
    let entered, release;
    const evictionStarted = new Promise(resolve => {entered = resolve;});
    const evictionGate = new Promise(resolve => {release = resolve;});
    const auth = createWebsiteAuthorization({stateDir: home, masterHash: saved.masterHash,
        onRevoked: async removed => {assert.deepEqual(removed, [saved.grants[0].hash]);entered();await evictionGate;}});
    const call = async (url, body, origin = site, cookie = '', raw = false) => {
        const res = response();
        await auth.handle({url, method: body === undefined ? 'GET' : 'POST', headers: {origin, cookie,
            ...(body === undefined ? {} : {'content-type': raw ? 'application/x-www-form-urlencoded' : 'application/json'})}}, res,
        {hubOrigin: hub, readBody: async () => raw ? body : JSON.stringify(body), connect() {throw new Error('unused');}});
        return res;
    };
    try {
        await auth.ready;
        const begin = JSON.parse((await call('/website/authorization/begin', {challenge: hash(verifier)})).body).result;
        const url = new URL(begin.authorizationURL).pathname + new URL(begin.authorizationURL).search;
        const page = await call(url, undefined, hub);
        const nonce = /name="nonce" value="([a-f0-9]{64})"/.exec(page.body)[1];
        const cookie = page.headers['Set-Cookie'].split(';')[0];
        await call(url, new URLSearchParams({nonce, action: 'authorize'}).toString(), hub, cookie, true);
        const claim = call('/website/authorization/claim', {requestId: begin.requestId, verifier});
        const rejected = assert.rejects(claim, error => error.code === 'E_AUTHORIZATION_EXPIRED');
        await evictionStarted;
        const stopped = auth.close();
        release();await rejected;await stopped;
        const actual = JSON.parse(await fs.readFile(path.join(home, 'website-grants.json'), 'utf8'));
        assert.deepEqual(actual, saved);
    } finally {
        release?.();await auth.close();assert.equal(path.dirname(home), os.tmpdir());await fs.rm(home, {recursive: true, force: true});
    }
});
