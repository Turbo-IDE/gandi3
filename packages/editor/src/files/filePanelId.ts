/**
 * 钉住的文件窗口的面板 id：`file#<文件 id>`。
 *
 * 单独成一个不依赖 React 的小文件：面板注册表（panels/registry）、文件窗口的状态（followView）、
 * 布局迁移都要认它，而注册表自己牵着一大串组件，被它们反过来引用会绕成环。
 * 文件 id 全作品唯一，所以不带 `@角色`。
 */
export const FILE_PANEL_PREFIX = 'file#';

export const filePanelId = (fileId: string): string => `${FILE_PANEL_PREFIX}${fileId}`;

/** `file#abc` -> `abc`；不是文件窗口的 id 给 null。 */
export const fileIdOfPanel = (panel: string): string | null =>
    (panel.startsWith(FILE_PANEL_PREFIX) && panel.length > FILE_PANEL_PREFIX.length
        ? panel.slice(FILE_PANEL_PREFIX.length)
        : null);
