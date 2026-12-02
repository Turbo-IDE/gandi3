/*
 * 「播放时画面跟着播放头走」这个开关。
 *
 * 单独一个文件，因为它有三个互不相识的用户：走带条上那个按钮、编曲台、卷帘。
 * 走带条不认识那两个视图（它连自己画什么工具都是外面 portal 进来的），视图
 * 之间更不相互认识 —— 塞进 `TransportState` 又不对，它不是走带的状态，走带
 * 根本不知道屏幕上有没有画面这回事。
 *
 * 记在 localStorage 里：这是"我喜欢怎么看"，不是某一份工程的属性。换一首曲子
 * 还要再点一次的开关等于没有。
 *
 * ## 为什么是翻页不是居中
 *
 * 跟随有两种做法：播放头钉在屏幕中间、画面连续地滑（居中），或者播放头走到
 * 右边缘就整屏翻一页（翻页）。这里做的是翻页。
 *
 * 居中要求**每一帧**都改视图的横向范围，而横向范围一变，编曲台的三张画布
 * （网格、片段、覆盖层）全要重画，卷帘同理 —— 那正是这一轮性能工作刚从每帧
 * 里搬走的东西。翻页每屏只动一次，代价是一次普通的重渲染。
 *
 * 而且连续滑动的画面本身也不好读：音符在动、格子在动，眼睛没有可以钉住的
 * 参照物。绝大多数编曲软件默认也是翻页。
 */

import {useEffect, useState} from 'react';

/** 播放头走到可见范围的这个比例就翻页。留一成余量，不要贴着右边缘才翻。 */
export const FOLLOW_EDGE = 0.9;

/** 翻页之后播放头落在这个比例上 —— 左边留一点，好看清刚过去的那一小段。 */
export const FOLLOW_LAND = 0.1;

const KEY = 'sound2.follow';

/** 默认开。跟着播放走是听一遍时想要的默认，要盯着某一处的人自己关掉。 */
const DEFAULT = true;

const listeners = new Set<(on: boolean) => void>();

let on = ((): boolean => {
    try {
        const saved = localStorage.getItem(KEY);
        return saved === null ? DEFAULT : saved === '1';
    } catch {
        /* 隐私模式。读不到就用默认值，不值得报错。 */
        return DEFAULT;
    }
})();

/** 现在跟不跟随。 */
export const following = (): boolean => on;

/** 改这个开关，并告诉所有订阅者。 */
export const setFollowing = (next: boolean): void => {
    if (next === on) {
        return;
    }
    on = next;
    try {
        localStorage.setItem(KEY, next ? '1' : '0');
    } catch {
        /* 记不住只是下次要再点一下。 */
    }
    for (const fn of listeners) {
        fn(next);
    }
};

/** 订阅开关的变化，返回退订。 */
export const onFollowChange = (fn: (on: boolean) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/**
 * 要把这个开关画出来的组件（走带条那个按钮）用它。
 *
 * 视图不用它 —— 它们在 rAF 回调里读 `following()` 现值就行，为一个开关多一次
 * 重渲染没必要。
 */
export const useFollowing = (): boolean => {
    const [value, setValue] = useState(on);
    useEffect(() => onFollowChange(setValue), []);
    return value;
};

/**
 * 翻页滑过去，不是一下子跳过去（反馈 #365）。
 *
 * 一下子跳的那一帧里，所有音符、小节线同时换了位置，眼睛没有任何东西可以跟 ——
 * 触屏上又没有悬停、没有滚轮，新手根本看不出「刚才那段去哪了」。滑过去的那一小段
 * 时间里内容是连着走的，看得出是整页往左挪了一屏。
 *
 * 只滑这 {@link GLIDE_MS} 毫秒：这期间每帧改一次横向范围、各画布重画（上面那段说的
 * 代价），平时仍是一屏只动一次。系统要求减少动效、或者设置里把动效关了，就照旧直接跳。
 */
export const GLIDE_MS = 320;

const motionScale = (): number => {
    if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) {
        return 0;
    }
    const n = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--g-motion'));
    return Number.isFinite(n) ? n : 1;
};

type Span = {from: number; to: number};

/**
 * 一个视图一份。`to(from, target)` 从 `from` 滑到 `target`，每帧把中间值交给 `apply`（它返回
 * 修过的范围就按修过的记）；给了 `current` 就每帧比一比，范围被别人改了（人在拖）就停下。
 * 滑的途中 `busy` 为真，跟随的检查这时候别再算一次（中途的范围会让它以为又该翻了）。
 */
export const createGlide = (apply: (span: Span) => Span | void, current?: () => Span): {
    to: (from: Span, target: Span) => void;
    readonly busy: boolean;
    cancel: () => void;
} => {
    let raf = 0;
    let last: Span | null = null;
    const cancel = (): void => {
        if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
        }
    };
    return {
        to(from, target) {
            cancel();
            const ms = GLIDE_MS * motionScale();
            if (ms <= 0) {
                apply(target);
                return;
            }
            const start = performance.now();
            last = null;
            const step = (now: number): void => {
                // 滑的途中人自己拖了滚动条、滚了滚轮：听人的，不再往回拽。
                const seen = current?.();
                if (last && seen && (Math.abs(seen.from - last.from) > 1e-6 || Math.abs(seen.to - last.to) > 1e-6)) {
                    raf = 0;
                    return;
                }
                const t = Math.min(1, (now - start) / ms);
                // 先快后慢：起步就看得出在动，停下时稳稳落住。
                const k = 1 - Math.pow(1 - t, 3);
                const mid = t >= 1 ? target : {
                    from: from.from + ((target.from - from.from) * k),
                    to: from.to + ((target.to - from.to) * k)
                };
                // apply 可以把范围再修一修（卷帘要夹在片段里），记下真正落下去的那份。
                last = apply(mid) ?? mid;
                raf = t >= 1 ? 0 : requestAnimationFrame(step);
            };
            raf = requestAnimationFrame(step);
        },
        get busy() {
            return raf !== 0;
        },
        cancel
    };
};

/**
 * 前后翻一屏（编曲台、卷帘浮条上的那两颗钮）：往前不越过开头，往后不封顶。
 * 留一成重叠，翻过去还看得见刚才那一屏的末尾。
 */
export const pageSpan = (span: Span, dir: -1 | 1): Span => {
    const width = span.to - span.from;
    const from = Math.max(0, span.from + (dir * width * (1 - FOLLOW_LAND)));
    return {from, to: from + width};
};

/**
 * 播放头到了哪儿就该翻页 —— 算出新的可见范围，不用翻就返回 `null`。
 *
 * 编曲台和卷帘共用这一份：两边的横轴是同一套 `{from, to}`（同一个 `view`
 * 模型），跟随的规矩也该是同一套，不然在两个视图之间来回切会觉得画面行为
 * 变了。
 *
 * 往回跳（点了标尺、循环区绕回开头）也算：播放头跑到可见范围左边去了，
 * 一样要把画面拉过去，只是落点在左边一成的位置而不是右边。
 */
export const followSpan = (
    span: {from: number; to: number}, head: number
): {from: number; to: number} | null => {
    const width = span.to - span.from;
    if (width <= 0) {
        return null;
    }
    if (head >= span.from && head < span.from + (width * FOLLOW_EDGE)) {
        return null;
    }
    const from = Math.max(0, head - (width * FOLLOW_LAND));
    if (Math.abs(from - span.from) < 1e-6) {
        return null;
    }
    return {from, to: from + width};
};
