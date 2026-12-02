/**
 * 最近打开过的文件，Ctrl+P 里排在前面。存 localStorage，一条是 `角色id 文件id`
 * （代码文件没有角色，前半是空串）。
 */

const RECENT_KEY = 'gandi.recentFiles';
const RECENT_MAX = 20;

/** 最近打开过的，新的在前，每条是 `targetId fileId`。 */
export const readRecent = (): string[] => {
    try {
        const stored = JSON.parse(window.localStorage.getItem(RECENT_KEY) ?? '[]');
        return Array.isArray(stored) ? stored.filter(x => typeof x === 'string') : [];
    } catch {
        return [];
    }
};

export const noteOpened = (targetId: string, fileId: string): void => {
    const key = `${targetId} ${fileId}`;
    const next = [key, ...readRecent().filter(x => x !== key)].slice(0, RECENT_MAX);
    try {
        window.localStorage.setItem(RECENT_KEY, JSON.stringify(next));
    } catch {
        // 存不进去只是少一条「最近」，不该打断打开文件。
    }
};
