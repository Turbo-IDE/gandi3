/**
 * Every change to a layout goes through here, and every one of these returns a
 * new tree rather than editing the old one.  Undo, and React noticing that
 * something moved, both depend on that.
 */

import {
    DockGroup,
    DockLayout,
    DockNode,
    DropZone,
    Direction,
    ExternalWindowState,
    FloatingWindow,
    PanelId,
    Placement,
    SnapEdge,
    findNode,
    group,
    isGroup,
    isSplit,
    nextId,
    split,
    FloatMode,
    FloatContextState,
    DockSlot,
    DockSplit
} from './model';
import {floatContextKey, GLOBAL_FLOAT_CONTEXT, groupContextKind, miniSize, presentFloat, Rect} from './floatContext';

/**
 * Absorb splits that run the same way as their parent.
 *
 * `row[ row[A|B] | C ]` draws exactly as `row[A|B|C]` does, but it does not
 * *resize* the same way: the boundary between B and C belongs to the outer
 * split, so dragging it resizes the whole inner split against C, and A -- which
 * is nowhere near that boundary -- is rescaled along with B.  One divider, three
 * panels moved.  Flattened, every divider has a single cell on either side of
 * it, and dragging one moves those two and nothing else.
 *
 * The child's weights are folded into the share the child itself held, so the
 * arrangement on screen is unchanged; this is a rewrite of the tree, not of the
 * layout.
 */
export const flatten = (node: DockNode): DockNode => {
    if (!isSplit(node)) {
        return node;
    }
    const children: DockNode[] = [];
    const weights: number[] = [];
    node.children.forEach((child, i) => {
        const flat = flatten(child);
        const share = node.weights[i] ?? 1 / node.children.length;
        if (isSplit(flat) && flat.direction === node.direction) {
            const inner = flat.weights.reduce((a, b) => a + b, 0) || 1;
            flat.children.forEach((grand, j) => {
                children.push(grand);
                weights.push(share * ((flat.weights[j] ?? 0) / inner));
            });
            return;
        }
        children.push(flat);
        weights.push(share);
    });
    if (children.length === 1) {
        return children[0];
    }
    const total = weights.reduce((a, b) => a + b, 0);
    return {
        ...node,
        children,
        weights: total > 0 ?
            weights.map(w => w / total) :
            children.map(() => 1 / children.length)
    };
};

/** Replace one node with another, anywhere in the tree. */
const replaceNode = (root: DockNode, targetId: string, next: DockNode | null): DockNode | null => {
    if (root.id === targetId) {
        return next;
    }
    if (!isSplit(root)) {
        return root;
    }
    const children: DockNode[] = [];
    const weights: number[] = [];
    root.children.forEach((child, i) => {
        const replaced = replaceNode(child, targetId, next);
        if (replaced) {
            children.push(replaced);
            weights.push(root.weights[i]);
        }
    });
    if (children.length === 0) {
        return null;
    }
    // A split with one child left is just that child; without this the tree
    // fills up with wrappers that have no say over anything.
    if (children.length === 1) {
        return children[0];
    }
    const total = weights.reduce((a, b) => a + b, 0);
    return {...root, children, weights: weights.map(w => w / total)};
};

const panelsInNode = (node: DockNode): PanelId[] => {
    if (isGroup(node)) return [...node.panels];
    const out: PanelId[] = [];
    for (const c of node.children) out.push(...panelsInNode(c));
    return out;
};

/** Take a panel out of wherever it is, docked or floating. */
const detach = (layout: DockLayout, panel: PanelId): DockLayout => {
    let root: DockNode | null = layout.root;
    const strip = (node: DockNode): DockNode | null => {
        if (isGroup(node)) {
            if (!node.panels.includes(panel)) {
                return node;
            }
            const panels = node.panels.filter(p => p !== panel);
            if (panels.length === 0) {
                return null;
            }
            const active = node.active === panel ? panels[0] : node.active;
            return {...node, panels, active};
        }
        const children: DockNode[] = [];
        const weights: number[] = [];
        node.children.forEach((child, i) => {
            const kept = strip(child);
            if (kept) {
                children.push(kept);
                weights.push(node.weights[i]);
            }
        });
        if (children.length === 0) {
            return null;
        }
        if (children.length === 1) {
            return children[0];
        }
        const total = weights.reduce((a, b) => a + b, 0);
        return {...node, children, weights: weights.map(w => w / total)};
    };
    root = strip(layout.root);

    const floating: FloatingWindow[] = [];
    for (const w of layout.floating) {
        if (!w.panels.includes(panel)) {
            floating.push(w);
            continue;
        }
        if (w.layout) {
            const nextTree = strip(w.layout);
            if (!nextTree) {
                continue;
            }
            if (isGroup(nextTree)) {
                const {layout: _dropped, ...restWin} = w;
                floating.push({
                    ...restWin,
                    panels: nextTree.panels,
                    active: nextTree.active
                });
            } else {
                const nextPanels = panelsInNode(nextTree);
                if (nextPanels.length) {
                    floating.push({
                        ...w,
                        layout: nextTree,
                        panels: nextPanels,
                        active: nextPanels.includes(w.active) ? w.active : nextPanels[0]
                    });
                }
            }
            continue;
        }
        const panels = w.panels.filter(p => p !== panel);
        if (panels.length) {
            floating.push({...w, panels, active: w.active === panel ? panels[0] : w.active});
        }
    }

    // The tree must always have something at the root, even briefly, so an
    // empty one becomes an empty group rather than null.
    return {...layout, root: root ?? group([]), floating};
};

const directionFor = (zone: DropZone): Direction =>
    (zone === 'left' || zone === 'right' ? 'row' : 'column');

/**
 * Drop a panel onto a group.  The centre adds a tab; an edge splits that group
 * and puts the panel on that side.
 */
export const dropOnGroup = (
    layout: DockLayout,
    panel: PanelId,
    targetGroupId: string,
    zone: DropZone
): DockLayout => {
    const without = detach(layout, panel);

    // Dropping the last panel of a group back onto itself removes the group in
    // detach, so the target may no longer exist.  Nothing to do then.
    const target = findById(without.root, targetGroupId);
    if (!target || !isGroup(target)) {
        return dropAsOnlyPanel(without, panel);
    }

    if (zone === 'center') {
        const next: DockGroup = {
            ...target,
            panels: [...target.panels, panel],
            active: panel
        };
        return {...without, root: replaceNode(without.root, target.id, next) ?? next};
    }

    // The panel being dropped takes the smaller share; whoever was already
    // there keeps most of the space.
    const incoming = group([panel]);
    const before = zone === 'left' || zone === 'top';
    const wrapper = split(
        directionFor(zone),
        before ? [incoming, target] : [target, incoming],
        before ? [0.35, 0.65] : [0.65, 0.35]
    );
    return {
        ...without,
        root: flatten(replaceNode(without.root, target.id, wrapper) ?? wrapper)
    };
};

const dropAsOnlyPanel = (layout: DockLayout, panel: PanelId): DockLayout => {
    const g = group([panel]);
    const empty = isGroup(layout.root) && layout.root.panels.length === 0;
    return {
        ...layout,
        root: empty ? g : flatten(split('row', [layout.root, g], [0.7, 0.3]))
    };
};

export const findById = (node: DockNode, id: string): DockNode | null => {
    if (node.id === id) {
        return node;
    }
    if (isSplit(node)) {
        for (const child of node.children) {
            const hit = findById(child, id);
            if (hit) {
                return hit;
            }
        }
    }
    return null;
};

/**
 * Drop several panels at once -- a whole floating window being docked.
 *
 * They are taken out one at a time, which can dissolve the group or window
 * they came from, and can even dissolve the target: dragging a window onto a
 * group that holds nothing but panels from that same window would leave
 * nothing to drop onto.  So the target is looked up after the detaching, and
 * if it is gone the panels are placed as if there had been no target.
 */
export const dockPanels = (
    layout: DockLayout,
    panels: PanelId[],
    targetGroupId: string,
    zone: DropZone,
    /**
     * Which tab the panels go in front of, or null for the end of the strip.
     *
     * Named rather than numbered because the number would be counted off the
     * strip on screen, which still shows the tab being dragged, while the list
     * this lands in no longer does.
     */
    before?: PanelId | null
): DockLayout => {
    if (panels.length === 0) {
        return layout;
    }
    let without = layout;
    for (const panel of panels) {
        without = detach(without, panel);
    }

    const applyDropToTree = (tree: DockNode, target: DockGroup): DockNode => {
        if (zone === 'center') {
            const rest = target.panels.filter(p => !panels.includes(p));
            const at = before ? rest.indexOf(before) : -1;
            const where = at === -1 ? rest.length : at;
            const next: DockGroup = {
                ...target,
                panels: [...rest.slice(0, where), ...panels, ...rest.slice(where)],
                active: panels[panels.length - 1]
            };
            return replaceNode(tree, target.id, next) ?? next;
        }
        const incoming = group(panels, panels[panels.length - 1]);
        const first = zone === 'left' || zone === 'top';
        const wrapper = split(
            directionFor(zone),
            first ? [incoming, target] : [target, incoming],
            first ? [0.35, 0.65] : [0.65, 0.35]
        );
        return flatten(replaceNode(tree, target.id, wrapper) ?? wrapper);
    };

    const target = findById(without.root, targetGroupId);
    if (target && isGroup(target)) {
        return {...without, root: applyDropToTree(without.root, target)};
    }

    // 目标组也可能位于某个已分屏悬浮/独立子窗口的内部 layout 树中
    for (const w of without.floating) {
        if (!w.layout) continue;
        const floatTarget = findById(w.layout, targetGroupId);
        if (floatTarget && isGroup(floatTarget)) {
            const nextTree = applyDropToTree(w.layout, floatTarget);
            const nextPanels = panelsInNode(nextTree);
            return {
                ...without,
                floating: without.floating.map(win => (win.id === w.id
                    ? {...win, layout: nextTree, panels: nextPanels, active: panels[panels.length - 1]}
                    : win))
            };
        }
    }

    /*
     * The group the drop was aimed at is not there any more, which means
     * taking these panels out emptied it -- so the drop was on the group
     * they already were in, and it is a drop where they already are.
     */
    return layout;
};

/**
 * 将面板按左/右/上/下并排或上下分屏合并进指定悬浮窗/独立子窗口。
 */
export const splitFloatingWindow = (
    layout: DockLayout,
    panels: PanelId[],
    windowId: string,
    zone: Exclude<DropZone, 'center'>
): DockLayout => {
    if (panels.length === 0) {
        return layout;
    }
    let without = layout;
    for (const panel of panels) {
        without = detach(without, panel);
    }
    const target = without.floating.find(w => w.id === windowId);
    if (!target) {
        return layout;
    }
    const existing: DockNode = target.layout ?? group(target.panels, target.active);
    const incoming = group(panels, panels[panels.length - 1]);
    const first = zone === 'left' || zone === 'top';
    const nextTree = flatten(split(
        directionFor(zone),
        first ? [incoming, existing] : [existing, incoming],
        [0.5, 0.5]
    ));
    const nextPanels = panelsInNode(nextTree);
    return {
        ...without,
        floating: without.floating.map(w => (w.id === windowId
            ? {
                ...w,
                layout: nextTree,
                panels: nextPanels,
                active: panels[panels.length - 1]
            }
            : w))
    };
};

/**
 * Add panels to a floating window as tabs.
 *
 * The window is found after the detaching for the same reason as above: a
 * window whose every panel is being dragged into itself no longer exists, and
 * in that case there is nothing to do.
 */
export const mergeIntoFloating = (
    layout: DockLayout,
    panels: PanelId[],
    windowId: string,
    before?: PanelId | null
): DockLayout => {
    if (panels.length === 0) {
        return layout;
    }
    let without = layout;
    for (const panel of panels) {
        without = detach(without, panel);
    }
    const target = without.floating.find(w => w.id === windowId);
    if (!target) {
        return layout;
    }
    const rest = target.panels.filter(p => !panels.includes(p));
    const at = before ? rest.indexOf(before) : -1;
    const where = at === -1 ? rest.length : at;
    return {
        ...without,
        floating: without.floating.map(w => (w.id === windowId
            ? {
                ...w,
                panels: [...rest.slice(0, where), ...panels, ...rest.slice(where)],
                active: panels[panels.length - 1]
            }
            : w))
    };
};

/** Pull a panel out of the dock and into a window of its own. */
export const floatPanel = (
    layout: DockLayout,
    panel: PanelId,
    rect: {x: number; y: number; width: number; height: number},
    /** 关掉再打开时带回来的：贴的组、按页签记的状态；也可指定新窗口 id。见 Placement。 */
    extra?: {id?: string; contextGroupId?: string; byContext?: FloatingWindow['byContext']}
): DockLayout => {
    const without = detach(layout, panel);
    const z = 1 + without.floating.reduce((m, w) => Math.max(m, w.z), 0);
    const {id: explicitId, ...restExtra} = extra ?? {};
    return {
        ...without,
        floating: [
            ...without.floating,
            {id: explicitId ?? nextId('float'), panels: [panel], active: panel, ...rect, z, ...restExtra}
        ]
    };
};

/**
 * 挪窗、改大小。写到哪儿取决于它此刻是什么形态：
 *
 * - 小窗：只写这个上下文的 `mini` 矩形。小窗的位置是「在造型页下我把它放在哪」，
 *   不是窗口的家。
 * - 普通窗口：写窗口自己的矩形（家），同时记一份到这个上下文的 `normal` 里 ——
 *   于是切走再切回来还在这儿，别的上下文（没记过的）跟着家走。
 *
 * 拖动是一帧一帧来的，每次只给 x/y；小窗第一次被挪时还没有 `mini` 矩形，就从
 * 此刻画出来的那个（presentFloat 给不出时按默认尺寸）补齐宽高。
 */
export const setFloatingExternal = (
    layout: DockLayout,
    windowId: string,
    external: ExternalWindowState | null
): DockLayout => {
    let changed = false;
    const floating = layout.floating.map(w => {
        if (w.id !== windowId) return w;
        if (!external) {
            if (!w.external) return w;
            changed = true;
            const rest = {...w};
            delete rest.external;
            return rest;
        }
        const prev = w.external;
        if (
            prev &&
            prev.screenX === external.screenX &&
            prev.screenY === external.screenY &&
            prev.width === external.width &&
            prev.height === external.height &&
            Boolean(prev.alwaysOnTop) === Boolean(external.alwaysOnTop) &&
            Boolean(prev.maximized) === Boolean(external.maximized) &&
            Boolean(prev.mini) === Boolean(external.mini)
        ) {
            return w;
        }
        changed = true;
        return {...w, external};
    });
    return changed ? {...layout, floating} : layout;
};

export const moveFloating = (
    layout: DockLayout,
    windowId: string,
    rect: Partial<Rect>
): DockLayout => ({
    ...layout,
    floating: layout.floating.map(w => {
        if (w.id !== windowId) {
            return w;
        }
        const shown = presentFloat(layout, w);
        if (shown.mode === 'mini' && shown.context) {
            const key = floatContextKey(w.active, shown.context.kind);
            const prev = w.byContext?.[key];
            const base = prev?.mini ?? shown.rect ?? {x: w.x, y: w.y, ...miniSize(4 / 3)};
            return {
                ...w,
                byContext: {...w.byContext, [key]: {...prev, mode: 'mini', mini: {...base, ...rect}}}
            };
        }
        const next = {...w, ...rect};
        if (shown.mode === 'normal' && shown.context) {
            const key = floatContextKey(w.active, shown.context.kind);
            const prev = w.byContext?.[key];
            next.byContext = {
                ...w.byContext,
                [key]: {
                    ...prev,
                    mode: 'normal',
                    normal: {x: next.x, y: next.y, width: next.width, height: next.height}
                }
            };
        }
        return next;
    })
});

/** 只改贴着哪一组，别的不动。给「组没了，重新按位置找」和老布局补字段用。 */
export const setFloatContext = (
    layout: DockLayout, windowId: string, groupId: string | null
): DockLayout => ({
    ...layout,
    floating: layout.floating.map(w => {
        if (w.id !== windowId || (w.contextGroupId ?? null) === groupId) {
            return w;
        }
        const {contextGroupId, ...rest} = w;
        return groupId ? {...rest, contextGroupId: groupId} : rest;
    })
});

/**
 * 拖放松手：窗贴到落点那一组上，**并且待在松手的地方**。
 *
 * 换了组就换了上下文，默认规则可能说这儿该缩成小窗或者收起来 —— 但用户刚把它
 * 拖过来放下，此刻它跳走、缩小、消失都是在跟用户对着干。所以松手时把当前形态
 * 钉进新上下文：普通窗口还是普通窗口，小窗还是小窗；要是新上下文的默认是收起，
 * 也按普通窗口钉住。默认规则只管用户没碰过的上下文，也就是切页签的时候。
 */
export const reattachFloat = (
    layout: DockLayout,
    windowId: string,
    groupId: string | null,
    /** 松手时它画在哪（dock 坐标）。 */
    at: Rect
): DockLayout => ({
    ...layout,
    floating: layout.floating.map(w => {
        if (w.id !== windowId || w.restore) {
            return w;
        }
        const was = presentFloat(layout, w);
        const group = groupId ? findById(layout.root, groupId) : null;
        const kind = group && isGroup(group) ? groupContextKind(group) : null;
        const {contextGroupId, ...rest} = w;
        const next: FloatingWindow = kind ? {...rest, contextGroupId: groupId as string} : rest;
        if (!kind) {
            // 没贴着任何组：就是一扇普通窗，放在松手的地方。
            return was.mode === 'mini'
                ? {...next, x: at.x, y: at.y}
                : next;
        }
        const key = floatContextKey(w.active, kind);
        const prev = w.byContext?.[key];
        if (was.mode === 'mini') {
            return {
                ...next,
                byContext: {...w.byContext, [key]: {...prev, mode: 'mini', mini: at}}
            };
        }
        return {
            ...next,
            x: at.x,
            y: at.y,
            width: at.width,
            height: at.height,
            byContext: {...w.byContext, [key]: {...prev, mode: 'normal', normal: at}}
        };
    })
});

/** 用户按了按钮：这个上下文下从此按这个形态来。矩形留着，展开回去还是原来那么大。 */
export const setFloatMode = (
    layout: DockLayout, windowId: string, kind: string, mode: FloatMode
): DockLayout => ({
    ...layout,
    floating: layout.floating.map(w => {
        if (w.id !== windowId) {
            return w;
        }
        const key = floatContextKey(w.active, kind);
        const prev: FloatContextState = w.byContext?.[key] ?? w.byContext?.[kind] ?? {mode};
        const byContext: Partial<Record<string, FloatContextState>> = {...w.byContext, [key]: {...prev, mode}};
        if (key === GLOBAL_FLOAT_CONTEXT && kind !== GLOBAL_FLOAT_CONTEXT) {
            delete byContext[kind];
        }
        return {...w, byContext};
    })
});

/** Where a window sits once it has been thrown at an edge. */
const snapRect = (
    edge: SnapEdge, area: {width: number; height: number}
): {x: number; y: number; width: number; height: number} => {
    if (edge === 'fill') {
        return {x: 0, y: 0, width: area.width, height: area.height};
    }
    const half = Math.round(area.width / 2);
    return {
        x: edge === 'left' ? 0 : area.width - half,
        y: 0,
        width: half,
        height: area.height
    };
};

/**
 * Snap a window to an edge of the dock: the whole of it, or half of it.
 *
 * The rectangle it lands on is written down as well as being drawn, so that a
 * tab dragged out of it, or the window being docked, starts from something
 * sensible.  What is actually on screen comes from `snap` rather than from
 * those numbers -- a snapped window is drawn against the dock's own edges (see
 * dock.css), so it keeps filling its half when the browser window is resized
 * instead of staying the size the dock used to be.
 */
export const snapFloating = (
    layout: DockLayout,
    windowId: string,
    edge: SnapEdge,
    area: {width: number; height: number}
): DockLayout => ({
    ...layout,
    floating: layout.floating.map(w => (w.id === windowId ? {
        ...w,
        // Snapping an already-snapped window keeps the size it had before the
        // first snap: two snaps in a row should still come back to a window.
        restore: w.restore ?? {x: w.x, y: w.y, width: w.width, height: w.height},
        snap: edge,
        ...snapRect(edge, area)
    } : w))
});

/** Fill the dock with a window, or give it back the size it had. */
export const toggleFloatingMaximised = (
    layout: DockLayout,
    windowId: string,
    area: {width: number; height: number}
): DockLayout => {
    const target = layout.floating.find(w => w.id === windowId);
    if (target?.snap === 'fill') {
        return unmaximiseFloating(layout, windowId, {});
    }
    return snapFloating(layout, windowId, 'fill', area);
};

/**
 * Take a window out of a snapped state and put it at a given rect, in one step.
 *
 * This is what dragging a snapped window's title bar does, as it does in
 * Windows: the window comes back to its old size under the pointer and the
 * drag carries on, rather than the whole half-screen window following the
 * mouse about.
 */
export const unmaximiseFloating = (
    layout: DockLayout,
    windowId: string,
    rect: Partial<{x: number; y: number; width: number; height: number}>
): DockLayout => ({
    ...layout,
    floating: layout.floating.map(w => {
        if (w.id !== windowId || !w.restore) {
            return w;
        }
        const {restore, snap, ...rest} = w;
        return {...rest, ...restore, ...rect};
    })
});

export const raiseFloating = (layout: DockLayout, windowId: string): DockLayout => {
    const top = layout.floating.reduce((m, w) => Math.max(m, w.z), 0);
    const target = layout.floating.find(w => w.id === windowId);
    if (!target || target.z === top) {
        return layout;
    }
    return {
        ...layout,
        floating: layout.floating.map(w => (w.id === windowId ? {...w, z: top + 1} : w))
    };
};

/**
 * Bring a panel to the front of whatever group it is in.
 *
 * Careful to hand back the very same objects when there is nothing to do.  The
 * editor rebuilds every panel definition whenever the layout changes identity,
 * and this runs on every mousedown on a tab -- including the one already at the
 * front, and including the mousedown that begins a drag.  Returning a fresh
 * tree there meant a press on a tab rebuilt every workspace in the editor
 * before the drag had moved a pixel.
 */
export const activatePanel = (layout: DockLayout, panel: PanelId): DockLayout => {
    const setActive = (node: DockNode): DockNode => {
        if (isGroup(node)) {
            return node.panels.includes(panel) && node.active !== panel
                ? {...node, active: panel}
                : node;
        }
        const children = node.children.map(setActive);
        return children.every((child, i) => child === node.children[i])
            ? node
            : {...node, children};
    };
    const root = setActive(layout.root);
    let floatingChanged = false;
    const floating = layout.floating.map(w => {
        if (!w.panels.includes(panel)) {
            return w;
        }
        const nextLayout = w.layout ? setActive(w.layout) : undefined;
        if (w.active === panel && nextLayout === w.layout) {
            return w;
        }
        floatingChanged = true;
        return {...w, ...(nextLayout ? {layout: nextLayout} : {}), active: panel};
    });
    if (root === layout.root && !floatingChanged) {
        return layout;
    }
    return {...layout, root, floating};
};

/** Whether a panel is anywhere at all -- in the tree or in a window. */
const isPlaced = (layout: DockLayout, panel: PanelId): boolean =>
    findNode(layout.root, n => isGroup(n) && n.panels.includes(panel)) !== null ||
    layout.floating.some(w => w.panels.includes(panel));

/**
 * Write down where a panel is, in terms that will still mean something after
 * it has gone.  See Placement.
 */
/** 一个节点的父分栏和它在里面的序号。 */
const parentOf = (root: DockNode, id: string): {split: DockSplit; index: number} | null => {
    if (!isSplit(root)) {
        return null;
    }
    const index = root.children.findIndex(c => c.id === id);
    if (index >= 0) {
        return {split: root, index};
    }
    for (const child of root.children) {
        const hit = parentOf(child, id);
        if (hit) {
            return hit;
        }
    }
    return null;
};

/** 组在父分栏里占的那一格；组就是根的话没有。 */
const slotOf = (layout: DockLayout, groupId: string): DockSlot | undefined => {
    const at = parentOf(layout.root, groupId);
    if (!at) {
        return undefined;
    }
    const {split: parent, index} = at;
    return {
        splitId: parent.id,
        direction: parent.direction,
        index,
        weight: parent.weights[index] ?? 1 / parent.children.length,
        neighbours: parent.children
            .map((c, i) => ({id: c.id, weight: parent.weights[i] ?? 1 / parent.children.length}))
            .filter((_, i) => i !== index)
    };
};

export const placementOf = (layout: DockLayout, panel: PanelId): Placement | null => {
    const window_ = layout.floating.find(w => w.panels.includes(panel));
    if (window_) {
        // The size it had before it was maximised, not the whole dock: a window
        // reopened filling the screen is not what anyone asked for.
        const rect = window_.restore ?? {
            x: window_.x, y: window_.y, width: window_.width, height: window_.height
        };
        return {
            kind: 'float',
            ...rect,
            ...(window_.contextGroupId ? {contextGroupId: window_.contextGroupId} : {}),
            ...(window_.byContext ? {byContext: window_.byContext} : {})
        };
    }
    const host = findNode(layout.root, n => isGroup(n) && n.panels.includes(panel));
    if (host && isGroup(host)) {
        const slot = slotOf(layout, host.id);
        return {
            kind: 'dock',
            groupId: host.id,
            index: host.panels.indexOf(panel),
            siblings: host.panels.filter(p => p !== panel),
            ...(slot ? {slot} : {})
        };
    }
    return null;
};

/**
 * 组没了，按记下的那一格把它重建出来。
 *
 * 分栏还在：在原来的序号插一个新组，占原来的比例，其它孩子按剩下的比例缩。
 * 分栏也没了（它只剩一个孩子被拍平了）：找到旁边那个孩子，把它重新包进一个同
 * 方向的分栏，新组按原来两边的比例放在原来那一侧。谁都找不到就放弃。
 */
const rebuildSlot = (layout: DockLayout, panel: PanelId, groupId: string, slot: DockSlot): DockLayout | null => {
    const fresh: DockGroup = {kind: 'group', id: groupId, panels: [panel], active: panel};
    const parent = findById(layout.root, slot.splitId);
    if (parent && isSplit(parent) && parent.direction === slot.direction) {
        const at = Math.max(0, Math.min(slot.index, parent.children.length));
        const w = Math.max(0.05, Math.min(0.95, slot.weight));
        const rest = parent.weights.map(x => x * (1 - w));
        const next: DockSplit = {
            ...parent,
            children: [...parent.children.slice(0, at), fresh, ...parent.children.slice(at)],
            weights: [...rest.slice(0, at), w, ...rest.slice(at)]
        };
        const root = replaceNode(layout.root, parent.id, next);
        return root ? {...layout, root} : null;
    }
    for (const near of slot.neighbours) {
        const there = findById(layout.root, near.id);
        if (!there) {
            continue;
        }
        const total = slot.weight + near.weight;
        const w = total > 0 ? slot.weight / total : 0.5;
        const before = slot.index <= slot.neighbours.indexOf(near);
        const wrapped: DockSplit = {
            kind: 'split',
            id: slot.splitId,
            direction: slot.direction,
            children: before ? [fresh, there] : [there, fresh],
            weights: before ? [w, 1 - w] : [1 - w, w]
        };
        const root = replaceNode(layout.root, there.id, wrapped);
        return root ? {...layout, root} : null;
    }
    return null;
};

/**
 * Put a panel back where it was last seen, or say that it cannot be done.
 *
 * The group it named may be gone -- closing the only panel of a group dissolves
 * that group, which is the commonest way to close one -- so the panels it was
 * sharing a group with are the fallback: wherever one of them is now is the
 * same place to a reader.  Failing both, this hands back null and the caller
 * places the panel as if it had never been open.
 */
const restorePlacement = (layout: DockLayout, panel: PanelId): DockLayout | null => {
    const place = layout.places?.[panel];
    if (!place) {
        return null;
    }
    if (place.kind === 'float') {
        return floatPanel(layout, panel, {
            x: place.x, y: place.y, width: place.width, height: place.height
        }, {contextGroupId: place.contextGroupId, byContext: place.byContext});
    }
    const exact = findById(layout.root, place.groupId);
    const host = exact && isGroup(exact)
        ? exact
        : findNode(layout.root, n =>
            isGroup(n) && n.panels.some(p => place.siblings.includes(p)));
    if (!host || !isGroup(host)) {
        return place.slot ? rebuildSlot(layout, panel, place.groupId, place.slot) : null;
    }
    const at = Math.max(0, Math.min(place.index, host.panels.length));
    const add = (node: DockNode): DockNode => {
        if (isGroup(node)) {
            return node.id === host.id
                ? {
                    ...node,
                    panels: [
                        ...node.panels.slice(0, at), panel, ...node.panels.slice(at)
                    ],
                    active: panel
                }
                : node;
        }
        return {...node, children: node.children.map(add)};
    };
    return {...layout, root: add(layout.root)};
};

export const closePanel = (layout: DockLayout, panel: PanelId): DockLayout => {
    const place = placementOf(layout, panel);
    const without = detach(layout, panel);
    return {
        ...without,
        places: place ? {...(without.places ?? {}), [panel]: place} : without.places,
        hidden: without.hidden.includes(panel) ? without.hidden : [...without.hidden, panel],
        maximised: without.maximised === panel ? null : without.maximised
    };
};

/**
 * Show a panel: bring it forward if it is already somewhere, otherwise put it
 * back where it was last, and failing that beside whatever is at the root.
 *
 * "Not in the hidden list" does not mean "already placed" -- a panel that has
 * never been opened is in neither, which is every per-target panel before its
 * sprite's button is pressed for the first time.
 */
/**
 * 第一次打开就浮着的面板。云背包是「拿东西、放东西」的地方，浮在旁边比挤进分栏顺手；
 * 拖去停靠以后就照记下的位置开（restorePlacement 优先）。
 */
const FLOAT_FIRST: string[] = ['backpack'];
const floatFirst = (layout: DockLayout, panel: PanelId): DockLayout => {
    const vw = typeof window === 'undefined' ? 1280 : window.innerWidth;
    const vh = typeof window === 'undefined' ? 800 : window.innerHeight;
    const width = Math.min(480, vw - 32);
    const height = Math.max(320, Math.min(600, vh - 120));
    return floatPanel(layout, panel, {x: Math.max(16, vw - width - 56), y: 72, width, height});
};

export const openPanel = (layout: DockLayout, panel: PanelId): DockLayout => {
    if (isPlaced(layout, panel)) {
        return activatePanel(layout, panel);
    }
    const shown = restorePlacement(layout, panel) ??
        (FLOAT_FIRST.includes(panel) ? floatFirst(layout, panel) : dropAsOnlyPanel(layout, panel));
    return {...shown, hidden: shown.hidden.filter(p => p !== panel)};
};

/**
 * Show a panel as a tab beside another one.
 *
 * Opening a costume from the explorer should put it where the editors already
 * are -- the group the workspace is in -- rather than wherever a brand new
 * panel would otherwise land.  A panel that is open anywhere is simply brought
 * forward; if the panel it should sit beside cannot be found, this falls back
 * to the ordinary placement.
 */
export const openPanelBeside = (
    layout: DockLayout, panel: PanelId, beside: PanelId, activate = true, adjacent = false,
    // 不照上次放的地方还原：锁定的布局里，上次是单独一栏的也要并进已有的组
    fresh = false
): DockLayout => {
    if (isPlaced(layout, panel)) {
        // 只是想让它在（扩展装上时自动加的标签），不抢当前那一页
        return activate ? activatePanel(layout, panel) : layout;
    }
    // Where the user last put it beats where it would go by default; that is
    // the whole point of remembering.
    const back = fresh ? null : restorePlacement(layout, panel);
    if (back) {
        return {...back, hidden: back.hidden.filter(p => p !== panel)};
    }
    const host = findNode(layout.root, n => isGroup(n) && n.panels.includes(beside));
    if (!host || !isGroup(host)) {
        return openPanel(layout, panel);
    }
    const add = (node: DockNode): DockNode => {
        if (isGroup(node)) {
            if (node.id !== host.id) {
                return node;
            }
            // adjacent：真的挨着它放（紧跟在它右边）；不给就照旧排到这一组最后
            const at = adjacent ? node.panels.indexOf(beside) + 1 : node.panels.length;
            const panels = [...node.panels];
            panels.splice(at, 0, panel);
            return {...node, panels, active: activate ? panel : node.active};
        }
        return {...node, children: node.children.map(add)};
    };
    return {
        ...layout,
        hidden: layout.hidden.filter(p => p !== panel),
        root: add(layout.root)
    };
};

/**
 * Show a panel that would open as a window if it had never been open.
 *
 * The terminal and the layout switcher are like that: they are meant to float
 * over the work rather than take a column of it.  But "meant to" is only true
 * the first time -- once somebody has docked the terminal into a group, that
 * is where they want it, and the button that opens it should not keep tearing
 * it back out.  So a remembered place, whatever kind it is, wins over the
 * suggested rectangle.
 */
export const openFloating = (
    layout: DockLayout,
    panel: PanelId,
    rect: {x: number; y: number; width: number; height: number}
): DockLayout => {
    if (isPlaced(layout, panel)) {
        return activatePanel(layout, panel);
    }
    const back = restorePlacement(layout, panel);
    const shown = back ?? floatPanel(layout, panel, rect);
    return {...shown, hidden: shown.hidden.filter(p => p !== panel)};
};

/** Forget where a panel was, so the next open places it afresh. */
export const forgetPlace = (layout: DockLayout, panel: PanelId): DockLayout => {
    if (!layout.places || !(panel in layout.places)) {
        return layout;
    }
    const places = {...layout.places};
    delete places[panel];
    return {...layout, places};
};

/**
 * Take a panel out of its window and put it back in the tree.
 *
 * The one action whose whole meaning is "not where it is now", so it has to be
 * a single operation rather than close-then-open: `closePanel` writes down
 * where the panel was, and `openPanel` puts it back there -- which for a panel
 * being dragged out of its own window is the window it is in.  Forgetting the
 * place first does not help either, because the close in the middle records it
 * again; the button did nothing at all.
 */
export const dockPanelBack = (layout: DockLayout, panel: PanelId): DockLayout => {
    if (!isPlaced(layout, panel)) {
        return openPanel(forgetPlace(layout, panel), panel);
    }
    const without = forgetPlace(detach(layout, panel), panel);
    const shown = dropAsOnlyPanel(without, panel);
    return {
        ...shown,
        hidden: shown.hidden.filter(p => p !== panel),
        maximised: shown.maximised === panel ? null : shown.maximised
    };
};

export const setWeights = (
    layout: DockLayout,
    splitId: string,
    weights: number[]
): DockLayout => {
    const apply = (node: DockNode): DockNode => {
        if (isSplit(node)) {
            if (node.id === splitId) {
                return {...node, weights};
            }
            return {...node, children: node.children.map(apply)};
        }
        return node;
    };
    let floatingChanged = false;
    const floating = layout.floating.map(w => {
        if (!w.layout) return w;
        const nextLayout = apply(w.layout);
        if (nextLayout === w.layout) return w;
        floatingChanged = true;
        return {...w, layout: nextLayout};
    });
    const root = apply(layout.root);
    if (root === layout.root && !floatingChanged) return layout;
    return {...layout, root, ...(floatingChanged ? {floating} : {})};
};

/**
 * Give the cell holding a group a share of its split, taking it from -- or
 * giving it back to -- its siblings in proportion.
 *
 * This is what a panel uses to resize itself: the palette folding down to its
 * category strip is the panel becoming narrow, not a trick played inside it.
 */
export const resizeGroup = (
    layout: DockLayout,
    groupId: string,
    fraction: number
): DockLayout => {
    const wanted = Math.max(0.02, Math.min(0.95, fraction));
    const apply = (node: DockNode): DockNode => {
        if (!isSplit(node)) {
            return node;
        }
        const index = node.children.findIndex(child => findById(child, groupId) !== null);
        if (index < 0) {
            return node;
        }
        // Only the split that actually holds it decides its size; anything
        // above simply passes the question down.
        const holdsItDirectly = node.children[index].id === groupId;
        if (!holdsItDirectly) {
            const children = [...node.children];
            children[index] = apply(children[index]);
            return {...node, children};
        }
        // 多出来 / 少掉的那一块只跟隔壁那一格换：积木栏折叠时工作区长一截，角色栏别动。
        // 没有隔壁（只有它一格）才按比例摊给全部。
        const total = node.weights.reduce((sum, w) => sum + w, 0) || 1;
        const current = node.weights[index] / total;
        const delta = wanted - current;
        const neighbour = index + 1 < node.weights.length ? index + 1 : index - 1;
        if (neighbour >= 0 && node.weights.length > 1) {
            const weights = node.weights.map(w => w / total);
            const give = Math.min(delta, weights[neighbour] - 0.02);
            weights[index] = current + give;
            weights[neighbour] -= give;
            return {...node, weights};
        }
        const others = node.weights.reduce((sum, w, i) => (i === index ? sum : sum + w), 0);
        const room = 1 - wanted;
        const weights = node.weights.map((w, i) => (
            i === index ? wanted : (others > 0 ? (w / others) * room : room / (node.weights.length - 1))
        ));
        return {...node, weights};
    };
    let floatingChanged = false;
    const floating = layout.floating.map(w => {
        if (!w.layout) return w;
        const nextLayout = apply(w.layout);
        if (nextLayout === w.layout) return w;
        floatingChanged = true;
        return {...w, layout: nextLayout};
    });
    const root = apply(layout.root);
    if (root === layout.root && !floatingChanged) return layout;
    return {...layout, root, ...(floatingChanged ? {floating} : {})};
};

export const toggleMaximise = (layout: DockLayout, panel: PanelId): DockLayout => ({
    ...layout,
    maximised: layout.maximised === panel ? null : panel
});
