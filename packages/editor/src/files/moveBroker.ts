/**
 * "Move this script to another file", asked for from a block's own menu.
 *
 * The menu is Blockly's, built deep inside the library with no way to render
 * React from it, so the menu item does not open the picker: it asks for one,
 * and whichever workspace panel is mounted draws it.  The same arrangement as
 * the make-a-block dialog, for the same reason.
 */

export interface MoveRequest {
    targetId: string;
    /** The top-level block of the script being moved. */
    blockId: string;
    /** The file it is in now, which is not worth offering. */
    fromFileId: string;
}

let current: MoveRequest | null = null;
const listeners = new Set<(request: MoveRequest | null) => void>();

export const onMoveRequest = (fn: (request: MoveRequest | null) => void): (() => void) => {
    listeners.add(fn);
    fn(current);
    return () => {
        listeners.delete(fn);
    };
};

const announce = (): void => {
    for (const fn of listeners) {
        fn(current);
    }
};

export const requestMove = (request: MoveRequest): void => {
    current = request;
    announce();
};

export const clearMoveRequest = (): void => {
    current = null;
    announce();
};
