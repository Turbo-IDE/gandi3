/**
 * 代码编辑器（Monaco）和终端（xterm）的配色，从主题令牌生成。
 *
 * 它们俩都不读 CSS：Monaco 要一份 defineTheme 的表，xterm 要一个 theme 对象。
 * 两边都只认 #rrggbb / #rrggbbaa，所以半透明的表面先转成带 alpha 的 hex。
 */

import {parseColour, toHex, withAlpha} from './colour';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const read = (): ((name: string, fallback: string) => string) => {
    const style = getComputedStyle(document.documentElement);
    return (name, fallback) => style.getPropertyValue(name).trim() || fallback;
};

/** #rrggbb 或 #rrggbbaa。 */
const hexa = (colour: string, alpha?: number): string => {
    const c = parseColour(colour);
    if (!c) {
        return '#000000';
    }
    const a = alpha ?? c.a;
    if (a >= 0.999) {
        return toHex(c);
    }
    return `${toHex(c)}${Math.round(a * 255).toString(16).padStart(2, '0')}`;
};

export const MONACO_THEME = 'gandi3';

/**
 * 代码模式里写法的分类前缀 → 积木类别色的键（`--g-cat-<键>`）。词法那边（codemode/language.ts）按这张表出
 * `gcat-<前缀>` 记号，这里按它配色；放在这里是因为主题在语言之前就要能定义。
 */
export const DSL_CATEGORY_TOKENS: Record<string, string> = {
    motion: 'motion', looks: 'looks', sound: 'sounds', event: 'event', when: 'event', control: 'control',
    sensing: 'sensing', operator: 'operators', math: 'operators', data: 'data', call: 'more', pen: 'pen'
};

/** 定义并启用跟着当前主题走的 Monaco 主题。每次主题变了再调一次。 */
export const applyMonacoTheme = (monaco: Any): void => {
    const v = read();
    const base = document.documentElement.dataset.theme === 'light' ? 'vs' : 'vs-dark';
    const panel = v('--g-panel', base === 'vs' ? '#ffffff' : '#242731');
    const text = v('--g-text', base === 'vs' ? '#262b33' : '#ffffff');
    const dim = v('--g-text-dim', '#9ca3af');
    const line = v('--g-line', '#3e495b');
    const accent = v('--g-accent', '#2d8cff');
    const hover = v('--g-hover', '#3f4654');
    const input = v('--g-input', '#39414f');
    const head = v('--g-panel-head', '#2e3644');
    const warn = v('--g-warn', '#f59e0b');
    const danger = v('--g-danger', '#ef4444');
    // 括号配对着色：借积木类别色，换主题跟着换；只有括号本身着色，克制。
    const pair = ['motion', 'looks', 'control', 'event', 'sensing', 'operators']
        .map(key => v(`--g-cat-${key}`, accent));
    monaco.editor.defineTheme(MONACO_THEME, {
        base,
        inherit: true,
        rules: [
            {token: 'comment', foreground: hexa(dim).slice(1, 7)},
            // 代码模式（codemode/language.ts）：分类前缀按积木类别色，@id 这类标记和积木注释各一种弱色
            ...Object.entries(DSL_CATEGORY_TOKENS).map(([prefix, key]) => (
                {token: `gcat-${prefix}`, foreground: hexa(v(`--g-cat-${key}`, accent)).slice(1, 7)})),
            {token: 'annotation.gandi-dsl', foreground: hexa(dim).slice(1, 7)},
            {token: 'comment.doc.gandi-dsl', foreground: hexa(v('--g-cat-looks', dim)).slice(1, 7)}
        ],
        colors: {
            'editor.background': hexa(panel),
            'editor.foreground': hexa(text),
            'editorLineNumber.foreground': hexa(dim, 0.7),
            'editorLineNumber.activeForeground': hexa(text),
            'editorCursor.foreground': hexa(accent),
            'editor.selectionBackground': hexa(accent, 0.28),
            'editor.inactiveSelectionBackground': hexa(accent, 0.16),
            'editor.selectionHighlightBackground': hexa(accent, 0.14),
            'editor.lineHighlightBackground': hexa(hover, 0.35),
            'editor.lineHighlightBorder': '#00000000',
            'editorIndentGuide.background': hexa(line, 0.7),
            'editorIndentGuide.activeBackground': hexa(dim, 0.6),
            'editorGutter.background': hexa(panel),
            'editorWidget.background': hexa(head),
            'editorWidget.border': hexa(line),
            'editorSuggestWidget.background': hexa(head),
            'editorSuggestWidget.border': hexa(line),
            'editorSuggestWidget.selectedBackground': hexa(accent, 0.28),
            'editorHoverWidget.background': hexa(head),
            'editorHoverWidget.border': hexa(line),
            'input.background': hexa(input),
            'input.border': hexa(line),
            'input.foreground': hexa(text),
            'focusBorder': hexa(accent),
            'scrollbarSlider.background': hexa(dim, 0.25),
            'scrollbarSlider.hoverBackground': hexa(dim, 0.4),
            'scrollbarSlider.activeBackground': hexa(dim, 0.5),
            'editorBracketMatch.border': hexa(accent, 0.8),
            'editorBracketMatch.background': hexa(accent, 0.12),
            // 透明：小地图的底就是编辑区自己的底（文件编辑器把它压深了，不能再各铺一种）
            'minimap.background': '#00000000',
            'editorOverviewRuler.border': '#00000000',
            'list.hoverBackground': hexa(hover),
            'list.activeSelectionBackground': hexa(accent, 0.28),
            'editorBracketHighlight.foreground1': hexa(pair[0]),
            'editorBracketHighlight.foreground2': hexa(pair[1]),
            'editorBracketHighlight.foreground3': hexa(pair[2]),
            'editorBracketHighlight.foreground4': hexa(pair[3]),
            'editorBracketHighlight.foreground5': hexa(pair[4]),
            'editorBracketHighlight.foreground6': hexa(pair[5]),
            'editorBracketHighlight.unexpectedBracket.foreground': hexa(danger),
            'editorBracketPairGuide.activeBackground1': hexa(pair[0], 0.6),
            'editorBracketPairGuide.activeBackground2': hexa(pair[1], 0.6),
            'editorBracketPairGuide.activeBackground3': hexa(pair[2], 0.6),
            'editorStickyScroll.background': hexa(head),
            'editorStickyScrollHover.background': hexa(hover),
            'editorStickyScroll.border': hexa(line),
            'editorStickyScroll.shadow': '#00000000',
            'editor.findMatchBackground': hexa(warn, 0.4),
            'editor.findMatchHighlightBackground': hexa(warn, 0.2),
            'editor.findRangeHighlightBackground': hexa(accent, 0.08),
            'editor.wordHighlightBackground': hexa(accent, 0.12),
            'editor.wordHighlightStrongBackground': hexa(accent, 0.2),
            'editorWidget.foreground': hexa(text),
            'editorGutter.foldingControlForeground': hexa(dim),
            'editorSuggestWidget.foreground': hexa(text),
            'editorSuggestWidget.highlightForeground': hexa(accent),
            'scrollbar.shadow': '#00000000',
            'minimapSlider.background': hexa(dim, 0.15),
            'minimapSlider.hoverBackground': hexa(dim, 0.25),
            'minimapSlider.activeBackground': hexa(dim, 0.35),
            'menu.background': hexa(head),
            'menu.foreground': hexa(text),
            'menu.selectionBackground': hexa(accent, 0.28),
            'menu.selectionForeground': hexa(text),
            'menu.separatorBackground': hexa(line),
            'quickInput.background': hexa(head),
            'quickInputList.focusBackground': hexa(accent, 0.28)
        }
    });
    monaco.editor.setTheme(MONACO_THEME);
};

/** xterm 的 theme 选项。背景透明，让面板的毛玻璃透出来。 */
export const xtermTheme = (): Record<string, string> => {
    const v = read();
    const text = v('--g-text', '#d6dae0');
    const accent = v('--g-accent', '#7fe0a0');
    const dim = v('--g-text-dim', '#9ca3af');
    return {
        background: 'rgba(0,0,0,0)',
        foreground: hexa(text, 0.92),
        cursor: hexa(accent),
        cursorAccent: hexa(v('--g-panel', '#242731')),
        selectionBackground: withAlpha(accent, 0.22),
        selectionInactiveBackground: withAlpha(accent, 0.12),
        brightBlack: hexa(dim)
    };
};
