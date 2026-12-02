import type {RevealTarget} from '@/files/editor/Breadcrumb';
import {fileDock} from '@/files/followView';
import {panelsIn} from '@/dock/model';

/**
 * 「在角色栏中显示」：文件编辑器的路径条、标签的右键菜单叫它，角色栏（SpritesPanel）订阅后
 * 展开祖先、选中那一行、滚进视野、把键盘焦点给树。
 *
 * 角色栏可能没挂着（标签没激活、面板关了）：请求先记下来，它挂上时取走；调用这里的人不用管它在不在。
 */

type Handler = (target: RevealTarget) => void;

let handler: Handler | null = null;
let pending: {target: RevealTarget; at: number} | null = null;

/** 请求过期：几秒前的「显示」不该在用户很久以后打开角色栏时突然生效。 */
const PENDING_MS = 3000;

/** 让角色栏出现在屏幕上：已在布局里就激活它，不在就打开。 */
const bringSpritesForward = (): void => {
    const dock = fileDock();
    if (!dock) {
        return;
    }
    if (panelsIn(dock.layout).includes('sprites')) {
        dock.activate('sprites');
    } else {
        dock.open('sprites');
    }
};

export const revealInTree = (target: RevealTarget): void => {
    bringSpritesForward();
    if (handler) {
        handler(target);
    } else {
        pending = {target, at: Date.now()};
    }
};

/** 角色栏挂载时调：认领这条总线，并处理它没挂着时攒下的那一条。返回取消函数。 */
export const bindReveal = (fn: Handler): (() => void) => {
    handler = fn;
    if (pending && Date.now() - pending.at < PENDING_MS) {
        const {target} = pending;
        pending = null;
        // 等这一轮渲染完：展开 / 选中要落在已经画好的树上。
        window.setTimeout(() => fn(target), 0);
    }
    pending = null;
    return () => {
        if (handler === fn) {
            handler = null;
        }
    };
};
