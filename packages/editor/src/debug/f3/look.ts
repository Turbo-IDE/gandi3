/**
 * F3 调试信息的外观。
 *
 * 三种样式（精致 / 经典 / 极简）只是三套预设：决定默认值和排法（按节分组 / 逐行 / 无底）。
 * 圆角、毛玻璃、不透明度、描边、字号、数字字体对哪种样式都生效 —— 经典调圆角就是每一行灰条变圆角，
 * 开毛玻璃就是逐行模糊，极简调高不透明度就出现底。这些值全部写成叠加层根上的 CSS 变量，样式表
 * 只读变量，不在每种样式里写死。
 *
 * 改过的项按样式各记一份（`overrides[样式]`），没改的跟着这种样式的默认走；精致样式的圆角、毛玻璃、
 * 强调色、界面字体默认取自当前主题（`--g-radius` / `--g-blur` / `--g-accent` / `--g-font`）。
 * 「恢复跟随主题」清掉当前样式改过的项。
 *
 * 存在本机（localStorage `gandi3.debug.f3.look`），所有作品通用。
 */
import {tm} from '@/i18n';
import {onThemeApplied} from '@/themes/apply';

export type LookStyle = 'refined' | 'classic' | 'minimal';
export type Grouping = 'section' | 'row' | 'none';
export type ColWidth = 'auto' | 'narrow' | 'wide';
export type HeroKind = 'fps' | 'frame' | 'none';

export interface LookValues {
    group: Grouping;
    /** 圆角，px（按 11.5px 字号时） */
    radius: number;
    /** 底的不透明度 0–1 */
    opacity: number;
    /** 毛玻璃，px */
    blur: number;
    border: boolean;
    /** 字号倍数 */
    size: number;
    numFont: 'mono' | 'ui';
    /** 强调色；空串跟主题 */
    accent: string;
    /** 离舞台边的距离，px（按 11.5px 字号时） */
    margin: number;
    colWidth: ColWidth;
    hero: HeroKind;
}

export const STYLE_TEXT: Record<LookStyle, string> = {refined: tm('精致'), classic: tm('经典'), minimal: tm('极简')};
export const GROUP_TEXT: Record<Grouping, string> = {section: tm('按节'), row: tm('逐行'), none: tm('无底')};

/** 主题给的那几个倍数和颜色；读不到按 1 和默认色。 */
export interface ThemeTokens {
    radius: number;
    blur: number;
    accent: string;
    font: string;
    mono: string;
}

let themeCache: ThemeTokens | null = null;
// 主题换了才重读：getComputedStyle 每读一次都可能逼浏览器重算一遍样式
onThemeApplied(() => {
    themeCache = null;
});

export const readTheme = (): ThemeTokens => {
    if (themeCache) return themeCache;
    const cs = getComputedStyle(document.documentElement);
    const n = (name: string): number => {
        const v = parseFloat(cs.getPropertyValue(name));
        return Number.isFinite(v) ? v : 1;
    };
    themeCache = {
        radius: n('--g-radius'),
        blur: n('--g-blur'),
        accent: cs.getPropertyValue('--g-accent').trim() || '#62d0ff',
        font: cs.getPropertyValue('--g-font').trim(),
        mono: cs.getPropertyValue('--g-font-mono').trim()
    };
    return themeCache;
};

/** 一种样式的默认值（主题相关的那几项现算）。 */
export const styleDefaults = (style: LookStyle, theme: ThemeTokens): LookValues => {
    const common = {size: 1, accent: '', margin: 10, colWidth: 'auto' as ColWidth, hero: 'fps' as HeroKind};
    if (style === 'classic') {
        return {...common, group: 'row', radius: 0, opacity: 0.75, blur: 0, border: false, numFont: 'mono', margin: 6};
    }
    if (style === 'minimal') {
        return {...common, group: 'none', radius: 0, opacity: 0, blur: 0, border: false, numFont: 'mono'};
    }
    return {
        ...common,
        group: 'section',
        radius: Math.round(8 * theme.radius * 10) / 10,
        opacity: 0.58,
        blur: Math.round(10 * theme.blur * 10) / 10,
        border: true,
        numFont: 'mono'
    };
};

/** 默认取自主题的那几项（外观面板上标「主题」）。 */
export const THEMED: (keyof LookValues)[] = ['radius', 'blur', 'accent'];

export interface LookDoc {
    style: LookStyle;
    overrides: Partial<Record<LookStyle, Partial<LookValues>>>;
}

const KEY = 'gandi3.debug.f3.look';

const read = (): LookDoc => {
    try {
        const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
        if (raw && typeof raw === 'object') {
            const style: LookStyle = ['refined', 'classic', 'minimal'].includes(raw.style) ? raw.style : 'refined';
            const overrides = raw.overrides && typeof raw.overrides === 'object' ? raw.overrides : {};
            return {style, overrides};
        }
    } catch {
        // 坏了用默认
    }
    return {style: 'refined', overrides: {}};
};

let doc: LookDoc = read();
const listeners = new Set<() => void>();

export const lookDoc = (): LookDoc => doc;
export const onLook = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

const save = (): void => {
    try {
        localStorage.setItem(KEY, JSON.stringify(doc));
    } catch {
        // 记不住而已
    }
    for (const fn of [...listeners]) fn();
};

const clampValues = (v: Partial<LookValues>): Partial<LookValues> => {
    const out: Partial<LookValues> = {};
    if (v.group && ['section', 'row', 'none'].includes(v.group)) out.group = v.group;
    if (typeof v.radius === 'number') out.radius = Math.max(0, Math.min(20, v.radius));
    if (typeof v.opacity === 'number') out.opacity = Math.max(0, Math.min(1, v.opacity));
    if (typeof v.blur === 'number') out.blur = Math.max(0, Math.min(30, v.blur));
    if (typeof v.border === 'boolean') out.border = v.border;
    if (typeof v.size === 'number') out.size = Math.max(0.7, Math.min(1.6, v.size));
    if (v.numFont === 'mono' || v.numFont === 'ui') out.numFont = v.numFont;
    if (typeof v.accent === 'string') out.accent = v.accent.slice(0, 40);
    if (typeof v.margin === 'number') out.margin = Math.max(0, Math.min(40, v.margin));
    if (v.colWidth && ['auto', 'narrow', 'wide'].includes(v.colWidth)) out.colWidth = v.colWidth;
    if (v.hero && ['fps', 'frame', 'none'].includes(v.hero)) out.hero = v.hero;
    return out;
};

/** 此刻生效的值：样式默认 + 这种样式下改过的项。 */
export const effectiveLook = (theme: ThemeTokens = readTheme()): LookValues & {style: LookStyle} => ({
    ...styleDefaults(doc.style, theme),
    ...clampValues(doc.overrides[doc.style] || {}),
    style: doc.style
});

/** 这一项是不是改过（外观面板上没改过、又取自主题的那几项标「主题」）。 */
export const isOverridden = (key: keyof LookValues): boolean => key in (doc.overrides[doc.style] || {});

export const setLookStyle = (style: LookStyle): void => {
    doc = {...doc, style};
    save();
};

export const setLook = (patch: Partial<LookValues>): void => {
    const own = {...(doc.overrides[doc.style] || {}), ...clampValues(patch)};
    /*
     * 选「无底」就是把底的不透明度拉到 0；从「无底」换回去而底还是 0 时，回到这种样式默认的不透明度，
     * 不然换了分组什么也看不出来。
     */
    if (patch.group === 'none') {
        own.opacity = 0;
    } else if (patch.group && (own.opacity === 0 || effectiveLook().opacity === 0)) {
        const def = styleDefaults(doc.style, readTheme()).opacity;
        own.opacity = def > 0 ? def : 0.58;
    }
    doc = {...doc, overrides: {...doc.overrides, [doc.style]: own}};
    save();
};

/** 恢复跟随主题：当前样式改过的项全清掉。 */
export const resetLook = (): void => {
    const overrides = {...doc.overrides};
    delete overrides[doc.style];
    doc = {...doc, overrides};
    save();
};

/** 当前样式有没有改过任何一项。 */
export const lookCustomised = (): boolean => Object.keys(doc.overrides[doc.style] || {}).length > 0;

/** 根元素上那组变量。字号由舞台大小算出来后传进来。 */
export const lookVars = (v: LookValues, theme: ThemeTokens, fontPx: number): Record<string, string> => {
    const k = 1 / 11.5;
    const accent = v.accent || theme.accent || '#62d0ff';
    const uiFont = `${theme.font ? `${theme.font}, ` : ''}"Inter", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif`;
    const mono = `${theme.mono ? `${theme.mono}, ` : ''}"JetBrains Mono", "Cascadia Mono", Consolas, ui-monospace, "Microsoft YaHei", monospace`;
    return {
        '--f3-fs': `${fontPx.toFixed(2)}px`,
        '--f3-r': `${(v.radius * k).toFixed(3)}em`,
        '--f3-op': String(v.opacity),
        '--f3-blur': `${(v.blur * k).toFixed(3)}em`,
        '--f3-bw': v.border ? '1px' : '0px',
        '--f3-m': `${(v.margin * k).toFixed(3)}em`,
        '--f3-accent': accent,
        '--f3-ui': uiFont,
        '--f3-mono': mono,
        '--f3-num': v.numFont === 'mono' ? 'var(--f3-mono)' : 'var(--f3-ui)',
        // 底几乎透明时文字自己带描影，压在花的画面上也读得出来
        // 多层：贴字的一圈勾边 + 下方投影 + 一层散开的暗晕，白底、花底上都分得出笔画
        '--f3-shadow': v.opacity < 0.25 ?
            '0 0 1px rgb(0 0 0), 0 0 2px rgb(0 0 0 / 95%), 0 1px 3px rgb(0 0 0 / 90%), 0 0 8px rgb(0 0 0 / 60%)' : 'none',
        '--f3-col': v.colWidth === 'narrow' ? '22em' : v.colWidth === 'wide' ? '34em' : '28.7em'
    };
};
