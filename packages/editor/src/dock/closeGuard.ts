/**
 * 关面板之前的最后一道闸。
 *
 * 媒体文件的改动不自动写回（见 design：文件源要明确保存），所以关掉造型/声音面板
 * 等于把手上的编辑丢了 —— 得先问一声。可这个"问"只有媒体层知道，dock 本身不该认识
 * GIF、波形这些东西，所以反过来：媒体层往这儿挂一个闸，dock 关面板前挨个问一遍。
 *
 * 放一个只有 `Set` 的小模块而不是塞进 DockContext，是为了别把 `dock → files →
 * followView → dock` 那条圈闭上；这里一个 import 都没有。
 */

type Guard = (panelId: string) => boolean;

const guards = new Set<Guard>();

/** 返回 false 就不关了。返回的函数用来摘闸（编辑器卸载时）。 */
export const registerPanelCloseGuard = (guard: Guard): (() => void) => {
    guards.add(guard);
    return () => {
        guards.delete(guard);
    };
};

export const canClosePanel = (panelId: string): boolean => {
    for (const guard of guards) {
        if (!guard(panelId)) {
            return false;
        }
    }
    return true;
};
