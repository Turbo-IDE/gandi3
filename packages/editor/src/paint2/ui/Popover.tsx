import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {getActivePortalDocument} from '@/dock/tearOffBridge';

/**
 * 一块小浮层：标题 + 几个控件，点外面、按 Esc 收起。
 *
 * 替换颜色、缩放多少、挪多少，这几件都是「偶尔用一下、要填一两个数」的事，不值得
 * 在界面上常驻一块地方，也不该弹一个遮住整屏的对话框。
 *
 * portal 到 body：造型条那块 overflow: hidden 又自成层叠上下文，留在里面会被剪掉。
 * 先按锚点画出来、量出真实大小再夹回视口 —— 锚点在屏幕下半截（造型条上）就往上开。
 */
const Popover: React.FC<{
    at: {x: number; y: number};
    title: string;
    onClose: () => void;
    children: React.ReactNode;
    className?: string;
}> = ({at, title, onClose, children, className}) => {
    const root = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{x: number; y: number} | null>(null);
    const hostDoc = getActivePortalDocument();
    const hostWin = hostDoc.defaultView ?? window;

    useLayoutEffect(() => {
        const box = root.current?.getBoundingClientRect();
        if (!box) {
            return;
        }
        const pad = 8;
        const up = at.y > hostWin.innerHeight / 2;
        const y = up ? at.y - box.height - 6 : at.y + 6;
        setPos({
            x: Math.max(pad, Math.min(at.x, hostWin.innerWidth - box.width - pad)),
            y: Math.max(pad, Math.min(y, hostWin.innerHeight - box.height - pad))
        });
    }, [at, hostWin]);

    useEffect(() => {
        const onDown = (e: PointerEvent): void => {
            const node = e.target as Element | null;
            // 拾色器、下拉菜单是 portal 到 body 的，DOM 上不在浮层里面，点它们不算点外面。
            if (node?.closest?.('.cp, .p2-select-menu')) {
                return;
            }
            if (!root.current?.contains(node as Node)) {
                onClose();
            }
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape' && !hostDoc.querySelector('.cp')) {
                e.stopPropagation();
                onClose();
            }
        };
        hostWin.addEventListener('pointerdown', onDown, true);
        hostWin.addEventListener('keydown', onKey, true);
        return () => {
            hostWin.removeEventListener('pointerdown', onDown, true);
            hostWin.removeEventListener('keydown', onKey, true);
        };
    }, [onClose, hostDoc, hostWin]);

    return createPortal(
        <div
            ref={root}
            className={`p2-pop${className ? ` ${className}` : ''}`}
            role="dialog"
            aria-label={title}
            // 挂在 body 上，不在编辑器根节点里，所以自己标一下；见 ui/instantTips
            data-instant-tips=""
            // 量好位置之前先藏着，免得在锚点处闪一下再跳走。
            style={pos ? {left: pos.x, top: pos.y} : {left: at.x, top: at.y, visibility: 'hidden'}}
            onKeyDown={e => e.stopPropagation()}
        >
            <div className="p2-pop-head">{title}</div>
            {children}
        </div>,
        hostDoc.body
    );
};

export default Popover;
