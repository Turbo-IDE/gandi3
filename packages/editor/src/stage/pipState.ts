/**
 * 舞台是不是在画中画里。
 *
 * 单独一个不依赖任何东西的小模块：`stageInput` 要读它（画中画里不让拖角色），而
 * `pictureInPicture` 又要用 `stageInput` 的键盘接管 —— 两边直接互相 import 会成环。
 */

let active = false;
const listeners = new Set<(on: boolean) => void>();

/** 现在是不是在画中画里。 */
export const isActive = (): boolean => active;

/** 订阅开关。 */
export const onChanged = (fn: (on: boolean) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** 只有 pictureInPicture 该调它。 */
export const setActive = (on: boolean): void => {
    if (active === on) {
        return;
    }
    active = on;
    for (const fn of listeners) {
        fn(active);
    }
};
