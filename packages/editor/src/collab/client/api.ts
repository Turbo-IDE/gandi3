/**
 * 协作服务的 HTTP 接口。
 *
 * 服务地址来自构建变量 `VITE_COLLAB_URL`，本地开发默认 `http://127.0.0.1:1234`，
 * 也可以在地址栏用 `?collab=<url>` 临时指定（本地测试多开窗口时用）。
 *
 * 账号有三种来源：网页版用站点账号（KukeAuth，siteSignIn）登录；本地开发用测试账号（signIn）；
 * 嵌在宿主里时由宿主替编辑器换好协作会话（adoptSession），编辑器拿不到宿主的凭证。
 * 协作令牌放在 sessionStorage 里，供单页签使用。
 */
import {t} from '@/i18n';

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

const configuredBase = (): string => {
    const fromQuery = new URLSearchParams(location.search).get('collab');
    if (fromQuery) {
        return fromQuery;
    }
    const env = (import.meta as unknown as {env?: Record<string, string>}).env;
    return env?.VITE_COLLAB_URL || 'http://127.0.0.1:1234';
};

export const collabBase = (): string => configuredBase().replace(/\/+$/, '');

let token: string | null = sessionStorage.getItem(TOKEN_KEY);
let profile: Profile | null = (() => {
    try {
        return JSON.parse(sessionStorage.getItem(PROFILE_KEY) || 'null');
    } catch {
        return null;
    }
})();

export const currentProfile = (): Profile | null => profile;

export const signedIn = (): boolean => !!token && !!profile;

const request = async <T>(method: string, path: string, body?: unknown, raw = false): Promise<T> => {
    const headers: Record<string, string> = {};
    if (token) {
        headers.authorization = `Bearer ${token}`;
    }
    let payload: BodyInit | undefined;
    if (raw) {
        payload = body as BodyInit;
        headers['content-type'] = 'application/octet-stream';
    } else if (body !== undefined) {
        payload = JSON.stringify(body);
        headers['content-type'] = 'application/json';
    }
    const res = await fetch(collabBase() + path, {method, headers, body: payload, credentials: 'include'});
    const type = res.headers.get('content-type') || '';
    if (!res.ok) {
        let message = res.statusText;
        if (type.includes('json')) {
            message = (await res.json()).error || message;
        }
        if (res.status === 401 && path !== '/api/session') {
            signOut();
        }
        throw new ApiError(res.status, message);
    }
    if (type.includes('json')) {
        return await res.json() as T;
    }
    return new Uint8Array(await res.arrayBuffer()) as unknown as T;
};

/*
 * 登录状态变了（登录、退出登录）时通知。
 *
 * 登录态存在模块变量里，React 看不到它变。"打开邀请链接 → 还没登录 → 在面板里登录"这条路上，
 * 接受邀请的那段逻辑要等登录完成才能走；没有通知的话它永远等不到，第一次进来的人只停在房间列表，
 * 不会自动进房间，要刷新一次页面才进得去。
 */
const authListeners = new Set<() => void>();
let authVersion = 0;

export const onAuthChanged = (fn: () => void): (() => void) => {
    authListeners.add(fn);
    return () => authListeners.delete(fn);
};

/** 登录状态的版本号：每登录 / 退出一次加一，给 useSyncExternalStore 用 */
export const authRevision = (): number => authVersion;

const notifyAuth = (): void => {
    authVersion++;
    authListeners.forEach(fn => fn());
};

/** 协作服务接受哪几种登录：站点账号（OAuth）、测试账号。 */
export interface LoginOptions {
    site: boolean;
    dev: boolean;
}

/** 老版本的协作服务没有这个接口：那时只有测试账号。 */
export const loginOptions = (): Promise<LoginOptions> =>
    request<LoginOptions>('GET', '/api/login-options').catch(() => ({site: false, dev: true}));

/** 站点账号已经登录着（反馈中心、创意工坊用的同一个账号）时直接换一个协作会话；没登录返回 null。 */
export const siteSession = async (): Promise<Profile | null> => {
    try {
        return adoptSession(await request<{token: string; profile: Profile}>('POST', '/api/feedback/auth/collab-session'));
    } catch (e) {
        if ((e as ApiError).status === 401) {
            return null;
        }
        throw e;
    }
};

const SITE_LOGIN_TIMEOUT_MS = 5 * 60_000;

/*
 * 用站点账号（KukeAuth）登录：在小窗口里走一遍站点的登录，编辑器这边轮询，登录完成就换协作会话、
 * 关掉小窗口。整页跳过去会丢掉编辑器里没保存的作品，所以不跳。必须在点击事件里同步调（弹窗才不被拦）。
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
    profile = {uid: session.profile.uid, name: String(session.profile.name || session.profile.uid),
        avatar: String(session.profile.avatar || '')};
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
    notifyAuth();
    return profile;
};

export const signOut = (): void => {
    token = null;
    profile = null;
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(PROFILE_KEY);
    notifyAuth();
};

export const api = {
    rooms: () => request<{rooms: RoomInfo[]}>('GET', '/api/rooms').then(r => r.rooms),
    createRoom: (name: string) => request<{room: RoomInfo}>('POST', '/api/rooms', {name}).then(r => r.room),
    room: (id: string) => request<RoomDetail>('GET', `/api/rooms/${id}`),
    renameRoom: (id: string, name: string) => request('PATCH', `/api/rooms/${id}`, {name}),
    deleteRoom: (id: string) => request('DELETE', `/api/rooms/${id}`),
    ticket: (id: string) => request<{ticket: string}>('POST', `/api/rooms/${id}/ticket`).then(r => r.ticket),
    document: (id: string) => request<Uint8Array>('GET', `/api/rooms/${id}/document`),
    putDocument: (id: string, update: Uint8Array) =>
        request<{generation: number}>('PUT', `/api/rooms/${id}/document`, update, true),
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
        return (await fetch(url, {method: 'HEAD', headers})).ok;
    },
    putAsset: (room: string, name: string, data: Uint8Array) =>
        request('PUT', `/api/rooms/${room}/assets/${name}`, data, true),
    /** 自检修正了什么（见 SyncEngine 的 onDrift），报给协作服务 */
    diagnostic: (room: string, kind: string, detail: unknown) =>
        request('POST', `/api/rooms/${room}/diagnostics`, {kind, detail})
};

/** 协作服务只把资源给本房间的成员，所以读资源也得带令牌；scratch-storage 的 web store 认这种请求配置。 */
export const assetRequest = (room: string, name: string): {url: string; headers: Record<string, string>} => ({
    url: `${collabBase()}/api/rooms/${room}/assets/${name}`,
    headers: token ? {authorization: `Bearer ${token}`} : {}
});
