/**
 * 「在舞台上盖一层自己的 HTML」这件事，由编辑器来摆位置。
 *
 * 想在舞台上放 HTML 的扩展（`<iframe>` 那一类）过去只能满页面遍历去认哪个
 * `<canvas>` 是舞台、再猜它的父节点、再把自己插进去。每换一次编辑器布局这套
 * 猜法就断一次，而且插错地方会把变量监视器压在底下 —— 监视器是用户的东西。
 *
 * 这里提供的是 `Scratch.gandi.stage.addOverlay()` 背后的实现：扩展要一层，拿到
 * 一个已经贴好、已经排好层级的空 `<div>`，画布和监视器都不动。
 *
 * ## 层级
 *
 * `.stage-stack` 里现在是这样叠的（从下往上）：
 *
 *     canvas.stage-canvas     static —— 不参与定位元素的排序，永远在最底下
 *     .stage-overlay          z-index 2   ← 这里加的
 *     .monitor-layer          z-index 3
 *     .stage-crossfade        z-index 5
 *     .stage-drop-hint        z-index 6
 *     .stage-question         z-index 10
 *
 * 监视器那条 `z-index: 3` 是**为了这件事才写上去的**：在此之前它没有层级，靠
 * 「定位元素按 DOM 顺序画」压在画布上。那样的话覆盖层就必须插在它前面，而
 * `.stage-stack` 的子节点是 React 在管的，往它前面插东西迟早会跟 diff 打架。
 * 写死层级之后，覆盖层跟画布一样**追加到末尾**就行，React 怎么重排都不影响。
 *
 * ## 为什么要在这里记一份账
 *
 * 画布是引擎的，会被 `Engine.mountStage` 搬来搬去（换布局、进出全屏、用户把
 * 舞台面板关了又开）。覆盖层得跟着走，所以这里留一份清单，每次舞台挂载都重新
 * 接一遍 —— 扩展那边一次 `addOverlay()` 之后就不用再管了，哪怕它调用的时候
 * 舞台面板压根没挂载。
 */

/** 舞台原生尺寸，用来算 scale 模式的缩放；跟着渲染器走。 */
type Native = [number, number];

export interface OverlayOptions {
    /**
     * 真：这一层的内部坐标系固定成舞台原生尺寸（480×360，16:9 的舞台则是那个
     * 尺寸），缩放由编辑器负责。扩展按舞台坐标摆元素即可。
     */
    scale?: boolean;
    /** 真：这一层接收鼠标事件。会挡住它盖住的那块舞台，所以默认是穿透的。 */
    interactive?: boolean;
    /** 可选的名字，写到 `data-overlay` 上，排查「这层是谁加的」时有用。 */
    name?: string;
}

interface Entry {
    el: HTMLElement;
    scale: boolean;
}

const entries: Entry[] = [];

let container: HTMLElement | null = null;
let canvas: HTMLCanvasElement | null = null;
let nativeSize: () => Native = () => [480, 360];
let observer: ResizeObserver | null = null;

/**
 * 把 scale 模式那几层的缩放重新算一遍。
 *
 * 做法跟变量监视器一样（见 monitors.css 的 `transform-origin: 0 0`）：元素按
 * 原生尺寸布局，再整体缩放到画布现在的显示尺寸。这样扩展里写的 480×360 坐标
 * 永远成立，舞台被拖大拖小、进全屏都不用它操心。
 */
const resync = (): void => {
    if (!canvas) {
        return;
    }
    const box = canvas.getBoundingClientRect();
    const [nw, nh] = nativeSize();
    if (box.width < 1 || nw < 1) {
        return;
    }
    const k = box.width / nw;
    for (const entry of entries) {
        if (!entry.scale) {
            continue;
        }
        entry.el.style.width = `${nw}px`;
        entry.el.style.height = `${nh}px`;
        entry.el.style.transform = `scale(${k})`;
    }
};

/**
 * 舞台挂载（或者搬家）之后调一次：把记着的层都接到新容器上。
 * @param stack `.stage-stack`，画布和监视器共处的那个盒子。
 * @param stageCanvas 引擎的画布。
 * @param native 读舞台原生尺寸的函数。
 */
export const attachOverlays = (
    stack: HTMLElement,
    stageCanvas: HTMLCanvasElement,
    native: () => Native
): void => {
    container = stack;
    canvas = stageCanvas;
    nativeSize = native;
    for (const entry of entries) {
        if (entry.el.parentElement !== stack) {
            stack.appendChild(entry.el);
        }
    }
    /*
     * 盯着画布量，不是盯着容器：容器的尺寸是画布撑出来的，两者平时一样，但
     * 全屏时画布的缓冲尺寸和显示尺寸会分家，而缩放要按**显示**尺寸算。
     */
    observer?.disconnect();
    observer = new ResizeObserver(resync);
    observer.observe(stageCanvas);
    resync();
};

/** 舞台面板卸载时松手，别攥着已经不在文档里的节点。 */
export const detachOverlays = (): void => {
    observer?.disconnect();
    observer = null;
    container = null;
    canvas = null;
};

/** 舞台画布，给扩展量尺寸用。 */
export const getCanvas = (): HTMLCanvasElement | null => canvas;

/** 画布和监视器共处的那个盒子。 */
export const getContainer = (): HTMLElement | null => container;

/**
 * 给扩展要一层。
 *
 * 舞台此刻没挂载也照给：元素先建着，等 `attachOverlays` 来了自己接上去。
 * @param options 见 OverlayOptions。
 * @returns 那一层。
 */
export const addOverlay = (options: OverlayOptions = {}): HTMLElement => {
    const el = document.createElement('div');
    el.className = 'stage-overlay';
    if (options.interactive) {
        el.classList.add('is-interactive');
    }
    if (options.name) {
        el.dataset.overlay = String(options.name);
    }
    const scale = !!options.scale;
    if (scale) {
        /*
         * scale 模式下这一层是「原生尺寸 + 整体缩放」，不能再用 inset: 0 撑满 ——
         * 那样宽高会变成显示尺寸，缩放之后就大了一圈。
         */
        el.classList.add('is-scaled');
    }
    entries.push({el, scale});
    if (container) {
        container.appendChild(el);
    }
    resync();
    return el;
};

/**
 * 收掉一层。
 * @param el addOverlay 返回过的元素。
 * @returns 真表示确实收掉了一层。
 */
export const removeOverlay = (el: HTMLElement): boolean => {
    const i = entries.findIndex(entry => entry.el === el);
    if (i < 0) {
        return false;
    }
    entries.splice(i, 1);
    el.remove();
    return true;
};
