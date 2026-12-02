import React, {useSyncExternalStore} from 'react';
import {t, tm} from '@/i18n';
import type {DirtyTracker, SaveState} from '@/client/dirty';

/*
 * 作品的保存状态，嵌在顶栏作品名框的右端：已保存 / 保存中 / 未保存（点一下保存）。只在有
 * 地方可存（嵌在宿主里）时显示，网页版没有「保存」这个概念，不显示。文字在悬停提示里。
 */
const LABEL: Record<SaveState, string> = {
    saved: tm('已保存'),
    saving: tm('保存中…'),
    unsaved: tm('有未保存的更改，点击保存')
};

/*
 * 云画得扁一点、肚子大一点，图标也比顶栏别的大一号（按钮还是 26px）：原来那朵云里面的勾和点
 * 贴着轮廓，挤。线宽跟着调细，显示出来的粗细（约 1.3px）和别的图标一样。
 */
const ICON = 20;
const STROKE = 1.6;
const CLOUD = 'M7 19h10a4 4 0 0 0 .55-7.96A5.75 5.75 0 0 0 6.3 10.2 4.4 4.4 0 0 0 7 19Z';

const Icon: React.FC<{state: SaveState}> = ({state}) => {
    if (state === 'saving') {
        return (
            <svg className="save-status-spin" width={ICON} height={ICON} viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth={STROKE} strokeLinecap="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-6.2-8.56" />
            </svg>
        );
    }
    if (state === 'unsaved') {
        return (
            <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={CLOUD} />
                <circle cx="12" cy="13.3" r="1.25" fill="currentColor" stroke="none" />
            </svg>
        );
    }
    return (
        <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth={STROKE} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d={CLOUD} />
            <path d="m9.8 13.4 1.5 1.5 2.9-3.1" />
        </svg>
    );
};

const SaveStatus: React.FC<{tracker: DirtyTracker; onSave?: () => void}> = ({tracker, onSave}) => {
    const state = useSyncExternalStore(tracker.subscribe, tracker.state);
    const label = t(LABEL[state]);
    return (
        <button type="button" className={`save-status is-${state}`} aria-label={label} title={label}
            disabled={state !== 'unsaved' || !onSave} onClick={onSave}>
            <Icon state={state} />
        </button>
    );
};

export default SaveStatus;
