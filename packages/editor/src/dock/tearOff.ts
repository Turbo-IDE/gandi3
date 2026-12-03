import {useSyncExternalStore} from 'react';
import {clientBridge, type HostTearOffDragEnd, type HostTearOffWindow} from '@/client/mode';
import type {ExternalWindowState, FloatingWindow, PanelId} from './model';
import {attachKeyboardInput} from '@/stage/stageInput';
import {getSettings, onSettingsChanged} from '@/settings';
import {attachPopupCompatBridge, reclaimBlocklyOverlaysToMain} from './tearOffBridge';

/**
 * 悬浮窗拖出成独立 Windows 窗口（Tear-off Window）的前端状态、布局同步与刷新无缝换芯管理。
 *
 * 能力：
 * 1. 与 Dock 布局系统双向同步：外置窗口位置/尺寸/置顶/最大化写入 `FloatingWindow.external`，
 *    支持关闭重开自动恢复、命名布局保存与切换；导出到不支持外置窗口的环境时自动忽略
 *    `external`，按 `x / y / width / height` 回退在主窗口内拖出时的边缘位置；
 * 2. 屏幕变化回退：由 Rust `show_at` 校验目标矩形是否在任意在线显示器上可见，不可见时
 *    自动放回当前可用主屏幕工作区；
 * 3. 主窗口刷新体验：刷新前保留已打开的子窗口不消失，直接把窗口内容切为 Gandi 3 同款
 *    跳动积木加载动画（保留右上角最小化/最大化/关闭三个控制按钮）；待新页面作品加载完毕，
 *    在原位无缝换芯展示内部内容并销毁旧占位窗。
 */

export interface DetachedWindowSession {
    windowId: string;
    panels: PanelId[];
    title: string;
    token: string;
    popup: Window;
    container: HTMLElement;
    alwaysOnTop: boolean;
    maximized: boolean;
    fullscreen: boolean;
    /** 拖出时处于小窗模式（例如缩小后的舞台小窗）。 */
    mini: boolean;
    /** 当前正处于由 Rust 驱动的拖拽过程中（期间禁止布局同步误回收该独立窗口）。 */
    isDragging: boolean;
    /** 本次拖拽按下时鼠标相对窗口左上角的偏移及是否从标签拖起（用于松手命中其他子窗口合并）。 */
    dragGrabX: number;
    dragGrabY: number;
    dragFromTab: boolean;
    /** 拖拽中已实时切回主窗口内跟随光标（尚未松手，若再次拖出可瞬间恢复独立窗口）。 */
    inMainDuringDrag: boolean;
    screenX: number;
    screenY: number;
    width: number;
    height: number;
    detachKeys: (() => void) | null;
    detachCompat: (() => void) | null;
}

interface PooledPopup {
    token: string;
    popup: Window;
    container: HTMLElement;
    styleSynced: boolean;
}

type LiveMoveCallback = (payload: {
    windowId: string;
    relX: number;
    relY: number;
    width?: number;
    height?: number;
    raise?: boolean;
}) => void;

type ResizeCallback = (payload: {windowId: string; width: number; height: number}) => void;
type ExternalChangeCallback = (windowId: string, external: ExternalWindowState | null) => void;
type MergeIntoWindowCallback = (payload: {
    sourceWindowId: string;
    panels: PanelId[];
    targetWindowId: string;
}) => void;

const activeSessions = new Map<string, DetachedWindowSession>(); // key = windowId
const tokenToWindowId = new Map<string, string>();
/** 正在异步打开/恢复中的 windowId，防止重复并发分配。 */
const openingWindowIds = new Set<string>();
/** 用户在独立子窗口里手动缩放过大小的窗口，合并回主窗口后保留该尺寸，不被舞台 fitFloat 裁剪留白。 */
const customSizedWindows = new Set<string>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;

let idlePool: PooledPopup | null = null;
let warmingPromise: Promise<PooledPopup | null> | null = null;
let bridgeSubscribed = false;
let unloadBound = false;
let styleObserver: MutationObserver | null = null;
let headObserver: MutationObserver | null = null;
let liveMoveHandler: LiveMoveCallback | null = null;
let resizeHandler: ResizeCallback | null = null;
let externalChangeHandler: ExternalChangeCallback | null = null;
let mergeIntoWindowHandler: MergeIntoWindowCallback | null = null;
let detaching = false;

/** 主窗口作品是否已加载完毕（为 true 后才把刷新占位加载动画换芯成正式内容）。 */
let appReady = false;
const appReadyListeners = new Set<() => void>();

export const setTearOffAppReady = (ready: boolean): void => {
    if (appReady === ready) return;
    appReady = ready;
    for (const fn of [...appReadyListeners]) fn();
};

export const useTearOffAppReady = (): boolean =>
    useSyncExternalStore(
        cb => {
            appReadyListeners.add(cb);
            return () => { appReadyListeners.delete(cb); };
        },
        () => appReady,
        () => appReady
    );

const notify = (): void => {
    snapshotVersion += 1;
    for (const fn of [...listeners]) fn();
};

const api = (): HostTearOffWindow | null => clientBridge()?.tearOffWindow ?? null;

/** 支持所有悬浮窗类型拖出为独立系统窗口（需客户端开启「Windows 原生多窗口」）。 */
export const canTearOffPanels = (panels: PanelId[]): boolean =>
    Boolean(api()) && getSettings().desktopNativeMultiWindow && panels.length > 0;

export const isTearOffSupported = (): boolean =>
    Boolean(api()) && getSettings().desktopNativeMultiWindow;

/** 返回当前应渲染在独立窗口中的会话；若拖拽中已实时切回主窗口则返回 null。 */
export const getDetachedSession = (windowId: string): DetachedWindowSession | null => {
    const s = activeSessions.get(windowId);
    if (!s || s.inMainDuringDrag) return null;
    return s;
};

/** 按面板 ID 查找它当前所在的独立窗口会话（例如 StagePanel 判断自己是否在独立窗口中）。 */
export const getDetachedSessionForPanel = (panelId: PanelId): DetachedWindowSession | null => {
    for (const s of activeSessions.values()) {
        if (!s.inMainDuringDrag && s.panels.includes(panelId)) {
            return s;
        }
    }
    return null;
};

export const isWindowDetached = (windowId: string): boolean => Boolean(getDetachedSession(windowId));

/** 窗口处于独立子窗口/实时拖回中，或在子窗口内被手动缩放过尺寸时，保留原尺寸不自动裁剪留白。 */
export const shouldPreserveFloatSize = (windowId: string): boolean =>
    activeSessions.has(windowId) || customSizedWindows.has(windowId);

export const useTearOffVersion = (): number =>
    useSyncExternalStore(
        cb => {
            listeners.add(cb);
            return () => { listeners.delete(cb); };
        },
        () => snapshotVersion,
        () => snapshotVersion
    );

export const setTearOffCallbacks = (callbacks: {
    onLiveMove: LiveMoveCallback;
    onResize: ResizeCallback;
    onExternalChange: ExternalChangeCallback;
    onMergeIntoWindow?: MergeIntoWindowCallback;
}): (() => void) => {
    liveMoveHandler = callbacks.onLiveMove;
    resizeHandler = callbacks.onResize;
    externalChangeHandler = callbacks.onExternalChange;
    mergeIntoWindowHandler = callbacks.onMergeIntoWindow ?? null;
    return () => {
        if (liveMoveHandler === callbacks.onLiveMove) liveMoveHandler = null;
        if (resizeHandler === callbacks.onResize) resizeHandler = null;
        if (externalChangeHandler === callbacks.onExternalChange) externalChangeHandler = null;
        if (mergeIntoWindowHandler === (callbacks.onMergeIntoWindow ?? null)) mergeIntoWindowHandler = null;
    };
};

const emitExternalState = (session: DetachedWindowSession): void => {
    const sx = Number.isFinite(session.screenX) ? Math.round(session.screenX) : Math.round(session.popup.screenX || 120);
    const sy = Number.isFinite(session.screenY) ? Math.round(session.screenY) : Math.round(session.popup.screenY || 120);
    externalChangeHandler?.(session.windowId, {
        screenX: sx,
        screenY: sy,
        width: Math.max(240, Math.round(session.width)),
        height: Math.max(160, Math.round(session.height)),
        ...(session.alwaysOnTop ? {alwaysOnTop: true} : {}),
        ...(session.maximized ? {maximized: true} : {}),
        ...(session.mini ? {mini: true} : {})
    });
};

const TEAROFF_BASE_CSS = `
html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--g-bg, #16191f);
    color: var(--g-text, #eef1f7);
    user-select: none;
}
#gandi-tearoff-root {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
}
#gandi-tearoff-root .dock-float.is-tearoff {
    position: relative !important;
    inset: 0 !important;
    left: 0 !important;
    top: 0 !important;
    width: 100% !important;
    height: 100% !important;
    border-radius: 0 !important;
    box-shadow: none !important;
    border: 1px solid var(--g-border, rgba(255, 255, 255, 0.12)) !important;
    box-sizing: border-box;
    transform: none !important;
}
#gandi-tearoff-root .dock-float.is-tearoff.is-tearoff-fullscreen {
    border: none !important;
}
#gandi-tearoff-root .dock-float.is-tearoff.is-tearoff-fullscreen > .dock-float-head {
    display: none !important;
}
#gandi-tearoff-root .dock-float.is-tearoff.is-tearoff-fullscreen > .dock-float-body {
    height: 100% !important;
}
#gandi-tearoff-root .dock-float.is-tearoff .dock-float-head {
    cursor: grab;
}
#gandi-tearoff-root .dock-float.is-tearoff .dock-float-head:active {
    cursor: grabbing;
}
.dock-float-btn.is-pinned {
    color: var(--g-accent, #ffe600) !important;
    background: color-mix(in srgb, var(--g-accent, #ffe600) 16%, transparent) !important;
}
`;

/** 刷新期间在独立子窗口里展示的加载动画（与 index.html 同款跳动积木 + 右上角三按钮）。 */
const renderReloadSplashInPopup = (popup: Window, maximized: boolean): void => {
    try {
        const doc = popup.document;
        const isLight =
            document.documentElement.dataset.bootTheme === 'light' ||
            document.documentElement.getAttribute('data-theme') === 'light';
        const bg = isLight ? '#d7dde4' : '#16191f';
        const fg = isLight ? '#262b33' : '#ffffff';
        const dim = isLight ? '#4a5260' : '#b8bec8';
        const border = isLight ? 'rgba(0,0,0,0.12)' : 'rgba(255,255,255,0.12)';
        const maxSvg = maximized
            ? '<svg viewBox="0 0 12 12" width="12" height="12" fill="none"><rect x="2" y="3.5" width="6.5" height="6.5" rx="0.8" stroke="currentColor" stroke-width="1.15"/><path d="M3.8 3.5V2.8A.8.8 0 0 1 4.6 2H9.2a.8.8 0 0 1 .8.8v4.6a.8.8 0 0 1-.8.8h-.7" stroke="currentColor" stroke-width="1.15"/></svg>'
            : '<svg viewBox="0 0 12 12" width="12" height="12" fill="none"><rect x="2" y="2" width="8" height="8" rx="0.8" stroke="currentColor" stroke-width="1.15"/></svg>';
        const hoverBg = isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.10)';
        doc.head.innerHTML = `<meta charset="UTF-8" /><style>
            html,body{margin:0;padding:0;width:100%;height:100%;overflow:hidden;background:${bg};color:${fg};user-select:none;}
            .tearoff-reload-shell{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:${bg};color:${fg};border:1px solid ${border};box-sizing:border-box;}
            .tearoff-reload-titlebar{position:fixed;top:0;left:0;right:0;height:36px;z-index:10;display:flex;align-items:center;justify-content:flex-end;}
            .tearoff-reload-chrome{display:inline-flex;height:36px;}
            .tearoff-reload-btn{display:inline-flex;align-items:center;justify-content:center;width:36px;height:100%;color:${dim};background:transparent;border:0;padding:0;cursor:pointer;opacity:0.85;transition:background .12s,color .12s,opacity .12s;}
            .tearoff-reload-btn:hover{background:${hoverBg};color:${fg};opacity:1;}
            .tearoff-reload-btn.is-close:hover{background:#e81123;color:#ffffff;opacity:1;}
            .boot-blocks{position:relative;width:125px;height:128px;pointer-events:none;}
            .boot-blocks svg{position:absolute;left:0;display:block;overflow:visible;animation:1.5s ease infinite;}
            .boot-blocks .b1{top:0;animation-name:boot-b1;}
            .boot-blocks .b2{top:41px;animation-name:boot-b2;}
            .boot-blocks .b3{top:82px;animation-name:boot-b3;}
            @keyframes boot-b1{0%{transform:translateY(50px);opacity:0;}33%{transform:none;opacity:1;}}
            @keyframes boot-b2{0%,33%{transform:translateY(50px);opacity:0;}66%{transform:none;opacity:1;}}
            @keyframes boot-b3{0%,66%{transform:translateY(50px);opacity:0;}100%{transform:none;opacity:1;}}
        </style>`;
        doc.body.innerHTML = `<div class="tearoff-reload-shell" aria-busy="true">
            <div class="tearoff-reload-titlebar" id="gandi-reload-drag">
                <div class="tearoff-reload-chrome">
                    <button type="button" class="tearoff-reload-btn" id="gandi-reload-min" aria-label="Minimize"><svg viewBox="0 0 12 12" width="12" height="12"><path d="M2 6h8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg></button>
                    <button type="button" class="tearoff-reload-btn" id="gandi-reload-max" aria-label="Maximize">${maxSvg}</button>
                    <button type="button" class="tearoff-reload-btn is-close" id="gandi-reload-close" aria-label="Close"><svg viewBox="0 0 12 12" width="12" height="12"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg></button>
                </div>
            </div>
            <div class="boot-blocks">
                <svg class="b1" viewBox="0 0 96 35" width="124.8" height="45.5"><path d="M0,2.46063462 C0,1.10162722 1.1,0 2.457,0 L8.81,0 C9.462,0 10.087,0.259383136 10.548,0.721065089 L14.022,4.20020414 C14.483,4.66188609 15.108,4.92126923 15.76,4.92126923 L23.552,4.92126923 C24.204,4.92126923 24.829,4.66188609 25.29,4.20020414 L28.764,0.721065089 C29.225,0.259383136 29.85,0 30.502,0 L93.364,0 C94.721,0 95.821,1.10162722 95.821,2.46063462 L95.821,27.0669808 C95.821,28.4259882 94.721,29.5276154 93.364,29.5276154 L30.502,29.5276154 C29.85,29.5276154 29.225,29.7869985 28.764,30.2486805 L25.29,33.7278195 C24.829,34.1895015 24.204,34.4488846 23.552,34.4488846 L15.76,34.4488846 C15.108,34.4488846 14.483,34.1895015 14.022,33.7278195 L10.548,30.2486805 C10.087,29.7869985 9.462,29.5276154 8.81,29.5276154 L2.457,29.5276154 C1.1,29.5276154 0,28.4259882 0,27.0669808 L0,2.46063462 Z" fill="currentColor" fill-opacity=".2"/></svg>
                <svg class="b2" viewBox="0 32 68 35" width="88.4" height="45.5"><path d="M0,34.4606346 C0,33.1016272 1.1,32 2.457,32 L8.81,32 C9.462,32 10.087,32.2593831 10.548,32.7210651 L14.022,36.2002041 C14.483,36.6618861 15.108,36.9212692 15.76,36.9212692 L23.552,36.9212692 C24.204,36.9212692 24.829,36.6618861 25.29,36.2002041 L28.764,32.7210651 C29.225,32.2593831 29.85,32 30.502,32 L65.364,32 C66.721,32 67.821,33.1016272 67.821,34.4606346 L67.821,59.0669808 C67.821,60.4259882 66.721,61.5276154 65.364,61.5276154 L30.502,61.5276154 C29.85,61.5276154 29.225,61.7869985 28.764,62.2486805 L25.29,65.7278195 C24.829,66.1895015 24.204,66.4488846 23.552,66.4488846 L15.76,66.4488846 C15.108,66.4488846 14.483,66.1895015 14.022,65.7278195 L10.548,62.2486805 C10.087,61.7869985 9.462,61.5276154 8.81,61.5276154 L2.457,61.5276154 C1.1,61.5276154 0,60.4259882 0,59.0669808 L0,34.4606346 Z" fill="currentColor" fill-opacity=".2"/></svg>
                <svg class="b3" viewBox="0 64 85 35" width="110.5" height="45.5"><path d="M0,66.4606346 C0,65.1016272 1.1,64 2.457,64 L8.81,64 C9.462,64 10.087,64.2593831 10.548,64.7210651 L14.022,68.2002041 C14.483,68.6618861 15.108,68.9212692 15.76,68.9212692 L23.552,68.9212692 C24.204,68.9212692 24.829,68.6618861 25.29,68.2002041 L28.764,64.7210651 C29.225,64.2593831 29.85,64 30.502,64 L82.364,64 C83.721,64 84.821,65.1016272 84.821,66.4606346 L84.821,91.0669808 C84.821,92.4259882 83.721,93.5276154 82.364,93.5276154 L30.502,93.5276154 C29.85,93.5276154 29.225,93.7869985 28.764,94.2486805 L25.29,97.7278195 C24.829,98.1895015 24.204,98.4488846 23.552,98.4488846 L15.76,98.4488846 C15.108,98.4488846 14.483,98.1895015 14.022,97.7278195 L10.548,94.2486805 C10.087,93.7869985 9.462,93.5276154 8.81,93.5276154 L2.457,93.5276154 C1.1,93.5276154 0,92.4259882 0,91.0669808 L0,66.4606346 Z" fill="currentColor" fill-opacity=".2"/></svg>
            </div>
        </div>`;
        // 在子窗口自身上下文中注入脚本，主窗口卸载刷新后顶栏拖动与控制按钮仍可直接通过 WebView2 通信生效。
        const script = doc.createElement('script');
        script.textContent = `(function(){
            var post = function(msg){
                try { window.chrome && window.chrome.webview && window.chrome.webview.postMessage(msg); } catch(_){}
            };
            var bar = document.getElementById('gandi-reload-drag');
            if (bar) {
                bar.addEventListener('mousedown', function(e){
                    if (e.button !== 0) return;
                    if (e.target && e.target.closest && e.target.closest('button')) return;
                    if (e.detail >= 2) { post('reload-maximize'); return; }
                    post('reload-drag');
                });
            }
            var minBtn = document.getElementById('gandi-reload-min');
            var maxBtn = document.getElementById('gandi-reload-max');
            var closeBtn = document.getElementById('gandi-reload-close');
            if (minBtn) minBtn.addEventListener('click', function(){ post('reload-minimize'); });
            if (maxBtn) maxBtn.addEventListener('click', function(){ post('reload-maximize'); });
            if (closeBtn) closeBtn.addEventListener('click', function(){ post('reload-close'); });
        })();`;
        doc.body.appendChild(script);
    } catch {
        // ignore
    }
};

const syncHtmlAttrs = (doc: Document): void => {
    doc.documentElement.style.cssText = document.documentElement.style.cssText;
    for (const attr of ['data-theme', 'class', 'lang', 'data-boot-theme']) {
        const value = document.documentElement.getAttribute(attr);
        if (value !== null) {
            doc.documentElement.setAttribute(attr, value);
        } else {
            doc.documentElement.removeAttribute(attr);
        }
    }
};

const syncStylesheets = (doc: Document): void => {
    syncHtmlAttrs(doc);
    for (const old of Array.from(doc.head.querySelectorAll('[data-gandi-synced-style]'))) {
        old.remove();
    }
    for (const sheet of Array.from(document.styleSheets)) {
        try {
            const css = Array.from(sheet.cssRules).map(rule => rule.cssText).join('\n');
            const style = doc.createElement('style');
            style.setAttribute('data-gandi-synced-style', '1');
            style.textContent = css;
            doc.head.appendChild(style);
        } catch {
            if (sheet.href) {
                const link = doc.createElement('link');
                link.setAttribute('data-gandi-synced-style', '1');
                link.rel = 'stylesheet';
                link.href = sheet.href;
                doc.head.appendChild(link);
            }
        }
    }
    let baseStyle = doc.head.querySelector('style[data-gandi-tearoff-base]') as HTMLStyleElement | null;
    if (!baseStyle) {
        baseStyle = doc.createElement('style');
        baseStyle.setAttribute('data-gandi-tearoff-base', '1');
        baseStyle.textContent = TEAROFF_BASE_CSS;
        doc.head.appendChild(baseStyle);
    }
};

const preparePopupDocument = (popup: Window): HTMLElement => {
    const doc = popup.document;
    if (!doc.head) {
        doc.open();
        doc.write('<!doctype html><html><head><meta charset="UTF-8" /></head><body></body></html>');
        doc.close();
    }
    syncStylesheets(doc);
    let root = doc.getElementById('gandi-tearoff-root');
    if (!root) {
        doc.body.innerHTML = '';
        root = doc.createElement('div');
        root.id = 'gandi-tearoff-root';
        doc.body.appendChild(root);
    }
    return root;
};

const ensureObserversAndBridge = (): void => {
    if (!styleObserver && typeof MutationObserver !== 'undefined') {
        styleObserver = new MutationObserver(() => {
            for (const s of activeSessions.values()) {
                if (!s.popup.closed) syncHtmlAttrs(s.popup.document);
            }
            if (idlePool && !idlePool.popup.closed) {
                syncHtmlAttrs(idlePool.popup.document);
            }
        });
        styleObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ['style', 'data-theme', 'class', 'lang']
        });
    }
    if (!headObserver && typeof MutationObserver !== 'undefined') {
        headObserver = new MutationObserver(() => {
            for (const s of activeSessions.values()) {
                if (!s.popup.closed) syncStylesheets(s.popup.document);
            }
            if (idlePool && !idlePool.popup.closed) {
                idlePool.styleSynced = false;
            }
        });
        headObserver.observe(document.head, {childList: true});
    }
    if (!unloadBound && typeof window !== 'undefined') {
        unloadBound = true;
        window.addEventListener('beforeunload', () => {
            reclaimBlocklyOverlaysToMain();
            const entries: Array<[string, string]> = [];
            for (const s of activeSessions.values()) {
                if (s.inMainDuringDrag || s.popup.closed) continue;
                renderReloadSplashInPopup(s.popup, s.maximized);
                entries.push([s.windowId, s.token]);
            }
            const h = api();
            if (h) {
                void h.markReloading(entries).catch(() => undefined);
            }
        });
    }
    if (bridgeSubscribed) return;
    const host = api();
    if (!host) return;
    bridgeSubscribed = true;

    const syncPolicy = (): void => {
        const s = getSettings();
        void host.setMergePolicy?.({
            autoMerge: s.desktopAutoMerge,
            noMergeWhenPinned: s.desktopNoMergeWhenPinned
        }).catch(() => undefined);
        if (!s.desktopNativeMultiWindow && activeSessions.size > 0) {
            for (const winId of [...activeSessions.keys()]) {
                externalChangeHandler?.(winId, null);
                void finalizeReattach(winId);
            }
        }
    };
    syncPolicy();
    onSettingsChanged(() => syncPolicy());

    host.onLiveMerge(({token, relX, relY, width, height}) => {
        const winId = tokenToWindowId.get(token);
        if (!winId) return;
        const session = activeSessions.get(winId);
        if (!session) return;
        session.inMainDuringDrag = true;
        session.fullscreen = false;
        session.maximized = false;
        liveMoveHandler?.({windowId: winId, relX, relY, width, height, raise: true});
        notify();
    });

    host.onLiveMove(({token, relX, relY}) => {
        const winId = tokenToWindowId.get(token);
        if (!winId) return;
        const session = activeSessions.get(winId);
        if (!session || !session.inMainDuringDrag) return;
        liveMoveHandler?.({windowId: winId, relX, relY});
    });

    host.onLiveDetach(({token}) => {
        const winId = tokenToWindowId.get(token);
        if (!winId) return;
        const session = activeSessions.get(winId);
        if (!session || !session.inMainDuringDrag) return;
        session.inMainDuringDrag = false;
        notify();
    });

    host.onDragEnd((payload: HostTearOffDragEnd) => {
        const winId = tokenToWindowId.get(payload.token);
        if (!winId) return;
        const session = activeSessions.get(winId);
        if (!session) return;
        session.isDragging = false;
        if (payload.merged) {
            liveMoveHandler?.({
                windowId: winId,
                relX: payload.relX,
                relY: payload.relY,
                width: payload.width,
                height: payload.height,
                raise: true
            });
            externalChangeHandler?.(winId, null);
            void finalizeReattach(winId);
        } else {
            // 若松手时落点位于另一独立子窗口上（从标签拖起则整窗可接纳；拖标题栏空白则命中顶部 48px 栏），
            // 直接将该窗口的面板合并为目标子窗口的新标签并回收源子窗口。
            const dropX = payload.screenX + session.dragGrabX;
            const dropY = payload.screenY + session.dragGrabY;
            let mergeTarget: DetachedWindowSession | null = null;
            for (const other of [...activeSessions.values()].reverse()) {
                if (
                    other.windowId === winId ||
                    other.inMainDuringDrag ||
                    other.mini ||
                    other.fullscreen ||
                    other.popup.closed
                ) {
                    continue;
                }
                const ox = Number.isFinite(other.popup.screenX) ? other.popup.screenX : other.screenX;
                const oy = Number.isFinite(other.popup.screenY) ? other.popup.screenY : other.screenY;
                const ow = other.popup.innerWidth > 0 ? other.popup.innerWidth : other.width;
                const oh = other.popup.innerHeight > 0 ? other.popup.innerHeight : other.height;
                const hitHeight = session.dragFromTab ? oh : Math.min(48, oh);
                if (dropX >= ox && dropX <= ox + ow && dropY >= oy && dropY <= oy + hitHeight) {
                    mergeTarget = other;
                    break;
                }
            }
            if (mergeTarget && mergeIntoWindowHandler) {
                const movedPanels = [...session.panels];
                for (const p of movedPanels) {
                    if (!mergeTarget.panels.includes(p)) {
                        mergeTarget.panels.push(p);
                    }
                }
                mergeIntoWindowHandler({
                    sourceWindowId: winId,
                    panels: movedPanels,
                    targetWindowId: mergeTarget.windowId
                });
                void finalizeReattach(winId);
                return;
            }
            session.inMainDuringDrag = false;
            session.screenX = Math.round(payload.screenX);
            session.screenY = Math.round(payload.screenY);
            session.width = Math.round(payload.width);
            session.height = Math.round(payload.height);
            emitExternalState(session);
            notify();
        }
    });

    host.onCloseRequest(({token}) => {
        const winId = tokenToWindowId.get(token);
        if (!winId) return;
        externalChangeHandler?.(winId, null);
        void finalizeReattach(winId);
    });

    host.onResized(({token, width, height}) => {
        const winId = tokenToWindowId.get(token);
        if (!winId) return;
        const session = activeSessions.get(winId);
        if (!session || session.inMainDuringDrag || session.fullscreen) return;
        const nextW = Math.round(width);
        const nextH = Math.round(height);
        if (Math.abs(nextW - session.width) >= 2 || Math.abs(nextH - session.height) >= 2) {
            customSizedWindows.add(winId);
        }
        session.width = nextW;
        session.height = nextH;
        if (Number.isFinite(session.popup.screenX)) session.screenX = Math.round(session.popup.screenX);
        if (Number.isFinite(session.popup.screenY)) session.screenY = Math.round(session.popup.screenY);
        resizeHandler?.({windowId: winId, width: session.width, height: session.height});
        emitExternalState(session);
    });

    host.onMaximizedChanged(({token, maximized}) => {
        const winId = tokenToWindowId.get(token);
        if (!winId) return;
        const session = activeSessions.get(winId);
        if (!session || session.maximized === maximized) return;
        session.maximized = maximized;
        emitExternalState(session);
        notify();
    });

    host.onFullscreenChanged(({token, fullscreen}) => {
        const winId = tokenToWindowId.get(token);
        if (!winId) return;
        const session = activeSessions.get(winId);
        if (!session || session.fullscreen === fullscreen) return;
        session.fullscreen = fullscreen;
        notify();
    });
};

/** 预热一个隐藏的同源无边框子窗口，让首次拖出几乎零延迟。 */
export const prewarmTearOffWindow = (): void => {
    const host = api();
    if (!host || idlePool || warmingPromise) return;
    ensureObserversAndBridge();
    warmingPromise = host.allocate()
        .then(({token, win}) => {
            const container = preparePopupDocument(win);
            idlePool = {token, popup: win, container, styleSynced: true};
            return idlePool;
        })
        .catch(() => null)
        .finally(() => {
            warmingPromise = null;
        });
};

const acquirePopup = async (): Promise<PooledPopup | null> => {
    const host = api();
    if (!host) return null;
    ensureObserversAndBridge();
    if (idlePool && !idlePool.popup.closed) {
        const taken = idlePool;
        idlePool = null;
        if (!taken.styleSynced) {
            syncStylesheets(taken.popup.document);
            taken.styleSynced = true;
        }
        return taken;
    }
    if (warmingPromise) {
        const warmed = await warmingPromise;
        if (warmed && !warmed.popup.closed) {
            if (idlePool === warmed) idlePool = null;
            return warmed;
        }
    }
    try {
        const {token, win} = await host.allocate();
        const container = preparePopupDocument(win);
        return {token, popup: win, container, styleSynced: true};
    } catch {
        return null;
    }
};

/** 将主窗口内的悬浮窗瞬间拖出为独立 Windows 窗口，并不中断当前鼠标左键拖拽。 */
export const detachFloatingWindow = async (params: {
    windowId: string;
    panels: PanelId[];
    title: string;
    width: number;
    height: number;
    grabX: number;
    grabY: number;
    mini?: boolean;
    fromTab?: boolean;
}): Promise<boolean> => {
    const host = api();
    if (!host || detaching || activeSessions.has(params.windowId)) return false;
    if (!canTearOffPanels(params.panels)) return false;

    detaching = true;
    try {
        const pooled = await acquirePopup();
        if (!pooled) return false;
        pooled.popup.document.title = `${params.title} — Gandi 3`;
        const hasStage = params.panels.includes('stage');
        const detachKeys = hasStage ? attachKeyboardInput(pooled.popup.document) : null;
        const detachCompat = attachPopupCompatBridge(pooled.popup, {mirrorKeyboard: !hasStage});

        const session: DetachedWindowSession = {
            windowId: params.windowId,
            panels: [...params.panels],
            title: params.title,
            token: pooled.token,
            popup: pooled.popup,
            container: pooled.container,
            alwaysOnTop: false,
            maximized: false,
            fullscreen: false,
            mini: Boolean(params.mini),
            isDragging: true,
            dragGrabX: params.grabX,
            dragGrabY: params.grabY,
            dragFromTab: Boolean(params.fromTab),
            inMainDuringDrag: false,
            screenX: 120,
            screenY: 120,
            width: Math.round(params.width),
            height: Math.round(params.height),
            detachKeys,
            detachCompat
        };
        activeSessions.set(params.windowId, session);
        tokenToWindowId.set(pooled.token, params.windowId);
        emitExternalState(session);
        notify();

        await host.showAndDrag({
            token: pooled.token,
            title: `${params.title} — Gandi 3`,
            width: params.width,
            height: params.height,
            grabX: params.grabX,
            grabY: params.grabY,
            alwaysOnTop: false
        });
        window.setTimeout(() => prewarmTearOffWindow(), 150);
        return true;
    } catch {
        return false;
    } finally {
        detaching = false;
    }
};

/** 在指定屏幕位置直接创建并显示一个独立子窗口（用于把标签页拖到桌面空白处松手时新建子窗口）。 */
export const openDetachedWindowAt = async (params: {
    windowId: string;
    panels: PanelId[];
    title: string;
    screenX: number;
    screenY: number;
    width: number;
    height: number;
    /** 在会话登记完成后创建布局中的 FloatingWindow，避免窗口先在主窗口闪现一帧再瞬移。 */
    commitFloat?: () => void;
}): Promise<boolean> => {
    const host = api();
    if (!host || activeSessions.has(params.windowId)) return false;
    if (!canTearOffPanels(params.panels)) return false;
    try {
        const pooled = await acquirePopup();
        if (!pooled) return false;
        pooled.popup.document.title = `${params.title} — Gandi 3`;
        const hasStage = params.panels.includes('stage');
        const detachKeys = hasStage ? attachKeyboardInput(pooled.popup.document) : null;
        const detachCompat = attachPopupCompatBridge(pooled.popup, {mirrorKeyboard: !hasStage});
        customSizedWindows.add(params.windowId);

        const session: DetachedWindowSession = {
            windowId: params.windowId,
            panels: [...params.panels],
            title: params.title,
            token: pooled.token,
            popup: pooled.popup,
            container: pooled.container,
            alwaysOnTop: false,
            maximized: false,
            fullscreen: false,
            mini: false,
            isDragging: true, // 防止 showAt 完成前的布局同步误回收
            dragGrabX: 60,
            dragGrabY: 16,
            dragFromTab: false,
            inMainDuringDrag: false,
            screenX: Math.round(params.screenX),
            screenY: Math.round(params.screenY),
            width: Math.round(params.width),
            height: Math.round(params.height),
            detachKeys,
            detachCompat
        };
        activeSessions.set(params.windowId, session);
        tokenToWindowId.set(pooled.token, params.windowId);
        // 先登记会话再创建 FloatingWindow，确保 React 首次渲染就直接落入子窗口 Portal，绝不在主窗口闪现。
        params.commitFloat?.();
        emitExternalState(session);
        notify();

        // 等一帧让 Portal 内容画入隐藏的原生窗口后再一步定位并显示，杜绝白闪/瞬移。
        await new Promise<void>(resolve => {
            pooled.popup.requestAnimationFrame(() => resolve());
        });

        const placed = await host.showAt({
            token: pooled.token,
            title: `${params.title} — Gandi 3`,
            screenX: session.screenX,
            screenY: session.screenY,
            width: session.width,
            height: session.height,
            alwaysOnTop: false,
            maximized: false
        });
        session.isDragging = false;
        session.screenX = Math.round(placed.screenX);
        session.screenY = Math.round(placed.screenY);
        session.width = Math.round(placed.width);
        session.height = Math.round(placed.height);
        session.alwaysOnTop = placed.alwaysOnTop;
        session.maximized = placed.maximized;
        emitExternalState(session);
        notify();
        window.setTimeout(() => prewarmTearOffWindow(), 150);
        return true;
    } catch {
        const s = activeSessions.get(params.windowId);
        if (s) s.isDragging = false;
        return false;
    }
};

/** 从独立窗口标题栏或标签按下开始拖拽（持续追踪跨屏移动、合并进其他子窗口与实时拖回主窗口）。 */
export const beginDetachedDrag = (
    windowId: string,
    grabX: number,
    grabY: number,
    fromTab = false
): void => {
    const host = api();
    const session = activeSessions.get(windowId);
    if (!host || !session || session.fullscreen) return;
    session.isDragging = true;
    session.dragGrabX = grabX;
    session.dragGrabY = grabY;
    session.dragFromTab = fromTab;
    void host.beginDrag({token: session.token, grabX, grabY}).catch(() => {
        session.isDragging = false;
    });
};

/** 从独立窗口四边或四角按下触发 Windows 原生缩放。 */
export const beginDetachedResize = (
    windowId: string,
    edge: 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
): void => {
    const host = api();
    const session = activeSessions.get(windowId);
    if (!host || !session || session.fullscreen || session.maximized) return;
    void host.beginResize(session.token, edge).catch(() => undefined);
};

/** 切换独立窗口的始终置顶（图钉按钮）。 */
export const toggleDetachedPin = (windowId: string): void => {
    const host = api();
    const session = activeSessions.get(windowId);
    if (!host || !session) return;
    const next = !session.alwaysOnTop;
    session.alwaysOnTop = next;
    emitExternalState(session);
    notify();
    void host.setAlwaysOnTop(session.token, next).catch(() => undefined);
};

/** 最小化独立窗口。 */
export const minimizeDetachedWindow = (windowId: string): void => {
    const host = api();
    const session = activeSessions.get(windowId);
    if (!host || !session) return;
    void host.minimize(session.token).catch(() => undefined);
};

/** 切换独立窗口最大化/还原。 */
export const toggleMaximizeDetachedWindow = (windowId: string): void => {
    const host = api();
    const session = activeSessions.get(windowId);
    if (!host || !session || session.fullscreen) return;
    void host.toggleMaximize(session.token).then(maximized => {
        if (session.maximized !== maximized) {
            session.maximized = maximized;
            emitExternalState(session);
            notify();
        }
    }).catch(() => undefined);
};

/** 切换独立窗口在当前所在显示器上的原生全屏（供舞台全屏按钮调用）。 */
export const setDetachedFullscreen = (windowId: string, fullscreen: boolean): void => {
    const host = api();
    const session = activeSessions.get(windowId);
    if (!host || !session || session.fullscreen === fullscreen) return;
    session.fullscreen = fullscreen;
    notify();
    void host.setFullscreen(session.token, fullscreen).catch(() => undefined);
};

/** 切换独立窗口的小窗/展开状态（供小窗舞台拖出后一键展开为完整独立窗口）。 */
export const toggleDetachedMini = (windowId: string): void => {
    const session = activeSessions.get(windowId);
    if (!session) return;
    session.mini = !session.mini;
    emitExternalState(session);
    notify();
};

const finalizeReattach = async (windowId: string): Promise<void> => {
    const host = api();
    const session = activeSessions.get(windowId);
    if (!session) return;

    session.detachKeys?.();
    session.detachCompat?.();
    activeSessions.delete(windowId);
    tokenToWindowId.delete(session.token);
    notify();

    if (!host) return;
    if (!idlePool && !session.popup.closed) {
        idlePool = {
            token: session.token,
            popup: session.popup,
            container: session.container,
            styleSynced: true
        };
        await host.hide(session.token).catch(() => undefined);
    } else {
        await host.destroy(session.token).catch(() => undefined);
    }
};

/** 悬浮窗在布局中被关闭或停靠时，清理它对应的独立窗口。 */
export const cleanupDetachedWindow = (windowId: string): void => {
    if (!activeSessions.has(windowId)) return;
    void finalizeReattach(windowId);
};

/**
 * 将当前 Dock 布局与独立系统窗口保持一致：
 * - 布局中带有 `external` 的悬浮窗自动在原位置打开（若有刷新占位窗则原地无缝换芯）；
 * - 布局中不再带 `external` 的悬浮窗（例如切换了布局）自动收回回主窗口；
 * - 需在 `readyForSwap === true`（作品加载完毕）后才执行，以保证刷新期间子窗口持续显示加载动画。
 */
export const syncTearOffWithLayout = async (
    floatingWindows: ReadonlyArray<FloatingWindow>,
    titleOf: (panel: PanelId) => string,
    readyForSwap: boolean
): Promise<void> => {
    const host = api();
    if (!host || !readyForSwap) return;
    ensureObserversAndBridge();

    const byId = new Map(floatingWindows.map(w => [w.id, w]));

    // 1. 先收回那些在新布局中已经不再是外置窗口的独立子窗（拖拽中的窗口绝不误回收），并同步面板列表
    for (const [winId, session] of [...activeSessions.entries()]) {
        if (session.inMainDuringDrag || session.isDragging) continue;
        const model = byId.get(winId);
        if (!model || !model.external) {
            await finalizeReattach(winId);
        } else {
            session.panels = [...model.panels];
        }
    }

    // 2. 打开或无缝换芯布局中带有 `external` 的悬浮窗
    for (const win of floatingWindows) {
        const ext = win.external;
        if (!ext || activeSessions.has(win.id) || openingWindowIds.has(win.id)) continue;
        if (!canTearOffPanels(win.panels)) continue;

        openingWindowIds.add(win.id);
        try {
            const pooled = await acquirePopup();
            if (!pooled) continue;
            const title = titleOf(win.active);
            pooled.popup.document.title = `${title} — Gandi 3`;
            const hasStage = win.panels.includes('stage');
            const detachKeys = hasStage ? attachKeyboardInput(pooled.popup.document) : null;
            const detachCompat = attachPopupCompatBridge(pooled.popup, {mirrorKeyboard: !hasStage});
            customSizedWindows.add(win.id);

            const session: DetachedWindowSession = {
                windowId: win.id,
                panels: [...win.panels],
                title,
                token: pooled.token,
                popup: pooled.popup,
                container: pooled.container,
                alwaysOnTop: Boolean(ext.alwaysOnTop),
                maximized: Boolean(ext.maximized),
                fullscreen: false,
                mini: Boolean(ext.mini),
                isDragging: false,
                dragGrabX: 60,
                dragGrabY: 16,
                dragFromTab: false,
                inMainDuringDrag: false,
                screenX: Math.round(ext.screenX),
                screenY: Math.round(ext.screenY),
                width: Math.max(240, Math.round(ext.width)),
                height: Math.max(160, Math.round(ext.height)),
                detachKeys,
                detachCompat
            };
            activeSessions.set(win.id, session);
            tokenToWindowId.set(pooled.token, win.id);
            notify();

            // 等 2 帧让 React Portal 与舞台 WebGL 渲染进隐藏窗口，再原地无缝换芯/显示
            await new Promise<void>(resolve => {
                window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()));
            });

            const swapped = await host.swapIntoReloading({
                windowId: win.id,
                newToken: pooled.token,
                title: `${title} — Gandi 3`
            }).catch(() => null);

            const placed = swapped ?? await host.showAt({
                token: pooled.token,
                title: `${title} — Gandi 3`,
                screenX: session.screenX,
                screenY: session.screenY,
                width: session.width,
                height: session.height,
                alwaysOnTop: session.alwaysOnTop,
                maximized: session.maximized
            });

            session.screenX = Math.round(placed.screenX);
            session.screenY = Math.round(placed.screenY);
            session.width = Math.round(placed.width);
            session.height = Math.round(placed.height);
            session.alwaysOnTop = placed.alwaysOnTop;
            session.maximized = placed.maximized;
            emitExternalState(session);
            notify();
        } catch {
            void finalizeReattach(win.id);
        } finally {
            openingWindowIds.delete(win.id);
        }
    }

    // 3. 清理任何未被接管的旧刷新占位窗
    await host.cleanupReloading().catch(() => undefined);
    window.setTimeout(() => prewarmTearOffWindow(), 200);
};
