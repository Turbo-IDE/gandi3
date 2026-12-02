import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';

const bin = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));
const configURL = new URL('../lib/config.mjs', import.meta.url).href;
const editorId = '1'.repeat(32);
const otherEditorId = '2'.repeat(32);

const listen = server => new Promise((resolve, reject) => {
    server.once('error', reject);
    // Never bind the production device hub's fixed port, even for an isolated test home.
    server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve(`http://127.0.0.1:${server.address().port}`);
    });
});
const close = server => new Promise((resolve, reject) => {
    if (!server.listening) return resolve();
    server.close(error => error ? reject(error) : resolve());
    server.closeIdleConnections?.();
});
const json = (response, result) => {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(result));
};

/** Exercise the actual CLI and config, overriding only the hub address in a temporary import shim. */
const fixture = async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-device-cli-'));
    const code = 'b'.repeat(48);
    const credentialPath = path.join(home, 'cli-pairing.json');
    const credential = JSON.stringify({code});
    fs.writeFileSync(credentialPath, credential);

    const shimPath = path.join(home, 'config-shim.mjs');
    const harnessName = `.device-cli-test-${randomUUID()}.mjs`;
    const harnessPath = path.join(path.dirname(bin), harnessName);
    const servers = [];
    t.after(async () => {
        await Promise.all(servers.map(close));
        // Only remove the exact paths allocated by this fixture, never a computed product directory.
        assert.equal(path.resolve(harnessPath), path.resolve(path.dirname(bin), harnessName));
        assert.match(harnessName, /^\.device-cli-test-[a-f0-9-]+\.mjs$/);
        fs.rmSync(harnessPath, {force: true});
        assert.equal(path.dirname(path.resolve(home)), path.resolve(os.tmpdir()));
        assert.match(path.basename(home), /^gandi-device-cli-/);
        fs.rmSync(home, {recursive: true, force: true});
    });

    fs.writeFileSync(shimPath, `export * from ${JSON.stringify(configURL)};\n` +
        'export const deviceHubEndpoint = () => process.env.GANDI_TEST_HUB;\n', {flag: 'wx'});
    const source = fs.readFileSync(bin, 'utf8');
    const originalImport = "'../lib/config.mjs'";
    assert.equal(source.split(originalImport).length - 1, 1, 'Override exactly one actual config import');
    const serviceSource = fs.readFileSync(new URL('../lib/service.mjs', import.meta.url), 'utf8');
    const serviceShimPath = path.join(home, 'service-shim.mjs');
    assert.equal(serviceSource.split("'./config.mjs'").length - 1, 1);
    fs.writeFileSync(serviceShimPath, serviceSource.replace("'./config.mjs'", JSON.stringify(pathToFileURL(shimPath).href)), {flag: 'wx'});
    assert.equal(source.split("'../lib/service.mjs'").length - 1, 1);
    fs.writeFileSync(harnessPath, source.replace(originalImport, JSON.stringify(pathToFileURL(shimPath).href))
        .replace("'../lib/service.mjs'", JSON.stringify(pathToFileURL(serviceShimPath).href)), {flag: 'wx'});

    const requests = [];
    const bridges = [];
    for (const name of ['one', 'two']) {
        const bridge = {name, session: name, generation: `generation-${name}`, statusCalls: 0, calls: []};
        const server = createServer(async (request, response) => {
            if (request.headers.authorization !== `Bearer ${code}`)
                return json(response, {ok: false, error: {code: 'E_AUTH', message: 'Invalid test credential'}});
            if (request.url === '/status') {
                bridge.statusCalls++;
                return json(response, {ok: true, result: {paired: true, session: bridge.session,
                    generation: bridge.generation, loading: false}});
            }
            if (request.url !== '/call' || request.method !== 'POST')
                return json(response, {ok: false, error: {code: 'E_ROUTE', message: 'Unexpected test route'}});
            const chunks = [];
            for await (const chunk of request) chunks.push(chunk);
            const call = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            bridge.calls.push(call);
            if (call.method === 'run' && call.session !== bridge.session)
                return json(response, {ok: false, error: {code: 'E_PROJECT_CHANGED', message: 'Original binding is stale'}});
            json(response, {ok: true, result: call.method === 'run' ? {frames: 1} :
                {total: 1, byKind: {blocks: 1}, project: name}});
        });
        servers.push(server);
        bridge.endpoint = await listen(server);
        bridges.push(bridge);
    }

    let editors = [];
    const hub = createServer((request, response) => {
        requests.push({route: request.url, method: request.method, authorization: request.headers.authorization});
        if (request.headers.authorization !== `Bearer ${code}`)
            return json(response, {ok: false, error: {code: 'E_AUTH', message: 'Invalid test hub credential'}});
        if (request.url === '/service/status') return json(response, {ok: true,
            result: {service: 'gandi-cli', version: '0.1.0', pid: process.pid}});
        if (request.url === '/editors') return json(response, {ok: true, result: {editors}});
        if (request.url === '/device/revoke' && request.method === 'POST')
            return json(response, {ok: true, result: {revoked: true}});
        json(response, {ok: false, error: {code: 'E_ROUTE', message: 'Unexpected test hub route'}});
    });
    servers.push(hub);
    const hubEndpoint = await listen(hub);

    const run = (args, {profile = ''} = {}) => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [harnessPath, ...args], {
            env: {...process.env, GANDI_CLI_HOME: home, GANDI_TEST_HUB: hubEndpoint,
                GANDI_CLI_ENDPOINT: '', GANDI_CLI_HTTP_PORT: '', GANDI_CLI_WS_PORT: '', GANDI_CLI_PROFILE: profile},
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let out = '', err = '';
        const timeout = setTimeout(() => child.kill(), 15000);
        child.stdout.on('data', chunk => {out += chunk;});
        child.stderr.on('data', chunk => {err += chunk;});
        child.once('error', error => {clearTimeout(timeout); reject(error);});
        child.once('close', (code, signal) => {
            clearTimeout(timeout);
            resolve({code, signal, out, err, result: out.trim() ? JSON.parse(out) : null,
                error: err.trim() ? JSON.parse(err).error : null});
        });
    });
    const editor = (id, index) => ({editorId: id, origin: `http://127.0.0.1:${5291 + index}`,
        endpoint: bridges[index].endpoint, paired: true});
    return {home, code, credentialPath, credential, requests, bridges, run, editor,
        setEditors(value) {editors = value;}};
};

const success = result => {
    assert.equal(result.code, 0, result.err);
    assert.equal(result.signal, null);
    return result.result;
};
const failure = (result, code) => {
    assert.equal(result.code, 1, result.out || result.err);
    assert.equal(result.signal, null);
    assert.equal(result.error?.code, code, result.err);
};
const read = file => fs.readFileSync(file, 'utf8');

test('doctor detects authenticated unpaired service and points to Connect CLI without touching production port', async t => {
    const f = await fixture(t);
    const offlineEditor = success(await f.run(['doctor']));
    assert.equal(offlineEditor.bridge, true);assert.equal(offlineEditor.paired, false);
    assert.match(offlineEditor.next, /Connect CLI/);
    assert(f.requests.some(request => request.route === '/service/status'));
    assert.equal(f.bridges[0].statusCalls, 0);
    f.setEditors([f.editor(editorId, 0)]);
    const unbound = success(await f.run(['doctor']));
    assert.equal(unbound.paired, true);assert.equal(unbound.bound, false);assert.equal(unbound.next, 'gandi bind');
});

test('original child receipts remain reachable after its editor disconnects without retargeting', async t => {
    const f = await fixture(t); f.setEditors([f.editor(editorId, 0)]);
    success(await f.run(['use', editorId])); success(await f.run(['bind']));
    f.setEditors([]);
    success(await f.run(['operations']));
    assert.equal(f.bridges[0].calls.at(-1).method, 'operation_status');
    assert.equal(f.bridges[0].calls.at(-1).session, 'one');
    assert.equal(f.bridges[1].calls.length, 0);
    failure(await f.run(['overview']), 'E_PROJECT_CHANGED');
});
test('device CLI selects explicitly, refuses stale targets and retains the original binding', async t => {
    const f = await fixture(t);
    const one = f.editor(editorId, 0);
    const two = f.editor(otherEditorId, 1);
    f.setEditors([one, two]);
    assert.equal(success(await f.run(['editors'])).editors.length, 2);
    failure(await f.run(['overview']), 'E_EDITOR_REQUIRED');
    assert(f.bridges.every(bridge => bridge.calls.length === 0));

    assert.equal(success(await f.run(['use', editorId])).selected, true);
    assert.equal(success(await f.run(['bind'])).bound, true);
    assert.equal(success(await f.run(['overview'])).project, 'one');
    const bindingPath = path.join(f.home, 'cli-binding.json');
    const selectionPath = path.join(f.home, 'cli-editor.json');
    const originalBinding = read(bindingPath);
    const originalSelection = read(selectionPath);
    assert.equal(JSON.parse(originalBinding).session, 'one');

    const before = f.bridges.map(bridge => ({calls: bridge.calls.length, status: bridge.statusCalls}));
    f.setEditors([two]);
    failure(await f.run(['overview']), 'E_PROJECT_CHANGED');
    failure(await f.run(['run', '--json', '{"frames":1}']), 'E_PROJECT_CHANGED');
    assert.deepEqual(f.bridges.map(bridge => ({calls: bridge.calls.length, status: bridge.statusCalls})), before);
    assert.equal(read(bindingPath), originalBinding);
    assert.equal(read(selectionPath), originalSelection);

    // Even if the selected editor remains available, a changed session must not auto-bind/retry.
    f.setEditors([one, two]);
    f.bridges[0].session = 'new-project';
    const statusBefore = f.bridges[0].statusCalls;
    const callsBefore = f.bridges[0].calls.length;
    failure(await f.run(['run', '--json', '{"frames":1}']), 'E_PROJECT_CHANGED');
    assert.equal(f.bridges[0].statusCalls, statusBefore, 'Mutation must not refresh status to acquire a new session');
    assert.equal(f.bridges[0].calls.length, callsBefore + 1, 'Stale mutation is sent once, never retried');
    assert.equal(f.bridges[0].calls.at(-1).session, 'one', 'Keep the original binding on the wire');
    assert.equal(read(bindingPath), originalBinding);
    assert.deepEqual(success(await f.run(['revoke'])), {revoked: true});
    assert.deepEqual(f.requests.at(-1), {route: '/device/revoke', method: 'POST', authorization: `Bearer ${f.code}`});
    assert.equal(read(f.credentialPath), f.credential);
});

test('paired duplicate editor identities reject use and selected overview without side effects', async t => {
    const f = await fixture(t);
    const one = f.editor(editorId, 0);
    f.setEditors([one]);
    success(await f.run(['use', editorId]));
    success(await f.run(['bind']));
    const binding = read(path.join(f.home, 'cli-binding.json'));
    const selection = read(path.join(f.home, 'cli-editor.json'));
    const callsBefore = f.bridges.map(bridge => bridge.calls.length);
    const statusesBefore = f.bridges.map(bridge => bridge.statusCalls);

    f.setEditors([one, {...one, endpoint: f.bridges[1].endpoint}]);
    failure(await f.run(['use', editorId]), 'E_EDITOR_AMBIGUOUS');
    failure(await f.run(['overview']), 'E_EDITOR_AMBIGUOUS');
    failure(await f.run(['run', '--json', '{"frames":1}']), 'E_EDITOR_AMBIGUOUS');
    assert.deepEqual(f.bridges.map(bridge => bridge.calls.length), callsBefore);
    assert.deepEqual(f.bridges.map(bridge => bridge.statusCalls), statusesBefore);
    assert.equal(read(path.join(f.home, 'cli-binding.json')), binding);
    assert.equal(read(path.join(f.home, 'cli-editor.json')), selection);

    // A duplicate ID at another origin is also ambiguous for explicit selection.
    f.setEditors([one, {...f.editor(editorId, 1)}]);
    failure(await f.run(['use', editorId]), 'E_EDITOR_AMBIGUOUS');
    // Unpaired advertisements are not eligible targets and must not manufacture ambiguity.
    f.setEditors([one, {...one, paired: false}]);
    assert.equal(success(await f.run(['overview'])).project, 'one');
});

test('CLI profiles isolate editor selections and bindings while sharing the saved device credential', async t => {
    const f = await fixture(t);
    f.setEditors([f.editor(editorId, 0), f.editor(otherEditorId, 1)]);
    success(await f.run(['use', editorId], {profile: 'a'}));
    success(await f.run(['bind'], {profile: 'a'}));
    const selectionA = read(path.join(f.home, 'cli-editor.a.json'));
    const bindingA = read(path.join(f.home, 'cli-binding.a.json'));

    failure(await f.run(['overview'], {profile: 'b'}), 'E_EDITOR_REQUIRED');
    assert.equal(fs.existsSync(path.join(f.home, 'cli-editor.b.json')), false);
    assert.equal(fs.existsSync(path.join(f.home, 'cli-binding.b.json')), false);
    success(await f.run(['use', otherEditorId], {profile: 'b'}));
    failure(await f.run(['run', '--json', '{"frames":1}'], {profile: 'b'}), 'E_NOT_BOUND');
    assert.equal(f.bridges[1].calls.length, 0, 'Profile b must not inherit profile a\'s binding');
    success(await f.run(['bind'], {profile: 'b'}));
    const selectionB = read(path.join(f.home, 'cli-editor.b.json'));
    const bindingB = read(path.join(f.home, 'cli-binding.b.json'));

    assert.equal(JSON.parse(selectionA).editorId, editorId);
    assert.equal(JSON.parse(selectionB).editorId, otherEditorId);
    assert.equal(JSON.parse(bindingA).session, 'one');
    assert.equal(JSON.parse(bindingB).session, 'two');
    assert.equal(read(path.join(f.home, 'cli-editor.a.json')), selectionA);
    assert.equal(read(path.join(f.home, 'cli-binding.a.json')), bindingA);
    assert.equal(success(await f.run(['overview'], {profile: 'a'})).project, 'one');
    assert.equal(success(await f.run(['overview'], {profile: 'b'})).project, 'two');
    failure(await f.run(['overview']), 'E_EDITOR_REQUIRED');
    assert.equal(fs.existsSync(path.join(f.home, 'cli-editor.json')), false);
    assert.equal(fs.existsSync(path.join(f.home, 'cli-binding.json')), false);
    assert.equal(read(f.credentialPath), f.credential);
    assert(f.requests.every(request => request.authorization === `Bearer ${f.code}`));
});

test('invalid profile names fail with E_ARGS and cannot create escaped selection or binding files', async t => {
    const f = await fixture(t);
    f.setEditors([f.editor(editorId, 0)]);
    const before = fs.readdirSync(f.home).sort();
    for (const command of [['use', editorId], ['bind'], ['overview'], ['run', '--json', '{"frames":1}']]) {
        failure(await f.run(command, {profile: '../escape'}), 'E_ARGS');
        assert.deepEqual(fs.readdirSync(f.home).sort(), before);
    }
    assert(f.bridges.every(bridge => bridge.calls.length === 0));
    assert(f.bridges.every(bridge => bridge.statusCalls === 0));
    assert.equal(read(f.credentialPath), f.credential);
});
