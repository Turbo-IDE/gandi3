import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';

const serviceSource = fs.readFileSync(new URL('../lib/service.mjs', import.meta.url), 'utf8');
const configURL = new URL('../lib/config.mjs', import.meta.url).href;
const savedCode = 'c'.repeat(48);
const listen = server => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve(`http://127.0.0.1:${server.address().port}`);
    });
});
const close = server => new Promise(resolve => {
    if (!server.listening) return resolve();
    server.close(resolve);
    server.closeAllConnections?.();
});
const send = (response, value, status = 200) => {
    response.writeHead(status, {'Content-Type': 'application/json'});
    response.end(JSON.stringify(value));
};
const privateFixture = async (t, {credential = true, mode = 'normal', startupDelay = 0, server} = {}) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-service-test-'));
    const credentialPath = path.join(home, 'cli-pairing.json');
    const originalCredential = JSON.stringify({code: savedCode, created: 'unchanged'});
    if (credential) fs.writeFileSync(credentialPath, originalCredential, {mode: 0o600});
    const oldEnv = Object.fromEntries(['GANDI_CLI_HOME', 'GANDI_CLI_ENDPOINT', 'GANDI_CLI_HTTP_PORT', 'GANDI_CLI_WS_PORT']
        .map(key => [key, process.env[key]]));
    process.env.GANDI_CLI_HOME = home;
    for (const key of ['GANDI_CLI_ENDPOINT', 'GANDI_CLI_HTTP_PORT', 'GANDI_CLI_WS_PORT']) delete process.env[key];
    const reserved = server ?? createServer();
    const endpoint = await listen(reserved);
    if (!server) await close(reserved);
    const configShim = path.join(home, 'config-shim.mjs');
    fs.writeFileSync(configShim, `export * from ${JSON.stringify(configURL)};\n` +
        `export const deviceHubEndpoint = () => ${JSON.stringify(endpoint)};\n`);
    const spawnShim = path.join(home, 'spawn-shim.mjs');
    fs.writeFileSync(spawnShim, `import {spawn as realSpawn} from 'node:child_process';
export const children = [];
export const calls = [];
export const spawn = (...args) => {
    calls.push(args);
    const child = realSpawn(...args);
    children.push(child);
    return child;
};\n`);
    const modulePath = path.join(home, 'service.mjs');
    assert.equal(serviceSource.split("'./config.mjs'").length - 1, 1);
    assert.equal(serviceSource.split("'node:child_process'").length - 1, 1);
    fs.writeFileSync(modulePath, serviceSource
        .replace("'./config.mjs'", JSON.stringify(pathToFileURL(configShim).href))
        .replace("'node:child_process'", JSON.stringify(pathToFileURL(spawnShim).href))
        .replace('const START_TIMEOUT_MS = 10000;', 'const START_TIMEOUT_MS = 1800;')
        .replace('const STOP_TIMEOUT_MS = 5000;', 'const STOP_TIMEOUT_MS = 1000;')
        .replace('const REQUEST_TIMEOUT_MS = 750;', 'const REQUEST_TIMEOUT_MS = 120;')
        .replace('const POLL_INTERVAL_MS = 100;', 'const POLL_INTERVAL_MS = 20;'));
    const entry = path.join(home, 'connect-fixture.mjs');
    fs.writeFileSync(entry, `import fs from 'node:fs';
import {createServer} from 'node:http';
import {acquireStartupLock, preparePairingCode, savePairingCode, readPairingCode} from ${JSON.stringify(configURL)};
if (process.argv[2] !== 'connect') process.exit(9);
let release;
try { release = acquireStartupLock(); } catch { process.exit(2); }
process.once('exit', release);
const shutdown = () => { release(); process.exit(0); };
process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
const mode = ${JSON.stringify(mode)};
const code = preparePairingCode();
if (mode === 'exit') { release(); process.exit(3); }
if (mode === 'never') { setInterval(() => {}, 1000); }
else {
    setTimeout(() => {
        const server = createServer((req, res) => {
            const send = (value, status = 200) => { res.writeHead(status, {'Content-Type': 'application/json'}); res.end(JSON.stringify(value)); };
            if (req.headers.authorization !== 'Bearer ' + code || req.headers.origin !== undefined)
                return send({ok: false, error: {code: 'E_AUTH', message: 'test auth'}}, 401);
            if (req.url === '/service/status' && req.method === 'GET')
                return send({ok: true, result: {service: mode === 'foreign' ? 'foreign' : 'gandi-cli', version: '0.1.0', pid: process.pid}});
            if (req.url === '/service/stop' && req.method === 'POST') {
                send({ok: true, result: {stopped: true}});
                setTimeout(() => server.close(() => { release(); process.exit(0); }), 15);
                return;
            }
            send({ok: false}, 404);
        });
        server.once('error', () => { release(); process.exit(4); });
        server.listen(${new URL(endpoint).port}, '127.0.0.1', () => {
            if (mode !== 'no-publish' && !readPairingCode()) savePairingCode(code);
        });
    }, ${startupDelay});
}
`);
    const service = await import(pathToFileURL(modulePath).href);
    const spawns = await import(pathToFileURL(spawnShim).href);
    t.after(async () => {
        // Stop only our recorded fixture children. Never use a returned hub PID or the live fixed hub port.
        for (const child of spawns.children) {
            if (child.exitCode === null && child.signalCode === null) {
                const exited = new Promise(resolve => child.once('close', resolve));
                child.kill();
                const timer = setTimeout(() => child.kill('SIGKILL'), 300);
                await exited;
                clearTimeout(timer);
            }
        }
        if (server) await close(server);
        for (const [key, value] of Object.entries(oldEnv)) {
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        }
        assert.equal(path.dirname(path.resolve(home)), path.resolve(os.tmpdir()));
        assert.match(path.basename(home), /^gandi-service-test-/);
        fs.rmSync(home, {recursive: true, force: true});
    });
    return {home, endpoint, entry, service, spawns, credentialPath, originalCredential};
};
const rejectsCode = async (promise, code, secret = savedCode) => assert.rejects(promise, error => {
    assert.equal(error.code, code, error.message);
    assert.equal(JSON.stringify(error).includes(secret), false);
    assert.equal(error.message.includes(secret), false);
    return true;
});
const childExited = child => child.exitCode !== null || child.signalCode !== null;

// Import shims exist only under a temporary test directory; production has no endpoint/timing escape hatch.
test('detached start is authenticated, idempotent, private and preserves existing credentials', async t => {
    const f = await privateFixture(t);
    const started = await f.service.startService({entry: f.entry});
    assert.equal(started.running, true);
    assert.equal(started.started, true);
    assert.equal(started.pid, f.spawns.children[0].pid);
    assert.equal(started.authorizationURL, `${f.endpoint}/authorize`);
    assert.equal(JSON.stringify(started).includes(savedCode), false);
    const [executable, args, options] = f.spawns.calls[0];
    assert.equal(executable, process.execPath);
    assert.deepEqual(args, [f.entry, 'connect']);
    assert.equal(options.detached, true);
    assert.equal(options.stdio, 'ignore');
    assert.equal(f.spawns.children[0].stdout, null);
    assert.equal(f.spawns.children[0].stderr, null);
    assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
    assert.equal((await f.service.startService({entry: f.entry})).started, false);
    assert.equal(f.spawns.children.length, 1);
    assert.equal((await f.service.serviceStatus()).pid, started.pid);
    assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
    assert.deepEqual(await f.service.stopService(), {stopped: true, running: false, alreadyStopped: false});
    assert.deepEqual(await f.service.stopService(), {stopped: true, running: false, alreadyStopped: true});
    assert.equal((await f.service.serviceStatus()).running, false);
    assert.equal(fs.existsSync(path.join(f.home, 'cli-startup.lock')), false);
    assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
});

test('first startup delegates credential creation to connect; clients never create credentials offline', async t => {
    const f = await privateFixture(t, {credential: false});
    assert.equal((await f.service.serviceStatus()).running, false);
    assert.equal((await f.service.stopService()).alreadyStopped, true);
    assert.equal(fs.existsSync(f.credentialPath), false);
    const started = await f.service.startService({entry: f.entry});
    assert.equal(started.started, true);
    assert.match(JSON.parse(fs.readFileSync(f.credentialPath, 'utf8')).code, /^[a-f0-9]{48}$/);
    await f.service.stopService();
});

test('concurrent starts tolerate lock contention and authenticate the same readiness', async t => {
    const f = await privateFixture(t, {credential: false, startupDelay: 150});
    const results = await Promise.all(Array.from({length: 4}, () => f.service.startService({entry: f.entry})));
    assert.equal(new Set(results.map(result => result.pid)).size, 1);
    assert.equal(results.filter(result => result.started).length, 1);
    assert(f.spawns.children.filter(child => child.pid !== results[0].pid).every(childExited));
    await f.service.stopService();
});

test('an existing startup lock waits for authenticated readiness without spawning or stealing the lock', async t => {
    let ready = false;
    const server = createServer((req, res) => {
        if (!ready) { res.destroy(); return; }
        send(res, {ok: true, result: {service: 'gandi-cli', version: '0.1.0', pid: 1234}});
    });
    const f = await privateFixture(t, {server});
    const lock = path.join(f.home, 'cli-startup.lock');
    fs.writeFileSync(lock, 'existing owner');
    const timer = setTimeout(() => { ready = true; }, 100);
    t.after(() => clearTimeout(timer));
    // The lock owner has already bound its port but has not finished startup: even preflight must poll.
    const result = await f.service.startService({entry: f.entry});
    assert.equal(result.started, false);
    assert.equal(result.pid, 1234);
    assert.equal(f.spawns.calls.length, 0);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'existing owner');
});

test('wrong authentication is never offline and never changes a credential or stops a process', async t => {
    const calls = [];
    const server = createServer((req, res) => {
        calls.push({method: req.method, route: req.url, headers: req.headers});
        send(res, {ok: false, error: {code: 'E_AUTH', message: `reflected ${savedCode}`}}, 401);
    });
    const f = await privateFixture(t, {server});
    for (const operation of [() => f.service.serviceStatus(), () => f.service.startService({entry: f.entry}), () => f.service.stopService()])
        await rejectsCode(operation(), 'E_AUTH');
    assert.equal(f.spawns.calls.length, 0);
    assert.equal(calls.length, 3);
    assert(calls.every(call => call.method === 'GET' && call.route === '/service/status'));
    assert(calls.every(call => call.headers.authorization === `Bearer ${savedCode}` && call.headers.origin === undefined));
    assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
});

test('foreign service, redirects, malformed identity and unbounded responses reject without side effects', async t => {
    for (const mode of ['foreign', 'version', 'pid', 'html', 'redirect', 'large']) {
        await t.test(mode, async t => {
            const calls = [];
            const server = createServer((req, res) => {
                calls.push(req.method);
                if (mode === 'redirect') { res.writeHead(302, {Location: 'https://example.invalid'}); res.end(); return; }
                if (mode === 'html') { res.end('<html>foreign</html>'); return; }
                if (mode === 'large') { res.end('x'.repeat(40000)); return; }
                send(res, {ok: true, result: {service: mode === 'foreign' ? 'other' : 'gandi-cli',
                    version: mode === 'version' ? '99.0.0' : '0.1.0', pid: mode === 'pid' ? '1234' : 1234,
                    code: savedCode, arbitrary: 'never returned'}});
            });
            const f = await privateFixture(t, {server});
            await rejectsCode(f.service.startService({entry: f.entry}), 'E_SERVICE_CONFLICT');
            await rejectsCode(f.service.stopService(), 'E_SERVICE_CONFLICT');
            assert.deepEqual(calls, ['GET', 'GET']);
            assert.equal(f.spawns.calls.length, 0);
            assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
        });
    }
});

test('missing local credential cannot adopt or stop an existing server and is not created by requests', async t => {
    const server = createServer((req, res) => send(res, {ok: false}, 401));
    const f = await privateFixture(t, {credential: false, server});
    await rejectsCode(f.service.startService({entry: f.entry}), 'E_AUTH');
    await rejectsCode(f.service.stopService(), 'E_AUTH');
    assert.equal(fs.existsSync(f.credentialPath), false);
    assert.equal(f.spawns.calls.length, 0);
});

test('absolute HTTP timeout cancels a stalled response including a partially streamed body', async t => {
    for (const headers of [false, true]) {
        await t.test(`headers=${headers}`, async t => {
            let disconnected;
            const gone = new Promise(resolve => { disconnected = resolve; });
            const server = createServer((req, res) => {
                if (headers) { res.writeHead(200); res.write('{"ok":true,'); }
                req.once('close', disconnected);
            });
            const f = await privateFixture(t, {server});
            const before = Date.now();
            await rejectsCode(f.service.serviceStatus(), 'E_SERVICE_TIMEOUT');
            assert(Date.now() - before < 1000);
            await Promise.race([gone, new Promise((_, reject) => {
                const timer = setTimeout(() => reject(new Error('request was not canceled')), 1000);
                gone.then(() => clearTimeout(timer));
            })]);
            assert.equal(f.spawns.calls.length, 0);
        });
    }
});

test('startup deadline kills only the newly spawned owned child and does not hang', async t => {
    const f = await privateFixture(t, {credential: false, mode: 'never'});
    const before = Date.now();
    await rejectsCode(f.service.startService({entry: f.entry}), 'E_SERVICE_TIMEOUT');
    assert(Date.now() - before < 3000);
    assert.equal(f.spawns.children.length, 1);
    assert(childExited(f.spawns.children[0]), 'newly spawned process was reaped');
    assert.equal(fs.existsSync(f.credentialPath), false);
});

test('early child exit and a newly spawned incompatible service are cleaned up without leaked credentials', async t => {
    for (const mode of ['exit', 'foreign']) {
        await t.test(mode, async t => {
            const f = await privateFixture(t, {mode});
            await rejectsCode(f.service.startService({entry: f.entry}), mode === 'exit' ? 'E_SERVICE_START' : 'E_SERVICE_CONFLICT');
            assert(childExited(f.spawns.children[0]));
            assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
        });
    }
});

test('stale lock readiness times out without removing lock, spawning or generating credentials', async t => {
    const f = await privateFixture(t, {credential: false});
    const lock = path.join(f.home, 'cli-startup.lock');
    fs.writeFileSync(lock, 'unknown owner');
    await rejectsCode(f.service.startService({entry: f.entry}), 'E_SERVICE_TIMEOUT');
    assert.equal(f.spawns.calls.length, 0);
    assert.equal(fs.readFileSync(lock, 'utf8'), 'unknown owner');
    assert.equal(fs.existsSync(f.credentialPath), false);
});

test('start and stop reject legacy endpoint and port overrides before network access', async t => {
    const server = createServer((req, res) => { assert.fail('unsupported configuration sent a network request'); res.end(); });
    const f = await privateFixture(t, {server});
    for (const [key, value] of [['GANDI_CLI_ENDPOINT', f.endpoint], ['GANDI_CLI_HTTP_PORT', '17395'],
        ['GANDI_CLI_WS_PORT', '17394'], ['GANDI_CLI_WS_PORT', '']]) {
        process.env[key] = value;
        await rejectsCode(f.service.startService({entry: f.entry}), 'E_ARGS');
        await rejectsCode(f.service.stopService(), 'E_ARGS');
        delete process.env[key];
    }
    assert.equal(f.spawns.calls.length, 0);
    assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
});

test('stop sends one authenticated bodyless POST without trusting identity extras', async t => {
    const calls = [];
    let server;
    server = createServer((req, res) => {
        calls.push({method: req.method, route: req.url, authorization: req.headers.authorization, origin: req.headers.origin});
        if (req.method === 'POST') {
            const chunks = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => {
                assert.equal(Buffer.concat(chunks).length, 0);
                send(res, {ok: true, result: {stopped: true, code: savedCode}});
                setTimeout(() => { void close(server); }, 10);
            });
        } else send(res, {ok: true, result: {service: 'gandi-cli', version: '0.1.0', pid: 1234, code: savedCode}});
    });
    const f = await privateFixture(t, {server});
    const stopped = await f.service.stopService();
    assert.equal(stopped.alreadyStopped, false);
    assert.equal(JSON.stringify(stopped).includes(savedCode), false);
    assert.equal(calls.filter(call => call.method === 'POST').length, 1);
    assert.deepEqual(calls.find(call => call.method === 'POST'), {method: 'POST', route: '/service/stop',
        authorization: `Bearer ${savedCode}`, origin: undefined});
    assert.equal(f.spawns.calls.length, 0);
    assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
});

test('stop refuses a replacement service and malformed stop acknowledgement without signaling its PID', async t => {
    for (const mode of ['replacement', 'malformed']) {
        await t.test(mode, async t => {
            let stopped = false;
            let postCount = 0;
            const server = createServer((req, res) => {
                if (req.method === 'POST') {
                    stopped = true;
                    postCount++;
                    send(res, {ok: true, result: {stopped: mode === 'replacement'}});
                } else send(res, {ok: true, result: {service: 'gandi-cli', version: '0.1.0', pid: stopped ? 5678 : 1234}});
            });
            const f = await privateFixture(t, {server});
            await rejectsCode(f.service.stopService(), 'E_SERVICE_CONFLICT');
            assert.equal(postCount, 1);
            assert.equal(f.spawns.calls.length, 0);
            assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
        });
    }
});

test('a stop auth rejection or accepted stop that never closes is not reported as offline', async t => {
    for (const stopAuthFails of [true, false]) {
        await t.test(`authFails=${stopAuthFails}`, async t => {
            const server = createServer((req, res) => {
                if (req.method === 'POST') send(res, {ok: !stopAuthFails, result: {stopped: true}}, stopAuthFails ? 401 : 200);
                else send(res, {ok: true, result: {service: 'gandi-cli', version: '0.1.0', pid: 1234}});
            });
            const f = await privateFixture(t, {server});
            await rejectsCode(f.service.stopService(), stopAuthFails ? 'E_AUTH' : 'E_SERVICE_TIMEOUT');
            assert.equal(f.spawns.calls.length, 0);
            assert.equal(fs.readFileSync(f.credentialPath, 'utf8'), f.originalCredential);
        });
    }
});
