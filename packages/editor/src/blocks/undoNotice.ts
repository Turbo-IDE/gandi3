import type {DockApi} from '@/dock/DockContext';
import {jumpToBlock} from '@/search/jump';
import {toast} from '@/ui/toast';
import {loadBlockly} from './loadBlockly';
import {viewOfWorkspace} from './dynamicCategories';
import {visibleView} from './visibleArea';
import {t} from '@/i18n';

/**
 * 撤销 / 重做改的东西不在眼前时说一句。
 *
 * Ctrl+Z 撤的是栈顶那一步，而那一步可能发生在工作区很远的地方 —— 刚才滚走之前改的、
 * 或者在另一头拖过的一块。改动发生在视野外，按下去屏幕上什么都没变，看着像撤销没起
 * 作用，于是再按一次，把真想留的也撤掉了。所以这一步改到的积木**全都**在视野外时，
 * 弹一条提示，带一个「定位」跳过去；视野里能看见变化的就不打扰。
 *
 * 只管积木工作区：积木栏、flyout、自制积木对话框里那块小工作区都不算。拖动松手时积木库
 * 自己调的那几次 undo（拖到编辑器外面、删定义被拦下）也不算 —— 那不是用户按的撤销。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 挂在 Workspace 原型上的记号：同一份积木库只包一层。 */
const MARK = 'gandiUndoNotice_';

/** 正在松手收尾的拖动有几层（收尾里会自己调 undo）。 */
let dragEnding = 0;

/** 这一下撤销会动到的那组事件：栈顶一条，加上紧挨着它、同一组的。和 Workspace.undo 的取法一样。 */
const pendingEvents = (ws: Any, redo: boolean): Any[] => {
    const stack: Any[] = (redo ? ws.redoStack_ : ws.undoStack_) ?? [];
    const top = stack[stack.length - 1];
    if (!top) {
        return [];
    }
    const out = [top];
    for (let i = stack.length - 2; i >= 0 && top.group && stack[i].group === top.group; i--) {
        out.push(stack[i]);
    }
    return out;
};

/**
 * 这组事件改到了哪几块积木：积木本身，移动的话再加上新旧两头的父积木 —— 撤掉一次
 * 「拖进来并接上」之后那块积木已经不在了，能指给人看的只剩它原来接在谁身上。
 */
const touchedIds = (events: Any[]): string[] => {
    const ids: string[] = [];
    for (const e of events) {
        for (const id of [e?.blockId, e?.newParentId, e?.oldParentId]) {
            if (typeof id === 'string' && id && !ids.includes(id)) {
                ids.push(id);
            }
        }
    }
    return ids;
};

/** 这块积木有没有哪一部分落在看得见的那块视野里。 */
const inView = (ws: Any, block: Any, view: {left: number; top: number; width: number; height: number}): boolean => {
    const scale = ws.scale || 1;
    const xy = block.getRelativeToSurfaceXY();
    const width = (block.width || block.getHeightWidth?.().width || 0) * scale;
    const height = (block.height || block.getHeightWidth?.().height || 0) * scale;
    const left = ws.RTL ? (xy.x * scale) - width : xy.x * scale;
    const top = xy.y * scale;
    return left < view.left + view.width && left + width > view.left &&
        top < view.top + view.height && top + height > view.top;
};

const isScriptWorkspace = (ws: Any): boolean => !!(ws && ws.rendered && !ws.isFlyout &&
    !ws.gandiFormWorkspace_ && !(ws.options && ws.options.paletteMode) && viewOfWorkspace(ws));

/** 现在由谁提供 dock；没人提供时不提示（定位没法做）。 */
let dockOf: (() => DockApi) | null = null;

const notice = (ws: Any, events: Any[], redo: boolean): void => {
    const view = visibleView(ws);
    const where = viewOfWorkspace(ws);
    const div = ws.getInjectionDiv?.();
    // 面板没露出来（被切走的页签）时视野是空的，说什么都不对。
    if (!view || !where || !div || !div.getBoundingClientRect().width) {
        return;
    }
    const blocks = touchedIds(events)
        .map(id => ws.getBlockById(id))
        .filter((b: Any) => b && !b.disposed && b.workspace === ws);
    if (!blocks.length || blocks.some((b: Any) => inView(ws, b, view))) {
        return;
    }
    const first = blocks[0];
    toast.info(redo ? t('已重做，改动不在视野内') : t('已撤销，改动不在视野内'), {
        action: {
            label: t('定位'),
            run: () => {
                const dock = dockOf?.();
                if (dock) {
                    void jumpToBlock(where.targetId, first.id, where.fileId, dock);
                }
            }
        }
    });
};

/** 包一层 Workspace.undo。原型补丁，同一份积木库只包一次。 */
const patch = (Blockly: Any): void => {
    const proto = Blockly?.Workspace?.prototype;
    if (!proto || proto[MARK]) {
        return;
    }
    proto[MARK] = true;

    const dragger = Blockly.BlockDragger?.prototype;
    if (dragger?.endBlockDrag) {
        const endDrag = dragger.endBlockDrag;
        dragger.endBlockDrag = function (this: Any, ...args: Any[]): Any {
            dragEnding += 1;
            try {
                return endDrag.apply(this, args);
            } finally {
                dragEnding -= 1;
            }
        };
    }

    const undo = proto.undo;
    proto.undo = function (this: Any, redo?: boolean): void {
        const watch = !dragEnding && !!dockOf && isScriptWorkspace(this);
        const events = watch ? pendingEvents(this, !!redo) : [];
        undo.call(this, redo);
        if (events.length) {
            notice(this, events, !!redo);
        }
    };
};

/**
 * 装上。返回拆掉的函数（拆的只是「有人接」，原型上那一层留着，没人接时什么也不做）。
 * @param getDock 取最新的 dock：定位要靠它开面板，而 dock 对象随布局变化换新。
 */
export const mountUndoNotice = (getDock: () => DockApi): (() => void) => {
    dockOf = getDock;
    void loadBlockly().then(patch);
    return () => {
        if (dockOf === getDock) {
            dockOf = null;
        }
    };
};
