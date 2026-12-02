import {useSyncExternalStore} from 'react';

/**
 * 收藏的扩展。
 *
 * 九十几个扩展里，一个人常用的通常就那么七八个，而每开一个新作品都得在库里
 * 重新找一遍。收藏是把这几个记在浏览器里：卡片角上点一下星，分类栏里多一个
 * 「收藏」丸子，下次直接从那里装。
 *
 * 记的是扩展 id，不是作品的一部分 —— 它是这个人的偏好，跟着浏览器走，和积木栏
 * 那套偏好（toolboxPrefs）一样落在 localStorage。只按 URL 添加的那种条目没有
 * 稳定的 id，收不了，卡片上也不给星。
 */

const KEY = 'gandi3.extensionFavorites';

const read = (): string[] => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (!raw) {
            return [];
        }
        const saved = JSON.parse(raw);
        return Array.isArray(saved) ? saved.filter(id => typeof id === 'string') : [];
    } catch {
        return [];
    }
};

/*
 * 不可变地换整个数组：useSyncExternalStore 靠引用相等判断有没有变，原地 push
 * 的话组件不会重画。
 */
let favorites: readonly string[] = read();

const listeners = new Set<() => void>();

const onFavoritesChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

const getFavorites = (): readonly string[] => favorites;

const write = (next: readonly string[]): void => {
    favorites = next;
    try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
        // 满了或是隐私模式：这一次会话里还是照收藏的算。
    }
    for (const fn of listeners) {
        fn();
    }
};

export const isFavorite = (id: string): boolean => !!id && favorites.includes(id);

export const toggleFavorite = (id: string): void => {
    if (!id) {
        return;
    }
    write(isFavorite(id)
        ? favorites.filter(now => now !== id)
        // 新收的放前面，「收藏」一栏里最近收的在最前。
        : [id, ...favorites]);
};

/** 收藏的扩展 id，最近收藏的在前。每次改动都换一个新数组。 */
export const useFavorites = (): readonly string[] =>
    useSyncExternalStore(onFavoritesChanged, getFavorites);
