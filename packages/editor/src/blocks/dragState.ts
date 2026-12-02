/**
 * 现在是不是真的有人在拖东西。
 *
 * 编辑器里好几处「等用户松手再动」的守卫：长脚本要等到没人在拖的时候才放，页面
 * 对不上要重建也得等拖完，积木栏重建同理。这些地方原本问的都是同一句话 ——
 * 「有哪个工作区的 currentGesture_ 不是空的吗」，而那句话答不准。
 *
 * Blockly 的手势是按下时建、松手时收；松手那一下没送到，手势就一直挂着：
 *
 *  - 按住积木拖出浏览器窗口再松手 —— mouseup 落在窗口外面，页面收不到；
 *  - 拖到一半 Alt+Tab 切走 / 被别的窗口抢了焦点；
 *  - 积木栏上按了一下但那次手势没「起来」（Blockly 自己的注释也提到这种残留）；
 *  - 停放在池子里的工作区还留着一个没收摊的手势，而它已经没人会再点了。
 *
 * 残留的手势要等到**同一个工作区**下一次被按下才会被清掉（见 gandi-blocks 的
 * WorkspaceSvg.getGesture），在那之前上面那些守卫全部判「有人在拖」，于是长脚本
 * 永远等不到它的安静时刻 —— 界面上就是那张「长脚本待放置」的卡片一直停在那儿，
 * 点它也没用：点卡片是点 HTML 浮层，不经过任何工作区，清不掉那个残留手势。
 *
 * 所以这里不再只问手势对象在不在，而是加一个谁都不会记错的条件：指针此刻按着
 * 没有。指针是松的，那不管哪个工作区上挂着什么，都没有人在拖。
 */

/** 指针此刻按着没有。按下置真，松开、失焦、或者看见按钮已经松了置假。 */
let held = false;

const down = (): void => {
    held = true;
};

const up = (): void => {
    held = false;
};

/**
 * 移动时按钮的状态才是真相。
 *
 * 松手落在窗口外面的那一下我们永远收不到，但指针回到页面上一动，buttons 就是 0
 * —— 这是把丢掉的 mouseup 补回来的标准办法。反过来也认：Alt+Tab 回来接着拖，
 * buttons 还是 1，held 自己就补回真。
 *
 * 只认鼠标（和笔）：触摸的 pointermove 在按着的时候 buttons 也是 1，但悬停的笔
 * 是 0，拿 pointerType 挡一道最省事。
 */
const fromButtons = (e: MouseEvent): void => {
    const kind = (e as PointerEvent).pointerType;
    if (kind !== undefined && kind !== 'mouse' && kind !== 'pen') {
        return;
    }
    held = e.buttons !== 0;
};

const listen = (): void => {
    const opts = {capture: true, passive: true} as const;
    for (const name of ['pointerdown', 'mousedown', 'touchstart']) {
        window.addEventListener(name, down, opts);
    }
    for (const name of ['pointerup', 'mouseup', 'pointercancel', 'touchend', 'touchcancel']) {
        window.addEventListener(name, up, opts);
    }
    for (const name of ['pointermove', 'mousemove']) {
        window.addEventListener(name, fromButtons as EventListener, opts);
    }
    // 焦点跑到别的窗口去了：那一次按下不会再有松手送回来。回来接着拖的话，
    // 第一次 pointermove 就会把 held 补回来。
    window.addEventListener('blur', up);
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            up();
        }
    });
};

listen();

/** 指针此刻按着没有。 */
export const pointerHeld = (): boolean => held;

/**
 * 真的有人在拖积木吗：某个工作区上有手势，**而且**指针确实按着。
 *
 * 所有「等拖完再动」的地方都问这一句，别再各自去翻 WorkspaceDB_。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export const draggingBlocks = (): boolean => {
    if (!held) {
        return false;
    }
    const blockly = (window as unknown as {Blockly?: Any}).Blockly;
    return Object.values(blockly?.Workspace?.WorkspaceDB_ ?? {})
        .some((w: Any) => w && w.currentGesture_);
};
