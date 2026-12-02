/**
 * 数据面板和 F3 调试信息之间的两条路。
 *
 * - **加到调试信息**：数据面板里点「加到调试信息」，发 `gandi3:debug-overlay-add`（window 上的
 *   CustomEvent，`detail` 是 {@link DebugOverlaySource}）。调试信息那边接住了就调
 *   `event.preventDefault()`，这边据此知道有没有人接 —— 没人接就提示一句，不静默吞掉。
 *   也可以用 {@link onAddToDebugOverlay} 订阅，效果一样。
 * - **在数据面板中查看**：反过来，调试信息（或别处）调 {@link revealInDataPanel}，数据面板打开并
 *   选中那一项。打开面板要停靠区的接口，由顶栏（ui/PluginBar）听 {@link onRevealInDataPanel} 去开。
 *
 * 两边只认这份描述，不 import 对方的模块。
 */

export interface DebugOverlaySource {
    /** 变量、列表、传感值（计时器 / 鼠标 / 回答）。 */
    kind: 'variable' | 'list' | 'sensor';
    /** 私有变量所在角色（本体）的 target id；舞台变量、场景变量、传感值是 null。 */
    targetId: string | null;
    /** 变量 id；传感值是 `'timer' | 'mouse' | 'answer'`。 */
    variableId: string;
    /** 舞台变量分「全局」和「仅本场景」；私有变量是 local。 */
    scope?: 'global' | 'scene' | 'local' | 'sensor';
    /**
     * 变量此刻所在的那张表的主人：私有变量同 targetId，舞台 / 场景变量是**编辑场景**舞台的 id
     * （多场景时不一定是前台舞台）。只是给接收方省一次查找，可能为空。
     */
    ownerId?: string | null;
    /** 运行名（可能带 `分类//`），只给显示用，认东西用 id。 */
    name?: string;
}

export const DEBUG_OVERLAY_ADD_EVENT = 'gandi3:debug-overlay-add';
export const DATA_PANEL_REVEAL_EVENT = 'gandi3:datapanel-reveal';

/**
 * 请调试信息把这一项加进去。返回有没有人接住（监听者调了 `preventDefault()`）。
 */
export const requestAddToDebugOverlay = (source: DebugOverlaySource): boolean => {
    const ev = new CustomEvent<DebugOverlaySource>(DEBUG_OVERLAY_ADD_EVENT, {detail: source, cancelable: true});
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
};

/**
 * 给调试信息用的订阅口：`fn` 返回 true 表示接住了。返回取消订阅的函数。
 */
export const onAddToDebugOverlay = (fn: (source: DebugOverlaySource) => boolean | void): (() => void) => {
    const listener = (ev: Event): void => {
        const detail = (ev as CustomEvent<DebugOverlaySource>).detail;
        if (detail && fn(detail) !== false) {
            ev.preventDefault();
        }
    };
    window.addEventListener(DEBUG_OVERLAY_ADD_EVENT, listener);
    return () => window.removeEventListener(DEBUG_OVERLAY_ADD_EVENT, listener);
};

/** 打开数据面板并选中这一项（找不到这一项就只打开面板）。 */
export const revealInDataPanel = (source: DebugOverlaySource): void => {
    window.dispatchEvent(new CustomEvent<DebugOverlaySource>(DATA_PANEL_REVEAL_EVENT, {detail: source}));
};

export const onRevealInDataPanel = (fn: (source: DebugOverlaySource) => void): (() => void) => {
    const listener = (ev: Event): void => {
        const detail = (ev as CustomEvent<DebugOverlaySource>).detail;
        if (detail) {
            fn(detail);
        }
    };
    window.addEventListener(DATA_PANEL_REVEAL_EVENT, listener);
    return () => window.removeEventListener(DATA_PANEL_REVEAL_EVENT, listener);
};
