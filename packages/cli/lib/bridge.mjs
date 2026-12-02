import {createServer} from 'node:http';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {WebSocketServer, WebSocket} from 'ws';
import {requiresBinding, validateToolArgs, timeoutFor, isProjectGeneration, clampTimeout} from './tool-contract.mjs';
import {isTrustedSite} from './trusted-sites.mjs';

const MAX_BODY = 12 * 1024 * 1024;
export const constantEqual = (left, right) => typeof left === 'string' && typeof right === 'string' &&
    Buffer.byteLength(left) === Buffer.byteLength(right) && timingSafeEqual(Buffer.from(left), Buffer.from(right));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const trustedOrigin = origin => {
    try {
        const url = new URL(origin);
        return ['http:', 'https:'].includes(url.protocol) && (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
            isTrustedSite(url.origin));
    } catch { return false; }
};
const error = (code, message, details) => Object.assign(new Error(message), {code}, details ? {details} : {});
/** Retry advice for an editor that did not answer in time: it is still busy, not necessarily gone. */
const timeoutDetails = (method, timeoutMs) => {
    const retryAfterSeconds = Math.min(60, Math.max(5, Math.round(timeoutMs / 6000)));
    return {method, timeoutMs, retryAfterSeconds, lastResortIfRepeated: 'refresh the editor tab',
        hint: `编辑器仍在忙，约 ${retryAfterSeconds} 秒后重试；可用 gandi doctor 查看。反复超时说明编辑器无响应，请刷新标签页。`};
};
const send = (res, status, value) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'});
    res.end(JSON.stringify(value));
};
const serializedError = value => ({code: value?.code ?? 'E_INTERNAL', message: value?.message ?? String(value),
    path: value?.path, details: value?.details});

/** One loopback bridge; ready resolves only after BOTH listeners bind. Failure closes both listeners. */
export const createBridge = ({code, editorCode = code, wsPort = Number(process.env.GANDI_CLI_WS_PORT ?? 17394),
    httpPort = Number(process.env.GANDI_CLI_HTTP_PORT ?? 17395), log = console.error,
    requestTimeout = timeoutFor, approvalTimeout = 120000, receiptTTL = 600000, maxReceipts = 128,
    maxReceiptPayloadBytes = 16 * 1024 * 1024, pairingTimeout = 10000, maxUnpaired = 16, loadWaitMs = 30000,
    allowedOrigins = process.env.GANDI_CLI_ALLOWED_ORIGINS?.split(',').map(value => value.trim()).filter(Boolean) ?? null,
    allowLegacyGeneration = false} = {}) => {
    if (typeof code !== 'string' || !/^[a-f0-9]{48}$/.test(code)) throw error('E_AUTH', 'Bridge code must be 48 hex characters');
    if (typeof editorCode !== 'string' || !/^[a-f0-9]{48}$/.test(editorCode)) throw error('E_AUTH', 'Editor credential must be 48 hex characters');
    for (const port of [wsPort, httpPort]) if (!Number.isInteger(port) || port < 0 || port > 65535)
        throw error('E_ARGS', 'Bridge ports must be integers from 0 to 65535');
    for (const [name, value] of Object.entries({approvalTimeout, receiptTTL, maxReceipts, maxReceiptPayloadBytes})) {
        if (!Number.isSafeInteger(value) || value <= 0) throw error('E_ARGS', `${name} must be a positive safe integer`);
    }
    let editor = null;
    let session = null;
    let generation = null;
    let loading = false;
    let legacyGeneration = false;
    let nextId = 0;
    let closing = null;
    let lastTimeout = null;
    let everPaired = false;
    let unpairedSince = null; // 配对过的编辑器掉线的时刻；hub 据此宽限刚断线（重连窗口内）的标签页
    // 编辑器报的作品身份：同一份作品（刷新后装回来的也算）key 不变，CLI 据此在会话换了之后自动重新绑定
    let project = null;
    // 等作品加载完的请求：项目换完（loading 变回 false）或桥关掉时放行
    const loadWaiters = new Set();
    const releaseLoadWaiters = () => { for (const wake of [...loadWaiters]) wake(); };
    const pending = new Map();
    const receipts = new Map();
    const receiptRequests = new Map();
    const unpaired = new Set();
    let retainedPayloadBytes = 0;
    const summary = receipt => ({operationId: receipt.operationId, method: receipt.method, status: receipt.status,
        outcome: receipt.outcome, createdAt: receipt.createdAt, updatedAt: receipt.updatedAt,
        expiresAt: receipt.expiresAt, cancelRequested: receipt.cancelRequested,
        resultAvailable: receipt.resultAvailable,
        ...(receipt.resultUnavailableReason ? {resultUnavailableReason: receipt.resultUnavailableReason} : {}),
        ...(receipt.cancelError ? {cancelError: receipt.cancelError} : {})});
    const dropReceipt = receipt => {
        retainedPayloadBytes -= receipt.payloadBytes ?? 0;
        receipts.delete(receipt.operationId); receiptRequests.delete(receipt.id);
    };
    const pruneReceipts = () => {
        for (const receipt of receipts.values()) if (!pending.has(receipt.id) && receipt.expiresAt <= Date.now()) dropReceipt(receipt);
    };
    const reserveReceipt = () => {
        pruneReceipts();
        // Do not wedge normal CLI use after 128 reads. Known terminal outcomes can be evicted
        // oldest-first; pending/uncertain operations retain priority for safe recovery.
        if (receipts.size >= maxReceipts) {
            const completed = [...receipts.values()].filter(receipt => !pending.has(receipt.id) && receipt.outcome !== 'unknown')
                .sort((left, right) => left.updatedAt - right.updatedAt)[0];
            if (completed) dropReceipt(completed);
        }
        if (receipts.size >= maxReceipts) throw error('E_BUSY', 'Operation receipt capacity reached; resolve uncertain operations or wait for expiry');
    };
    const recordResult = (receipt, failure, result) => {
        if (receipt.responseReceived) return;
        receipt.responseReceived = true;
        receipt.updatedAt = Date.now();
        receipt.expiresAt = receipt.updatedAt + receiptTTL;
        receipt.status = failure?.code === 'E_CANCELLED' ? 'cancel' : 'result';
        receipt.outcome = failure ? (failure.code === 'E_CANCELLED' ? 'unknown' : 'failed') : 'succeeded';
        // Cache only bounded serialized payloads, not caller-mutable objects. Omitting a
        // payload must never erase the known outcome or cause an operation to run again.
        const payload = JSON.stringify(failure ? {error: serializedError(failure)} : {result});
        const bytes = Buffer.byteLength(payload);
        if (bytes <= maxReceiptPayloadBytes - retainedPayloadBytes) {
            receipt.payload = payload;
            receipt.payloadBytes = bytes;
            retainedPayloadBytes += bytes;
            receipt.resultAvailable = failure ? true : result !== undefined;
            receipt.resultUnavailableReason = receipt.resultAvailable ? undefined : 'no-result';
        } else {
            receipt.resultAvailable = false;
            receipt.resultUnavailableReason = 'retained-payload-budget';
        }
    };
    const cancel = request => {
        try { if (request.socket.readyState === WebSocket.OPEN) request.socket.send(JSON.stringify({type: 'cancel', id: request.id})); }
        catch { /* best effort; browser also cancels on connection close */ }
    };
    const settle = (id, failure, result, cancelled = false) => {
        const request = pending.get(id);
        if (!request) return;
        pending.delete(id);
        clearTimeout(request.timer);
        request.signal?.removeEventListener('abort', request.abort);
        const receipt = receipts.get(request.operationId);
        if (receipt) {
            if (cancelled) {
                receipt.cancelRequested = true;
                receipt.status = 'cancel';
                receipt.outcome = 'unknown';
                receipt.updatedAt = Date.now();
                receipt.expiresAt = receipt.updatedAt + receiptTTL;
                receipt.cancelError = serializedError(failure);
                if (failure) failure.details = {...failure.details, operationId: receipt.operationId,
                    status: 'cancel', outcome: 'unknown', warning: 'Cancellation requested; committed effects are not undone. Query operation_status before retrying.'};
            } else recordResult(receipt, failure, result);
        }
        if (cancelled) cancel(request);
        if (failure) request.reject(failure); else request.resolve(result);
    };
    const failPending = failure => {
        for (const id of pending.keys()) settle(id, Object.assign(error(failure.code, failure.message), {details: failure.details}), undefined, true);
    };
    const arm = request => {
        clearTimeout(request.timer);
        request.phaseStarted = performance.now();
        const waiting = request.phase === 'waiting-approval';
        const remaining = waiting ? request.approvalRemaining : request.executionRemaining;
        request.timer = setTimeout(() => {
            if (!waiting) lastTimeout = {at: Date.now(), method: request.method};
            settle(request.id, waiting ? error('E_APPROVAL_TIMEOUT', 'User approval exceeded the bounded waiting budget') :
                error('E_TIMEOUT', 'Editor execution exceeded its time budget', timeoutDetails(request.method, request.executionTotal)),
            undefined, true);
        }, remaining);
    };
    const progress = (request, phase) => {
        if (request.phase === phase) return; // duplicate frames never renew a deadline
        const elapsed = performance.now() - request.phaseStarted;
        if (request.phase === 'waiting-approval') request.approvalRemaining -= elapsed;
        else request.executionRemaining -= elapsed;
        if (request.approvalRemaining <= 0 || request.executionRemaining <= 0) {
            const approval = request.phase === 'waiting-approval';
            if (!approval) lastTimeout = {at: Date.now(), method: request.method};
            settle(request.id, error(approval ? 'E_APPROVAL_TIMEOUT' : 'E_TIMEOUT', 'Operation exceeded its bounded phase budget',
                approval ? undefined : timeoutDetails(request.method, request.executionTotal)), undefined, true);
            return;
        }
        request.phase = phase;
        const receipt = receipts.get(request.operationId);
        if (receipt) { receipt.status = phase; receipt.updatedAt = Date.now(); }
        arm(request);
    };
    const operationCall = (method, args, bound) => {
        if (!object(args) || Object.keys(args).some(key => key !== 'operationId') ||
            (args.operationId !== undefined && (typeof args.operationId !== 'string' || !/^[a-f0-9]{32}$/.test(args.operationId))))
            throw error('E_ARGS', 'Expected optional 32-hex operationId');
        if (method === 'cancel_operation' && !args.operationId) throw error('E_ARGS', 'cancel_operation requires operationId');
        if (typeof bound !== 'string' || !bound) throw error('E_PROJECT_CHANGED', 'Operation receipts require their original project session');
        pruneReceipts();
        if (!args.operationId) return {operations: [...receipts.values()].filter(receipt => receipt.session === bound).map(summary)};
        const receipt = receipts.get(args.operationId);
        if (!receipt || receipt.session !== bound) throw error('E_NOT_FOUND', 'Operation receipt not found in this session');
        if (method === 'cancel_operation' && pending.has(receipt.id)) {
            if (bound !== session || receipt.generation !== generation) throw error('E_PROJECT_CHANGED', 'Cannot cancel an old project operation');
            settle(receipt.id, error('E_CANCELLED', 'Client cancelled operation'), undefined, true);
        }
        return {...summary(receipt), ...(receipt.payload ? JSON.parse(receipt.payload) : {})};
    };
    // 还留着进行中操作或收据：退役这个 bridge 会丢掉它们，hub 不该动
    const busy = () => pending.size > 0 || receipts.size > 0;
    // 结果不确定的操作（超时、断线时还在跑）：调用方要能用 gandi operations 查到它到底写没写，hub 不能把它连同收据一起退掉
    const uncertain = () => { pruneReceipts(); return [...receipts.values()].some(receipt => receipt.outcome === 'unknown' || receipt.outcome === 'pending'); };
    const status = () => ({paired: editor?.readyState === WebSocket.OPEN, session, generation, loading,
        everPaired, ...(unpairedSince !== null ? {unpairedSince} : {}), busy: busy(), inFlight: pending.size > 0, uncertain: uncertain(),
        ...(project ? {project} : {}),
        ...(lastTimeout ? {lastTimeout: {...lastTimeout, ageMs: Date.now() - lastTimeout.at}} : {})});
    const wss = new WebSocketServer({host: '127.0.0.1', port: wsPort, maxPayload: MAX_BODY,
        verifyClient: info => !info.origin || (allowedOrigins ? allowedOrigins.includes(info.origin) : trustedOrigin(info.origin))});
    wss.on('connection', socket => {
        let paired = false;
        const refuse = (code, message) => {
            try { socket.send(JSON.stringify({type: 'pair-error', code, message})); } catch { /* disconnected */ }
            socket.close(1008, code);
        };
        if (unpaired.size >= maxUnpaired) { refuse('E_BUSY', 'Too many unpaired connections'); return; }
        unpaired.add(socket);
        const timer = setTimeout(() => refuse('E_PAIR_TIMEOUT', 'Pairing timed out'), pairingTimeout);
        const pairedReply = () => socket.send(JSON.stringify({type: 'paired', session, generation, loading}));
        // {key, recovered?}: optional and additive, older editors send nothing
        const readProject = value => {
            if (!object(value) || typeof value.key !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(value.key)) return null;
            const recovered = object(value.recovered) ? {missing: Number.isSafeInteger(value.recovered.missing) ? value.recovered.missing : 0,
                at: Number.isSafeInteger(value.recovered.at) ? value.recovered.at : null} : null;
            return {key: value.key, ...(recovered ? {recovered} : {})};
        };
        socket.on('error', value => log(`[Gandi bridge] Editor: ${value.message}`));
        socket.on('message', frame => {
            try {
                const data = JSON.parse(frame.toString());
                if (!object(data) || typeof data.type !== 'string') { refuse('E_BAD_MESSAGE', 'Expected a message object'); return; }
                if (!paired) {
                    if (data.type !== 'pair') { refuse('E_BAD_MESSAGE', 'Expected pairing'); return; }
                    if (!constantEqual(data.code, editorCode)) { refuse('E_BAD_CODE', 'Pairing code does not match'); return; }
                    if (editor?.readyState === WebSocket.OPEN) { refuse('E_ALREADY_PAIRED', 'Another editor is connected'); return; }
                    if (data.generation === undefined && allowLegacyGeneration) { generation = 0; legacyGeneration = true; }
                    else if (isProjectGeneration(data.generation)) { generation = data.generation; legacyGeneration = false; }
                    else { refuse('E_BAD_MESSAGE', 'Pair requires project generation'); return; }
                    if (data.loading !== undefined && typeof data.loading !== 'boolean') { refuse('E_BAD_MESSAGE', 'loading must be boolean'); return; }
                    paired = true;
                    clearTimeout(timer);
                    unpaired.delete(socket);
                    editor = socket;
                    everPaired = true;
                    unpairedSince = null;
                    loading = data.loading === true;
                    project = readProject(data.project);
                    session = randomBytes(16).toString('hex');
                    pairedReply();
                    if (!loading) releaseLoadWaiters();
                    log('[Gandi bridge] Editor paired');
                    return;
                }
                if (socket !== editor) return;
                if (data.type === 'project-reset') {
                    let nextGeneration = data.generation;
                    if (nextGeneration === undefined && legacyGeneration) nextGeneration = Number(generation) + 1;
                    if (!isProjectGeneration(nextGeneration) || (data.loading !== undefined && typeof data.loading !== 'boolean')) {
                        refuse('E_BAD_MESSAGE', 'Reset requires generation and boolean loading'); return;
                    }
                    if (nextGeneration !== generation || data.loading === true || legacyGeneration) {
                        failPending(error('E_PROJECT_CHANGED', 'Project changed during operation; bind again'));
                        session = randomBytes(16).toString('hex');
                    }
                    generation = nextGeneration;
                    loading = data.loading === true;
                    if (data.project !== undefined) project = readProject(data.project);
                    pairedReply();
                    if (!loading) releaseLoadWaiters();
                    return;
                }
                if (!['response', 'progress'].includes(data.type) || !Number.isSafeInteger(data.id)) {
                    refuse('E_BAD_MESSAGE', 'Expected response, progress or project-reset'); return;
                }
                const request = pending.get(data.id);
                if (data.type === 'progress') {
                    if (!['waiting-approval', 'running'].includes(data.status)) { refuse('E_BAD_MESSAGE', 'Unknown operation phase'); return; }
                    if (request && request.session === session && request.generation === generation) progress(request, data.status);
                    return;
                }
                if (!request) {
                    // A timeout/HTTP abort may race a committed result. Recover it, never execute again.
                    const receipt = receiptRequests.get(data.id);
                    if (receipt && receipt.socket === socket && receipt.session === session && receipt.generation === generation)
                        recordResult(receipt, data.error, data.result);
                    return;
                }
                if (request.session !== session || request.generation !== generation)
                    settle(data.id, error('E_PROJECT_CHANGED', 'Project changed during operation; bind again'), undefined, true);
                else settle(data.id, data.error, data.result);
            } catch (value) { refuse('E_BAD_MESSAGE', value instanceof SyntaxError ? 'Invalid JSON' : 'Invalid protocol message'); }
        });
        socket.on('close', () => {
            clearTimeout(timer);
            unpaired.delete(socket);
            if (socket !== editor) return;
            failPending(error('E_DISCONNECTED', 'Editor disconnected'));
            releaseLoadWaiters();
            unpairedSince = Date.now();
            editor = null;
            session = null;
            generation = null;
            loading = false;
            log('[Gandi bridge] Editor disconnected');
        });
    });
    /** A request that arrives while the editor loads a project waits for it (bounded) instead of failing at once. */
    const untilLoaded = (signal, limitMs = loadWaitMs) => new Promise(resolve => {
        if (!loading || editor?.readyState !== WebSocket.OPEN) { resolve(); return; }
        const done = () => { clearTimeout(timer); loadWaiters.delete(done); signal?.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, limitMs);
        loadWaiters.add(done);
        signal?.addEventListener('abort', done, {once: true});
    });
    const call = (method, args, bound, options = {}) => (loading && method !== 'operation_status' && method !== 'cancel_operation' ?
        untilLoaded(options.signal) : Promise.resolve()).then(() => dispatch(method, args, bound, options));
    // Refused before anything was sent to the editor: the caller may safely rebind and send the same request again.
    const notDispatched = details => ({dispatched: false, ...(project ? {project: project.key} : {}), ...details});
    const dispatch = (method, args, bound, {signal, onOperation, timeoutMs} = {}) => new Promise((resolve, reject) => {
        try {
            if (method === 'operation_status' || method === 'cancel_operation') { resolve(operationCall(method, args, bound)); return; }
            validateToolArgs(method, args);
            if (editor?.readyState !== WebSocket.OPEN) throw error('E_NO_EDITOR', 'No paired editor. Human must pair in Settings > Local MCP.');
            if (loading) throw error('E_PROJECT_LOADING', 'Project is still loading after 30 s; wait before binding or calling tools');
            if (requiresBinding(method, args) && (typeof bound !== 'string' || !bound))
                throw error('E_PROJECT_CHANGED', 'Run gandi bind or MCP bind_project before nonreadonly operations', notDispatched({reason: 'unbound'}));
            if (bound !== undefined && bound !== session) throw error('E_PROJECT_CHANGED', 'Project or tab changed; bind again',
                notDispatched({reason: 'session-changed'}));
            if (signal?.aborted) throw error('E_CANCELLED', 'Client cancelled operation');
            const id = ++nextId;
            const socket = editor;
            const abort = () => settle(id, error('E_CANCELLED', 'Client cancelled operation'), undefined, true);
            const executionRemaining = timeoutMs === undefined ? requestTimeout(method, args) : clampTimeout(timeoutMs);
            if (!Number.isFinite(executionRemaining) || executionRemaining <= 0) throw error('E_ARGS', 'Invalid execution timeout');
            const operationId = randomBytes(16).toString('hex');
            const now = Date.now();
            const frame = JSON.stringify({type: 'request', id, method, args, session, generation});
            if (Buffer.byteLength(frame) > MAX_BODY) throw error('E_BODY_TOO_LARGE', 'WebSocket request frame exceeds byte limit');
            reserveReceipt();
            const receipt = {id, operationId, method, session, generation, socket, status: 'running', outcome: 'pending',
                cancelRequested: false, resultAvailable: false, resultUnavailableReason: 'awaiting-response',
                createdAt: now, updatedAt: now, expiresAt: now + receiptTTL};
            receipts.set(operationId, receipt);
            receiptRequests.set(id, receipt);
            const request = {id, operationId, method, resolve, reject, session, generation, socket, signal, abort,
                phase: 'running', executionRemaining, executionTotal: executionRemaining, approvalRemaining: approvalTimeout};
            pending.set(id, request);
            arm(request);
            try { onOperation?.(summary(receipt)); }
            catch (value) { settle(id, value, undefined, true); return; }
            signal?.addEventListener('abort', abort, {once: true});
            try { socket.send(frame); }
            catch (value) { settle(id, value, undefined, true); }
        } catch (value) { reject(value); }
    });
    const http = createServer((req, res) => {
        if (!constantEqual(req.headers.authorization, `Bearer ${code}`)) {
            send(res, 401, {ok: false, error: {code: 'E_AUTH', message: 'Invalid bridge credential'}});
            req.resume(); return;
        }
        if (req.method === 'GET' && req.url === '/status') { send(res, 200, {ok: true, result: status()}); return; }
        if (req.method !== 'POST' || req.url !== '/call') { send(res, 404, {ok: false, error: {code: 'E_ROUTE', message: 'Unknown route'}}); req.resume(); return; }
        const controller = new AbortController();
        req.on('aborted', () => controller.abort());
        res.on('close', () => { if (!res.writableEnded) controller.abort(); });
        req.on('error', () => controller.abort());
        let bytes = 0;
        const chunks = [];
        let excessive = false;
        req.on('data', chunk => {
            bytes += chunk.length;
            if (bytes > MAX_BODY) {
                excessive = true; chunks.length = 0;
                send(res, 413, {ok: false, error: {code: 'E_BODY_TOO_LARGE', message: 'Request body exceeds byte limit'}});
                return;
            }
            if (!excessive) chunks.push(chunk);
        });
        req.on('end', async () => {
            if (excessive || controller.signal.aborted) return;
            try {
                const payload = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
                if (!object(payload) || Object.keys(payload).some(key => !['method', 'args', 'session', 'timeoutMs'].includes(key)) ||
                    (payload.timeoutMs !== undefined && (!Number.isSafeInteger(payload.timeoutMs) || payload.timeoutMs < 1000)) ||
                    typeof payload.method !== 'string' || !object(payload.args) ||
                    (payload.session !== undefined && typeof payload.session !== 'string')) throw error('E_ARGS', 'Expected method, object args and optional session');
                let operation;
                const result = await call(payload.method, payload.args, payload.session,
                    {signal: controller.signal, timeoutMs: payload.timeoutMs, onOperation: value => { operation = value; }});
                const receipt = operation ? receipts.get(operation.operationId) : undefined;
                send(res, 200, {ok: true, result, ...(receipt ? {operation: summary(receipt)} : {})});
            } catch (value) {
                if (value instanceof SyntaxError || value instanceof TypeError) value = error('E_ARGS', 'Invalid JSON or UTF-8 request body');
                send(res, 200, {ok: false, error: serializedError(value)});
            }
        });
    });
    const close = () => {
        if (closing) return closing;
        failPending(error('E_DISCONNECTED', 'Bridge closed'));
        releaseLoadWaiters();
        for (const socket of wss.clients) socket.close(1001, 'Bridge closed');
        // close frames (including cancellation) are queued before termination; do not wait indefinitely for peers.
        const terminate = setTimeout(() => { for (const socket of wss.clients) socket.terminate(); }, 100);
        closing = Promise.all([new Promise(resolve => wss.close(resolve)), new Promise(resolve => {
            http.close(resolve); http.closeAllConnections();
        })]).then(() => { clearTimeout(terminate); });
        return closing;
    };
    const listening = server => new Promise((resolve, reject) => {
        server.once('listening', resolve); server.once('error', reject);
    });
    const ready = Promise.all([listening(wss), listening(http)]).catch(async value => { await close(); throw value; });
    // A caller may still consume listening events; avoid an unhandled rejection while retaining ready's failure.
    ready.catch(() => {});
    http.listen(httpPort, '127.0.0.1');
    return {wss, http, ready, close, call, status};
};
