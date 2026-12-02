import {engine} from '@/vm/engine';
import {AssetKind, copyAssetTo, duplicateAsset, listAssets, moveAsset, deleteAsset} from './assets';
import {
    baseName,
    claim,
    createFile,
    deleteFile,
    fileLabel,
    framesOfFile,
    getFile,
    listFiles,
    moveFile,
    scriptsOfFile
} from './codeFiles';
import {duplicateSprite} from '@/vm/sprites';
import {
    duplicateFile,
    getFileById,
    moveFile as moveGandiFile,
    samePlace,
    type FilePlace
} from './gandiFiles';
import {t as i18nT} from '@/i18n';
import {placeIn} from '@/vm/tree';
import {getScenesSnapshot} from '@/scenes/useScenes';

/**
 * Copy, cut and paste, for the things the explorer holds.
 *
 * A file manager's clipboard: what was copied is remembered, and pasting puts
 * a copy of it wherever the paste happened -- a sound copied in one sprite and
 * pasted into another sprite's sounds is the same sound in two sprites, which
 * is the thing this is for.
 *
 * The system clipboard is not used.  What is being carried is a costume or a
 * page of scripts, not text, and nothing outside this editor could read it;
 * keeping it here also means a stray Ctrl+C in the paint editor does not empty
 * it.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type Held =
    /**
     * A costume or a sound, remembered by the name it is filed under rather
     * than by its place in the sprite's list.  Places move: deleting or
     * reordering anything above it between the copy and the paste would leave
     * the number pointing at some other costume, and a cut would then delete
     * the wrong one.  A name is the sprite's own way of telling them apart.
     */
    | {what: 'asset'; kind: AssetKind; targetId: string; assetName: string; name: string}
    | {what: 'page'; targetId: string; fileId: string; name: string}
    | {what: 'sprite'; targetId: string; name: string}
    /** 代码文件（JSON / GLSL / JS / 任意后缀），按 id 认：同一个名字在不同位置里可以有好几个。 */
    | {what: 'code'; fileId: string; name: string}
    /** 文件夹，连里面的东西：粘贴 = 整个复制过去，剪切后粘贴 = 整个搬过去。 */
    | {what: 'folder'; containerId: string; path: string; name: string};

let held: Held | null = null;
let cut = false;
const listeners = new Set<() => void>();

export const onClipboardChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

const announce = (): void => {
    for (const fn of listeners) {
        fn();
    }
};

export const holding = (): Held | null => held;
export const isCut = (): boolean => cut;

/** What the paste menu item should say, or null when there is nothing to paste. */
export const heldName = (): string | null => (held ? held.name : null);

export const copyTo = (what: Held): void => {
    held = what;
    cut = false;
    announce();
};

export const cutTo = (what: Held): void => {
    held = what;
    cut = true;
    announce();
};

export const clearClipboard = (): void => {
    held = null;
    cut = false;
    announce();
};

/** Whether what is held can be put here. */
export const canPasteInto = (
    place: {targetId: string; kind?: AssetKind}
): boolean => {
    if (!held) {
        return false;
    }
    // 根目录（targetId 是空串）只放代码文件，别的都不是它的东西。
    if (held.what === 'code') {
        return !place.kind;
    }
    if (!place.targetId) {
        return false;
    }
    if (held.what === 'asset') {
        // 文件夹里什么都能放：不指定种类就按手里这个的种类放
        return !place.kind || place.kind === held.kind;
    }
    if (held.what === 'page' || held.what === 'folder') {
        return !place.kind;
    }
    // A sprite is pasted into the list, not into anything in particular.
    return !place.kind;
};

/**
 * Put what is held here.
 *
 * Into a folder of a sprite's costumes or sounds, or into a sprite's pages, or
 * into the sprite list.  A cut is a copy followed by the original going away,
 * which is what makes moving something between two sprites work at all: the
 * VM has no "move a costume", only "share it".
 */
export const pasteInto = async (
    place: {targetId: string; kind?: AssetKind; folder?: string}
): Promise<PastedCode | null> => {
    if (!held || !canPasteInto(place)) {
        return null;
    }
    const folder = place.folder ?? '';
    let pasted: PastedCode | null = null;

    if (held.what === 'asset') {
        const {kind, targetId: from, assetName} = held;
        // Where it is now, looked up when the paste happens: whatever else the
        // sprite's costumes have been through in the meantime, this finds the
        // one that was copied, or nothing at all if it is gone.
        const index = listAssets(from, kind).findIndex(asset => asset.rawName === assetName);
        if (index === -1) {
            held = null;
            cut = false;
            announce();
            return null;
        }
        if (from === place.targetId) {
            if (cut) {
                // Nothing to copy: it is already this sprite's, so it only
                // has to be filed here.
                moveAsset(place.targetId, kind, index, folder);
            } else {
                // The VM puts a duplicate right after its original rather than
                // at the end, so the new one is found by being new.
                const before = new Set(listAssets(place.targetId, kind).map(a => a.rawName));
                await duplicateAsset(place.targetId, kind, index);
                const made = listAssets(place.targetId, kind)
                    .findIndex(asset => !before.has(asset.rawName));
                if (made !== -1) {
                    moveAsset(place.targetId, kind, made, folder);
                }
            }
        } else {
            await copyAssetTo(from, kind, index, place.targetId, folder);
            if (cut) {
                // The name is looked up again: sharing it across may have
                // shifted nothing here, but the lookup costs nothing and this
                // one deletes something.
                const still = listAssets(from, kind).findIndex(a => a.rawName === assetName);
                if (still !== -1) {
                    // A sprite that would be left with no costume keeps this
                    // one; the copy has arrived either way, so a cut that
                    // cannot finish is a copy rather than a failure.
                    try {
                        deleteAsset(from, kind, still);
                    } catch {
                        // Said by the sprite's last costume; nothing to add.
                    }
                }
            }
        }
    } else if (held.what === 'page') {
        await pastePage(held, place.targetId, folder);
    } else if (held.what === 'sprite') {
        await pasteSprite(held.targetId);
    } else if (held.what === 'code') {
        // 舞台这个容器的根是旧的「根目录」（空 owner），placeIn 翻译；targetId 空串本来就是根目录
        pasted = pasteCode(held, place.targetId ? placeIn(place.targetId, folder) : {owner: '', folder}, cut);
    }

    if (cut) {
        held = null;
        cut = false;
    }
    announce();
    return pasted;
};

/**
 * 粘贴代码文件的结果：撤销要靠它知道做了什么。
 * 复制是 `made`（新文件的 id），剪切是 `moved`（原来在哪）。
 */
export interface PastedCode {
    copy: boolean;
    made: string[];
    moved: {id: string; from: FilePlace}[];
}

/**
 * 一个代码文件粘到 `place`：复制 = 新文件（同位置粘贴得 `name 2`），剪切 = 挪过去，id 不变。
 * 原文件已经不在时静默清空剪贴板，和素材那条路一样。
 */
const pasteCode = (
    what: Extract<Held, {what: 'code'}>, place: FilePlace, isCut: boolean
): PastedCode | null => {
    const file = getFileById(what.fileId);
    if (!file) {
        held = null;
        cut = false;
        return null;
    }
    if (isCut) {
        if (samePlace(file, place)) {
            return {copy: false, made: [], moved: []};
        }
        if (file.kind === 'Extension' && place.owner) {
            throw new Error(i18nT('扩展文件只能放在根目录'));
        }
        const from = {owner: file.owner, folder: file.folder};
        moveGandiFile(file.id, place);
        return {copy: false, made: [], moved: [{id: file.id, from}]};
    }
    const made = duplicateFile(file, place);
    return {copy: true, made: [made.id], moved: []};
};

/**
 * 粘贴一个角色。
 *
 * 复制的那个角色多半还在当前场景里，那就是「创建副本」。切过场景之后它就休眠
 * 了 —— 不在 runtime.targets 里，duplicateSprite 找不到它；而用户的意思很清楚：
 * 把那个角色带到这个场景来。VM 的 copySpriteToScene 认任一场景里的角色。角色在
 * 哪个场景都找不到，说明它已经被删了，剪贴板跟着清空，和素材那条路一样。
 */
const pasteSprite = async (targetId: string): Promise<void> => {
    if (engine.vm.runtime.getTargetById(targetId)) {
        await duplicateSprite(targetId);
        return;
    }
    const {scenes, currentId} = getScenesSnapshot();
    const stillExists = scenes.some(scene => scene.targets.some(t => t.id === targetId));
    if (!stillExists || !currentId) {
        held = null;
        cut = false;
        announce();
        return;
    }
    await engine.vm.copySpriteToScene(targetId, currentId);
};

/**
 * The code frames drawn on a page, copied onto another sprite around the
 * copies of their scripts.
 * @param idMap Old block id to new, as the VM's sharing hands it back.
 * @returns The new frames' ids.
 */
const copyFrames = (
    fromTargetId: string, fileId: string, toTargetId: string, idMap: Record<string, string>
): string[] => {
    const from = engine.vm.runtime.getTargetById(fromTargetId);
    const to = engine.vm.runtime.getTargetById(toTargetId);
    if (!from?.frames || !to?.frames) {
        return [];
    }
    const made: string[] = [];
    for (const frameId of framesOfFile(fromTargetId, fileId)) {
        const frame = from.frames.getFrame(frameId);
        if (!frame) {
            continue;
        }
        let id = '';
        do {
            id = (window as Any).Blockly?.utils?.genUid?.() ??
                `frame${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
        } while (to.frames.getFrame(id));
        to.frames.createFrame({
            ...frame,
            id,
            blocks: ((frame.blocks ?? []) as string[]).map(blockId => idMap[blockId]).filter(Boolean)
        });
        made.push(id);
    }
    return made;
};

/**
 * A page, pasted into a sprite.
 *
 * Its scripts are copied across -- the VM's own sharing, the same call that
 * dragging a script onto a sprite uses -- and filed into a page of the same
 * name, made if there is not one.  Within one sprite it is a duplicate.
 */
const pastePage = async (
    what: Extract<Held, {what: 'page'}>, toTargetId: string, folder: string
): Promise<void> => {
    const from = engine.vm.runtime.getTargetById(what.targetId);
    const file = getFile(what.targetId, what.fileId);
    if (!from || !file) {
        return;
    }
    // 角色自己的第一页可以没有名字：副本用它显示的名字，不然会建出一个空路径的页
    const name = baseName(file.path) || fileLabel(what.targetId, what.fileId);
    const wanted = folder ? `${folder}/${name}` : name;

    // Cutting a page and pasting it back where it came from is a move, and a
    // move of something to where it already is.  Going the long way round --
    // copy the scripts, then delete the originals -- would give the page a new
    // name and a new identity for no reason.
    if (cut && what.targetId === toTargetId) {
        moveFile(toTargetId, what.fileId, folder);
        return;
    }

    // The whole of each script, not just its first block: see scriptsOfFile.
    const blocks = scriptsOfFile(what.targetId, what.fileId);

    const to = engine.vm.runtime.getTargetById(toTargetId);
    if (!to) {
        return;
    }
    const before = new Set(Object.keys(to.blocks._blocks));
    let idMap: Record<string, string> = {};
    if (blocks.length > 0) {
        // If this throws, the originals are still there: nothing is deleted
        // until the copy has actually arrived.
        idMap = (await engine.vm.shareBlocksToTarget(
            blocks.map((block: Any) => ({...block})), toTargetId, what.targetId
        )) ?? {};
    }
    const page = createFile(toTargetId, wanted);
    const arrived = Object.values(to.blocks._blocks)
        .filter((block: Any) => block.topLevel && !before.has(block.id))
        .map((block: Any) => block.id);
    // The frames drawn on the page come along, around the copies of their scripts.
    const frames = copyFrames(what.targetId, what.fileId, toTargetId, idMap);
    if (arrived.length > 0 || frames.length > 0) {
        claim(toTargetId, page, [...arrived, ...frames]);
    }
    if (cut) {
        deleteFile(what.targetId, what.fileId);
    }
    // Make sure the list has it in a sensible place: at the end, as made.
    listFiles(toTargetId);
};
