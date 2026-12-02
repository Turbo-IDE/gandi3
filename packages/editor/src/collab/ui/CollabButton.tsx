import React, {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {LuUsers} from 'react-icons/lu';
import {engine} from '@/vm/engine';
import {bindFollowDock, currentFollow, goTo, onFollowChanged, startFollow, stopFollow} from '../follow';
import {collabActive, onCollabActive} from '../surfaces';
import {t, tm} from '@/i18n';
import {collabPresence, getCollabState, joinRoom, onCollabState} from '../session';
import {api, authRevision, onAuthChanged, signedIn} from '../client/api';
import type {Peer} from '../presence';
import {useDock} from '@/dock/DockContext';
import CollabPanel from './CollabPanel';
import './collab.css';

/**
 * 顶栏上的协作入口：没进协作时是一个按钮；进了之后是同步状态 + 在线的人。
 *
 * 地址栏带 `?invite=<token>` 打开时，登录后自动接受邀请并进入房间。
 */
const usePeers = (): Peer[] => {
    const state = useSyncExternalStore(onCollabState, getCollabState);
    // 在线状态是进房间最后一步才建好的：跟着"协作就绪"重新订阅
    const active = useSyncExternalStore(onCollabActive, collabActive);
    const [peers, setPeers] = useState<Peer[]>([]);
    useEffect(() => {
        const p = collabPresence();
        if (!p) {
            setPeers([]);
            return;
        }
        setPeers(p.getPeers());
        return p.onChange(() => setPeers(p.getPeers()));
    }, [state.room, state.status, active]);
    return peers;
};

const STATUS_TEXT: Record<string, string> = {
    connecting: tm('连接中'),
    syncing: tm('同步中'),
    synced: tm('已同步'),
    offline: tm('已离线，恢复连接后将自动合并'),
    closed: tm('已断开'),
    joining: tm('正在进入')
};

const CollabButton: React.FC = () => {
    const state = useSyncExternalStore(onCollabState, getCollabState);
    const peers = usePeers();
    const dock = useDock();
    const [isOpen, setOpen] = useState(false);
    const button = useRef<HTMLButtonElement>(null);
    const popup = useRef<HTMLDivElement>(null);
    const [position, setPosition] = useState({left: 8, top: 40});
    const place = (): void => {
        const rect = button.current?.getBoundingClientRect();
        if (rect) {
            setPosition({
                left: Math.max(8, Math.min(rect.right - 420, window.innerWidth - 428)),
                top: Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - 128))
            });
        }
    };
    const show = (): void => {
        place();
        setOpen(true);
    };
    useEffect(() => {
        if (!isOpen) return;
        const onPointer = (event: PointerEvent): void => {
            const target = event.target as Element;
            const inside = button.current?.contains(target) || popup.current?.contains(target) ||
                target.closest?.('.collab-dd-menu');
            if (!inside) {
                setOpen(false);
            }
        };
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') setOpen(false);
        };
        window.addEventListener('pointerdown', onPointer, true);
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', place);
        window.addEventListener('scroll', place, true);
        return () => {
            window.removeEventListener('pointerdown', onPointer, true);
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', place);
            window.removeEventListener('scroll', place, true);
        };
    }, [isOpen]);
    // 进协作时弹层会盖住加载层（上传进度就看不见了），先收起来
    useEffect(() => {
        if (state.joining) setOpen(false);
    }, [state.joining]);

    // 登录状态变了要重新看一遍邀请链接：没登录打开的链接，在面板里登录完就该自动进房间
    const auth = useSyncExternalStore(onAuthChanged, authRevision);
    // 邀请链接
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const token = params.get('invite');
        if (!token) {
            return;
        }
        if (!signedIn()) {
            show();
            return;
        }
        params.delete('invite');
        const url = new URL(location.href);
        url.search = params.toString();
        history.replaceState(null, '', url.toString());
        void api.acceptInvite(token).then(room => joinRoom(room)).catch(e => {
            console.warn('[collab] invite', e);
            show();
        });
        // 登录之后（auth 变了）再走一遍
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.room, auth]);

    const inRoom = !!state.room;
    const readOnly = inRoom && !state.perms.some(p => p.startsWith('edit.'));
    const follow = useSyncExternalStore(onFollowChanged, currentFollow);
    useEffect(() => {
        bindFollowDock(dock);
    }, [dock]);
    // 被跟随的人走了：自动取消（presence 里他的状态没了）
    useEffect(() => {
        if (follow && !peers.some(p => p.clientId === follow.clientId)) {
            stopFollow();
        }
    }, [follow, peers]);
    const [menu, setMenu] = useState<{peer: Peer; x: number; y: number} | null>(null);
    return (
        <>
            <button
                ref={button}
                type="button"
                className={`collab-bar${inRoom ? ' is-in' : ''}${isOpen ? ' is-on' : ''} is-${state.status}${state.fatal ? ' is-error' : ''}`}
                title={inRoom ? (STATUS_TEXT[state.status] ? t(STATUS_TEXT[state.status]) : t('协作')) : t('协作')}
                aria-haspopup="dialog"
                aria-expanded={isOpen}
                aria-controls="collab-popover"
                onClick={() => isOpen ? setOpen(false) : show()}
            >
                <LuUsers />
                {inRoom ? (
                    <>
                        <span className="collab-bar-dot" />
                        {readOnly ? <span className="collab-bar-tag">{t('只读')}</span> : null}
                    </>
                ) : null}
            </button>
            {isOpen ? createPortal(
                <div id="collab-popover" ref={popup} className="collab-popover"
                    style={{...position, maxHeight: window.innerHeight - position.top - 8}}
                    role="dialog" aria-label={t('协作')}>
                    <CollabPanel />
                </div>, document.body
            ) : null}
            {inRoom && peers.length ? (
                <span className="collab-peers">
                    {peers.slice(0, 5).map(p => (
                        <button
                            type="button"
                            key={p.clientId}
                            className={`collab-peer${follow?.clientId === p.clientId ? ' is-followed' : ''}`}
                            style={{background: p.colour}}
                            title={p.name}
                            onClick={e => {
                                const r = e.currentTarget.getBoundingClientRect();
                                setMenu({peer: p, x: r.left, y: r.bottom + 6});
                            }}
                        >{p.name.slice(0, 1)}</button>
                    ))}
                    {peers.length > 5 ? <span className="collab-peer is-more">+{peers.length - 5}</span> : null}
                </span>
            ) : null}
            {follow ? (
                <span className="collab-following">
                    {t('正在跟随 {name}', {name: follow.name})}
                    <button type="button" className="collab-link" onClick={() => stopFollow()}>{t('停止跟随')}</button>
                </span>
            ) : null}
            {menu ? (
                <PeerMenu
                    peer={menu.peer}
                    at={menu}
                    following={follow?.clientId === menu.peer.clientId}
                    onClose={() => setMenu(null)}
                />
            ) : null}
        </>
    );
};

/** 点头像弹出的菜单：跳到他那里 / 跟随他。 */
const PeerMenu: React.FC<{peer: Peer; at: {x: number; y: number}; following: boolean; onClose: () => void}> = ({
    peer, at, following, onClose
}) => {
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const onDown = (e: PointerEvent): void => {
            if (!box.current?.contains(e.target as Node)) {
                onClose();
            }
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [onClose]);
    const myId = collabPresence()?.clientId ?? -1;
    const where = peer.where;
    const target = where?.target ? engine.vm.runtime.getTargetById(where.target) : null;
    const place = target ? (target.isStage ? t('舞台') : target.getName()) : null;
    return createPortal(
        <div ref={box} className="collab-peer-menu" style={{left: Math.min(at.x, window.innerWidth - 220), top: at.y}}>
            <div className="collab-peer-menu-head">
                <span className="collab-peer" style={{background: peer.colour}}>{peer.name.slice(0, 1)}</span>
                <span className="collab-peer-menu-name">{peer.name}</span>
                {place ? <span className="collab-item-meta">{t('在 {place}', {place})}</span> : null}
            </div>
            <button
                type="button"
                className="collab-peer-menu-item"
                disabled={!where}
                onClick={() => {
                    onClose();
                    if (where) {
                        void goTo(where, {openPanels: true});
                    }
                }}
            >{t('跳转到对方位置')}</button>
            <button
                type="button"
                className="collab-peer-menu-item"
                // 他正在跟随我：再跟随他就是互相跟随，两边都会被对方拽着走
                disabled={!following && peer.following === myId}
                onClick={() => {
                    onClose();
                    if (following) {
                        stopFollow();
                    } else {
                        startFollow({clientId: peer.clientId, name: peer.name});
                    }
                }}
            >{following ? t('停止跟随') : t('跟随')}</button>
            <p className="collab-peer-menu-hint">
                {!following && peer.following === myId
                    ? t('{name} 正在跟随你，无法同时跟随对方。', {name: peer.name})
                    : t('跟随期间，布局将临时切换为对方的布局且无法调整，内容仍可编辑。')}
            </p>
        </div>,
        document.body
    );
};
export default CollabButton;
