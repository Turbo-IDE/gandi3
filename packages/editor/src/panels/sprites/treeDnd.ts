import React, {useState} from 'react';
import {engine, targetById} from '@/vm/engine';
import type {TargetSummary} from '@/vm/useTargets';
import {
    isModuleName,
    moduleName,
    reorderSprite,
    setSpriteScenes
} from '@/vm/sprites';
import {isImageType, isSoundType, isVideoCostumeType} from '@/vm/upload';
import {uploadInto} from './uploadInto';
import {claim, fileLabel, getFile, isRootFile, scriptsOfFile} from '@/files/codeFiles';
import {baseName as folderBase, joinPath, holdProblem, moveFolder, moveItem, type TreeItem} from '@/vm/tree';
import {
    createFile,
    listFiles
} from '@/files/codeFiles';
import {
    AssetKind,
    copyAssetTo,
    listAssets,
    moveAsset,
    reorderAsset
} from '@/files/assets';
import {toast} from '@/ui/toast';
import {canEdit} from '@/collab/session';
import {
    checkName,
    createFile as createCodeFile,
    currentFiles,
    freeName,
    getFileById,
    placeLabel,
    readFileById,
    readFileBytes,
    ROOT_PLACE,
    type FilePlace,
    type GandiFile
} from '@/files/gandiFiles';
import {useInTarget} from '@/library/library';
import {
    assetMime,
    libEntryType,
    libraryDragInFlight,
    libType,
    readAssetDrop,
    readLibraryDrop,
    startAssetDrag,
    type LibPayload
} from '@/library/dnd';
import {movePages, recordCreated, revealPlace, transferCodes} from './treeOps';
import {createDropMarks} from './treeDropMarks';
import {isFolderOpen, remapOpenFolders, setFolderOpen} from './treeOpen';
import {currentStageId, dropMark, isStageId, placeIn, placeToContainer} from './treePlace';
import {containerOf, moveItemOf, orderKeyOfMove, transfer, whyNot, type MoveDest, type MoveItem} from './treeMove';
import {getSel, visibleRows, type RowKey} from './treeSelection';
import {folderOf as itemFolderOf, isInside as isInsidePath, layerKeys, parentOf} from '@/vm/tree';
import type {DragProps, RowDnd} from './TreeRows';
import {t as i18nT} from '@/i18n';
import type {Any, CodeApi, TreePayload} from './treeTypes';

/**
 * What is being dragged, as the drag events carry it.
 *
 * 造型 / 声音那份载荷是 `library/dnd.ts` 的（造型条、声音列表、这里，三处一个形状）；
 * 树自己的东西只有这个面板拖得动，所以留在这儿。
 */
export const TREE_MIME = 'application/x-gandi-tree';

/*
 * What is being carried, said in the type as well as in the payload.
 *
 * A drop target only learns what is over it when the drop happens: while the
 * drag is in flight the payload cannot be read, only the list of types.  So
 * the kind is put in a type of its own, and a row that cannot take a page
 * stays dark while a page goes past it instead of promising a drop it will
 * then refuse.  Types are lowercased by the browser, so they are written that
 * way here.
 */
export const treeType = (what: TreePayload['what']): string => `${TREE_MIME}-${what.toLowerCase()}`;

/*
 * 手上正拖着的积木页是谁的。
 *
 * 拖动途中读不到载荷，只有类型；可同一张页落在自己角色里是移动、落在别的角色上是复制，
 * 落点怎么亮、浮标写什么得在 dragover 时就知道。树里的拖动出不了这个窗口，记在模块里就够了。
 * 下一次拖动开始、这一次落下或结束时清掉；没有它（理论上不会）就当成同一个角色里的拖动。
 */
let pageFlight: {targetId: string; root: boolean} | null = null;

/*
 * 树里自己的拖动带着什么（新版角色栏）。
 *
 * 拖动途中读不到载荷，而落点怎么亮要知道拖的是谁、从哪来、一共几样；树里的拖动出不了这个窗口，
 * 所以记在模块里。类型里另放一个空标记：别处（资源库、造型条）拖来的没有它，上一次拖动留下的
 * 记录就不会被错当成这一次的。
 */
const FLIGHT_TYPE = `${TREE_MIME}-flight`;

interface Flight {
    items: MoveItem[];
    /** 里面有跨场景角色或模块：它们和普通角色之间的拖动有自己的含义，走旧规则。 */
    special: boolean;
}

let flight: Flight | null = null;

/** 一个落点（一行、展开区的空白、列表空白）在树里是什么。 */
export interface DropSpot {
    /** 这一行在哪一层、在那一层的手动顺序里叫什么；没有 = 不能排在它旁边（舞台标题栏、空白处）。 */
    layer?: {containerId: string; folder: string; key: string};
    /** 容器行 / 文件夹行：落在中间是放进哪儿。 */
    holds?: {containerId: string; folder: string};
    /** 现在能不能排序（搜索过滤着的时候不能：看到的不是完整的一层）。 */
    sortable: boolean;
    /** 展开区里没有行认领的地方。 */
    block?: boolean;
    /** 列表空白处。 */
    blank?: boolean;
    /** 跨场景角色 / 模块的行。 */
    special?: boolean;
    /** 这一行在树里的深度（插入线按目标层级缩进）；列表空白处是 0。 */
    depth?: number;
    /** 容器行此刻展开着：下边缘 = 放进去排在第一个子项之前，而不是排到它（和它的整棵子树）后面。 */
    open?: boolean;
    /** 展开容器子树末尾的那条缝：只有一个意思，排在 `layer.key` 之后。 */
    edge?: 'after';
}

/** 新版角色栏里画「排在舞台根最后」那条线的元素（Tree 的末尾）。 */
const END_SELECTOR = '.sp2-end';

/** 一样东西现在所在的文件夹（文件夹说的是它自己的路径之外的上一级，这里只给条目用）。 */
const folderOfMove = (item: MoveItem): string => {
    if (item.kind === 'folder') {
        return item.path;
    }
    if (item.kind === 'sprite') {
        return itemFolderOf('sprite', item.id, item.id);
    }
    return item.kind === 'file' ? itemFolderOf('file', '', item.id) : itemFolderOf(item.kind, item.targetId, item.id);
};

/**
 * 「放进这一层的最前 / 最后」翻成「排在谁的前 / 后」：这一层此刻画出来的第一项 / 最后一项。
 * 手上正搬走的那几项不算（它们就要离开原位了；复制时原件留着，照算）。这一层没有别的东西就不用排。
 */
const anchorAt = (
    dest: {containerId: string; folder: string}, end: 'first' | 'last', items: MoveItem[], copy: boolean
): MoveDest['beside'] => {
    const moving = new Set(copy ? [] : items
        .filter(item => containerOf(item) === dest.containerId &&
            (item.kind === 'folder' ? parentOf(item.path) : folderOfMove(item)) === dest.folder)
        .map(orderKeyOfMove));
    const keys = layerKeys(dest.containerId, dest.folder).filter(key => !moving.has(key));
    if (keys.length === 0) {
        return undefined;
    }
    return end === 'first' ? {key: keys[0], side: 'before'} : {key: keys[keys.length - 1], side: 'after'};
};

export const startTreeDrag = (e: React.DragEvent, payload: TreePayload, extraTypes: string[] = []): void => {
    pageFlight = null;
    // 舞台是树的根，不在任何顺序里，拖起来没有落点：直接不让它拖。
    if (payload.what === 'sprite' && engine.vm.runtime.getTargetById(payload.targetId)?.isStage) {
        e.preventDefault();
        return;
    }
    e.dataTransfer.setData(TREE_MIME, JSON.stringify(payload));
    e.dataTransfer.setData(treeType(payload.what), '1');
    for (const type of extraTypes) {
        e.dataTransfer.setData(type, '1');
    }
    e.dataTransfer.effectAllowed = 'copyMove';
};

/**
 * 拖动时手上那一小块：文件名 + 数量徽标。
 *
 * 必须在 dragstart 里同步建好、挂进 DOM（浏览器当场截图），下一拍再摘掉。
 */
const setCodeDragImage = (e: React.DragEvent, name: string, count: number): void => {
    const el = document.createElement('div');
    el.className = 'sx-dragimg';
    const label = document.createElement('span');
    label.textContent = name;
    el.appendChild(label);
    if (count > 1) {
        const badge = document.createElement('b');
        badge.textContent = String(count);
        el.appendChild(badge);
    }
    document.body.appendChild(el);
    e.dataTransfer.setDragImage(el, 14, 14);
    window.setTimeout(() => el.remove(), 0);
};

export const read = <T, >(e: React.DragEvent, mime: string): T | null => {
    const raw = e.dataTransfer.getData(mime);
    if (!raw) {
        return null;
    }
    try {
        return JSON.parse(raw) as T;
    } catch {
        return null;
    }
};

/*
 * Which part of a row the pointer is over.
 *
 * Near the top or the bottom it means "put it here, between these two";
 * in the middle of something that can hold things it means "put it in
 * there".  A row that holds nothing -- a costume, a page -- has no middle:
 * it is one half or the other.
 */
export const dropSide = (e: React.DragEvent, canHold: boolean): 'before' | 'after' | 'into' => {
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const at = e.clientY - box.top;
    if (canHold) {
        if (at < box.height * 0.3) {
            return 'before';
        }
        return at > box.height * 0.7 ? 'after' : 'into';
    }
    return at < box.height / 2 ? 'before' : 'after';
};

/** 从系统里拖进来的文件（不是树里、资源库里自己的拖动）。 */
export const isFileDrag = (e: React.DragEvent): boolean => e.dataTransfer.types.includes('Files');

export {hintsInline} from './treeDropMarks';

/**
 * 拖放要用的面板上下文。落点的高亮（`marks`）是 hook 自己的，不在这里。
 */
export interface DndCtx {
    targets: TargetSummary[];
    code: CodeApi;
    isShared: (target: TargetSummary) => boolean;
    /** 展开容器和里面的文件夹：落下、上传、挪进去之后东西得看得见（内部会重画面板）。 */
    reveal: (containerId: string, folder?: string) => void;
    /** 「跨场景」那一组展开：它的开关是面板模块里的一个变量。 */
    openSharedGroup: () => void;
    /** 让面板重画一次（展开表是模块级的 Set，改了它 React 不知道）。 */
    redraw: () => void;
    /** 角色此刻是不是展开着（悬停自动展开前问一句，已经开着就不重画）。 */
    isSpriteOpen: (targetId: string) => boolean;
    /** 树里此刻选中的代码文件 id（多选，T4 接）；拖起其中一个就带上全部。 */
    codeSelection?: () => string[];
    /** 树里此刻选中的、属于这个角色的积木页 id（不含主积木页）；拖起其中一张就带上全部。 */
    pageSelection?: (targetId: string) => string[];
}

/**
 * 角色栏的拖放：一整套 dragover / drop 处理，加上落点高亮的状态。
 *
 * 返回的处理函数原样挂在行上；`marks` 管落点高亮（见 treeDropMarks.ts：行上的 `data-drop`
 * 是标记串，`sprite:<id>`、`page#<id>|before` …），不触发渲染。
 */
export const useTreeDnd = (ctx: DndCtx) => {
    const {
        targets, isShared, reveal, openSharedGroup, redraw,
        isSpriteOpen, codeSelection, pageSelection
    } = ctx;

    /*
     * 落点高亮（含行尾浮标）：直接改 DOM 的 class，不是 state —— dragover 期间不重渲染面板。
     * 用法见 treeDropMarks.ts：行靠 `data-drop` 属性被找到，没有就用事件所在的那一行。
     */
    const [marks] = useState(createDropMarks);

    /*
     * One drag layer for the whole explorer.
     *
     * Everything in the tree can be picked up -- a sprite, a page, a costume, a
     * sound -- and what a drop means is decided by what is being carried and
     * what it lands on: a costume onto a folder is a move, onto another sprite
     * is a copy, a page onto a folder is a filing, a sprite onto a sprite
     * folder is a rename.  The payloads travel in the same shape the costume
     * and sound lists already use, so a costume can be dragged from one of
     * those into a folder here and the other way about.
     */
    const beginAssetDrag = (
        e: React.DragEvent, targetId: string, what: {kind: AssetKind; index: number}
    ): void => {
        const asset = listAssets(targetId, what.kind)[what.index];
        // 载荷（还有「什么种类」那个空标记类型）由 library/dnd.ts 写，造型条和声音
        // 列表用的是同一支笔 —— 三处形状一致，才能互相拖。
        startAssetDrag(e, {
            kind: what.kind,
            fromTargetId: targetId,
            index: what.index,
            name: asset ? asset.name : ''
        });
        e.dataTransfer.effectAllowed = 'copyMove';
    };

    const rowOf = (e: React.DragEvent): Element => e.currentTarget as Element;

    const allow = (
        e: React.DragEvent, mark: string, mime: string, effect: 'move' | 'copy' = 'move'
    ): void => {
        if (!e.dataTransfer.types.includes(mime)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = effect;
        // 树里自己的拖放没有浮标。
        marks.set(mark, {fallback: rowOf(e)});
    };

    /**
     * 资源库的东西拖过来：接 `types` 里列的那几种，落点亮起来并挂上浮标。
     *
     * 加引用 / 新建角色都是复制不是移动，光标画成加号。拖动途中读不到载荷（浏览器
     * 只给类型），所以浮标上写不出条目的名字，只能说要做什么。
     */
    const allowLibrary = (
        e: React.DragEvent, mark: string, types: ('image' | 'sound')[], hint: string
    ): void => {
        const hit = types.some(t => e.dataTransfer.types.includes(libType(t)));
        if (!hit) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        marks.set(mark, {fallback: rowOf(e), hint});
    };

    /** 系统文件拖过来：落点亮起来、挂上浮标，光标是加号。 */
    const allowFiles = (e: React.DragEvent, mark: string, hint: string): void => {
        if (!isFileDrag(e)) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        marks.set(mark, {fallback: rowOf(e), hint});
    };

    /**
     * 系统文件落在容器 `containerId` 里会变成什么，浮标上的那句话。
     *
     * 拖动途中浏览器只给每个文件的类型，名字要到落下才有：全是图片 / 全是声音才说得具体，
     * 混着的、认不出类型的（.sprite3、没有类型的）用通用的一句。模块只放代码，一律通用。
     */
    const fileHint = (e: React.DragEvent, containerId: string): string => {
        // 编辑场景可以是休眠的，它的角色不在 runtime.targets 里
        const target = targetById(containerId);
        const types = [...(e.dataTransfer.items ?? [])].filter(item => item.kind === 'file').map(item => item.type);
        if (types.length > 0 && !isModuleName(String(target?.getName?.() ?? ''))) {
            if (types.every(type => isImageType(type) || isVideoCostumeType(type))) {
                return !target || target.isStage ? i18nT('添加为背景') : i18nT('添加为造型');
            }
            if (types.every(isSoundType)) {
                return i18nT('添加为声音');
            }
        }
        return i18nT('上传到这里');
    };

    /** 系统文件落进容器的文件夹：交给统一上传入口（按类型分流，见 uploadInto）。 */
    const uploadFiles = (files: File[], containerId: string, folder: string): void => {
        void uploadInto(files, {containerId, folder}, {reveal})
            .catch((err: Error) => toast.error(err.message));
    };

    /**
     * 库里的东西落下会「加到」谁、落进哪个文件夹、一共几条。
     *
     * 拖动途中读不到载荷，条目名和条数从 dnd 记的在途载荷拿。多选时不写名字 —— 手上
     * 那条只是其中一条，写出来反而像只加它一个。
     */
    const addToHintNamed = (isStage: boolean, name: string, folder?: string): string => {
        const flight = libraryDragInFlight();
        const many = flight ? flight.entryIds.length : 1;
        const who = isStage ? i18nT('舞台') : name;
        const parts = [
            many === 1 && flight?.name ? i18nT('「{name}」加到 {who}', {name: flight.name, who}) : i18nT('加到 {who}', {who})
        ];
        if (folder) {
            parts.push(folderBase(folder));
        }
        if (many > 1) {
            parts.push(i18nT('{many} 项', {many}));
        }
        return parts.join(' · ');
    };
    /** 浮标里怎么叫一个容器：舞台叫「舞台」，模块不带前缀。 */
    const containerName = (targetId: string): string => {
        const target = engine.vm.runtime.getTargetById(targetId);
        const name = String(target?.getName?.() ?? '');
        return target?.isStage ? i18nT('舞台') : (isModuleName(name) ? moduleName(name) : name);
    };

    /** 手上的积木页落在这个容器里算不算「同一个角色里挪位置」（否则是复制给别的角色）。 */
    const pageStaysIn = (containerId: string): boolean => !pageFlight || pageFlight.targetId === containerId;

    /**
     * 积木页拖到了容器 `containerId` 的某个落点上：认领这次 dragover，亮 `mark` 那一处。
     *
     * 同一个角色里是移动，不挂浮标（和树里别的拖动一样）；别的角色上是复制，浮标写「复制到 X」。
     * @returns 手上是不是积木页（是就已经处理完，调用方不用再往下认）
     */
    const overPage = (
        e: React.DragEvent, containerId: string, mark: string, block?: Element | null
    ): boolean => {
        if (!e.dataTransfer.types.includes(treeType('page'))) {
            return false;
        }
        e.preventDefault();
        e.stopPropagation();
        const stays = pageStaysIn(containerId);
        e.dataTransfer.dropEffect = stays ? 'move' : 'copy';
        marks.set(`${mark}${stays ? '' : '+copy'}`, {
            fallback: rowOf(e),
            hint: stays ? undefined : i18nT('复制到 {where}', {where: containerName(containerId)}),
            block
        });
        return true;
    };

    /** 展开后的造型 / 声音分支行只有 targetId：名字从 VM 拿。 */
    const addToHintById = (targetId: string, folder?: string): string => {
        const target = engine.vm.runtime.getTargetById(targetId);
        const name = String(target?.getName?.() ?? '');
        return addToHintNamed(
            Boolean(target?.isStage),
            isModuleName(name) ? moduleName(name) : name,
            folder
        );
    };

    /**
     * 库条目落进某个角色的某一类：给它一个引用（共用，不是副本）。
     *
     * `folder` 是松手那一行所在的文件夹，`at` 是插在第几个之前 —— 条目行的插入线就是
     * 靠它落到位的。VM 的 useIn 只往末尾加，所以先加、再改名进文件夹（改名不动顺序）、
     * 再挪到位；一次落多条时后一条排在前一条后面，保持库里选中的顺序。
     */
    const useLibraryIn = async (
        lib: LibPayload, targetId: string, kind: AssetKind, folder: string, at: number | null
    ): Promise<void> => {
        const want = kind === 'costume' ? 'image' : 'sound';
        let to = at;
        let added = 0;
        for (const id of lib.entryIds) {
            if (libEntryType(lib, id) !== want) {
                continue;
            }
            const made = await useInTarget(id, targetId);
            if (!made) {
                continue;
            }
            added += 1;
            if (folder) {
                moveAsset(targetId, kind, made.index, folder);
            }
            if (to !== null) {
                reorderAsset(targetId, kind, made.index, to);
                to += 1;
            }
        }
        if (added > 0) {
            // 加完了得看得见：展开落进去的那个文件夹。
            reveal(targetId, folder);
        }
    };

    /**
     * 资源库的条目落在展开后的造型 / 声音分支上（分类行、文件夹行、某一格旁边）：直觉是
     * 「加给这个角色的这一类」，就加给它（同类才收），并且落在松手的那个位置上。不接的话
     * dragover 会冒到列表根上，变成「新建角色」。返回 true 表示这次落下已经处理完。
     */
    const dropLibraryOnBranch = (
        e: React.DragEvent, toTargetId: string, kind: AssetKind, folder: string,
        at: number | null = null
    ): boolean => {
        const lib = readLibraryDrop(e);
        if (!lib) {
            return false;
        }
        marks.clear();
        void useLibraryIn(lib, toTargetId, kind, folder, at);
        return true;
    };
    /** 分支行的 dragover：只接和这个分支同类的库条目，浮标说加给谁、落进哪。 */
    const allowLibraryOnBranch = (
        e: React.DragEvent, mark: string, targetId: string, kind: AssetKind, folder: string
    ): void => allowLibrary(
        e, mark, [kind === 'costume' ? 'image' : 'sound'], addToHintById(targetId, folder)
    );

    /**
     * A costume or sound dropped between two others: same folder, new order.
     *
     * Moving it and ordering it are one action: it takes the folder of the row
     * it was dropped beside, and the place in the sprite's list that row has.
     */
    const dropAssetBeside = (
        e: React.DragEvent, toTargetId: string, kind: AssetKind,
        neighbour: {index: number; folder: string}, side: 'before' | 'after'
    ): void => {
        // 树里的代码文件不归造型 / 声音：别吞掉，让落下冒到展开块去（落进这个角色）。
        if (e.dataTransfer.types.includes(treeType('code'))) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        marks.clear();
        if (isFileDrag(e)) {
            uploadFiles([...e.dataTransfer.files], toTargetId, neighbour.folder);
            return;
        }
        const to = side === 'before' ? neighbour.index : neighbour.index + 1;
        // 库条目落在两格之间：进这一格所在的文件夹，插在插入线画的地方。
        if (dropLibraryOnBranch(e, toTargetId, kind, neighbour.folder, to)) {
            return;
        }
        const payload = readAssetDrop(e);
        if (!payload || payload.kind !== kind) {
            return;
        }
        if (payload.fromTargetId === toTargetId) {
            moveAsset(toTargetId, kind, payload.index, neighbour.folder);
            // The move renames rather than reorders, so the index is unchanged.
            reorderAsset(toTargetId, kind, payload.index,
                payload.index < to ? to - 1 : to);
            return;
        }
        copyAssetTo(payload.fromTargetId, kind, payload.index, toTargetId, neighbour.folder)
            .then(() => {
                const last = listAssets(toTargetId, kind).length - 1;
                reorderAsset(toTargetId, kind, last, to);
            })
            .catch((err: Error) => toast.error(err.message));
    };

    /** 载荷里的积木页：多选里拖起一张就是选中的那几张，否则只有它自己。 */
    const pagesOf = (tree: TreePayload): string[] =>
        (tree.pages?.length ? tree.pages : (tree.fileId ? [tree.fileId] : []));

    /**
     * 积木页落进容器的一个文件夹（空串 = 容器的根）。同一个角色里是移动（可以同时排到 `beside`
     * 那一页的前 / 后），别的角色那儿来的是复制一份进这个文件夹。返回 true 表示手上是积木页、已经处理完。
     */
    const dropPage = (
        e: React.DragEvent, containerId: string, folder: string,
        beside?: {id: string; side: 'before' | 'after'}
    ): boolean => {
        if (!e.dataTransfer.types.includes(treeType('page'))) {
            return false;
        }
        e.preventDefault();
        e.stopPropagation();
        marks.clear();
        pageFlight = null;
        const tree = read<TreePayload>(e, TREE_MIME);
        const ids = tree && tree.what === 'page' ? pagesOf(tree) : [];
        if (!tree || ids.length === 0) {
            return true;
        }
        if (tree.targetId !== containerId) {
            for (const id of ids) {
                copyPageToSprite(tree.targetId, id, containerId, folder);
            }
            return true;
        }
        if (movePages(containerId, ids, folder, beside).length > 0) {
            reveal(containerId, folder);
        }
        return true;
    };

    /** 角色放进舞台级的文件夹；那里放着舞台的背景或声音就不放、说明原因。返回放成了没有。 */
    const moveSpriteTo = (spriteId: string, folder: string): boolean => {
        try {
            moveItem('sprite', stageIdOf(), spriteId, folder);
            return true;
        } catch (err) {
            toast.warn((err as Error).message);
            return false;
        }
    };

    /** A sprite dropped between two others. */
    const dropSpriteBeside = (
        e: React.DragEvent, neighbour: TargetSummary, side: 'before' | 'after'
    ): void => {
        e.preventDefault();
        e.stopPropagation();
        marks.clear();
        const tree = read<TreePayload>(e, TREE_MIME);
        if (!tree || tree.what !== 'sprite' || tree.targetId === neighbour.id) {
            return;
        }
        const moved = targets.find(t => t.id === tree.targetId);
        if (!moved) {
            return;
        }
        /*
         * 「跨场景」那一组的边界就是名单的边界：普通角色放到跨场景角色旁边 = 设为
         * 跨场景（那一组不排序，名单一改它自己就到了）；跨场景角色放到普通角色旁边
         * = 变回单场景，然后照常进文件夹、排位置。模块不动。
         */
        if (!isModuleName(moved.name) && !isModuleName(neighbour.name)) {
            if (isShared(neighbour)) {
                if (!isShared(moved)) {
                    setSpriteScenes(moved.id, '*');
                }
                return;
            }
            if (isShared(moved)) {
                setSpriteScenes(moved.id, null);
            }
        }
        // Dropped beside a sprite in a folder, it joins that folder.
        if (!isModuleName(moved.name)) {
            if (neighbour.folder !== moved.folder && !moveSpriteTo(tree.targetId, neighbour.folder)) {
                return;
            }
        }
        if (side === 'before') {
            reorderSprite(tree.targetId, neighbour.id);
        } else {
            const list = targets.filter(t => !t.isStage);
            const at = list.findIndex(t => t.id === neighbour.id);
            reorderSprite(tree.targetId, list[at + 1]?.id ?? null);
        }
    };

    /** A sprite dropped on a sprite folder, or on the space outside them. */
    const dropSpriteInFolder = (e: React.DragEvent, folder: string): void => {
        e.preventDefault();
        e.stopPropagation();
        marks.clear();
        const tree = read<TreePayload>(e, TREE_MIME);
        if (!tree || tree.what !== 'sprite') {
            return;
        }
        const moved = targets.find(t => t.id === tree.targetId);
        if (!moved || moved.isStage || isModuleName(moved.name)) {
            return;
        }
        // 从「跨场景」那一组拖出来 = 变回单场景角色；文件夹照常进。
        if (isShared(moved)) {
            setSpriteScenes(moved.id, null);
        }
        if (folder !== moved.folder && !moveSpriteTo(tree.targetId, folder)) {
            return;
        }
        reveal(stageIdOf(), folder);
    };

    /** 角色拖到「跨场景」那一组的标题上：设为跨场景，进所有场景。 */
    const dropSpriteInShared = (e: React.DragEvent): void => {
        e.preventDefault();
        e.stopPropagation();
        marks.clear();
        const tree = read<TreePayload>(e, TREE_MIME);
        if (!tree || tree.what !== 'sprite') {
            return;
        }
        const moved = targets.find(t => t.id === tree.targetId);
        if (!moved || isModuleName(moved.name) || moved.sceneSet === '*') {
            return;
        }
        if (setSpriteScenes(moved.id, '*')) {
            openSharedGroup();
            redraw();
        }
    };

    /*
     * 舞台是唯一的根：根目录文件（owner 空）和舞台名下文件都直接显示在舞台行下面，
     * 所以「落在舞台行 / 空白处」一律是放进根目录位置。调用方仍可以传 {owner: 舞台id, folder: ''}，
     * 这里统一折成 ROOT_PLACE。
     */
    const stageIdOf = (): string => targets.find(t => t.isStage)?.id ?? '';
    const isStageTop = (place: FilePlace): boolean =>
        Boolean(place.owner) && !place.folder && place.owner === stageIdOf();
    const asPlace = (place: FilePlace): FilePlace => (isStageTop(place) ? ROOT_PLACE : place);

    /** 一个位置在树里的高亮标记（和行上的 `data-drop` 一致）；根目录 = 舞台行。 */
    const placeMark = (place: FilePlace): string => {
        const at = placeToContainer(place);
        return at.containerId ? dropMark(at.containerId, at.folder) : 'group:';
    };

    /** 提示里的位置名：根目录叫「舞台」。 */
    const whereOf = (place: FilePlace): string => (place.owner ? placeLabel(place) : i18nT('舞台'));

    /*
     * 落下 / 复制若干代码文件：逐个挪或复制、失败的汇总、成功的记成一步撤销 —— 都在 treeOps 里，
     * 粘贴、菜单的「移动到…」走同一份。
     */
    const dropCodes = (ids: string[], to: FilePlace, copy: boolean): void => {
        const place = asPlace(to);
        if (place.owner) {
            transferCodes(ids, place, copy);
            return;
        }
        /*
         * 根目录文件与舞台名下文件显示在同一层，重名要两边一起看：把舞台名下的文件当成
         * 根目录的来查（只在这里组合，gandiFiles 的重名规则仍是「同一个位置」）。
         */
        const stage = stageIdOf();
        const view: GandiFile[] = currentFiles().map(
            f => (f.owner === stage && !f.folder ? {...f, owner: ''} : f)
        );
        const pass: string[] = [];
        const clashed: GandiFile[] = [];
        const mine: GandiFile[] = [];
        for (const id of ids) {
            const file = getFileById(id);
            if (!file) {
                continue;
            }
            if (copy) {
                // 副本名按「两边合起来」取空位；和只看根目录取到的不同，才自己建（其余走原路）。
                const wanted = freeName(file.name, file.dataFormat, view, ROOT_PLACE);
                const real = freeName(file.name, file.dataFormat, currentFiles(), ROOT_PLACE);
                if (wanted !== real && file.kind !== 'Extension') {
                    mine.push(file);
                } else {
                    pass.push(id);
                }
            } else if (checkName(file.name, file.dataFormat, view, ROOT_PLACE, file.id)) {
                clashed.push(file);
            } else {
                pass.push(id);
            }
        }
        if (pass.length > 0) {
            transferCodes(pass, place, copy);
        }
        if (mine.length > 0) {
            const made: string[] = [];
            try {
                for (const file of mine) {
                    const name = freeName(file.name, file.dataFormat, view, ROOT_PLACE);
                    const body = readFileBytes(file.id) ?? readFileById(file.id);
                    const created = createCodeFile(name, file.kind, body, ROOT_PLACE, file.dataFormat);
                    made.push(created.id);
                    view.push({...created, owner: ''});
                }
            } catch (err) {
                toast.warn((err as Error).message);
            }
            if (made.length > 0) {
                revealPlace(place);
                recordCreated(i18nT('复制 {name}', {
                    name: mine.length === 1 ? mine[0].fileName : i18nT('{n} 项', {n: made.length})
                }), made);
            }
        }
        if (clashed.length === 1) {
            toast.warn(i18nT('已存在同名文件'));
        } else if (clashed.length > 1) {
            toast.warn(i18nT('{n} 项移动失败：{names}', {
                n: clashed.length, names: clashed.map(f => f.fileName).join('、')
            }));
        }
    };

    /**
     * 落在「放得下代码文件」的地方：文本文件的拖动是挪位置（按住 Alt / Ctrl 是复制），
     * 系统里拖进来的文件是上传。返回 true 表示这一下被它处理了，调用方不用再往下走。
     */
    const dropCode = (e: React.DragEvent, raw: FilePlace): boolean => {
        const place = asPlace(raw);
        // 系统文件不全是代码文件（图片是造型、音频是声音），所以排在权限检查前面；代码文件那一部分的权限上传时再查
        if (isFileDrag(e)) {
            e.preventDefault();
            e.stopPropagation();
            marks.clear();
            const at = placeToContainer(place);
            uploadFiles([...e.dataTransfer.files], at.containerId, at.folder);
            return true;
        }
        if (!canEdit('edit.code')) {
            return false;
        }
        const tree = read<TreePayload>(e, TREE_MIME);
        if (tree && tree.what === 'code' && (tree.fileId || tree.codes?.length)) {
            e.preventDefault();
            e.stopPropagation();
            marks.clear();
            dropCodes(tree.codes?.length ? tree.codes : [tree.fileId as string], place,
                e.altKey || e.ctrlKey);
            return true;
        }
        return false;
    };

    /**
     * 树里的代码文件拖过来了：认领、说明落到哪，没有权限就说没有权限。
     *
     * 拖动途中读不到载荷，只能凭类型认；只认树里的文件，不管系统文件。
     * `block`：落在展开区里没有行认领的地方 —— 整块展开区描边；
     * `blank`：列表空白处，落进舞台（根目录）。
     */
    const overCode = (
        e: React.DragEvent, raw: FilePlace, o: {block?: boolean; blank?: boolean} = {}
    ): boolean => {
        const place = asPlace(raw);
        if (!e.dataTransfer.types.includes(treeType('code'))) {
            return false;
        }
        e.preventDefault();
        e.stopPropagation();
        if (!canEdit('edit.code')) {
            // 装死不如说清楚：光标画成禁止，底边写一句原因。
            e.dataTransfer.dropEffect = 'none';
            marks.float('noperm', i18nT('没有编辑文件的权限'));
            return true;
        }
        const copy = e.altKey || e.ctrlKey;
        e.dataTransfer.dropEffect = copy ? 'copy' : 'move';
        const where = whereOf(place);
        const row = rowOf(e);
        if (o.blank) {
            marks.set(`group:${copy ? '+copy' : ''}`, {
                el: row, hint: copy ? i18nT('复制到 {where}', {where}) : i18nT('移到舞台')
            });
            return true;
        }
        const branch = o.block ? row.closest('.sx-branch') : null;
        marks.set(`${placeMark(place)}${o.block ? '+block' : ''}${copy ? '+copy' : ''}`, {
            fallback: row,
            hint: copy ? i18nT('复制到 {where}', {where}) : (place.owner ? undefined : i18nT('移到舞台')),
            block: branch
        });
        return true;
    };

    /** 文本文件的拖动或系统文件落在一个位置上时，这一行亮起来。 */
    const allowCode = (e: React.DragEvent, raw: FilePlace): void => {
        if (overCode(e, raw)) {
            return;
        }
        // 系统文件：落在哪就传到哪（舞台行 / 根目录文件行 = 舞台），浮标说它会变成什么
        allowFiles(e, placeMark(raw), fileHint(e, placeToContainer(asPlace(raw)).containerId));
    };

    /** 角色拖到舞台行 = 移出文件夹（和拖到空白处一样）。舞台行的 dragover 里调。 */
    const allowStage = (e: React.DragEvent, stageId: string): void => {
        if (!e.dataTransfer.types.includes(treeType('sprite'))) {
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        marks.set(`sprite:${stageId}`, {fallback: rowOf(e), hint: i18nT('移出文件夹')});
    };

    /** 拖起一个代码文件：载荷里带着全部选中的同类成员，拖影是「文件名 + 数量」。 */
    const beginCodeDrag = (e: React.DragEvent, file: GandiFile): void => {
        const picked = codeSelection ? codeSelection() : [];
        const codes = picked.length > 1 && picked.includes(file.id) ? picked : undefined;
        startTreeDrag(e, {
            what: 'code', targetId: file.owner, fileId: file.id, ...(codes ? {codes} : {})
        });
        setCodeDragImage(e, file.fileName, codes ? codes.length : 1);
    };

    /** 拖起一张积木页：多选里的同角色积木页一起带走，拖影是「页名 + 数量」。 */
    const beginPageDrag = (e: React.DragEvent, item: TreeItem): void => {
        const root = isRootFile(item.targetId, item.id);
        const picked = !root && pageSelection ? pageSelection(item.targetId) : [];
        const pages = picked.length > 1 && picked.includes(item.id) ? picked : undefined;
        startTreeDrag(e, {what: 'page', targetId: item.targetId, fileId: item.id, ...(pages ? {pages} : {})});
        // startTreeDrag 先清了上一次的；这一次的在它之后记。
        pageFlight = {targetId: item.targetId, root};
        setCodeDragImage(e, item.name || fileLabel(item.targetId, item.id), pages ? pages.length : 1);
    };

    /**
     * 展开块兜底：落在一个角色的展开区里、没有哪一行认领的地方（缩进、造型 / 声音分类行……）
     * 就是落进这个角色。行自己认领了的拖动不会冒泡到这里。
     */
    const branchOver = (e: React.DragEvent, owner: string): void => {
        // 积木页落在展开区的空白处 = 放回这个角色的根（别的角色的页 = 复制给它）
        if (overPage(e, owner, `${dropMark(owner, '')}+block`, rowOf(e).closest('.sx-branch'))) {
            return;
        }
        if (overCode(e, {owner, folder: ''}, {block: true}) || !isFileDrag(e)) {
            return;
        }
        // 系统文件落在展开区的空白处 = 传给这个角色；不认领的话会冒到列表上，变成传给舞台
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'copy';
        marks.set(`${dropMark(owner, '')}+block`, {
            fallback: rowOf(e), hint: fileHint(e, owner), block: rowOf(e).closest('.sx-branch')
        });
    };
    const branchDrop = (e: React.DragEvent, owner: string): void => {
        if (dropPage(e, owner, '')) {
            return;
        }
        dropCode(e, {owner, folder: ''});
    };

    /** 悬停 600ms 自动展开折叠的角色。 */
    const armSprite = (targetId: string): void => marks.arm(`sprite:${targetId}`, () => {
        if (!isSpriteOpen(targetId)) {
            reveal(targetId);
        }
    });
    /** 悬停 600ms 自动展开折叠的文件夹。 */
    const armFolder = (containerId: string, path: string): void =>
        marks.arm(dropMark(containerId, path), () => {
            if (!isFolderOpen(containerId, path)) {
                setFolderOpen(containerId, path, true);
                redraw();
            }
        });

    /**
     * 「落进容器 `containerId` 的 `folder` 文件夹」的 dragover：容器行（folder 是空串）、文件夹行、
     * 还有各种条目行里「不是同类、只能落进它所在的文件夹」的那些拖动都走这里。
     * 认的东西：积木页、造型 / 声音、文件夹、代码文件和系统文件、资源库条目，舞台级的还有角色。
     */
    const overInto = (e: React.DragEvent, containerId: string, folder: string): void => {
        const mark = dropMark(containerId, folder);
        // 舞台这一层：放角色的文件夹不收背景 / 声音，放着背景 / 声音的不收角色。这一行不亮，光标画成禁止，底边说原因。
        if (refuseHere(e, containerId, folder)) {
            return;
        }
        // 积木页：同一个角色里随便放（任何文件夹、角色的根），别的角色上是复制
        if (overPage(e, containerId, mark)) {
            return;
        }
        allowCode(e, placeIn(containerId, folder));
        allow(e, mark, assetMime('costume'));
        allow(e, mark, assetMime('sound'));
        allow(e, mark, treeType('folder'));
        if (isStageId(containerId)) {
            allow(e, mark, treeType('sprite'));
        }
        allowLibrary(e, mark, ['image', 'sound'], addToHintById(containerId, folder));
    };

    /**
     * 手上拖着的东西这个文件夹不收（vm/tree 的 holdProblem）：认领这次 dragover、画成禁止、挂上原因。
     * 拖动途中只读得到类型，所以按类型判：造型 / 声音（树里的、资源库的）算一类，角色算一类。
     */
    const refuseHere = (e: React.DragEvent, containerId: string, folder: string): boolean => {
        if (!folder || !isStageId(containerId)) {
            return false;
        }
        const types = e.dataTransfer.types;
        const carriesAsset = types.includes(assetMime('costume')) || types.includes(assetMime('sound')) ||
            types.includes(libType('image')) || types.includes(libType('sound'));
        const why = carriesAsset ? holdProblem(containerId, folder, 'costume') :
            (types.includes(treeType('sprite')) ? holdProblem(containerId, folder, 'sprite') : null);
        if (!why) {
            return false;
        }
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'none';
        marks.float(`nohold:${containerId}:${folder}`, why);
        return true;
    };

    /** 库条目落进容器的文件夹：图片进造型、声音进声音，各归各的类，一次可以落多条。 */
    const addLibraryInto = (lib: LibPayload, containerId: string, folder: string): void => {
        void (async () => {
            await useLibraryIn(lib, containerId, 'costume', folder, null);
            await useLibraryIn(lib, containerId, 'sound', folder, null);
        })();
    };

    /** 任何东西落在容器的文件夹上（容器行是 `folder` 为空串）：挪进去，或者别的角色那儿来的就是复制。 */
    const dropInto = (e: React.DragEvent, containerId: string, folder: string): void => {
        if (dropPage(e, containerId, folder) || dropCode(e, placeIn(containerId, folder))) {
            return;
        }
        // 角色落在舞台这个根或它的文件夹上 = 放进去
        if (isStageId(containerId) && e.dataTransfer.types.includes(treeType('sprite'))) {
            dropSpriteInFolder(e, folder);
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        marks.clear();
        // 舞台的背景 / 声音进不了放角色的文件夹（dragover 已经画成禁止，这里兜住照样落下来的）
        const assetWhy = holdProblem(containerId, folder, 'costume');
        // 资源库的条目：给这个角色一个引用（共用，不是副本），落进这个文件夹。
        const lib = readLibraryDrop(e);
        if (lib) {
            if (assetWhy) {
                toast.warn(assetWhy);
                return;
            }
            addLibraryInto(lib, containerId, folder);
            return;
        }
        const asset = readAssetDrop(e);
        if (asset) {
            if (assetWhy) {
                toast.warn(assetWhy);
                return;
            }
            if (asset.fromTargetId === containerId) {
                moveAsset(containerId, asset.kind, asset.index, folder);
            } else {
                copyAssetTo(asset.fromTargetId, asset.kind, asset.index, containerId, folder)
                    .catch((err: Error) => toast.error(err.message));
            }
            // Opened, so the thing that was just dropped is in sight.
            reveal(containerId, folder);
            return;
        }
        const tree = read<TreePayload>(e, TREE_MIME);
        if (!tree) {
            return;
        }
        if (tree.what === 'folder' && tree.path && tree.targetId === containerId) {
            // 一个文件夹落进另一个文件夹：整个搬进去，名字不变
            const moved = moveFolder(containerId, tree.path, folder);
            remapOpenFolders(containerId, tree.path, moved);
            reveal(containerId, folder);
        }
    };

    /* 树里自己的拖动：和文件管理器一样，拖 = 移动，按住 Ctrl（Mac 上 Option）= 复制 --------------------- */

    /** 这次落下去是放进哪儿、排在谁旁边；`problem` 非 null 就是不能放（空串 = 不用说原因）。 */
    const planFlight = (
        e: React.DragEvent, spot: DropSpot, copy: boolean
    ): {
        dest: MoveDest; side: 'before' | 'after' | 'into'; end?: 'first' | 'last'; problem: string | null;
    } | null => {
        if (!flight) {
            return null;
        }
        const sprites = flight.items.some(item => item.kind === 'sprite');
        // 角色落在角色行上只有「排在它前 / 后」：角色进不了别的角色
        const holds = spot.holds && !(sprites && spot.layer && spot.holds.containerId !== currentStageId()) ?
            spot.holds : undefined;
        let side: 'before' | 'after' | 'into' = 'into';
        // 放进去的同时排在那一层的最前 / 最后（和文件管理器一样，落点说的是位置，不只是「进哪个文件夹」）
        let end: 'first' | 'last' | undefined;
        if (spot.edge && spot.layer && spot.sortable) {
            side = spot.edge;
        } else if (spot.blank) {
            // 列表下方的空白 = 舞台根这一层的最后
            end = spot.sortable ? 'last' : undefined;
        } else if (spot.layer && spot.sortable && !spot.block) {
            side = dropSide(e, Boolean(holds));
            if (side === 'after' && holds && spot.open) {
                // 展开着的容器：它下边缘紧挨着的是第一个子项，线画在那儿就得是「里面的第一个」
                side = 'into';
                end = 'first';
            }
        }
        let dest: MoveDest;
        if (side === 'into') {
            const into = holds ?? spot.layer;
            if (!into) {
                return null;
            }
            dest = {containerId: into.containerId, folder: into.folder};
            if (end) {
                dest.beside = anchorAt(dest, end, flight.items, copy);
            }
        } else {
            const layer = spot.layer as NonNullable<DropSpot['layer']>;
            dest = {containerId: layer.containerId, folder: layer.folder, beside: {key: layer.key, side}};
        }
        // 一起拖的几样里有一样能放就亮；放不了的落下时汇总着说
        let problem: string | null = '';
        for (const item of flight.items) {
            const why = whyNot(item, dest, copy);
            if (why === null) {
                problem = null;
                break;
            }
            problem = problem || why;
        }
        return {dest, side, end, problem};
    };

    /**
     * 拖起一行：记下这次带着什么。拖的那一行在多选里就是选中的全部（按树里的先后；已经被选中的文件夹 /
     * 角色带着的不重复算），否则只有它自己。载荷照旧由各行原来的 dragstart 写（造型条、声音列表认那一份）。
     */
    const beginFlight = (e: React.DragEvent, key: RowKey): void => {
        flight = null;
        if (e.defaultPrevented) {
            return;
        }
        const picked = getSel().set;
        const list = (e.currentTarget as HTMLElement).closest('[role="tree"]');
        const keys = picked.has(key) && picked.size > 1 ?
            visibleRows(list).map(el => el.dataset.key as RowKey).filter(one => picked.has(one)) : [key];
        const all = keys.map(moveItemOf).filter((item): item is MoveItem => item !== null);
        const items = all.filter(item => !all.some(other => other !== item && (
            (other.kind === 'folder' && item.kind !== 'sprite' && containerOf(item) === other.containerId &&
                (item.kind === 'folder' ? isInsidePath(item.path, other.path) :
                    (folderOfMove(item) === other.path || isInsidePath(folderOfMove(item), other.path)))) ||
            (other.kind === 'sprite' && item.kind !== 'sprite' && containerOf(item) === other.id))));
        if (items.length === 0) {
            return;
        }
        const special = items.some(item => {
            if (item.kind !== 'sprite') {
                return false;
            }
            const summary = targets.find(one => one.id === item.id);
            return !summary || isModuleName(summary.name) || isShared(summary);
        });
        flight = {items, special};
        e.dataTransfer.setData(FLIGHT_TYPE, '1');
        e.dataTransfer.effectAllowed = 'copyMove';
        if (items.length > 1) {
            setCodeDragImage(e, (e.currentTarget as HTMLElement).querySelector('.sx-name')?.textContent ?? '', items.length);
        }
    };

    /** 这次 dragover 是不是树里自己的拖动、归不归这一套管（角色和「跨场景」组 / 模块之间的拖动走旧规则）。 */
    const flightFor = (e: React.DragEvent, spot: DropSpot): boolean => {
        if (!flight || !e.dataTransfer.types.includes(FLIGHT_TYPE)) {
            return false;
        }
        return !(flight.items.some(item => item.kind === 'sprite') && (flight.special || spot.special));
    };

    const whereOfDest = (dest: MoveDest): string =>
        (dest.folder ? `${containerName(dest.containerId)} / ${folderBase(dest.folder)}` : containerName(dest.containerId));

    /**
     * 树里拖着的东西经过一行（或展开区的空白、列表空白）。上 / 下边缘 = 插到它前 / 后（插入线），
     * 中间 = 放进去（只有容器行、文件夹行有中间）。搜索过滤着的时候不排序。
     * @returns 这次拖动归不归它管；不归就让行原来的处理函数接着认（资源库、系统文件、造型条拖来的）
     */
    const flightOver = (e: React.DragEvent, spot: DropSpot): boolean => {
        if (!flightFor(e, spot)) {
            return false;
        }
        e.preventDefault();
        e.stopPropagation();
        const copy = e.ctrlKey || e.altKey;
        const plan = planFlight(e, spot, copy);
        if (!plan || plan.problem !== null) {
            e.dataTransfer.dropEffect = 'none';
            if (plan?.problem) {
                marks.float(`no:${plan.dest.containerId}:${plan.dest.folder}`, plan.problem);
            } else {
                marks.clear();
            }
            return true;
        }
        e.dataTransfer.dropEffect = copy ? 'copy' : 'move';
        const {dest, side, end} = plan;
        const row = rowOf(e);
        const crossing = (flight as Flight).items.some(item => containerOf(item) !== dest.containerId);
        const hint = copy ? i18nT('复制到 {where}', {where: whereOfDest(dest)}) :
            (crossing ? i18nT('移到 {where}', {where: whereOfDest(dest)}) : undefined);
        // 放进去并排在最前 / 最后：画的是插入线（缩进 = 目标那一层），不是整行 / 整块描边
        const lineEl = end === 'last' ? row.closest('.sp2-list')?.querySelector(END_SELECTOR) :
            (end === 'first' ? row : null);
        if (side === 'into' && lineEl) {
            marks.set(`end#${dest.containerId}:${dest.folder}:${end}${copy ? '+copy' : ''}|after`, {
                el: lineEl, hint, depth: end === 'first' ? (spot.depth ?? 0) + 1 : 0
            });
        } else if (side === 'into') {
            const base = spot.blank ? 'group:' : dropMark(dest.containerId, dest.folder);
            marks.set(`${base}${spot.block ? '+block' : ''}${copy ? '+copy' : ''}`, {
                ...(spot.blank ? {el: row} : {fallback: row}),
                hint,
                block: spot.block ? row.closest('.sx-branch') : undefined
            });
            if (!spot.block && !spot.blank && spot.holds) {
                if (dest.folder) {
                    armFolder(dest.containerId, dest.folder);
                } else {
                    armSprite(dest.containerId);
                }
            }
        } else {
            // 同一个 key 的「之后」有两处落点（那一行的下半、它子树末尾的缝），身份串要分开，线才会跟着挪
            marks.set(`${spot.edge ? 'gap' : 'row'}#${dest.containerId}:${dest.folder}:${dest.beside?.key}${
                copy ? '+copy' : ''}|${side}`, {el: row, hint, depth: spot.depth});
        }
        return true;
    };

    const flightDrop = (e: React.DragEvent, spot: DropSpot): boolean => {
        if (!flightFor(e, spot)) {
            return false;
        }
        e.preventDefault();
        e.stopPropagation();
        marks.clear();
        marks.stop();
        const copy = e.ctrlKey || e.altKey;
        const plan = planFlight(e, spot, copy);
        const items = (flight as Flight).items;
        flight = null;
        pageFlight = null;
        if (!plan || plan.problem !== null) {
            if (plan?.problem) {
                toast.warn(plan.problem);
            }
            return true;
        }
        const {dest} = plan;
        void transfer(items, dest, copy)
            .then(() => reveal(dest.containerId, dest.folder))
            .catch((err: Error) => toast.error(err.message));
        return true;
    };

    /*
     * 每一种行的拖放接线，NodeTree 的行直接展开用。
     *
     * 同类的东西落在条目行上是「放在它旁边」（积木页、造型、声音有顺序，画插入线）；
     * 别的东西落在条目行上，落点是这一行所在的文件夹（高亮那个文件夹行，不画插入线）。
     */
    const sameKindOver = (e: React.DragEvent, kind: AssetKind): boolean => {
        const types = e.dataTransfer.types;
        return types.includes(assetMime(kind)) || types.includes(libType(kind === 'costume' ? 'image' : 'sound'));
    };

    const rowDnd: RowDnd = {
        folder: (containerId, path, canDrag): DragProps => ({
            draggable: canDrag,
            onDragStart: e => startTreeDrag(e, {what: 'folder', targetId: containerId, path}),
            onDragOver: e => {
                overInto(e, containerId, path);
                armFolder(containerId, path);
            },
            onDrop: e => dropInto(e, containerId, path)
        }),
        page: (item: TreeItem, canDrag): DragProps => {
            // 主积木页永远排第一：别的页落在它身上只能排到它后面，插入线也只画在下边。
            const sideOf = (e: React.DragEvent): 'before' | 'after' =>
                (item.isRoot ? 'after' : dropSide(e, false) as 'before' | 'after');
            return {
                draggable: canDrag,
                onDragStart: e => beginPageDrag(e, item),
                onDragOver: e => {
                    // 同一个角色里的页：排到这一页的前 / 后（跟着进它的文件夹），画插入线。
                    // 别的角色的页是复制，副本没有「排在哪」，落点是这一行所在的文件夹。
                    const mark = pageStaysIn(item.targetId) ?
                        `page#${item.id}|${sideOf(e)}` : dropMark(item.containerId, item.folder);
                    if (!overPage(e, item.targetId, mark)) {
                        overInto(e, item.containerId, item.folder);
                    }
                },
                onDrop: e => {
                    const beside = pageStaysIn(item.targetId) ? {id: item.id, side: sideOf(e)} : undefined;
                    if (!dropPage(e, item.targetId, item.folder, beside)) {
                        dropInto(e, item.containerId, item.folder);
                    }
                }
            };
        },
        asset: (item: TreeItem, canDrag): DragProps => {
            const kind = item.kind as AssetKind;
            const mark = (side: string): string => `${item.targetId}/${kind}#${item.index}|${side}`;
            return {
                draggable: canDrag,
                onDragStart: e => beginAssetDrag(e, item.targetId, {kind, index: item.index}),
                onDragOver: e => {
                    if (sameKindOver(e, kind)) {
                        const side = dropSide(e, false);
                        allow(e, mark(side), assetMime(kind));
                        // 落在一格旁边：跟着它进它的文件夹，插在插入线那儿。
                        allowLibraryOnBranch(e, mark(side), item.targetId, kind, item.folder);
                        return;
                    }
                    overInto(e, item.containerId, item.folder);
                },
                onDrop: e => {
                    if (sameKindOver(e, kind)) {
                        dropAssetBeside(e, item.targetId, kind, item, dropSide(e, false) as 'before' | 'after');
                        return;
                    }
                    dropInto(e, item.containerId, item.folder);
                }
            };
        },
        code: (item: TreeItem, file: GandiFile, canDrag): DragProps => ({
            draggable: canDrag,
            onDragStart: e => beginCodeDrag(e, file),
            // 文件按名字排序，插入线是谎言：落点是这一行所在的文件夹
            onDragOver: e => overInto(e, item.containerId, item.folder),
            onDrop: e => dropInto(e, item.containerId, item.folder)
        })
    };

    /**
     * Give another sprite a copy of a page's scripts.
     *
     * Dragging a script onto a sprite copies it there, which is what Scratch
     * does and what anyone dragging expects; the page it lands in is a page of
     * the same name, made if the sprite has not got one.
     */
    const copyPageToSprite = (
        fromTargetId: string, fileId: string, toTargetId: string, folder = ''
    ): void => {
        const from = engine.vm.runtime.getTargetById(fromTargetId);
        const file = getFile(fromTargetId, fileId);
        if (!from || !file) {
            return;
        }
        // The whole of every script, not just the blocks at the top of them.
        const blocks = scriptsOfFile(fromTargetId, fileId);
        if (blocks.length === 0) {
            return;
        }
        // 第一页可以没有名字：副本用它显示的名字，不然会建出一个空路径的页
        const name = file.path.slice(file.path.lastIndexOf('/') + 1) || fileLabel(fromTargetId, fileId);
        const wanted = joinPath(folder, name);
        const before = new Set(Object.keys(
            engine.vm.runtime.getTargetById(toTargetId)?.blocks._blocks ?? {}
        ));
        Promise.resolve(engine.vm.shareBlocksToTarget(
            blocks.map((block: Any) => ({...block})), toTargetId, fromTargetId
        )).then(() => {
            const to = engine.vm.runtime.getTargetById(toTargetId);
            if (!to) {
                return;
            }
            const arrived = Object.values(to.blocks._blocks)
                .filter((block: Any) => block.topLevel && !before.has(block.id))
                .map((block: Any) => block.id);
            if (arrived.length === 0) {
                return;
            }
            const page = listFiles(toTargetId).find(f => f.path === wanted) ??
                {id: createFile(toTargetId, wanted)};
            claim(toTargetId, page.id, arrived);
            reveal(toTargetId, folder);
        }).catch((err: Error) => toast.error(err.message));
    };

    /*
     * A drag that ends leaves nothing behind.
     *
     * The highlight is put up by dragover and taken down by the drop; a drag
     * cancelled with Escape, or dropped somewhere that is not a drop target,
     * has neither -- and the row it was last over would keep glowing until the
     * next drag went past it.
     */
    React.useEffect(() => {
        const clear = (): void => {
            marks.clear();
            marks.stop();
            pageFlight = null;
            flight = null;
        };
        window.addEventListener('dragend', clear);
        window.addEventListener('drop', clear);
        return () => {
            window.removeEventListener('dragend', clear);
            window.removeEventListener('drop', clear);
        };
    }, []);

    return {
        marks,
        allow,
        allowFiles,
        fileHint,
        uploadFiles,
        allowLibrary,
        allowStage,
        overCode,
        branchOver,
        branchDrop,
        armSprite,
        armFolder,
        overInto,
        dropInto,
        rowDnd,
        dropSpriteBeside,
        dropSpriteInFolder,
        dropSpriteInShared,
        dropCode,
        beginFlight,
        flightOver,
        flightDrop
    };
};
