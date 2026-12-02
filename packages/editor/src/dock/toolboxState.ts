/**
 * 布局里记的积木栏状态：独立还是内置、靠哪边、摆法、内置时多宽。
 *
 * 积木栏怎么放和面板怎么摆是一回事的两半 —— 经典布局要的是内置在工作区里的
 * 积木栏，默认布局要的是独立面板；只存面板树的话，换个布局积木栏还是老样子。
 * 所以布局（预设、用户存的、导出的文件）都带这一份，切布局时一并套上，存布局时
 * 一并记下。运行时的真相仍然在 settings 和 paletteLayout 里，这里只是读写它们。
 */
import {
    getSettings, setSetting, TOOLBOX_WIDTH_MAX, TOOLBOX_WIDTH_MIN, type ToolboxMode
} from '@/settings';
import {getPaletteLayout, setPaletteLayout, type PaletteLayout} from '@/blocks/paletteLayout';

export interface ToolboxState {
    /** 独立面板 / 内置在工作区。 */
    mode: ToolboxMode;
    /** 内置时靠哪边。 */
    side: 'left' | 'right';
    /** 摆法：分类在左 / 在右 / 网格。 */
    palette: PaletteLayout;
    /**
     * 内置时的宽度，像素。没有就是老文件，宽度不动。
     *
     * 拖过边的宽度是布局的一部分：切到经典布局要回到经典布局那个宽，不然换了
     * 布局积木栏还是上一套里拖出来的样子。
     */
    width?: number;
}

export const readToolboxState = (): ToolboxState => {
    const s = getSettings();
    return {mode: s.toolboxMode, side: s.toolboxSide, palette: getPaletteLayout(), width: s.toolboxWidth};
};

export const applyToolboxState = (state: ToolboxState): void => {
    setSetting('toolboxMode', state.mode);
    setSetting('toolboxSide', state.side);
    setPaletteLayout(state.palette);
    if (typeof state.width === 'number') {
        setSetting('toolboxWidth', Math.min(Math.max(Math.round(state.width), TOOLBOX_WIDTH_MIN), TOOLBOX_WIDTH_MAX));
    }
};

/** 文件、localStorage 里读出来的东西，合法就要，不合法就当没有。 */
export const looksLikeToolboxState = (value: unknown): value is ToolboxState => {
    if (!value || typeof value !== 'object') {
        return false;
    }
    const v = value as Record<string, unknown>;
    return (v.mode === 'detached' || v.mode === 'embedded') &&
        (v.side === 'left' || v.side === 'right') &&
        (v.palette === 'left' || v.palette === 'right' || v.palette === 'grid') &&
        (v.width === undefined || (typeof v.width === 'number' && Number.isFinite(v.width)));
};
