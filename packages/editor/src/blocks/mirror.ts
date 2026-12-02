/**
 * The same file, open in more than one panel, kept the same in all of them.
 *
 * A panel is a view of a document, not a copy of one: two panels on `角色1 ·
 * main` are two windows onto the same scripts, the way two editor tabs on one
 * source file are.  Everything about how the editor is put together assumes
 * that -- a stack dragged from one to the other is the same stack moving, not a
 * stack copied -- and the one thing that did not was keeping them in step.
 *
 * What used to happen: an edit went to the VM, the VM announced that the
 * sprite's blocks had changed, and every other workspace showing that sprite
 * compared what it was showing against what the file record said and rebuilt
 * itself if they disagreed.  Three things were wrong with that.
 *
 *  - The comparison is by top-level script.  Deleting a block from the middle
 *    of a stack changes no script's id, so the other panel decided it already
 *    agreed and left the deleted block on screen -- which is the bug this was
 *    written for.
 *  - A rebuild is the whole workspace thrown away and built again.  For one
 *    block, on a sprite with twenty thousand.
 *  - It happens after the round trip through the VM, which is why it never
 *    felt immediate.
 *
 * What happens now: the workspaces mirror each other directly.  Blockly's own
 * events carry everything needed to replay an edit somewhere else -- that is
 * what the undo stack is made of -- so an edit in one workspace is replayed in
 * its peers as it happens, block for block, including the disconnect that
 * starts a drag.  The VM still hears about the edit from the workspace it
 * happened in, exactly as before; it just is no longer the way the other
 * panels find out.
 *
 * Replay runs with events disabled, so a mirrored edit makes no events of its
 * own: no echo back, and nothing that would reach the VM twice.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** Every workspace on screen, whichever document it is showing. */
const workspaces = new Set<Any>();

/**
 * How deep each view is inside handling an edit of its own.
 *
 * Shared by every panel showing the one view, because they are one document:
 * when a panel tells the VM about an edit, the VM announces it synchronously,
 * and the announcement reaches the panel's twin as well.  The twin has already
 * been shown the edit by the mirror, so it has to know that the announcement is
 * its own view's doing rather than news from elsewhere.
 */
const editing = new Map<string, number>();

const viewOf = (ws: Any): string => String(ws?.viewId ?? ws?.id ?? '');

/** Blockly, once it is loaded; the mirror is only ever called after that. */
const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/**
 * Force a workspace's field-text canvas to fully repaint.
 *
 * Field text is on a separate canvas (Blockly.TextLayer) whose redraw is
 * short-circuited when the workspace geometry generation is unchanged -- and a
 * mirrored delete or a replayed move runs with events off, so it does not bump
 * that counter.  Without invalidate() the redraw is skipped and a deleted
 * block's words are left painted where the block used to be.  invalidate()
 * drops the shortcut; scheduleDraw() does the paint on the next frame.
 */
const repaintText = (ws: Any): void => {
    const layer = ws?.textLayer;
    if (layer) {
        layer.invalidate?.();
        layer.scheduleDraw?.();
    }
};

/**
 * Does the peer hold this whole stack the same way the source does?
 *
 * Walks the source stack and checks every block is present in the peer under
 * the same parent.  A false means they have drifted and the stack should be
 * rebuilt from the source.
 */
const stackMatches = (root: Any, other: Any): boolean => {
    const check = (b: Any): boolean => {
        const peer = other.getBlockById?.(b.id);
        if (!peer) {
            return false;
        }
        if ((peer.getParent?.()?.id ?? null) !== (b.getParent?.()?.id ?? null)) {
            return false;
        }
        for (const child of b.getChildren?.(false) ?? []) {
            if (!check(child)) {
                return false;
            }
        }
        return true;
    };
    return check(root);
};

/**
 * Rebuild, in the peer, the whole top-level stack a block belongs to.
 *
 * Used to recover from a replay that left the peer out of step: the source has
 * the right shape, so throw away the peer's copies of everything in that stack
 * (any of which might be sitting in the wrong place) and rebuild it from the
 * source's XML, ids and all.  Only top-level peer copies are disposed -- a child
 * goes when its root does -- so no block is freed twice.
 */
const resyncStack = (Blockly: Any, ws: Any, other: Any, blockId: string): void => {
    const src = ws.getBlockById?.(blockId);
    const root = src?.getRootBlock?.() ?? src;
    if (!root || !Blockly.Xml?.blockToDom || !Blockly.Xml?.domToBlock) {
        return;
    }
    const ids: string[] = [];
    const collect = (b: Any): void => {
        ids.push(b.id);
        for (const child of b.getChildren?.(false) ?? []) {
            collect(child);
        }
    };
    collect(root);
    Blockly.Events.disable();
    try {
        // Clear any peer copy of a block now in this stack: the block itself may
        // be sitting as a stray top-level stack after a failed connect, and the
        // source root's own copy is stale.
        for (const id of ids) {
            const pb = other.getBlockById(id);
            if (pb && !pb.getParent?.()) {
                pb.dispose(false);
            }
        }
        Blockly.Xml.domToBlock(Blockly.Xml.blockToDom(root, false), other);
    } catch (err) {
        console.warn('[mirror] 重同步栈失败', err);
    } finally {
        Blockly.Events.enable();
    }
    repaintText(other);
};

export const joinMirror = (ws: Any): void => {
    workspaces.add(ws);
};

export const leaveMirror = (ws: Any): void => {
    workspaces.delete(ws);
    // Previews this workspace's own drag was showing in its peers.
    dropGhostsFrom(ws);
    // And previews other drags were showing IN this workspace: drop them from
    // the record so a later frame does not reach into a disposed workspace.
    for (const [source, showing] of previews) {
        const left = showing.filter(pv => pv.on !== ws);
        if (left.length === showing.length) {
            continue;
        }
        if (left.length === 0) {
            previews.delete(source);
        } else {
            previews.set(source, left);
        }
    }
};

/** The other panels showing what this one is showing. */
const peers = (ws: Any): Any[] => {
    const view = viewOf(ws);
    const out: Any[] = [];
    for (const other of workspaces) {
        // getCanvas is gone once a workspace has been disposed, which a panel
        // closing mid-drag is enough to arrange.
        if (other !== ws && viewOf(other) === view && other.getCanvas?.()) {
            out.push(other);
        }
    }
    return out;
};

/**
 * Mark the beginning and end of an edit this view is making itself.
 *
 * These bracket the call that tells the VM, and the VM's announcement comes
 * back inside them; see BlocksPanel's change listener.
 */
export const beginViewEdit = (ws: Any): void => {
    const view = viewOf(ws);
    editing.set(view, (editing.get(view) ?? 0) + 1);
};

export const endViewEdit = (ws: Any): void => {
    const view = viewOf(ws);
    editing.set(view, Math.max(0, (editing.get(view) ?? 0) - 1));
};

/** Whether this view is in the middle of an edit of its own. */
export const isViewEditing = (ws: Any): boolean => (editing.get(viewOf(ws)) ?? 0) > 0;

/**
 * The kinds of event worth replaying.
 *
 * The rest are about how a workspace is being looked at rather than what it
 * holds -- what is selected, what is being clicked, what a drag is doing -- and
 * belong to the panel they happened in.  (Frames are Gandi's own event and
 * Blockly's fromJson does not know them; a frame edit still goes through the VM
 * and the old rebuild.)
 */
const MIRRORED = new Set([
    'create', 'delete', 'change', 'move',
    'var_create', 'var_delete', 'var_rename',
    'comment_create', 'comment_delete', 'comment_change', 'comment_move'
]);

/**
 * Replay one workspace's edit in every other panel showing the same file.
 */
export const mirrorEvent = (ws: Any, event: Any): void => {
    if (!event || !MIRRORED.has(event.type) || typeof event.toJson !== 'function') {
        return;
    }
    const others = peers(ws);
    if (others.length === 0) {
        return;
    }
    const Blockly = blockly();
    if (!Blockly?.Events?.fromJson) {
        return;
    }
    const json = event.toJson();
    for (const other of others) {
        /*
         * Heal a peer that is missing the block this edit is about.
         *
         * Two things can leave a peer without a block the source has:
         *  - a same-page cross-window drag, which the library carries by
         *    disposing the source's copy silently (no delete to replay); and
         *  - a create that never made it across (a block dragged from the
         *    palette straight onto a stack in one window, whose create the other
         *    window did not get), so the connect that follows lands on nothing.
         *
         * In both, the fix is the same and does not depend on knowing which
         * happened: if the peer does not have this block, rebuild its whole
         * top-level stack from the source -- which does have it, in its final
         * shape -- and skip replaying the event, since the rebuild already is
         * the result the event was asking for.  A rebuild only ever runs when a
         * block is genuinely missing, so a normal edit still takes the cheap
         * incremental path below.
         */
        if ((event.type === 'move' || event.type === 'change') &&
            event.blockId && !other.getBlockById(event.blockId)) {
            const src = ws.getBlockById?.(event.blockId);
            const root = src?.getRootBlock?.() ?? src;
            if (root && Blockly.Xml?.blockToDom && Blockly.Xml?.domToBlock) {
                Blockly.Events.disable();
                try {
                    const stale = other.getBlockById(root.id);
                    if (stale) {
                        stale.dispose(false);
                    }
                    Blockly.Xml.domToBlock(Blockly.Xml.blockToDom(root, false), other);
                } catch (err) {
                    console.warn('[mirror] 补建丢失的积木失败', err);
                } finally {
                    Blockly.Events.enable();
                }
                repaintText(other);
                continue;
            }
        }
        let copy;
        try {
            copy = Blockly.Events.fromJson(json, other);
        } catch {
            // An event this version of Blockly cannot rebuild; the VM's own
            // announcement is still behind us as a fallback.
            return;
        }
        /*
         * Silently: a replayed edit is the same edit, not a new one.
         *
         * Blockly fires its events on a timer, so a flag saying "this is a
         * replay" would already have been cleared by the time they arrived.
         * Suppressing them at the source is the only version of this that
         * holds -- and it is what loadPage does around its own building.
         */
        Blockly.Events.disable();
        try {
            copy.run(true);
        } catch (err) {
            // One event failing to apply must not take the rest of the batch
            // -- or the panel it happened in -- down with it.
            console.warn('[mirror] 无法同步事件', event.type, err);
        } finally {
            Blockly.Events.enable();
        }
        /*
         * A connect/disconnect that did not replay the same way -- resync.
         *
         * Nesting a C-block, or plugging a dropdown's menu block into an input,
         * is a move; if the peer's copy of the stack is in a slightly different
         * state the reconnect can land somewhere else or not at all, and the two
         * windows drift apart -- a loop that would not wrap, a parameter left
         * sitting on its own where the block used to be.
         *
         * The move often names the *root* of the stack, whose parent matches in
         * both (both are top-level), while the block that actually came adrift is
         * a child of it.  So compare the whole stack: walk the source's copy and
         * check every block is present in the peer under the same parent.  Any
         * missing block, or one under a different parent, means they have drifted
         * -- rebuild the stack from the source.
         */
        if (event.type === 'move' && event.blockId) {
            const src = ws.getBlockById?.(event.blockId);
            const root = src?.getRootBlock?.() ?? src;
            if (root && !stackMatches(root, other)) {
                resyncStack(Blockly, ws, other, root.id);
            }
        }
        /*
         * Repaint the peer's field text.
         *
         * The words are on a separate canvas (Blockly.TextLayer) that only
         * refreshes when something schedules it -- and a replay runs with events
         * off, so nothing does.  Without this a deleted block's words stay on
         * screen after the block is gone, and a moved block's words sit at the
         * old place.
         */
        repaintText(other);
    }
};

/* ---------------------------------------------------------------------------
 * Drag previews.
 *
 * A drag is not an edit until it is dropped -- Blockly says nothing between
 * picking a stack up and putting it down -- so a peer would show the picked-up
 * stack sitting still until it landed somewhere else.  What it shows instead is
 * that same stack being carried, in real time.
 *
 * The obvious way -- clone the dragged block's SVG into the peer -- does not
 * work here: field text is painted on a separate canvas (Blockly.TextLayer),
 * not inside each block's SVG, so a clone carries no words.  So instead the
 * peer's OWN copy of the stack (which the mirror keeps in step, text and all)
 * is driven to follow the drag, dimmed so it reads as a preview.  Two windows
 * on one page share a coordinate system, so "where the dragged block is on the
 * page" is "where the peer's copy should be" -- no screen math.  On drop the
 * real move puts it in its final place.
 * ------------------------------------------------------------------------- */

interface Preview {
    /** The peer workspace showing the preview. */
    on: Any;
    /** The stack's id, re-found each frame in case a mirrored edit re-made it. */
    blockId: string;
}

/** Previews in flight, by the workspace whose drag they follow. */
const previews = new Map<Any, Preview[]>();

const OPACITY = '0.55';

const dropGhostsFrom = (ws: Any): void => {
    const showing = previews.get(ws);
    if (!showing) {
        return;
    }
    for (const pv of showing) {
        const root = pv.on.getBlockById?.(pv.blockId)?.getSvgRoot?.();
        if (root) {
            root.style.opacity = '';
        }
    }
    previews.delete(ws);
};

/** The stack this workspace is carrying, if it is carrying one. */
const draggedBlock = (ws: Any): Any => {
    const gesture = ws.currentGesture_;
    if (!gesture) {
        return null;
    }
    const dragger = gesture.blockDragger_;
    const block = dragger?.draggingBlock_ ?? gesture.targetBlock_;
    // Only once it is actually moving: a click is a gesture too, and a preview
    // that appears on mousedown flickers on every click.
    return dragger && block && block.getSvgRoot?.() ? block : null;
};

const raise = (ws: Any, block: Any): void => {
    const others = peers(ws);
    if (others.length === 0) {
        return;
    }
    const made: Preview[] = [];
    for (const other of others) {
        const root = other.getBlockById?.(block.id)?.getSvgRoot?.();
        if (!root) {
            continue;
        }
        root.style.opacity = OPACITY;
        made.push({on: other, blockId: block.id});
    }
    if (made.length > 0) {
        previews.set(ws, made);
    }
};

/**
 * Move each peer's copy to where the dragged stack is now, on the page.
 *
 * The dragged block's own coordinate already includes the drag surface (see
 * BlockSvg.getRelativeToSurfaceXY), so it is the live page position; the peer
 * shows the same page, so its copy just goes to the same coordinate.
 */
const follow = (ws: Any, block: Any): void => {
    const showing = previews.get(ws);
    if (!showing) {
        return;
    }
    const srcXY = block.getRelativeToSurfaceXY?.(true);
    if (!srcXY) {
        return;
    }
    const Blockly = blockly();
    for (const pv of showing) {
        const twin = pv.on.getBlockById?.(pv.blockId);
        const root = twin?.getSvgRoot?.();
        if (!twin || !root) {
            continue;
        }
        const cur = twin.getRelativeToSurfaceXY?.(true);
        if (cur) {
            const dx = srcXY.x - cur.x;
            const dy = srcXY.y - cur.y;
            if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
                // Silently: this is a preview, not an edit -- the real move on
                // drop is what the VM and the undo stack hear.
                Blockly?.Events?.disable?.();
                try {
                    twin.moveBy(dx, dy);
                } finally {
                    Blockly?.Events?.enable?.();
                }
                /*
                 * Repaint the field text at the block's new place.
                 *
                 * A block's words are on a separate canvas (Blockly.TextLayer),
                 * placed at each field's recorded position.  moveBy translates
                 * the block's shape but -- with events off -- schedules no
                 * redraw, so the words stay where they were and the dropdown, the
                 * label, everything drifts off the block.  Ask for the redraw.
                 */
                repaintText(pv.on);
            }
        }
        // Re-assert the dim: moveBy re-renders, and a mirrored disconnect can
        // have re-made the node without it.
        root.style.opacity = OPACITY;
    }
};

let watching = 0;

/**
 * Watch every workspace for a drag, and keep the shadows with it.
 *
 * One loop for the editor rather than one per panel, and it does nothing at all
 * on the frames where nobody is dragging anything.
 */
export const watchDrags = (): (() => void) => {
    watching += 1;
    if (watching > 1) {
        return () => {
            watching -= 1;
        };
    }
    let frame = 0;
    const tick = (): void => {
        frame = window.requestAnimationFrame(tick);
        for (const ws of workspaces) {
            const block = draggedBlock(ws);
            if (!block) {
                if (previews.has(ws)) {
                    dropGhostsFrom(ws);
                }
                continue;
            }
            if (!previews.has(ws)) {
                raise(ws, block);
            }
            follow(ws, block);
        }
    };
    tick();
    return () => {
        watching -= 1;
        if (watching === 0) {
            window.cancelAnimationFrame(frame);
            for (const ws of [...previews.keys()]) {
                dropGhostsFrom(ws);
            }
        }
    };
};

// 开发/测试用的钩子：让 puppeteer 能程序化接入第二个工作区来验证同步。
if (import.meta.env?.DEV) {
    (window as unknown as {__mirror?: Any}).__mirror = {
        workspaces, previews, peers, joinMirror, leaveMirror, mirrorEvent,
        resyncStack: (other: Any, blockId: string, ws: Any) => resyncStack(blockly(), ws, other, blockId),
        stackMatches: (root: Any, other: Any) => stackMatches(root, other)
    };
}
