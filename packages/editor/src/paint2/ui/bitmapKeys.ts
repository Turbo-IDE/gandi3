import {comboFor, readable} from '@/ui/keymap';

/**
 * 位图模式那些命令绑的键。
 *
 * 单独一个文件：工具竖栏和顶栏都要读它，放在任何一边都会让另一边反过来 import
 * 回去，绕成一个环。
 */

/**
 * 键位表里没登记的那几条先用出厂键。
 *
 * 键位表由快捷键模块统一管理，这里照 `comboFor` 的方式读，表里有就用表里的，没有就
 * 退回这份默认 —— 等键位表登记上，这里一行都不用改。
 */
const FALLBACK_KEYS: Record<string, string> = {
    wand: 'w', pencil: 'n', line: 'l', move: 'v', crop: 'c',
    swap: 'x', reset: 'd', sizeUp: ']', sizeDown: '[', hardnessUp: 'shift+]', hardnessDown: 'shift+[',
    deselect: 'ctrl+d', invert: 'ctrl+shift+i', transform: 'ctrl+t'
};

/** 某条位图命令现在绑的键，工具提示和默认键都从这里拿。 */
export const bitmapCombo = (id: string): string => {
    const combo = comboFor(`paint.bmp.${id}`);
    return combo || FALLBACK_KEYS[id] || '';
};

/**
 * 界面上写的那个键位。
 *
 * 读设置里的表，不读工具定义里那个写死的 `key` —— 用户在设置里把工具键改掉之后，
 * 工具栏上还写着出厂那个字母就是在骗人。
 */
export const toolKey = (id: string): string => {
    const combo = bitmapCombo(id);
    return combo ? readable(combo) : '';
};

/**
 * 自由变换那几个键。返回 true 是这一下已经处理了，别的分支不用再看。
 *
 * 没在变换时只认进入的那个组合。变换到一半，键盘归变换管：Enter 应用，Esc 和
 * Ctrl+Z 取消，方向键挪框；选区和剪贴板那几个键一律吞掉 —— 它们动的是「变换前的
 * 选区」，这时候按下去删的、剪的都不是眼前看到的那块。工具键不拦，换工具本身就会
 * 先应用。
 *
 * `combo` 是调用方已经把 Cmd 归成 Ctrl 的那个组合。
 */
export const transformKey = (
    e: KeyboardEvent, combo: string,
    editor: {
        pixelTransform: unknown;
        beginPixelTransform: () => void;
        applyPixelTransform: () => void;
        cancelPixelTransform: () => void;
        nudgePixelTransform: (dx: number, dy: number) => void;
    }
): boolean => {
    const wanted = Boolean(combo) && bitmapCombo('transform') === combo;
    if (!editor.pixelTransform) {
        if (!wanted) {
            return false;
        }
        e.preventDefault();
        editor.beginPixelTransform();
        return true;
    }
    const meta = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (e.key === 'Enter') {
        editor.applyPixelTransform();
    } else if (e.key === 'Escape' || (meta && key === 'z' && !e.shiftKey)) {
        editor.cancelPixelTransform();
    } else if (!meta && !e.altKey && e.key.startsWith('Arrow')) {
        const step = e.shiftKey ? 10 : 1;
        editor.nudgePixelTransform(
            e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0,
            e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
        );
    } else if (!(
        wanted || e.key === 'Delete' || e.key === 'Backspace' ||
        (meta && ['a', 'c', 'x', 'v', 'y', 'z'].includes(key)) ||
        ['deselect', 'invert', 'crop'].some(id => bitmapCombo(id) === combo)
    )) {
        return false;
    }
    e.preventDefault();
    return true;
};
