import {
    ANCHOR_RIGHT, DockLayout, DockNode, LEGACY_STAGE_FLOAT_Y, PanelId, STAGE_FLOAT_Y, isGroup, isSplit, panelsIn, reserveIds
} from './model';

const VERSION = 1;

/** 场景条在默认布局里占的那一份高度；补进老布局时也用这个数。 */

interface Stored {
    version: number;
    layout: DockLayout;
}

export const saveLayout = (key: string, layout: DockLayout): void => {
    try {
        const payload: Stored = {version: VERSION, layout};
        window.localStorage.setItem(key, JSON.stringify(payload));
    } catch {
        // Private browsing, a full quota, a blocked origin: a layout that does
        // not persist is a much smaller problem than an editor that will not
        // start, so this is deliberately swallowed.
    }
};

/**
 * Drop panels the running build does not have.
 *
 * A saved layout outlives the panel list: an extension that contributed a
 * panel can be gone by the next visit.  Without this the layout would keep a
 * slot for a panel nothing can render, and the user would see a hole they
 * cannot close.
 */
const prune = (node: DockNode, known: (panel: PanelId) => boolean): DockNode | null => {
    if (isGroup(node)) {
        const panels = node.panels.filter(known);
        if (panels.length === 0) {
            return null;
        }
        return {
            ...node,
            panels,
            active: panels.includes(node.active) ? node.active : panels[0]
        };
    }
    const children: DockNode[] = [];
    const weights: number[] = [];
    node.children.forEach((child, i) => {
        const kept = prune(child, known);
        if (kept) {
            children.push(kept);
            weights.push(node.weights[i] ?? 1 / node.children.length);
        }
    });
    if (children.length === 0) {
        return null;
    }
    if (children.length === 1) {
        return children[0];
    }
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    return {...node, children, weights: weights.map(w => w / total)};
};

export const looksLikeLayout = (value: unknown): value is DockLayout => {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const l = value as DockLayout;
    return !!l.root && (isGroup(l.root) || isSplit(l.root)) && Array.isArray(l.floating);
};

/**
 * A whole layout with only the panels named here kept.
 *
 * Used on the way in from storage, where "known" is what this build can draw,
 * and on the way out to a file, where it is what any project has -- a layout
 * meant for somebody else cannot name this project's sprites.  Null when
 * nothing at all is left.
 */
export const pruneLayout = (
    layout: DockLayout, known: (panel: PanelId) => boolean
): DockLayout | null => {
    const root = prune(layout.root, known);
    if (!root) {
        return null;
    }
    const floating = layout.floating
        .map(w => ({...w, panels: w.panels.filter(known)}))
        .filter(w => w.panels.length > 0)
        .map(w => ({...w, active: w.panels.includes(w.active) ? w.active : w.panels[0]}));
    // Where closed panels were last seen, minus any panel this build (or this
    // project) no longer has -- the same rule the rest of the layout follows.
    const places: DockLayout['places'] = {};
    for (const [panel, place] of Object.entries(layout.places ?? {})) {
        if (known(panel)) {
            places[panel] = place;
        }
    }
    return {
        root,
        floating,
        hidden: (layout.hidden ?? []).filter(known),
        maximised: layout.maximised && known(layout.maximised) ? layout.maximised : null,
        places,
        ...(layout.locked ? {locked: true} : {}),
        // 浮窗是在多大的屏上摆的，丢了会被当成 1 再缩一遍（presets.ts 的 scaleFloatsTo）
        ...(typeof layout.floatScale === 'number' ? {floatScale: layout.floatScale} : {})
    };
};

/**
 * 以前是面板、现在不是了的：「评论与聊天」挪到了顶栏右上角的图标，「布局切换器」并进了「布局」菜单。
 * 存过的布局（当前的、自己存的、导出的文件）里还可能摆着它们，读进来时剪掉。
 */
export const RETIRED_PANELS: ReadonlySet<PanelId> = new Set(['comments', 'layouts']);

/**
 * 旧布局里的「文件编辑器」面板（`files`）已经没有了：文件现在开在工作区窗口里
 * （跟随窗口的文件视图，或工作区那一组里的 `file#<id>` 标签）。
 *
 * 老存档（当前的、自己存的、导出的文件）里摆着它的，读进来时拿掉；它独占的那一格 / 浮窗
 * 跟着收掉，不留空窗口。布局里一个工作区都没有时（它是唯一的编辑面板）改成原位换成
 * `blocks`，免得整个编辑区没了。哪个文件是开着的存档里不记，所以不替它预开文件。
 * 没有 `files` 就原样返回同一个对象。
 */
export const withoutFilesPanel = (layout: DockLayout): DockLayout => {
    const had = panelsIn(layout).includes('files') || (layout.hidden ?? []).includes('files') ||
        layout.maximised === 'files' || Object.prototype.hasOwnProperty.call(layout.places ?? {}, 'files');
    if (!had) {
        return layout;
    }
    const hasWorkspace = panelsIn(layout).some(id => id === 'blocks' || id.startsWith('blocks@') || id.startsWith('blocks#'));
    if (!hasWorkspace && panelsIn(layout).includes('files')) {
        const swap = (list: PanelId[]): PanelId[] => list.map(p => (p === 'files' ? 'blocks' : p));
        const walk = (node: DockNode): DockNode => (isGroup(node)
            ? {...node, panels: swap(node.panels), active: node.active === 'files' ? 'blocks' : node.active}
            : {...node, children: node.children.map(walk)});
        return withoutFilesPanel({
            ...layout,
            root: walk(layout.root),
            floating: layout.floating.map(w => ({...w, panels: swap(w.panels), active: w.active === 'files' ? 'blocks' : w.active}))
        });
    }
    return pruneLayout(layout, panel => panel !== 'files') ?? layout;
};

/** 剪掉 RETIRED_PANELS，并迁走旧的文件编辑器面板；什么都不剩时原样返回（交给调用方的兜底）。 */
export const withoutRetired = (layout: DockLayout): DockLayout =>
    withoutFilesPanel(pruneLayout(layout, panel => !RETIRED_PANELS.has(panel)) ?? layout);

/** 停靠布局在 localStorage 里的键。 */
export const LAYOUT_STORAGE_KEY = 'gandi3.layout';

/**
 * 存储里有没有一份 loadLayout 会认的布局。
 *
 * 和 loadLayout 用同一套判断（版本号、形状），差的只有「剪掉不认识的面板之后
 * 还剩不剩东西」那一步 —— 那要面板注册表，而问这个问题的地方（App 首次渲染）
 * 还没有它；一份全是陌生面板的存档极少见，当它能用也无妨。
 */
export const hasStoredLayout = (key: string = LAYOUT_STORAGE_KEY): boolean => {
    try {
        const raw = window.localStorage.getItem(key);
        const stored = raw ? (JSON.parse(raw) as Stored) : null;
        return !!stored && stored.version === VERSION && looksLikeLayout(stored.layout);
    } catch {
        return false;
    }
};

export const loadLayout = (
    key: string,
    fallback: DockLayout,
    known: Set<PanelId>
): DockLayout => {
    let stored: Stored | null = null;
    try {
        const raw = window.localStorage.getItem(key);
        stored = raw ? (JSON.parse(raw) as Stored) : null;
    } catch {
        stored = null;
    }
    if (!stored || stored.version !== VERSION || !looksLikeLayout(stored.layout)) {
        return fallback;
    }
    // 旧的「文件编辑器」面板要在剪陌生面板之前迁走：它独占整个编辑区时得换成工作区，剪掉就空了。
    const kept = pruneLayout(withoutFilesPanel(stored.layout), panel => known.has(panel));
    if (!kept) {
        return fallback;
    }
    reserveIds(idsIn(kept));
    /*
     * 老布局里那条场景条要**拿掉**。
     *
     * 之前有一版把场景做成常驻面板，还专门写了段迁移给老布局补上它。现在反
     * 过来：场景只在顶栏胶囊里，管理时弹悬浮窗，常驻那条是白占地方 —— 而存过
     * 布局的人不会再看 `DEFAULT_LAYOUT`，所以必须在这儿动手。
     *
     * 只动停靠区，浮窗和 `hidden` 不碰：那两处是用户自己摆的。
     *
     * 反过来，「资源」要**补上**：它是后加的面板，存过布局的人不会再看
     * `DEFAULT_LAYOUT`，不在这儿补的话他们永远见不到它。
     */
    // 粒子编辑器搬进了装配的「粒子效果」页（2026-10），老布局里那个「粒子」页签拿掉
    return withStageBelowSwitch(withLibraryTab(withoutPanel(withoutScenesStrip(kept), 'particles')));
};

/**
 * 存过布局的人不会再看 `DEFAULT_LAYOUT`，默认那扇舞台浮窗的落位规则改了他们也看不到，这里把
 * **没动过**的那扇（预设 id、预设的离顶和宽、没贴边）重新锚回右上角，交给 DockContext 的
 * fitFloating 按现在的规则落位（上边和右边留一样的缝，见 anchorCorner）。
 *
 * 认的离顶：最早的 58、后来让开「积木 | 代码」切换的 84，以及按屏幕比例折算过的 84
 * （floatScale，见 presets.ts 的 scaleFloatsTo）。拖过、横向改过大小、贴过边的都不碰：浮窗是
 * 用户自己摆的。不看高度：舞台会按画面比例自己改窗口高度，不代表用户动过。
 * 没有要改的就原样返回同一个对象。
 */
const withStageBelowSwitch = (layout: DockLayout): DockLayout => {
    const fs = layout.floatScale ?? 1;
    const ys = [LEGACY_STAGE_FLOAT_Y, STAGE_FLOAT_Y, STAGE_FLOAT_Y * fs];
    const widths = [502, 2 + (500 * fs)];
    // 来回按屏幕比例折算过几次，四舍五入会差一两个像素
    const near = (v: number, list: number[]): boolean => list.some(t => Math.abs(v - t) <= 3);
    const untouched = (r: {x: number; y: number; width: number}): boolean =>
        r.x >= ANCHOR_RIGHT || (near(r.y, ys) && near(r.width, widths));
    let moved = false;
    const floating = layout.floating.map(w => {
        if (w.id !== 'preset-float-stage' || w.x >= ANCHOR_RIGHT || !untouched(w) ||
            w.snap || w.restore || w.panels.length !== 1 || w.panels[0] !== 'stage') {
            return w;
        }
        moved = true;
        const byContext = w.byContext && Object.fromEntries(Object.entries(w.byContext).map(([kind, st]) =>
            [kind, st?.normal && untouched(st.normal) ? {...st, normal: {...st.normal, x: ANCHOR_RIGHT}} : st]));
        return {...w, x: ANCHOR_RIGHT, ...(byContext ? {byContext} : {})};
    });
    return moved ? {...layout, floating} : layout;
};

/**
 * 给老布局补上「资源」标签。
 *
 * 只补一次：布局里已经有（停靠区或浮窗）、用户关掉过（在 `hidden` 里）、或者
 * 关掉时记过位置（在 `places` 里，`closePanel` 会写）—— 三处任一有它就不动。
 * 否则 push 进含「工作区」的那一组的末尾；没有工作区就找含「造型」的；都没有
 * 就不注入 —— 一个没有编辑器的布局是用户刻意摆的，别往里塞东西。
 * `active` 不变：补一个标签不该换掉用户正看着的那一个。
 */
const withLibraryTab = (layout: DockLayout): DockLayout => {
    const id: PanelId = 'library';
    if (panelsIn(layout).includes(id) ||
        (layout.hidden ?? []).includes(id) ||
        Object.prototype.hasOwnProperty.call(layout.places ?? {}, id)) {
        return layout;
    }
    for (const beside of ['blocks', 'costumes'] as PanelId[]) {
        let hit = false;
        const walk = (node: DockNode): DockNode => {
            if (hit) {
                return node;
            }
            if (isGroup(node)) {
                if (!node.panels.includes(beside)) {
                    return node;
                }
                hit = true;
                return {...node, panels: [...node.panels, id]};
            }
            return {...node, children: node.children.map(walk)};
        };
        const root = walk(layout.root);
        if (hit) {
            return {...layout, root};
        }
        const floating = layout.floating.map(w => {
            if (hit || !w.panels.includes(beside)) {
                return w;
            }
            hit = true;
            return {...w, panels: [...w.panels, id]};
        });
        if (hit) {
            return {...layout, floating};
        }
    }
    return layout;
};

/**
 * 把停靠区里那条场景条摘掉，其余原样。
 *
 * 摘完那一格空了就整格收掉，只剩一个孩子的分栏也收成那个孩子 —— 不收的话
 * 布局里会留一条零宽的缝。没有场景条就原样返回同一个对象，调用方靠引用相等
 * 判断要不要写回去。
 */
const withoutScenesStrip = (layout: DockLayout): DockLayout => withoutPanel(layout, 'scenes');

/** 把某个面板从布局树里拿掉，空了的组、只剩一个孩子的分栏跟着收。 */
const withoutPanel = (layout: DockLayout, id: string): DockLayout => {
    let hit = false;
    const walk = (node: DockNode): DockNode | null => {
        if (!isSplit(node)) {
            if (!node.panels.includes(id)) {
                return node;
            }
            hit = true;
            const panels = node.panels.filter(p => p !== id);
            if (!panels.length) {
                return null;
            }
            return {
                ...node,
                panels,
                active: panels.includes(node.active) ? node.active : panels[0]
            };
        }
        const kids: DockNode[] = [];
        const weights: number[] = [];
        node.children.forEach((child, i) => {
            const next = walk(child);
            if (next) {
                kids.push(next);
                weights.push(node.weights[i]);
            }
        });
        if (!kids.length) {
            return null;
        }
        if (kids.length === 1) {
            return kids[0];
        }
        const total = weights.reduce((x, y) => x + y, 0) || 1;
        return {...node, children: kids, weights: weights.map(w => w / total)};
    };
    const root = walk(layout.root);
    if (!hit || !root) {
        return layout;
    }
    return {...layout, root};
};

export const idsIn = (layout: DockLayout): string[] => {
    const used: string[] = [];
    const walk = (node: DockNode): void => {
        used.push(node.id);
        if (isSplit(node)) {
            node.children.forEach(walk);
        }
    };
    walk(layout.root);
    for (const window_ of layout.floating) {
        used.push(window_.id);
    }
    return used;
};
