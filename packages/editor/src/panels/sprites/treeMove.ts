import {engine, targetById} from '@/vm/engine';
import {duplicateSprite, isModuleName} from '@/vm/sprites';
import {deleteFile as deletePage, getFile as getPage, baseName as pageBaseName} from '@/files/codeFiles';
import {copyPageTo} from '@/files/pageTransfer';
import {forgetFile} from '@/files/currentFile';
import {duplicateAsset} from '@/files/assets';
import {
    currentFiles, deleteFile as deleteCodeFile, duplicateFile, getFileById, moveFile as moveCodeFile, samePlace
} from '@/files/gandiFiles';
import {
    baseName, captureLayout, containerOfFile, copyFolderStyles, createFolder, dropFolderIfEmpty, ensureFolder, folderOf,
    folderOrderKey, holdProblem, isInside, joinPath, listFolders, listItems, moveFolder, moveItem,
    normalizeSequences, notifyTreeChanged, orderKeyOf, parentOf, placeIn, placeInLayer, renameInLayout,
    restoreLayout, type ItemKind, type Layout, type TreeItem
} from '@/vm/tree';
import {canEdit} from '@/collab/session';
import {toast} from '@/ui/toast';
import {t as i18nT} from '@/i18n';
import {checkNameAtLevel, settleCopyName} from './useCodeFiles';
import {isFolderOpen, remapOpenFolders, setFolderOpen} from './treeOpen';
import {currentStageId} from './treePlace';
import {parseKey, type RowKey} from './treeSelection';
import {openBatch, push} from './treeUndo';

/**
 * 把树里的东西搬到另一个地方：拖放、粘贴、Ctrl+D 共用的一条路。
 *
 * 和文件管理器一样：搬 = 移动，`copy` = 多一份。目的地是「容器 + 文件夹」，可以再带一个「排在哪一项
 * 的前 / 后」。同一个容器里只改 `folder` 字段；跨容器时
 *   - 代码文件改 owner / folder，id 不变；
 *   - 造型 / 声音由 VM 复制给目标角色、再删掉原来的（到了那边是新 id）；
 *   - 积木页的脚本、注释、代码框复制过去、建一张新页、再删原页；
 *   - 文件夹是里面的东西逐个搬，清单跟着建，搬不走的留在原处；
 *   - 角色只在舞台这一层里放，进不了别的角色。
 * 搬完把目标那一层的手动顺序补上，再让造型 / 声音 / 积木页 / 角色的数组顺序跟上显示顺序。
 * 整个动作记成一步撤销（跨容器的造型 / 声音 / 页撤销回来是新 id）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type MoveItem =
    | {kind: 'sprite'; id: string}
    | {kind: 'page' | 'costume' | 'sound'; targetId: string; id: string}
    | {kind: 'file'; id: string}
    | {kind: 'folder'; containerId: string; path: string};

export interface MoveDest {
    containerId: string;
    /** 空串 = 容器的根。 */
    folder: string;
    /** 排在这一层哪一项（手动顺序里的 key）的前 / 后；不给就是放进去、位置按默认。 */
    beside?: {key: string; side: 'before' | 'after'};
}

/** 一行的键 → 能搬的东西；搬不了的（舞台、「跨场景」组）是 null。 */
export const moveItemOf = (key: RowKey): MoveItem | null => {
    const {kind, args} = parseKey(key);
    switch (kind) {
    case 'sprite':
        return targetById(args[0])?.isStage === false ? {kind: 'sprite', id: args[0]} : null;
    case 'page':
        return {kind: 'page', targetId: args[0], id: args[1]};
    case 'asset':
        return {kind: args[1] as 'costume' | 'sound', targetId: args[0], id: args[2]};
    case 'code':
        return {kind: 'file', id: args[0]};
    case 'folder':
        return {kind: 'folder', containerId: args[0], path: args[1]};
    default:
        return null;
    }
};

/** 它现在在哪个容器里。 */
export const containerOf = (item: MoveItem): string => {
    switch (item.kind) {
    case 'sprite':
        return currentStageId();
    case 'file': {
        const file = getFileById(item.id);
        return file ? containerOfFile(file) : '';
    }
    case 'folder':
        return item.containerId;
    default:
        return item.targetId;
    }
};

/** 它现在在容器的哪个文件夹里（文件夹说的是它的上一级）。 */
const layerFolderOf = (item: MoveItem): string => {
    switch (item.kind) {
    case 'sprite':
        return folderOf('sprite', item.id, item.id);
    case 'file':
        return getFileById(item.id)?.folder ?? '';
    case 'folder':
        return parentOf(item.path);
    default:
        return folderOf(item.kind, item.targetId, item.id);
    }
};

/** 它在自己那一层的手动顺序里的 key。 */
export const orderKeyOfMove = (item: MoveItem): string =>
    (item.kind === 'folder' ? folderOrderKey(item.path) : orderKeyOf(item));

const nameOf = (item: MoveItem): string => {
    switch (item.kind) {
    case 'sprite':
        return String(targetById(item.id)?.getName?.() ?? '');
    case 'file':
        return getFileById(item.id)?.fileName ?? '';
    case 'folder':
        return baseName(item.path);
    case 'page':
        return pageBaseName(getPage(item.targetId, item.id)?.path ?? '');
    default: {
        const target = targetById(item.targetId);
        const list: Any[] = (item.kind === 'costume' ? target?.sprite?.costumes : target?.sprite?.sounds) ?? [];
        return String(list.find(one => one.id === item.id)?.name ?? '');
    }
    }
};

const isModule = (containerId: string): boolean =>
    isModuleName(String(targetById(containerId)?.getName?.() ?? ''));

/**
 * 这一样东西为什么不能放到那儿：给人看的一句话；空串 = 不能放但不用说（放回原处、文件夹进它自己）；
 * 能放是 null。拖动途中每次 dragover 都问，所以只查便宜的；别的问题留到落下时逐个报。
 */
export const whyNot = (item: MoveItem, dest: MoveDest, copy: boolean): string | null => {
    const from = containerOf(item);
    const same = from === dest.containerId;
    if (dest.beside && same && layerFolderOf(item) === dest.folder && dest.beside.key === orderKeyOfMove(item)) {
        return '';
    }
    if (!copy && !dest.beside && same && layerFolderOf(item) === dest.folder) {
        return '';
    }
    return hardProblem(item, dest, copy);
};

/** 不看「是不是放回原处」，只看这样东西能不能进那个地方。 */
const hardProblem = (item: MoveItem, dest: MoveDest, copy: boolean): string | null => {
    const same = containerOf(item) === dest.containerId;
    switch (item.kind) {
    case 'sprite':
        if (dest.containerId !== currentStageId()) {
            return i18nT('角色不能放进别的角色');
        }
        return holdProblem(dest.containerId, dest.folder, 'sprite');
    case 'costume':
    case 'sound':
        if (isModule(dest.containerId)) {
            return i18nT('模块里只放代码');
        }
        return holdProblem(dest.containerId, dest.folder, item.kind);
    case 'file': {
        if (!canEdit('edit.code')) {
            return i18nT('没有编辑文件的权限');
        }
        const file = getFileById(item.id);
        if (file?.kind === 'Extension' && (copy || placeIn(dest.containerId, dest.folder).owner)) {
            return copy ? i18nT('扩展文件不能复制') : i18nT('扩展文件只能放在根目录');
        }
        return null;
    }
    case 'folder':
        if (same && !copy && (dest.folder === item.path || isInside(dest.folder, item.path))) {
            return '';
        }
        return null;
    default:
        return null;
    }
};

/** Ctrl+D / 菜单的「复制」：在原地多一份（文件夹连里面的东西一起）。每一样各记一步撤销。 */
export const duplicateRows = async (keys: RowKey[]): Promise<void> => {
    for (const key of keys) {
        const item = moveItemOf(key);
        if (item) {
            await transfer([item], {containerId: containerOf(item), folder: layerFolderOf(item)}, true);
        }
    }
};

/* 跨容器的造型 / 声音 ------------------------------------------------------------ */

type AssetKind = 'costume' | 'sound';

const assetsOf = (targetId: string, kind: AssetKind): Any[] => {
    const target = targetById(targetId);
    return ((kind === 'costume' ? target?.sprite?.costumes : target?.sprite?.sounds) ?? []) as Any[];
};

/** 给另一个角色一份副本，放进它的 `folder`。返回副本的 id。 */
const shareAsset = async (
    from: string, kind: AssetKind, id: string, to: string, folder: string
): Promise<string> => {
    const index = assetsOf(from, kind).findIndex(one => one.id === id);
    const dest = engine.vm.runtime.getTargetById(to);
    if (index < 0 || !dest || !engine.vm.runtime.getTargetById(from)) {
        throw new Error(i18nT('此项无法直接移至其他角色'));
    }
    const before = new Set(assetsOf(to, kind).map(one => one.id));
    const wearing = kind === 'costume' ? dest.getCostumes()[dest.currentCostume]?.id : null;
    if (kind === 'costume') {
        await engine.vm.shareCostumeToTarget(index, to, from);
    } else {
        await engine.vm.shareSoundToTarget(index, to, from);
    }
    const made = assetsOf(to, kind).find(one => !before.has(one.id));
    if (!made) {
        throw new Error(i18nT('此项无法直接移至其他角色'));
    }
    // VM 的「把造型拖给别的角色」会让它换上新造型；这里是搬文件，目标角色穿着什么不该变
    if (wearing) {
        const at = dest.getCostumeIndexById(wearing);
        if (at >= 0 && at !== dest.currentCostume) {
            dest.setCostume(at);
        }
    }
    ensureFolder(to, folder);
    if (kind === 'costume') {
        engine.vm.setCostumeFolder(to, made.id, folder);
    } else {
        engine.vm.setSoundFolder(to, made.id, folder);
    }
    return made.id as string;
};

const removeAsset = (targetId: string, kind: AssetKind, id: string): boolean => {
    const target = targetById(targetId);
    const index = assetsOf(targetId, kind).findIndex(one => one.id === id);
    if (!target || index < 0) {
        return false;
    }
    if (kind === 'costume') {
        target.deleteCostume(index);
    } else {
        target.deleteSound(index);
    }
    return !assetsOf(targetId, kind).some(one => one.id === id);
};

/** 一样东西搬到另一个容器（或多出一份）：`a` 是原来的，`b` 是到了那边的。 */
interface Carried {
    kind: 'costume' | 'sound' | 'page';
    copy: boolean;
    a: {containerId: string; folder: string; id: string};
    b: {containerId: string; folder: string; id: string};
}

/** `from` 那里的东西弄一份到 `to`；`move` 为真就把原来的删掉。返回新 id。 */
const carry = async (
    kind: Carried['kind'], from: {containerId: string; id: string}, to: {containerId: string; folder: string},
    move: boolean
): Promise<string> => {
    if (kind === 'page') {
        const made = await copyPageTo(from.containerId, from.id, to.containerId, to.folder);
        if (move) {
            deletePage(from.containerId, from.id);
            forgetFile(from.containerId, from.id);
        }
        return made;
    }
    const made = await shareAsset(from.containerId, kind, from.id, to.containerId, to.folder);
    if (move && !removeAsset(from.containerId, kind, from.id)) {
        // 原来的删不掉：那边那份收回来，算没搬成
        removeAsset(to.containerId, kind, made);
        throw new Error(i18nT('此项无法直接移至其他角色'));
    }
    return made;
};

const discard = (kind: Carried['kind'], containerId: string, id: string): void => {
    if (kind === 'page') {
        deletePage(containerId, id);
        forgetFile(containerId, id);
    } else {
        removeAsset(containerId, kind, id);
    }
};

/* 搬 ------------------------------------------------------------------------- */

interface Ctx {
    copy: boolean;
    carried: Carried[];
    failed: {name: string; why: string}[];
    /** 目标容器里哪几类条目动了：搬完按显示顺序重排它们的数组。 */
    kinds: Set<ItemKind>;
    /** 动过的容器，按第一次碰到的先后（撤销时要把摆法放回去）。 */
    touch: (containerId: string) => void;
}

const asMove = (item: TreeItem): MoveItem => {
    if (item.kind === 'sprite') {
        return {kind: 'sprite', id: item.id};
    }
    if (item.kind === 'file') {
        return {kind: 'file', id: item.id};
    }
    return {kind: item.kind, targetId: item.targetId, id: item.id};
};

/** 搬一样东西，返回它在目标那一层的 key（没动 / 没搬成是 null）。出问题抛 Error，空消息 = 不用说。 */
const moveOne = async (item: MoveItem, dest: MoveDest, ctx: Ctx): Promise<string | null> => {
    const why = hardProblem(item, dest, ctx.copy);
    if (why !== null) {
        throw new Error(why);
    }
    const from = containerOf(item);
    const same = from === dest.containerId;
    const {copy} = ctx;
    ctx.touch(from);
    switch (item.kind) {
    case 'sprite': {
        let id = item.id;
        if (copy) {
            await duplicateSprite(id);
            // VM 把副本设成了编辑目标
            id = engine.vm.editingTarget?.id ?? id;
            if (id === item.id) {
                return null;
            }
        }
        moveItem('sprite', dest.containerId, id, dest.folder);
        ctx.kinds.add('sprite');
        return orderKeyOf({kind: 'sprite', id});
    }
    case 'costume':
    case 'sound': {
        ctx.kinds.add(item.kind);
        if (same && !copy) {
            moveItem(item.kind, from, item.id, dest.folder);
            return orderKeyOf(item);
        }
        // 搬走之前记下它原来在哪个文件夹：撤销要放回去
        const a = {containerId: from, folder: layerFolderOf(item), id: item.id};
        let made: string;
        if (same) {
            // 同一个角色里多一份：VM 的「复制」把副本放在原件后面
            const before = new Set(assetsOf(from, item.kind).map(one => one.id));
            await duplicateAsset(from, item.kind, assetsOf(from, item.kind).findIndex(one => one.id === item.id));
            made = assetsOf(from, item.kind).find(one => !before.has(one.id))?.id ?? '';
            if (!made) {
                return null;
            }
            moveItem(item.kind, from, made, dest.folder);
        } else {
            made = await carry(item.kind, {containerId: from, id: item.id}, dest, !copy);
        }
        ctx.carried.push({kind: item.kind, copy, a, b: {containerId: dest.containerId, folder: dest.folder, id: made}});
        return orderKeyOf({kind: item.kind, id: made});
    }
    case 'page': {
        ctx.kinds.add('page');
        if (same && !copy) {
            moveItem('page', from, item.id, dest.folder);
            return orderKeyOf(item);
        }
        const a = {containerId: from, folder: layerFolderOf(item), id: item.id};
        const made = await carry('page', a, dest, !copy);
        ctx.carried.push({kind: 'page', copy, a, b: {containerId: dest.containerId, folder: dest.folder, id: made}});
        return orderKeyOf({kind: 'page', id: made});
    }
    case 'file': {
        const file = getFileById(item.id);
        if (!file) {
            return null;
        }
        const place = placeIn(dest.containerId, dest.folder);
        if (copy) {
            const made = settleCopyName(duplicateFile(file, place));
            let snap = made.id;
            ensureFolder(dest.containerId, dest.folder);
            push({
                label: i18nT('复制 {name}', {name: file.fileName}),
                canRun: () => canEdit('edit.code'),
                undo: () => {
                    if (getFileById(snap)) {
                        deleteCodeFile(snap);
                    }
                },
                redo: () => {
                    const again = getFileById(file.id);
                    if (again) {
                        snap = settleCopyName(duplicateFile(again, place)).id;
                    }
                }
            });
            return orderKeyOf({kind: 'file', id: made.id});
        }
        if (!samePlace(file, place)) {
            // 剪切 / 拖过来的文件不改名：同一层（舞台下最外一层是两个来源合着显示的）有同名的就拦下
            const clash = checkNameAtLevel(file.name, file.dataFormat, currentFiles(), place, file.id);
            if (clash) {
                throw new Error(clash);
            }
            const was = {owner: file.owner, folder: file.folder};
            moveCodeFile(file.id, place);
            ensureFolder(dest.containerId, dest.folder);
            push({
                label: i18nT('移动 {name}', {name: file.fileName}),
                canRun: () => canEdit('edit.code'),
                undo: () => moveCodeFile(file.id, was),
                redo: () => moveCodeFile(file.id, place)
            });
        }
        return orderKeyOf({kind: 'file', id: file.id});
    }
    default: {
        // 文件夹
        const name = baseName(item.path);
        if (same && !copy) {
            const moved = moveFolder(from, item.path, dest.folder);
            if (moved === item.path && parentOf(item.path) !== dest.folder) {
                // moveFolder 自己说过原因了（舞台上不混放）
                throw new Error('');
            }
            remapOpenFolders(from, item.path, moved);
            for (const one of listItems(from)) {
                if (one.folder === moved || isInside(one.folder, moved)) {
                    ctx.kinds.add(one.kind);
                }
            }
            return folderOrderKey(moved);
        }
        // 跨容器（或多一份）：目标里建出同样的文件夹，里面的东西逐个搬
        const wanted = joinPath(dest.folder, name);
        const root = same || !listFolders(dest.containerId).includes(wanted) ?
            createFolder(dest.containerId, wanted) : wanted;
        for (const sub of listFolders(from)) {
            if (isInside(sub, item.path)) {
                ensureFolder(dest.containerId, joinPath(root, sub.slice(item.path.length + 1)));
            }
        }
        copyFolderStyles(from, item.path, dest.containerId, root);
        const inside = listItems(from).filter(one => !one.isRoot &&
            (one.folder === item.path || isInside(one.folder, item.path)));
        for (const one of inside) {
            const folder = one.folder === item.path ? root : joinPath(root, one.folder.slice(item.path.length + 1));
            const child = asMove(one);
            try {
                await moveOne(child, {containerId: dest.containerId, folder}, ctx);
            } catch (err) {
                ctx.failed.push({name: nameOf(child), why: (err as Error).message});
            }
        }
        if (isFolderOpen(from, item.path)) {
            setFolderOpen(dest.containerId, root, true);
        }
        if (!copy) {
            dropFolderIfEmpty(from, item.path);
        }
        return folderOrderKey(root);
    }
    }
};

/**
 * 把这些东西搬（或复制）到 `dest`。失败的留在原处，最后一条 toast 汇总。
 * @returns 实际到了目标那一层的 key
 */
export const transfer = async (items: MoveItem[], dest: MoveDest, copy: boolean): Promise<string[]> => {
    if (items.length === 0 || !targetById(dest.containerId)) {
        return [];
    }
    const before = new Map<string, Layout>();
    const after = new Map<string, Layout>();
    const touch = (containerId: string): void => {
        if (containerId && !before.has(containerId)) {
            before.set(containerId, captureLayout(containerId));
        }
    };
    touch(dest.containerId);
    const ctx: Ctx = {copy, carried: [], failed: [], kinds: new Set(), touch};
    const names = items.map(nameOf);
    const close = openBatch();
    // 撤销时最后做的一件事：各个容器摆回动手之前的样子
    push({
        label: '',
        undo: () => {
            for (const layout of before.values()) {
                restoreLayout(layout);
            }
        },
        redo: () => undefined
    });
    const keys: string[] = [];
    try {
        for (const item of items) {
            try {
                const key = await moveOne(item, {containerId: dest.containerId, folder: dest.folder}, ctx);
                if (key) {
                    keys.push(key);
                }
            } catch (err) {
                ctx.failed.push({name: nameOf(item), why: (err as Error).message});
            }
        }
        // 落在自己身上（多选里拖到其中一项旁边）就不排位置
        placeInLayer(dest.containerId, dest.folder, keys,
            dest.beside && !keys.includes(dest.beside.key) ? dest.beside : undefined);
        normalizeSequences(dest.containerId, ctx.kinds);
        for (const containerId of before.keys()) {
            after.set(containerId, captureLayout(containerId));
        }
        const carried = ctx.carried;
        if (carried.length > 0) {
            const say = (err: Error): void => {
                toast.warn(err.message);
            };
            push({
                label: '',
                undo: async () => {
                    for (const one of [...carried].reverse()) {
                        try {
                            if (one.copy) {
                                discard(one.kind, one.b.containerId, one.b.id);
                            } else {
                                const back = await carry(one.kind, one.b, one.a, true);
                                const layout = before.get(one.a.containerId);
                                if (layout) {
                                    renameInLayout(layout, one.kind, one.a.id, back);
                                }
                                one.a.id = back;
                            }
                        } catch (err) {
                            say(err as Error);
                        }
                    }
                },
                redo: async () => {
                    for (const one of carried) {
                        try {
                            const made = await carry(one.kind, one.a, one.b, !one.copy);
                            const layout = after.get(one.b.containerId);
                            if (layout) {
                                renameInLayout(layout, one.kind, one.b.id, made);
                            }
                            one.b.id = made;
                        } catch (err) {
                            say(err as Error);
                        }
                    }
                }
            });
        }
        // 重做时最后做的一件事：摆成搬完之后的样子
        push({
            label: '',
            undo: () => undefined,
            redo: () => {
                for (const layout of after.values()) {
                    restoreLayout(layout);
                }
            }
        });
    } finally {
        const what = names.length === 1 ? names[0] : i18nT('{n} 项', {n: names.length});
        // 什么都没动成就不留一步空的撤销
        close(copy ? i18nT('复制 {name}', {name: what}) : i18nT('移动 {name}', {name: what}),
            keys.length > 0 || ctx.carried.length > 0);
        notifyTreeChanged();
    }
    const failed = ctx.failed.filter(one => one.why);
    if (failed.length === 1 && items.length === 1 && failed[0].name === names[0]) {
        toast.warn(failed[0].why);
    } else if (failed.length > 0) {
        const list = failed.map(one => one.name).join('、');
        toast.warn(copy ?
            i18nT('{n} 项复制失败：{names}', {n: failed.length, names: list}) :
            i18nT('{n} 项移动失败：{names}', {n: failed.length, names: list}));
    }
    return keys;
};
