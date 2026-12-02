/**
 * 布局临时锁定：协作里"跟随某人"时，布局换成对方的，自己不能动（拖面板、分栏、开关窗口），
 * 面板里的内容照常能编辑。取消跟随时还原成跟随前自己的布局。
 *
 * 锁定期间 DockProvider：
 *  - 不把布局存进 localStorage（那是别人的布局，不能盖掉自己的存档）；
 *  - 拒绝一切改布局的操作（拖放、分栏、开关、最大化……），只有 `applyLayout` 能换（跟随中
 *    对方的布局变了，由协作那边推进来）。
 */

let locked: {reason: string} | null = null;
const listeners = new Set<() => void>();

export const setLayoutLock = (lock: {reason: string} | null): void => {
    locked = lock;
    listeners.forEach(fn => fn());
};

export const layoutLock = (): {reason: string} | null => locked;

export const onLayoutLock = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};
