/**
 * 粒子编辑器自己的撤销：每个资源一条，只在这个编辑器里有效（和造型编辑器一样，不进全局撤销）。
 *
 * 连着改同一个字段（拖一个数字、连按方向键）合成一步：同一个 key、间隔不到 600ms 就不另记。
 */

const LIMIT = 100;
const MERGE_MS = 600;

interface Stack {
    undo: unknown[];
    redo: unknown[];
    lastKey: string | null;
    lastAt: number;
}

const stacks = new Map<string, Stack>();

const stackOf = (id: string): Stack => {
    let s = stacks.get(id);
    if (!s) {
        s = {undo: [], redo: [], lastKey: null, lastAt: 0};
        stacks.set(id, s);
    }
    return s;
};

/** 改之前调：before 是改之前的样子。key 为 null 的改动（结构变化）总是单独一步。 */
export const record = (id: string, before: unknown, key: string | null): void => {
    const s = stackOf(id);
    const now = performance.now();
    const merge = key !== null && key === s.lastKey && now - s.lastAt < MERGE_MS;
    s.lastKey = key;
    s.lastAt = now;
    s.redo = [];
    if (merge) {
        return;
    }
    s.undo.push(before);
    if (s.undo.length > LIMIT) {
        s.undo.shift();
    }
};

export const undo = <T, >(id: string, current: T): T | null => {
    const s = stackOf(id);
    const prev = s.undo.pop() as T | undefined;
    if (!prev) {
        return null;
    }
    s.redo.push(current);
    s.lastKey = null;
    return prev;
};

export const redo = <T, >(id: string, current: T): T | null => {
    const s = stackOf(id);
    const next = s.redo.pop() as T | undefined;
    if (!next) {
        return null;
    }
    s.undo.push(current);
    s.lastKey = null;
    return next;
};

export const canUndo = (id: string): boolean => (stacks.get(id)?.undo.length ?? 0) > 0;
export const canRedo = (id: string): boolean => (stacks.get(id)?.redo.length ?? 0) > 0;
export const forget = (id: string): void => {
    stacks.delete(id);
};
