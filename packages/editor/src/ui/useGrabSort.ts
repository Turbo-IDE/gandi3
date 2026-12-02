import React, {useCallback, useRef, useState} from 'react';

/**
 * 菜单里一排条目的拖动排序：指针事件自己做，不用浏览器原生拖放。
 *
 * 原生拖放拿起来的那一刻光标是系统的「移动」图标（Windows 上是一个带虚线框的箭头），
 * CSS 的 cursor 在原生拖放期间不生效。这里整个过程光标都是 grabbing（`theme.css` 里的
 * `html.is-grab-sorting`）。条目只要带 `data-sort-id`，落点按指针下面的元素找。
 *
 * 只认鼠标和笔：触屏在列表里按住拖是滚动，不抢。拖动距离超过 5px 才算拿起来，
 * 点一下照常是点击；拿起来之后松手那一下的 click 由 `swallowClick` 吞掉。
 */
export interface GrabSort {
    /** 正在被拖的条目 */
    dragId: string | null;
    /** 现在落在哪个条目上（要挪到它的位置） */
    dropId: string | null;
    /** 绑到条目的 onPointerDown */
    press: (e: React.PointerEvent, id: string) => void;
    /** 绑到条目的 onClickCapture：刚拖完的那一下不当点击 */
    swallowClick: (e: React.MouseEvent) => void;
}

const THRESHOLD = 5;

export const useGrabSort = (onMove: (id: string, onto: string) => void): GrabSort => {
    const [state, setState] = useState<{dragId: string | null; dropId: string | null}>({
        dragId: null,
        dropId: null
    });
    const dragged = useRef(false);
    const move = useRef(onMove);
    move.current = onMove;

    const press = useCallback((e: React.PointerEvent, id: string): void => {
        if (e.button !== 0 || e.pointerType === 'touch') {
            return;
        }
        const x0 = e.clientX;
        const y0 = e.clientY;
        let active = false;
        let drop: string | null = null;
        const root = document.documentElement;

        const onMoveEvent = (ev: PointerEvent): void => {
            if (!active) {
                if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < THRESHOLD) {
                    return;
                }
                active = true;
                root.classList.add('is-grab-sorting');
                setState({dragId: id, dropId: null});
            }
            const hit = document.elementFromPoint(ev.clientX, ev.clientY)
                ?.closest<HTMLElement>('[data-sort-id]');
            const over = hit?.dataset.sortId ?? null;
            const next = over && over !== id ? over : null;
            if (next !== drop) {
                drop = next;
                setState({dragId: id, dropId: next});
            }
        };
        const finish = (ev: PointerEvent): void => {
            window.removeEventListener('pointermove', onMoveEvent, true);
            window.removeEventListener('pointerup', finish, true);
            window.removeEventListener('pointercancel', finish, true);
            root.classList.remove('is-grab-sorting');
            if (active) {
                dragged.current = true;
                window.setTimeout(() => {
                    dragged.current = false;
                }, 0);
                if (drop && ev.type === 'pointerup') {
                    move.current(id, drop);
                }
                setState({dragId: null, dropId: null});
            }
        };
        window.addEventListener('pointermove', onMoveEvent, true);
        window.addEventListener('pointerup', finish, true);
        window.addEventListener('pointercancel', finish, true);
    }, []);

    const swallowClick = useCallback((e: React.MouseEvent): void => {
        if (dragged.current) {
            e.preventDefault();
            e.stopPropagation();
        }
    }, []);

    return {...state, press, swallowClick};
};
