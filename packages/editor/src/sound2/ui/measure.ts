/*
 * 量一个元素有多大。
 *
 * ## 为什么不能用 getBoundingClientRect
 *
 * 它返回的是**视觉**尺寸 —— 祖先上任何一个 `transform` 都会算进去。而这个编辑器
 * 的换页动画（css/motion.css 的 `s2-in-forward`）带 `scale(0.985)`：在那 260 毫秒
 * 里量到的宽高比真实布局小 1.5%。
 *
 * 单量小一点本来无所谓，坏在**它不会自己纠正**：动画结束后 transform 消失，
 * 元素的布局尺寸一个像素都没变，所以 ResizeObserver 不会再触发一次，那个缩水
 * 1.5% 的数就一直留在 state 里。表现是钢琴卷帘的键盘列比网格矮 16px（1078 ×
 * 0.985 = 1061.8），一整列音名和格子错开半行 —— 用户报的就是这个。
 *
 * ## 用什么
 *
 * `ResizeObserver` 报的 `contentRect` / `contentBoxSize` 是**布局**尺寸，天生
 * 不受 transform 影响，而且是小数（画布按 dpr 缩放要用到小数，`clientWidth`
 * 那种整数会在高分屏上差半像素）。
 *
 * 而且 `observe()` 之后浏览器**立刻**会送一次回调，所以不需要在外面再手动量
 * 一次 —— 手动那一次恰恰是最容易撞上动画的一次（组件刚挂上，动画正在跑）。
 */

export interface Size {
    w: number;
    h: number;
}

/** 两次测量算不算"变了"。小于半像素的抖动不值得触发一次重画。 */
const EPS = 0.5;

/**
 * 盯住一个元素的布局尺寸，变了就回调。
 *
 * @param el 要量的元素
 * @param onSize 尺寸变化时调用。挂上去之后**立刻**会收到第一次。
 * @returns 取消订阅
 */
export const observeSize = (el: Element, onSize: (size: Size) => void): (() => void) => {
    if (typeof ResizeObserver === 'undefined') {
        // 老浏览器：退回一次性的估计值，之后不再更新。总比什么都不画好。
        onSize({w: el.clientWidth, h: el.clientHeight});
        return () => undefined;
    }
    const observer = new ResizeObserver(entries => {
        const entry = entries[entries.length - 1];
        if (!entry) {
            return;
        }
        /*
         * `contentBoxSize` 是规范里的那份，`contentRect` 是早期实现留下的别名。
         * 两者都是布局尺寸；优先用前者，因为后者在某些浏览器上是只读快照，
         * 拿到的可能不是这一帧的。
         */
        const boxes = entry.contentBoxSize;
        const box = Array.isArray(boxes) ? boxes[0] : boxes;
        onSize(box
            ? {w: box.inlineSize, h: box.blockSize}
            : {w: entry.contentRect.width, h: entry.contentRect.height});
    });
    observer.observe(el);
    return () => observer.disconnect();
};

/** `setState` 用的更新函数：没真的变就返回原来那个对象，省一次重渲染。 */
export const keepSize = (next: Size) => (prev: Size): Size =>
    (Math.abs(prev.w - next.w) < EPS && Math.abs(prev.h - next.h) < EPS ? prev : next);
