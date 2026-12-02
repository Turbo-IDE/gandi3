/**
 * 角色栏自己的撤销栈：改名、移动、复制、删除文件。
 *
 * 只在焦点在树里时由 Ctrl+Z / Ctrl+Y 触发（见 treeKeys.ts）：工作区、造型编辑器、代码编辑器
 * 各有各的撤销，不能让一个 Ctrl+Z 同时撤好几处。栈只记录「怎么反过来做」，不碰 VM 的撤销。
 *
 * 协作里撤销 = 本地再发一次反向操作，对别人等同于一次新编辑；所以步骤可以带 `canUndo` 说明
 * 此刻做不做得了（比如没有 `edit.code` 权限），做不了的撤销项置灰、不执行。
 */

export interface UndoStep {
    /** 给人看的一句话，如「改名 a.json」。 */
    label: string;
    /** 可以是异步的（跨角色搬造型要等 VM 装好副本）；合成的一步会一个一个等。 */
    undo: () => void | Promise<void>;
    redo: () => void | Promise<void>;
    /** 此刻能不能做（缺省能）；协作里权限被收回了就返回 false。 */
    canRun?: () => boolean;
}

export const CAPACITY = 50;

let undoStack: UndoStep[] = [];
let redoStack: UndoStep[] = [];
const listeners = new Set<() => void>();

const announce = (): void => {
    for (const fn of listeners) {
        fn();
    }
};

export const onUndoChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** 正在攒的批量：`batch` 里 push 的步骤不单独入栈，收尾时合成一步。 */
let collecting: UndoStep[] | null = null;

/**
 * 造型条借用树的改动入口，但步骤归造型撤销栈：同步调用范围内收集，立即恢复原收集器，
 * 不跨 await 占住全局栈，也不会在角色树里留下同一操作的第二份撤销。
 */
export const collectSteps = <T,>(run: () => T, steps: UndoStep[]): T => {
    const previous = collecting;
    collecting = steps;
    try {
        return run();
    } finally {
        collecting = previous;
    }
};

/** 记一步。新的一步会清掉「重做」栈，超过容量丢最老的。 */
export const push = (step: UndoStep): void => {
    if (collecting) {
        collecting.push(step);
        return;
    }
    undoStack.push(step);
    if (undoStack.length > CAPACITY) {
        undoStack = undoStack.slice(undoStack.length - CAPACITY);
    }
    redoStack = [];
    announce();
};

/**
 * 把 `run` 里记的所有步骤合成一步撤销（整理进默认文件夹、一次删好几个文件夹之类的批量操作）。
 * 撤销按相反顺序、重做按原顺序；只记了一步就原样入栈，没记就什么都不入。
 */
export const batch = <T>(label: string, run: () => T): T => {
    if (collecting) {
        return run();
    }
    const steps: UndoStep[] = [];
    collecting = steps;
    try {
        return run();
    } finally {
        collecting = null;
        if (steps.length === 1) {
            push(steps[0]);
        } else if (steps.length > 1) {
            push(merged(label, steps));
        }
    }
};

/** 几步合成一步：撤销按相反顺序、重做按原顺序；里面有异步的就一个一个等完再做下一个。 */
const merged = (label: string, steps: UndoStep[]): UndoStep => {
    const run = (list: UndoStep[], pick: (step: UndoStep) => void | Promise<void>): void | Promise<void> => {
        let chain: Promise<void> | null = null;
        for (const step of list) {
            if (chain) {
                chain = chain.then(() => pick(step));
            } else {
                const done = pick(step);
                if (done instanceof Promise) {
                    chain = done;
                }
            }
        }
        return chain ?? undefined;
    };
    return {
        label,
        canRun: () => steps.every(step => !step.canRun || step.canRun()),
        undo: () => run([...steps].reverse(), step => step.undo()),
        redo: () => run(steps, step => step.redo())
    };
};

/**
 * 开一个跨异步的批量：从现在到调用返回的函数为止，中间记的步骤合成一步（拖放一次搬好几样、
 * 其中有要等 VM 的）。已经在攒批量时返回的函数什么都不做，步骤归外面那一层。
 */
export const openBatch = (): ((label: string, keep?: boolean) => void) => {
    if (collecting) {
        return () => undefined;
    }
    const steps: UndoStep[] = [];
    collecting = steps;
    return (label, keep = true) => {
        if (collecting === steps) {
            collecting = null;
        }
        if (!keep) {
            return;
        }
        if (steps.length === 1) {
            push(steps[0]);
        } else if (steps.length > 1) {
            push(merged(label, steps));
        }
    };
};

export const peekUndo = (): UndoStep | null => undoStack[undoStack.length - 1] ?? null;
export const peekRedo = (): UndoStep | null => redoStack[redoStack.length - 1] ?? null;

/**
 * 撤销一步。失败（文件已经被别人改没了、位置上有同名文件……）时这一步作废并把原因抛给调用方，
 * 免得它一直堵在栈顶。
 * @returns 撤销了的那一步；没有可撤销的是 null。
 */
export const undo = (): UndoStep | null => {
    const step = peekUndo();
    if (!step) {
        return null;
    }
    if (step.canRun && !step.canRun()) {
        return null;
    }
    undoStack.pop();
    try {
        step.undo();
        redoStack.push(step);
    } finally {
        announce();
    }
    return step;
};

/**
 * 撤销栈里某一步（toast 上的「撤销」按钮用：用户可能在 5 秒里又做了别的事，那一步已经不在栈顶）。
 * 这一步已经不在栈里（被别处撤销过、被挤出容量）就什么都不做。
 */
export const undoStep = (step: UndoStep): boolean => {
    const at = undoStack.indexOf(step);
    if (at === -1) {
        return false;
    }
    if (step.canRun && !step.canRun()) {
        return false;
    }
    undoStack.splice(at, 1);
    try {
        step.undo();
        redoStack.push(step);
    } finally {
        announce();
    }
    return true;
};

export const redo = (): UndoStep | null => {
    const step = peekRedo();
    if (!step) {
        return null;
    }
    if (step.canRun && !step.canRun()) {
        return null;
    }
    redoStack.pop();
    try {
        step.redo();
        undoStack.push(step);
    } finally {
        announce();
    }
    return step;
};

/** 测试 / 换作品时清空。 */
export const clearUndo = (): void => {
    undoStack = [];
    redoStack = [];
    announce();
};
