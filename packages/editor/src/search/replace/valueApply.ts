import {engine, targetById} from '@/vm/engine';
import {applyAcross} from '@/blocks/crossTargetEdit';
import {forEachWorkspace} from '@/blocks/dragBridge';
import type {ValueHit} from './valueMatch';
import {t} from '@/i18n';

/**
 * 值替换的「改」那一半：把确认过的若干处值写回去，整次算一步撤销。
 *
 * 跨角色写入那套模型（哪些工作区还活着、没打开的角色怎么办、撤销点塞在谁身上）全
 * 在 `blocks/crossTargetEdit.ts` 里，这里只交代**这一类**改动各自要做什么。别再写
 * 第四份。
 *
 * 一次替换分两半：
 *
 *  1. **画在屏幕上的工作区** —— 走积木库 `setFieldValue`，用户看着那块积木上的数字
 *     就地变了，选中和滚动都还在；改动顺着面板的监听器流回 VM。
 *  2. **剩下的**（没打开的角色、停在一边的工作区、别的场景）—— 直接改 VM 里的
 *     `target.blocks._blocks`。停着的工作区是从文档里摘下来的，摘下来量不了文字，
 *     所以一概不碰它的积木；VM 改完发出的 TARGET_BLOCKS_CHANGED 会把它标成过期，
 *     切回去时重建（见 `blocks/workspacePool`）。
 *
 * 两半之间对账：第一半改过的积木 id 传给第二半跳过，否则同一处被改两遍。
 *
 * 撤销的两头是「改之前的值」和「改之后的值」，每条命中自己带着（`before` / `after`），
 * 所以状态只要一个布尔：在哪一头。撤销时两头调过来再铺一遍，同一份代码。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as Any).Blockly;

export interface ApplyReport {
    /** 真的改掉了多少处。 */
    changed: number;
    /** 跨了几个角色。 */
    targets: number;
    /** 写不进去的处数（积木在这中间被删了之类），逐条在 `failures` 里。 */
    failed: number;
    failures: Array<{hit: ValueHit; why: string}>;
}

/**
 * 只在第一次正向跑的时候记账。
 *
 * `applyAcross` 的那条撤销票据会拿同一段代码反复跑（撤销、重做各一次），记账要是
 * 跟着跑就会把数字越加越大，而通知早就发出去了。
 */
let ledger: ApplyReport | null = null;

/** 屏幕上那些工作区里就地改。 */
const writeOpen = (hits: ValueHit[], forward: boolean): Set<string> => {
    const handled = new Set<string>();
    forEachWorkspace((ws: Any) => {
        if (!ws || ws.isFlyout) {
            return;
        }
        for (const hit of hits) {
            if (!hit.blockId || !hit.fieldName || handled.has(hit.key)) {
                continue;
            }
            const block = ws.getBlockById?.(hit.blockId);
            if (!block?.getField?.(hit.fieldName)) {
                continue;
            }
            try {
                block.setFieldValue(forward ? hit.after : hit.before, hit.fieldName);
                handled.add(hit.key);
            } catch {
                // 这一处交给 VM 那一半，它会自己记账。
            }
        }
    });
    return handled;
};

/** 一条注释的文字：屏幕上的注释和 VM 里的那份都要改。 */
const writeComment = (hit: ValueHit, text: string): string | null => {
    const target = targetById(hit.targetId);
    const comment = hit.commentId ? target?.comments?.[hit.commentId] : null;
    if (!comment) {
        return t('该注释已不存在');
    }
    comment.text = text;
    let drawn = false;
    forEachWorkspace((ws: Any) => {
        const live = !ws?.isFlyout && hit.commentId ? ws.getCommentById?.(hit.commentId) : null;
        if (live?.setText) {
            try {
                live.setText(text);
                drawn = true;
            } catch {
                // 画不上就只有数据改了，切回去重建时自然对上。
            }
        }
    });
    void drawn;
    (engine.vm as Any)?.runtime?.emitTargetCommentsChanged?.(hit.targetId, ['update', {[String(hit.commentId)]: {text}}]);
    return null;
};

/** 剩下的直接改 VM。 */
const writeVm = (hits: ValueHit[], forward: boolean, handled: Set<string>): void => {
    const runtime = (engine.vm as Any)?.runtime;
    const touched = new Set<string>();
    for (const hit of hits) {
        const value = forward ? hit.after : hit.before;
        if (hit.commentId) {
            const why = writeComment(hit, value);
            if (ledger) {
                if (why) {
                    ledger.failed += 1;
                    ledger.failures.push({hit, why});
                } else {
                    ledger.changed += 1;
                    touched.add(hit.targetId);
                }
            }
            continue;
        }
        if (handled.has(hit.key)) {
            if (ledger) {
                ledger.changed += 1;
                touched.add(hit.targetId);
            }
            continue;
        }
        const target = targetById(hit.targetId);
        const container = target?.blocks;
        const block = hit.blockId ? container?._blocks?.[hit.blockId] : null;
        if (!container || !block?.fields?.[String(hit.fieldName)]) {
            if (ledger) {
                ledger.failed += 1;
                ledger.failures.push({hit, why: t('该积木已不存在')});
            }
            continue;
        }
        container.changeBlock({
            id: hit.blockId,
            element: 'field',
            name: hit.fieldName,
            value,
            targetId: hit.targetId,
            source: 'default'
        });
        touched.add(hit.targetId);
        if (ledger) {
            ledger.changed += 1;
        }
    }
    for (const targetId of touched) {
        // 字段值是 VM 好几张表的键（监视器、按名字找的那些），改完不清一遍还指着旧的。
        targetById(targetId)?.blocks?.resetCache?.();
    }
    if (ledger) {
        ledger.targets = touched.size;
    }
    if (touched.size) {
        runtime?.emitProjectChanged?.();
    }
};

/**
 * 撤销点塞在哪个工作区上。
 *
 * 塞在**正在编辑的那个角色**的工作区上：用户刚在那儿按的替换，Ctrl+Z 也会在那儿
 * 按。一个工作区都没开（比如积木面板关着）时没有撤销点 —— 这时候替换照做，但撤不
 * 回来，所以面板会先拦一下。
 * @return 那个工作区，没有就是 null。
 */
export const undoHost = (): Any => {
    const editingId = String((engine.vm as Any)?.editingTarget?.id ?? '');
    let fallback: Any = null;
    let mine: Any = null;
    forEachWorkspace((ws: Any, targetId: string | null) => {
        if (!ws || ws.isFlyout) {
            return;
        }
        fallback = fallback ?? ws;
        if (targetId && targetId === editingId) {
            mine = mine ?? ws;
        }
    });
    return mine ?? fallback;
};

/**
 * 把这些处的值写回去。
 * @param hits 确认过要改的那些（调用方已经把 skip 的挑掉了）。
 * @return 改了多少、跨了几个角色、哪几处没写进去。
 */
export const applyValueEdits = (hits: ValueHit[]): ApplyReport => {
    const report: ApplyReport = {changed: 0, targets: 0, failed: 0, failures: []};
    const lib = blockly();
    if (!lib || !hits.length) {
        return report;
    }
    const group = String(lib.utils?.genUid?.() ?? lib.genUid?.() ?? `replace-${Date.now()}`);
    ledger = report;
    try {
        applyAcross<boolean>({
            undoType: 'gandi_value_replace',
            from: false,
            to: true,
            openWorkspaces: (_from, forward): Set<string> => writeOpen(hits, forward),
            vmBlocks: (_from, forward, handled): void => writeVm(hits, forward, handled),
            /*
             * 收尾什么都不做：这次改动没有动自制积木、变量这些「作品里有哪些东西」
             * 的名单，默认那个 notifySourcesChanged 会让每个积木栏白重算一遍。
             */
            done: (): void => undefined
        }, {blockly: lib, workspace: undoHost(), group});
    } finally {
        ledger = null;
    }
    return report;
};
