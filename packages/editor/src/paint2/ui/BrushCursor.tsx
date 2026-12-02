import React, {useEffect, useRef} from 'react';
import {findNode, matrixTo} from '../model/doc';
import {scaleOf} from '../model/geom';
import {zoomOf} from '../render/viewport';
import {Editor} from './useEditor';

/**
 * 画笔 / 橡皮 / 铅笔在指针处画的那个圈。
 *
 * 是一个 DOM 元素，不画在覆盖层上：覆盖层重画一次要把烤好的文档层整张贴一遍，
 * 指针每动一下都这么来太贵；而挪一个 div 的 transform 连 React 都不用过 ——
 * 指针事件直接改样式。圈的直径是笔尖在屏幕上的实际大小，缩放变了它跟着变。
 *
 * 用键盘调大小时在圈旁边闪一下读数（`sizeFlash`），几百毫秒后自己消失。
 */
const BrushCursor: React.FC<{editor: Editor}> = ({editor}) => {
    const ring = useRef<HTMLDivElement>(null);
    const {bitmap, brush, view, doc, sizeFlash} = editor;
    const tool = brush.tool;
    // 矢量的画笔 / 橡皮也画这个圈：笔宽是文档单位，屏幕上多大跟着缩放走。
    const vector = bitmap === null && (editor.tool === 'brush' || editor.tool === 'eraser');
    const shown = vector || (bitmap !== null && (tool === 'brush' || tool === 'eraser' || tool === 'pencil'));

    /* 笔尖在屏幕上多大：节点自己的缩放 × 视口缩放。 */
    let diameter = 0;
    if (vector) {
        const size = editor.tool === 'eraser' ? editor.paintSizes.eraser : editor.paintSizes[editor.brushKind];
        diameter = Math.max(2, size * zoomOf(view));
    } else if (shown && bitmap) {
        const node = findNode(doc, bitmap.id);
        const scale = node ? scaleOf(matrixTo(doc, bitmap.id)) : 1;
        const size = tool === 'pencil' ? brush.pencilSize : brush.size;
        diameter = Math.max(2, size * scale * zoomOf(view));
    }

    useEffect(() => {
        const el = ring.current;
        const host = el?.parentElement;
        if (!el || !host || !shown) {
            return undefined;
        }
        const move = (e: PointerEvent): void => {
            const box = host.getBoundingClientRect();
            el.style.transform = `translate(${e.clientX - box.left}px, ${e.clientY - box.top}px)`;
            el.style.opacity = '1';
        };
        const leave = (): void => {
            el.style.opacity = '0';
        };
        host.addEventListener('pointermove', move);
        host.addEventListener('pointerdown', move);
        host.addEventListener('pointerleave', leave);
        return () => {
            host.removeEventListener('pointermove', move);
            host.removeEventListener('pointerdown', move);
            host.removeEventListener('pointerleave', leave);
        };
    }, [shown]);

    if (!shown) {
        return null;
    }
    const square = !vector && (brush.hard || tool === 'pencil');
    return (
        <div ref={ring} className="p2-brush-cursor" style={{opacity: 0}}>
            <div
                className={`p2-brush-ring${square ? ' is-square' : ''}`}
                style={{width: diameter, height: diameter, marginLeft: -diameter / 2, marginTop: -diameter / 2}}
            />
            {sizeFlash ? (
                <div key={sizeFlash.n} className="p2-brush-readout" style={{left: (diameter / 2) + 10}}>
                    {sizeFlash.text}
                </div>
            ) : null}
        </div>
    );
};

export default BrushCursor;
