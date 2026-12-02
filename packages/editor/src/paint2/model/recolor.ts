import {Fill, Stroke, isGradient} from './doc';

/**
 * 调整颜色:把选中图形里所有颜色的色相转一转、饱和度/明度乘一乘。
 *
 * 纯色直接调,渐变逐个色标调。解析不了的颜色('none'/命名色)原样留着。色相是加
 * 度数(0..360 绕回),饱和度/明度是乘系数(1 不变)。
 */

export interface RGBA {
    r: number;
    g: number;
    b: number;
    a: number;
}

/** `#rgb` `#rgba` `#rrggbb` `#rrggbbaa` `rgb()` `rgba()`；别的（命名色、'none'）给 null。 */
export const parseColour = (s: string): RGBA | null => {
    const str = s.trim();
    const hex = str.match(/^#([0-9a-f]{3,8})$/i);
    if (hex) {
        let h = hex[1];
        if (h.length === 3 || h.length === 4) {
            h = h.split('').map(c => c + c).join('');
        }
        return {
            r: parseInt(h.slice(0, 2), 16),
            g: parseInt(h.slice(2, 4), 16),
            b: parseInt(h.slice(4, 6), 16),
            a: h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
        };
    }
    const rgb = str.match(/^rgba?\(([^)]+)\)$/i);
    if (rgb) {
        const p = rgb[1].split(',').map(x => parseFloat(x));
        if (p.length >= 3) {
            return {r: p[0], g: p[1], b: p[2], a: p.length >= 4 ? p[3] : 1};
        }
    }
    return null;
};

const rgbToHsl = (c: RGBA): {h: number; s: number; l: number; a: number} => {
    const r = c.r / 255;
    const g = c.g / 255;
    const b = c.b / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;
    const d = max - min;
    if (d > 1e-9) {
        s = d / (1 - Math.abs((2 * l) - 1));
        if (max === r) {
            h = ((g - b) / d) % 6;
        } else if (max === g) {
            h = ((b - r) / d) + 2;
        } else {
            h = ((r - g) / d) + 4;
        }
        h *= 60;
        if (h < 0) {
            h += 360;
        }
    }
    return {h, s, l, a: c.a};
};

const hslToRgb = (h: number, s: number, l: number, a: number): RGBA => {
    const c = (1 - Math.abs((2 * l) - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - (c / 2);
    let r = 0;
    let g = 0;
    let b = 0;
    if (h < 60) {
        [r, g, b] = [c, x, 0];
    } else if (h < 120) {
        [r, g, b] = [x, c, 0];
    } else if (h < 180) {
        [r, g, b] = [0, c, x];
    } else if (h < 240) {
        [r, g, b] = [0, x, c];
    } else if (h < 300) {
        [r, g, b] = [x, 0, c];
    } else {
        [r, g, b] = [c, 0, x];
    }
    return {r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255, a};
};

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** 一个颜色字符串调色相/饱和/明度。dHue 度,sMul/lMul 系数。 */
export const shiftColour = (colour: string, dHue: number, sMul: number, lMul: number): string => {
    const rgba = parseColour(colour);
    if (!rgba) {
        return colour;
    }
    const hsl = rgbToHsl(rgba);
    const h = ((hsl.h + dHue) % 360 + 360) % 360;
    const s = clamp(hsl.s * sMul, 0, 1);
    const l = clamp(hsl.l * lMul, 0, 1);
    const out = hslToRgb(h, s, l, hsl.a);
    return `rgba(${Math.round(out.r)}, ${Math.round(out.g)}, ${Math.round(out.b)}, ${Number(out.a.toFixed(3))})`;
};

/** 把一层填充里的颜色都调一遍(纯色 + 渐变色标)。 */
export const shiftFill = (fill: Fill, dHue: number, sMul: number, lMul: number): Fill => {
    if (fill.kind === 'solid') {
        return {...fill, colour: shiftColour(fill.colour, dHue, sMul, lMul)};
    }
    if (isGradient(fill)) {
        return {...fill, stops: fill.stops.map(stop => ({
            ...stop, colour: shiftColour(stop.colour, dHue, sMul, lMul)
        }))};
    }
    return fill;
};

export const shiftStroke = (stroke: Stroke, dHue: number, sMul: number, lMul: number): Stroke => ({
    ...stroke,
    fill: shiftFill(stroke.fill, dHue, sMul, lMul)
});
