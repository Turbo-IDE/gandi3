/**
 * 把 `dsl/layout` 算出来的排布计划落到作品和工作区上。
 *
 * 三个入口共用这里：
 *
 *  - `commitArrange`：写 VM（存作品读的那一份）+ 挪工作区上已经画出来的积木 + 往撤销栈
 *    里塞**一条**自己的事件。`blocks/lostLayout`（打开作品时排开叠在原点的脚本）和
 *    `gandi arrange`（命令行整页重排）走这里。
 *  - `installCleanUp`：把工作区右键菜单的「整理积木」换成同一套排法。这条路是编辑器里
 *    活的工作区、真积木，直接用积木库自己的 `moveBy` 并给整次排布一个事件组，Ctrl+Z
 *    一次回原样，协作里别人也能收到，不需要自己的撤销事件。
 */

import {engine} from '@/vm/engine';
import {planArrange, invertPlan, type ArrangePlan} from '@/dsl/layout';
import {runtimeSchema} from '@/dsl/runtimeSchema';
import {getSettings} from '@/settings';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 休眠场景里的角色不在 runtime.targets 里，可它的积木照样要能排。 */
export const targetOf = (targetId: string): Any =>
    engine.vm.runtime.getTargetById(targetId) ??
    engine.vm.runtime.scenes?.getTargetInAnyScene?.(targetId) ??
    null;

/** 积木上的文字（算宽度用），取 schema 里的中文。 */
export const schemaLabelOf = (): ((opcode: string) => string | undefined) => {
    let schema: Any = null;
    try {
        schema = runtimeSchema();
    } catch {
        schema = null;
    }
    return opcode => schema?.[opcode]?.text?.zh ?? schema?.[opcode]?.text?.en;
};

/** 把计划写到 VM 里：积木、注释、框架的坐标（和尺寸）。 */
const writeVm = (target: Any, plan: ArrangePlan): void => {
    const all = (target?.blocks?._blocks ?? {}) as Record<string, Any>;
    for (const move of plan.blocks) {
        if (all[move.id]) {
            all[move.id].x = move.to.x;
            all[move.id].y = move.to.y;
        }
    }
    for (const move of plan.comments) {
        const comment = target?.comments?.[move.id];
        if (comment) {
            comment.x = move.to.x;
            comment.y = move.to.y;
        }
    }
    for (const move of plan.frames) {
        const frame = target?.frames?._frames?.[move.id];
        if (frame) {
            frame.x = move.to.x;
            frame.y = move.to.y;
            frame.width = move.toSize.w;
            frame.height = move.toSize.h;
        }
    }
};

/**
 * 把画出来的积木挪到计划里的位置。
 *
 * 关掉事件：这条路是 VM 已经写好了，工作区只是跟上；不关的话一次撤销会往栈里再塞
 * 几十条移动。框架的 `moveBy` 连里面的脚本一起挪，所以框架里跟着走的脚本不再单独挪。
 */
const moveWorkspace = (blockly: Any, ws: Any, plan: ArrangePlan): void => {
    if (!ws) {
        return;
    }
    blockly.Events.disable();
    try {
        const carried = new Set<string>();
        for (const move of plan.frames) {
            const frame = ws.getFrameById?.(move.id);
            const dx = move.to.x - move.from.x;
            const dy = move.to.y - move.from.y;
            if (frame?.moveBy && (dx || dy)) {
                frame.moveBy(dx, dy);
                carried.add(move.id);
            }
        }
        for (const move of plan.blocks) {
            if (move.frame && carried.has(move.frame)) {
                continue;
            }
            const block = ws.getBlockById?.(move.id);
            if (block?.getRelativeToSurfaceXY) {
                const now = block.getRelativeToSurfaceXY();
                block.moveBy(move.to.x - now.x, move.to.y - now.y);
            }
        }
        for (const move of plan.comments) {
            if (move.attached) {
                continue;
            }
            const comment = ws.getCommentById?.(move.id);
            if (comment?.getRelativeToSurfaceXY && comment.moveBy) {
                const now = comment.getRelativeToSurfaceXY();
                comment.moveBy(move.to.x - now.x, move.to.y - now.y);
            }
        }
    } finally {
        blockly.Events.enable();
    }
    // 位置变了，视口剔除缓存的几何就过期了（见积木库的 PERFORMANCE.md）。
    ws.bumpGeometryGeneration?.();
    ws.requestCull?.();
};

const apply = (blockly: Any, ws: Any, targetId: string, plan: ArrangePlan): void => {
    writeVm(targetOf(targetId), plan);
    moveWorkspace(blockly, ws, plan);
    engine.vm.runtime?.emitProjectChanged?.();
};

/**
 * 落一次排布，整次算一步撤销。
 *
 * 积木库的撤销栈吃的是事件对象，不是积木库自己发的也行 —— 只要有
 * `type`/`isNull`/`toJson`/`run`，`Blockly.Events.filter` 和 `Workspace.undo` 就认
 * （写法照着 `blocks/globalProcedures` 的 `recordUndoTicket`）。只塞一条，所以 Ctrl+Z
 * 一次就是整次排布。
 * @param blockly 积木库。
 * @param ws 这一页当前的工作区；没有（这个角色此刻没在编辑器里打开）就只写 VM、没有撤销事件。
 * @param targetId 角色。
 * @param plan 排布计划。
 * @param type 撤销事件的类型名。
 */
export const commitArrange = (
    blockly: Any,
    ws: Any,
    targetId: string,
    plan: ArrangePlan,
    type = 'gandi_arrange'
): void => {
    apply(blockly, ws, targetId, plan);
    if (!ws || !blockly?.Events?.fire) {
        return;
    }
    const undo = invertPlan(plan);
    blockly.Events.fire({
        type,
        blockId: undefined as string | undefined,
        workspaceId: ws.id,
        group: blockly.utils.genUid(),
        recordUndo: true,
        isNull: (): boolean => plan.blocks.length === 0 && plan.comments.length === 0,
        toJson: (): Any => ({type, targetId}),
        run: (forward: boolean): void => {
            /*
             * 工作区已经换去别的页了就别动。一个工作区是复用的（见 blocks/workspacePool），
             * 撤销栈跟着它走 —— 换页之后按 Ctrl+Z 还能翻到这一条。这时屏幕上根本没有这几
             * 串脚本，照着做就成了「背着人把另一个角色的积木搬了一次」。
             */
            if (plan.blocks.length && !plan.blocks.some(move => ws?.getBlockById?.(move.id))) {
                return;
            }
            apply(blockly, ws, targetId, forward ? plan : undo);
        }
    });
};

/** 手上的工作区正在显示哪个角色的哪一页里的这几串脚本；找得到才返回。 */
export const liveWorkspaceFor = (blockly: Any, targetId: string, rootId: string | undefined): Any => {
    const ws = blockly?.getMainWorkspace?.() ?? blockly?.mainWorkspace;
    if (ws && ws.documentId === targetId && (!rootId || ws.getBlockById?.(rootId))) {
        return ws;
    }
    return null;
};

/* ------------------------------------------------------------------ 编辑器里的「整理积木」 */

/**
 * 工作区上现有的东西，换成排布模块吃的表。
 *
 * 积木的坐标、注释、框架都取 VM 里那份（和工作区靠事件同步，是同一份数据）；尺寸取
 * 积木库量出来的真尺寸，比估的准。
 */
const arrangeLive = (blockly: Any, ws: Any, fallback?: () => void): boolean => {
    const target = targetOf(String(ws.documentId ?? ''));
    if (!target) {
        return false;
    }
    const all = (target.blocks?._blocks ?? {}) as Record<string, Any>;
    const tops: Any[] = ws.getTopBlocks?.() ?? [];
    const roots = tops.map(block => String(block.id)).filter(id => all[id]);
    if (roots.length + (ws.getTopFrames?.().length ?? 0) < 2) {
        return false;
    }
    /*
     * 框和脚本的位置、框的大小与成员一律取工作区上此刻的样子，不取 VM 的记录：
     * 计划里的挪动量是「目标 − 起点」，起点要是 VM 里滞后的数，框就落不到该去的地方
     * （协作回放、剔除期间的挪动都可能让两边差一拍）。
     */
    const topFrames: Any[] = ws.getTopFrames?.() ?? [];
    const frames: Record<string, Any> = {};
    for (const frame of topFrames) {
        const el = blockly.Xml.frameToDom(frame);
        frames[String(frame.id)] = {
            id: String(frame.id), x: Number(el.getAttribute('x')), y: Number(el.getAttribute('y')),
            width: Number(el.getAttribute('width')), height: Number(el.getAttribute('height')),
            collapsed: !!frame.isCollapsed, locked: !!frame.locked,
            blocks: (el.getAttribute('blocks') || '').split(' ').filter(Boolean)
        };
    }
    const liveBlocks: Record<string, Any> = {...all};
    for (const block of tops) {
        const id = String(block.id);
        if (all[id]) {
            const xy = block.getRelativeToSurfaceXY();
            liveBlocks[id] = {...all[id], x: xy.x, y: xy.y};
        }
    }
    const comments: Record<string, Any> = {};
    for (const [id, comment] of Object.entries(target.comments ?? {}) as Array<[string, Any]>) {
        if (comment.blockId ? all[comment.blockId] : !!ws.getCommentById?.(id)) {
            comments[id] = comment;
        }
    }
    const plan = planArrange(liveBlocks, comments, frames, {
        mode: 'all', roots, labelOf: schemaLabelOf(),
        // 有框的页面按列排：框和独立脚本各留在自己的列里，不被书架装箱打散
        columns: topFrames.length > 0,
        measure: id => {
            const block = ws.getBlockById?.(id);
            const size = block?.getHeightWidth?.();
            return size && size.width > 0 ? {w: size.width, h: size.height} : null;
        }
    });

    ws.setResizesEnabled(false);
    blockly.Events.setGroup(true);
    // 已经挪过的（回退用）：中途出错时挪回去，并把这一组还没发出去的事件丢掉，原版整理另开的事件组才是唯一一步撤销
    const group = blockly.Events.getGroup?.();
    const done: Array<() => void> = [];
    try {
        const carried = new Set<string>();
        for (const move of plan.frames) {
            const frame = ws.getFrameById?.(move.id);
            const dx = move.to.x - move.from.x;
            const dy = move.to.y - move.from.y;
            if (frame && (dx || dy)) {
                frame.moveBy(dx, dy);
                done.push(() => frame.moveBy(-dx, -dy));
                carried.add(move.id);
            }
        }
        for (const move of plan.blocks) {
            if (move.frame && carried.has(move.frame)) {
                continue;
            }
            const block = ws.getBlockById?.(move.id);
            if (block) {
                const now = block.getRelativeToSurfaceXY();
                if (now.x !== move.to.x || now.y !== move.to.y) {
                    block.moveBy(move.to.x - now.x, move.to.y - now.y);
                    done.push(() => block.moveBy(now.x - move.to.x, now.y - move.to.y));
                }
            }
        }
        for (const move of plan.comments) {
            if (!move.attached) {
                const comment = ws.getCommentById?.(move.id);
                if (comment?.getRelativeToSurfaceXY) {
                    const now = comment.getRelativeToSurfaceXY();
                    comment.moveBy(move.to.x - now.x, move.to.y - now.y);
                    done.push(() => comment.moveBy(now.x - move.to.x, now.y - move.to.y));
                }
            }
        }
        // 附带注释：先藏后显，积木库会把它重新贴到所属积木旁边（原版整理也这么做）
        for (const comment of ws.getTopComments?.() ?? []) {
            if (comment.setVisible && comment.block_) {
                comment.setVisible(false);
                comment.needsAutoPositioning_ = true;
                comment.setVisible(true);
            }
        }
    } catch (err) {
        if (!fallback || !done.length) {
            throw err;
        }
        console.warn('[blocks] 新整理排法中途失败，挪回原位后退回竖排', err);
        // 事件是异步发出的（积木库 fire 先入队）：同步丢掉本组的，VM 和协作都没见过这些移动，挪回去也不需要通知
        blockly.Events.disable();
        try {
            for (const undo of done.reverse()) {
                try {
                    undo();
                } catch {
                    // 挪不回去的随它，原版整理会重新摆
                }
            }
        } finally {
            blockly.Events.enable();
        }
        const queue = blockly.Events.FIRE_QUEUE_ as Any[] | undefined;
        if (queue && group) {
            for (let i = queue.length - 1; i >= 0; i--) {
                if (queue[i].group === group) {
                    queue.splice(i, 1);
                }
            }
        }
        blockly.Events.setGroup(false);
        fallback();
    } finally {
        blockly.Events.setGroup(false);
        ws.setResizesEnabled(true);
    }
    return true;
};

/**
 * 把这个工作区的 `cleanUp`（右键菜单「整理积木」调的那个）换成新排法（设置里选了「升级版」时生效）。
 *
 * 菜单是点开的时候才 `ws.cleanUp.bind(ws)`，所以改实例上的方法就够了，不用动积木库。
 * 新排法出任何问题都退回原版竖排，不能让「整理」按钮没反应。
 * @param blockly 积木库。
 * @param ws 工作区。
 */
export const installCleanUp = (blockly: Any, ws: Any): void => {
    if (!ws || ws.__gandiCleanUp) {
        return;
    }
    ws.__gandiCleanUp = true;
    const original = ws.cleanUp;
    ws.cleanUp = function cleanUp(this: Any, ...args: Any[]): Any {
        // 默认走积木库原版（按现在的位置分列摞起来）；设置里选了「升级版」才用下面的排法
        if (getSettings().arrangeMode !== 'smart') {
            return original?.apply(this, args);
        }
        try {
            if (arrangeLive(blockly, this, () => original?.apply(this, args))) {
                return undefined;
            }
        } catch (err) {
            console.warn('[blocks] 新整理排法失败，退回竖排', err);
        }
        return original?.apply(this, args);
    };
};
