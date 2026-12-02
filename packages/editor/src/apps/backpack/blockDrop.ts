/**
 * 从工作区把一段积木拖进云背包。
 *
 * 积木的拖动是 Blockly 的指针手势，不是 HTML5 拖放，面板收不到 dragover / drop。照资源库收
 * 积木片段的办法（library/snippets.ts 的 noteWorkspaceEvent）：一直记着指针，松手时问「指针
 * 底下是不是背包」。积木用 VM 的 BLOCK_DRAG_END 拿 —— 它给的正是背包要存的那个格式
 * （VM 积木对象数组，和 Scratch / Gandi 2 的背包脚本一样）。
 *
 * 落点用自己的 `[data-backpack-drop]`：资源库的 `.lib`、`[data-snippet-drop]` 和分享到角色的
 * `[data-share-target]` 都不能借，借了会被那边一起收走。
 */
import {engine} from '@/vm/engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const DROP_SELECTOR = '[data-backpack-drop]';

let pointerX = -1;
let pointerY = -1;
let carrying = false;
let over = false;
const hoverListeners = new Set<(over: boolean) => void>();

const announce = (next: boolean): void => {
    if (next === over) {
        return;
    }
    over = next;
    for (const fn of [...hoverListeners]) {
        fn(over);
    }
};

/** 拖着一段积木、指针正落在背包上时为 true；面板据此把放置区亮起来。 */
export const onBackpackBlockHover = (fn: (over: boolean) => void): (() => void) => {
    hoverListeners.add(fn);
    fn(over);
    return () => {
        hoverListeners.delete(fn);
    };
};

const backpackUnder = (): boolean => {
    if (pointerX < 0 && pointerY < 0) {
        return false;
    }
    const el = document.elementFromPoint(pointerX, pointerY) as HTMLElement | null;
    return !!el?.closest?.(DROP_SELECTOR);
};

// 位置要一直记：VM 的拖动事件是攒到下一个 tick 才派的，拖出来立刻松手时事件会晚于指针停下
const track = (e: PointerEvent | MouseEvent): void => {
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (carrying) {
        announce(backpackUnder());
    }
};

/** 这段积木在工作区里怎么读（当名字）：头一块积木的文字。 */
const labelOf = (topBlockId: string): string => {
    const Blockly = (window as Any).Blockly;
    const all = Object.values(Blockly?.Workspace?.WorkspaceDB_ ?? {}) as Any[];
    for (const ws of all) {
        try {
            const block = ws?.getBlockById?.(topBlockId);
            if (block) {
                return String(block.toString?.(24) ?? '').trim();
            }
        } catch {
            // 正在拆的工作区
        }
    }
    return '';
};

/**
 * 装上；拖进来的积木交给 onDrop（VM 积木对象数组，和头一块积木的文字）。返回卸载函数。
 * 背包面板开着的时候装着就行。
 */
export const installBackpackBlockDrop = (onDrop: (blocks: Any[], label: string) => void): (() => void) => {
    const runtime = engine.vm as Any;
    const onUpdate = (outside: boolean): void => {
        carrying = !!outside;
        announce(carrying && backpackUnder());
    };
    const onEnd = (blocks: Any[], topBlockId: string): void => {
        const wasOver = backpackUnder();
        carrying = false;
        announce(false);
        if (!wasOver || !Array.isArray(blocks) || !blocks.length) {
            return;
        }
        onDrop(blocks, labelOf(topBlockId));
    };
    window.addEventListener('pointermove', track, true);
    window.addEventListener('mousemove', track, true);
    window.addEventListener('pointerup', track, true);
    window.addEventListener('mouseup', track, true);
    runtime.on('BLOCK_DRAG_UPDATE', onUpdate);
    runtime.on('BLOCK_DRAG_END', onEnd);
    return () => {
        window.removeEventListener('pointermove', track, true);
        window.removeEventListener('mousemove', track, true);
        window.removeEventListener('pointerup', track, true);
        window.removeEventListener('mouseup', track, true);
        runtime.off('BLOCK_DRAG_UPDATE', onUpdate);
        runtime.off('BLOCK_DRAG_END', onEnd);
        carrying = false;
        announce(false);
    };
};
