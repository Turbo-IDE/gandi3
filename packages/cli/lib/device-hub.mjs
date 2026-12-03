import {createServer} from 'node:http';
import {randomBytes, createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createBridge, constantEqual} from './bridge.mjs';
import {configDir, cliVersion} from './config.mjs';
import {createWebsiteAuthorization} from './website-auth.mjs';
import {contractFingerprint} from './tool-contract.mjs';

const MAX_BODY = 32 * 1024;
const MAX_GRANTS = 16;
const MAX_CHILDREN = 8;
const MAX_REGISTRATIONS = 16;
const STALE_UNPAIRED_MS = 15000; // pairing itself times out after 10 s; never-paired bridges older than this are leftovers
const STALE_DISCONNECTED_MS = 60000; // a tab that was paired and dropped its socket gets this long to reconnect
const NONCE_TTL = 120000;
const DEVICE_COOKIE = 'gandi_device';
const NONCE_COOKIE = 'gandi_authorizing';
const CAPABILITIES = Object.freeze(['project', 'extensions', 'network']);
const hash = value => createHash('sha256').update(value).digest('hex');
const randomToken = () => randomBytes(24).toString('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const failure = (code, message, status = 400) => Object.assign(new Error(message), {code, status});
const cookie = (name, value, maxAge, cookiePath = '/') =>
    `${name}=${value}; Path=${cookiePath}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
const readCookie = (req, name) => {
    const values = (req.headers.cookie ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(`${name}=`));
    return values.length === 1 ? values[0].slice(name.length + 1) : null;
};
const loopbackOrigin = origin => {
    if (typeof origin !== 'string') return false;
    try {
        const url = new URL(origin);
        return ['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
            url.origin === origin && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
    } catch { return false; }
};
const DESKTOP_ORIGINS = new Set(['https://tauri.localhost', 'http://tauri.localhost', 'tauri://localhost']);
const desktopOrigin = origin => typeof origin === 'string' && (DESKTOP_ORIGINS.has(origin) || loopbackOrigin(origin));
const WAIT_EDITOR_TTL_MS = 15000;
const send = (res, status, value) => {
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(status, {'Content-Type': 'application/json; charset=utf-8'});
    res.end(JSON.stringify(value));
};
const readBody = req => new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    let excessive = false;
    req.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > MAX_BODY) {
            if (!excessive) reject(failure('E_BODY_TOO_LARGE', 'Request body exceeds 32 KiB', 413));
            excessive = true; chunks.length = 0;
        } else if (!excessive) chunks.push(chunk);
    });
    req.on('error', reject);
    req.on('aborted', () => reject(failure('E_ABORTED', 'Request was aborted')));
    req.on('end', () => {
        if (excessive) return;
        try { resolve(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks))); }
        catch { reject(failure('E_ARGS', 'Invalid UTF-8 body')); }
    });
});
const formBody = async req => {
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded')
        throw failure('E_ARGS', 'Expected an authorization form');
    const params = new URLSearchParams(await readBody(req));
    if ([...params.keys()].some(key => !['action', 'nonce'].includes(key)) ||
        params.getAll('action').length !== 1 || params.getAll('nonce').length !== 1)
        throw failure('E_ARGS', 'Expected only action and nonce fields');
    return {action: params.get('action'), nonce: params.get('nonce')};
};

/** Persistent, explicit device authorization; each editor keeps an isolated ordinary bridge. */
export const createDeviceHub = ({code, port = 17396, stateDir = configDir(), log = console.error,
    staleUnpairedMs = STALE_UNPAIRED_MS, staleDisconnectedMs = STALE_DISCONNECTED_MS} = {}) => {
    if (typeof code !== 'string' || !/^[a-f0-9]{48}$/.test(code)) throw failure('E_AUTH', 'Hub code must be 48 hex characters');
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw failure('E_ARGS', 'Hub port must be an integer from 0 to 65535');
    if (typeof stateDir !== 'string' || !stateDir) throw failure('E_ARGS', 'stateDir must be a nonempty path');
    const grantPath = path.join(stateDir, 'device-grants.json');
    const masterHash = hash(code);
    let grants = [];
    const nonces = new Map();
    const records = new Map();
    let waitingForEditor = null;
    const activeWaiting = () => {
        if (!waitingForEditor || waitingForEditor.expires <= Date.now()) {
            waitingForEditor = null;
            return null;
        }
        return {active: true, requestId: waitingForEditor.requestId, since: waitingForEditor.since};
    };
    let origin;
    let closing;
    let closed = false;
    let mutations = Promise.resolve();
    const exclusive = work => {
        const next = mutations.then(() => {
            if (closed) throw failure('E_CLOSED', 'Device hub is closing', 503);
            return work();
        });
        mutations = next.catch(() => {});
        return next;
    };
    const saveGrants = async next => {
        await fs.mkdir(stateDir, {recursive: true, mode: 0o700});
        const temporary = `${grantPath}.${process.pid}.${randomBytes(8).toString('hex')}.tmp`;
        try {
            await fs.writeFile(temporary, JSON.stringify({masterHash, grants: next}), {flag: 'wx', mode: 0o600});
            await fs.rename(temporary, grantPath);
            grants = next;
        } finally { await fs.unlink(temporary).catch(value => { if (value.code !== 'ENOENT') throw value; }); }
    };
    const authorized = req => {
        const token = readCookie(req, DEVICE_COOKIE);
        return typeof token === 'string' && /^[a-f0-9]{48}$/.test(token) && grants.some(value => constantEqual(value, hash(token)));
    };
    const master = req => constantEqual(req.headers.authorization, `Bearer ${code}`);
    const requireDevice = req => {
        if (!authorized(req)) throw failure('E_DEVICE_AUTH_REQUIRED', 'Authorize this browser device once to connect local editors', 401);
    };
    const requireEditorOrigin = req => {
        const candidate = req.headers.origin;
        if (!loopbackOrigin(candidate) || candidate === origin) throw failure('E_ORIGIN', 'An exact loopback editor Origin is required', 403);
        return candidate;
    };
    const cors = (res, editorOrigin) => {
        res.setHeader('Access-Control-Allow-Origin', editorOrigin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
    };
    const issueNonce = () => {
        for (const [value, expiry] of nonces) if (expiry <= Date.now()) nonces.delete(value);
        while (nonces.size >= 64) nonces.delete(nonces.keys().next().value);
        const nonce = randomToken();
        nonces.set(hash(nonce), Date.now() + NONCE_TTL);
        return nonce;
    };
    const consumeNonce = (req, supplied) => {
        const token = readCookie(req, NONCE_COOKIE);
        if (req.headers.origin !== origin || typeof supplied !== 'string' || !/^[a-f0-9]{48}$/.test(supplied) ||
            !constantEqual(token, supplied) || (nonces.get(hash(supplied)) ?? 0) <= Date.now())
            throw failure('E_CSRF', 'Authorization requires this page’s unexpired, single-use form', 403);
        nonces.delete(hash(supplied));
    };
    const listEditors = () => [...records.values()].filter(record => record.bridge).map(record => ({
        editorId: record.editorId, origin: record.origin, title: record.title,
        touched: record.touched ?? 0,
        // The editor ids this tab had before it was reloaded (newest first): a CLI that selected one of them follows it here.
        ...(record.lineage?.length ? {lineage: [...record.lineage]} : {}),
        endpoint: `http://127.0.0.1:${record.bridge.http.address().port}`,
        wsEndpoint: `ws://127.0.0.1:${record.bridge.wss.address().port}`,
        ...record.bridge.status()
    }));
    const retire = async record => {
        const bridge = record.bridge;
        record.bridge = null;
        record.pairingToken = null;
        if (bridge) await bridge.close();
    };
    const website = createWebsiteAuthorization({stateDir, masterHash, onRevoked: async hashes => {
        const removed = [...records.entries()].filter(([, record]) => hashes.includes(record.grantHash));
        await Promise.all(removed.map(([, record]) => retire(record)));
        for (const [key] of removed) records.delete(key);
    }});
    const revoke = async () => {
        await website.revokeAll();
        await saveGrants([]);
        nonces.clear();
        await Promise.all([...records.values()].map(retire));
        records.clear();
    };
    const connectEditor = async (req, editorOrigin, payload, websiteGrant, recheck) => {
        if (recheck) recheck();
        else requireDevice(req); // Recheck inside the mutation queue: revocation must win over pending connects.
        if (!object(payload) || Object.keys(payload).some(key => !['editorId', 'title', 'previous'].includes(key)) ||
            typeof payload.editorId !== 'string' || !/^[a-f0-9]{32}$/.test(payload.editorId) ||
            typeof payload.title !== 'string' || payload.title.length > 120 || /[\u0000-\u001f\u007f]/.test(payload.title) ||
            (payload.previous !== undefined && (typeof payload.previous !== 'string' || !/^[a-f0-9]{32}$/.test(payload.previous) ||
                payload.previous === payload.editorId)))
            throw failure('E_ARGS', 'Expected a 32-hex editorId, an optional different 32-hex previous id and a title of at most 120 characters');
        const grantHash = websiteGrant ?? hash(readCookie(req, DEVICE_COOKIE));
        const key = `${grantHash}\n${editorOrigin}\n${payload.editorId}`;
        let record = records.get(key);
        // An unpaired bridge can go once nothing is in flight and no operation outcome is still unknown: its tab is gone or
        // reloaded. Receipts of completed operations do not keep it (counting them kept every reloaded tab alive for ten
        // minutes and filled the hub); an uncertain one does, so gandi operations can still tell whether it was applied.
        const idle = value => (state => !state.paired && !state.inFlight && !state.uncertain)(value.bridge.status());
        const lastSeen = value => value.bridge?.status().unpairedSince ?? value.touched ?? 0;
        if (!record?.bridge) {
            if (!record && records.size >= MAX_REGISTRATIONS) {
                const stale = [...records.entries()].filter(([, value]) => !value.bridge)
                    .sort(([, a], [, b]) => a.touched - b.touched)[0];
                if (!stale) throw failure('E_BUSY', 'Editor registration capacity reached', 429);
                records.delete(stale[0]);
            }
            const children = [...records.values()].filter(value => value.bridge);
            if (children.length >= MAX_CHILDREN) {
                const inactive = children.filter(idle).sort((a, b) => lastSeen(a) - lastSeen(b))[0];
                if (!inactive) throw failure('E_BUSY', `${MAX_CHILDREN} editor tabs are connected at the same time; close one`, 429);
                await retire(inactive);
                for (const [otherKey, other] of records) if (other === inactive) records.delete(otherKey);
            }
            const pairingToken = randomToken();
            const bridge = createBridge({code, editorCode: pairingToken, wsPort: 0, httpPort: 0,
                allowedOrigins: [editorOrigin], log});
            try { await bridge.ready; }
            catch (value) { await bridge.close(); throw value; }
            if (closed) { await bridge.close(); throw failure('E_CLOSED', 'Device hub is closing', 503); }
            try { if (recheck) recheck(); else requireDevice(req); }
            catch (error) { await bridge.close(); throw error; }
            record = {...record, editorId: payload.editorId, origin: editorOrigin, bridge, pairingToken,
                grantHash, websiteGrant: !!websiteGrant};
            records.set(key, record);
            /*
             * A reloaded tab names the id it had before (kept in its sessionStorage). It succeeds that editor only if the
             * old one is no longer connected: a duplicated tab inherits sessionStorage too, but its original is still open.
             */
            const previousKey = payload.previous ? `${grantHash}\n${editorOrigin}\n${payload.previous}` : null;
            const predecessor = previousKey ? records.get(previousKey) : null;
            if (predecessor && predecessor !== record && !predecessor.bridge?.status().paired) {
                record.lineage = [payload.previous, ...(predecessor.lineage ?? [])].slice(0, 8);
                if (!predecessor.bridge || idle(predecessor)) { await retire(predecessor); records.delete(previousKey); }
            }
            // A refreshed tab gets a new editorId: retire its never-paired (or long-abandoned) predecessors
            // from the same grant and origin so `gandi editors` is not littered with dead entries.
            const now = Date.now();
            for (const [otherKey, other] of [...records.entries()]) {
                if (otherKey === key || other.grantHash !== grantHash || other.origin !== editorOrigin) continue;
                if (other.bridge) {
                    const state = other.bridge.status();
                    if (state.paired || state.inFlight || state.uncertain) continue; // live, running, or an outcome still unknown
                    // never paired: leftover once past the pairing window; paired before: only after a long silence
                    if (state.everPaired ? now - (state.unpairedSince ?? other.touched ?? 0) < staleDisconnectedMs
                        : now - (other.touched ?? 0) < staleUnpairedMs) continue;
                }
                await retire(other);
                records.delete(otherKey);
            }
        }
        record.title = payload.title;
        record.touched = Date.now();
        return {editorId: record.editorId, wsEndpoint: `ws://127.0.0.1:${record.bridge.wss.address().port}`,
            pairingToken: record.pairingToken, grant: {persistent: true, capabilities: [...CAPABILITIES]}};
    };
    const handler = async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        try {
            await ready;
            if (req.headers.host !== new URL(origin).host) throw failure('E_HOST', 'Use the hub’s 127.0.0.1 loopback address', 403);
            if (req.url === '/service/status' || req.url === '/service/stop' || req.url === '/service/wait-editor') {
                if (req.headers.origin || !master(req)) throw failure('E_AUTH', 'CLI bearer authorization required', 401);
                if (req.url === '/service/status' && req.method === 'GET') {
                    // Stable lifecycle protocol identity; independent of guide-only npm patch releases.
                    send(res, 200, {ok: true, result: {service: 'gandi-cli', version: '0.1.0', pid: process.pid}}); return;
                }
                if (req.url === '/service/stop' && req.method === 'POST') {
                    if ((await readBody(req)).trim()) throw failure('E_ARGS', 'CLI stop takes an empty body');
                    res.once('finish', () => {setImmediate(() => {void close();});});
                    send(res, 200, {ok: true, result: {stopped: true}}); return;
                }
                if (req.url === '/service/wait-editor' && req.method === 'POST') {
                    let payload;
                    try { payload = JSON.parse(await readBody(req)); }
                    catch (value) { if (value instanceof SyntaxError) throw failure('E_ARGS', 'Invalid JSON'); throw value; }
                    if (!object(payload) || typeof payload.active !== 'boolean' ||
                        typeof payload.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(payload.requestId))
                        throw failure('E_ARGS', 'Expected {active: boolean, requestId: string}');
                    if (payload.active) {
                        const same = waitingForEditor?.requestId === payload.requestId;
                        waitingForEditor = {
                            requestId: payload.requestId,
                            since: same ? waitingForEditor.since : Date.now(),
                            expires: Date.now() + WAIT_EDITOR_TTL_MS
                        };
                    } else if (!waitingForEditor || waitingForEditor.requestId === payload.requestId) {
                        waitingForEditor = null;
                    }
                    send(res, 200, {ok: true, result: {waiting: activeWaiting()}}); return;
                }
                throw failure('E_ROUTE', 'Unsupported service method', 404);
            }
            if (req.url === '/desktop/connect' && req.method === 'POST') {
                if (req.headers.origin || !master(req)) throw failure('E_AUTH', 'Local desktop CLI bearer authorization required', 401);
                let payload;
                try { payload = JSON.parse(await readBody(req)); }
                catch (value) { if (value instanceof SyntaxError) throw failure('E_ARGS', 'Invalid JSON'); throw value; }
                if (!object(payload) || !desktopOrigin(payload.editorOrigin) || payload.editorOrigin === origin)
                    throw failure('E_ORIGIN', 'An exact desktop or loopback editorOrigin is required', 403);
                const {editorOrigin, ...editorPayload} = payload;
                const desktopGrant = hash(`desktop:${masterHash}`);
                const result = await exclusive(() => connectEditor(req, editorOrigin, editorPayload, desktopGrant, () => {}));
                waitingForEditor = null;
                send(res, 200, {ok: true, result}); return;
            }
            if (await website.handle(req, res, {hubOrigin: origin, readBody,
                connect: (editorOrigin, payload, grant, recheck) => exclusive(() => connectEditor(req, editorOrigin, payload, grant, recheck))})) return;
            if (req.method === 'OPTIONS' && ['/editor/connect', '/device/revoke'].includes(req.url)) {
                const editorOrigin = requireEditorOrigin(req);
                const headers = (req.headers['access-control-request-headers'] ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
                if (req.headers['access-control-request-method'] !== 'POST' || headers.some(value => value !== 'content-type'))
                    throw failure('E_CORS', 'Only credentialed POST with Content-Type is allowed', 403);
                cors(res, editorOrigin);
                res.setHeader('Access-Control-Allow-Methods', 'POST');
                res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
                res.writeHead(204); res.end(); return;
            }
            if (req.method === 'GET' && req.url === '/info') {
                // Read-only diagnostics for CLIs started with a different GANDI_CLI_HOME; never includes credentials.
                if (req.headers.origin) throw failure('E_ORIGIN', 'Hub info is for local CLIs, not browser pages', 403);
                send(res, 200, {ok: true, result: {version: cliVersion, contract: contractFingerprint, stateDir,
                    waitingForEditor: activeWaiting()}}); return;
            }
            if (req.method === 'GET' && req.url === '/editors') {
                if (req.headers.origin || !master(req)) throw failure('E_AUTH', 'CLI bearer authorization required', 401);
                send(res, 200, {ok: true, result: {editors: listEditors()}}); return;
            }
            if (req.method === 'GET' && req.url === '/authorize') {
                // no-referrer makes native form POST Origin null; preserve same-origin proof without external referrers.
                res.setHeader('Referrer-Policy', 'same-origin');
                if (req.headers.origin && req.headers.origin !== origin) throw failure('E_ORIGIN', 'Open the authorization page directly', 403);
                const nonce = issueNonce();
                res.setHeader('Set-Cookie', [cookie(NONCE_COOKIE, nonce, 120, '/authorize'),
                    cookie(NONCE_COOKIE, nonce, 120, '/device/revoke')]);
                res.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
                res.setHeader('X-Frame-Options', 'DENY');
                res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
                res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Gandi device authorization</title><h1>Authorize this browser device</h1><p>Once authorized, local editor tabs can reconnect without future pairing or operation prompts.</p><p>This grants broad future access to read and edit projects, run code, install extensions, and use network access. Third-party extension code may execute and transmit project data over the network. Authorize only on a device you trust.</p><p>Scope: local HTTP/HTTPS editor origins on 127.0.0.1, localhost, and ::1. This host-only browser cookie is for 127.0.0.1: use http://127.0.0.1 for both the hub and all editor ports so SameSite=Strict works across ports; localhost and ::1 are different cookie sites.</p><form method="post" action="/authorize"><input type="hidden" name="nonce" value="${nonce}"><button name="action" value="authorize">Authorize this device</button></form>${authorized(req) ? `<p>This device is authorized.</p><form method="post" action="/device/revoke"><input type="hidden" name="nonce" value="${nonce}"><button name="action" value="revoke">Revoke all devices and disconnect editors</button></form>` : ''}</html>`);
                return;
            }
            if (req.method === 'POST' && req.url === '/authorize') {
                if (req.headers.origin !== origin) throw failure('E_CSRF', 'Authorization must be submitted from the hub page', 403);
                const payload = await formBody(req);
                if (payload.action !== 'authorize') throw failure('E_ARGS', 'Expected action=authorize');
                await exclusive(async () => {
                    consumeNonce(req, payload.nonce);
                    const token = randomToken();
                    await saveGrants([...grants, hash(token)].slice(-MAX_GRANTS));
                    // Eviction is revocation too: no old live editor may retain an absent device grant.
                    const evicted = [...records.entries()].filter(([, record]) => !record.websiteGrant && !grants.includes(record.grantHash));
                    await Promise.all(evicted.map(([, record]) => retire(record)));
                    for (const [key] of evicted) records.delete(key);
                    res.setHeader('Set-Cookie', [cookie(DEVICE_COOKIE, token, 31536000), cookie(NONCE_COOKIE, '', 0, '/authorize')]);
                });
                res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8',
                    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"});
                res.end('<!doctype html><html lang="en"><meta charset="utf-8"><title>Device authorized</title><h1>Device authorized</h1><p>Return to your local editor. Future local editor tabs connect automatically. Revoke access from this hub or gandi revoke.</p></html>');
                return;
            }
            if (req.method === 'GET' && req.url === '/device/status') {
                cors(res, requireEditorOrigin(req));
                const accepted = authorized(req);
                send(res, 200, {ok: true, result: {authorized: accepted, capabilities: accepted ? [...CAPABILITIES] : []}}); return;
            }
            if (req.method === 'POST' && req.url === '/editor/connect') {
                const editorOrigin = requireEditorOrigin(req);
                cors(res, editorOrigin);
                requireDevice(req);
                if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
                    throw failure('E_ARGS', 'Expected application/json');
                let payload;
                try { payload = JSON.parse(await readBody(req)); }
                catch (value) { if (value instanceof SyntaxError) throw failure('E_ARGS', 'Invalid JSON'); throw value; }
                const result = await exclusive(() => connectEditor(req, editorOrigin, payload));
                send(res, 200, {ok: true, result}); return;
            }
            if (req.method === 'POST' && req.url === '/device/revoke') {
                if (req.headers.origin === undefined && master(req)) {
                    if ((await readBody(req)).trim()) throw failure('E_ARGS', 'CLI revoke takes an empty body');
                    await exclusive(revoke);
                } else if (req.headers.origin !== origin &&
                    req.headers['content-type']?.split(';')[0].trim().toLowerCase() === 'application/json') {
                    cors(res, requireEditorOrigin(req)); requireDevice(req);
                    let payload;
                    try {payload = JSON.parse(await readBody(req));} catch {throw failure('E_ARGS', 'Expected empty JSON object');}
                    if (!payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).length)
                        throw failure('E_ARGS', 'Expected empty JSON object');
                    await exclusive(async () => {requireDevice(req); await revoke();});
                } else {
                    if (req.headers.origin !== origin) throw failure('E_CSRF', 'Revoke from the hub authorization page', 403);
                    requireDevice(req);
                    const payload = await formBody(req);
                    if (payload.action !== 'revoke') throw failure('E_ARGS', 'Expected action=revoke');
                    await exclusive(async () => {
                        requireDevice(req);
                        consumeNonce(req, payload.nonce);
                        await revoke();
                    });
                }
                res.setHeader('Set-Cookie', cookie(DEVICE_COOKIE, '', 0));
                send(res, 200, {ok: true, result: {revoked: true}}); return;
            }
            throw failure('E_ROUTE', 'Unknown hub route', 404);
        } catch (value) {
            const code = value.code ?? 'E_INTERNAL';
            send(res, value.status ?? 500, {ok: false, error: {code,
                message: value.status ? value.message : 'Device hub operation failed',
                ...(code === 'E_DEVICE_AUTH_REQUIRED' ? {authorizationURL: `${origin}/authorize`} : {})}});
        } finally { if (!req.complete) req.resume(); }
    };
    const http = createServer((req, res) => { handler(req, res).catch(() => { if (!res.writableEnded) res.destroy(); }); });
    http.requestTimeout = 15000;
    http.headersTimeout = 10000;
    http.maxHeadersCount = 64;
    const close = () => {
        if (closing) return closing;
        closed = true;
        const closingWebsite = website.close();
        nonces.clear();
        closing = (async () => {
            await new Promise(resolve => { http.close(resolve); http.closeAllConnections(); });
            await mutations;
            await closingWebsite;
            await Promise.all([...records.values()].map(retire));
            records.clear();
        })();
        return closing;
    };
    const ready = new Promise((resolve, reject) => {
        http.once('error', reject);
        http.once('listening', resolve);
    }).then(async () => {
        origin = `http://127.0.0.1:${http.address().port}`;
        await website.ready;
        let saved;
        try {
            if ((await fs.stat(grantPath)).size > 65536) throw failure('E_STATE', 'Grant file exceeds its bounded size');
            saved = JSON.parse(await fs.readFile(grantPath, 'utf8'));
        } catch (value) { if (value.code !== 'ENOENT' && !(value instanceof SyntaxError)) throw value; }
        if (saved?.masterHash === masterHash && Array.isArray(saved.grants) && saved.grants.length <= MAX_GRANTS &&
            saved.grants.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)))
            grants = [...new Set(saved.grants)];
        else await saveGrants([]);
    }).catch(async value => { await close(); throw value; });
    ready.catch(() => {});
    http.listen(port, '127.0.0.1');
    return {http, ready, close, listEditors, get endpoint() { return origin; },
        get authorizationURL() { return origin ? `${origin}/authorize` : undefined; }};
};
