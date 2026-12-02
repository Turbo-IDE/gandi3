import {engine} from '@/vm/engine';
import {t as i18nT} from '@/i18n';
import {displayName} from '@/vm/displayName';

/**
 * A sprite's scripts, kept in files and folders.
 *
 * Every sprite (and the stage) has a first page of its own; everything else is
 * ordinary: files hold scripts, folders hold files, and a path like
 * `battle/melee/combo` says where something sits.  A file is a view of part of
 * the sprite's scripts -- the scripts themselves stay in the one target, which
 * is what keeps the saved project an ordinary Scratch project (see
 * scratch-vm's util/code-files for the other half of this).
 *
 * The record lives on the VM's target, not here, because that is what gets
 * saved.  This module is the way the editor reads and changes it, and the
 * place that says when it changed.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface CodeFile {
    id: string;
    /**
     * Where it sits, e.g. `battle/melee/combo`; the last segment is its name.
     * The sprite's own first page may be unnamed (an empty path).
     */
    path: string;
    order: number;
}

export interface CodeFiles {
    files: CodeFile[];
    /** Top-level block id to file id. */
    assign: Record<string, string>;
}

/*
 * Folders -- empty ones included -- are not kept here any more: every target has one list of them
 * for everything it holds (`target.folders`, see vm/tree.ts).
 */

const listeners = new Set<() => void>();

export const onCodeFilesChanged = (fn: () => void): (() => void) => {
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

/**
 * 别处（协作同步）直接换掉了某个角色的积木页表：告诉资源管理器和工作区重读。
 */
export const notifyCodeFilesChanged = (): void => announce();

let counter = 0;
const newId = (): string => {
    counter += 1;
    return `f${Date.now().toString(36)}${counter.toString(36)}`;
};

// 休眠场景里的角色不在 runtime.targets 里，可它的面板标题、文件树还得认得它的文件。
const target = (targetId: string): Any =>
    engine.vm.runtime.getTargetById(targetId) ??
    engine.vm.runtime.scenes?.getTargetInAnyScene?.(targetId) ??
    null;

/** The top-level scripts a sprite has, by block id. */
const topBlockIds = (targetId: string): string[] => {
    const t = target(targetId);
    if (!t) {
        return [];
    }
    return Object.values(t.blocks._blocks)
        .filter((block: Any) => block.topLevel && !block.shadow)
        .map((block: Any) => block.id);
};

/**
 * The sprite's loose comments -- the ones not attached to a block.
 *
 * A comment attached to a script travels with the script, so it needs no
 * filing of its own; a loose one is a note on the page it was written on, and
 * is filed the same way a script is.
 */
const looseCommentIds = (targetId: string): string[] => {
    const t = target(targetId);
    if (!t) {
        return [];
    }
    return Object.values(t.comments as Record<string, Any>)
        .filter((comment: Any) => !comment.blockId)
        .map((comment: Any) => comment.id);
};

/**
 * A sprite's code frames, as the VM keeps them (`target.frames._frames`).
 *
 * A frame is filed on a page the same way a script is -- its id in `assign` --
 * because a frame is drawn on one page and has no business on the others.
 */
const frameRecords = (targetId: string): Any[] =>
    Object.values((target(targetId)?.frames?._frames ?? {}) as Record<string, Any>);

/**
 * The sprite's files, made if it has none.
 *
 * Every sprite has at least one file, so that "where does this script live"
 * always has an answer -- including for a project that came from Scratch,
 * whose scripts all land in the first file.
 */
export const filesOf = (targetId: string): CodeFiles => {
    const t = target(targetId);
    if (!t) {
        return {files: [], assign: {}};
    }
    if (!t.codeFiles || !t.codeFiles.files || t.codeFiles.files.length === 0) {
        const id = newId();
        t.codeFiles = {
            files: [{id, path: '', order: 0}],
            assign: {}
        };
        for (const blockId of topBlockIds(targetId)) {
            t.codeFiles.assign[blockId] = id;
        }
    }
    return t.codeFiles as CodeFiles;
};

const write = (targetId: string, next: CodeFiles): void => {
    const t = target(targetId);
    if (!t) {
        return;
    }
    t.codeFiles = next;
    announce();
};

/** The files of a sprite, in the order they should be shown. */
export const listFiles = (targetId: string): CodeFile[] =>
    filesOf(targetId).files.slice().sort((a, b) => a.order - b.order);

export const getFile = (targetId: string, fileId: string): CodeFile | null =>
    filesOf(targetId).files.find(file => file.id === fileId) ?? null;

/**
 * The sprite's own first file: where a script goes when nobody has said otherwise.
 * It cannot be moved into a folder or deleted, but it can be renamed.
 */
export const rootFileId = (targetId: string): string => listFiles(targetId)[0]?.id ?? '';

/** Kept under the old name, which several callers still use. */
export const firstFileId = rootFileId;

/** Whether this is the sprite's own file rather than one of its extra ones. */
export const isRootFile = (targetId: string, fileId: string): boolean =>
    rootFileId(targetId) === fileId;

/** The extra files: everything the tree shows under the sprite. */
export const listExtraFiles = (targetId: string): CodeFile[] =>
    listFiles(targetId).filter(file => !isRootFile(targetId, file.id));

/**
 * What to call a page on screen.
 *
 * A sprite's own first page has no name until someone gives it one; until then it is called by the
 * sprite's name.  Anywhere a page is listed rather than drawn in the tree, this is the name to use.
 */
export const fileLabel = (targetId: string, fileId: string): string => {
    const t = target(targetId);
    if (!t) {
        return '';
    }
    const own = baseName(getFile(targetId, fileId)?.path ?? '');
    if (own) {
        return own;
    }
    return isRootFile(targetId, fileId) ?
        (t.isStage ? i18nT('舞台') : displayName(t.getName(), true).replace(/^#modules\//, '')) :
        '';
};

/** The last segment of a path: what the file or folder is called. */
export const baseName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** Everything before the last segment: the folder it is in. */
export const folderOf = (path: string): string => {
    const cut = path.lastIndexOf('/');
    return cut === -1 ? '' : path.slice(0, cut);
};

const join = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);

/**
 * Remember a folder in the target's list, so that it stays when the last thing in it leaves.
 * (The list is the target's one list for everything it holds; see vm/tree.ts.)
 */
const rememberFolder = (targetId: string, folder: string): void => {
    if (!folder) {
        return;
    }
    const have: string[] = target(targetId)?.sprite?.folders ?? [];
    if (!have.includes(folder)) {
        engine.vm.setTargetFolders(targetId, [...have, folder]);
    }
};

/**
 * A path nothing else is using, by adding a number if it has to.
 *
 * The page being moved does not count as something else, or moving it inside
 * the folder it is already in -- which is what reordering does -- would rename
 * it every time.
 */
const freePath = (targetId: string, wanted: string, exceptId?: string): string => {
    // Folders count as taken as well: a page and a folder with the same path
    // would be two rows in the tree that read as the same thing, and every
    // operation that works on one would have to guess which was meant.
    const folders: string[] = target(targetId)?.sprite?.folders ?? [];
    const taken = new Set([
        ...filesOf(targetId).files
            .filter(file => file.id !== exceptId)
            .map(file => file.path),
        ...folders
    ]);
    if (!taken.has(wanted)) {
        return wanted;
    }
    for (let n = 2; ; n++) {
        const candidate = `${wanted}${n}`;
        if (!taken.has(candidate)) {
            return candidate;
        }
    }
};

export const createFile = (targetId: string, path: string): string => {
    const current = filesOf(targetId);
    const id = newId();
    const file: CodeFile = {
        id,
        path: freePath(targetId, path),
        // At the end, which is after whatever is last -- counting the files
        // would put a new page in the middle once some have been deleted.
        order: current.files.reduce((max, f) => Math.max(max, f.order + 1), 0)
    };
    write(targetId, {...current, files: [...current.files, file]});
    rememberFolder(targetId, folderOf(file.path));
    return id;
};

/**
 * Write a page's path as it is, with no checking: for the folder operations in vm/tree.ts, which
 * have already decided where it goes (and for undoing them).
 */
export const setFilePath = (targetId: string, fileId: string, path: string): void => {
    const current = filesOf(targetId);
    if (!current.files.some(f => f.id === fileId)) {
        return;
    }
    write(targetId, {
        ...current,
        files: current.files.map(f => (f.id === fileId ? {...f, path} : f))
    });
};

export const renameFile = (targetId: string, fileId: string, name: string): void => {
    const current = filesOf(targetId);
    const file = current.files.find(f => f.id === fileId);
    // The first page may be given no name at all (that is how it starts out); the others need one.
    if (!file || (!name && !isRootFile(targetId, fileId))) {
        return;
    }
    const path = name ? freePath(targetId, join(folderOf(file.path), name), fileId) : '';
    write(targetId, {
        ...current,
        files: current.files.map(f => (f.id === fileId ? {...f, path} : f))
    });
};

/** Put a file in a different folder, keeping its name. */
export const moveFile = (targetId: string, fileId: string, folder: string): void => {
    const current = filesOf(targetId);
    const file = current.files.find(f => f.id === fileId);
    if (!file || isRootFile(targetId, fileId)) {
        return;
    }
    const path = freePath(targetId, join(folder, baseName(file.path)), fileId);
    write(targetId, {
        ...current,
        files: current.files.map(f => (f.id === fileId ? {...f, path} : f))
    });
    rememberFolder(targetId, folder);
};

/**
 * Put a page somewhere else in the sprite's order.
 *
 * The order is what the explorer lists them in; the first one is the sprite's
 * own page and stays first, since it is the sprite.
 */
export const reorderFile = (targetId: string, fileId: string, toIndex: number): void => {
    const current = filesOf(targetId);
    const ordered = listFiles(targetId);
    const from = ordered.findIndex(file => file.id === fileId);
    if (from < 1 || toIndex < 1 || from === toIndex) {
        // Index 0 is the sprite itself, which cannot be moved or displaced.
        return;
    }
    const moved = ordered.slice();
    const [file] = moved.splice(from, 1);
    moved.splice(Math.min(Math.max(toIndex, 1), moved.length), 0, file);
    write(targetId, {
        ...current,
        files: current.files.map(f => ({
            ...f,
            order: moved.findIndex(m => m.id === f.id)
        }))
    });
};

/**
 * 把页的先后整个写成这张 id 表（拖动排序、撤销排序用）。
 *
 * 角色自己的那一页永远排第一，表里把它写在哪都不算；表里没有的页（之后新建的）接在后面，
 * 保持它们之间原来的先后。
 */
export const setFileOrder = (targetId: string, ids: string[]): void => {
    const current = filesOf(targetId);
    const before = listFiles(targetId).map(file => file.id);
    const root = before[0];
    if (!root) {
        return;
    }
    const known = new Set(before);
    const wanted = [root, ...ids.filter(id => id !== root && known.has(id))];
    const next = [...wanted, ...before.filter(id => !wanted.includes(id))];
    if (next.every((id, i) => id === before[i])) {
        return;
    }
    write(targetId, {
        ...current,
        files: current.files.map(f => ({...f, order: next.indexOf(f.id)}))
    });
};

/**
 * Remove a file.
 *
 * Its scripts go with it: a file is where the scripts are, so deleting one
 * without them would leave scripts in the project that no file shows and
 * nobody could reach.  The caller is expected to have asked.
 */
export const deleteFile = (targetId: string, fileId: string): void => {
    const current = filesOf(targetId);
    if (current.files.length <= 1 || isRootFile(targetId, fileId)) {
        // A sprite always has somewhere for its scripts to be, and that
        // somewhere is the sprite itself.
        return;
    }
    const t = target(targetId);
    // Worked out before any script goes: an old frame nobody filed is placed by
    // its first script.
    const frames = framesOfFile(targetId, fileId);
    for (const blockId of Object.keys(current.assign)) {
        if (current.assign[blockId] === fileId && t?.blocks.getBlock(blockId)) {
            t.blocks.deleteBlock(blockId);
        }
    }
    // And the frames drawn on it.  Left behind, a frame belongs to no page and
    // turns up, empty, on the sprite's own.
    for (const frameId of frames) {
        t?.frames?.deleteFrame(frameId);
    }
    // The notes written on the page go with it too.  A loose note is a note on
    // the page, so leaving it behind would leave a note in the project that no
    // page shows and nothing could ever reach again.
    if (t) {
        for (const commentId of commentsOfFile(targetId, fileId)) {
            delete t.comments[commentId];
        }
    }
    const assign: Record<string, string> = {};
    for (const [blockId, id] of Object.entries(current.assign)) {
        if (id !== fileId) {
            assign[blockId] = id;
        }
    }
    write(targetId, {
        ...current,
        files: current.files.filter(file => file.id !== fileId),
        assign
    });
    engine.vm.emitTargetsUpdate?.();
};

/** Which file a script belongs to, filing it in the first one if nobody has. */
export const fileOfBlock = (targetId: string, blockId: string): string => {
    const current = filesOf(targetId);
    return current.assign[blockId] ?? firstFileId(targetId);
};

/** The scripts that belong to a file. */
export const blocksOfFile = (targetId: string, fileId: string): string[] => {
    const current = filesOf(targetId);
    const first = firstFileId(targetId);
    return topBlockIds(targetId)
        .filter(blockId => (current.assign[blockId] ?? first) === fileId);
};

/**
 * Every block of the scripts on a page -- not just the top ones.
 *
 * The VM keeps a script as a flat pile of blocks that name each other: the one
 * below, the ones inside a C, and the little round ones sitting in the slots.
 * Copying a script means copying all of them, so anything that hands scripts
 * to the VM's sharing has to send the whole pile; sending only the top blocks
 * sends scripts with everything under them cut off.
 */
export const scriptsOfFile = (targetId: string, fileId: string): Any[] => {
    const t = target(targetId);
    if (!t) {
        return [];
    }
    const all = t.blocks._blocks as Record<string, Any>;
    const out: Any[] = [];
    const seen = new Set<string>();
    const walk = (id: string): void => {
        const block = all[id];
        if (!block || seen.has(id)) {
            return;
        }
        seen.add(id);
        out.push(block);
        if (block.next) {
            walk(block.next);
        }
        for (const input of Object.values(block.inputs ?? {}) as Any[]) {
            if (input.block) {
                walk(input.block);
            }
            if (input.shadow && input.shadow !== input.block) {
                walk(input.shadow);
            }
        }
    };
    for (const id of blocksOfFile(targetId, fileId)) {
        walk(id);
    }
    return out;
};

/**
 * Which page something is on, or null if the VM has never heard of it.
 *
 * The null matters: a script or note that has just been made exists in the
 * workspace a moment before the VM is told about it, and "the VM does not have
 * it" must not be read as "it belongs somewhere else".
 */
export const pageOfId = (targetId: string, id: string): string | null => {
    const known = topBlockIds(targetId).includes(id) || looseCommentIds(targetId).includes(id);
    if (!known) {
        return null;
    }
    return filesOf(targetId).assign[id] ?? firstFileId(targetId);
};

/**
 * The same answer for a whole list, worked out in one pass.
 *
 * pageOfId walks the sprite's blocks to find out whether it has heard of the
 * id; asking it about six hundred scripts of a sprite that holds twenty-five
 * thousand blocks walks them six hundred times.  This walks them once.
 */
export const pagesOfIds = (
    targetId: string, ids: string[]
): Map<string, string | null> => {
    const known = new Set([...topBlockIds(targetId), ...looseCommentIds(targetId)]);
    const {assign} = filesOf(targetId);
    const first = firstFileId(targetId);
    const out = new Map<string, string | null>();
    for (const id of ids) {
        out.set(id, known.has(id) ? (assign[id] ?? first) : null);
    }
    return out;
};

/**
 * Which page a code frame is on.
 *
 * The one it was drawn on, filed when it was made (see claim).  A frame from
 * before frames were filed -- or filed on a page since deleted -- goes with its
 * first script that still exists, and one with nothing in it to go by is on the
 * sprite's own page.
 * @param frame The frame's record on the target.
 */
export const pageOfFrame = (targetId: string, frame: {id: string; blocks?: string[]}): string => {
    const current = filesOf(targetId);
    const filed = current.assign[frame.id];
    if (filed && current.files.some(file => file.id === filed)) {
        return filed;
    }
    const t = target(targetId);
    const first = (frame.blocks ?? []).find(id => t?.blocks.getBlock(id));
    return first ? (current.assign[first] ?? firstFileId(targetId)) : firstFileId(targetId);
};

/** The code frames on a page, by id. */
export const framesOfFile = (targetId: string, fileId: string): string[] =>
    frameRecords(targetId)
        .filter(frame => pageOfFrame(targetId, frame) === fileId)
        .map(frame => frame.id);

/** The loose comments that belong to a file. */
export const commentsOfFile = (targetId: string, fileId: string): string[] => {
    const current = filesOf(targetId);
    const first = firstFileId(targetId);
    return looseCommentIds(targetId)
        .filter(id => (current.assign[id] ?? first) === fileId);
};

/**
 * Say that these scripts are in this file.
 *
 * Called by a workspace for whatever is in it: a script created there, or one
 * dragged in from another file, belongs to the file it is now in, and nothing
 * else has to be told.
 */
export const claim = (targetId: string, fileId: string, blockIds: string[]): void => {
    const current = filesOf(targetId);
    let changed = false;
    const assign = {...current.assign};
    for (const blockId of blockIds) {
        if (assign[blockId] !== fileId) {
            assign[blockId] = fileId;
            changed = true;
        }
    }
    // What no longer exists is not worth remembering -- and comments are
    // filed here too, so they count as alive.
    //
    // What was just claimed counts as alive as well, even though the VM has
    // not been told about it yet: a workspace claims a new script or note
    // before forwarding the event, and reading "the VM does not have it" as
    // "it is gone" would throw away the claim in the same breath as making it.
    const alive = new Set([
        ...topBlockIds(targetId), ...looseCommentIds(targetId),
        ...frameRecords(targetId).map(frame => frame.id), ...blockIds
    ]);
    for (const blockId of Object.keys(assign)) {
        if (!alive.has(blockId)) {
            delete assign[blockId];
            changed = true;
        }
    }
    if (changed) {
        write(targetId, {...current, assign});
    }
};

/**
 * Move one script into another file, without touching the script itself.
 *
 * A frame does not span pages, so the script leaves any frame on the page it
 * is leaving.  Every frame's page is written down first: an old one that was
 * never filed goes with its first script, and if that is the script being moved
 * the frame would otherwise move with it.
 */
export const moveBlockToFile = (targetId: string, blockId: string, fileId: string): void => {
    const current = filesOf(targetId);
    const assign = {...current.assign};
    const frames = target(targetId)?.frames;
    for (const frame of frameRecords(targetId)) {
        const page = pageOfFrame(targetId, frame);
        assign[frame.id] = page;
        const members: string[] = frame.blocks ?? [];
        if (page !== fileId && members.includes(blockId)) {
            frames?.changeFrame(frame.id, 'blocks', {blocks: members.filter(id => id !== blockId)});
        }
    }
    assign[blockId] = fileId;
    write(targetId, {...current, assign});
};
