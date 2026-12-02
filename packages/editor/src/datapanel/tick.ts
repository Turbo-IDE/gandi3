/**
 * 取值的节拍和分片任务。
 *
 * 值的刷新**不跟 VM 的事件走**：`targetsUpdate` 每帧一次、而且不报变量。面板自己每 100ms 敲一下，
 * 看得见的那几行各自读一次值，变了才 setState —— 一秒最多十次，没变的行一次都不重画。
 * 页面藏起来时（切到别的标签页）不敲。
 */
import {useEffect, useReducer, useRef} from 'react';

export const TICK_MS = 100;

const subs = new Set<() => void>();
let interval = 0;

const beat = (): void => {
    if (document.hidden) {
        return;
    }
    for (const fn of [...subs]) {
        try {
            fn();
        } catch (err) {
            console.warn('[datapanel] 刷新出错', err);
        }
    }
};

export const onTick = (fn: () => void): (() => void) => {
    subs.add(fn);
    if (!interval) {
        interval = window.setInterval(beat, TICK_MS);
    }
    return () => {
        subs.delete(fn);
        if (subs.size === 0 && interval) {
            window.clearInterval(interval);
            interval = 0;
        }
    };
};

/**
 * 每个节拍算一次 `read()`，结果（按 `===` 比）变了才让组件重画。返回最新的那一份。
 * `read` 要便宜：它一秒跑十次。
 */
export const useTicked = <T>(read: () => T, deps: unknown[]): T => {
    const [, force] = useReducer((n: number) => n + 1, 0);
    const last = useRef<{value: T; deps: unknown[]} | null>(null);
    const readRef = useRef(read);
    readRef.current = read;
    // deps 变了当场重算，不等下一拍
    if (!last.current || last.current.deps.length !== deps.length || last.current.deps.some((d, i) => d !== deps[i])) {
        last.current = {value: read(), deps};
    }
    useEffect(() => onTick(() => {
        const next = readRef.current();
        if (last.current && next !== last.current.value) {
            last.current = {value: next, deps: last.current.deps};
            force();
        }
    }), []);
    return last.current.value;
};

/* ---- 分片 -------------------------------------------------------------------- */

export interface Job {
    cancel: () => void;
}

type Idle = (cb: (d: {timeRemaining: () => number; didTimeout: boolean}) => void, o?: {timeout: number}) => number;

/**
 * 把一件大活拆开做：`step(until)` 一直干到 `performance.now() >= until` 就返回，干完了返回 true。
 * 空闲时做（requestIdleCallback），作品满帧跑着也至少每 100ms 做一片，一片不超过 8ms。
 */
export const runSliced = (step: (until: number) => boolean, onDone?: () => void): Job => {
    let cancelled = false;
    let handle = 0;
    const idle = (window as unknown as {requestIdleCallback?: Idle}).requestIdleCallback;
    const next = (): void => {
        if (cancelled) {
            return;
        }
        if (idle) {
            handle = idle(d => run(Math.min(8, Math.max(2, d.timeRemaining()))), {timeout: 100});
        } else {
            handle = window.setTimeout(() => run(6), 0);
        }
    };
    const run = (budget: number): void => {
        if (cancelled) {
            return;
        }
        if (step(performance.now() + budget)) {
            onDone?.();
            return;
        }
        next();
    };
    next();
    return {
        cancel: () => {
            cancelled = true;
            const cancelIdle = (window as unknown as {cancelIdleCallback?: (h: number) => void}).cancelIdleCallback;
            if (idle && cancelIdle) {
                cancelIdle(handle);
            } else {
                window.clearTimeout(handle);
            }
        }
    };
};
