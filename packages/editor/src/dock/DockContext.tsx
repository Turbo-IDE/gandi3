import {presetForScreen, scaleFloatsTo} from './presets';
import {onUiScale, uiPx} from '@/ui/uiScale';
import {getSettings} from '@/settings';
import React, {
    createContext,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState
} from 'react';
import {
    ANCHOR_INSET, ANCHOR_RIGHT, DockLayout, DropZone, ExternalWindowState, FloatMode,
    FloatingWindow, PanelId, SnapEdge, panelsIn, reserveIds
} from './model';
import * as ops from './operations';
import {idsIn, LAYOUT_STORAGE_KEY, loadLayout, saveLayout, withoutRetired} from './persist';
import {layoutLock, onLayoutLock} from './layoutLock';
import {canClosePanel} from './closeGuard';
import {rememberRect} from './maximiseMotion';
import {groupUnderRect, miniSize, presentFloat, shownRectOf} from './floatContext';
import {floatingMinWidth} from './minSize';

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * What a panel is, apart from where it currently sits.
 *
 * Panels are registered by id and layouts only ever refer to that id, so a
 * saved layout survives the panel list changing, and a panel can be
 * contributed by a plugin loaded after the layout was restored.
 */
export interface PanelDef {
    id: PanelId;
    title: string;
    icon?: React.ReactNode;
    render: () => React.ReactNode;
    /**
     * Panels that cost something to mount -- the stage owns a WebGL context,
     * the block editor a whole Blockly workspace -- stay mounted while hidden
     * behind a tab rather than being torn down and rebuilt.
     */
    keepMounted?: boolean;
    /** Refuse to close; the stage and the block editor are always available. */
    permanent?: boolean;
    /** 预览标签：标题斜体，下一次单击会被换掉（跟随窗口里看着文件时）。 */
    italic?: boolean;
    /**
     * 缩成小窗时的宽高比（宽 / 高）。
     *
     * 小窗只留画面，高度按这个比例从固定的宽算出来；不给的按 4:3。舞台给的是
     * 作品自己的舞台比例，16:9 的作品小窗也是 16:9。
     */
    aspect?: () => number;
    /**
     * 再窄就没法用了的宽度，100% 界面时的像素；显示和分隔条拖动时随界面比例换算。
     *
     * 分栏的比例是权重（和为 1），所以同一套布局在小屏上每一格都按比例缩 —— 积木栏
     * 缩到一半，积木就被切掉半截。声明了这个数，弹性布局会从别的格子里匀给它。
     * 不声明就没有下限，跟以前一样。
     */
    minWidth?: number;
    /**
     * 当前页签是它时，所在这一格至少要多大，像素。
     *
     * 和 `minWidth` 不同，只在它在前台时才算：作品服务这类页面放进窄的角色栏里（经典布局锁定时
     * 就是这样并进去的），切到它，这一格从邻居那里匀出地方；切回角色，又还给邻居。权重不动。
     */
    room?: {width?: number; height?: number};
}

/**
 * What is being carried, and where it would land.
 *
 * A tab and a whole floating window are dragged the same way and can land in
 * the same places, so they are the same kind of thing here: a list of panels
 * with a note of where it came from.  A window drag also keeps moving the
 * window itself, which is what makes it feel like the window is being carried
 * rather than a copy of it.
 */
export interface DragSession {
    /** New for every drag, so listeners can key off it. */
    id: number;
    panels: PanelId[];
    title: string;
    source: {kind: 'tab'} | {kind: 'window'; windowId: string};
    /**
     * Where the pointer took hold, measured from the corner of the thing being
     * carried -- the window for a window, the tab for a tab.  What is drawn
     * under the pointer then sits where the user grabbed it rather than
     * jumping so its corner is at the pointer.
     */
    offset: {x: number; y: number};
    /** Where the pointer was when the drag began, so the first frame is right. */
    at: {x: number; y: number};
}

export type DropTarget =
    | {
        kind: 'group';
        groupId: string;
        zone: DropZone;
        /** For a drop on the tab strip: which tab to go in front of. */
        before?: PanelId | null;
    }
    | {
        kind: 'float';
        windowId: string;
        /** 拖到子窗口/悬浮窗边缘时按方向分屏；未指定或 center 时合并为标签页。 */
        zone?: DropZone;
        /** For a drop on the floating window's tab strip: which tab to go in front of, or null for the end. */
        before?: PanelId | null;
    }
    /** A window carried to an edge of the dock: fill it, or take half of it. */
    | {kind: 'snap'; windowId: string; edge: SnapEdge}
    | {kind: 'free'};

export interface DockApi {
    layout: DockLayout;
    panels: Map<PanelId, PanelDef>;
    /** The drag in progress, if any. */
    drag: DragSession | null;
    /** Where that drag would land, recomputed as the pointer moves. */
    dropTarget: DropTarget | null;
    startDrag: (session: Omit<DragSession, 'id'>) => void;
    setDropTarget: (target: DropTarget | null) => void;
    /**
     * Finish the drag, landing whatever is being carried on the target.
     * `cancel` puts it back instead, which is what Escape does.
     */
    endDrag: (at: {x: number; y: number}, opts?: {cancel?: boolean}) => void;
    drop: (panel: PanelId, groupId: string, zone: DropZone) => void;
    float: (panel: PanelId, rect: Rect, windowId?: string) => string;
    /** 将一组面板合并进指定悬浮窗（用于跨独立子窗口拖标签合并）。 */
    mergeIntoFloating: (panels: PanelId[], windowId: string, before?: PanelId | null) => void;
    moveFloating: (windowId: string, rect: Partial<Rect>) => void;
    /** 记录或清除悬浮窗的外置独立系统窗口位置与状态（随布局保存与切换）。 */
    setFloatingExternal: (windowId: string, external: ExternalWindowState | null) => void;
    raiseFloating: (windowId: string) => void;
    /** Grow a window to fill the dock, or give it back the size it had. */
    maximiseFloating: (windowId: string) => void;
    /** Take a window out of that state and put it at a rect, in one step. */
    unmaximiseFloating: (windowId: string, rect: Partial<Rect>) => void;
    /**
     * 在某个上下文（贴着那一组当前页签的种类）下，从此把这扇窗画成这个样子。
     * 见 floatContext.ts。
     */
    setFloatMode: (windowId: string, kind: string, mode: FloatMode) => void;
    /** 只改贴着哪一组；组没了、老布局没这个字段时用。 */
    setFloatContext: (windowId: string, groupId: string | null) => void;
    activate: (panel: PanelId) => void;
    close: (panel: PanelId) => void;
    open: (panel: PanelId) => void;
    /** Open, preferring where it was last, and floating at `rect` if never. */
    openAt: (panel: PanelId, rect: Rect) => void;
    /** Take a panel out of its window and put it back into the tree. */
    dockBack: (panel: PanelId) => void;
    /** Open as a tab in the group that already holds `beside`. */
    openBeside: (panel: PanelId, beside: PanelId, opts?: {activate?: boolean; adjacent?: boolean; fresh?: boolean}) => void;
    setWeights: (splitId: string, weights: number[]) => void;
    /** Give one group a share of the split it sits in, 0..1. */
    resizeGroup: (groupId: string, fraction: number) => void;
    toggleMaximise: (panel: PanelId) => void;
    resetLayout: () => void;
    /** Replace the whole layout, for switching to a saved one. */
    applyLayout: (layout: DockLayout, opts?: {preset?: boolean}) => void;
    /**
     * 整套内置布局被换过几次（切预设、重置）。舞台面板拿它分辨「刚换了内置布局」，当场按舞台
     * 比例调高度：内置布局里的份额只是个默认值。用户存的布局不算，里面的高度是他自己定的。
     */
    layoutEpoch: number;
    /**
     * 用户自己的布局锁（存在布局里，见 model.ts 的 locked）。和协作跟随那把临时锁
     * （dock/layoutLock）是两层：跟随锁拒绝一切改动、优先；这把只拦改摆法的手势。
     */
    locked: boolean;
    /** 正在跟随别人：布局是对方的，连锁 / 解锁也改不了。 */
    followLocked: boolean;
    /** 锁 / 解锁这一套；跟随中改不了，返回 false。只改当前布局，记回存档见 userLock.ts。 */
    setLocked: (locked: boolean) => boolean;
    /** 锁着的时候有人想拖：在指针旁边说一声。 */
    lockHint: {x: number; y: number; id: number} | null;
    nudgeLocked: (at: {x: number; y: number}) => void;
    dismissLockHint: () => void;
}

/**
 * Keep a window somewhere it can be got hold of again.
 *
 * A window dragged above the top bar goes behind it -- the bar is not part of
 * the dock and sits over it -- and its title bar is then unreachable, so there
 * is no way to drag it back.  Rather than raising the window over the editor's
 * own chrome, it is kept inside the dock: enough of the title bar always stays
 * on screen to take hold of.
 */
const KEEP_VISIBLE = 80;

const clampToDock = (
    rect: Partial<Rect>,
    current: {x: number; y: number; width: number; height: number}
): Partial<Rect> => {
    const root = document.querySelector('.dock-root')?.getBoundingClientRect();
    if (!root) {
        return rect;
    }
    const next = {...rect};
    const width = next.width ?? current.width;
    if (next.x !== undefined) {
        next.x = Math.max(
            KEEP_VISIBLE - width,
            Math.min(root.width - KEEP_VISIBLE, next.x)
        );
    }
    if (next.y !== undefined) {
        // Never above the dock, and never so far down that the title bar has
        // gone off the bottom.
        next.y = Math.max(0, Math.min(root.height - 30, next.y));
    }
    return next;
};

/**
 * Bring a layout's floating windows onto this screen.
 *
 * A layout is written down on one screen and opened on another: the editor
 * ships with one, and one can be sent to somebody else.  A window placed at
 * the right-hand edge of a wide screen is simply off a narrow one -- and a
 * window nobody can see is a panel that has gone missing, not a layout.  So a
 * layout arriving from anywhere is nudged in: kept its size where it fits,
 * shrunk to the screen where it does not, and moved until it is inside.
 *
 * This is only done when a layout arrives.  Once the user has moved a window
 * themselves it is theirs, and dragging it half off the edge is allowed --
 * that is what KEEP_VISIBLE is for.
 */
/**
 * 锚定的窗口（预设里的舞台）贴在它那一组内容区的右上角：上边和右边留一样宽的缝。
 *
 * 以前离顶写死 84，是为了让开工作区右上角的「积木 | 代码」切换（#246）；可那个切换只在
 * 开了代码模式时才有，没开的人看到的是顶上空一大截、右边一小条，对不上。现在现场量：
 * 有切换才让出它（top 8 + 高 30，见 codemode.css 的 .ws-switch）。
 * 组还没画出来时返回 null，照旧用布局里的数。
 */
const anchorCorner = (w: FloatingWindow, root: DOMRect, width: number): {x: number; y: number} | null => {
    const group = w.contextGroupId
        ? document.querySelector<HTMLElement>(`.dock-group[data-group-id="${CSS.escape(w.contextGroupId)}"]`)
        : null;
    const content = group?.querySelector<HTMLElement>(':scope > .dock-content');
    if (!group || !content) return null;
    const g = group.getBoundingClientRect();
    const c = content.getBoundingClientRect();
    const gap = Math.round(uiPx(ANCHOR_INSET));
    const below = getSettings().experimentalCodeMode ? uiPx(8 + 30) : 0;
    return {
        x: Math.round(Math.max(0, g.right - root.left - width - gap)),
        y: Math.round(c.top - root.top + below + gap)
    };
};

const fitFloating = (layout: DockLayout): DockLayout => {
    const root = document.querySelector('.dock-root')?.getBoundingClientRect();
    if (!root || root.width < 1 || root.height < 1) {
        return layout;
    }
    let moved = false;
    const floating = layout.floating.map(w => {
        const width = Math.max(floatingMinWidth(w), Math.min(w.width, root.width));
        const height = Math.max(120, Math.min(w.height, root.height));
        const corner = w.x >= ANCHOR_RIGHT ? anchorCorner(w, root, width) : null;
        /*
         * 锚在右边缘的窗口（预设布局里的舞台）在这儿落位，并且**留一点边**。
         *
         * 只夹不锚的话它会紧贴着屏幕右沿，看着像被截掉了一半而不是浮在上面。
         * 用户自己拖的窗口不会是这个哨兵值，所以这条只作用于预设。
         */
        const x = corner ? corner.x : w.x >= ANCHOR_RIGHT
            ? Math.max(0, root.width - width - ANCHOR_INSET)
            : Math.max(0, Math.min(w.x, root.width - width));
        const y = Math.max(0, Math.min(corner ? corner.y : w.y, root.height - height));
        /*
         * 各页签下记的那份普通窗口矩形也可能还是锚点：窗口落位之前，面板（舞台按画面比例
         * 修窗口高度）就 moveFloating 过一次，那时 x 还是 ANCHOR_RIGHT，原样记了进去。
         */
        let byContext = w.byContext;
        for (const [kind, st] of Object.entries(w.byContext ?? {})) {
            if (st?.normal && st.normal.x >= ANCHOR_RIGHT) {
                const at = anchorCorner(w, root, st.normal.width);
                const nx = at ? at.x : Math.max(0, root.width - st.normal.width - ANCHOR_INSET);
                byContext = {...byContext, [kind]: {...st, normal: {...st.normal, x: nx, ...(at ? {y: at.y} : {})}}};
            }
        }
        if (x === w.x && y === w.y && width === w.width && height === w.height && byContext === w.byContext) {
            return w;
        }
        moved = true;
        return {...w, x, y, width, height, ...(byContext ? {byContext} : {})};
    });
    return moved ? {...layout, floating} : layout;
};

/**
 * 浏览器窗口变了，浮窗跟着走。
 *
 * 位置存的是像素，没人跟的话两头都不对：屏幕变大，贴右上角的舞台留在原地，右边空出
 * 一条；屏幕变小，它整个落到可视区外面，用户以为舞台被关掉了。`fitFloating` 只在
 * 挂载时跑一次，管不了后来的事。
 *
 * 跟法是**离哪边近就贴住哪边**：右边的空隙比左边小，就保持右边的空隙，否则保持左边。
 * 上下同理。贴右上角的还在右上角，贴左上角的不动，摆在中间的也不会被硬拽到边上。
 *
 * 贴边 / 最大化的窗不在此列 —— 它们的几何是 CSS 按 dock 自己的边画的，这里的数字只是
 * 备份（见 model.ts 的 `snap`）。
 * @param layout 现在的布局。
 * @param was 变之前 dock 有多大。
 * @param now 现在多大。
 * @return 挪过的新布局；一扇都不用挪就原样返回。
 */
const followViewport = (
    layout: DockLayout, was: {w: number; h: number}, now: {w: number; h: number}
): DockLayout => {
    let moved = false;
    const floating = layout.floating.map(w => {
        if (w.snap) {
            return w;
        }
        const width = Math.max(floatingMinWidth(w), Math.min(w.width, now.w));
        const height = Math.max(120, Math.min(w.height, now.h));
        const rightGap = was.w - (w.x + w.width);
        const bottomGap = was.h - (w.y + w.height);
        const wantX = rightGap < w.x ? now.w - width - rightGap : w.x;
        const wantY = bottomGap < w.y ? now.h - height - bottomGap : w.y;
        const x = Math.round(Math.max(0, Math.min(wantX, now.w - width)));
        const y = Math.round(Math.max(0, Math.min(wantY, now.h - height)));
        if (x === w.x && y === w.y && width === w.width && height === w.height) {
            return w;
        }
        moved = true;
        return {...w, x, y, width, height};
    });
    return moved ? {...layout, floating} : layout;
};

/**
 * Put an incoming layout into the shape the dock works in.
 *
 * A layout can arrive from anywhere -- last session's storage, a preset
 * written by hand, a file somebody pasted -- and may hold splits nested inside
 * splits that run the same way.  Those draw correctly but resize oddly, a
 * single divider moving panels that are nowhere near it, so they are absorbed
 * on the way in rather than left for the user to find.  See ops.flatten.
 */
const normalise = (layout: DockLayout): DockLayout => ({
    ...layout,
    root: ops.flatten(layout.root)
});

/**
 * A window's x and y are measured from the dock, because that is what it is
 * positioned inside; everything that decides where to put one -- a pointer, a
 * panel's place on screen -- is measured from the page.
 */
const toDock = (client: {x: number; y: number}): {x: number; y: number} => {
    const root = document.querySelector('.dock-root')?.getBoundingClientRect();
    return root ? {x: client.x - root.left, y: client.y - root.top} : client;
};

const Ctx = createContext<DockApi | null>(null);

export const useDock = (): DockApi => {
    const api = useContext(Ctx);
    if (!api) {
        throw new Error('useDock used outside a DockProvider');
    }
    return api;
};

/**
 * 同上，但没有 DockProvider 时给 null 而不是抛。
 *
 * 给那些「有停靠栏就顺手用一下、没有也能活」的面板用：一个面板因为拿不到停靠栏就把
 * 整棵界面炸掉（dev server 重新预打包依赖时模块会被重载，那一瞬间 context 对不上号），
 * 比少一个「打开资源面板」的按钮糟得多。
 */
export const useDockOptional = (): DockApi | null => useContext(Ctx);

export const usePanelDef = (id: PanelId): PanelDef | undefined => useDock().panels.get(id);

export const DockProvider: React.FC<{
    panels: PanelDef[];
    defaultLayout: DockLayout;
    storageKey?: string;
    /**
     * The panel ids the layout currently mentions.  The host builds panel
     * definitions from this, so a layout restored from storage can name a
     * panel that only exists because it is in that layout.
     */
    onLayoutChange?: (ids: PanelId[]) => void;
    children: React.ReactNode;
}> = ({panels, defaultLayout, storageKey = LAYOUT_STORAGE_KEY, onLayoutChange, children}) => {
    const registry = useMemo(() => new Map(panels.map(p => [p.id, p])), [panels]);
    const [layout, setLayoutRaw] = useState<DockLayout>(
        () => normalise(loadLayout(storageKey, presetForScreen(defaultLayout), new Set(registry.keys())))
    );
    /*
     * 协作"跟随"期间布局是别人的：用户的一切改布局操作都不生效（dock/layoutLock）。
     * 浏览器窗口大小变了、浮窗被夹回屏幕里这类系统调整照做 —— 它们走 setLayoutRaw。
     */
    const [lock, setLock] = useState(layoutLock());
    useEffect(() => onLayoutLock(() => setLock(layoutLock())), []);
    const layoutEpoch = useRef(0);
    const lockRef = useRef(lock);
    lockRef.current = lock;
    const setLayout: typeof setLayoutRaw = next => {
        if (!lockRef.current) {
            setLayoutRaw(next);
        }
    };
    /*
     * 改摆法的操作（拖放落地、浮出、停靠回去、窗口最大化 / 还原）再过一道用户自己的
     * 布局锁。开关面板、切页签、拖分隔条、小窗 / 收起这些不算改摆法，照常走 setLayout。
     * 判断放在更新函数里，读的是那一刻的布局，不是这次渲染闭包里的。
     */
    const arrange = (fn: (l: DockLayout) => DockLayout): void =>
        setLayout(l => (l.locked ? l : fn(l)));
    const lockedRef = useRef(!!layout.locked);
    lockedRef.current = !!layout.locked;
    const [lockHint, setLockHint] = useState<{x: number; y: number; id: number} | null>(null);
    const hintSeq = useRef(0);
    const nudgeLocked = (at: {x: number; y: number}): void => {
        hintSeq.current += 1;
        setLockHint({...at, id: hintSeq.current});
    };
    const [drag, setDrag] = useState<DragSession | null>(null);
    const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
    const dragSeq = useRef(0);
    // What the drag is *now*, for handlers that cannot wait for a render.
    const dragRef = useRef<DragSession | null>(null);
    const targetRef = useRef<DropTarget | null>(null);
    const publishTarget = (target: DropTarget | null): void => {
        targetRef.current = target;
        setDropTarget(target);
    };

    // The first layout is read before there is a dock to measure, so its
    // windows are brought onto the screen once there is one.  See fitFloating.
    // 存下来的浮窗是在别的屏幕比例下摆的，也在这里折算（见 scaleFloatsTo）：要量得到 dock
    // 才知道窗口贴的是哪一边。
    useEffect(() => {
        const root = document.querySelector('.dock-root')?.getBoundingClientRect();
        setLayoutRaw(l => fitFloating(scaleFloatsTo(l, root ? {w: root.width, h: root.height} : undefined)));
    }, []);

    /*
     * 屏幕比例变了（换了屏、拖了浏览器窗口），浮窗的大小跟着折算，见 presets.ts 的 scaleFloatsTo。
     * 走 setLayoutRaw：和 followViewport 一样是系统调整，协作跟随时也照做。
     */
    useEffect(() => onUiScale(() => {
        const root = document.querySelector('.dock-root')?.getBoundingClientRect();
        setLayoutRaw(l => fitFloating(scaleFloatsTo(l, root ? {w: root.width, h: root.height} : undefined)));
    }), []);

    /*
     * 浏览器窗口一变，浮窗跟着走（见 followViewport）。
     *
     * 量的是 dock 自己那块地方，不是 window —— 顶栏占掉的高度不该算进去。
     *
     * **等手停下来再量。** 一开始用的是 rAF，线上翻车了：那一帧 dock 的新尺寸还没落
     * 定，量回来的还是旧的，于是「大小没变」被跳过，窗口拉小时舞台原地不动、整个落到
     * 可视区外面。拖窗口边框时 resize 一秒能发上百次，防抖顺带也把重渲染收敛成一次。
     */
    const lastRoot = useRef<{w: number; h: number} | null>(null);
    useEffect(() => {
        let timer = 0;
        const measure = (): {w: number; h: number} | null => {
            const box = document.querySelector('.dock-root')?.getBoundingClientRect();
            return box && box.width >= 1 && box.height >= 1 ? {w: box.width, h: box.height} : null;
        };
        lastRoot.current = measure();
        const settle = (): void => {
            const now = measure();
            const was = lastRoot.current;
            if (!now) {
                return;
            }
            lastRoot.current = now;
            if (!was || (Math.abs(was.w - now.w) < 1 && Math.abs(was.h - now.h) < 1)) {
                return;
            }
            setLayoutRaw(l => followViewport(l, was, now));
        };
        const onResize = (): void => {
            window.clearTimeout(timer);
            timer = window.setTimeout(settle, 120);
        };
        window.addEventListener('resize', onResize);
        return () => {
            window.clearTimeout(timer);
            window.removeEventListener('resize', onResize);
        };
    }, []);

    // Writing on every drag frame would hit storage hundreds of times a
    // second, so it settles first.
    const timer = useRef<number>();
    useEffect(() => {
        window.clearTimeout(timer.current);
        // 跟随中的布局是别人的，不存
        if (lock) {
            return undefined;
        }
        timer.current = window.setTimeout(() => saveLayout(storageKey, layout), 300);
        return () => window.clearTimeout(timer.current);
    }, [layout, storageKey, lock]);

    /*
     * Only when the set of panels actually changes.
     *
     * panelsIn builds a fresh array every time, and the host answers this by
     * rebuilding every panel definition -- which comes back here as a new
     * registry, a new api, and a re-render of every panel body.  Moving a
     * divider or nudging a window changed the layout's identity and nothing
     * else, and paid that price on every frame of the gesture.
     */
    const reported = useRef<string>('');
    useEffect(() => {
        const ids = panelsIn(layout);
        const key = ids.join(' ');
        if (key === reported.current) {
            return;
        }
        reported.current = key;
        onLayoutChange?.(ids);
    }, [layout, onLayoutChange]);

    /**
     * Land the drag.
     *
     * Everything about where it goes has already been decided by the time the
     * button comes up -- dropTarget is kept current as the pointer moves --
     * so this only has to apply it.  A window dropped on nothing has already
     * been moved to where it was let go of, so there is nothing left to do.
     */
    const endDrag = (at: {x: number; y: number}, opts?: {cancel?: boolean}): void => {
        /*
         * From the refs, not from this render's values.
         *
         * Escape used to clear the target and end the drag in the same tick,
         * and this read the target that setDropTarget had only scheduled --
         * so cancelling a drag committed it.  The refs are written the moment
         * anything changes, so they answer for now rather than for whenever
         * this closure was made.
         */
        const session = dragRef.current;
        const target = targetRef.current;
        dragRef.current = null;
        targetRef.current = null;
        setDrag(null);
        setDropTarget(null);
        if (!session || opts?.cancel) {
            return;
        }
        if (target?.kind === 'group') {
            arrange(l => ops.dockPanels(
                l, session.panels, target.groupId, target.zone, target.before
            ));
            return;
        }
        if (target?.kind === 'float') {
            if (target.zone && target.zone !== 'center') {
                arrange(l => ops.splitFloatingWindow(l, session.panels, target.windowId, target.zone as Exclude<DropZone, 'center'>));
            } else {
                arrange(l => ops.mergeIntoFloating(l, session.panels, target.windowId, target.before));
            }
            return;
        }
        if (target?.kind === 'snap') {
            const root = document.querySelector('.dock-root')?.getBoundingClientRect();
            arrange(l => ops.snapFloating(l, target.windowId, target.edge, {
                width: root?.width ?? 800,
                height: root?.height ?? 600
            }));
            return;
        }
        if (session.source.kind === 'window') {
            /*
             * 松手的地方压在哪一组上，窗就贴到哪一组（见 floatContext.ts）。
             *
             * 等一帧再量：flush 刚把最后那次位置 setLayout 进去，此刻 DOM 还是上一帧
             * 的；pointerup 是离散事件，React 会在这次派发结束时同步提交，下一个
             * rAF 回调跑的时候窗已经画在最终位置了。
             */
            const id = session.source.windowId;
            requestAnimationFrame(() => {
                const rect = shownRectOf(id);
                if (!rect) {
                    return;
                }
                arrange(l => ops.reattachFloat(l, id, groupUnderRect(rect), rect));
            });
            return;
        }
        if (target?.kind === 'free' && session.source.kind === 'tab') {
            // A tab let go of over nothing becomes a window of its own, where
            // it was dropped rather than at some fixed corner.
            const where = toDock({x: at.x - 80, y: at.y - 14});
            arrange(l => ops.floatPanel(l, session.panels[0], {
                ...clampToDock(where, {x: 0, y: 0, width: 460, height: 340}) as
                    {x: number; y: number},
                width: 460,
                height: 340
            }));
        }
    };

    const api = useMemo<DockApi>(() => ({
        layout,
        panels: registry,
        drag,
        dropTarget,
        startDrag: session => {
            // 锁着：停靠布局里的标签不拿起来，在指针旁边说一声。搬浮窗不算改摆法，放行。
            if (lockedRef.current && session.source.kind !== 'window') {
                nudgeLocked(session.at);
                return;
            }
            dragSeq.current += 1;
            const next = {...session, id: dragSeq.current};
            dragRef.current = next;
            setDrag(next);
            publishTarget(null);
        },
        setDropTarget: publishTarget,
        endDrag,
        drop: (panel, groupId, zone) => arrange(l => ops.dropOnGroup(l, panel, groupId, zone)),
        /*
         * 锁着的时候，已经在布局里的面板不能浮出；不在的（从顶栏、双击角色打开一个新
         * 窗口）照常打开 —— 那是开面板，不是改摆法。
         */
        float: (panel, rect, windowId) => {
            const id = windowId ?? `float-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
            setLayout(l => (l.locked && panelsIn(l).includes(panel) ? l : ops.floatPanel(l, panel, {
                ...rect,
                ...clampToDock(toDock(rect), rect) as {x: number; y: number}
            }, {id})));
            return id;
        },
        mergeIntoFloating: (panels, windowId, before) =>
            setLayout(l => (l.locked ? l : ops.mergeIntoFloating(l, panels, windowId, before))),
        moveFloating: (windowId, rect) => setLayout(l => {
            const current = l.floating.find(w => w.id === windowId);
            if (!current) {
                return ops.moveFloating(l, windowId, rect);
            }
            // 夹进 dock 的时候按它此刻画出来的大小算 —— 小窗是 288 宽，不是家的 502。
            const shown = presentFloat(l, current);
            const box = shown.mode === 'mini'
                ? (shown.rect ?? {x: current.x, y: current.y, ...miniSize(4 / 3)})
                : (shown.rect ?? current);
            return ops.moveFloating(l, windowId, clampToDock(rect, box));
        }),
        setFloatingExternal: (windowId, external) =>
            setLayout(l => ops.setFloatingExternal(l, windowId, external)),
        setFloatMode: (windowId, kind, mode) =>
            setLayout(l => ops.setFloatMode(l, windowId, kind, mode)),
        setFloatContext: (windowId, groupId) =>
            setLayout(l => ops.setFloatContext(l, windowId, groupId)),
        raiseFloating: windowId => setLayout(l => ops.raiseFloating(l, windowId)),
        maximiseFloating: windowId => arrange(l => {
            const root = document.querySelector('.dock-root')?.getBoundingClientRect();
            return ops.toggleFloatingMaximised(l, windowId, {
                width: root?.width ?? 800,
                height: root?.height ?? 600
            });
        }),
        unmaximiseFloating: (windowId, rect) => arrange(l => {
            const current = l.floating.find(w => w.id === windowId);
            return ops.unmaximiseFloating(
                l, windowId, current ? clampToDock(rect, current.restore ?? current) : rect
            );
        }),
        activate: panel => setLayout(l => ops.activatePanel(l, panel)),
        // The media editors (costumes/sounds holding an unsaved file source) veto this;
        // see dock/closeGuard. Closing a text tab never reaches a registered guard.
        close: panel => {
            if (!canClosePanel(panel)) {
                return;
            }
            setLayout(l => ops.closePanel(l, panel));
        },
        // Reopening may bring back a window rect written down on a bigger
        // screen than this one, so what comes back is fitted the same way a
        // whole layout arriving from elsewhere is.  See fitFloating.
        open: panel => setLayout(l => fitFloating(ops.openPanel(l, panel))),
        openAt: (panel, rect) => setLayout(l => fitFloating(ops.openFloating(l, panel, {
            ...rect,
            ...clampToDock(toDock(rect), rect) as {x: number; y: number}
        }))),
        openBeside: (panel, beside, opts) =>
            setLayout(l => fitFloating(
                ops.openPanelBeside(l, panel, beside, opts?.activate ?? true, opts?.adjacent ?? false, opts?.fresh ?? false)
            )),
        dockBack: panel => arrange(l => ops.dockPanelBack(l, panel)),
        setWeights: (splitId, weights) => setLayout(l => ops.setWeights(l, splitId, weights)),
        resizeGroup: (groupId, fraction) =>
            setLayout(l => ops.resizeGroup(l, groupId, fraction)),
        toggleMaximise: panel => {
            rememberRect(panel);
            setLayout(l => ops.toggleMaximise(l, panel));
        },
        resetLayout: () => {
            layoutEpoch.current += 1;
            setLayout(normalise(presetForScreen(defaultLayout)));
        },
        layoutEpoch: layoutEpoch.current,
        applyLayout: (next: DockLayout, opts) => {
            if (opts?.preset) {
                layoutEpoch.current += 1;
            }
            // A layout that came from somewhere else -- a saved one, a preset,
            // a pasted file -- brings its own node names, and nothing made
            // afterwards may be given one of them.  Its windows were placed on
            // whatever screen it was made on, so they are brought onto this
            // one; see fitFloating.
            // 老布局里可能还摆着已经不是面板的「评论与聊天」「布局切换器」，见 persist 的 RETIRED_PANELS
            const kept = withoutRetired(opts?.preset ? presetForScreen(next) : scaleFloatsTo(next));
            reserveIds(idsIn(kept));
            setLayoutRaw(normalise(fitFloating(kept)));
        },
        locked: !!layout.locked,
        followLocked: !!lock,
        setLocked: next => {
            if (lockRef.current) {
                return false;
            }
            setLockHint(null);
            setLayoutRaw(l => {
                if (!!l.locked === next) {
                    return l;
                }
                const copy = {...l};
                if (next) {
                    copy.locked = true;
                } else {
                    delete copy.locked;
                }
                return copy;
            });
            return true;
        },
        lockHint,
        nudgeLocked,
        dismissLockHint: () => setLockHint(null)
    }), [layout, registry, drag, dropTarget, defaultLayout, lock, lockHint]);

    return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
};
