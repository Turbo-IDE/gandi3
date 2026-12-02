/*
 * 预览一个旧版本时停在布局顶上的一条：在看哪个版本、和当前比哪几个角色不同、回到当前 / 还原。
 * 停靠在布局上面（不浮在画布上），预览结束就收起。
 */
import React, {useState} from 'react';
import {t} from '@/i18n';
import {EyeIcon} from './icons';
import {confirmPreview, endPreview, titleOf} from './preview';
import {usePreview, usePreviewBusy} from './store';
import {ChangeList} from './HistoryPanel';

const when = (at: number): string => {
    const d = new Date(at);
    const time = d.toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit', hour12: false});
    return new Date().toDateString() === d.toDateString() ? t('今天 {time}', {time}) :
        `${d.toLocaleDateString(undefined, {month: 'long', day: 'numeric'})} ${time}`;
};

const PreviewBar: React.FC = () => {
    const preview = usePreview();
    const busy = usePreviewBusy();
    const [details, setDetails] = useState(false);
    if (!preview) return null;
    const v = preview.version;
    const changed = preview.changes.length;
    return (
        <div className="ghist-preview" role="status">
            <div className="ghist-preview-bar">
                <span className="ghist-preview-eye"><EyeIcon /></span>
                <span className="ghist-preview-what">
                    <b>{t('正在预览 {when} 的版本', {when: when(v.at)})}</b>
                    <span className="ghist-preview-sum">{titleOf(v)}</span>
                </span>
                {changed ? (
                    <button type="button" className="ghist-link" onClick={() => setDetails(d => !d)} aria-expanded={details}>
                        {t('和当前相比有 {n} 个角色不同', {n: changed})}
                    </button>
                ) : <span className="ghist-preview-sum">{t('和当前作品一样')}</span>}
                <span className="ghist-spacer" />
                <button type="button" className="ghist-btn" disabled={busy} onClick={() => void endPreview()}>{t('回到当前')}</button>
                <button type="button" className="ghist-save" disabled={busy} onClick={() => void confirmPreview()}>
                    {v.source === 'release' ? t('载回编辑器') : t('还原到此版本')}
                </button>
            </div>
            {details && changed ? (
                <div className="ghist-preview-details">
                    <div className="ghist-detail-head">{t('这个版本和当前作品相比')}</div>
                    <ChangeList changes={preview.changes} />
                </div>
            ) : null}
        </div>
    );
};

export default PreviewBar;
