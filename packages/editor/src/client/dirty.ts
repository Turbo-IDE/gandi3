/*
 * 作品自上次装载 / 保存以来有没有改过。
 *
 * 按版本号记而不是一个布尔：保存是异步的，快照拍下之后、宿主回执之前用户还可能接着改。
 * 回执到了只把「拍快照那一刻的版本」记成已保存，之后的改动仍算没存。
 */
export type SaveState = 'saved' | 'saving' | 'unsaved';

export interface DirtyTracker {
    bump: () => void;
    /** 拍快照那一刻调，返回这份快照对应的版本。 */
    mark: () => number;
    saved: (version: number) => void;
    /** 装载完一份作品：当前状态就是基线。 */
    reset: () => void;
    isDirty: () => boolean;
    /** 保存开始 / 结束（成功失败都要调 end）。 */
    beginSave: () => void;
    endSave: () => void;
    /** 顶栏的保存状态：正在存 > 有改动没存 > 已存。 */
    state: () => SaveState;
    subscribe: (listener: () => void) => () => void;
}

export const createDirtyTracker = (): DirtyTracker => {
    let version = 0;
    let savedVersion = 0;
    let saving = 0;
    const listeners = new Set<() => void>();
    let last: SaveState = 'saved';
    const compute = (): SaveState => saving > 0 ? 'saving' : version !== savedVersion ? 'unsaved' : 'saved';
    // 作品一改就会来一串 PROJECT_CHANGED；状态没变就不打扰订阅者。
    const notify = (): void => {
        const next = compute();
        if (next === last) return;
        last = next;
        listeners.forEach(fn => fn());
    };
    return {
        bump: () => { version++; notify(); },
        mark: () => version,
        saved: at => { savedVersion = Math.max(savedVersion, at); notify(); },
        reset: () => { savedVersion = version; notify(); },
        isDirty: () => version !== savedVersion,
        beginSave: () => { saving++; notify(); },
        endSave: () => { saving = Math.max(0, saving - 1); notify(); },
        state: () => last,
        subscribe: listener => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        }
    };
};
