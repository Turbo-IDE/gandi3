import React, {useEffect, useRef, useState} from 'react';
import type {Editor} from './useEditor';
import {createShapeBuilder, builderPick, commitShapeBuilder, type ShapeBuilderState} from '../model/shapeBuilder';
import {writePath} from '../io/svgPath';
import {vec} from '../model/geom';
import {LuCombine} from 'react-icons/lu';
import {toast} from '@/ui/toast';
import {InSlot} from './ContextBar';
import {t} from '@/i18n';

const ShapeBuilderPanel: React.FC<{editor: Editor}> = ({editor}) => {
    const [state, setState] = useState<ShapeBuilderState | null>(null);
    const [picked, setPicked] = useState<string[]>([]);
    const [hover, setHover] = useState<string | null>(null);
    const gesture = useRef<{ids: Set<string>; remove: boolean} | null>(null);
    const latest = useRef(editor); latest.current = editor;
    const selectionKey = editor.selection.join('\u0000');
    const isolationKey = editor.isolation.join('\u0000');
    const continuation = useRef<{ids: string[]; tool: Editor['tool']; scope: string} | null>(null);
    useEffect(() => {
        const pending = continuation.current;
        continuation.current = null;
        const next = pending && pending.tool === editor.tool && pending.scope === isolationKey &&
            pending.ids.join('\u0000') === selectionKey
            ? createShapeBuilder(editor.doc, pending.ids) : null;
        setState(next); setPicked([]); setHover(null); gesture.current = null;
    }, [editor.doc, editor.tool, selectionKey, isolationKey]);
    const live = state && state.sourceDoc === editor.doc ? state : null;
    const m = editor.view.matrix;
    const start = (): void => {
        const next = createShapeBuilder(editor.doc, editor.selection);
        setState(next); setPicked([]); setHover(null);
        if (!next) toast.warn(t('形状生成器只支持未裁剪的闭合纯色路径，不含渐变、透明度、混合和效果'));
    };
    const leave = (): void => {setState(null); setPicked([]); setHover(null);};
    return <div className="p2-builder">
        {live ? <InSlot slot="mode">
            <span className="p2-ctx-title"><LuCombine size={14} />{t('形状生成器')}</span>
            <span className="p2-ctx-hint">{t('拖过区域合并，Alt 删除')}</span>
            <button type="button" className="p2-ctx-button is-primary" onClick={leave}>{t('完成')}</button>
        </InSlot> : <InSlot slot="ops">
            <button type="button" className="p2-ctx-button" style={{order: 2}} disabled={!editor.selection.length}
                title={t('将重叠的闭合形状切分为区域，拖过可合并或删除')} onClick={start}>
                <LuCombine size={14} />{t('形状生成器')}
            </button>
        </InSlot>}
        {live ? <>
            <svg className="p2-builder-overlay" aria-label={t('形状生成器区域')}
                onPointerMove={e => {
                    const canvas = e.currentTarget.closest('.p2-stage')?.querySelector('.p2-canvas');
                    if (!canvas) return;
                    const b = canvas.getBoundingClientRect();
                    const at = latest.current.toDocumentPoint(vec(e.clientX - b.left, e.clientY - b.top));
                    const id = builderPick(live, at); setHover(id);
                    if (gesture.current && id) {gesture.current.ids.add(id); setPicked([...gesture.current.ids]);}
                }}
                onPointerDown={e => {
                    if (e.button !== 0) return;
                    e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId);
                    const b = e.currentTarget.closest('.p2-stage')!.querySelector('.p2-canvas')!.getBoundingClientRect();
                    const id = builderPick(live, latest.current.toDocumentPoint(vec(e.clientX - b.left, e.clientY - b.top)));
                    gesture.current = {ids: new Set(id ? [id] : []), remove: e.altKey};
                    setPicked(id ? [id] : []);
                }}
                onPointerUp={e => {
                    e.stopPropagation();
                    const action = gesture.current; gesture.current = null;
                    if (!action || live.sourceDoc !== latest.current.doc) return;
                    const result = commitShapeBuilder(live, [...action.ids], action.remove ? 'delete' : 'merge');
                    if (result) {
                        const ids = [...new Set([...live.regions.filter(r => !action.ids.has(r.id)).map(r => r.id), ...result.ids])];
                        continuation.current = {ids, tool: latest.current.tool, scope: latest.current.isolation.join('\u0000')};
                        latest.current.setDoc(result.doc); latest.current.setSelection(ids); setState(null);
                    }
                    setPicked([]); setHover(null);
                    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                }}
                onPointerCancel={() => {gesture.current = null; setPicked([]);}}
            >
                <g transform={`matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`}>
                    {live.regions.map(region => <path key={region.id} d={writePath(region.node.path)}
                        fillRule={region.node.fillRule ?? 'nonzero'}
                        className={picked.includes(region.id) ? 'is-picked' : hover === region.id ? 'is-hover' : ''} />)}
                </g>
            </svg>
        </> : null}
    </div>;
};
export default ShapeBuilderPanel;
