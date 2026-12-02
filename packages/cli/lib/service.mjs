import fs from 'node:fs';
import path from 'node:path';
import {request as httpRequest} from 'node:http';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {configDir, deviceHubEndpoint, readPairingCode, reclaimDeadStartupLock} from './config.mjs';

const START_TIMEOUT_MS = 10000;
const STOP_TIMEOUT_MS = 5000;
const REQUEST_TIMEOUT_MS = 750;
const POLL_INTERVAL_MS = 100;
const MAX_RESPONSE_BYTES = 32 * 1024;
const defaultEntry = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));
const failure = (code, message) => Object.assign(new Error(message), {code});
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
// A lock whose process is gone does not count: it is removed here, so start spawns a fresh hub instead of waiting on it.
const startupLocked = () => !reclaimDeadStartupLock() && fs.existsSync(path.join(configDir(), 'cli-startup.lock'));
const requireManagedConfig = () => {
    if (['GANDI_CLI_ENDPOINT', 'GANDI_CLI_HTTP_PORT', 'GANDI_CLI_WS_PORT'].some(key => process.env[key] !== undefined))
        throw failure('E_ARGS', 'Service lifecycle does not support legacy endpoints or custom ports; unset GANDI_CLI_ENDPOINT, GANDI_CLI_HTTP_PORT and GANDI_CLI_WS_PORT');
};

/** Fixed loopback hub only: no redirects, Origin, credential publication or remote error reflection. */
const request = (route, method, timeout) => new Promise((resolve, reject) => {
    const code = readPairingCode();
    let settled = false;
    let response;
    let timer;
    const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) { response?.destroy(); reject(error); } else resolve(value);
    };
    const req = httpRequest(`${deviceHubEndpoint()}${route}`, {method,
        headers: code ? {Authorization: `Bearer ${code}`} : {}}, res => {
        response = res;
        if (res.statusCode === 401 || res.statusCode === 403) {
            finish(Object.assign(failure('E_AUTH', 'The local service rejected the saved CLI credential; no credentials were changed'),
                {credentialMissing: !code}));
            res.destroy(); return;
        }
        if (res.statusCode !== 200) {
            finish(failure('E_SERVICE_CONFLICT', 'The hub port is occupied by an incompatible service; it was not changed'));
            res.destroy(); return;
        }
        const chunks = [];
        let bytes = 0;
        res.on('data', chunk => {
            bytes += chunk.length;
            if (bytes > MAX_RESPONSE_BYTES) {
                finish(failure('E_SERVICE_CONFLICT', 'Invalid local service response'));
                req.destroy();
            } else chunks.push(chunk);
        });
        res.on('error', () => finish(failure('E_SERVICE_TRANSPORT', 'The local service response was interrupted')));
        res.on('aborted', () => finish(failure('E_SERVICE_TRANSPORT', 'The local service response was interrupted')));
        res.on('end', () => {
            let data;
            try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
            catch { finish(failure('E_SERVICE_CONFLICT', 'Invalid local service response')); return; }
            if (!code || data?.ok !== true || !data.result || typeof data.result !== 'object' || Array.isArray(data.result)) {
                finish(failure('E_SERVICE_CONFLICT', 'The hub port is occupied by an incompatible service; it was not changed')); return;
            }
            finish(null, data.result);
        });
    });
    req.on('error', error => {
        if (error.code === 'ECONNREFUSED') finish(null, null);
        else finish(failure('E_SERVICE_TRANSPORT', 'Could not contact the local service'));
    });
    // An absolute deadline also covers a peer that sends headers but never finishes its body.
    timer = setTimeout(() => {
        finish(failure('E_SERVICE_TIMEOUT', 'The local service did not respond before the deadline'));
        req.destroy();
    }, Math.max(1, timeout));
    req.end();
});
// Lifecycle identity version is the hub protocol, not the npm package version.
// 0.1.1 changes guides only: retain 0.1.0 handshake to reuse already running compatible hubs.
const identity = result => {
    if (result.service !== 'gandi-cli' || result.version !== '0.1.0' || !Number.isSafeInteger(result.pid) || result.pid <= 0)
        throw failure('E_SERVICE_CONFLICT', 'The hub port is occupied by an incompatible service; it was not changed');
    return {running: true, service: result.service, version: result.version, pid: result.pid,
        endpoint: deviceHubEndpoint(), authorizationURL: `${deviceHubEndpoint()}/authorize`};
};
const probe = async timeout => {
    const result = await request('/service/status', 'GET', timeout);
    return result === null ? {running: false, endpoint: deviceHubEndpoint()} : identity(result);
};

/** Authenticate the actual hub, not a PID/lock file. Only connection refusal means offline. */
export const serviceStatus = async () => probe(REQUEST_TIMEOUT_MS);

const observeChild = child => {
    const state = {exited: false, failed: false};
    state.closed = new Promise(resolve => {
        child.once('error', () => { state.failed = true; state.exited = true; resolve(); });
        child.once('close', () => { state.exited = true; resolve(); });
    });
    child.unref();
    return state;
};
/** Cleanup is restricted to the ChildProcess handle created by this invocation, never a hub PID. */
const cleanupChild = async (child, state) => {
    if (!child || state.exited) return;
    try { child.kill('SIGTERM'); } catch { /* The owned child may already have exited. */ }
    const waitForExit = milliseconds => new Promise(resolve => {
        const timer = setTimeout(resolve, milliseconds);
        state.closed.then(() => { clearTimeout(timer); resolve(); });
    });
    await waitForExit(300);
    if (!state.exited) {
        try { child.kill('SIGKILL'); } catch { /* Never fall back to an arbitrary PID kill. */ }
        await waitForExit(300);
    }
    if (!state.exited) throw failure('E_SERVICE_START', 'The newly started child could not be cleaned up');
};

/** Start ordinary `connect` detached; that child alone owns startup locking and credential creation. */
export const startService = async ({entry = defaultEntry} = {}) => {
    requireManagedConfig();
    if (typeof entry !== 'string' || !entry) throw failure('E_ARGS', 'Service entry must be a nonempty file path');
    const deadline = Date.now() + START_TIMEOUT_MS;
    let child;
    let state;
    try {
        let initial;
        try { initial = await probe(Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())); }
        catch (error) {
            // A lock owner may have bound its port just before publishing its first credential.
            const publishingFirstCredential = error.code === 'E_AUTH' && error.credentialMissing;
            if (!startupLocked() || (!publishingFirstCredential && !['E_SERVICE_TIMEOUT', 'E_SERVICE_TRANSPORT'].includes(error.code)))
                throw error;
        }
        if (initial?.running) return {...initial, started: false};
        // Nothing listens on the hub port: a lock older than a startup is left over (crash, killed terminal, reused pid).
        if (initial && !initial.running) reclaimDeadStartupLock({hubDown: true});
        if (!startupLocked()) {
            child = spawn(process.execPath, [path.resolve(entry), 'connect'], {
                detached: true, stdio: 'ignore', windowsHide: true, env: {...process.env}
            });
            state = observeChild(child);
        }
        while (Date.now() < deadline) {
            let status;
            try { status = await probe(Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())); }
            catch (error) {
                const publishingFirstCredential = error.code === 'E_AUTH' && error.credentialMissing && (child || startupLocked());
                if (!publishingFirstCredential && !['E_SERVICE_TIMEOUT', 'E_SERVICE_TRANSPORT'].includes(error.code)) throw error;
            }
            if (status?.running) {
                const started = Boolean(child && status.pid === child.pid);
                if (child && !started) await cleanupChild(child, state);
                return {...status, started};
            }
            if (state?.failed || (state?.exited && !startupLocked()))
                throw failure('E_SERVICE_START', 'The detached CLI process exited before authenticated readiness');
            await delay(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
        }
        throw failure('E_SERVICE_TIMEOUT', 'Timed out waiting for authenticated service readiness; an existing startup lock was not removed');
    } catch (error) {
        await cleanupChild(child, state);
        throw error;
    }
};

/** Stop only through the authenticated hub API; never infer ownership or signal a reported PID. */
export const stopService = async () => {
    requireManagedConfig();
    const deadline = Date.now() + STOP_TIMEOUT_MS;
    const status = await probe(Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()));
    if (!status.running) return {stopped: true, running: false, alreadyStopped: true};
    const result = await request('/service/stop', 'POST', Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now()));
    if (result === null) return {stopped: true, running: false, alreadyStopped: true};
    if (result.stopped !== true) throw failure('E_SERVICE_CONFLICT', 'Invalid local service stop response');
    while (Date.now() < deadline) {
        let next;
        try { next = await probe(Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())); }
        catch (error) {
            // Closing can reset an already connected socket; only refusal confirms offline.
            if (!['E_SERVICE_TRANSPORT', 'E_SERVICE_TIMEOUT'].includes(error.code)) throw error;
            await delay(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
            continue;
        }
        if (!next.running) return {stopped: true, running: false, alreadyStopped: false};
        if (next.pid !== status.pid)
            throw failure('E_SERVICE_CONFLICT', 'Another service became ready while stopping; it was not stopped');
        await delay(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
    }
    throw failure('E_SERVICE_TIMEOUT', 'The local service accepted stop but did not go offline before the deadline');
};
