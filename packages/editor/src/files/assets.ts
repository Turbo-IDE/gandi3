import {engine, targetById} from '@/vm/engine';
import {displayName} from '@/vm/displayName';
import {rememberAsset} from '@/trash/bin';
import {
    isInside, listFolders, moveItem, notifyTreeChanged, onTreeChanged, removeFolder, withCostumeKeys
} from '@/vm/tree';
import {collectSteps} from '@/panels/sprites/treeUndo';
import {toast} from '@/ui/toast';

/**
 * Costumes and sounds.
 *
 * The folder a costume or a sound is in is its own `folder` field and its name is just a name (see
 * vm/tree.ts, which is the one place that changes folders: moving, renaming and deleting them all
 * go through it).  What is here is what is left that is about the assets themselves: listing,
 * adding, deleting, putting in order, and copying between sprites.
 */

export type AssetKind = 'costume' | 'sound';

export interface AssetItem {
    kind: AssetKind;
    id: string;
    index: number;
    /** 显示名（运行名去掉导入的老前缀 `A//`，见 vm/displayName）；文件夹是 `folder`。 */
    name: string;
    /** 运行名：脚本引用的就是它，撤销改名要还原成它。 */
    rawName: string;
    /** The folder it is in, or '' at the top of its sprite. */
    folder: string;
    /** 造型的素材；缩略图交给 vm/assetThumbs 的 AssetThumb 去缩，别再 encodeDataURI 整张塞进 `<img>`。 */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    asset?: any | null;
    /** Sounds: how long it is, in seconds. */
    seconds?: number;
}

/** Told when anything in the tree changes -- folders as well as the assets themselves. */
export const onAssetFoldersChanged = onTreeChanged;

// 休眠场景里的角色不在 runtime.targets 里，可它的造型和声音都在 target 上
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const target = (targetId: string): any => targetById(targetId);

/** A sprite's costumes or sounds, with their folders. */
export const listAssets = (targetId: string, kind: AssetKind): AssetItem[] => {
    const t = target(targetId);
    if (!t) {
        return [];
    }
    if (kind === 'costume') {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        return t.getCostumes().map((costume: any, index: number) => ({
            kind,
            id: costume.id,
            index,
            name: displayName(costume.name),
            rawName: costume.name,
            folder: costume.folder ?? '',
            asset: costume.asset ?? null
        }));
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return t.getSounds().map((sound: any, index: number) => ({
        kind,
        id: sound.id,
        index,
        name: displayName(sound.name),
        rawName: sound.name,
        folder: sound.folder ?? '',
        seconds: sound.sampleCount && sound.rate ? sound.sampleCount / sound.rate : 0
    }));
};

/** Every folder a sprite has, whatever is in it (one list for costumes, sounds and pages alike). */
export const listAssetFolders = (targetId: string, _kind?: AssetKind): string[] => listFolders(targetId);

const rename = (targetId: string, kind: AssetKind, index: number, name: string): void => {
    // The VM's rename works on whichever sprite is being edited unless the
    // target is given, and the explorer renames sprites that are not selected.
    const t = target(targetId);
    if (!t) {
        return;
    }
    if (listAssets(targetId, kind)[index]?.name === name) {
        // Already called that; renaming it to itself is not a rename.
        return;
    }
    // The VM numbers a name that is taken ("图2"); a name is only ever compared with the other
    // names of the same kind in the same sprite, folders no longer have anything to do with it.
    if (kind === 'costume') {
        // 引擎存档里逐造型的数据按全名当键，名字改了键跟着改
        withCostumeKeys(targetId, () => t.renameCostume(index, name));
    } else {
        t.renameSound(index, name);
    }
    engine.vm.emitTargetsUpdate?.();
    notifyTreeChanged();
};

/** Rename an asset; it stays in the folder it is in. */
export const renameAsset = (
    targetId: string, kind: AssetKind, index: number, name: string
): void => {
    if (!listAssets(targetId, kind)[index] || !name) {
        return;
    }
    rename(targetId, kind, index, name);
};

/** Move an asset into a folder (`''` = the top of the sprite), keeping its name. */
export const moveAsset = (
    targetId: string, kind: AssetKind, index: number, folder: string
): void => {
    const asset = listAssets(targetId, kind)[index];
    if (!asset) {
        return;
    }
    try {
        moveItem(kind, targetId, asset.id, folder);
    } catch (err) {
        // 舞台的背景 / 声音进不了放角色的文件夹（vm/tree 的 canHold）：留在原处，说明原因
        toast.warn((err as Error).message);
    }
};

/**
 * 加素材，并且让它落进指定的文件夹。
 *
 * VM 的 addCostume/addSound 不接受目标文件夹，所以先加后挪。靠「加之前有几个」认出新来的那些 ——
 * 一次传多个文件会多出好几个，都得搬；挪动不改顺序，下标在整个循环里一直有效。
 */
export const addAssetInto = async (
    targetId: string, kind: AssetKind, folder: string, add: () => Promise<unknown>,
    collect: (fn: () => void) => void = fn => fn()
): Promise<void> => {
    const before = listAssets(targetId, kind).length;
    await add();
    if (!folder) {
        return;
    }
    const after = listAssets(targetId, kind);
    for (let index = before; index < after.length; index++) {
        collect(() => moveAsset(targetId, kind, index, folder));
    }
};

/**
 * 把一个声音对象加给角色，落进 `folder`；空串按 VM 的默认规则放（「声音」文件夹还留着就进去，否则放根下）。
 * 返回它的下标。
 *
 * 指明了文件夹要先明说放根下，不然 VM 会先放进默认文件夹，还没建的话就建一个，挪走之后留下一个白建的空文件夹。
 * VM 把交给它的对象直接放进列表，所以按引用认：两次添加同时在路上也认不错。
 */
export const addSoundInto = async (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    sound: any, targetId: string, folder = ''
): Promise<number> => {
    if (folder) {
        sound.folder = '';
    }
    await engine.vm.addSound(sound, targetId);
    const sounds = target(targetId)?.sprite?.sounds ?? [];
    const found = sounds.indexOf(sound);
    const index = found >= 0 ? found : sounds.length - 1;
    if (folder) {
        // 先让资源库按「在根下」认下这一条：库拿用法的文件夹当条目的初始文件夹，不该把角色里的文件夹带进库
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const library = (engine.vm.runtime as any).library;
        if (library && !library.disabled) {
            library.flushNow?.();
        }
        // 「加声音」本身不进角色栏的撤销栈，单留一步「移动」的话，一撤销新声音就跳回最外层
        collectSteps(() => moveAsset(targetId, 'sound', index, folder), []);
    }
    return index;
};

/**
 * Delete the costumes or sounds in a folder -- and in the folders under it -- and then the folder.
 *
 * Whatever else was in it (pages, files, the other kind of asset) is not touched and moves up with
 * the folder's other contents, since removing a folder never deletes what is not an asset of this
 * kind.  The last costume goes with the rest: a sprite with no costume at all is a legal state.
 */
export const deleteAssetFolder = (targetId: string, kind: AssetKind, path: string): void => {
    const t = target(targetId);
    if (!t) {
        return;
    }
    const inside = listAssets(targetId, kind)
        .filter(asset => asset.folder === path || isInside(asset.folder, path))
        // Deleting by index, so from the end: removing one shifts the rest.
        .sort((a, b) => b.index - a.index);
    for (const asset of inside) {
        if (kind === 'costume') {
            void rememberAsset(targetId, 'costume', asset.index);
            t.deleteCostume(asset.index);
        } else {
            void rememberAsset(targetId, 'sound', asset.index);
            t.deleteSound(asset.index);
        }
    }
    removeFolder(targetId, path);
    engine.vm.emitTargetsUpdate?.();
    notifyTreeChanged();
};

/**
 * Remove a costume or a sound.
 *
 * The only costume of a sprite can be removed like any other: a sprite with
 * no costume is a legal state (it draws nothing until it is given one).
 */
export const deleteAsset = (targetId: string, kind: AssetKind, index: number): void => {
    const t = target(targetId);
    if (!t) {
        return;
    }
    // 删之前收进回收站。不用 await，理由见 vm/sprites 的 deleteCostume。
    void rememberAsset(targetId, kind, index);
    if (kind === 'costume') {
        t.deleteCostume(index);
    } else {
        t.deleteSound(index);
    }
    engine.vm.emitTargetsUpdate?.();
    notifyTreeChanged();
};

/**
 * Move an asset to another place in the sprite's own order.
 *
 * The order is the sprite's, not the folder's: costume 1 is costume 1 whatever
 * folder it is filed in, and the blocks that switch costumes by number count
 * in that order.  Dropping one between two others inside a folder therefore
 * moves it to where those two sit in the whole list.
 */
export const reorderAsset = (
    targetId: string, kind: AssetKind, from: number, to: number
): void => {
    if (from === to) {
        return;
    }
    if (kind === 'costume') {
        engine.vm.reorderCostume(targetId, from, to);
    } else {
        engine.vm.reorderSound(targetId, from, to);
    }
    engine.vm.emitTargetsUpdate?.();
    notifyTreeChanged();
};

/** A copy of an asset, beside the original and in the same folder. */
export const duplicateAsset = async (
    targetId: string, kind: AssetKind, index: number
): Promise<void> => {
    if (!target(targetId)) {
        return;
    }
    // The VM duplicates within whatever sprite is being edited, so the sprite
    // has to be that one; selecting it is what clicking in the explorer does
    // anyway.
    engine.setEditingTarget(targetId);
    if (kind === 'costume') {
        await engine.vm.duplicateCostume(index);
    } else {
        await engine.vm.duplicateSound(index);
    }
    engine.vm.emitTargetsUpdate?.();
    notifyTreeChanged();
};

/**
 * Give a copy of an asset to another sprite, into a folder of that sprite's.
 *
 * Dragging a costume onto a sprite is how Scratch copies one, and this is the
 * same thing with a destination folder: the copy arrives at the top of the other sprite (a folder
 * is the other sprite's own) and is moved into the folder once the VM has made it.
 */
export const copyAssetTo = async (
    fromTargetId: string, kind: AssetKind, index: number, toTargetId: string, folder = ''
): Promise<void> => {
    if (fromTargetId === toTargetId) {
        return;
    }
    const before = listAssets(toTargetId, kind).length;
    if (kind === 'costume') {
        await engine.vm.shareCostumeToTarget(index, toTargetId, fromTargetId);
    } else {
        await engine.vm.shareSoundToTarget(index, toTargetId, fromTargetId);
    }
    const after = listAssets(toTargetId, kind);
    if (after.length > before && folder) {
        // The copy is the one that was not there a moment ago.
        moveAsset(toTargetId, kind, after.length - 1, folder);
    }
    engine.vm.emitTargetsUpdate?.();
    notifyTreeChanged();
};
