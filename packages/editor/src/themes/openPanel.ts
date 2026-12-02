import type {DockApi} from '@/dock/DockContext';
import {panelId} from '@/panels/registry';

/**
 * 把主题工作室拿到眼前来：没开就以悬浮窗打开，开着就调到前面。
 *
 * 跟场景面板一个做法（scenes/managePanel）：用 openAt 而不是 float，用户拖过、
 * 拉大过的位置尺寸才记得住。初值窄高：它是一列设置，不需要宽；高一点少滚动。
 * 落在触发它那颗按钮的右下方，不压住中间的工作区。
 */
const FIRST_TIME = {width: 460, height: 700};

/** 设置对话框在 dock 外面够不着 dock，发这个事件让顶栏的主题菜单代开。 */
export const OPEN_THEME_STUDIO_EVENT = 'gandi3:open-theme-studio';

export const requestThemeStudio = (): void => {
    window.dispatchEvent(new CustomEvent(OPEN_THEME_STUDIO_EVENT));
};

export const openThemePanel = (dock: DockApi, anchor?: DOMRect | null): void => {
    const id = panelId('theme');
    const width = Math.min(FIRST_TIME.width, window.innerWidth - 24);
    const height = Math.min(FIRST_TIME.height, window.innerHeight - 100);
    const right = anchor?.right ?? window.innerWidth - 12;
    dock.openAt(id, {
        x: Math.max(12, Math.min(right - width, window.innerWidth - width - 12)),
        y: (anchor?.bottom ?? 54) + 8,
        width,
        height
    });
    dock.activate(id);
    const win = dock.layout.floating.find(w => w.panels.includes(id));
    if (win) {
        dock.raiseFloating(win.id);
    }
};
