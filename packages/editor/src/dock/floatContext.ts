import {uiPx} from '@/ui/uiScale';
/**
 * 浮窗跟着它盖住的那一组的页签走。
 *
 * 默认布局里舞台是一扇浮在编辑器组右上角的窗。压在工作区上正合适 —— 那一角本来
 * 就是空的；可同一组里切到造型，那一角是画布和属性栏，切到声音是右栏。同一个位置
 * 对不同页签的价值不一样，位置本身没有错，错的是「不管底下是什么都一个样」。
 *
 * 所以一扇窗记着自己贴在哪一组上（`contextGroupId`，拖放松手时定），而**怎么显示**
 * 由那一组当前页签的种类决定：普通窗口 / 缩成角上的小预览 / 收起来只留一个胶囊。
 * 用户在某个页签下挪过、缩过、收过，就按种类记下来（`byContext`），从此那个页签下
 * 按他的来；没记过的走这里的默认规则。
 *
 * 这个文件只做纯计算：给一份布局和一扇窗，算出此刻该怎么画。量 DOM 的几个函数放在
 * 最后，只有渲染那一层用。
 */
import {
    DockGroup, DockLayout, FloatMode, FloatingWindow, PanelId, findNode, isGroup
} from './model';
import {KIND_TITLES, parsePanelId} from '@/panels/registry';
import {isHandedBack, isLeased} from '@/stage/leaseState';
import {getFollowView} from '@/files/followView';
import {getRigView} from '@/engine/rigView';
import {t} from '@/i18n';

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** 面板 id 的种类：`blocks@abc` 是 blocks；插件面板等认不出的就用 id 本身。 */
export const kindOf = (panel: PanelId | undefined): string =>
    (panel ? parsePanelId(panel)?.kind ?? panel : '');

/**
 * 种类的名字，给按钮的提示用。
 *
 * KIND_TITLES 里是 `tm()` 标记的原文，显示前要过一遍 `t()` —— 以前直接拿原文拼进提示，
 * 英文界面里成了「Shrink to a small window (under the 造型 tab)」。
 */
export const kindTitle = (kind: string): string => {
    const title = (KIND_TITLES as Record<string, string | undefined>)[kind];
    return title ? t(title) : kind;
};

/**
 * 舞台窗的默认规则。别的窗没有规则，永远是普通窗口 —— 自动变形是舞台这种
 * 「预览」性质的窗才需要的；终端、场景这些浮着就是为了随时看，不该自己跑掉。
 *
 * - 工作区：必需，边写边看效果 → 普通窗口
 * - 造型：有用但次要，看造型在舞台上什么样 → 小预览
 * - 装配：同上。它有自己的画布，舞台只用来对照运行效果；普通窗口会压住右栏和页签条
 * - 声音、资源、文件、终端、那几个应用：基本用不上 → 收起
 * - 角色、积木栏、场景、插件面板…：没道理压在上面，压了也不碍事 → 普通窗口
 */
const STAGE_DEFAULTS: Record<string, FloatMode> = {
    costumes: 'mini',
    rig: 'mini',
    // 粒子编辑器有自己的预览，舞台小窗只会压住右栏的模块
    particles: 'hidden',
    // 地图页的画布就是舞台本身（借过去了），舞台窗留着只是一块空白
    tilemap: 'hidden',
    sounds: 'hidden',
    library: 'hidden',
    // 数据面板右栏是详情，舞台窗口压在右上角正好挡住它；缩成小窗还看得到作品在跑
    datapanel: 'mini',
    // 输入面板要边看舞台边试键
    input: 'mini',
    // 钉住的文件窗口也是编辑区里的东西，舞台小窗压在上面只会挡住代码
    file: 'hidden',
    achievements: 'hidden',
    leaderboard: 'hidden',
    data: 'hidden',
    backpack: 'hidden',
    terminal: 'hidden',
    layouts: 'hidden'
};

export const defaultMode = (panelKind: string, contextKind: string | null): FloatMode => {
    if (panelKind !== 'stage' || !contextKind) {
        return 'normal';
    }
    return STAGE_DEFAULTS[contextKind] ?? 'normal';
};

/** 小窗的宽；高按面板的宽高比来（舞台 4:3 就是 216 + 标题栏）。 */
export const MINI_WIDTH = 288;
/** 小窗的标题栏高，和 dock.css 里 `.dock-float.is-mini .dock-float-head` 一致。 */
export const MINI_HEAD = 28;
/** 小窗离组的边、离面板声明的避让区多远。 */
export const MINI_MARGIN = 12;

/** 没挪过的小窗最多占掉剩余画布的这么多高 / 宽，见 miniRectFor。 */
const MINI_ROOM = 0.32;
/** 再缩就看不清舞台上是什么了。 */
const MINI_SHRINK_MIN = 0.55;

/** 上面三个数都是 100% 界面时的；小窗跟着界面大小（ui/uiScale）一起缩放。 */
export const miniSize = (aspect: number): {width: number; height: number} => {
    const width = Math.round(uiPx(MINI_WIDTH));
    return {width, height: Math.round(uiPx(MINI_HEAD) + (width / Math.max(0.5, aspect)))};
};

/**
 * 一组此刻的「上下文种类」。
 *
 * 跟随窗口（面板 `blocks`）在预览文件时面板种类仍是 blocks，可画出来的是代码编辑器，
 * 所以要按「文件」算 —— 和钉住的文件标签一致，舞台浮窗才会让开。视图切回积木就恢复
 * blocks 的记录，用户在 blocks / file 下各自调过的形态互不覆盖。
 */
export const groupContextKind = (group: DockGroup): string => {
    if (group.active === 'blocks' && getFollowView().kind === 'file') {
        return 'file';
    }
    const kind = kindOf(group.active);
    // 装配翻到「粒子效果」页时按粒子编辑器算（它有自己的预览，舞台小窗收起），见 engine/rigView.ts
    return kind === 'rig' && getRigView() === 'particles' ? 'particles' : kind;
};

export const contextGroupOf = (layout: DockLayout, win: FloatingWindow): DockGroup | null => {
    if (!win.contextGroupId) {
        return null;
    }
    const node = findNode(layout.root, n => n.id === win.contextGroupId);
    // 关掉最后一个停靠面板后根是一个空组：没有页签就没有上下文，浮窗按普通
    // 窗口画。空组的 active 是 undefined，拿它去 kindOf 会把整页炸掉。
    return node && isGroup(node) && node.panels.length ? node : null;
};

export interface FloatPresentation {
    mode: FloatMode;
    /** 贴着的那一组和它当前页签的种类；没贴着任何组就是 null。 */
    context: {groupId: string; kind: string} | null;
    /**
     * 该画在哪。normal 一定有；mini 只有用户挪过才有，没有就交给渲染方按角落现算；
     * hidden 是 null。
     */
    rect: Rect | null;
    /** 这个模式是用户定的（byContext 里有）还是默认规则给的。 */
    pinned: boolean;
}

const homeOf = (win: FloatingWindow): Rect =>
    ({x: win.x, y: win.y, width: win.width, height: win.height});

/** 非舞台浮窗（终端、调试、问题等）的收起/小窗状态不随工作区页签种类重置，统一记在这个键下（#682）。 */
export const GLOBAL_FLOAT_CONTEXT = '*';

export const floatContextKey = (panel: PanelId, contextKind: string): string =>
    (kindOf(panel) === 'stage' ? contextKind : GLOBAL_FLOAT_CONTEXT);

/**
 * 此刻这扇窗该怎么画。
 *
 * 贴边（铺满 / 半屏）和最大化是用户明确要的状态，不参与：那时候它就是一扇普通窗。
 */
export const presentFloat = (layout: DockLayout, win: FloatingWindow): FloatPresentation => {
    const home = homeOf(win);
    if (win.restore || layout.maximised === win.active) {
        return {mode: 'normal', context: null, rect: home, pinned: false};
    }
    // 独立外置窗口不压在主窗口页签上，切换主窗口标签页时不自动最小化/折叠到顶栏。
    if (win.external) {
        return {
            mode: win.external.mini ? 'mini' : 'normal',
            context: null,
            rect: home,
            pinned: true
        };
    }
    const group = contextGroupOf(layout, win);
    const context = group ? {groupId: group.id, kind: groupContextKind(group)} : null;
    const panelKind = kindOf(win.active);
    // 舞台借给了编辑器（装配的「光与粒子」页）：窗里只剩一句话，收起来别压着编辑器
    if (panelKind === 'stage' && isLeased()) {
        return {mode: 'hidden', context, rect: null, pinned: false};
    }
    const ctxKey = context ? floatContextKey(win.active, context.kind) : null;
    const entry = ctxKey
        ? (win.byContext?.[ctxKey] ?? (ctxKey !== context!.kind ? win.byContext?.[context!.kind] : undefined))
        : undefined;
    let mode = entry?.mode ?? defaultMode(panelKind, context?.kind ?? null);
    // 地图页开着时点了绿旗：那一页把舞台还了回来，游戏得有地方显示
    if (mode === 'hidden' && panelKind === 'stage' && context?.kind === 'tilemap' && isHandedBack()) {
        mode = 'normal';
    }
    if (mode === 'mini') {
        return {mode, context, rect: entry?.mini ?? null, pinned: !!entry};
    }
    if (mode === 'hidden') {
        return {mode, context, rect: null, pinned: !!entry};
    }
    return {mode: 'normal', context, rect: entry?.normal ?? home, pinned: !!entry};
};

/* ---- 量 DOM 的几个，只给渲染那一层用 -------------------------------- */

const dockRootRect = (): DOMRect | null =>
    document.querySelector('.dock-root')?.getBoundingClientRect() ?? null;

const groupElement = (groupId: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(`.dock-group[data-group-id="${CSS.escape(groupId)}"]`);

/** 页面坐标下这个点压在哪一组上；不在任何组上就 null。 */
export const groupAtClientPoint = (x: number, y: number): string | null => {
    for (const el of document.querySelectorAll<HTMLElement>('.dock-group')) {
        const r = el.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
            return el.dataset.groupId ?? null;
        }
    }
    return null;
};

/** dock 坐标下一个矩形的中心压在哪一组上。 */
export const groupUnderRect = (rect: Rect): string | null => {
    const root = dockRootRect();
    if (!root) {
        return null;
    }
    return groupAtClientPoint(
        root.left + rect.x + (rect.width / 2),
        root.top + rect.y + (rect.height / 2)
    );
};

/** 这扇窗此刻画在屏幕上的位置（dock 坐标）；没画出来就 null。 */
export const shownRectOf = (windowId: string): Rect | null => {
    const root = dockRootRect();
    const el = document.querySelector<HTMLElement>(
        `.dock-float[data-window-id="${CSS.escape(windowId)}"]`
    );
    if (!root || !el) {
        return null;
    }
    const r = el.getBoundingClientRect();
    return {x: r.left - root.left, y: r.top - root.top, width: r.width, height: r.height};
};

/**
 * 声明避让区的那个元素：当前显示的那块面板自己的根。
 *
 * 面板在自己根节点上写 `--dock-inset-right` / `--dock-inset-bottom`（造型编辑器用它
 * 躲开右边的属性栏和底下的造型条）。单独拿出来是因为小窗不只要读它、还得盯着它：
 * 面板刚挂上来的那一帧避让区往往还是 0（造型编辑器要先量出造型条多高才写
 * --p2-tl-h），得等它写上来再量一遍。
 */
export const insetHostOf = (group: HTMLElement): HTMLElement | null => {
    const bodies = [...group.querySelectorAll<HTMLElement>(':scope > .dock-content > .dock-body')];
    const shown = bodies.find(b => b.style.display !== 'none');
    return (shown?.firstElementChild as HTMLElement | null) ?? null;
};

/**
 * 面板声明的避让区：小窗贴角的时候要躲开的东西。
 *
 * 这两个属性在 dock.css 里用 @property 注册成 `<length>`，所以 getComputedStyle
 * 读回来的是算好的像素，不是一串 calc。
 */
const insetsOf = (group: HTMLElement): {right: number; bottom: number} => {
    const root = insetHostOf(group);
    if (!root) {
        return {right: 0, bottom: 0};
    }
    const cs = getComputedStyle(root);
    const px = (name: string): number => parseFloat(cs.getPropertyValue(name)) || 0;
    return {right: px('--dock-inset-right'), bottom: px('--dock-inset-bottom')};
};

/**
 * 没挪过的小窗放哪：贴那一组的右下角，躲开面板声明的避让区。
 *
 * 右下角而不是右上角：右上角是普通窗口待的地方，小窗从那儿缩下来反而看不出
 * 「让开了」；而视频的画中画都在下角，不用解释。
 */
export const miniRectFor = (groupId: string, aspect: number): Rect | null => {
    const root = dockRootRect();
    const el = groupElement(groupId);
    if (!root || !el) {
        return null;
    }
    const g = el.getBoundingClientRect();
    const inset = insetsOf(el);
    /*
     * 小屏上避让区一扣（右边属性栏、底下造型条），剩下的画布只有四五百像素高，
     * 原尺寸的小窗会落到画布中间、压住正在画的图。那时按剩下的地方缩：高不超过
     * 剩余高度的 MINI_ROOM，宽同理，按宽高比一起缩。大屏上剩的地方够，不受影响。
     */
    const full = miniSize(aspect);
    const head = uiPx(MINI_HEAD);
    const ratio = Math.max(0.5, aspect);
    const roomH = (g.height - inset.bottom) * MINI_ROOM;
    const roomW = (g.width - inset.right) * MINI_ROOM;
    const fit = Math.min(1, (roomH - head) / (full.height - head), roomW / full.width);
    const width = Math.round(full.width * Math.max(MINI_SHRINK_MIN, fit));
    const height = Math.round(head + (width / ratio));
    return {
        x: Math.max(0, Math.round(g.right - root.left - inset.right - uiPx(MINI_MARGIN) - width)),
        y: Math.max(0, Math.round(g.bottom - root.top - inset.bottom - uiPx(MINI_MARGIN) - height)),
        width,
        height
    };
};

/** 把一个矩形夹进 dock 里，至少留一截标题栏能抓到。 */
export const clampRect = (rect: Rect): Rect => {
    const root = dockRootRect();
    if (!root) {
        return rect;
    }
    return {
        ...rect,
        x: Math.max(40 - rect.width, Math.min(root.width - 40, rect.x)),
        y: Math.max(0, Math.min(root.height - 28, rect.y))
    };
};
