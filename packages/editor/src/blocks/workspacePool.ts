/**
 * A workspace that is switched away from is parked, not demolished.
 *
 * Building a sprite's workspace is the most expensive thing the editor does --
 * for the big ones it is seconds of writing XML and building blocks, paced out
 * so that it does not freeze -- and it was being done again every single time
 * the user came back to a sprite they had already opened.  Nothing about that
 * sprite had changed in the meantime.  The work was rebuilding something that
 * had just been thrown away.
 *
 * So it is not thrown away.  Blockly's workspace lives in a container of its
 * own; switching sprites takes that container out of the document and keeps it,
 * and switching back puts it straight back in -- with the scroll position, the
 * zoom, and every block exactly as they were left.  Coming back costs one
 * resize.
 *
 * Two things make that safe:
 *
 *  - A parked workspace is detached from the document, and a detached workspace
 *    cannot lay text out -- getComputedTextLength answers zero -- so it must
 *    not be edited while it is parked.  Every listener is removed before it is
 *    parked and added again when it comes back, and anything that happened to
 *    the sprite meanwhile is written down (see `changes`), so that coming back
 *    rebuilds only the scripts that were touched rather than the whole page.
 *  - What is kept is bounded.  Blocks culled off screen are out of the
 *    document but not out of memory: measured, a parked workspace costs about
 *    2 KB of JS heap and ten DOM nodes per block, so twenty-five thousand blocks
 *    are tens of megabytes.  The oldest go first, by count and by total size.
 *
 * 停着的时候被改过，怎么知道改了哪些（见 `watch` / `record` / `parkedState`）：
 *
 *  - VM 发的 TARGET_BLOCKS_CHANGED 带着改动的积木 id，记进 `changes`；说不清改了
 *    什么的（没带内容、协作的「请核对一遍」、注释和代码框）记成 `'all'`，回来时整页重建。
 *  - VM 的积木容器有个版本号（`blocks.editVersion`），停放时记下。回来时版本变了、
 *    却一条改动都没记到，说明有条路径改了积木没吭声 —— 宁可整页重建。
 *  - 积木容器整个换了（还原版本、重新装作品，角色 id 没变），也是整页重建。
 */

import {engine} from '@/vm/engine';
import {fileOfBlock, getFile, onCodeFilesChanged} from '@/files/codeFiles';
import {trace} from './trace';
import {t} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface Parked {
    targetId: string;
    /** Which of the sprite's files it was showing when it was parked. */
    fileId: string;
    container: HTMLDivElement;
    ws: Any;
    /** Theme and language, which Blockly bakes in at injection time. */
    stamp: string;
    /** The sprite was edited while this was parked, so it is out of date. */
    dirty: boolean;
    /** 停着时被改过的积木 id；`'all'` 是说不清改了什么；空集合是什么都没记到。 */
    changes: Set<string> | 'all';
    /**
     * 停着时这个角色收到过改动通知（哪怕全是别的页的）。版本号的兜底要分清「改了没吭声」
     * 和「吭了声、只是跟这一页没关系」，后一种不该整页重建。
     */
    noticed: boolean;
    /** 停放那一刻 VM 积木容器的版本号和容器本身，见文件头。 */
    version: number | null;
    blocksRef: unknown;
    usedAt: number;
    blocks: number;
}

/**
 * 按「角色 + 积木页」各存一份。
 *
 * 一个角色的几页原来共用一个工作区，换页 = 拆掉这一页的脚本、建起那一页的，一页一万多块就是
 * 每换一次都从头建。一页一个工作区之后，换页和换角色一样是停放 / 取回。
 */
const parked = new Map<string, Parked>();
const keyOf = (targetId: string, fileId: string): string => `${targetId}\n${fileId}`;

/**
 * How many workspaces to keep, and how many blocks between them.
 *
 * Generous, because a parked workspace is cheaper than it looks: off-screen
 * blocks are not in the DOM at all (that is what makes a big workspace
 * bearable in the first place), so what is being kept is mostly plain
 * JavaScript objects rather than a quarter of a million SVG nodes.
 */
const MAX_PARKED = 8;
const MAX_BLOCKS = 100000;

/** 改动记到这么多块就不逐块记了：补这么多串不比整页重建便宜。 */
const MAX_RECORDED = 3000;

/**
 * Nothing is evicted straight away.
 *
 * React runs the leaving panel's cleanup before the arriving panel's effect,
 * so parking B happens *before* A is asked for -- and a strict least-recently
 * used eviction at that moment throws away A, the one the user is switching
 * to, one instant before it is wanted.  Waiting a moment means the arrival has
 * already happened by the time anything is weighed up.
 */
const PRUNE_DELAY_MS = 2000;

let watching = false;

/**
 * A parked workspace cannot hear about edits itself, so the pool hears for it.
 *
 * The announcement names the sprite, which is all that is needed: an edit to a
 * sprite invalidates whatever is parked for that sprite and nothing else.
 */
const watch = (): void => {
    if (watching) {
        return;
    }
    watching = true;
    engine.vm.on('TARGET_BLOCKS_CHANGED', (targetId: string, change?: unknown) => {
        for (const entry of parked.values()) {
            if (entry.targetId === targetId) {
                entry.noticed = true;
                record(entry, change);
            }
        }
    });
    // 换了作品：旧作品的工作区再也用不上，只占内存。按「积木容器还是不是那一个」判，
    // 不一刀切 —— 场景装载之类也会发它，那时候角色和积木都还是原来那份。
    engine.vm.on('PROJECT_LOADED', () => {
        for (const [key, entry] of [...parked]) {
            if (blocksOf(entry.targetId) !== entry.blocksRef) {
                parked.delete(key);
                trace('作品换了，丢弃停放的工作区', entry.targetId);
                drop(entry);
            }
        }
    });
    // 积木页删了：那一页停着的工作区再也取不回来。
    onCodeFilesChanged(() => {
        for (const [key, entry] of [...parked]) {
            if (blocksOf(entry.targetId) === entry.blocksRef && !getFile(entry.targetId, entry.fileId)) {
                parked.delete(key);
                trace('积木页没了，丢弃停放的工作区', entry.targetId, entry.fileId);
                drop(entry);
            }
        }
    });
};

/** 这个角色现在的 VM 积木容器（休眠场景里的也算）。 */
const blocksOf = (targetId: string): Any => {
    const runtime = engine.vm.runtime;
    const target = runtime.scenes?.getTargetInAnyScene?.(targetId) ?? runtime.getTargetById(targetId);
    return target?.blocks ?? null;
};

const versionOf = (blocks: Any): number | null =>
    (typeof blocks?.editVersion === 'number' ? blocks.editVersion : null);

/**
 * 把一条 TARGET_BLOCKS_CHANGED 的内容记到停着的工作区上。
 *
 * 载荷的几种样子见 scratch-vm 里 `emitTargetBlocksChanged` 的调用处：
 * `['add', 积木数组]`、`['update', {id: …}]`、`['delete', id]`、`['deleteInput', {id}]`、
 * `['remote', {changed, removed, comments?, frames?}]`。
 */
const record = (entry: Parked, change: unknown): void => {
    if (entry.changes === 'all') {
        return;
    }
    const ids: string[] = [];
    let known = false;
    if (Array.isArray(change)) {
        const [what, payload] = change as [string, Any];
        if (what === 'add' && Array.isArray(payload)) {
            known = true;
            for (const block of payload) {
                if (block && typeof block.id === 'string') {
                    ids.push(block.id);
                }
            }
        } else if (what === 'update' && payload && typeof payload === 'object') {
            known = true;
            ids.push(...Object.keys(payload));
        } else if (what === 'delete' && typeof payload === 'string') {
            known = true;
            ids.push(payload);
        } else if (what === 'deleteInput' && payload && typeof payload.id === 'string') {
            known = true;
            ids.push(payload.id);
        } else if (what === 'remote' && payload && typeof payload === 'object') {
            const changed: string[] = Array.isArray(payload.changed) ? payload.changed : [];
            const removed: string[] = Array.isArray(payload.removed) ? payload.removed : [];
            // 空的 remote 是「请按 VM 核对一遍」；注释 / 代码框的改动没有按脚本的补法：都只能整页来。
            known = (changed.length + removed.length) > 0 && !payload.comments && !payload.frames;
            ids.push(...changed, ...removed);
        }
    }
    if (!known) {
        entry.dirty = true;
        entry.changes = 'all';
        return;
    }
    for (const id of ids) {
        if (concerns(entry, id)) {
            entry.dirty = true;
            entry.changes.add(id);
        }
    }
    if (entry.changes.size > MAX_RECORDED) {
        entry.changes = 'all';
    }
};

/**
 * 这块积木跟这个停着的工作区有没有关系：工作区里有它（它原来在这一页），或者它现在所在的
 * 脚本归这一页。都不是就是别的页的事 —— 在另一页上拖了一下午，这一页的记录不该被撑爆。
 */
const concerns = (entry: Parked, id: string): boolean => {
    if (entry.ws?.getBlockById?.(id)) {
        return true;
    }
    const all = blocksOf(entry.targetId)?._blocks as Record<string, Any> | undefined;
    let cur = all?.[id];
    const seen = new Set<string>();
    while (cur?.parent && !seen.has(cur.id)) {
        seen.add(cur.id);
        cur = all?.[cur.parent];
    }
    return !!cur?.topLevel && fileOfBlock(entry.targetId, cur.id) === entry.fileId;
};

const drop = (entry: Parked): void => {
    entry.container.parentNode?.removeChild(entry.container);
    try {
        entry.ws.dispose();
    } catch (err) {
        console.warn('[blocks] 停放的工作区没能释放', err);
    }
};

/** Sizes are read once, when parking: blockDB_ is a plain object of every block. */
const sizeOf = (ws: Any): number => Object.keys(ws?.blockDB_ ?? {}).length;

let pruneTimer = 0;
const pruneSoon = (): void => {
    window.clearTimeout(pruneTimer);
    pruneTimer = window.setTimeout(prune, PRUNE_DELAY_MS);
};

/** 淘汰时先扔这种：回来也得整页重建，留着只占内存。 */
const worthless = (entry: Parked): number => (entry.changes === 'all' ? 1 : 0);

function prune(): void {
    const oldestFirst = [...parked.values()]
        .sort((a, b) => (worthless(b) - worthless(a)) || (a.usedAt - b.usedAt));
    let blocks = oldestFirst.reduce((n, entry) => n + entry.blocks, 0);
    for (const entry of oldestFirst) {
        if (parked.size <= MAX_PARKED && blocks <= MAX_BLOCKS) {
            return;
        }
        parked.delete(keyOf(entry.targetId, entry.fileId));
        blocks -= entry.blocks;
        trace('丢弃停放的工作区', entry.targetId, entry.blocks);
        drop(entry);
    }
}

/**
 * Keep this workspace, detached, in case the user comes back to it.
 *
 * The caller has already removed every listener: from here on the workspace
 * hears nothing and is drawn nowhere.
 */
export const parkWorkspace = (entry: {
    targetId: string;
    fileId: string;
    container: HTMLDivElement;
    ws: Any;
    stamp: string;
}): void => {
    watch();
    const key = keyOf(entry.targetId, entry.fileId);
    const already = parked.get(key);
    if (already) {
        parked.delete(key);
        drop(already);
    }
    entry.container.parentNode?.removeChild(entry.container);
    const blocksRef = blocksOf(entry.targetId);
    parked.set(key, {
        ...entry,
        dirty: false,
        changes: new Set(),
        noticed: false,
        version: versionOf(blocksRef),
        blocksRef,
        usedAt: Date.now(),
        blocks: sizeOf(entry.ws)
    });
    trace('停放', entry.targetId, '页', entry.fileId, sizeOf(entry.ws), '块');
    // Anything built for a theme or a language that is no longer current can
    // never be used again; it is only holding memory.
    for (const [otherKey, other] of [...parked]) {
        if (other.stamp !== entry.stamp) {
            parked.delete(otherKey);
            drop(other);
        }
    }
    pruneSoon();
};

/**
 * Take back the workspace kept for this page of this sprite, if there is a usable one.
 *
 * Usable means built for the theme and language in force now; one built for
 * others is dropped rather than handed over, since Blockly writes both into the
 * SVG as it injects.  Whether it is still *current* is a separate question --
 * see `dirty` -- and the caller's to answer.
 */
export const takeWorkspace = (targetId: string, fileId: string, stamp: string): Parked | null => {
    const key = keyOf(targetId, fileId);
    const entry = parked.get(key);
    if (!entry) {
        trace('取回', targetId, '页', fileId, '未命中，池中有', parked.size, '个');
        return null;
    }
    parked.delete(key);
    if (entry.stamp !== stamp) {
        trace('取回', targetId, '主题或语言已变，丢弃', entry.stamp, '≠', stamp);
        drop(entry);
        return null;
    }
    trace('取回', targetId, entry.dirty ? t('（已过期，需重新填写）') : t('（原样）'),
        '页', entry.fileId, entry.blocks, '块');
    return entry;
};

/**
 * 取回来的工作区还能不能直接用、要补什么。
 *
 *  - `clean`：停着时没人动过，原样就是对的；
 *  - `patch`：改过一些积木，`ids` 是那些积木（回来后只重建它们所在的脚本）；
 *  - `rebuild`：说不清改了什么，或者积木容器换了 / 版本号对不上，整页重建。
 */
export type ParkedState =
    {kind: 'clean'} | {kind: 'patch'; ids: string[]} | {kind: 'rebuild'; why: string};

export const parkedState = (entry: Parked): ParkedState => {
    const blocks = blocksOf(entry.targetId);
    if (blocks !== entry.blocksRef) {
        return {kind: 'rebuild', why: '积木容器换了'}; // @i18n-ignore 调试输出（trace）
    }
    if (entry.changes === 'all') {
        return {kind: 'rebuild', why: '改动说不清'}; // @i18n-ignore 调试输出（trace）
    }
    const now = versionOf(blocks);
    const moved = now !== null && entry.version !== null && now !== entry.version;
    if (entry.changes.size === 0) {
        // 收到过通知、只是都跟这一页无关：版本号的变动有了交代。
        return moved && !entry.noticed ? {kind: 'rebuild', why: '版本号变了却没记到改动'} : {kind: 'clean'}; // @i18n-ignore 调试输出（trace）
    }
    return {kind: 'patch', ids: [...entry.changes]};
};

/** For the browser checks, and for anything that needs to start clean. */
export const clearParked = (): void => {
    for (const [key, entry] of [...parked]) {
        parked.delete(key);
        drop(entry);
    }
};

/**
 * 停放着的工作区，给需要「所有活着的工作区」的那些改动用。
 *
 * 停放的工作区从文档里摘下来了，但它还在积木库的登记表里活着，也还是某个角色的，
 * 只是 dragBridge 那边的登记已经注销。跨角色改动要认出它属于谁，只能问这里。
 * 见 `blocks/crossTargetEdit.ts` 的 `liveWorkspaces`。
 * @return 每个停放的工作区一条。
 */
export const parkedWorkspaces = (): {targetId: string; ws: Any}[] =>
    [...parked.values()].map(entry => ({targetId: entry.targetId, ws: entry.ws}));

export const debugParked = (): {targetId: string; fileId: string; blocks: number; dirty: boolean; changes: number | 'all'}[] =>
    [...parked.values()].map(entry => ({
        targetId: entry.targetId,
        fileId: entry.fileId,
        blocks: entry.blocks,
        dirty: entry.dirty,
        changes: entry.changes === 'all' ? 'all' : entry.changes.size
    }));
