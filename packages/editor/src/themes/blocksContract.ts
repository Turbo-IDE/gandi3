/**
 * gandi-blocks 要宿主界面提供的颜色变量。
 *
 * 它的积木栏、下拉框、注释框是用 CSS 画的，那份 CSS 读的是 Gandi 2 的变量名（--theme-*）。
 * 这里全是指向主题色板（--g-*）的别名，换主题不用再写一遍，决定颜色的仍然只有色板一处。
 *
 * 由主题引擎写在根元素的行内样式上，不写进样式表：编辑器嵌在别的网站里时，那边常有 Gandi 2
 * 的包（比如 @xigua/gandi-application）在 :root[theme="dark"] 上定义同名变量，优先级比 :root
 * 高，样式表里的别名会被它盖掉，非默认主题的积木栏就变成 Gandi 2 的配色。
 */
export const BLOCKS_THEME_VARS: Record<string, string> = {
    '--theme-brand-color': 'var(--g-accent)',
    '--theme-brand-color-p4': 'color-mix(in srgb, var(--g-accent) 40%, transparent)',
    '--theme-brand-color-p3': 'color-mix(in srgb, var(--g-accent) 30%, transparent)',
    '--theme-yellow-color': '#ffc700',
    '--theme-error-color': 'var(--g-danger)',
    '--theme-error-color-p3': 'color-mix(in srgb, var(--g-danger) 30%, transparent)',

    '--theme-text-primary': 'var(--g-text)',
    '--theme-color-700': 'var(--g-bg)',
    '--theme-color-600': 'var(--g-bg)',
    '--theme-color-550': 'var(--g-page)',
    '--theme-color-500': 'var(--g-page)',
    '--theme-color-400': 'var(--g-panel)',
    '--theme-color-350': 'var(--g-line)',
    '--theme-color-300': 'var(--g-panel-head)',
    '--theme-color-200': 'var(--g-line)',
    '--theme-color-150': 'var(--g-hover)',
    '--theme-color-100': 'var(--g-line-strong)',
    '--theme-color-50': 'color-mix(in srgb, var(--g-text-dim) 15%, transparent)',

    '--theme-color-b100': 'color-mix(in srgb, var(--g-accent) 60%, var(--g-text))',
    '--theme-color-b200': 'color-mix(in srgb, var(--g-accent) 30%, var(--g-panel))',

    '--theme-color-g500': 'var(--g-text-dim)',
    '--theme-color-g450': 'color-mix(in srgb, var(--g-text-dim) 40%, transparent)',
    '--theme-color-g400': 'var(--g-text-dim)',
    '--theme-color-g300': 'var(--g-text)',

    '--theme-border-size-tip': '1px',
    '--theme-border-color-tip': 'var(--g-line-strong)',
    '--theme-scrollbar-color': 'color-mix(in srgb, var(--g-text-dim) 60%, transparent)',
    '--theme-box-shadow-color': 'rgb(0 0 0 / 20%)',
    '--theme-extension-icon-bg': 'var(--g-panel)'
};
