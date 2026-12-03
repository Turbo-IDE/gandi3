/**
 * 独立子窗口（Tear-off Window）与主窗口之间的跨文档兼容桥：
 *
 * 1. **跨文档事件镜像 + 源窗口坐标对齐**：
 *    记录手势按下时所在的源窗口 `dragOriginWin`，将独立子窗口的 `pointermove` / `pointerup` /
 *    `pointercancel` / `mousemove` / `mouseup` 按源窗口坐标系镜像到主窗口，让造型编辑器、
 *    声音编辑器和 Blockly 积木跨 OS 窗口拖动连续无跳变。
 *
 * 2. **跨窗口元素命中（`elementsAtScreenPoint`）**：
 *    按全局屏幕坐标 `(screenX, screenY)` 跨所有独立子窗口与主窗口命中顶层 DOM 元素栈，
 *    供 Blockly 跨窗口拖积木和造型编辑器 `paint2` 跨窗口拖图形组件共用。
 *
 * 3. **Blockly 跨窗口运行时适配**：
 *    - 动态迁移 `.blocklyWidgetDiv` / `.blocklyDropDownDiv` / `.blocklyTooltipDiv` 到当前操作窗口；
 *    - 包装 `BlockDragger.prototype.workspaceUnderPointer_`、`utils.getMouseVectorPosition` 与
 *      `Gesture.prototype.updateFromEvent_`，使积木可以从主窗口积木栏直接拖进独立窗口工作区
 *      （以及反方向拖回删除或跨工作区互拖）。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import {clientBridge} from '@/client/mode';
import {
    type DragGhostImage,
    hideDragGhost,
    isDragGhostSupported,
    onDesktopDragGhostRelease,
    rasterizeBlockSvg,
    showDragGhostImage
} from './dragGhost';

const BLOCKLY_OVERLAY_SELECTOR = '.blocklyWidgetDiv, .blocklyDropDownDiv, .blocklyTooltipDiv';
const MIRROR_FLAG = '__gandiTearOffMirrored';

let mainAdoptInstalled = false;
let blocklyPatched = false;
const trackedPopupDocs = new Set<Document>();
const trackedPopupWins = new Set<Window>();
/** 记录每个窗口真实客户区左上角相对 window.screenX/screenY 的系统边框偏移（如 Windows 最大化时的 8px）。 */
const winFrameInset = new WeakMap<Window, {ox: number; oy: number}>();
let lastActiveDocument: Document | null = null;
/** 当前鼠标按下拖拽开始的源窗口，用于跨窗口坐标对齐。 */
let dragOriginWin: Window | null = null;
let dragOriginGen = 0;

const setDragOrigin = (win: Window): void => {
    dragOriginWin = win;
    dragOriginGen += 1;
};

/**
 * 延迟到当前事件循环末尾再清空 dragOriginWin：
 * 浏览器总是先派发 pointerup 再派发 mouseup（Blockly 监听的是 mouseup）。
 * 若在 pointerup 捕获阶段就立即清空，紧随其后的 mouseup 会失去源窗口坐标对齐，
 * 导致松手瞬间积木按错误坐标系跳变。
 */
const scheduleClearDragOrigin = (win: Window): void => {
    const gen = dragOriginGen;
    window.setTimeout(() => {
        if (dragOriginGen === gen && dragOriginWin === win) {
            dragOriginWin = null;
        }
    }, 0);
};

const recordViewportInset = (
    win: Window,
    e: {screenX: number; screenY: number; clientX: number; clientY: number}
): void => {
    if ((e as unknown as Record<string, unknown>)[MIRROR_FLAG]) return;
    if (!Number.isFinite(e.screenX) || !Number.isFinite(e.screenY)) return;
    if (!Number.isFinite(e.clientX) || !Number.isFinite(e.clientY)) return;
    winFrameInset.set(win, {
        ox: (e.screenX - e.clientX) - win.screenX,
        oy: (e.screenY - e.clientY) - win.screenY
    });
};

export const getViewportScreenOrigin = (win: Window): {left: number; top: number} => {
    const inset = winFrameInset.get(win);
    return {
        left: win.screenX + (inset?.ox ?? 0),
        top: win.screenY + (inset?.oy ?? 0)
    };
};

/** 返回所有存活的独立子窗口列表（按打开顺序）。 */
export const getTrackedPopupWindows = (): Window[] =>
    [...trackedPopupWins].filter(w => !w.closed);

/** 返回最近一次发生用户点击的文档（主窗口或某个独立子窗口），供 Portal 弹层落到当前窗口。 */
export const getActivePortalDocument = (): Document => {
    if (lastActiveDocument && lastActiveDocument.defaultView && !lastActiveDocument.defaultView.closed) {
        return lastActiveDocument;
    }
    return document;
};

export const hasActiveTearOffWindows = (): boolean => {
    for (const w of trackedPopupWins) {
        if (!w.closed) return true;
    }
    return false;
};

/**
 * 按屏幕 CSS 坐标跨所有独立子窗口与主窗口命中目标窗口及顶层元素栈。
 * 独立子窗口通常浮在主窗口之上或位于副屏，因此优先检测独立子窗口。
 */
export const elementsAtScreenPoint = (
    screenX: number,
    screenY: number
): {win: Window; doc: Document; x: number; y: number; elements: Element[]} | null => {
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return null;

    // 优先查独立子窗口（后打开/最近活跃的在前）
    const popups = [...trackedPopupWins].reverse();
    for (const win of popups) {
        if (win.closed) continue;
        try {
            const {left, top} = getViewportScreenOrigin(win);
            const width = win.innerWidth;
            const height = win.innerHeight;
            if (width <= 0 || height <= 0) continue;
            if (screenX >= left && screenX <= left + width && screenY >= top && screenY <= top + height) {
                const x = screenX - left;
                const y = screenY - top;
                const doc = win.document;
                const elements = doc.elementsFromPoint ? doc.elementsFromPoint(x, y) : [];
                return {win, doc, x, y, elements};
            }
        } catch {
            // ignore closed window
        }
    }

    // 回退主窗口
    const {left: mLeft, top: mTop} = getViewportScreenOrigin(window);
    const mWidth = window.innerWidth;
    const mHeight = window.innerHeight;
    if (screenX >= mLeft && screenX <= mLeft + mWidth && screenY >= mTop && screenY <= mTop + mHeight) {
        const x = screenX - mLeft;
        const y = screenY - mTop;
        const elements = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [];
        return {win: window, doc: document, x, y, elements};
    }
    return null;
};

const findBlocklyOverlays = (): HTMLElement[] => {
    const found: HTMLElement[] = [];
    const seen = new Set<HTMLElement>();
    const scan = (doc: Document): void => {
        try {
            for (const el of doc.querySelectorAll<HTMLElement>(BLOCKLY_OVERLAY_SELECTOR)) {
                if (!seen.has(el)) {
                    seen.add(el);
                    found.push(el);
                }
            }
        } catch {
            // ignore closed docs
        }
    };
    scan(document);
    for (const doc of trackedPopupDocs) {
        scan(doc);
    }
    return found;
};

/** 将 Blockly 全局浮层迁入目标文档的 `body`（已在目标文档中则跳过）。 */
export const adoptBlocklyOverlays = (targetDoc: Document): void => {
    if (!targetDoc.body) return;
    for (const el of findBlocklyOverlays()) {
        if (el.ownerDocument !== targetDoc) {
            try {
                targetDoc.body.appendChild(el);
            } catch {
                // ignore
            }
        }
    }
};

/** 确保所有 Blockly 全局浮层归还主文档（子窗口隐藏/销毁前必须调用，防止浮层随旧文档丢失）。 */
export const reclaimBlocklyOverlaysToMain = (): void => {
    adoptBlocklyOverlays(document);
};

/**
 * 在运行中的 Blockly 上安装跨 Windows 窗口拖拽适配（幂等，仅在有活跃独立子窗口时介入）。
 */
export const installBlocklyCrossWindowDrag = (): void => {
    if (blocklyPatched || typeof window === 'undefined') return;
    const Blockly = (window as any).Blockly;
    if (!Blockly?.BlockDragger?.prototype || !Blockly?.utils || !Blockly?.Gesture?.prototype) {
        return;
    }
    blocklyPatched = true;
    ensureMainAdoptListener();

    // 0. 跨文档 Blockly.inject：独立子窗口的 container 不在主 document 中，原版会抛
    //    'Error: container is not in current document.' 导致积木栏（及首次在子窗口注入的工作区）空白。
    //    先在主文档的离屏同尺寸宿主中完成注入，再把 .injectionDiv 迁入目标文档并触发 svgResize。
    const origInject = Blockly.inject;
    if (typeof origInject === 'function') {
        const wrappedInject = function (this: any, container: any, opt_options?: any, config?: any) {
            if (
                container &&
                typeof container === 'object' &&
                container.ownerDocument &&
                container.ownerDocument !== document
            ) {
                const rect = typeof container.getBoundingClientRect === 'function'
                    ? container.getBoundingClientRect()
                    : {width: 320, height: 600};
                const tempHost = document.createElement('div');
                tempHost.style.position = 'fixed';
                tempHost.style.left = '-99999px';
                tempHost.style.top = '-99999px';
                tempHost.style.width = `${Math.max(1, Math.round(rect.width || 320))}px`;
                tempHost.style.height = `${Math.max(1, Math.round(rect.height || 600))}px`;
                tempHost.style.visibility = 'hidden';
                tempHost.style.pointerEvents = 'none';
                document.body.appendChild(tempHost);
                try {
                    const ws = origInject.call(this, tempHost, opt_options, config);
                    while (tempHost.firstChild) {
                        container.appendChild(tempHost.firstChild);
                    }
                    Blockly.svgResize?.(ws);
                    ws.getToolbox?.()?.position?.();
                    const targetWin: Window | null = container.ownerDocument.defaultView;
                    targetWin?.requestAnimationFrame?.(() => {
                        if (!ws.disposed) {
                            Blockly.svgResize?.(ws);
                            ws.getToolbox?.()?.position?.();
                        }
                    });
                    return ws;
                } finally {
                    tempHost.remove();
                }
            }
            return origInject.call(this, container, opt_options, config);
        };
        // 保留挂在 Blockly.inject 函数对象上的静态属性/方法（如 bindDocumentEvents_、documentEventsBound_ 等）
        Object.assign(wrappedInject, origInject);
        Object.setPrototypeOf(wrappedInject, origInject);
        Blockly.inject = wrappedInject;
    }

    // 1. 跨窗口命中目标工作区（支持从主窗口积木栏拖进独立窗口工作区，以及反向拖回）
    const origUnderPointer = Blockly.BlockDragger.prototype.workspaceUnderPointer_;
    if (typeof origUnderPointer === 'function') {
        Blockly.BlockDragger.prototype.workspaceUnderPointer_ = function (e: MouseEvent) {
            if (hasActiveTearOffWindows() && e && Number.isFinite(e.screenX) && Number.isFinite(e.screenY)) {
                const hit = elementsAtScreenPoint(e.screenX, e.screenY);
                if (hit && hit.elements.length > 0) {
                    const all: any[] = Blockly.Workspace?.getAll?.() ?? [];
                    const candidates: Array<{workspace: any; div: Element}> = [];
                    for (const ws of all) {
                        if (!ws || ws.isFlyout || ws.disposed || ws.options?.readOnly) continue;
                        const div = ws.getInjectionDiv?.();
                        if (div && div.ownerDocument === hit.doc) {
                            candidates.push({workspace: ws, div});
                        }
                    }
                    for (const el of hit.elements) {
                        for (const c of candidates) {
                            if (c.div === el || c.div.contains(el)) {
                                return c.workspace;
                            }
                        }
                    }
                    return null;
                }
            }
            return origUnderPointer.call(this, e);
        };
    }

    // 2. 跨窗口坐标转换：始终把事件换算到目标 workspace 所在窗口的真实 viewport 坐标系
    const origGetMouseVec = Blockly.utils.getMouseVectorPosition;
    if (typeof origGetMouseVec === 'function') {
        Blockly.utils.getMouseVectorPosition = function (e: any, workspace: any) {
            if (hasActiveTearOffWindows() && e && Number.isFinite(e.screenX) && Number.isFinite(e.screenY)) {
                const targetWin: Window | null = workspace?.getParentSvg?.()?.ownerDocument?.defaultView ?? null;
                if (targetWin && !targetWin.closed) {
                    // 若事件本来就是 targetWin 上的真实事件，直接沿用原 clientX/clientY 避免任何边框误差
                    if (!e[MIRROR_FLAG] && e.view === targetWin && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
                        return origGetMouseVec.call(this, e, workspace);
                    }
                    const {left, top} = getViewportScreenOrigin(targetWin);
                    const localEvent = {
                        clientX: e.screenX - left,
                        clientY: e.screenY - top,
                        screenX: e.screenX,
                        screenY: e.screenY
                    };
                    return origGetMouseVec.call(this, localEvent, workspace);
                }
            }
            return origGetMouseVec.call(this, e, workspace);
        };
    }

    // 2b. Blockly 浮层（右键菜单、下拉菜单、Tooltip）按当前活跃窗口尺寸计算视口边界，
    //     确保在独立子窗口右/下边缘右键时菜单自动反向展开，不会顶出窗口外。
    const origViewportBBox = Blockly.utils.getViewportBBox;
    if (typeof origViewportBBox === 'function') {
        Blockly.utils.getViewportBBox = function () {
            const activeDoc = getActivePortalDocument();
            const activeWin = activeDoc.defaultView;
            if (activeWin && activeWin !== window && !activeWin.closed) {
                return {
                    top: 0,
                    bottom: activeWin.innerHeight,
                    left: 0,
                    right: activeWin.innerWidth
                };
            }
            return origViewportBBox.call(this);
        };
    }

    // 3. 当拖拽起源于独立子窗口、光标移回主窗口时，保持 Gesture 位移 delta 仍在源窗口坐标系内连续
    const origUpdateFromEvent = Blockly.Gesture.prototype.updateFromEvent_;
    if (typeof origUpdateFromEvent === 'function') {
        Blockly.Gesture.prototype.updateFromEvent_ = function (e: any) {
            if (
                dragOriginWin &&
                !dragOriginWin.closed &&
                e &&
                !e[MIRROR_FLAG] &&
                Number.isFinite(e.screenX) &&
                Number.isFinite(e.screenY) &&
                e.view &&
                e.view !== dragOriginWin
            ) {
                const {left, top} = getViewportScreenOrigin(dragOriginWin);
                const aligned = {
                    clientX: e.screenX - left,
                    clientY: e.screenY - top,
                    screenX: e.screenX,
                    screenY: e.screenY,
                    type: e.type,
                    button: e.button,
                    buttons: e.buttons,
                    ctrlKey: e.ctrlKey,
                    shiftKey: e.shiftKey,
                    altKey: e.altKey,
                    metaKey: e.metaKey
                };
                return origUpdateFromEvent.call(this, aligned);
            }
            return origUpdateFromEvent.call(this, e);
        };
    }

    // 4. 跨窗口 / 拖出窗口到桌面空白区域时，使用 Windows 原生透明分层幽灵窗口在鼠标下显示真实积木
    let activeDragger: any = null;
    let activeGhost: DragGhostImage | null = null;
    let activeGhostPromise: Promise<DragGhostImage | null> | null = null;
    let ghostWanted = false;
    let lastDragCoords: {clientX: number; clientY: number; screenX: number; screenY: number} | null = null;
    let lastGhostReleaseCoords: {screenX: number; screenY: number} | null = null;

    onDesktopDragGhostRelease(({physX, physY}) => {
        const draggerAtRelease = activeDragger;
        if (!draggerAtRelease) return;
        const dpr = window.devicePixelRatio || 1;
        const relScreenX = Math.round(physX / dpr);
        const relScreenY = Math.round(physY / dpr);
        lastGhostReleaseCoords = {screenX: relScreenX, screenY: relScreenY};
        // 给浏览器原生的 mouseup 留一个短窗口先完成正常落位；仅在窗口外确实丢失 mouseup 时补发，
        // 且带上 Windows 真实松手屏幕坐标，保证跨编辑器投递准确命中目标编辑器。
        window.setTimeout(() => {
            if (activeDragger !== draggerAtRelease) return;
            const coords = lastDragCoords ?? {clientX: 0, clientY: 0, screenX: relScreenX, screenY: relScreenY};
            const synth = new MouseEvent('mouseup', {
                bubbles: true,
                cancelable: true,
                button: 0,
                buttons: 0,
                clientX: coords.clientX,
                clientY: coords.clientY,
                screenX: relScreenX,
                screenY: relScreenY
            });
            (synth as unknown as Record<string, unknown>)[MIRROR_FLAG] = true;
            document.dispatchEvent(synth);
        }, 60);
    });

    const origStartDrag = Blockly.BlockDragger.prototype.startBlockDrag;
    if (typeof origStartDrag === 'function') {
        Blockly.BlockDragger.prototype.startBlockDrag = function (e: any, currentDragDeltaXY: any) {
            const ret = origStartDrag.call(this, e, currentDragDeltaXY);
            if (isDragGhostSupported() && this.draggingBlock_ && this.workspace_) {
                const dragger = this;
                activeDragger = dragger;
                activeGhost = null;
                ghostWanted = false;
                lastGhostReleaseCoords = null;
                const wsWin: Window = this.workspace_?.getParentSvg?.()?.ownerDocument?.defaultView ?? window;
                const {left: wsLeft, top: wsTop} = getViewportScreenOrigin(wsWin);
                const localX = !e?.[MIRROR_FLAG] && e?.view === wsWin && Number.isFinite(e?.clientX)
                    ? e.clientX
                    : (Number.isFinite(e?.screenX) ? e.screenX - wsLeft : (e?.clientX ?? 0));
                const localY = !e?.[MIRROR_FLAG] && e?.view === wsWin && Number.isFinite(e?.clientY)
                    ? e.clientY
                    : (Number.isFinite(e?.screenY) ? e.screenY - wsTop : (e?.clientY ?? 0));
                activeGhostPromise = rasterizeBlockSvg(this.draggingBlock_, this.workspace_, localX, localY).then(img => {
                    if (activeDragger === dragger) {
                        activeGhost = img;
                        if (img && ghostWanted) {
                            showDragGhostImage(img);
                        }
                    }
                    return img;
                });
            }
            return ret;
        };
    }

    const origDragBlock = Blockly.BlockDragger.prototype.dragBlock;
    if (typeof origDragBlock === 'function') {
        Blockly.BlockDragger.prototype.dragBlock = function (e: any, currentDragDeltaXY: any) {
            const ret = origDragBlock.call(this, e, currentDragDeltaXY);
            // 修复主窗口拖积木到独立子窗口后无法正常放置 & 拖到独立积木栏无法删除：
            // 原版 dragBlock 仅扫描主 document 的 .injectionDiv，导致光标在独立子窗口内始终被判为
            // isOutside=true，松手时 fireEndDragEvent_(true) 会直接丢弃放入子窗口的积木。
            if (hasActiveTearOffWindows() && e && Number.isFinite(e.screenX) && Number.isFinite(e.screenY)) {
                const under = this.workspaceUnderPointer_?.(e);
                if (under) {
                    if (this.wasOutside_) {
                        this.wasOutside_ = false;
                        this.fireDragOutsideEvent_?.(false);
                        this.draggingBlock_?.setMouseThroughStyle?.(false);
                    }
                    if (under.options?.paletteMode && this.workspace_ && !this.workspace_.options?.paletteMode) {
                        this.deleteArea_ = Blockly.DELETE_AREA_TOOLBOX;
                        this.wouldDeleteBlock_ = true;
                        this.draggingBlock_?.setDeleteStyle?.(true);
                    }
                } else if (this.workspace_ && !this.workspace_.options?.paletteMode) {
                    const sx = lastGhostReleaseCoords?.screenX ?? (Number.isFinite(e?.screenX) ? e.screenX : lastDragCoords?.screenX);
                    const sy = lastGhostReleaseCoords?.screenY ?? (Number.isFinite(e?.screenY) ? e.screenY : lastDragCoords?.screenY);
                    if (typeof sx === 'number' && typeof sy === 'number') {
                        const hitPalette = elementsAtScreenPoint(sx, sy);
                        if (
                            hitPalette &&
                            hitPalette.doc !== document &&
                            hitPalette.elements.some(
                                el => typeof (el as Element).closest === 'function' &&
                                    Boolean((el as Element).closest('.toolbox-area, .blocklyToolboxDiv'))
                            )
                        ) {
                            this.deleteArea_ = Blockly.DELETE_AREA_TOOLBOX;
                            this.wouldDeleteBlock_ = true;
                            this.wasOutside_ = false;
                            this.draggingBlock_?.setDeleteStyle?.(true);
                        }
                    }
                }
            }
            if (isDragGhostSupported() && activeDragger === this && e && Number.isFinite(e.screenX) && Number.isFinite(e.screenY)) {
                const aligned = alignedClientCoords(e);
                lastDragCoords = {
                    clientX: aligned.clientX,
                    clientY: aligned.clientY,
                    screenX: e.screenX,
                    screenY: e.screenY
                };
                const hit = elementsAtScreenPoint(e.screenX, e.screenY);
                const ownerDoc: Document = this.workspace_?.getParentSvg?.()?.ownerDocument ?? document;
                const shouldShow = !hit || hit.doc !== ownerDoc;
                if (shouldShow) {
                    ghostWanted = true;
                    if (activeGhost) {
                        showDragGhostImage(activeGhost);
                    } else {
                        const dragger = this;
                        if (!activeGhostPromise && this.draggingBlock_ && this.workspace_) {
                            const wsWin: Window = this.workspace_?.getParentSvg?.()?.ownerDocument?.defaultView ?? window;
                            const {left: wsLeft, top: wsTop} = getViewportScreenOrigin(wsWin);
                            activeGhostPromise = rasterizeBlockSvg(
                                this.draggingBlock_,
                                this.workspace_,
                                e.screenX - wsLeft,
                                e.screenY - wsTop
                            );
                        }
                        if (activeGhostPromise) {
                            void activeGhostPromise.then(img => {
                                if (activeDragger === dragger) {
                                    activeGhost = img;
                                    if (img && ghostWanted) {
                                        showDragGhostImage(img);
                                    }
                                }
                            });
                        }
                    }
                } else {
                    ghostWanted = false;
                    hideDragGhost();
                }
            }
            return ret;
        };
    }

    const pendingCrossDrops = new Map<string, {blockId: string; workspace: any}>();
    let crossDropSeq = 0;

    const origEndDrag = Blockly.BlockDragger.prototype.endBlockDrag;
    if (typeof origEndDrag === 'function') {
        Blockly.BlockDragger.prototype.endBlockDrag = function (
            e: any,
            currentDragDeltaXY: any,
            checkDraggingBlockAndDraggedConnection: any
        ) {
            const host = clientBridge()?.tearOffWindow;
            const dropX = lastGhostReleaseCoords?.screenX ?? (Number.isFinite(e?.screenX) ? e.screenX : lastDragCoords?.screenX);
            const dropY = lastGhostReleaseCoords?.screenY ?? (Number.isFinite(e?.screenY) ? e.screenY : lastDragCoords?.screenY);
            if (
                host?.sendCrossEditorDrop &&
                this.draggingBlock_ &&
                typeof dropX === 'number' &&
                typeof dropY === 'number' &&
                !elementsAtScreenPoint(dropX, dropY)
            ) {
                try {
                    const dom = Blockly.Xml?.blockToDom?.(this.draggingBlock_, false);
                    const xmlText = dom ? Blockly.Xml?.domToText?.(dom) : '';
                    if (xmlText) {
                        const dropId = `ce-${Date.now().toString(36)}-${++crossDropSeq}`;
                        if (!this.cameFromFlyout_ && this.draggingBlock_.id && this.workspace_) {
                            pendingCrossDrops.set(dropId, {
                                blockId: this.draggingBlock_.id,
                                workspace: this.workspace_
                            });
                            window.setTimeout(() => {
                                pendingCrossDrops.delete(dropId);
                            }, 1500);
                        }
                        void host.sendCrossEditorDrop({
                            dropId,
                            kind: 'blocks',
                            payload: xmlText,
                            screenX: dropX,
                            screenY: dropY
                        }).catch(() => {});
                    }
                } catch {
                    // ignore serialization errors
                }
            }
            if (activeDragger === this) {
                activeDragger = null;
                activeGhost = null;
                activeGhostPromise = null;
                ghostWanted = false;
                lastDragCoords = null;
                lastGhostReleaseCoords = null;
                hideDragGhost();
            }
            return origEndDrag.call(this, e, currentDragDeltaXY, checkDraggingBlockAndDraggedConnection);
        };
    }

    // 5. 接收来自其他独立编辑器窗口跨窗口拖入的积木（落到工作区则复制落位，落到积木栏则通知源端删除）
    const crossHost = clientBridge()?.tearOffWindow;
    crossHost?.onCrossEditorDropAck?.(({dropId, action}) => {
        if (action !== 'delete' || !dropId) return;
        const entry = pendingCrossDrops.get(dropId);
        if (!entry) return;
        pendingCrossDrops.delete(dropId);
        const ws = entry.workspace;
        if (!ws || ws.disposed) return;
        const blk = ws.getBlockById?.(entry.blockId);
        if (!blk || blk.disposed) return;
        try {
            Blockly.Events.setGroup(true);
            try {
                ws.getAudioManager?.()?.play?.('delete');
                blk.dispose(false, true);
            } finally {
                Blockly.Events.setGroup(false);
            }
        } catch {
            // ignore
        }
    });

    crossHost?.onCrossEditorDrop?.(({sourceLabel, dropId, kind, payload, screenX, screenY}) => {
        if (kind !== 'blocks' || !payload) return;
        const hit = elementsAtScreenPoint(screenX, screenY);
        if (!hit || hit.elements.length === 0) return;

        const all: any[] = Blockly.Workspace?.getAll?.() ?? [];
        const candidates: Array<{workspace: any; div: Element}> = [];
        for (const ws of all) {
            if (!ws || ws.isFlyout || ws.disposed || ws.options?.readOnly) continue;
            const div = ws.getInjectionDiv?.();
            if (div && div.ownerDocument === hit.doc) {
                candidates.push({workspace: ws, div});
            }
        }
        let targetWs: any = null;
        for (const el of hit.elements) {
            for (const c of candidates) {
                if (c.div === el || c.div.contains(el)) {
                    targetWs = c.workspace;
                    break;
                }
            }
            if (targetWs) break;
        }
        if (!targetWs) return;

        // 拖到了另一个编辑器的积木栏：通知源编辑器删除原积木
        if (targetWs.options?.paletteMode) {
            if (sourceLabel && dropId && crossHost.ackCrossEditorDrop) {
                void crossHost.ackCrossEditorDrop({
                    targetLabel: sourceLabel,
                    dropId,
                    action: 'delete'
                }).catch(() => {});
            }
            return;
        }

        try {
            const wrapper = Blockly.Xml.textToDom(`<xml xmlns="http://www.w3.org/1999/xhtml">${payload}</xml>`);
            const blockEl = wrapper?.firstElementChild;
            if (!blockEl) return;
            // 移除原 id，确保在目标编辑器中生成全新不冲突的积木 ID
            blockEl.removeAttribute('id');
            for (const node of blockEl.querySelectorAll('block, shadow')) {
                node.removeAttribute('id');
            }
            const pos = Blockly.utils.getMouseVectorPosition(
                {clientX: hit.x, clientY: hit.y, screenX, screenY},
                targetWs
            );
            Blockly.Events.setGroup(true);
            try {
                const newBlock = Blockly.Xml.domToBlock(blockEl, targetWs);
                if (newBlock) {
                    const cur = newBlock.getRelativeToSurfaceXY();
                    newBlock.moveBy(pos.x - cur.x, pos.y - cur.y);
                    newBlock.initSvg?.();
                    newBlock.render?.();
                    newBlock.select?.();
                }
            } finally {
                Blockly.Events.setGroup(false);
            }
            hit.win.focus?.();
        } catch (err) {
            console.warn('[cross-editor-drop] 接收跨编辑器积木失败', err);
        }
    });
};

const ensureMainAdoptListener = (): void => {
    if (mainAdoptInstalled || typeof window === 'undefined') return;
    mainAdoptInstalled = true;
    const onMainDown = (e: MouseEvent): void => {
        recordViewportInset(window, e);
        lastActiveDocument = document;
        setDragOrigin(window);
        installBlocklyCrossWindowDrag();
        adoptBlocklyOverlays(document);
    };
    const onMainMove = (e: MouseEvent): void => {
        recordViewportInset(window, e);
    };
    const onMainMouseUp = (): void => {
        scheduleClearDragOrigin(window);
    };
    window.addEventListener('pointerdown', onMainDown, true);
    window.addEventListener('mousedown', onMainDown, true);
    window.addEventListener('contextmenu', onMainDown, true);
    window.addEventListener('mousemove', onMainMove, true);
    window.addEventListener('mouseup', onMainMouseUp, false);
    window.addEventListener('pointercancel', onMainMouseUp, false);
};

const isEditableElement = (el: EventTarget | null): boolean => {
    if (!el || typeof el !== 'object' || !('tagName' in el)) return false;
    const tag = String((el as Element).tagName).toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return (el as HTMLElement).isContentEditable === true;
};

const alignedClientCoords = (e: {
    clientX: number;
    clientY: number;
    screenX: number;
    screenY: number;
    view?: Window | null;
}): {
    clientX: number;
    clientY: number;
} => {
    if (dragOriginWin && !dragOriginWin.closed) {
        if (e.view === dragOriginWin && Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
            return {clientX: e.clientX, clientY: e.clientY};
        }
        if (Number.isFinite(e.screenX) && Number.isFinite(e.screenY)) {
            const {left, top} = getViewportScreenOrigin(dragOriginWin);
            return {
                clientX: e.screenX - left,
                clientY: e.screenY - top
            };
        }
    }
    return {clientX: e.clientX, clientY: e.clientY};
};

const dispatchMirroredPointer = (e: PointerEvent): void => {
    if ((e as unknown as Record<string, unknown>)[MIRROR_FLAG]) return;
    const {clientX, clientY} = alignedClientCoords(e);
    const init: PointerEventInit = {
        bubbles: true,
        cancelable: e.cancelable,
        clientX,
        clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        button: e.button,
        buttons: e.buttons,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
        pointerId: e.pointerId,
        width: e.width,
        height: e.height,
        pressure: e.pressure,
        pointerType: e.pointerType,
        isPrimary: e.isPrimary
    };
    const cloned = new PointerEvent(e.type, init);
    (cloned as unknown as Record<string, unknown>)[MIRROR_FLAG] = true;
    document.dispatchEvent(cloned);
};

const dispatchMirroredMouse = (e: MouseEvent): void => {
    if ((e as unknown as Record<string, unknown>)[MIRROR_FLAG]) return;
    const {clientX, clientY} = alignedClientCoords(e);
    const init: MouseEventInit = {
        bubbles: true,
        cancelable: e.cancelable,
        clientX,
        clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        button: e.button,
        buttons: e.buttons,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey
    };
    const cloned = new MouseEvent(e.type, init);
    (cloned as unknown as Record<string, unknown>)[MIRROR_FLAG] = true;
    document.dispatchEvent(cloned);
};

const dispatchMirroredKeyboard = (e: KeyboardEvent): void => {
    if ((e as unknown as Record<string, unknown>)[MIRROR_FLAG]) return;
    if (isEditableElement(e.target) && e.key !== 'Escape' && !e.ctrlKey && !e.metaKey) {
        return;
    }
    const cloned = new KeyboardEvent(e.type, {
        bubbles: true,
        cancelable: e.cancelable,
        key: e.key,
        code: e.code,
        location: e.location,
        repeat: e.repeat,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        metaKey: e.metaKey
    });
    (cloned as unknown as Record<string, unknown>)[MIRROR_FLAG] = true;
    window.dispatchEvent(cloned);
};

/**
 * 为独立子窗口安装跨文档事件镜像、源窗口坐标对齐与 Blockly 跨窗口拖拽/浮层迁移监听。
 * 返回清理函数，在子窗口回收或销毁时调用。
 */
export const attachPopupCompatBridge = (
    popup: Window,
    opts: {mirrorKeyboard: boolean}
): (() => void) => {
    ensureMainAdoptListener();
    installBlocklyCrossWindowDrag();
    const doc = popup.document;
    trackedPopupDocs.add(doc);
    trackedPopupWins.add(popup);

    const onAdoptForPopup = (e: MouseEvent): void => {
        recordViewportInset(popup, e);
        lastActiveDocument = doc;
        setDragOrigin(popup);
        installBlocklyCrossWindowDrag();
        if (doc.querySelector('.blocklySvg, .blocklyWorkspace')) {
            adoptBlocklyOverlays(doc);
        }
    };

    const onPointerMove = (e: PointerEvent): void => {
        recordViewportInset(popup, e);
        if (e.buttons !== 0) dispatchMirroredPointer(e);
    };
    const onPointerUp = (e: PointerEvent): void => {
        recordViewportInset(popup, e);
        dispatchMirroredPointer(e);
    };
    const onPointerCancel = (e: PointerEvent): void => {
        dispatchMirroredPointer(e);
        scheduleClearDragOrigin(popup);
    };
    const onMouseMove = (e: MouseEvent): void => {
        recordViewportInset(popup, e);
        if (e.buttons !== 0) dispatchMirroredMouse(e);
    };
    const onMouseUp = (e: MouseEvent): void => {
        recordViewportInset(popup, e);
        dispatchMirroredMouse(e);
        scheduleClearDragOrigin(popup);
    };
    const onKeyDown = (e: KeyboardEvent): void => {
        // 拦截在独立子窗口内按 F5 / Ctrl+R 刷新：直接刷新子窗口的 about:blank 会清空 React Portal 导致白屏；
        // 统一转发为主窗口刷新，走整套加载动画占位与无缝换芯流程。
        if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r')) {
            e.preventDefault();
            e.stopPropagation();
            window.location.reload();
            return;
        }
        if (opts.mirrorKeyboard) dispatchMirroredKeyboard(e);
    };
    const onKeyUp = (e: KeyboardEvent): void => {
        if (opts.mirrorKeyboard) dispatchMirroredKeyboard(e);
    };
    let mainUnloading = false;
    const onMainBeforeUnload = (): void => {
        mainUnloading = true;
    };
    const onPopupBeforeUnload = (): void => {
        // 若用户通过子窗口系统菜单强行刷新了 about:blank，兜底触发主窗口刷新恢复全部窗口。
        if (!mainUnloading) {
            window.setTimeout(() => window.location.reload(), 0);
        }
    };
    window.addEventListener('beforeunload', onMainBeforeUnload);

    popup.addEventListener('pointerdown', onAdoptForPopup, true);
    popup.addEventListener('mousedown', onAdoptForPopup, true);
    popup.addEventListener('contextmenu', onAdoptForPopup, true);
    popup.addEventListener('pointermove', onPointerMove, true);
    popup.addEventListener('pointerup', onPointerUp, true);
    popup.addEventListener('pointercancel', onPointerCancel, true);
    popup.addEventListener('mousemove', onMouseMove, true);
    popup.addEventListener('mouseup', onMouseUp, true);
    popup.addEventListener('keydown', onKeyDown, true);
    popup.addEventListener('keyup', onKeyUp, false);
    popup.addEventListener('beforeunload', onPopupBeforeUnload);

    return () => {
        window.removeEventListener('beforeunload', onMainBeforeUnload);
        if (lastActiveDocument === doc) lastActiveDocument = document;
        if (dragOriginWin === popup) dragOriginWin = null;
        reclaimBlocklyOverlaysToMain();
        trackedPopupDocs.delete(doc);
        trackedPopupWins.delete(popup);
        try {
            popup.removeEventListener('pointerdown', onAdoptForPopup, true);
            popup.removeEventListener('mousedown', onAdoptForPopup, true);
            popup.removeEventListener('contextmenu', onAdoptForPopup, true);
            popup.removeEventListener('pointermove', onPointerMove, true);
            popup.removeEventListener('pointerup', onPointerUp, true);
            popup.removeEventListener('pointercancel', onPointerCancel, true);
            popup.removeEventListener('mousemove', onMouseMove, true);
            popup.removeEventListener('mouseup', onMouseUp, true);
            popup.removeEventListener('keydown', onKeyDown, true);
            popup.removeEventListener('keyup', onKeyUp, false);
            popup.removeEventListener('beforeunload', onPopupBeforeUnload);
        } catch {
            // popup already closed
        }
    };
};
