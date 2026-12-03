/**
 * 桌面版编辑器窗口右上角的三个按钮（最小化 / 最大化·还原 / 关闭）和顶部拖动区。
 *
 * 单独成一个小模块，由 desktop/vite.config.ts 作为独立 <script> 注进编辑器的 index.html，
 * 在编辑器那十几 MB 的脚本下载、执行之前就挂上：否则启动画面那几秒窗口既没有按钮也拖不动。
 * 所以这里只能依赖 @tauri-apps/api/window，不能引编辑器（i18n、主题都要等编辑器起来）。
 *
 * 编辑器起来以后，hostBootstrap 调 {@link setWindowChromeLabels} 换成当前语言的提示文字。
 * 挂载是幂等的：多次调用只会有一份。
 */
import {invoke} from '@tauri-apps/api/core';
import {getCurrentWindow} from '@tauri-apps/api/window';

const ICON_MINIMIZE = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2 6h8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>';
const ICON_MAXIMIZE = '<svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="0.8" stroke="currentColor" stroke-width="1.15"/></svg>';
const ICON_RESTORE = '<svg viewBox="0 0 12 12" width="12" height="12" fill="none" aria-hidden="true"><rect x="2" y="3.5" width="6.5" height="6.5" rx="0.8" stroke="currentColor" stroke-width="1.15"/><path d="M3.8 3.5V2.8A.8.8 0 0 1 4.6 2H9.2a.8.8 0 0 1 .8.8v4.6a.8.8 0 0 1-.8.8h-.7" stroke="currentColor" stroke-width="1.15"/></svg>';
const ICON_CLOSE = '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M2.5 2.5l7 7M9.5 2.5l-7 7" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>';

/** 顶部这些东西按下去不算拖窗口。编辑器顶栏里的控件都在这里。 */
const NON_DRAG_SELECTOR = [
    'button', 'input', 'textarea', 'select', 'option', 'a', 'label',
    '[role="button"]', '[role="menuitem"]', '[role="tab"]', '[role="option"]',
    '[role="checkbox"]', '[role="switch"]', '[role="slider"]', '[contenteditable="true"]',
    '.app-title-resize', '.pb-item', '.file-menu-list',
    '.dock-head', '.dock-tab', '.dock-float-resize',
    // 舞台全屏时整个顶部是舞台的控制条：绿旗 / 暂停 / 停止是 <img>，不在上面的按钮名单里。
    '.stage-panel.is-fullscreen .stage-toolbar .controls > *', '.control',
    '.gandi-win-chrome'
].join(', ');

const STYLE = `
.gandi-win-chrome {
    position: fixed;
    top: 0;
    right: 0;
    z-index: 2147483640;
    display: inline-flex;
    align-items: stretch;
    height: calc(46px * var(--g-ui, 1));
    pointer-events: auto;
    user-select: none;
}
.gandi-win-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: calc(44px * var(--g-ui, 1));
    height: 100%;
    padding: 0;
    color: var(--g-text-dim, #b8bec8);
    background: transparent;
    border: 0;
    border-radius: 0;
    cursor: pointer;
    transition: background-color 100ms, color 100ms;
}
html[data-boot-theme='light'] .gandi-win-btn { color: var(--g-text-dim, #4a5260); }
.gandi-win-btn:hover { color: var(--g-text, #ffffff); background: var(--g-hover, rgb(255 255 255 / 12%)); }
html[data-boot-theme='light'] .gandi-win-btn:hover { color: var(--g-text, #111418); background: var(--g-hover, rgb(0 0 0 / 8%)); }
.gandi-win-btn:focus-visible { outline: 2px solid var(--g-accent, #4c97ff); outline-offset: -2px; }
.gandi-win-btn.is-close:hover { color: #fff; background: #e81123; }
.gandi-win-btn.is-close:active { color: #fff; background: #c50f1f; }
html[data-desktop-frameless] .dock-maximised-head { padding-right: calc(144px * var(--g-ui, 1)); }
html[data-desktop-frameless] .stage-panel.is-fullscreen .stage-toolbar {
    padding-right: max(calc(144px * var(--g-ui, 1)), calc((100% - var(--stage-shown-w, 100%)) / 2 + 16px));
}
`;

export interface WindowChromeLabels {
    group: string;
    minimize: string;
    maximize: string;
    restore: string;
    close: string;
}

/** 编辑器的语言包还没到时先用中文（和编辑器的源语言一致）。 */
let labels: WindowChromeLabels = {group: '窗口控制', minimize: '最小化', maximize: '最大化', restore: '还原', close: '关闭'};
let isMax = false;
let syncLabels: (() => void) | null = null;
const maximizedListeners = new Set<(maximized: boolean) => void>();

const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** 编辑器起来后换成当前语言的提示文字。 */
export const setWindowChromeLabels = (next: WindowChromeLabels): void => {
    labels = next;
    syncLabels?.();
};

/** 最大化状态变了（按钮自己会换图标；宿主要告诉编辑器时用这个）。 */
export const onWindowMaximizedChanged = (handler: (maximized: boolean) => void): (() => void) => {
    maximizedListeners.add(handler);
    return () => { maximizedListeners.delete(handler); };
};

export const isWindowMaximized = (): boolean => isMax;

export const installWindowChrome = (): void => {
    if (!isTauri() || document.querySelector('.gandi-win-chrome')) return;

    const appWindow = getCurrentWindow();
    document.documentElement.dataset.desktopFrameless = '';

    const style = document.createElement('style');
    style.id = 'gandi-desktop-chrome-style';
    style.textContent = STYLE;
    document.head.appendChild(style);

    const chrome = document.createElement('div');
    chrome.className = 'gandi-win-chrome';
    chrome.setAttribute('role', 'group');

    const mkBtn = (cls: string, icon: string, onClick: () => void): HTMLButtonElement => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = cls;
        btn.innerHTML = icon;
        btn.addEventListener('click', e => {
            e.preventDefault();
            e.stopPropagation();
            onClick();
        });
        return btn;
    };

    const syncMax = async (): Promise<void> => {
        try {
            const next = await appWindow.isMaximized();
            if (next === isMax) return;
            isMax = next;
            maxBtn.innerHTML = next ? ICON_RESTORE : ICON_MAXIMIZE;
            syncLabels?.();
            for (const fn of [...maximizedListeners]) fn(next);
        } catch { /* ignore */ }
    };
    const toggleMaximize = (): void => {
        void appWindow.toggleMaximize().then(syncMax).catch(() => undefined);
    };

    const minBtn = mkBtn('gandi-win-btn', ICON_MINIMIZE, () => { void appWindow.minimize().catch(() => undefined); });
    const maxBtn = mkBtn('gandi-win-btn', ICON_MAXIMIZE, toggleMaximize);
    const closeBtn = mkBtn('gandi-win-btn is-close', ICON_CLOSE, () => { void appWindow.close().catch(() => undefined); });

    syncLabels = (): void => {
        chrome.setAttribute('aria-label', labels.group);
        const pairs: Array<[HTMLButtonElement, string]> = [
            [minBtn, labels.minimize],
            [maxBtn, isMax ? labels.restore : labels.maximize],
            [closeBtn, labels.close]
        ];
        for (const [btn, label] of pairs) {
            btn.title = label;
            btn.setAttribute('aria-label', label);
        }
    };
    syncLabels();

    chrome.append(minBtn, maxBtn, closeBtn);
    // 这个脚本可能在 <body> 解析完之前跑（模块脚本一般在之后，但不赌）。
    const mount = (): void => { document.body.appendChild(chrome); };
    if (document.body) mount();
    else document.addEventListener('DOMContentLoaded', mount, {once: true});

    void syncMax();
    void appWindow.onResized(() => { void syncMax(); });

    // 顶部一条（编辑器顶栏的高度；顶栏还没画出来时按 46px）的空白处按下：拖窗口，双击最大化。
    // 捕获阶段拦，加载遮罩、设置弹窗之类盖在上面时也照样能拖。
    const topBarHeight = (): number => {
        const bar = document.querySelector('.app-bar');
        const h = bar?.getBoundingClientRect().height ?? 0;
        if (h > 0) return h;
        const ui = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--g-ui')) || 1;
        return 46 * ui;
    };

    let suppressClickUntil = 0;
    window.addEventListener('mousedown', event => {
        if (event.button !== 0) return;
        if (event.clientY < 0 || event.clientY >= topBarHeight()) return;
        const target = event.target as HTMLElement | null;
        if (target?.closest(NON_DRAG_SELECTOR)) return;
        // 注意：单击拖动时不要 preventDefault()，否则主窗口刚从独立子窗口切回焦点时
        // WebView2 不会完成前台激活，会导致 Windows 上 startDragging() 静默失效。
        event.stopPropagation();
        suppressClickUntil = performance.now() + 450;
        if (event.detail === 2) {
            event.preventDefault();
            toggleMaximize();
        } else {
            void invoke('start_window_drag').catch(() => appWindow.startDragging().catch(() => undefined));
        }
    }, true);

    window.addEventListener('click', event => {
        if (performance.now() <= suppressClickUntil && event.clientY >= 0 && event.clientY < topBarHeight()) {
            const target = event.target as HTMLElement | null;
            if (!target?.closest(NON_DRAG_SELECTOR)) {
                event.preventDefault();
                event.stopPropagation();
            }
        }
    }, true);
};
