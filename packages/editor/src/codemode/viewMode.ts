/**
 * 每个工作区窗口现在是积木还是代码。
 *
 * 按面板 id 记（跟随窗口 `blocks`、钉住的 `blocks@角色` / `blocks#页@角色` 各记各的），所以同一页可以一边积木一边代码。
 * 只记在内存里：不进作品，也不进布局存档 —— 实验功能关着时不该留下任何痕迹，刷新后一律从积木开始。
 */
import {useSyncExternalStore} from 'react';
import {getSettings, onSettingsChanged} from '@/settings';
import {flushCodeDocs} from './editorState';

export type WorkspaceView = 'blocks' | 'code';

const modes = new Map<string, WorkspaceView>();
const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach(fn => fn());

/** 工作区面板的 id，和 dock 里的写法一致 */
export const workspacePanelId = (targetId: string | null, fileId: string | null, following: boolean): string =>
    (following || !targetId ? 'blocks' : fileId ? `blocks#${fileId}@${targetId}` : `blocks@${targetId}`);

/** 实验功能关着时一律是积木 */
export const viewModeOf = (panelId: string): WorkspaceView =>
    (getSettings().experimentalCodeMode ? modes.get(panelId) ?? 'blocks' : 'blocks');

export const setViewMode = (panelId: string, mode: WorkspaceView): void => {
    if ((modes.get(panelId) ?? 'blocks') === mode) {
        return;
    }
    if (mode === 'blocks') {
        flushCodeDocs();
        modes.delete(panelId);
    } else {
        modes.set(panelId, mode);
    }
    notify();
};

const subscribe = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

// 关掉实验功能：切到代码的窗口都回到积木，记下的模式也清掉（再打开时不该自己跳回代码）
let enabled = getSettings().experimentalCodeMode;
onSettingsChanged(settings => {
    if (settings.experimentalCodeMode === enabled) {
        return;
    }
    enabled = settings.experimentalCodeMode;
    if (!enabled) {
        flushCodeDocs();
        modes.clear();
    }
    notify();
});

export const useViewMode = (panelId: string): WorkspaceView =>
    useSyncExternalStore(subscribe, () => viewModeOf(panelId));

export const useCodeModeEnabled = (): boolean =>
    useSyncExternalStore(subscribe, () => getSettings().experimentalCodeMode);
