/**
 * 引导什么时候出现。
 *
 * 开关是 App 的局部状态，设置页够不着，所以和 ui/openSettings 一样走一个事件。
 */

const SEEN_KEY = 'gandi3.tourSeen';
/** 比这窄就不自动弹：手机上圈不出什么，卡片还会盖住被圈的东西。设置里仍可手动打开。 */
const MIN_WIDTH = 720;

const listeners = new Set<() => void>();

/**
 * 这一次打开要不要自动弹。
 *
 * 地址带 ?tour 总是弹，方便预览。自动化浏览器不弹：探针都是干净的配置目录，每次都算
 * 第一次来，一层遮罩会让它们的点击全部落空。读不了 localStorage 的（隐私模式）也不弹，
 * 否则每次打开都弹一遍。
 */
export const shouldShowTour = (): boolean => {
    if (new URLSearchParams(window.location.search).has('tour')) {
        return true;
    }
    if (navigator.webdriver || window.innerWidth < MIN_WIDTH) {
        return false;
    }
    try {
        return !localStorage.getItem(SEEN_KEY);
    } catch {
        return false;
    }
};

/** 看完和跳过都算看过：跳过的人不想再被问一次。 */
export const markTourSeen = (): void => {
    try {
        localStorage.setItem(SEEN_KEY, '1');
    } catch {
        // 记不住也不影响使用
    }
};

export const openTour = (): void => {
    for (const fn of [...listeners]) {
        fn();
    }
};

export const onOpenTour = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
