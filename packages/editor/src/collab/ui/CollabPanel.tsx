import React, {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {t, tm} from '@/i18n';
import {toast} from '@/ui/toast';
import {
    adoptSession, api, authRevision, collabBase, collabInviteBase, currentProfile, customCollabBase,
    defaultCollabBase, Group, handoffSignIn, Invite, LoginOptions, loginOptions, onAuthChanged,
    RoomDetail, RoomInfo, sameOriginWithCollab, setCustomCollabBase, signedIn, signIn, signOut,
    siteSession, siteSignIn
} from '../client/api';
import {extractInviteToken, formatInviteShare} from '../client/invite';
import {clientBridge, type HostCollaboration} from '@/client/mode';
import {fatalMessageKey, getCollabState, joinRoom, leaveRoom, onCollabState, onRosterChanged, prepareCollabOffline} from '../session';
import Dropdown from './Dropdown';
import './collab.css';

/**
 * 协作管理：登录、我的房间、成员、权限组、邀请。
 */

/** 权限项的显示名。键是权限 id（和服务端 perms.rs 一致），不进界面。 */
const PERM_LABEL: Record<string, string> = {
    'edit.blocks': tm('积木、注释、变量'),
    'edit.costumes': tm('造型'),
    'edit.sounds': tm('声音'),
    'edit.sprites': tm('角色的增删和属性'),
    'edit.scenes': tm('场景'),
    'edit.library': tm('资源库'),
    'edit.code': tm('代码文件'),
    'edit.engine': tm('引擎物体、物理、光照'),
    'edit.project': tm('作品设置、扩展、监视器'),
    'lock.takeover': tm('接管编辑权（无需确认）'),
    'manage.members': tm('邀请和管理成员'),
    'manage.groups': tm('编辑权限组'),
    'project.import': tm('导入 / 回退整个作品'),
    'project.publish': tm('发布'),
    comment: tm('评论')
};

const FATAL_TEXT: Record<string, string> = {
    removed: tm('你已被移出这个协作，或登录已失效'),
    forbidden: tm('刚才的修改超出了你的权限，已被撤回。请重新进入'),
    full: tm('房间人数已满'),
    replaced: tm('作品已被整体替换（导入或回退），请重新进入'),
    closed: tm('连接已断开')
};

const copyText = async (text: string, message: string): Promise<void> => {
    try {
        await navigator.clipboard?.writeText(text);
        toast.info(message, {life: 2500});
    } catch {
        toast.error(t('无法复制到剪贴板，请手动复制。'));
    }
};

const confirmCloseCollaboration = (): boolean => window.confirm(
    t('关闭协作将从云端永久移除此作品及其协作历史，并断开其他协作者的连接。请先下载本地副本。确定关闭？')
);

/** 自定义协作服务器地址（桌面端和自托管用户可切换，留空恢复构建默认地址）。 */
const ServerConfig: React.FC<{onChanged?: () => void}> = ({onChanged}) => {
    const queryOverride = new URLSearchParams(location.search).get('collab');
    const [draft, setDraft] = useState(() => customCollabBase() || collabBase());
    const [error, setError] = useState<string | null>(null);
    const active = collabBase();
    const hasCustom = Boolean(customCollabBase());
    useEffect(() => {
        setDraft(customCollabBase() || active);
    }, [active]);
    if (queryOverride) {
        return null;
    }
    const save = (): void => {
        setError(null);
        try {
            const val = draft.trim();
            setCustomCollabBase(val === defaultCollabBase() ? '' : val);
            onChanged?.();
        } catch (e) {
            setError((e as Error).message);
        }
    };
    const reset = (): void => {
        setError(null);
        setCustomCollabBase('');
        setDraft(defaultCollabBase());
        onChanged?.();
    };
    return (
        <details className="collab-dev collab-server">
            <summary title={active}>{t('协作服务器：{url}', {url: active})}</summary>
            <div className="collab-row">
                <input
                    className="collab-input is-grow"
                    placeholder={defaultCollabBase()}
                    value={draft}
                    onChange={e => setDraft(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') save(); }}
                />
                <button type="button" className="collab-btn" onClick={save}>{t('应用')}</button>
                {hasCustom ? (
                    <button type="button" className="collab-btn" onClick={reset}>{t('恢复默认')}</button>
                ) : null}
            </div>
            {error ? <p className="collab-error">{error}</p> : null}
        </details>
    );
};

/*
 * 登录入口：
 *  - 同源网页版：站点账号（Cookie + 弹窗，siteSignIn），站点已登录时自动续接；
 *  - 桌面端 / 跨源客户端：走浏览器 OAuth 交接（handoffSignIn），在系统浏览器完成登录后领回会话令牌；
 *  - 测试账号：仅协作服务显式开启测试登录（本地开发）时显示。
 */
const SignIn: React.FC<{onDone: () => void}> = ({onDone}) => {
    const server = collabBase();
    const sameOrigin = sameOriginWithCollab();
    const [options, setOptions] = useState<LoginOptions | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [reloadTick, setReloadTick] = useState(0);
    const [uid, setUid] = useState('');
    const [name, setName] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [waitingBrowser, setWaitingBrowser] = useState(false);
    const abortRef = useRef<AbortController | null>(null);
    const done = useRef(onDone);
    done.current = onDone;
    useEffect(() => {
        let live = true;
        setOptions(null);
        setLoadError(null);
        setError(null);
        void loginOptions().then(async o => {
            if (!live) return;
            setOptions(o);
            if (sameOrigin && o.site && await siteSession().catch(() => null) && live) {
                done.current();
            }
        }, e => {
            if (!live) return;
            setLoadError((e as Error).message || t('无法连接到协作服务。'));
        });
        return () => {
            live = false;
            abortRef.current?.abort();
            abortRef.current = null;
        };
    }, [server, sameOrigin, reloadTick]);
    const run = async (fn: () => Promise<unknown>): Promise<void> => {
        setBusy(true);
        setError(null);
        try {
            await fn();
            onDone();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    const runHandoff = async (): Promise<void> => {
        abortRef.current?.abort();
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        setBusy(true);
        setWaitingBrowser(true);
        setError(null);
        try {
            await handoffSignIn({signal: ctrl.signal});
            onDone();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            if (abortRef.current === ctrl) {
                abortRef.current = null;
            }
            setWaitingBrowser(false);
            setBusy(false);
        }
    };
    if (loadError) {
        return (
            <div className="collab-section">
                <p className="collab-error">{t('无法连接到协作服务：{message}', {message: loadError})}</p>
                <div className="collab-row">
                    <button type="button" className="collab-btn" onClick={() => setReloadTick(n => n + 1)}>
                        {t('重试')}
                    </button>
                </div>
                <ServerConfig onChanged={() => setReloadTick(n => n + 1)} />
            </div>
        );
    }
    if (!options) {
        return (
            <div className="collab-section">
                <div className="collab-empty">{t('正在读取…')}</div>
                <ServerConfig onChanged={() => setReloadTick(n => n + 1)} />
            </div>
        );
    }
    const useSitePopup = sameOrigin && options.site;
    const useHandoff = !useSitePopup && Boolean(options.handoff);
    return (
        <div className="collab-section">
            {useSitePopup ? (
                <>
                    <p className="collab-hint">{t('协作需要登录 Gandi 账号（与反馈中心、创意工坊为同一账号）。')}</p>
                    <div className="collab-row">
                        <button type="button" className="collab-btn is-primary" disabled={busy}
                            onClick={() => void run(siteSignIn)}>
                            {busy ? t('正在登录…') : t('登录')}
                        </button>
                    </div>
                </>
            ) : useHandoff ? (
                <>
                    <p className="collab-hint">{t('将打开系统浏览器完成账号登录，登录完成后会自动返回客户端。')}</p>
                    <div className="collab-row">
                        <button type="button" className="collab-btn is-primary" disabled={busy}
                            onClick={() => void runHandoff()}>
                            {waitingBrowser ? t('等待浏览器完成登录…') : t('在浏览器中登录')}
                        </button>
                        {waitingBrowser ? (
                            <button type="button" className="collab-btn"
                                onClick={() => abortRef.current?.abort()}>
                                {t('取消')}
                            </button>
                        ) : null}
                    </div>
                </>
            ) : !sameOrigin && options.site ? (
                <p className="collab-hint">{t('当前协作服务端尚未开启桌面端登录，请升级协作服务或在网页版中使用。')}</p>
            ) : null}
            {options.dev ? (
                <>
                    <p className="collab-hint">{t('使用测试账号登录协作。测试账号仅在此协作服务中有效。')}</p>
                    <div className="collab-row">
                        <input className="collab-input" placeholder="uid" value={uid} onChange={e => setUid(e.target.value)} />
                        <input className="collab-input" placeholder={t('名字')} value={name} onChange={e => setName(e.target.value)} />
                        <button type="button" className="collab-btn" disabled={busy || !uid.trim()}
                            onClick={() => void run(() => signIn({uid: uid.trim(), name: name.trim() || uid.trim()}))}>
                            {t('测试登录')}
                        </button>
                    </div>
                </>
            ) : null}
            {!useSitePopup && !useHandoff && !options.site && !options.dev ? <p className="collab-hint">{t('此协作服务没有开放网页登录。')}</p> : null}
            {error ? <p className="collab-error">{error}</p> : null}
            <ServerConfig onChanged={() => setReloadTick(n => n + 1)} />
        </div>
    );
};

/*
 * 宿主管账号时（比如桌面客户端）：不显示测试登录，用宿主的账号；不在协作里时只有「开启协作」一个入口，
 * 以前的协作在宿主自己的作品列表里找。能不能开（比如本地作品要先变成在线作品）由宿主判断。
 */
const HostEntry: React.FC<{host: HostCollaboration; onOpen: (id: string) => void}> = ({host, onOpen}) => {
    const [account, setAccount] = useState<{name: string; avatar: string} | null | undefined>(undefined);
    const [gate, setGate] = useState<Awaited<ReturnType<HostCollaboration['startGate']>> | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const refresh = useCallback(() => {
        host.account().then(next => {
            setAccount(next);
            if (next) host.startGate().then(setGate, e => setError((e as Error).message));
        }, () => setAccount(null));
    }, [host]);
    useEffect(() => {
        refresh();
        // 宿主换了账号：手里那份协作会话是旧账号的，丢掉，下次开启时用新账号重换。
        return host.onAccountChanged?.(() => {
            if (!getCollabState().room) signOut();
            refresh();
        });
    }, [host, refresh]);
    const run = async (fn: () => Promise<void>): Promise<void> => {
        setBusy(true);
        setError(null);
        try {
            await fn();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    const start = (): Promise<void> => run(async () => {
        if (!window.confirm(t('测试期间，云存仅对开启协作的作品开放。云端容量有限：达到上限时，较旧的协作作品可能被移除，请自行保留本地副本。正式版不会按此测试策略移除作品。确定开启协作吗？'))) {
            return;
        }
        if (!signedIn()) adoptSession(await host.session());
        let createdRoomId: string | null = null;
        try {
            const room = await api.createRoom(documentTitle());
            createdRoomId = room.id;
            await joinRoom(room.id);
            host.onRoomCreated?.(room.id);
            onOpen(room.id);
        } catch (e) {
            if (createdRoomId) await api.deleteRoom(createdRoomId).catch(() => undefined);
            throw e;
        }
    });
    if (account === undefined) return <div className="collab-section"><div className="collab-empty">{t('正在读取…')}</div></div>;
    if (!account) {
        return (
            <div className="collab-section">
                <p className="collab-hint">{t('协作需要使用已登录的账号。')}</p>
                <button type="button" className="collab-btn is-primary" disabled={busy}
                    onClick={() => void run(() => host.signIn())}>{t('登录')}</button>
                {error ? <p className="collab-error">{error}</p> : null}
            </div>
        );
    }
    return (
        <div className="collab-section">
            {gate && !gate.ok ? (
                <>
                    <p className="collab-hint">{gate.reason}</p>
                    {gate.action && host.runGateAction ? (
                        <button type="button" className="collab-btn is-primary" disabled={busy}
                            onClick={() => void run(async () => { await host.runGateAction!(); refresh(); })}>
                            {gate.action.label}
                        </button>
                    ) : null}
                </>
            ) : (
                <>
                    <p className="collab-hint">{t('开启后，可通过邀请链接邀请他人加入。')}</p>
                    <button type="button" className="collab-btn is-primary" disabled={busy || !gate}
                        onClick={() => void start()}>{t('开启协作')}</button>
                </>
            )}
            {error ? <p className="collab-error">{error}</p> : null}
        </div>
    );
};

/** 协作名字用作品名（和标题栏同一份记录）。 */
const documentTitle = (): string => {
    const namespace = clientBridge()?.documentNamespace;
    const key = namespace ? `gandi.projectTitle.${namespace}` : 'gandi.projectTitle';
    return (window.localStorage.getItem(key) || '').trim() || t('未命名协作');
};

const Rooms: React.FC<{onOpen: (id: string) => void}> = ({onOpen}) => {
    const server = collabBase();
    const [rooms, setRooms] = useState<RoomInfo[] | null>(null);
    const [name, setName] = useState('');
    const [inviteInput, setInviteInput] = useState('');
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const reload = useCallback(() => {
        setRooms(null);
        setError(null);
        api.rooms().then(setRooms, e => setError((e as Error).message));
    }, [server]);
    useEffect(reload, [reload]);
    const create = async (): Promise<void> => {
        if (!window.confirm(t('测试期间，云存仅对开启协作的作品开放。云端容量有限：达到上限时，较旧的协作作品可能被移除，请自行保留本地副本。正式版不会按此测试策略移除作品。确定开启协作吗？'))) {
            return;
        }
        setBusy(true);
        setError(null);
        let createdRoomId: string | null = null;
        try {
            const room = await api.createRoom(name.trim() || t('未命名协作'));
            createdRoomId = room.id;
            await joinRoom(room.id);
            onOpen(room.id);
        } catch (e) {
            if (createdRoomId) {
                try {
                    await api.deleteRoom(createdRoomId);
                } catch (cleanupError) {
                    console.warn('[collab] could not remove unfinished collaboration', cleanupError);
                }
            }
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    const join = async (id: string): Promise<void> => {
        setBusy(true);
        setError(null);
        try {
            await joinRoom(id);
            onOpen(id);
        } catch (e) {
            const msg = (e as Error).message;
            setError(msg === 'waiting-for-owner'
                ? t('房间暂无内容，请等待创建者先进入一次')
                : msg === 'newer-format'
                    ? t('此协作作品已被新版编辑器修改，请刷新页面后再进入')
                    : msg.startsWith('load-incomplete:')
                    // 进入过程中作品没能完整换过来：已经退回原来的作品
                    ? t('协作作品未能完整加载（缺失 {n} 个角色），已还原为原作品', {n: msg.split(':')[1]})
                    : t('进入协作失败：{message}，已还原为原作品', {message: msg}));
        } finally {
            setBusy(false);
        }
    };
    const acceptInvite = async (): Promise<void> => {
        const token = extractInviteToken(inviteInput);
        if (!token) {
            setError(t('请粘贴有效的邀请链接或邀请码。'));
            return;
        }
        setBusy(true);
        setError(null);
        try {
            const roomId = await api.acceptInvite(token);
            setInviteInput('');
            await join(roomId);
        } catch (e) {
            setError((e as Error).message);
            setBusy(false);
        }
    };
    const close = async (id: string): Promise<void> => {
        if (!confirmCloseCollaboration()) return;
        setBusy(true);
        setError(null);
        try {
            await api.deleteRoom(id);
            reload();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    const me = currentProfile();
    return (
        <div className="collab-section">
            <div className="collab-row">
                <input
                    className="collab-input is-grow"
                    placeholder={t('协作名称')}
                    value={name}
                    onChange={e => setName(e.target.value)}
                />
                <button type="button" className="collab-btn is-primary" disabled={busy} onClick={() => void create()}>
                    {t('用当前作品开启协作')}
                </button>
            </div>
            <div className="collab-row">
                <input
                    className="collab-input is-grow"
                    placeholder={t('粘贴邀请链接或邀请码')}
                    value={inviteInput}
                    onChange={e => setInviteInput(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && !busy && inviteInput.trim()) void acceptInvite(); }}
                />
                <button type="button" className="collab-btn" disabled={busy || !inviteInput.trim()} onClick={() => void acceptInvite()}>
                    {t('通过邀请加入')}
                </button>
            </div>
            <div className="collab-list">
                {rooms === null && !error ? <div className="collab-empty">{t('正在读取…')}</div> : null}
                {rooms?.length === 0 ? <div className="collab-empty">{t('暂无协作')}</div> : null}
                {rooms?.map(room => (
                    <div className="collab-item" key={room.id}>
                        <span className="collab-item-name">{room.name}</span>
                        <span className="collab-item-meta">
                            {room.owner === me?.uid ? t('我创建的') : t('被邀请')}
                            {room.initialized ? '' : ` · ${t('未开始')}`}
                        </span>
                        <button type="button" className="collab-btn" disabled={busy} onClick={() => void join(room.id)}>
                            {t('进入')}
                        </button>
                        {room.owner === me?.uid ? (
                            <button type="button" className="collab-btn is-danger" disabled={busy} onClick={() => void close(room.id)}>
                                {t('关闭协作')}
                            </button>
                        ) : null}
                    </div>
                ))}
            </div>
            <p className="collab-hint">{t('进入协作将用协作中的作品替换编辑器中的当前作品。')}</p>
            {error ? <p className="collab-error">{error}</p> : null}
            <ServerConfig />
        </div>
    );
};

const PermGrid: React.FC<{
    all: string[];
    value: string[];
    mine: string[];
    disabled: boolean;
    onChange: (next: string[]) => void;
}> = ({all, value, mine, disabled, onChange}) => (
    <div className="collab-perms">
        {all.map(p => (
            <label key={p} className={`collab-perm${mine.includes(p) ? '' : ' is-locked'}`}>
                <input
                    type="checkbox"
                    checked={value.includes(p)}
                    disabled={disabled || !mine.includes(p)}
                    onChange={e => onChange(e.target.checked ? [...value, p] : value.filter(x => x !== p))}
                />
                <span>{PERM_LABEL[p] ? t(PERM_LABEL[p]) : p}</span>
            </label>
        ))}
    </div>
);

const Manage: React.FC<{roomId: string}> = ({roomId}) => {
    const [info, setInfo] = useState<RoomDetail | null>(null);
    const [closing, setClosing] = useState(false);
    const [invites, setInvites] = useState<Invite[]>([]);
    const [tab, setTab] = useState<'members' | 'groups' | 'invites'>('members');
    const [error, setError] = useState<string | null>(null);
    const [editing, setEditing] = useState<Group | null>(null);
    const reload = useCallback(async () => {
        try {
            const next = await api.room(roomId);
            setInfo(next);
            if (next.perms.includes('manage.members')) {
                setInvites(await api.invites(roomId));
            }
        } catch (e) {
            setError((e as Error).message);
        }
    }, [roomId]);
    useEffect(() => {
        void reload();
    }, [reload]);
    /*
     * 有人进出协作：成员和在线状态要跟上。成员表是服务端的快照，面板打开以后不会自己变；有人第一次
     * 用邀请链接进来（新成员）、有人退出又进来，都要重新要一份，不然列表里找不到他。
     * 进出常常是一串（断线重连、几个人同时进），合并一下再要。
     */
    /*
     * 权限变了（有人给我换了组、改了我所在组的勾选、把我升成管理员）：服务端马上推给我（编辑器立刻
     * 变只读 / 可编辑），但面板上的成员表、组、我能不能邀请，是打开面板那一刻要的一份快照 —— 不重新要，
     * 就得关掉再开才对得上。所以推过来的权限一变，就重新要一份。
     */
    const livePerms = useSyncExternalStore(onCollabState, () => getCollabState().perms);
    const permsSig = livePerms.slice().sort().join(',');
    const firstPerms = React.useRef(true);
    useEffect(() => {
        if (firstPerms.current) {
            firstPerms.current = false;
            return;
        }
        void reload();
    }, [permsSig, reload]);
    useEffect(() => {
        let timer = 0;
        const off = onRosterChanged(() => {
            window.clearTimeout(timer);
            timer = window.setTimeout(() => void reload(), 250);
        });
        return () => {
            off();
            window.clearTimeout(timer);
        };
    }, [reload]);
    const act = async (fn: () => Promise<unknown>): Promise<void> => {
        setError(null);
        try {
            await fn();
            await reload();
        } catch (e) {
            setError((e as Error).message);
        }
    };
    if (!info) {
        return <div className="collab-empty">{error ?? t('正在读取…')}</div>;
    }
    const me = currentProfile();
    const can = (p: string): boolean => info.perms.includes(p);
    const groupName = (id: string | null): string =>
        id ? info.groups.find(g => g.id === id)?.name ?? id : t('所有者');
    const myGroup = info.members.find(m => m.uid === me?.uid)?.group ?? null;
    const closeCollaboration = async (): Promise<void> => {
        if (closing || !confirmCloseCollaboration()) {
            return;
        }
        setError(null);
        setClosing(true);
        try {
            try {
                await prepareCollabOffline();
            } catch (error) {
                if (!window.confirm(t('部分场景素材无法下载到本地：{message}。关闭后这些素材可能无法恢复。仍要从云端删除协作作品吗？', {
                    message: (error as Error).message
                }))) {
                    return;
                }
            }
            await api.deleteRoom(roomId);
            leaveRoom();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setClosing(false);
        }
    };
    return (
        <div className="collab-section">
            <div className="collab-tabs">
                <button type="button" className={tab === 'members' ? 'is-on' : ''} onClick={() => setTab('members')}>
                    {t('成员')} {info.members.length}/{info.limits.humans}
                </button>
                <button type="button" className={tab === 'groups' ? 'is-on' : ''} onClick={() => setTab('groups')}>
                    {t('权限组')}
                </button>
                {can('manage.members') ? (
                    <button type="button" className={tab === 'invites' ? 'is-on' : ''} onClick={() => setTab('invites')}>
                        {t('邀请')}
                    </button>
                ) : null}
            </div>
            {tab === 'members' ? (
                <div className="collab-list">
                    {info.members.map(m => (
                        <div className="collab-item" key={m.uid}>
                            <span className={`collab-dot${info.online.includes(m.uid) ? ' is-on' : ''}`} />
                            <span className="collab-item-name">{m.name}{m.uid === me?.uid ? ` (${t('我')})` : ''}</span>
                            {m.owner || !can('manage.members') || m.uid === me?.uid ? (
                                <span className="collab-item-meta">{groupName(m.group)}</span>
                            ) : (
                                <Dropdown
                                    value={m.group ?? ''}
                                    options={info.groups.map(g => ({value: g.id, label: g.name}))}
                                    onChange={gid => void act(() => api.moveMember(roomId, m.uid, gid))}
                                />
                            )}
                            {!m.owner && (m.uid === me?.uid || can('manage.members')) ? (
                                <button
                                    type="button"
                                    className="collab-btn is-danger"
                                    onClick={() => void act(async () => {
                                        if (m.uid === me?.uid) await prepareCollabOffline();
                                        await api.removeMember(roomId, m.uid);
                                        if (m.uid === me?.uid) {
                                            leaveRoom();
                                        }
                                    })}
                                >{m.uid === me?.uid ? t('退出') : t('移除')}</button>
                            ) : null}
                        </div>
                    ))}
                </div>
            ) : null}
            {tab === 'groups' ? (
                <div className="collab-list">
                    {info.groups.map(g => (
                        <div className="collab-group" key={g.id}>
                            <div className="collab-item">
                                <span className="collab-item-name">{g.name}</span>
                                <span className="collab-item-meta">
                                    {t('{n} 项权限', {n: g.perms.length})}
                                    {g.id === myGroup ? ` · ${t('我所在的组')}` : ''}
                                </span>
                                {info.isOwner ? (
                                    <>
                                        <button type="button" className="collab-btn" onClick={() => setEditing(editing?.id === g.id ? null : {...g})}>
                                            {editing?.id === g.id ? t('收起') : t('编辑')}
                                        </button>
                                        <button type="button" className="collab-btn is-danger" onClick={() => void act(() => api.deleteGroup(roomId, g.id))}>
                                            {t('删除')}
                                        </button>
                                    </>
                                ) : null}
                            </div>
                            {!info.isOwner ? (
                                <div className="collab-group-perms">
                                    {g.perms.length
                                        ? g.perms.map(p => <span key={p} className="collab-chip">{PERM_LABEL[p] ? t(PERM_LABEL[p]) : p}</span>)
                                        : <span className="collab-item-meta">{t('只能查看')}</span>}
                                </div>
                            ) : null}
                            {editing?.id === g.id ? (
                                <div className="collab-group-edit">
                                    <input
                                        className="collab-input"
                                        value={editing.name}
                                        onChange={e => setEditing({...editing, name: e.target.value})}
                                    />
                                    <PermGrid
                                        all={info.allPerms}
                                        value={editing.perms}
                                        mine={info.perms}
                                        disabled={false}
                                        onChange={perms => setEditing({...editing, perms})}
                                    />
                                    <button
                                        type="button"
                                        className="collab-btn is-primary"
                                        onClick={() => void act(async () => {
                                            await api.updateGroup(roomId, g.id, {name: editing.name, perms: editing.perms});
                                            setEditing(null);
                                        })}
                                    >{t('保存')}</button>
                                </div>
                            ) : null}
                        </div>
                    ))}
                    {info.isOwner ? (
                        <button
                            type="button"
                            className="collab-btn"
                            onClick={() => void act(() => api.createGroup(roomId, t('新权限组'), []))}
                        >{t('新建权限组')}</button>
                    ) : null}
                    <p className="collab-hint">{info.isOwner ? t('仅协作创建者可修改权限组。') : t('仅协作创建者可修改权限组，此处仅可查看。')}</p>
                </div>
            ) : null}
            {tab === 'invites' ? (
                <div className="collab-list">
                    {invites.map(inv => {
                        const share = formatInviteShare(inv.token, {
                            currentHref: location.href,
                            inviteBase: collabInviteBase(),
                            queryCollab: new URLSearchParams(location.search).get('collab')
                        });
                        return (
                            <div className="collab-item" key={inv.token}>
                                <span className="collab-item-name">{groupName(inv.group)}</span>
                                {share.url ? (
                                    <button
                                        type="button"
                                        className="collab-btn"
                                        onClick={() => void copyText(share.url!, t('已复制邀请链接'))}
                                    >{t('复制链接')}</button>
                                ) : null}
                                <button
                                    type="button"
                                    className="collab-btn"
                                    onClick={() => void copyText(share.code, t('已复制邀请码'))}
                                >{t('复制邀请码')}</button>
                                <button
                                    type="button"
                                    className="collab-btn is-danger"
                                    onClick={() => void act(() => api.revokeInvite(roomId, inv.token))}
                                >{t('作废')}</button>
                            </div>
                        );
                    })}
                    <div className="collab-row">
                        {info.groups.map(g => (
                            <button
                                key={g.id}
                                type="button"
                                className="collab-btn"
                                onClick={() => void act(() => api.createInvite(roomId, g.id))}
                            >{t('生成「{name}」邀请链接', {name: g.name})}</button>
                        ))}
                    </div>
                    <p className="collab-hint">{t('桌面端用户可直接在协作面板中粘贴邀请链接或邀请码加入。')}</p>
                </div>
            ) : null}
            {info.isOwner ? (
                <button type="button" className="collab-btn is-danger" disabled={closing} onClick={() => void closeCollaboration()}>
                    {t('关闭协作并移除云端作品')}
                </button>
            ) : null}
            {error ? <p className="collab-error">{error}</p> : null}
        </div>
    );
};

const CollabPanel: React.FC = () => {
    const state = useSyncExternalStore(onCollabState, getCollabState);
    useSyncExternalStore(onAuthChanged, authRevision);
    const [, force] = useState(0);
    const [exitError, setExitError] = useState<string | null>(null);
    const me = currentProfile();
    const host = clientBridge()?.collaboration ?? null;
    const exit = async (signOutAfter: boolean): Promise<void> => {
        setExitError(null);
        try {
            await prepareCollabOffline();
            leaveRoom();
            if (signOutAfter) {
                signOut();
                force(n => n + 1);
            }
        } catch (error) {
            setExitError(t('离开前无法保存协作素材：{message}', {message: (error as Error).message}));
        }
    };
    return (
        <div className="collab-panel">
            <header className="collab-head">
                <span className="collab-title">
                    {state.room ? state.roomName : t('协作')}
                </span>
                {me ? (
                    <span className="collab-me">
                        {me.name}
                        {/* 宿主管账号时退出登录在宿主里做 */}
                        {host ? null : (
                            <button type="button" className="collab-link" onClick={() => void exit(true)}>{t('退出登录')}</button>
                        )}
                    </span>
                ) : null}
            </header>
            {state.fatal ? (
                <div className="collab-banner is-error">
                    {t(FATAL_TEXT[fatalMessageKey(state.fatal.code)])}
                    <button type="button" className="collab-btn" onClick={() => location.reload()}>{t('重新加载')}</button>
                </div>
            ) : null}
            {exitError ? <div className="collab-banner is-error">{exitError}</div> : null}
            <div className="collab-body">
                {state.room && signedIn() ? (
                    <Manage key={state.room} roomId={state.room} />
                ) : host ? (
                    <HostEntry host={host} onOpen={() => force(n => n + 1)} />
                ) : !signedIn() ? (
                    <SignIn onDone={() => force(n => n + 1)} />
                ) : (
                    <Rooms onOpen={() => force(n => n + 1)} />
                )}
            </div>
            {signedIn() && state.room ? (
                <footer className="collab-foot">
                    <button type="button" className="collab-btn" onClick={() => void exit(false)}>{t('离开协作')}</button>
                </footer>
            ) : null}
        </div>
    );
};

export default CollabPanel;
