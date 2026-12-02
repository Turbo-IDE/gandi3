import {findGroupOf, type DockLayout} from '@/dock/model';
import {currentFileOf} from '@/files/currentFile';
import {chosenAsset} from '@/files/currentAsset';
import type {AssetKind} from '@/files/assets';
import {fileIdOfPanel} from '@/files/filePanelId';
import type {FollowView} from '@/files/followView';

/**
 * 树里「现在正看着的」是哪一行：全树只有一行，名字用强调色。
 *
 * 它和选中是两件事：选中是最后点的那一行（整行底色，见 treeSelection），这里是工作区此刻真正
 * 显示的东西。两者通常是同一行；不是同一行时（点了文件夹、Ctrl 多选、别处切了标签）各画各的，
 * 但谁都不会出现第二份 —— 编辑目标角色本身不再因为「是编辑目标」而带底色或强调色。
 *
 * 按前台的编辑器分：
 *   工作区（跟随窗口 `blocks`）在前：它在看文件就是那个文件，否则是编辑目标此刻的那一页
 *     （没起名的根页没有自己的行，由面板画在角色行 / 舞台标题上）；
 *   钉住的文件标签在前：那个文件；
 *   造型 / 声音编辑器在前（工作区那一组没露着工作区）：编辑目标当前的那张造型 / 那个声音。
 */
export type ShownRow =
    | {kind: 'page'; targetId: string; fileId: string}
    | {kind: 'file'; fileId: string}
    | {kind: 'asset'; targetId: string; assetKind: AssetKind; index: number}
    | null;

const isFront = (panel: string): boolean =>
    panel === 'blocks' || panel === 'costumes' || panel === 'sounds' || fileIdOfPanel(panel) !== null;

/** 摆在最前面的那个编辑器面板（`blocks` / `file#…` / `costumes` / `sounds`），都不在前面给 null。 */
const frontPanel = (layout: DockLayout): string | null => {
    // 工作区那一组说了算：它露着工作区或一个钉住的文件，别的组里开着造型编辑器也不算「正看着」
    const workspace = findGroupOf(layout.root, 'blocks');
    if (workspace && (workspace.active === 'blocks' || fileIdOfPanel(workspace.active) !== null)) {
        return workspace.active;
    }
    for (const kind of ['costumes', 'sounds']) {
        if (findGroupOf(layout.root, kind)?.active === kind) {
            return kind;
        }
    }
    // 自己一个浮窗的，算它在前面
    for (const one of layout.floating) {
        if (isFront(one.active)) {
            return one.active;
        }
    }
    return null;
};

export const shownRowOf = (layout: DockLayout, view: FollowView, editingTargetId: string | null): ShownRow => {
    const front = frontPanel(layout);
    if (!front) {
        return null;
    }
    const pinned = fileIdOfPanel(front);
    if (pinned !== null) {
        return {kind: 'file', fileId: pinned};
    }
    if (front === 'blocks' && view.kind === 'file') {
        return {kind: 'file', fileId: view.fileId};
    }
    if (!editingTargetId) {
        return null;
    }
    if (front === 'blocks') {
        return {kind: 'page', targetId: editingTargetId, fileId: currentFileOf(editingTargetId)};
    }
    const assetKind: AssetKind = front === 'costumes' ? 'costume' : 'sound';
    const index = chosenAsset(editingTargetId, assetKind);
    return index === null ? null : {kind: 'asset', targetId: editingTargetId, assetKind, index};
};

/** 面板画行时问的三句话，新旧两套界面共用。 */
export const shownView = (shown: ShownRow): {
    openPageId: (targetId: string) => string;
    openAssetIndex: (targetId: string, kind: AssetKind) => number | null;
    openCodeId: string | null;
} => ({
    openPageId: targetId => (shown?.kind === 'page' && shown.targetId === targetId ? shown.fileId : ''),
    openAssetIndex: (targetId, kind) =>
        (shown?.kind === 'asset' && shown.targetId === targetId && shown.assetKind === kind ? shown.index : null),
    openCodeId: shown?.kind === 'file' ? shown.fileId : null
});
