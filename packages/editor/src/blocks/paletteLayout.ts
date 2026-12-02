import {tm} from '@/i18n';
/**
 * How the palette arranges itself.
 *
 * Scratch's palette has one shape because it has one place: a fixed column down
 * the left of the editor.  Here it is a panel like any other -- it can be
 * docked right, laid along the bottom, or floated as a window -- and the
 * arrangement that is right for a tall column on the left is wrong for every
 * one of those.
 *
 *   left   分类在左，积木在右。Scratch 一直以来的样子。
 *   right  整个镜像过来，给放在屏幕右侧的积木栏用：分类贴着外侧边缘，积木朝着
 *          工作区，不用把每块积木都横穿分类条才能拖出来。
 *   grid   分类横排在顶上，积木按面板宽度自动铺成好几列，再配一个搜索框。给又宽
 *          又矮的积木栏用（贴在底边，或者拉成一个窗口）。
 *
 * The drawing and the arithmetic are in gandi-blocks
 * (`Blockly.Toolbox.setPaletteLayout`); this is only the preference and who to
 * tell when it changes.
 */

export type PaletteLayout = 'left' | 'right' | 'grid';

export const PALETTE_LAYOUTS: {id: PaletteLayout; name: string; hint: string}[] = [
    {id: 'left', name: tm('靠左'), hint: tm('分类在左，积木在右（Scratch 默认布局）')},
    {id: 'right', name: tm('靠右'), hint: tm('整体镜像，适用于位于屏幕右侧的积木栏')},
    {id: 'grid', name: tm('网格'), hint: tm('分类横排于顶部，积木按多列排布，含搜索')}
];

const KEY = 'gandi3.paletteLayout';

const read = (): PaletteLayout => {
    try {
        const saved = window.localStorage.getItem(KEY);
        if (saved === 'right' || saved === 'grid' || saved === 'left') {
            return saved;
        }
    } catch {
        // Private browsing, or a blocked origin.  The default is fine.
    }
    return 'left';
};

let layout: PaletteLayout = read();

const listeners = new Set<(next: PaletteLayout) => void>();

export const getPaletteLayout = (): PaletteLayout => layout;

export const setPaletteLayout = (next: PaletteLayout): void => {
    if (next === layout) {
        return;
    }
    layout = next;
    try {
        window.localStorage.setItem(KEY, next);
    } catch {
        // Still applies for this session.
    }
    for (const fn of listeners) {
        fn(next);
    }
};

export const onPaletteLayoutChanged = (
    fn: (next: PaletteLayout) => void
): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
