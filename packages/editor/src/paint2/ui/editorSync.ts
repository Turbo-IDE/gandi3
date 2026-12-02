import {SceneNode} from '../model/doc';
import {Vec} from '../model/geom';

/**
 * 画板和造型条之间要对上的两件事。
 *
 * **先把手上的存掉。** 画板停手 400ms 才写回造型（见 CostumeEditor 的 save）。造型条
 * 要一口气改好几张的时候，当前开着的那张可能还有没落地的几笔；这时从外面改它，画板
 * 会当成「别处改了、我这份也脏了」，把这张分叉成独立副本。所以批量改之前先喊一声，
 * 让每块画板把等着的那次保存立刻做掉。
 *
 * **最近复制的图形。** 画板的剪贴板是各自一份（见 useEditor 的 copy）。造型条的
 * 「粘贴到每一张」要拿到它，外加复制那一刻的旋转中心 —— 贴进别的造型时按旋转中心
 * 对齐，东西才落在每一帧的同一个位置上。
 */

const flushers = new Set<() => void>();
const pendingEdits = new Set<() => boolean>();
/** 异步写回或分享确认尚未完成的编辑，也需要离开保护。 */
export const onPendingEdits = (check: () => boolean): (() => void) => {
    pendingEdits.add(check);
    return () => { pendingEdits.delete(check); };
};
export const hasPendingEdits = (): boolean => [...pendingEdits].some(check => check());
const positions = new Set<() => {sheet: string; depth: number}>();
export const onHistoryPosition = (fn: () => {sheet: string; depth: number}): (() => void) => {
    positions.add(fn);
    return () => { positions.delete(fn); };
};
export const editorHistoryPositions = (): Map<string, number> =>
    new Map([...positions].map(fn => { const p = fn(); return [p.sheet, p.depth]; }));

/** 画板登记「现在就存」；卸载时撤掉。 */
export const onFlushRequest = (fn: () => void): (() => void) => {
    flushers.add(fn);
    return () => {
        flushers.delete(fn);
    };
};

/** 让所有画板把没落地的改动立刻写回造型。 */
export const flushEditors = (): void => {
    for (const fn of flushers) {
        try {
            fn();
        } catch {
            // 一块画板存不了不该拦住别的，它自己会报。
        }
    }
};

export interface CopiedShapes {
    nodes: SceneNode[];
    /** 复制那一刻那张造型的旋转中心，文档坐标。 */
    centre: Vec;
}

let copied: CopiedShapes | null = null;
const clipListeners = new Set<() => void>();

export const setCopiedShapes = (nodes: SceneNode[], centre: Vec): void => {
    copied = nodes.length ? {nodes, centre} : null;
    for (const fn of clipListeners) {
        fn();
    }
};

export const copiedShapes = (): CopiedShapes | null => copied;

export const onCopiedShapes = (fn: () => void): (() => void) => {
    clipListeners.add(fn);
    return () => {
        clipListeners.delete(fn);
    };
};
