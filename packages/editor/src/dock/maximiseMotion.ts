import {useLayoutEffect, useRef, useState} from 'react';

/**
 * 最大化 / 还原的过渡：一次短短的「揭开 / 收回」。
 *
 * 最大化是面板自己长成铺满窗口（`.is-maximised` 是 position: fixed，见 dock.css），内容照
 * 最终尺寸排版，所以过渡不去动它的尺寸 —— 每帧改宽高会让 Blockly 工作区和舞台画布每帧重排。
 * 这里只对它的 `clip-path` 做动画：最大化时从原来那块地方揭开到整屏，还原时从整屏收回到原来那
 * 块地方，收回期间面板继续带着 `.is-maximised`，收完才放手。
 *
 * 原来那块地方的矩形在切换的那一刻由 `rememberRect` 记下（所有入口都走 `dock.toggleMaximise`）。
 * 记不到（面板没挂载）或者动效关了（`--g-motion` 接近 0）就直接切，和以前一样。
 */
const DURATION_MS = 180;
const EASING = 'cubic-bezier(0.2, 0, 0, 1)';

const rects = new Map<string, DOMRect>();

const bodyOf = (panel: string): HTMLElement | null =>
    document.querySelector<HTMLElement>(
        `.dock-body[data-panel-id="${CSS.escape(panel)}"], .dock-float-body[data-panel-id="${CSS.escape(panel)}"]`
    );

/** 最大化之前调一次：记下这个面板现在占着的地方。已经最大化的不记。 */
export const rememberRect = (panel: string): void => {
    const el = bodyOf(panel);
    if (el && !el.classList.contains('is-maximised')) {
        rects.set(panel, el.getBoundingClientRect());
    }
};

const motionScale = (): number => {
    const value = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--g-motion'));
    return Number.isFinite(value) ? value : 1;
};

const canAnimate = (panel: string): boolean => rects.has(panel) && motionScale() > 0.1;

/** 把 from 这块矩形写成相对 full 的 inset()，超出的夹到 0。 */
const insetOf = (from: DOMRect, full: DOMRect): string => {
    const edge = (n: number): string => `${Math.max(0, Math.round(n))}px`;
    return `inset(${edge(from.top - full.top)} ${edge(full.right - from.right)} ` +
        `${edge(full.bottom - from.bottom)} ${edge(from.left - full.left)})`;
};

/**
 * 面板主体用：返回要不要挂 `.is-maximised`（还原的收回期间仍是 true）和要挂到主体上的 ref。
 */
export const useMaximiseMotion = (
    panel: string,
    maximised: boolean
): {shown: boolean; ref: React.RefObject<HTMLDivElement>} => {
    const ref = useRef<HTMLDivElement>(null);
    const [was, setWas] = useState(maximised);
    const [leaving, setLeaving] = useState(false);
    // 渲染期里改自己的状态：React 会在提交之前重新渲染，类名不会先掉一帧。
    if (was !== maximised) {
        setWas(maximised);
        setLeaving(!maximised && canAnimate(panel));
    }
    const shown = maximised || leaving;

    useLayoutEffect(() => {
        const el = ref.current;
        const from = rects.get(panel);
        if (!el || !from || !shown || (!leaving && !maximised)) {
            return undefined;
        }
        if (motionScale() <= 0.1) {
            if (leaving) {
                setLeaving(false);
            }
            return undefined;
        }
        const here = insetOf(from, el.getBoundingClientRect());
        const motion = el.animate(
            leaving ? [{clipPath: 'inset(0px)'}, {clipPath: here}] : [{clipPath: here}, {clipPath: 'inset(0px)'}],
            {duration: DURATION_MS * motionScale(), easing: EASING, fill: 'forwards'}
        );
        if (leaving) {
            // 收回到一半被再次最大化时，cancel 触发 oncancel，不会误把状态放掉。
            motion.onfinish = () => setLeaving(false);
        } else {
            // 揭开完毕后撤掉动画，避免残余 clip-path: inset(0px) 裁掉内部全屏舞台的顶栏。
            motion.onfinish = () => motion.cancel();
        }
        return () => motion.cancel();
    }, [panel, maximised, leaving, shown]);

    return {shown, ref};
};
