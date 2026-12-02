/**
 * 点一下报告积木弹出的那个值（「鼠标的 x 坐标」下面的 -240）什么时候收起。
 *
 * 它住在积木库的下拉层里：`position: fixed` 挂在 body 上，`z-index: 1000`，比全屏舞台、
 * 设置、扩展库都高。积木库自己只在工作区上按下时收它，于是点了设置按钮、进了全屏，
 * 那个值还浮在最上面。
 *
 * 不能靠调低层级解决：同一个下拉层也装着积木上的下拉菜单，积木住在浮窗里时菜单必须
 * 高过浮窗。所以改成「用户去做别的事了就收起」：
 *
 * - 在它外面任何地方按下（包括编辑器其他部分、舞台、面板按钮）；
 * - 按 `Esc`，或者按下带 `Ctrl` / `Alt` / `⌘` 的组合键、功能键 —— 快捷键会开设置、
 *   切全屏；单个字母键不算，作品在跑的时候玩家要按；
 * - 舞台进出全屏（积木能切全屏，不一定有按键）。
 *
 * 只管这个值，积木上的下拉菜单照积木库原来的规矩。
 */
import {onStageFullscreenChanged} from '@/stage/fullscreen';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type ScratchBlocks = any;

let installed = false;

export const installValueReportDismiss = (blockly: ScratchBlocks): void => {
    const dropDown = blockly?.DropDownDiv;
    if (installed || !dropDown || typeof document === 'undefined') {
        return;
    }
    installed = true;

    const showing = (): boolean => {
        if (!dropDown.isVisible?.()) {
            return false;
        }
        const content = dropDown.getContentDiv?.();
        return Boolean(content && content.querySelector('.valueReportBox'));
    };
    const inside = (target: EventTarget | null): boolean => {
        const content = dropDown.getContentDiv?.();
        const box = content?.parentElement;
        return Boolean(box && target instanceof Node && box.contains(target));
    };
    const dismiss = (): void => {
        if (showing()) {
            dropDown.hideWithoutAnimation();
        }
    };

    document.addEventListener('pointerdown', e => {
        if (!inside(e.target)) {
            dismiss();
        }
    }, true);
    document.addEventListener('keydown', e => {
        if (inside(e.target)) {
            return;
        }
        if (e.key === 'Escape' || e.ctrlKey || e.altKey || e.metaKey || /^F\d{1,2}$/.test(e.key)) {
            dismiss();
        }
    }, true);
    document.addEventListener('fullscreenchange', dismiss);
    onStageFullscreenChanged(dismiss);
};
