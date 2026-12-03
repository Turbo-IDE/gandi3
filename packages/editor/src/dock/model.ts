/**
 * 悬浮窗横坐标上的一个哨兵：**锚在右边缘**。
 *
 * 布局存的是绝对坐标，可"贴着右边"要到运行时量了容器才知道是多少。与其给布局
 * 格式加一个 `anchor` 字段（存档要升版本、每个读的地方都要处理），不如约定一个
 * 任何屏幕都放不下的 x：`DockContext` 的 `fitFloating` 在落位时认出它，换算成
 * "右边缘往里留一点"。
 *
 * 用户自己拖出来的窗口永远不会是这个值，所以这条约定只作用于预设布局。
 */
/**
 * 默认布局里舞台浮窗的离顶距离。
 *
 * 旧值 58 会让浮窗盖住工作区右上角的「积木 | 代码」切换（它在工作区顶下 8px、高 29px，
 * 底边在 dock 顶下约 78px），所以要 >= 80，再留几像素缝。存过布局的人不看 DEFAULT_LAYOUT，
 * `persist.ts` 的 `loadLayout` 认旧值 {@link LEGACY_STAGE_FLOAT_Y} 把没动过的舞台挪下来。
 */
export const STAGE_FLOAT_Y = 84;
export const LEGACY_STAGE_FLOAT_Y = 58;
export const ANCHOR_RIGHT = 99999;

/** 锚定的窗口离边留多少。贴死了像是被截断的，留一点才像浮在上面。 */
export const ANCHOR_INSET = 16;

/**
 * The layout is a tree.  Every node is either a split, which divides the space
 * it was given between its children, or a group, which is a stack of panels
 * showing one at a time.  Floating windows sit outside the tree entirely.
 *
 * Keeping it a tree rather than a grid is what makes dragging a panel to an
 * edge work: dropping on the edge of a group wraps that group in a split, and
 * dropping on its middle adds a tab.  Nothing else has to be recomputed.
 */

export type PanelId = string;

/** A panel is only ever referenced by id here; what it renders is registered
 * separately, so a layout can be saved and restored without the components. */
export interface DockGroup {
    kind: 'group';
    id: string;
    panels: PanelId[];
    /** Which of them is on top. */
    active: PanelId;
}

export type Direction = 'row' | 'column';

export interface DockSplit {
    kind: 'split';
    id: string;
    direction: Direction;
    children: DockNode[];
    /** One weight per child, summing to 1.  Weights rather than pixels, so a
     * window resize keeps the proportions the user chose. */
    weights: number[];
}

export type DockNode = DockGroup | DockSplit;

export interface FloatingWindow {
    id: string;
    panels: PanelId[];
    active: PanelId;
    /**
     * 可选的窗口内分栏布局树：当用户把标签页拖到子窗口左/右/上/下边缘合并时启用，
     * 支持并排或上下分屏同时展示多个面板；退化为单个组时自动收敛回普通单组形态。
     */
    layout?: DockNode;
    x: number;
    y: number;
    width: number;
    height: number;
    /** Bumped when the window is focused, so the newest is on top. */
    z: number;
    /**
     * Where the window was before it was snapped to an edge of the dock.
     *
     * Present exactly while it is snapped, alongside `snap` -- so "is this
     * window snapped" and "what does it go back to" are one fact rather than
     * two that can disagree.
     */
    restore?: {x: number; y: number; width: number; height: number};
    /**
     * Which edge it was thrown at: the whole dock, or half of it.
     *
     * A snapped window is drawn against the dock's own edges rather than at
     * the numbers above (see dock.css), so it keeps filling its half when the
     * browser window is resized.  The numbers are kept up to date anyway,
     * because a tab dragged out of it has to start from somewhere.
     */
    snap?: SnapEdge;
    /**
     * 这扇窗贴在哪一组上。
     *
     * 一扇浮在别的面板上面的窗，对底下那一组的每个页签意义都不一样：舞台压在
     * 工作区上正合适，压在造型编辑器上就挡住画布和属性栏。所以窗记着自己贴的
     * 是哪一组，**显示方式跟那一组当前页签的种类走**（见 floatContext.ts）。
     *
     * 只在两个时刻改：拖放松手（落在哪组就贴哪组），和那一组被解散（重新按
     * 位置找）。切页签不改它 —— 切页签改的是种类，不是贴着谁。没有就是没贴着
     * 任何组，按普通窗口显示。
     */
    contextGroupId?: string;
    /**
     * 按上下文记的显示状态，键是贴着那一组当前页签的**种类**（blocks、costumes…）。
     *
     * 没有记录的种类走默认规则；用户在某个页签下挪过、缩过、收过，就在这儿留下
     * 一条，从此那个页签下按他的来。默认值是起点，不是笼子。
     */
    byContext?: Partial<Record<string, FloatContextState>>;
    /**
     * 桌面端独立系统窗口状态（把悬浮窗拖出主窗口外后记录）。
     *
     * - 存在该字段时，支持外置窗口的桌面端会在关闭重开、切换布局时自动恢复为独立系统窗口；
     * - 导出到不支持外置窗口的环境（网页版等）时直接忽略本字段，窗口自动按 `x / y / width / height`
     *   回退显示在主窗口内拖出时的边缘位置。
     */
    external?: ExternalWindowState;
}

export interface ExternalWindowState {
    /** 独立窗口左上角屏幕 CSS 坐标与宽高。 */
    screenX: number;
    screenY: number;
    width: number;
    height: number;
    alwaysOnTop?: boolean;
    maximized?: boolean;
    /** 拖出时处于小窗模式（例如缩小的舞台小窗）。 */
    mini?: boolean;
}

/**
 * 一扇窗在某个上下文下的样子。
 *
 * - `normal`：普通窗口，矩形是 `normal`，没有就用窗口自己的 x/y/width/height。
 * - `mini`：缩成一个小预览贴在那一组的角上，矩形是 `mini`，没有就现算（贴右下角，
 *   避开面板声明的 `--dock-inset-*`）。
 * - `hidden`：不画，那一组的标签条右端留一个胶囊，点了变回 `normal`。
 *
 * 两个矩形分开记：从小窗展开回去要回到原来的大小，再缩回来要回到原来的角落，
 * 一个字段存不下两件事。
 */
export type FloatMode = 'normal' | 'mini' | 'hidden';

export interface FloatContextState {
    mode: FloatMode;
    normal?: {x: number; y: number; width: number; height: number};
    mini?: {x: number; y: number; width: number; height: number};
}

/** Where a window lands when it is thrown at an edge of the dock. */
export type SnapEdge = 'fill' | 'left' | 'right';

/**
 * Where a panel was when it was last put away.
 *
 * Closing a panel and opening it again should give it back, not drop it
 * wherever a brand new panel would land -- a layout somebody spent a while
 * arranging should not be undone by pressing the same button twice.
 *
 * A docked panel remembers the group it was in *and* who it was sharing that
 * group with.  The id is exact but perishable: the group is dissolved the
 * moment its last panel leaves, and closing the only panel of a group is the
 * commonest way to close one at all.  The siblings outlive that -- whichever
 * group holds one of them now is the same place, as far as anybody looking at
 * the screen is concerned.
 */
export type Placement =
    | {
        kind: 'float';
        x: number;
        y: number;
        width: number;
        height: number;
        /* 关掉再打开，贴的组和按页签记的状态也该回来 —— 不然关一次就把用户
           在造型页下挪好的小窗位置忘了。 */
        contextGroupId?: string;
        byContext?: Partial<Record<string, FloatContextState>>;
    }
    | {kind: 'dock'; groupId: string; index: number; siblings: PanelId[]; slot?: DockSlot};

/**
 * 组在父分栏里占的那一格。
 *
 * 关掉一个组里唯一的面板，组没了，它所在的分栏要是只剩一个孩子也跟着没了 ——
 * 剩下的那个孩子顶上来。这时候 groupId 找不到、siblings 是空的，光靠上面那两样
 * 只能把面板扔到最右边开一栏新的，用户看到的是「关了再开跑到别处去了」。所以还
 * 记下：在哪个分栏、第几格、占几成、旁边是谁。还原时分栏还在就插回那一格；分栏
 * 也没了就找到旁边那个孩子，把它重新包成同方向的分栏，两边按原来的比例分。
 */
export interface DockSlot {
    splitId: string;
    direction: Direction;
    index: number;
    weight: number;
    /** 父分栏里其它孩子，按原顺序；还原时按这个找回旁边的那一个。 */
    neighbours: {id: string; weight: number}[];
}

export interface DockLayout {
    root: DockNode;
    floating: FloatingWindow[];
    /** Panels the user has closed.  Kept so they can be reopened by name. */
    hidden: PanelId[];
    maximised: PanelId | null;
    /**
     * Where closed panels were, by panel id.  Optional: layouts written before
     * this existed, and layouts written by hand, simply have no memory yet.
     */
    places?: Record<PanelId, Placement>;
    /**
     * 用户锁定了这套布局（见 dock/userLock.ts）：不能拖、分栏、浮出，外观收紧。
     * 没有这一项就是没锁 —— 老存档、手写的布局都一样。
     */
    locked?: boolean;
    /**
     * 浮窗的位置和大小是在多大的屏上摆的（ui/uiScale 的 uiLayoutScale，2000 × 1160 为 1）。
     * 换了屏、拖了浏览器窗口，按这个比例折算（presets.ts 的 scaleFloatsTo）。老存档没有这项，
     * 按 1 算：功能上线前布局都是照作者那块大屏调的。
     */
    floatScale?: number;
}

/** Where a drop lands relative to the group under the pointer. */
export type DropZone = 'center' | 'left' | 'right' | 'top' | 'bottom';

let counter = 0;
export const nextId = (prefix: string): string => `${prefix}-${++counter}`;

/**
 * Start counting past what a restored layout already uses.
 *
 * The counter starts at nought every time the page is loaded, and a layout
 * read back from the last session brings its own ids with it -- so the first
 * split made this session would be given a name something in the tree already
 * answers to.  Two nodes with one id is a tree that replaces both when it
 * means one, drops panels where they were not dropped, and saves the mess back
 * for next time.
 */
export const reserveIds = (used: Iterable<string>): void => {
    for (const id of used) {
        const n = Number(id.slice(id.lastIndexOf('-') + 1));
        if (Number.isFinite(n) && n > counter) {
            counter = n;
        }
    }
};

export const isSplit = (n: DockNode): n is DockSplit => n.kind === 'split';
export const isGroup = (n: DockNode): n is DockGroup => n.kind === 'group';

export const group = (panels: PanelId[], active?: PanelId): DockGroup => ({
    kind: 'group',
    id: nextId('group'),
    panels: [...panels],
    active: active ?? panels[0]
});

export const split = (
    direction: Direction,
    children: DockNode[],
    weights?: number[]
): DockSplit => ({
    kind: 'split',
    id: nextId('split'),
    direction,
    children,
    weights: weights ?? children.map(() => 1 / children.length)
});

/** Walk the tree, returning the first node the test accepts. */
export const findNode = (
    node: DockNode,
    test: (n: DockNode) => boolean
): DockNode | null => {
    if (test(node)) {
        return node;
    }
    if (isSplit(node)) {
        for (const child of node.children) {
            const hit = findNode(child, test);
            if (hit) {
                return hit;
            }
        }
    }
    return null;
};

export const findGroupOf = (node: DockNode, panel: PanelId): DockGroup | null => {
    const hit = findNode(node, n => isGroup(n) && n.panels.includes(panel));
    return hit && isGroup(hit) ? hit : null;
};

/** Every panel the layout has somewhere, docked or floating. */
export const panelsIn = (layout: DockLayout): PanelId[] => {
    const out: PanelId[] = [];
    const walk = (n: DockNode): void => {
        if (isGroup(n)) {
            out.push(...n.panels);
        } else {
            n.children.forEach(walk);
        }
    };
    walk(layout.root);
    for (const w of layout.floating) {
        out.push(...w.panels);
    }
    return out;
};
