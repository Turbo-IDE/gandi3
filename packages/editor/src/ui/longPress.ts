/**
 * 触屏上用长按代替右键。
 *
 * 编辑器里有二十多处右键菜单 —— 删造型、复制角色、补间组、音符、轨道 —— 手机上
 * 没有右键，这些功能就整个够不着。逐个组件去加 onTouchStart 既啰嗦又容易漏，所以
 * 在这里统一做一次：手指按住不动超过 `HOLD` 毫秒，就朝按住的那个元素派发一个真正
 * 的 `contextmenu` 事件，已有的 `onContextMenu` 原样接住，一行都不用改。
 *
 * 几个必须这么做的细节：
 *
 * - **手指一动就取消**。滚动列表、拖画布都是「按住再移动」，误判成长按会在滑动
 *   中途弹出菜单。阈值取 10px：手指按着不动本来就会飘几个像素。
 * - **派发的是可冒泡、可取消的 MouseEvent**，坐标取手指的位置。React 的合成事件
 *   系统监听在根节点上，只有冒泡上去才认得到。
 * - **长按成立后要压掉随后的 click**。浏览器在手指抬起时照样会补一次 click，不拦
 *   的话「长按删除」会连带触发一次「选中」。
 * - 已经弹出菜单的那次触摸，抬手时不再派发 click（capture 阶段吃掉一次）。
 *
 * 安卓和 iOS 自己也有长按行为（选词、弹「复制/搜索」气泡）—— 那个在 theme.css 里
 * 用 `-webkit-touch-callout: none` 和 `user-select` 关掉了。
 */

/** 按住多久算长按。500ms 是两个平台系统菜单的惯例值。 */
const HOLD = 500;

/** 手指晃动超过这么多像素就当成在划，不是在按。 */
const SLOP = 10;

export const installLongPress = (): (() => void) => {
    let timer = 0;
    let from: {x: number; y: number} | null = null;
    let target: EventTarget | null = null;
    let fired = false;

    const clear = (): void => {
        if (timer) {
            window.clearTimeout(timer);
            timer = 0;
        }
        from = null;
        target = null;
    };

    const down = (e: PointerEvent): void => {
        if (e.pointerType !== 'touch' || !e.isPrimary) {
            return;
        }
        /*
         * 两处不接管：
         *
         * - 输入框：那里的长按是系统的选词和粘贴，比自定义菜单有用得多。
         * - Blockly：它自己就有一套长按弹菜单（Blockly.longStart_），这里再补一个
         *   会同时弹两个菜单，而且我们这个还会把它的拖动打断。
         */
        const el = e.target as HTMLElement | null;
        if (el?.closest('input, textarea, [contenteditable="true"]') ||
            el?.closest('.blocklyDraggable, .blocklyWorkspace, .blocklyToolboxDiv, .blocklyFlyout')) {
            return;
        }
        clear();
        fired = false;
        from = {x: e.clientX, y: e.clientY};
        target = e.target;
        const at = {x: e.clientX, y: e.clientY};
        timer = window.setTimeout(() => {
            timer = 0;
            if (!target) {
                return;
            }
            fired = true;
            target.dispatchEvent(new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                clientX: at.x,
                clientY: at.y,
                button: 2,
                buttons: 2
            }));
        }, HOLD);
    };

    const move = (e: PointerEvent): void => {
        if (!from || e.pointerType !== 'touch') {
            return;
        }
        if (Math.hypot(e.clientX - from.x, e.clientY - from.y) > SLOP) {
            clear();
        }
    };

    const up = (): void => {
        clear();
        /*
         * 拦截只对**紧接着这次抬手**的那个 click 有效，过了这一拍就作废。
         *
         * 否则 fired 会一直挂着：长按之后如果浏览器没有补 click（手指移出了元素、
         * 菜单把事件吃了），这个标志就留到下一次无关的点击，把它吞掉 —— 表现是
         * 「某个按钮忽然点不动了」，而且极难联想到是长按留下的。
         */
        if (fired) {
            window.setTimeout(() => {
                fired = false;
            }, 0);
        }
    };

    /**
     * 长按已经弹过菜单，就把紧随其后的那次 click 吃掉。
     *
     * 不拦的话，「长按一张造型 → 删除」会先把那张选中；在有些面板上还会因此切走
     * 当前编辑目标，菜单指的东西就变了。
     */
    const click = (e: MouseEvent): void => {
        if (!fired) {
            return;
        }
        fired = false;
        e.preventDefault();
        e.stopPropagation();
    };

    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('click', click, true);
    return () => {
        clear();
        window.removeEventListener('pointerdown', down, true);
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', up, true);
        window.removeEventListener('pointercancel', up, true);
        window.removeEventListener('click', click, true);
    };
};
