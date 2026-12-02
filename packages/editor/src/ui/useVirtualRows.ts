import {useCallback, useLayoutEffect, useRef, useState} from 'react';

/**
 * 定高行的虚拟滚动：只画看得见的那几十行，滚动条照总数算。
 *
 * 用法：滚动容器挂 `scroller`、`onScroll`，里面放一个高 `space` 的占位层，第 i 行按
 * `top(i)` 绝对定位，只画 `[start, end)`。
 *
 * 行高按真画出来的那一行量（`measure` 挂在任意一行上）：样式表里的像素会被界面缩放
 * （vite-plugin-ui-scale）乘上一个系数，JS 里写死的常数对不上。
 *
 * 浏览器一个元素最高只能有三千多万像素（Firefox 一千七百多万），几十万行乘上行高就过了。
 * 超过 `MAX_SPACE` 时占位层封顶，滚动位置按比例换算成「滚到第几行」，行画在滚动位置附近。
 */
const MAX_SPACE = 8_000_000;

/** 上下各多画几行，快速滚动时边上不露白。 */
const OVERSCAN = 4;

export interface VirtualRows {
    /** 挂在滚动容器上。 */
    scroller: (el: HTMLElement | null) => void;
    onScroll: (e: React.UIEvent<HTMLElement>) => void;
    /** 挂在任意一行上，用来量行高。 */
    measure: (el: HTMLElement | null) => void;
    rowHeight: number;
    /** 占位层的高度。 */
    space: number;
    start: number;
    end: number;
    /** 第 i 行在占位层里的 top。 */
    top: (index: number) => number;
    /**
     * 不在 `[start, end)` 里、又非画不可的行（比如正在改的那一行，卸掉输入框就丢了焦点）放在哪。
     * 没封顶时就是 `top(i)`；封顶时 `top(i)` 可能越过占位层把滚动区撑大，改放到看得见的
     * 区域上方（负的 top 不算进滚动区）。
     */
    parked: (index: number) => number;
    /** 让第 i 行露出来（已经看得见就不动）。 */
    reveal: (index: number) => void;
}

export const useVirtualRows = (total: number, fallbackRowHeight: number): VirtualRows => {
    const [rowHeight, setRowHeight] = useState(fallbackRowHeight);
    const [scroll, setScroll] = useState(0);
    const [view, setView] = useState(0);
    const box = useRef<HTMLElement | null>(null);
    const observer = useRef<ResizeObserver | null>(null);

    const scroller = useCallback((el: HTMLElement | null) => {
        observer.current?.disconnect();
        observer.current = null;
        box.current = el;
        if (!el) {
            return;
        }
        setView(el.clientHeight);
        setScroll(el.scrollTop);
        if (typeof ResizeObserver !== 'undefined') {
            observer.current = new ResizeObserver(() => setView(el.clientHeight));
            observer.current.observe(el);
        }
    }, []);

    const onScroll = useCallback((e: React.UIEvent<HTMLElement>) => setScroll(e.currentTarget.scrollTop), []);

    const row = useRef<HTMLElement | null>(null);
    const measure = useCallback((el: HTMLElement | null) => {
        row.current = el;
    }, []);
    // 每次画完量一次：界面缩放随时会变；只读一个 offsetHeight，不对就再画一遍。
    useLayoutEffect(() => {
        const h = row.current?.offsetHeight;
        if (h && h !== rowHeight) {
            setRowHeight(h);
        }
    });

    const full = total * rowHeight;
    const space = Math.min(full, MAX_SPACE);
    // 占位层封顶时，滚动位置 → 内容位置的比例；没封顶就是 1。
    const ratio = space > view && full > view ? (full - view) / (space - view) : 1;
    // 列表变短、容器变高之后，旧的滚动位置可能已经越界
    const at = Math.max(0, Math.min(scroll, Math.max(0, space - view)));
    const virtualTop = at * ratio;
    const start = Math.max(0, Math.floor(virtualTop / rowHeight) - OVERSCAN);
    const end = Math.min(total, Math.ceil((virtualTop + view) / rowHeight) + OVERSCAN);
    const top = (index: number): number => at + (index * rowHeight) - virtualTop;
    const parked = (index: number): number => (
        space === full || (index >= start && index < end) ? top(index) : at - ((OVERSCAN + 2) * rowHeight)
    );

    const reveal = useCallback((index: number) => {
        const el = box.current;
        if (!el) {
            return;
        }
        const h = el.clientHeight;
        const sFull = total * rowHeight;
        const sSpace = Math.min(sFull, MAX_SPACE);
        const r = sSpace > h && sFull > h ? (sFull - h) / (sSpace - h) : 1;
        const rowTop = index * rowHeight;
        const vTop = el.scrollTop * r;
        let next = vTop;
        if (rowTop < vTop) {
            next = rowTop;
        } else if (rowTop + rowHeight > vTop + h) {
            next = rowTop + rowHeight - h;
        } else {
            return;
        }
        el.scrollTop = next / r;
        setScroll(el.scrollTop);
    }, [total, rowHeight]);

    return {scroller, onScroll, measure, rowHeight, space, start, end, top, parked, reveal};
};
