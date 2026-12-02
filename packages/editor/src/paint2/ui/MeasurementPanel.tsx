import React, {useEffect, useRef, useState} from 'react';
import {findNode, matrixTo} from '../model/doc';
import {isolatedHitDoc} from '../model/isolation';
import {findNearestMeasuredSegment, vertexAngle, type MeasuredSegment} from '../model/measurement';
import {vec} from '../model/geom';
import {zoomOf} from '../render/viewport';
import type {Editor} from './useEditor';
import {LuRuler} from 'react-icons/lu';
import {InSlot} from './ContextBar';
import {t} from '@/i18n';

/** Read-only inspection. Pointer motion never changes selection or undo history. */
const MeasurementPanel: React.FC<{editor: Editor}> = ({editor}) => {
    const host = useRef<HTMLSpanElement>(null);
    const latest = useRef(editor);
    latest.current = editor;
    const [armed, setOn] = useState(false);
    // 开关只在上下文条里；条收起（换了工具、什么都没选）时读数也跟着停。
    const on = armed && (editor.tool === 'node' || (editor.tool === 'select' && editor.selection.length > 0));
    const [hit, setHit] = useState<MeasuredSegment | null>(null);
    const scope = editor.isolation[editor.isolation.length - 1] ?? null;
    useEffect(() => { setHit(null); }, [editor.doc, editor.view, scope]);
    useEffect(() => {
        const canvas = host.current?.closest('.p2-stage')?.querySelector<HTMLElement>('.p2-canvas');
        if (!canvas || !on) return;
        let frame = 0;
        let pointer: {x: number; y: number} | null = null;
        const move = (event: PointerEvent): void => {
            pointer = {x: event.clientX, y: event.clientY};
            if (frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                if (!pointer) return;
                const e = latest.current, box = canvas.getBoundingClientRect();
                const at = e.toDocumentPoint(vec(pointer.x - box.left, pointer.y - box.top));
                try { setHit(findNearestMeasuredSegment(isolatedHitDoc(e.doc, e.isolation[e.isolation.length - 1] ?? null), at, 8 / zoomOf(e.view))); }
                catch { setHit(null); }
            });
        };
        const leave = (): void => { pointer = null; setHit(null); };
        canvas.addEventListener('pointermove', move);
        canvas.addEventListener('pointerleave', leave);
        return () => {
            cancelAnimationFrame(frame);
            canvas.removeEventListener('pointermove', move);
            canvas.removeEventListener('pointerleave', leave);
        };
    }, [on]);
    let angle: number | null = null;
    // Three contiguous selected source anchors: measure the middle vertex.
    const picked = [...editor.anchors].map(key => {
        const [id, sub, index] = key.split(':');
        return {id, sub: Number(sub), index: Number(index)};
    });
    if (picked.length === 3 && picked.every(p => p.id === picked[0].id && p.sub === picked[0].sub)) {
        const node = findNode(editor.doc, picked[0].id);
        if (node?.kind === 'path') {
            const sub = node.path.subPaths[picked[0].sub];
            const indices = new Set(picked.map(p => p.index));
            if (sub) for (const p of picked) {
                const n = sub.anchors.length;
                const before = (p.index - 1 + n) % n, after = (p.index + 1) % n;
                if ((!sub.closed && (p.index === 0 || p.index === n - 1)) || !indices.has(before) || !indices.has(after)) continue;
                angle = vertexAngle(sub.anchors[before].at, sub.anchors[p.index].at,
                    sub.anchors[after].at, matrixTo(editor.doc, node.id));
                break;
            }
        }
    } else if (editor.selection.length === 1) {
        const node = findNode(editor.doc, editor.selection[0]);
        const sub = node?.kind === 'path' && node.path.subPaths.length === 1 ? node.path.subPaths[0] : null;
        if (sub && !sub.closed && sub.anchors.length === 3) angle = vertexAngle(
            sub.anchors[0].at, sub.anchors[1].at, sub.anchors[2].at, matrixTo(editor.doc, editor.selection[0]));
    }
    // 读数在画布底部的状态条里，开关在上下文条里：测的是画布上的东西，数字就该贴着画布。
    const reading: string[] = [];
    if (hit) {
        reading.push(`${t('端点距离')} ${hit.chordDistance.toFixed(2)}`);
        reading.push(`${t('曲线长度')} ${hit.arcLength.toFixed(2)}${hit.converged ? '' : ' ≈'}`);
    }
    if (angle !== null) reading.push(`${t('夹角')} ${angle.toFixed(2)}°`);
    return <>
        <span ref={host} hidden />
        <InSlot slot="inspect">
            <button type="button" className={`p2-ctx-button${on ? ' is-on' : ''}`} aria-pressed={on}
                title={t('悬停于路径上测量长度；选中相邻三个节点测量夹角')}
                onClick={() => {setOn(!armed); setHit(null);}}>
                <LuRuler size={14} />{t('测量')}
            </button>
        </InSlot>
        {on ? <div className="p2-chip p2-measure" role="status">
            {reading.length ? reading.map(text => <span key={text}>{text}</span>)
                : <span className="is-dim">{t('悬停于路径上以测量长度')}</span>}
        </div> : null}
    </>;
};
export default MeasurementPanel;
