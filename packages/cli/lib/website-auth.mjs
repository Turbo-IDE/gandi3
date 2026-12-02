import {randomBytes, createHash, timingSafeEqual} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {isTrustedSite} from './trusted-sites.mjs';

const MAX_GRANTS = 16;
const MAX_PENDING = 32;
const TTL = 120000;
const CAPABILITIES = ['project', 'extensions', 'network'];
const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('hex');
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fail = (code, message, status = 400) => Object.assign(new Error(message), {code, status});
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const escape = value => value.replace(/[&<>"']/g, character => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[character]));
const cookieName = 'gandi_website_authorizing';
const readCookie = req => {
    const values = (req.headers.cookie ?? '').split(';').map(value => value.trim()).filter(value => value.startsWith(cookieName + '='));
    return values.length === 1 ? values[0].slice(cookieName.length + 1) : '';
};
export const trustedWebsiteOrigin = candidate => {
    if (typeof candidate !== 'string') return false;
    try {
        const url = new URL(candidate);
        return candidate === url.origin && !url.username && !url.password &&
            (isTrustedSite(candidate) || ['http:', 'https:'].includes(url.protocol) &&
                ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
    } catch { return false; }
};

/** Browser-owned origin credential, never the CLI master. Authorization remains a first-party local form. */
export const createWebsiteAuthorization = ({stateDir, masterHash, onRevoked}) => {
    const filename = path.join(stateDir, 'website-grants.json');
    const pending = new Map();
    let grants = [];
    let queue = Promise.resolve();
    let closed = false;
    const exclusive = work => {
        const result = queue.then(() => {if (closed) throw fail('E_CLOSED', 'CLI is stopping', 503); return work();});
        queue = result.catch(() => {});
        return result;
    };
    const persist = async next => {
        await fs.mkdir(stateDir, {recursive: true, mode: 0o700});
        const temporary = `${filename}.${process.pid}.${random().slice(0, 16)}.tmp`;
        try {
            await fs.writeFile(temporary, JSON.stringify({masterHash, grants: next}), {mode: 0o600, flag: 'wx'});
            await fs.rename(temporary, filename);
            grants = next;
        } finally {await fs.unlink(temporary).catch(error => {if (error.code !== 'ENOENT') throw error;});}
    };
    let readyPromise;
    const load = () => readyPromise ??= (async () => {
        let saved;
        try {
            if ((await fs.stat(filename)).size > 16384) throw fail('E_STATE', 'Website grant state exceeds limit');
            saved = JSON.parse(await fs.readFile(filename, 'utf8'));
        } catch (error) {if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;}
        if (saved?.masterHash === masterHash && Array.isArray(saved.grants) && saved.grants.length <= MAX_GRANTS &&
            saved.grants.every(value => object(value) && Object.keys(value).length === 2 &&
                trustedWebsiteOrigin(value.origin) && typeof value.hash === 'string' && /^[a-f0-9]{64}$/.test(value.hash))) grants = saved.grants;
        else await persist([]);
    })();
    const credential = (req, origin) => {
        const token = req.headers['x-gandi-website-token'];
        if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
        const value = hash(token);
        return grants.find(grant => grant.origin === origin && equal(grant.hash, value))?.hash ?? null;
    };
    const requireGrant = (req, origin) => {
        const value = credential(req, origin);
        if (!value) throw fail('E_DEVICE_AUTH_REQUIRED', 'Connect CLI and authorize this website once', 401);
        return value;
    };
    const sweep = () => {for (const [id, value] of pending) if (value.expires <= Date.now()) pending.delete(id);};
    const cors = (res, origin) => {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
    };
    const json = (res, value) => {res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'}); res.end(JSON.stringify({ok: true, result: value}));};
    const browserOrigin = req => {
        if (!trustedWebsiteOrigin(req.headers.origin)) throw fail('E_ORIGIN', 'An exact trusted editor Origin is required', 403);
        return req.headers.origin;
    };
    const payload = async (req, readBody) => {
        if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw fail('E_ARGS', 'Expected application/json');
        let value;
        try {value = JSON.parse(await readBody(req));} catch {throw fail('E_ARGS', 'Invalid JSON request');}
        if (!object(value)) throw fail('E_ARGS', 'Expected JSON object');
        return value;
    };
    const verifiedRequest = (origin, value) => {
        if (Object.keys(value).length !== 2 || typeof value.requestId !== 'string' || typeof value.verifier !== 'string' ||
            !/^[a-f0-9]{64}$/.test(value.requestId) || !/^[a-f0-9]{64}$/.test(value.verifier))
            throw fail('E_ARGS', 'Expected requestId and verifier');
        sweep();
        const record = pending.get(value.requestId);
        if (!record || record.origin !== origin || !equal(record.challenge, hash(value.verifier)))
            throw fail('E_AUTHORIZATION_EXPIRED', 'CLI authorization expired; connect again', 401);
        return record;
    };
    const routes = new Set(['/website/authorization/begin', '/website/authorization/claim', '/website/authorization/cancel',
        '/website/connect', '/website/status', '/website/revoke']);
    const handle = async (req, res, {hubOrigin, readBody, connect}) => {
        const url = new URL(req.url, hubOrigin);
        if (!routes.has(url.pathname) && url.pathname !== '/website/authorize') return false;
        await load();
        if (url.pathname === '/website/authorize') {
            if (url.searchParams.size !== 1 || url.searchParams.getAll('request').length !== 1 ||
                !/^[a-f0-9]{64}$/.test(url.searchParams.get('request'))) throw fail('E_ARGS', 'Invalid authorization request');
            const id = url.searchParams.get('request');
            sweep();
            const record = pending.get(id);
            if (!record) throw fail('E_AUTHORIZATION_EXPIRED', 'CLI authorization expired; connect again', 410);
            res.setHeader('Referrer-Policy', 'same-origin');
            res.setHeader('Content-Security-Policy', "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
            res.setHeader('X-Frame-Options', 'DENY');
            if (req.method === 'GET') {
                if (req.headers.origin && req.headers.origin !== hubOrigin) throw fail('E_ORIGIN', 'Open the local authorization page directly', 403);
                record.nonce = random();
                res.setHeader('Set-Cookie', `${cookieName}=${record.nonce}; Path=/website/authorize; HttpOnly; SameSite=Strict; Max-Age=120`);
                res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
                res.end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Connect Gandi CLI</title><h1>Connect CLI</h1><p>Website: <strong>${escape(record.origin)}</strong></p><p>Authorize this website on this computer to read/edit projects, run code, install third-party extensions and use script networking. Extension code may transmit project data. Only authorize a website and computer you trust.</p><p>This persists across editor reloads and CLI restarts. Revoke from the editor or gandi revoke. No access to arbitrary computer files is granted.</p>${record.token ? '<p>Authorized. Return to the editor and keep this tab open until CLI is connected.</p>' : `<form method="post"><input type="hidden" name="nonce" value="${record.nonce}"><button name="action" value="authorize">Authorize CLI connection</button></form>`}</html>`);
                return true;
            }
            if (req.method !== 'POST' || req.headers.origin !== hubOrigin ||
                req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/x-www-form-urlencoded')
                throw fail('E_CSRF', 'Authorize from this local page', 403);
            const form = new URLSearchParams(await readBody(req));
            if (form.size !== 2 || form.getAll('action').length !== 1 || form.get('action') !== 'authorize' || form.getAll('nonce').length !== 1)
                throw fail('E_ARGS', 'Expected authorization form');
            await exclusive(async () => {
                if (pending.get(id) !== record || record.expires <= Date.now() || record.token || !record.nonce ||
                    !equal(record.nonce, form.get('nonce')) || !equal(record.nonce, readCookie(req)))
                    throw fail('E_CSRF', 'Authorization requires this page’s unexpired single-use form', 403);
                record.nonce = null;
                // Consent is bounded in memory until the verifier proves ownership at claim.
                // Abandoned forms must not consume grant slots or evict a usable authorization.
                record.token = random();
            });
            res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
            res.end('<!doctype html><html lang="en"><meta charset="utf-8"><title>CLI authorized</title><h1>CLI authorized</h1><p>Return to the editor. Keep this tab open until CLI is connected, then close it.</p></html>');
            return true;
        }
        if (url.search) throw fail('E_ARGS', 'Query parameters are not supported');
        const origin = browserOrigin(req);
        cors(res, origin);
        if (req.method === 'OPTIONS') {
            const headers = (req.headers['access-control-request-headers'] ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
            const method = url.pathname === '/website/status' ? 'GET' : 'POST';
            if (req.headers['access-control-request-method'] !== method || headers.some(value => !['content-type', 'x-gandi-website-token'].includes(value)))
                throw fail('E_CORS', 'Unsupported CLI preflight', 403);
            res.setHeader('Access-Control-Allow-Methods', method);
            res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Gandi-Website-Token');
            res.writeHead(204);res.end();return true;
        }
        if (req.method === 'GET' && url.pathname === '/website/status') {
            const accepted = !!credential(req, origin);
            json(res, {authorized: accepted, capabilities: accepted ? CAPABILITIES : []}); return true;
        }
        if (req.method !== 'POST') throw fail('E_ROUTE', 'Unsupported CLI route method', 404);
        const value = await payload(req, readBody);
        if (url.pathname === '/website/authorization/begin') {
            if (Object.keys(value).length !== 1 || typeof value.challenge !== 'string' || !/^[a-f0-9]{64}$/.test(value.challenge)) throw fail('E_ARGS', 'Expected SHA256 challenge');
            sweep();
            if (pending.size >= MAX_PENDING) throw fail('E_BUSY', 'Too many pending CLI authorization requests', 429);
            const id = random();pending.set(id, {origin, challenge: value.challenge, expires: Date.now() + TTL});
            json(res, {requestId: id, authorizationURL: `${hubOrigin}/website/authorize?request=${id}`});return true;
        }
        if (url.pathname === '/website/authorization/claim' || url.pathname === '/website/authorization/cancel') {
            const result = await exclusive(async () => {
                const record = verifiedRequest(origin, value);
                if (url.pathname.endsWith('/cancel')) {
                    pending.delete(value.requestId);
                    if (record.claimed && record.token) {
                        const cancelledGrant = hash(record.token);
                        await persist(grants.filter(grant => grant.hash !== cancelledGrant));
                        await onRevoked([cancelledGrant]);
                    }
                    record.token = null;
                    return {cancelled: true};
                }
                if (record.claimed) throw fail('E_AUTHORIZATION_EXPIRED', 'CLI authorization was already redeemed', 401);
                if (!record.token) return {pending: true};
                const token = record.token;
                const next = [...grants, {origin, hash: hash(token)}].slice(-MAX_GRANTS);
                const removed = grants.filter(grant => !next.includes(grant)).map(grant => grant.hash);
                const previous = grants;
                await persist(next);
                if (closed || pending.get(value.requestId) !== record || req.aborted || res.destroyed) {
                    await persist(previous);
                    throw fail('E_AUTHORIZATION_EXPIRED', 'CLI authorization cancelled before delivery', 410);
                }
                if (removed.length) await onRevoked(removed);
                if (closed || pending.get(value.requestId) !== record || req.aborted || res.destroyed) {
                    // Retired bridges reconnect normally; restore their grants, not their old live sessions.
                    await persist(previous);
                    throw fail('E_AUTHORIZATION_EXPIRED', 'CLI authorization cancelled before delivery', 410);
                }
                record.claimed = true;
                return {token, capabilities: CAPABILITIES};
            });
            json(res, result);return true;
        }
        if (url.pathname === '/website/connect') {
            const grant = requireGrant(req, origin);
            json(res, await connect(origin, value, grant, () => requireGrant(req, origin)));return true;
        }
        if (url.pathname === '/website/revoke') {
            if (Object.keys(value).length) throw fail('E_ARGS', 'Expected empty object');
            await exclusive(async () => {
                const grant = requireGrant(req, origin);
                await persist(grants.filter(value => value.hash !== grant));
                await onRevoked([grant]);
            });
            json(res, {revoked: true});return true;
        }
        throw fail('E_ROUTE', 'Unknown CLI route', 404);
    };
    return {get ready() {return load();}, handle, revokeAll: () => exclusive(async () => {
        await load();
        const revoked = grants.map(value => value.hash);await persist([]);pending.clear();await onRevoked(revoked);
    }), close: async () => {closed = true;pending.clear();await readyPromise?.catch(() => {});await queue;}};
};
