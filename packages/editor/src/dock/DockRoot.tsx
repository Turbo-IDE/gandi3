import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import NodeView from './DockView';
import DragLayer, {beginDragOnMove} from './DragLayer';
import PanelBoundary from './PanelBoundary';
import {useMaximiseMotion} from './maximiseMotion';
import {useDock, usePanelDef} from './DockContext';
import {DockLayout, DockNode, FloatingWindow, PanelId} from './model';
import {dismissBlocklyChaff, hideBlocklyContextMenu, installBlocklyMenuDismiss} from '@/ui/blocklyChaff';
import {FloatModeContext} from './floatMode';
import {
    Rect, clampRect, contextGroupOf, groupUnderRect, insetHostOf, kindTitle, miniRectFor,
    presentFloat, shownRectOf
} from './floatContext';
import {useFollowView} from '@/files/followView';
import {useRigView} from '@/engine/rigView';
import './dock.css';
import {onLeaseChanged} from '@/stage/leaseState';
import {setUserLock} from './userLock';
import {t} from '@/i18n';
import {floatingMinWidth} from './minSize';
import {uiPx} from '@/ui/uiScale';
import {useSettings} from '@/settings';
import {
    beginDetachedDrag, beginDetachedResize, cleanupDetachedWindow, getDetachedSession,
    minimizeDetachedWindow, setTearOffCallbacks, syncTearOffWithLayout, toggleDetachedMini,
    toggleDetachedPin, toggleMaximizeDetachedWindow, useTearOffAppReady, useTearOffVersion
} from './tearOff';

/** The eight places a window can be taken hold of to resize it. */
const EDGES = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
type Edge = typeof EDGES[number];

const MIN_WIDTH = 220;
const MIN_HEIGHT = 120;

/**
 * Resize a floating window from any of its edges or corners.
 *
 * Dragging the top or the left moves the window as well as resizing it: the
 * opposite edge is what stays put, which is what "dragging this edge" means.
 */
const useWindowResize = (
    windowId: string,
    start: {x: number; y: number; width: number; height: number}
): {from: (edge: Edge) => (e: React.PointerEvent) => void; resizing: boolean} => {
    const dock = useDock();
    const [edge, setEdge] = useState<Edge | null>(null);
    const origin = useRef({x: 0, y: 0, rect: start});

    useEffect(() => {
        if (!edge) {
            return;
        }
        const onMove = (e: PointerEvent): void => {
            const win = dock.layout.floating.find(w => w.id === windowId);
            const minWidth = win ? floatingMinWidth(win, MIN_WIDTH) : uiPx(MIN_WIDTH);
            const r = origin.current.rect;
            const dx = e.clientX - origin.current.x;
            const dy = e.clientY - origin.current.y;
            const next: Partial<typeof r> = {};
            if (edge.includes('e')) {
                next.width = Math.max(minWidth, r.width + dx);
            }
            if (edge.includes('s')) {
                next.height = Math.max(MIN_HEIGHT, r.height + dy);
            }
            if (edge.includes('w')) {
                // Clamped so pulling past the minimum stops rather than
                // dragging the window along by its far edge.
                const width = Math.max(minWidth, r.width - dx);
                next.width = width;
                next.x = r.x + (r.width - width);
            }
            if (edge.includes('n')) {
                const height = Math.max(MIN_HEIGHT, r.height - dy);
                next.height = height;
                next.y = r.y + (r.height - height);
            }
            dock.moveFloating(windowId, next);
        };
        const onUp = (): void => setEdge(null);
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        document.body.classList.add('dock-resizing-window');
        return () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            document.body.classList.remove('dock-resizing-window');
        };
    }, [edge, dock, windowId]);

    const from = useCallback((which: Edge) => (e: React.PointerEvent) => {
        e.preventDefault();
        e.stopPropagation();
        origin.current = {x: e.clientX, y: e.clientY, rect: start};
        setEdge(which);
    }, [start]);
    // 拉边框和拖动一样是一帧一帧写位置的，形态切换那套过渡得让开，见 useMorph。
    return {from, resizing: !!edge};
};

/**
 * The three buttons in a window's title bar, drawn rather than typed.
 *
 * They used to be characters -- ⤓ ☐ × -- and looked it: each one is a
 * different weight in a different font at a different size, sitting on a text
 * baseline rather than in the middle of its button, so the row came out
 * ragged.  And ☐ and ❐ are not on every machine, which is a missing-glyph box
 * where a button should be.
 *
 * One geometry for all of them instead: the same 12x12 box, the same 1.3
 * stroke, the same rounded corner radius as the window itself.
 */
const FloatIcon: React.FC<{
    name: 'dock' | 'maximise' | 'restore' | 'close' | 'pip' | 'hide' | 'expand' | 'popout' | 'pin' | 'minimize';
}> = ({name}) => (
    <svg
        viewBox="0 0 12 12"
        width="12"
        height="12"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
    >
        {name === 'dock' ? (
            <>
                {/* 分栏的样子：一个框，右边那格填实 —— 「放回布局里去」。
                    原来是 ⤓（往下的箭头），说的是「往下沉」，可这个按钮
                    做的事是回到分栏里，跟上下没关系。 */}
                <rect x="1" y="1.6" width="10" height="8.8" rx="1.4" />
                <path d="M7 1.6v8.8" />
                <path
                    d="M7 2.2h3.2a.6.6 0 01.6.6v6.4a.6.6 0 01-.6.6H7z"
                    fill="currentColor"
                    stroke="none"
                    opacity="0.45"
                />
            </>
        ) : null}
        {name === 'maximise' ? <rect x="1" y="1.6" width="10" height="8.8" rx="1.4" /> : null}
        {name === 'restore' ? (
            <>
                <rect x="1" y="4" width="7" height="7" rx="1.2" />
                <path d="M3.6 4V2.4a1.4 1.4 0 011.4-1.4h4.6A1.4 1.4 0 0111 2.4V7a1.4 1.4 0 01-1.4 1.4H8" />
            </>
        ) : null}
        {/* 比那两个方框略收一点：叉是斜的，同样的外框画出来会显得更大。 */}
        {name === 'close' ? <path d="M3 3l6 6M9 3l-6 6" /> : null}
        {/* 画中画：一个框，右下角一小块填实 —— 「缩到角上去」。 */}
        {name === 'pip' ? (
            <>
                <rect x="1" y="1.6" width="10" height="8.8" rx="1.4" />
                <rect x="5.8" y="5.6" width="4.6" height="3.6" rx="0.7" fill="currentColor" stroke="none" opacity="0.7" />
            </>
        ) : null}
        {/* 收起：顶上一道杠、箭头朝上 —— 收进顶栏标签条，那儿留着一枚胶囊（#757）。 */}
        {name === 'hide' ? (
            <>
                <path d="M2 2.1h8" strokeWidth="1.7" />
                <path d="M3.4 8.6L6 6l2.6 2.6" />
            </>
        ) : null}
        {/* 展开：两个往外指的角。 */}
        {name === 'expand' ? (
            <>
                <path d="M7 1.6h3.4V5" />
                <path d="M5 10.4H1.6V7" />
                <path d="M10.4 1.6L6.8 5.2M1.6 10.4l3.6-3.6" />
            </>
        ) : null}
        {/* 浮出为独立窗口：方框加右上角往外指的箭头。 */}
        {name === 'popout' ? (
            <>
                <path d="M5.5 2H2.4A1.4 1.4 0 001 3.4v6.2A1.4 1.4 0 002.4 11h6.2A1.4 1.4 0 0010 9.6V6.5" />
                <path d="M7.2 1.6h3.2v3.2" />
                <path d="M10.4 1.6L5.8 6.2" />
            </>
        ) : null}
        {/* 图钉：始终置顶。 */}
        {name === 'pin' ? (
            <>
                <path d="M4.2 1.8h3.6l-.5 3.1 1.7 1.7v1H3v-1l1.7-1.7-.5-3.1z" />
                <path d="M6 7.6V11" />
            </>
        ) : null}
        {/* 最小化：底部横线。 */}
        {name === 'minimize' ? (
            <path d="M2 6.5h8" strokeWidth="1.5" />
        ) : null}
    </svg>
);

interface PillAction {
    key: string;
    label: string;
    icon: 'pip' | 'hide' | 'close';
    danger?: boolean;
    run: () => void;
}

/**
 * 点小白条弹出的浮层：从小白条下面展开的一枚胶囊，里面一排「图标 + 短文字」的按钮。
 *
 * 不用通用的右键菜单：那是一张方方正正的大卡片，和一枚小白条放在一起不成比例。这里只有一两
 * 个动作（缩成小窗、收起、关闭），横着排成一枚圆头的小药丸，和小白条是一个形状的语言。
 *
 * 画到 body 上，不被窗口的 overflow: hidden 裁掉。点外面、按 Esc、窗口大小变了都收起；
 * ←→ 在按钮之间走，打开时焦点在第一个按钮上。
 */
const PillMenu: React.FC<{
    at: {x: number; y: number};
    actions: PillAction[];
    onClose: () => void;
}> = ({at, actions, onClose}) => {
    const box = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{left: number; top: number} | null>(null);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    // 量出自己多宽再摆：居中在 at.x 上，别伸出屏幕；下面放不下就翻到上面。
    useLayoutEffect(() => {
        const el = box.current;
        if (!el) {
            return;
        }
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const left = Math.max(8, Math.min(window.innerWidth - w - 8, at.x - w / 2));
        const top = at.y + h + 8 > window.innerHeight ? Math.max(8, at.y - h - 22) : at.y;
        setPos({left, top});
    }, [at.x, at.y]);

    useEffect(() => {
        const buttons = (): HTMLElement[] =>
            [...(box.current?.querySelectorAll('button') ?? [])] as HTMLElement[];
        const down = (e: PointerEvent): void => {
            if (!box.current?.contains(e.target as Node)) {
                closeRef.current();
            }
        };
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                closeRef.current();
                return;
            }
            if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                const list = buttons();
                const i = list.indexOf(document.activeElement as HTMLElement);
                const step = e.key === 'ArrowRight' ? 1 : -1;
                list[(i + step + list.length) % list.length]?.focus();
                e.preventDefault();
            }
        };
        const away = (): void => closeRef.current();
        window.addEventListener('pointerdown', down, true);
        window.addEventListener('keydown', key, true);
        window.addEventListener('resize', away);
        window.addEventListener('blur', away);
        return () => {
            window.removeEventListener('pointerdown', down, true);
            window.removeEventListener('keydown', key, true);
            window.removeEventListener('resize', away);
            window.removeEventListener('blur', away);
        };
    }, []);

    // 焦点要等摆好位置、胶囊可见了再给：摆之前它是 visibility: hidden，隐藏的元素 focus() 会静默失败。
    const shown = pos !== null;
    useEffect(() => {
        if (shown) {
            (box.current?.querySelector('button') as HTMLElement | null)?.focus({preventScroll: true});
        }
    }, [shown]);

    return createPortal(
        <div
            ref={box}
            className="dock-pillmenu"
            role="menu"
            style={pos ? {left: pos.left, top: pos.top} : {left: 0, top: 0, visibility: 'hidden'}}
        >
            {actions.map(a => (
                <button
                    key={a.key}
                    type="button"
                    role="menuitem"
                    className={a.danger ? 'is-danger' : undefined}
                    onClick={() => {
                        closeRef.current();
                        a.run();
                    }}
                ><FloatIcon name={a.icon} />{a.label}</button>
            ))}
        </div>,
        document.body
    );
};

/**
 * A floating window.
 *
 * It is a group like any other: it holds several panels and shows one at a
 * time, its tabs can be dragged out of it, and other tabs can be dropped into
 * it.  The only thing that makes it different is that it has a position of its
 * own instead of a place in the tree.
 */
/**
 * 没挪过的小窗放在那一组的哪个角：量出来的，而且跟着变。
 *
 * 组的大小变（拖分隔条、改浏览器窗口）、组里换页签（换了面板，避让区就换了）、
 * 面板自己的避让区动了（造型编辑器收起属性栏是一段 transform 过渡，造型条折叠是
 * 一段 max-height 过渡 —— 都会冒出 transitionend），任一发生都重新量一次。
 * 还有一种不动声色的：面板刚挂上来时把避让区写到自己根节点的行内样式上（造型条的
 * 高度得量了才知道），谁的盒子都没变 —— 所以连那个节点的 style / class 一起盯。
 * 只在真需要（小窗、且用户没挪过）的时候挂观察器。
 */
const useMiniCorner = (
    groupId: string | null, kind: string | null, aspect: number, enabled: boolean
): Rect | null => {
    const [rect, setRect] = useState<Rect | null>(null);
    useLayoutEffect(() => {
        if (!enabled || !groupId) {
            setRect(null);
            return;
        }
        const el = document.querySelector<HTMLElement>(
            `.dock-group[data-group-id="${CSS.escape(groupId)}"]`
        );
        if (!el) {
            setRect(null);
            return;
        }
        const update = (): void => {
            const next = miniRectFor(groupId, aspect);
            setRect(prev => (prev && next &&
                prev.x === next.x && prev.y === next.y &&
                prev.width === next.width && prev.height === next.height)
                ? prev
                : next);
        };
        // 只认改几何的过渡；标签的颜色过渡每次悬停都在冒，不值得为它量一遍。
        const onTransition = (e: TransitionEvent): void => {
            if (/^(transform|width|height|max-height|left|right|top|bottom)$/.test(e.propertyName)) {
                update();
            }
        };
        const ro = new ResizeObserver(update);
        ro.observe(el);
        /*
         * 还要盯住声明避让区的那块面板自己。
         *
         * 面板刚挂上来的那一帧避让区还是 0：造型编辑器得先量出造型条多高，才把
         * --p2-tl-h 写到自己根节点的行内样式上，而那要等它自己的 ResizeObserver
         * 下一帧送来。这期间组的盒子没变、组上也没有过渡，上面那两个观察器都不叫，
         * 小窗就停在一个少扣了一条造型条的角上 —— 正好压住造型条，直到碰一下造型条，
         * 折叠动画的 transitionend 冒上来才纠正。所以改成盯它的行内样式（自定义属性
         * 写在那儿）和类名（属性栏收起是换类名），一写上来就重新量。
         */
        let host: HTMLElement | null = null;
        const mo = new MutationObserver(update);
        const rebind = (): void => {
            const next = insetHostOf(el);
            if (next === host) {
                return;
            }
            if (host) {
                ro.unobserve(host);
            }
            mo.disconnect();
            host = next;
            if (host) {
                ro.observe(host);
                mo.observe(host, {attributes: true, attributeFilter: ['style', 'class']});
            }
        };
        // 面板可能比这个副作用晚一步才挂进来，头几帧追着量，之后交给观察器。
        let left = 10;
        let raf = 0;
        const tick = (): void => {
            rebind();
            update();
            raf = --left > 0 ? requestAnimationFrame(tick) : 0;
        };
        tick();
        el.addEventListener('transitionend', onTransition);
        window.addEventListener('resize', update);
        return () => {
            cancelAnimationFrame(raf);
            ro.disconnect();
            mo.disconnect();
            el.removeEventListener('transitionend', onTransition);
            window.removeEventListener('resize', update);
        };
    }, [groupId, kind, aspect, enabled]);
    return rect;
};

type Phase = 'idle' | 'morph' | 'enter' | 'leave';

/**
 * 形态切换滑过去要多久。和 dock.css 里 `.dock-float.is-morphing` 的时长是同一个
 * 数，改一处必须改另一处 —— 这边只拿它当「什么时候把 pin 摘掉」的定时器。
 *
 * 180ms。原来写的是 260ms，太长了：这套界面刚把四个页签的切换统一成 140ms，
 * 「短、轻、不抢戏」是定下来的调子。窗口挪的距离比页签那 4px 大得多，所以比
 * 140 多给一点，但不能多到让人等 —— 最大化是个高频动作，等第二下的时候就烦了。
 * 曲线也换成和页签、资源瓦片同一条减速曲线（0.2, 0, 0, 1）：这套界面里「东西
 * 动起来」就是这个手感，原来那条 (0.2, 0.8, 0.2, 1) 起步太猛，像被弹出去的。
 */
const MORPH_MS = 180;

/** 一扇窗此刻画在哪：left/top/width/height 都是相对 offsetParent 的像素。 */
type MorphBox = {x: number; y: number; w: number; h: number; head: number};

const MORPH_PIN = 'is-morph-pin';

/** 正在往胶囊里缩 / 从胶囊里长出来：那一档只淡入淡出，不再叠一层缩放。 */
const CHIP_MORPH = 'is-chipmorph';

/**
 * 每扇窗上次缩进了哪颗胶囊。
 *
 * 拿回来的时候胶囊已经从页签条上撤了（同一次提交里窗口不再是 hidden），量不到 ——
 * 所以缩进去的时候先记下来。
 */
const chipSeen = new Map<string, MorphBox>();

const boxOf = (el: HTMLElement): MorphBox => ({
    // 全局 `box-sizing: border-box`，所以 offsetWidth 和 CSS 的 width 说的是同一个盒子。
    x: el.offsetLeft,
    y: el.offsetTop,
    w: el.offsetWidth,
    h: el.offsetHeight,
    head: (el.querySelector('.dock-float-head') as HTMLElement | null)?.offsetHeight ?? 0
});

/**
 * React 这次提交想把这扇窗画在哪。
 *
 * 滑动期间元素被 pin 用 !important 摁着，boxOf 量到的是它此刻**看上去**的位置，
 * 拿不到这个；只能把行内 style 读回来。贴边的窗没有行内几何，那时给 null。
 */
const styleBox = (el: HTMLElement, head: number): MorphBox | null => {
    const n = (v: string): number => parseFloat(v);
    const box = {x: n(el.style.left), y: n(el.style.top), w: n(el.style.width), h: n(el.style.height), head};
    return [box.x, box.y, box.w, box.h].every(v => Number.isFinite(v)) ? box : null;
};

/** 把一组几何写进 pin 用的自定义属性里。 */
const writeBox = (el: HTMLElement, box: MorphBox): void => {
    el.style.setProperty('--morph-x', `${box.x}px`);
    el.style.setProperty('--morph-y', `${box.y}px`);
    el.style.setProperty('--morph-w', `${box.w}px`);
    el.style.setProperty('--morph-h', `${box.h}px`);
    el.style.setProperty('--morph-head', `${box.head}px`);
};

/**
 * 页签条上那颗胶囊此刻在哪 —— 换算到这扇窗自己的坐标系里。
 *
 * 两边的 `offsetParent` 不是同一个（窗口浮在 dock 上，胶囊长在标签条里），所以
 * 只能过一趟屏幕坐标。
 * @param el 这扇窗的框。
 * @param winId 窗口 id。
 * @return 胶囊的矩形；页签条上没有它就给 null。
 */
const chipBoxFor = (el: HTMLElement, winId: string): MorphBox | null => {
    const chip = document.querySelector<HTMLElement>(
        `.dock-tab-chip[data-chip-for="${CSS.escape(winId)}"]`
    );
    const host = el.offsetParent as HTMLElement | null;
    if (!chip || !host) {
        return null;
    }
    const box = chip.getBoundingClientRect();
    const base = host.getBoundingClientRect();
    return {
        x: box.left - base.left, y: box.top - base.top,
        w: box.width, h: box.height, head: 0
    };
};

/**
 * 收起：从现在的位置缩进胶囊里。
 *
 * `playMorph` 是「起点给我、终点自己量」，这里反过来 —— 终点不是这扇窗该在的
 * 地方，而是页签条上那颗胶囊。
 * @param el 这扇窗的框。
 * @param to 胶囊的矩形。
 */
const playCollapse = (el: HTMLElement, to: MorphBox): void => {
    el.classList.remove('is-morphing');
    clearBox(el);
    writeBox(el, boxOf(el));
    el.classList.add(MORPH_PIN, CHIP_MORPH);
    // 冲刷，理由同 playMorph：让起点先被算成一次完整的样式。
    void el.offsetWidth;
    el.classList.add('is-morphing');
    writeBox(el, to);
};

const clearBox = (el: HTMLElement): void => {
    el.classList.remove(CHIP_MORPH);
    el.classList.remove(MORPH_PIN);
    ['--morph-x', '--morph-y', '--morph-w', '--morph-h', '--morph-head']
        .forEach(name => el.style.removeProperty(name));
};

/**
 * 这台机器上动效要打几折：主题的 `--g-motion`，系统说要减少动态效果就是 0。
 *
 * 主题里「关掉动效」给的是 0.02 而不是 0（见 themes/model.ts：有几处在等
 * transitionend 收尾，时长为零那个事件就不来了）。所以判断「别演」不能看
 * 等于零，得看它小不小 —— 3.6ms 的滑动本来也没人看得见。
 */
const motionScale = (el: HTMLElement): number => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return 0;
    }
    const n = parseFloat(getComputedStyle(el).getPropertyValue('--g-motion'));
    return Number.isFinite(n) ? n : 1;
};

/**
 * 真的把这一次几何变化播出来，返回落点（留给下一次切换当起点）。
 *
 * ## 为什么要这么绕
 *
 * CSS 过渡的条件是：**变化发生之前**，元素上已经声明了 transition，而且旧值已经
 * 被浏览器解析过一次。原来的写法是「React 提交里同时写进新的 left/top/width/height
 * 和 is-morphing 类」—— 浏览器下一次算样式的时候看到的是「新几何」这一个结果，
 * 起点根本没存在过，于是 260ms 的过渡一次都没播过，窗口一直是硬跳的。
 *
 * 所以这里手动把「一次变化」拆成两次样式解析：
 *
 *   1. 先把过渡摘掉，让元素落到 React 这次提交算出来的样子，量下来当**终点**；
 *   2. 把几何强行摁回**起点**（is-morph-pin + 自定义属性，`!important` 盖过行内
 *      style 和 .is-snap-* 那几条 CSS）；
 *   3. 读一次 offsetWidth 逼浏览器把「起点、没有过渡」算出来 —— 这一下就是那个
 *      缺掉的起点；
 *   4. 这才挂上 is-morphing 并把属性改成终点。变化发生在过渡已经声明之后，过渡
 *      跑起来。
 *
 * ## 为什么是 pin 而不是「晚一帧再写新几何」
 *
 * 晚一帧（两拍 rAF）也能凑出起点，但它要让 React 先渲染一次旧形态、再渲染一次新
 * 形态，窗口里的面板会跟着多渲染一次 —— 舞台面板每次重渲染都会同步量容器、重算
 * 画布尺寸（见 StagePanel），白白多算一遍。pin 只动这一个 DOM 节点的样式，React
 * 一次提交就够了。
 *
 * ## 为什么终点也要 pin 住，不是「松手让 CSS 自己走」
 *
 * 贴边和最大化的几何是 CSS 给的：`.is-snap-fill` 写的是 `right: 0; width: auto`。
 * 从 `width: 300px` 过渡到 `width: auto` 是没法插值的，浏览器只会跳过去。把两端
 * 都换算成像素自己驱动，四种形态切换才是同一条路。落定之后（定时器里）再把 pin
 * 摘掉，元素回到 CSS / 行内 style 说的那个几何 —— 数值一样，看不出来。
 *
 * ## 为什么不用 transform
 *
 * transform 会给窗口里所有 `position: fixed` 的后代造一个包含块：全屏舞台、下拉
 * 菜单、右键菜单会整块跑偏。dock.css 里 `.dock-body` 那条 `backwards` 的注释和
 * sound2 的 motion.css 都记过这个坑。
 */
const playMorph = (el: HTMLElement, from: MorphBox): MorphBox => {
    // 量终点之前先把过渡摘干净：不然这一次量本身（强制布局）就会启动一次奔向
    // 终点的过渡，接下来再把几何摁回起点，过渡会掉头往回跑。
    el.classList.remove('is-morphing');
    clearBox(el);
    const to = boxOf(el);
    if (from.x === to.x && from.y === to.y && from.w === to.w && from.h === to.h) {
        return to;
    }
    writeBox(el, from);
    el.classList.add(MORPH_PIN);
    // 冲刷：让浏览器把「起点 + 没有过渡」当成一次完整的样式解析算出来。
    void el.offsetWidth;
    el.classList.add('is-morphing');
    writeBox(el, to);
    return to;
};

/**
 * 换形态的时候动一下，别跳。
 *
 * 普通 ↔ 小窗、最大化 / 还原 / 贴边、换上下文挪位置：滑过去（见 playMorph）；
 * 收起：淡出再卸载（is-leaving，留 180ms）；从收起回来：淡入（is-entering）。
 * 拖动中不算 —— 位置是一帧一帧写的，带着过渡会拖不动。
 *
 * 贴边 / 最大化也算一次形态切换：它们改的是 `win.snap`，mode 一直是 'normal'，
 * 所以 key 里必须带上 snap，不然这两个动作根本不会被当成切换。
 *
 * 判据是「画出来的结果变了」，不是「底下那一组换了页签」（`place` 是结果，见
 * FloatingView 里算它的地方）：声音和资源两个页签都把舞台收起来，互相切换时结果
 * 一模一样，不该再演一遍折叠。
 */
const useMorph = (
    frame: React.RefObject<HTMLDivElement | null>,
    winId: string,
    mode: string,
    place: string,
    snap: string,
    carried: boolean
): Phase => {
    const [phase, setPhase] = useState<Phase>('idle');
    const prevKey = useRef<string | null>(null);
    // 上一次提交结束时这扇窗画在哪。起点只能是「这次改动之前」量到的，而布局
    // 副作用已经跑在 DOM 改完之后了，所以必须上一轮就记好。
    const lastBox = useRef<MorphBox | null>(null);
    const timer = useRef(0);
    /** 正在滑向哪；没在滑就是 null。滑到一半终点变了要认出来。 */
    const aim = useRef<MorphBox | null>(null);
    /** 这一轮收起的缩放已经起手了，别每次重渲染都再来一次。 */
    const shrinking = useRef(false);

    /*
     * 没有依赖数组：每次重渲染都要重新记一遍 lastBox，不然拖完、拉完边框之后
     * 记的还是上上次的位置，下一次切换就会从一个早就不在那儿的盒子滑过来。
     * 真正要不要动，看 key 变没变。
     */
    useLayoutEffect(() => {
        const el = frame.current;
        const key = `${mode}|${place}|${snap}`;
        const prev = prevKey.current;
        prevKey.current = key;
        const from = lastBox.current;
        const changed = prev !== null && prev !== key && !carried;
        if (!changed) {
            if (el) {
                /*
                 * 缩进胶囊只能在这儿做。
                 *
                 * 按下「收起」那一次渲染这儿还没有节点（见下面 `!el` 那段的说明）：
                 * 相位是这一次才定成 leave 的，元素要到下一次渲染才挂回来播淡出。
                 * 那一次 key 没变，走的就是这条「没改动」的路 —— 所以动画要在这里
                 * 起手，起点是元素此刻的样子，也就是它收起前待的地方。
                 */
                if (phase === 'leave' && !shrinking.current) {
                    const into = chipBoxFor(el, winId);
                    if (into && motionScale(el) >= 0.1) {
                        shrinking.current = true;
                        chipSeen.set(winId, into);
                        playCollapse(el, into);
                        return;
                    }
                }
                /*
                 * 滑到一半终点挪了：接着滑过去，别落地之后再跳一下。
                 *
                 * 小窗贴的那个角是量出来的，而面板的避让区常常晚一帧才写上来
                 * （造型编辑器要先量造型条），于是这一段滑动起手时瞄的还是旧角落。
                 * 元素这会儿被 pin 摁着，改行内 style 没用，得把新终点写进 pin 里 ——
                 * 过渡还在跑，它自己就拐过去了。
                 */
                if (phase === 'morph' && aim.current && el.classList.contains(MORPH_PIN)) {
                    const want = styleBox(el, aim.current.head);
                    const at = aim.current;
                    if (want && (want.x !== at.x || want.y !== at.y ||
                        want.w !== at.w || want.h !== at.h)) {
                        aim.current = want;
                        writeBox(el, want);
                    }
                }
                lastBox.current = boxOf(el);
            }
            return;
        }
        shrinking.current = false;
        const prevMode = prev.split('|')[0];
        const next: Phase = mode === 'hidden' ? 'leave' : prevMode === 'hidden' ? 'enter' : 'morph';
        setPhase(next);
        /*
         * 收起去的那一下这儿还没有节点：这次渲染 phase 还是 idle，FloatingView
         * 直接返回了 null。setPhase('leave') 之后它才会挂回来播淡出 —— 所以
         * 定相位要在拿到节点之前做，别被这个 return 挡住。
         */
        if (!el) {
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => setPhase('idle'), 190);
            return;
        }
        /*
         * 起点：正在滑的时候元素被 pin 着，量到的就是它此刻**看上去**的样子 ——
         * 连点两下最大化不会从半路跳回去，第二段接着第一段走。
         */
        const scale = motionScale(el);
        /*
         * 收起 / 拿回来走胶囊。
         *
         * 原先这两下只是淡出淡入，窗口凭空没了 —— 它其实是去了页签条右端那颗胶囊
         * 里，但屏幕上没有任何东西说这件事。现在它缩进那颗胶囊、再从那儿长回来，
         * 「折叠到哪去了」自己就看得见了。胶囊找不到（那一组的标签条没画出来）就
         * 退回原来的淡出淡入。
         */
        if (next === 'leave') {
            const into = chipBoxFor(el, winId);
            if (into && scale >= 0.1) {
                chipSeen.set(winId, into);
                playCollapse(el, into);
                window.clearTimeout(timer.current);
                timer.current = window.setTimeout(() => {
                    setPhase('idle');
                    clearBox(el);
                }, Math.round(MORPH_MS * scale) + 60);
                return;
            }
        }
        const outOf = next === 'enter' ? chipSeen.get(winId) ?? null : null;
        if (next === 'enter') {
            chipSeen.delete(winId);
        }
        const start = outOf ?? (el.classList.contains(MORPH_PIN) ? boxOf(el) : from);
        const sliding = (next === 'morph' || (next === 'enter' && outOf))
            && !!start && scale >= 0.1;
        if (sliding && outOf) {
            el.classList.add(CHIP_MORPH);
        }
        lastBox.current = sliding ? playMorph(el, start as MorphBox) : boxOf(el);
        aim.current = sliding ? lastBox.current : null;
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
            setPhase('idle');
            aim.current = null;
            // 落定了再松手：pin 一摘，元素回到 CSS / 行内 style 的几何，值是一样的。
            clearBox(el);
            // 时长跟着 --g-motion 打折，收尾也得跟着，不然「快」「关」两档下
            // 窗口的几何会被 pin 多摁两百毫秒 —— 这期间改浏览器窗口大小它不跟。
        }, Math.round((next === 'leave' ? MORPH_MS + 20 : next === 'morph' ? MORPH_MS : 220) * scale) + 40);
    });

    useEffect(() => () => window.clearTimeout(timer.current), []);
    return phase;
};

const FloatingView: React.FC<{win: FloatingWindow; zRank: number}> = ({win, zRank}) => {
    const dock = useDock();
    const {lockedFloatTitlebar} = useSettings();
    useTearOffVersion();
    const detached = getDetachedSession(win.id);
    const isDetached = Boolean(detached);
    // 跟随窗口预览文件时舞台浮窗按「文件」折叠（presentFloat 读它），变了要重画；装配翻页同理
    useFollowView();
    useRigView();
    const def = usePanelDef(win.active);
    const floatBody = useMaximiseMotion(win.active, dock.layout.maximised === win.active);
    const floatTarget = dock.dropTarget?.kind === 'float' && dock.dropTarget.windowId === win.id
        ? dock.dropTarget
        : null;
    const inserting = dock.drag && floatTarget && floatTarget.before !== undefined
        ? floatTarget.before
        : undefined;
    // 拖本窗口自己的标签调整顺序或经过本窗口正文时，不把整个浮窗染蓝；
    // 若是多标签浮窗/子窗口且拖到了左/右/上/下边缘，则允许展示分屏预览。
    const floatDropZone = floatTarget?.zone ?? 'center';
    const fromThisFloat = dock.drag?.source.kind === 'tab' &&
        dock.drag.panels.every(id => win.panels.includes(id));
    const canSplitSelf = fromThisFloat && win.panels.length > 1 && floatDropZone !== 'center';
    const merging = !!floatTarget && floatTarget.before === undefined && (!fromThisFloat || canSplitSelf);
    const carried = dock.drag?.source.kind === 'window' && dock.drag.source.windowId === win.id;
    // Being snapped to an edge is one fact -- the size it had before it was --
    // rather than a flag beside the geometry that could disagree with it.
    const snapped = !!win.restore;
    const filled = win.snap === 'fill';

    /*
     * 这扇窗此刻是什么形态、画在哪：跟着它贴的那一组的页签走，见 floatContext.ts。
     * 小窗没挪过的话角落要量 DOM，交给 useMiniCorner；量出来之前先不画（is-unplaced），
     * 免得按家的位置闪一下。
     */
    const shown = presentFloat(dock.layout, win);
    const mini = isDetached ? Boolean(detached?.mini) : shown.mode === 'mini';
    const kind = shown.context?.kind ?? null;
    const aspect = def?.aspect?.() ?? 4 / 3;
    const corner = useMiniCorner(shown.context?.groupId ?? null, kind, aspect, mini && !shown.rect);
    const rect: Rect | null = shown.mode === 'normal'
        ? shown.rect
        : (mini ? (shown.rect ? clampRect(shown.rect) : corner) : null);
    // 形态切换要在这个节点上量几何、摁几何，见 useMorph。
    const frame = useRef<HTMLDivElement | null>(null);
    // 收起去的那 180ms 还要画在原地淡出，所以记住最后一次画在哪。
    const lastRect = useRef<Rect | null>(null);
    if (rect) {
        lastRect.current = rect;
    }
    const box = rect ?? lastRect.current;
    const resize = useWindowResize(win.id, box ?? {x: win.x, y: win.y, width: win.width, height: win.height});
    /*
     * 「此刻该画成什么样」—— 形态切换的判据。
     *
     * 不能拿底下那一组的页签种类当判据：声音和资源都把舞台收起来，互相切换时结果
     * 没变，却会演一遍折叠。记过矩形的上下文要把矩形也带上，两个页签记的地方不一样
     * 才算变；没记过的一律按「家」算 —— 它跟着窗口自己走，拖动、拉边框每帧都在改，
     * 带上数值会把每一帧都当成一次形态切换。
     */
    const homely = !!rect && rect.x === win.x && rect.y === win.y &&
        rect.width === win.width && rect.height === win.height;
    const place = shown.rect && !homely
        ? `${shown.mode}:${shown.rect.x},${shown.rect.y},${shown.rect.width},${shown.rect.height}`
        : shown.mode;
    const phase = useMorph(
        frame, win.id, shown.mode, place,
        snapped ? win.snap ?? 'fill' : 'free', carried || resize.resizing
    );

    /*
     * 这两个 hook 必须排在下面那个提前返回之前：窗口进入 hidden（收起）时它会 return null，
     * 排在后面的 hook 这一轮就没调用，React 报「Rendered fewer hooks than expected」，整棵树卸载。
     */
    const [menu, setMenu] = useState<{x: number; y: number} | null>(null);
    // 搬完松手时浏览器还会补一个 click（指针还在跟着窗口走的小白条上），不能当成「点了一下」。
    const dragged = useRef(false);
    if (!isDetached && shown.mode === 'hidden' && phase !== 'leave') {
        return null;
    }
    const leaving = !isDetached && shown.mode === 'hidden';
    const title = def?.title ?? win.active;
    const here = kind ? kindTitle(kind) : '';
    /*
     * 布局锁着：锁的是**停靠布局**（组、分隔条、标签），浮窗不在这套结构里，照样能搬、能拉、
     * 能关。普通窗没有标题栏，窗口顶上只留一条 12px 的横条，里面一枚居中的小白条：按住它
     * 搬窗口，点一下它弹出小菜单（缩成小窗、收起、关闭）。好几页的窗仍留一排标签，按住标签
     * 右边的空白处搬，在那排上右键出同一个菜单；标签想拖出去、停靠回去这类改摆法的操作照旧
     * 被拒绝并在指针旁边说一声。
     */
    const locked = dock.locked;
    const lockedBar = locked && lockedFloatTitlebar;
    const usePill = !isDetached && locked && !lockedBar && win.panels.length < 2;
    // 停靠回布局是改摆法，锁着时不行，不列。贴边的窗没有「缩成小窗」和「收起」。
    const pillActions: PillAction[] = [
        ...(kind && !snapped ? [
            {key: 'mini', label: t('小窗'), icon: 'pip' as const, run: () => dock.setFloatMode(win.id, kind, 'mini')},
            {key: 'hide', label: t('收起'), icon: 'hide' as const, run: () => dock.setFloatMode(win.id, kind, 'hidden')}
        ] : []),
        {key: 'close', label: t('关闭'), icon: 'close' as const, danger: true, run: () => dock.close(win.active)}
    ];
    const openMenu = (x: number, y: number): void => setMenu({x, y});
    /*
     * 按住窗口把它搬走。标题栏和锁定时的小白条共用。
     *
     * Where it was taken hold of is measured on screen: the window's own x and y are
     * measured from the dock, and mixing the two moves the window by however far down
     * the page the dock begins.
     */
    const carry = (e: React.PointerEvent): void => {
        const box = (e.currentTarget.closest('.dock-float') as HTMLElement)
            ?.getBoundingClientRect();
        const offset = {
            x: e.clientX - (box?.left ?? e.clientX),
            y: e.clientY - (box?.top ?? e.clientY)
        };
        // Dragging the bar carries the whole window: it follows the
        // pointer, and lands wherever it is let go of.
        dragged.current = false;
        beginDragOnMove(e, pointer => {
            /*
             * 拖一个铺满的窗口，先把它收回原来的大小，再跟着指针走 ——
             * Windows 就是这么做的。
             *
             * 指针在标题栏上的**比例**位置保持不变，所以从右边拽的窗口
             * 收回去之后仍然在指针右边，不会突然跳到左边。
             */
            let take = offset;
            if (win.restore) {
                const across = box && box.width ? offset.x / box.width : 0.5;
                take = {
                    x: Math.round(across * win.restore.width),
                    y: Math.min(offset.y, 28)
                };
                // 只还原大小，位置交给 DragLayer —— 它每帧按
                // `指针 - offset` 摆窗口，而且是在 dock 的坐标系里算的。
                dock.unmaximiseFloating(win.id, {});
            }
            /*
             * 没挪过的小窗此刻的矩形是量出来的，布局里还没有。先把它
             * 写进去，接下来 DragLayer 每帧只给 x/y，宽高才有得接。
             */
            if (mini && rect) {
                dock.moveFloating(win.id, rect);
            }
            dock.startDrag({
                panels: win.panels,
                title: def?.title ?? win.active,
                source: {kind: 'window', windowId: win.id},
                offset: take,
                at: pointer
            });
        }, dragged);
    };

    const view = (
        <div
            ref={frame}
            className={`dock-float${isDetached ? ' is-tearoff' : ''}${
                detached?.fullscreen ? ' is-tearoff-fullscreen' : ''}${merging ? ' is-merge-target' : ''}${
                carried ? ' is-carried' : ''}${
                menu ? ' is-pill-open' : ''}${
                !isDetached && snapped ? ` is-snapped is-snap-${win.snap ?? 'fill'}` : ''}${
                mini ? ' is-mini' : ''}${
                win.panels.length > 1 ? ' has-tabs' : ''}${
                lockedBar && !mini ? ' has-titlebar' : ''}${
                !isDetached && mini && !box ? ' is-unplaced' : ''}${
                !isDetached && phase === 'morph' ? ' is-morphing' : ''}${
                !isDetached && phase === 'enter' ? ' is-entering' : ''}${
                leaving ? ' is-leaving' : ''}`}
            data-window-id={win.id}
            style={isDetached ? undefined : (snapped ? {zIndex: 30 + zRank} : {
                left: box?.x ?? win.x,
                top: box?.y ?? win.y,
                width: box?.width ?? win.width,
                height: box?.height ?? win.height,
                zIndex: 30 + zRank
            })}
            /*
             * 置顶推迟到下一拍。
             *
             * raiseFloating 会改 z 并触发整棵浮窗子树重渲染。它和标题栏那个
             * onPointerDown 是同一次派发里前后脚发生的，而重渲染会在
             * beginDragOnMove 正装监听器的时候把它脚下的节点换掉 —— 触屏上
             * （标题栏是 touch-action: none，浏览器要同步等处理器跑完）这一下
             * 直接把这次派发卡死：手指按上去整个窗口就没反应了。
             *
             * 置顶本来也不急于这一帧，挪到微任务里，等这次事件处理完再说。
             */
            onPointerDown={isDetached ? undefined : () => {
                queueMicrotask(() => dock.raiseFloating(win.id));
            }}
            onContextMenu={!isDetached && locked && !mini ? e => {
                // 面板内部已处理右键（如积木工作区、角色栏等）或输入框内保留原生右键，不抢占。
                if (e.defaultPrevented) {
                    return;
                }
                const target = e.target as HTMLElement | null;
                if (target?.closest('input, textarea, [contenteditable="true"]')) {
                    return;
                }
                e.preventDefault();
                openMenu(e.clientX, e.clientY + 8);
            } : undefined}
        >
            <div
                className="dock-float-head"
                onPointerDown={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (isDetached) {
                        if (e.button === 0) {
                            beginDetachedDrag(win.id, e.clientX, e.clientY);
                        }
                        return;
                    }
                    // 贴边的窗没有「搬」：搬就要先还原大小，那是改摆法。
                    if (locked && snapped) {
                        dragged.current = false;
                        return;
                    }
                    carry(e);
                }}
                /*
                 * 点一下横条弹菜单。点击要在这里接，不能挂在里面的小白条上：按下时指针被捕获到
                 * 标题栏（见 beginDragOnMove），抬手后的 click 是发给标题栏的。搬过的那一下
                 * 浏览器也会补一个 click，用 dragged 挡掉。
                 */
                onClick={usePill && !mini ? e => {
                    if (dragged.current) {
                        dragged.current = false;
                        return;
                    }
                    const r = e.currentTarget.getBoundingClientRect();
                    openMenu(r.left + r.width / 2, r.bottom + 4);
                } : undefined}
                /* 双击标题栏：普通窗口最大化 / 还原，跟系统窗口一样；小窗是展开。 */
                onDoubleClick={e => {
                    if ((e.target as HTMLElement).closest('.dock-float-btn, .dock-tab')) {
                        return;
                    }
                    if (isDetached) {
                        if (mini) {
                            toggleDetachedMini(win.id);
                        } else {
                            toggleMaximizeDetachedWindow(win.id);
                        }
                        return;
                    }
                    if (mini && kind) {
                        dock.setFloatMode(win.id, kind, 'normal');
                        return;
                    }
                    if (locked) {
                        return;
                    }
                    dock.maximiseFloating(win.id);
                }}
            >
                {mini ? (
                    /*
                     * 小窗的标题栏：名字、展开、收起。独立子窗口小窗时额外保留图钉/最小化/关闭。
                     */
                    <>
                        <span className="dock-float-title">{title}</span>
                        <button
                            type="button"
                            className="dock-float-btn"
                            title={t('展开')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => {
                                if (isDetached) {
                                    toggleDetachedMini(win.id);
                                } else if (kind) {
                                    dock.setFloatMode(win.id, kind, 'normal');
                                }
                            }}
                        ><FloatIcon name="expand" /></button>
                        {isDetached ? (<>
                        <button
                            type="button"
                            className={`dock-float-btn${detached?.alwaysOnTop ? ' is-pinned' : ''}`}
                            title={detached?.alwaysOnTop ? t('取消置顶') : t('始终置顶')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => toggleDetachedPin(win.id)}
                        ><FloatIcon name="pin" /></button>
                        <button
                            type="button"
                            className="dock-float-btn"
                            title={t('最小化')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => minimizeDetachedWindow(win.id)}
                        ><FloatIcon name="minimize" /></button>
                        <button
                            type="button"
                            className="dock-float-btn is-close"
                            title={t('关闭')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => {
                                cleanupDetachedWindow(win.id);
                                for (const p of [...win.panels]) {
                                    dock.close(p);
                                }
                            }}
                        ><FloatIcon name="close" /></button>
                        </>) : (
                        <button
                            type="button"
                            className="dock-float-btn"
                            title={t('收起到「{here}」顶栏', {here})}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => kind && dock.setFloatMode(win.id, kind, 'hidden')}
                        ><FloatIcon name="hide" /></button>
                        )}
                    </>
                ) : (
                    <>
                        {usePill ? (
                            /* 小白条：按住搬，点一下弹菜单。整条 12px 都是搬的地方（标题栏的按下处理）。 */
                            <button
                                type="button"
                                className="dock-float-pill"
                                title={t('拖动窗口，点击打开菜单')}
                                aria-label={t('窗口菜单')}
                                aria-haspopup="menu"
                            />
                        ) : win.layout ? (
                            <div className="dock-float-title">{def?.title ?? win.active}</div>
                        ) : (
                            <div className="dock-float-tabs">
                                {win.panels.map(id => (
                                    <React.Fragment key={id}>
                                        {inserting === id ? <div className="dock-tab-insert" /> : null}
                                        <FloatTab windowId={win.id} panel={id} active={id === win.active} />
                                    </React.Fragment>
                                ))}
                                {inserting === null ? <div className="dock-tab-insert" /> : null}
                            </div>
                        )}
                        {/*
                          * 贴着某一组的时候才有「缩成小窗」和「收起」：它们说的是「在这个
                          * 页签下」怎么画，没贴着组就没有「这个页签」。提示里写明是哪个页签，
                          * 不然按完切到别的页签它又出现了，会以为按钮坏了。
                          *
                          * 顺序是 浮出独立窗口（多标签时）、缩小、停靠、收起、最大化、关闭：
                          * 收起挨着关闭，两个「让它从眼前消失」的放一起；停靠是「换个地方待着」，夹在中间。
                          * 锁定态下若用户开启「锁定布局时显示浮窗标题栏」，保留小窗、收起与关闭按钮。
                          */}
                        {isDetached ? (<>
                        <button
                            type="button"
                            className={`dock-float-btn${detached?.alwaysOnTop ? ' is-pinned' : ''}`}
                            title={detached?.alwaysOnTop ? t('取消置顶') : t('始终置顶')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => toggleDetachedPin(win.id)}
                        ><FloatIcon name="pin" /></button>
                        <button
                            type="button"
                            className="dock-float-btn"
                            title={t('最小化')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => minimizeDetachedWindow(win.id)}
                        ><FloatIcon name="minimize" /></button>
                        <button
                            type="button"
                            className="dock-float-btn"
                            title={detached?.maximized ? t('还原') : t('最大化')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => toggleMaximizeDetachedWindow(win.id)}
                        ><FloatIcon name={detached?.maximized ? 'restore' : 'maximise'} /></button>
                        <button
                            type="button"
                            className="dock-float-btn is-close"
                            title={t('关闭')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => {
                                cleanupDetachedWindow(win.id);
                                for (const p of [...win.panels]) {
                                    dock.close(p);
                                }
                            }}
                        ><FloatIcon name="close" /></button>
                        </>) : !locked ? (<>
                        {win.panels.length > 1 ? (
                            <button
                                type="button"
                                className="dock-float-btn"
                                title={t('浮出为独立窗口')}
                                onPointerDown={e => e.stopPropagation()}
                                onClick={() => {
                                    const r = frame.current?.getBoundingClientRect();
                                    const w = win.restore?.width ?? Math.round(r?.width ?? win.width);
                                    const h = win.restore?.height ?? Math.round(r?.height ?? win.height);
                                    dock.float(win.active, {
                                        x: Math.max(8, (r?.left ?? 120) + 24),
                                        y: Math.max(8, (r?.top ?? 120) + 24),
                                        width: Math.max(280, w),
                                        height: Math.max(180, h)
                                    });
                                }}
                            ><FloatIcon name="popout" /></button>
                        ) : null}
                        {kind && !snapped ? (
                            <button
                                type="button"
                                className="dock-float-btn"
                                title={t('缩成小窗（「{here}」页签下）', {here})}
                                onPointerDown={e => e.stopPropagation()}
                                onClick={() => dock.setFloatMode(win.id, kind, 'mini')}
                            ><FloatIcon name="pip" /></button>
                        ) : null}
                        <button
                            type="button"
                            className="dock-float-btn"
                            title={t('停靠回布局')}
                            onPointerDown={e => e.stopPropagation()}
                            /*
                             * 一步做完，不是「关掉再打开」。
                             *
                             * 关掉会把它当前的位置记下来，打开又照着那份记忆放回去 ——
                             * 而对一个正待在自己窗口里的面板来说，那份记忆就是这个窗口，
                             * 按钮于是什么也不做。先忘掉也没用，中间那次关闭会重新记一遍。
                             */
                            onClick={() => dock.dockBack(win.active)}
                        ><FloatIcon name="dock" /></button>
                        {kind && !snapped ? (
                            <button
                                type="button"
                                className="dock-float-btn"
                                title={t('收起到「{here}」顶栏', {here})}
                                onPointerDown={e => e.stopPropagation()}
                                onClick={() => dock.setFloatMode(win.id, kind, 'hidden')}
                            ><FloatIcon name="hide" /></button>
                        ) : null}
                        <button
                            type="button"
                            className="dock-float-btn"
                            title={filled ? t('还原') : t('最大化')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => dock.maximiseFloating(win.id)}
                        ><FloatIcon name={filled ? 'restore' : 'maximise'} /></button>
                        <button
                            type="button"
                            className="dock-float-btn is-close"
                            title={t('关闭')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => dock.close(win.active)}
                        ><FloatIcon name="close" /></button>
                        </>) : lockedBar ? (<>
                        {kind && !snapped ? (
                            <button
                                type="button"
                                className="dock-float-btn"
                                title={t('缩成小窗（「{here}」页签下）', {here})}
                                onPointerDown={e => e.stopPropagation()}
                                onClick={() => dock.setFloatMode(win.id, kind, 'mini')}
                            ><FloatIcon name="pip" /></button>
                        ) : null}
                        {kind && !snapped ? (
                            <button
                                type="button"
                                className="dock-float-btn"
                                title={t('收起到「{here}」顶栏', {here})}
                                onPointerDown={e => e.stopPropagation()}
                                onClick={() => dock.setFloatMode(win.id, kind, 'hidden')}
                            ><FloatIcon name="hide" /></button>
                        ) : null}
                        <button
                            type="button"
                            className="dock-float-btn is-close"
                            title={t('关闭')}
                            onPointerDown={e => e.stopPropagation()}
                            onClick={() => dock.close(win.active)}
                        ><FloatIcon name="close" /></button>
                        </>) : null}
                    </>
                )}
            </div>
            {/* Maximised, this same body grows to cover the window; it is
                never drawn a second time.  See PanelBody. */}
            <div className={`dock-float-body${floatBody.shown ? ' is-maximised' : ''}`}
                ref={floatBody.ref}
                data-panel-id={win.active}
            >
                {/* 里面的面板问「我是小窗还是普通窗」，从这儿答；见 floatMode.ts。 */}
                <FloatModeContext.Provider value={mini ? 'mini' : 'normal'}>
                    {win.layout ? (
                        <NodeView node={win.layout} />
                    ) : def ? (
                        <PanelBoundary name={def.title ?? win.active}>{def.render()}</PanelBoundary>
                    ) : <div className="dock-missing">{t('面板 {active} 不存在', {active: win.active})}</div>}
                </FloatModeContext.Provider>
            </div>
            {/* 贴边或独立窗口全屏/最大化时不画缩放热区；独立窗口普通态通过热区触发 Windows 原生 8 向缩放。 */}
            {snapped || (isDetached && (detached?.maximized || detached?.fullscreen)) ? null : EDGES.map(edge => (
                <div
                    key={edge}
                    className={`dock-float-grip is-${edge}`}
                    onPointerDown={isDetached ? e => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        beginDetachedResize(win.id, edge);
                    } : resize.from(edge)}
                />
            ))}
            {menu ? <PillMenu at={menu} actions={pillActions} onClose={() => setMenu(null)} /> : null}
            {merging && !win.layout ? <div className={`dock-dropzone is-${floatDropZone}`} /> : null}
        </div>
    );

    return detached ? createPortal(view, detached.container) : view;
};

/** One tab in a floating window's title bar. */
const FloatTab: React.FC<{windowId: string; panel: PanelId; active: boolean}> =
    ({windowId, panel, active}) => {
        const dock = useDock();
        const def = usePanelDef(panel);
        return (
            <div
                className={`dock-tab is-float${active ? ' is-active' : ''}${
                    dock.drag?.panels.includes(panel) ? ' is-dragging' : ''}`}
                data-panel-id={panel}
                onPointerDown={e => {
                    e.stopPropagation();
                    dock.raiseFloating(windowId);
                    dock.activate(panel);
                    // 拖动标签页始终只拖动标签页本身（跨主窗口与子窗口均可预览合并/分屏，落到桌面空白时再新建独立子窗口）。
                    beginDragOnMove(e, (pointer, offset) => dock.startDrag({
                        panels: [panel],
                        title: def?.title ?? panel,
                        source: {kind: 'tab'},
                        offset,
                        at: pointer
                    }));
                }}
                onDoubleClick={() => dock.toggleMaximise(panel)}
            >
                <span className="dock-tab-title">{def?.title ?? panel}</span>
            </div>
        );
    };

const MaximisedView: React.FC<{panel: PanelId}> = ({panel}) => {
    const dock = useDock();
    const def = usePanelDef(panel);
    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            // A drag in progress claims Escape first, to call itself off; that
            // press is not also a request to un-maximise.
            if (e.key === 'Escape' && !e.defaultPrevented) {
                dock.toggleMaximise(panel);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [dock, panel]);

    /*
     * Only the chrome.
     *
     * The panel itself is not drawn again here -- it is the one already
     * mounted in its group, grown to cover the window (see PanelBody).  A
     * second copy would be a second live panel: two stages claiming one
     * canvas, or two Blockly workspaces of one page.
     */
    return (
        <div
            className="dock-maximised-head"
            // 双击标题栏还原，和进来时一样
            onDoubleClick={e => {
                if (!(e.target as HTMLElement).closest('.dock-float-btn')) {
                    dock.toggleMaximise(panel);
                }
            }}
        >
            <span className="dock-float-title">{def?.title ?? panel}</span>
            <button
                type="button"
                className="dock-float-btn"
                title={t('还原 (Esc)')}
                aria-label={t('还原 (Esc)')}
                onClick={() => dock.toggleMaximise(panel)}
            ><FloatIcon name="restore" /></button>
        </div>
    );
};

/** 每一组、每扇窗此刻亮着的面板，拼成一个可比较的串。 */
const shownPanels = (layout: DockLayout): string => {
    const out: string[] = [];
    const walk = (node: DockNode): void => {
        if (node.kind === 'group') {
            out.push(`${node.id}=${node.active ?? ''}`);
            return;
        }
        node.children.forEach(walk);
    };
    walk(layout.root);
    for (const w of layout.floating) {
        out.push(`${w.id}=${w.active ?? ''}`);
    }
    out.push(`max=${layout.maximised ?? ''}`);
    return out.join('|');
};

const DockRoot: React.FC = () => {
    const dock = useDock();
    const root = useRef<HTMLDivElement>(null);
    // 舞台借出 / 归还时舞台浮窗要跟着收起 / 回来（presentFloat 读它），重画一次
    const [, bumpLease] = useState(0);
    useEffect(() => onLeaseChanged(() => bumpLease(n => n + 1)), []);

    /*
     * 没贴着组的窗，按位置给它找一组贴上。
     *
     * 两种情况会走到这儿：上一版存下来的布局里根本没有这个字段；贴着的那一组被
     * 解散了（把它最后一个面板拖走）。拖放松手不在这儿处理 —— 那是 DockContext
     * 的 endDrag，它还要把当前形态钉进新上下文；这里只补字段，默认规则照常生效，
     * 老布局的用户切到造型时舞台就会缩下去，和新用户一样。
     *
     * 贴边的窗不管：铺满 / 半屏是用户明确要的，没有「压在谁上面」一说。
     */
    useEffect(() => {
        for (const w of dock.layout.floating) {
            if (w.restore || contextGroupOf(dock.layout, w)) {
                continue;
            }
            const rect = shownRectOf(w.id) ?? {x: w.x, y: w.y, width: w.width, height: w.height};
            const under = groupUnderRect(rect);
            if ((under ?? null) !== (w.contextGroupId ?? null)) {
                dock.setFloatContext(w.id, under);
            }
        }
        // 只看布局；dock 对象每次布局变都换，但不用它当依赖。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [dock.layout]);

    /*
     * 积木工作区的右键菜单画在 document 上，工作区被切走它不知道。
     *
     * 在菜单外面按下由 installBlocklyMenuDismiss 管；这里补上不经过指针的那几条路 ——
     * 快捷键换布局、别处的代码切页签 / 关面板 / 最大化。只看「每一组、每扇窗此刻亮着哪个
     * 面板」：浮窗被点到前面（z 变了）、拖分隔条都不算，不然在浮窗里的工作区上右键，
     * 菜单会被那一下「提到前面」自己关掉。
     */
    useEffect(() => installBlocklyMenuDismiss(), []);
    const shown = shownPanels(dock.layout);
    const shownWas = useRef(shown);
    useEffect(() => {
        if (shownWas.current !== shown) {
            shownWas.current = shown;
            hideBlocklyContextMenu();
            /*
             * 输入框、下拉、候选积木、拾色器也一样：它们挂在 document 上，层级比浮窗和
             * 别的面板都高，页签换走或开了新浮窗（主题工作室之类）它们还浮在上面。
             */
            dismissBlocklyChaff();
        }
    }, [shown]);

    /*
     * 锁 / 解锁那一下滑过去，别跳：缝、圆角、标签条、标题栏的尺寸只在这 240ms 里带过渡
     * （is-lock-anim）。平时不带 —— 拖分隔条、改窗口大小要跟手。
     *
     * 在渲染里认出「锁定状态变了」，让 is-locked 和 is-lock-anim 在同一次提交里上去：
     * 过渡取的是变化之后那份样式里的声明，两个类同时到就能播；晚一拍挂上去就晚了。
     */
    const lockedWas = useRef(dock.locked);
    const animUntil = useRef(0);
    const [, bumpAnim] = useState(0);
    if (lockedWas.current !== dock.locked) {
        lockedWas.current = dock.locked;
        animUntil.current = performance.now() + LOCK_ANIM_MS;
    }
    const animating = performance.now() < animUntil.current;
    useEffect(() => {
        if (!animating) {
            return undefined;
        }
        const timer = window.setTimeout(() => bumpAnim(n => n + 1), LOCK_ANIM_MS + 20);
        return () => window.clearTimeout(timer);
    }, [animating]);

    // 独立窗口拖回主窗口内部时实时切回悬浮窗并跟随光标；窗口缩放/位置变化时同步到布局模型。
    const dockRef = useRef(dock);
    dockRef.current = dock;
    const tearOffAppReady = useTearOffAppReady();
    useEffect(() => setTearOffCallbacks({
        onLiveMove: ({windowId, relX, relY, width, height, raise}) => {
            const box = root.current?.getBoundingClientRect();
            const x = Math.round(relX - (box?.left ?? 0));
            const y = Math.max(0, Math.round(relY - (box?.top ?? 0)));
            if (raise) {
                // 从独立子窗口实时拖回主窗口时，若当前标签页上下文默认会把舞台等浮窗折叠到顶栏，
                // 显式切为 normal，避免拖回瞬间窗口消失进右上角胶囊。
                const curWin = dockRef.current.layout.floating.find(w => w.id === windowId);
                if (curWin) {
                    const simulated = presentFloat(dockRef.current.layout, {...curWin, external: undefined});
                    if (simulated.context && simulated.mode === 'hidden') {
                        dockRef.current.setFloatMode(windowId, simulated.context.kind, 'normal');
                    }
                }
            }
            dockRef.current.moveFloating(windowId, {
                x,
                y,
                ...(width !== undefined ? {width: Math.round(width)} : {}),
                ...(height !== undefined ? {height: Math.round(height)} : {})
            });
            if (raise) {
                dockRef.current.raiseFloating(windowId);
            }
        },
        onResize: ({windowId, width, height}) => {
            dockRef.current.moveFloating(windowId, {
                width: Math.round(width),
                height: Math.round(height)
            });
        },
        onExternalChange: (windowId, external) => {
            if (external === null) {
                const curWin = dockRef.current.layout.floating.find(w => w.id === windowId);
                if (curWin) {
                    const simulated = presentFloat(dockRef.current.layout, {...curWin, external: undefined});
                    if (simulated.context && simulated.mode === 'hidden') {
                        dockRef.current.setFloatMode(windowId, simulated.context.kind, 'normal');
                    }
                }
            }
            dockRef.current.setFloatingExternal(windowId, external);
        },
        onMergeIntoWindow: ({panels, targetWindowId}) => {
            dockRef.current.mergeIntoFloating(panels, targetWindowId);
        }
    }), []);

    const prevFloatingIds = useRef<string[]>([]);
    useEffect(() => {
        void syncTearOffWithLayout(
            dock.layout.floating,
            panel => dockRef.current.panels.get(panel)?.title ?? panel,
            tearOffAppReady
        );
    }, [dock.layout.floating, tearOffAppReady]);
    useEffect(() => {
        const current = dock.layout.floating.map(w => w.id);
        for (const id of prevFloatingIds.current) {
            if (!current.includes(id)) {
                cleanupDetachedWindow(id);
            }
        }
        prevFloatingIds.current = current;
    }, [dock.layout.floating]);

    // 把浮窗的 z 压缩成 1..N 排名，避免反复切换焦点后 win.z 递增超过最大化（150）或全屏（400）层（#657）。
    const floatRank = new Map<string, number>();
    [...dock.layout.floating]
        .sort((a, b) => a.z - b.z)
        .forEach((w, i) => floatRank.set(w.id, i + 1));

    return (
        <div
            className={`dock-root${dock.locked ? ' is-locked' : ''}${animating ? ' is-lock-anim' : ''}`}
            ref={root}
        >
            <NodeView node={dock.layout.root} />
            {dock.layout.floating.map(w => (
                <FloatingView key={w.id} win={w} zRank={floatRank.get(w.id) ?? 1} />
            ))}
            {dock.layout.maximised ? <MaximisedView panel={dock.layout.maximised} /> : null}
            <DragLayer />
            <LockHint />
        </div>
    );
};

/** 锁 / 解锁的过渡时长，和 dock.css 里 .is-lock-anim 那几条同一个数。 */
const LOCK_ANIM_MS = 240;

/**
 * 「布局已锁定 · 解锁」：锁着的时候有人按住标签想拖、按在浮窗边上想拉，在指针旁边
 * 说一声。不挡操作、不抢焦点，两秒半自己走；按别处也走。「解锁」可以直接点。
 */
const LockHint: React.FC = () => {
    const dock = useDock();
    const hint = dock.lockHint;
    const box = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{left: number; top: number} | null>(null);
    useLayoutEffect(() => {
        if (!hint || !box.current) {
            setPos(null);
            return;
        }
        // 放在指针右下一点，贴着屏幕边就翻到另一侧
        const w = box.current.offsetWidth;
        const h = box.current.offsetHeight;
        let left = hint.x + 14;
        let top = hint.y + 18;
        if (left + w > window.innerWidth - 8) {
            left = Math.max(8, hint.x - w - 14);
        }
        if (top + h > window.innerHeight - 8) {
            top = Math.max(8, hint.y - h - 14);
        }
        setPos({left, top});
    }, [hint]);
    useEffect(() => {
        if (!hint) {
            return undefined;
        }
        const timer = window.setTimeout(() => dock.dismissLockHint(), 2600);
        const away = (e: PointerEvent): void => {
            if (!box.current?.contains(e.target as Node)) {
                dock.dismissLockHint();
            }
        };
        // 这一次按下还没抬手，等它抬起来之后的下一次按下才算「按别处」
        const arm = window.setTimeout(() => window.addEventListener('pointerdown', away, true), 0);
        return () => {
            window.clearTimeout(timer);
            window.clearTimeout(arm);
            window.removeEventListener('pointerdown', away, true);
        };
        // 只跟着这一次提示走
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hint]);
    if (!hint) {
        return null;
    }
    return (
        <div
            ref={box}
            key={hint.id}
            className="dock-lock-hint"
            role="status"
            style={pos ?? {left: hint.x + 14, top: hint.y + 18, visibility: 'hidden'}}
        >
            <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="5" y="10.5" width="14" height="10" rx="2.4" />
                <path d="M8.2 10.5V7.8a3.8 3.8 0 017.6 0v2.7" />
            </svg>
            <span>{t('布局已锁定')}</span>
            <span className="dock-lock-hint-dot" aria-hidden="true">·</span>
            <button
                type="button"
                onClick={() => {
                    setUserLock(dock, false);
                }}
            >{t('解锁')}</button>
        </div>
    );
};

export default DockRoot;
