/**
 * Carrying a stack of blocks from one sprite's workspace into another's.
 *
 * Almost none of this is here any more, and that is the point.  Dragging
 * across workspaces used to be done from outside the library: the stack was
 * copied at the moment of the drop, or -- later -- rebuilt in the destination
 * and dragged there by a second dragger while the original was hidden.  Both
 * were the same mistake in different clothes.  Two blocks existed for one drag,
 * and every question that followed ("which one does the VM know about", "which
 * one is deleted", "what happens if the pointer crosses back") had to be
 * answered by hand, again, per case.  The bugs were not incidental: the
 * architecture had two of something the user thinks of as one.
 *
 * gandi-blocks now moves a drag between workspaces itself -- one stack, one
 * gesture, carried across the boundary (see BlockDragger.transferToWorkspace_)
 * -- so connecting, previewing, snapping and deleting all work in the
 * destination because they are that workspace's own.
 *
 * What is left here is the part the library has no way to know: which sprite
 * each workspace is showing, so a workspace's edits reach the right target,
 * and that the palette is not a place to leave blocks.
 */

/**
 * The palette is a drag source like any workspace, but it belongs to no
 * sprite: blocks dragged out of it are new rather than moved from somewhere.
 */
export const PALETTE = Symbol.for('gandi.palette') as unknown as string;

interface Registration {
    targetId: string;
    element: HTMLElement;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    workspace: any;
}

/**
 * Every workspace on screen, as a set rather than one per sprite: two panels
 * can show the same sprite, and a panel that changes which sprite it shows
 * re-registers under a different name.
 */
const workspaces = new Set<Registration>();

/** What the bridge can see; used by the browser checks. */
export const debugWorkspaces = (): {targetId: string; rect: DOMRect}[] =>
    [...workspaces].map(reg => ({
        targetId: reg.targetId === PALETTE ? 'PALETTE' : reg.targetId,
        rect: reg.element.getBoundingClientRect()
    }));

/** 舞台上每个工作区（含积木栏）各来一次。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const forEachWorkspace = (fn: (workspace: any, targetId: string | null) => void): void => {
    for (const reg of workspaces) {
        // 积木栏那个工作区的 targetId 是 PALETTE 这个符号，给外面就是 null
        fn(reg.workspace, reg.targetId === PALETTE ? null : reg.targetId);
    }
};

/**
 * Tell the bridge about a workspace.  Returns the change listener the
 * workspace should add, and a function to undo the registration.
 */
export const registerWorkspace = (
    targetId: string,
    element: HTMLElement,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    workspace: any
): {
    listener: (e: {type?: string; isOutside?: boolean; blockId?: string}) => void;
    release: () => void;
} => {
    const registration: Registration = {targetId, element, workspace};
    workspaces.add(registration);

    return {
        // Nothing to watch for any more: the library carries the drag across
        // on its own, and each workspace's own change listener is what tells
        // the VM about what happened in it.
        listener: () => undefined,
        release: () => {
            // This registration, not whichever one happens to be under the
            // same sprite's name now.
            workspaces.delete(registration);
        }
    };
};

let installed = false;

/**
 * The palette is where blocks go to be thrown away.
 *
 * A stack dragged onto it has, by then, been carried into the palette's own
 * workspace -- which is not a place blocks live -- so anything that lands
 * there is swept up.  That sweep is in the palette panel; this only makes sure
 * the bridge is installed once, and is kept as the place any future
 * cross-workspace concern would go.
 */
export const installDragBridge = (): void => {
    if (installed) {
        return;
    }
    installed = true;
};

/** Hit-test the visible surface, not just overlapping panel rectangles. Overlays block drops. */
export const workspaceAt = (x: number, y: number): Registration | null => {
    const hits = document.elementsFromPoint?.(x, y) ?? [];
    const hit = hits.find(element => !element.closest?.('.gc-snip-ghost, .blocklyDragSurface'));
    if (!hit) return null;
    for (const reg of workspaces) {
        if (!reg.element.isConnected || !reg.element.contains(hit)) continue;
        const box = reg.element.getBoundingClientRect();
        if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) return reg;
    }
    return null;
};

/** A palette, flyout, read-only view or comment/control overlay is not an insertion destination. */
export const dropWorkspaceAt = (x: number, y: number): Registration | null => {
    const hit = (document.elementsFromPoint?.(x, y) ?? [])
        .find(element => !element.closest?.('.gc-snip-ghost, .blocklyDragSurface'));
    if (hit?.closest?.('.gc-host, .blocklyToolboxDiv, .blocklyFlyout, .blocklyScrollbarHandle, button, input, textarea, [role="dialog"]')) {
        return null;
    }
    const reg = workspaceAt(x, y);
    return reg && reg.targetId !== PALETTE && !reg.workspace?.isFlyout &&
        !reg.workspace?.options?.readOnly && !reg.workspace?.disposed ? reg : null;
};
