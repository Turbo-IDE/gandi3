import {useSyncExternalStore} from 'react';

/**
 * 装配面板此刻在看的是哪一类页，给停靠层的舞台浮窗用（dock/floatContext.ts 的 groupContextKind）。
 *
 * 舞台浮窗按「底下那一组的页签是什么」决定大小：装配是小窗。可装配里的「粒子效果」页有自己的预览，
 * 舞台小窗只会压住右栏，要像原来独立的「粒子」页签那样收起。页签的种类还是 rig，所以由装配报一声。
 * 不依赖别的模块：停靠层也引它。
 */

let view = '';
const listeners = new Set<() => void>();

/** 装配翻到某页时报：'particles' 是粒子效果页，空串是别的页。 */
export const setRigView = (next: string): void => {
    if (view === next) {
        return;
    }
    view = next;
    for (const fn of listeners) {
        fn();
    }
};

export const getRigView = (): string => view;

export const useRigView = (): string => useSyncExternalStore(
    fn => {
        listeners.add(fn);
        return () => listeners.delete(fn);
    },
    getRigView
);
