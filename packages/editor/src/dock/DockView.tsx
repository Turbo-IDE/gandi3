import React, {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {onUiScale, uiPx, uiScale} from '@/ui/uiScale';
import {DockGroup, DockNode, DockSplit, PanelId, isGroup} from './model';
import {useDock, usePanelDef} from './DockContext';
import {beginDragOnMove} from './DragLayer';
import {useMaximiseMotion} from './maximiseMotion';
import PanelBoundary from './PanelBoundary';
import {presentFloat} from './floatContext';
import {dockedStageMode, setDockedStageOverride, useDockedStageVersion} from './dockedStage';
import {useSettings} from '@/settings';
import {useFollowView} from '@/files/followView';
import {comboFor, matchMouse} from '@/ui/keymap';
import ContextMenu, {ContextMenuState} from '@/ui/ContextMenu';
import './dock.css';
import {t} from '@/i18n';

/** The body of one panel, mounted once and kept alive while it is hidden. */
const PanelBody: React.FC<{id: PanelId; visible: boolean}> = ({id, visible}) => {
    const dock = useDock();
    const def = usePanelDef(id);
    const mounted = useRef(false);
    // 还原时收回的那一小段，面板仍算最大化（见 maximiseMotion.ts）。hook 要排在提前返回之前。
    const motion = useMaximiseMotion(id, dock.layout.maximised === id);
    if (visible) {
        mounted.current = true;
    }
    if (!def) {
        return <div className="dock-missing">{t('面板 {id} 不存在', {id})}</div>;
    }
    /*
     * Maximising does not make a second copy.
     *
     * The panel that is maximised is this one, grown to cover everything --
     * not another instance of it rendered on top.  Two live copies of the
     * stage would both claim the one canvas and fight over its size; two live
     * copies of a workspace would be two Blockly workspaces of the same page.
     * So the chrome is drawn by the overlay and the body stays where it is,
     * wearing a class that lifts it over the rest.
     */
    // A panel that has never been shown is not built at all; one that has been
    // shown is only hidden, so its scroll position, its WebGL context and its
    // Blockly workspace survive a tab switch.
    if (!visible && !motion.shown && !(def.keepMounted && mounted.current)) {
        return null;
    }
    return (
        <div
            ref={motion.ref}
            className={`dock-body${motion.shown ? ' is-maximised' : ''}`}
            // 协作跟随按「哪个面板 + 面板里第几个滚动区」认滚动条（collab/scrolls）
            data-panel-id={id}
            style={{display: visible || motion.shown ? undefined : 'none'}}
        >
            {/* A panel that throws must not take the editor with it. */}
            <PanelBoundary name={def.title ?? id}>{def.render()}</PanelBoundary>
        </div>
    );
};

/**
 * 悬停多久算「我要去那个标签页」。
 *
 * 浏览器的标签条就是这个数量级：短了会在路过时误切，长了要停在那儿干等。
 */
const SPRING_MS = 560;

/** 最新的 `dock.activate`。标签条不止一条，它们读的是同一个 context。 */
let springActivate: ((panel: PanelId) => void) | null = null;
/** 正在计时的那个标签。 */
let springing: {el: HTMLElement; timer: number} | null = null;
/** 有几处在用这套监听器；归零才摘掉。 */
let springUsers = 0;

const springOff = (): void => {
    if (!springing) {
        return;
    }
    window.clearTimeout(springing.timer);
    springing.el.classList.remove('is-springing');
    springing = null;
};

const springOn = (el: HTMLElement, panel: PanelId): void => {
    springOff();
    el.classList.add('is-springing');
    springing = {
        el,
        timer: window.setTimeout(() => {
            springOff();
            springActivate?.(panel);
        }, SPRING_MS)
    };
};

const onSpringOver = (e: DragEvent): void => {
    const tab = (e.target as HTMLElement | null)
        ?.closest?.('.dock-tab') as HTMLElement | null;
    // 已经在前面的那一页不用切。
    if (!tab || tab.classList.contains('is-active')) {
        springOff();
        return;
    }
    // 同一个标签上不重新计时，否则指针一抖就永远等不到那 560ms。
    if (springing?.el === tab) {
        return;
    }
    const panel = tab.dataset.panelId;
    if (panel) {
        springOn(tab, panel);
    } else {
        springOff();
    }
};

const onSpringLeave = (e: DragEvent): void => {
    // 拖出浏览器窗口：dragover 不再来，dragend 也未必来。
    if (!e.relatedTarget) {
        springOff();
    }
};

/**
 * 拖着东西停在标签上，就把那一页翻到前面来（spring-loaded tabs）。
 *
 * 用户要把资源库里的一张图拖给另一个标签页里的角色，可那个面板此刻根本没显示 ——
 * 只能松手、点标签、再回去拖一次。浏览器的标签条早就解决了这件事：悬停一会儿就
 * 换页，指针还捏着东西，接着往下拖就是了。
 *
 * 三条不能改的：
 *
 * - **标签自己不 preventDefault**，所以它不是落点。把标签变成落点会把真正的落点
 *   （翻上来的那个面板）吞掉 —— 而切过去之后指针正停在标签上。
 * - 监听器挂在 document 上而不是每个标签上：悬浮窗的标签条是 DockRoot 画的
 *   （`FloatTab`），拿不到这里的 JSX，但它同样是 `.dock-tab[data-panel-id]`。
 * - 高亮直接改 classList，不走 state：拖动期间每秒几十次 dragover，为了给一个
 *   标签描边就重渲染整个 dock 不值当。
 *
 * 和拖标签换位置那套（pointer 事件）互不干扰：原生拖放进行时浏览器不派发 pointer
 * 事件，反过来拖标签时也不会有 dragover。
 */
const useSpringTabs = (): void => {
    const dock = useDock();
    useEffect(() => {
        springActivate = dock.activate;
    });
    useEffect(() => {
        springUsers += 1;
        if (springUsers === 1) {
            // 捕获阶段：面板内部的落点会 stopPropagation，冒泡到 document 就晚了。
            document.addEventListener('dragover', onSpringOver, true);
            document.addEventListener('dragleave', onSpringLeave, true);
            document.addEventListener('drop', springOff, true);
            document.addEventListener('dragend', springOff, true);
        }
        return () => {
            springUsers -= 1;
            if (springUsers) {
                return;
            }
            document.removeEventListener('dragover', onSpringOver, true);
            document.removeEventListener('dragleave', onSpringLeave, true);
            document.removeEventListener('drop', springOff, true);
            document.removeEventListener('dragend', springOff, true);
            springOff();
        };
    }, []);
};

/** 两下算一次双击的间隔。跟系统差不多，别太紧。 */
const DOUBLE_MS = 400;

/**
 * 这一支最窄能到多少像素。
 *
 * 横着排的分栏里几个格子是**并排**的，下限要加起来；竖着排的是上下叠着，同一列里
 * 谁最宽就按谁。一组里放了好几个面板（页签）时按最宽的那个算：切到哪个页签都得够用。
 * 前台那一页声明了 `room` 的，再跟它比一次：只在它在前台时算（见 PanelDef 的 `room`）。
 * @param node 这一支。
 * @param dock 拿面板声明用。
 * @return 像素；没人声明就是 0（等于没下限）。
 */
type PanelSizes = {panels: Map<PanelId, {minWidth?: number; room?: {width?: number; height?: number}}>};

const minWidthOf = (node: DockNode, dock: PanelSizes): number => {
    if (isGroup(node)) {
        const floor = node.panels.reduce((most, id) => Math.max(most, uiPx(dock.panels.get(id)?.minWidth ?? 0)), 0);
        return Math.max(floor, (node.active && dock.panels.get(node.active)?.room?.width) || 0);
    }
    const kids = node.children.map(child => minWidthOf(child, dock));
    return node.direction === 'row'
        ? kids.reduce((sum, one) => sum + one, 0)
        : kids.reduce((most, one) => Math.max(most, one), 0);
};

/** 同上，竖着的：竖着排的分栏里加起来，横着排的取最高。只有 `room` 声明高度。 */
const minHeightOf = (node: DockNode, dock: PanelSizes): number => {
    if (isGroup(node)) {
        return (node.active && dock.panels.get(node.active)?.room?.height) || 0;
    }
    const kids = node.children.map(child => minHeightOf(child, dock));
    return node.direction === 'column'
        ? kids.reduce((sum, one) => sum + one, 0)
        : kids.reduce((most, one) => Math.max(most, one), 0);
};

const TabStrip: React.FC<{group: DockGroup}> = ({group}) => {
    /** 上一下按在哪个页签、什么时候 —— 自己数双击，见下面 onMouseDown。 */
    const lastTap = useRef<{id: PanelId; at: number} | null>(null);
    const dock = useDock();
    const strip = useRef<HTMLDivElement>(null);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    /*
     * Whether the press that is happening turned into a drag.
     *
     * The buttons on a tab used to swallow mousedown so that pressing one
     * could not start a drag -- which also meant a third of every tab was dead
     * to the gesture, and the tab would not move when grabbed by the part of
     * it the pointer happens to be over.  Now the press reaches the tab
     * wherever it lands, and it is the *click* that stands aside once the
     * press has become a drag.
     */
    const dragged = useRef(false);
    const target = dock.dropTarget;
    const inserting = dock.drag && target?.kind === 'group' &&
        target.groupId === group.id && target.zone === 'center'
        ? (target.before ?? null)
        : undefined;

    return (
        <div
            className="dock-tabs"
            role="tablist"
            ref={strip}
            // A strip with more tabs than room is scrolled with the wheel;
            // there is no other way to reach what has gone off the end.
            onWheel={e => {
                const el = strip.current;
                if (!el || el.scrollWidth <= el.clientWidth) {
                    return;
                }
                el.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX;
            }}
            /*
             * 标签条的空白处也能拖，拖的是**整组**。
             *
             * 以前只有标签自己听拖拽，标题栏右边那截空白按下去什么都不会发生 ——
             * 而那正是大多数人想「搬走这个面板」时会去按的地方（每个桌面窗口都是
             * 拖标题栏搬家）。这里拖的是整组，跟拖单个标签只搬一个面板区分开。
             */
            onPointerDown={e => {
                if (e.target !== e.currentTarget) {
                    return;
                }
                const first = group.panels[0];
                beginDragOnMove(e, (pointer, offset) => dock.startDrag({
                    panels: [...group.panels],
                    title: dock.panels.get(group.active ?? first)?.title ??
                        group.active ?? first,
                    // 跟拖单个标签同一种来源，只是这次带的是整组面板。
                    source: {kind: 'tab'},
                    offset,
                    at: pointer
                }));
            }}
        >
            {group.panels.map(id => {
                const def = dock.panels.get(id);
                const active = id === group.active;
                return (
                    <React.Fragment key={id}>
                        {inserting === id ? <div className="dock-tab-insert" /> : null}
                        <div
                            role="tab"
                            aria-selected={active}
                            data-panel-id={id}
                            className={`dock-tab${active ? ' is-active' : ''}${
                                dock.drag?.panels.includes(id) ? ' is-dragging' : ''}${
                                def?.italic ? ' is-preview' : ''}`}
                            onPointerDown={e => {
                                dragged.current = false;
                                // 右键只弹菜单，不切页签也不起拖动（见 onContextMenu）。
                                if (e.button === 2) {
                                    return;
                                }
                                /*
                                 * 按在标签里的按钮（关闭、浮动）上时，这里什么都不做。
                                 *
                                 * beginDragOnMove 会 setPointerCapture 到**标签**上，
                                 * 于是 pointerup 也派发给标签 —— 浏览器就不会在按钮上
                                 * 生成 click，按钮的 onClick 永远收不到。表现是「×
                                 * 按不动」：它没有被遮挡（命中测试最顶层就是它），
                                 * 直接 el.click() 也正常，坏的只是真实指针序列。
                                 */
                                if ((e.target as HTMLElement).closest('.dock-tab-btn')) {
                                    return;
                                }
                                dock.activate(id);
                                // A tab carries only itself, and only once the
                                // pointer has moved: a click is how a tab is
                                // brought to the front.
                                beginDragOnMove(e, (pointer, offset) => dock.startDrag({
                                    panels: [id],
                                    title: def?.title ?? id,
                                    source: {kind: 'tab'},
                                    offset,
                                    at: pointer
                                }), dragged);
                            }}
                            /*
                              * 最大化 / 还原：双击页签。
                              *
                              * 不用 `onDoubleClick` —— 浏览器只给主键发 dblclick，而这一下
                              * 绑成中键 / 右键也该算数，所以自己数两下。见 ui/keymap 的
                              * MOUSE_ACTIONS。
                              */
                            onContextMenu={e => {
                                if (e.defaultPrevented) {
                                    return;
                                }
                                e.preventDefault();
                                e.stopPropagation();
                                const box = (e.currentTarget.closest('.dock-group') as HTMLElement)
                                    ?.getBoundingClientRect();
                                setMenu({
                                    x: e.clientX,
                                    y: e.clientY,
                                    items: [
                                        {
                                            label: t('浮出为窗口'),
                                            onClick: () => dock.float(id, {
                                                x: Math.max(8, (box?.left ?? 120) + 24),
                                                y: Math.max(8, (box?.top ?? 120) + 24),
                                                width: Math.max(280, Math.round(box?.width ?? 420)),
                                                height: Math.max(180, Math.round(box?.height ?? 320))
                                            })
                                        },
                                        {
                                            label: t('关闭'),
                                            disabled: Boolean(def?.permanent),
                                            border: true,
                                            onClick: () => dock.close(id)
                                        }
                                    ]
                                });
                            }}
                            onMouseDown={e => {
                                if (!matchMouse(comboFor('mouse.maxpanel'), e.nativeEvent)) {
                                    return;
                                }
                                const now = Date.now();
                                const last = lastTap.current;
                                lastTap.current = {id, at: now};
                                if (last && last.id === id && now - last.at < DOUBLE_MS) {
                                    lastTap.current = null;
                                    e.preventDefault();
                                    dock.toggleMaximise(id);
                                }
                            }}
                        >
                            {def?.icon ? <span className="dock-tab-icon">{def.icon}</span> : null}
                            <span className="dock-tab-title">{def?.title ?? id}</span>
                            <button
                                type="button"
                                className="dock-tab-btn"
                                title={t('浮出为窗口')}
                                onClick={e => {
                                    e.stopPropagation();
                                    if (dragged.current) {
                                        return;
                                    }
                                    // Open it where it already is, so it does
                                    // not jump across the screen on the way out.
                                    const box = (e.currentTarget.closest('.dock-group') as HTMLElement)
                                        ?.getBoundingClientRect();
                                    dock.float(id, {
                                        x: Math.max(8, (box?.left ?? 120) + 24),
                                        y: Math.max(8, (box?.top ?? 120) + 24),
                                        width: Math.max(280, Math.round(box?.width ?? 420)),
                                        height: Math.max(180, Math.round(box?.height ?? 320))
                                    });
                                }}
                            >⧉</button>
                            {def?.permanent ? null : (
                                <button
                                    type="button"
                                    className="dock-tab-btn is-close"
                                    title={t('关闭')}
                                    onClick={e => {
                                        e.stopPropagation();
                                        if (dragged.current) {
                                            return;
                                        }
                                        dock.close(id);
                                    }}
                                >×</button>
                            )}
                        </div>
                    </React.Fragment>
                );
            })}
            {inserting === null ? <div className="dock-tab-insert" /> : null}
            <ParkedChips group={group} />
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </div>
    );
};

/**
 * 贴在这一组上、在当前页签下收起来的浮窗，各留一个胶囊在标签条右端。
 *
 * 收起不是关掉：舞台还在布局里，只是这个页签下不画。胶囊让这件事看得见 ——
 * 不然用户会以为舞台没了，跑去插件条上找；点一下它，这个页签下从此按普通窗口画。
 * 见 floatContext.ts。
 */
const ParkedChips: React.FC<{group: DockGroup}> = ({group}) => {
    const dock = useDock();
    useFollowView();
    const parked = dock.layout.floating
        .map(w => ({w, shown: presentFloat(dock.layout, w)}))
        .filter(({shown}) => shown.mode === 'hidden' && shown.context?.groupId === group.id);
    if (!parked.length) {
        return null;
    }
    return (
        <div
            className="dock-tab-chips"
            /* 按在胶囊上就归胶囊，别让标签条把它当成「拖整组」的起手。 */
            onPointerDown={e => e.stopPropagation()}
        >
            {parked.map(({w, shown}) => {
                const def = dock.panels.get(w.active);
                const title = def?.title ?? w.active;
                return (
                    <button
                        key={w.id}
                        type="button"
                        className="dock-tab-chip"
                        /* 收起 / 拿回来时窗口要缩进这颗胶囊里，靠它认人。见 DockRoot 的 chipBoxFor。 */
                        data-chip-for={w.id}
                        title={t('显示{title}', {title})}
                        onClick={() => shown.context && dock.setFloatMode(w.id, shown.context.kind, 'normal')}
                    >
                        {def?.icon ?? (
                            <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
                                <rect x="1" y="1.6" width="10" height="8.8" rx="1.4" />
                                <path d="M4.2 4.4v3.2l3-1.6z" fill="currentColor" stroke="none" />
                            </svg>
                        )}
                        <span>{title}</span>
                    </button>
                );
            })}
        </div>
    );
};

const GroupView: React.FC<{group: DockGroup}> = ({group}) => {
    const dock = useDock();
    useFollowView();
    const target = dock.dropTarget;
    // Where this group would take the drop, if the drop landed here.
    const here = target?.kind === 'group' && target.groupId === group.id ? target : null;
    /*
     * A drop into the strip shows a caret between two tabs; the wash over the
     * whole panel is for a drop onto the panel's body or one of its edges.
     * Showing both said two different things about one drop.
     */
    const zone = here && here.zone === 'center' && here.before !== undefined
        ? null
        : here?.zone ?? null;
    // The group the drag started in is not a place it can be "moved to", so it
    // does not wear the invitation.
    const from = dock.drag?.panels.some(id => group.panels.includes(id));
    /*
     * 布局锁着时，只有一页的组不要标签条（CSS 按 is-bare 收掉）。标签条上挂着收起的
     * 浮窗胶囊时留着 —— 那是把舞台拿回来的入口。
     */
    const bare = group.panels.length === 1 && !dock.layout.floating.some(w => {
        const shown = presentFloat(dock.layout, w);
        return shown.mode === 'hidden' && shown.context?.groupId === group.id;
    });

    return (
        <div
            className={`dock-group${bare ? ' is-bare' : ''}${
                dock.drag?.source.kind === 'tab' && !from ? ' is-dock-target' : ''}`}
            data-group-id={group.id}
        >
            <TabStrip group={group} />
            <div className="dock-content">
                {group.panels.map(id => (
                    <PanelBody key={id} id={id} visible={id === group.active} />
                ))}
            </div>
            {zone ? <div className={`dock-dropzone is-${zone}`} /> : null}
        </div>
    );
};

/**
 * The bar between two children of a split; dragging it moves the boundary.
 *
 * It moves *that* boundary and nothing else: the two cells either side share
 * the space they already had between them, and every other cell in the split
 * keeps the pixels it was drawn with.  The pair is measured on screen rather
 * than worked out from the weights, because the weights divide the space that
 * is left once the dividers have taken theirs -- reading a pointer position as
 * though they were shares of the whole container puts the boundary a divider's
 * width away from the pointer, and further with every divider before it.
 */
const Divider: React.FC<{
    split: DockSplit;
    index: number;
    containerRef: React.RefObject<HTMLDivElement>;
    factors?: readonly number[];
}> = ({split, index, containerRef, factors}) => {
    const dock = useDock();
    const [dragging, setDragging] = useState(false);

    useEffect(() => {
        if (!dragging) {
            return;
        }
        const row = split.direction === 'row';
        /*
         * The pair as it stood when the drag began.
         *
         * Taken once: re-measuring on every move would read back the sizes
         * this drag has already applied, and the boundary would creep away
         * from the pointer.  `dock-cell` elements are every second child of
         * the split -- cell, divider, cell, divider, cell.
         */
        const cells = Array.from(
            containerRef.current?.children ?? []
        ).filter(el => el.classList.contains('dock-cell')) as HTMLElement[];
        const a = cells[index];
        const b = cells[index + 1];
        if (!a || !b) {
            return;
        }
        const boxA = a.getBoundingClientRect();
        const boxB = b.getBoundingClientRect();
        // Where the pair starts, and how much room the two of them have.
        const start = row ? boxA.left : boxA.top;
        const span = (row ? boxA.width + boxB.width : boxA.height + boxB.height);
        const pairWeight = split.weights[index] + split.weights[index + 1];
        if (span <= 0 || pairWeight <= 0) {
            return;
        }

        // 两边各自的下限（面板登记的 minWidth）：拖不过去。只在这里钳，别让格子上的 CSS
        // min-width 去争 —— 那会让浏览器把差额分给这对之外的格子。
        const minA = (row ? minWidthOf : minHeightOf)(split.children[index], dock);
        const minB = (row ? minWidthOf : minHeightOf)(split.children[index + 1], dock);
        const factorA = factors?.[index] ?? 1;
        const factorB = factors?.[index + 1] ?? 1;
        const onMove = (e: PointerEvent): void => {
            const pos = (row ? e.clientX : e.clientY) - start;
            // Leave both sides something to show, or a panel can be dragged
            // down to nothing and never got back.
            const min = Math.min(24, span / 3);
            const first = Math.max(Math.max(min, minA), Math.min(span - Math.max(min, minB), pos));
            /*
             * Back into weights, but only within the pair: their two weights
             * still add up to what they did, so the split's total is
             * unchanged and no other cell is asked to give anything up.
             * 若其中一格正受停靠舞台自动缩放（factor < 1）影响，按渲染比例反推权重，
             * 让分隔条紧跟指针而不回弹。
             */
            const ratio = first / span;
            const denom = factorA > 0 && factorB > 0 ? factorA * (1 - ratio) + factorB * ratio : 0;
            const share = denom > 0 ? ((factorB * ratio) / denom) * pairWeight : ratio * pairWeight;
            const next = [...split.weights];
            next[index] = share;
            next[index + 1] = pairWeight - share;
            dock.setWeights(split.id, next);
        };
        const onUp = (): void => setDragging(false);
        // pointer 而不是 mouse：同一套代码同时管鼠标、触屏和手写笔。触屏上
        // mousemove 根本不来，要等手指抬起才补一次合成事件，分隔条就拖不动。
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        // While a divider is being dragged the pointer regularly leaves it,
        // and without this the cursor flickers and text gets selected.
        document.body.classList.add(row ? 'dock-resizing-col' : 'dock-resizing-row');
        return () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            document.body.classList.remove('dock-resizing-col', 'dock-resizing-row');
        };
    }, [dragging, split, index, dock, containerRef, factors]);

    return (
        <div
            className={`dock-divider is-${split.direction}${dragging ? ' is-dragging' : ''}`}
            onPointerDown={e => {
                e.preventDefault();
                setDragging(true);
            }}
        />
    );
};

const SplitView: React.FC<{split: DockSplit}> = ({split}) => {
    const ref = useRef<HTMLDivElement>(null);
    const dock = useDock();
    useSyncExternalStore(onUiScale, uiScale);
    const {dockedStageAutoFit, dockedStageCollapseSide} = useSettings();
    useDockedStageVersion();
    // 先算完这一排每格的自动缩放系数与原始 flex-grow，再把总和归一化到 100：
    // CSS Flexbox 规定当所有子项 flex-grow 之和 < 1 时，剩余空间只按总和比例分配，
    // 剩下 (1 - sum) 会留成空白黑洞（#675：竖屏下舞台缩小/收起后角色栏不撑满右侧）。
    const cells = split.children.map((child, i) => {
        const auto = dockedStageMode(dock.layout, split, i, dockedStageAutoFit, dockedStageCollapseSide);
        const sideParked = auto.side && auto.mode === 'hidden' && split.direction === 'row';
        const parked = !sideParked && auto.mode === 'hidden' && split.direction === 'column';
        const factor = auto.mode === 'normal' || parked || sideParked ? 1 : (auto.mode === 'mini' ? 0.5 : 0.35);
        const rawGrow = parked || sideParked ? 0 : (split.weights[i] ?? 1) * factor;
        return {child, auto, parked, sideParked, factor, rawGrow};
    });
    const totalGrow = cells.reduce((sum, c) => sum + c.rawGrow, 0);
    const scale = totalGrow > 0 ? 100 / totalGrow : 1;
    const factors = cells.map(c => (c.parked || c.sideParked ? 0 : c.factor));
    return (
        <div className={`dock-split is-${split.direction}`} ref={ref}>
            {cells.map(({child, auto, parked, sideParked, rawGrow}, i) => (
                <React.Fragment key={child.id}>
                    {i > 0 && !cells[i - 1].sideParked && !sideParked ? (
                        <Divider split={split} index={i - 1} containerRef={ref} factors={factors} />
                    ) : null}
                    <div
                        className={`dock-cell${parked ? ' is-stage-parked' : ''}${sideParked ? ' is-side-parked' : ''}${auto.mode === 'mini' ? ' is-stage-mini' : ''}`}
                        data-stage-auto={auto.mode === 'normal' ? undefined : auto.mode}
                        style={{
                            flexGrow: parked || sideParked ? 0 : rawGrow * scale,
                            minWidth: sideParked ? undefined : minWidthOf(child, dock),
                            minHeight: parked ? undefined : minHeightOf(child, dock)
                        }}
                    >
                        <NodeView node={child} />
                        {auto.kind && auto.mode !== 'normal' ? (
                            <button
                                type="button"
                                className={sideParked ? 'dock-side-restore' : 'dock-stage-restore'}
                                title={sideParked ? t('展开舞台与角色侧栏') : t('展开舞台')}
                                aria-label={sideParked ? t('展开舞台与角色侧栏') : t('展开舞台')}
                                onClick={() => setDockedStageOverride(auto.kind as string, 'normal')}
                            >
                                {sideParked ? t('展开侧栏') : t('展开舞台')}
                            </button>
                        ) : null}
                        {auto.kind && auto.mode === 'normal' && auto.canCollapse ? (
                            <button
                                type="button"
                                className="dock-stage-restore"
                                title={auto.side ? t('收起舞台与角色侧栏') : t('收起舞台')}
                                aria-label={auto.side ? t('收起舞台与角色侧栏') : t('收起舞台')}
                                onClick={() => setDockedStageOverride(auto.kind as string, 'hidden')}
                            >
                                {auto.side ? t('收起侧栏') : t('收起舞台')}
                            </button>
                        ) : null}
                    </div>
                </React.Fragment>
            ))}
        </div>
    );
};

const NodeView: React.FC<{node: DockNode}> = ({node}) => {
    // 布局树上每个节点都调一次，装监听器的只有第一个（见 springUsers）；挂在这里
    // 而不是标签条上，是因为整套布局可能一个停靠的标签条都没有（全是悬浮窗）。
    useSpringTabs();
    return isGroup(node) ? <GroupView group={node} /> : <SplitView split={node} />;
};

export default NodeView;
