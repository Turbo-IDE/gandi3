import {useSyncExternalStore} from 'react';
import type {DockApi} from '@/dock/DockContext';
import {isGroup, panelsIn, type DockLayout, type DockNode, type PanelId} from '@/dock/model';
import {engine} from '@/vm/engine';
import {onWorkspaceChosen} from './currentFile';
import {fileIdOfPanel, filePanelId} from './filePanelId';
import {getFileById} from './gandiFiles';
import {noteOpened} from './recentFiles';
import {getSettings} from '@/settings';
import {mediaKindOf} from './mediaTypes';

/**
 * 文件窗口的状态：跟随窗口此刻看什么，和打开文件的两个入口。
 *
 * 跟随窗口就是面板 `blocks`（不带 `@角色`）：它平时跟着选中的角色画积木，现在多了一种
 * 看法 —— 看一个文件。单击普通文件是**预览**：跟随窗口原地换成这个文件，下一次单击换成别的；
 * 音频文件单击复用声音选项卡的播放器，工作区不切换；
 * 点角色或积木页（`currentFile.setCurrentFile`）就变回积木。双击是**钉住**：在工作区那一组里
 * 新开一个 `file#<文件 id>` 标签，想开几个开几个。
 *
 * 积木视图在文件视图下面一直挂着（panels/WorkspaceHost），所以变回去不重建 Blockly。
 */

export type FollowView = {kind: 'blocks'} | {kind: 'file'; fileId: string};

const BLOCKS: FollowView = {kind: 'blocks'};
let view: FollowView = BLOCKS;
const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach(fn => fn());

export const getFollowView = (): FollowView => view;

export const onFollowViewChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const useFollowView = (): FollowView => useSyncExternalStore(onFollowViewChanged, getFollowView);

export const setFollowView = (next: FollowView): void => {
    if (next.kind === view.kind && (next.kind === 'blocks' || (view.kind === 'file' && view.fileId === next.fileId))) {
        return;
    }
    view = next.kind === 'blocks' ? BLOCKS : {kind: 'file', fileId: next.fileId};
    notify();
};

/*
 * 点角色 / 积木页（currentFile.setCurrentFile）会让跟随窗口变回积木；协作跟随落位置时
 * 自己会同时设置两样，不该被这条反过来冲掉，所以留一个口子暂时压住它。
 */
let quiet = 0;

/** 跑 `fn` 期间，选角色 / 积木页不把跟随窗口切回积木。 */
export const keepFollowView = <T>(fn: () => T): T => {
    quiet += 1;
    try {
        return fn();
    } finally {
        quiet -= 1;
    }
};

/** currentFile 在每次选角色 / 积木页时调（哪怕选的就是当前这页）。 */
export const noteWorkspaceChosen = (): void => {
    if (!quiet) {
        setFollowView(BLOCKS);
    }
};
onWorkspaceChosen(noteWorkspaceChosen);

/* ---- 停靠区 ------------------------------------------------------------- */

let dock: DockApi | null = null;

/** FileWindows 挂载时把停靠区递进来；打开 / 激活 / 浮出都要它。 */
export const bindFileDock = (api: DockApi | null): void => {
    dock = api;
};

export const fileDock = (): DockApi | null => dock;

/** 一个面板此刻是不是摆在屏幕上（组里排第一的页签，或浮窗里当前的页）。 */
export const isShown = (layout: DockLayout, panel: PanelId): boolean => {
    let hit = false;
    const walk = (node: DockNode): void => {
        if (isGroup(node)) {
            hit = hit || node.active === panel;
        } else {
            node.children.forEach(walk);
        }
    };
    walk(layout.root);
    return hit || layout.floating.some(w => w.active === panel);
};

/** 工作区那一组里的某个面板：跟随窗口 `blocks` 在就用它，否则任意一个钉住的工作区。 */
const workspaceAnchor = (layout: DockLayout): PanelId => {
    const ids = panelsIn(layout);
    if (ids.includes('blocks')) {
        return 'blocks';
    }
    return ids.find(id => id.startsWith('blocks@') || id.startsWith('blocks#')) ?? 'blocks';
};

/** 停靠区里包着 `panel` 的那一组的页签，不在组里（浮窗 / 没摆）给 null。 */
export const dockedTabsOf = (
    layout: DockLayout, panel: PanelId
): {groupId: string; panels: PanelId[]; active: PanelId} | null => {
    let found: {groupId: string; panels: PanelId[]; active: PanelId} | null = null;
    const walk = (node: DockNode): void => {
        if (isGroup(node)) {
            if (node.panels.includes(panel)) {
                found = {groupId: node.id, panels: node.panels, active: node.active};
            }
        } else {
            node.children.forEach(walk);
        }
    };
    walk(layout.root);
    return found;
};

/**
 * 单击一个文件：跟随窗口原地变成它。
 *
 * 文件挂在某个角色名下时，角色栏、积木栏、造型也该跟着对齐（和点角色同一个理由：
 * 它们都看「选中的角色」），所以顺带选中那个角色。工作区不在布局里就添到工作区那一组，
 * 被别的标签盖着就顶到前面 —— 不再像以前那样在整个布局右边挤出一栏。
 */
export const openFileByClick = (fileId: string): void => {
    const file = getFileById(fileId);
    if (file && mediaKindOf(file.dataFormat) === 'audio') {
        // Audio single-click is a read-only player in the existing sound tab.
        // Explicit pinned/floating file actions and other formats keep their original behavior.
        noteOpened(file.owner, file.id);
        void import('./mediaOpen').then(({openMediaInEditor}) =>
            openMediaInEditor(fileId, 'audio', {
                audioMode: 'preview', onUnsupported: () => openFileInFollower(fileId)
            }));
        return;
    }
    // 设置里可以让单击直接开成标签：积木工作区留着，代码在旁边的标签里。
    if (getSettings().fileClickOpens === 'tab') {
        openPinnedFile(fileId);
    } else {
        openFileInFollower(fileId);
    }
};

export const openFileInFollower = (fileId: string): void => {
    const file = getFileById(fileId);
    if (!file) {
        return;
    }
    noteOpened(file.owner, file.id);
    const vm = engine.vm;
    if (file.owner && vm.editingTarget?.id !== file.owner && vm.runtime.getTargetById(file.owner)) {
        engine.setEditingTarget(file.owner);
    }
    setFollowView({kind: 'file', fileId});
    if (dock) {
        const anchor = workspaceAnchor(dock.layout);
        dock.openBeside('blocks', anchor);
    }
};

/**
 * 双击一个文件：在工作区那一组里钉住一个标签。已经开着就激活它，不重复开。
 *
 * 新标签放在这一组里最后一个文件标签的右边（没有就紧挨着工作区），连开几个文件时
 * 标签按开的先后排，而不是每次都插到最前面。
 */
export const openPinnedFile = (fileId: string): void => {
    const file = getFileById(fileId);
    if (!file || !dock) {
        return;
    }
    noteOpened(file.owner, file.id);
    const panel = filePanelId(fileId);
    const layout = dock.layout;
    if (panelsIn(layout).includes(panel)) {
        dock.activate(panel);
    } else {
        const anchor = workspaceAnchor(layout);
        const tabs = dockedTabsOf(layout, anchor)?.panels ?? [];
        const lastFile = [...tabs].reverse().find(id => fileIdOfPanel(id) !== null);
        dock.openBeside(panel, lastFile ?? anchor, {adjacent: true});
    }
    // 预览里正看着它：钉住之后预览让出来，别在两个标签里各开一份。
    const now = view;
    if (now.kind === 'file' && now.fileId === fileId) {
        setFollowView(BLOCKS);
    }
};

/** 把一个钉住的文件窗口浮出去；预览里的文件也一样（先钉住，预览回到积木）。 */
export const openFileFloating = (fileId: string): void => {
    const file = getFileById(fileId);
    if (!file || !dock) {
        return;
    }
    noteOpened(file.owner, file.id);
    const root = document.querySelector('.dock-root')?.getBoundingClientRect();
    const width = Math.round(Math.min(640, Math.max(360, (root?.width ?? 900) * 0.45)));
    const height = Math.round(Math.min(560, Math.max(300, (root?.height ?? 700) * 0.6)));
    dock.float(filePanelId(fileId), {
        x: Math.round(((root?.width ?? 900) - width) / 2),
        y: Math.round(((root?.height ?? 700) - height) / 3),
        width,
        height
    });
    const now = view;
    if (now.kind === 'file' && now.fileId === fileId) {
        setFollowView(BLOCKS);
    }
};

/* ---- 「我在看哪个文件」，报给协作 -------------------------------------- */

/*
 * 协作里 `where.file` 要说的是**这个窗口**的文件：焦点在哪个文件视图里就是哪个；
 * 没有焦点记录（或记着的视图已经不在屏幕上了）就取屏幕上看得见的：先跟随窗口，再钉住的标签。
 */
let focused: {fileId: string; via: 'follow' | 'pinned'} | null = null;
let whereFile: string | null = null;
const whereListeners = new Set<() => void>();

export const noteFileFocus = (fileId: string, via: 'follow' | 'pinned'): void => {
    focused = {fileId, via};
    recomputeWhereFile();
};

export const getWhereFile = (): string | null => whereFile;

export const onWhereFileChanged = (fn: () => void): (() => void) => {
    whereListeners.add(fn);
    return () => {
        whereListeners.delete(fn);
    };
};

/** 跟随窗口里看着的文件，没有给 null；`where.follower` 用它让跟随的人把自己的跟随窗口也换过去。 */
export const followerFileId = (): string | null => (view.kind === 'file' ? view.fileId : null);

export const recomputeWhereFile = (): void => {
    let next: string | null = null;
    if (dock) {
        const layout = dock.layout;
        const followShown = view.kind === 'file' && isShown(layout, 'blocks');
        const pinnedShown = panelsIn(layout)
            .map(id => ({id, fileId: fileIdOfPanel(id)}))
            .filter((x): x is {id: string; fileId: string} => x.fileId !== null && isShown(layout, x.id));
        if (focused) {
            const f = focused;
            const stillThere = f.via === 'follow'
                ? followShown && view.kind === 'file' && view.fileId === f.fileId
                : pinnedShown.some(x => x.fileId === f.fileId);
            if (stillThere) {
                next = f.fileId;
            }
        }
        if (!next) {
            next = followShown && view.kind === 'file' ? view.fileId : (pinnedShown[0]?.fileId ?? null);
        }
    }
    if (next !== whereFile) {
        whereFile = next;
        whereListeners.forEach(fn => fn());
    }
};
