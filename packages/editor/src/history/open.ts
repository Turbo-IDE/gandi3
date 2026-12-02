/*
 * 从别处（文件菜单、出错页）打开版本历史面板。面板开在哪由顶栏那颗按钮的逻辑决定（ui/PluginBar），
 * 这里只是喊一声。
 */
const listeners = new Set<() => void>();

export const onOpenHistory = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const openHistory = (): void => {
    for (const fn of [...listeners]) fn();
};
