/**
 * 竖着的滚轮也能推动只能横着滚的条。
 *
 * 面板一窄，筛选条、页签条、工具条这些放不下的就改成横着滚（滚动条多半不画），而大多数
 * 鼠标只有一个竖着的滚轮 —— Shift + 滚轮浏览器是认的，可没人知道，右边那几项在窄屏上
 * 就等于没有。逐个组件去加 onWheel 会漏（资源库的类型筛选就漏了），所以在这里统一做：
 *
 * - 从滚轮落下的地方往外找第一个能滚的元素。它竖着还能滚，就照常交给浏览器；竖着没得
 *   滚、横着能滚，才把这一下竖向的量换成横向。
 * - 已经有人处理过的（defaultPrevented：积木工作区、画布缩放、自己接了滚轮的条）不碰；
 *   按着 Ctrl（缩放）、Shift（浏览器自己会横滚）的不碰；本来就是横向手势的（触控板
 *   左右划）不碰。
 * - 滚到头就不拦，让外层接着滚，跟浏览器的滚动链一样。
 */

/** deltaMode 为「行」时（Firefox 的鼠标滚轮）一行折多少像素。 */
const LINE = 16;

const scrollable = (overflow: string): boolean =>
    overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay';

export const installSidewaysWheel = (doc: Document = document): (() => void) => {
    const onWheel = (e: WheelEvent): void => {
        if (e.defaultPrevented || e.ctrlKey || e.shiftKey || e.metaKey || !e.deltaY ||
            Math.abs(e.deltaX) >= Math.abs(e.deltaY)) {
            return;
        }
        let el = e.target instanceof Element ? e.target : null;
        for (; el && el !== doc.documentElement; el = el.parentElement) {
            if (!(el instanceof HTMLElement)) {
                continue;
            }
            const style = getComputedStyle(el);
            const x = scrollable(style.overflowX);
            const y = scrollable(style.overflowY);
            if (!x && !y) {
                continue;
            }
            if (y && el.scrollHeight > el.clientHeight + 1) {
                return;
            }
            if (x && el.scrollWidth > el.clientWidth + 1) {
                const by = e.deltaMode === 1 ? e.deltaY * LINE :
                    e.deltaMode === 2 ? e.deltaY * el.clientWidth : e.deltaY;
                const before = el.scrollLeft;
                el.scrollLeft = before + by;
                if (el.scrollLeft !== before) {
                    e.preventDefault();
                }
                return;
            }
        }
    };
    doc.addEventListener('wheel', onWheel, {passive: false});
    return () => doc.removeEventListener('wheel', onWheel);
};
