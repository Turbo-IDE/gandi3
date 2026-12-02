import React, {useRef, useState} from 'react';
import {LuMaximize, LuMinus, LuPlus, LuRedo2, LuUndo2} from 'react-icons/lu';
import {popRect} from '@/ui/AnchorPop';
import {BackdropPop, type PopAt} from './pops';
import type {Preview} from './usePreview';
import {t} from '@/i18n';

/**
 * 右上那一颗（和造型画板同一颗 .p2-zoom）：撤销 重做 · 预览背景 · 缩小 倍数 放大 · 看全。
 * 这一页没有工具条，显示类的开关（背景）放在这里。
 */
export const Hud: React.FC<{
    preview: Preview;
    /** 模板是只读的（一改就另存），没有撤销可言。 */
    history: {canUndo: boolean; canRedo: boolean; undo: () => void; redo: () => void} | null;
}> = ({preview, history}) => {
    const [bg, setBg] = useState<PopAt | null>(null);
    const bgBtn = useRef<HTMLButtonElement>(null);
    return (
        <div className="p2-hud ped-hud">
            <div className="p2-zoom">
                {history ? (
                    <>
                        <button type="button" title={t('撤销  Ctrl+Z')} aria-label={t('撤销')} disabled={!history.canUndo} onClick={history.undo}><LuUndo2 size={17} /></button>
                        <button type="button" title={t('重做  Ctrl+Shift+Z')} aria-label={t('重做')} disabled={!history.canRedo} onClick={history.redo}><LuRedo2 size={17} /></button>
                        <div className="p2-sep" />
                    </>
                ) : null}
                <button ref={bgBtn} type="button" className="ped-bg" title={t('预览背景')} aria-label={t('预览背景')} aria-expanded={Boolean(bg)}
                    onClick={ev => setBg(bg ? null : {anchor: popRect(ev.currentTarget), beside: null, opener: ev.currentTarget})}>
                    {/* 半明半暗的一个圆：预览垫什么底 */}
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                        <circle cx="12" cy="12" r="9" />
                        <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" stroke="none" />
                    </svg>
                </button>
                <div className="p2-sep" />
                <button type="button" title={t('缩小')} aria-label={t('缩小')} onClick={() => preview.zoomBy(1 / 1.25)}><LuMinus size={17} /></button>
                <button type="button" className="p2-zoom-pct" title={t('显示整个舞台')} onClick={preview.fitStage}>{preview.zoomPct}%</button>
                <button type="button" title={t('放大')} aria-label={t('放大')} onClick={() => preview.zoomBy(1.25)}><LuPlus size={17} /></button>
                <div className="p2-sep" />
                <button type="button" title={t('适合窗口  F')} aria-label={t('适合窗口')} onClick={preview.fitEffect}><LuMaximize size={16} /></button>
            </div>
            {bg ? <BackdropPop at={bg} value={preview.backdrop} onClose={() => setBg(null)} onPick={v => {
                preview.setBackdrop(v);
                setBg(null);
            }} /> : null}
        </div>
    );
};
