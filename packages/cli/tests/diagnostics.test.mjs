import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer, request as httpRequest} from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import WebSocket from 'ws';
import {createDeviceHub} from '../lib/device-hub.mjs';
import {createBridge} from '../lib/bridge.mjs';

const bin = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));
const hubCode = 'a'.repeat(48);
const otherCode = 'b'.repeat(48);
const origin = 'http://127.0.0.1:5173';
const idOne = '1'.repeat(32);
const idTwo = '2'.repeat(32);
const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const cookieValue = (response, name) => response.headers.getSetCookie().find(value => value.startsWith(`${name}=`))?.split(';')[0];

const cli = (args, env, input) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
        env: {...process.env, GANDI_CLI_ENDPOINT: '', GANDI_CLI_HTTP_PORT: '', GANDI_CLI_WS_PORT: '', GANDI_CLI_PROFILE: '',
            GANDI_CLI_TIMEOUT_MS: '', MSYSTEM: '', ...env}, stdio: ['ignore', 'pipe', 'pipe']});
    let out = '', err = '';
    const timer = setTimeout(() => child.kill(), 20000);
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.once('error', reject);
    child.once('close', code => {
        clearTimeout(timer);
        resolve({code, out, err, data: out.trim() ? JSON.parse(out) : null, error: err.trim() ? JSON.parse(err.trim().split('\n').at(-1)).error : null});
    });
});

/** A real device hub on an ephemeral port; CLIs reach it through GANDI_CLI_HUB_PORT, never the production 17396. */
const hubFixture = async (options = {}) => {
    const stateDir = tmp('gandi-diag-hub-');
    const hub = createDeviceHub({code: hubCode, port: 0, stateDir, log: () => {}, ...options});
    await hub.ready;
    const url = hub.endpoint;
    const port = String(new URL(url).port);
    const request = (route, init) => fetch(`${url}${route}`, init);
    const authorize = async () => {
        const page = await request('/authorize');
        const nonce = (await page.text()).match(/name="nonce" value="([a-f0-9]{48})"/)[1];
        const response = await request('/authorize', {method: 'POST', headers: {Origin: url, Cookie: cookieValue(page, 'gandi_authorizing'),
            'Content-Type': 'application/x-www-form-urlencoded'}, body: new URLSearchParams({action: 'authorize', nonce}).toString()});
        return cookieValue(response, 'gandi_device');
    };
    const connect = async (cookie, id, editorOrigin = origin) => (await (await request('/editor/connect', {method: 'POST',
        headers: {Origin: editorOrigin, Cookie: cookie, 'Content-Type': 'application/json'}, body: JSON.stringify({editorId: id, title: 'p'})})).json()).result;
    const pair = async (credential, editorOrigin = origin) => {
        const socket = new WebSocket(credential.wsEndpoint, {origin: editorOrigin});
        await once(socket, 'open');
        const reply = once(socket, 'message');
        socket.send(JSON.stringify({type: 'pair', code: credential.pairingToken, generation: 1}));
        await reply;
        return socket;
    };
    const home = (code = hubCode) => {
        const dir = tmp('gandi-diag-home-');
        fs.writeFileSync(path.join(dir, 'cli-pairing.json'), JSON.stringify({code}));
        return dir;
    };
    const sockets = [];
    const homes = [];
    return {hub, url, port, stateDir, request, authorize, connect, home: code => { const dir = home(code); homes.push(dir); return dir; },
        pair: async (...args) => { const socket = await pair(...args); sockets.push(socket); return socket; },
        env: dir => ({GANDI_CLI_HOME: dir, GANDI_CLI_HUB_PORT: port}),
        cleanup: async () => {
            for (const socket of sockets) socket.close();
            await hub.close();
            for (const dir of [stateDir, ...homes]) fs.rmSync(dir, {recursive: true, force: true});
        }};
};

test('C2: a CLI with another GANDI_CLI_HOME gets an E_AUTH that names both homes', async () => {
    const f = await hubFixture();
    try {
        const home = f.home(otherCode);
        const result = await cli(['editors'], f.env(home));
        assert.equal(result.code, 1);
        assert.equal(result.error.code, 'E_AUTH');
        assert.equal(result.error.details.configDir, home);
        assert.equal(result.error.details.codeFileExists, true);
        assert.equal(result.error.details.codePath, path.join(home, 'cli-pairing.json'));
        assert.equal(result.error.details.hubStateDir, f.stateDir);
        assert.equal(result.error.details.sameHome, false);
        assert.match(result.error.details.hint, /另一个 HOME/);
    } finally { await f.cleanup(); }
});

test('C2: missing credential file, unreachable hub and wrong credential are three distinct errors', async () => {
    const f = await hubFixture();
    try {
        const empty = tmp('gandi-diag-empty-');
        const missing = await cli(['editors'], f.env(empty));
        assert.equal(missing.error.code, 'E_NO_CREDENTIAL', 'must not be reported as an unreachable hub');
        assert.equal(missing.error.details.codeFileExists, false);
        assert.equal(missing.error.details.configDir, empty);
        fs.rmSync(empty, {recursive: true, force: true});

        const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening');
        const freePort = String(probe.address().port); probe.close(); await once(probe, 'close');
        const down = await cli(['editors'], {...f.env(f.home()), GANDI_CLI_HUB_PORT: freePort});
        assert.equal(down.error.code, 'E_NO_DEVICE_HUB');
        assert.equal(down.error.details.codeFileExists, true);
        assert.match(down.error.details.hint, /不可达/);
    } finally { await f.cleanup(); }
});

test('C1: hub /info is loopback-only, read-only and leaks no credential', async () => {
    const f = await hubFixture();
    try {
        const response = await f.request('/info');
        assert.equal(response.status, 200);
        const text = await response.text();
        const body = JSON.parse(text);
        assert.equal(body.result.stateDir, f.stateDir);
        assert.equal(typeof body.result.version, 'string');
        assert.equal(text.includes(hubCode), false);
        assert.equal((await f.request('/info', {method: 'POST'})).status, 404);
        assert.equal((await f.request('/info', {headers: {Origin: origin}})).status, 403);
        const hostile = await new Promise((resolve, reject) => {
            const req = httpRequest(`${f.url}/info`, {headers: {Host: 'attacker.example'}}, res => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
            req.on('error', reject); req.end();
        });
        assert.equal(hostile, 403);
    } finally { await f.cleanup(); }
});

test('C1: doctor degrades instead of failing on authentication errors', async () => {
    const f = await hubFixture();
    try {
        const home = f.home(otherCode);
        const result = await cli(['doctor'], f.env(home));
        assert.equal(result.code, 0, result.err);
        assert.equal(result.data.configDir, home);
        assert.equal(result.data.files.credentialExists, true);
        assert.equal(result.data.hub.reachable, true);
        assert.equal(result.data.hub.stateDir, f.stateDir);
        assert.equal(result.data.hub.sameHome, false);
        assert.equal(result.data.error.code, 'E_AUTH');
        assert.equal(result.data.bridge, false);
        assert.match(result.data.warning, /另一个 HOME/);
        assert.equal(typeof result.data.version, 'string');

        // Same home as the hub: reachable, same home, and the failure is only "no editor yet".
        const same = await cli(['doctor'], f.env(f.stateDir));
        assert.equal(same.code, 0, same.err);
        fs.writeFileSync(path.join(f.stateDir, 'cli-pairing.json'), JSON.stringify({code: hubCode}));
        const again = await cli(['doctor'], f.env(f.stateDir));
        assert.equal(again.data.hub.sameHome, true);
        assert.equal(again.data.error.code, 'E_NO_EDITOR');
        assert.equal(again.data.warning, undefined);
        fs.rmSync(path.join(f.stateDir, 'cli-pairing.json'), {force: true});
    } finally { await f.cleanup(); }
});

test('C3: editors hides unpaired leftovers (--all shows) and a refreshed tab retires its stale predecessor', async () => {
    const f = await hubFixture({staleUnpairedMs: 0, staleDisconnectedMs: 0});
    try {
        const cookie = await f.authorize();
        const home = f.home();
        const first = await f.connect(cookie, idOne);
        const socket = await f.pair(first);
        await f.connect(cookie, idTwo); // second tab at the same origin; never pairs
        let listed = await cli(['editors'], f.env(home));
        assert.deepEqual(listed.data.editors.map(item => item.editorId), [idOne], 'unpaired entry hidden by default');
        listed = await cli(['editors', '--all'], f.env(home));
        assert.deepEqual(listed.data.editors.map(item => item.editorId).sort(), [idOne, idTwo]);
        assert.equal(listed.data.editors.find(item => item.editorId === idTwo).paired, false);

        // The first tab is refreshed: its socket closes, a new editorId connects. Stale unpaired ids disappear.
        socket.close(); await once(socket, 'close');
        await new Promise(resolve => setTimeout(resolve, 50));
        const third = '3'.repeat(32);
        await f.connect(cookie, third);
        const hubEditors = f.hub.listEditors().map(item => item.editorId);
        assert.deepEqual(hubEditors, [third], 'previous unpaired records for the same origin were retired');
        // A different origin is never touched.
        await f.connect(cookie, '4'.repeat(32), 'http://127.0.0.1:5199');
        await f.connect(cookie, '5'.repeat(32));
        assert.ok(f.hub.listEditors().some(item => item.origin === 'http://127.0.0.1:5199'));
        assert.equal(f.hub.listEditors().filter(item => item.origin === origin).length, 1);
    } finally { await f.cleanup(); }
});

test('C3: a freshly connecting tab is not retired inside the pairing grace window', async () => {
    const f = await hubFixture();
    try {
        const cookie = await f.authorize();
        await f.connect(cookie, idOne);
        await f.connect(cookie, idTwo);
        assert.equal(f.hub.listEditors().length, 2, 'two tabs opening together must both be able to pair');
    } finally { await f.cleanup(); }
});

test('C3: use --origin follows the newest paired editor of that origin', async () => {
    const f = await hubFixture();
    try {
        const cookie = await f.authorize();
        const home = f.home();
        await f.pair(await f.connect(cookie, idOne));
        await new Promise(resolve => setTimeout(resolve, 20));
        await f.pair(await f.connect(cookie, idTwo));
        const used = await cli(['use', '--origin', origin], f.env(home));
        assert.equal(used.code, 0, used.err);
        assert.equal(used.data.editorId, idTwo);
        assert.equal(used.data.selectedBy, 'latest-connection');
        assert.deepEqual(used.data.alsoPaired.map(item => item.editorId), [idOne], 'the other paired tab is named, not silently dropped');
        assert.match(used.data.warning, /most recently connected/);
        assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'cli-editor.json'), 'utf8')).editorId, idTwo);
        assert.equal((await cli(['use', '--origin', 'http://127.0.0.1:1'], f.env(home))).error.code, 'E_NOT_FOUND');
        assert.equal((await cli(['use'], f.env(home))).error.code, 'E_ARGS');
        assert.equal((await cli(['use', idOne, '--origin', origin], f.env(home))).error.code, 'E_ARGS');
        assert.equal((await cli(['use', idOne], f.env(home))).data.editorId, idOne);
    } finally { await f.cleanup(); }
});

test('C3: bind waits out a loading tab and retries once after a session reset', async () => {
    const home = tmp('gandi-diag-bind-');
    let statusCalls = 0;
    let overviewCalls = 0;
    const server = createServer(async (req, res) => {
        const reply = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
        if (req.url === '/status') {
            statusCalls++;
            return reply({ok: true, result: {paired: true, session: `s${statusCalls}`, generation: 1, loading: statusCalls < 3}});
        }
        for await (const chunk of req) void chunk;
        overviewCalls++;
        reply(overviewCalls === 1 ? {ok: false, error: {code: 'E_PROJECT_CHANGED', message: 'Project changed'}} : {ok: true, result: {project: 'ready'}});
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    try {
        fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code: hubCode}));
        const result = await cli(['bind'], {GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: `http://127.0.0.1:${server.address().port}`});
        assert.equal(result.code, 0, result.err);
        assert.equal(result.data.bound, true);
        assert.equal(result.data.retried, true, 'a silent retry is reported');
        assert.equal(result.data.retry.reason, 'E_PROJECT_CHANGED');
        assert.equal(typeof result.data.retry.current.session, 'string');
        assert.equal(result.data.retry.previous, null, 'no earlier binding');
        assert.equal(overviewCalls, 2);
        const binding = JSON.parse(fs.readFileSync(path.join(home, 'cli-binding.json'), 'utf8'));
        assert.equal(binding.session, `s${statusCalls}`, 'binding pins the session that finally answered');
    } finally { server.close(); fs.rmSync(home, {recursive: true, force: true}); }
});

test('C5: MSYS-rewritten refs fail before any request and name the original path', async () => {
    const home = tmp('gandi-diag-msys-');
    try {
        for (const [command, ref, restored] of [['read', 'C:/Program Files/Git/hero/main.js', '/hero/main.js'],
            ['check', 'C:\\Program Files\\Git\\hero\\a.js', '/hero/a.js'], ['mkdir', 'D:/Program Files/Git/hero/', '/hero/']]) {
            const result = await cli([command, ref], {GANDI_CLI_HOME: home, GANDI_CLI_HUB_PORT: '1'});
            assert.equal(result.code, 1, command);
            assert.equal(result.error.code, 'E_MSYS_PATH');
            assert.equal(result.error.details.restored, restored);
            assert.match(result.error.message, /MSYS_NO_PATHCONV=1/);
        }
        const files = await cli(['files', '--prefix', 'C:/Program Files/Git/hero/'], {GANDI_CLI_HOME: home, GANDI_CLI_HUB_PORT: '1'});
        assert.equal(files.error.code, 'E_MSYS_PATH');
        const generic = await cli(['read', 'C:/msys64/hero/main.js'], {GANDI_CLI_HOME: home, GANDI_CLI_HUB_PORT: '1', MSYSTEM: 'MINGW64'});
        assert.equal(generic.error.code, 'E_MSYS_PATH');
        // Without MSYS an ordinary non-git drive path is not interpreted; it reaches the (absent) hub instead.
        const plain = await cli(['read', 'C:/msys64/hero/main.js'], {GANDI_CLI_HOME: home, GANDI_CLI_HUB_PORT: '1'});
        assert.notEqual(plain.error.code, 'E_MSYS_PATH');
    } finally { fs.rmSync(home, {recursive: true, force: true}); }
});

test('F12: --timeout and GANDI_CLI_TIMEOUT_MS are validated and capped', async () => {
    const home = tmp('gandi-diag-timeout-');
    try {
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_HUB_PORT: '1'};
        for (const value of ['100', '700000', 'abc', '601s', '0s'])
            assert.equal((await cli(['overview', '--timeout', value], env)).error.code, 'E_ARGS', value);
        assert.equal((await cli(['overview'], {...env, GANDI_CLI_TIMEOUT_MS: '999999'})).error.code, 'E_ARGS');
        for (const value of ['1000', '90s', '600000'])
            assert.notEqual((await cli(['overview', '--timeout', value], env)).error.code, 'E_ARGS', value);
    } finally { fs.rmSync(home, {recursive: true, force: true}); }
});

test('F12: E_TIMEOUT tells the caller the editor is busy and doctor material survives in status', async () => {
    const bridge = createBridge({code: hubCode, wsPort: 0, httpPort: 0, log: () => {}, requestTimeout: () => 80});
    await bridge.ready;
    const editor = new WebSocket(`ws://127.0.0.1:${bridge.wss.address().port}`);
    try {
        await once(editor, 'open');
        const paired = once(editor, 'message');
        editor.send(JSON.stringify({type: 'pair', code: hubCode, generation: 1}));
        await paired;
        assert.equal(bridge.status().lastTimeout, undefined);
        await assert.rejects(bridge.call('get_overview', {}), error => {
            assert.equal(error.code, 'E_TIMEOUT');
            assert.equal(error.details.method, 'get_overview');
            assert.equal(error.details.timeoutMs, 80);
            assert.equal(typeof error.details.retryAfterSeconds, 'number');
            assert.match(error.details.hint, /编辑器仍在忙/);
            assert.match(error.details.hint, /gandi doctor/);
            return true;
        });
        const status = bridge.status();
        assert.equal(status.lastTimeout.method, 'get_overview');
        assert.ok(status.lastTimeout.ageMs >= 0);

        // The per-call override travels over HTTP, is capped below and validated by the bridge.
        const post = body => fetch(`http://127.0.0.1:${bridge.http.address().port}/call`, {method: 'POST',
            headers: {Authorization: `Bearer ${hubCode}`, 'Content-Type': 'application/json'}, body: JSON.stringify(body)}).then(r => r.json());
        assert.equal((await post({method: 'get_overview', args: {}, timeoutMs: 5})).error.code, 'E_ARGS');
        const started = Date.now();
        const timed = await post({method: 'get_overview', args: {}, timeoutMs: 1000});
        assert.equal(timed.error.code, 'E_TIMEOUT');
        assert.equal(timed.error.details.timeoutMs, 1000);
        assert.ok(Date.now() - started >= 900);
    } finally { editor.close(); await bridge.close(); }
});

test('P2: check exits non-zero by default on valid:false with a stderr line, stdout JSON unchanged', async () => {
    const home = tmp('gandi-diag-check-');
    const code = 'e'.repeat(48);
    fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code}));
    const bridge = createBridge({code, wsPort: 0, httpPort: 0, log: () => {}});
    await bridge.ready;
    const editor = new WebSocket(`ws://127.0.0.1:${bridge.wss.address().port}`);
    try {
        await once(editor, 'open');
        const paired = once(editor, 'message');
        editor.send(JSON.stringify({type: 'pair', code, generation: 1}));
        await paired;
        let valid = false;
        editor.on('message', raw => {
            const message = JSON.parse(raw);
            if (message.type !== 'request') return;
            editor.send(JSON.stringify({type: 'response', id: message.id,
                result: message.method === 'check' ? {valid, diagnostics: valid ? [] : [{message: 'bad'}]} : {project: 'x'}}));
        });
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: `http://127.0.0.1:${bridge.http.address().port}`};
        const bad = await cli(['check', 'p'], env);
        assert.equal(bad.code, 2);
        assert.equal(bad.data.valid, false);
        assert.equal(bad.error.code, 'E_CHECK_INVALID');
        assert.equal(bad.error.details.diagnostics, 1);
        const strict = await cli(['check', 'p', '--strict-exit'], env);
        assert.equal(strict.code, 2);
        assert.equal(strict.error.code, 'E_VERIFICATION_FAILED');
        valid = true;
        const good = await cli(['check', 'p'], env);
        assert.equal(good.code, 0);
        assert.equal(good.err, '');
    } finally { editor.close(); await bridge.close(); fs.rmSync(home, {recursive: true, force: true}); }
});

test('R2/R3: settings and state --sprite map onto the shared tools and keep the binding contract', async () => {
    const home = tmp('gandi-diag-tools-');
    const calls = [];
    const server = createServer(async (req, res) => {
        const reply = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
        if (req.url === '/status') return reply({ok: true, result: {paired: true, session: 'sess', generation: 1, loading: false}});
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const call = JSON.parse(Buffer.concat(chunks).toString());
        calls.push(call);
        reply({ok: true, result: {echo: call.method}});
    });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    const endpoint = `http://127.0.0.1:${server.address().port}`;
    try {
        fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code: hubCode}));
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: endpoint};
        const state = await cli(['state', '--sprite', 'Hero,Villain'], env);
        assert.equal(state.code, 0, state.err);
        assert.deepEqual(calls.at(-1).args, {sprites: ['Hero', 'Villain'], locals: true});
        assert.equal(calls.at(-1).method, 'read_state');
        assert.equal((await cli(['state', '--locals'], env)).code, 0);
        assert.deepEqual(calls.at(-1).args, {locals: true});
        assert.equal((await cli(['state', '--sprite', 'A', '--json', '{"sprites":["B"]}'], env)).error.code, 'E_ARGS');

        const read = await cli(['settings'], env);
        assert.equal(read.code, 0, read.err);
        assert.equal(calls.at(-1).method, 'get_project_settings');
        assert.equal(calls.at(-1).session, undefined, 'reading settings needs no binding');

        const before = calls.length;
        const unbound = await cli(['settings', '--set', 'framerate=60'], env);
        assert.equal(unbound.error.code, 'E_NOT_BOUND', 'changing the project requires gandi bind');
        assert.equal(calls.length, before);

        fs.writeFileSync(path.join(home, 'cli-binding.json'), JSON.stringify({session: 'sess', generation: 1, endpoint}));
        const set = await cli(['settings', '--set', 'framerate=60', 'maxClones=unlimited', 'turbo=false'], env);
        assert.equal(set.code, 0, set.err);
        assert.equal(calls.at(-1).method, 'set_project_settings');
        assert.equal(calls.at(-1).session, 'sess');
        assert.deepEqual(calls.at(-1).args, {framerate: 60, maxClones: 'unlimited', turbo: false});
        assert.equal((await cli(['settings', '--set', 'framerate=999'], env)).error.code, 'E_ARGS');
        assert.equal((await cli(['settings', '--set', 'bogus=1'], env)).error.code, 'E_ARGS');
        assert.equal((await cli(['settings', '--set', 'framerate'], env)).error.code, 'E_ARGS');
        assert.equal((await cli(['settings', 'framerate=60'], env)).error.code, 'E_ARGS');
    } finally { server.close(); fs.rmSync(home, {recursive: true, force: true}); }
});

const cliRaw = (args, env) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {
        env: {...process.env, GANDI_CLI_ENDPOINT: '', GANDI_CLI_HTTP_PORT: '', GANDI_CLI_WS_PORT: '', GANDI_CLI_PROFILE: '',
            GANDI_CLI_TIMEOUT_MS: '', GANDI_CHECK_EXIT: '', MSYSTEM: '', ...env}, stdio: ['ignore', 'pipe', 'pipe']});
    let out = '', err = '';
    const timer = setTimeout(() => child.kill(), 20000);
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.once('error', reject);
    child.once('close', code => { clearTimeout(timer); resolve({code, out, err}); });
});

test('E_MSYS_PATH only applies to path refs; search text and queries are free', async () => {
    const home = tmp('gandi-diag-msys2-');
    try {
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_HUB_PORT: '1', MSYSTEM: 'MINGW64'};
        for (const args of [['grep', 'C:/assets/hero'], ['files', 'C:/x/**/*.js'], ['blocks', 'C:/x'], ['extensions', 'C:/y']]) {
            const result = await cli(args, env);
            assert.notEqual(result.error?.code, 'E_MSYS_PATH', args.join(' '));
        }
        const generic = await cli(['read', 'C:/msys64/hero/main.js'], env);
        assert.equal(generic.error.code, 'E_MSYS_PATH');
        assert.match(generic.error.message, /looks like a Windows local path/);
        assert.doesNotMatch(generic.error.message, /was rewritten/);
        assert.match(generic.error.message, /MSYS_NO_PATHCONV=1/);
        assert.equal((await cli(['files', '--prefix', 'C:/msys64/hero/'], env)).error.code, 'E_MSYS_PATH');
        // The unmistakable Git prefix is still rejected even as search text.
        assert.equal((await cli(['grep', 'C:/Program Files/Git/hero'], env)).error.code, 'E_MSYS_PATH');
    } finally { fs.rmSync(home, {recursive: true, force: true}); }
});

test('a bad GANDI_CLI_TIMEOUT_MS only blocks commands that talk to the editor', async () => {
    const home = tmp('gandi-diag-timeout2-');
    try {
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_HUB_PORT: '1', GANDI_CLI_TIMEOUT_MS: 'banana'};
        assert.equal((await cliRaw(['--help'], env)).code, 0);
        assert.equal((await cliRaw(['read', '--help'], env)).code, 0);
        const guide = await cli(['guide', 'start'], env);
        assert.equal(guide.code, 0, guide.err);
        const doctor = await cli(['doctor'], env);
        assert.equal(doctor.code, 0, doctor.err);
        assert.match(doctor.data.timeoutWarning, /Timeout must be between/);
        const overview = await cli(['overview'], env);
        assert.equal(overview.error.code, 'E_ARGS');
    } finally { fs.rmSync(home, {recursive: true, force: true}); }
});

test('valid:false exits 2 for check, test-check, patch --dry-run and call check; GANDI_CHECK_EXIT=0 is the migration switch', async () => {
    const home = tmp('gandi-diag-exit-');
    const code = 'f'.repeat(48);
    fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code}));
    const input = path.join(home, 'in.txt');
    fs.writeFileSync(input, '{}');
    const bridge = createBridge({code, wsPort: 0, httpPort: 0, log: () => {}});
    await bridge.ready;
    const editor = new WebSocket(`ws://127.0.0.1:${bridge.wss.address().port}`);
    try {
        await once(editor, 'open');
        const paired = once(editor, 'message');
        editor.send(JSON.stringify({type: 'pair', code, generation: 1}));
        await paired;
        let valid = false;
        editor.on('message', raw => {
            const message = JSON.parse(raw);
            if (message.type !== 'request') return;
            const result = ['check', 'validate_test_suite', 'apply_patch'].includes(message.method) ? {valid, diagnostics: valid ? [] : [{message: 'bad'}]} : {};
            editor.send(JSON.stringify({type: 'response', id: message.id, result}));
        });
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: `http://127.0.0.1:${bridge.http.address().port}`};
        const variants = [['check', 'p', '--file', input], ['test-check', '--file', input], ['patch', '--dry-run', '--file', input],
            ['call', 'check', '--json', '{"ref":"p"}'], ['call', 'validate_test_suite', '--json', '{"content":"{}"}']];
        for (const args of variants) {
            const bad = await cli(args, env);
            assert.equal(bad.code, 2, args.join(' ') + ' ' + bad.err);
            assert.equal(bad.data.valid, false);
            assert.equal(bad.error.code, 'E_CHECK_INVALID', args.join(' '));
            const legacy = await cliRaw(args, {...env, GANDI_CHECK_EXIT: '0'});
            assert.equal(legacy.code, 0, args.join(' ') + ' ' + legacy.err);
            assert.match(legacy.err, /GANDI_CHECK_EXIT=0/);
            assert.doesNotMatch(legacy.err, /E_CHECK_INVALID/);
        }
        valid = true;
        for (const args of variants) assert.equal((await cliRaw(args, env)).code, 0, args.join(' '));
        // a real (non-dry-run) patch result is never turned into a verification failure
        valid = false;
        assert.doesNotMatch((await cliRaw(['patch', '--file', input], env)).err, /E_CHECK_INVALID/);
        assert.match((await cliRaw(['--help'], env)).out, /GANDI_CHECK_EXIT=0/);
    } finally { editor.close(); await bridge.close(); fs.rmSync(home, {recursive: true, force: true}); }
});
