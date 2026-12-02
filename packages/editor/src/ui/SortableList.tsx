import React, {useCallback, useEffect, useRef, useState} from 'react';
import './sortable.css';

/**
 * A list whose order is the point.
 *
 * Dragging works by displacement rather than by moving anything: while a row
 * is being carried, nothing in the document changes places -- the carried row
 * follows the pointer and the rows it has passed slide out of its way, both
 * with a transform.  The new order is committed once, on release, and because
 * every row is already sitting where the new order puts it, committing is
 * invisible.  Reordering the DOM live instead means the rows jump between
 * layouts under the pointer, which is what makes most implementations of this
 * feel like they are fighting back.
 *
 * The rows do not have to be the same height: where each one sits is measured
 * when the drag starts, and which row the carried one has reached is decided
 * by comparing against those measurements rather than by counting rows.
 */

export interface SortableListProps<T> {
    items: T[];
    keyOf: (item: T) => string;
    /** The new order, as keys.  Called once, when the drag ends. */
    onReorder: (keys: string[]) => void;
    renderItem: (item: T, state: {dragging: boolean}) => React.ReactNode;
    className?: string;
    /** Only a press starting inside an element matching this begins a drag. */
    handleSelector?: string;
    empty?: React.ReactNode;
}

interface Drag {
    key: string;
    from: number;
    to: number;
    dy: number;
    /** How far the rows that are getting out of the way have to move. */
    shift: number;
}

/** Rows scroll out from under the pointer this fast at the very edge. */
const EDGE_SPEED = 14;
const EDGE_ZONE = 48;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const SortableList = <T,>({
    items,
    keyOf,
    onReorder,
    renderItem,
    className,
    handleSelector = '.sortable-handle',
    empty
}: SortableListProps<T>): React.ReactElement => {
    const list = useRef<HTMLDivElement>(null);
    const rows = useRef(new Map<string, HTMLElement>());
    const [drag, setDrag] = useState<Drag | null>(null);
    /*
     * The same thing, readable synchronously.
     *
     * Committing the new order has to know where the row was let go of, and
     * reading that out of a state updater would mean doing the committing
     * inside one -- which React is allowed to run twice, and does in
     * development, so the row would be moved twice.
     */
    const at = useRef<Drag | null>(null);
    const put = useCallback((next: Drag | null) => {
        at.current = next;
        setDrag(next);
    }, []);
    // The live drag, for the pointer handlers, which are bound once and must
    // not close over a stale copy.
    const live = useRef<{
        key: string;
        from: number;
        startY: number;
        centres: number[];
        shift: number;
        scroll: number;
    } | null>(null);

    const finish = useCallback(() => {
        const state = live.current;
        const now = at.current;
        live.current = null;
        put(null);
        if (state && now && now.to !== now.from) {
            const keys = items.map(keyOf);
            const [moved] = keys.splice(now.from, 1);
            keys.splice(now.to, 0, moved);
            onReorder(keys);
        }
    }, [items, keyOf, onReorder, put]);

    useEffect(() => {
        if (!drag) {
            return;
        }
        let frame = 0;
        const move = (e: PointerEvent): void => {
            const state = live.current;
            if (!state) {
                return;
            }
            const dy = (e.clientY - state.startY) + state.scroll;
            const at = state.centres[state.from] + dy;
            let to = state.from;
            if (dy < 0) {
                for (let i = state.from - 1; i >= 0; i--) {
                    if (at < state.centres[i]) {
                        to = i;
                    } else {
                        break;
                    }
                }
            } else {
                for (let i = state.from + 1; i < state.centres.length; i++) {
                    if (at > state.centres[i]) {
                        to = i;
                    } else {
                        break;
                    }
                }
            }
            put({key: state.key, from: state.from, to, dy, shift: state.shift});

            // Carrying a row to the edge scrolls the list, so a long list can
            // be crossed without letting go.
            const box = list.current?.getBoundingClientRect();
            if (box && list.current) {
                const above = e.clientY - box.top;
                const below = box.bottom - e.clientY;
                let by = 0;
                if (above < EDGE_ZONE) {
                    by = -EDGE_SPEED * (1 - Math.max(0, above) / EDGE_ZONE);
                } else if (below < EDGE_ZONE) {
                    by = EDGE_SPEED * (1 - Math.max(0, below) / EDGE_ZONE);
                }
                if (by) {
                    const before = list.current.scrollTop;
                    list.current.scrollTop += by;
                    state.scroll += list.current.scrollTop - before;
                }
            }
        };
        const up = (): void => finish();
        const cancel = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                live.current = null;
                put(null);
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', up);
        window.addEventListener('keydown', cancel);
        return () => {
            window.cancelAnimationFrame(frame);
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', up);
            window.removeEventListener('keydown', cancel);
        };
    }, [drag, finish]);

    const start = (e: React.PointerEvent, index: number, key: string): void => {
        if (e.button !== 0) {
            return;
        }
        const target = e.target as HTMLElement;
        if (handleSelector && !target.closest(handleSelector)) {
            return;
        }
        e.preventDefault();
        const centres: number[] = [];
        for (const item of items) {
            const row = rows.current.get(keyOf(item));
            const box = row?.getBoundingClientRect();
            centres.push(box ? box.top + (box.height / 2) : 0);
        }
        const own = rows.current.get(key)?.getBoundingClientRect();
        // The gap between rows counts: without it every row would slide by
        // slightly less than the space the carried one actually vacates.
        const gap = centres.length > 1 && own
            ? Math.max(0, Math.abs(centres[1] - centres[0]) - own.height)
            : 0;
        live.current = {
            key,
            from: index,
            startY: e.clientY,
            centres,
            shift: (own?.height ?? 40) + gap,
            scroll: 0
        };
        put({key, from: index, to: index, dy: 0, shift: live.current.shift});
    };

    const offsetOf = (index: number): number => {
        if (!drag) {
            return 0;
        }
        if (index === drag.from) {
            return drag.dy;
        }
        if (drag.from < drag.to && index > drag.from && index <= drag.to) {
            return -drag.shift;
        }
        if (drag.to < drag.from && index >= drag.to && index < drag.from) {
            return drag.shift;
        }
        return 0;
    };

    if (items.length === 0 && empty) {
        return <div className={`sortable is-empty ${className ?? ''}`}>{empty}</div>;
    }

    return (
        <div className={`sortable ${className ?? ''}${drag ? ' is-dragging' : ''}`} ref={list}>
            {items.map((item, index) => {
                const key = keyOf(item);
                const carried = drag?.key === key;
                return (
                    <div
                        key={key}
                        className={`sortable-row${carried ? ' is-carried' : ''}`}
                        ref={node => {
                            if (node) {
                                rows.current.set(key, node);
                            } else {
                                rows.current.delete(key);
                            }
                        }}
                        style={{
                            transform: `translateY(${offsetOf(index)}px)`,
                            // The carried row must not lag behind the pointer;
                            // everything else eases into its new place.
                            transition: carried ? 'none' : undefined,
                            zIndex: carried ? 3 : undefined
                        }}
                        onPointerDown={e => start(e, index, key)}
                    >
                        {renderItem(item, {dragging: carried})}
                    </div>
                );
            })}
        </div>
    );
};

export default SortableList;
