import {useSyncExternalStore} from 'react';
import {onThemeApplied, themeRevision} from './themes/apply';
import type {ThemeBase} from './themes/model';
import {currentTheme, initThemes, selectBase, subscribeThemes} from './themes/store';

/**
 * 主题的门面：老接口一个不少，底下换成了 themes/ 里那套。
 *
 * 「主题名」现在只剩深浅两个 base —— 一套自定义主题是深色的还是浅色的。真正的
 * 颜色由 themes/store 里当前那套主题决定，引擎把它写成根元素上的 `--g-*` 变量，
 * theme.css 和所有画布、Blockly 都从那里读。要读具体颜色别按名字猜，读令牌。
 */

export type ThemeName = ThemeBase;

/** 当前主题是深色底还是浅色底。 */
export const getTheme = (): ThemeName => currentTheme().base;

/** 切到内置的深色 / 浅色。 */
export const setTheme = (theme: ThemeName): void => selectBase(theme);

/** 第一帧之前把当前主题画上去，免得先闪一下默认的。 */
export const initTheme = (): void => initThemes();

const baseSnapshot = (): ThemeName => currentTheme().base;

export const useTheme = (): ThemeName => useSyncExternalStore(subscribeThemes, baseSnapshot, baseSnapshot);

const subscribeRevision = (fn: () => void): (() => void) => onThemeApplied(fn);

/**
 * 每应用一次主题加一。画布、Blockly 这些读不到 CSS 变量的东西按它重画、按它
 * 让缓存失效。
 */
export const useThemeRevision = (): number =>
    useSyncExternalStore(subscribeRevision, themeRevision, themeRevision);

export {onThemeApplied, themeRevision} from './themes/apply';
