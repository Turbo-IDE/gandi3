import {Doc, Effect, Fill, RasterNode, SceneNode, Stroke, isGradient} from './doc';
import {RGBA, parseColour} from './recolor';
import {toCanvas, withPixels} from './raster';

/**
 * 替换颜色：用到颜色 A 的地方都换成 B。
 *
 * 跟「调色」不是一回事：调色是所有颜色一起转色相、乘饱和和明度，换的是整体的调子；
 * 这里只动 A 那一个颜色 —— 把红衣服换成蓝衣服，皮肤和头发不动。做角色的换色变体
 * 靠的就是它。
 *
 * **差多少带多少。** 离 A 不远的颜色（容差以内）按它和 A 的差值挪到 B 旁边：比 A
 * 深一点的换成比 B 深一点的。于是同一块衣服上的高光和阴影换完还在，位图边缘那一圈
 * 半透明的过渡也跟着换，不会留一圈原色的毛边。容差为 0 时只认一模一样的颜色 ——
 * 像素画要的就是这个。
 *
 * 透明度不参与比较，原样留着再乘上 B 的：一圈抗锯齿的边是「A 色、半透明」，换完
 * 是「B 色、同样半透明」。
 *
 * 矢量里认得的颜色：纯色填充、描边、渐变的每个色标、阴影和内阴影的颜色；组和蒙版
 * 往里走，文字也算；混在矢量造型里的位图节点逐像素换。图片填充不动。
 */

export interface Swap {
    from: RGBA;
    to: RGBA;
    /** 每个通道最多差多少还算 A，0..255。 */
    tolerance: number;
}

const clamp255 = (v: number): number => Math.max(0, Math.min(255, Math.round(v)));

const near = (r: number, g: number, b: number, swap: Swap): boolean =>
    Math.abs(r - swap.from.r) <= swap.tolerance &&
    Math.abs(g - swap.from.g) <= swap.tolerance &&
    Math.abs(b - swap.from.b) <= swap.tolerance;

const hex2 = (v: number): string => clamp255(v).toString(16).padStart(2, '0');

/** `#rrggbb`，透明度不计：调色板和比较都按它。 */
export const hexOf = (c: {r: number; g: number; b: number}): string =>
    `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;

/**
 * 换一个颜色字符串；不是 A 就原样返回同一个字符串（调用方靠「是不是同一个」认出
 * 没变，整张造型没变就不写回）。
 *
 * 写回去尽量照原来的写法：原来是 `#rrggbb` 还给 `#rrggbb`，带透明度的给 `rgba()`。
 */
export const swapColour = (colour: string, swap: Swap): string => {
    const c = parseColour(colour);
    if (!c || !near(c.r, c.g, c.b, swap)) {
        return colour;
    }
    const r = clamp255(swap.to.r + (c.r - swap.from.r));
    const g = clamp255(swap.to.g + (c.g - swap.from.g));
    const b = clamp255(swap.to.b + (c.b - swap.from.b));
    const a = Math.max(0, Math.min(1, c.a * swap.to.a));
    if (a >= 1 && colour.trim().startsWith('#')) {
        return hexOf({r, g, b});
    }
    return `rgba(${r}, ${g}, ${b}, ${Number(a.toFixed(3))})`;
};

const swapFill = (fill: Fill, swap: Swap): Fill => {
    if (fill.kind === 'solid') {
        const colour = swapColour(fill.colour, swap);
        return colour === fill.colour ? fill : {...fill, colour};
    }
    if (isGradient(fill)) {
        let changed = false;
        const stops = fill.stops.map(stop => {
            const colour = swapColour(stop.colour, swap);
            if (colour === stop.colour) {
                return stop;
            }
            changed = true;
            return {...stop, colour};
        });
        return changed ? {...fill, stops} : fill;
    }
    return fill;
};

const swapStroke = (stroke: Stroke, swap: Swap): Stroke => {
    const fill = swapFill(stroke.fill, swap);
    return fill === stroke.fill ? stroke : {...stroke, fill};
};

const swapEffect = (effect: Effect, swap: Swap): Effect => {
    if (effect.kind !== 'dropShadow' && effect.kind !== 'innerShadow') {
        return effect;
    }
    const colour = swapColour(effect.colour, swap);
    return colour === effect.colour ? effect : {...effect, colour};
};

/** 一串东西逐个换；一个都没变就还是原来那个数组。 */
const each = <T>(list: T[] | undefined, fn: (item: T) => T): T[] | undefined => {
    if (!list) {
        return list;
    }
    let changed = false;
    const out = list.map(item => {
        const next = fn(item);
        if (next !== item) {
            changed = true;
        }
        return next;
    });
    return changed ? out : list;
};

/**
 * 一张画布上的像素就地换掉，返回换了多少个。全透明的不算：它们的颜色值没有意义，
 * 换了也看不见，只会让「换了几个」这个数不准。
 */
export const swapPixels = (data: Uint8ClampedArray, swap: Swap): number => {
    let changed = 0;
    const dr = swap.to.r - swap.from.r;
    const dg = swap.to.g - swap.from.g;
    const db = swap.to.b - swap.from.b;
    const alpha = swap.to.a;
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] === 0 || !near(data[i], data[i + 1], data[i + 2], swap)) {
            continue;
        }
        data[i] = clamp255(data[i] + dr);
        data[i + 1] = clamp255(data[i + 1] + dg);
        data[i + 2] = clamp255(data[i + 2] + db);
        if (alpha < 1) {
            data[i + 3] = clamp255(data[i + 3] * alpha);
        }
        changed++;
    }
    return changed;
};

/** 一张画布换一遍；一个像素都没换就返回 null。 */
export const swapCanvas = (canvas: HTMLCanvasElement, swap: Swap): HTMLCanvasElement | null => {
    const out = document.createElement('canvas');
    out.width = canvas.width;
    out.height = canvas.height;
    const ctx = out.getContext('2d', {willReadFrequently: true});
    if (!ctx || out.width === 0 || out.height === 0) {
        return null;
    }
    ctx.drawImage(canvas, 0, 0);
    const pixels = ctx.getImageData(0, 0, out.width, out.height);
    if (swapPixels(pixels.data, swap) === 0) {
        return null;
    }
    ctx.putImageData(pixels, 0, 0);
    return out;
};

const swapRaster = (node: RasterNode, swap: Swap): RasterNode => {
    const done = swapCanvas(toCanvas(node), swap);
    return done ? withPixels(node, done) : node;
};

export const swapNode = (node: SceneNode, swap: Swap): SceneNode => {
    const effects = each(node.effects, e => swapEffect(e, swap));
    let next: SceneNode = effects === node.effects ? node : {...node, effects} as SceneNode;
    if (next.kind === 'path' || next.kind === 'text') {
        const fills = each(next.fills, f => swapFill(f, swap)) ?? next.fills;
        const strokes = each(next.strokes, s => swapStroke(s, swap)) ?? next.strokes;
        if (fills !== next.fills || strokes !== next.strokes) {
            next = {...next, fills, strokes};
        }
    } else if (next.kind === 'group') {
        const children = each(next.children, c => swapNode(c, swap)) ?? next.children;
        if (children !== next.children) {
            next = {...next, children};
        }
    } else if (next.kind === 'raster') {
        next = swapRaster(next, swap);
    }
    return next;
};

/** 整张造型换一遍；什么都没换就还是原来那份文档。 */
export const swapDoc = (doc: Doc, swap: Swap): Doc => {
    const children = each(doc.children, n => swapNode(n, swap)) ?? doc.children;
    return children === doc.children ? doc : {...doc, children};
};

/* 用到了哪些颜色 ----------------------------------------------------------- */

/**
 * 一张造型用到的颜色和各自的分量。
 *
 * 分量加起来是 1：矢量按「用了几处」、位图按像素数，各自先归一，几张造型的调色板
 * 才能放在一起比 —— 不然一张 480×360 的位图几十万个像素，矢量造型里的颜色永远排
 * 不上号。
 */
export type Palette = Map<string, number>;

const addColour = (into: Palette, colour: string, weight = 1): void => {
    const c = parseColour(colour);
    if (!c || c.a === 0) {
        return;
    }
    const key = hexOf(c);
    into.set(key, (into.get(key) ?? 0) + weight);
};

const addFill = (into: Palette, fill: Fill): void => {
    if (fill.on === false) {
        return;
    }
    if (fill.kind === 'solid') {
        addColour(into, fill.colour);
    } else if (isGradient(fill)) {
        for (const stop of fill.stops) {
            addColour(into, stop.colour);
        }
    }
};

/** 一张画布上的像素颜色，按像素数计。 */
export const pixelPalette = (canvas: HTMLCanvasElement | ImageData, into: Palette = new Map()): Palette => {
    let data: Uint8ClampedArray;
    if (canvas instanceof HTMLCanvasElement) {
        const ctx = canvas.getContext('2d', {willReadFrequently: true});
        if (!ctx || canvas.width === 0 || canvas.height === 0) {
            return into;
        }
        data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    } else {
        data = canvas.data;
    }
    // 位图可能有几十万种颜色（照片），先按整数键数，最后再转成 hex。
    const counts = new Map<number, number>();
    for (let i = 0; i < data.length; i += 4) {
        // 太透明的边角不算：它们是抗锯齿的过渡，不是画的人挑的颜色。
        if (data[i + 3] < 128) {
            continue;
        }
        const key = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [key, n] of counts) {
        const hex = `#${key.toString(16).padStart(6, '0')}`;
        into.set(hex, (into.get(hex) ?? 0) + n);
    }
    return into;
};

const nodePalette = (node: SceneNode, into: Palette): void => {
    if (node.hidden) {
        return;
    }
    for (const effect of node.effects ?? []) {
        if ((effect.kind === 'dropShadow' || effect.kind === 'innerShadow') && effect.on !== false) {
            addColour(into, effect.colour);
        }
    }
    if (node.kind === 'path' || node.kind === 'text') {
        for (const fill of node.fills) {
            addFill(into, fill);
        }
        for (const stroke of node.strokes) {
            if (stroke.on !== false) {
                addFill(into, stroke.fill);
            }
        }
    } else if (node.kind === 'group') {
        for (const child of node.children) {
            nodePalette(child, into);
        }
    } else if (node.kind === 'raster') {
        // 混在矢量里的位图：像素和矢量的「处」不是一个量纲，整张位图按一处算，
        // 里面各色按像素比例分。
        const pixels = pixelPalette(toCanvas(node));
        const total = [...pixels.values()].reduce((s, n) => s + n, 0);
        if (total > 0) {
            for (const [hex, n] of pixels) {
                into.set(hex, (into.get(hex) ?? 0) + (n / total));
            }
        }
    }
};

/** 一张造型（文档）用到的颜色，分量已经归一。 */
export const docPalette = (doc: Doc): Palette => {
    const raw: Palette = new Map();
    for (const node of doc.children) {
        nodePalette(node, raw);
    }
    return normalised(raw);
};

/** 分量归一到加起来是 1。 */
export const normalised = (raw: Palette): Palette => {
    const total = [...raw.values()].reduce((s, n) => s + n, 0);
    if (total <= 0) {
        return new Map();
    }
    const out: Palette = new Map();
    for (const [hex, n] of raw) {
        out.set(hex, n / total);
    }
    return out;
};

/** 几张造型的调色板并起来，分量大的在前，最多 limit 个。 */
export const topColours = (palettes: Palette[], limit: number): string[] => {
    const sum: Palette = new Map();
    for (const p of palettes) {
        for (const [hex, n] of p) {
            sum.set(hex, (sum.get(hex) ?? 0) + n);
        }
    }
    return [...sum.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit)
        .map(([hex]) => hex);
};
