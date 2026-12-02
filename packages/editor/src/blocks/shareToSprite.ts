/**
 * Dropping a script on another sprite copies it there.
 *
 * This is Scratch's own gesture and the one thing the sprite list could not do:
 * carry a stack out of the workspace, let go of it over a sprite, and that
 * sprite has a copy.  The original stays where it was -- it is a copy, not a
 * move, which is why nothing is taken away from the sprite it came from.
 *
 * The pieces were all already here and simply not joined up.  The VM announces
 * a block drag leaving the workspace (BLOCK_DRAG_UPDATE) and announces the drop
 * with the stack's blocks (BLOCK_DRAG_END), and it knows how to copy blocks to
 * another target, variable conflicts and extensions included
 * (shareBlocksToTarget).  What was missing was anything watching, and anywhere
 * to drop.
 *
 * Rows say they can take a drop by carrying `data-share-target`, so the sprite
 * list decides what is droppable and this file does not need to know how that
 * list is built.  Which row the pointer is over is read from the document
 * rather than from React state: the drag is Blockly's, it does not bubble
 * through React, and elementFromPoint is the honest answer to "what is under
 * the pointer" whatever is drawn over what.
 */

import {engine} from '@/vm/engine';
import {claim, rootFileId} from '@/files/codeFiles';
import {currentFileOf} from '@/files/currentFile';
import {focusedTarget} from './paletteFocus';
import {trace} from './trace';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** The row the pointer is over, while a stack is being carried over the GUI. */
let hovered: string | null = null;
/** Set when the row is one of the sprite's pages: the copy goes onto that page. */
let hoveredPage: string | null = null;
let carrying = false;
const watchers = new Set<(targetId: string | null, pageId: string | null) => void>();

const announce = (next: string | null, page: string | null = null): void => {
    if (next === hovered && page === hoveredPage) {
        return;
    }
    hovered = next;
    hoveredPage = page;
    for (const fn of [...watchers]) {
        fn(hovered, hoveredPage);
    }
};

/** Told which sprite row (and page row, if it is one) is under a carried stack, or null. */
export const onShareHover = (
    fn: (targetId: string | null, pageId: string | null) => void
): (() => void) => {
    watchers.add(fn);
    fn(hovered, hoveredPage);
    return () => {
        watchers.delete(fn);
    };
};

/** The sprite the stack came from, which must not be the one it is dropped on. */
const sourceTargetId = (): string =>
    focusedTarget() || engine.vm.editingTarget?.id || '';

const rowUnder = (x: number, y: number): {target: string; page: string | null} | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const row = el?.closest?.('[data-share-target]') as HTMLElement | null;
    const targetId = row?.dataset?.shareTarget || null;
    if (!targetId) {
        return null;
    }
    const page = row?.dataset?.sharePage || null;
    const source = sourceTargetId();
    if (targetId !== source) {
        return {target: targetId, page};
    }
    // Its own sprite is not a copy, it is where the stack already is -- but another
    // page of the same sprite is somewhere else, and a copy there is what dropping on
    // that page means.
    return page && page !== (currentFileOf(source) || rootFileId(source)) ?
        {target: targetId, page} : null;
};

const onPointerMove = (event: PointerEvent | MouseEvent): void => {
    if (carrying) {
        const under = rowUnder(event.clientX, event.clientY);
        announce(under?.target ?? null, under?.page ?? null);
    }
};

let installed = false;

export const installShareToSprite = (): void => {
    if (installed) {
        return;
    }
    installed = true;
    const {runtime} = engine.vm;

    runtime.on('BLOCK_DRAG_UPDATE', (overGui: boolean) => {
        carrying = !!overGui;
        // Not cleared when the carrying stops: the VM says the stack is no
        // longer over the interface *before* it says where it was let go of,
        // so forgetting here would leave the drop with nowhere to land.
        // BLOCK_DRAG_END clears it.
        if (carrying) {
            return;
        }
    });

    /*
     * The drop.
     *
     * BLOCK_DRAG_END arrives with the stack already turned into the VM's own
     * shape, which is exactly what shareBlocksToTarget takes.  It is only
     * emitted when the stack was let go of outside the workspace, so there is
     * nothing here to guard against an ordinary drop.
     */
    runtime.on('BLOCK_DRAG_END', (blocks: Any[]) => {
        const to = hovered;
        const toPage = hoveredPage;
        const from = sourceTargetId();
        announce(null);
        carrying = false;
        if (!to || !blocks?.length) {
            return;
        }
        Promise.resolve(engine.vm.shareBlocksToTarget(blocks, to, from || undefined))
            .then((idMap: Record<string, string> | undefined) => {
                /*
                 * File the copy on one of the sprite's pages.
                 *
                 * A sprite's scripts are divided into pages, and a script that
                 * belongs to none of them is on none of them -- it would be in
                 * the project and nowhere in the editor.  The page the sprite
                 * was last looking at is the one the user means -- unless the drop was on one
                 * of its page rows, which names the page; a sprite never
                 * opened is filed on its first page.
                 */
                const ids = idMap ? Object.values(idMap) : [];
                if (ids.length) {
                    claim(to, toPage || currentFileOf(to) || rootFileId(to), ids);
                }
                // A workspace showing that sprite hears about the new blocks
                // from the VM's own announcement, so there is nothing to
                // redraw from here.
                trace('积木复制到', to, ids.length, '块');
            })
            .catch((err: Error) => {
                trace('积木复制失败', String(err));
            });
    });

    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('mousemove', onPointerMove, true);
};
