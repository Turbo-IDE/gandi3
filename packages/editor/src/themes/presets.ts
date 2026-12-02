/**
 * 内置主题。
 *
 * 「深色」「浅色」两套就是 theme.css 里那两块的 JSON 版，每一项都钉死（overrides
 * 写满），所以算出来的变量表跟样式表里的一字不差。其余几套各占一种风格：颜色之外，
 * 圆角、阴影、毛玻璃、浮窗透明、字体、积木的凸起 / 圆角 / 帽子 / 字号、类别色都
 * 用上了 —— 它们既是现成的选择，也是「这些地方都能改」的示范。每套只认准一两样，
 * 一眼就分得出来；样样都动的话反而记不住哪套是哪套。
 *
 * 内置的永远不落盘、不能改；改了自动另存成自己的一套（见 store.ts）。
 */

import {
    BlockShape, CategoryKey, DEFAULT_BLOCK_SHAPE, DEFAULT_FONTS, DEFAULT_SHAPE, ThemeDoc, Triple
} from './model';
import {tm} from '@/i18n';

const empty = {categories: {}, background: null, css: ''};

export const DARK: ThemeDoc = {
    version: 1,
    id: 'dark',
    name: tm('深色'),
    base: 'dark',
    builtin: true,
    description: tm('Gandi 2.0 的深色主题（默认）'),
    colours: {
        bg: '#16191f', panel: '#242731', text: '#ffffff', textDim: '#9ca3af',
        line: '#3e495b', accent: '#2d8cff', danger: '#fa594c', onAccent: '#ffffff'
    },
    /*
     * 一条覆盖都不写：二十几个表面色全部由 derive('dark', colours) 推出来。
     *
     * 从前这里逐项抄的是 Gandi 2.0 的深色，和公式推出来的差一点点（十三个令牌，
     * 每个差一两个色阶）。结果是「新建一套深色主题」和「内置深色」看上去几乎一样、
     * 又不完全一样 —— 那种说不清哪里不对的细微差别最难受。现在两边是同一套值。
     */
    overrides: {},
    shape: {...DEFAULT_SHAPE},
    fonts: {...DEFAULT_FONTS},
    ...empty
};

export const LIGHT: ThemeDoc = {
    version: 1,
    id: 'light',
    name: tm('浅色'),
    base: 'light',
    builtin: true,
    description: tm('Gandi 2.0 的浅色'),
    colours: {
        bg: '#d7dde4', panel: '#ffffff', text: '#262b33', textDim: '#828997',
        line: '#e8eaed', accent: '#2d8cff', danger: '#fa594c', onAccent: '#ffffff'
    },
    overrides: {
        bg: '#d7dde4', page: '#e3e5e8', panel: '#ffffff', 'panel-head': '#f7f7f7',
        line: '#e8eaed', 'line-strong': '#d2d4d7', hover: '#e8eaeb', input: '#f1f3f5', btn: '#f7f7f7',
        text: '#262b33', 'text-dim': '#828997', accent: '#2d8cff', danger: '#fa594c',
        'on-accent': '#ffffff', 'on-danger': '#ffffff', warn: '#b8730b', thumb: '#f3f4f6',
        'track-1': '#2d6fe0', 'track-2': '#10916d', 'track-3': '#b8730b', 'track-4': '#d4436b',
        'track-5': '#7c4dd6', 'track-6': '#0f8fae', 'track-7': '#5d8b12', 'track-8': '#cf6224',
        'blocks-workspace': '#e3e5e8', 'blocks-grid': '#d7dde4', 'blocks-flyout': '#f5f6fa',
        'blocks-toolbox': '#f7f7f7', 'blocks-toolbox-text': '#262b33', 'blocks-toolbox-selected': '#e8eaed',
        'blocks-scrollbar': '#d2d4d7', 'blocks-field-text': '#575e75', 'blocks-field': '#ffffff',
        'blocks-insertion': '#000000', 'blocks-report-bg': '#ffffff', 'blocks-report-border': '#d2d4d7',
        'monitor-bg': '#3b414d', 'monitor-head': '#2e3644', 'monitor-line': '#1d2634', 'monitor-text': '#ffffff'
    },
    shape: {...DEFAULT_SHAPE, shadow: 0.55},
    fonts: {...DEFAULT_FONTS},
    ...empty
};

/* 跟主题工作室「字体」页那三档一样的字体族；那边是给人点的，这边是预设自己用。 */
const ROUND = "'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei UI', 'Noto Sans SC', system-ui, sans-serif";
const SERIF = "'Noto Serif SC', 'Songti SC', 'SimSun', Georgia, serif";
const MONO = "ui-monospace, 'Cascadia Code', 'JetBrains Mono', Consolas, 'Microsoft YaHei', monospace";

/** 淡一档的类别色：Scratch 那套各调浅、去一点饱和，三级色的深浅关系照旧。 */
const PASTEL: Partial<Record<CategoryKey, Triple>> = {
    motion: {primary: '#7fb0ff', secondary: '#6a9cf0', tertiary: '#5a8ce0'},
    looks: {primary: '#b39cff', secondary: '#a088f0', tertiary: '#9078e0'},
    sounds: {primary: '#e08de0', secondary: '#d07ad2', tertiary: '#c06ac2'},
    control: {primary: '#ffc46b', secondary: '#f0b35a', tertiary: '#dea34a'},
    event: {primary: '#ffd166', secondary: '#f0c055', tertiary: '#dfb045'},
    sensing: {primary: '#7dcbe6', secondary: '#66bbd8', tertiary: '#52a8c6'},
    pen: {primary: '#5ecdac', secondary: '#4dbd9c', tertiary: '#3fac8c'},
    operators: {primary: '#86d386', secondary: '#72c372', tertiary: '#60b060'},
    data: {primary: '#ffa964', secondary: '#f09852', tertiary: '#de8842'},
    data_lists: {primary: '#ff9a7a', secondary: '#f0886a', tertiary: '#de785a'},
    more: {primary: '#ff92a8', secondary: '#f07f96', tertiary: '#de6d86'},
    extension: {primary: '#5ecdac', secondary: '#4dbd9c', tertiary: '#3fac8c'}
};

interface Look {
    shape?: Partial<ThemeDoc['shape']>;
    blockShape?: Partial<BlockShape>;
    fonts?: Partial<ThemeDoc['fonts']>;
    categories?: Partial<Record<CategoryKey, Triple>>;
    blockPalette?: ThemeDoc['blockPalette'];
}

/** 只给核心色和几样质感，其余由公式推。 */
const preset = (
    id: string, name: string, base: ThemeDoc['base'], description: string,
    colours: ThemeDoc['colours'], look: Look = {}
): ThemeDoc => ({
    version: 1,
    id,
    name,
    base,
    builtin: true,
    description,
    colours,
    overrides: {},
    shape: {...DEFAULT_SHAPE, ...(base === 'light' ? {shadow: 0.55} : {}), ...look.shape},
    fonts: {...DEFAULT_FONTS, ...look.fonts},
    blockShape: look.blockShape ? {...DEFAULT_BLOCK_SHAPE, ...look.blockShape} : undefined,
    categories: look.categories ?? {},
    ...(look.blockPalette ? {blockPalette: look.blockPalette} : {}),
    background: null,
    css: ''
});

export const BUILTIN_THEMES: ThemeDoc[] = [
    DARK,
    LIGHT,
    // 玻璃：浮窗透出底下的东西，积木圆一点。
    preset('ocean', tm('深海'), 'dark', tm('偏蓝的深色主题；浮窗为玻璃质感，积木圆角更大'), {
        bg: '#0b1220', panel: '#121c2e', text: '#e6edf7', textDim: '#8aa0bf',
        line: '#223350', accent: '#38bdf8', danger: '#fb7185', onAccent: '#06131f'
    }, {
        shape: {radius: 1.25, shadow: 1.2, blur: 1.4, floatAlpha: 0.7},
        blockShape: {cornerRadius: 1.75, hatHeight: 18}
    }),
    // 字体和大小：圆润的字，积木大一号、凸起更结实。
    preset('forest', tm('松林'), 'dark', tm('墨绿色深色主题；圆润字体，积木略大'), {
        bg: '#0f1512', panel: '#17211b', text: '#e8f0ea', textDim: '#8fa596',
        line: '#2b3d32', accent: '#34d399', danger: '#f87171', onAccent: '#06120c'
    }, {
        shape: {radius: 1, shadow: 0.8, blur: 0.5},
        fonts: {ui: ROUND},
        blockShape: {fontSize: 13, notchWidth: 10, notchHeight: 3, cornerRadius: 1.5, hatHeight: 18}
    }),
    // 圆和玻璃都拉满。
    preset('amethyst', tm('紫晶'), 'dark', tm('偏紫的深色主题；圆润的糖果造型，强玻璃质感'), {
        bg: '#15111f', panel: '#1e1830', text: '#efe9ff', textDim: '#a294c4',
        line: '#352b52', accent: '#a78bfa', danger: '#fb7185', onAccent: '#170f2a'
    }, {
        shape: {radius: 1.8, shadow: 1.3, blur: 1.8, floatAlpha: 0.55},
        blockShape: {cornerRadius: 3, hatHeight: 24}
    }),
    // 方角、扁平、没有凸起、字小一号 —— 另一种积木语法。
    preset('ember', tm('余烬'), 'dark', tm('近黑背景、橙色强调；直角、扁平、无凸起'), {
        bg: '#131110', panel: '#1c1917', text: '#f5efe9', textDim: '#a89f96',
        line: '#3a332e', accent: '#fb923c', danger: '#f87171', onAccent: '#1a0f06'
    }, {
        shape: {radius: 0.25, shadow: 1.6, blur: 0, motion: 'fast'},
        blockShape: {
            notchHeight: 0, cornerRadius: 0.5, argumentRoundness: 0.25, reporterRoundness: 0.4,
            hatHeight: 10, fontSize: 11
        }
    }),
    // 纸感：衬线字连积木一起换。
    preset('sand', tm('暖砂'), 'light', tm('米色纸张质感；衬线字体，积木文字略大'), {
        bg: '#e9e2d6', panel: '#fbf7f0', text: '#2b2620', textDim: '#85796a',
        line: '#e3dbcd', accent: '#d97706', danger: '#dc2626', onAccent: '#ffffff'
    }, {
        shape: {radius: 1.2, shadow: 0.35, blur: 0.3},
        fonts: {ui: SERIF, blocks: SERIF},
        blockShape: {fontSize: 13, cornerRadius: 1.25, hatHeight: 18, notchWidth: 9}
    }),
    // 类别色换一套淡的，积木方一点、凸起浅一点。
    preset('mist', tm('晨雾'), 'light', tm('冷灰色浅色主题；淡彩积木，圆角较小'), {
        bg: '#dfe5ec', panel: '#ffffff', text: '#1f2937', textDim: '#6b7a90',
        line: '#e2e8f0', accent: '#4f46e5', danger: '#e11d48', onAccent: '#ffffff'
    }, {
        shape: {radius: 0.5, shadow: 0.2, blur: 0},
        categories: PASTEL,
        blockShape: {notchHeight: 1, cornerRadius: 0.5, argumentRoundness: 0.5, reporterRoundness: 0.6}
    }),
    // 看得清第一：没有阴影和毛玻璃，字大，凸起深，积木用高对比度配色。
    preset('contrast', tm('高对比'), 'dark', tm('纯黑背景、白色文字、黄色强调；高对比度积木，文字略大，无阴影和毛玻璃'), {
        bg: '#000000', panel: '#0d0d0d', text: '#ffffff', textDim: '#e0e0e0',
        line: '#5a5a5a', accent: '#ffd60a', danger: '#ff453a', onAccent: '#000000'
    }, {
        shape: {shadow: 0, blur: 0, radius: 0.5, motion: 'fast'},
        blockShape: {fontSize: 14, notchHeight: 3, cornerRadius: 0.5},
        blockPalette: 'contrast'
    }),
    // 终端味：等宽字，全直角，不动。
    preset('pixel', tm('像素'), 'dark', tm('黑底绿字的终端风格；等宽字体，积木全部为直角'), {
        bg: '#0a0c0a', panel: '#111511', text: '#d7f5d0', textDim: '#7fa678',
        line: '#233323', accent: '#7cff5a', danger: '#ff5a5a', onAccent: '#062006'
    }, {
        shape: {radius: 0, shadow: 0, blur: 0, motion: 'off'},
        fonts: {ui: MONO, blocks: MONO},
        blockShape: {
            cornerRadius: 0, argumentRoundness: 0, reporterRoundness: 0,
            notchWidth: 6, notchHeight: 2, hatHeight: 8
        }
    }),
    // 什么都是圆的。
    preset('candy', tm('糖果'), 'light', tm('粉白色浅色主题；全部为圆角，浮窗略透明'), {
        bg: '#fbe4ec', panel: '#fffafc', text: '#3d2a33', textDim: '#9a7d89',
        line: '#f3d3de', accent: '#ff5c8a', danger: '#e0245e', onAccent: '#ffffff'
    }, {
        shape: {radius: 2, shadow: 0.5, blur: 0.8, floatAlpha: 0.85},
        fonts: {ui: ROUND},
        blockShape: {cornerRadius: 4, hatHeight: 26, notchWidth: 10}
    })
];

export const builtinTheme = (id: string): ThemeDoc | undefined => BUILTIN_THEMES.find(t => t.id === id);
