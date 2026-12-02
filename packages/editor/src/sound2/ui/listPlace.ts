/**
 * 声音列表停在哪一层（文件夹路径，空串是最外层），按角色记。
 *
 * 放在模块里，不放在列表组件里：进编辑器时列表整个卸掉，切页签时连外壳一起卸掉（声音面板不常驻）。
 * 放在组件里的话一回来就只剩最外层，返回声音库、点编辑器路径里的文件夹都回不到原来那一层。
 */

const places = new Map<string, string>();
const listeners = new Set<() => void>();

export const onListPlaceChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const listPlaceOf = (targetId: string | null | undefined): string =>
    (targetId && places.get(targetId)) || '';

export const setListPlace = (targetId: string | null | undefined, path: string): void => {
    if (!targetId || listPlaceOf(targetId) === path) {
        return;
    }
    places.set(targetId, path);
    for (const fn of listeners) {
        fn();
    }
};
