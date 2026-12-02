import {getSettings, onSettingsChanged, type InterfaceSize} from '@/settings';

/**
 * 界面大小：整个编辑器的字、图标、间距跟着屏幕走。
 *
 * 样式表照旧按「100% 时多少像素」写，构建时每个像素乘上 `var(--g-ui)`（字号乘 `--g-ui-text`），
 * 见 vite-plugin-ui-scale.ts。这里只负责算出这两个数、写到根元素上。
 *
 * 不用整页 CSS zoom：指针坐标、getBoundingClientRect、fixed 定位三套坐标会对不齐（以前试过，撤了）。
 * 这条路只改尺寸，坐标系一点不动；积木区、舞台、画布这些自己有缩放的区域不跟着缩。
 *
 * 「自动」以 2000 × 1160 的编辑器为 100%（作者常用的那块屏，布局和字号是照它调的），宽和高谁更紧
 * 按谁算，再夹在 80% 到 100% 之间（只缩不放，见 AUTO_MAX）。量的是编辑器自己的容器，不是浏览器窗口：嵌在社区站里时编辑器
 * 只占页面的一块。
 */

const REF_W = 2000;
const REF_H = 1160;
const AUTO_MIN = 0.8;
/**
 * 「自动」只缩不放：比参考尺寸大的屏保持 100%。放大过一版，作者那块比 2000 × 1160 还大一点的屏上
 * 整个界面胖了一圈，反而不舒服；想要更大的人在设置里选 110% / 125%。
 */
const AUTO_MAX = 1;
/** 自动档的字号下限；手动选择时尊重用户指定的比例。 */
const TEXT_MIN = 0.85;
/**
 * 积木（积木栏和新开的积木区）单独一个下限，比界面低：积木区占了屏幕的大半，笔记本上照
 * 80% 停住，积木在屏上的比例比大屏大出一截，一屏放不下几条。积木的字是画在 SVG 里的，
 * 0.7 时积木栏里的字还有 7.5px 上下，再低就认不清了。
 */
const BLOCKS_MIN = 0.7;
/**
 * 浮窗（舞台窗口这些）的几何跟屏幕比例走，不跟界面大小：它们是「布局」，大屏上舞台占工作区
 * 三分之一，笔记本上也该是三分之一。所以不夹 80% 的下限，也不看设置里固定的界面大小。
 */
const LAYOUT_MIN = 0.5;
const LAYOUT_MAX = 1;
/** 只取到这个步长，窗口拖一个像素不至于整个界面重排。 */
const STEP = 0.025;

export const UI_SCALE_CHOICES: readonly number[] = [50, 60, 70, 80, 90, 100, 110, 125];

let scale = 1;
let textScale = 1;
let blocks = 1;
let layout = 1;
let host: HTMLElement | null = null;
const listeners = new Set<(scale: number) => void>();

const quantize = (v: number): number => Math.round(v / STEP) * STEP;

/** 编辑器比参考尺寸小多少，没夹过。 */
const rawRatio = (): number => {
    const box = host?.getBoundingClientRect();
    const w = box && box.width > 0 ? box.width : window.innerWidth;
    const h = box && box.height > 0 ? box.height : window.innerHeight;
    return quantize(Math.min(w / REF_W, h / REF_H));
};

const clamp = (v: number, lo: number): number => Math.min(AUTO_MAX, Math.max(lo, v));

/** [界面, 积木]。固定百分比时两个一样。 */
const wanted = (setting: InterfaceSize): [number, number] => {
    if (setting !== 'auto') return [setting / 100, setting / 100];
    const raw = rawRatio();
    return [clamp(raw, AUTO_MIN), clamp(raw, BLOCKS_MIN)];
};

const apply = (): void => {
    const setting = getSettings().interfaceSize;
    const [next, nextBlocks] = wanted(setting);
    const nextText = setting === 'auto' ? Math.max(next, TEXT_MIN) : next;
    const nextLayout = Math.min(LAYOUT_MAX, Math.max(LAYOUT_MIN, rawRatio()));
    if (Math.abs(next - scale) < 1e-6 && Math.abs(nextBlocks - blocks) < 1e-6 &&
        Math.abs(nextLayout - layout) < 1e-6 && Math.abs(nextText - textScale) < 1e-6 &&
        document.documentElement.style.getPropertyValue('--g-ui')) {
        return;
    }
    scale = next;
    textScale = nextText;
    blocks = nextBlocks;
    layout = nextLayout;
    const root = document.documentElement.style;
    root.setProperty('--g-ui', String(scale));
    // 手动选择的小尺寸连文字一起缩；自动档仍保留字号下限。
    root.setProperty('--g-ui-text', String(textScale));
    for (const fn of listeners) fn(scale);
};

/** 现在的界面系数（几何的那个）。JS 里写死的像素尺寸要乘它。 */
export const uiScale = (): number => scale;

/** 积木的系数：积木栏、新开积木区的初始缩放乘它。见 BLOCKS_MIN。 */
export const uiBlockScale = (): number => blocks;

/** 浮窗几何的系数：编辑器比 2000 × 1160 小多少。见 LAYOUT_MIN。 */
export const uiLayoutScale = (): number => layout;

/** 按「100% 时多少像素」给的数，换成现在的像素。 */
export const uiPx = (px: number): number => px * scale;

export const onUiScale = (fn: (scale: number) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** 在第一帧之前装上。`el` 是编辑器挂进去的那个容器。 */
export const installUiScale = (el: HTMLElement): void => {
    host = el;
    apply();
    let timer = 0;
    const later = (): void => {
        window.clearTimeout(timer);
        timer = window.setTimeout(apply, 120);
    };
    if (typeof ResizeObserver === 'function') {
        new ResizeObserver(later).observe(el);
    } else {
        window.addEventListener('resize', later);
    }
    onSettingsChanged(apply);
};
