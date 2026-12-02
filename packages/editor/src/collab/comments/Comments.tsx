/**
 * 评论的界面：画面上的图钉层、点开的讨论串浮卡、评论模式下的落点、Ctrl+M 快速消息、评论里被 @ 的通知，
 * 以及左下角的悬浮聊天（ChatFloat）。顶栏右上角的三颗图标和它们的弹层在 CollabIcons。
 *
 * 一个组件挂在 App 顶层（CommentsLayer），用 portal 把图钉画进每个画面的宿主元素里（和协作指针同一个
 * 宿主，见 collab/cursors 的指针层）。详情和草稿也留在宿主内，跟随 dock 移动并受它裁剪；只有全局提醒、
 * 快速消息和聊天 portal 到 body。图钉的位置跟着画面的视口算：画面缩放、滚动、积木被拖走都跟得上。
 */
import React, {useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {t} from '@/i18n';
import {onThemeApplied} from '@/themes/apply';
import {blockMissing, blockDisplayText, useBlockTargetChanges} from './blockTarget';
import {collabPresence, collabProvider, getCollabState, onCollabState} from '../session';
import {LOCAL} from '../sync/engine';
import {allSurfaces, onSurfacesChanged, type Surface} from '../surfaces';
import {anchorAt, anchorPoint, pinPosition, surfacesFor} from './anchor';
import {sendChat, type MessageQuote} from './chat';
import {MessageActions} from './MessageActions';
import {playNoticeSound, unlockNoticeSound} from './noticeSound';
import {
    Anchor, Message, Thread, deleteMessage, editMessage, moveThread,
    openThread as openThreadInDoc, reply, setResolved
} from './model';
import {
    Notice, getComments, isUnread, markSeen, markUnread, onCommentNotice, onComments, openChat, openThread,
    setDraft, setPlacing
} from './store';
import {
    Avatar, Composer, MentionList, MessageText, QuotePreview, canComment, colourOf, goToAnchor, me, plainText,
    timeOf, useMembers, useMentionPicker, usePerms
} from './ui';
import ChatFloat from './ChatFloat';
import './comments.css';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export {canComment, colourOf};

const useComments = () => useSyncExternalStore(onComments, getComments);

/* ---- 一条消息 ------------------------------------------------------------------------ */

const MessageRow: React.FC<{thread: Thread; msg: Message; first: boolean; canWrite: boolean; onReply: (msg: Message) => void}> = ({thread, msg, first, canWrite, onReply}) => {
    const [editing, setEditing] = useState(false);
    const doc = collabProvider()?.doc;
    const self = me();
    const mine = !!self && msg.author === self.uid;
    const name = msg.name ?? msg.author;
    return (
        <div className={`gc-msg${first ? ' is-first' : ''}`} data-msg={msg.id}>
            <Avatar uid={msg.author} name={name} />
            <div className="gc-msg-body">
                <div className="gc-msg-head">
                    <span className="gc-name">{name}</span>
                    <span className="gc-time" title={new Date(msg.at).toLocaleString()}>{timeOf(msg.at)}</span>
                    {msg.edited && !msg.deleted ? <span className="gc-time">{t('已编辑')}</span> : null}
                    <MessageActions
                        onReply={!msg.deleted && canWrite && !editing ? () => onReply(msg) : undefined}
                        jump={{label: labelFor(thread.anchor), disabled: blockMissing(thread.anchor), onClick: () => void goToAnchor(thread.anchor)}}
                        onEdit={mine && !msg.deleted && canWrite && !editing ? () => setEditing(true) : undefined}
                        onDelete={mine && !msg.deleted && canWrite && !editing ? () => { if (doc && self) deleteMessage(doc, thread.id, msg.id, self, LOCAL); } : undefined} />
                </div>
                {msg.deleted ? (
                    <span className="gc-text is-deleted">{t('这条消息已删除')}</span>
                ) : editing ? (
                    <Composer
                        placeholder=""
                        initial={msg.text}
                        autoFocus
                        compact
                        submitLabel={t('保存')}
                        onCancel={() => setEditing(false)}
                        onSubmit={text => {
                            if (doc && self) {
                                editMessage(doc, thread.id, msg.id, self, text, LOCAL);
                            }
                            setEditing(false);
                        }}
                    />
                ) : (
                    <>{msg.quote ? <QuotePreview quote={msg.quote} /> : null}<MessageText text={msg.text} /></>
                )}
            </div>
        </div>
    );
};

/* ---- 讨论串浮卡 ------------------------------------------------------------------------ */

const THREAD_W = 336;

const placeCard = (x: number, y: number, h: number, host: HTMLElement): React.CSSProperties => host.dataset.workspace === 'true' ? {
    left: x + 18, top: y - 12, width: THREAD_W, maxHeight: 540
} : ({
    left: Math.max(4, Math.min(x + 18, host.clientWidth - THREAD_W - 8)),
    top: Math.max(4, Math.min(y - 12, host.clientHeight - h - 8)),
    width: Math.min(THREAD_W, Math.max(0, host.clientWidth - 8)),
    maxHeight: Math.min(540, Math.max(0, host.clientHeight - 8))
});

/**
 * 只响应所属画面内的外部点击，其他 dock 页面、舞台与顶栏不影响当前详情或草稿。
 * 捕获阶段听，免得被画面自己的处理拦掉；图钉和评论操作自己管理开合。
 */
const useClickAway = (ref: React.RefObject<HTMLElement>, host: HTMLElement, onAway: () => void): void => {
    const cb = useRef(onAway);
    cb.current = onAway;
    useEffect(() => {
        let press: {id: number; x: number; y: number; moved: boolean} | null = null;
        const eligible = (el: Element): boolean => !!(host.closest('.blocks-host') ?? host.parentElement)?.contains(el) &&
            !ref.current?.contains(el) && !el.closest?.('.gc-pin, .gc-banner, .gc-pop, .gc-chat, .gc-topicons, .gc-mention-list, .gc-quick');
        const onDown = (e: PointerEvent): void => {
            press = e.button === 0 && eligible(e.target as Element)
                ? {id: e.pointerId, x: e.clientX, y: e.clientY, moved: false} : null;
        };
        const onMove = (e: PointerEvent): void => {
            if (press?.id === e.pointerId && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4) press.moved = true;
        };
        const onUp = (e: PointerEvent): void => {
            onMove(e);
            if (press?.id === e.pointerId && !press.moved && eligible(e.target as Element)) cb.current();
            press = null;
        };
        const cancel = (): void => { press = null; };
        const id = requestAnimationFrame(() => {
            window.addEventListener('pointerdown', onDown, true);
            window.addEventListener('pointermove', onMove, true);
            window.addEventListener('pointerup', onUp, true);
            window.addEventListener('pointercancel', cancel, true);
        });
        return () => {
            cancelAnimationFrame(id);
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('pointermove', onMove, true);
            window.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('pointercancel', cancel, true);
        };
    }, [ref, host]);
};

const ICON = {
    check: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>,
    reopen: <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 12a8 8 0 1 0 3-6.2M4 4v4h4" /></svg>,
    more: <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>,
    close: <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
};

/** 讨论串标题栏的 ⋯：不常用的几件事收在这里 */
const ThreadMore: React.FC<{thread: Thread}> = ({thread}) => {
    const [open, setOpen] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const away = (e: PointerEvent): void => {
            if (!box.current?.contains(e.target as Node)) setOpen(false);
        };
        const esc = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                setOpen(false);
            }
        };
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', esc, true);
        return () => {
            window.removeEventListener('pointerdown', away, true);
            window.removeEventListener('keydown', esc, true);
        };
    }, [open]);
    const missing = blockMissing(thread.anchor);
    return (
        <div ref={box} className="gc-more">
            <button type="button" className={`gc-icon${open ? ' is-on' : ''}`} title={t('更多')} aria-label={t('更多')}
                aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)}>{ICON.more}</button>
            {open ? (
                <div className="gc-menu" role="menu">
                    <button type="button" role="menuitem" disabled={missing}
                        title={missing ? t('目标积木已删除') : undefined}
                        onClick={() => {
                            setOpen(false);
                            void goToAnchor(thread.anchor);
                        }}>{t('跳到位置')}</button>
                    <button type="button" role="menuitem" onClick={() => {
                        setOpen(false);
                        openThread(null);
                        markUnread(thread.id);
                    }}>{t('标为未读')}</button>
                </div>
            ) : null}
        </div>
    );
};

const ThreadCard: React.FC<{thread: Thread; at: {x: number; y: number}; host: HTMLElement}> = ({thread, at, host}) => {
    useBlockTargetChanges();
    const perms = usePerms();
    const canWrite = canComment(perms);
    const doc = collabProvider()?.doc;
    const self = me();
    const card = useRef<HTMLDivElement>(null);
    const [h, setH] = useState(200);
    const [replyTo, setReplyTo] = useState<{uid: string; name: string; request: number; quote: MessageQuote} | null>(null);
    const replyRequest = useRef(0);
    const messages = useRef<HTMLDivElement>(null);
    const stickToBottom = useRef(true);
    // 新挂载的详情从最新消息开始；只有用户离开底部后才停止跟随。
    useLayoutEffect(() => {
        const el = messages.current;
        if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
    }, [thread.messages, replyTo]);
    useLayoutEffect(() => {
        setH(card.current?.offsetHeight ?? 200);
    });
    useEffect(() => {
        markSeen(thread.id);
    }, [thread.id, thread.messages.length]);
    useClickAway(card, host, () => openThread(null));
    const pos = placeCard(at.x, at.y, h, host);
    const resolvedBy = thread.resolved ? (thread.messages.find(m => m.author === thread.resolved!.by)?.name ?? thread.resolved.by) : null;
    const where = whereLabel(thread.anchor);
    return createPortal(
        <div ref={card} className={`gc-card${thread.resolved ? ' is-resolved' : ''}`} style={pos} data-thread={thread.id}
            onPointerDown={e => e.stopPropagation()} role="dialog" aria-label={where}>
            <div className="gc-card-head">
                <span className="gc-card-where" title={where}>{where}</span>
                {canWrite ? (
                    <button
                        type="button"
                        className={`gc-icon gc-resolve${thread.resolved ? ' is-done' : ''}`}
                        onClick={() => doc && self && setResolved(doc, thread.id, self, !thread.resolved, LOCAL)}
                        title={thread.resolved ? t('重新打开') : t('标为已解决')}
                        aria-label={thread.resolved ? t('重新打开') : t('标为已解决')}
                    >{thread.resolved ? ICON.reopen : ICON.check}</button>
                ) : null}
                <ThreadMore thread={thread} />
                <button type="button" className="gc-icon" title={t('关闭')} aria-label={t('关闭')} onClick={() => openThread(null)}>
                    {ICON.close}
                </button>
            </div>
            {thread.resolved ? <div className="gc-resolved-note">{t('{name} 标为已解决', {name: resolvedBy ?? ''})}</div> : null}
            <div className="gc-msgs" ref={messages} onScroll={e => {
                const el = e.currentTarget;
                stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
            }}>
                {thread.messages.map((m, i) => <MessageRow key={m.id} thread={thread} msg={m} first={i === 0} canWrite={canWrite}
                    onReply={msg => setReplyTo({uid: msg.author, name: msg.name ?? msg.author, request: ++replyRequest.current, quote: {id: msg.id, author: msg.author, name: msg.name ?? msg.author, text: msg.text}})} />)}
            </div>
            {canWrite ? (
                <Composer
                    placeholder={t('回复，@ 提到成员')}
                    replyTo={replyTo}
                    compact
                    submitLabel={t('回复')}
                    onSubmit={(text, quote) => doc && self && reply(doc, thread.id, self, text, LOCAL, quote)}
                    onCancel={() => openThread(null)}
                />
            ) : <div className="gc-hint is-block">{t('你没有评论权限')}</div>}
        </div>,
        host
    );
};

const DraftCard: React.FC<{anchor: Anchor; at: {x: number; y: number}; host: HTMLElement}> = ({anchor, at, host}) => {
    const doc = collabProvider()?.doc;
    const card = useRef<HTMLDivElement>(null);
    const pos = placeCard(at.x, at.y, 60, host);
    useClickAway(card, host, () => setDraft(null));
    return createPortal(
        <div ref={card} className="gc-card is-draft" style={pos} onPointerDown={e => e.stopPropagation()}
            role="dialog" aria-label={whereLabel(anchor)}>
            <Composer
                placeholder={t('写评论，@ 提到成员')}
                autoFocus
                compact
                submitLabel={t('发表')}
                onCancel={() => setDraft(null)}
                onSubmit={text => {
                    const self = me();
                    if (!doc || !self) {
                        return;
                    }
                    const id = openThreadInDoc(doc, self, anchor, text, LOCAL);
                    setDraft(null);
                    openThread(id);
                }}
            />
        </div>,
        host
    );
};

/* ---- 图钉 ------------------------------------------------------------------------------ */

const Pin: React.FC<{thread: Thread; left: number; top: number; lost?: boolean; active: boolean}> = ({thread, left, top, lost, active}) => {
    const first = thread.messages[0];
    const unread = isUnread(thread);
    const count = thread.messages.filter(m => !m.deleted).length;
    const self = me();
    const [drag, setDrag] = useState<{dx: number; dy: number} | null>(null);
    return (
        <button
            type="button"
            className={`gc-pin${active ? ' is-active' : ''}${thread.resolved ? ' is-resolved' : ''}${lost ? ' is-lost' : ''}${unread ? ' is-unread' : ''}${drag ? ' is-dragging' : ''}`}
            style={{left: left + (drag?.dx ?? 0), top: top + (drag?.dy ?? 0), ['--pin' as string]: colourOf(thread.author)}}
            data-thread={thread.id}
            title={lost ? t('所在的积木已不在这里') : (first?.deleted ? '' : plainText(first?.text ?? '').slice(0, 80))}
            onPointerDown={e => {
                e.stopPropagation();
                // 自己开的图钉可以拖着挪位置；别人的只能点开
                if (!self || thread.author !== self.uid || e.button !== 0) {
                    return;
                }
                const start = {x: e.clientX, y: e.clientY};
                let moved = false;
                const onMove = (ev: PointerEvent): void => {
                    const dx = ev.clientX - start.x;
                    const dy = ev.clientY - start.y;
                    if (!moved && Math.hypot(dx, dy) < 4) {
                        return;
                    }
                    moved = true;
                    setDrag({dx, dy});
                };
                const onUp = (ev: PointerEvent): void => {
                    window.removeEventListener('pointermove', onMove);
                    window.removeEventListener('pointerup', onUp);
                    setDrag(null);
                    if (!moved) {
                        return;
                    }
                    const next = anchorAt(ev.clientX, ev.clientY);
                    const doc = collabProvider()?.doc;
                    if (next && doc) {
                        moveThread(doc, thread.id, self, {...next, label: labelFor(next)}, LOCAL);
                    }
                    (e.target as HTMLElement).dataset.dragged = '1';
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
            }}
            onClick={e => {
                e.stopPropagation();
                const el = e.currentTarget as HTMLElement;
                if (el.dataset.dragged) {
                    delete el.dataset.dragged;
                    return;
                }
                openThread(getComments().open === thread.id ? null : thread.id);
            }}
        >
            <span className="gc-pin-letter">{(first?.name ?? thread.author).slice(0, 1)}</span>
            {count > 1 ? <span className="gc-pin-count">{count}</span> : null}
        </button>
    );
};

/** 一个画面上的图钉层（portal 进画面的宿主） */
const SurfacePins: React.FC<{surface: Surface; threads: Thread[]; open: string | null; tick: number}> = ({surface, threads, open}) => {
    const layer = useMemo(() => {
        const el = document.createElement('div');
        el.className = 'gc-pin-layer';
        return el;
    }, []);
    const ws = (surface as Surface & {ws?: Any}).ws;
    const pinLayer = useMemo(() => document.createElement('div'), []);
    useLayoutEffect(() => {
        if (ws?.getCanvas?.()) {
            // 工作区内的独立 HTML 图钉层盖过文本 canvas；画布属性变化在绘制前同步，
            // 不经过 React/rAF。仅变换锚点坐标，按钮本身保持 CSS 像素大小。
            pinLayer.className = 'gc-workspace-pins';
            pinLayer.style.cssText = 'position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:144';
            surface.host.appendChild(pinLayer);
            const sync = (): void => {
                const box = surface.host.getBoundingClientRect();
                const matrix = ws.getCanvas()?.getScreenCTM?.();
                if (!matrix) return;
                for (const el of pinLayer.querySelectorAll<HTMLElement>('[data-anchor-x]')) {
                    const x = Number(el.dataset.anchorX), y = Number(el.dataset.anchorY);
                    el.style.left = `${matrix.a * x + matrix.c * y + matrix.e - box.left}px`;
                    el.style.top = `${matrix.b * x + matrix.d * y + matrix.f - box.top}px`;
                }
            };
            const observer = new MutationObserver(sync);
            observer.observe(ws.getCanvas(), {attributes: true, attributeFilter: ['transform', 'style']});
            observer.observe(pinLayer, {childList: true, subtree: true, attributes: true, attributeFilter: ['data-anchor-x', 'data-anchor-y']});
            // 拖动开始后画布会被移入另一棵 DOM；不能只监听挂载时的祖先。
            // 拖动/缩放预览实际更新的是这层 HTML 的 transform。
            const injection = ws.getInjectionDiv?.() ?? surface.host;
            for (const drag of injection.querySelectorAll('.blocklyWsDragSurface, .blocklyWsDragSurfaceInner, .blocklyWsDragSurfaceSvg')) {
                observer.observe(drag, {attributes: true, childList: true, attributeFilter: ['transform', 'style']});
            }
            let parent = ws.getCanvas().parentElement;
            while (parent && surface.host.contains(parent)) {
                observer.observe(parent, {attributes: true, attributeFilter: ['transform', 'style']});
                parent = parent.parentElement;
            }
            const resize = new ResizeObserver(sync);
            resize.observe(surface.host);
            sync();
            return () => { observer.disconnect(); resize.disconnect(); pinLayer.remove(); };
        }
    }, [surface.host, ws, pinLayer]);
    useLayoutEffect(() => {
        if (getComputedStyle(surface.host).position === 'static') {
            surface.host.style.position = 'relative';
        }
        const isolation = surface.host.style.isolation;
        surface.host.style.isolation = 'isolate';
        surface.host.appendChild(layer);
        return () => {
            layer.remove();
            surface.host.style.isolation = isolation;
        };
    }, [surface.host, layer, ws]);
    const position = (anchor: Anchor) => {
        if (!ws) return pinPosition(surface, anchor);
        const p = anchorPoint(surface, anchor);
        return {left: p.x, top: p.y, lost: p.lost};
    };
    const pins: React.ReactNode[] = [];
    for (const th of threads) {
        if (th.anchor.key !== surface.key) {
            continue;
        }
        const p = position(th.anchor);
        if (!p) {
            continue;
        }
        pins.push(ws ? <div key={th.id} data-anchor-x={p.left} data-anchor-y={p.top} style={{position: 'absolute'}}><Pin thread={th} left={0} top={0} lost={p.lost} active={open === th.id} /></div>
            : <Pin key={th.id} thread={th} left={p.left} top={p.top} lost={p.lost} active={open === th.id} />);
    }
    const detailPosition = (anchor: Anchor) => {
        const p = surface.toClient(anchorPoint(surface, anchor));
        const box = surface.host.getBoundingClientRect();
        return p ? {left: p.x - box.left, top: p.y - box.top} : null;
    };
    const active = threads.find(th => th.id === open && th.anchor.key === surface.key);
    const point = active ? detailPosition(active.anchor) : null;
    const draft = getComments().draft;
    const draftPoint = draft?.anchor.key === surface.key ? detailPosition(draft.anchor) : null;
    return <>
        {createPortal(pins, ws ? pinLayer : layer)}
        {active && point ? <ThreadCard key={active.id} thread={active} at={{x: point.left, y: point.top}} host={layer} /> : null}
        {draft && draftPoint ? <DraftCard anchor={draft.anchor} at={{x: draftPoint.left, y: draftPoint.top}} host={layer} /> : null}
    </>;
};

/* ---- 评论模式：点一下落图钉 ------------------------------------------------------------ */

const PASS = '.gc-card, .gc-pin, .gc-banner, .gc-quick, .gc-pop, .gc-chat, .gc-topicons';

const usePlacing = (placing: boolean): void => {
    useEffect(() => {
        if (!placing) {
            return;
        }
        document.documentElement.classList.add('gc-placing');
        // SVG 光标是独立图片，不能直接继承 CSS 变量，应用主题后重新生成。
        const updateCursor = (): void => {
            const probe = document.createElement('span');
            probe.style.cssText = 'position:absolute;visibility:hidden;transition:none;color:var(--g-accent);background-color:var(--g-on-accent)';
            document.body.appendChild(probe);
            const style = getComputedStyle(probe);
            const fill = style.color;
            const ink = style.backgroundColor;
            probe.remove();
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M5 25l2-7A11 11 0 1 1 14 25z" fill="${fill}" stroke="${ink}" stroke-width="2" stroke-linejoin="round"/><path d="M12 12h10M12 16h7" stroke="${ink}" stroke-width="2" stroke-linecap="round"/></svg>`;
            document.documentElement.style.setProperty('--gc-placing-cursor', `url("data:image/svg+xml,${encodeURIComponent(svg)}") 5 25, pointer`);
        };
        updateCursor();
        const offTheme = onThemeApplied(updateCursor);
        const marked = new Set<HTMLElement>();
        const markSurfaces = (): void => {
            for (const surface of allSurfaces()) {
                surface.host.classList.add('gc-comment-surface');
                marked.add(surface.host);
            }
        };
        markSurfaces();
        const unmarkListener = onSurfacesChanged(markSurfaces);
        /*
         * 捕获阶段拦下点击：落图钉这一下不能同时变成"点了积木 / 开始拖动 / 选中图形"。只拦能落图钉的地方，
         * 别处（顶栏、面板按钮）照常。
         */
        const onDown = (e: PointerEvent): void => {
            if (e.button !== 0) {
                return;
            }
            const target = e.target as Element;
            if (target.closest(PASS)) {
                return;
            }
            const anchor = anchorAt(e.clientX, e.clientY);
            if (!anchor) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            e.stopImmediatePropagation();
            setDraft({anchor: {...anchor, label: labelFor(anchor)}, at: {x: e.clientX, y: e.clientY}});
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setPlacing(false);
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('mousedown', swallow, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            document.documentElement.classList.remove('gc-placing');
            offTheme();
            document.documentElement.style.removeProperty('--gc-placing-cursor');
            unmarkListener();
            marked.forEach(host => host.classList.remove('gc-comment-surface'));
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('mousedown', swallow, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [placing]);
};

/** 落图钉的那一下的 mousedown（积木库听的是 mousedown）也要拦掉 */
const swallow = (e: MouseEvent): void => {
    if (e.button !== 0 || (e.target as Element).closest(PASS)) {
        return;
    }
    if (anchorAt(e.clientX, e.clientY)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
    }
};

/** 评论在哪（给面板分组、浮卡标题用）：角色名 · 页 / 造型 / 声音 */
export const labelFor = (a: Anchor): string => {
    const vm = (window as unknown as {__engine?: Any}).__engine?.vm;
    if (a.block) {
        if (blockMissing(a)) return t('目标积木已删除');
        const text = blockDisplayText(a);
        if (text) return text;
    }
    const colon = a.key.indexOf(':');
    const kind = a.key.slice(0, colon);
    const rest = a.key.slice(colon + 1);
    const findTarget = (id: string | undefined): Any => (id
        ? (vm?.runtime?.scenes?.getTargetInAnyScene?.(id) ?? vm?.runtime?.getTargetById?.(id))
        : null);
    const target = findTarget(a.target) ?? findTarget(rest.split('/')[0]);
    const who = target?.getName?.() ?? '';
    switch (kind) {
    case 'blocks':
        return who ? t('{name} 的积木', {name: who}) : t('积木');
    case 'paint': {
        for (const tg of vm?.runtime?.targets ?? []) {
            const c = tg.getCostumes?.().find((x: Any) => x.id === rest);
            if (c) {
                return t('{sprite} · 造型 {name}', {sprite: tg.getName(), name: c.name});
            }
        }
        return t('造型');
    }
    case 'rig':
        return who ? t('{name} 的装配', {name: who}) : t('装配');
    case 'wave':
    case 'arrange':
    case 'score': {
        const sid = rest.split('/')[1] ?? rest;
        const s = target?.getSounds?.().find((x: Any) => x.id === sid || x.soundId === sid);
        return s ? t('{sprite} · 声音 {name}', {sprite: who, name: s.name}) : (who ? t('{name} 的声音', {name: who}) : t('声音'));
    }
    default:
        return kind.startsWith('score') || kind.startsWith('sound') ? t('声音') : t('评论');
    }
};

const targetName = (a: Anchor): string => {
    const vm = (window as unknown as {__engine?: Any}).__engine?.vm;
    const id = a.target ?? a.location?.target ?? a.key.slice(a.key.indexOf(':') + 1).split('/')[0];
    const target = id ? (vm?.runtime?.scenes?.getTargetInAnyScene?.(id) ?? vm?.runtime?.getTargetById?.(id)) : null;
    return target?.getName?.() ?? '';
};

/** 具体到积木的位置：「角色1 · 等待 0.1 秒」。不在积木上的和 labelFor 一样。 */
export const whereLabel = (a: Anchor): string => {
    if (a.block && !blockMissing(a)) {
        const text = blockDisplayText(a);
        const who = targetName(a);
        if (text) return who ? `${who} · ${text}` : text;
    }
    return labelFor(a);
};

/** 评论列表的分组：按角色的哪一类画面分（积木钉在哪块积木上不拆组） */
export const groupLabel = (a: Anchor): string => {
    if (a.key.startsWith('blocks:')) {
        const who = targetName(a);
        return who ? t('{name} · 积木', {name: who}) : t('积木');
    }
    return labelFor({...a, block: undefined});
};

/** 我现在在哪（发聊天消息时记下来，以后能跳回来）：指针在哪个画面上就用那一点，否则用画面中心 */
let lastPointer: {x: number; y: number} | null = null;
const myAnchor = (): Anchor | null => {
    const at = lastPointer;
    if (at) {
        const a = anchorAt(at.x, at.y);
        if (a) {
            return {...a, label: labelFor(a)};
        }
    }
    const s = allSurfaces().find(x => x.host.isConnected && x.host.offsetParent !== null);
    if (!s) {
        return null;
    }
    const r = s.host.getBoundingClientRect();
    const p = s.toDoc(r.left + r.width / 2, r.top + r.height / 2);
    if (!p) {
        return null;
    }
    const a: Anchor = {key: s.key, x: p.x, y: p.y};
    const ws = (s as Surface & {ws?: Any}).ws;
    if (ws?.__collabTargetId) {
        a.target = ws.__collabTargetId;
    }
    return {...a, label: labelFor(a)};
};

/* ---- Ctrl+M：鼠标右下角的快速消息 -------------------------------------------------------- */

/**
 * 按 Ctrl+M 在鼠标右下方弹出一行输入框：打的字实时显示在我的协作指针旁（别人看到"我正在说什么"），
 * 回车发到聊天（带上此刻的位置，以后能跳回来），Esc 或点外面取消。可以 @ 人。
 *
 * 输入框开着时再按一次 Ctrl+M：换成展开的聊天面板，已经打的字带过去接着写。聊天面板本来就展开着时，
 * Ctrl+M 直接聚焦它的输入框。
 */
const QuickMessage: React.FC = () => {
    const [at, setAt] = useState<{x: number; y: number} | null>(null);
    const [text, setText] = useState('');
    const box = useRef<HTMLInputElement>(null);
    const wrap = useRef<HTMLDivElement>(null);
    const measure = useRef<HTMLSpanElement>(null);
    const [width, setWidth] = useState(240);
    // 选中 @ 成员后要放的光标：同一拍放好，别等下一帧（手快时字会插到中间）
    const caret = useRef<number | null>(null);
    useLayoutEffect(() => {
        if (at) setWidth(Math.min(window.innerWidth - 16, Math.max(160, (measure.current?.offsetWidth ?? 210) + 48)));
        const el = box.current;
        if (el && caret.current !== null) {
            el.focus();
            el.setSelectionRange(caret.current, caret.current);
            caret.current = null;
        }
    }, [text, at]);
    const members = useMembers();
    const m = useMentionPicker(members);
    const room = useSyncExternalStore(onCollabState, () => getCollabState().room);
    const perms = usePerms();
    const live = useRef({at, text});
    live.current = {at, text};
    useEffect(() => {
        const onMove = (e: PointerEvent): void => {
            lastPointer = {x: e.clientX, y: e.clientY};
            setAt(current => current ? {x: e.clientX + 14, y: Math.max(8, Math.min(e.clientY + 18, window.innerHeight - 60))} : null);
        };
        window.addEventListener('pointermove', onMove, {passive: true});
        return () => window.removeEventListener('pointermove', onMove);
    }, []);
    useEffect(() => {
        if (!room) {
            return;
        }
        const onKey = (e: KeyboardEvent): void => {
            if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'm') {
                return;
            }
            if (!canComment(getCollabState().perms)) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            if (live.current.at) {
                const draft = m.encode(live.current.text).trim();
                setAt(null);
                setText('');
                m.close();
                openChat({draft});
                return;
            }
            if (getComments().chatOpen) {
                openChat();
                return;
            }
            const p = lastPointer ?? {x: window.innerWidth / 2, y: window.innerHeight / 2};
            setText('');
            m.reset();
            setAt({x: Math.max(8, Math.min(p.x + 14, window.innerWidth - 336)), y: Math.max(8, Math.min(p.y + 18, window.innerHeight - 60))});
            // 输入框挂上来的那一拍聚焦（见上面的 useLayoutEffect），别等下一帧：那一帧里打的字会丢
            caret.current = 0;
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [room]);
    // 打的字实时写进我的协作状态（指针旁的气泡），关掉时清掉
    useEffect(() => {
        const presence = collabPresence();
        if (!presence) {
            return;
        }
        presence.set({typing: at && room && canComment(perms) ? plainText(text).slice(0, 280) : null});
    }, [at, text, room, perms]);
    useEffect(() => {
        if (!room || !canComment(perms)) {
            setAt(null);
            setText('');
        }
    }, [room, perms]);
    useEffect(() => () => {
        collabPresence()?.set({typing: null});
    }, []);
    const close = (): void => {
        setAt(null);
        setText('');
        m.close();
    };
    useEffect(() => {
        if (!at) {
            return;
        }
        const onDown = (e: PointerEvent): void => {
            if (!wrap.current?.contains(e.target as Node)) {
                close();
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        return () => window.removeEventListener('pointerdown', onDown, true);
    });
    if (!at || !room || !canComment(perms)) {
        return null;
    }
    const send = (): void => {
        const body = text.trim();
        const doc = collabProvider()?.doc;
        const self = me();
        if (body && doc && self) {
            sendChat(doc, self, m.encode(text).trim(), myAnchor(), LOCAL);
        }
        close();
    };
    const choose = (who: {uid: string; name: string}): void => {
        const el = box.current!;
        const r = m.choose(text, el.selectionStart ?? text.length, who);
        caret.current = r.caret;
        setText(r.value);
    };
    return createPortal(
        <div ref={wrap} className="gc-quick" style={{left: Math.max(8, Math.min(at.x, window.innerWidth - width - 8)), top: at.y, width}}>
            <span ref={measure} className="gc-quick-measure" aria-hidden="true">{text || t('输入消息，按 Enter 发送到聊天')}</span>
            <div className="gc-quick-box">
                <input
                    ref={box}
                    className="gc-quick-input"
                    value={text}
                    maxLength={500}
                    placeholder={t('输入消息，按 Enter 发送到聊天')}
                    onChange={e => {
                        setText(e.target.value);
                        m.update(e.target.value, e.target.selectionStart ?? e.target.value.length);
                    }}
                    onKeyDown={e => {
                        e.stopPropagation();
                        if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
                            return;
                        }
                        if (m.pick && m.choices.length) {
                            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                                e.preventDefault();
                                m.move(e.key === 'ArrowDown' ? 1 : -1);
                                return;
                            }
                            if (e.key === 'Enter' || e.key === 'Tab') {
                                e.preventDefault();
                                choose(m.choices[m.pick.index]);
                                return;
                            }
                        }
                        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            send();
                        } else if (e.key === 'Escape') {
                            e.preventDefault();
                            if (m.pick) {
                                m.close();
                            } else {
                                close();
                            }
                        }
                    }}
                />
            </div>
            <MentionList choices={m.choices} index={m.pick?.index ?? 0} onChoose={choose} placement="below" />
        </div>,
        document.body
    );
};

/* ---- 提醒 ------------------------------------------------------------------------------ */

type BannerItem = {id: number; notice: Notice; text: string; body: string};

const Banner: React.FC = () => {
    const [items, setItems] = useState<BannerItem[]>([]);
    useEffect(() => {
        const unlock = (): void => unlockNoticeSound();
        window.addEventListener('pointerdown', unlock, {once: true});
        window.addEventListener('keydown', unlock, {once: true});
        return () => {
            window.removeEventListener('pointerdown', unlock);
            window.removeEventListener('keydown', unlock);
        };
    }, []);
    useEffect(() => onCommentNotice(n => {
        playNoticeSound();
        /*
         * 顶栏铃铛已经记着所有没看过的 @ 和回复，这里只为「评论里有人 @ 我」弹一条（图钉可能在别的画面，
         * 不弹就只剩一个数字）。回复只进铃铛；聊天里的 @ 从左下角的聊天胶囊上浮出来。同一时间只留一条。
         */
        if (n.kind !== 'mention') {
            return;
        }
        const id = Date.now() + Math.random();
        const text = t('{name} 在评论里提到了你', {name: n.by});
        const body = plainText(n.thread.messages[n.thread.messages.length - 1]?.text ?? '');
        setItems([{id, notice: n, text, body}]);
        window.setTimeout(() => setItems(list => list.filter(x => x.id !== id)), 8000);
    }), []);
    if (!items.length) {
        return null;
    }
    const drop = (id: number): void => setItems(list => list.filter(x => x.id !== id));
    return createPortal(
        <div className="gc-banners">
            {items.map(it => {
                const n = it.notice;
                if (n.kind === 'chat-mention') {
                    return null;
                }
                return (
                    <div key={it.id} className={`gc-banner${n.kind === 'reply' ? '' : ' is-mention'}`} role="status">
                        <Avatar uid={n.byUid} name={n.by} small />
                        <div className="gc-banner-body">
                            <div className="gc-banner-title">{it.text}</div>
                            {it.body ? <div className="gc-banner-text">{it.body}</div> : null}
                            <div className="gc-banner-actions">
                                <button type="button" className="gc-link" onClick={() => {
                                    drop(it.id);
                                    void goToThread(n.thread);
                                }}>{t('查看')}</button>
                            </div>
                        </div>
                        <button type="button" className="gc-icon" aria-label={t('关闭')} onClick={() => drop(it.id)}>
                            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
                        </button>
                    </div>
                );
            })}
        </div>,
        document.body
    );
};

/** 跳到一个讨论串：切到它的画面（角色 / 页）、挪到视口中间、展开 */
export const goToThread = async (th: Thread): Promise<void> => {
    await goToAnchor(th.anchor);
    openThread(th.id);
    // 跳转把图钉挪到画面中间，展开的卡片往右下长，常常钻到舞台浮窗底下（卡片属于所在画面，压不过浮窗）。
    // 等跳转的滚动停下，再把画面往左挪到卡片露出来。
    await new Promise(r => setTimeout(r, 450));
    clearCardFromFloats(th);
};

/** 展开的讨论串卡片被浮窗挡住时，把画面往左挪，让卡片整个露出来（挪不下就尽量） */
const clearCardFromFloats = (th: Thread): void => {
    const card = document.querySelector<HTMLElement>(`.gc-card[data-thread="${CSS.escape(th.id)}"]`);
    const surface = surfacesFor(th.anchor.key).find(s => s.host.contains(card)) ?? null;
    if (!card || !surface?.panTo) return;
    const c = card.getBoundingClientRect();
    const host = surface.host.getBoundingClientRect();
    let dx = 0;
    for (const f of document.querySelectorAll<HTMLElement>('.dock-float')) {
        if (f.contains(card)) continue;
        const r = f.getBoundingClientRect();
        if (!r.width || r.right <= c.left || r.left >= c.right || r.bottom <= c.top || r.top >= c.bottom) continue;
        dx = Math.max(dx, c.right - r.left + 16);
    }
    // 卡片左边也不能挪出画面
    dx = Math.min(dx, c.left - host.left - 16);
    if (dx <= 0) return;
    const center = surface.toDoc(host.left + host.width / 2, host.top + host.height / 2);
    const p = anchorPoint(surface, th.anchor);
    const a = surface.toClient(p);
    const b = surface.toClient({x: p.x + 100, y: p.y});
    if (!center || !a || !b || b.x === a.x) return;
    const k = (b.x - a.x) / 100;
    surface.panTo(center.x + dx / k, center.y, k);
};

/* ---- 总装 ------------------------------------------------------------------------------ */

export const CommentsLayer: React.FC = () => {
    const c = useComments();
    const [surfaces, setSurfaces] = useState<Surface[]>(() => allSurfaces());
    const [tick, setTick] = useState(0);
    useEffect(() => onSurfacesChanged(() => {
        setSurfaces(allSurfaces());
        setTick(n => n + 1);
    }), []);
    /*
     * 视口（滚动、缩放）和积木位置没有统一的事件：有图钉的时候每帧看一次，变了才重画。
     * 没有讨论串时不跑。
     */
    const visible = c.threads.filter(th => c.showResolved || !th.resolved || th.id === c.open);
    const sig = useRef('');
    useEffect(() => {
        if (!visible.length && !c.draft) {
            return;
        }
        let frame = 0;
        const loop = (): void => {
            frame = requestAnimationFrame(loop);
            let s = '';
            for (const sf of allSurfaces()) {
                // 图钉由独立层直接同步；详情/草稿仍是 dock 浮层，需更新屏幕锚点。
                const floating = [visible.find(th => th.id === c.open)?.anchor, c.draft?.anchor];
                for (const anchor of floating) {
                    if (anchor?.key !== sf.key) continue;
                    const p = sf.toClient(anchorPoint(sf, anchor));
                    const box = sf.host.getBoundingClientRect();
                    s += p ? `card:${p.x - box.left},${p.y - box.top},${box.width},${box.height};` : 'card:x;';
                }
                for (const th of visible) {
                    if (th.anchor.key === sf.key) {
                        if ((sf as Surface & {ws?: Any}).ws) {
                            const p = anchorPoint(sf, th.anchor);
                            s += `${p.x},${p.y},${p.lost};`;
                        } else {
                            const p = pinPosition(sf, th.anchor);
                            s += p ? `${Math.round(p.left)},${Math.round(p.top)};` : 'x;';
                        }
                    }
                }
            }
            if (s !== sig.current) {
                sig.current = s;
                setTick(n => n + 1);
            }
        };
        frame = requestAnimationFrame(loop);
        return () => cancelAnimationFrame(frame);
    }, [visible.length, c.threads, c.open, c.draft]);
    usePlacing(c.placing);
    const room = useSyncExternalStore(onCollabState, () => getCollabState().room);
    if (!room) {
        return null;
    }
    return (
        <>
            {surfaces.filter(sf => sf.host.isConnected).map(sf => (
                <SurfacePins key={`${sf.key}#${surfaces.indexOf(sf)}`} surface={sf} threads={visible} open={c.open} tick={tick} />
            ))}
            <QuickMessage />
            <Banner />
            <ChatFloat />
        </>
    );
};
