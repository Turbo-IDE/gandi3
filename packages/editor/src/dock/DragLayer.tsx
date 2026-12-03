import React, {useEffect, useRef} from 'react';
import {DropTarget, DragSession, useDock} from './DockContext';
import {DropZone, PanelId, SnapEdge} from './model';
import {canTearOffPanels, detachFloatingWindow, openDetachedWindowAt, prewarmTearOffWindow} from './tearOff';
import {getTrackedPopupWindows, getViewportScreenOrigin} from './tearOffBridge';
import {hideDragGhost, isDragGhostSupported, onDesktopDragGhostRelease, rasterizeTabGhost, showDragGhostImage} from './dragGhost';
import './dock.css';

/**
 * Carrying a panel, or a whole window, to somewhere else.
 *
 * There was an HTML5 drag-and-drop here before, which worked for tabs and
 * could not work for windows: a floating window is moved with the mouse, and a
 * native drag cannot start from something that is already following the
 * pointer.  So both are the same pointer drag now, and both can land in the
 * same three places -- as a tab in a docked group, as a tab in another window,
 * or as a window of its own.
 *
 * For a tab, where the pointer is decides which:
 *
 *   over a tab strip          in that strip, where the caret shows
 *   near an edge of a panel   split, on that side
 *   anywhere else on a panel  merge, as a tab
 *   over another window       merge into that window
 *   well clear of all of them a window of its own
 *
 * A window being carried by its title bar is not looking for anywhere: it
 * simply follows the pointer and stays where it is let go of.  Docking it is
 * done by dragging one of its tabs, or with the button in its title bar --
 * otherwise a window could not be moved across the editor at all without the
 * layout reaching out and swallowing it.
 *
 * Everything the drag needs to know about the page is measured once, when the
 * drag starts, and read out of that snapshot afterwards.  Nothing moves during
 * a tab drag except the ghost, so re-measuring per pointer sample only bought
 * a forced reflow per sample -- eight a frame on a fast mouse.
 */

/** How close to an edge counts as "drop on that side". */
const EDGE_PX = 64;

/** Beyond this far from every panel, a tab dropped becomes its own window. */
const ADRIFT = 80;

/**
 * How close to the edge of the dock a window has to be thrown to snap there.
 *
 * Small on purpose.  This is the pointer, not the window: it has to be
 * something you can only do by meaning to, because moving a window past the
 * edge of the screen -- to get it out of the way, leaving a corner to grab it
 * by -- is a thing people do all the time and must keep working.
 */
const SNAP_PX = 14;

interface GroupBox {
    id: string;
    rect: DOMRect;
    /** The tab strip's own rect, so the band is the strip rather than a guess. */
    strip: DOMRect | null;
    /** Each tab, in the order shown. */
    tabs: {panel: PanelId; rect: DOMRect}[];
}

interface FloatBox {
    id: string;
    rect: DOMRect;
    z: number;
    /** 是否为独立系统子窗口（优先于主窗口命中）。 */
    detached: boolean;
    /** The floating window's tab strip, if shown. */
    strip: DOMRect | null;
    /** Each tab in the floating window, in the order shown. */
    tabs: {panel: PanelId; rect: DOMRect}[];
}

interface Snapshot {
    root: DOMRect | null;
    /** 主窗口内停靠组（屏幕 CSS 坐标）。 */
    groups: GroupBox[];
    /** 独立子窗口内部分屏组（屏幕 CSS 坐标，优先于主窗口命中）。 */
    popupGroups: GroupBox[];
    /** Back to front（独立子窗口排在最前，屏幕 CSS 坐标）。 */
    floats: FloatBox[];
}

const shiftRect = (r: DOMRect, ox: number, oy: number): DOMRect =>
    new DOMRect(r.left + ox, r.top + oy, r.width, r.height);

const collectGroupsIn = (rootEl: Document | Element, ox: number, oy: number): GroupBox[] => {
    const groups: GroupBox[] = [];
    for (const el of rootEl.querySelectorAll<HTMLElement>('.dock-group')) {
        const strip = el.querySelector<HTMLElement>('.dock-tabs');
        groups.push({
            id: el.dataset.groupId ?? '',
            rect: shiftRect(el.getBoundingClientRect(), ox, oy),
            strip: strip ? shiftRect(strip.getBoundingClientRect(), ox, oy) : null,
            tabs: [...el.querySelectorAll<HTMLElement>('.dock-tabs > .dock-tab')].map(tab => ({
                panel: (tab.dataset.panelId ?? '') as PanelId,
                rect: shiftRect(tab.getBoundingClientRect(), ox, oy)
            }))
        });
    }
    return groups.filter(g => g.id);
};

const measure = (): Snapshot => {
    const mainOrigin = getViewportScreenOrigin(window);
    const groups = collectGroupsIn(document, mainOrigin.left, mainOrigin.top);
    /*
     * Windows, back to front by the z they are actually stacked with rather
     * than by document order -- raising a window changes only its z-index, so
     * the two disagree the moment one is clicked.
     */
    const mainFloats: FloatBox[] = [...document.querySelectorAll<HTMLElement>('.dock-float')]
        .filter(el => !el.querySelector('.dock-group'))
        .map(el => {
            const strip = el.querySelector<HTMLElement>('.dock-float-tabs');
            return {
                id: el.dataset.windowId ?? '',
                rect: shiftRect(el.getBoundingClientRect(), mainOrigin.left, mainOrigin.top),
                z: Number(el.style.zIndex) || 0,
                detached: false,
                strip: strip ? shiftRect(strip.getBoundingClientRect(), mainOrigin.left, mainOrigin.top) : null,
                tabs: [...el.querySelectorAll<HTMLElement>('.dock-float-tabs > .dock-tab')].map(tab => ({
                    panel: (tab.dataset.panelId ?? '') as PanelId,
                    rect: shiftRect(tab.getBoundingClientRect(), mainOrigin.left, mainOrigin.top)
                }))
            };
        })
        .sort((a, b) => a.z - b.z);

    const popupGroups: GroupBox[] = [];
    const popupFloats: FloatBox[] = [];
    for (const popup of getTrackedPopupWindows()) {
        try {
            const po = getViewportScreenOrigin(popup);
            const floatEl = popup.document.querySelector<HTMLElement>('.dock-float');
            if (!floatEl) continue;
            const innerGroups = collectGroupsIn(floatEl, po.left, po.top);
            if (innerGroups.length > 0) {
                popupGroups.push(...innerGroups);
            } else {
                const strip = floatEl.querySelector<HTMLElement>('.dock-float-tabs');
                popupFloats.push({
                    id: floatEl.dataset.windowId ?? '',
                    rect: shiftRect(floatEl.getBoundingClientRect(), po.left, po.top),
                    z: 100000 + popupFloats.length,
                    detached: true,
                    strip: strip ? shiftRect(strip.getBoundingClientRect(), po.left, po.top) : null,
                    tabs: [...floatEl.querySelectorAll<HTMLElement>('.dock-float-tabs > .dock-tab')].map(tab => ({
                        panel: (tab.dataset.panelId ?? '') as PanelId,
                        rect: shiftRect(tab.getBoundingClientRect(), po.left, po.top)
                    }))
                });
            }
        } catch {
            // ignore closed popup
        }
    }

    const rootRect = document.querySelector('.dock-root')?.getBoundingClientRect() ?? null;
    return {
        root: rootRect ? shiftRect(rootRect, mainOrigin.left, mainOrigin.top) : null,
        groups,
        popupGroups,
        floats: [...mainFloats, ...popupFloats]
    };
};

const inside = (rect: DOMRect, x: number, y: number): boolean =>
    x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

/** How far outside a rect a point is; 0 within it. */
const away = (rect: DOMRect, x: number, y: number): number => {
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    return Math.max(dx, dy);
};

/**
 * Which edge of a panel the pointer is near, in pixels rather than fractions.
 *
 * A quarter of a panel is a different distance on a wide short one than on a
 * tall narrow one, and the same gesture at the same distance from the edge
 * meant different things depending on which panel it was over.
 */
const edgeZone = (rect: DOMRect, x: number, y: number): DropZone | null => {
    const left = Math.max(0, x - rect.left);
    const right = Math.max(0, rect.right - x);
    const top = Math.max(0, y - rect.top);
    const bottom = Math.max(0, rect.bottom - y);
    const band = Math.min(EDGE_PX, rect.width * 0.25, rect.height * 0.25);
    const nearest = Math.min(left, right, top, bottom);
    if (nearest > band) {
        return null;
    }
    if (nearest === left) {
        return 'left';
    }
    if (nearest === right) {
        return 'right';
    }
    return nearest === top ? 'top' : 'bottom';
};

/**
 * Where in a strip a tab dropped here belongs: the tab it goes in front of, or
 * null for the end.
 *
 * Tabs being carried are skipped, so the answer is in terms of the strip as it
 * will be once they have left it rather than as it looks now.
 */
const slotIn = (
    group: {tabs: {panel: PanelId; rect: DOMRect}[]}, x: number, carried: PanelId[]
): PanelId | null => {
    for (const tab of group.tabs) {
        if (carried.includes(tab.panel)) {
            continue;
        }
        if (x < tab.rect.left + (tab.rect.width / 2)) {
            return tab.panel;
        }
    }
    return null;
};

const onGroup = (
    group: GroupBox, x: number, y: number, carried: PanelId[]
): DropTarget => {
    // The strip is measured, not assumed: a guessed band was taller than the
    // strip itself, so the top of every panel answered "as a tab" when the
    // user was aiming at the edge, and it was wrong again for the shorter
    // strips on windows.
    if (group.strip && y <= group.strip.bottom && y >= group.strip.top) {
        return {
            kind: 'group',
            groupId: group.id,
            zone: 'center',
            before: slotIn(group, x, carried)
        };
    }
    const zone = edgeZone(group.rect, x, y);
    return {kind: 'group', groupId: group.id, zone: zone ?? 'center'};
};

/**
 * Which edge of the dock a window has been carried to, if any.
 *
 * The three Windows does: the top fills the screen, the sides take half.  The
 * corners are left out deliberately -- quarters are fiddly to aim at and this
 * dock already has a better way of getting four panels on screen, which is not
 * to make them windows at all.
 */
const snapEdge = (root: DOMRect | null, x: number, y: number): SnapEdge | null => {
    if (!root || x < root.left || x > root.right || y < root.top || y > root.bottom) {
        return null;
    }
    if (y - root.top <= SNAP_PX) {
        return 'fill';
    }
    if (x - root.left <= SNAP_PX) {
        return 'left';
    }
    if (root.right - x <= SNAP_PX) {
        return 'right';
    }
    return null;
};

/** Where a snap preview is drawn, in the dock's own coordinates. */
export const snapPreview = (
    root: DOMRect, edge: SnapEdge
): {left: number; top: number; width: number; height: number} => {
    if (edge === 'fill') {
        return {left: 0, top: 0, width: root.width, height: root.height};
    }
    const half = Math.round(root.width / 2);
    return {
        left: edge === 'left' ? 0 : root.width - half,
        top: 0,
        width: half,
        height: root.height
    };
};

const hitTest = (
    x: number, y: number, drag: DragSession, page: Snapshot
): DropTarget => {
    /*
     * A window being carried goes wherever it is put down.  It is the window's
     * *tabs* that dock and merge; the window itself is a window, and having it
     * snap into the layout because it passed over a panel would make it
     * impossible to simply move one out of the way.
     *
     * The one exception is the edges, and only the last few pixels of them:
     * that is the gesture everyone already knows from their desktop, and there
     * is nothing else for a window to mean out there.
     */
    if (drag.source.kind === 'window') {
        const edge = snapEdge(page.root, x, y);
        return edge
            ? {kind: 'snap', windowId: drag.source.windowId, edge}
            : {kind: 'free'};
    }
    const carried = drag.panels;

    // 独立子窗口优先：已分屏的子窗口按内部分组命中（支持各自左/右/上/下/中心与标签条插入）
    for (let i = page.popupGroups.length - 1; i >= 0; i--) {
        const group = page.popupGroups[i];
        if (inside(group.rect, x, y)) {
            return onGroup(group, x, y, carried);
        }
    }

    // Windows first, and the frontmost of them: they sit over the docked
    // panels, so a point inside one is over the window and not what is under
    // it.  The last in document order is the one drawn on top.
    for (let i = page.floats.length - 1; i >= 0; i--) {
        const float = page.floats[i];
        if (inside(float.rect, x, y)) {
            if (float.strip && y >= float.strip.top && y <= float.strip.bottom) {
                return {
                    kind: 'float',
                    windowId: float.id,
                    zone: 'center',
                    before: slotIn(float, x, carried)
                };
            }
            const zone = edgeZone(float.rect, x, y);
            return {kind: 'float', windowId: float.id, zone: zone ?? 'center'};
        }
    }

    for (const group of page.groups) {
        if (inside(group.rect, x, y)) {
            return onGroup(group, x, y, carried);
        }
    }

    /*
     * Not over anything, but still inside the dock: the nearest panel.
     *
     * The gaps between panels are a few pixels of the dock showing through,
     * and a drop there means "between these two" -- which the nearest panel
     * reads as a drop at its own edge.
     *
     * Outside the dock is what makes a window.  It used to be "not over a
     * panel", which included every gap and the margin above the dock, so a tab
     * became a 460x340 window whenever the pointer strayed -- and a panel that
     * has turned into a small window somewhere is one the user has to go and
     * find.  Carrying it off the dock, on the other hand, is something you can
     * only do on purpose, and there is somewhere to aim at: the bar along the
     * top, which is not part of the dock.
     */
    if (page.root && !inside(page.root, x, y)) {
        return {kind: 'free'};
    }
    let best: {group: GroupBox; distance: number} | null = null;
    for (const group of page.groups) {
        const distance = away(group.rect, x, y);
        if (!best || distance < best.distance) {
            best = {group, distance};
        }
    }
    if (best && best.distance <= ADRIFT) {
        return onGroup(best.group, x, y, carried);
    }
    return {kind: 'free'};
};

const same = (a: DropTarget | null, b: DropTarget | null): boolean => {
    if (a === b) {
        return true;
    }
    if (!a || !b || a.kind !== b.kind) {
        return false;
    }
    if (a.kind === 'group' && b.kind === 'group') {
        return a.groupId === b.groupId && a.zone === b.zone &&
            (a.before ?? null) === (b.before ?? null);
    }
    if (a.kind === 'float' && b.kind === 'float') {
        return a.windowId === b.windowId &&
            (a.zone ?? 'center') === (b.zone ?? 'center') &&
            (a.before === undefined) === (b.before === undefined) &&
            (a.before ?? null) === (b.before ?? null);
    }
    if (a.kind === 'snap' && b.kind === 'snap') {
        return a.windowId === b.windowId && a.edge === b.edge;
    }
    return true;
};

const DragLayer: React.FC = () => {
    const dock = useDock();
    const drag = dock.drag;
    const ghost = useRef<HTMLDivElement>(null);
    // The handlers are installed once per drag and read the current api from
    // here, so a layout change mid-drag does not tear them down and lose the
    // gesture.
    const api = useRef(dock);
    api.current = dock;

    useEffect(() => {
        if (!drag) {
            return;
        }
        const page = measure();
        const mainOrigin = getViewportScreenOrigin(window);
        // What was last published, so the comparison is against what the
        // pointer has actually been told rather than against a render.
        let published: DropTarget | null = null;
        let at = drag.at;
        let screenAt = {x: drag.at.x + mainOrigin.left, y: drag.at.y + mainOrigin.top};
        let frame = 0;
        let detachedTriggered = false;
        let finished = false;
        const tabGhost = drag.source.kind === 'tab' && isDragGhostSupported()
            ? rasterizeTabGhost(drag.title, drag.panels.length)
            : null;

        // 拖悬浮窗或标签页时提前预热一个隐藏的独立窗口，松手到桌面空白或拖出边界时零延迟。
        if (canTearOffPanels(drag.panels)) {
            prewarmTearOffWindow();
        }

        const isOverDetachedPopup = (sx: number, sy: number): boolean => {
            for (const g of page.popupGroups) {
                if (inside(g.rect, sx, sy)) return true;
            }
            for (const f of page.floats) {
                if (f.detached && inside(f.rect, sx, sy)) return true;
            }
            return false;
        };

        const put = (x: number, y: number, sx: number, sy: number): void => {
            const inMainViewport = x >= 0 && x <= window.innerWidth && y >= 0 && y <= window.innerHeight;
            const needNativeGhost = Boolean(tabGhost) && (!inMainViewport || isOverDetachedPopup(sx, sy));
            if (needNativeGhost && tabGhost) {
                showDragGhostImage(tabGhost);
                if (ghost.current) ghost.current.style.visibility = 'hidden';
            } else {
                hideDragGhost();
                if (ghost.current) {
                    ghost.current.style.visibility = '';
                    ghost.current.style.transform = `translate(${
                        Math.round(x - drag.offset.x)}px, ${
                        Math.round(y - drag.offset.y)}px)`;
                }
            }
        };
        put(at.x, at.y, screenAt.x, screenAt.y);

        /*
         * One pass a frame, and reads before writes.
         *
         * A 1000Hz mouse delivers several moves per frame, and the handler
         * used to write the ghost's transform and then measure the page --
         * which makes the browser lay the page out again, per sample.  Now the
         * samples are collected and the last one is acted on once a frame.
         */
        const flush = (): void => {
            frame = 0;
            if (drag.source.kind === 'window') {
                const rootLeft = page.root ? page.root.left - mainOrigin.left : 0;
                const rootTop = page.root ? page.root.top - mainOrigin.top : 0;
                api.current.moveFloating(drag.source.windowId, {
                    x: Math.round(at.x - drag.offset.x - rootLeft),
                    y: Math.round(at.y - drag.offset.y - rootTop)
                });
            }
            // 锁着时搬窗口只是搬：贴边会改摆法，落地也不会生效，就别画贴边预览骗人。
            const target = drag.source.kind === 'window' && api.current.locked
                ? ({kind: 'free'} as const)
                : hitTest(screenAt.x, screenAt.y, drag, page);
            if (!same(target, published)) {
                published = target;
                api.current.setDropTarget(target);
            }
            put(at.x, at.y, screenAt.x, screenAt.y);
        };

        const updateCoordsFromEvent = (e: PointerEvent): void => {
            const mo = getViewportScreenOrigin(window);
            if (Number.isFinite(e.screenX) && Number.isFinite(e.screenY) && (e.screenX !== 0 || e.screenY !== 0)) {
                screenAt = {x: e.screenX, y: e.screenY};
                at = {x: e.screenX - mo.left, y: e.screenY - mo.top};
            } else {
                at = {x: e.clientX, y: e.clientY};
                screenAt = {x: e.clientX + mo.left, y: e.clientY + mo.top};
            }
        };

        const finishDrop = (): void => {
            if (finished) return;
            finished = true;
            hideDragGhost();
            if (frame) {
                cancelAnimationFrame(frame);
                frame = 0;
            }
            flush();
            const target = hitTest(screenAt.x, screenAt.y, drag, page);
            const outsideMain = at.x < 0 || at.x > window.innerWidth || at.y < 0 || at.y > window.innerHeight;
            if (
                drag.source.kind === 'tab' &&
                target.kind === 'free' &&
                outsideMain &&
                canTearOffPanels(drag.panels)
            ) {
                const panel = drag.panels[0];
                const newWinId = `float-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
                api.current.endDrag(at, {cancel: true});
                void openDetachedWindowAt({
                    windowId: newWinId,
                    panels: [panel],
                    title: drag.title,
                    screenX: Math.round(screenAt.x - Math.min(drag.offset.x, 120)),
                    screenY: Math.round(screenAt.y - Math.min(drag.offset.y, 28)),
                    width: 480,
                    height: 360,
                    commitFloat: () => {
                        api.current.float(panel, {x: 48, y: 48, width: 480, height: 360}, newWinId);
                    }
                });
                return;
            }
            api.current.endDrag(at);
        };

        const move = (e: PointerEvent): void => {
            // The button was released somewhere this window never heard about
            // -- over a plugin, outside the browser -- and the drag would
            // otherwise still be armed, landing on the user's next click.
            //
            // 触屏不看 buttons：手指划动时 pointermove 的 buttons 是 1，但某些
            // 浏览器在合成事件里给 0，照这条判会把拖动当成「按钮已松开」直接取消。
            if (e.pointerType !== 'touch' && e.buttons === 0) {
                cancel();
                return;
            }
            updateCoordsFromEvent(e);
            // 桌面版（Windows）：按住悬浮窗标题栏拖动时，鼠标指针一旦越过主窗口边界，
            // 立即转为独立的 Windows 原生窗口，并由原生拖拽循环无缝接管，不中断拖动。
            if (
                e.pointerType !== 'touch' &&
                drag.source.kind === 'window' &&
                !detachedTriggered &&
                canTearOffPanels(drag.panels) &&
                (at.x < 0 || at.x > window.innerWidth || at.y < 0 || at.y > window.innerHeight)
            ) {
                detachedTriggered = true;
                const winId = drag.source.windowId;
                const winModel = api.current.layout.floating.find(w => w.id === winId);
                const el = document.querySelector<HTMLElement>(`.dock-float[data-window-id="${winId}"]`);
                const rect = el?.getBoundingClientRect();
                const width = rect?.width || winModel?.width || 480;
                const height = rect?.height || winModel?.height || 360;
                const isMini = Boolean(el?.classList.contains('is-mini'));
                if (frame) {
                    cancelAnimationFrame(frame);
                    frame = 0;
                }
                finished = true;
                hideDragGhost();
                api.current.endDrag(at, {cancel: true});
                void detachFloatingWindow({
                    windowId: winId,
                    panels: drag.panels,
                    title: drag.title,
                    width,
                    height,
                    grabX: Math.min(Math.max(drag.offset.x, 16), Math.max(width - 16, 16)),
                    grabY: Math.min(Math.max(drag.offset.y, 8), 32),
                    mini: isMini
                });
                return;
            }
            if (!frame) {
                frame = requestAnimationFrame(flush);
            }
        };
        const up = (e: PointerEvent): void => {
            updateCoordsFromEvent(e);
            finishDrop();
        };
        const cancel = (): void => {
            if (finished) return;
            finished = true;
            hideDragGhost();
            api.current.endDrag(at, {cancel: true});
        };
        const offGhostRelease = onDesktopDragGhostRelease(({physX, physY}) => {
            if (finished) return;
            const dpr = window.devicePixelRatio || 1;
            const mo = getViewportScreenOrigin(window);
            screenAt = {x: Math.round(physX / dpr), y: Math.round(physY / dpr)};
            at = {x: screenAt.x - mo.left, y: screenAt.y - mo.top};
            window.setTimeout(() => {
                if (!finished) finishDrop();
            }, 40);
        });
        const key = (e: KeyboardEvent): void => {
            // Escape drops the idea entirely; a window stays where it is.
            if (e.key === 'Escape') {
                // Claimed, so the maximised view's own Escape does not also
                // fire and close a panel on the way past.
                e.preventDefault();
                e.stopPropagation();
                cancel();
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
        window.addEventListener('keydown', key, true);
        // 有活跃独立子窗口时不因主窗口 blur 取消拖拽（从子窗口拖标签时主窗口本来就不是焦点窗口）
        const onBlur = (): void => {
            if (getTrackedPopupWindows().length === 0) cancel();
        };
        window.addEventListener('blur', onBlur);
        document.body.classList.add('dock-dragging');
        return () => {
            offGhostRelease();
            hideDragGhost();
            if (frame) {
                cancelAnimationFrame(frame);
            }
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
            window.removeEventListener('keydown', key, true);
            window.removeEventListener('blur', onBlur);
            document.body.classList.remove('dock-dragging');
        };
        // Only the identity of the drag matters: a new drag re-installs these,
        // a moved pointer does not.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [drag?.id]);

    /*
     * A window being carried needs no ghost: the window itself is following
     * the pointer, and a second copy of its title under the same pointer only
     * looks like the editor has lost count.
     *
     * What it does need is a picture of where it would land if it were let go
     * of here, because at the edges it will not land where it is being held.
     */
    if (drag?.source.kind === 'window') {
        const root = document.querySelector('.dock-root')?.getBoundingClientRect();
        if (dock.dropTarget?.kind !== 'snap' || !root) {
            return null;
        }
        return (
            <div
                className="dock-snap-preview"
                style={snapPreview(root, dock.dropTarget.edge)}
            />
        );
    }
    if (!drag) {
        return null;
    }
    return (
        <div
            className="dock-drag-ghost"
            ref={ghost}
            style={{
                transform: `translate(${Math.round(drag.at.x - drag.offset.x)}px, ${
                    Math.round(drag.at.y - drag.offset.y)}px)`
            }}
        >
            {drag.title}
            {drag.panels.length > 1 ? (
                <span className="dock-drag-count">{drag.panels.length}</span>
            ) : null}
        </div>
    );
};

/**
 * Start a drag from a press, once the pointer has actually moved.
 *
 * Without the threshold every click on a tab would begin a drag, and clicking
 * a tab is how a tab is selected.  `start` is handed where the pointer is now
 * and where it took hold of the thing being dragged, so what appears under it
 * appears in the right place on the first frame rather than at the corner of
 * the screen for one.
 *
 * 走 pointer 事件，所以鼠标、触屏、手写笔是同一条路。触屏上 mousemove 根本不发，
 * 浏览器只在手指抬起后补一次合成的 mousedown/mouseup —— 拖不动任何东西，这正是
 * 手机上面板拖不了、分隔条拉不动的原因。
 *
 * 触屏要同时过「按得够久」和「挪得够远」两道关，鼠标只看距离。
 *
 * 手指点一下本来就会带出几像素的位移，而且是在几十毫秒里完成的 —— 只看距离的话，
 * 「点一下切标签」几乎每次都变成「把标签拖出来变成悬浮窗」。所以触屏上要求先按住
 * 150 毫秒（点一下通常不到 100），再挪过 16 像素（一根手指的接触面就有这么宽）。
 */
export const beginDragOnMove = (
    e: React.PointerEvent,
    start: (pointer: {x: number; y: number}, offset: {x: number; y: number}) => void,
    /** Set when the press turns into a drag, so a click can tell it apart. */
    dragged?: {current: boolean}
): void => {
    /*
     * 触屏的 pointerdown 常常报 `button: -1`（意思是「没有按钮状态变化」），
     * 严格要求 0 会把每一次手指按下都挡在门外 —— 面板标签和悬浮窗标题栏因此
     * 完全拖不动。只排除中键和右键。
     */
    if (e.button > 0) {
        return;
    }
    const id = e.pointerId;
    const from = {x: e.clientX, y: e.clientY};
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const offset = {x: e.clientX - box.left, y: e.clientY - box.top};
    const touch = e.pointerType === 'touch';
    const slop = touch ? 16 : 4;
    const hold = touch ? 150 : 0;
    const began = performance.now();
    /*
     * 把这根手指钉在按下的那个元素上。
     *
     * 触屏本来就有隐式捕获，但捕获的是**事件的 target**，而按标题栏时 target 往往
     * 是里面的标签条。窗口里装的画布和积木工作区都在 window 上听 pointermove，
     * 于是同一次划动被它们当成框选或拖画布 —— 手指在标题栏上，动的却是窗口内容。
     *
     * setPointerCapture 之后，这一串事件只发给这个元素，别处收不到。抬手时浏览器
     * 自动释放，不用自己收尾。
     */
    const holder = e.currentTarget as HTMLElement;
    const ownerWin = holder.ownerDocument?.defaultView ?? window;
    try {
        holder.setPointerCapture(e.pointerId);
    } catch {
        // 有的输入源不给捕获（比如某些笔）；那就退回原来的行为。
    }
    const move = (ev: PointerEvent): void => {
        // 只认按下的那根手指：另一根手指在别处划动不该带着这个面板跑。
        if (ev.pointerId !== id) {
            return;
        }
        // 按住的时间不够就还不算拖 —— 点一下切标签往往几十毫秒就抬手了。
        if (performance.now() - began < hold) {
            return;
        }
        // Straight-line, not Manhattan: the old sum fired at two and a half
        // pixels per axis on a diagonal, so a tab could start moving before
        // the user meant to be dragging at all.
        if (Math.hypot(ev.clientX - from.x, ev.clientY - from.y) < slop) {
            return;
        }
        cleanup();
        if (dragged) {
            dragged.current = true;
        }
        const mainOrigin = getViewportScreenOrigin(window);
        const startAt = Number.isFinite(ev.screenX) && Number.isFinite(ev.screenY) && (ev.screenX !== 0 || ev.screenY !== 0)
            ? {x: ev.screenX - mainOrigin.left, y: ev.screenY - mainOrigin.top}
            : {x: ev.clientX, y: ev.clientY};
        start(startAt, offset);
    };
    const cleanup = (): void => {
        ownerWin.removeEventListener('pointermove', move);
        ownerWin.removeEventListener('pointerup', done);
        ownerWin.removeEventListener('pointercancel', done);
    };
    /**
     * 捕获一直留到这根手指抬起来。
     *
     * 一度在起拖那一刻就释放，想着「交给 DragLayer」—— 但释放和 DragLayer 装上
     * 监听之间隔着一次 React 渲染，那一空档里的 pointermove 会照常派发给窗口里的
     * 内容，被它当成框选或拖画布。捕获期间事件只发给 holder，而 DragLayer 的监听
     * 挂在 window 上、照样能从冒泡里收到，所以留着它没有坏处。
     */
    const drop = (ev: PointerEvent): void => {
        if (ev.pointerId !== id) {
            return;
        }
        try {
            if (holder.hasPointerCapture?.(id)) {
                holder.releasePointerCapture(id);
            }
        } catch {
            // 捕获早就没了，无所谓。
        }
        ownerWin.removeEventListener('pointerup', drop);
        ownerWin.removeEventListener('pointercancel', drop);
    };
    ownerWin.addEventListener('pointerup', drop);
    ownerWin.addEventListener('pointercancel', drop);
    /** 抬手的必须是按下的那根手指，别人抬手不算数。 */
    const done = (ev: PointerEvent): void => {
        if (ev.pointerId === id) {
            cleanup();
        }
    };
    ownerWin.addEventListener('pointermove', move);
    ownerWin.addEventListener('pointerup', done);
    ownerWin.addEventListener('pointercancel', done);
};

export default DragLayer;
