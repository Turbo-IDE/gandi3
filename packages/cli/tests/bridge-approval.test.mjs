import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import WebSocket from 'ws';
import {createBridge} from '../lib/bridge.mjs';
import {timeoutFor} from '../lib/tool-contract.mjs';
const tick = () => new Promise(resolve => setImmediate(resolve));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const next = socket => new Promise(resolve => socket.once('message', data => resolve(JSON.parse(data))));
const fixture = async (options = {}) => {
    const code = 'e'.repeat(48);
    const bridge = createBridge({code, wsPort: 0, httpPort: 0, log() {}, requestTimeout: () => 100,
        approvalTimeout: 250, ...options});
    await bridge.ready;
    const editor = new WebSocket(`ws://127.0.0.1:${bridge.wss.address().port}`);
    await once(editor, 'open');
    const reply = next(editor);
    editor.send(JSON.stringify({type: 'pair', code, generation: 'epoch'}));
    const {session} = await reply;
    const send = data => editor.send(JSON.stringify(data));
    const start = async () => {
        const frame = next(editor);
        let operation;
        const promise = bridge.call('add_extension', {extensionId: 'pen'}, session, {onOperation: value => {operation = value;}});
        promise.catch(() => {});
        const request = await frame;
        return {request, operation, promise};
    };
    const query = operation => bridge.call('operation_status', {operationId: operation.operationId}, session);
    return {bridge, editor, session, send, start, query, code};
};
test('approval wait has its own bounded budget and execution resumes after real progress', async () => {
    const f = await fixture();
    try {
        const active = await f.start();
        f.send({type: 'progress', id: active.request.id, status: 'waiting-approval'});
        await sleep(140); // longer than execution budget, shorter than approval budget
        assert.equal((await f.query(active.operation)).status, 'waiting-approval');
        f.send({type: 'progress', id: active.request.id, status: 'running'});
        f.send({type: 'response', id: active.request.id, result: {loaded: true}});
        assert.deepEqual(await active.promise, {loaded: true});
        const receipt = await f.query(active.operation);
        assert.equal(receipt.status, 'result');
        assert.equal(receipt.outcome, 'succeeded');
        assert.deepEqual(receipt.result, {loaded: true});
        assert.equal(JSON.stringify(receipt).includes(f.code), false);
        assert.equal(JSON.stringify(receipt).includes(f.session), false);
        assert.equal(receipt.resultAvailable, true);
        const listed = await f.bridge.call('operation_status', {}, f.session);
        assert.equal(listed.operations.length, 1);
        assert.equal(listed.operations[0].resultAvailable, true);
        for (const key of ['result', 'error', 'payload', 'payloadBytes', 'socket', 'session', 'generation', 'id', 'responseReceived'])
            assert.equal(Object.hasOwn(listed.operations[0], key), false, key);
    } finally { await f.bridge.close(); }
});
test('approval timeout cancels; repeated waiting progress cannot renew the deadline', async () => {
    const f = await fixture({approvalTimeout: 80, requestTimeout: () => 500});
    try {
        const active = await f.start();
        f.send({type: 'progress', id: active.request.id, status: 'waiting-approval'});
        await sleep(50);
        f.send({type: 'progress', id: active.request.id, status: 'waiting-approval'});
        const cancel = next(f.editor);
        await assert.rejects(active.promise, value => value.code === 'E_APPROVAL_TIMEOUT' &&
            value.details.operationId === active.operation.operationId && value.details.outcome === 'unknown');
        assert.deepEqual(await cancel, {type: 'cancel', id: active.request.id});
        assert.equal((await f.query(active.operation)).status, 'cancel');
    } finally { await f.bridge.close(); }
});
test('timed out execution recovers late committed result and status never reexecutes', async () => {
    const f = await fixture({requestTimeout: () => 40});
    try {
        const active = await f.start();
        const cancelled = next(f.editor);
        await assert.rejects(active.promise, {code: 'E_TIMEOUT'});
        await cancelled;
        assert.equal((await f.query(active.operation)).outcome, 'unknown');
        const received = once([...f.bridge.wss.clients][0], 'message');
        f.send({type: 'response', id: active.request.id, result: {loaded: true, extensionId: 'pen'}});
        await received;
        const recovered = await f.query(active.operation);
        assert.equal(recovered.outcome, 'succeeded');
        assert.equal(recovered.cancelRequested, true);
        assert.equal(recovered.result.loaded, true);
        let executions = 0;
        f.editor.on('message', frame => {if (JSON.parse(frame).type === 'request') executions++;});
        await f.query(active.operation);
        await f.bridge.call('cancel_operation', {operationId: active.operation.operationId}, f.session);
        assert.equal(executions, 0);
    } finally { await f.bridge.close(); }
});
test('explicit cancellation is session scoped and acknowledgement does not promise rollback', async () => {
    const f = await fixture();
    try {
        const active = await f.start();
        await assert.rejects(f.bridge.call('operation_status', {operationId: active.operation.operationId}, 'other-session'), {code: 'E_NOT_FOUND'});
        await assert.rejects(f.bridge.call('cancel_operation', {operationId: active.operation.operationId, approved: true}, f.session), {code: 'E_ARGS'});
        const frame = next(f.editor);
        const receipt = await f.bridge.call('cancel_operation', {operationId: active.operation.operationId}, f.session);
        assert.equal(receipt.status, 'cancel');
        assert.equal(receipt.outcome, 'unknown');
        assert.deepEqual(await frame, {type: 'cancel', id: active.request.id});
        await assert.rejects(active.promise, {code: 'E_CANCELLED'});
        f.send({type: 'response', id: active.request.id, error: {code: 'E_CANCELLED', message: 'Already committed effects are not undone'}});
        await tick();
        assert.equal((await f.query(active.operation)).outcome, 'unknown');
    } finally { await f.bridge.close(); }
});
test('project reset and disconnect fence late responses but preserve old session receipts', async () => {
    for (const reset of [true, false]) {
        const f = await fixture();
        try {
            const active = await f.start();
            f.send({type: 'progress', id: active.request.id, status: 'waiting-approval'});
            if (reset) {
                const frame = next(f.editor);
                f.send({type: 'project-reset', generation: 'replacement', loading: true});
                await frame;
                await assert.rejects(active.promise, {code: 'E_PROJECT_CHANGED'});
                f.send({type: 'response', id: active.request.id, result: {loaded: true}});
                await tick();
            } else {
                f.editor.close();
                await assert.rejects(active.promise, {code: 'E_DISCONNECTED'});
            }
            const receipt = await f.query(active.operation);
            assert.equal(receipt.status, 'cancel');
            assert.equal(receipt.outcome, 'unknown');
            assert.equal(Object.hasOwn(receipt, 'result'), false);
        } finally { await f.bridge.close(); }
    }
});
test('approval rejection is a cached result error and clients cannot submit approval progress', async () => {
    const f = await fixture();
    try {
        const active = await f.start();
        f.send({type: 'progress', id: active.request.id, status: 'waiting-approval'});
        f.send({type: 'progress', id: active.request.id, status: 'running'});
        f.send({type: 'response', id: active.request.id, error: {code: 'E_APPROVAL', message: 'User rejected'}});
        await assert.rejects(active.promise, {code: 'E_APPROVAL'});
        assert.equal((await f.query(active.operation)).error.code, 'E_APPROVAL');
        await assert.rejects(f.bridge.call('add_extension', {extensionId: 'pen', status: 'waiting-approval'}, f.session), {code: 'E_ARGS'});
        await assert.rejects(f.bridge.call('add_extension', {extensionId: 'pen', approved: true}, f.session), {code: 'E_ARGS'});
        assert.equal(timeoutFor('run'), 180000);
        assert.equal(timeoutFor('view'), 60000);
        assert.equal(timeoutFor('add_extension'), 30000);
    } finally { await f.bridge.close(); }
});
test('cumulative approval waits and running transitions cannot grant infinite time', async () => {
    const f = await fixture({requestTimeout: () => 500, approvalTimeout: 100});
    try {
        const active = await f.start();
        f.send({type: 'progress', id: active.request.id, status: 'waiting-approval'});
        await sleep(60);
        f.send({type: 'progress', id: active.request.id, status: 'running'});
        await sleep(15);
        f.send({type: 'progress', id: active.request.id, status: 'waiting-approval'});
        const cancel = next(f.editor);
        await assert.rejects(active.promise, {code: 'E_APPROVAL_TIMEOUT'});
        await cancel;
    } finally { await f.bridge.close(); }
});
test('HTTP abort keeps queryable operation ID and successful HTTP calls expose their receipt', async () => {
    const f = await fixture({requestTimeout: () => 500, maxReceiptPayloadBytes: 16});
    const url = `http://127.0.0.1:${f.bridge.http.address().port}/call`;
    const headers = {Authorization: `Bearer ${f.code}`, 'Content-Type': 'application/json'};
    const body = JSON.stringify({method: 'add_extension', args: {extensionId: 'pen'}, session: f.session});
    try {
        const controller = new AbortController();
        const frame = next(f.editor);
        const pending = fetch(url, {method: 'POST', headers, body, signal: controller.signal}).catch(value => value);
        const request = await frame;
        const listed = await f.bridge.call('operation_status', {}, f.session);
        const operation = listed.operations[0];
        const cancel = next(f.editor);
        controller.abort(); await pending;
        assert.deepEqual(await cancel, {type: 'cancel', id: request.id});
        assert.equal((await f.query(operation)).outcome, 'unknown');
        const secondFrame = next(f.editor);
        const success = fetch(url, {method: 'POST', headers, body});
        const second = await secondFrame;
        f.send({type: 'response', id: second.id, result: {loaded: true}});
        const payload = await (await success).json();
        assert.equal(payload.result.loaded, true);
        assert.match(payload.operation.operationId, /^[a-f0-9]{32}$/);
        assert.equal(payload.operation.outcome, 'succeeded');
        assert.equal(payload.operation.resultAvailable, false);
        assert.equal(payload.operation.resultUnavailableReason, 'retained-payload-budget');
        const fake = await (await fetch(url, {method: 'POST', headers,
            body: JSON.stringify({method: 'add_extension', args: {extensionId: 'pen'}, session: f.session, status: 'waiting-approval'})})).json();
        assert.equal(fake.error.code, 'E_ARGS');
    } finally { await f.bridge.close(); }
});
test('retained payload budget omits large results without erasing effects, replaying or accepting duplicates', async () => {
    const f = await fixture({maxReceiptPayloadBytes: 128});
    try {
        const active = await f.start();
        assert.equal((await f.query(active.operation)).resultAvailable, false);
        const original = {loaded: true, data: 'private-export'.repeat(100)};
        f.send({type: 'response', id: active.request.id, result: original});
        assert.deepEqual(await active.promise, original); // live response is not truncated
        const receipt = await f.query(active.operation);
        assert.equal(receipt.status, 'result');
        assert.equal(receipt.outcome, 'succeeded');
        assert.equal(receipt.resultAvailable, false);
        assert.equal(receipt.resultUnavailableReason, 'retained-payload-budget');
        assert.equal(Object.hasOwn(receipt, 'result'), false);
        const duplicate = once([...f.bridge.wss.clients][0], 'message');
        f.send({type: 'response', id: active.request.id, error: {code: 'E_CANCELLED', message: 'duplicate'}});
        await duplicate;
        assert.deepEqual(await f.query(active.operation), receipt);
        let executions = 0;
        f.editor.on('message', data => { if (JSON.parse(data).type === 'request') executions++; });
        assert.deepEqual(await f.bridge.call('cancel_operation', {operationId: active.operation.operationId}, f.session), receipt);
        await tick();
        assert.equal(executions, 0);
        const listed = await f.bridge.call('operation_status', {}, f.session);
        assert.equal(listed.operations[0].resultAvailable, false);
        assert.equal(JSON.stringify(listed).includes('private-export'), false);
        for (const key of ['payload', 'payloadBytes', 'result', 'error', 'session', 'generation', 'socket', 'id'])
            assert.equal(Object.hasOwn(listed.operations[0], key), false, key);
    } finally { await f.bridge.close(); }
});
test('payload retention is cumulative, snapshots are immutable and receipt eviction releases bytes', async () => {
    const original = {loaded: true, nested: {value: 'private'}};
    const bytes = Buffer.byteLength(JSON.stringify({result: original}));
    const f = await fixture({maxReceiptPayloadBytes: bytes, maxReceipts: 2});
    try {
        const first = await f.start();
        f.send({type: 'response', id: first.request.id, result: original});
        const live = await first.promise;
        live.nested.value = 'mutated-live';
        const snapshot = await f.query(first.operation);
        assert.deepEqual(snapshot.result, original);
        snapshot.result.nested.value = 'mutated-query';
        assert.deepEqual((await f.query(first.operation)).result, original);
        const duplicate = once([...f.bridge.wss.clients][0], 'message');
        f.send({type: 'response', id: first.request.id, result: {loaded: false}});
        await duplicate;
        assert.deepEqual((await f.query(first.operation)).result, original);
        const second = await f.start();
        f.send({type: 'response', id: second.request.id, result: original});
        assert.deepEqual(await second.promise, original);
        assert.equal((await f.query(second.operation)).resultAvailable, false);
        const third = await f.start(); // evicts oldest known outcome, freeing exactly its cached bytes
        await assert.rejects(f.query(first.operation), {code: 'E_NOT_FOUND'});
        f.send({type: 'response', id: third.request.id, result: original});
        await third.promise;
        assert.deepEqual((await f.query(third.operation)).result, original);
    } finally { await f.bridge.close(); }
});
test('late committed result with omitted payload still resolves unknown outcome without replay', async () => {
    const f = await fixture({maxReceiptPayloadBytes: 64, requestTimeout: () => 30});
    try {
        const active = await f.start();
        const cancel = next(f.editor);
        await assert.rejects(active.promise, value => value.code === 'E_TIMEOUT' && value.details.warning.includes('not undone'));
        await cancel;
        const received = once([...f.bridge.wss.clients][0], 'message');
        f.send({type: 'response', id: active.request.id, result: {committed: true, data: 'x'.repeat(100)}});
        await received;
        const receipt = await f.query(active.operation);
        assert.equal(receipt.cancelRequested, true);
        assert.equal(receipt.outcome, 'succeeded');
        assert.equal(receipt.status, 'result');
        assert.equal(receipt.resultAvailable, false);
        assert.equal(receipt.resultUnavailableReason, 'retained-payload-budget');
        assert.equal(Object.hasOwn(receipt, 'result'), false);
    } finally { await f.bridge.close(); }
});
test('error payloads also consume the cumulative retention budget and keep known failure outcome', async () => {
    const f = await fixture({maxReceiptPayloadBytes: 64});
    try {
        const active = await f.start();
        const failure = {code: 'E_APPROVAL', message: 'private-error'.repeat(100)};
        f.send({type: 'response', id: active.request.id, error: failure});
        await assert.rejects(active.promise, failure);
        const receipt = await f.query(active.operation);
        assert.equal(receipt.outcome, 'failed');
        assert.equal(receipt.resultAvailable, false);
        assert.equal(receipt.resultUnavailableReason, 'retained-payload-budget');
        assert.equal(Object.hasOwn(receipt, 'error'), false);
        assert.equal(JSON.stringify(await f.bridge.call('operation_status', {}, f.session)).includes('private-error'), false);
    } finally { await f.bridge.close(); }
});
test('editor output is capped at 12 MiB for the entire serialized response frame', async () => {
    const cap = 12 * 1024 * 1024;
    const f = await fixture({requestTimeout: () => 5000, maxReceiptPayloadBytes: 64});
    try {
        const accepted = await f.start();
        const overhead = Buffer.byteLength(JSON.stringify({type: 'response', id: accepted.request.id, result: {data: ''}}));
        const atLimit = JSON.stringify({type: 'response', id: accepted.request.id, result: {data: 'x'.repeat(cap - overhead)}});
        assert.equal(Buffer.byteLength(atLimit), cap);
        f.editor.send(atLimit);
        assert.equal((await accepted.promise).data.length, cap - overhead);
        const rejected = await f.start();
        const nextOverhead = Buffer.byteLength(JSON.stringify({type: 'response', id: rejected.request.id, result: {data: ''}}));
        const oversized = JSON.stringify({type: 'response', id: rejected.request.id, result: {data: 'x'.repeat(cap - nextOverhead + 1)}});
        assert.equal(Buffer.byteLength(oversized), cap + 1);
        const closed = once(f.editor, 'close');
        f.editor.send(oversized);
        await assert.rejects(rejected.promise, {code: 'E_DISCONNECTED'});
        assert.equal((await closed)[0], 1009);
        assert.equal((await f.query(rejected.operation)).outcome, 'unknown');
    } finally { await f.bridge.close(); }
});
test('outbound request cap includes its envelope and rejects before receipt reservation or dispatch', async () => {
    const f = await fixture({maxReceipts: 1});
    try {
        const active = await f.start();
        f.send({type: 'response', id: active.request.id, result: {loaded: true}});
        await active.promise;
        let executions = 0;
        f.editor.on('message', data => { if (JSON.parse(data).type === 'request') executions++; });
        // Unicode consumes up to six JSON-escaped bytes per UTF-8 source byte.
        const content = '\u0000'.repeat(3 * 1024 * 1024);
        await assert.rejects(f.bridge.call('write_file', {ref: 'p', content, baseRev: null}, f.session), {code: 'E_BODY_TOO_LARGE'});
        await tick();
        assert.equal(executions, 0);
        assert.equal((await f.query(active.operation)).outcome, 'succeeded');
        assert.equal((await f.bridge.call('operation_status', {}, f.session)).operations.length, 1);
    } finally { await f.bridge.close(); }
});
test('receipt expiry is explicit not replay; capacity is bounded', async () => {
    const f = await fixture({receiptTTL: 25, maxReceipts: 1});
    try {
        const active = await f.start();
        await assert.rejects(f.bridge.call('add_extension', {extensionId: 'pen'}, f.session), {code: 'E_BUSY'});
        const cancel = next(f.editor);
        await f.bridge.call('cancel_operation', {operationId: active.operation.operationId}, f.session);
        await cancel;
        await assert.rejects(active.promise, {code: 'E_CANCELLED'});
        await assert.rejects(f.bridge.call('add_extension', {extensionId: 'pen'}, f.session), {code: 'E_BUSY'});
        await sleep(30);
        await assert.rejects(f.query(active.operation), {code: 'E_NOT_FOUND'});
    } finally { await f.bridge.close(); }
});
