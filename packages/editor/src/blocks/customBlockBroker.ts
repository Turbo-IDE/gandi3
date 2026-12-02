/**
 * Blockly asks the editor to draw the "make a block" form.
 *
 * It hands out a mutation element and a callback and expects one of them back;
 * React cannot be called into like that, so the request is parked here and the
 * component that is listening picks it up.
 *
 * Which component, though, matters: several workspaces are on screen at once
 * and the form has to be the one belonging to the workspace that asked, since
 * that is the sprite the block is being made for.  Blockly's own callback is
 * not told which workspace it came from, so the two ways in -- the palette's
 * "make a block" button and a block's own edit -- are wrapped here to note it
 * on the way past.
 */

import {paletteSourceWorkspace} from './dynamicCategories';
import {editGlobalProcedureElsewhere} from './globalProcedures';
import {forEachWorkspace} from './dragBridge';
import {insetOf} from './visibleArea';
import {claimProcedureEdit, onProcedureEditLost, procKey, releaseProcedureEdit} from '@/collab/procLock';
import {engine} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface Request {
    mutation: Any;
    callback: (mutation: Any) => boolean | void;
    isEditing: boolean;
    /**
     * The workspace the block is being made in.  The form needs it to tell
     * whether a name is already taken -- Blockly would find out too, but only
     * after the form has closed, and only to say so in a native alert.
     */
    workspace: Any;
    /** The prototype being edited, so it does not count as a name clash. */
    blockId?: string;
}

type Listener = (request: Request | null) => void;

/** One per mounted workspace, so a panel closing takes only its own away. */
const listeners = new Map<Any, Listener>();
let pending: Request | null = null;
let asking: Any = null;
/** Whoever was given the last request, so it can be told when it is over. */
let shownBy: Listener | null = null;

export const onRequest = (workspace: Any, fn: Listener): (() => void) => {
    listeners.set(workspace, fn);
    if (pending && asking === workspace) {
        shownBy = fn;
        fn(pending);
    }
    return () => {
        listeners.delete(workspace);
        if (shownBy === fn) {
            shownBy = null;
        }
    };
};

/** Tell whoever should draw it. */
const deliver = (request: Request): void => {
    const fn = (asking ? listeners.get(asking) : null) ??
        // Nobody is showing the workspace that asked -- it was closed
        // mid-flight, or the ask came from somewhere unwrapped.  Rather than
        // drop the form, any workspace draws it, as it did when there was one.
        listeners.values().next().value ?? null;
    shownBy = fn;
    fn?.(request);
};

/** Installed once, as Blockly's external procedure editor. */
export const install = (blockly: Any): void => {
    blockly.Procedures.externalProcedureDefCallback = (
        mutation: Any,
        callback: (mutation: Any) => boolean | void,
        isEditing: boolean,
        blockId?: string
    ) => {
        pending = {mutation, callback, isEditing, workspace: asking, blockId};
        deliver(pending);
    };

    // The two ways the form is reached, wrapped once so the workspace that
    // asked is known by the time the callback above runs.
    if (!blockly.Procedures.createProcedureDefCallback_.gandiWrapped) {
        const create = blockly.Procedures.createProcedureDefCallback_;
        const wrapped = (workspace: Any): Any => {
            // A palette's workspace makes the block for the workspace it
            // serves, not for itself.
            asking = workspace?.targetWorkspace ?? workspace;
            return create.call(blockly.Procedures, workspace);
        };
        wrapped.gandiWrapped = true;
        blockly.Procedures.createProcedureDefCallback_ = wrapped;
    }
    /*
     * 新建的定义帽子落在**看得见的**左上角。
     *
     * 积木库把它放在视口左上角往里 30px；内置积木栏是盖在工作区上的，靠左时那个角
     * 正好在积木栏底下，做完积木找不到它。被盖住的那一条（见 visibleArea，折着是
     * 69px，展开是整条宽）补上。包在同一个事件组里：撤销一次，帽子整个消失，不会先
     * 退回积木栏底下。
     */
    if (!blockly.Procedures.createProcedureCallbackFactory_.gandiVisible) {
        const factory = blockly.Procedures.createProcedureCallbackFactory_;
        const wrapped = (workspace: Any): Any => {
            const done = factory.call(blockly.Procedures, workspace);
            return (mutation: Any): Any => {
                const inset = insetOf(workspace);
                const view = workspace?.getMetrics?.();
                // 盖得只剩一条缝（不该发生）就当没盖，别把帽子推出视口
                const dx = view && inset.left > 0 && view.viewWidth - inset.left - inset.right > 120 ? inset.left : 0;
                if (!mutation || dx === 0) {
                    return done(mutation);
                }
                const before = new Set<Any>(workspace.getTopBlocks(false));
                const outer = blockly.Events.getGroup();
                blockly.Events.setGroup(outer || true);
                try {
                    const result = done(mutation);
                    if (result === true) {
                        const made = workspace.getTopBlocks(false).find((b: Any) =>
                            !before.has(b) && b.type === blockly.PROCEDURES_DEFINITION_BLOCK_TYPE);
                        made?.moveBy(dx / (workspace.scale || 1), 0);
                    }
                    return result;
                } finally {
                    blockly.Events.setGroup(outer);
                }
            };
        };
        wrapped.gandiVisible = true;
        blockly.Procedures.createProcedureCallbackFactory_ = wrapped;
    }
    if (!blockly.Procedures.editProcedureCallback_.gandiWrapped) {
        const edit = blockly.Procedures.editProcedureCallback_;
        const wrapped = (block: Any): Any => {
            const ws = block?.workspace;
            let target = ws?.isFlyout ? ws.targetWorkspace : ws;
            let subject = block;
            /*
             * A call block in the palette does not lead back to its definition.
             *
             * Blockly looks the definition up in the flyout's target workspace,
             * which everywhere else is the workspace the flyout serves.  Here
             * the palette is a panel of its own and its workspace is empty and
             * always will be -- the list of custom blocks is generated against
             * whichever workspace is showing the sprite (see dynamicCategories).
             * So the lookup found nothing and the edit was refused with "this
             * block is not editable for the current sprite".
             */
            if (ws?.isFlyout && typeof block.getProcCode === 'function') {
                const home = paletteSourceWorkspace(target);
                const prototype = home &&
                    blockly.Procedures.getPrototypeBlock(block.getProcCode(), home);
                if (prototype) {
                    subject = prototype;
                    target = home;
                }
            }
            /*
             * 一块全局积木的定义在别的角色身上。
             *
             * Blockly 在当前工作区里找不到原型块就把人挡回去（「This block is not
             * editable for the current sprite」），于是这种积木哪里都能用，只有回
             * 到定义它的那个角色才能改 —— 而积木上看不出那是谁。改成先跳过去再打
             * 开编辑框。
             */
            if (typeof block?.getProcCode === 'function' && block.isGlobal_ &&
                    !blockly.Procedures.getPrototypeBlock(block.getProcCode(), target) &&
                    editGlobalProcedureElsewhere(blockly, block.getProcCode())) {
                return undefined;
            }
            /*
             * 协作中，一个自制积木的定义同一时间只让一个人改（见 collab/procLock）：别人正在改就说一声，
             * 不打开。自己这边在对话框关掉（clear）时放开。
             */
            // 从定义块发起的编辑：名字在它里面那块原型上
            const named = subject?.type === 'procedures_definition'
                ? subject.getInput?.('custom_block')?.connection?.targetBlock?.()
                : subject;
            const proccode = typeof named?.getProcCode === 'function' ? named.getProcCode() : null;
            if (proccode) {
                const claim = claimProcedureEdit(procKey(targetOf(target), proccode));
                if (!claim.ok) {
                    toast.warn(t('{name} 正在编辑这个积木', {name: claim.by}));
                    return undefined;
                }
            }
            asking = target;
            return edit.call(blockly.Procedures, subject);
        };
        wrapped.gandiWrapped = true;
        blockly.Procedures.editProcedureCallback_ = wrapped;
    }
    if (!lostInstalled) {
        lostInstalled = true;
        // 两个人几乎同时打开了同一个积木的编辑：先开的那个人算数，另一边关掉
        onProcedureEditLost(by => {
            clear();
            toast.warn(t('{name} 已先开始编辑此积木', {name: by}));
        });
    }
};

let lostInstalled = false;

/** 这个工作区属于哪个角色（锁名要带上定义所在的角色）。 */
const targetOf = (workspace: Any): string => {
    let found: string | null = null;
    forEachWorkspace((ws, id) => {
        if (ws === workspace && id) {
            found = id;
        }
    });
    return found ?? engine.vm.editingTarget?.id ?? '';
};

export const clear = (): void => {
    releaseProcedureEdit();
    pending = null;
    asking = null;
    const was = shownBy;
    shownBy = null;
    was?.(null);
};
