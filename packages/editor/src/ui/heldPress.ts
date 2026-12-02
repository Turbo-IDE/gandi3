/**
 * 这一刻有没有一次还没松开的右键 / 手指按着。
 *
 * 右键菜单要支持「按住弹出 → 移到一项上 → 松开就执行」，得知道菜单弹出来的时候那一下
 * 是不是还按着：触屏长按（`longPress.ts` 在手指没抬时派发 contextmenu）、macOS / Linux
 * 的右键（contextmenu 在按下时就来）都是还按着的；Windows 的右键要等松开才发 contextmenu，
 * 菜单弹出时已经松开了，就只有「点开再点」。
 *
 * 模块一加载就开始听，捕获阶段，只记不拦。
 */

export interface HeldPress {
    pointerId: number;
    pointerType: string;
    x: number;
    y: number;
}

let held: HeldPress | null = null;

if (typeof window !== 'undefined') {
    window.addEventListener('pointerdown', e => {
        const right = e.pointerType === 'mouse' && e.button === 2;
        const finger = e.pointerType !== 'mouse' && e.isPrimary;
        held = right || finger ?
            {pointerId: e.pointerId, pointerType: e.pointerType, x: e.clientX, y: e.clientY} :
            null;
    }, true);
    const release = (e: PointerEvent): void => {
        if (held && held.pointerId === e.pointerId) {
            held = null;
        }
    };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
}

export const heldPress = (): HeldPress | null => held;

/**
 * 吃掉紧跟着的那一次 contextmenu。
 *
 * 松开右键选了一项，菜单随即收起；Windows 在松开之后才发 contextmenu，它会落在菜单底下的
 * 面板上，再弹出一张那个面板的菜单。只等一会儿、下一次按下之前，没来就作废（macOS 不会来，
 * 别把下一次右键吃掉）。
 */
export const swallowNextContextMenu = (): void => {
    let timer = 0;
    const eat = (e: Event): void => {
        e.preventDefault();
        e.stopPropagation();
        off();
    };
    const off = (): void => {
        window.clearTimeout(timer);
        window.removeEventListener('contextmenu', eat, true);
        window.removeEventListener('pointerdown', off, true);
    };
    window.addEventListener('contextmenu', eat, true);
    window.addEventListener('pointerdown', off, true);
    timer = window.setTimeout(off, 400);
};
