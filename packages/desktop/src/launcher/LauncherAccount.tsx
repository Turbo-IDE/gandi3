import React, {useCallback, useEffect, useRef, useState} from 'react';
import {invoke} from '@tauri-apps/api/core';
import {listen} from '@tauri-apps/api/event';
import {openUrl} from '@tauri-apps/plugin-opener';
import {
    collabBase,
    collabConfigured,
    errorMessage,
    loginOptions,
    performHandoffSignIn,
    type Profile
} from '@/collab/client/api';

interface DesktopCollabSession {
    serverUrl: string;
    token: string;
    profile: Profile;
}

const AVATAR_COLOURS = ['#3e63dd', '#30a46c', '#f76b15', '#8e4ec6', '#12a594', '#d6409f', '#0090ff', '#e5484d'];

const avatarColour = (uid: string): string => {
    let h = 0;
    for (let i = 0; i < uid.length; i++) {
        h = (h * 31 + uid.charCodeAt(i)) >>> 0;
    }
    return AVATAR_COLOURS[h % AVATAR_COLOURS.length];
};

const LauncherAccount: React.FC<{onNotice: (msg: string) => void}> = ({onNotice}) => {
    const enabled = collabConfigured() || import.meta.env.DEV;
    const serverUrl = collabBase();
    const [session, setSession] = useState<DesktopCollabSession | null>(null);
    const [signingIn, setSigningIn] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const abortRef = useRef<AbortController | null>(null);
    const wrapRef = useRef<HTMLDivElement>(null);

    const loadAndVerify = useCallback(async () => {
        if (!enabled) return;
        try {
            const saved = await invoke<DesktopCollabSession | null>('collab_auth_get', {serverUrl});
            setSession(saved);
            if (saved?.token) {
                const res = await fetch(`${serverUrl}/api/me`, {
                    headers: {authorization: `Bearer ${saved.token}`},
                    credentials: 'omit'
                }).catch(() => null);
                if (res && res.status === 401) {
                    await invoke('collab_auth_clear').catch(() => undefined);
                    setSession(null);
                } else if (res && res.ok) {
                    const fresh = await res.json().catch(() => null) as Profile | null;
                    if (fresh?.uid && (fresh.name !== saved.profile.name || fresh.avatar !== saved.profile.avatar)) {
                        const updated: DesktopCollabSession = {...saved, profile: fresh};
                        setSession(updated);
                        await invoke('collab_auth_save', {session: updated}).catch(() => undefined);
                    }
                }
            }
        } catch {
            // ignore
        }
    }, [enabled, serverUrl]);

    useEffect(() => {
        if (!enabled) return undefined;
        void loadAndVerify();
        const unlistenPromise = listen<DesktopCollabSession | null>('gandi://collab-auth-changed', event => {
            const next = event.payload ?? null;
            if (next && next.serverUrl.replace(/\/+$/, '') === serverUrl) {
                setSession(next);
            } else if (!next) {
                setSession(null);
                setMenuOpen(false);
            }
        });
        return () => {
            abortRef.current?.abort();
            abortRef.current = null;
            void unlistenPromise.then(fn => fn()).catch(() => undefined);
        };
    }, [enabled, loadAndVerify, serverUrl]);

    useEffect(() => {
        if (!menuOpen) return undefined;
        const onDown = (e: PointerEvent): void => {
            if (!wrapRef.current?.contains(e.target as Node)) {
                setMenuOpen(false);
            }
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                setMenuOpen(false);
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [menuOpen]);

    if (!enabled) {
        return null;
    }

    const startSignIn = async (): Promise<void> => {
        if (signingIn) return;
        abortRef.current?.abort();
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        setSigningIn(true);
        try {
            const opts = await loginOptions(serverUrl);
            if (!opts.handoff) {
                throw new Error('当前协作服务端尚未开启客户端浏览器登录。');
            }
            const next = await performHandoffSignIn({
                baseUrl: serverUrl,
                openUrl: async url => { await openUrl(url); },
                signal: ctrl.signal
            });
            const saved: DesktopCollabSession = {
                serverUrl,
                token: next.token,
                profile: next.profile
            };
            await invoke('collab_auth_save', {session: saved});
            setSession(saved);
            onNotice(`已登录：${next.profile.name}`);
        } catch (err) {
            if (!ctrl.signal.aborted) {
                onNotice(`登录失败：${errorMessage(err)}`);
            }
        } finally {
            if (abortRef.current === ctrl) {
                abortRef.current = null;
            }
            setSigningIn(false);
        }
    };

    const cancelSignIn = (): void => {
        abortRef.current?.abort();
        abortRef.current = null;
        setSigningIn(false);
    };

    const signOut = async (): Promise<void> => {
        setMenuOpen(false);
        try {
            await invoke('collab_auth_clear');
            setSession(null);
            onNotice('已退出登录');
        } catch (err) {
            onNotice(`退出登录失败：${errorMessage(err)}`);
        }
    };

    return (
        <div className={`launcher-account${menuOpen ? ' is-open' : ''}`} ref={wrapRef}>
            {session ? (
                <>
                    <button
                        type="button"
                        className="account-pill is-signed"
                        aria-haspopup="menu"
                        aria-expanded={menuOpen}
                        title={session.profile.name}
                        onClick={() => setMenuOpen(v => !v)}
                    >
                        <span
                            className="account-avatar"
                            style={session.profile.avatar ? undefined : {background: avatarColour(session.profile.uid)}}
                        >
                            {session.profile.avatar
                                ? <img src={session.profile.avatar} alt="" />
                                : session.profile.name.slice(0, 1).toUpperCase()}
                        </span>
                        <span className="account-name">{session.profile.name}</span>
                        <svg className="account-caret" viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true">
                            <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                    </button>
                    {menuOpen ? (
                        <div className="account-menu" role="menu">
                            <div className="account-menu-head">
                                <b>{session.profile.name}</b>
                                <small>已登录，编辑器将自动共享协作账号</small>
                            </div>
                            <button
                                type="button"
                                role="menuitem"
                                className="account-menu-item is-danger"
                                onClick={() => { void signOut(); }}
                            >退出登录</button>
                        </div>
                    ) : null}
                </>
            ) : signingIn ? (
                <div className="account-waiting">
                    <span className="account-wait-dot" aria-hidden="true" />
                    <span>等待浏览器登录…</span>
                    <button type="button" className="account-cancel" onClick={cancelSignIn}>取消</button>
                </div>
            ) : (
                <button
                    type="button"
                    className="account-pill"
                    onClick={() => { void startSignIn(); }}
                >
                    <svg className="account-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
                        <circle cx="8" cy="5.5" r="2.7" stroke="currentColor" strokeWidth="1.4" />
                        <path d="M3 13.4c.7-2.4 2.6-3.7 5-3.7s4.3 1.3 5 3.7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    </svg>
                    <span>登录账号</span>
                </button>
            )}
        </div>
    );
};

export default LauncherAccount;
