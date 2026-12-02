import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import './anchor-pop.css';

/**
 * 贴着一个控件弹出来的浮层：选样子的卡片、曲线、渐变这类「点一下、挑一个或者调两下」的东西。
 *
 * 和造型画板的 Popover 的差别只有摆法：这个认「贴着哪张卡片的外沿」。编辑界面的设置都在浮在画面上的卡片里，
 * 浮层要是开在控件正下方，就把卡片里别的行盖住了；给了 `beside`（那张卡片的矩形）就开在卡片外面、哪边
 * 地方大去哪边，顶和控件对齐。不给 `beside` 就在控件下面（下面不够就上面）。
 *
 * portal 到 body：卡片带 backdrop-filter，里面的 fixed 以卡片为准、还会被卡片裁掉。
 * 点外面、按 Esc 收起。拾色器、下拉菜单、右键菜单和另一个浮层是 portal 到 body 的，点它们不算点外面。
 */

export interface PopRect {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

export const popRect = (el: Element): PopRect => {
    const r = el.getBoundingClientRect();
    return {left: r.left, top: r.top, right: r.right, bottom: r.bottom};
};

const GAP = 8;
const PAD = 8;

export const AnchorPop: React.FC<{
    anchor: PopRect;
    beside?: PopRect | null;
    /** 开在控件下面时，和控件的哪一边对齐。 */
    align?: 'start' | 'end';
    /** 给读屏的名字。 */
    label: string;
    className?: string;
    width?: number;
    /** 打开它的那颗钮：点它不算点外面（让钮自己把浮层关掉，不然会关了又开）。 */
    opener?: Element | null;
    onClose: () => void;
    children: React.ReactNode;
}> = ({anchor, beside, align = 'start', label, className, width, opener, onClose, children}) => {
    const root = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{x: number; y: number} | null>(null);

    const place = (): void => {
        const box = root.current?.getBoundingClientRect();
        if (!box) {
            return;
        }
        const vw = window.innerWidth, vh = window.innerHeight;
        let x: number, y: number;
        if (beside) {
            const roomLeft = beside.left, roomRight = vw - beside.right;
            x = roomLeft >= box.width + GAP + PAD || roomLeft >= roomRight ? beside.left - box.width - GAP : beside.right + GAP;
            y = anchor.top - 12;
        } else {
            x = align === 'end' ? anchor.right - box.width : anchor.left;
            const below = vh - anchor.bottom;
            y = below >= box.height + GAP + PAD || below >= anchor.top ? anchor.bottom + 6 : anchor.top - box.height - 6;
        }
        setPos({
            x: Math.round(Math.max(PAD, Math.min(x, vw - box.width - PAD))),
            y: Math.round(Math.max(PAD, Math.min(y, vh - box.height - PAD)))
        });
    };

    useLayoutEffect(place, [anchor.left, anchor.top, anchor.right, anchor.bottom, beside?.left, beside?.right, align, width]);

    // 里面的内容晚一步才撑开（缩略图、曲线）：大小变了重摆一次，别伸出屏幕
    useEffect(() => {
        const el = root.current;
        if (!el) {
            return undefined;
        }
        const ro = new ResizeObserver(place);
        ro.observe(el);
        return () => ro.disconnect();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        const onDown = (e: PointerEvent): void => {
            const node = e.target as Element | null;
            if (node?.closest?.('.cp, .p2-select-menu, .context-menu, .anchor-pop') || (opener && opener.contains(node))) {
                return;
            }
            onClose();
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape' && !document.querySelector('.cp')) {
                e.stopPropagation();
                onClose();
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [onClose, opener]);

    /*
     * 关掉之后焦点别掉到 body 上：弹层里点过的钮跟着弹层一起没了，焦点就落空，打开它的那个面板
     * 再也收不到键盘（方向键、Delete、撤销）。回到打开它的那一块所在的面板（最近的 tabindex="-1"），没有就是那颗钮。
     */
    const openerRef = useRef(opener);
    openerRef.current = opener;
    useEffect(() => () => {
        const from = openerRef.current;
        const active = document.activeElement;
        if (from instanceof HTMLElement && from.isConnected && (!active || active === document.body)) {
            (from.closest<HTMLElement>('[tabindex="-1"]') ?? from).focus({preventScroll: true});
        }
    }, []);

    return createPortal(
        <div
            ref={root}
            className={`anchor-pop${className ? ` ${className}` : ''}`}
            role="dialog"
            aria-label={label}
            // 量好位置之前先藏着，免得在角上闪一下再跳走
            style={{...(pos ? {left: pos.x, top: pos.y} : {left: 0, top: 0, visibility: 'hidden' as const}), ...(width ? {width} : {})}}
            onKeyDown={e => e.stopPropagation()}
            onContextMenu={e => e.preventDefault()}
        >{children}</div>,
        document.body
    );
};

export default AnchorPop;
