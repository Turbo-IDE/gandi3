import {getFile, rootFileId} from './codeFiles';

/**
 * Which file each sprite is currently open at.
 *
 * The workspace that follows the selection follows this too: clicking a file
 * in the explorer switches what that workspace is showing, the way clicking a
 * sprite switches which sprite it is showing.  Opening a file is not opening a
 * window -- the editor already has one open.
 *
 * A panel pinned to a particular file ignores all of this; that is what
 * pinning is for, and how two files end up side by side.
 */

const current = new Map<string, string>();
const listeners = new Set<() => void>();

export const onCurrentFileChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/**
 * The file this sprite is open at: the one last chosen, or the sprite's own.
 *
 * Checked rather than remembered blindly: a page can go away without anything
 * telling this -- deleted along with its folder, or cut and pasted into
 * another sprite -- and a sprite open at a page that no longer exists shows an
 * empty workspace that nothing in the tree is marked as.
 */
export const currentFileOf = (targetId: string): string => {
    const chosen = current.get(targetId);
    if (chosen && getFile(targetId, chosen)) {
        return chosen;
    }
    return rootFileId(targetId);
};

/**
 * 有人选了角色 / 积木页（哪怕选的就是当前这页）。
 *
 * 跟随窗口这时该变回积木视图（files/followView）：「当前这页」没变所以上面的订阅不会响，
 * 可用户点的就是「我要看积木」。
 */
const chosenListeners = new Set<() => void>();

export const onWorkspaceChosen = (fn: () => void): (() => void) => {
    chosenListeners.add(fn);
    return () => {
        chosenListeners.delete(fn);
    };
};

export const setCurrentFile = (targetId: string, fileId: string): void => {
    for (const fn of chosenListeners) {
        fn();
    }
    if (current.get(targetId) === fileId) {
        return;
    }
    current.set(targetId, fileId);
    for (const fn of listeners) {
        fn();
    }
};

/** A file that has gone cannot be the one being looked at. */
export const forgetFile = (targetId: string, fileId: string): void => {
    if (current.get(targetId) === fileId) {
        current.delete(targetId);
        for (const fn of listeners) {
            fn();
        }
    }
};
