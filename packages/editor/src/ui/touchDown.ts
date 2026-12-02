/**
 * 「点外面就关」在触屏上也要成立。
 *
 * 顶栏的菜单、右键菜单都在捕获阶段听 mousedown 来关。手指点下去时浏览器要等抬手才
 * 补一个兼容的 mousedown，而按在 Blockly 工作区上时它 preventDefault 了 touchstart，
 * 那个 mousedown 就不补了 —— 菜单点工作区关不掉。所以另外听一份手指 / 手写笔的
 * pointerdown；鼠标不走这条，原来的行为一点不变。
 *
 * @param fn 原来那个 mousedown 处理函数
 * @returns 卸载函数
 */
export const listenTouchDown = (fn: (e: MouseEvent) => void): (() => void) => {
    const onDown = (e: PointerEvent): void => {
        if (e.pointerType !== 'mouse') {
            fn(e);
        }
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
};
