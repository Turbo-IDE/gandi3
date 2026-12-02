/**
 * 聊天：悬浮在编辑区左下角，平时是一颗胶囊，要说话时展开成半透明的面板。
 *
 * - 胶囊：在线的人（头像叠放）、「聊天」、未读数。别人发来新消息时，胶囊上方浮出一行消息卡，几秒后淡掉；
 *   自己发的不浮。点胶囊、点浮出来的那条、点顶栏的聊天图标都会展开。
 * - 展开：毛玻璃面板，后面的积木看得见；自己的消息靠右、强调色；越往上越淡。输入框失焦 8 秒后自动缩回胶囊，
 *   点 📌 固定就一直开着；Esc 收起。
 * - 拖胶囊或面板标题可以挪位置，记在这台浏览器上。
 *
 * 默认位置：停靠区里最大那一格（编辑区）的左下角，让开积木栏。停靠区最左下常是角色栏底部的名字 / 坐标
 * 输入框，右下角是工作区的缩放按钮，右上角常被舞台浮窗占着 —— 编辑区左下角在这几样之间，只压着画布。
 */
import React, {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {t} from '@/i18n';
import {useDockOptional} from '@/dock/DockContext';
import {collabPresence, collabProvider, getCollabState, onCollabState} from '../session';
import {collabActive, onCollabActive} from '../surfaces';
import {LOCAL} from '../sync/engine';
import {labelFor} from './Comments';
import {deleteChat, editChat, sendChat, type ChatMessage, type MessageQuote} from './chat';
import {MessageActions} from './MessageActions';
import {blockMissing, useBlockTargetChanges} from './blockTarget';
import {closeChat, getComments, markChatSeen, onChatArrived, onComments, openChat, unreadChat} from './store';
import {Avatar, Composer, MessageText, QuotePreview, canComment, goToAnchor, me} from './ui';
import './comments.css';

const POS_KEY = 'gandi3.chat.pos';
const PIN_KEY = 'gandi3.chat.pinned';
/** 输入框失焦多久后缩回胶囊 */
const IDLE_MS = 8000;
/** 浮出来的消息停多久 */
const FLOAT_MS = 6000;
const INSET = 16;

/** 相对停靠区左下角的偏移（胶囊 / 面板的左下角在哪） */
interface Pos {
    x: number;
    y: number;
}

const readJson = <T,>(key: string): T | null => {
    try {
        const raw = window.localStorage.getItem(key);
        return raw ? JSON.parse(raw) as T : null;
    } catch {
        return null;
    }
};
const writeJson = (key: string, value: unknown): void => {
    try {
        if (value === null) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // 记不住只是下次回到默认位置
    }
};

const dockRect = (): DOMRect => document.querySelector('.app-dock')?.getBoundingClientRect() ??
    new DOMRect(0, 0, window.innerWidth, window.innerHeight);

/** 默认位置：最大那一格停靠组的左下角，让开里面的积木栏 */
const defaultPos = (): Pos => {
    const root = dockRect();
    let best: DOMRect | null = null;
    for (const el of document.querySelectorAll<HTMLElement>('.dock-root .dock-group')) {
        if (el.closest('.dock-float')) continue;
        const r = el.getBoundingClientRect();
        if (r.width * r.height > (best ? best.width * best.height : 0)) best = r;
    }
    if (!best) {
        return {x: INSET, y: INSET};
    }
    let left = best.left;
    for (const el of document.querySelectorAll<HTMLElement>('.blocklyFlyout, .blocklyToolboxDiv')) {
        const r = el.getBoundingClientRect();
        const shown = r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
        // 同一格里、贴着底边的积木栏（内置积木栏）
        if (shown && r.left < best.left + best.width / 2 && r.right > left && r.bottom > best.bottom - 80 &&
            r.left >= best.left - 2 && r.right <= best.right) {
            left = r.right;
        }
    }
    // 底边留出工作区的横向滚动条
    return {x: Math.round(left - root.left + INSET), y: Math.round(root.bottom - best.bottom + INSET + 8)};
};

const clampPos = (p: Pos, w: number, h: number): Pos => {
    const root = dockRect();
    return {
        x: Math.max(4, Math.min(p.x, root.width - w - 4)),
        y: Math.max(4, Math.min(p.y, root.height - h - 4))
    };
};

/** 在线的人：我自己 + 房间里其他人（按人去重） */
const useOnline = (): {uid: string; name: string}[] => {
    const state = useSyncExternalStore(onCollabState, getCollabState);
    const active = useSyncExternalStore(onCollabActive, collabActive);
    const [peers, setPeers] = useState<{uid: string; name: string}[]>([]);
    useEffect(() => {
        const p = collabPresence();
        if (!p) {
            setPeers([]);
            return;
        }
        const pull = (): void => setPeers(p.getPeers().map(x => ({uid: x.uid, name: x.name})));
        pull();
        return p.onChange(pull);
    }, [state.room, state.status, active]);
    const self = me();
    const out: {uid: string; name: string}[] = self ? [self] : [];
    for (const p of peers) {
        if (!out.some(x => x.uid === p.uid)) out.push(p);
    }
    return out;
};

const Stack: React.FC<{people: {uid: string; name: string}[]}> = ({people}) => (
    <span className="gc-stack">
        {people.slice(0, 3).map(p => <Avatar key={p.uid} uid={p.uid} name={p.name} small />)}
    </span>
);

const hhmm = (at: number): string => new Date(at).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});

/* ---- 一条消息 ------------------------------------------------------------------------ */

const ChatRow: React.FC<{
    m: ChatMessage;
    grouped: boolean;
    flash: boolean;
    canWrite: boolean;
    onReply: (m: ChatMessage) => void;
}> = ({m, grouped, flash, canWrite, onReply}) => {
    const [editing, setEditing] = useState(false);
    const self = me();
    const mine = self?.uid === m.author;
    const name = m.name ?? m.author;
    const doc = collabProvider()?.doc;
    const where = m.where?.key && (!m.where.key.startsWith('blocks:') || m.where.block) ? m.where : null;
    return (
        <div className={`gc-cmsg${mine ? ' is-mine' : ''}${grouped ? ' is-grouped' : ''}${flash ? ' is-flash' : ''}`} data-chat={m.id}>
            {mine ? null : grouped ? <span className="gc-avatar-gap is-small" /> : <Avatar uid={m.author} name={name} small />}
            <div className="gc-msg-body">
                {!mine && !grouped ? (
                    <div className="gc-msg-head">
                        <span className="gc-name">{name}</span>
                        <span className="gc-time">{hhmm(m.at)}</span>
                    </div>
                ) : null}
                <div className="gc-chat-message-line">
                    {editing ? (
                        <Composer placeholder="" initial={m.text} autoFocus compact submitLabel={t('保存')}
                            onCancel={() => setEditing(false)}
                            onSubmit={text => {
                                if (doc && self) editChat(doc, m.id, self, text, LOCAL);
                                setEditing(false);
                            }} />
                    ) : (
                        <div className="gc-chat-bubble">
                            {m.quote && !m.deleted ? <QuotePreview quote={m.quote} /> : null}
                            {m.deleted
                                ? <span className="gc-text is-deleted">{t('这条消息已删除')}</span>
                                : <MessageText text={m.text} />}
                            {m.edited && !m.deleted ? <span className="gc-edited">{t('已编辑')}</span> : null}
                        </div>
                    )}
                    {!editing ? (
                        <MessageActions at={m.at}
                            onReply={canWrite && !m.deleted ? () => onReply(m) : undefined}
                            jump={where ? {label: labelFor(where), disabled: blockMissing(where), onClick: () => void goToAnchor(where)} : undefined}
                            onEdit={mine && canWrite && !m.deleted ? () => setEditing(true) : undefined}
                            onDelete={mine && canWrite && !m.deleted ? () => { if (doc && self) deleteChat(doc, m.id, self, LOCAL); } : undefined} />
                    ) : null}
                </div>
            </div>
        </div>
    );
};

/* ---- 展开的面板 ------------------------------------------------------------------------ */

const ChatPanel: React.FC<{
    people: {uid: string; name: string}[];
    pinned: boolean;
    onPin: () => void;
    onDragStart: (e: React.PointerEvent) => void;
}> = ({people, pinned, onPin, onDragStart}) => {
    useBlockTargetChanges();
    const c = useSyncExternalStore(onComments, getComments);
    const perms = useSyncExternalStore(onCollabState, () => getCollabState().perms);
    const canWrite = canComment(perms);
    const list = useRef<HTMLDivElement>(null);
    const stick = useRef(true);
    const [replyTo, setReplyTo] = useState<{uid: string; name: string; request: number; quote: MessageQuote} | null>(null);
    const replyRequest = useRef(0);
    const [flash, setFlash] = useState<string | null>(null);
    const self = me();
    useLayoutEffect(() => {
        const el = list.current;
        if (el && stick.current) el.scrollTop = el.scrollHeight;
    }, [c.chat.length]);
    useEffect(() => {
        // 在历史中向上翻或浏览器在后台时，新消息不能被开着的面板自动读掉。
        const markVisible = (): void => {
            if (stick.current && document.visibilityState === 'visible') markChatSeen();
        };
        markVisible();
        document.addEventListener('visibilitychange', markVisible);
        return () => document.removeEventListener('visibilitychange', markVisible);
    }, [c.chat.length]);
    // 从提醒里点进来：滚到那一条，闪一下
    useEffect(() => {
        const id = c.chatFocus.message;
        if (!id) return;
        const el = list.current?.querySelector<HTMLElement>(`[data-chat="${CSS.escape(id)}"]`);
        if (!el) return;
        el.scrollIntoView({block: 'center'});
        setFlash(id);
        const timer = window.setTimeout(() => setFlash(null), 1600);
        return () => window.clearTimeout(timer);
    }, [c.chatFocus]);
    return (
        <div className="gc-chat-panel" role="dialog" aria-label={t('聊天')}>
            <div className="gc-chat-head" onPointerDown={onDragStart}>
                <span className="gc-chat-title">{t('聊天')}</span>
                <Stack people={people} />
                <span className="gc-chat-online">{t('{n} 人在线', {n: people.length})}</span>
                <span className="gc-chat-head-tools">
                    <button type="button" className={`gc-icon gc-chat-pin${pinned ? ' is-on' : ''}`} aria-pressed={pinned}
                        title={pinned ? t('取消固定') : t('固定展开')} aria-label={pinned ? t('取消固定') : t('固定展开')}
                        onPointerDown={e => e.stopPropagation()} onClick={onPin}>
                        <svg viewBox="0 0 24 24" width="15" height="15" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="M9 4h6l-1 5 3 3H7l3-3Z" />
                            <path d="M12 12v8" fill="none" />
                        </svg>
                    </button>
                    <button type="button" className="gc-icon" title={t('收起')} aria-label={t('收起')}
                        onPointerDown={e => e.stopPropagation()} onClick={() => closeChat()}>
                        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                    </button>
                </span>
            </div>
            <div ref={list} className="gc-chat-list" onScroll={e => {
                const el = e.currentTarget;
                stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
                if (stick.current && document.visibilityState === 'visible') markChatSeen();
            }}>
                {!c.chat.length ? <div className="gc-chat-empty">{t('暂无消息')}</div> : c.chat.map((m, i) => {
                    const prev = c.chat[i - 1];
                    const grouped = !!prev && prev.author === m.author && m.at - prev.at < 120_000;
                    return (
                        <ChatRow key={m.id} m={m} grouped={grouped} flash={flash === m.id} canWrite={canWrite}
                            onReply={x => setReplyTo({
                                uid: x.author, name: x.name ?? x.author, request: ++replyRequest.current,
                                quote: {id: x.id, author: x.author, name: x.name ?? x.author, text: x.text}
                            })} />
                    );
                })}
            </div>
            {canWrite ? (
                <Composer
                    placeholder={t('发消息，@ 提到成员')}
                    replyTo={replyTo}
                    submitLabel={t('发送')}
                    compact
                    focusRequest={{rev: c.chatFocus.rev, text: c.chatFocus.draft}}
                    onCancel={() => closeChat()}
                    onSubmit={(text, quote) => {
                        const doc = collabProvider()?.doc;
                        if (doc && self) {
                            stick.current = true;
                            sendChat(doc, self, text, null, LOCAL, quote);
                        }
                    }}
                />
            ) : <div className="gc-hint is-block">{t('你没有评论权限')}</div>}
        </div>
    );
};

/* ---- 总装 ------------------------------------------------------------------------ */

interface Floating {
    id: string;
    message: ChatMessage;
    leaving: boolean;
}

const ChatFloat: React.FC = () => {
    const room = useSyncExternalStore(onCollabState, () => getCollabState().room);
    // 进入协作要等作品换好（期间盖着加载画面）：进完了才出来，不然胶囊浮在加载画面上
    const active = useSyncExternalStore(onCollabActive, collabActive);
    const c = useSyncExternalStore(onComments, getComments);
    const dock = useDockOptional();
    const people = useOnline();
    const box = useRef<HTMLDivElement>(null);
    const [custom, setCustom] = useState<Pos | null>(() => readJson<Pos>(POS_KEY));
    const [pinned, setPinned] = useState<boolean>(() => readJson<boolean>(PIN_KEY) === true);
    const [, relayout] = useState(0);
    const [floats, setFloats] = useState<Floating[]>([]);
    const [drag, setDrag] = useState<Pos | null>(null);
    const hovering = useRef(false);

    // 窗口大小、停靠区摆法变了，默认位置跟着重算
    useEffect(() => {
        const on = (): void => relayout(n => n + 1);
        window.addEventListener('resize', on);
        const root = document.querySelector('.app-dock');
        const ro = root ? new ResizeObserver(on) : null;
        if (root) ro!.observe(root);
        return () => {
            window.removeEventListener('resize', on);
            ro?.disconnect();
        };
    }, []);
    useEffect(() => {
        const id = requestAnimationFrame(() => relayout(n => n + 1));
        return () => cancelAnimationFrame(id);
    }, [dock?.layout, c.chatOpen]);

    // 新消息从胶囊上方浮出来；展开着的时候直接看面板
    useEffect(() => onChatArrived(m => {
        if (getComments().chatOpen) return;
        setFloats(list => [...list.filter(x => x.id !== m.id).slice(-2), {id: m.id, message: m, leaving: false}]);
        window.setTimeout(() => setFloats(list => list.map(x => (x.id === m.id ? {...x, leaving: true} : x))), FLOAT_MS - 500);
        window.setTimeout(() => setFloats(list => list.filter(x => x.id !== m.id)), FLOAT_MS);
    }), []);
    useEffect(() => {
        if (c.chatOpen) setFloats([]);
    }, [c.chatOpen]);
    useEffect(() => {
        if (!room) setFloats([]);
    }, [room]);

    // 失焦一会儿自动缩回（固定了、鼠标还停在上面、焦点还在里面都不收）
    const idle = useRef(0);
    const armIdle = (): void => {
        window.clearTimeout(idle.current);
        idle.current = window.setTimeout(function check() {
            const el = box.current;
            if (!getComments().chatOpen || pinnedRef.current) return;
            if (hovering.current || (el && el.contains(document.activeElement)) || el?.querySelector('.gc-mention-list')) {
                idle.current = window.setTimeout(check, IDLE_MS);
                return;
            }
            closeChat();
        }, IDLE_MS);
    };
    const pinnedRef = useRef(pinned);
    pinnedRef.current = pinned;
    useEffect(() => {
        if (c.chatOpen && !pinned) armIdle();
        return () => window.clearTimeout(idle.current);
    }, [c.chatOpen, pinned]);

    // Esc 收起（焦点在面板里时；@ 列表开着时先关列表，由输入框自己处理）
    useEffect(() => {
        if (!c.chatOpen) return;
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape' && box.current?.contains(document.activeElement) && !box.current.querySelector('.gc-mention-list')) {
                closeChat();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [c.chatOpen]);

    if (!room || !active) {
        return null;
    }

    const size = {w: box.current?.offsetWidth ?? 200, h: box.current?.offsetHeight ?? 40};
    const pos = clampPos(drag ?? custom ?? defaultPos(), size.w, size.h);
    const root = dockRect();
    const style: React.CSSProperties = {left: root.left + pos.x, bottom: window.innerHeight - root.bottom + pos.y};

    /** 拖动：挪超过 4 像素才算拖，否则当点击 */
    const startDrag = (e: React.PointerEvent, onClick?: () => void): void => {
        if (e.button !== 0) return;
        const start = {x: e.clientX, y: e.clientY};
        const from = pos;
        let moved = false;
        const onMove = (ev: PointerEvent): void => {
            const dx = ev.clientX - start.x;
            const dy = ev.clientY - start.y;
            if (!moved && Math.hypot(dx, dy) < 4) return;
            moved = true;
            setDrag({x: from.x + dx, y: from.y - dy});
        };
        const onUp = (ev: PointerEvent): void => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            if (!moved) {
                setDrag(null);
                onClick?.();
                return;
            }
            const next = clampPos({x: from.x + ev.clientX - start.x, y: from.y - (ev.clientY - start.y)},
                box.current?.offsetWidth ?? 200, box.current?.offsetHeight ?? 40);
            setDrag(null);
            setCustom(next);
            writeJson(POS_KEY, next);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
    };

    const unread = unreadChat();
    return createPortal(
        <div ref={box} className={`gc-chat${c.chatOpen ? ' is-open' : ''}${drag ? ' is-dragging' : ''}`} style={style}
            onPointerEnter={() => { hovering.current = true; }}
            onPointerLeave={() => { hovering.current = false; }}
            onBlur={e => {
                if (c.chatOpen && !pinned && !box.current?.contains(e.relatedTarget as Node)) armIdle();
            }}>
            {c.chatOpen ? (
                <ChatPanel people={people} pinned={pinned} onDragStart={e => startDrag(e)} onPin={() => {
                    setPinned(!pinned);
                    writeJson(PIN_KEY, !pinned || null);
                }} />
            ) : (
                <>
                    {floats.length ? (
                        <div className="gc-floats" aria-live="polite">
                            {floats.map(f => (
                                <button key={f.id} type="button" className={`gc-float${f.leaving ? ' is-leaving' : ''}`}
                                    onClick={() => openChat({message: f.id})}>
                                    <Avatar uid={f.message.author} name={f.message.name ?? f.message.author} small />
                                    <span className="gc-float-text">
                                        <b>{f.message.name ?? f.message.author}</b>{' '}
                                        <MessageText text={f.message.text} className="gc-float-body" />
                                    </span>
                                </button>
                            ))}
                        </div>
                    ) : null}
                    <button type="button" className="gc-pill" title={t('聊天（Ctrl+M）')}
                        aria-label={unread ? t('聊天，{n} 条未读', {n: unread}) : t('聊天')}
                        onPointerDown={e => startDrag(e, () => openChat())}
                        onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                openChat();
                            }
                        }}>
                        <Stack people={people} />
                        <span className="gc-pill-label">{t('聊天')}</span>
                        {unread ? <span className="gc-badge is-inline">{unread > 99 ? '99+' : unread}</span> : null}
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6" /></svg>
                    </button>
                </>
            )}
        </div>,
        document.body
    );
};

// 没有 props：挂在 CommentsLayer 下面，别跟着它每次跟图钉位置重画
export default React.memo(ChatFloat);
