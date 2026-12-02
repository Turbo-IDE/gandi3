/**
 * 工作区真正看得见的那一块。
 *
 * 内置积木栏是**盖**在工作区上的（半透明，绝对定位，见 panels.css 的「内置积木栏」
 * 一段），工作区自己的宽度是满的。所以 Blockly 的 `metrics.viewWidth` 说的是整块
 * 面板，而靠边那一条被积木栏挡着 —— 那一条里的积木看不见也点不着。
 *
 * 凡是「把某个东西挪到视野里」的地方，用整块面板算就会把东西塞到积木栏底下：小
 * 地图把视口拖到最左端时，最左边的积木正好躲进去。所以挡住多少由 BlocksPanel 报
 * 上来（它才知道积木栏在哪边、露出多宽、以及压根没放），要用的人从这里问。
 *
 * 存在 WeakMap 上按工作区记：一个编辑器里同时开着好几个工作区，各自的面板宽窄、
 * 积木栏摆法都可以不一样；工作区被回收了这里也跟着放掉。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 四边各被盖住多少，CSS 像素。 */
export interface Inset {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

const NONE: Inset = {left: 0, top: 0, right: 0, bottom: 0};

const insets = new WeakMap<object, Inset>();

/**
 * 记下这个工作区有哪几条被盖住了。
 * @param ws 工作区
 * @param inset 四边各盖住多少像素，缺的边按 0 算；传 null 表示没有遮挡
 */
export const setInset = (ws: Any, inset: Partial<Inset> | null): void => {
    if (!ws) {
        return;
    }
    if (!inset) {
        insets.delete(ws);
        return;
    }
    insets.set(ws, {
        left: Math.max(0, inset.left ?? 0),
        top: Math.max(0, inset.top ?? 0),
        right: Math.max(0, inset.right ?? 0),
        bottom: Math.max(0, inset.bottom ?? 0)
    });
};

/**
 * 这个工作区四边各被盖住多少。
 * @param ws 工作区
 * @return 四边的像素数；没登记过就是全 0
 */
export const insetOf = (ws: Any): Inset => (ws && insets.get(ws)) || NONE;

/**
 * 看得见的那一块视野，像素，坐标和 `getMetrics()` 的 viewLeft/viewTop 同一套。
 *
 * 被挡的那一条刨掉之后如果什么都不剩（积木栏比面板还宽，理论上不会），就退回整块
 * —— 一个空的视野会让所有按它定位的东西都算出 NaN。
 * @param ws 工作区
 * @return 看得见的矩形；工作区还没量过自己就是 null
 */
export const visibleView = (ws: Any): {left: number; top: number; width: number; height: number} | null => {
    const metrics = ws?.getMetrics?.();
    if (!metrics) {
        return null;
    }
    const inset = insetOf(ws);
    const width = metrics.viewWidth - inset.left - inset.right;
    const height = metrics.viewHeight - inset.top - inset.bottom;
    if (!(width > 0) || !(height > 0)) {
        return {
            left: metrics.viewLeft, top: metrics.viewTop,
            width: metrics.viewWidth, height: metrics.viewHeight
        };
    }
    return {left: metrics.viewLeft + inset.left, top: metrics.viewTop + inset.top, width, height};
};
