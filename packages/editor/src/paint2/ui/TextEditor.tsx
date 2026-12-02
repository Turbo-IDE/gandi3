import React, {useEffect, useRef} from 'react';
import {findNode, matrixTo, textFont, textLayout} from '../model/doc';
import {apply, scaleOf, vec} from '../model/geom';
import {toScreen} from '../render/viewport';
import {Editor} from './useEditor';

/**
 * 改字的时候盖在画布上的那个输入框。
 *
 * 画布是一张 canvas，上面没有可以放光标的东西，所以改字要么自己实现光标、选
 * 区、输入法候选框，要么借一个真的 textarea。借。输入法这一条尤其决定性：中
 * 文、日文的候选框只会跟着真实的输入框走，自己画的假光标旁边永远不会出现候选
 * 列表。
 *
 * 框子按当前缩放和节点的变换摆到文字正上方，字体字号跟节点一致，于是打字时看
 * 到的就是最终的样子 —— 不是「在别处编辑，回来才知道效果」。
 */

const TextEditor: React.FC<{editor: Editor}> = ({editor}) => {
    const box = useRef<HTMLTextAreaElement>(null);
    const id = editor.editing;
    const node = id ? findNode(editor.doc, id) : null;

    /*
     * 一进编辑就把光标放到末尾，接着上次打。
     *
     * 等一帧再抢焦点：这个框是在 pointerdown 里冒出来的，那一轮的默认动作还没
     * 走完，同一帧里 focus 会被随后的默认聚焦顶掉。
     */
    useEffect(() => {
        if (!id) {
            return;
        }
        const frame = requestAnimationFrame(() => {
            const el = box.current;
            if (el) {
                el.focus();
                el.setSelectionRange(el.value.length, el.value.length);
            }
        });
        return () => cancelAnimationFrame(frame);
    }, [id]);

    if (!id || !node || node.kind !== 'text') {
        return null;
    }

    const matrix = matrixTo(editor.doc, id);
    const origin = toScreen(editor.view, apply(matrix, vec(0, 0)));
    const scale = scaleOf(matrix) || 1;
    const zoom = editor.view.matrix.a * scale;
    const colour = node.fills.find(f => f.kind === 'solid' && f.on !== false);
    const ma = matrix.a / scale;
    const mb = matrix.b / scale;
    const mc = matrix.c / scale;
    const md = matrix.d / scale;
    const rotated = Math.abs(ma - 1) > 1e-4 || Math.abs(mb) > 1e-4 ||
        Math.abs(mc) > 1e-4 || Math.abs(md - 1) > 1e-4;

    /*
     * 框子按行盒摆，不按基线摆。
     *
     * 文字节点的原点是首行行盒的左上角，而 textarea 的内容盒顶边也正是首行行
     * 盒的顶边（padding 和 border 都清成 0 了），所以顶边直接对着原点就行 ——
     * 以前这里减一个「猜」出来的升部（0.8em），画布上的字和框里的字就差了大半
     * 行，看起来像文字跑到包围盒外面去了。
     *
     * 行高设成和渲染一样的像素值，CSS 分半行距的算法就和 doc.ts 算基线的算法
     * 是同一条，两边的每一行都落在同一条基线上。
     */
    const {width, lineHeight, baselines} = textLayout(node);
    const align = node.align ?? 'left';
    // 光标停在末尾时要有地方站，否则会被 overflow: hidden 切掉。
    const boxWidth = (width * zoom) + 2;
    const anchor = align === 'center' ? boxWidth / 2 : align === 'right' ? boxWidth : 0;

    return (
        <textarea
            ref={box}
            className="p2-text-input"
            value={node.text}
            spellCheck={false}
            style={{
                left: origin.x - anchor,
                top: origin.y,
                width: boxWidth,
                height: baselines.length * lineHeight * zoom,
                ...(rotated ? {
                    transformOrigin: `${anchor}px 0px`,
                    transform: `matrix(${ma}, ${mb}, ${mc}, ${md}, 0, 0)`
                } : {}),
                font: textFont(node, zoom),
                lineHeight: `${lineHeight * zoom}px`,
                letterSpacing: `${(node.letterSpacing ?? 0) * zoom}px`,
                textAlign: align,
                /*
                 * 字只由画布画一份，框里的字透明，只留光标和选区。
                 *
                 * 框里再画一遍的话，两份字靠的是两套排版（canvas 和 CSS）：字体回退、
                 * emoji 宽度、缩放取整稍有不同就错开，看着就是重影；描边、阴影、渐变
                 * 这些框里也画不出来，盖在画布那份上面反而把最终效果挡住了。
                 */
                color: 'transparent',
                caretColor: colour && colour.kind === 'solid' ? colour.colour : 'var(--g-accent)'
            }}
            onChange={e => editor.setText(id, e.target.value)}
            onBlur={editor.endEditing}
            onPointerDown={e => e.stopPropagation()}
            onKeyDown={e => {
                // Esc 收工；回车要能换行，所以不能拿它当确认。
                if (e.key === 'Escape') {
                    e.preventDefault();
                    editor.endEditing();
                }
                e.stopPropagation();
            }}
        />
    );
};

export default TextEditor;
