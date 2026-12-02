/**
 * 色板:存一排常用颜色,点一下刷到选中图形的填充上。
 *
 * 存 localStorage,跨造型、跨刷新都在。默认给一套 Scratch 味道的颜色,用户可以
 * 把当前颜色存进去、也可以删。
 */

const KEY = 'paint2.swatches';

const DEFAULTS = [
    '#000000', '#ffffff', '#ff4d4d', '#ff9640', '#ffd500', '#5cb85c',
    '#4c97ff', '#8c52ff', '#ff6680', '#00b4d8', '#9c6b3f', '#7f8c99'
];

const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach(fn => fn());

export const swatches = (): string[] => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return parsed;
            }
        }
    } catch {
        // 坏数据当没有,用默认。
    }
    return DEFAULTS;
};

const store = (list: string[]): void => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
        // 存不了就这次能用、不持久。
    }
    notify();
};

/**
 * 存一个颜色进色板。
 *
 * **加在最前面**，不是最后面。色板条上只摆得下前几个（后面的收在「更多」里），加到
 * 末尾的结果就是按下「＋」什么也没发生 —— 存进去了，但看不见。
 *
 * 已经有这个颜色时把它挪到最前面，同样是为了「按下去有反应」。返回值告诉调用方
 * 到底发生了什么，好在「本来就排第一、按下去确实没动静」时补一句话。
 *
 * @param colour 要存的颜色。
 * @return 新加的 / 挪到前面了 / 本来就在最前面。
 */
export const addSwatch = (colour: string): 'added' | 'moved' | 'same' => {
    const clean = String(colour || '').trim();
    // 空的、全透明的存进去只会得到一格看不见的按钮
    if (!clean || clean === 'none' || clean === 'transparent') {
        return 'same';
    }
    const list = swatches();
    const at = list.findIndex(c => c.toLowerCase() === clean.toLowerCase());
    if (at === 0) {
        return 'same';
    }
    store([clean, ...list.filter((_, i) => i !== at)]);
    return at < 0 ? 'added' : 'moved';
};

export const removeSwatch = (colour: string): void => {
    store(swatches().filter(c => c !== colour));
};

export const onSwatchesChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
