import {engine} from '@/vm/engine';
import {forEachWorkspace} from './dragBridge';
import {parkedWorkspaces} from './workspacePool';
import {notifySourcesChanged} from './dynamicCategories';

/**
 * 一次改一批积木，跨角色、跨场景，整次算一步撤销。
 *
 * 这是「改了一样东西，作品里所有指着它的地方都要跟着变」这类改动的公用底座。眼下
 * 有三个用户：
 *
 *  - 改全局自制积木的定义（`blocks/globalProcedures.ts`）；
 *  - 放代码片段时给撞名的自制积木改名（`library/snippetProcedures.ts`）；
 *  - 查找替换（`search/replace/`，在做）。
 *
 * 前两个各自把同一套模型写了一遍，第三个来之前收敛到这里。
 *
 * ## 为什么不能只改「眼前这个工作区」
 *
 * 编辑器里同时开着好几个工作区，一个角色一个；切走的角色的工作区并没有拆掉，只是
 * 从文档里摘下来停在一边（见 `blocks/workspacePool`）；而根本没打开过的角色、别的
 * 场景里的角色，积木只存在于 VM 的 `target.blocks._blocks` 里，连个工作区都没有。
 * Blockly 的那些改动函数一律只认 `block.workspace` 一个工作区，到此为止 —— 所以
 * 「铺到整个作品」这件事必须在编辑器这边做。
 *
 * ## 一次改动分两半
 *
 *  1. **打开着的工作区** —— 交给 Blockly 就地改。它会重排、补输入框、必要时连积木
 *     类型一起换，改完的事件顺着面板的监听器流回 VM，用户看到的是那几块积木就地
 *     变了样，滚动和选中都还在。
 *  2. **剩下的** —— 直接改 VM 里的积木。收尾要清一遍 VM 的缓存，不然那些按 proccode
 *     / 变量名索引的表还指着旧东西。
 *
 * 两半之间要**对账**：第一半改过的积木 id 传给第二半跳过，否则同一块积木被改两遍
 * （Blockly 那一半已经把改动同步进 VM 了）。
 *
 * ## 撤销只有一个点
 *
 * Blockly 的撤销栈装的是事件，一次撤销把同一组的事件全倒回去 —— 但那只管得到发出
 * 事件的那个工作区。所以别的工作区的改动一律以 `recordUndo=false` 发出去，另外往
 * **发起这次改动的那个工作区**的撤销栈里塞一条自定义事件，它不改任何积木，只记着
 * 「这次是从什么样子变成什么样子」，撤销时把两头调过来再铺一遍。
 *
 * 不这么做的话就是「在角色 B 按 Ctrl+Z 只把 B 改回去」，作品当场对不上。
 *
 * 事件对象是照 Blockly 的形状手搓的（`Blockly.Events.filter` 要 type / blockId /
 * workspaceId / isNull，撤销要 run）：这件事的知识全在编辑器这边 —— 积木库不认识
 * 角色，也不认识场景 —— 把类定义到积木库里反而是把它教会一堆它不该知道的东西。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 作品里所有角色的原型（不含克隆体），所有场景都算。
 *
 * `runtime.targets` 只有当前场景，而这类改动是整个作品的：别的场景里摆着的积木一样
 * 要跟着改，不然切过去就是一片对不上的积木。拿不到场景表（单场景作品、或者还没装
 * 完）就退回 `runtime.targets`。
 * @return 每个原型角色一条。
 */
export const allOriginalTargets = (): Any[] => {
    const runtime = engine.vm?.runtime as Any;
    const list: Any[] = runtime?.scenes?.allOriginalTargets?.() ?? runtime?.targets ?? [];
    return list.filter(target => target && target.isOriginal !== false);
};

/** 一个还活着的工作区，以及它在给哪个角色用。 */
export interface LiveWorkspace {
    workspace: Any;
    /** 停放的工作区也算得出来；实在认不出（比如刚建好还没登记）是 null。 */
    targetId: string | null;
}

/**
 * 所有还活着的非积木栏工作区，**包括被停在一边的那些**。
 *
 * `forEachWorkspace` 给的是 dragBridge 登记过的 —— 也就是此刻真的画在屏幕上的。切走
 * 的角色的工作区只是从文档里摘下来停着（见 `blocks/workspacePool`），登记也跟着注销
 * 了；下次切回去多半原样拿出来用，不重建。所以「有哪些全局积木」这种表要是只改登记
 * 过的那几个，切回去看到的还是旧名单。
 *
 * 这里按积木库自己的登记表 `Blockly.Workspace.WorkspaceDB_` 扫，停放的也在里面。
 *
 * **停着的工作区是从文档里摘下来的，摘下来就量不了文字**，所以对它们只准动纯数据
 * （比如全局积木名单），积木本身一概不碰 —— 动积木那一半照旧只对着画在屏幕上的做。
 * @param blockly 积木库。
 * @return 每个非积木栏工作区一条，带上它对应的角色。
 */
export const liveWorkspaces = (blockly: Any): LiveWorkspace[] => {
    // 两张登记表合出「工作区 → 角色」：屏幕上的问 dragBridge，停着的问 workspacePool。
    const owners = new Map<string, string>();
    forEachWorkspace((workspace: Any, targetId: string | null) => {
        if (workspace?.id && targetId) {
            owners.set(String(workspace.id), targetId);
        }
    });
    for (const {targetId, ws} of parkedWorkspaces()) {
        if (ws?.id) {
            owners.set(String(ws.id), targetId);
        }
    }
    return (Object.values(blockly.Workspace?.WorkspaceDB_ ?? {}) as Any[])
        .filter(ws => ws && !ws.isFlyout)
        .map(ws => ({workspace: ws, targetId: owners.get(String(ws.id)) ?? null}));
};

/**
 * 挨个走活着的工作区，跳过发起这次改动的那个。
 *
 * 发起方要跳过，是因为 Blockly 已经在它身上改完了 —— 再改一遍轻则白做，重则把改名
 * 这种「连键一起换」的操作做成两次。
 * @param blockly 积木库。
 * @param skipWorkspaceId 发起方工作区的 id；没有就给 null。
 * @param fn 对每个工作区做的事。
 */
export const eachLiveWorkspace = (
    blockly: Any,
    skipWorkspaceId: string | null,
    fn: (workspace: Any, targetId: string | null) => void
): void => {
    for (const {workspace, targetId} of liveWorkspaces(blockly)) {
        if (skipWorkspaceId !== null && String(workspace.id) === String(skipWorkspaceId)) {
            continue;
        }
        fn(workspace, targetId);
    }
};

/**
 * 一段 mutation XML 文本解析成节点。
 *
 * Blockly 和 VM 两边都从 mutation 出发，而它是个裸标签，得先包一层根节点才解析得动。
 * @param blockly 积木库。
 * @param text mutation 的 XML 文本。
 * @return 那个 mutation 节点。
 */
export const parseMutation = (blockly: Any, text: string): Any =>
    blockly.Xml.textToDom(`<xml>${text}</xml>`).firstChild;

/**
 * 关掉撤销记录跑一段。
 *
 * 铺到别的工作区的那些改动不该各自进各自的撤销栈，见文件头。用完一定要还回去，所以
 * 走 finally。
 * @param blockly 积木库。
 * @param fn 要跑的那一段。
 */
export const withoutUndo = (blockly: Any, fn: () => void): void => {
    const was = blockly.Events.recordUndo;
    blockly.Events.recordUndo = false;
    try {
        fn();
    } finally {
        blockly.Events.recordUndo = was;
    }
};

/**
 * 一次跨角色改动怎么做。
 *
 * `S` 是「一头的样子」，改动是**两头之间的一次过渡**：正着跑 `from → to`，撤销就是
 * 反过来跑 `to → from`，同一份代码同一份数据。所以两头都要记全 —— 记「加了一个参
 * 数」这种增量是回不去的。
 *
 * 两半（工作区 / VM）分开给，是因为它们能不能做取决于改的是什么：只动一张表（比如
 * 全局积木名单）的改动没有 VM 那一半，真的动积木的改动两半都要。
 */
export interface CrossTargetPlan<S> {
    /** 撤销事件的 type，在撤销栈里认出这条票据用；一类改动一个名字。 */
    undoType: string;
    /** 改之前的样子。 */
    from: S;
    /** 改之后的样子。 */
    to: S;
    /**
     * 两头一模一样就不必记撤销（Blockly 的 `Events.filter` 靠 `isNull` 把空事件扔
     * 掉）。不给就当作总要记一条。
     */
    isNull?: (from: S, to: S) => boolean;
    /**
     * 打开着的工作区那一半：交给 Blockly 就地改。
     * @return 已经改过的积木 id，VM 那一半要跳过它们。
     */
    openWorkspaces?: (from: S, to: S, skipWorkspaceId: string | null) => Iterable<string> | void;
    /**
     * 没打开的那一半：直接改 VM 里的积木。
     * @param handled 上一半已经改过的积木 id，别再改一遍。
     */
    vmBlocks?: (from: S, to: S, handled: Set<string>) => void;
    /**
     * 两半都跑完的收尾。默认是让动态分类重算一遍（积木栏里那些按作品内容生成的分
     * 类，比如自制积木那一栏）。
     */
    done?: (from: S, to: S) => void;
}

/** 这一次改动是谁发起的。 */
export interface CrossTargetOptions {
    blockly: Any;
    /**
     * 发起这次改动的工作区：撤销点塞在它身上，它自己也会被跳过（Blockly 已经在它身
     * 上改完了）。没有（改动不是从某个工作区来的，比如放片段进一个没打开的角色）就
     * 给 null，那样这次改动没有撤销点。
     */
    workspace?: Any | null;
    /**
     * 事件组。一次改动会发出一串事件，同一组的一次撤销一起回去；不给就用当前组
     * （调用方通常已经 `setGroup` 过了）。
     */
    group?: string | null;
}

/**
 * 把一次改动铺到整个作品上，并且整次算一步撤销。
 *
 * 顺序是定的：先关着撤销记录跑一遍正向，再把票据塞进撤销栈 —— 反过来的话票据会先
 * 被当成「已经发生的改动」记下，而改动其实还没做。
 * @param plan 这次改动怎么做。
 * @param opts 谁发起的。
 */
export const applyAcross = <S>(plan: CrossTargetPlan<S>, opts: CrossTargetOptions): void => {
    const {blockly} = opts;
    const workspace = opts.workspace ?? null;
    const skip = workspace ? String(workspace.id) : null;

    const run = (from: S, to: S): void => {
        const handled = new Set<string>(plan.openWorkspaces?.(from, to, skip) ?? []);
        plan.vmBlocks?.(from, to, handled);
        if (plan.done) {
            plan.done(from, to);
        } else {
            notifySourcesChanged();
        }
    };

    withoutUndo(blockly, () => run(plan.from, plan.to));

    if (!workspace) {
        return;
    }
    const group = opts.group ?? blockly.Events.getGroup();
    blockly.Events.fire({
        type: plan.undoType,
        blockId: undefined as string | undefined,
        workspaceId: workspace.id,
        group,
        recordUndo: true,
        isNull: (): boolean => (plan.isNull ? plan.isNull(plan.from, plan.to) : false),
        toJson: (): Any => ({type: plan.undoType, group}),
        run: (forward: boolean): void => {
            withoutUndo(blockly, () => {
                if (forward) {
                    run(plan.from, plan.to);
                } else {
                    run(plan.to, plan.from);
                }
            });
        }
    });
};
