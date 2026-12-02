import {toast} from '@/ui/toast';

/**
 * 「这一步撤不回来」的一道闸。
 *
 * 编辑器里有一批动作**根本不进撤销栈**：删一个场景、复制一个场景、把变量换一档作用
 * 域。它们改的是作品的结构，不是某个工作区里的积木，积木库无从记录。问题不在「撤不
 * 回来」本身 —— 用户删场景前是确认过的 —— 而在**按下 Ctrl+Z 之后发生的事**：按键
 * 一路穿到积木工作区，撤销栈顶还是上一次的积木编辑，于是撤掉的是一件毫不相干的事，
 * 而且一声不响。实测删掉一个场景再按 Ctrl+Z，场景不回来，工作区里少了一块积木。
 *
 * 所以这些动作做完往撤销栈里压一条**屏障**：它不改任何东西，被撤到的时候只说一句
 * 「刚才那件事是什么，它撤不回来」。用户于是知道了两件事 —— 那一步不可逆，以及这一下
 * Ctrl+Z 没有偷偷动别的。再按一次就越过它，照常往下撤。
 *
 * **它不是一堵墙。** 屏障就压在栈上的那个时间点，后面再改积木，事件压在它上面，
 * Ctrl+Z 照常撤那些改动；要撤到屏障那个时刻，才会撞上它。
 *
 * **连着做好几件撤不回来的事只算一条。** 连建三个场景之后按 Ctrl+Z，按三下才轮到真
 * 正的撤销是纯粹的折磨；中间只要有一次普通编辑，那条旧屏障就压在编辑下面，是有效的
 * 分界，不合并。
 *
 * **每个装脚本的工作区各压一条，停在一边的也算。** 这个编辑器同时开着好几个工作区，
 * Ctrl+Z 落到哪一个取决于焦点在哪儿（见积木库的 `Blockly.keyboardWorkspace_`）；更要
 * 紧的是删掉当前场景这种动作会**换一个工作区**过来 —— 那是从池子里取回来的（见
 * `blocks/workspacePool`），带着它自己那份旧撤销栈，只压当下看得见的那一个正好漏掉它。
 * 压在没轮到的工作区上没有代价：后面的编辑自然把它埋掉。刚建出来的工作区压不到，
 * 但它的撤销栈本来就是空的，Ctrl+Z 什么也不会动。
 *
 * 事件对象照 Blockly 的形状手搓，和 `blocks/lostLayout`、`blocks/crossTargetEdit`
 * 里那两张票据一个路子：`Events.filter` 要 `type`/`isNull`，`Workspace.undo` 要
 * `run`。VM 那边收不到 —— `blocklyListen` 只认带 blockId / varId / commentId 的事件。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/** 撤销栈里认出屏障用的 type。 */
const BARRIER_TYPE = 'gandi_undo_barrier';

/**
 * 每个工作区最近压的那条屏障，用来合并连着的几步。
 *
 * 整张表每次重建，所以拆掉的工作区自己就掉出去了，不会越攒越多。
 */
let lastBarrier = new Map<string, Any>();

/**
 * 把上一条屏障收掉 —— 前提是它还紧挨着栈顶。
 *
 * 三种情形：还在栈顶就直接拿走；还没派发出去（事件是 setTimeout 成批发的）就标成空
 * 事件，`Events.filter` 会把它扔掉；**已经被别的编辑压在下面就原样留着** —— 那时它
 * 是一条有效的分界，收掉就等于把「那一步不能撤销」这句话吞了。
 * @param ws 工作区。
 */
const supersede = (ws: Any): void => {
    const prev = lastBarrier.get(ws.id);
    if (!prev) {
        return;
    }
    const stack: Any[] = ws.undoStack_ ?? [];
    if (stack[stack.length - 1] === prev) {
        stack.pop();
    } else if (!stack.includes(prev)) {
        prev.superseded = true;
    }
};

/**
 * 装着脚本的那些工作区 —— Ctrl+Z 现在或以后可能落到的。
 *
 * 判据比积木库的 `keyboardCanTake_` 少一条「此刻看得见」：停在一边的工作区现在按不到
 * 键，可它随时会被取回来，取回来时撤销栈原封不动。积木栏和 flyout 排除在外，Ctrl+Z
 * 从来不作用在它们身上。
 * @param Blockly 积木库。
 * @return 每个装脚本的工作区一项。
 */
const scriptWorkspaces = (Blockly: Any): Any[] => {
    const all: Any[] = Blockly?.Workspace?.getAll?.() ?? [];
    return all.filter(ws => !!(ws && ws.rendered && !ws.isFlyout && !ws.disposed_ &&
        ws.options && !ws.options.paletteMode));
};

/**
 * 记一步「做了但撤不回来」。
 *
 * 在动作**真的做完之后**调用：屏障要压在这次动作自己发出的那些事件上面，不然
 * Ctrl+Z 先撤的是动作的余波。
 * @param what 这一步是什么，用户看得懂的说法，比如「删除场景「关卡2」」。它是提示里
 *     那句话的主语，所以写成一件事（动词开头），短一点，别带句号。**别写成「上一步」**
 *     —— 屏障可能过很久才被撞到（用户换去别的角色改了半天再撤回来），那时候它已经不是
 *     上一步了，说出是哪件事才对。
 */
export const pushUndoBarrier = (what: string): void => {
    const Blockly = blockly();
    if (!Blockly?.Events?.fire) {
        return;
    }
    const next = new Map<string, Any>();
    for (const ws of scriptWorkspaces(Blockly)) {
        supersede(ws);
        const ticket: Any = {
            type: BARRIER_TYPE,
            blockId: undefined as string | undefined,
            workspaceId: ws.id,
            // 自己一组：撤销是「同一组一起回去」的，混进别人那一组就等于没有屏障
            group: Blockly.utils.genUid(),
            recordUndo: true,
            superseded: false,
            isNull: (): boolean => ticket.superseded === true,
            toJson: (): Any => ({type: BARRIER_TYPE, what}),
            run: (forward: boolean): void => {
                // 重做方向上不吭声：用户是在往回走，说一遍就够了
                if (forward) {
                    return;
                }
                toast.warn(`${what}不能撤销，再按一次撤销更早的编辑`);
            }
        };
        Blockly.Events.fire(ticket);
        next.set(ws.id, ticket);
    }
    lastBarrier = next;
};
