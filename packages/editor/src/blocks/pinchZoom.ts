/**
 * 积木工作区的双指缩放和平移。
 *
 * Blockly 完全不认多点触控 —— `gesture.js` 里连 `touches.length` 都没出现过，
 * 两根手指下去它只挑第一根当鼠标用，于是捏合变成了「拖着一块积木满屏跑」。
 * 画布那边（paint2/ui/Canvas.tsx）早就有这套手势了，这里把同样的体验补给积木。
 *
 * 做法是在注入点上抢在 Blockly 之前听 touch 事件（捕获阶段）：
 *
 * - 一根手指：完全不管，原样交给 Blockly，拖积木、拖画布照旧。
 * - 两根手指：就地接管 —— stopPropagation 挡住 Blockly，免得它把第一根手指的
 *   移动继续当成拖动。第二根手指落下时还要补一次 touchcancel，把 Blockly 已经
 *   起了头的那次手势干净地收掉，否则松手时它会把积木丢在半路。
 *
 * 缩放和平移在同一帧里一起算（`ws.pinch`），拆成两步会先跳一下再回来。
 * 每帧只算一次，用 rAF 节流：手指的采样率比屏幕刷新率高，不节流等于白算。
 */

interface Workspace {
    pinch?: (x: number, y: number, factor: number, dx: number, dy: number) => void;
    getInjectionDiv?: () => HTMLElement;
    scale?: number;
}

interface Point {
    x: number;
    y: number;
}

/** 两指的距离和中点，都是相对于注入点的坐标。 */
const spanOf = (a: Touch, b: Touch, box: DOMRect): {gap: number; mid: Point} => {
    const dx = a.clientX - b.clientX;
    const dy = a.clientY - b.clientY;
    return {
        gap: Math.hypot(dx, dy),
        mid: {
            x: (a.clientX + b.clientX) / 2 - box.left,
            y: (a.clientY + b.clientY) / 2 - box.top
        }
    };
};

/**
 * 给一个工作区装上双指手势。
 *
 * @returns 卸载函数。
 */
export const installPinchZoom = (ws: Workspace): (() => void) => {
    const root = ws.getInjectionDiv?.();
    if (!root || typeof ws.pinch !== 'function') {
        return () => undefined;
    }

    /** 手势进行中的状态；null 表示现在不是双指。 */
    let live: {gap: number; mid: Point; box: DOMRect} | null = null;
    /** 攒到下一帧再落地的量。 */
    let pending: {factor: number; mid: Point; dx: number; dy: number} | null = null;
    let frame = 0;

    const flush = (): void => {
        frame = 0;
        const p = pending;
        pending = null;
        if (p && ws.pinch) {
            ws.pinch(p.mid.x, p.mid.y, p.factor, p.dx, p.dy);
        }
    };

    const start = (e: TouchEvent): void => {
        if (e.touches.length > 2) {
            /*
             * 第三根手指来了，这就不再是缩放了。
             *
             * 主动收摊，别只是 return：live 留着的话这一串触摸就一直在我们手上，
             * 累积的那一帧也悬着 —— 手指抬完之后画面会突然跳一下。
             */
            if (live) {
                live = null;
                if (frame) {
                    cancelAnimationFrame(frame);
                    flush();
                }
            }
            return;
        }
        if (e.touches.length !== 2) {
            return;
        }
        const box = root.getBoundingClientRect();
        const {gap, mid} = spanOf(e.touches[0], e.touches[1], box);
        live = {gap, mid, box};
        /*
         * 把 Blockly 已经起头的那次手势收掉。
         *
         * 第一根手指落下时它已经建好手势、可能还抓住了一块积木；第二根手指一来
         * 这就该变成「缩放」而不是「拖动」。不补这一下，捏合结束时它会拿最后一次
         * 移动去放置那块积木 —— 积木被丢到画面外，而且这一步进了撤销栈。
         */
        try {
            const B = (window as unknown as {Blockly?: {
                Touch?: {clearTouchIdentifier?: () => void};
                hideChaff?: (b?: boolean) => void;
            }}).Blockly;
            const g = (ws as unknown as {currentGesture_?: {cancel?: () => void}})
                .currentGesture_;
            g?.cancel?.();
            B?.Touch?.clearTouchIdentifier?.();
        } catch {
            // 手势本来就不在，正好。
        }
        e.stopPropagation();
    };

    const move = (e: TouchEvent): void => {
        if (!live || e.touches.length !== 2) {
            return;
        }
        // 这一串已经归我了，别让 Blockly 再拿去当拖动。
        e.stopPropagation();
        e.preventDefault();
        const {gap, mid} = spanOf(e.touches[0], e.touches[1], live.box);
        // 距离缩到几乎为零时比值会炸；这种情况下当作只平移。
        const factor = live.gap > 8 && gap > 8 ? gap / live.gap : 1;
        const dx = mid.x - live.mid.x;
        const dy = mid.y - live.mid.y;
        // 累积到下一帧一起落地：手指采样比屏幕刷新快，逐个算是白费。
        pending = pending
            ? {factor: pending.factor * factor, mid,
                dx: pending.dx + dx, dy: pending.dy + dy}
            : {factor, mid, dx, dy};
        if (!frame) {
            frame = requestAnimationFrame(flush);
        }
        live = {gap, mid, box: live.box};
    };

    const end = (e: TouchEvent): void => {
        if (!live) {
            return;
        }
        if (e.touches.length < 2) {
            live = null;
            if (frame) {
                cancelAnimationFrame(frame);
                flush();
            }
            /*
             * 松开一根、另一根还按着时，别让它接着变成一次拖动。
             *
             * 剩下那根手指的 touchmove 会被 Blockly 当成新的一笔，而用户其实只是
             * 还没把手抬完。清掉 identifier，它就会等下一次真正的 touchstart。
             */
            if (e.touches.length === 1) {
                e.stopPropagation();
                try {
                    (window as unknown as {Blockly?: {
                        Touch?: {clearTouchIdentifier?: () => void};
                    }}).Blockly?.Touch?.clearTouchIdentifier?.();
                } catch {
                    // 无所谓。
                }
            }
        }
    };

    root.addEventListener('touchstart', start, {capture: true, passive: false});
    root.addEventListener('touchmove', move, {capture: true, passive: false});
    root.addEventListener('touchend', end, {capture: true, passive: false});
    root.addEventListener('touchcancel', end, {capture: true, passive: false});

    return () => {
        if (frame) {
            cancelAnimationFrame(frame);
        }
        root.removeEventListener('touchstart', start, true);
        root.removeEventListener('touchmove', move, true);
        root.removeEventListener('touchend', end, true);
        root.removeEventListener('touchcancel', end, true);
    };
};
