import type {DirtyTracker} from './dirty';

/** 宿主负责自己的离开策略；没有宿主时由浏览器保护未保存作品。 */
export const installBrowserLeaveGuard = (
    tracker: DirtyTracker, flush: () => void, target: Window = window,
    pending: () => boolean = () => false
): (() => void) => {
    const beforeUnload = (event: BeforeUnloadEvent): void => {
        // 防抖中的代码/造型也算修改，先让它们写回再询问改动状态。
        // 先记下尚未写回的编辑，异步位图写回可能还没发 PROJECT_CHANGED。
        const hadPending = pending();
        flush();
        if (!tracker.isDirty() && !hadPending && !pending()) return;
        event.preventDefault();
        // 各浏览器仍要求 returnValue；提示文字由浏览器统一提供。
        event.returnValue = '';
    };
    target.addEventListener('beforeunload', beforeUnload);
    return () => target.removeEventListener('beforeunload', beforeUnload);
};
