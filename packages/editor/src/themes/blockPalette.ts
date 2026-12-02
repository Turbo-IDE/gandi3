/**
 * 积木配色：高对比度 / 深色这类「一套规则换掉所有积木颜色」的预设。
 *
 * 和类别色的关系：类别色（主题里自定义的或 Scratch 原色）是**起点**，配色是叠在上面的
 * 一层推导 —— 积木库给每块积木上色时把它原本的颜色交过来，这里按规则换成配色下的
 * 颜色。内置分类和扩展积木走的是同一条路（gandi-blocks 的 `Block.setPaint`），所以扩展
 * 自己在 getInfo 里声明的颜色也按同一套规则换，不用一个个扩展去配。
 *
 * 推导只看本色（第一档）：积木库里有好几处把「现在的颜色」或父积木的深色原样传回来
 * 重新上色，只认本色才不会被这些调用带偏，同一个本色永远得到同一套颜色。
 *
 * 两套规则参考 Scratch 官方的高对比度和 TurboWarp 的深色积木：
 *
 * - 高对比度：同色相、提高饱和度的浅色填充，黑字；描边用同色相的深色，和填充至少 3:1；
 *   菜单槽再浅一档。黑字对填充至少 10:1（AAA 是 7:1）。
 * - 深色：近黑的同色相填充，描边和字用本色（不够亮就提亮），字对填充至少 7:1、
 *   对菜单槽至少 4.5:1；描边对填充至少 4.5:1。
 *
 * 这个文件不碰 DOM、不碰积木库，单测在 __tests__/blockPalette.mjs。
 */

import {contrast, hslToRgb, parseColour, rgbToHsl, toHex} from './colour';

export const BLOCK_PALETTES = ['default', 'contrast', 'dark'] as const;
export type BlockPalette = typeof BLOCK_PALETTES[number];

export const isBlockPalette = (v: unknown): v is BlockPalette =>
    typeof v === 'string' && (BLOCK_PALETTES as readonly string[]).includes(v);

/** 一块积木在配色下的颜色。键名是积木库认的那几个（Block.setPaint）。 */
export interface BlockPaint {
    /** 身体 */
    primary: string;
    /** 菜单槽（下拉影子）的底，悬停 */
    secondary: string;
    /** 描边 */
    tertiary: string;
    /** 积木上的字 */
    text: string;
    /** 空着的布尔凹槽；不给就用描边色 */
    slot?: string;
}

/** 输入框（数字 / 文本那种白色椭圆）的底色和字色。 */
export interface FieldPaint {
    field: string;
    fieldText: string;
}

/* 阈值：改它们之前先跑单测，看全部内置类别还过不过。 */
export const CONTRAST_TEXT_MIN = 10;
export const CONTRAST_STROKE_MIN = 3;
export const DARK_TEXT_MIN = 7;
export const DARK_TEXT_ON_MENU_MIN = 4.5;
export const DARK_STROKE_MIN = 4.5;

const BLACK = '#000000';

const hex = (h: number, s: number, l: number): string =>
    toHex({...hslToRgb(h, s, l), a: 1}).toUpperCase();

/**
 * 从 l 起往 step 的方向挪亮度，直到 ok 为真或到头。到头了就给到头的那个 ——
 * 调用方的阈值都选在到头之前一定满足的位置（纯白对黑 21:1，纯黑对白 21:1）。
 */
const walkL = (h: number, s: number, l: number, step: number, ok: (c: string) => boolean): string => {
    let x = l;
    for (let i = 0; i < 200; i++) {
        const c = hex(h, s, x);
        if (ok(c)) {
            return c;
        }
        const next = x + step;
        if (next < 0 || next > 1) {
            return hex(h, s, step > 0 ? 1 : 0);
        }
        x = next;
    }
    return hex(h, s, x);
};

/** 灰（饱和度很低）的颜色不加饱和度：加了就凭空多出一个色相。 */
const vivid = (s: number, floor: number): number => (s < 0.12 ? s : Math.max(s, floor));

const contrastPaint = (h: number, s: number, l: number): BlockPaint => {
    const sat = vivid(s, 0.7);
    // 至少比原色亮一截（Scratch 自己那套大约亮 10 到 20 个百分点），再保证黑字够清楚
    const start = Math.max(l, Math.min(0.9, Math.max(l + 0.1, 0.55)));
    const primary = walkL(h, sat, start, 0.01, c => contrast(BLACK, c) >= CONTRAST_TEXT_MIN);
    const pl = rgbToHsl(parseColour(primary)!).l;
    const secondary = hex(h, sat, pl + (1 - pl) * 0.45);
    const tertiary = walkL(h, sat, Math.min(pl, l), -0.01, c => contrast(c, primary) >= CONTRAST_STROKE_MIN);
    return {primary, secondary, tertiary, text: BLACK};
};

const darkPaint = (h: number, s: number, l: number): BlockPaint => {
    const tint = Math.min(s, 0.45);
    const primary = hex(h, tint, 0.12);
    const secondary = hex(h, tint, 0.2);
    const slot = hex(h, tint, 0.06);
    const sat = vivid(s, 0.6);
    const tertiary = walkL(h, sat, Math.max(l, 0.35), 0.01, c => contrast(c, primary) >= DARK_STROKE_MIN);
    const text = walkL(h, sat, Math.max(l, 0.35), 0.01, c =>
        contrast(c, primary) >= DARK_TEXT_MIN && contrast(c, secondary) >= DARK_TEXT_ON_MENU_MIN);
    return {primary, secondary, tertiary, text, slot};
};

/**
 * 一块积木在这套配色下的颜色。`default` 或认不出的颜色给 null（积木库就按原色画）。
 * 次色、深色这两个参数不参与推导，见文件头。
 */
export const paintBlock = (palette: BlockPalette, primary: string): BlockPaint | null => {
    if (palette === 'default') {
        return null;
    }
    const c = parseColour(primary);
    if (!c) {
        return null;
    }
    const {h, s, l} = rgbToHsl(c);
    return palette === 'contrast' ? contrastPaint(h, s, l) : darkPaint(h, s, l);
};

/** 输入框的配色。`default` 给 null：用主题自己的（配色页推导或高级页钉死的）。 */
export const paletteFields = (palette: BlockPalette): FieldPaint | null => {
    if (palette === 'contrast') {
        return {field: '#FFFFFF', fieldText: '#000000'};
    }
    if (palette === 'dark') {
        return {field: '#2A2C33', fieldText: '#F2F3F5'};
    }
    return null;
};

/**
 * 交给积木库的配色函数（`Blockly.Block.setPaint`）。按本色缓存：一个作品里颜色就那么
 * 几十种，积木却可能上万块。
 */
export const makePainter = (palette: BlockPalette): ((primary: string) => BlockPaint | null) | null => {
    if (palette === 'default') {
        return null;
    }
    const cache = new Map<string, BlockPaint | null>();
    return (primary: string) => {
        const key = String(primary).toUpperCase();
        let hit = cache.get(key);
        if (hit === undefined) {
            hit = paintBlock(palette, key);
            cache.set(key, hit);
        }
        return hit;
    };
};
