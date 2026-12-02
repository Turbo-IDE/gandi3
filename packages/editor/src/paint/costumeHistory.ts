import {engine, targetById} from '@/vm/engine';
import {t} from '@/i18n';
import {notifyTreeChanged, withCostumeKeys} from '@/vm/tree';
import {collectSteps, UndoStep} from '@/panels/sprites/treeUndo';
import {editorHistoryPositions, flushEditors} from '@/paint2/ui/editorSync';
import {holdCostumeStructure, recordCostumeStep} from './batchCostumes';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Costume = any;
interface State {
    costumes: Costume[];
    selected: string | null;
    worn: string | null;
}
const listeners = new Set<(targetId: string, costumeId: string | null) => void>();
export const onCostumeHistorySelection = (
    fn: (targetId: string, costumeId: string | null) => void
): (() => void) => {
    listeners.add(fn);
    return () => { listeners.delete(fn); };
};

const capture = (target: Costume, selected?: number): State => {
    const list = target.getCostumes();
    return {
        // 保留资源字节、原 id 和关联信息；克隆记录，之后改名/移动不会改变历史。
        costumes: list.map((c: Costume) => ({...c})),
        selected: list[selected ?? target.currentCostume]?.id ?? null,
        worn: list[target.currentCostume]?.id ?? null
    };
};
const shape = (state: State): string => JSON.stringify(state.costumes.map(c =>
    [c.id, c.name, c.folder ?? '', c.libraryId]));

/**
 * 只还原这一次改过的结构，不整表覆盖：未参与操作的造型内容、协作新增条目都保留。
 * 原造型对象按 id 恢复；皮肤被资源库清理过时 reviveItem 会从保留的 asset 重建。
 */
const restore = (target: Costume, from: State, to: State): void => {
    if (targetById(target.id) !== target) {
        throw new Error(t('角色已被删除，无法恢复造型'));
    }
    const previous = new Map<string, Costume>(from.costumes.map(c => [c.id, c]));
    const desired = new Map<string, Costume>(to.costumes.map(c => [c.id, c]));
    for (const c of from.costumes) {
        if (!desired.has(c.id)) {
            const at = target.getCostumeIndexById(c.id);
            if (at >= 0) target.deleteCostume(at);
        }
    }
    for (let i = 0; i < to.costumes.length; i++) {
        const snapshot = to.costumes[i];
        const was = previous.get(snapshot.id);
        const at = target.getCostumeIndexById(snapshot.id);
        if (at < 0) {
            // 只复活本次删除的条目；别人后来删掉的未改条目不能被撤销顺手复活。
            if (!was) {
                const restored = {...snapshot};
                const next = to.costumes.slice(i + 1).find(c => target.getCostumeIndexById(c.id) >= 0);
                const index = next ? target.getCostumeIndexById(next.id) : target.getCostumes().length;
                target.addCostume(restored, index);
                engine.vm.runtime.library?.reviveItem(target, restored, 'costume');
            }
        } else if (was) {
            const now = target.getCostumes()[at];
            if (was.name !== snapshot.name && now.name === was.name) {
                withCostumeKeys(target.id, () => target.renameCostume(at, snapshot.name));
            }
            if (was.folder !== snapshot.folder && (now.folder ?? '') === (was.folder ?? '')) {
                withCostumeKeys(target.id, () => { now.folder = snapshot.folder ?? ''; });
                engine.vm.runtime.emitTargetCostumeChanged(target.originalTargetId,
                    ['update', now.id, {folder: now.folder, origin: 'editor'}]);
            }
        }
    }
    // 增删已经按原位置插回，不再整表重排。排序只挪相对顺序变了的条目：最长递增
    // 子序列是这次没挪的锚，协作新增/排序的其他条目留在原处，不被顺手推到末尾。
    const common = to.costumes.filter(c => previous.has(c.id));
    const source = new Map(from.costumes.map((c, i) => [c.id, i]));
    const lengths = common.map(() => 1);
    const parents = common.map(() => -1);
    let best = -1;
    for (let i = 0; i < common.length; i++) {
        for (let j = 0; j < i; j++) {
            if ((source.get(common[j].id) ?? 0) < (source.get(common[i].id) ?? 0) && lengths[j] + 1 > lengths[i]) {
                lengths[i] = lengths[j] + 1;
                parents[i] = j;
            }
        }
        if (best < 0 || lengths[i] > lengths[best]) best = i;
    }
    const fixed = new Set<string>();
    for (let i = best; i >= 0; i = parents[i]) fixed.add(common[i].id);
    for (let i = to.costumes.length - 1; i >= 0; i--) {
        const c = to.costumes[i];
        if (!previous.has(c.id) || fixed.has(c.id)) continue;
        const at = target.getCostumeIndexById(c.id);
        if (at < 0) continue;
        const next = to.costumes.slice(i + 1).find(one => target.getCostumeIndexById(one.id) >= 0);
        const anchor = next ? target.getCostumeIndexById(next.id) : target.getCostumes().length;
        const destination = anchor > at ? anchor - 1 : anchor;
        if (at !== destination) engine.vm.reorderCostume(target.id, at, destination);
    }
    if (from.worn !== to.worn) {
        const worn = to.worn ? target.getCostumeIndexById(to.worn) : -1;
        target.setCostume(Math.max(0, worn));
    }
    engine.vm.runtime.emitProjectChanged();
    engine.vm.emitTargetsUpdate();
    notifyTreeChanged();
    if (from.selected !== to.selected) listeners.forEach(fn => fn(target.id, to.selected));
};

/**
 * 同步/异步入口共用：flush 先保存画板，再拍造型列表；新增/补间即使部分失败，
 * 已经落地的那部分也记成一步。新操作只清这个角色的重做历史。
 */
export const costumeChange = <T,>(
    targetId: string, label: string, run: (collect: (fn: () => void) => void) => T, selected?: number
): T => {
    flushEditors();
    const target = targetById(targetId);
    if (!target) return run(fn => fn());
    const release = holdCostumeStructure();
    const before = capture(target, selected);
    const positions = editorHistoryPositions();
    const treeSteps: UndoStep[] = [];
    const finish = (): void => {
        release();
        if (targetById(targetId) !== target) return;
        const after = capture(target);
        // 没有创建新条目的操作，画板仍跟原造型 id；舞台穿着与画板选择互不替代。
        if (before.selected && after.costumes.some(c => c.id === before.selected) &&
            !after.costumes.some(c => !before.costumes.some(b => b.id === c.id))) after.selected = before.selected;
        if (shape(before) === shape(after) && !treeSteps.length) return;
        recordCostumeStep(targetId, label, async undo => {
            if (targetById(targetId) !== target) throw new Error(t('角色已被删除，无法恢复造型'));
            const steps = undo ? [...treeSteps].reverse() : treeSteps;
            for (const step of steps) {
                // 文件夹可能还包含声音、积木页或代码文件；沿树入口完整恢复，不能只改造型 folder。
                // eslint-disable-next-line no-await-in-loop
                await (undo ? step.undo() : step.redo());
            }
            restore(target, undo ? after : before, undo ? before : after);
        }, positions);
    };
    try {
        const collect = (fn: () => void): void => { collectSteps(fn, treeSteps); };
        const result = collectSteps(() => run(collect), treeSteps);
        if (result instanceof Promise) return result.finally(finish) as T;
        finish();
        return result;
    } catch (err) {
        finish();
        throw err;
    }
};
