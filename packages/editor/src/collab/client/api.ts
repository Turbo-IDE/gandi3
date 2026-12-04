/**
 * 协作服务的 HTTP 接口。
 *
 * 服务地址优先级：地址栏 `?collab=<url>` → 用户自定义地址（localStorage）→
 * 宿主注入（`GandiEditorHost.collabUrl`）→ 构建变量 `VITE_COLLAB_URL` → 本地默认 `http://127.0.0.1:1234`。
 *
 * 账号来源：
 *  1. 同源网页版：站点账号 Cookie（`siteSignIn` / `siteSession`）；
 *  2. 桌面端 / 跨源客户端：系统浏览器 OAuth 交接（`handoffSignIn`）；
 *  3. 嵌在宿主里：宿主替编辑器换好协作会话（`adoptSession`）；
 *  4. 本地开发：测试账号（`signIn`）。
 */
import {t} from '@/i18n';
import {clientBridge} from '@/client/mode';
import {isSameOriginUrl, normalizeCollabUrl} from './invite';

export interface Profile {
    uid: string;
    name: string;
    avatar: string;
}

export interface RoomInfo {
    id: string;
    name: string;
    owner: string;
    generation: number;
    initialized: boolean;
    created_at: number;
}

export interface Group {
    id: string;
    name: string;
    perms: string[];
}

export interface Member {
    uid: string;
    name: string;
    avatar: string;
    group: string | null;
    owner: boolean;
}

export interface Invite {
    token: string;
    group: string;
    created_by: string;
    created_at: number;
}

export interface RoomDetail {
    room: RoomInfo;
    groups: Group[];
    members: Member[];
    online: string[];
    perms: string[];
    limits: {humans: number; groups: number};
    /** 能勾给权限组的项（不含所有者专属的「编辑权限组」）。 */
    allPerms: string[];
    /** 我是不是所有者：权限组只有所有者能编辑。 */
    isOwner: boolean;
}

export interface HistoryEntry {
    id: number;
    generation: number;
    reason: string;
    created_at: number;
    bytes: number;
}

export class ApiError extends Error {
    constructor (readonly status: number, message: string) {
        super(message);
    }
}

const TOKEN_KEY = 'gandi3.collab.session';
const PROFILE_KEY = 'gandi3.collab.profile';
const SESSIONS_KEY = 'gandi3.collab.sessions';
const SERVER_KEY = 'gandi3.collab.serverUrl';
const DEFAULT_LOCAL_COLLAB = 'http://127.0.0.1:1234';

interface StoredSession {
    token: string;
    profile: Profile;
}

const envCollabUrl = (): string => {
    const env = (import.meta as unknown as {env?: Record<string, string>}).env;
    return normalizeCollabUrl(env?.VITE_COLLAB_URL);
};

const envInviteBase = (): string => {
    const env = (import.meta as unknown as {env?: Record<string, string>}).env;
    return normalizeCollabUrl(env?.VITE_GANDI_COLLAB_INVITE_BASE);
};

/** 构建变量或宿主给出的默认协作服务地址（不含用户自定义覆盖）。 */
export const defaultCollabBase = (): string =>
    normalizeCollabUrl(clientBridge()?.collabUrl) || envCollabUrl() || DEFAULT_LOCAL_COLLAB;

/** 用户在界面里保存的自定义协作服务地址；未设置时返回空串。 */
export const customCollabBase = (): string => {
    try {
        return normalizeCollabUrl(window.localStorage.getItem(SERVER_KEY));
    } catch {
        return '';
    }
};

/** 当前生效的协作服务基地址（末尾无斜杠）。 */
export const collabBase = (): string => {
    const fromQuery = normalizeCollabUrl(new URLSearchParams(location.search).get('collab'));
    if (fromQuery) return fromQuery;
    return customCollabBase() || defaultCollabBase();
};

/** 公开网页邀请链接前缀（桌面端用于拼可点击的邀请链接）；未配置时返回空串。 */
export const collabInviteBase = (): string =>
    normalizeCollabUrl(clientBridge()?.collabInviteBase) || envInviteBase();

/** 当前页面与协作服务是否同源。 */
export const sameOriginWithCollab = (): boolean => isSameOriginUrl(collabBase(), location.href);

const readStoredSessions = (): Record<string, StoredSession> => {
    try {
        const raw = JSON.parse(window.localStorage.getItem(SESSIONS_KEY) || '{}');
        return raw && typeof raw === 'object' ? raw as Record<string, StoredSession> : {};
    } catch {
        return {};
    }
};

const writeStoredSessions = (map: Record<string, StoredSession>): void => {
    try {
        if (Object.keys(map).length === 0) {
            window.localStorage.removeItem(SESSIONS_KEY);
        } else {
            window.localStorage.setItem(SESSIONS_KEY, JSON.stringify(map));
        }
    } catch {
        // 隐私模式或空间满时降级为仅 sessionStorage
    }
};

const loadSessionForCurrentBase = (): StoredSession | null => {
    const hostManaged = !!clientBridge()?.collaboration;
    if (!hostManaged) {
        const saved = readStoredSessions()[collabBase()];
        if (saved?.token && saved?.profile?.uid) {
            return saved;
        }
    }
    try {
        const tVal = sessionStorage.getItem(TOKEN_KEY);
        const pVal = JSON.parse(sessionStorage.getItem(PROFILE_KEY) || 'null') as Profile | null;
        if (tVal && pVal?.uid) {
            return {token: tVal, profile: pVal};
        }
    } catch {
        // ignore
    }
    return null;
};

let initialSession = loadSessionForCurrentBase();
let token: string | null = initialSession?.token ?? null;
let profile: Profile | null = initialSession?.profile ?? null;
initialSession = null;

export const currentProfile = (): Profile | null => profile;

export const signedIn = (): boolean => !!token && !!profile;

const authListeners = new Set<() => void>();
let authVersion = 0;

export const onAuthChanged = (fn: () => void): (() => void) => {
    authListeners.add(fn);
    return () => authListeners.delete(fn);
};

/** 登录状态或服务地址的版本号：每次变化加一，给 useSyncExternalStore 用 */
export const authRevision = (): number => authVersion;

const notifyAuth = (): void => {
    authVersion++;
    authListeners.forEach(fn => fn());
};

const syncFromStorage = (): void => {
    const next = loadSessionForCurrentBase();
    const nextToken = next?.token ?? null;
    const nextUid = next?.profile?.uid ?? null;
    const nextName = next?.profile?.name ?? null;
    if (nextToken === token && nextUid === (profile?.uid ?? null) && nextName === (profile?.name ?? null)) {
        return;
    }
    token = nextToken;
    profile = next?.profile ?? null;
    if (token && profile) {
        sessionStorage.setItem(TOKEN_KEY, token);
        sessionStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    } else {
        sessionStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(PROFILE_KEY);
    }
    notifyAuth();
};

if (typeof window !== 'undefined') {
    window.addEventListener('storage', event => {
        if (event.key === SESSIONS_KEY || event.key === SERVER_KEY) {
            syncFromStorage();
        }
    });
}

/** 保存或重置自定义协作服务地址，并切换到该地址对应的已存登录态。 */
export const setCustomCollabBase = (raw: string): void => {
    const trimmed = raw.trim();
    if (!trimmed) {
        try {
            window.localStorage.removeItem(SERVER_KEY);
        } catch {
            // ignore
        }
    } else {
        const normalized = normalizeCollabUrl(trimmed);
        if (!normalized) {
            throw new Error(t('请输入有效的 http:// 或 https:// 协作服务地址。'));
        }
        try {
            window.localStorage.setItem(SERVER_KEY, normalized);
        } catch {
            throw new Error(t('无法保存协作服务地址，请检查浏览器存储权限。'));
        }
    }
    const next = loadSessionForCurrentBase();
    token = next?.token ?? null;
    profile = next?.profile ?? null;
    if (token && profile) {
        sessionStorage.setItem(TOKEN_KEY, token);
        sessionStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    } else {
        sessionStorage.removeItem(TOKEN_KEY);
        sessionStorage.removeItem(PROFILE_KEY);
    }
    notifyAuth();
};

const request = async <T>(
    method: string,
    path: string,
    body?: unknown,
    opts: {raw?: boolean; credentials?: RequestCredentials; signal?: AbortSignal} = {}
): Promise<T> => {
    const headers: Record<string, string> = {};
    if (token) {
        headers.authorization = `Bearer ${token}`;
    }
    let payload: BodyInit | undefined;
    if (opts.raw) {
        payload = body as BodyInit;
        headers['content-type'] = 'application/octet-stream';
    } else if (body !== undefined) {
        payload = JSON.stringify(body);
        headers['content-type'] = 'application/json';
    }
    const credentials = opts.credentials ?? (sameOriginWithCollab() ? 'include' : 'omit');
    const res = await fetch(collabBase() + path, {
        method,
        headers,
        body: payload,
        credentials,
        signal: opts.signal
    });
    const type = res.headers.get('content-type') || '';
    if (!res.ok) {
        let message = res.statusText;
        if (type.includes('json')) {
            message = (await res.json()).error || message;
        }
        if (res.status === 401 && path !== '/api/session' && !path.startsWith('/api/auth/handoff')) {
            signOut();
        }
        throw new ApiError(res.status, message);
    }
    if (type.includes('json')) {
        return await res.json() as T;
    }
    return new Uint8Array(await res.arrayBuffer()) as unknown as T;
};

/** 协作服务接受哪几种登录：站点账号（OAuth）、桌面/跨源浏览器交接登录（handoff）、测试账号。 */
export interface LoginOptions {
    site: boolean;
    dev: boolean;
    handoff?: boolean;
    ccw?: boolean;
}

/** 老版本的协作服务没有这个接口（404）：按只有测试账号处理；网络不可达时抛出以便界面提示。 */
export const loginOptions = async (): Promise<LoginOptions> => {
    try {
        return await request<LoginOptions>('GET', '/api/login-options');
    } catch (e) {
        if (e instanceof ApiError && e.status === 404) {
            return {site: false, dev: true, handoff: false};
        }
        throw e;
    }
};

/** 站点账号已经登录着（反馈中心、创意工坊用的同一个账号）时直接换一个协作会话；没登录返回 null。 */
export const siteSession = async (): Promise<Profile | null> => {
    try {
        return adoptSession(await request<{token: string; profile: Profile}>(
            'POST',
            '/api/feedback/auth/collab-session',
            undefined,
            {credentials: 'include'}
        ));
    } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
            return null;
        }
        throw e;
    }
};

const SITE_LOGIN_TIMEOUT_MS = 5 * 60_000;

/*
 * 同源网页版用站点账号（KukeAuth）登录：在小窗口里走一遍站点的登录，编辑器这边轮询，
 * 登录完成就换协作会话、关掉小窗口。整页跳过去会丢掉编辑器里没保存的作品，所以不跳。
 */
export const siteSignIn = (): Promise<Profile> => {
    const popup = window.open(`${collabBase()}/api/feedback/auth/login?return=collab`, 'gandi-login',
        'popup,width=480,height=720');
    if (!popup) {
        return Promise.reject(new Error(t('浏览器拦截了登录窗口。请允许此网站打开弹出窗口后再试。')));
    }
    const started = Date.now();
    return new Promise((resolve, reject) => {
        const tick = async (): Promise<void> => {
            try {
                const who = await siteSession();
                if (who) {
                    popup.close();
                    resolve(who);
                    return;
                }
            } catch (e) {
                popup.close();
                reject(e);
                return;
            }
            if (popup.closed) {
                reject(new Error(t('登录窗口已关闭，没有完成登录。')));
                return;
            }
            if (Date.now() - started > SITE_LOGIN_TIMEOUT_MS) {
                popup.close();
                reject(new Error(t('登录超时，请重试。')));
                return;
            }
            window.setTimeout(() => void tick(), 1000);
        };
        window.setTimeout(() => void tick(), 1000);
    });
};

interface HandoffStart {
    id: string;
    pollSecret: string;
    loginUrl: string;
    expiresIn?: number;
}

interface HandoffPoll {
    status: 'pending' | 'ready';
    token?: string;
    profile?: Profile;
}

const waitDelay = (ms: number, signal?: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
    if (signal?.aborted) {
        reject(new Error(t('已取消登录。')));
        return;
    }
    const onAbort = (): void => {
        window.clearTimeout(timer);
        reject(new Error(t('已取消登录。')));
    };
    const timer = window.setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, {once: true});
});

/**
 * 桌面端 / 跨源客户端的浏览器 OAuth 交接登录：
 * 向协作服务申请一次性交接会话，用系统默认浏览器（或弹窗）完成 OAuth 登录，再轮询领回协作会话令牌。
 * 不依赖第三方 Cookie，也不需要在开源客户端内写入任何 OAuth 密钥。
 */
export const handoffSignIn = async (opts: {signal?: AbortSignal} = {}): Promise<Profile> => {
    const start = await request<HandoffStart>('POST', '/api/auth/handoff', undefined, {signal: opts.signal});
    if (!start?.id || !start?.pollSecret || !start?.loginUrl) {
        throw new Error(t('协作服务返回了无效的登录会话。'));
    }
    let loginUrl: URL;
    try {
        loginUrl = new URL(start.loginUrl, collabBase() + '/');
    } catch {
        throw new Error(t('协作服务返回了无效的登录地址。'));
    }
    if (loginUrl.protocol !== 'http:' && loginUrl.protocol !== 'https:') {
        throw new Error(t('协作服务返回了不受支持的登录地址。'));
    }
    const openExternal = clientBridge()?.openExternal;
    let popup: Window | null = null;
    if (openExternal) {
        await openExternal(loginUrl.toString());
    } else {
        popup = window.open(loginUrl.toString(), 'gandi-login', 'popup,width=480,height=720');
        if (!popup) {
            throw new Error(t('浏览器拦截了登录窗口。请允许此网站打开弹出窗口后再试。'));
        }
    }
    const timeoutMs = Math.min(Math.max(60_000, (start.expiresIn ?? 300) * 1000), SITE_LOGIN_TIMEOUT_MS);
    const deadline = Date.now() + timeoutMs;
    const pollPath = `/api/auth/handoff/${encodeURIComponent(start.id)}/poll`;
    try {
        while (Date.now() < deadline) {
            await waitDelay(1200, opts.signal);
            let res: HandoffPoll;
            try {
                res = await request<HandoffPoll>('POST', pollPath, {pollSecret: start.pollSecret}, {signal: opts.signal});
            } catch (e) {
                if (opts.signal?.aborted) {
                    throw new Error(t('已取消登录。'));
                }
                if (e instanceof ApiError && (e.status === 404 || e.status === 410)) {
                    throw new Error(t('登录会话已过期，请重试。'));
                }
                if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
                    throw e;
                }
                // 短暂网络波动继续重试
                continue;
            }
            if (res.status === 'ready' && res.token && res.profile) {
                popup?.close();
                return adoptSession({token: res.token, profile: res.profile});
            }
            if (popup?.closed) {
                throw new Error(t('登录窗口已关闭，没有完成登录。'));
            }
        }
        throw new Error(t('登录超时，请重试。'));
    } catch (e) {
        popup?.close();
        throw e;
    }
};

/*
 * 测试账号登录：只有协作服务开着测试登录（本地开发）时才有。能不能登、登成什么 uid 由协作服务决定
 * （同时接受站点登录的服务会把测试账号放进单独的命名空间，冒充不了真实用户）。
 */
export const signIn = async (dev: {uid: string; name: string}): Promise<Profile> => {
    const r = await request<{token: string; profile: Profile}>('POST', '/api/session', dev);
    return adoptSession(r);
};

/** 宿主替编辑器换好的协作会话（宿主管账号时用，编辑器自己不登录）。 */
export const adoptSession = (session: {token: string; profile: Profile}): Profile => {
    if (typeof session?.token !== 'string' || !session.token || typeof session.profile?.uid !== 'string' ||
        !session.profile.uid) {
        throw new Error('Invalid collaboration session');
    }
    token = session.token;
    profile = {
        uid: session.profile.uid,
        name: String(session.profile.name || session.profile.uid),
        avatar: String(session.profile.avatar || '')
    };
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    if (!clientBridge()?.collaboration) {
        const all = readStoredSessions();
        all[collabBase()] = {token, profile};
        writeStoredSessions(all);
    }
    notifyAuth();
    return profile;
};

export const signOut = (): void => {
    token = null;
    profile = null;
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(PROFILE_KEY);
    if (!clientBridge()?.collaboration) {
        const all = readStoredSessions();
        if (Object.prototype.hasOwnProperty.call(all, collabBase())) {
            delete all[collabBase()];
            writeStoredSessions(all);
        }
    }
    notifyAuth();
};

export const api = {
    me: () => request<Profile>('GET', '/api/me'),
    rooms: () => request<{rooms: RoomInfo[]}>('GET', '/api/rooms').then(r => r.rooms),
    createRoom: (name: string) => request<{room: RoomInfo}>('POST', '/api/rooms', {name}).then(r => r.room),
    room: (id: string) => request<RoomDetail>('GET', `/api/rooms/${id}`),
    renameRoom: (id: string, name: string) => request('PATCH', `/api/rooms/${id}`, {name}),
    deleteRoom: (id: string) => request('DELETE', `/api/rooms/${id}`),
    ticket: (id: string) => request<{ticket: string}>('POST', `/api/rooms/${id}/ticket`).then(r => r.ticket),
    document: (id: string) => request<Uint8Array>('GET', `/api/rooms/${id}/document`),
    putDocument: (id: string, update: Uint8Array) =>
        request<{generation: number}>('PUT', `/api/rooms/${id}/document`, update, {raw: true}),
    history: (id: string) => request<{history: HistoryEntry[]}>('GET', `/api/rooms/${id}/history`).then(r => r.history),
    restore: (id: string, hid: number) => request('POST', `/api/rooms/${id}/history/${hid}/restore`),
    createGroup: (id: string, name: string, perms: string[]) =>
        request<{group: Group}>('POST', `/api/rooms/${id}/groups`, {name, perms}).then(r => r.group),
    updateGroup: (id: string, gid: string, patch: {name?: string; perms?: string[]}) =>
        request<{group: Group}>('PATCH', `/api/rooms/${id}/groups/${gid}`, patch).then(r => r.group),
    deleteGroup: (id: string, gid: string) => request('DELETE', `/api/rooms/${id}/groups/${gid}`),
    moveMember: (id: string, uid: string, group: string) =>
        request('PATCH', `/api/rooms/${id}/members/${uid}`, {group}),
    removeMember: (id: string, uid: string) => request('DELETE', `/api/rooms/${id}/members/${uid}`),
    invites: (id: string) => request<{invites: Invite[]}>('GET', `/api/rooms/${id}/invites`).then(r => r.invites),
    createInvite: (id: string, group: string) =>
        request<{invite: Invite}>('POST', `/api/rooms/${id}/invites`, {group}).then(r => r.invite),
    revokeInvite: (id: string, tokenId: string) => request('DELETE', `/api/rooms/${id}/invites/${tokenId}`),
    acceptInvite: (tokenId: string) =>
        request<{room: string}>('POST', `/api/invites/${tokenId}/accept`).then(r => r.room),
    hasAsset: async (room: string, name: string): Promise<boolean> => {
        const {url, headers} = assetRequest(room, name);
        return (await fetch(url, {method: 'HEAD', headers, credentials: sameOriginWithCollab() ? 'include' : 'omit'})).ok;
    },
    putAsset: (room: string, name: string, data: Uint8Array) =>
        request('PUT', `/api/rooms/${room}/assets/${name}`, data, {raw: true}),
    /** 自检修正了什么（见 SyncEngine 的 onDrift），报给协作服务 */
    diagnostic: (room: string, kind: string, detail: unknown) =>
        request('POST', `/api/rooms/${room}/diagnostics`, {kind, detail})
};

/** 协作服务只把资源给本房间的成员，所以读资源也得带令牌；scratch-storage 的 web store 认这种请求配置。 */
export const assetRequest = (room: string, name: string): {url: string; headers: Record<string, string>} => ({
    url: `${collabBase()}/api/rooms/${room}/assets/${name}`,
    headers: token ? {authorization: `Bearer ${token}`} : {}
});
