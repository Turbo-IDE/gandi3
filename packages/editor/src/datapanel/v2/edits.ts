/**
 * 数据面板里动变量本身的操作：改名、删除、一次给好几项设值，以及它们的撤销。
 *
 * 走 VM 层，照 CLI 改变量的那条路（agent/vmProject.ts 写变量表那一段）：改名后把所有
 * 引用它的积木的字段跟上、刷新监视器；删除后从场景的舞台表里同步拿掉、通知协作；最后让编辑中
 * 的工作区重载一次。工作区重载会清掉积木区的撤销栈，所以这里自己留一份撤销（toast 上的「撤销」），
 * 并像改作用域一样在积木区的撤销栈里垫一道闸，免得 Ctrl+Z 撤到变量表改动之前的积木操作上。
 *
 * 只删没有积木在用的：还被积木读写（或显示 / 隐藏）的变量照编辑器的规矩不删，列出来让用户先
 * 处理积木。删变量时连带删积木是积木区「删除变量」的行为，从数据面板做太容易误伤。
 */
import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import {alignVariables} from '@/agent/vmProject';
import {notifySourcesChanged} from '@/blocks/dynamicCategories';
import {pushUndoBarrier} from '@/blocks/undoBarrier';
import type {Entry} from '../model';
import {refreshStructure} from '../model';
import {ownerOf, variableOf, writeValue} from '../source';
import {scanRefs} from '../refs';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const vm = (): Any => engine.vm as Any;
const allTargets = (): Any[] => vm()?.runtime?.scenes?.allOriginalTargets?.() ??
    (vm()?.runtime?.targets ?? []).filter((target: Any) => target.isOriginal);

export const canRename = (e: Entry): boolean => e.kind !== 'sensor' && !!variableOf(e);

/** 积木区和积木栏跟上变量表：编辑中的那个角色（或任何舞台变量）要重载工作区。 */
const settle = (owners: Any[], what: string): void => {
    const v = vm();
    for (const owner of owners) {
        owner?.blocks?.resetCache?.();
    }
    if (owners.some(o => o?.isStage || o === v?.editingTarget)) {
        v?.emitWorkspaceUpdate?.();
    }
    v?.runtime?.emitProjectChanged?.();
    notifySourcesChanged();
    pushUndoBarrier(what);
    refreshStructure();
};

/* ---- 改名 -------------------------------------------------------------------- */

/** 新名字能不能用；能用返回 null，否则返回一句原因。 */
export const nameProblem = (e: Entry, raw: string): string | null => {
    const variable = variableOf(e);
    const owner = ownerOf(e);
    if (!variable || !owner) {
        return t('这一项已不存在');
    }
    const name = normalizeName(variable, raw);
    if (!name.trim()) {
        return t('名字不能为空');
    }
    if (name === variable.name) {
        return null;
    }
    const type = variable.type;
    const clash = (target: Any): boolean => Object.values(target?.variables ?? {}).some((v: Any) =>
        v && v !== variable && v.id !== variable.id && v.type === type && v.name === name && !v.isSceneGhost);
    // 舞台上的（全局、本场景）不能和任何角色的私有变量同名；私有的不能和舞台的、自己的同名
    const stage = vm()?.runtime?.getStageForTarget?.(owner) ?? vm()?.runtime?.getTargetForStage?.();
    const taken = owner.isStage ? allTargets().some(clash) : clash(owner) || clash(stage);
    return taken ? t('已经有叫「{name}」的{noun}了', {name, noun: type === 'list' ? t('列表') : t('变量')}) : null;
};

/** 云变量的名字照 Scratch 的规矩以「☁ 」开头，用户没写就补上。 */
const normalizeName = (variable: Any, raw: string): string => {
    const name = raw.trim();
    if (variable.isCloud && name && !name.startsWith('☁')) {
        return `☁ ${name}`;
    }
    return name;
};

const applyRename = (owner: Any, id: string, name: string): void => {
    const v = vm();
    owner.renameVariable(id, name);
    const owners = owner.isStage ? allTargets() : [owner];
    for (const o of owners) {
        o.blocks?.updateBlocksAfterVarRename?.(id, name);
    }
    v?.runtime?.emitMonitorsChanged?.(['update', id, {name}]);
    const variable = owner.variables?.[id];
    v?.runtime?.emitTargetVariablesChanged?.(owner.originalTargetId ?? owner.id,
        [id, variable?.type ?? '', 'update', {name}]);
};

/** 改名。返回撤销函数；没改（同名、出错）返回 null，原因由调用方用 nameProblem 先查。 */
export const renameEntry = (e: Entry, raw: string): (() => void) | null => {
    const variable = variableOf(e);
    const owner = ownerOf(e);
    if (!variable || !owner || nameProblem(e, raw)) {
        return null;
    }
    const before = variable.name;
    const name = normalizeName(variable, raw);
    if (name === before) {
        return null;
    }
    applyRename(owner, variable.id, name);
    settle([owner], t('重命名变量'));
    return () => {
        if (owner.variables?.[variable.id]) {
            applyRename(owner, variable.id, before);
            settle([owner], t('重命名变量'));
        }
    };
};

/** 批量改名：名字里的一段换成另一段。返回改成了几个、撞名跳过了几个，和撤销。 */
export const renameMany = (entries: Entry[], find: string, replace: string): {done: number; skipped: string[]; undo: () => void} => {
    const undo: {owner: Any; id: string; before: string}[] = [];
    const skipped: string[] = [];
    const owners = new Set<Any>();
    for (const e of entries) {
        const variable = variableOf(e);
        const owner = ownerOf(e);
        if (!variable || !owner || !find || !variable.name.includes(find)) {
            continue;
        }
        const next = variable.name.split(find).join(replace);
        if (nameProblem(e, next)) {
            skipped.push(variable.name);
            continue;
        }
        undo.push({owner, id: variable.id, before: variable.name});
        applyRename(owner, variable.id, normalizeName(variable, next));
        owners.add(owner);
    }
    if (owners.size) {
        settle([...owners], t('重命名变量'));
    }
    return {
        done: undo.length,
        skipped,
        undo: () => {
            for (const u of undo.reverse()) {
                if (u.owner.variables?.[u.id]) {
                    applyRename(u.owner, u.id, u.before);
                }
            }
            settle([...owners], t('重命名变量'));
        }
    };
};

/* ---- 分类 -------------------------------------------------------------------- */

/**
 * 移到分类：名字改成 `分类//短名`（和积木栏折叠分组同一套规则，见 blocks/variables.ts 的
 * categoryOfName），分类为空就是移出分类。本质是批量改名，撞名的跳过。
 */
export const setCategory = (entries: Entry[], category: string): {done: number; skipped: string[]; undo: () => void} => {
    const cat = category.trim().replace(/\/+$/, '');
    const undo: {owner: Any; id: string; before: string}[] = [];
    const skipped: string[] = [];
    const owners = new Set<Any>();
    for (const e of entries) {
        const variable = variableOf(e);
        const owner = ownerOf(e);
        if (!variable || !owner || e.kind === 'sensor') {
            continue;
        }
        const next = cat ? `${cat}//${e.short}` : e.short;
        if (next === variable.name) {
            continue;
        }
        if (nameProblem(e, next)) {
            skipped.push(variable.name);
            continue;
        }
        undo.push({owner, id: variable.id, before: variable.name});
        applyRename(owner, variable.id, normalizeName(variable, next));
        owners.add(owner);
    }
    if (owners.size) {
        settle([...owners], t('修改变量分类'));
    }
    return {
        done: undo.length,
        skipped,
        undo: () => {
            for (const u of undo.reverse()) {
                if (u.owner.variables?.[u.id]) {
                    applyRename(u.owner, u.id, u.before);
                }
            }
            settle([...owners], t('修改变量分类'));
        }
    };
};

/* ---- 删除 -------------------------------------------------------------------- */

interface Removed {
    owner: Any;
    id: string;
    name: string;
    type: string;
    isCloud: boolean;
    value: unknown;
}

/** 为什么不能删；能删返回 null。 */
export const deleteProblem = (e: Entry): string | null => {
    if (e.kind === 'sensor') {
        return t('传感值不能删除');
    }
    if (!variableOf(e)) {
        return t('这一项已不存在');
    }
    const r = scanRefs(e.varId, e.kind === 'list');
    const n = r.reads.length + r.writes.length + r.others.length;
    if (n > 0) {
        return t('还有 {n} 块积木在用', {n});
    }
    if (vm()?.runtime?.scenes?.isVariableUsedByUnloaded?.(e.varId)) {
        return t('未加载的场景里还有积木在用');
    }
    return null;
};

const removeOne = (owner: Any, id: string): void => {
    const v = vm();
    const gone = owner.variables[id];
    owner.deleteVariable(id, true);
    if (owner.variables[id]) {
        // VM 按名字查「还在用」，同名的另一个变量在用时会一声不吭地不删；上面已经按 id 查过没人用
        delete owner.variables[id];
        v?.runtime?.invalidateCompiledInstances?.();
        v?.runtime?.monitorBlocks?.deleteBlock?.(id);
        v?.runtime?.requestRemoveMonitor?.(id, true);
    }
    alignVariables(v, owner, id, 'delete');
    v?.runtime?.emitTargetVariablesChanged?.(owner.originalTargetId ?? owner.id, [id, gone.type, 'delete', {name: gone.name}]);
};

/**
 * 删一批。没人用的删掉，还有积木在用的原样留着、连同原因一起返回。
 */
export const deleteEntries = (entries: Entry[]): {deleted: number; blocked: {entry: Entry; why: string}[]; undo: () => void} => {
    const removed: Removed[] = [];
    const blocked: {entry: Entry; why: string}[] = [];
    const owners = new Set<Any>();
    for (const e of entries) {
        const why = deleteProblem(e);
        if (why) {
            if (e.kind !== 'sensor') {
                blocked.push({entry: e, why});
            }
            continue;
        }
        const owner = ownerOf(e);
        const variable = variableOf(e);
        removed.push({
            owner, id: variable.id, name: variable.name, type: variable.type ?? '',
            isCloud: !!variable.isCloud, value: Array.isArray(variable.value) ? variable.value.slice() : variable.value
        });
        removeOne(owner, variable.id);
        owners.add(owner);
    }
    if (owners.size) {
        settle([...owners], t('删除变量'));
    }
    return {
        deleted: removed.length,
        blocked,
        undo: () => {
            const v = vm();
            for (const r of removed) {
                if (r.owner.variables?.[r.id]) {
                    continue;
                }
                r.owner.createVariable(r.id, r.name, r.type, r.isCloud, true);
                const back = r.owner.variables[r.id];
                if (back) {
                    back.value = r.value;
                }
                alignVariables(v, r.owner, r.id, 'add');
                v?.runtime?.emitTargetVariablesChanged?.(r.owner.originalTargetId ?? r.owner.id,
                    [r.id, r.type, 'add', {name: r.name, value: r.value, isCloud: r.isCloud}]);
            }
            settle([...owners], t('删除变量'));
        }
    };
};

/* ---- 一次设好几个值 ------------------------------------------------------------ */

/** 给一批变量设同一个值（列表、传感值跳过）。返回改了几个和撤销。 */
export const setMany = (entries: Entry[], value: unknown): {done: number; undo: () => void} => {
    const before: {entry: Entry; value: unknown}[] = [];
    for (const e of entries) {
        if (e.kind !== 'var' || !variableOf(e)) {
            continue;
        }
        before.push({entry: e, value: variableOf(e).value});
        writeValue(e, value);
    }
    return {
        done: before.length,
        undo: () => {
            for (const b of before) {
                if (variableOf(b.entry)) {
                    writeValue(b.entry, b.value);
                }
            }
        }
    };
};
