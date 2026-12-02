/**
 * 舞台是不是借出去了（见 stageLease.ts）。
 *
 * 单独一个不依赖任何东西的小模块：停靠布局要读它（借出去时舞台浮窗收起来，那扇窗里
 * 只剩一句话，没必要压在编辑器上），而 stageLease 依赖引擎和画中画 —— 布局直接 import
 * 那边会成环。和 pipState 一个道理。
 */

let leased = false;
const listeners = new Set<(on: boolean) => void>();

export const isLeased = (): boolean => leased;

export const onLeaseChanged = (fn: (on: boolean) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** 只有 stageLease 该调它。 */
export const setLeased = (on: boolean): void => {
    if (leased === on) {
        return;
    }
    leased = on;
    for (const fn of listeners) {
        fn(leased);
    }
};

/*
 * 平时借着舞台的那一页（地图页）在作品跑起来时把舞台还了回来。舞台浮窗在那一页上默认收着
 * （平时那一页的画布就是舞台），这时候要出来，不然游戏在哪儿都看不见。
 */
let handedBack = false;

export const isHandedBack = (): boolean => handedBack;

export const setHandedBack = (on: boolean): void => {
    if (handedBack === on) {
        return;
    }
    handedBack = on;
    for (const fn of listeners) {
        fn(leased);
    }
};
