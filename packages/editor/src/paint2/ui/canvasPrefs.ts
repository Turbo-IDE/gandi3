import {useSyncExternalStore} from 'react';
import {useTheme} from '@/theme';

/**
 * 画布自己的显示偏好：亮/暗底色，以及显不显示舞台边界。
 *
 * 跟应用主题分开的原因很直接：画白色图形时深色画布上什么都看不见，画深色图形
 * 时反过来。所以这两个开关不进作品、也不跟着应用主题走，只是这台机器上这个人
 * 的习惯，存 localStorage。
 *
 * 用 useSyncExternalStore 而不是 context：读它的地方（工具条上的按钮、画布、
 * 覆盖层）分散在几层组件里，中间还隔着 memo 过的回调，穿一路 props 下去比一个
 * 十几行的外部存储麻烦得多。
 */

const THEME_KEY = 'paint2.canvasTheme';
const STAGE_KEY = 'paint2.stageFrame';

const listeners = new Set<() => void>();

const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

const read = (key: string): string | null => {
    try {
        return localStorage.getItem(key);
    } catch {
        // 隐私模式下读不到就当没设过，功能照常，只是记不住。
        return null;
    }
};

const write = (key: string, value: string): void => {
    try {
        localStorage.setItem(key, value);
    } catch {
        /* 记不住也不该让开关点不动。 */
    }
    listeners.forEach(fn => fn());
};

export type CanvasTheme = 'light' | 'dark';

/** 'auto' 表示还没选过，那就跟着应用主题。 */
const themeSnapshot = (): string => read(THEME_KEY) ?? 'auto';
const stageSnapshot = (): string => read(STAGE_KEY) ?? '1';

export interface CanvasThemePref {
    theme: CanvasTheme;
    /** 还没自己选过，正跟着应用主题。 */
    auto: boolean;
    toggle: () => void;
}

export const useCanvasTheme = (): CanvasThemePref => {
    const app = useTheme();
    const stored = useSyncExternalStore(subscribe, themeSnapshot, themeSnapshot);
    const auto = stored !== 'light' && stored !== 'dark';
    const theme: CanvasTheme = auto
        ? (app === 'light' ? 'light' : 'dark')
        : (stored as CanvasTheme);
    return {
        theme,
        auto,
        // 从「跟随」翻的第一下，翻的是眼下看到的那个，所以结果总是符合预期。
        toggle: () => write(THEME_KEY, theme === 'light' ? 'dark' : 'light')
    };
};

export interface StageFramePref {
    shown: boolean;
    toggle: () => void;
}

export const useStageFrame = (): StageFramePref => {
    const stored = useSyncExternalStore(subscribe, stageSnapshot, stageSnapshot);
    const shown = stored !== '0';
    return {shown, toggle: () => write(STAGE_KEY, shown ? '0' : '1')};
};

/**
 * 标尺和捕捉。
 *
 * 跟上面两个同一套：都是「眼前这块画布怎么用」，不进作品、不跟应用主题，只记在
 * 这台机器上。
 */
const RULERS_KEY = 'paint2.rulers';
const SNAP_KEY = 'paint2.snap';

/*
 * 捕捉默认开着，标尺默认关着。
 *
 * 两者帮忙的方式不一样：捕捉是在你已经在做的动作上帮一把，不占地方也不用学；标尺
 * 是一直杵在那儿的一圈刻度，画布要让出 18px，而大多数人画造型时并不需要读坐标。
 * 要读的时候点一下就有。
 */
const rulersSnapshot = (): string => read(RULERS_KEY) ?? '0';
const snapSnapshot = (): string => read(SNAP_KEY) ?? '1';

export interface TogglePref {
    on: boolean;
    toggle: () => void;
}

export const useRulers = (): TogglePref => {
    const stored = useSyncExternalStore(subscribe, rulersSnapshot, rulersSnapshot);
    const on = stored !== '0';
    return {on, toggle: () => write(RULERS_KEY, on ? '0' : '1')};
};

export const useSnapping = (): TogglePref => {
    const stored = useSyncExternalStore(subscribe, snapSnapshot, snapSnapshot);
    const on = stored !== '0';
    return {on, toggle: () => write(SNAP_KEY, on ? '0' : '1')};
};

/**
 * 框选怎么算选中：默认「碰到就算」。
 *
 * 跟积木工作区那边统一。一个编辑器里两套框选规则，每次拉框前都得先想一下自己在
 * 哪一边，这正是用户说的「很迷惑」。专业绘图工具（Illustrator）默认是「完全包住
 * 才算」，那条在密集的图里横着拉一道不会把半张图卷走 —— 所以留成一个开关，需要
 * 的人自己换回去，而不是替所有人定死。
 *
 * `Alt` 永远是「这一下用另一套」：默认碰到就算时按住 Alt 要求完全包住，换成完全
 * 包住之后按住 Alt 变成碰到就算。不管怎么设，Alt 的含义只有一个，不用记两套。
 */
const BAND_KEY = 'paint2.bandTouching';

const bandSnapshot = (): string => read(BAND_KEY) ?? '1';

/**
 * 框选是不是「碰到就算」。
 *
 * 指针事件里直接读这一个，不走 React：判定发生在 useEditor 的手势里，为它把一个
 * 布尔值从组件穿下去不值当，而且拉框中途设置也不该变。
 */
export const bandTouching = (): boolean => bandSnapshot() !== '0';

export const useBandTouching = (): TogglePref => {
    const stored = useSyncExternalStore(subscribe, bandSnapshot, bandSnapshot);
    const on = stored !== '0';
    return {on, toggle: () => write(BAND_KEY, on ? '0' : '1')};
};
