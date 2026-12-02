import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer, request as httpRequest} from 'node:http';
import {once} from 'node:events';
import WebSocket from 'ws';
import {createBridge} from '../lib/bridge.mjs';

const code = 'f'.repeat(48);
const message = socket => new Promise(resolve => socket.once('message', data => resolve(JSON.parse(data.toString()))));
const connect = async port => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    await once(socket, 'open');
    return socket;
};
const fixture = async options => {
    const bridge = createBridge({code, wsPort: 0, httpPort: 0, log: () => {}, ...options});
    await bridge.ready;
    const url = `http://127.0.0.1:${bridge.http.address().port}`;
    const headers = {Authorization: `Bearer ${code}`, 'Content-Type': 'application/json'};
    const call = async (method, args = {}, session, extra = {}) => (await (await fetch(`${url}/call`, {method: 'POST',
        headers, body: JSON.stringify({method, args, session}), ...extra})).json());
    const status = async () => (await (await fetch(`${url}/status`, {headers})).json()).result;
    const pair = async (generation = 7) => {
        const editor = await connect(bridge.wss.address().port);
        const reply = message(editor);
        editor.send(JSON.stringify({type: 'pair', code, generation}));
        return {editor, paired: await reply};
    };
    return {bridge, url, headers, call, status, pair};
};
test('bridge rejects malformed unauthenticated JSON and Unicode codes without crashing', async () => {
    const f = await fixture();
    try {
        const foreign = new WebSocket(`ws://127.0.0.1:${f.bridge.wss.address().port}`, {origin: 'https://untrusted.example'});
        await assert.rejects(once(foreign, 'open'), /401/);
        assert.equal((await fetch(`${f.url}/status`)).status, 401);
        for (const payload of [null, [], 1, 'text', {type: 'pair', code: '中'.repeat(48)}, {type: 'pair', code: '0'.repeat(48)}]) {
            const peer = await connect(f.bridge.wss.address().port);
            const reply = message(peer);
            const closed = once(peer, 'close');
            peer.send(JSON.stringify(payload));
            assert.equal((await reply).type, 'pair-error');
            await closed;
        }
        const {editor, paired} = await f.pair();
        assert.equal(paired.type, 'paired');
        assert.equal(paired.generation, 7);
        assert.equal(paired.session, (await f.status()).session);
        editor.close();
    } finally { await f.bridge.close(); }
});
test('binding is mandatory for all nonreadonly tools; unknown calls fail closed', async () => {
    const f = await fixture();
    try {
        assert.equal((await f.call('get_overview')).error.code, 'E_NO_EDITOR');
        const {editor, paired} = await f.pair();
        const incoming = [];
        editor.on('message', frame => {
            const item = JSON.parse(frame.toString());
            if (item.type !== 'request') return;
            incoming.push(item);
            editor.send(JSON.stringify({type: 'response', id: item.id, result: item.args}));
        });
        for (const [method, args] of [['write_file', {ref: '/page.js', content: '', baseRev: null}], ['run', {}],
            ['begin_turn', {}], ['runner_reload', {}], ['run_sandbox_js', {path: 'script', expectedRev: 'rev', dryRun: true}]]) {
            assert.equal((await f.call(method, args)).error.code, 'E_PROJECT_CHANGED');
            assert.equal((await f.call(method, args, '')).error.code, 'E_PROJECT_CHANGED');
        }
        assert.equal(incoming.length, 0);
        assert.equal((await f.call('unknown', {}, paired.session)).error.code, 'E_TOOL');
        assert.equal((await f.call('run', {seconds: 2}, paired.session)).error.code, 'E_ARGS');
        assert.equal((await f.call('write_file', {ref: 'p', content: '', baseRev: null, dryrun: true}, paired.session)).error.code, 'E_ARGS');
        await f.call('read_file', {ref: 'p'});
        await f.call('apply_patch', {patch: 'patch', dryRun: true});
        await f.call('run', {frames: 2}, paired.session);
        assert.equal(incoming.length, 3);
        for (const item of incoming) { assert.equal(item.session, paired.session); assert.equal(item.generation, 7); }
    } finally { await f.bridge.close(); }
});
test('reset cancels in-flight operations and loading blocks reads; readiness preserves session', async () => {
    const f = await fixture();
    try {
        const {editor, paired} = await f.pair();
        const requestFrame = message(editor);
        const waiting = f.call('get_overview');
        const request = await requestFrame;
        const frames = [];
        editor.on('message', frame => frames.push(JSON.parse(frame.toString())));
        const cancelled = message(editor);
        editor.send(JSON.stringify({type: 'project-reset', generation: 8, loading: true}));
        assert.deepEqual(await cancelled, {type: 'cancel', id: request.id});
        assert.equal((await waiting).error.code, 'E_PROJECT_CHANGED');
        const loading = await f.status();
        assert.notEqual(loading.session, paired.session);
        assert.equal(loading.generation, 8);
        assert.equal((await f.call('read_file', {ref: 'p'})).error.code, 'E_PROJECT_LOADING');
        const ready = message(editor);
        editor.send(JSON.stringify({type: 'project-reset', generation: 8, loading: false}));
        assert.equal((await ready).session, loading.session);
        assert.equal((await f.call('run', {}, paired.session)).error.code, 'E_PROJECT_CHANGED');
        assert.ok(frames.some(frame => frame.type === 'paired' && frame.loading));
    } finally { await f.bridge.close(); }
});
test('timeout, HTTP disconnect and bridge close propagate cancel IDs', async () => {
    const f = await fixture({requestTimeout: () => 250});
    try {
        const {editor} = await f.pair();
        const nextRequest = message(editor);
        const timed = f.call('get_overview');
        const request = await nextRequest;
        const cancelled = message(editor);
        assert.equal((await timed).error.code, 'E_TIMEOUT');
        assert.deepEqual(await cancelled, {type: 'cancel', id: request.id});
        const controller = new AbortController();
        const next = message(editor);
        const aborted = f.call('get_overview', {}, undefined, {signal: controller.signal}).catch(value => value);
        const second = await next;
        const cancelAbort = message(editor);
        controller.abort();
        await aborted;
        assert.deepEqual(await cancelAbort, {type: 'cancel', id: second.id});
        const thirdFrame = message(editor);
        const closed = f.call('get_overview');
        const third = await thirdFrame;
        const cancelClose = message(editor);
        const closing = f.bridge.close();
        assert.deepEqual(await cancelClose, {type: 'cancel', id: third.id});
        await closed.catch(() => {});
        await closing;
    } finally { await f.bridge.close(); }
});
test('editor disconnect rejects in-flight calls and invalidates project binding', async () => {
    const f = await fixture();
    try {
        const {editor, paired} = await f.pair();
        const active = message(editor);
        const waiting = f.call('get_overview');
        await active;
        editor.close();
        assert.equal((await waiting).error.code, 'E_DISCONNECTED');
        const status = await f.status();
        assert.equal(status.session, null);
        assert.equal(status.generation, null);
        assert.equal((await f.call('run', {}, paired.session)).error.code, 'E_NO_EDITOR');
    } finally { await f.bridge.close(); }
});
test('HTTP buffers arbitrary UTF-8 byte cuts instead of corrupting Chinese and emoji', async () => {
    const f = await fixture();
    try {
        const {editor, paired} = await f.pair();
        editor.on('message', frame => {
            const item = JSON.parse(frame.toString());
            if (item.type === 'request') editor.send(JSON.stringify({type: 'response', id: item.id, result: item.args.content}));
        });
        const content = '中🙂文🚀';
        const bytes = Buffer.from(JSON.stringify({method: 'write_file', args: {ref: 'p', content, baseRev: null}, session: paired.session}));
        const result = await new Promise((resolve, reject) => {
            const req = httpRequest(`${f.url}/call`, {method: 'POST', headers: f.headers}, res => {
                const chunks = [];
                res.on('data', chunk => chunks.push(chunk));
                res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString())));
            });
            req.on('error', reject);
            let index = 0;
            const write = () => {
                if (index === bytes.length) { req.end(); return; }
                req.write(bytes.subarray(index, ++index));
                setImmediate(write);
            };
            write();
        });
        assert.equal(result.result, content);
        for (const payload of [null, [], {method: 'get_overview', args: {}, extra: true}]) {
            const response = await fetch(`${f.url}/call`, {method: 'POST', headers: f.headers, body: JSON.stringify(payload)});
            assert.equal((await response.json()).error.code, 'E_ARGS');
        }
    } finally { await f.bridge.close(); }
});
test('either listener startup failure closes both servers without announcing readiness', async () => {
    for (const occupied of ['httpPort', 'wsPort']) {
        const blocker = createServer();
        blocker.listen(0, '127.0.0.1');
        await once(blocker, 'listening');
        const bridge = createBridge({code, httpPort: 0, wsPort: 0, [occupied]: blocker.address().port, log: () => {}});
        try {
            await assert.rejects(bridge.ready, value => value.code === 'EADDRINUSE');
            assert.equal(bridge.http.listening, false);
            assert.equal(bridge.wss.address(), null);
        } finally { await bridge.close(); await new Promise(resolve => blocker.close(resolve)); }
    }
});
