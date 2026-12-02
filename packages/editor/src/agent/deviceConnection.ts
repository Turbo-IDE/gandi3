/** Local device hub: legacy same-site cookies, or origin-local website credentials. */
export const DEVICE_HUB_URL = 'http://127.0.0.1:17396';
export const WEBSITE_TOKEN_KEY = 'gandi3.device.websiteToken';
const EDITOR_ID_KEY = 'gandi3.device.editorId';
const REQUEST_TIMEOUT_MS = 8000;
const AUTHORIZATION_TIMEOUT_MS = 120000;
const MAX_JSON_BYTES = 64 * 1024;
const CAPABILITIES = ['project', 'extensions', 'network'] as const;
/**
 * 允许连本机 CLI 的线上网站（本机地址另外放行）。内置的只有项目自己的站点；别的部署在构建时用
 * VITE_GANDI_CLI_TRUSTED_SITES（逗号分隔的 https 源）加上，CLI 那边用 GANDI_CLI_TRUSTED_SITES 加同样的源
 * （packages/cli/lib/trusted-sites.mjs）。名单只是第一道：每个网站第一次连接时，CLI 还会开本机授权页让人确认。
 *
 * 这个文件不 import 别的模块（测试直接转译它单独加载），所以名单在这里自己读。
 */
const configuredSites = (): string[] => {
    let raw = '';
    try { raw = import.meta.env?.VITE_GANDI_CLI_TRUSTED_SITES ?? ''; } catch { raw = ''; }
    return raw.split(',').map(s => s.trim()).filter(value => {
        try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value; }
        catch { return false; }
    });
};
export const TRUSTED_SITES: readonly string[] = [...new Set(['https://gandi.kuke.ink', ...configuredSites()])];

export type DeviceCapability = typeof CAPABILITIES[number];
export interface DeviceConnection {
    editorId: string;
    wsEndpoint: string;
    pairingToken: string;
    grant: {persistent: true; capabilities: DeviceCapability[]};
    /** Same validated capabilities, for the operation-trust integration. */
    capabilities: DeviceCapability[];
}
export type DeviceAuthorizationStatus = {authorized: boolean; capabilities: DeviceCapability[]};
export type DeviceConnectionErrorCode =
    'E_DEVICE_AUTH_REQUIRED' | 'E_NO_DEVICE_HUB' | 'E_DEVICE_RESPONSE' | 'E_ABORT' |
    'E_DEVICE_POPUP_BLOCKED' | 'E_DEVICE_AUTH_TIMEOUT' | 'E_DEVICE_PERMISSION';

export class DeviceConnectionError extends Error {
    constructor(public readonly code: DeviceConnectionErrorCode, message: string) {
        super(message);
        this.name = 'DeviceConnectionError';
    }
}

/** Open a fresh about:blank window synchronously; never pass a reused/named user window. */
export interface DeviceAuthorizationPopup {
    opener: unknown;
    location: {replace(url: string): void; href?: string};
    closed?: boolean;
    close(): void;
}
export interface DeviceClientOptions {
    fetch?: typeof fetch;
    crypto?: Pick<Crypto, 'getRandomValues'> & Partial<Pick<Crypto, 'subtle'>>;
    sessionStorage?: Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'getItem'>> | null;
    localStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
    getTitle?: () => string;
    getOrigin?: () => string;
    /** Opt into the token protocol even on a same-site local editor. */
    websiteAuthorization?: boolean;
    openPopup?: () => DeviceAuthorizationPopup | null;
}
export interface DeviceClient {
    connectDeviceBridge(signal?: AbortSignal): Promise<DeviceConnection>;
    getDeviceAuthorizationURL(): string;
    usesWebsiteAuthorization(): boolean;
    hasWebsiteAuthorization(): boolean;
    /** Invoke directly in the click handler, before any await, to retain user activation. */
    authorizeWebsite(signal?: AbortSignal, popup?: DeviceAuthorizationPopup | null): Promise<void>;
    revokeDeviceAuthorization(): Promise<void>;
    deviceAuthorizationStatus(signal?: AbortSignal): Promise<DeviceAuthorizationStatus>;
}

const malformed = (): DeviceConnectionError =>
    new DeviceConnectionError('E_DEVICE_RESPONSE', 'The local device hub returned an invalid response.');
const unavailable = (): DeviceConnectionError =>
    new DeviceConnectionError('E_NO_DEVICE_HUB', 'The local device hub is unavailable.');
const cancelled = (): DeviceConnectionError =>
    new DeviceConnectionError('E_ABORT', 'The device hub request was cancelled.');
const authorizationRequired = (): DeviceConnectionError =>
    new DeviceConnectionError('E_DEVICE_AUTH_REQUIRED', 'Connect the CLI to authorize this website first.');
const objectWithKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const actual = Object.keys(value);
    return actual.length === keys.length && actual.every(key => keys.includes(key));
};
const hex64 = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const knownCapabilities = (value: unknown): value is DeviceCapability[] =>
    Array.isArray(value) && value.length === CAPABILITIES.length &&
    CAPABILITIES.every(capability => value.includes(capability));

/** The backend always wraps JSON success; accepting bare result objects hides protocol mismatches. */
const unwrapResult = (value: unknown): unknown => {
    if (objectWithKeys(value, ['ok', 'result']) && value.ok === true) return value.result;
    if (objectWithKeys(value, ['ok', 'error']) && value.ok === false &&
        objectWithKeys(value.error, ['code', 'message']) &&
        typeof value.error.code === 'string' && typeof value.error.message === 'string') {
        if (value.error.code === 'E_DEVICE_AUTH_REQUIRED') throw authorizationRequired();
    }
    // Never surface arbitrary hub error messages, codes or credentials.
    throw malformed();
};

const validateConnection = (value: unknown, editorId: string): DeviceConnection => {
    if (!objectWithKeys(value, ['editorId', 'wsEndpoint', 'pairingToken', 'grant']) ||
        value.editorId !== editorId || !/^[0-9a-f]{32}$/.test(editorId) ||
        typeof value.pairingToken !== 'string' || !/^[0-9a-f]{48}$/.test(value.pairingToken) ||
        typeof value.wsEndpoint !== 'string') throw malformed();
    // Validate the raw spelling, not a normalized URL (which can hide paths/credentials).
    const endpoint = /^ws:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/.exec(value.wsEndpoint);
    if (!endpoint || Number(endpoint[1]) > 65535) throw malformed();
    const normalized = new URL(value.wsEndpoint);
    if (normalized.pathname !== '/' || normalized.search || normalized.hash ||
        normalized.username || normalized.password) throw malformed();
    const grant = value.grant;
    if (!objectWithKeys(grant, ['persistent', 'capabilities']) || grant.persistent !== true ||
        !knownCapabilities(grant.capabilities)) throw malformed();
    const capabilities: DeviceCapability[] = [...CAPABILITIES];
    // Copy only known fields. Never retain the raw hub object or additional credentials.
    return {editorId, wsEndpoint: normalized.href, pairingToken: value.pairingToken,
        grant: {persistent: true, capabilities: [...capabilities]}, capabilities};
};

const discardBody = (response: Response): void => {
    try { void response.body?.cancel().catch(() => {}); } catch { /* Best-effort cleanup only. */ }
};

/** Count bytes as they arrive: response.text()/json() would allocate an unbounded body. */
const readJSON = async (response: Response, signal: AbortSignal): Promise<unknown> => {
    const length = response.headers.get('content-length');
    if (length !== null && (!/^[0-9]+$/.test(length) || Number(length) > MAX_JSON_BYTES)) {
        discardBody(response);
        throw malformed();
    }
    if (!response.body) throw malformed();
    const reader = response.body.getReader();
    const onAbort = (): void => { void reader.cancel().catch(() => {}); };
    signal.addEventListener('abort', onAbort, {once: true});
    let size = 0;
    const chunks: Uint8Array[] = [];
    try {
        while (true) {
            if (signal.aborted) throw cancelled();
            const {done, value} = await reader.read();
            if (signal.aborted) throw cancelled();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_JSON_BYTES) {
                void reader.cancel().catch(() => {});
                throw malformed();
            }
            chunks.push(value);
        }
        const bytes = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)); }
        catch { throw malformed(); }
    } finally {
        signal.removeEventListener('abort', onAbort);
        reader.releaseLock();
    }
};

const delay = (signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
    if (signal.aborted) { reject(cancelled()); return; }
    const abort = (): void => { clearTimeout(timer); reject(cancelled()); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 1000);
    signal.addEventListener('abort', abort, {once: true});
});

/** One instance is one page/editor. No alternate hub URL or first-grant approval API. */
export const defineDeviceClient = (options: DeviceClientOptions = {}): DeviceClient => {
    let pageEditorId: string | undefined;
    /** The id this tab had before a reload (sessionStorage survives reloads): the hub lets the CLI follow the tab. */
    let previousEditorId: string | undefined;
    let websiteToken: string | undefined;
    let tokenLoaded = false;
    let authorization: AbortController | undefined;
    const origin = (): string => {
        try { return options.getOrigin ? options.getOrigin() : window.location?.origin || DEVICE_HUB_URL; }
        catch { return DEVICE_HUB_URL; }
    };
    const usesWebsiteAuthorization = (): boolean => options.websiteAuthorization === true ||
        !/^http:\/\/127\.0\.0\.1(?::[1-9][0-9]{0,4})?$/.test(origin());
    const checkOrigin = (): void => {
        const value = origin();
        if (TRUSTED_SITES.includes(value)) return;
        if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::[1-9][0-9]{0,4})?$/.test(value))
            throw authorizationRequired();
        try { if (new URL(value).origin !== value) throw authorizationRequired(); }
        catch { throw authorizationRequired(); }
    };
    const storage = (): DeviceClientOptions['localStorage'] => {
        try { return options.localStorage === undefined ? window.localStorage : options.localStorage; }
        catch { return null; }
    };
    const forgetToken = (): void => {
        tokenLoaded = true; websiteToken = undefined;
        try { storage()?.removeItem(WEBSITE_TOKEN_KEY); } catch { /* Blocked storage. */ }
    };
    const savedToken = (): string => {
        if (!tokenLoaded) {
            tokenLoaded = true;
            try {
                const value = storage()?.getItem(WEBSITE_TOKEN_KEY);
                if (hex64(value)) websiteToken = value;
                else if (value) forgetToken();
            } catch { /* Memory-only authorization remains available. */ }
        }
        if (!websiteToken) throw authorizationRequired();
        return websiteToken;
    };
    const saveToken = (value: string): void => {
        // This is a scoped website credential, NOT the master pairing key. Origin-local
        // localStorage permits restart/reload reconnect, but same-origin XSS can read it.
        // It must never enter project data, query strings, UI error text or logs.
        websiteToken = value; tokenLoaded = true;
        try { storage()?.setItem(WEBSITE_TOKEN_KEY, value); } catch { /* Keep only in page memory. */ }
    };
    const randomHex = (size: number): string => {
        try {
            const crypto = options.crypto ?? globalThis.crypto;
            if (!crypto?.getRandomValues) throw unavailable();
            const bytes = crypto.getRandomValues(new Uint8Array(size));
            return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
        } catch { throw unavailable(); }
    };
    const editorIdentity = (): string => {
        if (pageEditorId) return pageEditorId;
        pageEditorId = randomHex(16);
        // Never reuse a stored ID: duplicated tabs inherit sessionStorage. A reload gets a new editor identity
        // too, and names the old one as `previous`; the hub only links them when the old page is gone.
        try {
            const storage = options.sessionStorage === undefined ? window.sessionStorage : options.sessionStorage;
            const stored = storage?.getItem?.(EDITOR_ID_KEY);
            if (typeof stored === 'string' && /^[0-9a-f]{32}$/.test(stored) && stored !== pageEditorId) previousEditorId = stored;
            storage?.setItem(EDITOR_ID_KEY, pageEditorId);
        } catch { /* Storage may be blocked; the page-local identity remains usable. */ }
        return pageEditorId;
    };

    const request = async (path: string, method: 'GET' | 'POST', body?: object,
        signal?: AbortSignal, website = usesWebsiteAuthorization(), authenticated = true): Promise<unknown> => {
        if (signal?.aborted) throw cancelled();
        checkOrigin();
        // Crucially, absent website credentials fail BEFORE fetch (and before a LAN permission prompt).
        const token = website && authenticated ? savedToken() : undefined;
        const controller = new AbortController();
        let timedOut = false;
        let timeout: ReturnType<typeof setTimeout> | undefined;
        let stopAbort: (() => void) | undefined;
        const relayAbort = (): void => controller.abort();
        signal?.addEventListener('abort', relayAbort, {once: true});
        const abortResult = new Promise<never>((_resolve, reject) => {
            stopAbort = (): void => reject(timedOut ? unavailable() : cancelled());
            controller.signal.addEventListener('abort', stopAbort, {once: true});
        });
        timeout = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
        if (signal?.aborted) controller.abort();
        const operation = async (): Promise<unknown> => {
            if (controller.signal.aborted) throw cancelled();
            const browserFetch = options.fetch ?? (typeof window !== 'undefined' ? window.fetch.bind(window) : undefined);
            if (!browserFetch) throw unavailable();
            const response = await browserFetch(DEVICE_HUB_URL + path, {
                method, mode: 'cors', credentials: website ? 'omit' : 'include', redirect: 'error', cache: 'no-store',
                headers: {Accept: 'application/json', ...(method === 'POST' ? {'Content-Type': 'application/json'} : {}),
                    ...(token ? {'X-Gandi-Website-Token': token} : {})},
                ...(body === undefined ? {} : {body: JSON.stringify(body)}), signal: controller.signal
            });
            if (controller.signal.aborted) { discardBody(response); throw cancelled(); }
            if (response.status === 401) {
                discardBody(response);
                if (website && authenticated) forgetToken();
                throw authorizationRequired();
            }
            if (!response.ok) { discardBody(response); throw malformed(); }
            const result = unwrapResult(await readJSON(response, controller.signal));
            if (controller.signal.aborted) throw cancelled();
            return result;
        };
        try { return await Promise.race([operation(), abortResult]); }
        catch (error) {
            // Do not propagate server bodies, URLs, fetch errors, abort reasons, or credentials.
            if (signal?.aborted) throw cancelled();
            if (timedOut) throw unavailable();
            if (error instanceof DeviceConnectionError) {
                if (website && authenticated && error.code === 'E_DEVICE_AUTH_REQUIRED') forgetToken();
                throw error;
            }
            if (error && typeof error === 'object' && 'name' in error && error.name === 'NotAllowedError')
                throw new DeviceConnectionError('E_DEVICE_PERMISSION', 'Browser permission to connect to the CLI was denied.');
            throw unavailable();
        } finally {
            clearTimeout(timeout);
            signal?.removeEventListener('abort', relayAbort);
            if (stopAbort) controller.signal.removeEventListener('abort', stopAbort);
        }
    };

    const authorizeWebsite = async (signal?: AbortSignal, suppliedPopup?: DeviceAuthorizationPopup | null): Promise<void> => {
        authorization?.abort();
        if (signal?.aborted) throw cancelled();
        checkOrigin();
        // All work before this first await runs in the user click. Using noopener in open()
        // returns null in browsers; detach opener on the owned blank window instead.
        let popup: DeviceAuthorizationPopup | null;
        try {
            popup = suppliedPopup === undefined ? (options.openPopup ? options.openPopup() :
                window.open('about:blank', '_blank')) : suppliedPopup;
            if (popup) popup.opener = null;
        } catch { popup = null; }
        if (!popup) throw new DeviceConnectionError('E_DEVICE_POPUP_BLOCKED', 'Allow the CLI authorization popup and try again.');
        const controller = new AbortController(); authorization = controller;
        let expired = false, requestId: string | undefined, verifier: string | undefined, authorizationURL: string | undefined;
        let completed = false;
        const relayAbort = (): void => controller.abort();
        signal?.addEventListener('abort', relayAbort, {once: true});
        if (signal?.aborted) controller.abort();
        const check = (): void => {
            if (controller.signal.aborted || authorization !== controller) throw cancelled();
        };
        const deadline = setTimeout(() => { expired = true; controller.abort(); }, AUTHORIZATION_TIMEOUT_MS);
        let abortListener: () => void = () => {};
        const aborted = new Promise<never>((_resolve, reject) => {
            abortListener = (): void => reject(cancelled());
            controller.signal.addEventListener('abort', abortListener, {once: true});
        });
        const operation = async (): Promise<void> => {
            check();
            verifier = randomHex(32);
            const crypto = options.crypto ?? globalThis.crypto;
            if (!crypto?.subtle) throw unavailable();
            const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
            check();
            const challenge = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
            const begin = await request('/website/authorization/begin', 'POST', {challenge}, controller.signal, true, false);
            check();
            if (!objectWithKeys(begin, ['requestId', 'authorizationURL']) || !hex64(begin.requestId) ||
                typeof begin.authorizationURL !== 'string') throw malformed();
            requestId = begin.requestId;
            const expected = DEVICE_HUB_URL + '/website/authorize?request=' + requestId;
            // Exact raw equality rejects credentials, fragments, alternate ports/hosts,
            // path normalization, encoded parameters and any extra query parameters.
            if (begin.authorizationURL !== expected) throw malformed();
            authorizationURL = expected;
            if (popup.closed) throw cancelled();
            popup.location.replace(expected);
            while (true) {
                check();
                if (popup.closed) throw cancelled();
                const claim = await request('/website/authorization/claim', 'POST', {requestId, verifier},
                    controller.signal, true, false);
                check();
                if (objectWithKeys(claim, ['pending']) && claim.pending === true) {
                    await delay(controller.signal); continue;
                }
                if (!objectWithKeys(claim, ['token', 'capabilities']) || !hex64(claim.token) ||
                    !knownCapabilities(claim.capabilities)) throw malformed();
                check();
                saveToken(claim.token);
                // Even an injected storage implementation can synchronously cancel the click.
                if (controller.signal.aborted || authorization !== controller) { forgetToken(); throw cancelled(); }
                completed = true;
                return;
            }
        };
        try { await Promise.race([operation(), aborted]); }
        catch (error) {
            controller.abort();
            if (expired) throw new DeviceConnectionError('E_DEVICE_AUTH_TIMEOUT', 'CLI authorization timed out. Try connecting again.');
            if (signal?.aborted || authorization !== controller) throw cancelled();
            if (error instanceof DeviceConnectionError) throw error;
            throw unavailable();
        } finally {
            clearTimeout(deadline);
            signal?.removeEventListener('abort', relayAbort);
            controller.signal.removeEventListener('abort', abortListener);
            if (authorization === controller) authorization = undefined;
            if (!completed) {
                if (requestId && verifier) void request('/website/authorization/cancel', 'POST', {requestId, verifier},
                    undefined, true, false).catch(() => {});
                // Only close an owned window still on blank/the exact authorization page.
                // Cross-origin or manually navigated windows are left alone; success is never closed.
                try {
                    const href = popup.location.href;
                    if (href === 'about:blank' || (authorizationURL && href === authorizationURL)) popup.close();
                } catch { /* The user owns any subsequent cross-origin navigation. */ }
            }
        }
    };

    return {
        usesWebsiteAuthorization,
        hasWebsiteAuthorization() { try { checkOrigin(); savedToken(); return true; } catch { return false; } },
        authorizeWebsite,
        getDeviceAuthorizationURL() {
            if (usesWebsiteAuthorization()) throw authorizationRequired();
            return DEVICE_HUB_URL + '/authorize';
        },
        async connectDeviceBridge(signal) {
            if (signal?.aborted) throw cancelled();
            const website = usesWebsiteAuthorization();
            checkOrigin();
            if (website) savedToken();
            const editorId = editorIdentity();
            let title = 'Gandi 3';
            try { title = (options.getTitle ? options.getTitle() : document.title) || title; } catch { /* No document. */ }
            title = title.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
            const route = website ? '/website/connect' : '/editor/connect';
            let result: unknown;
            try {
                result = await request(route, 'POST', {editorId, title, ...(previousEditorId ? {previous: previousEditorId} : {})}, signal, website);
            } catch (error) {
                // A hub from an older CLI rejects the unknown `previous` field: connect without it (no reload following)
                if (!previousEditorId || !(error instanceof DeviceConnectionError) || error.code !== 'E_DEVICE_RESPONSE') throw error;
                previousEditorId = undefined;
                result = await request(route, 'POST', {editorId, title}, signal, website);
            }
            if (signal?.aborted) throw cancelled();
            return validateConnection(result, editorId);
        },
        async deviceAuthorizationStatus(signal) {
            const website = usesWebsiteAuthorization();
            const status = await request(website ? '/website/status' : '/device/status', 'GET', undefined, signal, website);
            if (!objectWithKeys(status, ['authorized', 'capabilities']) || typeof status.authorized !== 'boolean' ||
                (status.authorized ? !knownCapabilities(status.capabilities) :
                    !Array.isArray(status.capabilities) || status.capabilities.length !== 0)) throw malformed();
            return {authorized: status.authorized, capabilities: status.authorized ? [...CAPABILITIES] : []};
        },
        async revokeDeviceAuthorization() {
            authorization?.abort();
            const website = usesWebsiteAuthorization();
            // Never fetch/scrape the hub's human form nonce or fall back to cookie grants.
            const result = await request(website ? '/website/revoke' : '/device/revoke', 'POST', {}, undefined, website);
            if (!objectWithKeys(result, ['revoked']) || result.revoked !== true) throw malformed();
            if (website) forgetToken();
        }
    };
};

// Lazy initialization keeps imports safe in SSR/tests and preserves one ID for this page.
let browserClient: DeviceClient | undefined;
const client = (): DeviceClient => browserClient ??= defineDeviceClient();
export const connectDeviceBridge = (signal?: AbortSignal): Promise<DeviceConnection> => client().connectDeviceBridge(signal);
export const getDeviceAuthorizationURL = (): string => client().getDeviceAuthorizationURL();
export const usesWebsiteAuthorization = (): boolean => client().usesWebsiteAuthorization();
export const hasWebsiteAuthorization = (): boolean => client().hasWebsiteAuthorization();
export const authorizeWebsite = (signal?: AbortSignal, popup?: DeviceAuthorizationPopup | null): Promise<void> =>
    client().authorizeWebsite(signal, popup);
export const revokeDeviceAuthorization = (): Promise<void> => client().revokeDeviceAuthorization();
export const deviceAuthorizationStatus = (signal?: AbortSignal): Promise<DeviceAuthorizationStatus> =>
    client().deviceAuthorizationStatus(signal);
