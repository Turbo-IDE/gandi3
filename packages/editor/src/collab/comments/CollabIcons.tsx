/**
 * 顶栏右上角、协作按钮左边的三颗图标：评论（图钉）、聊天（气泡）、提醒（铃铛）。只在协作里出现。
 *
 * - 评论：弹层列出作品里的讨论串，点一条跳过去展开；底部「添加评论」进评论模式（和按 C 一样）。
 * - 聊天：开关左下角的悬浮聊天（ChatFloat）。
 * - 提醒：没看过的 @ 和回复，点一条跳过去并标为已读。
 *
 * 弹层不是 dock 窗口：随手看一眼、点外面或 Esc 就收起。
 */
import React, {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {t, tm} from '@/i18n';
import {getCollabState, onCollabState} from '../session';
import {goToThread, groupLabel, whereLabel} from './Comments';
import {blockMissing} from './blockTarget';
import {visibleText, type Thread} from './model';
import {
    type InboxItem, closeChat, getComments, inbox, involvesMe, isUnread, markInboxAllRead, markInboxRead, onComments,
    openChat, setPlacing, setShowResolved, unreadChat, unreadCount
} from './store';
import {Avatar, MessageText, canComment, goToAnchor, plainText, timeOf} from './ui';
import './comments.css';

type Filter = 'open' | 'mine' | 'all';
const FILTERS: {id: Filter; label: string}[] = [
    {id: 'open', label: tm('未解决')},
    {id: 'mine', label: tm('与我有关')},
    {id: 'all', label: tm('全部')}
];
let lastFilter: Filter = 'open';

const useComments = () => useSyncExternalStore(onComments, getComments);

const ICON = {
    comment: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 21c-1.2-1.6-6-6.2-6-10.5a6 6 0 0 1 12 0C18 14.8 13.2 19.4 12 21Z" />
            <path d="M9.5 10.5h5" />
        </svg>
    ),
    chat: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 12a8 7 0 1 1 3.4 5.7L4 19l1.1-3.1A6.7 6.7 0 0 1 4 12Z" />
        </svg>
    ),
    bell: (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15Z" />
            <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
        </svg>
    ),
    plus: <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>,
    eye: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
            <circle cx="12" cy="12" r="2.6" />
        </svg>
    ),
    eyeOff: (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 4l16 16" />
            <path d="M9.9 5.8A9.8 9.8 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.3 7.4A16.6 16.6 0 0 0 2.5 12S6 18.5 12 18.5c1.6 0 3-.4 4.2-1" />
        </svg>
    ),
    jump: <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8" /></svg>
};

/* ---- 弹层外壳：挂在按钮下面，点外面 / Esc 收起 ------------------------------------ */

const Popover: React.FC<{
    anchor: HTMLElement | null;
    width: number;
    label: string;
    className?: string;
    onClose: () => void;
    children: React.ReactNode;
}> = ({anchor, width, label, className, onClose, children}) => {
    const box = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{left: number; top: number}>({left: 8, top: 48});
    const close = useRef(onClose);
    close.current = onClose;
    useLayoutEffect(() => {
        const place = (): void => {
            const r = anchor?.getBoundingClientRect();
            if (!r) return;
            const w = Math.min(width, window.innerWidth - 16);
            setPos({
                left: Math.max(8, Math.min(r.right - w * 0.82, window.innerWidth - w - 8)),
                top: r.bottom + 6
            });
        };
        place();
        window.addEventListener('resize', place);
        return () => window.removeEventListener('resize', place);
    }, [anchor, width]);
    useEffect(() => {
        const onDown = (e: PointerEvent): void => {
            const el = e.target as Element;
            if (!box.current?.contains(el) && !anchor?.contains(el)) close.current();
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                close.current();
                anchor?.focus();
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [anchor]);
    return createPortal(
        <div ref={box} className={`gc-pop${className ? ` ${className}` : ''}`} role="dialog" aria-label={label}
            style={{left: pos.left, top: pos.top, width: Math.min(width, window.innerWidth - 16),
                maxHeight: `calc(100vh - ${pos.top + 12}px)`}}>
            {children}
        </div>,
        document.body
    );
};

/* ---- 评论列表 ------------------------------------------------------------------------ */

const lastAt = (th: Thread): number => Math.max(th.at, ...th.messages.map(m => m.at));

const CommentsPopover: React.FC<{anchor: HTMLElement | null; onClose: () => void}> = ({anchor, onClose}) => {
    const c = useComments();
    const perms = useSyncExternalStore(onCollabState, () => getCollabState().perms);
    const [filter, setFilterState] = useState<Filter>(lastFilter);
    const setFilter = (f: Filter): void => {
        lastFilter = f;
        setFilterState(f);
    };
    const openCount = c.threads.filter(th => !th.resolved).length;
    const list = c.threads
        .filter(th => (filter === 'all' ? true : filter === 'mine' ? involvesMe(th) : !th.resolved))
        .slice()
        .sort((a, b) => lastAt(b) - lastAt(a));
    const groups = new Map<string, Thread[]>();
    for (const th of list) {
        const where = groupLabel(th.anchor);
        groups.set(where, [...(groups.get(where) ?? []), th]);
    }
    return (
        <Popover anchor={anchor} width={360} label={t('评论')} className="gc-pop-comments" onClose={onClose}>
            <div className="gc-pop-head">
                <span className="gc-pop-title">{t('评论')}</span>
                <div className="gc-chips" role="tablist">
                    {FILTERS.map(f => (
                        <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} data-filter={f.id}
                            className={`gc-chip${filter === f.id ? ' is-on' : ''}`} onClick={() => setFilter(f.id)}>
                            {t(f.label)}
                            {f.id === 'open' && openCount ? <span className="gc-chip-n">{openCount}</span> : null}
                        </button>
                    ))}
                </div>
            </div>
            <div className="gc-pop-list">
                {!list.length ? (
                    <div className="gc-pop-empty">{c.threads.length ? t('没有符合条件的评论') : t('暂无评论')}</div>
                ) : [...groups].map(([where, threads]) => (
                    <div key={where} className="gc-group">
                        <div className="gc-group-title">{where}</div>
                        {threads.map(th => {
                            const alive = th.messages.filter(m => !m.deleted);
                            const replies = Math.max(0, alive.length - 1);
                            const first = th.messages[0];
                            return (
                                <button
                                    type="button"
                                    key={th.id}
                                    className={`gc-row${th.resolved ? ' is-resolved' : ''}${isUnread(th) ? ' is-unread' : ''}`}
                                    data-thread={th.id}
                                    title={whereLabel(th.anchor)}
                                    onClick={() => {
                                        onClose();
                                        void goToThread(th);
                                    }}
                                >
                                    <Avatar uid={th.author} name={first?.name ?? th.author} />
                                    <span className="gc-row-body">
                                        <span className="gc-row-head">
                                            <span className="gc-name">{first?.name ?? th.author}</span>
                                            <span className="gc-time">{timeOf(lastAt(th))}</span>
                                        </span>
                                        <MessageText text={visibleText(th) || t('这条消息已删除')} className="gc-row-text" />
                                        {replies > 0 || th.resolved ? (
                                            <span className="gc-row-meta">
                                                {replies > 0 ? t('{n} 条回复', {n: replies}) : null}
                                                {th.resolved ? <span className="gc-tag">{t('已解决')}</span> : null}
                                            </span>
                                        ) : null}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                ))}
            </div>
            <div className="gc-pop-foot">
                {canComment(perms) ? (
                    <>
                        <button type="button" className="gc-btn is-primary" onClick={() => {
                            onClose();
                            setPlacing(true);
                        }}>
                            {ICON.plus}
                            <span>{t('添加评论')}</span>
                        </button>
                        <span className="gc-kbd-hint">{t('按')}<kbd>C</kbd></span>
                    </>
                ) : null}
                <button type="button" className={`gc-icon gc-eye${c.showResolved ? ' is-on' : ''}`}
                    aria-pressed={c.showResolved} title={t('画面上显示已解决的')} aria-label={t('画面上显示已解决的')}
                    onClick={() => setShowResolved(!c.showResolved)}>
                    {c.showResolved ? ICON.eye : ICON.eyeOff}
                </button>
            </div>
        </Popover>
    );
};

/* ---- 提醒 ------------------------------------------------------------------------ */

const KIND_TEXT: Record<InboxItem['kind'], string> = {
    'mention': tm('在评论里提到你'),
    'reply': tm('回复了评论'),
    'chat-mention': tm('在聊天里提到你')
};

const InboxPopover: React.FC<{anchor: HTMLElement | null; onClose: () => void}> = ({anchor, onClose}) => {
    useComments();
    const items = inbox();
    const go = (item: InboxItem, jump: boolean): void => {
        markInboxRead(item);
        onClose();
        if (item.kind === 'chat-mention') {
            if (jump && item.message.where) {
                void goToAnchor(item.message.where);
            } else {
                openChat({message: item.message.id});
            }
        } else {
            void goToThread(item.thread);
        }
    };
    return (
        <Popover anchor={anchor} width={340} label={t('提醒')} className="gc-pop-inbox" onClose={onClose}>
            <div className="gc-pop-head">
                <span className="gc-pop-title">{t('提醒')}</span>
                {items.length ? (
                    <button type="button" className="gc-link gc-pop-action" onClick={() => markInboxAllRead()}>{t('全部已读')}</button>
                ) : null}
            </div>
            <div className="gc-pop-list">
                {!items.length ? <div className="gc-pop-empty">{t('没有新提醒')}</div> : items.map(item => {
                    const m = item.message;
                    const name = m.name ?? m.author;
                    const where = item.kind === 'chat-mention' ? item.message.where ?? null : item.thread.anchor;
                    const missing = where ? blockMissing(where) : false;
                    return (
                        <div key={item.key} role="button" tabIndex={0} className="gc-row gc-inbox-row" data-inbox={item.key}
                            onClick={() => go(item, false)}
                            onKeyDown={e => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    go(item, false);
                                }
                            }}>
                            <Avatar uid={m.author} name={name} />
                            <span className="gc-row-body">
                                <span className="gc-row-head">
                                    <span className="gc-name">{name}</span>
                                    <span className="gc-time">{t(KIND_TEXT[item.kind])} · {timeOf(m.at)}</span>
                                </span>
                                <span className="gc-row-text">{plainText(m.text)}</span>
                                {where ? (
                                    <button type="button" className="gc-where-link" disabled={missing}
                                        title={missing ? t('目标积木已删除') : undefined}
                                        onClick={e => {
                                            e.stopPropagation();
                                            go(item, true);
                                        }}>
                                        {ICON.jump}
                                        <span>{missing ? t('目标积木已删除') : whereLabel(where)}</span>
                                    </button>
                                ) : null}
                            </span>
                        </div>
                    );
                })}
            </div>
        </Popover>
    );
};

/* ---- 三颗图标 ------------------------------------------------------------------------ */

const Badge: React.FC<{n: number}> = ({n}) => (n > 0 ? <span className="gc-badge">{n > 99 ? '99+' : n}</span> : null);

const CollabIcons: React.FC = () => {
    const room = useSyncExternalStore(onCollabState, () => getCollabState().room);
    const c = useComments();
    const [open, setOpen] = useState<'comments' | 'inbox' | null>(null);
    const commentBtn = useRef<HTMLButtonElement>(null);
    const bellBtn = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (!room) setOpen(null);
    }, [room]);
    if (!room) {
        return null;
    }
    const newComments = unreadCount();
    const chatUnread = c.chatOpen ? 0 : unreadChat();
    const reminders = inbox().length;
    const toggle = (which: 'comments' | 'inbox'): void => setOpen(o => (o === which ? null : which));
    return (
        <div className="gc-topicons">
            <button ref={commentBtn} type="button" data-icon="comments"
                className={`app-icon-btn gc-topicon${open === 'comments' ? ' is-on' : ''}${c.placing ? ' is-active' : ''}`}
                title={t('评论（C）')} aria-label={t('评论')} aria-haspopup="dialog" aria-expanded={open === 'comments'}
                onClick={() => toggle('comments')}>
                {ICON.comment}
                {newComments ? <span className="gc-dot" /> : null}
            </button>
            <button type="button" data-icon="chat"
                className={`app-icon-btn gc-topicon${c.chatOpen ? ' is-on' : ''}`}
                title={t('聊天（Ctrl+M）')} aria-label={t('聊天')} aria-haspopup="dialog" aria-expanded={c.chatOpen}
                onClick={() => (getComments().chatOpen ? closeChat() : openChat())}>
                {ICON.chat}
                <Badge n={chatUnread} />
            </button>
            <button ref={bellBtn} type="button" data-icon="inbox"
                className={`app-icon-btn gc-topicon${open === 'inbox' ? ' is-on' : ''}`}
                title={t('提醒')} aria-label={t('提醒')} aria-haspopup="dialog" aria-expanded={open === 'inbox'}
                onClick={() => toggle('inbox')}>
                {ICON.bell}
                <Badge n={reminders} />
            </button>
            <span className="gc-topicons-sep" aria-hidden="true" />
            {open === 'comments' ? <CommentsPopover anchor={commentBtn.current} onClose={() => setOpen(null)} /> : null}
            {open === 'inbox' ? <InboxPopover anchor={bellBtn.current} onClose={() => setOpen(null)} /> : null}
        </div>
    );
};

export default CollabIcons;
