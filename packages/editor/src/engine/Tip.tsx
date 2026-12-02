import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {asMeta, comboFor, isFactoryCombo, isMac, onKeymapChanged, readable} from '@/ui/keymap';
import {Icon} from './icons';

/**
 * 提示卡：悬停 350 ms 后在按钮下面冒出来的那张小卡。图标 + 名字 + 键位 + 一句用途。
 *
 * 用法一（推荐）—— 包住按钮，别的什么都不用改：
 *
 *     <Tip name="光源" icon={t.icon} command="engine.tool.light" keys={t.key} hint="放一盏灯，拖圆环改半径">
 *         <button type="button" className="p2-tool">…</button>
 *     </Tip>
 *
 *   子元素必须是**一个**能收 onPointerEnter / onPointerLeave / onPointerDown / onFocus / onBlur
 *   的元素（button、span 都行）；Tip 把这几个事件接上，原来写在子元素上的同名处理器照常调。
 *
 * 用法二 —— 自己接事件（按钮是别的组件画的、或一个元素对应好几张卡）：
 *
 *     const tip = useTip({name, icon, command, hint});
 *     <button {...tip.bind}>…</button>
 *     {tip.node}
 *
 * - `name`：必填，卡上的粗体。
 * - `icon`：宿主图标名 / 扩展的 SVG 串 / 一个节点，同 icons.Icon。
 * - `command`：ui/keymap 的命令 id，键位从表里读，用户改了立刻跟着变；`keys` 是它
 *   为空时的备用键（扩展工具的 RigToolDef.key）。两个都没有就不画键位。
 * - `hint`：一句用途，短。
 * - `disabled`：不出卡（按钮灰着的时候）。
 *
 * 卡画在 body 上（portal），位置跟着锚点的 DOMRect：默认在下方居中，下面放不下就
 * 翻到上面，左右夹在视口里。滚动、改窗口大小时重算。同一时刻只有一张卡：换到另一个
 * 按钮时前一张先收，且刚收过（300 ms 内）再进下一个按钮不用再等 350 ms —— 扫过一排
 * 工具时一个个看，不用每个都停。触屏不出卡，按下、失焦、按 Esc 立刻收。
 */

export interface TipContent {
    name: string;
    icon?: string | React.ReactNode;
    command?: string;
    keys?: string;
    hint?: string;
    disabled?: boolean;
}

const DELAY_MS = 350;
const WARM_MS = 300;
const GAP = 6;

/* 上一张卡是什么时候收的：刚收过就不再等。 */
let lastHiddenAt = 0;
/* 同一时刻只有一张卡在场。 */
let current: (() => void) | null = null;

/** 画给人看的键位：Mac 上出厂的 Ctrl 写成 Cmd，和设置页一致。 */
const shownCombo = (command?: string, keys?: string): string => {
    const combo = (command ? comboFor(command) : '') || (keys ?? '').toLowerCase();
    if (!combo) {
        return '';
    }
    return isMac() && command && isFactoryCombo(command) ? (asMeta(combo) || combo) : combo;
};

const place = (anchor: Element, card: HTMLElement): void => {
    const a = anchor.getBoundingClientRect();
    const w = card.offsetWidth;
    const h = card.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let x = a.left + a.width / 2 - w / 2;
    x = Math.max(6, Math.min(vw - w - 6, x));
    let y = a.bottom + GAP;
    let above = false;
    if (y + h > vh - 6 && a.top - GAP - h >= 6) {
        y = a.top - GAP - h;
        above = true;
    }
    card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    card.classList.toggle('is-above', above);
};

const TipCard: React.FC<{anchor: Element; content: TipContent}> = ({anchor, content}) => {
    const ref = useRef<HTMLDivElement>(null);
    // 键位改了卡上跟着变：订阅一下，改了就重画。
    const [, bump] = useState(0);
    useEffect(() => onKeymapChanged(() => bump(n => n + 1)), []);

    useLayoutEffect(() => {
        const el = ref.current;
        if (!el) {
            return undefined;
        }
        const move = (): void => place(anchor, el);
        move();
        window.addEventListener('scroll', move, true);
        window.addEventListener('resize', move);
        return () => {
            window.removeEventListener('scroll', move, true);
            window.removeEventListener('resize', move);
        };
    }, [anchor, content]);

    const combo = shownCombo(content.command, content.keys);
    return createPortal(
        <div className="rig-tip" role="tooltip" ref={ref}>
            <div className="rig-tip-head">
                {content.icon ? <span className="rig-tip-ico"><Icon icon={content.icon} fallback={content.name} /></span> : null}
                <span className="rig-tip-name">{content.name}</span>
                {combo ? <kbd className="rig-tip-key">{readable(combo)}</kbd> : null}
            </div>
            {content.hint ? <div className="rig-tip-hint">{content.hint}</div> : null}
        </div>,
        document.body
    );
};

export interface TipBind {
    onPointerEnter: (e: React.PointerEvent) => void;
    onPointerLeave: () => void;
    onPointerDown: () => void;
    onFocus: (e: React.FocusEvent) => void;
    onBlur: () => void;
    onKeyDown: (e: React.KeyboardEvent) => void;
}

/**
 * 自己接事件的那种用法。返回 `bind`（摊到锚点元素上）和 `node`（放进 JSX 里，
 * 没显示时是 null）。
 */
export const useTip = (content: TipContent): {bind: TipBind; node: React.ReactNode} => {
    const [anchor, setAnchor] = useState<Element | null>(null);
    const shownRef = useRef(false);
    const timer = useRef<number | null>(null);
    const latest = useRef(content);
    latest.current = content;

    const cancel = useCallback((): void => {
        if (timer.current !== null) {
            window.clearTimeout(timer.current);
            timer.current = null;
        }
    }, []);

    const hide = useCallback((): void => {
        cancel();
        if (shownRef.current) {
            shownRef.current = false;
            lastHiddenAt = performance.now();
        }
        setAnchor(null);
        if (current === hide) {
            current = null;
        }
    }, [cancel]);

    const show = useCallback((el: Element): void => {
        if (latest.current.disabled) {
            return;
        }
        current?.();
        current = hide;
        shownRef.current = true;
        setAnchor(el);
    }, [hide]);

    const schedule = useCallback((el: Element): void => {
        cancel();
        const warm = performance.now() - lastHiddenAt < WARM_MS;
        timer.current = window.setTimeout(() => {
            timer.current = null;
            show(el);
        }, warm ? 0 : DELAY_MS);
    }, [cancel, show]);

    useEffect(() => () => {
        cancel();
        if (current === hide) {
            current = null;
        }
    }, [cancel, hide]);

    const bind: TipBind = {
        onPointerEnter: e => {
            if (e.pointerType === 'touch') {
                return;
            }
            schedule(e.currentTarget);
        },
        onPointerLeave: hide,
        onPointerDown: hide,
        onFocus: e => {
            // 键盘走到按钮上也给看：鼠标的 enter 已经在等就不重复排。
            if (timer.current === null && !anchor) {
                schedule(e.currentTarget);
            }
        },
        onBlur: hide,
        onKeyDown: e => {
            if (e.key === 'Escape') {
                hide();
            }
        }
    };
    const node = anchor && !content.disabled ? <TipCard anchor={anchor} content={content} /> : null;
    return {bind, node};
};

type Handlers = Partial<Record<keyof TipBind, (...args: never[]) => void>>;

/** 包住一个元素，见文件头的用法一。 */
export const Tip: React.FC<TipContent & {children: React.ReactElement<Handlers>}> = ({children, ...content}) => {
    const {bind, node} = useTip(content);
    const own = children.props;
    // 子元素自己的同名处理器照常调，Tip 的挂在后面。
    const merged: Record<string, unknown> = {};
    for (const key of Object.keys(bind) as Array<keyof TipBind>) {
        const mine = bind[key] as (...args: unknown[]) => void;
        const theirs = own[key] as ((...args: unknown[]) => void) | undefined;
        merged[key] = theirs ? (...args: unknown[]) => {
            theirs(...args);
            mine(...args);
        } : mine;
    }
    return (
        <>
            {React.cloneElement(children, merged)}
            {node}
        </>
    );
};
