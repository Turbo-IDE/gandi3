/**
 * 颜色的小算术：解析、合成、调亮度、算对比度。
 *
 * 不走 canvas —— 主题引擎在第一帧之前就要算出整套令牌，那时候不想碰 DOM；而且
 * 这里的输入全是引擎自己写出去的具体色值（hex / rgb / hsl），不需要浏览器帮忙
 * 认 color-mix 那种东西。
 */

export interface RGBA {
    r: number;
    g: number;
    b: number;
    /** 0..1 */
    a: number;
}

const clamp = (n: number, lo: number, hi: number): number => (n < lo ? lo : n > hi ? hi : n);
const byte = (n: number): number => Math.round(clamp(n, 0, 255));

const NAMED: Record<string, RGBA> = {
    transparent: {r: 0, g: 0, b: 0, a: 0},
    white: {r: 255, g: 255, b: 255, a: 1},
    black: {r: 0, g: 0, b: 0, a: 1}
};

/** 认 #rgb / #rgba / #rrggbb / #rrggbbaa / rgb() / rgba() / hsl() / hsla() 和三个名字；认不出来给 null。 */
export const parseColour = (input: string | null | undefined): RGBA | null => {
    if (!input) {
        return null;
    }
    const s = input.trim().toLowerCase();
    if (NAMED[s]) {
        return {...NAMED[s]};
    }
    const hex = s.match(/^#([0-9a-f]{3,8})$/);
    if (hex) {
        let h = hex[1];
        if (h.length === 3 || h.length === 4) {
            h = h.split('').map(c => c + c).join('');
        }
        if (h.length !== 6 && h.length !== 8) {
            return null;
        }
        return {
            r: parseInt(h.slice(0, 2), 16),
            g: parseInt(h.slice(2, 4), 16),
            b: parseInt(h.slice(4, 6), 16),
            a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
        };
    }
    const fn = s.match(/^(rgba?|hsla?)\(([^)]*)\)$/);
    if (!fn) {
        return null;
    }
    // 逗号和空格两种写法都认：rgb(1, 2, 3) / rgb(1 2 3 / 50%)
    const parts = fn[2].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean);
    if (parts.length < 3) {
        return null;
    }
    const num = (t: string, scale = 1): number => {
        if (t.endsWith('%')) {
            return (parseFloat(t) / 100) * scale;
        }
        const v = parseFloat(t);
        return Number.isFinite(v) ? v : 0;
    };
    const alpha = parts.length >= 4 ? clamp(parts[3].endsWith('%') ? parseFloat(parts[3]) / 100 : parseFloat(parts[3]), 0, 1) : 1;
    if (fn[1].startsWith('rgb')) {
        return {r: byte(num(parts[0], 255)), g: byte(num(parts[1], 255)), b: byte(num(parts[2], 255)), a: alpha};
    }
    const hue = parseFloat(parts[0]);
    const {r, g, b} = hslToRgb(Number.isFinite(hue) ? hue : 0, num(parts[1]) * (parts[1].endsWith('%') ? 1 : 0.01), num(parts[2]) * (parts[2].endsWith('%') ? 1 : 0.01));
    return {r, g, b, a: alpha};
};

const hex2 = (n: number): string => byte(n).toString(16).padStart(2, '0');

/** #rrggbb，不带透明度。 */
export const toHex = (c: RGBA): string => `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;

/** 不透明就是 #rrggbb，否则 rgba()。 */
export const toCss = (c: RGBA): string =>
    (c.a >= 0.999 ? toHex(c) : `rgba(${byte(c.r)}, ${byte(c.g)}, ${byte(c.b)}, ${Number(clamp(c.a, 0, 1).toFixed(3))})`);

/** 同一个颜色换个透明度。认不出来的颜色原样还回去。 */
export const withAlpha = (colour: string, alpha: number): string => {
    const c = parseColour(colour);
    return c ? toCss({...c, a: clamp(alpha, 0, 1)}) : colour;
};

/** 把 fg 压在不透明的 bg 上，得到不透明的结果。 */
export const compositeOver = (fg: string, bg: string): string => {
    const f = parseColour(fg);
    const b = parseColour(bg);
    if (!f) {
        return bg;
    }
    if (!b || f.a >= 0.999) {
        return toHex(f);
    }
    const a = f.a;
    return toHex({
        r: f.r * a + b.r * (1 - a),
        g: f.g * a + b.g * (1 - a),
        b: f.b * a + b.b * (1 - a),
        a: 1
    });
};

/** a 和 b 之间按 t（0 全是 a，1 全是 b）取一个。 */
export const mix = (a: string, b: string, t: number): string => {
    const x = parseColour(a);
    const y = parseColour(b);
    if (!x || !y) {
        return a;
    }
    const k = clamp(t, 0, 1);
    return toCss({
        r: x.r + (y.r - x.r) * k,
        g: x.g + (y.g - x.g) * k,
        b: x.b + (y.b - x.b) * k,
        a: x.a + (y.a - x.a) * k
    });
};

export interface HSL {
    /** 0..360 */
    h: number;
    /** 0..1 */
    s: number;
    /** 0..1 */
    l: number;
}

export const rgbToHsl = (c: RGBA): HSL => {
    const r = c.r / 255;
    const g = c.g / 255;
    const b = c.b / 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) {
        return {h: 0, s: 0, l};
    }
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h = 0;
    if (max === r) {
        h = ((g - b) / d) + (g < b ? 6 : 0);
    } else if (max === g) {
        h = ((b - r) / d) + 2;
    } else {
        h = ((r - g) / d) + 4;
    }
    return {h: h * 60, s, l};
};

export const hslToRgb = (h: number, s: number, l: number): {r: number; g: number; b: number} => {
    const hh = (((h % 360) + 360) % 360) / 360;
    const ss = clamp(s, 0, 1);
    const ll = clamp(l, 0, 1);
    if (ss === 0) {
        const v = ll * 255;
        return {r: v, g: v, b: v};
    }
    const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
    const p = 2 * ll - q;
    const at = (t0: number): number => {
        let t = t0;
        if (t < 0) {
            t += 1;
        }
        if (t > 1) {
            t -= 1;
        }
        if (t < 1 / 6) {
            return p + (q - p) * 6 * t;
        }
        if (t < 1 / 2) {
            return q;
        }
        if (t < 2 / 3) {
            return p + (q - p) * (2 / 3 - t) * 6;
        }
        return p;
    };
    return {r: at(hh + 1 / 3) * 255, g: at(hh) * 255, b: at(hh - 1 / 3) * 255};
};

/** 亮度加减几个百分点，色相和饱和度不动。 */
export const adjustL = (colour: string, delta: number): string => {
    const c = parseColour(colour);
    if (!c) {
        return colour;
    }
    const hsl = rgbToHsl(c);
    const {r, g, b} = hslToRgb(hsl.h, hsl.s, clamp(hsl.l + delta / 100, 0, 1));
    return toCss({r, g, b, a: c.a});
};

/** 直接把亮度定到某个百分点。 */
export const setL = (colour: string, l: number): string => {
    const c = parseColour(colour);
    if (!c) {
        return colour;
    }
    const hsl = rgbToHsl(c);
    const {r, g, b} = hslToRgb(hsl.h, hsl.s, clamp(l / 100, 0, 1));
    return toCss({r, g, b, a: c.a});
};

/** 饱和度乘一个系数。 */
export const scaleS = (colour: string, factor: number): string => {
    const c = parseColour(colour);
    if (!c) {
        return colour;
    }
    const hsl = rgbToHsl(c);
    const {r, g, b} = hslToRgb(hsl.h, clamp(hsl.s * factor, 0, 1), hsl.l);
    return toCss({r, g, b, a: c.a});
};

/** 用某个颜色的色相，配上给定的饱和度和亮度。 */
export const withHueOf = (hueSource: string, s: number, l: number): string => {
    const c = parseColour(hueSource);
    const h = c ? rgbToHsl(c).h : 220;
    const {r, g, b} = hslToRgb(h, s, l);
    return toHex({r, g, b, a: 1});
};

/** WCAG 相对亮度，0..1。 */
export const luminance = (colour: string): number => {
    const c = parseColour(colour);
    if (!c) {
        return 0;
    }
    const lin = (v: number): number => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
};

/** WCAG 对比度，1..21。半透明的前景先压在背景上再算。 */
export const contrast = (fg: string, bg: string): number => {
    const solidBg = compositeOver(bg, '#000000');
    const solidFg = compositeOver(fg, solidBg);
    const a = luminance(solidFg);
    const b = luminance(solidBg);
    const [hi, lo] = a > b ? [a, b] : [b, a];
    return (hi + 0.05) / (lo + 0.05);
};

/** 这个底色上该用黑字还是白字。 */
export const inkOn = (bg: string): string => (luminance(bg) > 0.4 ? '#000000' : '#ffffff');

/** 是不是一个能认出来的颜色。 */
export const isColour = (s: string): boolean => parseColour(s) !== null;

/** 两个颜色像不像：每个通道差不超过 tol。 */
export const nearColour = (a: string, b: string, tol = 6): boolean => {
    const x = parseColour(a);
    const y = parseColour(b);
    if (!x || !y) {
        return a === b;
    }
    return Math.abs(x.r - y.r) <= tol && Math.abs(x.g - y.g) <= tol &&
        Math.abs(x.b - y.b) <= tol && Math.abs(x.a - y.a) <= 0.02;
};
