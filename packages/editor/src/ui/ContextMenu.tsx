import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import './context-menu.css';
import {listenTouchDown} from './touchDown';
import {heldPress, swallowNextContextMenu} from './heldPress';
import {contributedMenuItems} from '@/plugins/contributions';
import {getActivePortalDocument} from '@/dock/tearOffBridge';

/**
 * A right-click menu, the shape 2.0's is: a small rounded card of items, the
 * dangerous one in red, kept inside the window wherever it was opened.
 *
 * It is drawn into the page rather than into whatever was right-clicked, so a
 * panel that clips its contents cannot cut it in half.
 *
 * 一项带上 `children` 就是一支子菜单，层数不限：每一层都是同一张卡片、同一套键盘，
 * 只是开的位置从「指针处」换成「贴着父项」。
 */

export interface ContextMenuItem {
    label: string;
    /** 有 `children` 的项自己不做事 —— 点它只是把那一支展开。 */
    onClick?: () => void;
    /**
     * 展开成下一层的那几项。
     *
     * 菜单长到一屏装不下时才用：一个悬停才看得见的动作，比排在外面的贵。
     */
    children?: ContextMenuItem[];
    /** Drawn in red, and always last: deleting something. */
    dangerous?: boolean;
    /** A line above it, for separating a group. */
    border?: boolean;
    /**
     * A glyph in front of the label.
     *
     * A node rather than a name: this file is shared by panels that draw their
     * icons from different sets, and it has no business knowing any of them.
     */
    icon?: React.ReactNode;
    /**
     * Greyed out and unclickable.
     *
     * An item that does not apply is kept and disabled rather than removed:
     * a menu whose items move around between openings has to be read afresh
     * every time.
     */
    disabled?: boolean;
    /**
     * Dim text at the right end -- the keyboard shortcut, or a one-word note
     * about what the item will do ("3 条", "到顶层").
     *
     * This is where a menu teaches the keyboard: someone who opens the menu
     * for 删除 twice and reads `Delete` beside it stops opening the menu.
     */
    hint?: string;
}

export interface ContextMenuState {
    /** Explicit semantic scope for plugin contributions; old callers remain generic. */
    scope?: string;
    subject?: unknown;
    x: number;
    y: number;
    items: ContextMenuItem[];
}

/** 悬停多久展开子菜单：短到不用等，长到扫过一排项时不会一路弹。 */
const OPEN_MS = 140;
/** 指针离开后多久才收 —— 斜着走向子菜单的路上不能收。 */
const CLOSE_MS = 260;
/** 子菜单与父项横向重叠这么多，指针不会从两张卡片的缝里掉出去。 */
const OVERLAP_PX = 4;
/** 卡片自己的上下留白，子菜单第一项要和父项对齐就得把它减掉（见 context-menu.css）。 */
const CARD_PAD_PX = 8;
/** 菜单离窗口边至少留这么多。 */
const EDGE_PX = 8;
/** 按住右键选项：离开按下的位置这么远，松手才算选择（见 ContextMenu 里的那段）。 */
const RELEASE_SLOP_PX = 8;
/** 同上：菜单弹出后至少这么久。 */
const RELEASE_MIN_MS = 150;

/**
 * 快捷键一律写成「Ctrl C」：键之间空一格、不带加号，和积木右键菜单一个写法。
 *
 * 各处传进来的写法不一样（角色栏 `Ctrl+C`、键位表 `Ctrl + C`、画板 `Ctrl C`），在画的
 * 地方收成一种，比去改几十处调用稳。不是快捷键的提示（「3 张」「双击」）原样留着。
 */
const keysText = (hint: string): string => (
    /^(Ctrl|Alt|Shift|Cmd|Win)\s*\+/.test(hint) ? hint.replace(/\s*\+\s*(?=\S)/g, ' ') : hint
);

/** 只留位置的矩形：DOMRect 是活的，存进 state 前先拍平。 */
interface Rect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

const rectOf = (el: Element): Rect => {
    const box = el.getBoundingClientRect();
    return {left: box.left, top: box.top, right: box.right, bottom: box.bottom};
};

/** 展开着的一支。 */
interface Branch {
    /** 父项在它那一层里的序号。 */
    index: number;
    /** 父项的矩形，子菜单贴着它开。 */
    anchor: Rect;
    /** 键盘或点击展开的才抢焦点；悬停展开的不抢，指针没打算离开手上这一层。 */
    focus: boolean;
}

/** 三角形三条边的同侧判定；点在边上也算在里面。 */
const inTriangle = (
    px: number, py: number,
    ax: number, ay: number, bx: number, by: number, cx: number, cy: number
): boolean => {
    const cross = (x1: number, y1: number, x2: number, y2: number): number =>
        ((x2 - x1) * (py - y1)) - ((y2 - y1) * (px - x1));
    const d1 = cross(ax, ay, bx, by);
    const d2 = cross(bx, by, cx, cy);
    const d3 = cross(cx, cy, ax, ay);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
};

interface LevelProps {
    depth: number;
    items: ContextMenuItem[];
    /** 第 0 层开在指针按下的地方；往下几层是 null。 */
    origin: {x: number; y: number} | null;
    /** 往下几层贴着父项开；第 0 层是 null。 */
    anchor: Rect | null;
    autoFocus: boolean;
    /** 这一层里正展开着的那一项。 */
    openIndex: number | null;
    onCard: (depth: number, el: HTMLDivElement | null) => void;
    /** 上一层往左翻了没有 —— 翻了的话这一层默认也往左，别一层左一层右。 */
    preferLeft: (depth: number) => boolean;
    onPlaced: (depth: number, rect: Rect, flipped: boolean) => void;
    /** 这一层的卡片被滚动了（装不下一屏时它自己能滚）。 */
    onScrolled: (depth: number) => void;
    onHover: (depth: number, index: number, item: ContextMenuItem, e: React.MouseEvent) => void;
    onEnter: (depth: number) => void;
    onLeave: (depth: number) => void;
    onOpen: (
        depth: number, index: number, anchor: Rect, focus: boolean,
        from: {x: number; y: number} | null
    ) => void;
    onBack: (depth: number) => void;
    onEscape: (depth: number, e: React.KeyboardEvent) => void;
    onPick: (item: ContextMenuItem) => void;
}

/**
 * 一层菜单，一张卡片。
 *
 * 每一层都是自己的 portal，谁也不套着谁：DOM 上不嵌套，键盘事件就不会从子菜单
 * 冒到父菜单上去，父菜单也就不会跟着子菜单一起挪焦点。
 */
const MenuLevel: React.FC<LevelProps> = props => {
    const {depth, items, origin, anchor, openIndex} = props;
    const card = useRef<HTMLDivElement | null>(null);
    const [at, setAt] = useState(() => (anchor ?
        {x: anchor.right - OVERLAP_PX, y: anchor.top - CARD_PAD_PX} :
        {x: origin?.x ?? 0, y: origin?.y ?? 0}));
    /** 往左翻了没有 —— 进场动画要往同一个方向飘，不能反着飞。 */
    const [flipped, setFlipped] = useState(false);

    /*
     * 键盘：挂载时焦点落到第一个能用的项，上下键在项之间走（首尾相接），Home / End
     * 跳两头；Enter / 空格由焦点所在的按钮自己触发 click。事件不往 React 树上冒 ——
     * 菜单 portal 在 body 上，但 React 的冒泡走组件树，方向键会跑进打开它的面板去
     * 挪选中。鼠标那套（hover、mousedown 捕获关菜单）不受影响：焦点不跟着指针走。
     *
     * 上下键只在当前这一层里走：子菜单是另一张卡片，querySelectorAll 取不到它的项。
     */
    const buttons = (): HTMLButtonElement[] => Array.from(
        card.current?.querySelectorAll<HTMLButtonElement>('.context-menu-item:not(:disabled)') ?? []
    );
    useEffect(() => {
        if (props.autoFocus) {
            buttons()[0]?.focus();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const onKeyDown = (e: React.KeyboardEvent): void => {
        const list = buttons();
        if (!list.length) {
            return;
        }
        const now = list.indexOf(document.activeElement as HTMLButtonElement);
        const focused = now < 0 ? null : list[now];
        let next: number;
        switch (e.key) {
        case 'ArrowDown':
            next = now < 0 ? 0 : (now + 1) % list.length;
            break;
        case 'ArrowUp':
            next = now < 0 ? list.length - 1 : (now - 1 + list.length) % list.length;
            break;
        case 'Home':
            next = 0;
            break;
        case 'End':
            next = list.length - 1;
            break;
        case 'ArrowRight': {
            // 焦点这一项有子菜单才归菜单管，否则照旧让它冒出去。
            const kids = focused?.dataset.hasChildren === 'yes';
            if (!kids || !focused) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            props.onOpen(depth, Number(focused.dataset.index), rectOf(focused), true, null);
            return;
        }
        case 'ArrowLeft':
            // 最外层没有「上一层」，让给打开菜单的那个面板。
            if (depth === 0) {
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            props.onBack(depth);
            return;
        case 'Escape':
            e.stopPropagation();
            props.onEscape(depth, e);
            return;
        case 'Enter':
        case ' ':
            e.stopPropagation();
            return;
        default:
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        list[next].focus();
    };

    // Nudged back inside the window if it would hang off an edge.  The
    // card is measured rather than guessed at: it is as wide as its
    // longest item, which no arithmetic here knows.
    //
    // Before the frame is drawn, not after: measuring in a plain effect
    // paints the menu once at the click point -- hanging off the edge, or
    // at wherever the previous menu was -- and moves it a frame later.
    //
    // 子菜单的账不一样：开在父项右边，右边装不下就翻到左边，下边装不下就整体上移。
    //
    // 比窗口还高的卡片：先上移到顶（下面两处的 Math.max(EDGE_PX, …)），再由样式表的
    // max-height 把它压进一屏、自己滚（context-menu.css）。量到的 height 已经是压过的，
    // 所以这里的算术不用知道这件事。窗口改了大小要重摆一次，不然矮下去的那一截还在外面。
    const {onPlaced, preferLeft} = props;
    const [resized, setResized] = useState(0);
    useEffect(() => {
        const again = (): void => setResized(n => n + 1);
        window.addEventListener('resize', again);
        return () => window.removeEventListener('resize', again);
    }, []);
    useLayoutEffect(() => {
        const portalDoc = getActivePortalDocument();
        const portalWin = portalDoc.defaultView ?? window;
        const vw = portalWin.innerWidth;
        const vh = portalWin.innerHeight;
        const box = card.current?.getBoundingClientRect();
        const width = box?.width || 208;
        const height = box?.height || Math.min((items.length * 36) + 16, vh - (EDGE_PX * 2));
        if (!anchor) {
            const ox = origin?.x ?? 0;
            const oy = origin?.y ?? 0;
            // 在窗口右/下边缘右键时反向（向左/向上）展开菜单，避免顶出窗口外。
            const x = ox + width > vw - EDGE_PX
                ? Math.max(EDGE_PX, Math.min(ox - width, vw - width - EDGE_PX))
                : Math.max(EDGE_PX, ox);
            const y = oy + height > vh - EDGE_PX
                ? Math.max(EDGE_PX, Math.min(oy - height, vh - height - EDGE_PX))
                : Math.max(EDGE_PX, oy);
            setAt({x, y});
            return;
        }
        // 先试上一层的方向，装不下再翻到另一边，两边都装不下就贴着窗口边。
        let toLeft = preferLeft(depth);
        let left = toLeft ? (anchor.left - width) + OVERLAP_PX : anchor.right - OVERLAP_PX;
        const fits = toLeft ?
            left >= EDGE_PX :
            left + width <= vw - EDGE_PX;
        if (!fits) {
            const alt = toLeft ? anchor.right - OVERLAP_PX : (anchor.left - width) + OVERLAP_PX;
            if (toLeft ? alt + width <= vw - EDGE_PX : alt >= EDGE_PX) {
                left = alt;
                toLeft = !toLeft;
            } else {
                left = Math.max(EDGE_PX, vw - width - EDGE_PX);
            }
        }
        let top = anchor.top - CARD_PAD_PX;
        if (top + height > vh - EDGE_PX) {
            top = vh - height - EDGE_PX;
        }
        top = Math.max(EDGE_PX, top);
        setAt({x: left, y: top});
        setFlipped(toLeft);
        // 安全三角要的是子菜单摆好之后的位置，量出来的那一份还停在初值上。
        onPlaced(depth, {left, top, right: left + width, bottom: top + height}, toLeft);
    }, [anchor, origin, items, depth, onPlaced, preferLeft, resized]);

    return createPortal(
        <div
            className={`context-menu${anchor ? ' is-submenu' : ''}${flipped ? ' is-left' : ''}`}
            ref={el => {
                card.current = el;
                props.onCard(depth, el);
            }}
            role="menu"
            // 认亲用：关菜单要问「这一下点在不在这棵菜单里」，而每一层都是自己的
            // portal，谁也不包着谁。
            data-context-menu={depth}
            style={{left: at.x, top: at.y}}
            onKeyDown={onKeyDown}
            onScroll={() => props.onScrolled(depth)}
            // 在菜单上再按右键：不出浏览器自己的菜单，也不冒到打开它的面板上再开一张。
            onContextMenu={e => {
                e.preventDefault();
                e.stopPropagation();
            }}
            onMouseEnter={() => props.onEnter(depth)}
            onMouseLeave={() => props.onLeave(depth)}
        >
            {items.map((item, n) => (
                <button
                    type="button"
                    // By place as well as by name: two items in one menu
                    // can honestly say the same thing.
                    key={`${n}:${item.label}`}
                    className={`context-menu-item${item.dangerous ? ' is-dangerous' : ''}${
                        item.border ? ' is-bordered' : ''}${
                        item.icon ? ' has-icon' : ''}${
                        openIndex === n ? ' is-open' : ''}`}
                    disabled={item.disabled}
                    data-index={n}
                    data-has-children={item.children?.length ? 'yes' : 'no'}
                    aria-haspopup={item.children?.length ? 'menu' : undefined}
                    aria-expanded={item.children?.length ? openIndex === n : undefined}
                    onMouseDown={e => e.stopPropagation()}
                    onMouseEnter={e => props.onHover(depth, n, item, e)}
                    onMouseMove={e => props.onHover(depth, n, item, e)}
                    onClick={e => {
                        // 点父项只是展开那一支：不关菜单，也不当成选了什么。
                        if (item.children?.length) {
                            props.onOpen(depth, n, rectOf(e.currentTarget), true, null);
                            return;
                        }
                        props.onPick(item);
                    }}
                >
                    {item.icon ? (
                        <span className="context-menu-icon">{item.icon}</span>
                    ) : null}
                    <span className="context-menu-label">{item.label}</span>
                    {item.hint ? (
                        <span className="context-menu-hint">{keysText(item.hint)}</span>
                    ) : null}
                    {item.children?.length ? (
                        <span className="context-menu-arrow" />
                    ) : null}
                </button>
            ))}
        </div>,
        getActivePortalDocument().body
    );
};

const ContextMenu: React.FC<{menu: ContextMenuState; onClose: () => void}> =
    ({menu, onClose}) => {
        const [branches, setBranches] = useState<Branch[]>([]);
        /** 展开的那几支，给回调用 —— 回调本身不该因为它变了就换一个。 */
        const branchesRef = useRef(branches);
        branchesRef.current = branches;
        /** 每一层的卡片，按层号存 —— 收起一层之后要把焦点送回父项。 */
        const cards = useRef<(HTMLDivElement | null)[]>([]);
        /** 展开和收起共用一个定时器：这一刻只可能在等其中一件事。 */
        const timer = useRef(0);
        /** 定时器在等谁，免得指针在同一项上抖一下就把 140ms 重新数一遍。 */
        const waiting = useRef<string>('');
        /** 每一层往哪边开，下一层照着来。 */
        const flips = useRef<boolean[]>([]);
        /** 安全三角：指针在父项上的位置 + 子菜单的矩形。 */
        const safe = useRef<{x: number; y: number; rect: Rect | null; depth: number; toLeft: boolean} | null>(null);
        /** 已经在卡片里处理掉的那一下 Escape，别让窗口上的监听再关一次。 */
        const eaten = useRef<Event | null>(null);

        // 每一层的项：第 0 层是菜单本身，往下顺着展开的那几支取 children。
        const rootItems = useMemo(() => [...menu.items, ...contributedMenuItems(menu)], [menu]);
        const levels: ContextMenuItem[][] = [rootItems];
        for (const branch of branches) {
            const kids = levels[levels.length - 1][branch.index]?.children;
            if (!kids?.length) {
                break;
            }
            levels.push(kids);
        }

        // 换了一份菜单（同一个组件换内容）就把展开的支收掉。
        useEffect(() => {
            setBranches([]);
        }, [menu]);

        const stop = useCallback((): void => {
            window.clearTimeout(timer.current);
            timer.current = 0;
            waiting.current = '';
        }, []);

        const later = useCallback((tag: string, ms: number, run: () => void): void => {
            if (waiting.current === tag) {
                return;
            }
            window.clearTimeout(timer.current);
            waiting.current = tag;
            timer.current = window.setTimeout(() => {
                waiting.current = '';
                run();
            }, ms);
        }, []);

        /** 收到只剩 `depth` 层深，需要的话把焦点送回父项。 */
        const closeTo = useCallback((depth: number, refocus = false): void => {
            stop();
            safe.current = null;
            const now = branchesRef.current;
            if (now.length <= depth) {
                return;
            }
            const index = now[depth].index;
            setBranches(prev => (prev.length <= depth ? prev : prev.slice(0, depth)));
            if (refocus) {
                // 卡片这会儿还在，要等它卸掉才抢得回焦点。
                window.setTimeout(() => {
                    cards.current[depth]
                        ?.querySelectorAll<HTMLButtonElement>('.context-menu-item')[index]
                        ?.focus();
                }, 0);
            }
        }, [stop]);

        const openAt = useCallback((
            depth: number, index: number, anchor: Rect, focus: boolean,
            from: {x: number; y: number} | null
        ): void => {
            stop();
            // 悬停展开的记一次指针位置，等子菜单摆好了再把矩形补上（见 onPlaced）。
            safe.current = from ? {x: from.x, y: from.y, rect: null, depth, toLeft: false} : null;
            setBranches(prev => [...prev.slice(0, depth), {index, anchor, focus}]);
        }, [stop]);

        const onPlaced = useCallback((depth: number, rect: Rect, toLeft: boolean): void => {
            flips.current[depth] = toLeft;
            if (safe.current && safe.current.depth === depth - 1) {
                safe.current.rect = rect;
                safe.current.toLeft = toLeft;
            }
        }, []);

        const preferLeft = useCallback((depth: number): boolean => !!flips.current[depth - 1], []);

        /**
         * 一层滚动了，它底下展开着的那一支就收掉：子菜单是贴着父项摆的，父项滚走之后
         * 它还停在原地，指着一个已经不在那儿的项。
         */
        const onScrolled = useCallback((depth: number): void => {
            if (branchesRef.current.length > depth) {
                closeTo(depth);
            }
        }, [closeTo]);

        /**
         * 安全三角。
         *
         * 记下指针在父项上的位置，和子菜单靠这边的两个角；指针还在这个楔形里，就当
         * 它是在往子菜单走 —— 路上划过的项一概不算数。没有这一块，斜着走过去的手会
         * 在半路上把菜单换掉，那是「难用的菜单」最典型的样子。
         */
        const heading = (depth: number, x: number, y: number): boolean => {
            const s = safe.current;
            if (!s?.rect || s.depth !== depth) {
                return false;
            }
            const edge = s.toLeft ? s.rect.right : s.rect.left;
            return inTriangle(x, y, s.x, s.y, edge, s.rect.top, edge, s.rect.bottom);
        };

        const onHover = useCallback((
            depth: number, index: number, item: ContextMenuItem, e: React.MouseEvent
        ): void => {
            const open: Branch | undefined = branchesRef.current[depth];
            if (open && heading(depth, e.clientX, e.clientY)) {
                // 正往子菜单走：这一路上碰到什么都不作数。
                return;
            }
            if (open && open.index === index) {
                // 还在展开着的那一项上：把父卡片刚才排的「收起」取消掉，
                // 顺手把三角的顶点挪到指针现在的位置，楔形跟着手走。
                stop();
                if (safe.current && safe.current.depth === depth) {
                    safe.current.x = e.clientX;
                    safe.current.y = e.clientY;
                }
                return;
            }
            if (item.children?.length && !item.disabled) {
                const anchor = rectOf(e.currentTarget as HTMLElement);
                const from = {x: e.clientX, y: e.clientY};
                later(`open:${depth}:${index}`, OPEN_MS, () => openAt(depth, index, anchor, false, from));
            } else if (open) {
                // 同一层里挪到别的项上，先把已经展开的那一支收掉。
                later(`shut:${depth}`, OPEN_MS, () => closeTo(depth));
            } else {
                stop();
            }
            // eslint-disable-next-line react-hooks/exhaustive-deps
        }, [later, stop, openAt, closeTo]);

        const onEnter = useCallback((): void => {
            // 进了任何一层卡片，就说明指针还在菜单里，别收。
            stop();
        }, [stop]);

        const onLeave = useCallback((depth: number): void => {
            // 离开这张卡片：比它深的先收；本来就是最深的那张，就收它自己。
            // 只是排个队 —— 260ms 内进了别的卡片（斜着走过去正好是这条路）就取消。
            if (branchesRef.current.length > depth) {
                later(`shut:${depth}`, CLOSE_MS, () => closeTo(depth));
            } else if (depth > 0) {
                later(`shut:${depth - 1}`, CLOSE_MS, () => closeTo(depth - 1));
            } else {
                // 什么都没展开就走了：排队中的那次展开也别再放出来。
                stop();
            }
        }, [later, stop, closeTo]);

        const onBack = useCallback((depth: number): void => {
            closeTo(depth - 1, true);
        }, [closeTo]);

        const onEscape = useCallback((depth: number, e: React.KeyboardEvent): void => {
            eaten.current = e.nativeEvent;
            // 展开着子菜单就只退一层，最外层才是关掉整个菜单。
            if (depth > 0) {
                closeTo(depth - 1, true);
            } else {
                onClose();
            }
        }, [closeTo, onClose]);

        const onPick = useCallback((item: ContextMenuItem): void => {
            onClose();
            item.onClick?.();
        }, [onClose]);

        const onCard = useCallback((depth: number, el: HTMLDivElement | null): void => {
            cards.current[depth] = el;
        }, []);

        // 第 0 层量位置只该在菜单换地方时重来一次，不是每次展开子菜单都重来。
        const origin = useMemo(() => ({x: menu.x, y: menu.y}), [menu.x, menu.y]);

        useEffect(() => () => window.clearTimeout(timer.current), []);

        /*
         * 按住不放：菜单是被一次还按着的右键 / 长按弹出来的，移到一项上松开就执行它。
         *
         * 菜单弹在指针处，松手那一刻指针多半正压在第一项上，原地松开不能算 —— 要离开过
         * 按下的位置、按住过一小会儿才算选择，否则还是「点开再点」。执行走 onPick 而不是
         * 给按钮派 click：长按之后的那一次 click 会被 longPress.ts 吃掉。
         */
        const levelsRef = useRef(levels);
        levelsRef.current = levels;
        useEffect(() => {
            const press = heldPress();
            if (!press) {
                return undefined;
            }
            const since = performance.now();
            let moved = false;
            /** 指针 / 手指下那一项，不能执行的（置灰、展开子菜单的）算没有。 */
            const itemAt = (x: number, y: number): {el: HTMLButtonElement; item: ContextMenuItem} | null => {
                const el = document.elementFromPoint(x, y)?.closest<HTMLButtonElement>('.context-menu-item');
                const card = el?.closest<HTMLElement>('[data-context-menu]');
                if (!el || !card || el.disabled || el.dataset.hasChildren === 'yes') {
                    return null;
                }
                const item = levelsRef.current[Number(card.dataset.contextMenu)]?.[Number(el.dataset.index)];
                return item && !item.disabled && !item.children?.length ? {el, item} : null;
            };
            const track = (x: number, y: number): void => {
                if (Math.hypot(x - press.x, y - press.y) >= RELEASE_SLOP_PX) {
                    moved = true;
                }
            };
            const release = (x: number, y: number): void => {
                off();
                if (!moved || performance.now() - since < RELEASE_MIN_MS) {
                    return;
                }
                const hit = itemAt(x, y);
                if (!hit) {
                    return;
                }
                if (press.pointerType === 'mouse') {
                    swallowNextContextMenu();
                }
                onPick(hit.item);
            };

            // 鼠标 / 手写笔：指针事件。
            const onMove = (e: PointerEvent): void => {
                if (e.pointerId === press.pointerId) {
                    track(e.clientX, e.clientY);
                }
            };
            const onUp = (e: PointerEvent): void => {
                if (e.pointerId !== press.pointerId) {
                    return;
                }
                if (e.type === 'pointerup') {
                    release(e.clientX, e.clientY);
                } else {
                    off();
                }
            };
            /*
             * 手指：听触摸事件。手指在列表上一划，浏览器会当成滚动、发 pointercancel，指针事件
             * 就断了；这里把 touchmove 拦下（不让底下的列表跟着滚），一路跟到抬手。没有悬停，
             * 划到哪一项就把焦点放到哪一项上，看得出松手会选中谁。
             */
            const onTouchMove = (e: TouchEvent): void => {
                const finger = e.touches[0];
                if (!finger) {
                    return;
                }
                if (e.cancelable) {
                    e.preventDefault();
                }
                track(finger.clientX, finger.clientY);
                itemAt(finger.clientX, finger.clientY)?.el.focus({preventScroll: true});
            };
            const onTouchEnd = (e: TouchEvent): void => {
                const finger = e.changedTouches[0];
                if (e.type === 'touchend' && finger) {
                    release(finger.clientX, finger.clientY);
                } else {
                    off();
                }
            };
            const touch = press.pointerType === 'touch';
            const off = (): void => {
                window.removeEventListener('pointermove', onMove, true);
                window.removeEventListener('pointerup', onUp, true);
                window.removeEventListener('pointercancel', onUp, true);
                window.removeEventListener('touchmove', onTouchMove, true);
                window.removeEventListener('touchend', onTouchEnd, true);
                window.removeEventListener('touchcancel', onTouchEnd, true);
            };
            if (touch) {
                window.addEventListener('touchmove', onTouchMove, {capture: true, passive: false});
                window.addEventListener('touchend', onTouchEnd, true);
                window.addEventListener('touchcancel', onTouchEnd, true);
            } else {
                window.addEventListener('pointermove', onMove, true);
                window.addEventListener('pointerup', onUp, true);
                window.addEventListener('pointercancel', onUp, true);
            }
            return off;
        }, [menu, onPick]);

        useEffect(() => {
            const close = (e: Event): void => {
                // A press on the menu itself is how an item is chosen, and it
                // must not be treated as a press somewhere else.  Stopping the
                // event in the item's own handler cannot do that: this
                // listener is on the capture phase and has already run by
                // then, so the menu would close and the item unmount before
                // the click that follows ever reached it -- which is why
                // nothing in the menu could be clicked.
                //
                // 「菜单里」是整棵菜单，不只是最外那张卡片：子菜单是另一个 portal，
                // 只问第一张卡片的话，点子菜单会被当成点在外面。
                if (e.target instanceof Element && e.target.closest('[data-context-menu]')) {
                    return;
                }
                onClose();
            };
            const onKey = (e: KeyboardEvent): void => {
                // 焦点在菜单里时那一层自己已经处理过了（可能只退了一层）。
                if (e.key === 'Escape' && e !== eaten.current) {
                    onClose();
                }
            };
            // Captured, so a click anywhere closes it before that click does
            // anything else.
            window.addEventListener('mousedown', close, true);
            const offTouch = listenTouchDown(close);
            window.addEventListener('blur', close);
            window.addEventListener('keydown', onKey);
            return () => {
                window.removeEventListener('mousedown', close, true);
                offTouch();
                window.removeEventListener('blur', close);
                window.removeEventListener('keydown', onKey);
            };
        }, [onClose]);

        return (
            <>
                {levels.map((items, depth) => (
                    <MenuLevel
                        // 换一支就重挂一次，进场动画才会重放。
                        key={depth === 0 ? 'root' : `${depth}:${branches[depth - 1].index}`}
                        depth={depth}
                        items={items}
                        origin={depth === 0 ? origin : null}
                        anchor={depth === 0 ? null : branches[depth - 1].anchor}
                        autoFocus={depth === 0 || branches[depth - 1].focus}
                        openIndex={branches[depth] ? branches[depth].index : null}
                        onCard={onCard}
                        preferLeft={preferLeft}
                        onPlaced={onPlaced}
                        onScrolled={onScrolled}
                        onHover={onHover}
                        onEnter={onEnter}
                        onLeave={onLeave}
                        onOpen={openAt}
                        onBack={onBack}
                        onEscape={onEscape}
                        onPick={onPick}
                    />
                ))}
            </>
        );
    };

export default ContextMenu;
