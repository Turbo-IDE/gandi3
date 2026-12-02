import {definePlugin} from '../types';
import {goToProcedureDefinition} from '@/blocks/globalProcedures';
import {revealBlock, uncover} from '@/blocks/reveal';
import {t, tm} from '@/i18n';

/**
 * 在自制积木的调用块上右键，跳到它的定义。
 *
 * 做法跟 2.0 那个同名插件一样：接管调用块的右键菜单（Blockly 的
 * ScratchBlocks.VerticalExtensions.PROCEDURE_CALL_CONTEXTMENU），多加一条。
 *
 * 跟 2.0 的几处不同，都是因为 gandi3 是多工作区的：
 *
 * - 不用 getMainWorkspace()。同一页能开好几个工作区，那个方法返回的是最后 inject
 *   的那一个（多半是积木栏的），拿它找块会找错地方。
 * - 跨角色跳转在这里反而更顺：目标角色的工作区可能已经开着，直接跳过去就行，不必
 *   像 2.0 那样先 setEditingTarget 再等界面重建。开着的话连角色都不用切。
 * - 2.0 靠 CCW 的模块约定（target.isModule + `模块名/xxx` 的命名）找全局定义；
 *   这里改成扫所有角色的工作区，不依赖那套命名。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface MenuOption {
    text: string;
    enabled: boolean;
    callback: () => void;
}

/** 闪三下，告诉用户「就是这一块」。 */
const flash = (block: Any): void => {
    const path = block?.svgPath_;
    if (!path) {
        return;
    }
    let left = 4;
    let on = true;
    const tick = (): void => {
        path.style.fill = on ? '#ffff80' : '';
        on = !on;
        left--;
        if (left > 0) {
            window.setTimeout(tick, 200);
        } else {
            path.style.fill = '';
        }
    };
    tick();
};

/**
 * 把一个块滚进视野。
 *
 * 已经看得见就不动 —— 每次点都硬滚一下，明明就在眼前的块也会跳，反而找不着北。
 *
 * 落点交给 blocks/reveal：从前这里是把积木摆到面板的左上角再留 32px，而内置积木栏
 * 半透明盖在工作区左边，跳过去的那一块正好躲在它底下。现在落在**看得见的**那一块
 * 的正中，长串从头对齐。
 */
const scrollIntoView = (block: Any, workspace: Any): void => {
    if (!block || !workspace) {
        return;
    }
    revealBlock(workspace, block, {keepIfVisible: true});
    uncover(workspace, block);
    flash(block);
};

export default definePlugin({
    id: 'find-definition',
    core: true,
    name: tm('查找自制积木的定义'),
    description: tm('右键单击自制积木的调用块可跳转到其定义，支持跨角色'),
    credits: [tm('Gandi 2.0 的同名插件')],
    setup(ctx) {
        const blockly = ctx.blockly as Any;
        if (!blockly?.ScratchBlocks?.VerticalExtensions) {
            console.warn('[find-definition] 这个积木库里没有 VerticalExtensions');
            return;
        }

        const holder = blockly.ScratchBlocks.VerticalExtensions
            .PROCEDURE_CALL_CONTEXTMENU;
        const original = holder.customContextMenu;
        const PROTOTYPE = blockly.PROCEDURES_PROTOTYPE_BLOCK_TYPE
            ?? 'procedures_prototype';

        /** 页面上所有的正经工作区（不含积木栏的 flyout）。 */
        const allWorkspaces = (): Any[] => {
            const db = blockly.Workspace?.WorkspaceDB_ ?? {};
            const out: Any[] = [];
            for (const key of Object.keys(db)) {
                const ws = db[key];
                const div = ws.getInjectionDiv?.();
                if (!ws.isFlyout && div?.closest('.blocks-host')) {
                    out.push(ws);
                }
            }
            return out;
        };

        /** 在一个工作区里找这个 proccode 的定义块。 */
        const findIn = (ws: Any, procCode: string): Any => {
            for (const block of ws.getAllBlocks()) {
                if (block.type === PROTOTYPE &&
                    block.getProcCode?.() === procCode) {
                    // prototype 自己滚不过去，要滚的是包着它的 definition。
                    return block.getParent?.() ?? block;
                }
            }
            return null;
        };

        function goToDefinition(this: Any): void {
            const procCode = this.getProcCode?.();
            if (!procCode) {
                return;
            }
            /*
             * 先在自己这个工作区里找。
             *
             * 绝大多数情况定义就在同一个角色里，先找这一处省得去翻别人的；也避免
             * 同名的全局积木把人带到别的角色去。
             */
            const mine = ctx.workspace;
            if (mine) {
                const hit = findIn(mine, procCode);
                if (hit) {
                    scrollIntoView(hit, mine);
                    return;
                }
            }
            /*
             * 再翻别的角色 —— 全局自制积木定义在别处，调用在这里。
             *
             * 那个角色的工作区已经开着的话（gandi3 允许同时开好几个），直接跳过去，
             * 连角色都不用切。
             */
            for (const ws of allWorkspaces()) {
                if (ws === mine) {
                    continue;
                }
                const hit = findIn(ws, procCode);
                if (hit) {
                    scrollIntoView(hit, ws);
                    // 把那个面板叫到前面来，否则跳了也看不见。
                    ws.getInjectionDiv?.()?.closest('.dock-cell, .dock-float')
                        ?.scrollIntoView?.({block: 'nearest'});
                    return;
                }
            }
            /*
             * 工作区里都没有 —— 定义在一个没打开的角色里，多半就是放全局积木的
             * 那个模块。
             *
             * 这里原来只能往控制台写一句「定义在谁那儿」，于是最需要这条路的场景
             * （全局积木）反而走不通。交给 blocks/globalProcedures：它按 VM 里的
             * 数据找定义、翻到那个角色的那一页、再跳过去。
             */
            if (goToProcedureDefinition(procCode)) {
                return;
            }
            console.warn('[find-definition] 没找到定义：', procCode);
        }

        holder.customContextMenu = function (
            this: Any, options: MenuOption[]
        ): void {
            original?.call(this, options);
            options.push({
                text: t('跳到定义'),
                enabled: true,
                callback: goToDefinition.bind(this)
            });
        };

        /*
         * 已经画出来的块还挂着老菜单，挨个换掉。
         *
         * 菜单是块建出来时抄过去的，不是每次右键现取 —— 不刷一遍的话，装插件之前
         * 就在工作区里的那些块右键仍然没有这一条。所有工作区都要刷。
         */
        const refresh = (menu: Any): void => {
            for (const ws of allWorkspaces()) {
                for (const block of ws.getAllBlocks()) {
                    if (typeof block.getProcCode === 'function' &&
                        block.type !== PROTOTYPE) {
                        block.customContextMenu = menu;
                    }
                }
            }
        };
        refresh(holder.customContextMenu);

        return () => {
            holder.customContextMenu = original;
            refresh(original);
        };
    }
});
