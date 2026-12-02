import {targetById} from '@/vm/engine';
import {deleteSprite, isModuleName, renameSprite} from '@/vm/sprites';
import {
    baseName,
    deleteFile as deletePage,
    getFile,
    isRootFile,
    listFiles as listPages,
    renameFile as renamePage,
    setFileOrder
} from '@/files/codeFiles';
import {forgetFile} from '@/files/currentFile';
import {
    deleteAsset,
    listAssets,
    renameAsset,
    type AssetKind
} from '@/files/assets';
import {
    joinPath,
    moveItem,
    parentOf,
    removeFolder,
    renameFolder
} from '@/vm/tree';
import {
    currentFiles,
    deleteFile,
    duplicateFile,
    getFileById,
    isTextExtension,
    isUtf8Content,
    kindForExt,
    moveFile,
    NO_EXTENSION,
    renameFile,
    restoreFile,
    samePlace,
    snapshotFile,
    splitFileName,
    validExtension,
    type FilePlace,
    type FileSnapshot,
    type GandiFile
} from '@/files/gandiFiles';
import {checkNameAtLevel, settleCopyName} from './useCodeFiles';
import {remapOpenFolders, revealPlaceRow} from './treeOpen';
import {placeToContainer} from './treePlace';
import {canEdit} from '@/collab/session';
import {toast} from '@/ui/toast';
import {t as i18nT} from '@/i18n';
import {keyOf, parseKey, type RowKey} from './treeSelection';
import {batch, peekUndo, push, undoStep, type UndoStep} from './treeUndo';
import {displayName} from '@/vm/displayName';

/**
 * 角色栏里「对行做事」的几个操作：改名、删除、复制、移动。
 *
 * 菜单、键盘（F2 / Delete / Ctrl+D）、拖放、粘贴走的是同一批函数，撤销栈（treeUndo）也在这里记，
 * 所以哪条路进来的都能撤销。只有代码文件有撤销：积木页、角色、造型 / 声音的删除有回收站
 * （trash），改名之外的操作没有对应的「放回原处」。
 */

const SPRITE_DENIED = (): string => i18nT('你没有编辑代码文件的权限');

/** 把一个位置展开让里面的东西露出来（落下之后、粘贴之后都要）。根目录的文件就画在舞台下。 */
export const revealPlace = (place: FilePlace): void => {
    const at = placeToContainer(place);
    revealPlaceRow(at.containerId, at.folder);
};

const labelOfFiles = (names: string[]): string =>
    (names.length === 1 ? names[0] : i18nT('{n} 项', {n: names.length}));

const canEditCode = (): boolean => canEdit('edit.code');

/**
 * 删掉这些文件再放回来的一对动作：放回 = 按快照同 id 还原，删掉 = 按 id 删。
 * 删之前重新拍一次快照：撤销和重做之间用户可能改过内容，放回来的得是最新的。
 */
const restoreAndDrop = (initial: FileSnapshot[]): {restore: () => void; drop: () => void} => {
    let snaps = initial;
    return {
        restore: () => {
            for (const snap of snaps) {
                restoreFile(snap);
            }
        },
        drop: () => {
            snaps = snaps.map(snap => snapshotFile(snap.id) ?? snap);
            for (const snap of snaps) {
                if (getFileById(snap.id)) {
                    deleteFile(snap.id);
                }
            }
        }
    };
};

/** 记一步「新建了这些文件」（复制 / 粘贴副本）：撤销 = 删掉，重做 = 原样放回。 */
export const recordCreated = (label: string, ids: string[]): void => {
    const snaps = ids.map(id => snapshotFile(id)).filter((s): s is FileSnapshot => s !== null);
    if (snaps.length === 0) {
        return;
    }
    const pair = restoreAndDrop(snaps);
    push({label, canRun: canEditCode, undo: pair.drop, redo: pair.restore});
};

/** 记一步「这些文件换了位置」。 */
export const recordMoved = (label: string, moved: {id: string; from: FilePlace}[], to: FilePlace): void => {
    if (moved.length === 0) {
        return;
    }
    push({
        label,
        canRun: canEditCode,
        undo: () => {
            for (const {id, from} of [...moved].reverse()) {
                moveFile(id, from);
            }
        },
        redo: () => {
            for (const {id} of moved) {
                moveFile(id, to);
            }
        }
    });
};

/**
 * 一次落下 / 粘贴 / 「移动到」若干代码文件：挪或复制，逐个来，失败的收集起来只说一次。
 * 单个文件失败直接说它自己的原因。成功的记成一个撤销步骤。
 */
export const transferCodes = (ids: string[], place: FilePlace, copy: boolean): void => {
    const failed: {file: GandiFile; why: string}[] = [];
    const moved: {id: string; from: FilePlace}[] = [];
    const made: string[] = [];
    const names: string[] = [];
    for (const id of ids) {
        const file = getFileById(id);
        if (!file) {
            continue;
        }
        try {
            if (copy) {
                made.push(settleCopyName(duplicateFile(file, place)).id);
            } else if (samePlace(file, place)) {
                continue;
            } else if (file.kind === 'Extension' && place.owner) {
                throw new Error(i18nT('扩展文件只能放在根目录'));
            } else {
                const clash = checkNameAtLevel(file.name, file.dataFormat, currentFiles(), place, file.id);
                if (clash) {
                    throw new Error(clash);
                }
                const from = {owner: file.owner, folder: file.folder};
                moveFile(id, place);
                moved.push({id, from});
            }
            names.push(file.fileName);
        } catch (err) {
            failed.push({file, why: (err as Error).message});
        }
    }
    if (names.length > 0) {
        revealPlace(place);
        if (copy) {
            recordCreated(i18nT('复制 {name}', {name: labelOfFiles(names)}), made);
        } else {
            recordMoved(i18nT('移动 {name}', {name: labelOfFiles(names)}), moved, place);
        }
    }
    if (failed.length === 0) {
        return;
    }
    if (ids.length === 1) {
        toast.warn(failed[0].why);
        return;
    }
    const list = failed.map(x => x.file.fileName).join('、');
    toast.warn(copy ?
        i18nT('{n} 项复制失败：{names}', {n: failed.length, names: list}) :
        i18nT('{n} 项移动失败：{names}', {n: failed.length, names: list}));
};

/* 积木页：换文件夹、换先后 ---------------------------------------------------- */

/**
 * 把同一个角色（或舞台）里的几张积木页放进 `folder`（空串 = 角色的根），可以同时排到某一页的前 / 后。
 * 拖放和以后别的入口共用；整个动作记成一步撤销。
 *
 * 主积木页（角色自己的那一页）不能移动：混在里面的跳过，只拖它一张就说一声。
 * @param beside 排在哪一页的旁边；不给就只换文件夹、先后不动。
 * @returns 实际动了的页 id
 */
export const movePages = (
    targetId: string, ids: string[], folder: string, beside?: {id: string; side: 'before' | 'after'}
): string[] => {
    // 按现在的先后带走：一起拖的几页落下后彼此的顺序不变。
    const order = listPages(targetId).map(file => file.id);
    const moving = order.filter(id => ids.includes(id) && !isRootFile(targetId, id));
    if (moving.length === 0) {
        return [];
    }
    const names = moving.map(id => baseName(getFile(targetId, id)?.path ?? ''));
    try {
        batch(i18nT('移动 {name}', {name: labelOfFiles(names)}), () => {
            for (const id of moving) {
                // 已经在这个文件夹里的原样不动；每一张自己记一步，外面的 batch 合成一步。
                moveItem('page', targetId, id, folder);
            }
            if (!beside || moving.includes(beside.id)) {
                return;
            }
            const rest = order.filter(id => !moving.includes(id));
            const at = rest.indexOf(beside.id);
            if (at === -1) {
                return;
            }
            // 第 0 位是主积木页，谁也排不到它前面。
            const to = Math.max(1, beside.side === 'before' ? at : at + 1);
            const next = [...rest.slice(0, to), ...moving, ...rest.slice(to)];
            if (next.every((id, i) => id === order[i])) {
                return;
            }
            setFileOrder(targetId, next);
            push({
                label: i18nT('移动 {name}', {name: labelOfFiles(names)}),
                undo: () => setFileOrder(targetId, order),
                redo: () => setFileOrder(targetId, next)
            });
        });
    } catch (err) {
        toast.warn((err as Error).message);
    }
    return moving;
};

/* 改名 ---------------------------------------------------------------------- */

export interface RenameResult {
    /** 失败的原因（重名、名字不合规矩）；成功是 null，行内输入框留着、红字显示它。 */
    error: string | null;
    /** 改完之后这一行的键（文件夹的键里带路径，改名会变）。 */
    key: RowKey;
}

/** 一次改名要么成功（带撤销），要么原样报错。`step` 是怎么改回去，`again` 是怎么再改一遍。 */
const renamed = (label: string, key: RowKey, undo: () => void, redo: () => void, canRun?: () => boolean): RenameResult => {
    push({label, undo, redo, canRun});
    return {error: null, key};
};

/**
 * 给一行改名。代码文件的输入框里是带后缀的全名，后缀也能改（id 和字节不变，类型由 VM 重新推导）。
 */
export const renameRow = (key: RowKey, raw: string): RenameResult => {
    const {kind, args} = parseKey(key);
    const value = raw.trim();
    const fail = (error: string): RenameResult => ({error, key});
    // 角色 / 舞台自己的第一页可以没有名字（界面上叫「积木页」），别的都得有
    const unnamedOk = kind === 'page' && isRootFile(args[0], args[1]);
    if (!value && !unnamedOk) {
        return fail(i18nT('名称不能为空'));
    }
    try {
        switch (kind) {
        case 'code': {
            const file = getFileById(args[0]);
            if (!file) {
                return {error: null, key};
            }
            // 输入框里是带后缀的全名，后缀可以改：字节不动，类型按新后缀重新定。没写后缀按新建的规矩存 .txt。
            const split = splitFileName(value);
            const name = split.name;
            const ext = split.ext || NO_EXTENSION;
            if (name === file.name && ext === file.dataFormat) {
                return {error: null, key};
            }
            if (!validExtension(ext)) {
                return fail(i18nT('后缀只能是 1 到 8 个字母或数字'));
            }
            // 改成 extension.js 等同新建扩展：只能在根目录，作品里已有就不行。
            if (kindForExt(ext) === 'JavaScript' && name.toLowerCase() === 'extension' && file.kind !== 'Extension') {
                if (file.owner) {
                    return fail(i18nT('扩展文件只能放在根目录'));
                }
                if (currentFiles().some(f => f.kind === 'Extension' && f.id !== file.id)) {
                    return fail(i18nT('已存在扩展文件'));
                }
            }
            const bad = checkNameAtLevel(name, ext, currentFiles(), {owner: file.owner, folder: file.folder}, file.id);
            if (bad) {
                return fail(bad);
            }
            if (ext !== file.dataFormat && !isTextExtension(file.dataFormat) && isTextExtension(ext) &&
                !isUtf8Content(file.id)) {
                return fail(i18nT('内容不是文本，不能改成 .{ext}', {ext}));
            }
            const before = {name: file.name, ext: file.dataFormat};
            const id = file.id;
            const label = i18nT('改名 {name}', {name: file.fileName});
            renameFile(file, name, ext);
            const to = (n: string, e: string) => (): void => {
                const now = getFileById(id);
                if (now) {
                    renameFile(now, n, e);
                }
            };
            return renamed(label, key, to(before.name, before.ext), to(name, ext), canEditCode);
        }
        case 'sprite': {
            const [id] = args;
            const target = targetById(id);
            if (!target || isModuleName(target.getName())) {
                return {error: null, key};
            }
            // 名字是纯名字，文件夹是角色自己的 folder 字段：改名不碰文件夹
            const before: string = target.getName();
            if (value === before) {
                return {error: null, key};
            }
            renameSprite(id, value);
            return renamed(i18nT('改名 {name}', {name: before}), key,
                () => renameSprite(id, before), () => renameSprite(id, value));
        }
        case 'page': {
            const [tid, fid] = args;
            const file = getFile(tid, fid);
            if (!file) {
                return {error: null, key};
            }
            if (value.includes('/')) {
                return fail(i18nT('名称中不能包含 {p}', {p: '/'}));
            }
            const before = baseName(file.path);
            if (before === value) {
                return {error: null, key};
            }
            renamePage(tid, fid, value);
            const after = baseName(getFile(tid, fid)?.path ?? value);
            return renamed(i18nT('改名 {name}', {name: before}), key,
                () => renamePage(tid, fid, before), () => renamePage(tid, fid, after));
        }
        case 'folder': {
            // 容器（舞台或角色）里的文件夹：里面所有东西的前缀一起改
            const [cid, path] = args;
            if (value.includes('/')) {
                return fail(i18nT('名称中不能包含 {p}', {p: '/'}));
            }
            const next = joinPath(parentOf(path), value);
            if (next === path) {
                return {error: null, key};
            }
            // tree 的 renameFolder 自己记了一步撤销
            const done = renameFolder(cid, path, next);
            remapOpenFolders(cid, path, done);
            return {error: null, key: keyOf.folder(cid, done)};
        }
        case 'asset': {
            const [tid, akind, id] = args;
            const k = akind as AssetKind;
            const at = listAssets(tid, k).find(a => a.id === id);
            if (!at || at.name === value) {
                return {error: null, key};
            }
            const before = at.rawName;
            const by = (n: string) => (): void => {
                const now = listAssets(tid, k).find(a => a.id === id);
                if (now) {
                    renameAsset(tid, k, now.index, n);
                }
            };
            renameAsset(tid, k, at.index, value);
            return renamed(i18nT('改名 {name}', {name: at.name}), key, by(before), by(value));
        }
        default:
            return {error: null, key};
        }
    } catch (err) {
        // VM 那边还有一道重名检查（大小写、别的类型同名之类），照它说的显示。
        return fail((err as Error).message);
    }
};

/** 这一行能不能改名：舞台、模块、「跨场景」那组不行。 */
export const canRenameRow = (key: RowKey): boolean => {
    const {kind, args} = parseKey(key);
    if (kind === 'sprite') {
        const target = targetById(args[0]);
        return Boolean(target && !target.isStage && !isModuleName(target.getName()));
    }
    return kind === 'code' || kind === 'page' || kind === 'folder' || kind === 'asset';
};

/* 删除 ---------------------------------------------------------------------- */

/**
 * 删除这些行。代码文件直接删、出一条「已删除 xxx　撤销」的 toast（5 秒，点撤销同 id 放回来）；
 * 积木页、角色、造型 / 声音删不回来（回收站另说），所以其中有这些时先问一句。
 * 文件夹不删任何东西：里面的一切移到上一级，一步撤销，所以不用问。
 * @param noun 造型 / 声音 / 背景的叫法，问话里用。
 */
export const deleteRows = (keys: RowKey[], noun: (targetId: string, kind: AssetKind) => string): void => {
    const codes = new Map<string, GandiFile>();
    const pages: Array<{tid: string; fid: string; name: string}> = [];
    // 文件夹是容器里的同一种东西，里面混放什么都行
    const folders: Array<{tid: string; path: string}> = [];
    let rootPages = 0;
    const sprites: Array<{id: string; name: string}> = [];
    const assets: Array<{tid: string; kind: AssetKind; id: string; name: string}> = [];

    for (const key of keys) {
        const {kind, args} = parseKey(key);
        if (kind === 'code') {
            const file = getFileById(args[0]);
            if (file) {
                codes.set(file.id, file);
            }
        } else if (kind === 'page') {
            const file = getFile(args[0], args[1]);
            if (file && isRootFile(args[0], args[1])) {
                // 第一页是角色 / 舞台自己的，删不掉
                rootPages += 1;
            } else if (file) {
                pages.push({tid: args[0], fid: args[1], name: baseName(file.path)});
            }
        } else if (kind === 'folder') {
            folders.push({tid: args[0], path: args[1]});
        } else if (kind === 'sprite') {
            const target = targetById(args[0]);
            if (target && !target.isStage) {
                sprites.push({id: args[0], name: displayName(target.getName(), true)});
            }
        } else if (kind === 'asset') {
            const at = listAssets(args[0], args[1] as AssetKind).find(a => a.id === args[2]);
            if (at) {
                assets.push({tid: args[0], kind: args[1] as AssetKind, id: args[2], name: at.name});
            }
        }
    }

    const hard = pages.length + sprites.length + assets.length;
    if (codes.size === 0 && hard === 0 && folders.length === 0) {
        if (rootPages > 0) {
            toast.info(i18nT('第一个积木页不能删除'));
        }
        return;
    }
    if (codes.size > 0 && !canEditCode()) {
        toast.warn(SPRITE_DENIED());
        return;
    }
    if (hard > 0) {
        const total = hard + codes.size;
        let text: string;
        if (total > 1) {
            text = i18nT('删除 {n} 项？', {n: total});
        } else if (pages[0]) {
            text = i18nT('删除积木页「{p}」及其中的脚本？', {p: pages[0].name});
        } else if (sprites[0]) {
            text = i18nT('删除角色「{p}」？', {p: sprites[0].name});
        } else {
            text = i18nT('删除{what}「{base}」？', {what: noun(assets[0].tid, assets[0].kind), base: assets[0].name});
        }
        // eslint-disable-next-line no-alert
        if (!window.confirm(text)) {
            return;
        }
    }

    // 先删代码文件（它们能撤销，要在文件夹等容器之前记下快照）。
    if (codes.size > 0) {
        const snaps = [...codes.keys()].map(id => snapshotFile(id)).filter((s): s is FileSnapshot => s !== null);
        const names = [...codes.values()].map(f => f.fileName);
        const label = i18nT('删除 {name}', {name: labelOfFiles(names)});
        const gone: FileSnapshot[] = [];
        for (const snap of snaps) {
            try {
                deleteFile(snap.id);
                gone.push(snap);
            } catch (err) {
                toast.warn((err as Error).message);
            }
        }
        if (gone.length > 0) {
            const pair = restoreAndDrop(gone);
            const real: UndoStep = {label, canRun: canEditCode, undo: pair.restore, redo: pair.drop};
            push(real);
            toast.info(
                names.length === 1 ?
                    i18nT('已删除 {name}', {name: names[0]}) :
                    i18nT('已删除 {n} 项', {n: gone.length}),
                {
                    life: 5000,
                    action: {
                        label: i18nT('撤销'),
                        run: () => {
                            try {
                                undoStep(real);
                            } catch (err) {
                                toast.warn((err as Error).message);
                            }
                        }
                    }
                }
            );
        }
    }
    for (const page of pages) {
        deletePage(page.tid, page.fid);
        // Whatever was showing it goes back to the sprite's own scripts.
        forgetFile(page.tid, page.fid);
    }
    if (folders.length > 0) {
        // 里面的东西移到上一级，什么都不删，所以不用问；多个文件夹合成一步撤销，toast 上的「撤销」也是这一步
        const before = peekUndo();
        batch(i18nT('删除 {n} 项', {n: folders.length}), () => {
            for (const folder of folders) {
                removeFolder(folder.tid, folder.path);
                remapOpenFolders(folder.tid, folder.path, null, parentOf(folder.path));
            }
        });
        const step = peekUndo();
        if (step && step !== before) {
            toast.info(
                folders.length === 1 ?
                    i18nT('已删除文件夹「{name}」', {name: folders[0].path.split('/').pop() ?? ''}) :
                    i18nT('已删除 {n} 个文件夹', {n: folders.length}),
                {
                    life: 5000,
                    action: {
                        label: i18nT('撤销'),
                        run: () => {
                            try {
                                undoStep(step);
                            } catch (err) {
                                toast.warn((err as Error).message);
                            }
                        }
                    }
                }
            );
        }
    }
    for (const one of sprites) {
        deleteSprite(one.id);
    }
    for (const one of assets) {
        // 序号会随前面删掉的东西移动，每次按 id 现找。
        const now = listAssets(one.tid, one.kind).find(a => a.id === one.id);
        if (!now) {
            continue;
        }
        try {
            deleteAsset(one.tid, one.kind, now.index);
        } catch (err) {
            toast.error((err as Error).message);
        }
    }
};

/* 复制副本 ------------------------------------------------------------------ */

/** Ctrl+D：给代码文件在原位置做一个副本，记一步撤销。返回新文件的 id。 */
export const duplicateCodes = (ids: string[]): string[] => {
    if (!canEditCode()) {
        toast.warn(SPRITE_DENIED());
        return [];
    }
    const made: string[] = [];
    const names: string[] = [];
    for (const id of ids) {
        const file = getFileById(id);
        if (!file) {
            continue;
        }
        try {
            made.push(settleCopyName(duplicateFile(file)).id);
            names.push(file.fileName);
        } catch (err) {
            toast.warn((err as Error).message);
        }
    }
    if (made.length > 0) {
        recordCreated(i18nT('复制 {name}', {name: labelOfFiles(names)}), made);
    }
    return made;
};
