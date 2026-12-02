import {useSyncExternalStore} from 'react';

/**
 * 资源面板的使用习惯：筛哪一类、只看未使用、怎么排、网格还是列表。
 *
 * 这是「这个人习惯怎么看」，不是作品的内容，所以存 localStorage、跨作品跨会话都
 * 留着，不进 VM（写进作品会把它标成已修改）。照 `paint/panelPrefs.ts` 的做法：KEY +
 * 逐项兜底的 read + 模块级快照 + useSyncExternalStore。
 *
 * 选中 / 滚动 / 折叠集合不在这里 —— 那些是这一轮编辑的临时状态，见 session.ts。文件夹的
 * 折叠尤其不能进这儿：它记的是路径，换个作品那些路径根本不存在。
 */

const KEY = 'gandi3.library';

export type LibraryFilter = 'all' | 'image' | 'sound' | 'script' | 'particle' | 'file';
export type LibrarySort = 'name' | 'type' | 'uses';
export type LibraryView = 'grid' | 'list';

export interface LibraryPrefs {
    filter: LibraryFilter;
    unusedOnly: boolean;
    sort: LibrarySort;
    view: LibraryView;
}

const DEFAULTS: LibraryPrefs = {filter: 'all', unusedOnly: false, sort: 'name', view: 'grid'};

const FILTERS: LibraryFilter[] = ['all', 'image', 'sound', 'script', 'particle', 'file'];
const SORTS: LibrarySort[] = ['name', 'type', 'uses'];
const VIEWS: LibraryView[] = ['grid', 'list'];

const read = (): LibraryPrefs => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (raw === null) {
            return {...DEFAULTS};
        }
        const got = JSON.parse(raw) as Partial<LibraryPrefs>;
        // 逐项校验：存档里的值不认识（旧版本、手改）就退回默认，别把面板炸掉。
        return {
            filter: FILTERS.includes(got.filter as LibraryFilter) ? got.filter as LibraryFilter : DEFAULTS.filter,
            unusedOnly: typeof got.unusedOnly === 'boolean' ? got.unusedOnly : DEFAULTS.unusedOnly,
            sort: SORTS.includes(got.sort as LibrarySort) ? got.sort as LibrarySort : DEFAULTS.sort,
            view: VIEWS.includes(got.view as LibraryView) ? got.view as LibraryView : DEFAULTS.view
        };
    } catch {
        // 隐私模式 / 存储被禁 / 坏 JSON：记不住而已。
        return {...DEFAULTS};
    }
};

/*
 * 缓存一份快照：useSyncExternalStore 要求同样的状态返回同一个对象，每次现读现
 * parse 会被 React 当成一直在变。
 */
let snapshot: LibraryPrefs = read();
const listeners = new Set<() => void>();

export const getLibraryPrefs = (): LibraryPrefs => snapshot;

const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const useLibraryPrefs = (): LibraryPrefs => useSyncExternalStore(subscribe, getLibraryPrefs);

export const setLibraryPref = <K extends keyof LibraryPrefs>(key: K, value: LibraryPrefs[K]): void => {
    if (snapshot[key] === value) {
        return;
    }
    snapshot = {...snapshot, [key]: value};
    try {
        window.localStorage.setItem(KEY, JSON.stringify(snapshot));
    } catch {
        // 写不进去就只在这次会话里生效。
    }
    for (const fn of listeners) {
        fn();
    }
};
