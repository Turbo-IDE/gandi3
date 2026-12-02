/**
 * 停靠着的舞台随编辑区页签自动缩小 / 收起。
 *
 * 默认布局里舞台是浮窗，规则在 floatContext.ts 的 STAGE_DEFAULTS：造型页缩成小预览，
 * 声音页收起。经典 / 竖屏布局里舞台是分栏里的一格，没有「贴着哪一组」，这里同一张表照用，
 * 只是把「小窗」换成「这一格变小」、「收起」换成「这一格只留标签条」：
 *
 * - 上下文是编辑区那一组（含 costumes 的组，没有就含 blocks 的组）当前页签的种类；
 * - 用户点了「展开舞台」，就按那个种类记一条 normal，之后那个页签下按他的来（存在本机）；
 * - 设置里的「停靠舞台随页签收起」可以整个关掉。
 */
import {useSyncExternalStore} from 'react';
import {DockLayout, DockNode, DockSplit, findNode, isGroup, DockGroup} from './model';
import {defaultMode, groupContextKind, kindOf} from './floatContext';
import type {FloatMode} from './model';

const KEY = 'gandi.dockedStage.overrides';

let overrides: Record<string, FloatMode> = (() => {
    try {
        const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}');
        return raw && typeof raw === 'object' ? raw : {};
    } catch {
        return {};
    }
})();
const listeners = new Set<() => void>();
let version = 0;

/** 用户在这个页签种类下手动展开 / 收起过舞台。 */
export const setDockedStageOverride = (kind: string, mode: FloatMode): void => {
    overrides = {...overrides, [kind]: mode};
    version++;
    try {
        localStorage.setItem(KEY, JSON.stringify(overrides));
    } catch { /* 存不下就只在这次会话里生效 */ }
    listeners.forEach(l => l());
};

export const useDockedStageVersion = (): number => useSyncExternalStore(
    cb => {
        listeners.add(cb);
        return () => listeners.delete(cb);
    },
    () => version
);

/** 编辑区那一组：不在 exclude 子树里，含 costumes（没有就含 blocks）。 */
const editorGroup = (layout: DockLayout, exclude: DockNode): DockGroup | null => {
    const contains = (root: DockNode, target: DockNode): boolean =>
        root === target || (!isGroup(root) && root.children.some(c => contains(c, target)));
    const find = (panel: string): DockGroup | null => {
        const hit = findNode(layout.root as DockNode, n => isGroup(n) && !contains(exclude, n) &&
            n.panels.some(p => kindOf(p) === panel));
        return hit && isGroup(hit) ? hit : null;
    };
    return find('costumes') ?? find('blocks');
};

/** 这棵子树里是否停靠着处于当前页签的舞台面板。 */
const hasActiveStage = (node: DockNode): boolean =>
    Boolean(findNode(node, n => isGroup(n) && kindOf(n.active) === 'stage'));

/** 哪些编辑区页签下，开启「同时收起角色侧栏」时把整条侧栏收成细条（#556）。 */
const shouldCollapseSide = (kind: string): boolean =>
    kind === 'costumes' || defaultMode('stage', kind) === 'hidden';

/**
 * 分栏里第 index 格此刻该是什么样。
 *
 * @returns normal 就是不动；mini 缩小；hidden 收成一条；side 为 true 表示横排分栏里整列侧栏收起。
 */
export const dockedStageMode = (
    layout: DockLayout, split: DockSplit, index: number, enabled: boolean, collapseSide = false
): {mode: FloatMode; kind: string | null; side: boolean; canCollapse: boolean} => {
    const child = split.children[index];
    if (!enabled || !child || layout.maximised) {
        return {mode: 'normal', kind: null, side: false, canCollapse: false};
    }

    // 经典布局等横排分栏：一侧是「舞台 + 角色」竖栏（或单独的舞台组），
    // 切到造型 / 声音等页签时把整列收成侧边细条，让编辑器占满横向空间（#556）。
    if (collapseSide && split.direction === 'row' && split.children.length >= 2 && hasActiveStage(child)) {
        const editor = editorGroup(layout, child);
        if (editor) {
            const kind = groupContextKind(editor);
            const override = overrides[kind];
            if (override === 'normal') {
                return {mode: 'normal', kind, side: true, canCollapse: shouldCollapseSide(kind)};
            }
            if (override === 'hidden' || shouldCollapseSide(kind)) {
                return {mode: 'hidden', kind, side: true, canCollapse: false};
            }
        }
    }

    if (!isGroup(child) || kindOf(child.active) !== 'stage') {
        return {mode: 'normal', kind: null, side: false, canCollapse: false};
    }
    const editor = editorGroup(layout, child);
    if (!editor) {
        return {mode: 'normal', kind: null, side: false, canCollapse: false};
    }
    const kind = groupContextKind(editor);
    const def = defaultMode('stage', kind);
    const mode = overrides[kind] ?? def;
    return {mode, kind, side: false, canCollapse: mode === 'normal' && def !== 'normal'};
};
