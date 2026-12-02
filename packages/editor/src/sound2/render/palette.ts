/*
 * canvas 用的颜色。
 *
 * theme.css 开头写着：除了它自己，任何地方硬编码颜色都是 bug。canvas 读不到
 * CSS 变量，所以这里用 getComputedStyle 读一次、缓存住、主题切换时失效，再把
 * 结果传给每个画东西的函数。
 *
 * **render/ 下面别的文件里不许出现色值字面量** —— 一出现，那个东西就跟不上
 * 主题切换，而且是最难发现的那种：深色主题下开发，看起来完全正常。
 */

import {themeRevision} from '@/themes/apply';
import {useThemeRevision} from '@/theme';
import type {Palette} from '../model/types';

/* 读一次的结果，按主题名缓存。主题就两个，Map 不会长。 */
const cache = new Map<string, Palette>();

/**
 * 当前主题下的调色板。
 *
 * 每帧都可以调 —— 命中缓存时就是一次 Map 查找。主题一换，key 就变了，
 * 自然重算，不需要谁去清缓存。
 */
export const palette = (): Palette => {
    const theme = document.documentElement.dataset.theme ?? 'dark';
    // 自定义主题下明暗名字不变、颜色却变了，所以键里带上主题引擎的版本号。
    const key = `${theme}:${themeRevision()}`;
    const hit = cache.get(key);
    if (hit) {
        return hit;
    }
    cache.clear();
    const made = read(theme);
    cache.set(key, made);
    return made;
};

/** 订阅主题切换并拿到最新的画布调色板（#632）。 */
export const usePalette = (): Palette => {
    useThemeRevision();
    return palette();
};

/** 字体改了、主题变量被别的东西动了，手动清一下。平时用不到。 */
export const clearPaletteCache = (): void => {
    cache.clear();
};

const read = (theme: string): Palette => {
    const style = getComputedStyle(document.documentElement);
    const v = (name: string, fallback: string): string => {
        const got = style.getPropertyValue(name).trim();
        return got || fallback;
    };

    const accent = v('--g-accent', '#2d8cff');
    const text = v('--g-text', '#ffffff');
    const line = v('--g-line', '#3e495b');
    const light = theme === 'light';

    return {
        bg: v('--g-bg', '#16191f'),
        panel: v('--g-panel', '#242731'),
        line,
        lineStrong: v('--g-line-strong', '#566276'),
        text,
        textDim: v('--g-text-dim', '#9ca3af'),
        accent,
        danger: v('--g-danger', '#fa594c'),
        // 选区和播放头是"正在发生的事"，用强调色，但选区必须透得过去 ——
        // 底下的波形/音符还要看得见。
        selection: mix(accent, 0.22),
        playhead: mix(accent, 0.95),
        /*
         * 三档网格，由浅到深：格子线 → 拍线 → 小节线。
         *
         * 三档是必须的：只有两档时，"这一格"和"这一拍"看起来一样重，一眼分不出
         * 现在量化到几分音符。`gridSoft` 要淡到几乎只是一层纹理 —— 它每半音、
         * 每格各一条，按拍线那个浓度画满屏就是一块灰纱。
         */
        gridSoft: mix(line, light ? 0.45 : 0.28),
        grid: mix(line, light ? 0.9 : 0.55),
        gridStrong: mix(v('--g-line-strong', '#566276'), light ? 1 : 0.8),
        bar: mix(text, light ? 0.36 : 0.3),
        barBand: mix(text, light ? 0.035 : 0.022),
        track: [
            v('--g-track-1', '#4c8dff'),
            v('--g-track-2', '#46d6a8'),
            v('--g-track-3', '#ffb454'),
            v('--g-track-4', '#ff6f91'),
            v('--g-track-5', '#a78bfa'),
            v('--g-track-6', '#58d6ef'),
            v('--g-track-7', '#b6e05a'),
            v('--g-track-8', '#ff8f5a')
        ],
        spectral: ramp(light)
    };
};

/**
 * 把一个颜色调成半透明的 rgba()。
 *
 * CSS 变量可能是 #rgb / #rrggbb / rgb() 任意一种（theme.css 里都是十六进制，
 * 但别的地方 color-mix 出来的不一定），所以走一遍 canvas 的解析器 —— 它认
 * 全部 CSS 颜色语法，比自己写正则可靠。
 */
const mix = (colour: string, alpha: number): string => {
    const [r, g, b] = parse(colour);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

let probe: CanvasRenderingContext2D | null = null;

const parse = (colour: string): [number, number, number] => {
    if (!probe) {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        probe = canvas.getContext('2d', {willReadFrequently: true});
    }
    if (!probe) {
        return [128, 128, 128];
    }
    probe.clearRect(0, 0, 1, 1);
    probe.fillStyle = colour;
    probe.fillRect(0, 0, 1, 1);
    const d = probe.getImageData(0, 0, 1, 1).data;
    return [d[0], d[1], d[2]];
};

/* ======================================================================
 * 频谱色阶（设计文档 §6.3）
 * ==================================================================== */

/**
 * 深色主题用 magma：暗紫 → 品红 → 橙 → 浅黄。
 *
 * 挑它不是因为好看，是因为**亮度单调**。彩虹色阶（jet/hsv）在亮度上不单调，
 * 中间那段青色比两边都亮，人眼会把它读成一个能量峰值 —— 频谱图上到处都是
 * 不存在的亮带。感知均匀的色阶没有这个问题。
 */
const MAGMA: [number, number, number][] = [
    [0, 0, 4], [24, 15, 62], [68, 15, 118], [114, 31, 129],
    [158, 47, 127], [205, 64, 113], [241, 96, 93], [253, 163, 107],
    [252, 253, 191]
];

/**
 * 浅色主题下 magma 是反的：底噪最暗、信号最亮，铺在白纸上一片黑。
 *
 * 所以浅色用一条自己的：白 → 淡蓝 → 靛 → 近黑，亮度同样单调，只是方向反过来。
 */
const INK: [number, number, number][] = [
    [255, 255, 255], [219, 231, 245], [151, 186, 224], [86, 129, 194],
    [48, 78, 148], [34, 44, 96], [16, 18, 38]
];

/**
 * 256 级 RGBA，可以直接喂给 ImageData。
 *
 * 返回的是 RGBA 四通道（alpha 恒 255）而不是 RGB 三通道，因为频谱图是靠
 * `putImageData` 一次贴一整屏画出来的 —— 逐点 fillRect 画一屏几十万个点，
 * 光是 canvas 状态切换就够卡了。
 */
const ramp = (light: boolean): Uint8ClampedArray => {
    const anchors = light ? INK : MAGMA;
    const out = new Uint8ClampedArray(256 * 4);
    const last = anchors.length - 1;
    for (let i = 0; i < 256; i++) {
        const t = (i / 255) * last;
        const lo = Math.min(last, Math.floor(t));
        const hi = Math.min(last, lo + 1);
        const f = t - lo;
        out[(i * 4) + 0] = anchors[lo][0] + ((anchors[hi][0] - anchors[lo][0]) * f);
        out[(i * 4) + 1] = anchors[lo][1] + ((anchors[hi][1] - anchors[lo][1]) * f);
        out[(i * 4) + 2] = anchors[lo][2] + ((anchors[hi][2] - anchors[lo][2]) * f);
        out[(i * 4) + 3] = 255;
    }
    return out;
};

/* ======================================================================
 * 给画东西的人的小工具
 * ==================================================================== */

/** 一轨的颜色。Track.colour 是个序号，取模落到八个里。 */
export const trackColour = (p: Palette, index: number): string =>
    p.track[((index % p.track.length) + p.track.length) % p.track.length];

/** 同一个颜色的半透明版本，画音符底色、轨道背景用。 */
export const fade = (colour: string, alpha: number): string =>
    mix(colour, alpha);

/**
 * 在给定底色上，该用黑字还是白字。
 *
 * 片段块的头部色带跟着轨道色走 —— 蓝、绿、橙、紫都有，亮度差得很远。用一个
 * 写死的文字色一定会在其中几种上糊成一团（实测：强调蓝的字画在蓝色块上几乎
 * 看不见）。所以按底色的**相对亮度**挑，这是 WCAG 的标准做法。
 *
 * 系数 0.2126/0.7152/0.0722 是 sRGB 的亮度权重：人眼对绿最敏感、蓝最不敏感，
 * 等权平均会把纯蓝判成"亮"。门限取 0.55 而不是 0.5 —— 白字在中等亮度上比黑字
 * 更早开始糊。
 *
 * @param on 底色
 * @param alpha 结果的透明度，默认不透明
 */
/**
 * 把 `top` 按不透明度 `alpha` 压在 `base` 上，算出**合成之后**的实心色。
 *
 * 画布上一层半透明叠一层不透明看起来是什么颜色，`fade()` 是答不出来的 ——
 * 它只给一个带 alpha 的色串。而"这块底色该配黑字还是白字"必须先知道合成结果。
 */
export const blend = (base: string, top: string, alpha: number): string => {
    const [r1, g1, b1] = parse(base);
    const [r2, g2, b2] = parse(top);
    const a = Math.max(0, Math.min(1, alpha));
    const at = (x: number, y: number): number => Math.round((x * (1 - a)) + (y * a));
    return `rgb(${at(r1, r2)}, ${at(g1, g2)}, ${at(b1, b2)})`;
};

export const inkOn = (on: string, alpha = 1): string => {
    const [r, g, b] = parse(on);
    const lum = ((0.2126 * r) + (0.7152 * g) + (0.0722 * b)) / 255;
    return lum > 0.55 ? `rgba(0, 0, 0, ${alpha})` : `rgba(255, 255, 255, ${alpha})`;
};

/**
 * 按 dpr 把画布调到位，返回 2D context 并且已经 setTransform 成 CSS 像素坐标。
 *
 * 每个画布都要做一遍这件事，做错了就是"在高分屏上糊成一团"。放这里一次。
 *
 * `maxDpr` 是**填充量**的闸门，不是画质偏好：一层画的东西越接近"铺满整块画布"，
 * 它的代价就越是正比于设备像素数，而 devicePixelRatio 1.5 的屏上那是 2.25 倍。
 * 实测见 `ui/WaveView.tsx` 的 `BASE_MAX_DPR` —— 波形那一层在 2560×1440 缩放 150%
 * 的屏上一帧 633 ms，同样的 CSS 尺寸、同样的 JS，只把 dpr 换成 1 就回到 16.7 ms。
 *
 * **不是所有满铺的画布都要传它。** 同一块屏上钢琴卷帘的四层 2268×1834 画布一帧
 * 都不掉（网格是细线、音符是几十个小方块，画到的面积很小），所以这个参数只给
 * "画出来的东西盖住大半块画布"的那几层用；细线层（播放头、选区边界、文字）一律
 * 真实 dpr，糊了看得出来。不传就是真实 dpr，老调用方的行为一个字都没变。
 *
 * @param maxDpr 后备存储最多按几倍算。小于等于 0 或不传就按真实 dpr。
 */
export const fitCanvas = (
    canvas: HTMLCanvasElement, maxDpr?: number
): {ctx: CanvasRenderingContext2D; width: number; height: number; dpr: number} | null => {
    const width = canvas.clientWidth || 1;
    const height = canvas.clientHeight || 1;
    const real = window.devicePixelRatio || 1;
    const dpr = maxDpr && maxDpr > 0 ? Math.min(real, maxDpr) : real;
    const w = Math.max(1, Math.floor(width * dpr));
    const h = Math.max(1, Math.floor(height * dpr));
    // 只在真的变了的时候写 —— 给 canvas.width 赋值会清空画布并重新分配后备
    // 存储，每帧无条件写一次等于每帧扔掉一次。
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return null;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return {ctx, width, height, dpr};
};
