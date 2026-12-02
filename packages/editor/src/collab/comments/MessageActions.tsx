import React, {useLayoutEffect, useRef, useState} from 'react';
import {t} from '@/i18n';

/** 消息操作只用一组填充图标，键盘聚焦和触屏也能使用。 */
export const MessageActions: React.FC<{
    /** 不给就不显示时间（讨论串里时间已经写在名字后面） */
    at?: number;
    onReply?: () => void;
    onEdit?: () => void;
    onDelete?: () => void;
    jump?: {label: string; onClick: () => void; disabled?: boolean};
}> = ({at, onReply, onEdit, onDelete, jump}) => {
    const tools = useRef<HTMLDivElement>(null);
    const [above, setAbove] = useState(false);
    useLayoutEffect(() => {
        const el = tools.current;
        const line = el?.closest('.gc-chat-message-line');
        const body = line?.parentElement;
        if (!el || !line || !body) return;
        const measure = (): void => setAbove(body.clientWidth - line.clientWidth < el.offsetWidth + 8);
        const observer = new ResizeObserver(measure);
        observer.observe(body);
        observer.observe(line);
        measure();
        return () => observer.disconnect();
    }, [jump?.label, onReply]);
    const icon = (path: string): React.ReactNode => <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" d={path} /></svg>;
    const jumpLabel = jump?.disabled ? t('目标积木已删除') : `${t('跳转')} · ${jump?.label ?? ''}`;
    return (
        <div ref={tools} className={`gc-message-tools${above ? ' is-above' : ''}`}>
            {at !== undefined ? <time className="gc-message-time" dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>
                {new Date(at).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'})}
            </time> : null}
            {onReply ? <button type="button" className="gc-icon gc-reply" title={t('回复')} aria-label={t('回复')} onClick={onReply}>
                {icon('M12 3a9 9 0 0 0-7.8 13.5L3 21l4.5-1.2A9 9 0 1 0 12 3ZM7 8h4v4l-2 3H7l2-3H7V8Zm6 0h4v4l-2 3h-2l2-3h-2V8Z')}
            </button> : null}
            {jump ? <button type="button" className="gc-jump" title={jumpLabel} aria-label={jumpLabel} aria-disabled={jump.disabled || undefined} onClick={() => { if (!jump.disabled) jump.onClick(); }}>
                {icon('M12 4h8v8h-3V9.1l-8.4 8.4-2.1-2.1L14.9 7H12V4ZM4 5h5v3H7v10h10v-3h3v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5Z')}
                <span className="gc-target-tooltip">{jump.disabled ? t('目标积木已删除') : jump.label}</span>
            </button> : null}
            {onEdit ? <button type="button" className="gc-icon" title={t('编辑')} aria-label={t('编辑')} onClick={onEdit}>{icon('m16 3 5 5-2 2-5-5 2-2ZM3 16 12 7l5 5-9 9H3v-5Z')}</button> : null}
            {onDelete ? <button type="button" className="gc-icon" title={t('删除')} aria-label={t('删除')} onClick={onDelete}>{icon('M9 3h6l1 2h4v3H4V5h4l1-2ZM6 10h12l-1 11H7L6 10Z')}</button> : null}
        </div>
    );
};
