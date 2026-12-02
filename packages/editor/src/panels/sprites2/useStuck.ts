import {useEffect, useLayoutEffect, useRef} from 'react';

/**
 * 给此刻吸在顶上的容器行打标记（`data-stuck`），样式靠它换成不透明的底、最下面那一行画一条阴影线。
 *
 * 吸顶本身是纯 CSS（`position: sticky`），但 CSS 说不出「我现在是不是吸着」。判断办法：容器行在
 * 它的块（`.sp2-block`）里本来贴着块顶，吸住之后就离开了块顶 —— 比一下两个 top 就知道。
 * 只改属性、不走 React：滚动时一次渲染都不发生。用属性而不是 class，是因为 React 重设 className
 * 时会把手加的 class 冲掉。
 */
export const useStuck = (list: () => HTMLElement | null): void => {
    const frame = useRef(0);

    const measure = (): void => {
        frame.current = 0;
        const el = list();
        if (!el) {
            return;
        }
        const listTop = el.getBoundingClientRect().top;
        let last: HTMLElement | null = null;
        let lastTop = -Infinity;
        for (const row of el.querySelectorAll<HTMLElement>('.sp2-row.is-sticky')) {
            const block = row.parentElement;
            const box = row.getBoundingClientRect();
            const top = box.top;
            // 离开了块顶才算吸着；整行已经滚出列表上沿的（它的块滚完了）不算。
            const stuck = Boolean(block) && box.bottom > listTop &&
                top - (block as HTMLElement).getBoundingClientRect().top > 0.5;
            if (stuck) {
                row.setAttribute('data-stuck', '');
                if (top >= lastTop) {
                    last = row;
                    lastTop = top;
                }
            } else if (row.hasAttribute('data-stuck')) {
                row.removeAttribute('data-stuck');
            }
        }
        last?.setAttribute('data-stuck', 'last');
        // 不再吸顶（折叠了）的行上别留着旧标记。
        for (const row of el.querySelectorAll<HTMLElement>('.sp2-row[data-stuck]:not(.is-sticky)')) {
            row.removeAttribute('data-stuck');
        }
    };

    const schedule = (): void => {
        if (!frame.current) {
            frame.current = requestAnimationFrame(measure);
        }
    };

    useEffect(() => {
        const el = list();
        if (!el) {
            return undefined;
        }
        el.addEventListener('scroll', schedule, {passive: true});
        const watch = new ResizeObserver(schedule);
        watch.observe(el);
        return () => {
            el.removeEventListener('scroll', schedule);
            watch.disconnect();
            cancelAnimationFrame(frame.current);
            frame.current = 0;
        };
        // 列表元素在面板的整个生命期里是同一个。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 展开 / 折叠 / 增删行之后内容高度变了，吸不吸也跟着变。
    useLayoutEffect(measure);
};
