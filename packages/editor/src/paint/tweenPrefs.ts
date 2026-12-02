import {useSyncExternalStore} from 'react';
import {DEFAULT_TWEEN, TweenOptions} from '@/paint2/model/tween';
import type {Ease} from './tweenFrames';

/**
 * 补间设置：怎么补、补几张、补出来的帧叫什么。
 *
 * 跟 canvasPrefs 一个道理，这是「这个人做动画的习惯」，不是作品的内容 —— 存进造型
 * 会把作品标成已修改，换个人打开还得按别人的习惯补一遍。所以走 localStorage。
 *
 * 存成一个整块 JSON 而不是一项一个键：这些参数是一起用的，读的地方（设置面板、补间
 * 按钮）也是一起读，拆开只会让「加一项」变成改四处。
 */

const KEY = 'paint2.tween';

/**
 * 补间帧叫什么。
 *
 * 归属写在名字里而不是只写在文件夹上：序列帧的格子只显示名字那一段（文件夹太长，
 * 挤在 72px 里什么都看不清），所以一组补间在格子上会显示成光秃秃的 `1 2 3`，和
 * 旁边原始帧的编号混在一起分不清谁是谁。
 */
export type Naming =
    /** 带上起始帧：`跑-1`、`跑-2`。 */
    | 'source'
    /** 只有序号：`1`、`2`。文件夹已经写了归属，够用就选它。 */
    | 'number'
    /** 统一叫「补间」，VM 会自己加序号。 */
    | 'fixed';

export interface TweenPrefs extends TweenOptions {
    /** 插几张。 */
    count: number;
    ease: Ease;
    naming: Naming;
}

export const DEFAULT_PREFS: TweenPrefs = {
    ...DEFAULT_TWEEN,
    count: 3,
    ease: 'linear',
    naming: 'source'
};

const listeners = new Set<() => void>();

const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/*
 * 快照要是同一个对象，否则 useSyncExternalStore 每次读到新对象就认为变了，无限重渲染。
 * 所以解析结果缓存在这儿，只有 write 才换掉它。
 */
let cached: TweenPrefs | null = null;

const load = (): TweenPrefs => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (raw === null) {
            return DEFAULT_PREFS;
        }
        // 存过的旧版本可能缺字段（这个结构还会长），缺的按默认补上。
        return {...DEFAULT_PREFS, ...JSON.parse(raw) as Partial<TweenPrefs>};
    } catch {
        // 隐私模式 / 坏 JSON：用默认值，功能照常，只是记不住。
        return DEFAULT_PREFS;
    }
};

const snapshot = (): TweenPrefs => {
    if (cached === null) {
        cached = load();
    }
    return cached;
};

export const setTweenPrefs = (patch: Partial<TweenPrefs>): void => {
    cached = {...snapshot(), ...patch};
    try {
        window.localStorage.setItem(KEY, JSON.stringify(cached));
    } catch {
        /* 记不住也不该让开关点不动。 */
    }
    listeners.forEach(fn => fn());
};

export const resetTweenPrefs = (): void => setTweenPrefs(DEFAULT_PREFS);

export const useTweenPrefs = (): TweenPrefs =>
    useSyncExternalStore(subscribe, snapshot, snapshot);
