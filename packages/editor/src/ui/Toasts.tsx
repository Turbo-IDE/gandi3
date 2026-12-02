import React, {useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {currentToasts, dismissToast, holdToast, onToastsChanged, ToastAction, ToastKind} from './toast';
import './toast.css';
import {t as i18nT} from '@/i18n';

/**
 * Where the editor's messages appear: a stack of cards at the top right.
 *
 * Taken from 2.0's notify card -- dark, 48px tall, a coloured mark, sliding in
 * from the right and going by itself.  Unlike 2.0's, several can be up at
 * once: they stack downwards, because a message arriving should not take away
 * one that has not been read.
 *
 * Drawn into the page rather than into whatever is on screen, so a panel that
 * clips its contents cannot cut a message in half.
 */

/** The mark on the left, which is the only part that changes with the kind. */
const Mark: React.FC<{kind: ToastKind}> = ({kind}) => {
    if (kind === 'loading') {
        return <span className="toast-mark is-loading" />;
    }
    const glyph = kind === 'success' ? '✓' : (kind === 'error' ? '✕' : '!');
    return <span className={`toast-mark is-${kind}`}>{glyph}</span>;
};

/** 往右拖多远就算要关掉它，像素。 */
const SWIPE_OUT = 96;

/**
 * 一条消息。
 *
 * 触屏上那个 × 只有二十来像素见方，戳中它比看完这条消息还费劲。所以支持按住往右
 * 甩出去 —— 手机上「划走一条通知」是现成的习惯，不用教。
 */
const ToastCard: React.FC<{
    id: number;
    kind: ToastKind;
    text: string;
    leaving?: boolean;
    action?: ToastAction;
}> = ({id, kind, text, leaving, action}) => {
    const card = useRef<HTMLDivElement>(null);
    /** 这一次拖：起点、拖了多远、以及方向定下来没有。 */
    const drag = useRef<{x: number; y: number; dx: number; axis: boolean} | null>(null);
    /*
     * 已经被甩出去了。
     *
     * 用 state 而不是往 DOM 上加类名：dismissToast 会让整个列表重渲染，className 是
     * 每次重新算的，手加的类名当场就没了 —— 那样离场动画照样会播。
     */
    const [swiped, setSwiped] = useState(false);

    const paint = (dx: number, fade: boolean): void => {
        const el = card.current;
        if (!el) {
            return;
        }
        // 只往右，往左拖是没有意义的方向，按住不动就好。
        const shift = Math.max(0, dx);
        el.style.transform = shift ? `translate3d(${shift}px,0,0)` : '';
        el.style.opacity = fade
            ? String(Math.max(0.15, 1 - (shift / (SWIPE_OUT * 2))))
            : '';
    };

    const onPointerDown = (e: React.PointerEvent): void => {
        // 别把关闭按钮、动作按钮上的按下也当成拖。
        if ((e.target as HTMLElement).closest('.toast-close, .toast-action')) {
            return;
        }
        drag.current = {x: e.clientX, y: e.clientY, dx: 0, axis: false};
        // 手指按着的时候当成「正在读」，别让它自己走掉。
        holdToast(id, true);
    };

    const onPointerMove = (e: React.PointerEvent): void => {
        const d = drag.current;
        if (!d) {
            return;
        }
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        if (!d.axis) {
            /*
             * 先看清楚是横着划还是竖着滚。
             *
             * 消息是叠在页面上的，手指从它上面竖着划多半是想滚页面 —— 一上来就
             * 认横向会把滚动抢走。等某个方向明显占优（差出 8px）再定。
             */
            if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
                return;
            }
            if (Math.abs(dy) > Math.abs(dx)) {
                drag.current = null;
                holdToast(id, false);
                return;
            }
            d.axis = true;
            // 这一串归我了，中途手指滑出卡片也照样跟手。
            (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
        }
        d.dx = dx;
        paint(dx, true);
    };

    const finish = (e: React.PointerEvent): void => {
        const d = drag.current;
        drag.current = null;
        if (!d) {
            return;
        }
        if (d.axis) {
            (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
        }
        holdToast(id, false);
        if (d.axis && d.dx >= SWIPE_OUT) {
            /*
             * 甩出去：从手指松开的地方接着往右走，走完再让 store 把它移除。
             *
             * 打上 is-swiped 挡掉 CSS 那个离场动画 —— 那个动画是从原点开始往右滑的，
             * 卡片已经被拖到半路了还播一遍，就成了「先弹回原位、再自己滑走」。
             */
            setSwiped(true);
            const el = card.current;
            if (el) {
                el.style.transition = 'transform 160ms ease-out, opacity 160ms ease-out';
                // 从当前位置继续推出去，不要用百分比 —— 那是相对卡片自己宽度算的，
                // 拖到哪儿都跳回同一个终点。
                el.style.transform = `translate3d(${window.innerWidth}px,0,0)`;
                el.style.opacity = '0';
            }
            window.setTimeout(() => dismissToast(id), 170);
            return;
        }
        // 没拖够，滑回原位。
        const el = card.current;
        if (el) {
            el.style.transition = 'transform 180ms ease-out, opacity 180ms ease-out';
            el.style.transform = '';
            el.style.opacity = '';
            window.setTimeout(() => {
                if (card.current) {
                    card.current.style.transition = '';
                }
            }, 200);
        }
    };

    return (
        <div
            ref={card}
            className={
                `toast is-${kind}${leaving ? ' is-leaving' : ''}${swiped ? ' is-swiped' : ''}`
            }
            role="status"
            // The pointer resting on a message is someone reading it.
            onMouseEnter={() => holdToast(id, true)}
            onMouseLeave={() => holdToast(id, false)}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={finish}
            onPointerCancel={finish}
        >
            <Mark kind={kind} />
            <span className="toast-text">{text}</span>
            {action ? (
                <button
                    type="button"
                    className="toast-action"
                    onClick={() => {
                        action.run();
                        dismissToast(id);
                    }}
                >{action.label}</button>
            ) : null}
            <button
                type="button"
                className="toast-close"
                title={i18nT('关闭')}
                onClick={() => dismissToast(id)}
            >×</button>
        </div>
    );
};

const Toasts: React.FC = () => {
    const toasts = useSyncExternalStore(onToastsChanged, currentToasts);
    if (toasts.length === 0) {
        return null;
    }
    return createPortal(
        <div className="toast-stack">
            {toasts.map(t => (
                <ToastCard
                    key={t.id}
                    id={t.id}
                    kind={t.kind}
                    text={t.text}
                    leaving={t.leaving}
                    action={t.action}
                />
            ))}
        </div>,
        document.body
    );
};

export default Toasts;
